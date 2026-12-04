// Continuing a Gemini reply that its own route cut short (gemini-guards.ts). The resident's other routes
// do not need this: a reply that ends is a reply. Gemini's server-side review can also end one — empty
// from the start, or stopped mid-sentence with a content_filter or length finish — and the person
// chatting only sees the resident trail off. This wraps the model (a plain delegating wrapper, so the
// retry can send a longer prompt) and, when a turn ends that way with no tool call in it, asks the model
// to carry on from the exact words it stopped at, up to MAX_CONTINUATIONS extra attempts. The caller
// sees one reply: the pieces are stitched into a single text and a single finish.

import type {
  LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4Content, LanguageModelV4Prompt,
  LanguageModelV4StreamPart, LanguageModelV4Usage
} from "@ai-sdk/provider";

/** How many extra attempts one turn gets before its cut or emptied reply is delivered as it stands. */
export const MAX_CONTINUATIONS = 2;

const CONTINUE_NOTE =
  "(Your reply above was cut off mid-sentence. Continue from exactly where it stopped: do not repeat " +
  "anything already written, do not comment on the interruption, and keep the same voice.)";
const RETRY_NOTE =
  "(Your previous attempt at this reply came back empty. Answer now, following the conversation as it " +
  "stands, in the same voice as always.)";

/**
 * Whether a finished attempt ended because the route cut it, not because the model was done: a filter
 * finish at any point, a length finish with text already out, or an empty reply that ended oddly.
 * A turn holding a tool call is never continued — its next step belongs to the tool loop, not to prose.
 */
export function cutShort(finishReason: string, text: string, sawToolCall: boolean): boolean {
  if (sawToolCall) return false;
  if (finishReason === "content-filter") return true;
  if (finishReason === "length") return text.length > 0;
  if (finishReason === "other" || finishReason === "error") return text.length === 0;
  return false;
}

/** The prompt for the next attempt: the original conversation, the words so far as the reply, and the ask. */
export function continuedPrompt(prompt: LanguageModelV4Prompt, partial: string): LanguageModelV4Prompt {
  if (!partial) {
    return [...prompt, { role: "user", content: [{ type: "text", text: RETRY_NOTE }] }];
  }
  return [
    ...prompt,
    { role: "assistant", content: [{ type: "text", text: partial }] },
    { role: "user", content: [{ type: "text", text: CONTINUE_NOTE }] }
  ];
}

function textOf(content: readonly LanguageModelV4Content[]): string {
  return content.filter((part) => part.type === "text").map((part) => part.text).join("");
}

function sumUsage(first: LanguageModelV4Usage, next: LanguageModelV4Usage): LanguageModelV4Usage {
  // Input is re-read on every attempt; report the last attempt's input and the summed output.
  return {
    inputTokens: next.inputTokens,
    outputTokens: {
      total: (first.outputTokens.total ?? 0) + (next.outputTokens.total ?? 0),
      text: (first.outputTokens.text ?? 0) + (next.outputTokens.text ?? 0),
      reasoning: (first.outputTokens.reasoning ?? 0) + (next.outputTokens.reasoning ?? 0)
    },
    ...(next.raw ? { raw: next.raw } : {})
  };
}

/** The same model, continuing its own cut replies. Every other call passes straight through. */
export function withContinuation(model: LanguageModelV4): LanguageModelV4 {
  return {
    specificationVersion: "v4",
    provider: model.provider,
    modelId: model.modelId,
    supportedUrls: model.supportedUrls,
    async doGenerate(options: LanguageModelV4CallOptions) {
      let result = await model.doGenerate(options);
      let text = textOf(result.content);
      let usage = result.usage;
      for (let attempt = 0; attempt < MAX_CONTINUATIONS; attempt++) {
        const sawTool = result.content.some((part) => part.type === "tool-call");
        if (!cutShort(result.finishReason.unified, text, sawTool)) break;
        const next = await model.doGenerate({ ...options, prompt: continuedPrompt(options.prompt, text) });
        const nextText = textOf(next.content);
        text += nextText;
        usage = sumUsage(usage, next.usage);
        result = next;
        if (!nextText && !text) continue;
      }
      if (!text) return { ...result, usage };
      const rest = result.content.filter((part) => part.type !== "text");
      return { ...result, usage, content: [{ type: "text" as const, text }, ...rest] };
    },
    async doStream(options: LanguageModelV4CallOptions) {
      const first = await model.doStream(options);
      const again = async (partial: string) =>
        (await model.doStream({ ...options, prompt: continuedPrompt(options.prompt, partial) })).stream;
      return { ...first, stream: stitch(first.stream, again) };
    }
  };
}

/**
 * One stream out of as many attempts as it takes: parts pass through as they come, except that an
 * attempt's finish is held back until it is known whether another attempt follows. Text keeps one
 * block throughout — an attempt's own text-start and text-end are folded into the block already open,
 * and its deltas are renamed to that block — so the reader sees a single reply, written in one go.
 */
export function stitch(
  first: ReadableStream<LanguageModelV4StreamPart>,
  again: (partial: string) => Promise<ReadableStream<LanguageModelV4StreamPart>>
): ReadableStream<LanguageModelV4StreamPart> {
  return new ReadableStream<LanguageModelV4StreamPart>({
    async start(controller) {
      let stream = first;
      let text = "";
      let textId: string | null = null;
      let sawTool = false;
      let started = false;
      let usage: LanguageModelV4Usage | undefined;
      let lastFinish: Extract<LanguageModelV4StreamPart, { type: "finish" }> | undefined;
      for (let attempt = 0; ; attempt++) {
        const reader = stream.getReader();
        let finish: Extract<LanguageModelV4StreamPart, { type: "finish" }> | undefined;
        let errored = false;
        for (;;) {
          const { done, value: part } = await reader.read();
          if (done) break;
          if (part.type === "stream-start") {
            if (!started) { started = true; controller.enqueue(part); }
          } else if (part.type === "text-start") {
            if (textId === null) { textId = part.id; controller.enqueue(part); }
          } else if (part.type === "text-delta") {
            text += part.delta;
            controller.enqueue(textId !== null && part.id !== textId ? { ...part, id: textId } : part);
          } else if (part.type === "text-end") {
            // Closed once, by us, when the whole reply is done.
          } else if (part.type === "tool-input-start" || part.type === "tool-call") {
            sawTool = true;
            controller.enqueue(part);
          } else if (part.type === "finish") {
            finish = part;
          } else if (part.type === "error") {
            errored = true;
            controller.enqueue(part);
          } else {
            controller.enqueue(part);
          }
          if (finish || errored) break;
        }
        reader.releaseLock();
        if (finish) {
          usage = usage ? sumUsage(usage, finish.usage) : finish.usage;
          lastFinish = finish;
        }
        const cut = finish !== undefined && !errored && attempt < MAX_CONTINUATIONS &&
          cutShort(finish.finishReason.unified, text, sawTool);
        if (!cut) break;
        stream = await again(text);
      }
      if (textId !== null) controller.enqueue({ type: "text-end", id: textId });
      if (lastFinish) controller.enqueue(usage ? { ...lastFinish, usage } : lastFinish);
      controller.close();
    }
  });
}
