import type { ChatResponseResult, ThinkSession } from "@cloudflare/think";
import { generateText, type LanguageModel, type UIMessage } from "ai";
import { aeliosConfig } from "../aelios";
import { localOf } from "../alarms";
import { ATTACH_MAX_FILES, attachedFileOf, loadFile } from "../attachments";
import { base64 } from "../base64";
import { callInputTiming, isCallId } from "../call-guard";
import { ChatStop, type StopResult } from "../chat-stop";
import { chatLine } from "../file-summary";
import { extractAndSummarizeFile } from "../pdf-fallback";
import { MadeFiles } from "../made-files";
import type { MediaStore } from "../media-store";
import { hideUrls } from "../mcp-servers";
import { isPicturePart, keptPicture, pictureKey } from "../picture-summary";
import { PICTURE_SEND_BYTES, shrinkWith } from "../pictures";
import { stamp } from "../prompts";
import { withoutStickerMarks } from "../sticker-marks";
import type { Sql } from "../sticker-store";
import { sniff } from "../stickers";
import { takeBack } from "../take-back";
import { brokenOff } from "../turn-failure";
import type { StepLike, UsageLabel } from "../usage";
import { VOICE_MARK } from "../voice";
import { CALL_BURST_MS, CALL_HOLD_MS, CALL_IMMEDIATE_BURST_MS, WebBurst } from "../web-burst";
import type { Compressor } from "../web/compress";
import { annotationContext, passageIn, readingDocument, readingFile, ReadingNotes } from "../web/reading";
import { CollectionService } from "./collection-service";
import { stickerInputMark, type StickerService } from "./stickers-service";
import type { VoiceService } from "./voice-service";
import { QUOTE_MARK, STAMP_PREFIX, textOf, withoutFiles, type WebSaidMeta } from "./web-history-service";

// Pictures in one message from the web page, and how large one may come (the page makes them smaller first).
const WEB_PICTURES_MAX = 4;
const WEB_PICTURE_MAX_BYTES = 12 * 1024 * 1024;
// How much of a quoted message goes along.
const QUOTE_MAX = 120;

/** A message from the web page (webSay): words, and any of pictures, a voice message, a sticker, a reply to. */
export type WebSay = {
  text?: string;
  /** Pictures, base64. */
  pictures?: { data?: string }[];
  /** Files (PDF, text, code, office documents), base64, each with the name it had (attachments.ts). */
  files?: { name?: string; data?: string }[];
  /** A voice message recorded there (WAV, WebM or MP4), base64. */
  voice?: { data?: string; transcript?: unknown; sttMode?: unknown };
  callTiming?: unknown;
  /** The voice message was said on a call: grouped with nearby utterances and spoken back whatever VOICE_REPLY says. */
  call?: boolean;
  /** A sticker's key, from a pack that is on. */
  sticker?: string;
  /** The id of the message she replies to. */
  quote?: string;
  /** The playground work open beside the chat (works.ts): what went on in it goes along. */
  game?: string;
};

type WebChatHost = {
  env: Pick<Env, "AI" | "IMAGES">;
  residentId: string;
  sql: Sql;
  visibleSql(): Sql;
  cfg(): Pick<Env, "READING_NOTES" | "AELIOS_URL" | "AELIOS_API_KEY" | "AELIOS_NAMESPACE" | "AELIOS_IDENTITY">;
  timeZone(): string;
  turn(): string | null;
  delayMs(): number;
  session(): Pick<ThinkSession, "getMessage" | "deleteMessages"> & Partial<Pick<ThinkSession, "sessionId">>;
  messages(): UIMessage[];
  clearNewWindowConfirm?: () => void;
  saveMessages(messages: UIMessage[] | (() => Promise<UIMessage[]>)): Promise<{ status: string }>;
  prepareIncoming(message: UIMessage, signal: AbortSignal): Promise<UIMessage>;
  stickers(): Pick<StickerService, "byKey">;
  voice(): Pick<VoiceService, "hearWebVoice" | "dropWebVoice" | "admitCall" | "callTiming">
    & Partial<Pick<VoiceService, "emitCallEvent" | "stopFinishingVoice">>;
  media(): MediaStore;
  fileCompressor(): Compressor | null;
  activeDraft(): boolean;
  canSupersedeCallTurn(requestId: string, callId?: string): boolean;
  clearDraft(requestId: string): void;
  letterPending(): boolean;
  threadFile(root: string, path: string): Promise<Uint8Array | null>;
  annotationModel(): LanguageModel;
  gameNote(work: string | undefined): string;
  recordUsage(step: StepLike, label: UsageLabel): void;
  cancelSpeech(id: string): void;
  cancelChat(id: string, reason: string): void;
  webChanged(): void;
};

type CallTurn = Pick<WebSaidMeta, "callId" | "callTurnId">;
type CallBatch = { callKey: string; callTurnId?: string; merged: number };
type PendingCallBatch = CallBatch & { cancelled: boolean };
const callKeyOf = (callId?: string) => callId ?? "__call__";

/** Web message admission, cancellation, and the files users open or annotate from chat. */
export class WebChatService {
  #chatStop = new ChatStop();
  #madeFileStore: MadeFiles | null = null;
  #collection: CollectionService | null = null;
  #activeCallTurn: (CallBatch & { requestId: string }) | null = null;
  #inFlightCallTake: PendingCallBatch | null = null;
  #supersededCarry = new Map<string, number>();
  #lastCallSayAt = 0;

  constructor(private readonly host: WebChatHost) {
    this.#webBurst = new WebBurst(async (take) => {
      let pending: PendingCallBatch | null = null;
      try {
        const saved = await host.saveMessages(async () => {
          const taken = take();
          pending = this.#inFlightCallTake = this.takeCallBatch(taken);
          const signal = AbortSignal.timeout(90_000);
          const prepared: UIMessage[] = [];
          for (const message of taken) prepared.push(signal.aborted ? message : await host.prepareIncoming(message, signal));
          return prepared;
        });
        return { status: saved.status };
      } finally {
        if (this.#inFlightCallTake === pending) this.#inFlightCallTake = null;
      }
    }, host.delayMs);
  }

  private takeCallBatch(messages: UIMessage[]): PendingCallBatch | null {
    const calls = messages.map((message) => message.metadata as WebSaidMeta | undefined)
      .filter((meta): meta is WebSaidMeta => meta?.call === true);
    const last = calls.at(-1);
    if (!last) return null;
    const callKey = callKeyOf(last.callId);
    const carried = this.#supersededCarry.get(callKey) ?? 0;
    this.#supersededCarry.delete(callKey);
    const merged = carried + calls.length;
    if (last.callTurnId) {
      const earlier = calls.slice(0, -1).flatMap((meta) => meta.callTurnId ? [meta.callTurnId] : []);
      this.host.voice().callTiming.annotateTurn(last.callTurnId, { merged, superseded: carried > 0 }, earlier);
    }
    return { callKey, callTurnId: last.callTurnId, merged, cancelled: false };
  }

  /**
   * A message from the web page: one turn in the same conversation, answered there (not on Telegram). Besides
   * words it can carry pictures, a voice message recorded there (heard like one on Telegram, voice.ts), a sticker
   * from a pack that is on, and the message it replies to. What could not be taken comes back as an error, and
   * nothing is sent.
   */
  async webSay(input: WebSay): Promise<{ status: string } | { error: string }> {
    let said = String(input.text ?? "").trim().slice(0, 4000);
    const metadata: WebSaidMeta = { at: Date.now() };
    const pictures: UIMessage["parts"] = [];
    for (const picture of (input.pictures ?? []).slice(0, WEB_PICTURES_MAX)) {
      const part = await this.webPicturePart(picture);
      if ("error" in part) return part;
      pictures.push(part);
    }
    if ((input.files?.length ?? 0) > ATTACH_MAX_FILES) return { error: `一次最多 ${ATTACH_MAX_FILES} 个文件` };
    // Each file is kept; the small model reads it once; the conversation holds one line with the summary (file-summary.ts).
    const loaded = (input.files ?? []).map((file) => loadFile(file ?? {}));
    const bad = loaded.find((file) => "error" in file);
    if (bad && "error" in bad) return bad;
    // Check the sticker and keep the voice before the slow file reading, so a refusal costs nothing and nothing is left behind.
    const sticker = input.sticker ? this.host.stickers().byKey(String(input.sticker)) : null;
    if (input.sticker && !sticker) return { error: "此表情所在的表情包未启用" };
    const stored: string[] = [];
    let immediate = false;
    if (input.voice) {
      const voice = this.host.voice();
      const timing = input.call ? callInputTiming(input.callTiming) : undefined;
      const heardIt = await voice.hearWebVoice(input.voice, Boolean(input.call));
      if ("error" in heardIt) return heardIt;
      if (timing) {
        if (!voice.admitCall(timing, heardIt)) return { status: "echo_dropped" };
        metadata.callId = timing.callId;
        metadata.callTurnId = timing.turnId;
        immediate = timing.immediate === true;
      }
      stored.push(heardIt.key);
      said = said ? `${said}\n${heardIt.line}` : heardIt.line;
      metadata.voice = { key: heardIt.key, seconds: heardIt.seconds };
      if (input.call) metadata.call = true;
    }
    const aux = loaded.length ? this.host.fileCompressor() : null;
    const files = loaded as Exclude<(typeof loaded)[number], { error: string }>[];
    const contents = await Promise.all(files.map((file) => extractAndSummarizeFile({ ai: this.host.env.AI, aux }, file)));
    for (const [n, file] of files.entries()) {
      const kept = this.host.media().put("file", file.type, file.bytes);
      if ("error" in kept) {
        for (const key of stored) this.host.media().remove(key);
        return kept;
      }
      stored.push(kept.key);
      const { text, summary } = contents[n];
      if (text) this.host.media().putText(kept.key, text);
      pictures.push(chatLine(file, kept.key, summary));
      (metadata.files ??= []).push({ key: kept.key, name: file.name, size: file.bytes.length });
    }
    if (sticker) {
      said = `${said}${said ? "\n" : ""}${stickerInputMark(sticker)}`;
      metadata.sticker = String(input.sticker);
    }
    if (!said && !pictures.length) return { status: "empty" };
    let lead = "";
    if (input.quote) {
      const quoted = await this.host.session().getMessage(String(input.quote)).catch(() => null);
      if (quoted && (quoted.role === "user" || quoted.role === "assistant")) {
        const raw = quoted.role === "user" ? withoutFiles(quoted) : withoutStickerMarks(textOf(quoted));
        const words = raw.trim().replace(STAMP_PREFIX, "").replace(QUOTE_MARK, "").replace(VOICE_MARK, "").replace(/\s+/g, " ").trim();
        const excerpt = words.length > QUOTE_MAX ? `${words.slice(0, QUOTE_MAX)}…` : words;
        if (excerpt) {
          metadata.quote = { who: quoted.role, text: excerpt };
          lead = `[replying to ${quoted.role === "assistant" ? "your" : "their own"} message: "${excerpt.replace(/[\]"]/g, (c) => (c === "]" ? "］" : "”"))}"]\n`;
        }
      }
    }
    if (metadata.call) {
      this.supersedeIfUnheard(metadata.callId);
      this.#lastCallSayAt = Date.now();
    }
    this.host.clearNewWindowConfirm?.();
    const played = input.call ? "" : this.host.gameNote(input.game);
    return this.#webBurst.add(
      {
        id: crypto.randomUUID(),
        role: "user",
        parts: [{ type: "text", text: `[${stamp(new Date(), this.host.timeZone())}] ${lead}${said}` }, ...pictures, ...(played ? [{ type: "text" as const, text: played }] : [])],
        metadata
      },
      metadata.call ? (immediate ? CALL_IMMEDIATE_BURST_MS : CALL_BURST_MS) : undefined
    );
  }

  readonly #webBurst: WebBurst;

  holdCallBurst(callId: string, speaking: boolean): void {
    const wait = speaking ? CALL_HOLD_MS : CALL_BURST_MS - (Date.now() - this.#lastCallSayAt);
    this.#webBurst.extend(wait, (messages) => messages.some((message) => {
      const meta = message.metadata as WebSaidMeta | undefined;
      return meta?.call === true && meta.callId === callId;
    }));
  }

  get burstWaiting(): boolean { return this.#webBurst.waiting; }
  redoId(): string | null { return this.#redo; }

  startTurn(id: string, active: () => boolean, call?: CallTurn): void {
    this.#chatStop.start(id, active);
    this.#activeCallTurn = null;
    if (!call) return;
    const callKey = callKeyOf(call.callId);
    const pending = this.#inFlightCallTake;
    const batch = pending?.callKey === callKey && pending.callTurnId === call.callTurnId ? pending : null;
    if (batch) this.#inFlightCallTake = null;
    this.#activeCallTurn = { requestId: id, callKey, callTurnId: call.callTurnId, merged: batch?.merged ?? 1 };
    if (batch?.cancelled) this.supersedeIfUnheard(call.callId);
  }

  currentTurn() { return this.#chatStop.current(); }
  isStopped(requestId: string): boolean { return this.#chatStop.isStopped(requestId); }

  finishTurn(result: ChatResponseResult): Promise<boolean> {
    if (this.#activeCallTurn?.requestId === result.requestId) this.#activeCallTurn = null;
    return this.#chatStop.finish(result, (id) => this.host.session().deleteMessages([id]));
  }

  /**
   * A failed reply that is only words broken off leaves the conversation, as a stopped one does (finishTurn): her
   * message stays, and sending again is answered as if the broken words had never been. A reply in which a tool ran
   * stays, with what it made (made-files.ts). On Telegram or WeCom words already posted (a paragraph done before the
   * break) stay in that chat though the conversation no longer has them; that is the price of not keeping half a
   * reply the model would build on. What else the turn leaves is cleared by onChatResponse.
   */
  async dropBrokenReply(result: ChatResponseResult): Promise<boolean> {
    if (!brokenOff(result)) return false;
    await this.host.session().deleteMessages([result.message.id]);
    return true;
  }

  private supersedeIfUnheard(callId?: string): void {
    const running = this.#chatStop.current();
    const turn = this.#activeCallTurn;
    const key = callKeyOf(callId);
    if (running && !running.stopping && turn?.requestId === running.requestId && this.host.canSupersedeCallTurn(running.requestId, callId)) {
      this.#chatStop.stop(running.requestId, (id) => {
        this.host.cancelSpeech(id);
        this.host.cancelChat(id, "Superseded by follow-up call utterance.");
        this.notifyCallStopped(turn);
      });
      this.host.clearDraft(running.requestId);
      // The earlier user messages already live in Think's history. Carry only their count into the new turn.
      this.addCarry(key, turn.merged);
      if (turn.callTurnId) this.host.voice().callTiming.drop(turn.callTurnId);
      this.#activeCallTurn = null;
    } else if (this.#inFlightCallTake?.callKey === key) {
      // The burst has been taken, but Think has not reached beforeTurn yet.
      this.#inFlightCallTake.cancelled = true;
    }
  }

  private addCarry(key: string, count: number): void {
    const carry = this.#supersededCarry;
    if (!carry.has(key) && carry.size >= 8) carry.delete(carry.keys().next().value!);
    carry.set(key, (carry.get(key) ?? 0) + count);
  }

  removeReadingNotes(file: Parameters<ReadingNotes["remove"]>[0]): void { this.readingNotes().remove(file); }
  removeThreadNotes(root: string): void { this.readingNotes().removeThread(root); }

  /** While a reply asked for again runs: the id its calls go to Aelios with, so it is recorded as a new exchange. */
  #redo: string | null = null;

  /**
   * Its latest reply taken back from the web page (take-back.ts): deleted, and with `again` her message answered
   * anew, like a message she sent from there. Not while it is still replying.
   */
  async webTakeBack(id: string, again: boolean): Promise<{ status: string } | { error: string }> {
    if (this.host.activeDraft() || this.host.letterPending() || this.#webBurst.waiting) return { error: "正在回复，请稍后再试" };
    const plan = takeBack(this.host.messages(), id);
    if ("error" in plan) return plan;
    if (again && !plan.again) return { error: "此消息不是对你的回复，无法重新生成" };
    await this.host.session().deleteMessages(plan.ids);
    for (const message of plan.ids) {
      this.host.voice().dropWebVoice(message);
      this.host.media().removeSpoken(message);
    }
    // Files it made go with it from the web page (a copy sent to a chat stays there).
    for (const files of this.madeFiles().ofReplies(plan.ids).values()) for (const file of files) this.host.media().remove(file.key);
    if (!again) return { status: "removed" };
    this.#redo = crypto.randomUUID();
    try {
      return { status: (await this.host.saveMessages([])).status };
    } finally {
      this.#redo = null;
    }
  }

  /** A picture sent from the web page, as the model reads it: shrunk like one from Telegram (pictures.ts). */
  async webPicturePart(picture: { data?: unknown }): Promise<UIMessage["parts"][number] | { error: string }> {
    let bytes: Uint8Array;
    try {
      bytes = Uint8Array.from(atob(String(picture.data ?? "")), (c) => c.charCodeAt(0));
    } catch {
      return { error: "图片上传不完整，请重新发送" };
    }
    if (!bytes.length || bytes.length > WEB_PICTURE_MAX_BYTES) return { error: `图片过大，最多 ${WEB_PICTURE_MAX_BYTES / 1024 / 1024} MB` };
    const shrink = shrinkWith(this.host.env.IMAGES);
    if (shrink) {
      const smaller = await shrink(bytes).catch((error) => (console.error("pictures: could not shrink", { error: String(error) }), null));
      if (smaller) bytes = smaller;
    }
    const type = sniff(bytes);
    if (!type?.startsWith("image/") || type === "image/svg+xml") return { error: "图片格式不受支持，请使用 JPEG、PNG、WebP 或 GIF" };
    if (bytes.length > PICTURE_SEND_BYTES) return { error: "图片过大，模型无法处理，请更换较小的图片" };
    return { type: "file", mediaType: type, url: `data:${type};base64,${base64(bytes)}` };
  }

  madeFiles(): MadeFiles {
    this.host.media();
    this.#madeFileStore ??= new MadeFiles(this.host.visibleSql());
    return this.#madeFileStore;
  }

  /** The original of a chat attachment, or a file handed over in a reply. */
  webFile(key: string): Uint8Array | null {
    const media = this.host.media();
    if (media.kindOf(key) !== "file") return null;
    if (!this.madeFiles().get(key) && !this.isChatAttachedFile(key)) return null;
    return media.get(key)?.bytes ?? null;
  }

  /** 收藏: pictures and files from this chat, kept in Aelios. */
  collection(): CollectionService {
    return this.#collection ??= new CollectionService({
      residentId: this.host.residentId,
      aelios: () => aeliosConfig(this.host.cfg()),
      picture: (message, n) => this.webPicture(message, n),
      file: (key) => {
        const picture = keptPicture(this.host.media(), key);
        if (picture) return { name: null, bytes: picture.bytes, type: picture.type };
        const bytes = this.webFile(key);
        return bytes && { name: this.madeFiles().get(key)?.name ?? null, bytes };
      },
      things: () => ({ messages: this.host.messages(), made: this.madeFiles().latest(), kindOf: (key) => this.host.media().kindOf(key) }),
      turn: () => this.host.turn(),
      day: (at) => {
        const { year, month, day } = localOf(at ?? Date.now(), this.host.timeZone());
        return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      }
    });
  }

  private isChatAttachedFile(key: string): boolean {
    const hasKey = (message: UIMessage) => message.role === "user" && (
      (message.metadata as WebSaidMeta | undefined)?.files?.some((file) => file.key === key)
      || message.parts.slice(1).some((part) => part.type === "text" && attachedFileOf(part.text)?.key === key)
    );
    if (this.host.messages().some(hasKey)) return true;
    const sessionId = this.host.session?.()?.sessionId;
    if (sessionId === undefined) return false;
    // Old chat stays in Sessions after the live context is reset. Only a real attachment in this
    // conversation can authorize a download, even when a different store holds a file with this key.
    try {
      const candidates = this.host.sql<{ id: string; content_chunks: number }>`SELECT id, content_chunks
        FROM cf_agents_session_messages WHERE session_id = ${sessionId} AND role = 'user'
        AND (content_chunks > 0 OR instr(content, ${key}) > 0)`;
      for (const row of candidates) {
        const [head] = this.host.sql<{ content: string }>`SELECT content FROM cf_agents_session_messages
          WHERE session_id = ${sessionId} AND id = ${row.id}`;
        if (!head) continue;
        const chunks = row.content_chunks ? this.host.sql<{ content: string }>`SELECT content FROM cf_agents_session_message_chunks
          WHERE session_id = ${sessionId} AND id = ${row.id} ORDER BY idx` : [];
        if (hasKey(JSON.parse(head.content + chunks.map(({ content }) => content).join("")) as UIMessage)) return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  #readingNotes: ReadingNotes | null = null;

  private readingNotes(): ReadingNotes {
    this.#readingNotes ??= new ReadingNotes(this.host.sql);
    return this.#readingNotes;
  }

  private async readingFileAt(input: unknown, revision: unknown) {
    const file = readingFile(input);
    if (!file || typeof revision !== "string" || !/^[0-9a-f]{64}$/.test(revision)) {
      return { status: 400, error: "缺少批注的文件或版本" };
    }
    const made = "key" in file ? this.madeFiles().get(file.key) : null;
    const bytes = "key" in file ? (made ? this.webFile(file.key) : null) : await this.host.threadFile(file.id, file.path);
    if (!bytes) {
      this.readingNotes().remove(file);
      return { status: 404, error: "文件不存在" };
    }
    const name = "path" in file ? file.path : made?.name ?? "";
    const doc = await readingDocument(JSON.stringify(file), name, bytes);
    if (!doc) return { status: 400, error: "批注支持 1 MB 以内的 UTF-8 文本和 Markdown" };
    if (doc.revision !== revision) return { status: 409, error: "文件已更新，请重新打开后选择" };
    return { ...doc, file };
  }

  async webReadingNotes(input: unknown, revision: unknown) {
    if (this.host.cfg().READING_NOTES?.trim().toLowerCase() === "off") return { notes: null };
    const doc = await this.readingFileAt(input, revision);
    return "error" in doc ? doc : { notes: this.readingNotes().list(doc) };
  }

  async webReadingNote(input: unknown, revision: unknown, selection: unknown) {
    if (this.host.cfg().READING_NOTES?.trim().toLowerCase() === "off") return { status: 403, error: "文件批注已在设置里关闭" };
    const doc = await this.readingFileAt(input, revision);
    if ("error" in doc) return doc;
    const passage = passageIn(doc, selection);
    if (!passage) return { status: 400, error: "请在当前文件中选择文字（最多 1200 字）" };
    try {
      const note = await this.readingNotes().add(doc, passage, async () => {
        const result = await generateText({
          model: this.host.annotationModel(),
          ...annotationContext(doc, passage),
          maxOutputTokens: 2048,
          maxRetries: 0,
          abortSignal: AbortSignal.timeout(30_000),
          onStepEnd: (step) => this.host.recordUsage(step, { kind: "annotation", via: "" })
        });
        if (result.finishReason === "length") throw new Error("模型达到输出上限，请重试");
        if (result.finishReason === "content-filter") throw new Error("模型未完成批注");
        const available = "key" in doc.file
          ? this.host.media().kindOf(doc.file.key) === "file"
          : !("error" in await this.readingFileAt(doc.file, doc.revision));
        if (!available) throw new Error("文件已删除或更新，请重新打开");
        return result.text;
      });
      return { note };
    } catch (error) {
      const reason = hideUrls(error instanceof Error ? error.message : String(error)).slice(0, 200);
      return { status: 502, error: `批注生成失败，${reason}` };
    }
  }

  /** A picture of a message, by its place among the message's pictures. Null when there is none (any more). */
  async webPicture(id: string, n: number): Promise<{ type: string; bytes: Uint8Array } | null> {
    const message = await this.host.session().getMessage(id).catch(() => null);
    const part = message?.parts.filter(isPicturePart)[n];
    const key = part && pictureKey(part);
    if (key) return keptPicture(this.host.media(), key);
    const found = part?.type === "file" ? part.url?.match(/^data:([^;,]+);base64,(.*)$/s) : null;
    if (!found || !found[1].startsWith("image/") || found[1] === "image/svg+xml") return null;
    try {
      return { type: found[1], bytes: Uint8Array.from(atob(found[2]), (c) => c.charCodeAt(0)) };
    } catch {
      return null;
    }
  }

  private notifyCallStopped(turn: CallBatch): void {
    if (!isCallId(turn.callKey) || !turn.callTurnId) return;
    this.host.voice().emitCallEvent?.({ type: "turn_end", callId: turn.callKey, turnId: turn.callTurnId, hasVoice: false, reason: "stopped" });
  }

  /** Cancels only the requested chat turn or its pending call audio. */
  webStop(requestId?: string): StopResult {
    const result = this.#chatStop.stop(requestId, (id) => {
      this.host.cancelSpeech(id);
      this.host.cancelChat(id, "Stopped by the user.");
      const turn = this.#activeCallTurn;
      if (turn?.requestId === id) this.notifyCallStopped(turn);
    });
    this.host.webChanged();
    if (requestId && !("status" in result && result.status === "stopping") && this.host.voice().stopFinishingVoice?.(requestId)) {
      return { status: "stopping", requestId };
    }
    return result;
  }
}
