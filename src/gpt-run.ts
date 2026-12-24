// How OpenAI's own GPT (openai/… through Aelios) is asked. From GPT-5.4 on it goes on the Responses API,
// and every turn here has tools: with tools, chat completions answers 400 to 5.4 and 5.5 when an effort is set, and to
// 5.6 and later always (checked 2026-12-24 with 5.4 to 6.3). GPT-5.1 and 5.2 take both there, and stay. Two settings:
//   pro   GPT_PRO, reasoning.mode "pro": the model works on the answer several times over before giving it. The price per
//         token stays and the tokens are several times as many; the words come all at once at the end. Responses only.
//   flex  GPT_FLEX, service_tier "flex": half price, slower, and at times OpenAI has no room for it (429 flex_unavailable, not
//         billed). That turn then goes out at the standard price, so that a message is not left without a reply.
// Pro is for GPT-5.6 up to 6.2 and flex for GPT-5 up to 6.1; the newer ones take neither (OpenAI's pages, 2026-12-24).
// A model that turns down one of them, or the thinking summary, gets the same request without it and is not asked for
// it again for an hour. Voice calls use neither: they wait for the first words (model-service.ts). The turns the
// resident starts itself (check-ins, heartbeats, letters) do not go in pro mode (via-aelios.ts): nobody asked, and most
// of them end in saying nothing.

import type { LanguageModelV4Prompt } from "@ai-sdk/provider";
import type { LanguageModelMiddleware } from "ai";
import { fallbackReasoningEffort, isReasoningEffortError, reasoningEffortFor, type Effort } from "./thinking";

export type GptRun = { pro: boolean; flex: boolean };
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

/** openai/gpt-5.6-sol → 506 and "sol"; null for anything else, GPT's chat, image and audio models among them. */
function gptOf(name: string): { version: number; variant: string } | null {
  const match = name.toLowerCase().match(/^openai\/gpt-(\d+)(?:\.(\d+))?(?:-(.+))?$/);
  if (!match) return null;
  const variant = match[3] ?? "";
  if (/(?:^|-)(?:chat|image|audio|realtime|search|transcribe|tts)(?:-|$)/.test(variant)) return null;
  return { version: Number(match[1]) * 100 + Number(match[2] ?? 0), variant };
}

export function gptOnResponses(name: string): boolean {
  return (gptOf(name)?.version ?? 0) >= 504;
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

type Ask = "mode" | "summary" | "flex";
/** What a model is not asked for at the moment, and until when. */
const held = new Map<string, number>();
const hold = (name: string, ask: Ask, ms: number) => held.set(`${ask} ${name}`, Date.now() + ms);
const free = (name: string, ask: Ask) => (held.get(`${ask} ${name}`) ?? 0) <= Date.now();

export function forgetHeld(): void { held.clear(); }

type Body = Record<string, unknown>;
type Reasoning = { mode?: string; effort?: string; summary?: string };

/** The Responses request in pro mode when asked, with its thinking shown and THINKING_EFFORT applied. */
function asResponses(body: Body, name: string, pro: boolean, thinking: Effort | null | undefined): Body {
  const level = thinking && reasoningEffortFor(name, thinking);
  const reasoning: Reasoning = {
    ...(pro && free(name, "mode") ? { mode: "pro" } : {}),
    ...(thinking !== undefined && free(name, "summary") ? { summary: "auto" } : {}),
    ...(level ? { effort: level } : {})
  };
  // Responses makes every parameter of a tool required unless told not to; chat completions does not.
  const tools = Array.isArray(body.tools)
    ? { tools: body.tools.map((tool: Body) => (tool?.type === "function" && tool.strict === undefined ? { ...tool, strict: false } : tool)) }
    : {};
  return { ...body, ...tools, ...(Object.keys(reasoning).length ? { reasoning } : {}) };
}

/** The request again without what was just turned down; null when the answer is about something else. */
function withoutRefused(body: Body, name: string, response: Response, detail: string): Body | null {
  const flex = body.service_tier === "flex";
  if (response.status === 429) {
    if (!flex || !/flex_unavailable|resource.unavailable/i.test(detail)) return null;
    const seconds = Number(response.headers.get("retry-after"));
    hold(name, "flex", seconds > 0 ? Math.min(seconds * 1000, REFUSED_MS) : NO_ROOM_MS);
    return { ...body, service_tier: "default" };
  }
  // The field OpenAI names, or the whole message when it names none.
  const about = /"param"\s*:\s*"([^"]+)"/.exec(detail)?.[1] ?? detail;
  if (flex && /service_tier|\bflex\b/i.test(about)) {
    hold(name, "flex", REFUSED_MS);
    return { ...body, service_tier: "default" };
  }
  const reasoning = body.reasoning as Reasoning | undefined;
  if (!reasoning) return null;
  if (reasoning.summary && /reasoning\.summary|must be verified/i.test(about)) {
    hold(name, "summary", REFUSED_MS);
    return { ...body, reasoning: { ...reasoning, summary: undefined } };
  }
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
    if (run.flex) body = { ...body, service_tier: free(name, "flex") ? "flex" : "default" };
    const send = () => inner(input, { ...init, body: JSON.stringify(body) });
    let response = await send();
    while (response.status === 400 || response.status === 429) {
      const less = withoutRefused(body, name, response, await response.clone().text().catch(() => ""));
      if (!less) break;
      console.log("gpt run: asked again without what was turned down", { model: name, status: response.status, tier: less.service_tier, reasoning: less.reasoning });
      body = less;
      void response.body?.cancel().catch(() => {});
      response = await send();
    }
    const ran = [(body.reasoning as Reasoning | undefined)?.mode === "pro" ? "pro" : "", body.service_tier === "flex" ? "flex" : ""].filter(Boolean).join(" ");
    if (!response.ok || !ran) return response;
    const headers = new Headers(response.headers);
    headers.set(GPT_RUN_HEADER, ran);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };
}
