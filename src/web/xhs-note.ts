// A single note embedded in a Xiaohongshu HTML document. No page code is executed here.
const NOTE_HOSTS = new Set(["xiaohongshu.com", "www.xiaohongshu.com", "rednote.com", "www.rednote.com"]);
const SHARE_HOSTS = new Set(["xhslink.com", "xhslink.cn"]);

export type XhsNote = { title: string; text: string; images: (string | undefined)[]; videos: string[]; hasVideo: boolean };

function secureUrl(value: unknown): URL | null {
  if (typeof value !== "string" || value.length > 4096) return null;
  try {
    const url = new URL(value.startsWith("//") ? `https:${value}` : value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return null;
    url.protocol = "https:";
    url.hash = "";
    return url;
  } catch {
    return null;
  }
}

export function noteId(url: URL): string | undefined {
  if (!NOTE_HOSTS.has(url.hostname)) return undefined;
  return /^\/(?:explore|discovery\/item|user\/profile\/[\da-f]+)\/([\da-f]{24})\/?$/i.exec(url.pathname)?.[1];
}

export function xhsUrl(value: string): URL | null {
  const url = secureUrl(value);
  if (!url) return null;
  if (noteId(url)) return url;
  return SHARE_HOSTS.has(url.hostname) && /^\/(?:[ao]\/)?[\w-]+\/?$/.test(url.pathname) ? url : null;
}

export function xhsLinkIn(text: string): string | undefined {
  for (const [link] of text.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    const url = xhsUrl(link.replace(/[)\]}.,!?，。；！？、）】》]+$/u, ""));
    if (url) return url.href;
  }
}

export function xhsMediaUrl(value: unknown): URL | null {
  const url = secureUrl(value);
  return url && (url.hostname.endsWith(".xhscdn.com") || url.hostname === "ci.xiaohongshu.com") ? url : null;
}

type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : undefined;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const string = (value: unknown): string => typeof value === "string" ? value.trim() : "";

// Tokens a page script may hold that JSON does not: bare undefined, NaN and Infinity, and JS-only string escapes.
const LITERAL_OR_TOKEN = /("(?:[^"\\]|\\.)*")|-?\bInfinity\b|\bNaN\b|\bundefined\b/g;
const JS_ESCAPE = /\\(?:x([0-9a-fA-F]{2})|(['v0])|([\s\S]))/g;

function asJson(script: string): string {
  return script.replace(LITERAL_OR_TOKEN, (_value, literal: string | undefined) => literal === undefined ? "null" : literal.replace(/[\u0000-\u001f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`).replace(JS_ESCAPE,
    (_escape, hex: string | undefined, jsOnly: string | undefined, other: string) =>
      hex ? `\\u00${hex}` : jsOnly === "'" ? "'" : jsOnly === "v" ? "\\u000b" : jsOnly === "0" ? "\\u0000" : `\\${other}`));
}

/** Find the end of the object, including braces and escaped quotes inside strings. */
function initialState(script: string): RecordValue | undefined {
  let depth = 0;
  let quoted = false;
  for (let at = 0; at < script.length; at++) {
    const char = script[at];
    if (quoted && char === "\\") { at++; continue; }
    if (char === '"') { quoted = !quoted; continue; }
    if (quoted) continue;
    if (char === "{") depth++;
    if (char === "}" && --depth === 0) {
      try {
        return record(JSON.parse(asJson(script.slice(0, at + 1))));
      } catch {
        return undefined;
      }
    }
  }
}

/** Every __INITIAL_STATE__ object on the page, parsed or not, in order. */
function statesIn(html: string): (RecordValue | undefined)[] {
  return [...html.matchAll(/window\.__INITIAL_STATE__\s*=\s*(?=\{)/g)].map((assignment) => {
    const start = assignment.index + assignment[0].length;
    const stop = html.indexOf("</script", start);
    return initialState(html.slice(start, stop < 0 ? undefined : stop));
  });
}

// A page may keep a value inside a serialized Vue ref.
function unref(value: unknown, depth = 0): unknown {
  const ref = record(value);
  if (!ref || depth > 3 || !("_value" in ref || "_rawValue" in ref)) return value;
  return unref(ref._rawValue ?? ref._value, depth + 1);
}

const field = (value: unknown, key: string) => record(unref(record(unref(value))?.[key]));
const hasContent = (note: RecordValue) => Boolean(string(unref(note.title)) || string(unref(note.desc)) || list(unref(note.imageList)).length || record(unref(note.video)));

/** The note for this id: on its usual paths first, then anywhere in the state that names it. */
function noteIn(state: RecordValue, id: string): RecordValue | undefined {
  const entry = field(field(state, "note")?.noteDetailMap, id);
  const mobile = field(field(state, "noteData"), "data");
  const known = [field(entry, "note"), field(mobile, "note"), field(mobile, "noteData")]
    .find((note) => note && (!note.noteId || note.noteId === id));
  if (known) return known;
  const queue: unknown[] = [state];
  for (let seen = 0; queue.length && seen < 20_000; seen++) {
    const value = unref(queue.shift());
    if (Array.isArray(value)) {
      queue.push(...value.slice(0, 200));
      continue;
    }
    const item = record(value);
    if (!item) continue;
    if ((item.noteId === id || item.id === id) && hasContent(item)) return item;
    const keyed = field(item, id);
    const inner = keyed && (field(keyed, "note") ?? keyed);
    if (inner && (!inner.noteId || inner.noteId === id) && hasContent(inner)) return inner;
    queue.push(...Object.values(item));
  }
}

/** Why a page with a state did not give the note, for the logs: never any of the page's text. */
export function xhsStateIssue(html: string, id: string): string | undefined {
  const states = statesIn(html);
  if (!states.length) return undefined;
  const parsed = states.filter((state): state is RecordValue => Boolean(state));
  if (!parsed.length) return "state-unparsable";
  const map = field(field(parsed[0], "note"), "noteDetailMap");
  return parsed.some((state) => noteIn(state, id)) ? "note-empty" : map ? `no-note-in-map:${Object.keys(map).length}` : "no-note-in-state";
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const unescapeHtml = (text: string) => text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w+));/gi, (whole, dec: string, hex: string, name: string) =>
  dec || hex ? String.fromCodePoint(Number.parseInt(dec ?? hex, dec ? 10 : 16) % 0x110000) : ENTITIES[name.toLowerCase()] ?? whole);

/** The page's meta tags: what a note page shows even when its state cannot be read. */
function metaNote(html: string, id: string): XhsNote | null {
  const meta: [string, string][] = [];
  for (const [tag] of html.matchAll(/<(?:meta|link)\b[^>]*>/gi)) {
    const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(1).find((v) => v !== undefined);
    const key = (attr("property") ?? attr("name") ?? attr("rel") ?? "").toLowerCase();
    const value = attr("content") ?? attr("href");
    if (key && value) meta.push([key, unescapeHtml(value).trim()]);
  }
  const first = (key: string) => meta.find(([name]) => name === key)?.[1] ?? "";
  const title = first("og:title").replace(/\s*[-–—_|]\s*小红书\s*$/, "").slice(0, 300);
  const text = (first("description") || first("og:description")).slice(0, 6000);
  const images = [...new Set(meta.filter(([name]) => name === "og:image").map(([, value]) => xhsMediaUrl(value)?.href).filter(Boolean))] as string[];
  const videos = meta.filter(([name]) => name === "og:video" || name === "og:video:url").flatMap(([, value]) => xhsMediaUrl(value)?.href ?? []);
  // The sign-in and error pages carry the site's own title and description, so the page must name this note.
  const named = meta.some(([name, value]) => (name === "og:url" || name === "canonical") && value.includes(id));
  const generic = !title || /^小红书$|你的生活|生活指南|登录/.test(title);
  if (!named && (generic || !images.length)) return null;
  if (!title && !text && !images.length && !videos.length) return null;
  return { title, text, images, videos, hasVideo: Boolean(videos.length) || first("og:type") === "video" };
}

function imageUrl(value: unknown): string | undefined {
  const image = record(value);
  if (!image) return undefined;
  const info = list(image.infoList).map(record);
  for (const link of [image.urlDefault, image.url, ...info.map((item) => item?.url), image.urlPre]) {
    const url = xhsMediaUrl(link);
    if (url) return url.href;
  }
}

function videoUrls(video: RecordValue | undefined): string[] {
  const stream = record(record(video?.media)?.stream);
  if (!stream) return [];
  // Try smaller compatible streams before downloading a higher-quality rendition.
  const entries = Object.entries(stream).flatMap(([codec, items]) => list(items).flatMap((item) => {
    const format = record(item);
    return format ? [{ codec, format }] : [];
  }));
  const size = (format: RecordValue) => Number(format.size) || Number(format.avgBitrate) || Infinity;
  entries.sort((a, b) => Number(b.codec === "h264") - Number(a.codec === "h264") || size(a.format) - size(b.format));
  return [...new Set(entries.flatMap(({ format }) => [format.masterUrl, ...list(format.backupUrls)]).flatMap((value) => {
    const url = xhsMediaUrl(value);
    return url && !/\.m3u8$/i.test(url.pathname) ? [url.href] : [];
  }))].slice(0, 8);
}

export function parseXhsNote(html: string, id: string): XhsNote | null {
  for (const state of statesIn(html)) {
    const note = state && noteIn(state, id);
    if (!note) continue;
    const title = string(unref(note.title)).slice(0, 300);
    const text = string(unref(note.desc)).slice(0, 6000);
    const images = list(unref(note.imageList)).map((image) => imageUrl(unref(image)));
    const video = record(unref(note.video));
    const videos = videoUrls(video);
    const hasVideo = unref(note.type) === "video" || Boolean(video);
    if (title || text || images.some(Boolean) || videos.length) return { title, text, images, videos, hasVideo };
  }
  return metaNote(html, id);
}
