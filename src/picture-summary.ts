import { Buffer } from "node:buffer";
import { tool, type ToolSet, type UIMessage } from "ai";
import { z } from "zod";
import { describePicture, type MediaInput } from "./media-describe";
import type { MediaFile, MediaStore } from "./media-store";

const PICTURE_MARK = "[attached picture key=";
const PICTURE_KEY = /^\[attached picture key=([a-f0-9]{32})\]/;
const IMAGE_URL = /^data:(image\/(?:jpeg|png|gif|webp));base64,([\s\S]+)$/;

type Part = { type: string; text?: string; mediaType?: string };

export function pictureKey(part: Part): string | undefined {
  return part.type === "text" ? PICTURE_KEY.exec(part.text ?? "")?.[1] : undefined;
}

export function isPicturePart(part: Part): boolean {
  return (part.type === "file" && Boolean(part.mediaType?.startsWith("image/"))) || Boolean(pictureKey(part));
}

/** Describe a picture, and say in the Worker's logs why it failed: never the picture or its text. */
async function described(ai: Ai, picture: MediaInput, signal: AbortSignal, question?: string): Promise<string | null> {
  const started = Date.now();
  try {
    const summary = await describePicture(ai, picture, signal, question);
    if (!summary) console.log("picture-summary: empty answer", JSON.stringify({ type: picture.type, bytes: picture.bytes.length, ms: Date.now() - started }));
    return summary;
  } catch (error) {
    console.log("picture-summary: failed", JSON.stringify({
      type: picture.type, bytes: picture.bytes.length, ms: Date.now() - started, aborted: signal.aborted,
      error: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 200) : "unknown"
    }));
    return null;
  }
}

export function keptPicture(media: MediaStore, key: string): MediaFile | null {
  return media.kindOf(key) === "picture" ? media.get(key) : null;
}

/** One text part for the conversation and the existing media store for the actual image. Null without a summary. */
export async function capturePicture(media: MediaStore, ai: Ai, picture: MediaInput, signal: AbortSignal): Promise<string | null> {
  const summary = await described(ai, picture, signal);
  if (!summary) return null;
  const saved = media.put("picture", picture.type, picture.bytes);
  if ("error" in saved) return null;
  return `${PICTURE_MARK}${saved.key}]\n图片内容摘要：${summary}\n需要看细节可用 read_attached_picture 打开原图。`;
}

/**
 * Replace only new, supported picture attachments that got a summary. A picture without one stays as it came,
 * so the chat model still sees it. Old file parts remain readable as before.
 */
export async function summarizePictures(message: UIMessage, media: MediaStore, ai: Ai, turn: AbortSignal): Promise<UIMessage> {
  if (!message.parts.some(isPicturePart)) return message;
  const signal = AbortSignal.any([turn, AbortSignal.timeout(26_000)]);
  const parts: UIMessage["parts"] = [];
  for (const part of message.parts) {
    const image = part.type === "file" ? IMAGE_URL.exec(part.url) : null;
    if (!image) {
      parts.push(part);
      continue;
    }
    const picture = { type: image[1], bytes: Buffer.from(image[2], "base64") };
    const text = await capturePicture(media, ai, picture, signal);
    parts.push(text ? { type: "text", text } : part);
  }
  return { ...message, parts };
}

export function pictureTools(media: () => MediaStore, ai: Ai): ToolSet {
  return {
    read_attached_picture: tool({
      description: "Read the original picture by its key in an [attached picture key=…] line, when you need more detail than its summary. Returns what is visible in the picture.",
      inputSchema: z.object({ key: z.string().regex(/^[a-f0-9]{32}$/), question: z.string().max(500).optional() }),
      execute: async ({ key, question }, { abortSignal }) => {
        const picture = keptPicture(media(), key);
        if (!picture) return "The original picture is no longer available.";
        const signal = abortSignal ?? AbortSignal.timeout(30_000);
        // One more try: the picture reader sometimes times out or is briefly busy.
        const summary = await described(ai, picture, signal, question) ?? (signal.aborted ? null : await described(ai, picture, signal, question));
        return summary ?? "The original picture could not be read this time. Ask her to send it again; a picture sent again reaches you as it is when no summary can be made.";
      }
    })
  };
}
