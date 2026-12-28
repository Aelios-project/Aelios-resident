// collect: the resident putting a picture or a file of the chat into the album (收藏) itself, when COLLECT is on (off by
// default: a tool is in every request, so whoever does not want this does not pay for it). The same album, and the same
// place in it, as the star on the page (resident/collection-service.ts): what one of them kept, the other finds kept.
import { tool, type ToolSet, type UIMessage } from "ai";
import { z } from "zod";
import { attachedFileOf } from "./attachments";
import type { MadeFile } from "./made-files";
import { isPicturePart, pictureKey } from "./picture-summary";

/** One thing of the chat: a picture of a message, by its place there, or a file (or a picture kept without its message) by its key. */
export type CollectRef = { message: string; n: number } | { key: string };

export const COLLECT_DESCRIPTION =
  "Put a picture or a file from this chat into the album (收藏) the two of you keep. It stays there for good, when the chat's own copies are long cleared out, and they can leaf through it like stamps. " +
  "For what means something to you both, now and then, not for everything. The album is not your memory: nothing in it comes back to you by itself.";

const input = z.object({
  what: z.string().max(200).optional().describe("The key in its [attached picture key=…] or [attached file … key=…] line, or the name of a file you made. Leave it out for the latest picture here, theirs or yours."),
  which: z.number().int().min(1).max(20).optional().describe("Which picture of that message, from 1, when it has several."),
  note: z.string().max(500).optional().describe("A line on its back, in your own words.")
});
export type CollectAsked = z.infer<typeof input>;
export type Collected = { kept: string; number: number; note?: string } | { error: string };

export function collectTools(collect: (asked: CollectAsked) => Promise<Collected>): ToolSet {
  return { collect: tool({ description: COLLECT_DESCRIPTION, inputSchema: input, execute: async (asked) => collect(asked) }) };
}

/** Where the things of the chat are looked for. */
export type ChatThings = {
  messages: UIMessage[];
  /** Files its replies handed over, the newest first; `message` is empty for one of the reply being written. */
  made: (MadeFile & { message: string; at: number })[];
  kindOf(key: string): string | null;
};
export type FoundThing = { ref: CollectRef; name?: string; at?: number };

const PICTURE_NAME = /\.(?:png|jpe?g|gif|webp|svg)$/i;
const saidAt = (message: UIMessage | undefined): number | undefined => {
  const meta = message?.metadata as { at?: number; messenger?: { message?: { createdAt?: string } } } | undefined;
  const at = meta?.at ?? Date.parse(meta?.messenger?.message?.createdAt ?? "");
  return Number.isFinite(at) ? at : undefined;
};

export function findThing(things: ChatThings, asked: Pick<CollectAsked, "what" | "which">): FoundThing | { error: string } {
  const what = asked.what?.trim() ?? "";
  const theirs = things.messages.filter((message) => message.role === "user");
  const picturesOf = (message: UIMessage) => message.parts.filter(isPicturePart);
  const madeFile = (file: ChatThings["made"][number]): FoundThing => ({ ref: { key: file.key }, name: file.name, at: file.at });

  if (!what) {
    const last = theirs.findLast((message) => picturesOf(message).length);
    const own = things.made.find((file) => PICTURE_NAME.test(file.name));
    if (own && (!last || own.at > (saidAt(last) ?? Number.POSITIVE_INFINITY))) return madeFile(own);
    if (!last) return { error: "There is no picture here to keep." };
    const count = picturesOf(last).length;
    if (count > 1 && !asked.which) return { error: `Their latest message with pictures has ${count}: say which.` };
    const n = (asked.which ?? 1) - 1;
    return n < count ? { ref: { message: last.id, n }, at: saidAt(last) } : { error: `That message has ${count}.` };
  }
  if (/^[0-9a-f]{32}$/.test(what)) {
    const kind = things.kindOf(what);
    if (kind === "picture") {
      for (const message of theirs) {
        const n = picturesOf(message).findIndex((part) => pictureKey(part) === what);
        if (n >= 0) return { ref: { message: message.id, n }, at: saidAt(message) };
      }
      return { ref: { key: what } };
    }
    const own = things.made.find((file) => file.key === what);
    if (own) return madeFile(own);
    if (kind === "file") return theirFile(theirs, (file) => file.key === what) ?? { ref: { key: what } };
    return { error: "It is no longer here: the chat's own copies are cleared out after a while." };
  }
  const own = things.made.find((file) => file.name === what) ?? things.made.find((file) => file.name.startsWith(`${what}.`));
  if (own) return madeFile(own);
  return theirFile(theirs, (file) => file.name === what) ?? { error: `No file called ${what} here.` };
}

function theirFile(theirs: UIMessage[], wanted: (file: { key: string; name: string }) => boolean): FoundThing | null {
  for (const message of theirs.toReversed()) {
    for (const part of message.parts) {
      const file = part.type === "text" ? attachedFileOf(part.text) : null;
      if (file && wanted(file)) return { ref: { key: file.key }, name: file.name, at: saidAt(message) };
    }
  }
  return null;
}
