import type { SessionMessage } from "@cloudflare/think";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { aeliosConfig, findMoment, keepMoment } from "../aelios";
import { CallEchoGuard, CallTimingTracker, callActivity, callPlayback, isCallId, type CallInputTiming, type CallStt, type SttProvider } from "../call-guard";
import { KeptVoices, MEMORY_UNSURE, type KeptBucket } from "../kept-voices";
import { MEDIA_MAX_BYTES, type KeptVoice, type MediaFile, type MediaStore } from "../media-store";
import { stamp } from "../prompts";
import { withoutStickerMarks } from "../sticker-marks";
import { chatAction, chatIdOf, sendVoice, type TelegramConfig, type VoiceOut } from "../telegram";
import {
  SPEAK_MAX_CHARS, audioTypeOf, clock, dialectOf, guideKindOf, hearing, hearsBy, joinMp3, keyFromGateway, mp3Seconds,
  needsText, providerOf, realtimeSttToken, replyOf, speakable, speaker, speakingGap, streamSpeaker, unmarked, wavSeconds,
  type Speak, type Spoken
} from "../voice";
import { voiceWritingGuide } from "../voice-guide";
import { CallEventHub, type CallStreamEvent } from "../web/call-events";
import type { LiveAudioStream } from "../web/live-audio";
import { ReplyVoice, type VoicePlayback } from "../web/reply-voice";
import { userOf, type WecomApi } from "../wecom";

type VoiceHost = {
  cfg(): Env;
  residentId: string;
  timeZone(): string;
  name(): string;
  keptBucket?: KeptBucket;
  storage: Pick<DurableObjectStorage, "get" | "put" | "delete">;
  media(): MediaStore;
  telegramConfig(): TelegramConfig;
  wecomApi(): Pick<WecomApi, "knownAbilities" | "abilities" | "convert" | "sendFile">;
  herThread(): Promise<string | null>;
  message(id: string): Promise<SessionMessage | null>;
  textOf(message: SessionMessage): string;
  userVoiceText(message: SessionMessage): string;
  translate(text: string): Promise<string>;
  onCallAudioExposed?(turnId: string): void;
  onCallSpeaking?(callId: string, speaking: boolean): void;
  webChanged(): void;
  waitUntil(work: Promise<unknown>): void;
};

type IncomingVoice = {
  line: string;
  key: string;
  seconds: number | null;
  transcript: string;
  sttMode: CallStt;
  sttProvider: SttProvider;
};

type CallReply = { callId: string; callTurnId: string };
type FinishingVoice = { speech: ReplyVoice; requestId?: string; call?: CallReply };

function hasSendVoiceTool(message: SessionMessage): boolean {
  return (message.parts ?? []).some(part => part.type === "tool-send_voice"
    || (part.type === "dynamic-tool" && part.toolName === "send_voice"));
}

/** Voice delivery, playback and collection for a single resident. */
export class VoiceService {
  #heardVoice = false;
  #spoke: { id: string; threadId: string } | null = null;
  #callTurnId: string | undefined;
  #turnVoice: ({ key: string; text: string } | null)[] = [];
  #translating = new Map<string, Promise<string>>();
  #lastReply = new Map<string, { id: string; at: number }>();
  #finishingVoices = new Map<string, FinishingVoice>();
  #finishingByRequest = new Map<string, string>();
  readonly #callEvents = new CallEventHub();
  readonly #liveStreams = new Map<string, LiveAudioStream>();
  readonly #liveStreamTurns = new Map<string, string>();
  readonly #spokenClipTurns = new Map<string, string>();
  readonly #echo = new CallEchoGuard();
  readonly callTiming = new CallTimingTracker();

  constructor(private readonly host: VoiceHost) {}

  startTurn(callTurnId?: string): void {
    this.#spoke = null;
    this.#callTurnId = callTurnId;
    this.clearTurnVoice();
  }

  noteHeardVoice(heard: boolean): void {
    this.#heardVoice = heard;
  }

  spokeInstead(): { id: string; threadId: string } | null {
    return this.#spoke;
  }

  consumeTurnVoice(): { key: string; text: string }[] {
    const voices = this.#turnVoice.filter((voice): voice is { key: string; text: string } => voice !== null);
    this.clearTurnVoice();
    return voices;
  }

  clearTurnVoice(release = false): void {
    if (release) for (const voice of this.#turnVoice) if (voice) this.host.media().remove(voice.key);
    this.#turnVoice = [];
  }

  rememberMessengerReply(threadId: string, id: string): void {
    this.#lastReply.set(threadId, { id, at: Date.now() });
  }

  setFinishingVoice(messageId: string, speech: ReplyVoice, requestId?: string, call?: CallReply): void {
    this.dropWebVoice(messageId);
    this.#finishingVoices.set(messageId, { speech, requestId, call });
    if (requestId && call) this.#finishingByRequest.set(requestId, messageId);
  }

  getFinishingVoice(messageId: string): ReplyVoice | undefined {
    return this.#finishingVoices.get(messageId)?.speech;
  }

  stopFinishingVoice(requestId: string): boolean {
    const id = this.#finishingByRequest.get(requestId);
    const voice = id && this.#finishingVoices.get(id);
    if (!id || !voice || !voice.call) return false;
    this.dropWebVoice(id);
    this.emitCallEvent({ type: "turn_end", callId: voice.call.callId, turnId: voice.call.callTurnId, messageId: id, hasVoice: false, reason: "stopped" });
    return true;
  }

  isFinishingVoice(messageId: string, speech: ReplyVoice): boolean {
    return this.getFinishingVoice(messageId) === speech;
  }

  webSpeech(heardVoice: boolean, call: boolean, turnId?: string, callId?: string): ReplyVoice | undefined {
    const speak = this.webSpeaker(heardVoice, call);
    return speak ? this.replySpeech(speak, turnId, call, callId) : undefined;
  }

  webCallEvents(callId: string): ReadableStream<Uint8Array> | null {
    return isCallId(callId) ? this.#callEvents.subscribe(callId) : null;
  }

  emitCallEvent(event: CallStreamEvent): void { this.#callEvents.emit(event); }

  webMediaStream(key: string): ReadableStream<Uint8Array> | null {
    const stream = this.#liveStreams.get(key);
    if (!stream) return null;
    const turnId = this.#liveStreamTurns.get(key);
    if (turnId) this.host.onCallAudioExposed?.(turnId);
    return stream.open();
  }

  webRealtimeSttToken() { return realtimeSttToken(this.host.cfg()); }

  webCallTiming(value: unknown): { ok: true } | { error: string } {
    const activity = callActivity(value);
    if (activity) {
      this.host.onCallSpeaking?.(activity.callId, activity.speaking);
      return { ok: true };
    }
    const played = callPlayback(value);
    if (!played) return { error: "缺少通话播放时间或语音编号" };
    this.#echo.played(played.callId, played.key);
    if (played.turnId) {
      this.host.onCallAudioExposed?.(played.turnId);
      this.callTiming.markPlayStart(played.callId, played.turnId, played.playStartAt);
    }
    return { ok: true };
  }

  admitCall(timing: CallInputTiming, heard: IncomingVoice): boolean {
    const bargeIn = this.host.cfg().CALL_BARGE_IN?.trim().toLowerCase() === "on";
    if (bargeIn && timing.overlapped) {
      const result = this.#echo.check(timing.callId, heard.transcript);
      if (result.echo) {
        this.host.media().remove(heard.key);
        console.log("call: dropped echo transcript", { turnId: timing.turnId, similarity: result.similarity });
        return false;
      }
    }
    const sttDoneAt = heard.sttMode === "realtime" && timing.sttDoneAt !== undefined && timing.sttDoneAt >= timing.vadEndAt
      ? timing.sttDoneAt : Date.now();
    this.callTiming.start({ ...timing, sttDoneAt, sttMode: heard.sttMode, sttProvider: heard.sttProvider });
    return true;
  }

  speakOpening(id: string, opening: string): void {
    const speak = speaker(this.host.cfg());
    if (!speak || !speakable(opening)) return;
    const speech = this.replySpeech(speak, undefined, true);
    this.setFinishingVoice(id, speech);
    this.host.waitUntil(this.finishWebVoice(id, opening, speech));
  }

  private replySpeech(speak: Speak, turnId?: string, call = false, callId?: string): ReplyVoice {
    return new ReplyVoice({
      speak,
      call,
      speakStream: call ? streamSpeaker(this.host.cfg()) ?? undefined : undefined,
      liveAudio: {
        register: (key, stream) => {
          this.#liveStreams.set(key, stream);
          if (turnId) this.#liveStreamTurns.set(key, turnId);
        },
        release: (key) => {
          this.#liveStreams.delete(key);
          this.#liveStreamTurns.delete(key);
        }
      },
      maxBytes: MEDIA_MAX_BYTES,
      keep: (spoken, key) => this.keepSpoken(spoken, key),
      firstAudio: turnId ? () => this.callTiming.markTtsFirstAudio(turnId) : undefined,
      clipReady: (key, text, index, live) => {
        this.#echo.speech(key, text);
        if (!turnId) return;
        if (this.#spokenClipTurns.size >= 64) this.#spokenClipTurns.delete(this.#spokenClipTurns.keys().next().value!);
        this.#spokenClipTurns.set(key, turnId);
        if (callId) this.emitCallEvent({ type: "clip", callId, turnId, key, index, live });
      },
      release: (key) => {
        this.#spokenClipTurns.delete(key);
        this.host.media().remove(key);
      },
      changed: () => this.host.webChanged(),
      waitUntil: (work) => this.host.waitUntil(work)
    });
  }

  clearKeptCopies(): Promise<void> { return this.keptVoices().clear(); }
  forgetProblem(): string | null { return this.keptVoices().forgetProblem(); }
  forgetAll(): Promise<void> { return this.keptVoices().forgetAll(); }

  /** How this reply goes out as a voice message, or null to post it as text (VOICE_REPLY, voice.ts). */
  voiceReply(threadId: string): VoiceOut | null {
    const mode = replyOf(this.host.cfg());
    if (mode === "tool" || (mode === "mirror" && !this.#heardVoice)) return null;
    const chat = chatIdOf(threadId);
    if ((!chat && !userOf(threadId)) || !speaker(this.host.cfg())) return null;
    // A relay that is known not to make AMR: text, without paying for a voice that cannot be sent.
    if (!chat && this.host.wecomApi().knownAbilities()?.amr === false) return null;
    return {
      recording: async () => {
        if (chat) await chatAction(this.host.telegramConfig(), chat, "record_voice");
      },
      send: async (text) => {
        const asText = unmarked(text, dialectOf(this.host.cfg()));
        const sent = await this.speakTo(threadId, text);
        // The reply this voice says was saved a moment ago (onChatResponse): the web page shows it with that.
        const reply = this.#lastReply.get(threadId);
        this.#lastReply.delete(threadId);
        if ("error" in sent) return { posted: null, text: asText };
        if (sent.key && reply && Date.now() - reply.at < 10 * 60_000) this.host.media().appendSpoken(reply.id, sent.key);
        return { posted: { id: sent.id ?? "", threadId }, text: needsText(text) ? asText : "" };
      }
    };
  }

  /** A voice message to a chat: as it is to Telegram; to WeCom made AMR by the relay first. Returns its message id. */
  private async sendVoiceTo(threadId: string, voice: Spoken): Promise<string> {
    const chat = chatIdOf(threadId);
    if (chat) return `${chat}:${await sendVoice(this.host.telegramConfig(), chat, voice)}`;
    const user = userOf(threadId);
    if (!user) throw new Error("this chat takes no voice messages");
    if (voice.seconds > 60) throw new Error(`too long for a WeCom voice message (${Math.round(voice.seconds)} seconds; at most 60)`);
    const api = this.host.wecomApi();
    if ((await api.abilities())?.amr === false) throw new Error("the WeCom relay was installed without --media, so it cannot make voice messages");
    const amr = await api.convert("amr", voice.audio);
    return api.sendFile(user, "voice", { bytes: amr, type: "audio/amr", name: "voice.amr" });
  }

  /**
   * Say a reply in the voice set up on the settings page and send it to her chat, if there is one. The web page shows
   * every voice message too: a copy is kept (MediaStore), and its key comes back for the caller to put with the reply.
   * Why it was not sent comes back instead, and is kept for /status.
   */
  async speakTo(
    threadId: string | null,
    text: string,
    style?: string,
    onFirstAudio?: () => void
  ): Promise<{ id: string | null; key: string | null; text: string } | { error: string }> {
    const speak = speaker(this.host.cfg());
    const said = speakable(text);
    if (!speak) return { error: "voice messages are not set up" };
    if (!said) return { error: "nothing to say aloud" };
    if (said.length > SPEAK_MAX_CHARS) return { error: `too long for a voice message (${said.length} characters; at most ${SPEAK_MAX_CHARS})` };
    try {
      const voice = await speak(said, { style, onFirstAudio });
      const id = threadId ? await this.sendVoiceTo(threadId, voice) : null;
      await this.host.storage.delete("voice_error");
      const key = this.keepSpoken(voice);
      const words = unmarked(said, dialectOf(this.host.cfg()));
      if (key) {
        this.#echo.speech(key, said);
        this.host.media().putVoiceText(key, words);
      }
      return { id, key, text: words };
    } catch (error) {
      const reason = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      console.error("voice: no voice message sent", { error: reason });
      await this.host.storage.put("voice_error", { at: Date.now(), reason });
      return { error: reason };
    }
  }

  /** send_voice, while a voice is set up and not every reply is a voice message already. */
  tools(): ToolSet {
    const cfg = this.host.cfg();
    if (!speaker(cfg) || replyOf(cfg) === "always") return {};
    const dialect = dialectOf(cfg);
    const said = z.string().describe("What to say, written the way you would say it.");
    // Only models that take a description of the delivery are offered one.
    const inputSchema = dialect.style
      ? z.object({ text: said, style: z.string().optional().describe("How to say it, in a few words, like: sleepy and soft.") })
      : z.object({ text: said });
    const description =
      "Send them a voice message in your voice, to the chat they last wrote from (Telegram or WeCom), and to the web " +
      "page. The voice message carries the spoken words, so write only what else needs to be said. End your turn if that was all.";
    return {
      send_voice: tool({
        description: [description, dialect.marks, voiceWritingGuide(guideKindOf(dialect))].filter(Boolean).join("\n"),
        inputSchema: inputSchema as z.ZodType<{ text: string; style?: string }>,
        execute: async ({ text, style: how }) => {
          // To her chat when there is one; the web page shows it either way, with this reply (onChatResponse).
          const slot = this.#turnVoice.length;
          this.#turnVoice.push(null);
          const turnId = this.#callTurnId;
          const thread = await this.host.herThread();
          const sent = await this.speakTo(thread, text, how, turnId ? () => this.callTiming.markTtsFirstAudio(turnId) : undefined);
          if ("error" in sent) return `Not sent (${sent.error}). Say it in text instead.`;
          if (thread && sent.id) this.#spoke = { id: sent.id, threadId: thread };
          if (sent.key) this.#turnVoice[slot] = { key: sent.key, text: sent.text };
          return "Sent as a voice message.";
        }
      })
    };
  }

  /** /status: how voice messages are heard and sent, and why the latest one could not be sent. */
  async statusLine(): Promise<string> {
    const cfg = this.host.cfg();
    const provider = providerOf(cfg);
    const by = hearsBy(cfg);
    const hear = by === "scribe" ? "ElevenLabs Scribe（不行就 Whisper）" : by === "whisper" ? "Cloudflare 的 Whisper" : "听不了（没有 AI 绑定）";
    const gap = speakingGap(cfg);
    const modes = { mirror: "你发语音它就回语音", always: "每条都发语音", tool: "它想发的时候才发" };
    const gateway = keyFromGateway(cfg);
    const key = gateway ? `，key 用 AI Gateway「${gateway}」里存的` : "";
    const model = cfg.VOICE_MODEL?.trim();
    const send =
      gap === "off" ? "不发语音" : gap ? `发语音还差 ${gap}` : `用 ${provider}${model ? `（${model}）` : ""}发语音${key}，${modes[replyOf(cfg)]}`;
    const failed = await this.host.storage.get<{ at: number; reason: string }>("voice_error");
    return `语音：收到的用 ${hear} 听；${send}${failed && !gap ? `；${stamp(new Date(failed.at), this.host.timeZone())} 那条没发出去：${failed.reason}` : ""}`;
  }

  /** A voice message recorded on the web page: kept to play back, and heard into her words like one on Telegram. */
  async hearWebVoice(voice: { data?: unknown; transcript?: unknown; sttMode?: unknown }, call = false): Promise<IncomingVoice | { error: string }> {
    let bytes: Uint8Array;
    try {
      bytes = Uint8Array.from(atob(String(voice.data ?? "")), (c) => c.charCodeAt(0));
    } catch {
      return { error: "语音没传完整，再录一次" };
    }
    const type = audioTypeOf(bytes);
    if (!bytes.length || !type) return { error: "这段录音读不了，再录一次" };
    if (bytes.length > MEDIA_MAX_BYTES) return { error: "这段语音太长了" };
    const seconds = type === "audio/wav" ? wavSeconds(bytes) : type === "audio/mpeg" ? mp3Seconds(bytes) : 0;
    const saved = this.host.media().put("voice", type, bytes, seconds || null);
    if ("error" in saved) return saved;
    const mark = seconds ? `voice ${clock(seconds)}` : "voice";
    const onCall = call ? ", on a call" : "";
    const cfg = this.host.cfg();
    const cleanTranscript = (text: string) => text.trim().replace(/\s+/g, " ");
    const stored = { key: saved.key, seconds: seconds || null };
    const realtime = call && voice.sttMode === "realtime" && hearsBy(cfg) === "scribe" && typeof voice.transcript === "string"
      ? cleanTranscript(voice.transcript.slice(0, 4_000)) : "";
    if (realtime) {
      this.host.media().putVoiceText(saved.key, realtime);
      return { ...stored, line: `[${mark}${onCall}] ${realtime}`, transcript: realtime, sttMode: "realtime", sttProvider: "scribe_v2_realtime" };
    }
    let sttProvider: SttProvider = "unavailable";
    const hear = hearing(cfg, (provider) => { sttProvider = provider; });
    try {
      if (!hear) throw new Error("nothing to hear it with: the Worker has no AI binding");
      const transcript = cleanTranscript(await hear(bytes, type));
      if (transcript) this.host.media().putVoiceText(saved.key, transcript);
      return { ...stored, line: `[${mark}${onCall}] ${transcript || "…"}`, transcript, sttMode: "batch", sttProvider };
    } catch (error) {
      console.error("voice: could not hear a web voice message", { error: String(error) });
      return { ...stored, line: `[${mark}, could not be heard${onCall}]`, transcript: "", sttMode: "batch", sttProvider };
    }
  }

  // One for the isolate: keeping and letting go take turns in it.
  #keptVoices?: KeptVoices;
  /** The precious memory a kept voice is going into now, by message, so two keeps at once write it once. */
  #keepingMoments = new Map<string, Promise<string | null>>();

  private keptVoices(): KeptVoices {
    return this.#keptVoices ??= new KeptVoices(this.host.media(), this.host.keptBucket ?? null, this.host.residentId);
  }

  /** A voice recording or read-out kept for the web page. The avatar is public and goes by /avatar/ instead. */
  async webMedia(key: string, part = false): Promise<MediaFile | null> {
    const media = this.host.media();
    const kind = media.kindOf(key);
    if (kind !== "voice" && kind !== "spoken") return null;
    const turnId = this.#spokenClipTurns.get(key);
    if (turnId) this.host.onCallAudioExposed?.(turnId);
    const clips = kind === "spoken" && !part ? media.spokenParts(key) : null;
    // A kept voice may be in the R2 bucket rather than here.
    const kept = this.keptVoices();
    if (!clips) return kept.file(key);

    // Desktop and older web pages expect this key to fetch the complete message as one MP3.
    const bytes: Uint8Array[] = [];
    let seconds = 0;
    for (const clip of clips) {
      const file = await kept.file(clip.key);
      if (!file) return null;
      bytes.push(file.bytes);
      seconds += clip.seconds ?? 0;
    }
    return { type: "audio/mpeg", seconds: seconds || null, bytes: joinMp3(bytes) };
  }

  /**
   * The translation button on a voice message: its words, translated into Chinese and cached by audio key. The
   * message and voice must belong together, so a key cannot be used to translate arbitrary media.
   */
  async webTranslateVoice(id: string, key: string): Promise<{ translation: string } | { error: string }> {
    if (!/^[0-9a-f]{32}$/.test(key)) return { error: "这段语音的编号不对" };
    const media = this.host.media();
    const message = await this.host.message(id).catch(() => null);
    if (!message) return { error: "找不到这条消息了" };
    const saved = media.voiceText(key);
    let source = saved?.text ?? "";
    if (message.role === "assistant") {
      const voices = media.spokenAllFor(id);
      if (!voices.some(voice => voice.key === key)) return { error: "这段语音不在这条消息里" };
      if (!source && voices.length === 1 && !hasSendVoiceTool(message)) source = withoutStickerMarks(this.host.textOf(message)).trim();
    } else if (message.role === "user") {
      const own = message.metadata as { voice?: { key?: string } } | undefined;
      // Her audio may since have been pruned: its words still translate, only nothing is cached for it then.
      const kind = media.kindOf(key);
      if (own?.voice?.key !== key || (kind !== null && kind !== "voice")) return { error: "这段语音不在这条消息里" };
      if (!source) source = this.host.userVoiceText(message);
    } else {
      return { error: "这条消息没有语音" };
    }
    const cached = saved?.translation;
    if (cached) return { translation: cached };
    if (!source.trim()) return { error: "这段语音没有原文，翻译不了" };
    const text = source.trim().slice(0, 4000);
    const pending = this.#translating.get(key);
    const work = pending ?? this.host.translate(text).then((translation) => {
      const clean = translation.trim();
      if (!clean) throw new Error("模型没有返回译文");
      return clean;
    });
    if (!pending) this.#translating.set(key, work);
    try {
      const translation = await work;
      const latest = await this.host.message(id).catch(() => null);
      if (!latest) return { error: "找不到这条消息了" };
      if (latest.role === "user") {
        if ((latest.metadata as { voice?: { key?: string } } | undefined)?.voice?.key !== key) return { error: "这段语音已经不在了" };
        // Her audio gone (pruned, before or meanwhile): the translation is given, but no row is made for a removed key.
        if (media.kindOf(key) !== "voice") return { translation };
      } else if (latest.role !== "assistant" || media.kindOf(key) !== "spoken" || !media.spokenAllFor(id).some(voice => voice.key === key)) {
        return { error: "这段语音已经不在了" };
      }
      media.putVoiceText(key, source);
      media.setVoiceTranslation(key, translation);
      // The page's next look brings it with the message, so a refresh that replaced the lines keeps it.
      this.host.webChanged();
      return { translation };
    } catch (error) {
      const reason = (error instanceof Error ? error.message : String(error)).slice(0, 200);
      console.error("voice: could not translate", { error: reason });
      return { error: `翻译失败：${reason}` };
    } finally {
      if (this.#translating.get(key) === work) this.#translating.delete(key);
    }
  }

  /**
   * 「念给我听」: a reply read out in the voice set up on the settings page. Once said, it is kept and played again
   * without asking the voice provider twice.
   */
  async webSpeak(id: string): Promise<VoicePlayback | { error: string }> {
    const media = this.host.media();
    const had = media.spokenFor(id);
    if (had) return had;
    if (this.#finishingVoices.has(id)) return { error: "语音还在生成，等一下就能听" };
    const speak = speaker(this.host.cfg());
    if (!speak) return { error: "还没设置声音：去设置 →「语音」选一家" };
    const message = await this.host.message(id).catch(() => null);
    if (!message || message.role !== "assistant") return { error: "找不到这条消息了" };
    const said = speakable(this.host.textOf(message));
    if (!said) return { error: "这条没有能念的字" };
    if (said.length > SPEAK_MAX_CHARS) return { error: `太长了，最多念 ${SPEAK_MAX_CHARS} 字` };
    try {
      const spoken = await speak(said);
      const saved = media.put("spoken", audioTypeOf(spoken.audio) ?? "audio/mpeg", spoken.audio, spoken.seconds || null);
      if ("error" in saved) return saved;
      media.saySpoken(id, saved.key, undefined, unmarked(said, dialectOf(this.host.cfg())));
      return { key: saved.key, seconds: spoken.seconds || null };
    } catch (error) {
      const reason = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      console.error("voice: could not read a message out", { error: reason });
      return { error: `没念出来：${reason}` };
    }
  }

  // ---- 语音收藏: voice messages she keeps (kept-voices.ts) ----

  /** Reuse the old message-id record only for the audio it already belongs to. */
  private keepIdFor(id: string, key: string): string {
    return this.host.media().keptRecord(id)?.keys.includes(key) ? id : `${id}#${key}`;
  }

  /**
   * Keeps the voice of a message, hers or its reply (a call's too), or with `on` false lets it go. Kept, it is
   * never pruned, and what was said goes into Aelios as a precious memory, with the audio's key to find it by.
   * The voice is kept even when Aelios cannot be reached: `memory` says whether it went in.
   */
  async webKeepVoice(id: string, on: boolean, key?: string): Promise<{ kept: boolean; memory?: boolean } | { error: string }> {
    const kept = this.keptVoices();
    const media = this.host.media();
    let keepId = id;
    // All of it in its turn, the message read included, so the last asked is how it ends.
    const done = await kept.run(async (): Promise<KeptVoice | { kept: false } | { error: string }> => {
      if (kept.closing) return { error: "这个住户正在删，收藏不了" };
      const bare = media.kept(id);
      const voices = key || !bare ? media.spokenAllFor(id) : [];
      const selected = key ? voices.find(voice => voice.key === key) : voices[0];
      if (key && voices.length && !selected) return { error: "这段语音不在这条消息里" };
      if (selected) keepId = this.keepIdFor(id, selected.key);
      let voice: Omit<KeptVoice, "keptAt" | "memory"> | null = keepId === id ? bare : media.kept(keepId);
      if (key && voice && !voice.keys.includes(key)) return { error: "这段语音不在这条消息里" };
      if (!on) {
        const gone = await kept.unkeepNow(keepId);
        return "error" in gone ? gone : { kept: false };
      }
      if (!voice) {
        const message = await this.host.message(id).catch(() => null);
        if (!message || (message.role !== "user" && message.role !== "assistant")) return { error: "找不到这条消息了" };
        const at = (message.metadata as { at?: number } | undefined)?.at ?? null;
        if (message.role === "assistant") {
          const voices = media.spokenAllFor(id);
          const spoken = key ? voices.find(item => item.key === key) : voices[0];
          if (key && !spoken) return { error: "这段语音不在这条消息里" };
          if (!spoken && this.#finishingVoices.has(id)) return { error: "语音还在生成，等它说完再收藏" };
          if (spoken) {
            keepId = this.keepIdFor(id, spoken.key);
            const text = spoken.text?.trim()
              || (voices.length === 1 && !hasSendVoiceTool(message) ? withoutStickerMarks(this.host.textOf(message)).trim() : "");
            voice = { message: keepId, role: "assistant", at, keys: spoken.parts ?? [spoken.key], seconds: spoken.seconds, text };
          }
        } else {
          const own = message.metadata as { voice?: { key: string; seconds: number | null } } | undefined;
          const text = this.host.userVoiceText(message);
          if (own?.voice?.key && (!key || own.voice.key === key) && media.kindOf(own.voice.key) === "voice") {
            voice = { message: id, role: "user", at, keys: [own.voice.key], seconds: own.voice.seconds, text };
          }
        }
        if (!voice) return { error: "这条没有能收藏的语音" };
      }
      // Kept already, it is kept again all the same: a letting go asked before this one may have just ended.
      if (!(await kept.keepNow(voice))) return { error: "这段语音已经被清掉了，收藏不了" };
      return media.kept(keepId) ?? { error: "这段语音已经被清掉了，收藏不了" };
    });
    if (!("message" in done)) return done;
    const voice = done;
    if (voice.memory !== null && voice.memory !== MEMORY_UNSURE) return { kept: true, memory: true };
    const memory = aeliosConfig(this.host.cfg());
    if (!memory) return { kept: true, memory: false };
    let writing = this.#keepingMoments.get(keepId);
    if (!writing) {
      const who = voice.role === "assistant" ? this.host.name() : "我";
      const said = voice.text || "（没听清）";
      const mark = `resident 音频 ${voice.keys.join(",")}`;
      writing = (async () => {
        // A write before this one whose answer never came back may have gone in. An Aelios that knows client_key
        // gives that one back below; for one that does not, look for it first (among its latest 200).
        if (voice.memory === MEMORY_UNSURE) {
          const found = await findMoment(memory, mark, AbortSignal.timeout(10_000));
          if (found === undefined) return null;
          if (found !== null) {
            media.keptInMemory(keepId, found);
            return found;
          }
        }
        media.keptInMemory(keepId, MEMORY_UNSURE);
        // The same key every time this message's voice is kept: an Aelios that knows client_key writes it once.
        const once = `aelios-resident/${this.host.residentId}/voice/${keepId}`;
        const moment = await keepMoment(memory, `${who}的语音：「${said}」（语音收藏，${mark}）`, AbortSignal.timeout(10_000),
          once.length <= 200 ? once : undefined);
        // Let go meanwhile, its row stays (let_go), so keeping it again still finds this memory.
        if (moment !== null) media.keptInMemory(keepId, moment);
        return moment;
      })().finally(() => this.#keepingMoments.delete(keepId));
      this.#keepingMoments.set(keepId, writing);
    }
    return { kept: true, memory: (await writing) !== null };
  }

  /** The kept voices, the latest said first, for the web page's 语音收藏. */
  webKeptVoices(): { voices: { id: string; role: "user" | "assistant"; text: string; at: number | null; keptAt: number; voice: VoicePlayback }[] } {
    // Copies in R2 still to clear (a delete that failed) are tried again whenever the list is looked at.
    if (this.host.media().toClear().length) this.host.waitUntil(this.keptVoices().clear().catch(() => {}));
    return {
      voices: this.host.media().keptVoices().map((voice) => ({
        id: voice.message,
        role: voice.role,
        text: voice.text,
        at: voice.at,
        keptAt: voice.keptAt,
        voice: { key: voice.keys[0], seconds: voice.seconds, ...(voice.keys.length > 1 ? { parts: voice.keys } : {}) }
      }))
    };
  }

  /** A voice it made, kept for the web page to play: its key, or null when it could not be kept. */
  private keepSpoken(voice: Spoken, key?: string): string | null {
    const saved = this.host.media().put("spoken", audioTypeOf(voice.audio) ?? "audio/mpeg", voice.audio, voice.seconds || null, key);
    return "error" in saved ? null : saved.key;
  }

  /**
   * A reply on the web page said in the voice too: VOICE_REPLY always, mirror after a voice message of hers, and
   * whatever the mode on a call.
   */
  private webSpeaker(heardVoice: boolean, call = false) {
    const mode = replyOf(this.host.cfg());
    return call || mode === "always" || (mode === "mirror" && heardVoice) ? speaker(this.host.cfg()) : null;
  }

  private forgetFinishingVoice(messageId: string, voice: FinishingVoice): void {
    this.#finishingVoices.delete(messageId);
    if (voice.requestId && this.#finishingByRequest.get(voice.requestId) === messageId) this.#finishingByRequest.delete(voice.requestId);
  }

  dropWebVoice(messageId: string): void {
    const voice = this.#finishingVoices.get(messageId);
    if (!voice) return;
    this.forgetFinishingVoice(messageId, voice);
    voice.speech.cancel();
  }

  async finishWebVoice(messageId: string, reply: string, speech: ReplyVoice, call?: CallReply): Promise<void> {
    let parts: string[] | undefined;
    try {
      const clips = await speech.finish(reply);
      if (!clips?.length || !this.isFinishingVoice(messageId, speech)) return;
      await this.host.storage.delete("voice_error");
      if (!this.isFinishingVoice(messageId, speech)) return;
      this.host.media().saySpoken(messageId, clips[0].key, clips, unmarked(speakable(reply), dialectOf(this.host.cfg())));
      parts = clips.map((clip) => clip.key);
    } catch (error) {
      const reason = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      console.error("voice: no voice for a web reply", { error: reason });
      await this.host.storage.put("voice_error", { at: Date.now(), reason });
    } finally {
      const voice = this.#finishingVoices.get(messageId);
      if (voice?.speech === speech) {
        this.forgetFinishingVoice(messageId, voice);
        this.host.webChanged();
        if (call) this.emitCallEvent({ type: "turn_end", callId: call.callId, turnId: call.callTurnId, messageId,
          hasVoice: Boolean(parts), ...(parts ? { parts } : {}) });
      }
    }
  }
}
