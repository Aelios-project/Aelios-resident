// How Claude thinks, on the routes that speak Anthropic's Messages API (through Aelios, or a provider of your
// own in the anthropic format). Set in the request body just before it goes out, from the model name in it:
//   display  On models with adaptive thinking, request the reasoning summary shown under 「想了一下」.
//            Opus 4.6 through 4.8 and Sonnet 4.6 need adaptive thinking enabled explicitly. Claude 5 and later
//            can think by default with the summary hidden. The display setting does not change thinking cost.
//   effort   THINKING_EFFORT as output_config.effort on Claude and reasoning_effort on GPT and Gemini chat.
//            "auto" uses the model's default effort. Changing effort on Claude rewrites the conversation's cache once.

export const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];
export type ClaudeEffort = Exclude<Effort, "none" | "minimal">;
export type ReasoningEffort = Effort;

export function claudeEffort(effort: Effort | null): ClaudeEffort | null {
  return effort === "none" || effort === "minimal" ? "low" : effort;
}

/** THINKING_EFFORT as a level, or null for "auto" (the model's own default). */
export function effortOf(setting: string | undefined): Effort | null {
  const value = setting?.trim().toLowerCase();
  return EFFORTS.find((effort) => effort === value) ?? null;
}

type Claude = { family: string; version: number };

/** claude-opus-5-5, anthropic/claude-sonnet-4.5, claude-haiku-4-5-20251001 → family and version; null otherwise. */
export function claudeOf(name: string): Claude | null {
  const match = name.toLowerCase().match(/claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:[.-](\d{1,2}))?(?!\d)/);
  if (!match) return null;
  return { family: match[1], version: Number(match[2]) + Number(match[3] ?? 0) / 10 };
}

function supportsAdaptiveThinking({ family, version }: Claude): boolean {
  if (family === "fable" || family === "mythos") return true;
  if (family === "opus" || family === "sonnet") return version >= 4.6;
  return version >= 5;
}

/** Whether this Claude model can be asked for an adaptive thinking summary. */
export function thinksUnasked(name: string): boolean {
  const claude = claudeOf(name);
  return claude ? supportsAdaptiveThinking(claude) : false;
}

function takesEffort({ family, version }: Claude): boolean {
  if (family === "fable" || family === "mythos") return true;
  if (family === "opus") return version >= 4.5;
  if (family === "sonnet") return version >= 4.6;
  return version >= 5;
}

/** The Messages request with Claude's thinking shown and THINKING_EFFORT applied, where the model takes them. */
export function withThinking(body: Record<string, unknown>, effort: Effort | null): Record<string, unknown> {
  const claude = typeof body.model === "string" ? claudeOf(body.model) : null;
  if (!claude) return body;
  const out = { ...body };
  const thinking = (out.thinking ?? undefined) as Record<string, unknown> | undefined;
  if (supportsAdaptiveThinking(claude) && (!thinking || (thinking.type === "adaptive" && thinking.display === undefined))) {
    out.thinking = { type: "adaptive", ...thinking, display: "summarized" };
  }
  const levels = claudeEfforts(claude);
  const asked = claudeEffort(effort);
  // One chosen on another model: the nearest this one takes, as the page shows it.
  const level = asked && levels.findLast(one => EFFORTS.indexOf(one) <= EFFORTS.indexOf(asked));
  if (level) out.output_config = { ...(out.output_config as object | undefined), effort: level };
  return out;
}

function claudeEfforts(claude: Claude): readonly Effort[] {
  if (!takesEffort(claude)) return [];
  if (claude.version >= 4.7) return MAX_EFFORTS;
  return claude.version >= 4.6 ? [...STANDARD_EFFORTS, "max"] : STANDARD_EFFORTS;
}

function modelSlug(name: string): string {
  return name.slice(name.lastIndexOf("/") + 1).replace(/:.*$/, "").toLowerCase();
}

const STANDARD_EFFORTS = ["low", "medium", "high"] as const;
const MINIMAL_EFFORTS = ["minimal", ...STANDARD_EFFORTS] as const;
const XHIGH_EFFORTS = [...STANDARD_EFFORTS, "xhigh"] as const;
const MAX_EFFORTS = [...XHIGH_EFFORTS, "max"] as const;
const GPT_5_1_EFFORTS = ["none", ...STANDARD_EFFORTS] as const;
const GPT_5_2_EFFORTS = ["none", ...XHIGH_EFFORTS] as const;
const GPT_6_1_EFFORTS = ["none", ...MAX_EFFORTS] as const;
const GEMINI_2_5_FLASH_EFFORTS = ["none", ...MINIMAL_EFFORTS] as const;
const LOW_HIGH_EFFORTS = ["low", "high"] as const;

function gptEfforts(slug: string): readonly ReasoningEffort[] | undefined {
  if (/^o\d+(?:-|$)/.test(slug)) return STANDARD_EFFORTS;
  const match = slug.match(/^gpt-(\d+)(?:\.(\d+))?(?:-(.+))?$/);
  if (!match) return;
  const [, version, minor, variant = ""] = match;
  const major = Number(version);
  if (major < 5 || (minor === undefined && variant.startsWith("chat")) ||
    /(?:^|-)(?:image|audio|realtime|transcribe|tts)(?:-|$)/.test(variant)) return;
  if (major >= 6) return Number(minor ?? 0) >= 2 ? MAX_EFFORTS : GPT_6_1_EFFORTS;
  if (minor === undefined) return MINIMAL_EFFORTS;
  if (Number(minor) >= 6) return GPT_6_1_EFFORTS;
  return Number(minor) >= 2 ? GPT_5_2_EFFORTS : GPT_5_1_EFFORTS;
}

function geminiEfforts(slug: string): readonly ReasoningEffort[] | undefined {
  const match = slug.match(/^gemini-(\d+)(?:\.(\d+))?(?:-(.+))?$/);
  if (!match) return;
  const [, version, minor, variant = ""] = match;
  const major = Number(version);
  if (major < 2 || (major === 2 && Number(minor ?? 0) < 5) ||
    /(?:^|-)(?:image|tts|transcribe|live|embedding|omni|decision)(?:-|$)/.test(variant)) return;
  if (major >= 4) return /^(?:neon|hydrogen)(?:-|$)/.test(variant) ? XHIGH_EFFORTS : STANDARD_EFFORTS;
  const flash = /(?:^|-)flash(?:-|$)/.test(variant);
  if (major === 2) return flash ? GEMINI_2_5_FLASH_EFFORTS : STANDARD_EFFORTS;
  if (minor === undefined && /^pro(?:-|$)/.test(variant)) return LOW_HIGH_EFFORTS;
  return flash && minor !== "8" ? MINIMAL_EFFORTS : STANDARD_EFFORTS;
}

/** The levels THINKING_EFFORT can ask of a model, by its name in the picker. Empty: it has no such setting, or its name says the level. */
export function effortLevels(model: string): readonly Effort[] {
  const plug = /^(kiro|codex|agy|claude-code)\//.exec(model)?.[1];
  if (plug === "kiro" || plug === "codex") return [];
  if (plug === "agy" && /-(?:none|minimal|low|medium|high|xhigh|max|ultra)$/i.test(model)) return [];
  const claude = claudeOf(model);
  if (claude) return claudeEfforts(claude);
  if (plug === "claude-code") return MAX_EFFORTS;
  const slug = modelSlug(model);
  return gptEfforts(slug) ?? geminiEfforts(slug) ?? (plug === "agy" ? STANDARD_EFFORTS : []);
}

/** Fit the requested level to the chat model's range, including models behind a relay prefix. */
export function reasoningEffortFor(model: string, effort: Effort): ReasoningEffort | null {
  const slug = modelSlug(model);
  const levels = gptEfforts(slug) ?? geminiEfforts(slug);
  if (!levels) return null;
  // Keep a request for minimal thinking enabled even if the model also supports none.
  const requested = effort === "minimal" && !levels.includes(effort) ? "low" : effort;
  const rank = EFFORTS.indexOf(requested);
  return levels.findLast(level => EFFORTS.indexOf(level) <= rank) ?? levels[0];
}

export function withReasoningEffort(body: Record<string, unknown>, effort: Effort | null): Record<string, unknown> {
  if (!effort || body.reasoning_effort !== undefined || typeof body.model !== "string") return body;
  const level = reasoningEffortFor(body.model, effort);
  return level ? { ...body, reasoning_effort: level } : body;
}

export function isReasoningEffortError(detail: string): boolean {
  return /\breasoning[._ ]effort\b|\bthinking_level\b/i.test(detail);
}

export function fallbackReasoningEffort(body: Record<string, unknown>): Record<string, unknown> | null {
  const { reasoning_effort: effort, ...rest } = body;
  switch (effort) {
    case "max": return { ...body, reasoning_effort: "xhigh" };
    case "xhigh": return { ...body, reasoning_effort: "high" };
    case "none":
    case "minimal": return { ...body, reasoning_effort: "low" };
    case "low":
    case "medium":
    case "high": return rest;
    default: return null;
  }
}
