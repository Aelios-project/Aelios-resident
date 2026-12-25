// What each helper has left, read on this machine without spending any of it. The resident asks (link.mjs, a
// `{ t: "quota" }` frame) when its usage page opens; the box answers with one report per plug it serves:
//   { at, plan?, note?, error?, meters: [{ name, left, used?, limit?, unit?, resetsAt?, expiresAt? }] }
// `left` is the percent still there (0-100) or null; times are milliseconds. A helper with no way to tell gives no
// meters and says why in `error` (or `note`); nothing is guessed.
//
//   claude  Claude Code reports the plan's windows (5 hours, 7 days) in a `rate_limit_event` on its turns, read from
//           the answer's own headers; the box keeps the last reading of each window (claude/run.mjs). The claude.ai
//           usage endpoint is not asked: it wants the user:profile scope, and a setup token has only user:inference.
//   kiro    `kiro-cli acp` answers its `/usage` command (`_kiro.dev/commands/execute`) in a session with no prompt.
//   agy     `agy -p /usage --output-format json` answers from the account's quota summary, with no model turn (agy
//           1.5.21 and later; an older one is not asked, and one that ever sends it to the model is not asked again).
//   codex   `codex app-server --stdio` answers `account/rateLimits/read` with the plan's windows (typically 5h and
//           weekly) and their reset times, with no model turn. The parser (codexReport) is the one place that
//           reads that response's shape; see docs/claude-box.md for what is verified of it.
//
// Reading a helper touches its account upstream, so it is done sparingly (quotaReader): a reading is kept 15 minutes,
// a failure waits longer each time (up to hours), and a state only a person can fix (signed out, Google asking to
// verify the account, permission denied) is not tried again until the box restarts or a turn on that plug succeeds.
// agy and codex are never read while a chat turn runs. Errors leave the box only as the fixed sentences in SAY; what a helper
// said is kept in the box's own log, and names that are passed on (a plan, a bonus) are scrubbed first. BOX_QUOTA=off
// (or CLAUDE_QUOTA, KIRO_QUOTA, AGY_QUOTA, CODEX_QUOTA=off) in the box's environment turns reading off: nothing is run for it.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { writePrivate } from "./config.mjs";
import { AcpConnection, PROTOCOL_VERSION } from "./acp.mjs";
import { agyEnv } from "./plugs/agy.mjs";
import { codexEnv, realCodexHome } from "./plugs/codex.mjs";
import kiro from "./plugs/kiro.mjs";

export const OK_MS = 15 * 60_000;
const RETRY_MS = 5 * 60_000;
const RETRY_MAX_MS = 6 * 60 * 60_000;
export const KIRO_DEADLINE_MS = 40_000;
export const AGY_DEADLINE_MS = 30_000;
export const CODEX_DEADLINE_MS = 30_000;
/** The first agy seen to answer /usage without a model turn. */
export const AGY_MIN_VERSION = [1, 5, 21];
const AGY_STATE = "agy-usage.json";
const MAX_METERS = 12;

/** Everything a quota report may say about a failure. */
export const SAY = {
  claudeNone: "No Claude turn on this box since it started: the limits show after the next one",
  claudeFrom: "From the last Claude turn on this box",
  busy: "A chat turn is running on this box: ask again when it is done",
  late: "The helper did not answer in time",
  failed: "The box could not read this helper's quota",
  kiroNone: "Kiro could not report its usage",
  kiroLate: "Kiro did not answer /usage in time",
  kiroAuth: "Kiro refused the sign-in: check KIRO_API_KEY on the box machine",
  agyMissing: "agy is not installed on this machine",
  agyOld: "This agy may spend a model turn on /usage: update agy to 1.5.21 or later",
  agyVersion: "The box could not tell this agy's version, so it does not ask /usage",
  agyTurn: "This agy sent /usage to the model: it is not asked again until agy is updated",
  agySignedOut: "Not signed in to agy: run agy acp --login on the box machine",
  agyVerify: "Google asks to verify this agy account: sign in to agy again in a browser",
  agyDenied: "agy was refused its quota summary (permission denied)",
  agyLate: "agy did not answer /usage in time",
  agyNone: "agy could not report its usage",
  codexMissing: "codex is not installed on this machine",
  codexSignedOut: "Not signed in to Codex: run codex login on the box machine",
  codexLate: "Codex did not answer its quota read in time",
  codexNone: "Codex could not report its usage",
  off: "Quota reading is turned off for this helper on the box"
};

/**
 * Whether quota reading is off for a plug on this machine: BOX_QUOTA=off for every helper, or CLAUDE_QUOTA, KIRO_QUOTA,
 * AGY_QUOTA, CODEX_QUOTA=off for one. Then the box runs nothing for it and answers only `{ off: true }`.
 */
export function quotaOff(plug, env = process.env) {
  const off = (value) => String(value ?? "").trim().toLowerCase() === "off";
  return off(env.BOX_QUOTA) || off(env[`${String(plug).toUpperCase().replace(/[^A-Z0-9]/g, "_")}_QUOTA`]);
}
export const offReport = (at = Date.now()) => ({ at, meters: [], off: true, note: SAY.off });

let say = () => {};
let stateDir = null;
/** main.mjs: where the box keeps what it learned about agy, and its log (for what the helpers said). */
export function configureQuota({ dir = null, log = () => {} } = {}) {
  stateDir = dir;
  say = log;
}

/** A small record the box keeps in its config folder (0600), or null when there is none or no folder. */
export async function loadState(name) {
  if (!stateDir) return null;
  try {
    return JSON.parse(await readFile(join(stateDir, name), "utf8"));
  } catch {
    return null;
  }
}
/** Keeps a small record in the config folder; with no folder it lives only in the caller's memory. */
export async function saveState(name, data) {
  if (stateDir) await writePrivate(stateDir, name, data).catch((error) => say(`could not keep ${name}: ${error?.message ?? error}`));
}

// The process groups of helpers the box started for a quota read or a check and that are still running.
const running = new Set();
const killGroup = (pid) => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
};
/** On quit (main.mjs): every helper still running for a quota read or a check goes, with whatever it started. */
export function stopHelpers() {
  for (const pid of running) killGroup(pid);
  running.clear();
}

const finite = (value) => typeof value === "number" && Number.isFinite(value);
const percent = (fraction) => (finite(fraction) ? Math.round(Math.min(1, Math.max(0, fraction)) * 1000) / 10 : null);
/** A time a helper gave: ISO text, seconds or milliseconds; the epoch (agy's "no reset yet") is none. */
function when(value) {
  const ms = typeof value === "string" ? Date.parse(value) : finite(value) ? (value > 1e12 ? value : value * 1000) : NaN;
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}
/** A failed reading. `stop`: only a person can fix it, so it is not tried again (quotaReader). */
const failed = (error, at = Date.now(), stop = false) => ({ at, meters: [], error, ...(stop ? { stop: true } : {}) });

/** Text that leaves the box: no links, emails, home folders or anything that looks like a token. */
export function scrubText(value, max = 60) {
  return String(value ?? "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[email]")
    .replace(/(?:\/home|\/Users)\/[^\s/]+|\/root(?=\/|\s|$)|[A-Za-z]:\\Users\\[^\s\\]+/g, "~")
    .replace(/[A-Za-z0-9_+/=-]{24,}/g, "[token]")
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}
/** What a helper said, for the box's own log only. */
const note = (plug, text) => say(`quota ${plug}: ${scrubText(text, 300)}`);

/**
 * One helper's reading, kept: a reading for `okMs`, a failure for `retryMs`, doubled on each failure in a row up to
 * `maxRetryMs`, and a `stop` failure until `recovered()` (a turn on the plug succeeded). Callers that ask while it is
 * being read share it, and `deadlineMs` ends a read that hangs. With `skipWhenBusy`, a box that is running a turn
 * gets the last reading instead. What it gives never carries `stop`.
 */
export function quotaReader(read, { okMs = OK_MS, retryMs = RETRY_MS, maxRetryMs = RETRY_MAX_MS, deadlineMs = 0, skipWhenBusy = false, now = Date.now } = {}) {
  let last = null;
  let misses = 0;
  let pending = null;
  const shown = (report) => {
    const { stop, ...rest } = report;
    return rest;
  };
  const fresh = () => {
    if (!last) return false;
    if (last.stop) return true;
    return now() - last.at < (last.error ? Math.min(retryMs * 2 ** Math.max(0, misses - 1), maxRetryMs) : okMs);
  };
  const reader = ({ busy = false } = {}) => {
    if (fresh()) return Promise.resolve(shown(last));
    if (busy && skipWhenBusy) return Promise.resolve(last ? shown(last) : { at: now(), meters: [], note: SAY.busy });
    if (!pending) {
      let timer;
      const late = deadlineMs ? new Promise((resolve) => (timer = setTimeout(() => resolve(failed(SAY.late, now())), deadlineMs))) : null;
      pending = Promise.race([Promise.resolve().then(read), ...(late ? [late] : [])])
        .catch(() => failed(SAY.failed, now()))
        .then((report) => {
          misses = report.error ? misses + 1 : 0;
          return (last = report);
        })
        .finally(() => {
          clearTimeout(timer);
          pending = null;
        });
    }
    return pending.then(shown);
  };
  /** A turn on the plug went well: a failure, even one that stopped the reading, is forgotten. */
  reader.recovered = () => {
    if (last?.error) {
      last = null;
      misses = 0;
    }
  };
  return reader;
}

/** Runs a helper in its own process group and kills the whole group at the deadline, whatever it does with SIGTERM. */
export function runGroup(command, args, { cwd, env, deadlineMs }) {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let done = false;
    let timer = null;
    let child;
    const kill = () => killGroup(child.pid);
    const finish = (how) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // Whatever it left behind in its group goes too.
      if (child?.pid) {
        kill();
        running.delete(child.pid);
      }
      resolve({ stdout: out, stderr: err, ...how });
    };
    try {
      child = spawn(command, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      return finish({ error });
    }
    if (child.pid) running.add(child.pid);
    child.stdout.setEncoding("utf8").on("data", (chunk) => (out = (out + chunk).slice(0, 1 << 20)));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (err = (err + chunk).slice(-8000)));
    child.on("error", (error) => finish({ error }));
    child.on("close", (code) => finish({ code }));
    timer = setTimeout(() => {
      kill();
      child.stdout.destroy();
      child.stderr.destroy();
      finish({ timedOut: true });
    }, deadlineMs);
  });
}

// ---- Claude ----

const CLAUDE_WINDOWS = { five_hour: "5h", seven_day: "7d", seven_day_opus: "7d Opus", seven_day_sonnet: "7d Sonnet" };
/** The last reading of each window, by its key: { left, resetsAt, at }. */
const claudeWindows = new Map();
/** Utilization is a fraction of the window; a value above 1 is read as a percent. */
const usedOf = (value) => (finite(value) && value >= 0 ? (value > 1 ? Math.min(value, 100) / 100 : value) : null);

/**
 * A `rate_limit_event`'s rate_limit_info, merged into what is known: each window it names with a utilization is
 * replaced; a window it names without one keeps its reading, unless its reset time moved on (a new window, so the
 * old percent is no longer known). A refused window has nothing left.
 */
export function noteClaudeLimits(info, at = Date.now()) {
  if (!info || typeof info !== "object") return;
  const given = info.unifiedWindows && typeof info.unifiedWindows === "object" && !Array.isArray(info.unifiedWindows) ? Object.entries(info.unifiedWindows) : [];
  if (typeof info.rateLimitType === "string" && !given.some(([key]) => key === info.rateLimitType)) given.push([info.rateLimitType, info]);
  for (const [key, window] of given) {
    if (!/^[a-z0-9_]{1,40}$/.test(key) || !window || typeof window !== "object") continue;
    const known = claudeWindows.get(key);
    const used = usedOf(window.utilization);
    const resetsAt = when(window.resetsAt);
    if (window.status === "rejected") claudeWindows.set(key, { left: 0, resetsAt: resetsAt ?? known?.resetsAt, at });
    else if (used !== null) claudeWindows.set(key, { left: percent(1 - used), resetsAt, at });
    else if (known && resetsAt && known.resetsAt && resetsAt > known.resetsAt) claudeWindows.set(key, { left: null, resetsAt, at });
  }
}

/** What is known of the windows now. A window whose reset time has passed is reset: its old percent is not shown. */
export async function claudeQuota(_options, now = Date.now()) {
  if (!claudeWindows.size) return { at: now, meters: [], note: SAY.claudeNone };
  const order = Object.keys(CLAUDE_WINDOWS);
  const rank = (key) => (order.includes(key) ? order.indexOf(key) : order.length);
  const meters = [...claudeWindows].sort(([a], [b]) => rank(a) - rank(b)).slice(0, MAX_METERS).map(([key, window]) => ({
    name: CLAUDE_WINDOWS[key] ?? key.replaceAll("_", " "),
    left: window.resetsAt && window.resetsAt <= now ? null : window.left,
    ...(window.resetsAt ? { resetsAt: window.resetsAt } : {})
  }));
  return { at: Math.max(...[...claudeWindows.values()].map((window) => window.at)), meters, note: SAY.claudeFrom };
}

// ---- Kiro ----

/** The data of Kiro's `/usage` command: the plan's credits, then bonus and add-on credits. */
export function kiroReport(result, at = Date.now()) {
  const data = result?.data;
  if (!result?.success || !data || typeof data !== "object") return failed(SAY.kiroNone, at);
  const credits = (name, used, limit, extra) => ({
    name: scrubText(name) || "Credits",
    left: finite(limit) && limit > 0 && finite(used) ? percent(1 - used / limit) : null,
    ...(finite(used) ? { used } : {}),
    ...(finite(limit) ? { limit } : {}),
    unit: "credits",
    ...extra
  });
  const reset = when(data.billingCycleReset);
  // Kiro gives whole days left, so the page shows the expiry as an approximate date.
  const expiry = (days) => (finite(days) ? { expiresAt: at + days * 86_400_000 } : {});
  const meters = [
    ...(Array.isArray(data.usageBreakdowns) ? data.usageBreakdowns : []).map((row) =>
      credits(row?.displayName, row?.used, row?.hasLimit === false ? undefined : row?.limit, reset ? { resetsAt: reset } : {})),
    ...[...(Array.isArray(data.bonusCredits) ? data.bonusCredits : []), ...(Array.isArray(data.addOnCredits) ? data.addOnCredits : [])]
      .map((row) => credits(row?.name ?? row?.displayName, row?.used, row?.total ?? row?.limit, expiry(row?.daysUntilExpiry)))
  ].slice(0, MAX_METERS);
  const plan = scrubText(data.planName);
  return { at, ...(plan ? { plan } : {}), meters };
}

/**
 * Opens `kiro-cli acp` the way a turn does (its own throwaway home, this machine's key) and asks `/usage`, all within
 * one deadline: past it the helper's process group is stopped.
 */
export async function kiroQuota(key, deadlineMs = KIRO_DEADLINE_MS) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "acp-box-")));
  let conn = null;
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    void conn?.close(0);
  }, deadlineMs);
  try {
    const work = join(home, "work");
    await mkdir(work, { mode: 0o700 });
    const run = { home, work, key, system: "", model: "auto", tool: null };
    await kiro.setup(run);
    conn = new AcpConnection(kiro.launch(run), {}).start();
    if (conn.child?.pid) running.add(conn.child.pid);
    await conn.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: "acp-box", version: "1" } }, deadlineMs);
    const { sessionId } = await conn.request("session/new", { cwd: work, mcpServers: [] }, deadlineMs);
    const report = kiroReport(await conn.request("_kiro.dev/commands/execute", { sessionId, command: { command: "usage", args: {} } }, deadlineMs));
    if (report.error) note("kiro", "no usage data in the answer");
    return report;
  } catch (error) {
    const said = `${error?.message ?? error} ${conn?.stderr ?? ""}`;
    note("kiro", key ? said.split(key).join("[key]") : said);
    if (late || /timed out/.test(said)) return failed(SAY.kiroLate);
    if (/\b(?:401|403)\b|unauthori[sz]ed|access ?denied|invalid (?:api )?key|not logged in|log ?in required|expired token/i.test(said)) return failed(SAY.kiroAuth, Date.now(), true);
    return failed(SAY.kiroNone);
  } finally {
    clearTimeout(timer);
    await conn?.close(1000);
    if (conn?.child?.pid) running.delete(conn.child.pid);
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
}

// ---- agy ----

const AGY_WINDOWS = { "5h": "5h", weekly: "7d" };

/** What agy said that went wrong, as one of the fixed sentences, and whether only a person can fix it. */
function agyTrouble(said, at) {
  if (/Authentication required|not signed in|not logged in|log ?in required/i.test(said)) return failed(SAY.agySignedOut, at, true);
  if (/verify your account|not eligible|eligibility/i.test(said)) return failed(SAY.agyVerify, at, true);
  if (/PERMISSION_DENIED|\b403\b/.test(said)) return failed(SAY.agyDenied, at, true);
  return failed(SAY.agyNone, at);
}

/**
 * The output of `agy -p /usage --output-format json`: per group of models, its 5-hour and weekly buckets. `spent` is
 * set when agy ran a model turn for it (num_turns above 0); a reply of another shape is only a failed reading.
 */
export function agyReport(output, at = Date.now()) {
  const text = String(output ?? "").trim();
  let parsed = null;
  if (text.startsWith("{")) {
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON after all: read as text below.
    }
  }
  if (parsed && finite(parsed.num_turns) && parsed.num_turns > 0) return { ...failed(SAY.agyTurn, at, true), spent: true };
  const groups = parsed?.status !== "ERROR" && parsed?.command?.name === "usage" ? parsed.command.data?.groups : null;
  if (!Array.isArray(groups)) return agyTrouble(parsed ? `${parsed.error ?? ""}` : text, at);
  const meters = groups.flatMap((group) => (Array.isArray(group?.buckets) ? group.buckets : []).map((bucket) => ({
    name: `${scrubText(group?.name, 40) || "agy"} · ${AGY_WINDOWS[bucket?.window] ?? (scrubText(bucket?.window ?? bucket?.name, 16) || "?")}`,
    left: percent(bucket?.remaining_fraction),
    ...(when(bucket?.reset_time) ? { resetsAt: when(bucket.reset_time) } : {})
  }))).slice(0, MAX_METERS);
  return { at, meters };
}

const versionOf = (text) => String(text).match(/(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number) ?? null;
function older(version, than) {
  const at = version.findIndex((part, i) => part !== than[i]);
  return at >= 0 && version[at] < than[at];
}

async function spentOn(version) {
  if (!stateDir) return false;
  try {
    return JSON.parse(await readFile(join(stateDir, AGY_STATE), "utf8"))?.noUsage === version;
  } catch {
    return false;
  }
}

/**
 * Reads agy's quota as the box's own user. First, for free, its version: an agy older than AGY_MIN_VERSION, or a
 * version that once sent /usage to the model (kept in the config folder), is not asked.
 */
export async function agyQuota({ bin = process.env.AGY_BIN || "agy", deadlineMs = AGY_DEADLINE_MS } = {}) {
  const env = agyEnv(process.env.HOME || homedir());
  const cwd = await mkdtemp(join(tmpdir(), "acp-box-"));
  try {
    // As long as the box's own check of it (engines.mjs): agy off a cold disk takes a while, and late is not missing.
    const asked = await runGroup(bin, ["--version"], { cwd, env, deadlineMs });
    if (asked.timedOut) return failed(SAY.agyLate);
    if (asked.error || asked.code !== 0) return failed(SAY.agyMissing);
    // Some builds print it on stderr. One that cannot be read is not called old: it is only not asked, this time.
    const parts = versionOf(`${asked.stdout}\n${asked.stderr}`);
    if (!parts) {
      note("agy", `no version in: ${`${asked.stdout} ${asked.stderr}`.trim().slice(0, 200)}`);
      return failed(SAY.agyVersion);
    }
    if (older(parts, AGY_MIN_VERSION)) return failed(SAY.agyOld, Date.now(), true);
    const version = parts.join(".");
    if (await spentOn(version)) return failed(SAY.agyTurn, Date.now(), true);
    const ran = await runGroup(bin, ["-p", "/usage", "--output-format", "json"], { cwd, env, deadlineMs });
    const output = `${ran.stdout}`.trim() || `${ran.stderr}`.trim();
    const report = agyReport(output);
    // An agy that is not signed in prints its sign-in link and waits for a browser; the deadline ends it. One that
    // printed its whole answer but was held open (a child keeping the pipes) still gave that answer.
    if (ran.timedOut && report.error && !report.spent && !/Authentication required/i.test(output)) {
      note("agy", "no answer to /usage in time");
      return failed(SAY.agyLate);
    }
    if (report.error) note("agy", output.slice(0, 600));
    if (report.spent) {
      if (stateDir) await writePrivate(stateDir, AGY_STATE, { noUsage: version }).catch(() => {});
      const { spent, ...rest } = report;
      return rest;
    }
    return report;
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

// ---- Codex ----

/** One rate-limit window's label from its length: the short one is the 5-hour window, the long one the weekly. */
function codexWindowName(minutes) {
  if (!finite(minutes)) return null;
  return minutes <= 6 * 60 ? "5h" : minutes <= 8 * 24 * 60 ? "7d" : `${Math.round(minutes / 60)}h`;
}

/**
 * The one place that reads the shape of an `account/rateLimits/read` answer (app-server protocol v2): per window a
 * used percent and when it resets (seconds). `rateLimits` may also carry a plan type. Snake_case spellings of the
 * same fields are read too, so a protocol rename degrades to "could not report" instead of wrong numbers.
 */
export function codexReport(payload, at = Date.now()) {
  const limits = payload?.rateLimits ?? payload?.rate_limits ?? payload;
  if (!limits || typeof limits !== "object") return failed(SAY.codexNone, at);
  const meters = [];
  for (const [slot, fallback] of [["primary", "5h"], ["secondary", "7d"]]) {
    const window = limits[slot];
    if (!window || typeof window !== "object") continue;
    const used = window.usedPercent ?? window.used_percent;
    const minutes = window.windowDurationMins ?? window.window_duration_mins;
    const resets = when(window.resetsAt ?? window.resets_at);
    meters.push({
      name: codexWindowName(minutes) ?? fallback,
      left: finite(used) ? percent(1 - Math.min(100, Math.max(0, used)) / 100) : null,
      ...(resets ? { resetsAt: resets } : {})
    });
  }
  if (!meters.length) return failed(SAY.codexNone, at);
  const plan = scrubText(limits.planType ?? limits.plan_type);
  return { at, ...(plan ? { plan } : {}), meters: meters.slice(0, MAX_METERS) };
}

/**
 * Asks `codex app-server --stdio` (the box user's own sign-in, a throwaway working folder) for the account's
 * rate-limit windows: initialize, then `account/rateLimits/read`, all within one deadline; past it the app
 * server's process group is stopped. No model turn is started.
 */
export async function codexQuota({ bin = process.env.CODEX_BIN || "codex", deadlineMs = CODEX_DEADLINE_MS } = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "acp-box-"));
  let conn = null;
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    void conn?.close(0);
  }, deadlineMs);
  try {
    conn = new AcpConnection(
      { command: bin, args: ["app-server", "--stdio"], env: { ...codexEnv(process.env.HOME || homedir()), CODEX_HOME: realCodexHome() }, cwd },
      {}
    ).start();
    if (conn.child?.pid) running.add(conn.child.pid);
    await conn.request("initialize", { clientInfo: { name: "acp-box", version: "1" }, capabilities: {} }, deadlineMs);
    conn.notify("initialized", {});
    const payload = await conn.request("account/rateLimits/read", {}, deadlineMs);
    const report = codexReport(payload);
    // The answer's shape goes to the box's own log (scrubbed by note), so an unverified shape can be fixed from the log.
    if (report.error) note("codex", `no rate-limit windows in the answer: ${JSON.stringify(payload)?.slice(0, 600)}`);
    return report;
  } catch (error) {
    const said = `${error?.message ?? error} ${conn?.stderr ?? ""}`;
    note("codex", said);
    if (late || /timed out/.test(said)) return failed(SAY.codexLate);
    if (/not logged in|log ?in required|unauthori[sz]ed|\b401\b|no such file|ENOENT/i.test(said)) {
      return /ENOENT|no such file/i.test(said) ? failed(SAY.codexMissing) : failed(SAY.codexSignedOut, Date.now(), true);
    }
    return failed(SAY.codexNone);
  } finally {
    clearTimeout(timer);
    await conn?.close(1000);
    if (conn?.child?.pid) running.delete(conn.child.pid);
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

/** For tests: forget the last Claude readings. */
export function resetQuota() {
  claudeWindows.clear();
}
