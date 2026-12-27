// With Aelios connected, the chat goes out through Aelios' own model endpoint (https://<Aelios>/<identity>/v1),
// as any chat app pointed at Aelios does. Aelios recalls what fits her message and adds it to that request,
// records the exchange for Dream, and calls the model with the providers and keys set up there.
//   Claude        anthropic/… or any id with "claude" in it goes on the Messages API, so the prompt cache works:
//                 Aelios puts the cache marker on her message and its recall after it, so the earlier turns are
//                 still read from the cache.
//   openai/gpt-…  from GPT-5.4 on the Responses API, which it needs for tools with thinking (gpt-run.ts).
//   a relay's GPT the same with GPT_PRO or GPT_FLEX on, when the relay has that API; otherwise chat completions.
//   Kimi          chat completions, from K3 on with its own form of Claude's cache marker (kimi-cache.ts).
//   anything else chat completions.
// The model goes under the name Aelios lists it by, or the one typed in, as it is: the resident is one more client of
// Aelios, and how a provider spells a version (claude-opus-5.5 or 5-5) is Aelios' business. Only the resident's own
// default, a Workers AI id written the way the AI binding takes it (@cf/…), goes under workers-ai/, as Aelios lists it.
// The system's own notes (the handoff letter, a check-in) and the trial call when a model is picked are marked
// auxiliary: Aelios neither recalls for them nor records them as something she said.
// Chat carries THINKING_EFFORT for models that take it (thinking.ts). The Messages API also asks for Claude's
// thinking to be shown.
// On the ChatGPT plan (chatgpt/…) her turns can offer the Responses API's own image_generation tool (IMAGE_GENERATION).
// Aelios hands a picture back on the chat chunk as `images: [{ type: "image_url", image_url: { url: "data:…" } }]`;
// it is taken out of the stream here and goes to the reply (made-files.ts handPicture). A route that refuses the tool
// gets the same turn again without it, and is not offered it for an hour.

import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { wrapLanguageModel, type LanguageModel } from "ai";
import type { AeliosConfig } from "./aelios";
import { withoutOldThinkingIn } from "./claude-run";
import { withChatReasoning, withoutThoughts } from "./chat-reasoning";
import { withContinuation } from "./gemini-continue";
import { framingApplies, NO_GEMINI_GUARDS, withFraming, withOutputFloor, type GeminiGuards } from "./gemini-guards";
import { isGeminiModel, isThoughtSignatureError, prepareGeminiSignatures, stripGeminiSignaturesOnError } from "./gemini-signatures";
import { bytesOf } from "./base64";
import { gptOnResponses, gptRunFor, isRelayed, onResponses, PLAIN_RUN, relayOnResponses, relayQuestion, thinksUnseen, withGptRun, type GptRun, type RelayNotes } from "./gpt-run";
import { dropRefusedSound } from "./hears";
import { kimiCaches, withKimiCache, withKimiMarker } from "./kimi-cache";
import { isNote } from "./prompts";
import { afterEffortRefusal, noteEffort, reasoningEffortFor, withReasoningEffort, withThinking, type Effort } from "./thinking";

export const PURPOSE_HEADER = "x-aelios-purpose";
/** For a call that is not part of the conversation: Aelios passes it on without recalling or recording. */
export const AUXILIARY = { [PURPOSE_HEADER]: "auxiliary" };
/** Aelios says here whether it handled memory: "off" when the model is not one of the identity's main models. */
export const MEMORY_HEADER = "x-aelios-memory";
/**
 * Aelios tells exchanges apart by their request: the same request again is taken for the one it already recorded.
 * A reply asked for again (take-back.ts) sends the same request, so it carries a fresh id here to be recorded too.
 */
export const REQUEST_ID_HEADER = "x-aelios-request-id";
/** Stable conversation identity used by Aelios for upstream cache affinity. */
export const SESSION_ID_HEADER = "x-aelios-session-id";

/** The model name as Aelios takes it: as picked or typed, a bare Workers AI id under workers-ai/. */
export function aeliosName(id: string): string {
  return id.startsWith("@cf/") ? `workers-ai/${id}` : id;
}

/**
 * Whether this is one of OpenAI's own reasoning models (o-series, GPT-5 and later, but not gpt-5-chat), which
 * refuse max_tokens and want max_completion_tokens. The AI SDK only knows them by their bare name, and through
 * Aelios they are called openai/…, so the resident swaps the field itself.
 */
export function takesCompletionTokens(name: string): boolean {
  const own = name.match(/^openai\/(.+)$/i)?.[1]?.toLowerCase();
  if (!own) return false;
  if (/^o\d+(?:-|$)/.test(own)) return true;
  const gpt = own.match(/^gpt-(\d+)(?:\.(\d+))?(?:-(.+))?$/);
  if (!gpt) return false;
  const chat = gpt[2] === undefined && (gpt[3]?.startsWith("chat") ?? false);
  return Number(gpt[1]) >= 5 && !chat;
}

/** Whether Aelios gets this model on the Messages API: Anthropic's, or any Claude through another provider. */
export function onMessages(id: string): boolean {
  const name = aeliosName(id).toLowerCase();
  return name.startsWith("anthropic/") || name.includes("claude");
}

export function aeliosBase(memory: AeliosConfig): string {
  return `${memory.url}${memory.identity ? `/${encodeURIComponent(memory.identity)}` : ""}/v1`;
}

/** One model in Aelios' own list (GET /v1/models), as the web page's picker takes it. */
export type AeliosModel = {
  id: string;
  /** Who it is from: the part before the first slash (openai, openrouter, custom-…, chatgpt). */
  owner: string;
  /** Whether a chat on it gets memory under this identity. Left out when Aelios did not say (an unlisted catalog). */
  main?: boolean;
};
export type AeliosModels = {
  models: AeliosModel[];
  /** The owner saved a model list in Aelios; otherwise this is the whole upstream catalog, which can be thousands. */
  curated: boolean;
};
const MODELS_MAX = 5000;

/** The usable entries of an OpenAI-style model list: an id once, and what Aelios said about memory for it. */
export function modelsOf(body: unknown): AeliosModel[] {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  const seen = new Set<string>();
  const models: AeliosModel[] = [];
  for (const entry of data) {
    const { id, owned_by: owner, aelios } = (entry ?? {}) as { id?: unknown; owned_by?: unknown; aelios?: unknown };
    if (typeof id !== "string" || !id.trim() || id.length > 200 || /\s/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const main = (aelios as { main?: unknown } | null | undefined)?.main;
    models.push({ id, owner: typeof owner === "string" ? owner : "", ...(typeof main === "boolean" ? { main } : {}) });
    if (models.length >= MODELS_MAX) break;
  }
  return models;
}

/**
 * Aelios' model list: the one the owner saved in its admin page, or else the upstream's whole catalog.
 * Throws when Aelios cannot be reached or refuses the key.
 */
export async function listModels(memory: AeliosConfig, signal?: AbortSignal): Promise<AeliosModels> {
  // Do not forward the key to a redirect target, even another path on the same origin.
  const response = await fetch(`${aeliosBase(memory)}/models`, { headers: { authorization: `Bearer ${memory.key}` }, signal, redirect: "manual" });
  if (!response.ok) throw new Error(`Aelios answered ${response.status}`);
  return { models: modelsOf(await response.json()), curated: response.headers.get("x-aelios-models") === "list" };
}

type Message = { role?: unknown; content?: unknown };

/** The text of the last message that was said rather than a tool result: hers, or one of the system's notes. */
export function lastSaid(body: Record<string, unknown>): string {
  // The Responses API calls them `input`, and their text input_text.
  const said = body.messages ?? body.input;
  const messages = Array.isArray(said) ? (said as Message[]) : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const { role, content } = messages[i] ?? {};
    if (role !== "user") continue;
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) continue;
    const text = content
      .filter((part: { type?: unknown; text?: unknown }) => (part?.type === "text" || part?.type === "input_text") && typeof part.text === "string")
      .map((part: { text: string }) => part.text)
      .join("\n");
    if (text) return text;
  }
  return "";
}

/** Whether a request to Aelios should be marked auxiliary: the turn answers one of the system's notes. */
export function isAuxiliary(body: Record<string, unknown>): boolean {
  return isNote(lastSaid(body).trimStart());
}

/** Told what Aelios did about memory on each of her turns (MEMORY_HEADER), so "off" can be shown to her. */
export type MemoryReport = (status: string) => void;

/** How the conversation's calls think (thinking.ts); left out for work outside it, such as shrinking a web page. */
export type Thinking = { effort: Effort | null | (() => Effort | null) };

const effortNow = (thinking?: Thinking): Effort | null => (typeof thinking?.effort === "function" ? thinking.effort() : thinking?.effort ?? null);

/** The id a reply asked for again goes out with (REQUEST_ID_HEADER), or null. */
export type Redo = () => string | null;

/** ChatGPT's image_generation tool on her turns: whether the owner turned it on, and where a picture it made goes. */
export type ImageGeneration = { on(): boolean; picture(file: { name: string; bytes: Uint8Array }): void };

export const IMAGE_TOOL = { type: "image_generation" };
const IMAGE_REFUSAL_MS = 3600_000;
/** Models whose route refused the image tool, and when. */
const imagesRefused = new Map<string, number>();

/**
 * Whether a 400 is the route turning down the image tool: one that names image_generation, or the plan's
 * unsupported-capability error pointing at the image tool's own place in `tools` (`at`). One about another tool is
 * left to the other retries.
 */
export function refusesImageTool(detail: string, at = -1): boolean {
  if (/image_generation/i.test(detail)) return true;
  const param = /"param"\s*:\s*"tools\W*(\d+)/i.exec(detail);
  return at >= 0 && /unsupported_capability/i.test(detail) && Number(param?.[1]) === at;
}

const isImageTool = (tool: unknown) => (tool as { type?: unknown } | null)?.type === "image_generation";

/** The pictures of one chat chunk or completion (`images` on its delta or message), taken out of it. */
function takeImages(data: unknown, picture: ImageGeneration["picture"]): boolean {
  let took = false;
  for (const choice of (data as { choices?: unknown[] } | null)?.choices ?? []) {
    for (const holder of [(choice as { delta?: unknown })?.delta, (choice as { message?: unknown })?.message]) {
      const images = (holder as { images?: unknown } | undefined)?.images;
      if (!Array.isArray(images)) continue;
      delete (holder as { images?: unknown }).images;
      took = true;
      for (const image of images) {
        const url = (image as { image_url?: { url?: unknown } })?.image_url?.url;
        const encoded = typeof url === "string" ? /^data:image\/[\w.+-]+;base64,(.*)$/s.exec(url)?.[1] : undefined;
        const bytes = encoded ? bytesOf(encoded) : null;
        if (bytes?.length) picture({ name: "picture", bytes });
      }
    }
  }
  return took;
}

/** The answer with its pictures taken out on the way: a chat stream line by line, or a whole completion. */
async function withoutPictures(response: Response, picture: ImageGeneration["picture"]): Promise<Response> {
  if (!response.ok || !response.body) return response;
  const init = { status: response.status, statusText: response.statusText, headers: response.headers };
  if (!(response.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const text = await response.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return new Response(text, init);
    }
    return new Response(takeImages(data, picture) ? JSON.stringify(data) : text, init);
  }
  let rest = "";
  const line = (text: string) => {
    if (!text.startsWith("data:") || !text.includes('"images"')) return text;
    try {
      const data = JSON.parse(text.slice(5));
      return takeImages(data, picture) ? `data: ${JSON.stringify(data)}` : text;
    } catch {
      return text;
    }
  };
  const lines = new TransformStream<string, string>({
    transform(chunk, controller) {
      const parts = (rest + chunk).split("\n");
      rest = parts.pop() ?? "";
      if (parts.length) controller.enqueue(`${parts.map(line).join("\n")}\n`);
    },
    flush(controller) {
      if (rest) controller.enqueue(line(rest));
    }
  });
  return new Response(response.body.pipeThrough(new TextDecoderStream()).pipeThrough(lines).pipeThrough(new TextEncoderStream()), init);
}

function sender(messages: boolean, auxiliary: boolean, report?: MemoryReport, thinking?: Thinking, redo?: Redo, completionTokens = false, session?: () => string | null, geminiModel?: string, guards?: () => GeminiGuards, images?: ImageGeneration): typeof fetch {
  return async (input, init) => {
    // Like every request to Aelios: the key is not carried to a redirect target.
    if (typeof init?.body !== "string") return fetch(input, { ...init, redirect: "manual" });
    let body = JSON.parse(init.body) as Record<string, unknown>;
    const headers = new Headers(init.headers);
    const hers = !auxiliary && !isAuxiliary(body);
    if (!hers) headers.set(PURPOSE_HEADER, "auxiliary");
    const again = redo?.();
    if (again) headers.set(REQUEST_ID_HEADER, again);
    const sessionId = session?.();
    if (sessionId) headers.set(SESSION_ID_HEADER, sessionId);
    const effort = effortNow(thinking);
    // Claude's earlier thinking goes back without its blocks, for the reason in claude-run.ts.
    if (messages) body = withoutOldThinkingIn(body);
    if (messages && thinking) body = withThinking(body, effort);
    const withEffort = messages ? body : withReasoningEffort(body, effort);
    const addedEffort = withEffort !== body;
    body = withEffort;
    if (completionTokens && body.max_tokens !== undefined) {
      const { max_tokens, ...rest } = body;
      body = { ...rest, max_completion_tokens: rest.max_completion_tokens ?? max_tokens };
    }
    if (geminiModel) {
      // The Gemini guards the owner turned on (gemini-guards.ts): an output budget floor on every call,
      // and the framing note on her own turns when the conversation carries that register.
      const active = guards?.() ?? NO_GEMINI_GUARDS;
      if (active.outputFloor) body = withOutputFloor(body, active.outputFloor);
      if (active.framing && hers && framingApplies(body)) body = withFraming(body);
      body = prepareGeminiSignatures(geminiModel, body);
    }
    const model = String(body.model ?? "");
    let drawing = Boolean(hers && images?.on() && (imagesRefused.get(model) ?? 0) <= Date.now());
    if (drawing) body = { ...body, tools: [...(Array.isArray(body.tools) ? body.tools.filter((tool) => !isImageTool(tool)) : []), IMAGE_TOOL] };
    const send = () => fetch(input, { ...init, headers, body: JSON.stringify(body), redirect: "manual" });
    let response = await send();
    let strippedSignatures = false;
    let effortRetries = 0;
    // 422 is how some servers say that they do not know a field.
    while ((response.status === 400 && (drawing || (geminiModel && !strippedSignatures) || (addedEffort && effortRetries < 3))) ||
      (response.status === 422 && addedEffort && effortRetries < 3)) {
      const detail = await response.clone().text().catch(() => "");
      if (drawing && refusesImageTool(detail, (body.tools as unknown[]).findIndex(isImageTool))) {
        // The same request again without the tool. Aelios keeps her message by the conversation it ends, not by the
        // request's tools, so the retry does not record it twice (as with the effort retry below).
        drawing = false;
        imagesRefused.set(model, Date.now() + IMAGE_REFUSAL_MS);
        console.log("image_generation refused by the route; this turn goes on without it", { model });
        const tools = (Array.isArray(body.tools) ? body.tools : []).filter((tool) => !isImageTool(tool));
        const { tools: _dropped, ...rest } = body;
        body = tools.length ? { ...rest, tools } : rest;
      } else if (geminiModel && !strippedSignatures && isThoughtSignatureError(detail)) {
        const retry = stripGeminiSignaturesOnError(geminiModel, body);
        if (!retry.changed) break;
        strippedSignatures = true;
        body = retry.body;
      } else if (addedEffort && effortRetries < 3) {
        const retryBody = afterEffortRefusal(body, detail);
        if (!retryBody) break;
        effortRetries += 1;
        body = retryBody;
      } else {
        break;
      }
      response = await send();
    }
    const asked = effortRetries && response.ok && effort ? reasoningEffortFor(model, effort) : null;
    if (asked) noteEffort(model, asked, (body.reasoning_effort as Effort | undefined) ?? null);
    const status = response.headers.get(MEMORY_HEADER);
    if (hers && status && report) report(status);
    return drawing && images ? withoutPictures(response, images.picture) : response;
  };
}

/** Gemini on Google's own OpenAI-compatible endpoint (AI Studio, Vertex), rather than through OpenRouter. */
const GOOGLE_OWN = /^(?:google-ai-studio|google-vertex-ai|google)\//i;

/**
 * Google's OpenAI-compatible endpoint refuses a `video_url` part ("Invalid content part type: video_url") and takes a
 * video as an `image_url` data URL instead (checked 2026-11-30 with gemini-3.1-flash-lite: frames and sound both read).
 * OpenRouter takes `video_url`, so only Google's own route is rewritten.
 */
function videoAsImageUrl(inner: typeof globalThis.fetch): typeof globalThis.fetch {
  return async (input, init) => {
    if (typeof init?.body !== "string" || !init.body.includes('"video_url"')) return inner(input, init);
    const body = JSON.parse(init.body) as { messages?: { content?: unknown }[] };
    for (const message of body.messages ?? []) {
      if (!Array.isArray(message.content)) continue;
      message.content = message.content.map((part: { type?: string; video_url?: { url?: string } }) =>
        part?.type === "video_url" && part.video_url?.url ? { type: "image_url", image_url: { url: part.video_url.url } } : part);
    }
    return inner(input, { ...init, body: JSON.stringify(body) });
  };
}

/**
 * A model id as a model that goes out through Aelios. `auxiliary` marks every call, for work outside the
 * conversation (shrinking a web page, the trial call); otherwise only turns that answer a system note are marked.
 */
export function aeliosModel(
  memory: AeliosConfig,
  id: string,
  { auxiliary = false, report, thinking, redo, session, videoInput = false, guards, images, gpt = PLAIN_RUN, relays }: { auxiliary?: boolean; report?: MemoryReport; thinking?: Thinking; redo?: Redo; session?: () => string | null; videoInput?: boolean; guards?: () => GeminiGuards; images?: ImageGeneration; gpt?: GptRun; relays?: RelayNotes } = {}
): LanguageModel {
  const name = aeliosName(id);
  const baseURL = aeliosBase(memory);
  if (onMessages(id)) return createAnthropic({ baseURL, apiKey: memory.key, fetch: sender(true, auxiliary, report, thinking, redo) })(name);
  // Gemini's OpenAI-compatible responses carry signed tool calls in extra_content.
  // The compatible adapter preserves those signatures as per-call provider metadata.
  if (isGeminiModel(name)) {
    const fetch = dropRefusedSound(sender(false, auxiliary, report, thinking, redo, false, undefined, name, guards));
    const sent = videoInput && GOOGLE_OWN.test(name) ? videoAsImageUrl(fetch) : fetch;
    const model = createOpenAICompatible({ baseURL, apiKey: memory.key, name: "google", fetch: sent, includeUsage: true }).chatModel(name);
    // Replies the route cut short are continued inside the call (gemini-continue.ts), when the owner asks.
    return guards?.().continueOnCut ? withContinuation(model) : model;
  }
  const run = gptRunFor(name, gpt);
  const responses = () => {
    const fetch = withGptRun(sender(false, auxiliary, report, undefined, redo), name, (body) => ({ ...run, pro: run.pro && !isAuxiliary(body) }), () => thinking && effortNow(thinking));
    return wrapLanguageModel({ model: createOpenAI({ baseURL, apiKey: memory.key, name: "aelios", fetch }).responses(name), middleware: [onResponses, withoutThoughts] });
  };
  if (gptOnResponses(name)) return responses();
  const plan = /^chatgpt\//i.test(name);
  const sent = sender(false, auxiliary, report, thinking, redo, takesCompletionTokens(name), plan ? session : undefined, undefined, undefined, plan ? images : undefined);
  const relayed = isRelayed(name) && (run.pro || run.flex);
  const kimi = kimiCaches(name);
  const fetch = dropRefusedSound(run.flex && !relayed ? withGptRun(sent, name, () => run) : kimi ? withKimiCache(sent) : sent);
  // The compatible adapter also emits video_url parts for video input. On the ChatGPT plan Aelios asks for a summary of
  // the thinking by itself; it is dropped here, as every GPT's is.
  const quiet = <M extends LanguageModelV4>(model: M) => thinksUnseen(name) ? wrapLanguageModel({ model, middleware: withoutThoughts }) : model;
  if (videoInput || plan) {
    return quiet(createOpenAICompatible({ baseURL, apiKey: memory.key, name: "aelios", fetch, includeUsage: true }).chatModel(name));
  }
  // Other providers' thinking comes in the same field; it is read beside the strict adapter, which keeps their
  // requests and errors as they are.
  const chat = quiet(withChatReasoning(createOpenAI({ baseURL, apiKey: memory.key, name: "aelios", fetch }).chat(name)));
  if (kimi) return wrapLanguageModel({ model: chat, middleware: withKimiMarker });
  if (!relayed || !relays) return chat;
  const ask = (signal: AbortSignal) => sender(false, true)(`${baseURL}/responses`, { method: "POST", signal, body: relayQuestion(name),
    headers: { "content-type": "application/json", authorization: `Bearer ${memory.key}` } });
  return relayOnResponses(name, chat, responses(), ask, relays, () => Boolean(redo?.()));
}
