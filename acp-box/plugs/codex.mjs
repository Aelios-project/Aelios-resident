// The Codex plug of the ACP box: how to start `codex exec` and what to set up around it.
//
// Codex has no ACP mode, so this plug is not a Session plug (session.mjs): codex-turn.mjs runs one
// `codex exec --json` process per reply segment and resumes the thread id it reports. The parts shared with
// the ACP plugs stay the same shape: problem(turn), a per-session home (here CODEX_HOME, with the box user's
// own auth.json linked in and this session's config.toml beside it), launch args, and the resident's MCP
// server as the only configured MCP server.
//
// The box machine is the sandbox (docs/claude-box.md): codex runs with
// --dangerously-bypass-approvals-and-sandbox, like agy's --dangerously-skip-permissions, in a throwaway
// work folder. No permission prompts, no extra isolation code.
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { TOOL_SERVER } from "../tools.mjs";

// Model ids the box passes on: no leading dash, so one can never be read as a flag. `default` asks Codex
// for the model its own config names (no -m at all).
export const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// Only what codex-cli needs from the machine's own environment (and, behind a proxy, its proxy settings).
const PASSED = ["PATH", "LANG", "TZ", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"];

/** The environment of one codex run: this session's CODEX_HOME (its config and sessions), its MCP token, nothing else. */
export function codexEnv(home, mcpToken = "", parent = process.env) {
  const env = { HOME: home, CODEX_HOME: home, NO_COLOR: "1", ...(mcpToken ? { AELIOS_RESIDENT_MCP_TOKEN: mcpToken } : {}) };
  for (const name of PASSED) if (parent[name]) env[name] = parent[name];
  return env;
}

/**
 * The config.toml of one run: the resident's MCP server over HTTP with its token read from the environment,
 * and the sandbox/approval defaults for exec. Written into the session's CODEX_HOME, never the box user's.
 */
export function configToml(tool) {
  const lines = ['approval_policy = "never"', 'sandbox_mode = "danger-full-access"', ""];
  if (tool) lines.push(`[mcp_servers.${TOOL_SERVER}]`, `url = ${JSON.stringify(tool.url)}`, 'bearer_token_env_var = "AELIOS_RESIDENT_MCP_TOKEN"', "");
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

/** Links this machine's own codex sign-in into a session home (auth.json only; token refreshes write through the link). */
export async function linkAuth(home, realHome = join(homedir(), ".codex")) {
  try {
    await symlink(join(realHome, "auth.json"), join(home, "auth.json"));
  } catch {
    // No sign-in on this machine (or already linked): the engine check and the turn's own error say so.
  }
}

/** Writes one run's config.toml into its CODEX_HOME. */
export async function writeConfig(home, tool) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(join(home, "config.toml"), configToml(tool), { mode: 0o600 });
}

export default {
  name: "codex",
  problem(turn) {
    if (typeof turn.model !== "string" || !MODEL_PATTERN.test(turn.model)) return "model is missing or not a valid Codex model id";
    return null;
  }
};
