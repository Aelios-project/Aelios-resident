// web_fetch: read one page as Markdown. Built into the resident the way
// https://github.com/sakisakisa-design/web-fetch reads pages, with nothing else to deploy:
//
//   1. A plain fetch first, every redirect checked before it is followed.
//   2. A page that comes back nearly empty (built by JavaScript) or is refused is opened in
//      Cloudflare's browser (browser.ts), when the BROWSER binding is there.
//   3. What was read is kept for an hour (PageCache, in the resident's own storage), so asking
//      something else about the same page costs no second fetch.
//   4. A long page is shrunk by a small model before the resident sees it (compress.ts), down to
//      the parts about `query` when one is given, so one page does not fill the conversation.
//   5. A site with a key on the settings page (site-keys.ts) gets it in every request to that site and
//      no other, and is never opened in the browser, which would not carry it.
//
// Private and local addresses are refused at every step.

import { tool } from "ai";
import { z } from "zod";
import { BrowserFailure, renderInBrowser, WEB_USER_AGENT, type Engine } from "./browser";
import { compressPage, type Compressor } from "./compress";
import { htmlToMarkdown } from "./html-to-markdown";
import { headersFor, isAccessSignIn, type SiteKey } from "./site-keys";
import { validateUrlWithDns } from "./validate-url";
import { isXUnreadable, isXUrl, readXWithGrok, xaiFromEnv, type XaiReader } from "./x";
import { readXhs, type XhsMedia } from "./xhs";
import { noteId, xhsUrl } from "./xhs-note";

const MEDIA_UNREAD =
  "Some of the post's pictures or video were not read. Grok returned their links without a description. Asking again reads the post again";

// What the model gets back at most.
const MAX_CHARS = 12_000;
// What the cache keeps of a page: more than compression ever reads (8 sections of about 6000 tokens).
const CACHE_CHARS = 200_000;
// Bytes read from a response at most; the rest of a huge page is dropped.
const MAX_BYTES = 5_000_000;
// Below this much visible text, a page with scripts most likely has not shown what it holds.
const THIN_CHARS = 500;
// What can fill a page in after it has loaded. Without any of these a short page is simply short.
const FILLS_IN = /<(?:script|iframe|frameset)[\s>]|http-equiv=["']?refresh/i;
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 15_000;
const BROWSER_TIMEOUT_MS = 20_000;
const TOOL_TIMEOUT_MS = 90_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
export type Page = {
  url: string;
  title?: string;
  content: string;
  browser?: boolean;
  grok?: boolean;
  mediaUnread?: boolean;
  // A Grok summary is reusable only with the X post read that produced it.
  readId?: string;
  note?: string;
  cacheable?: boolean;
  untruncated?: boolean;
};

/** Pages read in the last hour, by the URL that was asked for. */
export type PageCache = { get(url: string): Page | null; put(url: string, page: Page): void };

/** What web_fetch reads with. Missing parts are skipped: no browser, no compression, no cache, no keys. */
export type Reader = { browser?: BrowserRun; compressor: Compressor | null; cache?: PageCache; keys?: readonly SiteKey[]; xai?: XaiReader; xhs?: XhsMedia };

/** A refusal the browser must not retry: the address is not allowed, or the page is not there or not text. */
class Final extends Error {}

export function readerFor(env: Env, compressor: Compressor | null, cache?: PageCache, keys?: readonly SiteKey[], xhsMedia: XhsMedia = {}): Reader {
  // Undefined when the binding is not configured (the local test config has none).
  return {
    browser: (env as { BROWSER?: BrowserRun }).BROWSER, compressor, cache, keys, xai: xaiFromEnv(env),
    xhs: env.XHS_READ?.trim().toLowerCase() === "on" ? xhsMedia : undefined
  };
}

/** How pages are read, for /status. */
export function webFetchVia(reader: Reader): string {
  const browser = reader.browser ? "支持浏览器渲染" : "未绑定浏览器";
  const compress = reader.compressor ? `长网页由 ${reader.compressor.name} 压缩` : "长网页不压缩";
  const xai = reader.xai ? "，X 链接使用 Grok" : "";
  return `开（${browser}，${compress}${xai}${reader.xhs ? "，支持小红书" : ""}）`;
}

export function webFetchTool(reader: Reader) {
  const keyed = (reader.keys ?? []).map((key) => key.host);
  return tool({
    description:
      "Read one web page (a news article, a post, a link she sent) and get its text as Markdown. " +
      "Use it to open a web_search result or a URL she gives you. " +
      "Pass `query` when you only need part of a long page." +
      (reader.xai ? " X (Twitter) posts open too, with their pictures and video described in words." : "") +
      (reader.xhs ? " Can read Xiaohongshu (RedNote) share links and note content, including available media summaries." : "") +
      " It cannot read standalone image or video URLs." +
      (keyed.length ? ` They gave you a key for ${keyed.join(", ")}, so the private pages there open too.` : ""),
    inputSchema: z.object({
      url: z.string().describe("The page's full http(s) URL."),
      query: z.string().optional().describe("What you want from the page, in a few words. Optional.")
    }),
    async execute({ url, query }, { abortSignal }) {
      const check = await validateUrlWithDns(url);
      if (!check.valid) return `Cannot read this URL: ${check.error}`;
      const timeout = AbortSignal.timeout(TOOL_TIMEOUT_MS);
      const signal = abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout;
      try {
        const page = await readCachedPage(reader, url, signal);
        if (page.untruncated && !query?.trim()) return render(page, page.content, page.note, true);
        // What the model made of this page for this question is kept too, so asking it again costs nothing.
        const asked = `${pageCacheKey(reader, url)}\n${query?.trim() ?? ""}`;
        const done = canCache(page) ? cached(reader, asked) : null;
        if (done && done.readId === page.readId) return render(page, done.content, done.note);
        const shrunk = await compressPage(reader.compressor, page.content, query, signal);
        if (canCache(page) && shrunk.content !== page.content && !shrunk.failed && !signal.aborted) {
          remember(reader, asked, { url, content: shrunk.content, note: shrunk.note, readId: page.readId });
        }
        return render(page, shrunk.content, [page.note, shrunk.note].filter(Boolean).join(". ") || undefined);
      } catch (error) {
        return `Could not read this page: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
  });
}

function cached(reader: Reader, url: string): Page | null {
  try {
    return reader.cache?.get(url) ?? null;
  } catch {
    return null;
  }
}

function remember(reader: Reader, url: string, page: Page): void {
  try {
    reader.cache?.put(url, { ...page, content: page.content.slice(0, CACHE_CHARS) });
  } catch (error) {
    console.error("web_fetch: could not cache the page", { error: String(error) });
  }
}

function canCache(page: Page): boolean {
  return !page.mediaUnread && page.cacheable !== false;
}

/** The same read and cache for the tool and a note shared directly in chat. */
export async function readCachedPage(reader: Reader, url: string, signal: AbortSignal): Promise<Page> {
  const key = pageCacheKey(reader, url);
  const saved = cached(reader, key);
  // Older Grok reads predate the media check. An X redirect could also have cached a blank page after a failure.
  const oldXPage = saved && reader.xai && ((saved.grok && !saved.readId) || (!saved.content && isXUrl(saved.url)));
  if (saved && !oldXPage) return saved;
  const page = await readPage(reader, url, signal);
  if (canCache(page) && !signal.aborted) {
    remember(reader, key, page);
    // A note read through its share link is kept under the note too, so opening the note's own address
    // within the hour reuses this read and Xiaohongshu is not asked for the same note again.
    const noteKey = reader.xhs ? pageCacheKey(reader, page.url) : key;
    if (noteKey !== key && noteKey.startsWith("xhs:")) remember(reader, noteKey, page);
  }
  return page;
}

function pageCacheKey(reader: Reader, url: string): string {
  const note = reader.xhs && xhsUrl(url);
  if (!note) return url;
  // One note is one entry whatever its address carries (xsec_token, xsec_source, a share source).
  const id = noteId(note);
  // A text-only result does not stand in for a read with newly enabled video input.
  return `xhs:media-v2:${JSON.stringify([reader.xhs?.video?.model ?? null, reader.xhs?.pictureModel ?? null, id ? `note:${id}` : note.href])}`;
}

function render(page: Page, content: string, note?: string, untruncated = false): string {
  const head = [
    page.title ? `# ${page.title}` : "",
    page.url,
    page.browser ? "(opened in a browser)" : "",
    page.grok ? "(read via Grok X Search)" : "",
    note ? `(${note})` : ""
  ]
    .filter(Boolean)
    .join("\n");
  const body = content.trim();
  const clipped = !untruncated && body.length > MAX_CHARS ? `${body.slice(0, MAX_CHARS)}\n\n[cut off here, the page goes on]` : body;
  return `${head}\n\n${clipped || "(no readable text on this page)"}`;
}

/** Read a page: X links go straight to Grok when configured; other pages try plain fetch, then the browser (or Grok if a short link lands on X). */
export async function readPage(reader: Pick<Reader, "browser" | "keys" | "xai" | "xhs">, url: string, signal: AbortSignal): Promise<Page> {
  const keys = reader.keys ?? [];
  const note = reader.xhs && xhsUrl(url);
  if (note && reader.xhs) return readXhs(note, reader.browser, keys, reader.xhs, signal);
  const hasKey = Boolean(headersFor(keys, url));
  const xai = hasKey ? undefined : reader.xai;
  if (xai && isXUrl(url) && !signal.aborted) return readX(xai, url, url, signal);
  let plain: PlainPage | null = null;
  let failure = "";
  try {
    plain = await plainFetch(url, signal, keys, Boolean(xai));
    if (!plain.thin && (!isXUrl(plain.url) || !isXUnreadable(plain.url, plain.content))) return stripThin(plain);
  } catch (error) {
    if (error instanceof Final || signal.aborted) throw error;
    failure = error instanceof Error ? error.message : String(error);
  }
  // A short link that led to X: Grok reads it, and its error is the answer (the browser would only ask Grok again).
  if (xai && plain && isXUrl(plain.url) && !signal.aborted) return readX(xai, url, plain.url, signal);
  // The browser would open a keyed page without its key, and might be sent its sign-in page instead.
  if (!reader.browser || hasKey) {
    if (plain) return stripThin(plain);
    throw new Error(failure);
  }
  let rendered: Awaited<ReturnType<typeof openInBrowser>>;
  try {
    rendered = await openInBrowser(reader.browser, url, signal);
  } catch (error) {
    console.error("web_fetch: the browser could not open the page", { error: String(error) });
    if (plain) return stripThin(plain);
    throw new Error(`${failure}, and the browser could not open it either`);
  }
  if (xai && isXUrl(rendered.url) && !signal.aborted) return readX(xai, url, rendered.url, signal);
  const { markdown, title } = htmlToMarkdown(rendered.html, rendered.url);
  if (plain?.thin && !markdown) return stripThin(plain);
  const name = title || rendered.title;
  return unlessEmpty({ url: rendered.url, ...(name ? { title: name } : {}), content: markdown, browser: true });
}

/**
 * Chrome first: it shows more pages, and sooner. Kitesurf costs nothing, so it steps in when Chrome is not to be had
 * (429: the day's minutes are used up; 5xx). A page Chrome did open but could not finish (422) is not opened twice.
 */
async function openInBrowser(browser: BrowserRun, url: string, signal: AbortSignal) {
  const open = (engine: Engine) => renderInBrowser(browser, url, WEB_USER_AGENT, { timeoutMs: BROWSER_TIMEOUT_MS, engine, settle: true });
  try {
    return await open("chrome");
  } catch (error) {
    const status = error instanceof BrowserFailure && error.side === "browser-run" ? error.status ?? 0 : 0;
    if (signal.aborted || (status !== 429 && status < 500)) throw error;
    console.error("web_fetch: Chrome was not available, trying Kitesurf", { error: String(error) });
    return open("kitesurf");
  }
}

/** Nothing to read this time does not mean nothing for the next hour. */
function unlessEmpty(page: Page): Page {
  return page.content ? page : { ...page, cacheable: false };
}

/** An X post through Grok. Its failure is not turned into an empty page, so nothing is cached and asking again retries. */
async function readX(xai: XaiReader, asked: string, post: string, signal: AbortSignal): Promise<Page> {
  try {
    const { content, mediaUnread } = await readXWithGrok(xai, post, signal);
    return {
      url: post,
      content,
      grok: true,
      ...(mediaUnread ? { mediaUnread, note: MEDIA_UNREAD } : { readId: crypto.randomUUID() })
    };
  } catch (error) {
    if (signal.aborted) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new Final(asked === post ? reason : `it led to the X post ${post}, and ${reason}`);
  }
}

/** What the plain fetch got: `thin` when the browser should have a look too. */
type PlainPage = Page & { thin: boolean };

function stripThin({ thin: _thin, ...page }: PlainPage): Page {
  return unlessEmpty(page);
}

/** The request's headers with a key's in place of any of the same name, whatever its case (an Accept in a key wins). */
function withKey(base: Record<string, string>, key: Record<string, string> | null): Headers {
  const headers = new Headers(base);
  for (const [name, value] of Object.entries(key ?? {})) headers.set(name, value);
  return headers;
}

async function plainFetch(url: string, signal: AbortSignal, keys: readonly SiteKey[] = [], stopAtX = false): Promise<PlainPage> {
  const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]);
  const dns = new Map<string, Promise<string[]>>();
  let current = url;
  let response: Response;
  // The key is looked up again at every hop: it goes to its own site only, never along a redirect elsewhere.
  let key = headersFor(keys, current);
  for (let hop = 0; ; hop++) {
    response = await fetch(current, {
      headers: withKey(
        {
          "user-agent": WEB_USER_AGENT,
          accept: "text/html,application/xhtml+xml,text/markdown;q=0.9,text/plain;q=0.8,application/json;q=0.7,*/*;q=0.5",
          "accept-language": "zh-CN,zh;q=0.9,en;q=0.8"
        },
        key
      ),
      redirect: "manual",
      signal: fetchSignal
    });
    const location = REDIRECTS.has(response.status) ? response.headers.get("location") : null;
    if (!location) break;
    await response.body?.cancel();
    if (hop === MAX_REDIRECTS) throw new Error(`it redirected more than ${MAX_REDIRECTS} times`);
    const next = new URL(location, current).toString();
    if (isAccessSignIn(next)) {
      const host = new URL(current).host;
      throw new Final(
        key
          ? `${host} is behind Cloudflare Access and did not let the key in: the key is wrong or has expired, or the Access application has no Service Auth policy for it`
          : `${host} is behind Cloudflare Access (a sign-in page); they can add a key for ${host} on the settings page`
      );
    }
    const check = await validateUrlWithDns(next, dns);
    if (!check.valid) throw new Final(`it redirected somewhere it may not go: ${check.error}`);
    current = next;
    if (stopAtX && isXUrl(current)) return { url: current, content: "", thin: true };
    key = headersFor(keys, current);
  }
  if (!response.ok) {
    await response.body?.cancel();
    const refused = !key
      ? ""
      : response.status === 401 || response.status === 403
        ? ", which refused the key"
        : response.status === 404
          ? ", which with a key can also mean the key may not see it (GitHub answers 404 for a private repository the token does not cover)"
          : "";
    const message = `the site answered HTTP ${response.status}${refused}`;
    throw response.status === 404 || response.status === 410 || refused ? new Final(message) : new Error(message);
  }
  const type = (response.headers.get("content-type") ?? "").toLowerCase();
  if (type.includes("json") || type.includes("text/plain") || type.includes("text/markdown")) {
    return { url: current, content: await readText(response, type), thin: false };
  }
  if (type && !type.includes("html") && !type.includes("xml")) {
    await response.body?.cancel();
    throw new Final(`it is ${type.split(";")[0]}, not a text page. web_fetch only returns text`);
  }
  const html = await readText(response, type);
  const { markdown, title, textLength } = htmlToMarkdown(html, current);
  return { url: current, ...(title ? { title } : {}), content: markdown, thin: textLength < THIN_CHARS && FILLS_IN.test(html) };
}

/** The body as text, at most MAX_BYTES of it, in the charset the page declares (many Chinese sites still use GBK). */
async function readText(response: Response, type: string): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const parts: Uint8Array[] = [];
  let size = 0;
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  const bytes = new Uint8Array(Math.min(size, MAX_BYTES));
  let offset = 0;
  for (const part of parts) {
    const take = part.subarray(0, Math.min(part.byteLength, bytes.byteLength - offset));
    bytes.set(take, offset);
    offset += take.byteLength;
    if (offset === bytes.byteLength) break;
  }
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
  const declared = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  try {
    return new TextDecoder(declared ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}
