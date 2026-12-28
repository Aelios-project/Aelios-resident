// Kiro and Antigravity run their ACP sessions on the owner's box. The resident sends the conversation with marks
// so a live session only gets new messages. Resident MCP calls pause the agent until the resident sends the results.
// The Anthropic adapter turns the box's NDJSON replies into Messages API events for the AI SDK. A picture the agent
// made comes as its own line ({ image: { name, mimeType, data } }, acp-box/pictures.mjs) and goes to `picture`.

import { createAnthropic } from "@ai-sdk/anthropic";
import type { LanguageModel } from "ai";
import { bytesOf } from "./base64";
import { lines, messageOf, ownTools, recallContext, refusal, saidIn, searchedIn, sse, systemText, type ClaudeCodeTurn, type Message, type StreamEvent } from "./claude-code";
import { thinksUnseen } from "./gpt-run";
import { boxMessages, resultsIn, turnOf, type FileLoader } from "./kiro-messages";
import type { Thinking } from "./via-aelios";

export type AcpPlug = "kiro" | "agy" | "codex";
export const KIRO_PREFIX = "kiro/";
export const AGY_PREFIX = "agy/";
export const CODEX_PREFIX = "codex/";
export const NO_KIRO_BOX = "No box is connected for Kiro: install the box (README, Kiro box) and pair it on the settings page";

export function isKiro(id: string): boolean {
  return id.startsWith(KIRO_PREFIX);
}

export function isAgy(id: string): boolean {
  return id.startsWith(AGY_PREFIX);
}

export function isCodex(id: string): boolean {
  return id.startsWith(CODEX_PREFIX);
}

/** A turn's way to the box and back, and what the resident does around it. */
export type KiroTurn = {
  plug?: AcpPlug;
  file?: FileLoader;
  thinking?: Thinking;
  /** The conversation the box keeps a live session for; none for work outside it (one call, nothing kept). */
  conversation?: string;
  markSalt?: string;
  /** Sends a turn to the box (its WebSocket, box-hub.ts) and answers with its NDJSON stream. The API key stays on the box machine. */
  send(body: string, signal?: AbortSignal): Promise<Response>;
  /** What long-term memory brings up for what was said ("" for nothing). */
  recall?: ClaudeCodeTurn["recall"];
  /** For their own turns, after the reply: what was said and what was answered. */
  record?(said: string, reply: string): void;
  searched?: ClaudeCodeTurn["searched"];
  /** What Kiro reported for the turn, in credits. */
  credits?(credits: number): void;
  /** Why the box's helper gave the model none of the resident's tools (box-use.ts TOOLS_OFF_NOTICE), or null when it did. */
  toolsOff?(why: string | null): void;
  /** A picture the agent made in this turn (its bytes as the box read them), for the reply. */
  picture?(file: { name: string; bytes: Uint8Array }): void;
};

const PLUG_CONFIG = {
  kiro: {
    prefix: KIRO_PREFIX,
    label: "Kiro",
    auth: /unauthor|invalid.*(key|token)|not logged in|401|403/i,
    signIn: "Kiro did not accept the API key: make a new one and put it on the box machine",
    quota: /credit|limit|quota|429/i,
    quotaReached: "Kiro credits or limit reached"
  },
  agy: {
    prefix: AGY_PREFIX,
    label: "Antigravity (agy)",
    auth: /authentication required|unauthor|unauthenticat|not logged in|not signed in|login required|token expired|re-?authenticate|\b401\b|\b403\b/i,
    signIn: "Antigravity (agy) sign-in is missing or expired. Run agy acp --login on the box machine to sign in with Google",
    quota: /credit|limit|quota|rate.?limit|exhaust|too many requests|capacity|\b429\b/i,
    quotaReached: "Antigravity (agy) quota or rate limit reached",
    agent: /unknown agent|agent\b.*not found|unknown flag[^\n]*--agent|flag provided but not defined:[^\n]*agent|failed to resolve components|unknown component/i,
    agentMissing: "Antigravity (agy) did not recognize the resident custom agent. Update agy CLI on the box machine and check .agents/agents/resident.md"
  },
  codex: {
    prefix: CODEX_PREFIX,
    label: "Codex",
    auth: /not logged in|log ?in required|unauthor|unauthenticat|sign ?in required|token expired|re-?authenticate|\b401\b/i,
    signIn: "Codex sign-in is missing or expired. Run codex login on the box machine to sign in with ChatGPT",
    quota: /rate.?limit|quota|usage limit|too many requests|\b429\b/i,
    quotaReached: "Codex quota or rate limit reached"
  }
};

/** Why the box turned a turn down (the box already took the key out of what it says). */
export function acpError(message: string, plug: AcpPlug = "kiro"): string {
  const cfg = PLUG_CONFIG[plug];
  const text = message.trim() || `${cfg.label} did not reply this turn`;
  if (cfg.auth.test(text)) return `${cfg.signIn} (${text})`;
  if (cfg.quota.test(text)) return `${cfg.quotaReached}: ${text}`;
  if ("agent" in cfg && cfg.agent.test(text)) return `${cfg.agentMissing} (${text})`;
  return `${cfg.label} turn failed: ${text}`;
}

export const kiroError = (message: string) => acpError(message, "kiro");

/** The Messages API events of a reply, built from the box's lines one at a time. */
function replyEvents(model: string, plug: AcpPlug) {
  let opened = false;
  let index = -1;
  // Agent thoughts become a thinking block, as on the Claude box. A GPT's only show that the reply has begun.
  const unseen = thinksUnseen(`${plug}/${model}`);
  let block: "text" | "thinking" | null = null;
  let calls = 0;
  const out: StreamEvent[] = [];
  const open = () => {
    if (opened) return;
    opened = true;
    out.push({ type: "message_start", message: { id: `${plug}_${crypto.randomUUID()}`, type: "message", role: "assistant", model, content: [], usage: { input_tokens: 0, output_tokens: 0 } } });
  };
  const closeBlock = () => {
    if (block) out.push({ type: "content_block_stop", index });
    block = null;
  };
  const piece = (kind: "text" | "thinking", delta: StreamEvent) => {
    open();
    if (block !== kind) {
      closeBlock();
      out.push({ type: "content_block_start", index: (index += 1), content_block: kind === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "" } });
      block = kind;
    }
    out.push({ ...delta, index });
  };
  return {
    get opened() {
      return opened;
    },
    text(chunk: string) {
      piece("text", { type: "content_block_delta", delta: { type: "text_delta", text: chunk } });
    },
    thought(chunk: string) {
      if (unseen) open();
      else piece("thinking", { type: "content_block_delta", delta: { type: "thinking_delta", thinking: chunk } });
    },
    tool(use: { id?: unknown; name?: unknown; input?: unknown }) {
      open();
      closeBlock();
      calls += 1;
      out.push({ type: "content_block_start", index: (index += 1), content_block: { type: "tool_use", id: String(use.id), name: String(use.name), input: {} } });
      out.push({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(use.input ?? {}) } });
      out.push({ type: "content_block_stop", index });
    },
    end() {
      closeBlock();
      out.push({ type: "message_delta", delta: { stop_reason: calls ? "tool_use" : "end_turn" }, usage: { output_tokens: 0 } });
      out.push({ type: "message_stop" });
    },
    take(): StreamEvent[] {
      return out.splice(0);
    }
  };
}

/**
 * A whole (not streamed) reply's thinking blocks get an empty signature: the AI SDK refuses a Messages API reply
 * whose thinking has none ("Invalid JSON response"), and the box's thoughts are never sent back to be checked.
 */
function signed(message: Record<string, unknown>): Record<string, unknown> {
  const content = (message.content as Record<string, unknown>[]).map((block) => (block.type === "thinking" ? { signature: "", ...block } : block));
  return { ...message, content };
}

/** The fetch the Anthropic provider uses: every request becomes a turn in the box. */
export function kiroFetch(turn: KiroTurn): typeof fetch {
  const plug = turn.plug ?? "kiro";
  const { label } = PLUG_CONFIG[plug];
  const friendly = (message: string) => acpError(message, plug);
  const logFailure = (status: number, message: string, boxStatus?: number) => {
    console.error("box: turn failed", { plug, status, ...(boxStatus === undefined ? {} : { boxStatus }), error: message });
  };
  const fail = (status: number, message: string, boxStatus?: number) => {
    logFailure(status, message, boxStatus);
    return refusal(status, message);
  };
  return async (_input, init) => {
    if (typeof init?.body !== "string") return fail(400, `${label} takes conversation only`);
    const body = JSON.parse(init.body) as Record<string, unknown>;
    const model = String(body.model ?? "");
    const messages = Array.isArray(body.messages) ? (body.messages as Message[]) : [];
    if (messages.at(-1)?.role !== "user") return fail(400, "Nothing new to reply to");
    const { said, before, hers, goesOn } = turnOf(messages);
    // Recalled once, when the user's turn begins.
    const note = hers && !goesOn && turn.recall ? await turn.recall(said, recallContext(messages, messages.length - 1)).catch(() => "") : "";
    const setting = plug === "agy" ? turn.thinking?.effort : undefined;
    const effort = typeof setting === "function" ? setting() : setting;
    const basePayload = {
      model,
      ...(effort ? { effort } : {}),
      system: systemText(body.system),
      tools: ownTools(body.tools),
      ownSearch: true,
      ...(turn.conversation ? { conversation: turn.conversation } : {}),
      ...(note ? { note } : {}),
      results: resultsIn(messages.at(-1))
    };
    const boxed = (plug === "agy" || plug === "codex") && turn.file
      ? await boxMessages(messages, turn.file, { markSalt: turn.markSalt, reservedBytes: new TextEncoder().encode(JSON.stringify(basePayload)).byteLength })
      : await boxMessages(messages, undefined, { markSalt: turn.markSalt });
    const request = JSON.stringify({ ...basePayload, messages: boxed });
    const abandon = () => {
      throw init.signal?.reason ?? new DOMException("The call was aborted", "AbortError");
    };
    let response: Response;
    try {
      response = await turn.send(request, init.signal ?? undefined);
    } catch (error) {
      if (init.signal?.aborted) abandon();
      return fail(503, `${label} box not reachable: ${friendly(error instanceof Error ? error.message : String(error))}`);
    }
    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => "");
      let reason = text;
      try {
        reason = String((JSON.parse(text) as { error?: unknown }).error ?? text);
      } catch {
        // Not JSON: the text as it is.
      }
      return fail(response.status >= 500 ? 503 : 400, `${label} box refused the turn (${response.status}): ${friendly(reason).slice(0, 300)}`, response.status);
    }
    const stop = new AbortController();
    init.signal?.addEventListener("abort", () => stop.abort(init.signal?.reason), { once: true });
    const stream = lines(response.body, stop.signal);
    const reply = replyEvents(model, plug);
    const all: StreamEvent[] = [];
    let finished = false;
    let called = false;
    /** The stream events one box line makes. */
    const take = (line: Record<string, unknown>): { events: StreamEvent[]; error?: string } => {
      if (typeof line.thought === "string" && line.thought) reply.thought(line.thought);
      if (typeof line.text === "string" && line.text) reply.text(line.text);
      if (line.tool && typeof line.tool === "object") {
        called = true;
        reply.tool(line.tool as Record<string, unknown>);
      }
      const found = searchedIn(line);
      if (found) turn.searched?.(found);
      const image = line.image as { name?: unknown; data?: unknown } | undefined;
      if (turn.picture && image && typeof image.data === "string") {
        const bytes = bytesOf(image.data);
        if (bytes?.length) turn.picture({ name: typeof image.name === "string" ? image.name : "", bytes });
      }
      if (typeof line.error === "string") return { events: reply.take(), error: friendly(line.error) };
      const done = line.done as { credits?: unknown; toolsOff?: unknown } | undefined;
      if (done) {
        finished = true;
        if (typeof done.credits === "number" && Number.isFinite(done.credits)) turn.credits?.(done.credits);
        // A box from before this says nothing of it.
        if (typeof done.toolsOff === "string" || done.toolsOff === null) turn.toolsOff?.(done.toolsOff);
        if (reply.opened) reply.end();
      }
      const events = reply.take();
      all.push(...events);
      return { events };
    };
    const finish = (): void => {
      // A reply that stopped at calls is recorded once the turn has its last words.
      if (called || !hers || !turn.record) return;
      const text = `${before}${saidIn(messageOf(all).content)}`;
      if (text) turn.record(said, text);
    };
    let streaming = false;
    try {
      if (body.stream !== true) {
        for (let line = await stream.next(); !line.done; line = await stream.next()) {
          const { error } = take(line.value);
          if (error) return fail(400, error, response.status);
          if (finished) break;
        }
        if (init.signal?.aborted) abandon();
        if (!finished || !reply.opened) return fail(503, `${label} box ended without a reply`, response.status);
        finish();
        return Response.json(signed(messageOf(all)));
      }
      // The first line decides: a turn the box turned down before saying anything is a refused call.
      const first = await stream.next();
      if (init.signal?.aborted) abandon();
      if (first.done) return fail(503, `${label} box sent nothing`, response.status);
      const opening = take(first.value);
      if (opening.error) return fail(400, opening.error, response.status);
      const output = new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            const send = (items: StreamEvent[]) => items.forEach((event) => controller.enqueue(sse(event)));
            const streamError = (message: string) => {
              logFailure(200, message, response.status);
              controller.enqueue(sse({ type: "error", error: { type: "api_error", message } }));
            };
            try {
              send(opening.events);
              for (let line = finished ? { done: true as const, value: undefined } : await stream.next(); !line.done; line = await stream.next()) {
                const next = take(line.value);
                send(next.events);
                if (next.error) return streamError(next.error);
                if (finished) break;
              }
              if (!stop.signal.aborted) {
                if (finished) finish();
                else streamError(`${label} box ended before the reply was complete`);
              }
            } catch (error) {
              if (!stop.signal.aborted) streamError(friendly(String(error)));
            } finally {
              await stream.return(undefined);
              try {
                controller.close();
              } catch {
                // Already cancelled by the reader.
              }
            }
          },
          cancel(reason) {
            stop.abort(reason);
          }
        }),
        { headers: { "content-type": "text/event-stream" } }
      );
      streaming = true;
      return output;
    } catch (error) {
      if (init.signal?.aborted) abandon();
      return fail(503, `${label} box connection broke: ${friendly(String(error))}`, response.status);
    } finally {
      if (!streaming) await stream.return(undefined);
    }
  };
}

function acpBoxModel(plug: AcpPlug, id: string, turn: KiroTurn): LanguageModel {
  // The adapter answers each request with a turn in the box.
  return createAnthropic({ baseURL: `https://${plug}-box.invalid/v1`, apiKey: plug, fetch: kiroFetch({ ...turn, plug }) })(id.slice(PLUG_CONFIG[plug].prefix.length));
}

export function kiroModel(id: string, turn: KiroTurn): LanguageModel {
  return acpBoxModel("kiro", id, turn);
}

export function agyModel(id: string, turn: KiroTurn): LanguageModel {
  return acpBoxModel("agy", id, turn);
}

export function codexModel(id: string, turn: KiroTurn): LanguageModel {
  return acpBoxModel("codex", id, turn);
}
