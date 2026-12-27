// The Codex plug of the ACP box: how to start `codex exec` and what to set up around it.
//
// Codex has no ACP mode, so during a turn it is driven by codex-turn.mjs, whose CodexSession extends the ACP
// Session (session.mjs) and overrides only how a process is started and read: one `codex exec --json` process
// per reply segment, resuming the thread id it reports. The plug's own parts stay the same shape as the ACP
// plugs: problem(turn), a per-session home (here CODEX_HOME, with the box user's own auth.json linked in and
// this session's config.toml beside it), launch args, and the resident's MCP server as the only MCP server.
//
// The box machine is the sandbox (docs/claude-box.md): codex runs with
// --dangerously-bypass-approvals-and-sandbox, like agy's --dangerously-skip-permissions, in a throwaway
// work folder. No permission prompts, no extra isolation code.
import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { SEARCH_TOOL, TOOL_SERVER } from "../tools.mjs";

// Model ids the box passes on: no leading dash, so one can never be read as a flag. `default` asks Codex
// for the model its own config names (no -m at all).
export const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// Only what codex-cli needs from the machine's own environment (and, behind a proxy, its proxy settings).
const PASSED = ["PATH", "LANG", "TZ", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"];

/**
 * Where this machine's own codex sign-in and config live: $CODEX_HOME when set, else ~/.codex. The one place
 * that decides it, so the session link, the login check and the quota read all look at the same folder.
 */
export function realCodexHome(parent = process.env) {
  return parent.CODEX_HOME || join(parent.HOME || homedir(), ".codex");
}

/** The environment of one codex run: this session's CODEX_HOME (its config and sessions), its MCP token, nothing else. */
export function codexEnv(home, mcpToken = "", parent = process.env) {
  const env = { HOME: home, CODEX_HOME: home, NO_COLOR: "1", ...(mcpToken ? { AELIOS_RESIDENT_MCP_TOKEN: mcpToken } : {}) };
  for (const name of PASSED) if (parent[name]) env[name] = parent[name];
  return env;
}

/**
 * The config.toml of one run: the resident's MCP server over HTTP with its token read from the environment
 * and a tool timeout at least as long as the box waits for the resident's results, plus the sandbox/approval
 * defaults for exec, and Codex's own web search, live or not at all (left out, it would be on). Written into the
 * session's CODEX_HOME, never the box user's.
 */
export function configToml(tool, timeoutSec = 600, search = false) {
  const lines = ['approval_policy = "never"', 'sandbox_mode = "danger-full-access"', `web_search = "${search ? "live" : "disabled"}"`, ""];
  if (tool) lines.push(`[mcp_servers.${TOOL_SERVER}]`, `url = ${JSON.stringify(tool.url)}`, 'bearer_token_env_var = "AELIOS_RESIDENT_MCP_TOKEN"', `tool_timeout_sec = ${Math.ceil(timeoutSec)}`, "");
  return lines.join("\n");
}

/** The command line of one reply: `codex exec --json`, optionally resuming a thread, optionally with a model. */
export function codexArgs({ model, threadId }) {
  const args = ["exec", "--json", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox"];
  if (model && model !== "default") args.push("-m", model);
  if (threadId) args.push("resume", threadId);
  args.push("-"); // the prompt comes on stdin, however long the seeded conversation is
  return args;
}

/**
 * Links this machine's own codex sign-in into a session home (auth.json only; a token refresh written in place
 * goes through the link). What it returns is what reclaimAuth needs later: the real file, and what it was when
 * linked. Null when nothing was linked.
 */
export async function linkAuth(home, realHome = realCodexHome()) {
  const real = join(realHome, "auth.json");
  try {
    await symlink(real, join(home, "auth.json"));
  } catch {
    // Already linked, or the home is gone: nothing to reclaim later.
    return null;
  }
  // No sign-in on this machine leaves a dangling link: the engine check and the turn's own error say so.
  const seen = await lstat(real).catch(() => null);
  return { real, seen: seen?.isFile() ? { ino: seen.ino, mtimeMs: seen.mtimeMs, size: seen.size } : null };
}

const reclaimLocks = new Map();

async function reclaimAuthOnce(home, linked, log) {
  const local = join(home, "auth.json");
  const here = await lstat(local).catch(() => null);
  if (!here || here.isSymbolicLink()) return;
  if (!here.isFile()) return void log("the session's auth.json is no longer a link or a file; the machine's sign-in was left as it is");
  const now = await lstat(linked.real).catch(() => null);
  const same = now?.isFile() && linked.seen && now.ino === linked.seen.ino && now.mtimeMs === linked.seen.mtimeMs && now.size === linked.seen.size;
  if (!same) return void log("the session refreshed its sign-in apart from the machine's auth.json, which changed meanwhile; the machine's was left as it is");
  let text;
  try {
    text = await readFile(local, "utf8");
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
  } catch {
    return void log("the session's refreshed sign-in is not a whole auth.json; the machine's was left as it is");
  }
  const temp = join(dirname(linked.real), `.auth.json.acp-box-${randomBytes(6).toString("hex")}`);
  try {
    await writeFile(temp, text, { flag: "wx", mode: 0o600 });
    await rename(temp, linked.real);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    return void log(`the session's refreshed sign-in could not be written back (${error?.code ?? "error"}); the machine's was left as it is`);
  }
  log("the session's refreshed sign-in replaced its auth.json link; it was written back to the machine's auth.json");
}

/**
 * At a session's end, before its home goes: if codex replaced the auth.json link with a file of its own (a
 * refresh written to a temporary file and renamed over the link), that refreshed sign-in is written back over
 * the machine's own auth.json, atomically (a temporary file beside it, mode 0600, renamed). Only when the real
 * file is still exactly the one that was linked: one changed meanwhile (another session's write-back, a new
 * `codex login`) is newer than this session knows, and is left alone. A copy that is not a whole JSON object is
 * never written. Each outcome is one log line; the contents never are.
 */
export async function reclaimAuth(home, linked, log = (line) => console.log(`codex: ${line}`)) {
  if (!home || !linked?.real) return;
  const key = linked.real;
  const previous = reclaimLocks.get(key) ?? Promise.resolve();
  const run = () => reclaimAuthOnce(home, linked, log);
  const current = previous.then(run, run).finally(() => {
    if (reclaimLocks.get(key) === current) reclaimLocks.delete(key);
  });
  reclaimLocks.set(key, current);
  return current;
}

/** Writes one run's config.toml into its CODEX_HOME. */
export async function writeConfig(home, tool, timeoutSec, search) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(join(home, "config.toml"), configToml(tool, timeoutSec, search), { mode: 0o600 });
}

/**
 * Where Codex's own image tool saves what it draws: <CODEX_HOME>/generated_images/<thread id>/<name>.png, inside
 * the session's home and not the work folder, and its exec events do not name the file (seen on codex-cli 0.171.0).
 * Only this folder: the rest of CODEX_HOME (skills/, plugins/, cache/) holds pictures of its own that are not drawings.
 */
export function generatedImages(home) {
  return join(home, "generated_images");
}

export default {
  name: "codex",
  excludeTools: new Set([SEARCH_TOOL]),
  // The box looks there for new pictures after each reply, and reads them only from there or the work folder (pictures.mjs).
  pictureScanDirs: ({ home }) => (home ? [generatedImages(home)] : []),
  pictureDirs: ({ home }) => (home ? [generatedImages(home)] : []),
  problem(turn) {
    if (typeof turn.model !== "string" || !MODEL_PATTERN.test(turn.model)) return "model is missing or not a valid Codex model id";
    return null;
  }
};
