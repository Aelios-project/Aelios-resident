// The conversation as the ACP box takes it (acp-box/prompt.mjs): each message as text by "User" or "You" with optional images,
// with a mark (a hash of the conversation up to it) so the box can tell what its live session already heard. Tool
// calls and their results are short lines of text: the helper only takes the calls it made itself back, and those
// arrive as `results`.

import { ATTACH_MARK, attachedFileOf, safeName } from "./attachments";
import { base64 } from "./base64";
import { blocksOf, saidIn, sha256, type Block, type Message } from "./claude-code";
import { withoutNotNow } from "./gpt-aside";
import { isNote } from "./prompts";

export const BOX_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const BOX_FILES_TURN_MAX_BYTES = 16 * 1024 * 1024;
// Leave room for the Durable Object RPC and WebSocket envelopes.
export const BOX_TURN_MAX_BYTES = 28 * 1024 * 1024;
const encoder = new TextEncoder();
export type BoxImage = { type: "image"; data: string; mimeType: string };
export type BoxFile = { name: string; data: string; mimeType: string };
export type FileLoader = (key: string) => { type: string; bytes: Uint8Array } | null;
export type BoxMessage = { who: "User" | "You"; text: string; mark: string; images?: BoxImage[]; files?: BoxFile[] };

/** Pictures stay binary content, including a past tool result when a session must be seeded again. */
function imagesOf(content: unknown): BoxImage[] {
  return blocksOf(content).flatMap((block): BoxImage[] => {
    if (block.type === "tool_result") return imagesOf(block.content);
    if (block.type !== "image") return [];
    const source = block.source as { type?: unknown; data?: unknown; media_type?: unknown } | undefined;
    if (source?.type !== "base64" || typeof source.data !== "string" || !source.data || typeof source.media_type !== "string" || !source.media_type.startsWith("image/")) {
      throw new Error("Kiro pictures require base64 image data and an image media type");
    }
    return [{ type: "image", data: source.data, mimeType: source.media_type }];
  });
}

const TOOL_TEXT_MAX = 4000;
const clip = (text: string) => (text.length > TOOL_TEXT_MAX ? `${text.slice(0, TOOL_TEXT_MAX)}…` : text);

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  return blocksOf(content)
    .map((block) => (block.type === "text" ? String(block.text ?? "") : block.type === "image" ? "[picture]" : ""))
    .filter(Boolean)
    .join("\n");
}

/** One message as text; pictures and documents as short markers. */
export function textOf(message: Message): string {
  return blocksOf(message.content)
    .map((block: Block) => {
      switch (block.type) {
        case "text":
          return String(block.text ?? "");
        case "image":
          return "[picture]";
        case "document":
          return "[document]";
        case "tool_use":
          return clip(`[used the tool ${String(block.name ?? "")}: ${JSON.stringify(block.input ?? {})}]`);
        case "tool_result":
          return clip(`[the tool's result${block.is_error ? " (error)" : ""}]\n${resultText(block.content)}`);
        default:
          return "";
      }
    })
    .filter(Boolean)
    .join("\n");
}

/** Allocate both attachment budgets to the most recent messages first. */
function filesByMessage(messages: Message[], loadFile: FileLoader, remainingRaw: number, remainingWire: number): Map<number, BoxFile[]> {
  const selected = new Map<number, BoxFile[]>();
  for (let index = messages.length - 1; index >= 0 && remainingRaw > 0 && remainingWire > 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "user") continue;
    const seen = new Set<string>();
    const files: BoxFile[] = [];
    for (const block of blocksOf(message.content)) {
      if (block.type !== "text" || typeof block.text !== "string" || !block.text.includes(ATTACH_MARK)) continue;
      for (const line of block.text.split("\n")) {
        const file = attachedFileOf(line);
        if (!file || seen.has(file.key)) continue;
        seen.add(file.key);
        const kept = loadFile(file.key);
        if (!kept || !kept.bytes.length || kept.bytes.length > BOX_FILE_MAX_BYTES || kept.bytes.length > remainingRaw) continue;
        const name = safeName(file.name);
        const mimeType = kept.type || file.type;
        const fileWire = Math.ceil(kept.bytes.length / 3) * 4 + encoder.encode(JSON.stringify({ name, mimeType })).byteLength + 64;
        if (fileWire > remainingWire) continue;
        files.push({ name, data: base64(kept.bytes), mimeType });
        remainingRaw -= kept.bytes.length;
        remainingWire -= fileWire;
      }
    }
    if (files.length) selected.set(index, files);
  }
  return selected;
}

/** Each mark covers every message up to and including its own. */
export async function boxMessages(
  messages: Message[], loadFile?: FileLoader,
  { maxTurnBytes = BOX_FILES_TURN_MAX_BYTES, maxWireBytes = BOX_TURN_MAX_BYTES, reservedBytes = 0, markSalt = "" } = {}
): Promise<BoxMessage[]> {
  const entries = messages.map((message): BoxMessage => {
    const who = message.role === "assistant" ? "You" : "User";
    const text = textOf(message);
    const images = who === "User" ? imagesOf(message.content) : [];
    return { who, text, mark: "", ...(images.length ? { images } : {}) };
  });
  if (loadFile && entries.some((entry) => entry.who === "User" && entry.text.includes(ATTACH_MARK))) {
    // Count JSON-escaped text and the existing base64 images without copying the image payloads.
    let baseBytes = reservedBytes;
    for (const { text, images } of entries) {
      baseBytes += encoder.encode(JSON.stringify(text)).byteLength + 128;
      for (const image of images ?? []) baseBytes += image.data.length + image.mimeType.length + 64;
    }
    for (const [index, files] of filesByMessage(messages, loadFile, maxTurnBytes, maxWireBytes - baseBytes)) entries[index].files = files;
  }
  let mark = markSalt;
  for (const entry of entries) {
    const { who, text, images, files } = entry;
    // Text-only marks stay compatible. Changed media invalidates what the live session has seen.
    const pictureMark = images?.length ? `\n${await sha256(JSON.stringify(images))}` : "";
    const fileMark = files?.length ? `\n${await sha256(JSON.stringify(files))}` : "";
    entry.mark = mark = await sha256(`${mark}\n${who}\n${withoutNotNow(text)}${pictureMark}${fileMark}`);
  }
  return entries;
}

/** The tool_result blocks of the newest message when it is only results: the calls the reply before stopped at. */
export function resultsIn(last: Message | undefined): Block[] {
  const blocks = blocksOf(last?.content);
  if (!blocks.length || blocks.some((block) => block.type !== "tool_result")) return [];
  return blocks.map((block) => ({
    type: "tool_result",
    tool_use_id: String(block.tool_use_id ?? ""),
    content: typeof block.content === "string" ? [{ type: "text", text: block.content }] : blocksOf(block.content).map(({ cache_control: _c, ...part }) => part),
    ...(block.is_error ? { is_error: true } : {})
  }));
}

/**
 * Who said what this turn, for long-term memory: the user's own message that began the turn (not a note of the
 * system's), the reply's text before the calls it stopped at, and whether the turn goes on from tool results.
 */
export function turnOf(messages: Message[]): { said: string; before: string; hers: boolean; goesOn: boolean } {
  const goesOn = resultsIn(messages.at(-1)).length > 0;
  const start = messages.findLastIndex((message) => message.role === "user" && blocksOf(message.content).some((block) => block.type !== "tool_result"));
  const said = start < 0 ? "" : saidIn(messages[start].content);
  const before = goesOn ? messages.slice(start + 1).filter((message) => message.role === "assistant").map((message) => saidIn(message.content)).join("") : "";
  return { said, before, hers: Boolean(said) && !isNote(said.trimStart()), goesOn };
}
