import { sniff } from "../stickers";
import type { DescribeMedia, MediaInput, VideoReader } from "../media-describe";
import type { CapturedPicture } from "../picture-summary";
import { boundedBody } from "./bounded-body";
import { BrowserFailure, renderInBrowser, WEB_USER_AGENT, type BrowserCookies } from "./browser";
import { headersFor, type SiteKey } from "./site-keys";
import { validateUrlWithDns } from "./validate-url";
import { noteId, parseXhsNote, xhsMediaUrl, xhsStateIssue, xhsUrl, type XhsNote } from "./xhs-note";

const HTML_BYTES = 4 * 1024 * 1024;
const IMAGE_BYTES = 3 * 1024 * 1024;
const VIDEO_BYTES = 20 * 1024 * 1024;
// A video comes from Xiaohongshu's CDN in China to a Worker abroad: 8 s rarely fetched more than a few MB.
const IMAGE_TIMEOUT_MS = 15_000;
const VIDEO_TIMEOUT_MS = 30_000;
// The CDN refuses hotlinks: media goes out as a browser on the site would ask for it.
const MEDIA_REFERER = "https://www.xiaohongshu.com/";
export const XHS_MAX_IMAGES = 18;
const IMAGE_CONCURRENCY = 3;
const MAX_REDIRECTS = 5;
const NOTE_FETCH_TIMEOUT_MS = 30_000;
/** One request of the plain fetch: a short link that hangs is asked once more, well inside the read's time. */
const HOP_TIMEOUT_MS = 10_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const NOTE_HOST = "www.xiaohongshu.com";
const UNREADABLE = "小红书没有返回这篇笔记的内容，可能需要登录、更新 Cookie，或当前访问受限。";

/**
 * picture: keeps a note's picture and has the web reader describe it; pictureModel: that reader, when there is one
 * (a read is complete once each picture has its summary); video: the reader for the note's video.
 */
export type XhsMedia = {
  picture?: (picture: MediaInput, signal: AbortSignal) => Promise<CapturedPicture | null>;
  pictureModel?: string;
  video?: VideoReader;
};

class Unavailable extends Error {}
/** A request that should stop, such as an access denial or a redirect away from the note. */
class FinalUnavailable extends Unavailable {
  /** Where the redirect came from, and whether it stayed on Xiaohongshu (a sign-in, captcha or 404 page). */
  constructor(message: string, readonly from?: URL, readonly onSite = false) {
    super(message);
  }
}

const onSite = (host: string) => /(?:^|\.)(?:xiaohongshu|rednote)\.com$|^xhslink\.(?:com|cn)$|\.xhscdn\.com$/.test(host);

// A note's cookie, saved for www.xiaohongshu.com or xiaohongshu.com: the two are one site to the person who saves it.
// rednote.com is the same site under its overseas name: a visit from outside China (the Worker's, Browser Run's) is
// sent on from xiaohongshu.com to rednote.com, so a cookie saved for either name is used for both.
function noteCookie(keys: readonly SiteKey[], host: string): string | undefined {
  const bare = host.replace(/^www\./, "");
  const sibling = bare === "rednote.com" ? "xiaohongshu.com" : bare === "xiaohongshu.com" ? "rednote.com" : null;
  const names = sibling ? [host, `www.${bare}`, bare, `www.${sibling}`, sibling] : [host, `www.${bare}`, bare];
  for (const candidate of names) {
    const headers = headersFor(keys, `https://${candidate}/`);
    const cookie = headers ? new Headers(headers).get("cookie") : null;
    if (cookie) return cookie;
  }
}

function cookieFor(keys: readonly SiteKey[], url: URL): string | undefined {
  return noteId(url) ? noteCookie(keys, url.hostname) : undefined;
}

function browserCookies(cookie: string | undefined, origin: string): BrowserCookies {
  return (cookie ?? "").split(";").flatMap((part) => {
    const entry = /^([!#$%&'*+.^_`|~\w-]+)=(.*)$/.exec(part.trim());
    return entry ? [{ name: entry[1], value: entry[2], url: `${origin}/`, secure: true, httpOnly: true }] : [];
  });
}

// What the Worker's logs show of a read: hosts, paths and statuses, never a cookie, a query or a signed link.
function parsed(value: string | URL, base?: URL): URL | null {
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
}

function where(value: string | URL | null | undefined): string | undefined {
  const url = value ? parsed(value) : null;
  if (!url) return value ? "(unparsable)" : undefined;
  // Another site's path may carry its own tokens, so only its name goes in the logs.
  if (!onSite(url.hostname)) return url.hostname;
  // A share code opens the note for anyone, so only its first two characters go in the logs.
  const path = !/^xhslink\.(?:com|cn)$/.test(url.hostname) ? url.pathname : url.pathname.replace(/[^/]{3,}(?=\/?$)/, (code) => `${code.slice(0, 2)}…`);
  return `${url.hostname}${path}`;
}

const DETAIL_CHARS = 300;

/**
 * An error text cut down for the logs: links become host and path as `where` writes them, the saved cookie's
 * values and anything that looks like `name=value` with a long value are masked, so no cookie, xsec_token,
 * xsec_source or share code is written out.
 */
function scrubbed(text: string | undefined, secrets: readonly string[] = []): string | undefined {
  if (!text) return undefined;
  let out = text;
  for (const secret of secrets) if (secret.length >= 6) out = out.split(secret).join("…");
  out = out
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, (link) => where(link) ?? "(link)")
    .replace(/\b(xsec_token|xsec_source)\b\s*[=:]\s*["']?[^\s"'&;,]*/gi, "$1=…")
    .replace(/\b([A-Za-z0-9_.-]+)=([^\s;&"',]{6,})/g, "$1=…")
    .replace(/\bxhslink\.(com|cn)\/(?:[a-z]\/)*([^\s/"']{2})[^\s/"']+/gi, "xhslink.$1/$2…")
    .replace(/\s+/g, " ")
    .trim();
  return out.length > DETAIL_CHARS ? `${out.slice(0, DETAIL_CHARS)}…` : out;
}

/** The values of the saved cookie, so a browser error that repeats one of them can be masked. */
function cookieValues(cookie: string | undefined): string[] {
  return (cookie ?? "").split(";").flatMap((part) => {
    const value = part.slice(part.indexOf("=") + 1).trim();
    return part.includes("=") && value ? [value] : [];
  });
}

function trace(step: string, details: Record<string, unknown>): void {
  console.log("xhs:", step, JSON.stringify(details));
}

/** Why a page that came back is not the note, for the logs. */
function wallOf(html: string, url: URL, id?: string): string {
  if (/website-login|\/login/i.test(url.pathname) || /<title>[^<]*登录/i.test(html)) return "login";
  if (/<title>[^<]*(?:安全验证|captcha)/i.test(html) || /captcha|verify/i.test(url.pathname)) return "captcha";
  if (/^\/404/.test(url.pathname) || /<title>[^<]*(?:访问受限|无法浏览|页面不见)/i.test(html)) return "limited";
  if (!html.trim()) return "empty";
  return (id && xhsStateIssue(html, id)) || (html.includes("__INITIAL_STATE__") ? "no-note-in-state" : "no-state");
}

const SHARE_HOST = /^xhslink\.(?:com|cn)$/;
/** How long to wait before asking a hung share link once more, picked at random in this range. */
const RETRY_PAUSE_MS = [400, 1_200] as const;

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, { once: true });
  });
}

async function hopOnce(url: URL, headers: (url: URL) => HeadersInit, dns: Map<string, Promise<string[]>>, signal: AbortSignal): Promise<Response> {
  const hop = AbortSignal.any([signal, AbortSignal.timeout(HOP_TIMEOUT_MS)]);
  // The address check asks DNS over HTTPS, which takes no signal: it gives up with this request all the same.
  const stopped = new Promise<never>((_, reject) => {
    if (hop.aborted) reject(hop.reason);
    else hop.addEventListener("abort", () => reject(hop.reason), { once: true });
  });
  stopped.catch(() => {});
  if (!(await Promise.race([validateUrlWithDns(url.href, dns), stopped])).valid) throw new Unavailable(UNREADABLE);
  return fetch(url.href, { redirect: "manual", headers: headers(url), signal: hop });
}

async function get(
  start: URL,
  acceptUrl: (url: string) => URL | null,
  headers: (url: URL) => HeadersInit,
  signal: AbortSignal,
  log?: (hop: Record<string, unknown>) => void
): Promise<{ url: URL; response: Response }> {
  const dns = new Map<string, Promise<string[]>>();
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    signal.throwIfAborted();
    const began = Date.now();
    const asked = headers(url);
    const response = await hopOnce(url, () => asked, dns, signal).catch(async (error) => {
      if (signal.aborted || !(error instanceof Error && error.name === "TimeoutError")) throw error;
      // This request hung, not the read: xhslink can leave the first request open and answer the next one at once.
      // Only the share link's own expansion is asked again, once: it carries no cookie, so a second ask there
      // costs the signed-in account nothing. A request with the cookie is never repeated.
      const again = SHARE_HOST.test(url.hostname) && !new Headers(asked).has("cookie");
      log?.({ hop, host: url.hostname, timeout: "no answer", ms: Date.now() - began, retry: again });
      if (!again) throw error;
      dns.clear();
      await pause(RETRY_PAUSE_MS[0] + Math.random() * (RETRY_PAUSE_MS[1] - RETRY_PAUSE_MS[0]), signal);
      return hopOnce(url, () => asked, dns, signal);
    });
    const location = REDIRECTS.has(response.status) ? response.headers.get("location") : null;
    const target = location ? parsed(location, url) : null;
    log?.({ hop, at: where(url), status: response.status, to: location ? where(target) ?? "(unparsable)" : undefined });
    if (!REDIRECTS.has(response.status)) return { url, response };
    await response.body?.cancel().catch(() => {});
    const next = target && acceptUrl(target.href);
    if (!next) throw new FinalUnavailable(UNREADABLE, url, Boolean(target && onSite(target.hostname)));
    url = next;
  }
  throw new Unavailable(UNREADABLE);
}

async function notePage(start: URL, browser: BrowserRun | undefined, keys: readonly SiteKey[], signal: AbortSignal,
  sent: { cookie: boolean } = { cookie: false }): Promise<{ url: URL; note: XhsNote }> {
  const requested = noteId(start);
  let url = start;
  let preview: { url: URL; note: XhsNote } | undefined;
  // A note page that answered with a sign-in, captcha or error instead of the note.
  let walled: URL | undefined;
  trace("start", { at: where(start), share: !requested, browser: Boolean(browser), cookie: Boolean(noteCookie(keys, requested ? start.hostname : NOTE_HOST)) });
  try {
    const page = await get(start, xhsUrl, (target) => {
      const cookie = cookieFor(keys, target);
      if (cookie) sent.cookie = true;
      return { accept: "text/html,application/xhtml+xml", "user-agent": WEB_USER_AGENT, ...(cookie ? { cookie } : {}) };
    }, AbortSignal.any([signal, AbortSignal.timeout(NOTE_FETCH_TIMEOUT_MS)]), (hop) => trace("hop", hop));
    url = page.url;
    const id = noteId(url);
    const response = page.response;
    if (!id || (requested && requested !== id)) {
      await response.body?.cancel().catch(() => {});
      trace("not-a-note", { at: where(url), status: response.status });
      if ([401, 403, 429, 451].includes(response.status)) throw new FinalUnavailable(UNREADABLE);
      throw new Unavailable(UNREADABLE);
    }
    const type = response.headers.get("content-type");
    if (!response.ok || (type && !/html/i.test(type))) {
      await response.body?.cancel().catch(() => {});
      trace("bad-response", { at: where(url), status: response.status, type });
      walled = url;
      throw new Unavailable(UNREADABLE);
    }
    const bytes = await boundedBody(response, HTML_BYTES);
    const html = bytes ? new TextDecoder().decode(bytes) : "";
    const note = parseXhsNote(html, id);
    if (note && !note.preview) {
      trace("read", { at: where(url), via: "fetch", images: note.images.length, video: note.hasVideo });
      return { url, note };
    }
    const wall = wallOf(html, url, id);
    trace("no-note", { at: where(url), via: "fetch", bytes: bytes?.length ?? 0, wall });
    if (wall === "login" || wall === "captcha" || wall === "limited") {
      walled = url;
      throw new Unavailable(UNREADABLE);
    }
    if (note) preview = { url, note };
  } catch (error) {
    // The note sent the plain fetch on to a sign-in, captcha or 404 page on the same site.
    if (error instanceof FinalUnavailable && error.onSite && error.from && noteId(error.from) && (!requested || noteId(error.from) === requested)) {
      walled = error.from;
    }
    // A walled note still opens in the browser with the saved cookie, as a signed-in visitor would see it.
    if (walled && !(browser && noteCookie(keys, walled.hostname))) walled = undefined;
    if (!(error instanceof Unavailable)) trace("fetch-failed", { at: where(url), error: error instanceof Error ? error.name : "unknown" });
    // A share link that never reached its note may still open in the browser, which follows the page's own redirect.
    else if (!walled && (noteId(url) || requested || error instanceof FinalUnavailable)) throw error;
    if (walled) trace("walled", { at: where(walled), to: "browser" });
  }
  // The browser opens the note, or the share link when a plain fetch could not resolve it.
  const target = walled ?? (noteId(url) ? url : requested ? null : start);
  if (browser && target && !signal.aborted && (await validateUrlWithDns(target.href)).valid) {
    const cookieOrigin = noteId(target) ? target.origin : `https://${NOTE_HOST}`;
    const cookie = noteCookie(keys, new URL(cookieOrigin).hostname);
    const opened = Date.now();
    try {
      const rendered = await renderInBrowser(browser, target.href, WEB_USER_AGENT, { timeoutMs: 12_000, cookies: browserCookies(cookie, cookieOrigin) });
      signal.throwIfAborted();
      const finalUrl = xhsUrl(rendered.url);
      const expected = finalUrl && noteId(finalUrl);
      const matches = Boolean(expected && (!noteId(target) || noteId(target) === expected));
      if (finalUrl && expected && matches && rendered.html.length <= HTML_BYTES) {
        const note = parseXhsNote(rendered.html, expected);
        if (note && !note.preview) {
          trace("read", { at: where(finalUrl), via: "browser", cookie: Boolean(cookie), images: note.images.length, video: note.hasVideo });
          return { url: finalUrl, note };
        }
        if (note && !preview && !/^(login|captcha|limited)$/.test(wallOf(rendered.html, finalUrl, expected))) preview = { url: finalUrl, note };
      }
      const landed = parsed(rendered.url);
      trace("no-note", { at: where(target), landed: where(landed), via: "browser", cookie: Boolean(cookie), bytes: rendered.html.length,
        wall: landed ? wallOf(rendered.html, landed, expected || noteId(target)) : "no-url" });
    } catch (error) {
      // Which side said no and what it said, with cookies, signed links and share codes masked.
      const failure = error instanceof BrowserFailure ? error : undefined;
      trace("browser-failed", {
        at: where(target),
        ms: Date.now() - opened,
        side: failure?.side ?? "binding",
        status: failure?.status,
        error: failure ? undefined : error instanceof Error ? error.name : "unknown",
        detail: scrubbed(failure ? failure.detail : error instanceof Error ? error.message : String(error), cookieValues(cookie))
      });
    }
  } else trace("no-browser", { at: where(url), browser: Boolean(browser), target: where(target) });
  signal.throwIfAborted();
  if (preview) return preview;
  throw new Unavailable(UNREADABLE);
}

/** The note's address as it opens again: the note's path with only the share's xsec_token and xsec_source kept. */
export function reopenable(source: URL): string {
  const kept = new URLSearchParams();
  for (const name of ["xsec_token", "xsec_source"]) {
    const value = source.searchParams.get(name);
    if (value) kept.set(name, value);
  }
  const query = kept.toString();
  return `${source.origin}${source.pathname}${query ? `?${query}` : ""}`;
}

async function mediaAt(link: string, kind: "image" | "video", signal: AbortSignal): Promise<MediaInput | null> {
  const url = xhsMediaUrl(link);
  if (!url) return null;
  const began = Date.now();
  const note = (outcome: Record<string, unknown>) => {
    if (kind === "video") trace("video-fetch", { at: url.hostname, ms: Date.now() - began, ...outcome });
  };
  const headers = () => ({ accept: `${kind}/*`, "user-agent": WEB_USER_AGENT, referer: MEDIA_REFERER });
  const timeout = kind === "image" ? IMAGE_TIMEOUT_MS : VIDEO_TIMEOUT_MS;
  let response: Response;
  try {
    ({ response } = await get(url, xhsMediaUrl, headers, AbortSignal.any([signal, AbortSignal.timeout(timeout)])));
  } catch (error) {
    note({ error: error instanceof Error ? error.name : "failed" });
    throw error;
  }
  if (!response.ok || response.status === 206) {
    note({ status: response.status });
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const bytes = await boundedBody(response, kind === "image" ? IMAGE_BYTES : VIDEO_BYTES);
  if (!bytes?.length) {
    note({ status: response.status, length: response.headers.get("content-length"), error: "empty or over the size limit" });
    return null;
  }
  if (kind === "image") {
    const type = sniff(bytes);
    return type && /^image\/(jpeg|png|gif|webp)$/.test(type) ? { type, bytes } : null;
  }
  const video = String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp" ? { type: "video/mp4", bytes }
    : response.headers.get("content-type")?.startsWith("video/webm") && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
      ? { type: "video/webm", bytes } : null;
  note({ status: response.status, bytes: bytes.length, ...(video ? {} : { error: "not mp4 or webm" }) });
  return video;
}

type NotePicture = { line: string; captured?: CapturedPicture };

async function picturesOf(note: XhsNote, capture: XhsMedia["picture"], signal: AbortSignal): Promise<NotePicture[]> {
  if (!capture) return [];
  const keep = capture;
  const links = note.images.slice(0, XHS_MAX_IMAGES);
  const pictures: NotePicture[] = [];
  let next = 0;
  async function readNext() {
    while (!signal.aborted && next < links.length) {
      const index = next++;
      const link = links[index];
      const heading = `第 ${index + 1} 张图`;
      const image = link ? await mediaAt(link, "image", signal).catch(() => null) : null;
      if (!image) {
        trace("image-unread", { n: index + 1 });
        pictures[index] = { line: `${heading}\n图片下载失败，未能保存原图。` };
        continue;
      }
      const captured = await keep(image, signal).catch(() => null);
      pictures[index] = captured ? { line: `${heading}\n${captured.text}`, captured }
        : { line: `${heading}\n图片处理失败，未能保存原图。` };
    }
  }
  await Promise.all(Array.from({ length: Math.min(IMAGE_CONCURRENCY, links.length) }, readNext));
  return links.map((_, index) => pictures[index] ?? { line: `第 ${index + 1} 张图\n本轮读取超时，未能打开。` });
}

async function videoOf(note: XhsNote, describe: DescribeMedia | undefined, signal: AbortSignal): Promise<string | null> {
  if (!note.hasVideo) return null;
  if (!describe) {
    trace("video-skip", { reason: "the web reader does not take video" });
    return null;
  }
  if (!note.videos.length) trace("video-skip", { reason: "the page gave no video address" });
  for (const link of note.videos.slice(0, 3)) {
    if (signal.aborted) break;
    const video = await mediaAt(link, "video", signal).catch(() => null);
    if (!video) continue;
    const began = Date.now();
    try {
      const text = await describe(video, signal);
      trace("video-read", { ms: Date.now() - began, chars: text?.length ?? 0 });
      return text;
    } catch (error) {
      trace("video-read", { ms: Date.now() - began, error: error instanceof Error ? error.message.slice(0, 200) : "failed" });
      return null;
    }
  }
  return null;
}

// A read that failed before any request carried the cookie is tried once more after a short pause. On 2026-11-30 the
// share host left two requests and the browser hanging; the same link read in full a minute later. A signed-in request
// is never sent twice, and a restriction (FinalUnavailable) stays a failure.
const READ_RETRY_PAUSE_MS = 1_500;

async function notePageOrRetry(url: URL, browser: BrowserRun | undefined, keys: readonly SiteKey[], signal: AbortSignal) {
  const sent = { cookie: false };
  try {
    return await notePage(url, browser, keys, signal, sent);
  } catch (error) {
    if (signal.aborted || sent.cookie || error instanceof FinalUnavailable) throw error;
    trace("retry", { after: error instanceof Unavailable ? "unavailable" : error instanceof Error ? error.name : "failed" });
    await pause(READ_RETRY_PAUSE_MS, signal);
    return notePage(url, browser, keys, signal);
  }
}

export async function readXhs(
  url: URL, browser: BrowserRun | undefined, keys: readonly SiteKey[], media: XhsMedia, signal: AbortSignal
): Promise<{ url: string; title?: string; content: string; cacheable: boolean; untruncated: boolean }> {
  const { note, url: source } = await notePageOrRetry(url, browser, keys, signal);
  const mediaSignal = AbortSignal.any([signal, AbortSignal.timeout(75_000)]);
  const [pictures, video] = await Promise.all([picturesOf(note, media.picture, mediaSignal), videoOf(note, media.video?.read, mediaSignal)]);
  const summarized = pictures.filter(({ captured }) => captured?.summarized).length;
  const kept = pictures.filter(({ captured }) => captured?.key).length;
  const lines = [note.preview ? "本次只读到分享预览，笔记全文和全部媒体尚未确认。" : "",
    note.text ? `${note.preview ? "预览文字" : "笔记正文"}\n${note.text}` : "这条笔记未提供可读取的正文。", ...pictures.map(({ line }) => line)];
  const wanted = Math.min(note.images.length, XHS_MAX_IMAGES);
  if (media.picture && note.images.length > wanted) lines.push(`附图共 ${note.images.length} 张，只看了前 ${wanted} 张。`);
  if (summarized < wanted || kept < wanted) lines.push(`附图共 ${note.images.length} 张，已取得 ${summarized} 张的内容摘要，留下 ${kept} 张原图。`);
  if (note.hasVideo) lines.push(video ? `视频画面和声音\n${video}` : "本次未读到视频画面和音轨。");
  const cacheable = !note.preview && (!media.picture || (kept === wanted && (!media.pictureModel || summarized === wanted)))
    && (!media.video || !note.hasVideo || Boolean(video));
  return { url: reopenable(source), title: note.title || undefined, content: lines.filter(Boolean).join("\n\n"), cacheable,
    untruncated: Boolean(pictures.length || note.hasVideo) };
}
