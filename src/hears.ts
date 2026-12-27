// A voice message as it was said, for a model that hears: the words alone leave out the tone. What a voice message says
// is still written down first (voice.ts), and that is what stays in the chat, in long-term memory and for every other
// model; the recording only goes along in the turn that answers it, as a picture does.

import type { ModelMessage } from "ai";

/** The families that take sound in a chat request. A route of one that does not is found out (dropRefusedSound). */
const HEARS = /(?:^|\/)gemini-(?!.*(?:-|\b)(?:image|tts|live|embedding)(?:-|$))|(?:^|[/-])(?:omni|voxtral|gpt-audio)(?:-|$)|gpt-4o(?:-mini)?-audio/i;
/** These run a model their own way, and take no sound from here. */
const OWN_WAY = /^(?:chatgpt|codex|kiro|agy|claude-code|@cf)\//i;
/** What the chat API has a name for (input_audio), as the AI SDK knows them. The web page records WAV. */
const SOUNDS: Record<string, string> = { "audio/wav": "audio/wav", "audio/x-wav": "audio/wav", "audio/mpeg": "audio/mpeg", "audio/mp3": "audio/mpeg" };
/** About four minutes of what the web page records. */
const MAX_BYTES = 8 * 1024 * 1024;
const REFUSED_MS = 3600_000;

/** Models whose route turned sound down, and until when they get the words alone. */
const refused = new Map<string, number>();

/** Whether a voice message goes to this model as it was said. */
export function hearsSound(name: string): boolean {
  return HEARS.test(name) && !OWN_WAY.test(name) && (refused.get(name) ?? 0) < Date.now();
}

/** The request with the recording after the words of the latest message. The messages kept are not changed. */
export function withSound(messages: ModelMessage[], sound: { type: string; bytes: Uint8Array } | null): ModelMessage[] {
  const at = messages.findLastIndex((message) => message.role === "user");
  const last = messages[at];
  const mediaType = SOUNDS[sound?.type.split(";", 1)[0].trim().toLowerCase() ?? ""];
  if (!sound || last?.role !== "user" || !mediaType || sound.bytes.length > MAX_BYTES) return messages;
  // Nothing written is added: the words of the message are what Aelios looks up and records.
  const words = typeof last.content === "string" ? [{ type: "text" as const, text: last.content }] : last.content;
  return messages.with(at, { ...last, content: [...words, { type: "file", mediaType, data: sound.bytes }] });
}

/** `inner`, with the words alone where the route turns the request down with sound in it, and from then on. */
export function dropRefusedSound(inner: typeof fetch): typeof fetch {
  return async (input, init) => {
    if (typeof init?.body !== "string" || !init.body.includes('"input_audio"')) return inner(input, init);
    const body = JSON.parse(init.body) as { model?: unknown; messages?: { content?: unknown }[] };
    const model = String(body.model);
    for (const message of body.messages ?? []) {
      if (Array.isArray(message.content)) message.content = message.content.filter((part: { type?: unknown } | null) => part?.type !== "input_audio");
    }
    const words = { ...init, body: JSON.stringify(body) };
    // Found out in an earlier step of this turn.
    if ((refused.get(model) ?? 0) > Date.now()) return inner(input, words);
    const response = await inner(input, init);
    if (![400, 404, 415, 422].includes(response.status)) return response;
    await response.body?.cancel().catch(() => {});
    const again = await inner(input, words);
    // Refused without it as well: the sound was not what was wrong.
    if (again.ok) refused.set(model, Date.now() + REFUSED_MS);
    return again;
  };
}
