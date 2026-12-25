// The plugs this box can offer, each with a check for whether it can work on this machine right now and a way to run
// a turn. The helper's key comes from this machine (config.mjs), never from the turn: whatever the resident's turn says
// about keys is overwritten here. A plug that cannot work is announced as unavailable with a one-line reason (link.mjs
// puts it in `hello`), instead of failing every turn. `quota()` reads what the helper has left (quota.mjs).
//
// `check(when)` runs on "start", on each new connection ("connect") and on the 5-minute re-check ("timer"). A
// signed-in account must not be touched on a timer, in a crash loop, or again and again after failures:
//   - helpers' own processes (`kiro-cli --version`, `agy --version`) are local. They start on "start" and, without
//     holding the connection up, on "connect"; the timer starts one only for a helper that did not work, so it comes
//     back by itself (localCheck). Each runs in its own process group, killed at its deadline (runGroup).
//   - codex's installed/signed-in check is local (`--version`, `login status`) and goes the same way.
//   - agy's account check (`agy models`, which asks Google as the box's user) is kept in the config folder with when
//     it ran (accountCheck), so a restart does not repeat it; AGY_ACCOUNT_CHECK=off never runs it.
//   - Kiro's reachability is a request with no key; it is repeated on the timer only while it fails.
import { homedir } from "node:os";
import { problem, takeTurn } from "./kiro-turn.mjs";
import { problem as codexProblem, takeCodexTurn } from "./codex-turn.mjs";
import { turn as claudeTurn } from "./claude/run.mjs";
import { agyEnv } from "./plugs/agy.mjs";
import { codexEnv, realCodexHome } from "./plugs/codex.mjs";
import { AGY_DEADLINE_MS, agyQuota, claudeQuota, CODEX_DEADLINE_MS, codexQuota, KIRO_DEADLINE_MS, kiroQuota, loadState, quotaReader, runGroup, saveState } from "./quota.mjs";

// Kiro's servers have no IPv6, so a Kiro plug needs IPv4 egress. Any answer (even a refusal) proves the way is open.
const KIRO_REACH = "https://q.us-east-1.amazonaws.com/";
export const KIRO_UNREACHABLE = "Kiro's servers cannot be reached from here: they have no IPv6, so this machine needs IPv4 egress (home network, or WARP)";
const CODEX_SIGNED_OUT = "Not signed in to Codex: run codex login on the box machine";
const AGY_SIGNED_OUT = "Not signed in to agy: run agy acp --login on the box machine to sign in with Google";
const AGY_FLAGGED = "Google asks to verify this agy account: sign in to agy again in a browser, then restart the box";
/**
 * How long the box waits for a helper's `--version`, and for `agy models`, before it kills the helper's group. agy is a
 * 265 MB program: right after an update or a restart a small cloud machine reads it from a cold disk, and 10 seconds
 * were not enough.
 */
export const VERSION_MS = 30_000;
export const MODELS_MS = 15_000;
const LATE = "did not answer in time on this machine";

/** Why a helper does not run here, or null when it does (`<bin> --version`; nothing leaves the machine). */
async function whyNot(name, bin, env, deadlineMs = VERSION_MS) {
  const ran = await runGroup(bin, ["--version"], { env, deadlineMs });
  if (ran.timedOut) return `${name} ${LATE}`;
  if (ran.error?.code === "ENOENT") return `${name} is not installed on this machine`;
  if (ran.error) return `${name} could not run on this machine (${ran.error.code ?? ran.error.message})`;
  return ran.code === 0 ? null : `${name} --version failed on this machine (exit ${ran.code ?? "by a signal"})`;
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

/** Why agy does not run here, or null (`agy --version`, nothing leaves the machine). */
export function agyHereCheck(bin = process.env.AGY_BIN || "agy", deadlineMs = VERSION_MS) {
  return whyNot("agy", bin, agyEnv(process.env.HOME || homedir()), deadlineMs);
}

/**
 * Why agy's model list did not come, when it says so: Google asking to verify the account, or no sign-in (null
 * otherwise). This asks Google with the box user's account. An agy that wants a browser prints a link and waits: the
 * deadline ends it. "Verify your account" is read first: its link has "signin" in it, and it is not a signed-out agy.
 */
export async function agySignedIn(bin = process.env.AGY_BIN || "agy", deadlineMs = MODELS_MS) {
  const ran = await runGroup(bin, ["models"], { env: agyEnv(process.env.HOME || homedir()), deadlineMs });
  if (!ran.error && !ran.timedOut && ran.code === 0) return null;
  const said = `${ran.stdout}\n${ran.stderr}`;
  if (FLAGGED.test(said)) return AGY_FLAGGED;
  return SIGNED_OUT.test(said) ? AGY_SIGNED_OUT : null;
}

/** The environment codex runs in as this machine's own user (its sign-in lives in ~/.codex). */
export function codexRealEnv(parent = process.env) {
  return { ...codexEnv(parent.HOME || homedir(), "", parent), CODEX_HOME: realCodexHome(parent) };
}

/**
 * Why codex says it is not signed in, or null when `codex login status` answers 0. Local only: it reads the
 * sign-in this machine already has; it starts no turn and asks no account upstream.
 */
export async function codexSignedIn(bin = process.env.CODEX_BIN || "codex", deadlineMs = VERSION_MS) {
  const ran = await runGroup(bin, ["login", "status"], { env: codexRealEnv(), deadlineMs });
  if (!ran.error && !ran.timedOut && ran.code === 0) return null;
  // Only a clean non-zero exit says "not signed in": a hang or a spawn failure is this machine's problem, and
  // is reported as what it was instead of being mislabeled (and cached) as a sign-in.
  if (ran.timedOut) return `codex login status ${LATE}`;
  if (ran.error) return `codex login status could not run here (${ran.error.code ?? ran.error.message})`;
  // A run stopped by a signal has no exit code (null): it said nothing about the sign-in.
  if (typeof ran.code !== "number") return "codex login status was stopped before it answered on this machine";
  return CODEX_SIGNED_OUT;
}

/** Check that codex runs here and is signed in; both are local checks (localCheck). */
export async function checkCodex(bin = process.env.CODEX_BIN || "codex") {
  return (await whyNot("codex", bin, codexRealEnv())) ?? codexSignedIn(bin);
}

// What agySignedIn can see, and so the only failed turns that let the box check agy's account again (an hour apart at
// most). A state it cannot see (a bare 403) would only set off a check that finds nothing, turn after turn.
const FLAGGED = /verify your account|not eligible|eligibility check/i;
const SIGNED_OUT = /authenticat|log ?in|sign ?in|credential|\b401\b/i;
const AGY_SIGN_IN = /sign[- ]?in|log ?in|authenticat|credential|\b401\b|verify your account|not eligible|eligibility check/i;
const NETWORK = /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|EAI_AGAIN|dispatch failure|unreachable|network/i;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/**
 * How old agy's last account check must be before the box runs it again. Whatever it said, the account may be in
 * play (a signed-out agy has none, but an account Google wants verified is one), so it is always rare:
 *   - every: on its own, once in 6 hours at most. While it said agy works, only a start or a new connection asks
 *     then; while it said it does not, the 5-minute re-check asks too, so the plug comes back without a restart.
 *   - failedTurn: after a turn failed on sign-in, an hour apart.
 *   - downStart: a start of the box while it said agy does not work (signed in again, then restarted) asks at once,
 *     5 minutes apart, which still bounds a crash loop.
 */
export const ACCOUNT_MS = { every: 6 * HOUR, failedTurn: HOUR, downStart: 5 * MINUTE };
const AGY_ACCOUNT = "agy-account.json";

// Whether agy's account check is due now (accountCheck).
function due(when, last, age, suspect, limits) {
  if (!last) return true;
  if (last.why === null) return (suspect && age >= limits.failedTurn) || (when !== "timer" && age >= limits.every);
  return age >= limits.every || (when === "start" && age >= limits.downStart);
}

/**
 * agy's account check, kept as { at, why } in the config folder (in memory without one), so a restart or a crash loop
 * does not repeat it. `turned(end)`: a turn that went well is a good check (nothing is run); one that failed on sign-in
 * lets it check again once the last check is ACCOUNT_MS.failedTurn old.
 */
export function accountCheck(check, { file = AGY_ACCOUNT, limits = ACCOUNT_MS, failedTurn = AGY_SIGN_IN, now = Date.now } = {}) {
  let last;
  let suspect = false;
  let asking = null;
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
    // A clock set back while the box runs: the last check counts from now, it is not waited for until the clock catches up.
    if (last && last.at > now()) last = { ...last, at: now() };
    // One at a time: a reconnect while the timer's is still running waits for that one.
    if (asking || due(when, last, last ? now() - last.at : Infinity, suspect, limits)) {
      asking ??= (async () => {
        suspect = false;
        await keep({ at: now(), why: await check() });
      })().finally(() => (asking = null));
      await asking;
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

/**
 * What a helper's own local check said last (null: it runs here). Only the start of the box waits for it: a reconnect,
 * which every update of the resident causes, says hello with what is known and looks behind it, so a helper that is slow
 * to start does not keep the box offline. The timer looks again at one that did not run, so a machine that was only slow, or got its
 * helper later, offers it within minutes instead of at the next lost connection; one that runs starts no process. A
 * helper that ran before and is late now is slow, not gone: it stays offered.
 */
export function localCheck(check) {
  let last;
  let asking = null;
  const ask = () => (asking ??= check().then((said) => {
    if (last !== null || !String(said).endsWith(LATE)) last = said;
    return last;
  }).finally(() => (asking = null)));
  return async (when = "start") => {
    if (last === undefined || when === "start") return ask();
    if (when === "connect") ask().catch(() => {});
    return when === "timer" && last !== null ? ask() : last;
  };
}

const off = (value) => String(value ?? "").trim().toLowerCase() === "off";

/**
 * The engines by plug name. `creds` is { kiro?, claude? } from this machine; `ctx` is the loopback server's { base }.
 * `check(when)` says why a plug cannot work now (null when it can); `turned(end)` hears how each turn ended.
 */
export function createEngines(creds, ctx, { reachable = kiroReachable, agyAccountCheck = agySignedIn, now = Date.now } = {}) {
  const forPlug = (plug) => ({ ...ctx, credential: () => creds[plug] ?? "" });
  const kiroCli = localCheck(() => whyNot("kiro-cli", process.env.KIRO_BIN || "kiro-cli", process.env));
  const kiroReach = reachCheck(async () => ((await reachable()) ? null : KIRO_UNREACHABLE));
  const agyHere = localCheck(() => agyHereCheck());
  const codexHere = localCheck(() => checkCodex());
  const agyAccount = accountCheck(() => agyAccountCheck(process.env.AGY_BIN || "agy"), { now });
  return {
    kiro: {
      async check(when) {
        const local = process.env.KIRO_BOX_LOCAL_LOGIN === "1";
        if (!creds.kiro && !local) return "No Kiro API key on this machine (set KIRO_API_KEY)";
        return (await kiroCli(when)) ?? kiroReach(when);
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
        const why = await agyHere(when);
        // AGY_ACCOUNT_CHECK=off: the account is never asked; an installed agy counts as usable.
        return why ?? (off(process.env.AGY_ACCOUNT_CHECK) ? null : agyAccount(when));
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
      quota: quotaReader(() => agyQuota(), { deadlineMs: 2 * AGY_DEADLINE_MS + 5000, skipWhenBusy: true })
    },
    codex: {
      check: (when) => codexHere(when),
      async turn(body, write, signal) {
        const turn = { ...body, helper: "codex" };
        const why = codexProblem(turn);
        if (why) return void write({ error: why });
        await takeCodexTurn(turn, write, signal, ctx);
      },
      // The quota read starts an app server: never while a chat turn runs.
      quota: quotaReader(() => codexQuota(), { deadlineMs: CODEX_DEADLINE_MS + 5000, skipWhenBusy: true })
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
