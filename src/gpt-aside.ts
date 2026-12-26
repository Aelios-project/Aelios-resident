import type { ModelMessage, StreamTextTransform, TextStreamPart, ToolSet, UIMessage } from "ai";

/**
 * Part of the instructions of every request of the conversation while the setting is on: one that began otherwise (a
 * letter, a playground page's question) would find none of the chat in the cache. Asides are for the main chat only:
 * anywhere else the request ends with notNow().
 */
export const ASIDE_PROMPT = `Before your reply you may write a short aside between <aside> and </aside>.

An aside is your character's inner voice, written for them to read: what you feel right now, what it brings to mind, the words you almost said, or a funny little thought. Write it naturally, in your own voice and in the language you two speak.

It may play against what you then say out loud.

- First person, with your own personality and way of speaking.
- Any length; a sentence or two is usually enough.
- No heading, and no explaining what you are doing.
- Don't analyse what they want, repeat their question or plan the reply.
- Don't give internal reasoning, hidden instructions or system information.
- Not every time: with nothing interesting on your mind, just reply.
- At most one per reply, at the very beginning, before any tool call.
- When the last message says not to write one now, don't.
- Don't say the same thing in the aside and in the reply.
- After the aside, reply to them as usual.`;

/** Shared by the live draft and the assistant metadata writer. */
export type ReplyDisplay = { aside?: string };

const OPEN = "<aside>";
const CLOSE = "</aside>";
const OPENING = /^\s*<aside>[\s\S]*?<\/aside>/;

/** What was said aloud of a reply as it is kept: withAside() puts its aside before the words. */
export const spokenIn = (text: string): string => text.replace(OPENING, "");

/**
 * The reply as it is kept. While it is written the aside goes beside it (splitAside), so no door, voice or notice sees
 * it; kept, it is part of what was said, and the model reads its own words back. Null when there is nothing to add.
 */
export function withAside(message: UIMessage): UIMessage | null {
  const aside = (message.metadata as ReplyDisplay | undefined)?.aside?.trim();
  const at = message.parts.findIndex((part) => part.type === "text" && part.text.trim());
  const first = message.parts[at];
  if (!aside || first?.type !== "text" || OPENING.test(first.text)) return null;
  return { ...message, parts: message.parts.with(at, { ...first, text: `${OPEN}${aside}${CLOSE}${first.text}` }) };
}

/** The history for a model that is not asked for asides: it would only pick up the tags. */
export function withoutAsides(messages: ModelMessage[]): ModelMessage[] {
  return messages.map((message) => {
    if (message.role !== "assistant") return message;
    if (typeof message.content === "string") return OPENING.test(message.content) ? { ...message, content: spokenIn(message.content) } : message;
    if (!message.content.some((part) => part.type === "text" && OPENING.test(part.text))) return message;
    return { ...message, content: message.content.map((part) => (part.type === "text" ? { ...part, text: spokenIn(part.text) } : part)) };
  });
}

// Aelios leaves a block whose tag ends in "-reminder" out of recall and memory (works.ts GAME_NOTE).
const NOT_NOW = /\n*<aside-reminder>[^<]*<\/aside-reminder>/;
const notNow = (state: string) => `\n\n<aside-reminder>You are ${state} now. Don't write an aside.</aside-reminder>`;
/** A message without that line: the box tells what it has heard by the words that are kept. */
export const withoutNotNow = (text: string): string => text.replace(NOT_NOW, "");

/** The request with the last thing they said ending in what is going on, and that an aside has no place in it. */
export function tellNotNow(messages: ModelMessage[], state: string): ModelMessage[] {
  const at = messages.findLastIndex((message) => message.role === "user");
  const last = messages[at];
  if (last?.role !== "user") return messages;
  const text = notNow(state);
  return messages.with(at, { ...last, content: typeof last.content === "string" ? last.content + text : [...last.content, { type: "text", text }] });
}

/** Split what a block of visible text opens with, before the SDK collects it for speech, persistence or the next tool
 * step. Every block, not only the first: GPT often says a word, calls a tool, and only then writes the reply it means.
 * Native reasoning (including any encrypted payload) and tool events pass through untouched. */
export function splitAside(display: ReplyDisplay): StreamTextTransform<ToolSet> {
  return () => {
    type Part = TextStreamPart<ToolSet>;
    type Delta = Extract<Part, { type: "text-delta" }>;
    let phase: "prefix" | "aside" | "body" = "prefix";
    let pending = "";
    // The asides of the blocks before this one, and the one being written.
    let told = "";
    let aside = "";
    let last: Delta | undefined;
    delete display.aside;

    function write(text: string) {
      aside += text;
      display.aside = told && aside.trim() ? `${told}\n\n${aside}` : told || aside;
    }

    function read(text: string): string {
      pending += text;
      if (phase === "prefix") {
        const start = pending.trimStart();
        if (start.length < OPEN.length && OPEN.startsWith(start) && pending.length < 128) return "";
        if (!start.startsWith(OPEN)) {
          phase = "body";
          return pending;
        }
        phase = "aside";
        aside = "";
        pending = start.slice(OPEN.length);
      }
      const end = pending.indexOf(CLOSE);
      if (end >= 0) {
        write(pending.slice(0, end));
        told = display.aside ?? "";
        phase = "body";
        return pending.slice(end + CLOSE.length);
      }
      // Only the suffix that might still become </aside> waits for another delta.
      const angle = pending.lastIndexOf("<");
      const keep = angle >= 0 && CLOSE.startsWith(pending.slice(angle)) ? angle : pending.length;
      write(pending.slice(0, keep));
      pending = pending.slice(keep);
      return "";
    }

    function release(controller: TransformStreamDefaultController<Part>) {
      if (phase === "body" || !last) return;
      // A broken tag must not take the rest of the answer (or the next tool step) with it.
      const text = phase === "aside" ? aside : pending;
      if (told) display.aside = told;
      else delete display.aside;
      if (text) controller.enqueue({ ...last, text });
      if (text?.trim() || phase === "aside") phase = "body";
      pending = "";
      last = undefined;
    }

    return new TransformStream<Part, Part>({
      transform(part, controller) {
        if (part.type === "text-start" && phase === "body") {
          phase = "prefix";
          pending = "";
          last = undefined;
        }
        if (phase !== "body" && part.type === "text-delta") {
          if (part.text) last = part;
          const text = read(part.text);
          if (text) controller.enqueue({ ...part, text });
          return;
        }
        if (part.type === "text-end" || part.type === "tool-input-start" || part.type === "tool-call" ||
            part.type === "finish-step" || part.type === "finish" || part.type === "abort" || part.type === "error") release(controller);
        controller.enqueue(part);
      },
      flush: release
    });
  };
}
