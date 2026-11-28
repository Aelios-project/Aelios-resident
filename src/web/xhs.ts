import { sniff } from "../stickers";
import type { DescribeMedia, MediaInput, VideoReader } from "../media-describe";
import { boundedBody } from "./bounded-body";
import { renderInBrowser, WEB_USER_AGENT, type BrowserCookies } from "./browser";
import { headersFor, type SiteKey } from "./site-keys";
import { validateUrlWithDns } from "./validate-url";
import { noteId, parseXhsNote, xhsMediaUrl, xhsUrl, type XhsNote } from "./xhs-note";

const HTML_BYTES = 4 * 1024 * 1024;
const IMAGE_BYTES = 3 * 1024 * 1024;
const VIDEO_BYTES = 12 * 1024 * 1024;
const MAX_IMAGES = 4;
const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const UNREADABLE = "小红书没有返回这篇笔记的内容，可能需要登录、更新 Cookie，或当前访问受限。";

export type XhsMedia = { picture?: DescribeMedia; video?: VideoReader };

class Unavailable extends Error {}

function cookieFor(keys: readonly SiteKey[], url: URL): string | undefined {
  if (!noteId(url)) return undefined;
  const headers = headersFor(keys, url.href);
  return headers ? new Headers(headers).get("cookie") ?? undefined : undefined;
}

function browserCookies(cookie: string | undefined, url: URL): BrowserCookies {
  return (cookie ?? "").split(";").flatMap((part) => {
    const entry = /^([!#$%&'*+.^_`|~\w-]+)=(.*)$/.exec(part.trim());
    return entry ? [{ name: entry[1], value: entry[2], url: `${url.origin}/`, secure: true, httpOnly: true }] : [];
  });
}

async function get(
  start: URL,
  acceptUrl: (url: string) => URL | null,
  headers: (url: URL) => HeadersInit,
  signal: AbortSignal,
  openInBrowser?: (url: URL) => boolean
): Promise<{ url: URL; response?: Response }> {
  const dns = new Map<string, Promise<string[]>>();
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    signal.throwIfAborted();
    if (!(await validateUrlWithDns(url.href, dns)).valid) throw new Unavailable(UNREADABLE);
    // Stop at the validated note URL so the browser can open it with its own scoped cookies.
    if (openInBrowser?.(url)) return { url };
    const response = await fetch(url.href, { redirect: "manual", headers: headers(url), signal });
    if (!REDIRECTS.has(response.status)) return { url, response };
    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => {});
    const next = location && acceptUrl(new URL(location, url).href);
    if (!next) throw new Unavailable(UNREADABLE);
    url = next;
  }
  throw new Unavailable(UNREADABLE);
}

async function notePage(start: URL, browser: BrowserRun | undefined, keys: readonly SiteKey[], signal: AbortSignal): Promise<{ url: URL; note: XhsNote }> {
  const requested = noteId(start);
  let url = start;
  try {
    const page = await get(start, xhsUrl, (target) => {
      const cookie = cookieFor(keys, target);
      return { accept: "text/html,application/xhtml+xml", "user-agent": WEB_USER_AGENT, ...(cookie ? { cookie } : {}) };
    }, AbortSignal.any([signal, AbortSignal.timeout(10_000)]), (target) => Boolean(browser && cookieFor(keys, target)));
    url = page.url;
    const id = noteId(url);
    const response = page.response;
    if (!id || (requested && requested !== id)) {
      await response?.body?.cancel().catch(() => {});
      throw new Unavailable(UNREADABLE);
    }
    if (response) {
      const type = response.headers.get("content-type");
      if (!response.ok || (type && !/html/i.test(type))) {
        await response.body?.cancel().catch(() => {});
        throw new Unavailable(UNREADABLE);
      }
      const bytes = await boundedBody(response, HTML_BYTES);
      const html = bytes ? new TextDecoder().decode(bytes) : "";
      const note = parseXhsNote(html, id);
      if (note) return { url, note };
      if (/<title>[^<]*(?:安全验证|访问受限|登录小红书|captcha)/i.test(html)) throw new Unavailable(UNREADABLE);
    }
  } catch (error) {
    if (error instanceof Unavailable) throw error;
  }
  if (browser && noteId(url) && !signal.aborted && (await validateUrlWithDns(url.href)).valid) {
    try {
      const expected = noteId(url);
      const rendered = await renderInBrowser(browser, url.href, WEB_USER_AGENT, 12_000, browserCookies(cookieFor(keys, url), url));
      signal.throwIfAborted();
      const finalUrl = xhsUrl(rendered.url);
      if (finalUrl && expected && noteId(finalUrl) === expected && rendered.html.length <= HTML_BYTES) {
        const note = parseXhsNote(rendered.html, expected);
        if (note) return { url: finalUrl, note };
      }
    } catch {
      // The browser's errors can mention credentials or signed URLs. Report the note's status only.
    }
  }
  throw new Unavailable(UNREADABLE);
}

async function mediaAt(link: string, kind: "image" | "video", signal: AbortSignal): Promise<MediaInput | null> {
  const url = xhsMediaUrl(link);
  if (!url) return null;
  const { response } = await get(url, xhsMediaUrl, () => ({ accept: `${kind}/*` }), AbortSignal.any([signal, AbortSignal.timeout(8_000)]));
  if (!response?.ok || response.status === 206) {
    await response?.body?.cancel().catch(() => {});
    return null;
  }
  const bytes = await boundedBody(response, kind === "image" ? IMAGE_BYTES : VIDEO_BYTES);
  if (!bytes?.length) return null;
  if (kind === "image") {
    const type = sniff(bytes);
    return type && /^image\/(jpeg|png|gif|webp)$/.test(type) ? { type, bytes } : null;
  }
  if (String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp") return { type: "video/mp4", bytes };
  return response.headers.get("content-type")?.startsWith("video/webm") && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
    ? { type: "video/webm", bytes } : null;
}

async function picturesOf(note: XhsNote, describe: DescribeMedia | undefined, signal: AbortSignal): Promise<string[]> {
  if (!describe) return [];
  const summaries: string[] = [];
  for (const [index, link] of note.images.slice(0, MAX_IMAGES).entries()) {
    if (signal.aborted) break;
    if (!link) continue;
    const image = await mediaAt(link, "image", signal).catch(() => null);
    const summary = image && await describe(image, signal).catch(() => null);
    if (summary) summaries.push(`第 ${index + 1} 张图\n${summary}`);
  }
  return summaries;
}

async function videoOf(note: XhsNote, describe: DescribeMedia | undefined, signal: AbortSignal): Promise<string | null> {
  if (!describe) return null;
  for (const link of note.videos.slice(0, 3)) {
    if (signal.aborted) break;
    const video = await mediaAt(link, "video", signal).catch(() => null);
    if (video) return describe(video, signal).catch(() => null);
  }
  return null;
}

export async function readXhs(
  url: URL, browser: BrowserRun | undefined, keys: readonly SiteKey[], media: XhsMedia, signal: AbortSignal
): Promise<{ url: string; title?: string; content: string; cacheable: boolean }> {
  const { note, url: source } = await notePage(url, browser, keys, signal);
  const mediaSignal = AbortSignal.any([signal, AbortSignal.timeout(48_000)]);
  const [pictures, video] = await Promise.all([picturesOf(note, media.picture, mediaSignal), videoOf(note, media.video?.read, mediaSignal)]);
  const lines = [note.text ? `笔记正文\n${note.text}` : "这条笔记未提供可读取的正文。", ...pictures];
  if (pictures.length < note.images.length) lines.push(`附图共 ${note.images.length} 张，已取得 ${pictures.length} 张的内容摘要。`);
  if (note.hasVideo) lines.push(video ? `视频画面和声音\n${video}` : "本次未读到视频画面和音轨。");
  const cacheable = (!media.picture || pictures.length === Math.min(note.images.length, MAX_IMAGES)) && (!media.video || !note.hasVideo || Boolean(video));
  return { url: `${source.origin}${source.pathname}`, title: note.title || undefined, content: lines.filter(Boolean).join("\n\n"), cacheable };
}
