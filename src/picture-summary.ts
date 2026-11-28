// Pictures she sends are summed up by the model that saw them, in the same reply: after its words it writes one
// <pic-summary n="1">…</pic-summary> block per picture of that turn (the rule is in CHAT_RULES, prompts.ts). The
// block never reaches her: it is taken out wherever the reply goes (Telegram, WeCom, the web page, voice, a push),
// as a sticker's mark is (sticker-marks.ts). In the stored conversation the reply keeps it as the model wrote it,
// and her picture is swapped, once, for a short line with the picture's key in the media store, so later turns
// carry the summary instead of the picture. A picture whose block is missing or malformed stays as it was.
//
// The prompt cache: the reply is stored byte for byte, the line that takes the picture's place is fixed text plus
// the key, and the swap happens once, right after the turn; nothing is rewritten after that. The next request
// marks the message before the swapped one, so it reads the conversation up to there from the cache.

import { Buffer } from "node:buffer";
import { tool, type ToolSet, type UIMessage } from "ai";
import { z } from "zod";
import { describePicture, type MediaInput } from "./media-describe";
import type { MediaFile, MediaStore } from "./media-store";
import { picSummaries } from "./pic-summaries";

const PICTURE_MARK = "[attached picture key=";
const PICTURE_KEY = /^\[attached picture key=([a-f0-9]{32})\]/;
const IMAGE_URL = /^data:(image\/(?:jpeg|png|gif|webp));base64,([\s\S]+)$/;

type Part = { type: string; text?: string; mediaType?: string; url?: string };

export function pictureKey(part: Part): string | undefined {
  return part.type === "text" ? PICTURE_KEY.exec(part.text ?? "")?.[1] : undefined;
}

export function isPicturePart(part: Part): boolean {
  return (part.type === "file" && Boolean(part.mediaType?.startsWith("image/"))) || Boolean(pictureKey(part));
}

export function keptPicture(media: MediaStore, key: string): MediaFile | null {
  return media.kindOf(key) === "picture" ? media.get(key) : null;
}

/** What takes a summed-up picture's place in her message: fixed words and the key, the same on every request. */
export function picturePlaceholder(key: string, n: number): string {
  return `${PICTURE_MARK}${key}]\nPicture ${n}: what was worth keeping from it is in the <pic-summary n="${n}"> block of your reply to this message. read_attached_picture opens the original again.`;
}

export type PictureSwap = {
  /** Her messages with summed-up pictures swapped, only those that changed. */
  changed: UIMessage[];
  pictures: number;
  swapped: number;
  /** Why a picture stayed: no block for it, or the media store would not take it. */
  missing: number;
  unstored: number;
};

/**
 * Her messages of one turn (in order) after the reply that summed their pictures up: each picture whose number has a
 * summary is put in the media store and replaced by its placeholder. Pictures are numbered across the messages in
 * the order they were sent, from 1.
 */
export function swapSummarizedPictures(theirs: readonly UIMessage[], reply: string, media: MediaStore): PictureSwap {
  const summaries = picSummaries(reply);
  const result: PictureSwap = { changed: [], pictures: 0, swapped: 0, missing: 0, unstored: 0 };
  for (const message of theirs) {
    let touched = false;
    const parts = message.parts.map((part) => {
      if (part.type !== "file" || !part.mediaType?.startsWith("image/")) return part;
      const n = ++result.pictures;
      const image = IMAGE_URL.exec(part.url);
      if (!summaries.has(n) || !image) {
        result.missing += 1;
        return part;
      }
      const saved = media.put("picture", image[1], new Uint8Array(Buffer.from(image[2], "base64")));
      if ("error" in saved) {
        result.unstored += 1;
        return part;
      }
      result.swapped += 1;
      touched = true;
      return { type: "text" as const, text: picturePlaceholder(saved.key, n) };
    });
    if (touched) result.changed.push({ ...message, parts });
  }
  return result;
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

/** A picture read from a shared page (web/xhs.ts): its summary and a key to the original, or null without one. */
export async function capturePicture(media: MediaStore, ai: Ai, picture: MediaInput, signal: AbortSignal): Promise<string | null> {
  const summary = await described(ai, picture, signal);
  if (!summary) return null;
  const saved = media.put("picture", picture.type, picture.bytes);
  if ("error" in saved) return null;
  return `${PICTURE_MARK}${saved.key}]\n图片内容摘要：${summary}\n需要看细节可用 read_attached_picture 打开原图。`;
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
        return summary ?? "The original picture could not be read this time. Ask her to send it again if you need the detail.";
      }
    })
  };
}
