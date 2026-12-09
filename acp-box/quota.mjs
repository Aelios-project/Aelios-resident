// What each helper has left, read on this machine without spending any of it. The resident asks (link.mjs, a
// `{ t: "quota" }` frame) when its usage page opens; the box answers with one report per plug it serves:
//   { at, plan?, note?, error?, meters: [{ name, left, used?, limit?, unit?, resetsAt?, expiresAt? }] }
// `left` is the percent still there (0-100) or null; times are milliseconds. A helper with no way to tell gives no
// meters and says why in `error` (or `note`); nothing is guessed.
//
//   claude  Claude Code reports the plan's windows (5 hours, 7 days) in a `rate_limit_event` on every turn, read from
//           the answer's own headers; the box keeps the last one (claude/run.mjs). The claude.ai usage endpoint is not
//           asked: it wants the user:profile scope, and a setup token has only user:inference.
//   kiro    `kiro-cli acp` answers its `/usage` command (`_kiro.dev/commands/execute`) in a session with no prompt.
//   agy     `agy -p /usage --output-format json` answers from the account's quota summary, with no model turn.
// The two that start a helper keep their answer for QUOTA_MS, so opening the page often costs nothing more.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { AcpConnection, PROTOCOL_VERSION } from "./acp.mjs";
import { agyEnv } from "./plugs/agy.mjs";
import kiro from "./plugs/kiro.mjs";

export const QUOTA_MS = 5 * 60_000;
const ASK_MS = 45_000;
const MAX_METERS = 12;

const finite = (value) => typeof value === "number" && Number.isFinite(value);
const percent = (fraction) => (finite(fraction) ? Math.round(Math.min(1, Math.max(0, fraction)) * 1000) / 10 : null);
/** A time the helper gave (ISO text or seconds), as milliseconds; the epoch (agy's "no reset yet") is none. */
function when(value, unit = "s") {
  const ms = typeof value === "string" ? Date.parse(value) : finite(value) ? value * (unit === "s" ? 1000 : 1) : NaN;
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}
const failed = (error, at = Date.now()) => ({ at, meters: [], error: String(error).slice(0, 140) });

/** One reading kept for `ms`; callers that ask while it is being read share it. Failures are kept too. */
export function cached(read, ms = QUOTA_MS, now = Date.now) {
  let last = null;
  let pending = null;
  return () => {
    if (last && now() - last.at < ms) return Promise.resolve(last);
    pending ??= read()
      .catch((error) => failed(error?.message ?? error, now()))
      .then((report) => (last = report))
      .finally(() => (pending = null));
    return pending;
  };
}

// ---- Claude ----

const CLAUDE_WINDOWS = { five_hour: "5h", seven_day: "7d", seven_day_opus: "7d Opus", seven_day_sonnet: "7d Sonnet" };
let claudeSeen = null;

/** The windows of a `rate_limit_event`'s rate_limit_info (utilization is a fraction of the window used). */
export function claudeReport(info, at = Date.now()) {
  const windows = info?.unifiedWindows && typeof info.unifiedWindows === "object" ? Object.entries(info.unifiedWindows)
    : info?.rateLimitType ? [[info.rateLimitType, info]] : [];
  const meters = windows.filter(([, window]) => window && typeof window === "object").slice(0, MAX_METERS).map(([key, window]) => ({
    name: CLAUDE_WINDOWS[key] ?? key.replaceAll("_", " "),
    left: window.status === "rejected" ? 0 : finite(window.utilization) ? percent(1 - window.utilization) : null,
    ...(when(window.resetsAt) ? { resetsAt: when(window.resetsAt) } : {})
  }));
  return { at, meters, note: "From the last Claude turn on this box" };
}

/** claude/run.mjs hands every `rate_limit_event` here. */
export function noteClaudeLimits(info, at = Date.now()) {
  if (info && typeof info === "object") claudeSeen = claudeReport(info, at);
}

export async function claudeQuota() {
  return claudeSeen ?? { at: Date.now(), meters: [], note: "No Claude turn on this box since it started: the limits show after the next one" };
}

// ---- Kiro ----

/** The data of Kiro's `/usage` command: the plan's credits, then bonus and add-on credits. */
export function kiroReport(result, at = Date.now()) {
  const data = result?.data;
  if (!result?.success || !data || typeof data !== "object") return failed("Kiro did not report its usage", at);
  const credits = (name, used, limit, extra) => ({
    name: String(name || "Credits").slice(0, 60),
    left: finite(limit) && limit > 0 && finite(used) ? percent(1 - used / limit) : null,
    ...(finite(used) ? { used } : {}),
    ...(finite(limit) ? { limit } : {}),
    unit: "credits",
    ...extra
  });
  const reset = when(data.billingCycleReset, "ms");
  const expiry = (days) => (finite(days) ? { expiresAt: at + days * 86_400_000 } : {});
  const meters = [
    ...(Array.isArray(data.usageBreakdowns) ? data.usageBreakdowns : []).map((row) =>
      credits(row?.displayName, row?.used, row?.hasLimit === false ? undefined : row?.limit, reset ? { resetsAt: reset } : {})),
    ...[...(Array.isArray(data.bonusCredits) ? data.bonusCredits : []), ...(Array.isArray(data.addOnCredits) ? data.addOnCredits : [])]
      .map((row) => credits(row?.name ?? row?.displayName, row?.used, row?.total ?? row?.limit, expiry(row?.daysUntilExpiry)))
  ].slice(0, MAX_METERS);
  return { at, ...(typeof data.planName === "string" ? { plan: data.planName.slice(0, 60) } : {}), meters };
}

/** Opens `kiro-cli acp` the way a turn does (its own throwaway home, this machine's key) and asks `/usage`. */
export async function kiroQuota(key, timeoutMs = ASK_MS) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "acp-box-")));
  let conn = null;
  try {
    const work = join(home, "work");
    await mkdir(work, { mode: 0o700 });
    const run = { home, work, key, system: "", model: "auto", tool: null };
    await kiro.setup(run);
    conn = new AcpConnection(kiro.launch(run), {}).start();
    await conn.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: "acp-box", version: "1" } }, timeoutMs);
    const { sessionId } = await conn.request("session/new", { cwd: work, mcpServers: [] }, timeoutMs);
    return kiroReport(await conn.request("_kiro.dev/commands/execute", { sessionId, command: { command: "usage", args: {} } }, timeoutMs));
  } catch (error) {
    // What kiro-cli says may carry the key back; only a fixed line leaves the box.
    return failed(/timed out/.test(error?.message) ? "Kiro did not answer /usage in time" : "Kiro could not report its usage");
  } finally {
    await conn?.close(1000);
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
}

// ---- agy ----

const AGY_WINDOWS = { "5h": "5h", weekly: "7d" };
// Set once an agy answers /usage with a model turn: it is not asked again, so the page never spends its quota.
let agyNoUsage = false;

/** One line of what agy said, without its links (a sign-in or verification link is not passed on). */
const agySaid = (text) => `agy: ${String(text).split(/\n\s*\n/)[0].replace(/https?:\/\/\S+/g, "").replace(/^\s*error:\s*/i, "").replace(/\s+/g, " ").trim().slice(0, 130) || "error"}`;

/** The JSON of `agy -p /usage --output-format json`: per group of models, its 5-hour and weekly buckets. */
export function agyReport(output, at = Date.now()) {
  const text = String(output).trim();
  if (/Authentication required/i.test(text) && !text.startsWith("{")) return failed("Not signed in to agy: run agy acp --login on the box machine", at);
  if (!text.startsWith("{")) return failed(text ? agySaid(text) : "agy gave no usage", at);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return failed("agy gave no usage", at);
  }
  if (parsed?.status === "ERROR" || typeof parsed?.error === "string") return failed(agySaid(parsed.error ?? "error"), at);
  if (parsed?.command?.name !== "usage" || (finite(parsed.num_turns) && parsed.num_turns > 0)) {
    agyNoUsage = true;
    return failed("This agy does not answer /usage without a model turn; update agy", at);
  }
  const groups = Array.isArray(parsed.command.data?.groups) ? parsed.command.data.groups : [];
  const meters = groups.flatMap((group) => (Array.isArray(group?.buckets) ? group.buckets : []).map((bucket) => ({
    name: `${String(group?.name ?? "agy").slice(0, 40)} · ${AGY_WINDOWS[bucket?.window] ?? String(bucket?.window ?? bucket?.name ?? "").slice(0, 16)}`,
    left: percent(bucket?.remaining_fraction),
    ...(when(bucket?.reset_time) ? { resetsAt: when(bucket.reset_time) } : {})
  }))).slice(0, MAX_METERS);
  return { at, meters };
}

export function agyQuota(bin = process.env.AGY_BIN || "agy", timeoutMs = ASK_MS) {
  if (agyNoUsage) return Promise.resolve(failed("This agy does not answer /usage without a model turn; update agy"));
  return mkdtemp(join(tmpdir(), "acp-box-")).then((cwd) => new Promise((resolve) => {
    // An agy that is not signed in waits for a browser; the timeout ends it.
    execFile(bin, ["-p", "/usage", "--output-format", "json"], { cwd, env: agyEnv(process.env.HOME || homedir()), timeout: timeoutMs, maxBuffer: 1 << 20 }, (error, stdout, stderr) => {
      const output = `${stdout}`.trim() || `${stderr}`.trim();
      const waited = error?.killed && !/Authentication required/i.test(output);
      resolve(waited ? failed("agy did not answer /usage in time") : error?.code === "ENOENT" ? failed("agy is not installed on this machine") : agyReport(output));
    });
  }).finally(() => rm(cwd, { recursive: true, force: true }).catch(() => {})));
}

/** For tests: forget what was learned about this agy and the last Claude turn. */
export function resetQuota() {
  agyNoUsage = false;
  claudeSeen = null;
}
