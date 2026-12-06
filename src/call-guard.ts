import { withoutStickerMarks } from "./sticker-marks";

const TEXT_LIMIT = 500;
const TURN_LIMIT = 20;
const FRESH_MS = 90_000;
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MEDIA_KEY = /^[0-9a-f]{32}$/;

export function normalizeCallText(text: string): string {
  return withoutStickerMarks(text).normalize("NFKC").toLowerCase()
    .replace(/<\/?pic-summary\b[^>]*>[\s\S]*?(?:<\/pic-summary>|$)/gi, "")
    .replace(/\[voice(?:\s[^\]]*)?\]|\[[a-z][a-z ,'-]*\]|<[a-z][^<>]*>|<#[\d.]+#>|\((?:laughs|chuckle|sighs|breath|sniffs|emm)\)/gi, "")
    .replace(/[^\p{L}\p{N}]/gu, "").slice(0, TEXT_LIMIT);
}

export function transcriptEchoSimilarity(heard: string, reply: string): number {
  const said = normalizeCallText(heard);
  const spoken = normalizeCallText(reply);
  if (!said || !spoken) return 0;
  if (said === spoken) return 1;
  if (said.length < 2 || spoken.length < 2) return 0;
  if (said.length >= 6 && spoken.includes(said)) return 1;
  const bigrams = new Map<string, number>();
  for (let i = 1; i < said.length; i++) {
    const gram = said.slice(i - 1, i + 1);
    bigrams.set(gram, (bigrams.get(gram) ?? 0) + 1);
  }
  let shared = 0;
  for (let i = 1; i < spoken.length; i++) {
    const gram = spoken.slice(i - 1, i + 1);
    const count = bigrams.get(gram) ?? 0;
    if (count > 0) { shared++; bigrams.set(gram, count - 1); }
  }
  // Keep LCS coverage for a partly heard reply, with bigram support to reject isolated matching characters.
  const dice = 2 * shared / (said.length + spoken.length - 2);
  if (said.length < 6) return dice;
  const lcs = new Uint16Array(spoken.length + 1);
  for (const letter of said.split("")) {
    let diagonal = 0;
    for (let j = 1; j <= spoken.length; j++) {
      const before = lcs[j];
      lcs[j] = letter === spoken[j - 1] ? diagonal + 1 : Math.max(before, lcs[j - 1]);
      diagonal = before;
    }
  }
  return Math.max(dice, Math.min(lcs[spoken.length] / said.length, shared / (said.length - 1)));
}

export function isEchoTranscript(heard: string, recentReplies: readonly string[], threshold = 0.6): { echo: boolean; similarity: number } {
  const similarity = recentReplies.reduce((best, reply) => Math.max(best, transcriptEchoSimilarity(heard, reply)), 0);
  return { echo: similarity >= threshold, similarity };
}

export type CallInputTiming = {
  callId: string;
  turnId: string;
  vadEndAt: number;
  lastSpeechAt?: number;
  sttDoneAt?: number;
  overlapped?: boolean;
  immediate?: boolean;
};
export type CallStt = "realtime" | "batch";
export type SttProvider = "scribe_v2_realtime" | "scribe_v2" | "whisper-large-v3-turbo" | "unavailable";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

export function isCallId(value: unknown): string | undefined {
  return typeof value === "string" && ID.test(value) ? value : undefined;
}

function time(value: unknown, now: number): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && Math.abs(now - value) < 10 * 60_000 ? value : undefined;
}

export function callInputTiming(value: unknown, now = Date.now()): CallInputTiming | undefined {
  const data = record(value);
  const callId = isCallId(data.callId);
  const turnId = isCallId(data.turnId);
  const vadEndAt = time(data.vadEndAt, now);
  if (!callId || !turnId || vadEndAt === undefined) return;
  const lastSpeechAt = time(data.lastSpeechAt, now);
  const sttDoneAt = time(data.sttDoneAt, now);
  return { callId, turnId, vadEndAt, lastSpeechAt, sttDoneAt, overlapped: data.overlapped === true,
    ...(data.immediate === true ? { immediate: true } : {}) };
}

export function callActivity(value: unknown): { callId: string; speaking: boolean } | null {
  const data = record(value);
  const callId = isCallId(data.callId);
  return callId && typeof data.speaking === "boolean" ? { callId, speaking: data.speaking } : null;
}

export function callPlayback(value: unknown, now = Date.now()) {
  const data = record(value);
  const callId = isCallId(data.callId);
  const turnId = isCallId(data.turnId);
  const playStartAt = time(data.playStartAt, now);
  const key = typeof data.key === "string" && MEDIA_KEY.test(data.key) ? data.key : undefined;
  return callId && playStartAt !== undefined && key ? { callId, turnId, playStartAt, key } : null;
}

type Timing = Omit<CallInputTiming, "sttDoneAt"> & {
  sttMode: CallStt;
  sttProvider: SttProvider;
  sttDoneAt: number;
  llmFirstTokenAt?: number;
  ttsFirstAudioAt?: number;
  playStartAt?: number;
  merged?: number;
  superseded?: boolean;
};

/** Keep a small set of in-flight turns for the browser's playback confirmation. */
export class CallTimingTracker {
  readonly #turns = new Map<string, Timing>();

  start(timing: Timing): void {
    if (this.#turns.size >= TURN_LIMIT) this.#turns.delete(this.#turns.keys().next().value!);
    this.#turns.set(timing.turnId, timing);
    this.log(timing, "stt");
  }

  annotateTurn(turnId: string, meta: { merged: number; superseded: boolean }, dropTurnIds: readonly string[] = []): void {
    const turn = this.#turns.get(turnId);
    if (turn) Object.assign(turn, meta);
    for (const id of dropTurnIds) if (id !== turnId) this.drop(id);
  }

  drop(turnId: string): void { this.#turns.delete(turnId); }

  markLlmFirstToken(turnId: string, at = Date.now()): void {
    const turn = this.#turns.get(turnId);
    if (turn) turn.llmFirstTokenAt ??= at;
  }

  markTtsFirstAudio(turnId: string, at = Date.now()): void {
    const turn = this.#turns.get(turnId);
    if (!turn || turn.ttsFirstAudioAt !== undefined) return;
    turn.ttsFirstAudioAt = at;
    this.log(turn, "tts");
  }

  markPlayStart(callId: string, turnId: string, at: number): void {
    const turn = this.#turns.get(turnId);
    if (!turn || turn.callId !== callId || turn.playStartAt !== undefined || turn.ttsFirstAudioAt === undefined) return;
    turn.playStartAt = at;
    this.log(turn, "playback");
    this.#turns.delete(turnId);
  }

  private log(turn: Timing, stage: string): void {
    const { vadEndAt, lastSpeechAt, sttDoneAt, llmFirstTokenAt, ttsFirstAudioAt, playStartAt } = turn;
    const ms = (start?: number, end?: number) => start === undefined || end === undefined || end < start ? null : end - start;
    console.log("call-timing:", JSON.stringify({ ...turn, stage, merged: turn.merged ?? 1, superseded: turn.superseded ?? false,
      llmFirstTokenAt: llmFirstTokenAt ?? null, ttsFirstAudioAt: ttsFirstAudioAt ?? null, playStartAt: playStartAt ?? null,
      silenceToVadMs: ms(lastSpeechAt, vadEndAt), silenceToSttMs: ms(lastSpeechAt, sttDoneAt), vadToSttMs: ms(vadEndAt, sttDoneAt), sttToLlmMs: ms(sttDoneAt, llmFirstTokenAt),
      llmToTtsMs: ms(llmFirstTokenAt, ttsFirstAudioAt), ttsToPlayMs: ms(ttsFirstAudioAt, playStartAt), totalMs: ms(vadEndAt, playStartAt) }));
  }
}

/** Compare a call transcript only with speech known to have started playing on that call. */
export class CallEchoGuard {
  readonly #clips = new Map<string, string>();
  readonly #calls = new Map<string, { key: string; at: number; text: string }[]>();

  speech(key: string, text: string): void {
    if (this.#clips.size >= 64) this.#clips.delete(this.#clips.keys().next().value!);
    this.#clips.set(key, text);
  }

  played(callId: string, key: string, at = Date.now()): void {
    const text = this.#clips.get(key);
    if (!text) return;
    const recent = this.#calls.get(callId) ?? [];
    if (recent.some((clip) => clip.key === key)) return;
    if (!this.#calls.has(callId) && this.#calls.size >= 8) this.#calls.delete(this.#calls.keys().next().value!);
    this.#calls.set(callId, [...recent.filter((clip) => at - clip.at < FRESH_MS).slice(-11), { key, at, text }]);
  }

  check(callId: string, text: string, now = Date.now()) {
    const clips = (this.#calls.get(callId) ?? []).filter((clip) => now - clip.at < FRESH_MS).map((clip) => clip.text);
    return isEchoTranscript(text, [...clips, clips.join(" ")]);
  }
}
