import { Buffer } from "node:buffer";
import { tool, type ToolSet, type UIMessage } from "ai";
import { z } from "zod";
import { describePicture, type MediaInput } from "./media-describe";
import type { MediaFile, MediaStore } from "./media-store";

const PICTURE_MARK = "[attached picture key=";
const PICTURE_KEY = /^\[attached picture key=([a-f0-9]{32})\]/;
// Beside a picture that went to the model as it is: its key, so it can be read again after it leaves recent context.
const KEPT_MARK = "[picture kept key=";
const KEPT_KEY = /^\[picture kept key=([a-f0-9]{32})\]/;
const IMAGE_URL = /^data:(image\/(?:jpeg|png|gif|webp));base64,([\s\S]+)$/;

type Part = { type: string; text?: string; mediaType?: string };

export function pictureKey(part: Part): string | undefined {
  return part.type === "text" ? PICTURE_KEY.exec(part.text ?? "")?.[1] : undefined;
}

/** The key line beside a picture that kept its original part. Not a picture of its own. */
export function isKeptPictureNote(part: Part): boolean {
  return part.type === "text" && KEPT_KEY.test(part.text ?? "");
}

export function isPicturePart(part: Part): boolean {
  return (part.type === "file" && Boolean(part.mediaType?.startsWith("image/"))) || Boolean(pictureKey(part));
}

/** Why a description failed, as a category only: an upstream error's text may quote the picture or a key. */
function failureOf(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return "turn-budget";
  const name = error instanceof Error ? error.name : "";
  return name === "TimeoutError" || name === "AbortError" ? "timeout" : "error";
}

/** Describe a picture, and say in the Worker's logs why it failed, with its size and how long it took. */
async function described(ai: Ai, picture: MediaInput, signal: AbortSignal, question?: string): Promise<string | null> {
  const started = Date.now();
  const log = (failure: string) =>
    console.log("picture-summary:", JSON.stringify({ failure, ms: Date.now() - started, type: picture.type, bytes: picture.bytes.length }));
  try {
    const summary = await describePicture(ai, picture, signal, question);
    if (!summary) log("empty");
    return summary;
  } catch (error) {
    log(failureOf(error, signal));
    return null;
  }
}

const summaryLine = (key: string, summary: string) => `${PICTURE_MARK}${key}]\n图片内容摘要：${summary}\n需要看细节可用 read_attached_picture 打开原图。`;
const keptLine = (key: string) => `${KEPT_MARK}${key}]\n上面这张图没生成内容摘要，原图已在这条消息里。图片离开近期对话后，可用 read_attached_picture 按这个 key 重读。`;

export function keptPicture(media: MediaStore, key: string): MediaFile | null {
  return media.kindOf(key) === "picture" ? media.get(key) : null;
}

/** One text part for the conversation and the existing media store for the actual image. Null without a summary. */
export async function capturePicture(media: MediaStore, ai: Ai, picture: MediaInput, signal: AbortSignal): Promise<string | null> {
  const summary = await described(ai, picture, signal);
  if (!summary) return null;
  const saved = media.put("picture", picture.type, picture.bytes);
  if ("error" in saved) return null;
  return summaryLine(saved.key, summary);
}

/**
 * Replace only new, supported picture attachments that got a summary. A picture without one stays as it came, so
 * the chat model still sees it, with its key beside it for later. Old file parts remain readable as before.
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
    const summary = await described(ai, picture, signal);
    const saved = media.put("picture", picture.type, picture.bytes);
    if ("error" in saved) parts.push(part);
    else if (summary) parts.push({ type: "text", text: summaryLine(saved.key, summary) });
    else parts.push(part, { type: "text", text: keptLine(saved.key) });
  }
  return { ...message, parts };
}

export function pictureTools(media: () => MediaStore, ai: Ai): ToolSet {
  return {
    read_attached_picture: tool({
      description: "Read the original picture by its key in an [attached picture key=…] or [picture kept key=…] line, when you need more detail than its summary or the picture is no longer in the conversation. Returns what is visible in the picture.",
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
