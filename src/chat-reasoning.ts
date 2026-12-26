// Thinking on the Chat API. Kimi, DeepSeek, GLM and others send it as reasoning_content (some as reasoning), an
// extension the strict OpenAI adapter drops. This wraps that adapter and adds the thinking to what it returns, read
// from the raw answer. Requests, errors, finishes and tool calls stay the adapter's own, and earlier thinking is not
// sent back: the adapter leaves it out, and some providers refuse the field.

import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4Prompt, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import type { LanguageModelMiddleware } from "ai";

/**
 * A GPT's answer without its thinking: OpenAI gives a summary of it at best, and the owner wants none. The Responses API
 * also hands the thinking back sealed; that stays, as a part without words, because the turn sends it back after a tool.
 */
export const withoutThoughts: LanguageModelMiddleware = {
  specificationVersion: "v4",
  wrapGenerate: async ({ doGenerate }) => {
    const result = await doGenerate();
    return { ...result, content: result.content.filter((part) => part.type !== "reasoning" || part.providerMetadata).map((part) => part.type === "reasoning" ? { ...part, text: "" } : part) };
  },
  wrapStream: async ({ doStream }) => {
    const result = await doStream();
    const sealed = new Set<string>();
    return { ...result, stream: result.stream.pipeThrough(new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
      transform(part, controller) {
        if (part.type === "reasoning-delta") return;
        if (part.type === "reasoning-start" && part.providerMetadata) sealed.add(part.id);
        if ((part.type === "reasoning-start" || part.type === "reasoning-end") && !sealed.has(part.id)) return;
        controller.enqueue(part);
      }
    })) };
  }
};

/** The thinking in one choice's message or delta, or "". */
function reasoningIn(raw: unknown, key: "message" | "delta"): string {
  const choice = (raw as { choices?: Record<string, unknown>[] } | null | undefined)?.choices?.[0];
  const said = choice?.[key] as { reasoning_content?: unknown; reasoning?: unknown } | null | undefined;
  const text = said?.reasoning_content ?? said?.reasoning;
  return typeof text === "string" ? text : "";
}

/** The conversation without replies that were only thinking: the adapter would send each as an empty message. */
function spoken(prompt: LanguageModelV4Prompt): LanguageModelV4Prompt {
  return prompt.filter((message) =>
    message.role !== "assistant" || !message.content.length || message.content.some((part) => part.type !== "reasoning"));
}

/** The same model, with the thinking its provider sent beside the reply. */
export function withChatReasoning(model: LanguageModelV4): LanguageModelV4 {
  return {
    specificationVersion: "v4",
    provider: model.provider,
    modelId: model.modelId,
    supportedUrls: model.supportedUrls,
    async doGenerate(options: LanguageModelV4CallOptions) {
      const result = await model.doGenerate({ ...options, prompt: spoken(options.prompt) });
      const text = reasoningIn(result.response?.body, "message");
      return text ? { ...result, content: [{ type: "reasoning" as const, text }, ...result.content] } : result;
    },
    async doStream(options: LanguageModelV4CallOptions) {
      const result = await model.doStream({ ...options, prompt: spoken(options.prompt), includeRawChunks: true });
      return { ...result, stream: result.stream.pipeThrough(reasoningBeside(options.includeRawChunks === true)) };
    }
  };
}

function reasoningBeside(keepRaw: boolean): TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart> {
  let blocks = 0;
  let open: string | null = null;
  // Providers often send content: "" along with the thinking, which opens the text early. The empty start waits,
  // so that the thinking comes before the words.
  let held: LanguageModelV4StreamPart[] = [];
  return new TransformStream({
    transform(part, controller) {
      if (part.type === "raw") {
        if (keepRaw) controller.enqueue(part);
        const delta = reasoningIn(part.rawValue, "delta");
        if (!delta) return;
        if (open === null) {
          open = `reasoning-${blocks++}`;
          controller.enqueue({ type: "reasoning-start", id: open });
        }
        controller.enqueue({ type: "reasoning-delta", id: open, delta });
        return;
      }
      if (part.type === "text-start" || (part.type === "text-delta" && !part.delta)) {
        held.push(part);
        return;
      }
      // Metadata arrives with the first chunk, after its thinking, and ends nothing.
      if (open !== null && part.type !== "response-metadata") {
        controller.enqueue({ type: "reasoning-end", id: open });
        open = null;
      }
      for (const waiting of held) controller.enqueue(waiting);
      held = [];
      controller.enqueue(part);
    }
  });
}
