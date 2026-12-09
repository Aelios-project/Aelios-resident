// The plugs this box can offer, each with a check for whether it can work on this machine right now and a way to run
// a turn. The helper's key comes from this machine (config.mjs), never from the turn: whatever the resident's turn says
// about keys is overwritten here. A plug that cannot work is announced as unavailable with a one-line reason (link.mjs
// puts it in `hello`), instead of failing every turn. `quota()` reads what the helper has left (quota.mjs).
//
// `check(when)` runs on "start", on each new connection ("connect") and on the 5-minute re-check ("timer"). A
// signed-in account must not be touched on a timer, in a crash loop, or again and again after failures:
//   - helpers' own processes (`kiro-cli --version`, `agy --version`) start only on "start" and "connect"; the timer
//     reuses what they said. Each runs in its own process group, killed at its deadline (runGroup).
//   - agy's account check (`agy models`, which asks Google as the box's user) is kept in the config folder with when
//     it ran (accountCheck), so a restart does not repeat it; AGY_ACCOUNT_CHECK=off never runs it.
//   - Kiro's reachability is a request with no key; it is repeated on the timer only while it fails.
import { homedir } from "node:os";
import { problem, takeTurn } from "./kiro-turn.mjs";
import { turn as claudeTurn } from "./claude/run.mjs";
import { agyEnv } from "./plugs/agy.mjs";
import { AGY_DEADLINE_MS, agyQuota, claudeQuota, KIRO_DEADLINE_MS, kiroQuota, loadState, quotaReader, runGroup, saveState } from "./quota.mjs";

// Kiro's servers have no IPv6, so a Kiro plug needs IPv4 egress. Any answer (even a refusal) proves the way is open.
const KIRO_REACH = "https://q.us-east-1.amazonaws.com/";
export const KIRO_UNREACHABLE = "Kiro's servers cannot be reached from here: they have no IPv6, so this machine needs IPv4 egress (home network, or WARP)";
const AGY_MISSING = "agy is not installed on this machine";
const AGY_SIGNED_OUT = "Not signed in to agy: run agy acp --login on the box machine to sign in with Google";
/** How long the box waits for a helper's `--version`, and for `agy models`, before it kills the helper's group. */
export const VERSION_MS = 10_000;
export const MODELS_MS = 15_000;

/** Whether a helper runs here at all (`<bin> --version`; nothing leaves the machine). */
async function answers(bin, env, deadlineMs = VERSION_MS) {
  const ran = await runGroup(bin, ["--version"], { env, deadlineMs });
  return !ran.error && !ran.timedOut && ran.code === 0;
}

/** Whether the machine reaches Kiro's endpoint over the network it has. */
export async function kiroReachable(fetchImpl = fetch, url = process.env.KIRO_REACH_URL || KIRO_REACH) {
  try {
    await fetchImpl(url, { method: "HEAD", signal: AbortSignal.timeout(8000), redirect: "manual" });
    return true;
  } catch {
    return false;
  }
}

/** Whether agy runs here at all (`agy --version`, nothing leaves the machine). */
export function agyInstalled(bin = process.env.AGY_BIN || "agy", deadlineMs = VERSION_MS) {
  return answers(bin, agyEnv(process.env.HOME || homedir()), deadlineMs);
}

/**
 * An explicit sign-in failure when agy's model list needs one (null otherwise). This asks Google with the box user's
 * account. An agy that is not signed in may print its sign-in link and wait for a browser: the deadline ends it.
 */
export async function agySignedIn(bin = process.env.AGY_BIN || "agy", deadlineMs = MODELS_MS) {
  const ran = await runGroup(bin, ["models"], { env: agyEnv(process.env.HOME || homedir()), deadlineMs });
  const failed = ran.error || ran.timedOut || ran.code !== 0;
  return failed && SIGNED_OUT.test(`${ran.stdout}\n${ran.stderr}`) ? AGY_SIGNED_OUT : null;
}

/** Check that agy is installed and report an explicit sign-in failure when its model list needs one. */
export async function checkAgy(bin = process.env.AGY_BIN || "agy") {
  return (await agyInstalled(bin)) ? agySignedIn(bin) : AGY_MISSING;
}

// What agySignedIn can see, and so the only failed turns that make the box check agy's account again. A state it
// cannot see (Google asking to verify the account, 403) would only set off a check that finds nothing, turn after turn.
const SIGNED_OUT = /auth|log ?in|sign ?in|credential|\b401\b/i;
const AGY_SIGN_IN = /sign[- ]?in|log ?in|authenticat|credential|\b401\b/i;
const NETWORK = /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|EAI_AGAIN|dispatch failure|unreachable|network/i;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/**
 * How old agy's last account check must be before the box runs it again. While it said agy works, the account is
 * signed in: rarely (6 hours on start or a new connection; on the timer only after a turn failed on sign-in, and an
 * hour apart). While it said agy is signed out, no account is in play: a restart after signing in recovers at once
 * (a minute apart, which still bounds a crash loop), and the timer looks every half hour.
 */
export const ACCOUNT_MS = { okStart: 6 * HOUR, okFailedTurn: HOUR, downStart: MINUTE, downTimer: 30 * MINUTE };
const AGY_ACCOUNT = "agy-account.json";

// Whether agy's account check is due now (accountCheck).
function due(when, last, age, suspect, limits) {
  if (!last) return true;
  if (last.why !== null) return age >= (when === "timer" ? limits.downTimer : limits.downStart);
  if (when === "timer") return suspect && age >= limits.okFailedTurn;
  return age >= limits.okStart || (suspect && age >= limits.okFailedTurn);
}

/**
 * agy's account check, kept as { at, why } in the config folder (in memory without one), so a restart or a crash loop
 * does not repeat it. `turned(end)`: a turn that went well is a good check (nothing is run); one that failed on sign-in
 * lets the timer check again once the last check is ACCOUNT_MS.okFailedTurn old.
 */
export function accountCheck(check, { file = AGY_ACCOUNT, limits = ACCOUNT_MS, failedTurn = AGY_SIGN_IN, now = Date.now } = {}) {
  let last;
  let suspect = false;
  const keep = (record) => {
    last = record;
    return saveState(file, record);
  };
  const kept = async (when = "start") => {
    if (last === undefined) {
      const saved = await loadState(file);
      // A record from the future (a clock set back) counts from now.
      last = saved && Number.isFinite(saved.at) && (saved.why === null || typeof saved.why === "string") ? { at: Math.min(saved.at, now()), why: saved.why } : null;
    }
    if (due(when, last, last ? now() - last.at : Infinity, suspect, limits)) {
      suspect = false;
      await keep({ at: now(), why: await check() });
    }
    return last.why;
  };
  kept.turned = (end) => {
    if (end?.status === "done") {
      suspect = false;
      // Kept on disk at most once a minute, not on every turn.
      if (!last || last.why !== null || now() - last.at >= MINUTE) void keep({ at: now(), why: null });
    } else if (failedTurn.test(String(end?.error ?? ""))) suspect = true;
  };
  return kept;
}

/**
 * Kiro's reachability (no key goes with it): on start and on each new connection, and on the timer only while it
 * failed, so a machine that gets IPv4 later is noticed. A turn that went well counts as reachable.
 */
export function reachCheck(check, { failedTurn = NETWORK } = {}) {
  let last;
  let suspect = false;
  const kept = async (when = "start") => {
    if (last === undefined || when !== "timer" || last !== null || suspect) {
      suspect = false;
      last = await check();
    }
    return last;
  };
  kept.turned = (end) => {
    if (end?.status === "done") last = null;
    else if (failedTurn.test(String(end?.error ?? ""))) suspect = true;
  };
  return kept;
}

/** What a helper's `--version` said at the last start or connection; the timer does not start it again. */
function localCheck(check) {
  let last;
  return async (when = "start") => {
    if (last === undefined || when !== "timer") last = await check();
    return last;
  };
}

const off = (value) => String(value ?? "").trim().toLowerCase() === "off";

/**
 * The engines by plug name. `creds` is { kiro?, claude? } from this machine; `ctx` is the loopback server's { base }.
 * `check(when)` says why a plug cannot work now (null when it can); `turned(end)` hears how each turn ended.
 */
export function createEngines(creds, ctx, { reachable = kiroReachable, agyAccountCheck = agySignedIn, now = Date.now } = {}) {
  const forPlug = (plug) => ({ ...ctx, credential: () => creds[plug] ?? "" });
  const kiroCli = localCheck(() => answers(process.env.KIRO_BIN || "kiro-cli", process.env));
  const kiroReach = reachCheck(async () => ((await reachable()) ? null : KIRO_UNREACHABLE));
  const agyHere = localCheck(() => agyInstalled(process.env.AGY_BIN || "agy"));
  const agyAccount = accountCheck(() => agyAccountCheck(process.env.AGY_BIN || "agy"), { now });
  return {
    kiro: {
      async check(when) {
        const local = process.env.KIRO_BOX_LOCAL_LOGIN === "1";
        if (!creds.kiro && !local) return "No Kiro API key on this machine (set KIRO_API_KEY)";
        if (!(await kiroCli(when))) return "kiro-cli is not installed on this machine";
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
      async check(when) {
        if (!(await agyHere(when))) return AGY_MISSING;
        // AGY_ACCOUNT_CHECK=off: the account is never asked; an installed agy counts as usable.
        return off(process.env.AGY_ACCOUNT_CHECK) ? null : agyAccount(when);
      },
      turned: (end) => {
        if (!off(process.env.AGY_ACCOUNT_CHECK)) agyAccount.turned(end);
      },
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
