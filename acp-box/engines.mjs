// The plugs this box can offer, each with a check for whether it can work on this machine right now and a way to run
// a turn. The helper's key comes from this machine (config.mjs), never from the turn: whatever the resident's turn says
// about keys is overwritten here. A plug that cannot work is announced as unavailable with a one-line reason (link.mjs
// puts it in `hello`), instead of failing every turn. A check that reaches the helper's provider is not run on a timer
// (upstreamCheck): the box asks the owner's account only when it starts, rarely on a new connection, or after a turn
// failed on it. `quota()` reads what the helper has left (quota.mjs).
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { problem, takeTurn } from "./kiro-turn.mjs";
import { turn as claudeTurn } from "./claude/run.mjs";
import { agyEnv } from "./plugs/agy.mjs";
import { AGY_DEADLINE_MS, agyQuota, claudeQuota, KIRO_DEADLINE_MS, kiroQuota, quotaReader } from "./quota.mjs";

// Kiro's servers have no IPv6, so a Kiro plug needs IPv4 egress. Any answer (even a refusal) proves the way is open.
const KIRO_REACH = "https://q.us-east-1.amazonaws.com/";
export const KIRO_UNREACHABLE = "Kiro's servers cannot be reached from here: they have no IPv6, so this machine needs IPv4 egress (home network, or WARP)";
const run = (command, args) => new Promise((resolve) => execFile(command, args, { timeout: 5000 }, (error) => resolve(!error)));

/** Whether the machine reaches Kiro's endpoint over the network it has. */
export async function kiroReachable(fetchImpl = fetch, url = process.env.KIRO_REACH_URL || KIRO_REACH) {
  try {
    await fetchImpl(url, { method: "HEAD", signal: AbortSignal.timeout(8000), redirect: "manual" });
    return true;
  } catch {
    return false;
  }
}

const AGY_MISSING = "agy is not installed on this machine";

/** Whether agy runs here at all (`agy --version`, nothing leaves the machine). */
export function agyInstalled(bin = process.env.AGY_BIN || "agy") {
  const env = agyEnv(process.env.HOME || homedir());
  return new Promise((resolve) => execFile(bin, ["--version"], { env, timeout: 5000 }, (error) => resolve(!error)));
}

/** An explicit sign-in failure when agy's model list needs one. This asks Google with the box user's account. */
export function agySignedIn(bin = process.env.AGY_BIN || "agy") {
  const env = agyEnv(process.env.HOME || homedir());
  return new Promise((resolve) => {
    execFile(bin, ["models"], { env, timeout: 15_000 }, (error, stdout, stderr) => {
      const needsLogin = error && /auth|login|log in|sign in|credential|401/i.test(`${stdout}\n${stderr}`);
      resolve(needsLogin ? "Not signed in to agy: run agy acp --login on the box machine to sign in with Google" : null);
    });
  });
}

/** Check that agy is installed and report an explicit sign-in failure when its model list needs one. */
export async function checkAgy(bin = process.env.AGY_BIN || "agy") {
  return (await agyInstalled(bin)) ? agySignedIn(bin) : AGY_MISSING;
}

/** How old a check that reaches a helper's provider may be before a new connection runs it again. */
export const UPSTREAM_MS = 6 * 60 * 60_000;
// A turn that failed like this makes the next 5-minute check of its plug ask the provider again.
const AGY_SIGN_IN = /sign[- ]?in|log ?in|authenticat|credential|\b40[13]\b|verify your account|not eligible/i;
const NETWORK = /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|EAI_AGAIN|dispatch failure|unreachable|network/i;

/**
 * A check that reaches a helper's provider (agy's model list asks Google with the box user's account), kept so the
 * account is not polled: it runs when the box starts (`when` "start", the default); on a new connection ("connect")
 * only once it is UPSTREAM_MS old; on the box's 5-minute re-check ("timer") only after a turn failed in a way it
 * would catch, or, with `whileDown`, while it says the plug is down (Kiro's reachability, which carries no key, so a
 * machine that gets IPv4 later is noticed). A turn that went well counts as a good check, and nothing is asked.
 */
export function upstreamCheck(check, { failedTurn = null, whileDown = false, everyMs = UPSTREAM_MS, now = Date.now } = {}) {
  let last = null;
  let suspect = false;
  const kept = async (when = "start") => {
    const due = !last || suspect || when === "start" || (when === "connect" && now() - last.at >= everyMs) || (whileDown && last.why !== null);
    if (due) {
      suspect = false;
      last = { at: now(), why: await check() };
    }
    return last.why;
  };
  kept.turned = (end) => {
    if (end?.status === "done") last = { at: now(), why: null };
    else if (failedTurn?.test(String(end?.error ?? ""))) suspect = true;
  };
  return kept;
}

/**
 * The engines by plug name. `creds` is { kiro?, claude? } from this machine; `ctx` is the loopback server's { base }.
 * `check(when)` says why a plug cannot work now (null when it can); `turned(end)` hears how each turn ended.
 */
export function createEngines(creds, ctx, { reachable = kiroReachable, agyAccountCheck = agySignedIn } = {}) {
  const forPlug = (plug) => ({ ...ctx, credential: () => creds[plug] ?? "" });
  const kiroReach = upstreamCheck(async () => ((await reachable()) ? null : KIRO_UNREACHABLE), { failedTurn: NETWORK, whileDown: true });
  const agyAccount = upstreamCheck(() => agyAccountCheck(process.env.AGY_BIN || "agy"), { failedTurn: AGY_SIGN_IN });
  return {
    kiro: {
      // The key and kiro-cli are this machine's, checked every time; reaching Kiro's servers is kept (upstreamCheck).
      async check(when) {
        const local = process.env.KIRO_BOX_LOCAL_LOGIN === "1";
        if (!creds.kiro && !local) return "No Kiro API key on this machine (set KIRO_API_KEY)";
        if (!(await run(process.env.KIRO_BIN || "kiro-cli", ["--version"]))) return "kiro-cli is not installed on this machine";
        return kiroReach(when);
      },
      turned: kiroReach.turned,
      async turn(body, write, signal) {
        // The key and the helper are this machine's choice, not the turn's.
        const turn = { ...body, helper: "kiro", key: creds.kiro ?? "" };
        const why = problem(turn);
        if (why) return void write({ error: why });
        await takeTurn(turn, write, signal, ctx);
      },
      quota: quotaReader(() => kiroQuota(creds.kiro ?? ""), { deadlineMs: KIRO_DEADLINE_MS + 5000 })
    },
    agy: {
      // Whether agy is installed is local and checked every time; its sign-in is kept (upstreamCheck).
      async check(when) {
        return (await agyInstalled(process.env.AGY_BIN || "agy")) ? agyAccount(when) : AGY_MISSING;
      },
      turned: agyAccount.turned,
      async turn(body, write, signal) {
        const turn = { ...body, helper: "agy", key: "" };
        const why = problem(turn);
        if (why) return void write({ error: why });
        await takeTurn(turn, write, signal, ctx);
      },
      // agy shares its sign-in with the chat's sessions: never read while a turn runs.
      quota: quotaReader(() => agyQuota(), { deadlineMs: AGY_DEADLINE_MS + 15_000, skipWhenBusy: true })
    },
    claude: {
      async check() {
        if (!creds.claude) return "No Claude setup token on this machine (set CLAUDE_CODE_OAUTH_TOKEN)";
        try {
          await import("@anthropic-ai/claude-agent-sdk");
        } catch {
          return "The Claude SDK is not installed here: run npm ci in the box folder";
        }
        return null;
      },
      turn: (body, write, signal) => claudeTurn(body, write, signal, forPlug("claude")),
      quota: claudeQuota
    }
  };
}
