// X (Twitter) reader for web_fetch: when XAI_API_KEY is configured, read X posts directly via xAI's
// Responses API with server-side `x_search` (image + video understanding enabled), and verify the
// returned citations include the requested status ID so a wrong or hallucinated post is never returned.

export const DEFAULT_XAI_MODEL = "grok-4.3";
const DEFAULT_XAI_ENDPOINT = "https://api.x.ai/v1/responses";
const XAI_TIMEOUT_MS = 45_000;
// xAI counts assistant turns, not tool calls; 3-5 is its "balanced" range.
const X_MAX_TURNS = 5;

const X_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
  "fxtwitter.com",
  "www.fxtwitter.com",
  "vxtwitter.com",
  "www.vxtwitter.com",
  "fixupx.com",
  "www.fixupx.com",
  "fixvx.com",
  "www.fixvx.com"
]);

const X_LOGIN_PATHS = /^\/(?:i\/flow\/login|login|account\/access)(?:\/|$)/i;
const X_HARD_SHELL = /javascript is not available|javascript is disabled|something went wrong\.?\s*(?:but don'?t fret|try reloading)/i;
const X_SOFT_WALL = /don'?t miss what'?s happening|people on x are the first to know|sign in to x|log in to x|join x today/i;
const SOFT_WALL_MAX_CHARS = 600;
const X_STATUS_PATH = /\/status(?:es)?\/(\d+)(?:\/|$)/i;

export type XaiReader = {
  apiKey: string;
  model: string;
  endpoint?: string;
};

/** Whether a URL points at X / Twitter (or a common X share wrapper). */
export function isXUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return X_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Extracts the numeric post ID from an X / Twitter status URL, or null for non-status URLs. */
export function extractXStatusId(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (!X_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    return X_STATUS_PATH.exec(parsed.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Normalizes share wrappers and twitter.com hosts to a canonical x.com URL for Grok x_search. */
function canonicalXUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (!X_HOSTS.has(parsed.hostname.toLowerCase())) return url;
    parsed.protocol = "https:";
    parsed.hostname = "x.com";
    return parsed.toString();
  } catch {
    return url;
  }
}

/** Whether what plain fetch or headless Chrome got back from X is an empty/login/JS shell instead of the post. */
export function isXUnreadable(url: string, markdown: string): boolean {
  try {
    const parsed = new URL(url);
    if (X_HOSTS.has(parsed.hostname.toLowerCase()) && X_LOGIN_PATHS.test(parsed.pathname)) return true;
  } catch {
    /* ignore invalid URL here */
  }
  const text = markdown.trim();
  if (!text) return true;
  if (X_HARD_SHELL.test(text)) return true;
  if (text.length < SOFT_WALL_MAX_CHARS && X_SOFT_WALL.test(text)) return true;
  return false;
}

/** Builds the xAI reader config from Worker/saved settings, or undefined when XAI_API_KEY is unset. */
export function xaiFromEnv(env: Pick<Env, "XAI_API_KEY" | "XAI_MODEL">): XaiReader | undefined {
  const apiKey = env.XAI_API_KEY?.trim();
  if (!apiKey) return undefined;
  return { apiKey, model: env.XAI_MODEL?.trim() || DEFAULT_XAI_MODEL };
}

type ResponsesBody = {
  output_text?: unknown;
  citations?: unknown;
  output?: {
    type?: string;
    content?: {
      type?: string;
      text?: string;
      annotations?: { type?: string; url?: string }[];
    }[];
  }[];
  error?: { message?: string };
};

function extractResponsesText(body: ResponsesBody | null): string {
  if (!body) return "";
  if (typeof body.output_text === "string" && body.output_text.trim()) return body.output_text.trim();
  const chunks: string[] = [];
  for (const item of body.output ?? []) {
    if (item?.type !== "message" || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if ((part?.type === "output_text" || part?.type === "text") && typeof part.text === "string" && part.text.trim()) {
        chunks.push(part.text.trim());
      }
    }
  }
  return chunks.join("\n\n").trim();
}

function extractCitedUrls(body: ResponsesBody | null): string[] {
  if (!body) return [];
  const urls: string[] = [];
  if (Array.isArray(body.citations)) {
    for (const item of body.citations) {
      if (typeof item === "string" && item.trim()) urls.push(item.trim());
    }
  }
  for (const item of body.output ?? []) {
    if (item?.type !== "message" || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      for (const annotation of part?.annotations ?? []) {
        if (typeof annotation?.url === "string" && annotation.url.trim()) {
          urls.push(annotation.url.trim());
        }
      }
    }
  }
  return urls;
}

// Where X keeps a post's pictures and videos. A link to one of these, alone on its line, means Grok handed the
// media back instead of looking at it.
const X_MEDIA_HOST = /^(?:pbs|video|ton)\.twimg\.com$/i;
const X_MEDIA_PATH = /\/status(?:es)?\/\d+\/(?:photo|video)\/\d+\/?$/i;
const MEDIA_LABEL = /\b(?:images?|photos?|pictures?|videos?|media|gif|thumbnails?|attachments?|links?|url)\b|图片?|照片|视频|附件|链接/gi;
const LINK_ACTION = /\b(?:click|tap|watch|view|open|play|download|see|here|to|original|full[ -]size|on (?:x|twitter))\b|请?(?:点击|点此|点这里|查看|观看|播放|打开|下载)|原图|原视频|此处/gi;
const URL_IN_TEXT = /https?:\/\/[^\s<>()\]]+/gi;

function isMediaUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return X_MEDIA_HOST.test(parsed.hostname) || (X_HOSTS.has(parsed.hostname.toLowerCase()) && X_MEDIA_PATH.test(parsed.pathname));
  } catch {
    return false;
  }
}

/** Whether Grok's answer gives some of the post's pictures or video only as a bare link, with no words about it. */
export function hasBareMediaLink(text: string): boolean {
  for (const line of text.split("\n")) {
    const urls = line.match(URL_IN_TEXT) ?? [];
    if (!urls.some(isMediaUrl)) continue;
    const words = line
      .replace(URL_IN_TEXT, "")
      .replace(LINK_ACTION, "")
      .replace(MEDIA_LABEL, "")
      .replace(/[\s\d#*_>\-–—:：.,，。;；!！?？()[\]（）【】{}|`'"“”‘’]+/g, "");
    if (!words) return true;
  }
  return false;
}

/** What Grok read: the text, and whether the post's pictures or video came back only as links. */
export type XRead = { content: string; mediaUnread: boolean };

/** Reads an X post (text, images, video, and relevant thread context) via xAI Responses API `x_search`. */
export async function readXWithGrok(xai: XaiReader, url: string, signal: AbortSignal): Promise<XRead> {
  const targetUrl = canonicalXUrl(url);
  const expectedStatusId = extractXStatusId(targetUrl);
  const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(XAI_TIMEOUT_MS)]);
  const response = await fetch(xai.endpoint ?? DEFAULT_XAI_ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${xai.apiKey}`
    },
    body: JSON.stringify({
      model: xai.model,
      input: [
        {
          role: "system",
          content:
            "You are a faithful X (Twitter) post reader. Use x_search to read the exact post at the given URL (and its parent/quoted post or thread if relevant). " +
            "Return concise, structured Markdown with: author name and @handle, post text, quoted/parent context if any, clear descriptions of any images (including visible text), " +
            "and for any video, a clear walkthrough of what happens, mood, on-screen text/subtitles, and key details. " +
            "If the post has images or a video, open and look at every one of them before you answer, and describe each one in words (Image 1, Image 2, Video). " +
            "The reader cannot open media links, so never answer with a bare image or video link in place of a description, and do not describe media from the post text alone. " +
            "Stick strictly to what is actually in the post; if that exact post cannot be fetched, say so plainly and never substitute another post or invent details."
        },
        {
          role: "user",
          content: expectedStatusId
            ? `Read the exact X post with status ID ${expectedStatusId} at ${targetUrl} and describe its text, images, and any video in detail.`
            : `Read this X page and describe its text, images, and any video in detail:\n${targetUrl}`
        }
      ],
      tools: [
        {
          type: "x_search",
          enable_image_understanding: true,
          enable_video_understanding: true
        }
      ],
      // One turn finds the post, the next ones look at its pictures and video before it answers.
      // With 2 it often stopped after the search and described the text only.
      max_turns: X_MAX_TURNS
    }),
    signal: fetchSignal
  });
  const body = (await response.json().catch(() => null)) as ResponsesBody | null;
  if (!response.ok) {
    const reason = body?.error?.message?.trim();
    throw new Error(`Grok X Search answered HTTP ${response.status}${reason ? `: ${reason}` : ""}`);
  }
  if (expectedStatusId) {
    const citedIds = new Set(
      extractCitedUrls(body)
        .map((cited) => extractXStatusId(cited))
        .filter((id): id is string => Boolean(id))
    );
    if (!citedIds.has(expectedStatusId)) {
      const seen = [...citedIds];
      const detail = seen.length ? ` (fetched status ${seen.slice(0, 3).join(", ")} instead)` : " (no matching post citation)";
      throw new Error(`Grok X Search could not verify X post ${expectedStatusId}${detail}`);
    }
  }
  const text = extractResponsesText(body);
  if (!text) throw new Error("Grok X Search returned no readable content");
  return { content: text, mediaUnread: hasBareMediaLink(text) };
}
