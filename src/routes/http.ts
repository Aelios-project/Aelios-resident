import { getAgentByName } from "agents";
import { callerAllowed, miniAppCaller, triesMiniApp } from "../mini-app";
import { DEFAULT_RESIDENT } from "../residents";
import { timingSafeEqual } from "../telegram";

// The first resident; the others are found by their ids (residents.ts).
export const AGENT_NAME = DEFAULT_RESIDENT;
// A message from the web page with four pictures and a voice message, in base64; any other call is small.
export const SAY_MAX_BYTES = 24 * 1024 * 1024;
export const JSON_MAX_BYTES = 1024 * 1024;
export const AVATAR_UPLOAD_MAX = 512 * 1024;
export const WALLPAPER_MAX = 2 * 1024 * 1024;
export const NO_STORE = { "cache-control": "no-store" };

/** A private media response, rendered by the web page and cacheable only for this user. */
export const AUDIO_EXTENSIONS: Record<string, string> = { "audio/mpeg": "mp3", "audio/wav": "wav", "audio/ogg": "ogg", "audio/webm": "webm", "audio/mp4": "m4a", "audio/amr": "amr" };

export function privateFile(type: string): Record<string, string> {
  return {
    "content-type": type,
    "content-security-policy": "sandbox",
    "x-content-type-options": "nosniff",
    "cache-control": "private, max-age=86400"
  };
}

/** Which resident a request is for, and that resident's own address (origin plus /r/<id>). */
export type At = { id: string; base: string };

export const residentOf = (env: Env, at: At) => getAgentByName(env.RESIDENT, at.id);

/** The web door is open only with WEB_KEY, sent by the page as the x-web-key header. */
function webAllowed(env: Env, request: Request): boolean {
  const key = env.WEB_KEY?.trim();
  return Boolean(key && timingSafeEqual(request.headers.get("x-web-key") ?? "", key));
}

export type WebCaller = { via: "web" } | { via: "telegram"; caller: NonNullable<Awaited<ReturnType<typeof miniAppCaller>>> };

/**
 * WEB_KEY, or else the Mini App's signed initData or session token from someone in TG_ALLOWED (checked on every
 * request, so taking someone off the list shuts them out at once). Null when neither.
 */
export async function webCaller(env: Env, request: Request, at: At): Promise<WebCaller | null> {
  if (webAllowed(env, request)) return { via: "web" };
  if (!triesMiniApp(request)) return null;
  // The bot token can be on the settings page: the resident says which one is in effect. Each resident's own bot
  // opens the web page on that resident.
  const agent = await residentOf(env, at);
  const caller = await miniAppCaller(request, await agent.telegramToken());
  if (!caller) return null;
  if (!callerAllowed(await agent.telegramAllowed(), caller)) {
    console.log("web: Mini App user not in TG_ALLOWED", { id: caller.user.id, username: caller.user.username });
    return null;
  }
  return { via: "telegram", caller };
}

export function tooLargeByHeader(request: Request, limit: number): boolean {
  return Number(request.headers.get("content-length") ?? 0) > limit;
}

export async function readBoundedText(request: Request, limit: number): Promise<string | null> {
  if (tooLargeByHeader(request, limit)) return null;
  const text = await request.text();
  return text.length > limit ? null : text;
}

export async function readBoundedBytes(request: Request, limit: number): Promise<Uint8Array | null> {
  if (tooLargeByHeader(request, limit)) return null;
  const bytes = new Uint8Array(await request.arrayBuffer());
  return bytes.length > limit ? null : bytes;
}
