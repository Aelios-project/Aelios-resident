// Google Antigravity keeps its native agent loop and uses the box user's existing sign-in.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { TOOL_SERVER } from "../tools.mjs";

export const AGENT_NAME = "resident";
export const AGENT_FILE = `.agents/agents/${AGENT_NAME}.md`;
// generate_image draws with Google's image model; what it saves goes back to the chat (pictures.mjs).
export const AGENT_TOOLS = ["search_web", "read_file", "write_file", "edit_file", "run_command", "generate_image"];

export const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
export const EXCLUDED_TOOLS = new Set([
  "web_search", "web_fetch", "http_request", "read_attached_file", "read_attached_picture",
  "read", "write", "edit", "delete", "ls", "grep"
]);
const PASSED = [
  "PATH", "LANG", "TZ", "USER", "LOGNAME", "SHELL", "TMPDIR",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME",
  "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"
];

export function agyEnv(home, parent = process.env) {
  const env = { HOME: home, NO_COLOR: "1" };
  for (const name of PASSED) if (parent[name]) env[name] = parent[name];
  return env;
}

export function agyArgs() {
  // This mode enables HTTP MCP in session/new, before the first prompt.
  return ["acp", "--process-per-session", "--dangerously-skip-permissions", "--disable-telemetry", "--agent", AGENT_NAME];
}

export function agentMarkdown(system) {
  return [
    "---",
    `name: ${AGENT_NAME}`,
    "description: The resident.",
    "excludeDefaultComponents: true",
    "tools:",
    ...AGENT_TOOLS.map((name) => `  - ${name}`),
    "---",
    "",
    String(system ?? "")
  ].join("\n");
}

export function mcpConfig(tool) {
  return { mcpServers: { [TOOL_SERVER]: { url: tool.url } } };
}

export function pickPermission(params) {
  const options = Array.isArray(params?.options) ? params.options : [];
  const choice = options.find((opt) => opt?.kind === "allow_always")
    ?? options.find((opt) => opt?.kind === "allow_once")
    ?? options.find((opt) => typeof opt?.kind === "string" && opt.kind.startsWith("allow"))
    ?? options.find((opt) => !opt?.kind && /^allow\b|^allow_/i.test(String(opt?.optionId ?? opt?.id ?? opt?.name ?? "")));
  const optionId = choice?.optionId ?? choice?.id;
  return { outcome: typeof optionId === "string" && optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } };
}

const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
const EFFORT_SUFFIX = /-(?:none|minimal|low|medium|high|xhigh|max|ultra)$/i;

function modelIds(models) {
  const available = models?.availableModels;
  return Array.isArray(available) ? available.map((item) => item?.modelId).filter((id) => typeof id === "string" && id) : [];
}

/** A model with an explicit level is already complete. For a base ID, choose a level agy advertises. */
export function resolveModel(created, { model, effort }) {
  const requested = typeof effort === "string" ? effort.trim().toLowerCase() : "";
  const chosen = model && model !== "default" ? model : null;
  if (!EFFORTS.includes(requested) || (chosen && EFFORT_SUFFIX.test(chosen))) return chosen;

  const available = modelIds(created?.models);
  if (chosen && available.includes(chosen)) return chosen;
  const current = created?.models?.currentModelId;
  const base = chosen ?? (typeof current === "string" ? current.replace(EFFORT_SUFFIX, "") : "");
  if (!base) return null;
  if (!available.length) return `${base}-${requested}`;

  const prefix = `${base.toLowerCase()}-`;
  const ids = new Map(available.map((id) => [id.toLowerCase(), id]));
  const levels = EFFORTS.filter((level) => ids.has(`${prefix}${level}`));
  const wanted = requested === "minimal" && !levels.includes("minimal") ? "low" : requested;
  const rank = EFFORTS.indexOf(wanted);
  const level = levels.findLast((value) => EFFORTS.indexOf(value) <= rank) ?? levels[0];
  return level ? ids.get(`${prefix}${level}`) : chosen;
}

export default {
  name: "agy",
  realHome: true,
  mcpPathSecret: true,
  acceptsFiles: true,
  excludeTools: EXCLUDED_TOOLS,
  problem({ model, effort }) {
    if (typeof model !== "string" || !MODEL_PATTERN.test(model)) return "model is missing or not a valid agy model id";
    if (effort !== undefined && effort !== "" && (typeof effort !== "string" || !/^[a-z]{3,10}$/.test(effort))) {
      return "effort is not a valid agy reasoning level";
    }
    return null;
  },
  async setup({ work, system, tool }) {
    const agent = join(work, AGENT_FILE);
    await mkdir(dirname(agent), { recursive: true, mode: 0o700 });
    await writeFile(agent, agentMarkdown(system), { mode: 0o600 });
    if (tool) {
      await writeFile(join(work, ".agents", "mcp_config.json"), JSON.stringify(mcpConfig(tool), null, 2), { mode: 0o600 });
    }
  },
  launch({ home, work }) {
    return { command: process.env.AGY_BIN || "agy", args: agyArgs(), env: agyEnv(home), cwd: work };
  },
  mcpServers(tool) {
    return tool ? [{ name: TOOL_SERVER, type: "http", url: tool.url, headers: [] }] : [];
  },
  async configureSession(conn, created, turn) {
    const target = resolveModel(created, turn);
    if (!target) return;
    const { sessionId, configOptions, models } = created;
    // agy models lists full IDs with thinking levels. The config picker also exposes base model IDs.
    if (modelIds(models).includes(target)) {
      if (models.currentModelId !== target) await conn.request("session/set_model", { sessionId, modelId: target }, 15_000);
      return;
    }
    const option = Array.isArray(configOptions) && configOptions.find((opt) => opt?.category === "model" || opt?.id === "model");
    if (option) {
      if (option.currentValue !== target) await conn.request("session/set_config_option", { sessionId, configId: option.id, value: target }, 15_000);
      return;
    }
    if (models && typeof models === "object" && models.currentModelId !== target) {
      await conn.request("session/set_model", { sessionId, modelId: target }, 15_000);
    }
  },
  permission: pickPermission,
  credits: () => null
};
