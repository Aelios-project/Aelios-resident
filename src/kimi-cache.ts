// Kimi's prompt cache, kept for five minutes or an hour as Claude's is (CACHE_TTL), from K3 on. The marker the resident
// puts on a Claude request goes out here as Kimi's own field on chat completions, prompt_cache_options, which holds for
// the whole request. A call without a marker keeps the five minutes Kimi gives by itself.
//
// Not the Messages API, though Kimi has one: it ignores a marker inside the messages, which is where Aelios puts it, and
// at Kimi itself it lives under another address (/anthropic/v1) than the /v1 a provider is set up with for chat
// (platform.kimi.ai, and tried on a relay, 2026-12-26).

import type { LanguageModelV4CallOptions } from "@ai-sdk/provider";
import type { LanguageModelMiddleware } from "ai";
import type { CacheControl } from "./cache-window";
import { kimiOf } from "./thinking";

/** Between the two halves below, and on the answer for the usage timeline: how long the cache was asked to last. */
export const CACHE_HEADER = "x-resident-cache-ttl";

/** The boxes and Workers AI run a Kimi their own way. */
const OWN_WAY = /^(?:chatgpt|codex|kiro|agy|claude-code|workers-ai|@cf)\//i;

/** Whether this is a Kimi whose cache can be asked to last an hour. */
export function kimiCaches(name: string): boolean {
  return !OWN_WAY.test(name) && (kimiOf(name) ?? 0) >= 3;
}

type Marked = { providerOptions?: { anthropic?: { cacheControl?: unknown } } };

/**
 * The lifetime the caller's marker asks for, on the request or on one of its messages; undefined without a marker. The
 * letter's turn marks a message to write nothing after it; here its few words are written too, because Kimi keeps the
 * hour and the five minutes apart, and without the hour that turn would not find the conversation at all.
 */
function askedTtl({ providerOptions, prompt }: LanguageModelV4CallOptions): CacheControl["ttl"] | undefined {
  for (const { providerOptions: on } of [{ providerOptions }, ...prompt] as Marked[]) {
    const cache = on?.anthropic?.cacheControl as CacheControl | undefined;
    if (cache) return cache.ttl === "1h" ? "1h" : "5m";
  }
}

export const withKimiMarker: LanguageModelMiddleware = {
  specificationVersion: "v4",
  transformParams: async ({ params }) => {
    const ttl = askedTtl(params);
    return ttl ? { ...params, headers: { ...params.headers, [CACHE_HEADER]: ttl } } : params;
  }
};

const REFUSED_MS = 3600_000;
/** Models whose route turned the field down, and until when it is left out. */
const refused = new Map<string, number>();

/** `inner` with the field on what withKimiMarker marked. A route that turns it down gets the message without. */
export function withKimiCache(inner: typeof fetch): typeof fetch {
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    const ttl = headers.get(CACHE_HEADER);
    headers.delete(CACHE_HEADER);
    if (!ttl || typeof init?.body !== "string") return inner(input, { ...init, headers });
    const body = JSON.parse(init.body) as Record<string, unknown>;
    const model = String(body.model ?? "");
    if ((refused.get(model) ?? 0) > Date.now()) return inner(input, { ...init, headers });
    const response = await inner(input, { ...init, headers, body: JSON.stringify({ ...body, prompt_cache_options: { mode: "implicit", ttl } }) });
    if (response.status === 400 || response.status === 422) {
      void response.body?.cancel().catch(() => {});
      const plain = await inner(input, { ...init, headers });
      if (!plain.ok) return plain;
      refused.set(model, Date.now() + REFUSED_MS);
      console.log("prompt_cache_options refused by the route; this turn goes on without it", { model });
      return plain;
    }
    // An older Aelios takes the field out on the way, and says how many it took.
    if (!response.ok || Number(response.headers.get("x-aelios-normalized")) > 0) return response;
    const told = new Headers(response.headers);
    told.set(CACHE_HEADER, ttl);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers: told });
  };
}
