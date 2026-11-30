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
//
// read_attached_picture opens a kept picture again when the resident wants to look itself. Claude gets the original
// in the tool's result for that turn only; later turns carry a fixed line with its key in its place
// (withoutOpenedPictures), and the first request after marks the message before it for the cache, as above. Other
// models that see pictures (GPT, Gemini, …) cannot take one in a tool's result on Chat Completions, so the result
// says the picture follows and each step of that turn adds it in a message of hers right after (withFollowingPictures). Pictures
// of a shared note (web/xhs.ts) are read by the web reader's model (WEB_FETCH_MODEL) and kept by key the same way.

import { Buffer } from "node:buffer";
import { tool, type ModelMessage, type ToolSet, type UIMessage } from "ai";
import { z } from "zod";
import type { MediaInput, PictureReader } from "./media-describe";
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

/** An upstream error's status and a brief, scrubbed diagnostic for the Worker's logs. */
export function failureDetail(error: unknown): { status?: number; detail?: string } {
  if (!(error instanceof Error)) return {};
  const info = error as { statusCode?: unknown; status?: unknown };
  const status = info.statusCode ?? info.status;
  const detail = error.message.replace(/data:[^\s"']+/g, "data:…").replace(/https?:\/\/\S+/gi, "<url>")
    .replace(/\b(Bearer|Basic)\s+[^\s"',;]+/gi, "$1 …")
    .replace(/\b(api[-_ ]?key|token|secret|authorization)\s*[:=]\s*["']?[^\s"',;]+/gi, "$1=…")
    .replace(/[A-Za-z0-9_\-+/=]{24,}/g, "…").replace(/\s+/g, " ").slice(0, 160);
  return { ...(typeof status === "number" ? { status } : {}), ...(detail ? { detail } : {}) };
}

type Description = { summary: string; error?: never } | { summary: null; error: string };

function pictureFailure(failure: string, status?: number): string {
  if (failure === "empty") return "看图模型返回为空";
  if (failure === "timeout") return "看图超时";
  if (failure === "turn-budget") return "本轮读取超时";
  switch (status) {
    case 401: return "看图服务未通过认证（HTTP 401）";
    case 402: return "看图服务要求付费或余额不足（HTTP 402）";
    case 403: return "看图服务拒绝了请求（HTTP 403）";
    case 404: return "看图模型或接口找不到（HTTP 404）";
    case 429: return "看图服务达到调用限制（HTTP 429）";
    default: return status ? `看图模型调用失败（HTTP ${status}）` : "看图模型调用失败";
  }
}

/** Keep a safe reason in the summary and the upstream diagnostic in the Worker's logs. */
async function described(reader: PictureReader, picture: MediaInput, signal: AbortSignal, question?: string): Promise<Description> {
  const started = Date.now();
  const failed = (failure: string, error?: unknown): Description => {
    const detail = failureDetail(error);
    console.log("picture-summary:", JSON.stringify({ failure, ...detail, model: reader.model, ms: Date.now() - started, type: picture.type, bytes: picture.bytes.length }));
    return { summary: null, error: pictureFailure(failure, detail.status) };
  };
  try {
    signal.throwIfAborted();
    const summary = (await reader.read(picture, signal, question))?.trim();
    return summary ? { summary } : failed("empty");
  } catch (error) {
    return failed(failureOf(error, signal), error);
  }
}

/** Twice at most: the reader sometimes times out or is briefly busy. */
async function describedAgain(reader: PictureReader, picture: MediaInput, signal: AbortSignal, question?: string): Promise<Description> {
  const first = await described(reader, picture, signal, question);
  return first.summary || signal.aborted ? first : described(reader, picture, signal, question);
}

/** A picture described for a page, and its key when the original was stored. */
export type CapturedPicture = { key?: string; text: string; summarized: boolean };

export async function capturePicture(media: MediaStore, reader: PictureReader | undefined, picture: MediaInput, signal: AbortSignal): Promise<CapturedPicture> {
  const result = reader ? await describedAgain(reader, picture, signal) : { summary: null, error: "未配置看图模型 WEB_FETCH_MODEL" };
  const saved = media.put("picture", picture.type, picture.bytes);
  const summary = result.summary ? `图片内容摘要：${result.summary}` : `图片内容摘要：未能读取，${result.error}。`;
  return "error" in saved
    ? { text: `${summary}\n原图未能保存。`, summarized: Boolean(result.summary) }
    : { key: saved.key, text: `${PICTURE_MARK}${saved.key}]\n${summary}\n想亲自看可以用 read_attached_picture 打开原图。`, summarized: Boolean(result.summary) };
}

const OPENED_MARK = "[opened picture key=";
const OPENED_KEY = /^\[opened picture key=([a-f0-9]{32})\]/;

const FOLLOWS_MARK = "[picture follows key=";
const FOLLOWS_KEY = /^\[picture follows key=([a-f0-9]{32})\]/;

/** What read_attached_picture keeps in the conversation: the key, and the reader's words when it described it. */
type Opened = { key: string; shown?: boolean; follows?: boolean; text?: string };

/** What an opened picture leaves in a later turn's request: fixed words and the key, the same on every request. */
export function openedPlaceholder(key: string): string {
  return `${OPENED_MARK}${key}]\nYou opened this picture in an earlier turn; what you needed from it is in your reply then. read_attached_picture opens it again.`;
}

/**
 * read_attached_picture: the resident looks at a kept picture again. A chat model that takes a picture in a tool's
 * result (Claude on the Messages API) gets the original itself, for the turn it opened it in; another model that
 * sees pictures (follows) gets it in a message right after the result, for that turn; any other model gets the web
 * reader's description, with its question, when the reader takes pictures.
 */
export function pictureTools(media: () => MediaStore, options: { sees: () => boolean; follows?: () => boolean; reader?: () => PictureReader | undefined }): ToolSet {
  return {
    read_attached_picture: tool({
      description: "Open a kept picture again by its key in an [attached picture key=…] line, to look at it yourself when you need more than what was kept of it. Ask a question to say what you are looking for.",
      inputSchema: z.object({ key: z.string().regex(/^[a-f0-9]{32}$/), question: z.string().max(500).optional() }),
      execute: async ({ key, question }, { abortSignal }): Promise<Opened> => {
        const picture = keptPicture(media(), key);
        if (!picture) return { key, text: "The original picture is no longer available." };
        if (options.sees()) return { key, shown: true };
        if (options.follows?.()) return { key, follows: true };
        const reader = options.reader?.();
        if (!reader) return { key, text: "The original picture cannot be opened with this model, and no picture reader is set (WEB_FETCH_MODEL)." };
        const result = await describedAgain(reader, picture, abortSignal ?? AbortSignal.timeout(45_000), question);
        return { key, text: result.summary ?? `The original picture could not be read this time (${result.error}). Ask her to send it again if you need the detail.` };
      },
      toModelOutput: ({ output }) => {
        const opened = output as Opened;
        if (opened.follows) return { type: "text", value: followsLine(opened.key) };
        const picture = opened.shown ? keptPicture(media(), opened.key) : null;
        if (!picture) return { type: "text", value: opened.text ?? "The original picture is no longer available." };
        return { type: "content", value: [
          { type: "text", text: `${OPENED_MARK}${opened.key}]` },
          { type: "file", mediaType: picture.type, data: { type: "data", data: picture.bytes } }
        ] };
      }
    })
  };
}

/** The result of read_attached_picture when the picture comes in the next message. */
function followsLine(key: string): string {
  return `${FOLLOWS_MARK}${key}]\nThe picture is in the next message.`;
}

/**
 * A step's request for a model that sees pictures only in her messages: after each tool message of this turn (after
 * her latest message) whose read_attached_picture result says the picture follows, one message of hers carrying those
 * pictures. Nothing is stored; every step of the turn adds them the same way, and later turns carry the placeholder
 * (withoutOpenedPictures). Returns null when there is nothing to add.
 */
export function withFollowingPictures(messages: ModelMessage[], media: MediaStore): ModelMessage[] | null {
  const latest = messages.findLastIndex((message) => message.role === "user");
  let added = false;
  const result = messages.flatMap((message, i) => {
    if (i <= latest || message.role !== "tool" || !Array.isArray(message.content)) return [message];
    const pictures = (message.content as ToolResultLike[]).flatMap((part) => {
      if (part.type !== "tool-result" || part.toolName !== "read_attached_picture" || part.output?.type !== "text") return [];
      const key = FOLLOWS_KEY.exec(String(part.output.value ?? ""))?.[1];
      const picture = key ? keptPicture(media, key) : null;
      return key && picture ? [{ key, picture }] : [];
    });
    if (!pictures.length) return [message];
    added = true;
    return [message, { role: "user", content: pictures.flatMap(({ key, picture }) => [
      { type: "text" as const, text: `[opened picture key=${key}] (from read_attached_picture)` },
      { type: "file" as const, mediaType: picture.type, data: picture.bytes }
    ]) } as ModelMessage];
  });
  return added ? result : null;
}

type ToolResultLike = { type: string; toolCallId?: string; toolName?: string; output?: { type: string; value?: unknown } };

/**
 * A later turn's request: each picture read_attached_picture showed in an earlier turn (before her latest message)
 * goes as its fixed placeholder, so the picture is carried only in the turn it was opened. Messages are not changed
 * otherwise. Returns the request's messages and the tool-call ids it rewrote.
 */
export function withoutOpenedPictures(messages: ModelMessage[]): { messages: ModelMessage[]; rewritten: string[] } {
  const latest = messages.findLastIndex((message) => message.role === "user");
  const rewritten: string[] = [];
  const result = messages.map((message, i) => {
    if (i > latest || message.role !== "tool" || !Array.isArray(message.content)) return message;
    let touched = false;
    const content = (message.content as ToolResultLike[]).map((part) => {
      if (part.type !== "tool-result" || part.toolName !== "read_attached_picture") return part;
      const first = part.output?.type === "content" ? (part.output.value as { type: string; text?: string }[] | undefined)?.[0] : undefined;
      const key = first?.type === "text" ? OPENED_KEY.exec(first.text ?? "")?.[1]
        : part.output?.type === "text" ? FOLLOWS_KEY.exec(String(part.output.value ?? ""))?.[1] : undefined;
      if (!key) return part;
      touched = true;
      if (part.toolCallId) rewritten.push(part.toolCallId);
      return { ...part, output: { type: "text", value: openedPlaceholder(key) } };
    });
    return touched ? ({ ...message, content } as ModelMessage) : message;
  });
  return { messages: rewritten.length ? result : messages, rewritten };
}
