// The summary blocks a reply ends with, one per picture she sent in that turn (picture-summary.ts): found, and
// taken out of the words wherever they go. Plain text only, so the doors and their tests need nothing else.

const OPEN = "<pic-summary";
const CLOSE = "</pic-summary>";
/** One whole block. Global: use it with replace or matchAll, not test. */
export const PIC_SUMMARY = /<pic-summary\b[^>]*>[\s\S]*?<\/pic-summary>/g;
const WELL_FORMED = /<pic-summary n="(\d{1,2})">([\s\S]*?)<\/pic-summary>/g;
// A block that was opened and not closed, to the end of the text.
export const UNCLOSED_PIC_SUMMARY = /<pic-summary\b[\s\S]*$/;

/** The length of the end of `text` that could be the start of a block still being written ("<", "<pic-", …). */
function openingTail(text: string): number {
  for (let length = Math.min(OPEN.length, text.length); length > 0; length -= 1) {
    if (OPEN.startsWith(text.slice(-length))) return length;
  }
  return 0;
}

function tidy(text: string): string {
  return text.replace(/[^\S\n]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * The words of a reply without its summary blocks. A block not closed yet is taken out to the end; `live` (a reply
 * still coming in) also holds back an end that may be the start of one. Words without a block are left untouched.
 */
export function withoutPicSummaries(text: string, live = false): string {
  if (!text.includes("<")) return text;
  let words = text.includes(OPEN) ? text.replace(PIC_SUMMARY, "").replace(UNCLOSED_PIC_SUMMARY, "") : text;
  if (live) words = words.slice(0, words.length - openingTail(words));
  return words === text ? text : tidy(words);
}

/** The summaries in a reply, by picture number. Only well-formed blocks with words in them count; the first wins. */
export function picSummaries(text: string): Map<number, string> {
  const found = new Map<number, string>();
  if (!text.includes(OPEN)) return found;
  for (const [, n, summary] of text.matchAll(WELL_FORMED)) {
    const number = Number(n);
    if (number > 0 && summary.trim() && !found.has(number)) found.set(number, summary.trim());
  }
  return found;
}

export type StreamPart = string | { type: string; text?: string };

/**
 * A reply's text as it comes in, a piece at a time, without its summary blocks: what may be the start of one is held
 * back until it is clearly not, and a block is dropped whole once it closes (or when the reply ends without closing it).
 */
export class PicSummaryFilter {
  private pending = "";

  /** The words that can be shown now, from what came in so far. */
  push(delta: string): string {
    this.pending += delta;
    let out = "";
    for (;;) {
      const at = this.pending.indexOf(OPEN);
      if (at < 0) {
        const hold = openingTail(this.pending);
        out += this.pending.slice(0, this.pending.length - hold);
        this.pending = this.pending.slice(this.pending.length - hold);
        return out;
      }
      out += this.pending.slice(0, at);
      this.pending = this.pending.slice(at);
      const end = this.pending.indexOf(CLOSE);
      if (end < 0) return out;
      this.pending = this.pending.slice(end + CLOSE.length);
    }
  }

  /** What was held back, once the reply is all in: nothing if it was a block left open. */
  end(): string {
    const rest = this.pending.startsWith(OPEN) ? "" : this.pending;
    this.pending = "";
    return rest;
  }
}

/** The same for a reply streaming to a door (Telegram, WeCom). */
export async function* hidePicSummaries(parts: AsyncIterable<StreamPart>): AsyncGenerator<string> {
  const filter = new PicSummaryFilter();
  for await (const part of parts) {
    const out = filter.push(typeof part === "string" ? part : part.type === "markdown_text" ? (part.text ?? "") : "");
    if (out) yield out;
  }
  const rest = filter.end();
  if (rest) yield rest;
}
