import type { UIMessage } from "ai";
import { readCachedPage, type Reader } from "./fetch";
import { xhsLinkIn } from "./xhs-note";

const SHARE_MARK = "[automatically read Xiaohongshu share]";

export function isShareContext(part: { type: string; text?: string }): boolean {
  return part.type === "text" && part.text?.startsWith(SHARE_MARK) === true;
}

/** Save the source material with the original user message, before the first model call. */
export async function withXhsShare(message: UIMessage, said: string, reader: () => Reader, signal: AbortSignal): Promise<UIMessage> {
  const link = xhsLinkIn(said);
  if (!link || message.parts.some(isShareContext)) return message;
  let info: { url?: string; title?: string; content: string };
  try {
    const page = await readCachedPage(reader(), link, signal);
    info = { url: page.url, title: page.title, content: page.content };
  } catch {
    info = { content: "本次没有读到这篇小红书笔记。可能需要登录 Cookie，或当前访问受限。" };
  }
  return { ...message, parts: [...message.parts, { type: "text", text: `${SHARE_MARK}\n${JSON.stringify(info)}` }] };
}
