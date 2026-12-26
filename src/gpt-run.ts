// How GPT is asked through Aelios. OpenAI's own (openai/…) goes on the Responses API from GPT-5.4 on: every turn here
// has tools, and with tools chat completions answers 400 to 5.4 and 5.5 when an effort is set, and to 5.6 and later
// always (checked 2026-12-24 with 5.4 to 6.3). GPT-5.1 and 5.2 take both there, and stay. Two settings:
//   pro   GPT_PRO, reasoning.mode "pro": the model works on the answer several times over before giving it. The price per
//         token stays and the tokens are several times as many; the words come all at once at the end. Responses only.
//   flex  GPT_FLEX, service_tier "flex": half price, slower, and at times OpenAI has no room for it (429 flex_unavailable, not
//         billed). That turn then goes out at the standard price, so that a message is not left without a reply.
// Pro is for GPT-5.6 up to 6.2 and flex for GPT-5 up to 6.1; the newer ones take neither (OpenAI's pages, 2026-12-24).
// A model that turns down one of them gets the same request without it and is not asked for it again for an hour. What
// GPT thinks is not asked for either: it gives a summary at best, and that is not wanted (chat-reasoning.ts). Voice calls use neither: they wait for the first words (model-service.ts). The turns the
// resident starts itself (check-ins, heartbeats, letters) do not go in pro mode (via-aelios.ts): nobody asked, and most
// of them end in saying nothing.
//
// A relay's GPT (openrouter/openai/gpt-5.6-sol, custom-x/gpt-5.6-sol) is known by the same name, wherever that stands in
// the id. It stays on chat completions as long as neither setting is on. With one on it goes on the Responses API as
// well, because Aelios passes `reasoning` on only there and only there says which tier an answer ran on. Not every relay
// has that API, so it is asked first (relayOnResponses). OpenRouter documents both settings there (2026-12-24).

import { APICallError, type LanguageModelV4, type LanguageModelV4CallOptions, type LanguageModelV4Prompt } from "@ai-sdk/provider";
import type { LanguageModelMiddleware } from "ai";
import { fallbackReasoningEffort, isReasoningEffortError, reasoningEffortFor, type Effort } from "./thinking";

export type GptRun = { pro: boolean; flex: boolean };
/** Picker capabilities. An aside is independent of Responses, pro, flex and relay availability. */
export type GptTakes = GptRun & { model: string; refused: boolean; aside: boolean };
export const PLAIN_RUN: GptRun = { pro: false, flex: false };

/** On an answer: how it was run ("pro", "flex", "pro flex"), for the usage timeline. */
export const GPT_RUN_HEADER = "x-resident-gpt-run";

/** How long such a turn may send nothing before it is cut and run again. Pro is silent until it is done: 125 seconds on
 * one hard question at high effort (2026-12-24). OpenAI gives flex requests up to 15 minutes. */
export const GPT_RUN_STALL_MS = 900_000;

const REFUSED_MS = 3600_000;
const NO_ROOM_MS = 60_000;

const isOn = (setting: string | undefined) => setting?.trim().toLowerCase() === "on";

export function gptRunOf(env: Env): GptRun {
  return { pro: isOn(env.GPT_PRO), flex: isOn(env.GPT_FLEX) };
}

/** Named as OpenAI's own, rather than as some relay's. */
const isDirect = (name: string) => /^openai\//i.test(name);
/** The standard price, by name for OpenAI. A relay may not know the field at all, and gets it only for flex. */
const standardTier = (name: string) => (isDirect(name) ? "default" : undefined);
/** Her ChatGPT plan and the boxes run GPT their own way, with neither setting. */
const OWN_WAY = /^(?:chatgpt|codex|kiro|agy|claude-code)\//i;

/** Relays spell it their own way: [pool]gpt-5.6-sol, gpt5.6, gpt-5-6-sol. A date or a size (gpt-5-2025-08-07, gpt-6-1m) is no version. */
const RELAYED_GPT = /(?:^|[^a-z0-9])gpt[-_ ]?(\d+)(?:\.(\d{1,2})|-(\d)(?![a-z0-9.]))?(?![\d.])[^a-z0-9]?(.*)$/;

/**
 * openai/gpt-5.6-sol → 506 and "sol", and so for openrouter/openai/gpt-5.6-sol and custom-x/gpt-5.6-sol; null for
 * anything else, GPT's chat, image and audio models among them.
 */
function gptOf(name: string): { version: number; variant: string } | null {
  if (OWN_WAY.test(name)) return null;
  const own = name.toLowerCase().split("/").pop()!;
  const match = isDirect(name) ? own.match(/^gpt-(\d+)(?:\.(\d+))?()(?:-(.+))?$/) : own.match(RELAYED_GPT);
  if (!match) return null;
  const variant = match[4] ?? "";
  if (/(?:^|-)(?:chat|image|audio|realtime|search|transcribe|tts)(?:-|$)/.test(variant)) return null;
  return { version: Number(match[1]) * 100 + Number(match[2] || match[3] || 0), variant };
}

/** Identify the chat family, not the API format. Unlike pro/flex this includes chat variants, 4o and the plan. */
export function isGptChat(name: string): boolean {
  const slug = name.toLowerCase().split("/").pop()!;
  const plan = /^(?:chatgpt|codex)\//i.test(name);
  if (plan && /^(?:default|auto|latest)$/.test(slug)) return true;
  if ((OWN_WAY.test(name) && !plan) || /^anthropic\//i.test(name)) return false;
  if (/(?:^|[-_])(?:image|audio|realtime|transcribe|tts)(?:[-_:]|$)/.test(slug)) return false;
  return RELAYED_GPT.test(slug) || /^chatgpt-\d/.test(slug);
}

/**
 * Whose thinking is dropped as it comes in (chat-reasoning.ts): everything with gpt or openai in its name, whoever passes
 * it on, OpenAI's o-series and the Codex box. A relay's own name (custom-…/) says nothing of the model.
 */
export const thinksUnseen = (name: string): boolean => /gpt|openai|^codex\/|(?:^|\/)o\d/i.test(name.replace(/^custom-[^/]*\//i, ""));

/** A GPT that someone passes on, and that is asked first whether it takes what the owner turned on. */
export const isRelayed = (name: string): boolean => !isDirect(name) && gptOf(name) !== null;

/** Whether the model is always on the Responses API. */
export function gptOnResponses(name: string): boolean {
  return isDirect(name) && (gptOf(name)?.version ?? 0) >= 504;
}

/** What this model takes of what the owner asked for. */
export function gptRunFor(name: string, asked: GptRun): GptRun {
  const gpt = gptOf(name);
  if (!gpt) return PLAIN_RUN;
  return {
    // The older …-pro models are always pro and have no mode to set.
    pro: asked.pro && gpt.version >= 506 && gpt.version <= 602 && !/(?:^|-)pro(?:-|$)/.test(gpt.variant),
    flex: asked.flex && gpt.version >= 500 && gpt.version <= 601
  };
}

/**
 * For the Responses adapter. Nothing is kept at OpenAI: Aelios takes only requests that carry the whole conversation.
 * The adapter knows GPT by its bare name, so it is told that this is a reasoning model. Thinking goes back only sealed,
 * which is that of the turn under way; the adapter would leave the rest out too, but print its words in the log.
 */
export const onResponses: LanguageModelMiddleware = {
  specificationVersion: "v4",
  transformParams: async ({ params }) => ({
    ...params,
    prompt: params.prompt.flatMap((message): LanguageModelV4Prompt => {
      if (message.role !== "assistant") return [message];
      const content = message.content.filter((part) => part.type !== "reasoning" || part.providerOptions?.openai?.reasoningEncryptedContent);
      return content.length ? [{ ...message, content }] : [];
    }),
    providerOptions: { ...params.providerOptions, openai: { ...params.providerOptions?.openai, store: false, forceReasoning: true } }
  })
};

type Ask = "mode" | "flex";
/** What a model is not asked for at the moment, and until when. */
const held = new Map<string, number>();
const hold = (name: string, ask: Ask, ms: number) => held.set(`${ask} ${name}`, Date.now() + ms);
const free = (name: string, ask: Ask) => (held.get(`${ask} ${name}`) ?? 0) <= Date.now();

export function forgetHeld(): void { held.clear(); }

type Body = Record<string, unknown>;
type Reasoning = { mode?: string; effort?: string };

/** The Responses request in pro mode when asked, with THINKING_EFFORT applied. */
function asResponses(body: Body, name: string, pro: boolean, thinking: Effort | null | undefined): Body {
  const level = thinking && reasoningEffortFor(name, thinking);
  const reasoning: Reasoning = {
    ...(pro && free(name, "mode") ? { mode: "pro" } : {}),
    ...(level ? { effort: level } : {})
  };
  // Responses makes every parameter of a tool required unless told not to; chat completions does not.
  const tools = Array.isArray(body.tools)
    ? { tools: body.tools.map((tool: Body) => (tool?.type === "function" && tool.strict === undefined ? { ...tool, strict: false } : tool)) }
    : {};
  return { ...body, ...tools, ...(Object.keys(reasoning).length ? { reasoning } : {}) };
}

/** The request with none of the extras, for a relay that turned it down in words of its own; null when it had none. */
function withoutExtras(body: Body): { body: Body; asks: Ask[] } | null {
  const { mode, ...reasoning } = (body.reasoning ?? {}) as Reasoning;
  const flex = body.service_tier === "flex";
  const asks: Ask[] = [...(mode ? ["mode" as const] : []), ...(flex ? ["flex" as const] : [])];
  return asks.length ? { asks, body: { ...body, reasoning: Object.keys(reasoning).length ? reasoning : undefined, service_tier: undefined } } : null;
}

/** The request again without what was just turned down; null when the answer is about something else. */
function withoutRefused(body: Body, name: string, response: Response, detail: string): Body | null {
  const flex = body.service_tier === "flex";
  if (response.status === 429) {
    if (!flex || !/flex_unavailable|resource.unavailable/i.test(detail)) return null;
    const seconds = Number(response.headers.get("retry-after"));
    hold(name, "flex", seconds > 0 ? Math.min(seconds * 1000, REFUSED_MS) : NO_ROOM_MS);
    return { ...body, service_tier: standardTier(name) };
  }
  // The field OpenAI names, or the whole message when it names none.
  const about = /"param"\s*:\s*"([^"]+)"/.exec(detail)?.[1] ?? detail;
  if (flex && /service_tier|\bflex\b/i.test(about)) {
    hold(name, "flex", REFUSED_MS);
    return { ...body, service_tier: standardTier(name) };
  }
  const reasoning = body.reasoning as Reasoning | undefined;
  if (!reasoning) return null;
  if (reasoning.mode && /reasoning\.mode/i.test(about)) {
    hold(name, "mode", REFUSED_MS);
    return { ...body, reasoning: { ...reasoning, mode: undefined } };
  }
  if (reasoning.effort && isReasoningEffortError(about)) {
    const lower = fallbackReasoningEffort({ reasoning_effort: reasoning.effort });
    return lower && { ...body, reasoning: { ...reasoning, effort: lower.reasoning_effort } };
  }
  return null;
}

/**
 * `inner` with the model run as `runOf` says for that request, out of what it takes (gptRunFor). `responses` is for a body of the Responses
 * API: how the conversation thinks, or undefined for work outside it. Chat completions gets its effort in via-aelios.ts.
 */
export function withGptRun(inner: typeof fetch, name: string, runOf: (body: Record<string, unknown>) => GptRun, responses?: () => Effort | null | undefined): typeof fetch {
  return async (input, init) => {
    if (typeof init?.body !== "string") return inner(input, init);
    let body = JSON.parse(init.body) as Body;
    const run = runOf(body);
    if (responses) body = asResponses(body, name, run.pro, responses());
    if (run.flex) body = { ...body, service_tier: free(name, "flex") ? "flex" : standardTier(name) };
    const send = () => inner(input, { ...init, body: JSON.stringify(body) });
    let response = await send();
    let stripped: Ask[] = [];
    while (response.status === 400 || response.status === 429 || (!isDirect(name) && response.status >= 500 && body.service_tier === "flex")) {
      let less = withoutRefused(body, name, response, await response.clone().text().catch(() => ""));
      // A relay may say in its own words that there is no room on flex, or that it does not know a field.
      if (!less && !isDirect(name) && response.status !== 400 && body.service_tier === "flex") {
        hold(name, "flex", NO_ROOM_MS);
        less = { ...body, service_tier: standardTier(name) };
      } else if (!less && !isDirect(name) && response.status === 400) {
        const plain = withoutExtras(body);
        if (plain) ({ body: less, asks: stripped } = plain);
      }
      if (!less) break;
      console.log("gpt run: asked again without what was turned down", { model: name, status: response.status, tier: less.service_tier, reasoning: less.reasoning });
      body = less;
      void response.body?.cancel().catch(() => {});
      response = await send();
    }
    // Only an answer shows that the extras were what it minded.
    if (response.ok) for (const ask of stripped) hold(name, ask, REFUSED_MS);
    const ran = [(body.reasoning as Reasoning | undefined)?.mode === "pro" ? "pro" : "", body.service_tier === "flex" ? "flex" : ""].filter(Boolean).join(" ");
    if (!response.ok || !ran) return response;
    const headers = new Headers(response.headers);
    headers.set(GPT_RUN_HEADER, ran);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };
}

/** Where the answer is kept: the resident's storage, which outlives its sleep. */
export type RelayNotes = Pick<DurableObjectStorage, "get" | "put">;
type RelayNote = { ok: boolean; until: number };
const RELAY_YES_MS = 7 * 24 * 3600_000;
const RELAY_ASK_MS = 30_000;
const RELAY_SLOW_MS = 600_000;
const relayKey = (name: string) => `gpt_relay:${name}`;

/**
 * What is known of a relay's Responses API: true, false, or null when it has to be asked. For a message being done
 * `again` the last answer holds, however old: it goes the way it went.
 */
export async function relayKnown(name: string, notes: RelayNotes, again = false): Promise<boolean | null> {
  const note = await notes.get<RelayNote>(relayKey(name));
  return note && (again || note.until > Date.now()) ? note.ok : null;
}

/** A turn's shape without anything of hers: an answer kept sealed, a tool, streamed. It ends after 16 tokens. */
export function relayQuestion(name: string): string {
  return JSON.stringify({
    model: name, stream: true, store: false, max_output_tokens: 16, include: ["reasoning.encrypted_content"],
    input: [{ role: "user", content: [{ type: "input_text", text: "Reply with one word: ok" }] }],
    tools: [{ type: "function", name: "ping", description: "Not needed.", parameters: { type: "object", properties: {} }, strict: false }]
  });
}

/**
 * A relay's GPT, on `responses` when the relay has that API and on `chat` as before when it does not. `ask` sends
 * relayQuestion. It is asked beforehand and not by trying her message: Aelios keeps what she said as the request comes in,
 * told apart by the API it came on, so a message sent on one and then on the other is remembered twice. That is left to
 * the relay that takes the question and then not the conversation, where the other way out is no reply.
 */
export function relayOnResponses(name: string, chat: LanguageModelV4, responses: LanguageModelV4, ask: (signal: AbortSignal) => Promise<Response>, notes: RelayNotes, again: () => boolean = () => false): LanguageModelV4 {
  const note = (ok: boolean, ms: number) => notes.put(relayKey(name), { ok, until: Date.now() + ms } satisfies RelayNote).catch(() => {});
  const asked = async (): Promise<boolean> => {
    let status = 0;
    let said = "";
    const patience = AbortSignal.timeout(RELAY_ASK_MS);
    try {
      const response = await ask(patience);
      status = response.status;
      said = await response.text();
    } catch { /* no answer, or half of one */ }
    const event = (type: string) => new RegExp(`"type"\\s*:\\s*"(?:${type})"`).test(said);
    const fine = status >= 200 && status < 300;
    const ok = fine && event("response\\.(?:completed|incomplete)");
    // Out of money, out of room or broken says nothing about the API.
    const passing = !status || status >= 500 && status !== 501 || [401, 402, 403, 408, 429].includes(status) || fine && event("response\\.failed|error");
    // One that let her wait is not asked again with her next message.
    await note(ok, ok ? RELAY_YES_MS : patience.aborted ? RELAY_SLOW_MS : passing ? NO_ROOM_MS : REFUSED_MS);
    console.log("gpt run: asked a relay for the Responses API", { model: name, status, ok });
    return ok;
  };
  // One model is one turn: all its steps go the same way, for the same reason.
  let picked: Promise<boolean> | undefined;
  const run = async <T>(call: (model: LanguageModelV4) => PromiseLike<T>): Promise<T> => {
    picked ??= relayKnown(name, notes, again()).catch(() => null).then((known) => known ?? asked());
    if (!(await picked)) return call(chat);
    try {
      return await call(responses);
    } catch (error) {
      if (!APICallError.isInstance(error) || ![400, 404, 405, 415, 422, 501].includes(error.statusCode ?? 0)) throw error;
      // When chat completions turns it down too, the fault is in the request, and nothing is learned of the relay.
      const result = await call(chat);
      console.log("gpt run: a relay's Responses API turned the conversation down", { model: name, status: error.statusCode });
      picked = Promise.resolve(false);
      await note(false, REFUSED_MS);
      return result;
    }
  };
  return {
    specificationVersion: "v4",
    provider: chat.provider,
    modelId: chat.modelId,
    supportedUrls: chat.supportedUrls,
    doGenerate: (options: LanguageModelV4CallOptions) => run((model) => model.doGenerate(options)),
    doStream: (options: LanguageModelV4CallOptions) => run((model) => model.doStream(options))
  };
}
