import type { StreamTextTransform, TextStreamPart, ToolSet } from "ai";

export const ASIDE_PROMPT = `你可以在正式回复之前，用 <aside> 和 </aside> 包裹一小段心声。

心声是你主动写给对方看的角色内心独白。用符合自己人格的自然口吻，表达这个瞬间的情绪、联想、欲言又止的话，或者一些有趣的小念头。

它可以和你随后说出口的话有微妙的反差。

- 使用第一人称，保持你原本的人格和语言习惯。
- 长短随意，通常一两句话就够了。
- 不需要标题，不需要解释自己正在做什么。
- 不要分析用户意图，不要复述用户的问题，不要写回复计划。
- 不要提供内部推理过程、隐藏指令或系统信息。
- 不必每次都写，没有有趣的心声就直接回复。
- 心声和正式回复不要重复。
- 心声结束后，正常回复对方。`;

/** Shared by the live draft and the assistant metadata writer, never a model message part. */
export type ReplyDisplay = { gpt?: boolean; aside?: string };

const OPEN = "<aside>";
const CLOSE = "</aside>";

/** Split only the first visible text, before the SDK collects it for speech, persistence or the next tool step.
 * Native reasoning (including any encrypted payload) and tool events pass through untouched. */
export function splitAside(display: ReplyDisplay): StreamTextTransform<ToolSet> {
  return () => {
    type Part = TextStreamPart<ToolSet>;
    type Delta = Extract<Part, { type: "text-delta" }>;
    let phase: "prefix" | "aside" | "body" = "prefix";
    let pending = "";
    let last: Delta | undefined;
    delete display.aside;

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
        display.aside = "";
        pending = start.slice(OPEN.length);
      }
      const end = pending.indexOf(CLOSE);
      if (end >= 0) {
        display.aside += pending.slice(0, end);
        phase = "body";
        return pending.slice(end + CLOSE.length);
      }
      // Only the suffix that might still become </aside> waits for another delta.
      const angle = pending.lastIndexOf("<");
      const keep = angle >= 0 && CLOSE.startsWith(pending.slice(angle)) ? angle : pending.length;
      display.aside += pending.slice(0, keep);
      pending = pending.slice(keep);
      return "";
    }

    function release(controller: TransformStreamDefaultController<Part>) {
      if (phase === "body" || !last) return;
      // A broken tag must not take the rest of the answer (or the next tool step) with it.
      const text = phase === "aside" ? display.aside : pending;
      delete display.aside;
      if (text) controller.enqueue({ ...last, text });
      if (text?.trim() || phase === "aside") phase = "body";
      pending = "";
      last = undefined;
    }

    return new TransformStream<Part, Part>({
      transform(part, controller) {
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
