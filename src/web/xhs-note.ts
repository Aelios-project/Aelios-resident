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
        // Some versions of the page serialize missing fields as bare undefined.
        return record(JSON.parse(script.slice(0, at + 1).replace(/("(?:[^"\\]|\\.)*")|\bundefined\b/g, (value, literal: string | undefined) => literal ?? "null")));
      } catch {
        return undefined;
      }
    }
  }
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
  for (const assignment of html.matchAll(/<script\b[^>]*>\s*window\.__INITIAL_STATE__\s*=\s*(?=\{)/gi)) {
    const start = assignment.index + assignment[0].length;
    const stop = html.indexOf("</script", start);
    const state = initialState(html.slice(start, stop < 0 ? undefined : stop));
    const entry = record(record(record(state?.note)?.noteDetailMap)?.[id]);
    const mobile = record(record(state?.noteData)?.data);
    const note = record(entry?.note) ?? record(mobile?.note) ?? record(mobile?.noteData);
    if (!note || (note.noteId && note.noteId !== id)) continue;
    const title = string(note.title).slice(0, 300);
    const text = string(note.desc).slice(0, 6000);
    const images = list(note.imageList).map(imageUrl);
    const video = record(note.video);
    const videos = videoUrls(video);
    const hasVideo = note.type === "video" || Boolean(video);
    if (title || text || images.some(Boolean) || videos.length) return { title, text, images, videos, hasVideo };
  }
  return null;
}
