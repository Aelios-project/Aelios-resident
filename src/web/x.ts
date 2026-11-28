// X (Twitter) fallback reader for web_fetch: when plain fetch and headless Chrome cannot read an X post
// (login wall, JS shell, rate limit, or media-heavy post), call xAI's Responses API with server-side
// `x_search` (image + video understanding enabled). Only runs when XAI_API_KEY is configured.

export const DEFAULT_XAI_MODEL = "grok-4.3";
const DEFAULT_XAI_ENDPOINT = "https://api.x.ai/v1/responses";
const XAI_TIMEOUT_MS = 45_000;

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
  output?: {
    type?: string;
    content?: { type?: string; text?: string }[];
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

/** Reads an X post (text, images, video, and relevant thread context) via xAI Responses API `x_search`. */
export async function readXWithGrok(xai: XaiReader, url: string, signal: AbortSignal): Promise<string> {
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
            "Stick strictly to what is actually in the post; never invent missing details."
        },
        {
          role: "user",
          content: `Read this X post and describe its text, images, and any video in detail:\n${url}`
        }
      ],
      tools: [
        {
          type: "x_search",
          enable_image_understanding: true,
          enable_video_understanding: true
        }
      ],
      max_turns: 2
    }),
    signal: fetchSignal
  });
  const body = (await response.json().catch(() => null)) as ResponsesBody | null;
  if (!response.ok) {
    const reason = body?.error?.message?.trim();
    throw new Error(`Grok X Search answered HTTP ${response.status}${reason ? `: ${reason}` : ""}`);
  }
  const text = extractResponsesText(body);
  if (!text) throw new Error("Grok X Search returned no readable content");
  return text;
}
