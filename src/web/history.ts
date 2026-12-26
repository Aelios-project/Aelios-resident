import type { ReplyDisplay } from "../gpt-aside";
import { GPT_RUN_STALL_MS, isGptChat } from "../gpt-run";
import type { Sql } from "../sticker-store";

// A GPT aside is public writing, not a provider's reasoning summary.
// Never expose provider metadata (including signed thinking blocks), credentials, or raw requests.
export type HistoryPart = {
  type: string;
  text?: string;
  toolCallId?: string;
  toolName?: string;
  state?: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
};
export type Activity =
  | { type: "reasoning" | "aside"; text: string }
  | { type: "tool"; id: string; name: string; input: string; output?: string; state: string };

const MAX_DETAIL = 16000;
const SECRET = /^(authorization|cookie|set-cookie|.*(?:api[_-]?key|token|password|secret|signature))$/i;

/** Tasks a reply sent, plus the task it was reporting on, when there is one. */
export function taskIdsOf(parts: readonly HistoryPart[], about: string | null): string[] {
  const ids = new Set<string>(about ? [about] : []);
  for (const part of parts) {
    const name = part.toolName ?? (part.type.startsWith("tool-") ? part.type.slice(5) : "");
    const id = (part.output as { task?: unknown } | undefined)?.task;
    if (name === "cloud_task" && typeof id === "string") ids.add(id);
  }
  return [...ids];
}

export function detail(value: unknown): string {
  if (value == null) return "";
  try {
    const text = typeof value === "string" ? value : JSON.stringify(value, (key, item) => SECRET.test(key) ? "[redacted]" : item, 2);
    return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}\n[内容较长，后面省略]` : text;
  } catch {
    return "[无法显示这段内容]";
  }
}

type StoredReply = { metadata?: unknown; role: string; parts: readonly HistoryPart[] };

/** Old assistant rows have a start time but no model. Match the first recorded chat step before the next
 * reply, in one indexed batch on history load. Never guess from the current picker or the words themselves. */
function legacyGptReplies(sql: Sql, messages: readonly StoredReply[]): Set<number> {
  const ranges: [number, number][] = [];
  let next = Infinity;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    const meta = message.metadata as { at?: number; gpt?: boolean } | undefined;
    if (message.role !== "assistant" || !meta?.at) continue;
    if (meta.gpt === undefined && message.parts.some(p => p.type === "reasoning" && p.text)) {
      ranges.push([meta.at, Math.min(next, meta.at + GPT_RUN_STALL_MS)]);
    }
    next = meta.at;
  }
  if (!ranges.length || !sql`SELECT 1 FROM sqlite_master WHERE name = 'res_usage'`.length) return new Set();
  const rows = sql<{ start: number; model: string | null }>`
    SELECT json_extract(r.value, '$[0]') AS start, (
      SELECT model FROM res_usage WHERE at >= json_extract(r.value, '$[0]') AND at < json_extract(r.value, '$[1]')
        AND step = 0 AND kind IN ('chat','checkin','heartbeat','alarm','task','note') ORDER BY at LIMIT 1
    ) AS model FROM json_each(${JSON.stringify(ranges)}) AS r`;
  return new Set(rows.filter(r => r.model && isGptChat(r.model)).map(r => r.start));
}

export function historyActivity(sql: Sql, messages: readonly StoredReply[]) {
  const legacy = legacyGptReplies(sql, messages);
  return (message: StoredReply) => {
    const meta = (message.metadata ?? {}) as ReplyDisplay & { at?: number };
    return activityOf(message.parts, meta.gpt === undefined && meta.at && legacy.has(meta.at) ? { gpt: true } : meta);
  };
}

export function activityOf(parts: readonly HistoryPart[], display: ReplyDisplay = {}): Activity[] {
  const activity: Activity[] = [];
  if (display.gpt && typeof display.aside === "string" && display.aside.trim()) activity.push({ type: "aside", text: display.aside });
  const calls = new Map<string, Extract<Activity, { type: "tool" }>>();
  for (const part of parts) {
    if (!display.gpt && part.type === "reasoning" && part.text?.trim()) {
      activity.push({ type: "reasoning", text: part.text });
    } else if (part.type.startsWith("tool-") || part.type === "dynamic-tool") {
      const id = part.toolCallId ?? `tool_${activity.length}`;
      const call = calls.get(id) ?? {
        type: "tool" as const,
        id,
        name: part.toolName ?? part.type.slice(5),
        input: "",
        state: "input-streaming"
      };
      call.input = detail(part.input);
      call.state = part.state ?? (part.output !== undefined ? "output-available" : "input-available");
      if (part.output !== undefined || part.errorText) call.output = detail(part.errorText ?? part.output);
      if (!calls.has(id)) { calls.set(id, call); activity.push(call); }
    }
  }
  return activity;
}

/** A transient copy of the visible stream. It never changes the model's stored conversation. */
export class WebDraft {
  readonly parts: HistoryPart[] = [];
  private reasoningId: string | null = null;
  private textId: string | null = null;
  constructor(readonly id: string, readonly at: number, readonly via: "telegram" | "wecom" | "web" | "checkin", readonly display: ReplyDisplay = {}) {}

  chunk(chunk: { type: string; [key: string]: unknown }): void {
    if (chunk.type === "reasoning-delta" || chunk.type === "text-delta") {
      const reasoning = chunk.type === "reasoning-delta";
      const id = String(chunk.id ?? "");
      const current = reasoning ? this.reasoningId : this.textId;
      let part = this.parts.at(-1);
      if (current !== id || part?.type !== (reasoning ? "reasoning" : "text")) {
        part = { type: reasoning ? "reasoning" : "text", text: "" };
        this.parts.push(part);
      }
      part.text = (part.text ?? "") + String(chunk.text ?? "");
      if (reasoning) this.reasoningId = id; else this.textId = id;
    } else if (chunk.type === "tool-call" || chunk.type === "tool-result" || chunk.type === "tool-error") {
      const id = String(chunk.toolCallId);
      let part = this.parts.find((p) => p.toolCallId === id);
      if (!part) {
        part = { type: "dynamic-tool", toolCallId: id, toolName: String(chunk.toolName ?? "tool") };
        this.parts.push(part);
      }
      if (chunk.input !== undefined) part.input = chunk.input;
      if (chunk.type === "tool-result") { part.output = chunk.output; part.state = "output-available"; }
      else if (chunk.type === "tool-error") { part.errorText = detail(chunk.error); part.state = "output-error"; }
      else part.state = "input-available";
    }
  }
}
