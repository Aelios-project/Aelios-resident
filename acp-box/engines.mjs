// The plugs this box can offer, each with a check for whether it can work on this machine right now and a way to run
// a turn. The helper's key comes from this machine (config.mjs), never from the turn: whatever the resident's turn says
// about keys is overwritten here. A plug that cannot work is announced as unavailable with a one-line reason (link.mjs
// puts it in `hello`), instead of failing every turn. `quota()` reads what the helper has left (quota.mjs).
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { problem, takeTurn } from "./kiro-turn.mjs";
import { turn as claudeTurn } from "./claude/run.mjs";
import { agyEnv } from "./plugs/agy.mjs";
import { agyQuota, cached, claudeQuota, kiroQuota } from "./quota.mjs";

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

/** Check that agy is installed and report an explicit sign-in failure when its model list needs one. */
export async function checkAgy(bin = process.env.AGY_BIN || "agy") {
  const env = agyEnv(process.env.HOME || homedir());
  if (!(await new Promise((resolve) => execFile(bin, ["--version"], { env, timeout: 5000 }, (error) => resolve(!error))))) {
    return "agy is not installed on this machine";
  }
  return new Promise((resolve) => {
    execFile(bin, ["models"], { env, timeout: 15_000 }, (error, stdout, stderr) => {
      const needsLogin = error && /auth|login|log in|sign in|credential|401/i.test(`${stdout}\n${stderr}`);
      resolve(needsLogin ? "Not signed in to agy: run agy acp --login on the box machine to sign in with Google" : null);
    });
  });
}

/** The engines by plug name. `creds` is { kiro?, claude? } from this machine; `ctx` is the loopback server's { base }. */
export function createEngines(creds, ctx, { reachable = kiroReachable, agyCheck = checkAgy } = {}) {
  const forPlug = (plug) => ({ ...ctx, credential: () => creds[plug] ?? "" });
  return {
    kiro: {
      async check() {
        const local = process.env.KIRO_BOX_LOCAL_LOGIN === "1";
        if (!creds.kiro && !local) return "No Kiro API key on this machine (set KIRO_API_KEY)";
        if (!(await run(process.env.KIRO_BIN || "kiro-cli", ["--version"]))) return "kiro-cli is not installed on this machine";
        return (await reachable()) ? null : KIRO_UNREACHABLE;
      },
      async turn(body, write, signal) {
        // The key and the helper are this machine's choice, not the turn's.
        const turn = { ...body, helper: "kiro", key: creds.kiro ?? "" };
        const why = problem(turn);
        if (why) return void write({ error: why });
        await takeTurn(turn, write, signal, ctx);
      },
      quota: cached(() => kiroQuota(creds.kiro ?? ""))
    },
    agy: {
      check: () => agyCheck(process.env.AGY_BIN || "agy"),
      async turn(body, write, signal) {
        const turn = { ...body, helper: "agy", key: "" };
        const why = problem(turn);
        if (why) return void write({ error: why });
        await takeTurn(turn, write, signal, ctx);
      },
      quota: cached(() => agyQuota())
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
