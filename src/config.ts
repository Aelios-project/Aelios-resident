// Settings changed on the web door instead of in Cloudflare's dashboard. A value saved there wins; an empty
// one falls back to the Worker's variable or secret of the same name, then to the code's default (README).
// Only the web door's own key, WEB_KEY, has to be in Cloudflare. A bot token saved here is connected from here, and
// the Telegram webhook secret it needs is made by the resident and kept with these settings, never shown.

import { MAX_HEARTBEATS } from "./prompts";
import { LETTER_KEEP_TOKENS } from "./fold";
import { quietHoursProblem } from "./quiet-hours";
import { EFFORTS } from "./thinking";
import { VOICE_PROVIDERS, VOICE_REPLIES } from "./voice";

type Kind = "text" | "secret" | "choice";

type Field = {
  key: keyof Env & string;
  kind: Kind;
  choices?: readonly string[];
  /** Offers the settings page's one-time "apply to all residents" copy. The value stays per-resident. */
  applyAll?: boolean;
  /** Why a value cannot be saved, or null when it can. */
  check?: (value: string) => string | null;
};

const address = (value: string) => {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:" ? null : "需以 https:// 开头";
  } catch {
    return "网址无效";
  }
};

const timeZone = (value: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return null;
  } catch {
    return "时区无效，格式如 Asia/Singapore";
  }
};

const letterThreshold = (value: string) =>
  Number.isSafeInteger(Number(value)) && Number(value) > LETTER_KEEP_TOKENS ? null : `请填写大于 ${LETTER_KEEP_TOKENS} 的整数`;
const times = (value: string) =>
  /^(on|off)$/i.test(value) || (/^\d+$/.test(value) && Number(value) <= MAX_HEARTBEATS) ? null : `请填写 0 到 ${MAX_HEARTBEATS} 的整数，0 为关闭`;
const minutes = (value: string) => (value.toLowerCase() === "off" || (Number.isFinite(Number(value)) && Number(value) >= 0) ? null : "请填写分钟数，或 off");
const plays = (value: string) => (/^\d{1,4}$/.test(value) ? null : "请填写 0 到 9999 的整数，0 为关闭");
const outputFloor = (value: string) =>
  value.toLowerCase() === "off" || (Number.isSafeInteger(Number(value)) && Number(value) >= 256 && Number(value) <= 65536)
    ? null
    : "请填写 256 到 65536 的整数，或 off";

export const FIELDS: readonly Field[] = [
  { key: "RESIDENT_NAME", kind: "text", check: (value) => (value.length <= 20 ? null : "名称最多 20 个字") },
  { key: "WEB_PUSH", kind: "choice", choices: ["on", "always", "off"] },
  { key: "AI_GATEWAY_ID", kind: "text", applyAll: true },
  { key: "AELIOS_URL", kind: "text", check: address },
  { key: "AELIOS_API_KEY", kind: "secret" },
  { key: "AELIOS_NAMESPACE", kind: "text" },
  { key: "AELIOS_IDENTITY", kind: "text" },
  { key: "TG_BOT_TOKEN", kind: "secret", check: (value) => (/^\d{5,16}:[A-Za-z0-9_-]{30,}$/.test(value) ? null : "Bot Token 格式为 123456789:AA…，请从 @BotFather 复制") },
  { key: "TG_ALLOWED", kind: "text" },
  // WeCom (wecom.ts): the app's keys, the relay, and who may talk to it.
  { key: "WECOM_CORP_ID", kind: "text", check: (value) => (/^w[wx][0-9a-z]{6,30}$/i.test(value) ? null : "企业 ID 以 ww 或 wx 开头") },
  { key: "WECOM_AGENT_ID", kind: "text", check: (value) => (/^\d{1,12}$/.test(value) ? null : "AgentId 应为数字") },
  { key: "WECOM_SECRET", kind: "secret" },
  { key: "WECOM_TOKEN", kind: "secret", check: (value) => (/^[A-Za-z0-9]{1,32}$/.test(value) ? null : "Token 为最多 32 位的字母和数字") },
  { key: "WECOM_AES_KEY", kind: "secret", check: (value) => (/^[A-Za-z0-9+/]{43}$/.test(value) ? null : "EncodingAESKey 为 43 位的字母和数字") },
  { key: "WECOM_RELAY_URL", kind: "text", check: address },
  { key: "WECOM_RELAY_KEY", kind: "secret", check: (value) => (value.length >= 32 ? null : "转发密钥至少 32 位，由转发机上的 install.sh 生成") },
  { key: "WECOM_ALLOWED", kind: "text" },
  { key: "WECOM_STICKERS", kind: "choice", choices: ["on", "off"] },
  { key: "WECOM_STICKER_BACKGROUND", kind: "text", check: (value) => (/^#[0-9a-f]{6}$/i.test(value) || value.toLowerCase() === "none" ? null : "请填写颜色，如 #EDEDED，或 none") },
  { key: "TIME_ZONE", kind: "text", check: timeZone },
  // Checked by arming it (Resident.webSetConfig).
  { key: "CHECKIN_SCHEDULE", kind: "text" },
  { key: "HEARTBEAT", kind: "text", check: times },
  { key: "QUIET_HOURS", kind: "text", check: quietHoursProblem },
  { key: "ALARMS", kind: "choice", choices: ["on", "off"] },
  { key: "PROACTIVE_CALL", kind: "choice", choices: ["on", "off"] },
  // edit_persona: it changes its own persona (persona-edit.ts).
  { key: "PERSONA_EDIT", kind: "choice", choices: ["on", "off"] },
  // theme: it redoes how the page looks (theme-tool.ts).
  { key: "THEME_EDIT", kind: "choice", choices: ["on", "off"] },
  // collect: it puts pictures and files of the chat into the album (collect-tool.ts).
  { key: "COLLECT", kind: "choice", choices: ["on", "off"] },
  { key: "LETTER_IDLE_MINUTES", kind: "text", check: minutes },
  // The saved walk of the conversation (path-cache.ts), on unless off.
  { key: "PATH_CACHE", kind: "choice", choices: ["on", "off"] },
  { key: "LETTER_TOKEN_THRESHOLD", kind: "text", check: letterThreshold },
  { key: "THINKING_EFFORT", kind: "choice", choices: ["auto", ...EFFORTS] },
  // OpenAI's own GPT through Aelios (gpt-run.ts); off by default.
  { key: "GPT_ASIDE", kind: "choice", choices: ["off", "on"] },
  { key: "GPT_PRO", kind: "choice", choices: ["off", "on"] },
  { key: "GPT_FLEX", kind: "choice", choices: ["off", "on"] },
  // Gemini turn guards (gemini-guards.ts, gemini-continue.ts); they only touch Gemini models reached through Aelios.
  { key: "GEMINI_OUTPUT_FLOOR", kind: "text", check: outputFloor },
  { key: "GEMINI_CONTINUE_ON_CUT", kind: "choice", choices: ["on", "off"] },
  { key: "GEMINI_FRAMING", kind: "choice", choices: ["on", "off"] },
  { key: "CACHE_TTL", kind: "choice", choices: ["1h", "5m"] },
  { key: "WEB_SEARCH", kind: "choice", choices: ["on", "off", "ceramic", "exa", "linkup"], applyAll: true },
  { key: "TAVILY_API_KEY", kind: "secret", applyAll: true },
  { key: "BRAVE_API_KEY", kind: "secret", applyAll: true },
  { key: "PERPLEXITY_API_KEY", kind: "secret", applyAll: true },
  { key: "WEB_LEARN", kind: "choice", choices: ["on", "off"], applyAll: true },
  { key: "WEB_FETCH", kind: "choice", choices: ["on", "off"], applyAll: true },
  { key: "XHS_READ", kind: "choice", choices: ["on", "off"], applyAll: true },
  { key: "READING_NOTES", kind: "choice", choices: ["on", "off"], applyAll: true },
  { key: "PLAYGROUND", kind: "choice", choices: ["on", "off"] },
  { key: "PLAYGROUND_PLAYS", kind: "text", check: plays },
  // ChatGPT's image_generation tool on her turns on the plan (chatgpt/…), via-aelios.ts; off by default.
  { key: "IMAGE_GENERATION", kind: "choice", choices: ["off", "on"] },
  { key: "WEB_FETCH_MODEL", kind: "text", applyAll: true },
  { key: "XAI_API_KEY", kind: "secret", applyAll: true },
  { key: "XAI_MODEL", kind: "text", applyAll: true },
  { key: "STICKERS", kind: "choice", choices: ["on", "off"] },
  { key: "VOICE_PROVIDER", kind: "choice", choices: VOICE_PROVIDERS, applyAll: true },
  { key: "VOICE_API_KEY", kind: "secret", applyAll: true },
  { key: "VOICE_MODEL", kind: "text", applyAll: true },
  { key: "VOICE_ID", kind: "text" },
  { key: "VOICE_REPLY", kind: "choice", choices: VOICE_REPLIES },
  { key: "VOICE_BASE_URL", kind: "text", check: address, applyAll: true },
  { key: "CALL_BARGE_IN", kind: "choice", choices: ["off", "on"] },
  { key: "CALL_THINKING_EFFORT", kind: "choice", choices: ["same", "auto", ...EFFORTS] },
  { key: "CLOUD_TASKS", kind: "choice", choices: ["on", "off"], applyAll: true },
  // A GitHub token with repo and workflow: the resident sets up a private repository and runs jobs there on Actions.
  { key: "CLOUD_TASK_GITHUB_TOKEN", kind: "secret" },
  // Which model the threads work with, here and on GitHub Actions. Empty: Workers AI's glm-4.7-flash.
  { key: "CLOUD_TASK_MODEL", kind: "text", applyAll: true },
  // http_request for threads here: they call APIs (pictures, speech, video) with the keys of 带钥匙的网站.
  { key: "CLOUD_TASK_HTTP", kind: "choice", choices: ["on", "off"], applyAll: true }
];

/** One setting as the web door shows it. Secrets only say whether they are set, never what they are. */
export type ConfigField = {
  key: string;
  kind: Kind;
  choices?: readonly string[];
  /** Saved on the web door; "" when not. Always "" for a secret. */
  value: string;
  /** The Worker's own variable, used while nothing is saved; "" when unset. Always "" for a secret. */
  fromWorker: string;
  /** Secrets: whether one is saved on the web door, and whether the Worker has one. */
  saved?: boolean;
  workerHas?: boolean;
  /** This setting can be copied once to every other resident from its settings row. */
  applyAll?: boolean;
};

export function fieldOf(key: string): Field | undefined {
  return FIELDS.find((field) => field.key === key);
}

// Longer than any address, key, list or schedule needs to be.
const VALUE_MAX = 2000;

/** The value to save, or why it cannot be saved. "" clears it. */
export function cleaned(field: Field, raw: string): { value: string } | { error: string } {
  const value = raw.trim();
  if (!value) return { value };
  if (value.length > VALUE_MAX) return { error: `内容过长，最多 ${VALUE_MAX} 字` };
  if (field.choices && !field.choices.includes(value.toLowerCase())) return { error: `可选值：${field.choices.join("、")}` };
  const problem = field.check?.(value);
  return problem ? { error: problem } : { value: field.choices ? value.toLowerCase() : value };
}

/**
 * The settings the code reads: saved ones over the Worker's env. Everything else (the AI and BROWSER bindings,
 * WEB_KEY) is read from env itself, whether or not the runtime lists it as a property.
 */
export function withSaved(env: Env, saved: Record<string, string>): Env {
  return new Proxy(env, {
    get: (target, key) => (typeof key === "string" && Object.hasOwn(saved, key) ? saved[key] : Reflect.get(target, key))
  });
}

export function describe(env: Env, saved: Record<string, string>): ConfigField[] {
  return FIELDS.map((field) => {
    const own = String(env[field.key] ?? "").trim();
    if (field.kind === "secret") {
      return { key: field.key, kind: field.kind, ...(field.applyAll ? { applyAll: true } : {}), value: "", fromWorker: "", saved: Boolean(saved[field.key]), workerHas: Boolean(own) };
    }
    return { key: field.key, kind: field.kind, ...(field.choices ? { choices: field.choices } : {}), ...(field.applyAll ? { applyAll: true } : {}), value: saved[field.key] ?? "", fromWorker: own };
  });
}
