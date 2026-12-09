import type { SessionMessage, ThinkSession, ToolCallResultContext } from "@cloudflare/think";
import type { UIMessage } from "ai";
import { ATTACH_MARK, attachedFileOf } from "../attachments";
import type { ChatTurn } from "../chat-stop";
import { chatPermissions } from "../chat-permissions";
import { AROUND, SEARCH_PAGE, SEARCH_ROWS, hitIn, searchQuery, searchable, storedLike, type ChatHit, type ChatLine } from "../chat-search";
import { taskOfNote, type TaskCard } from "../cloud-tasks";
import { NEW_WINDOW_DIVIDER_TEXT, rowSeq, type ContextWindow } from "../context-window";
import { GROUP_HEAD } from "../group";
import type { MadeFile, MadeFiles } from "../made-files";
import type { MediaStore, SpokenVoice } from "../media-store";
import { isPicturePart, pictureKey } from "../picture-summary";
import { PIC_SUMMARY, UNCLOSED_PIC_SUMMARY } from "../pic-summaries";
import { isCheckin, isNote, SKIP } from "../prompts";
import { isProactiveCallNote, placedProactiveCall, type IncomingCallView } from "../proactive-call";
import { REFUSED_PICTURE } from "../refused-pictures";
import { residentPrefix } from "../residents";
import { SENT_STICKER, withoutStickerMarks } from "../sticker-marks";
import type { Sql } from "../sticker-store";
import { SESSIONS_CEILING, walkedBranch } from "../path-cache";
import { VOICE_MARK } from "../voice";
import { activityOf, taskIdsOf, WebDraft, type Activity } from "../web/history";
import type { ReplyVoice, VoicePlayback } from "../web/reply-voice";
import { isShareContext } from "../web/share-context";
import type { MachineService } from "./machine-service";
import type { ProactiveCallService } from "./proactive-call-service";
import type { StickerService, StickerDisplay } from "./stickers-service";
import type { TasksService } from "./tasks-service";
import type { VoiceDesignService, WebVoiceDesign } from "./voice-design-service";
import type { VoiceService } from "./voice-service";

// One search page reads this many messages of the branch, newest first: as far as a search reached before the
// branch was walked past 10,000 messages. `next` goes on further back.
const SEARCH_SCAN = 10_000;

/** One line of the web page's conversation view. */
export type WebLine = {
  id: string;
  role: "user" | "assistant";
  /** notice: a line of the web page's own (the model was changed), not part of the conversation. */
  kind: "chat" | "letter" | "notice" | "window";
  text: string;
  at: number | null;
  via: "telegram" | "wecom" | "web" | "checkin" | "task" | "group" | null;
  activity?: Activity[];
  /** Stickers sent in this reply, shown after its words; or the one she sent from the web page. */
  stickers?: StickerDisplay[];
  /** How many pictures her message has, each read from /web/picture by its place. */
  pictures?: number;
  /** Files she attached: names and sizes. */
  attached?: AttachedFile[];
  /** A voice message: hers (its recording when she made it on the web page), or the voice this reply was said in. */
  voice?: { key: string | null; seconds: number | null; missed?: boolean; parts?: string[]; text?: string; translation?: string };
  /** Every independent voice message of a reply, in the order it was sent. `voice` is the first for older readers. */
  voices?: SpokenVoice[];
  liveVoice?: VoicePlayback;
  callTurnId?: string;
  voicePending?: boolean;
  /** The message she was replying to. */
  quote?: { who: "user" | "assistant"; text: string };
  /** Cloud tasks this reply sent, or reported on, as cards. */
  tasks?: TaskCard[];
  /** Files this reply handed over (make_file), each read from /web/file by its key. */
  files?: MadeFile[];
  /** Its voice is kept (语音收藏, kept-voices.ts). */
  kept?: true;
  pending?: boolean;
};

type WebNotice = { id: string; at: number; text: string };
type StoredWebHistory = { lines: WebLine[]; taskIds: Map<string, string[]> };
type StoredWebView = { lines: WebLine[]; notices: WebNotice[] };

export const STAMP_PREFIX = /^\[\d\d-\d\d [^\]]*\]\s*/;
// What Think leaves of a picture once it has aged out of the conversation (its media eviction).
const EVICTED_PICTURE = /\[evicted image\/[^\]]*\]/g;

type AttachedFile = { key?: string; name: string; size: number };

// What a message typed on the web page carries besides its words (webSay), kept in its metadata.
export type WebSaidMeta = {
  at?: number;
  /** A voice message recorded on the web page: its recording (media-store.ts) and length. */
  voice?: { key: string; seconds: number | null };
  /** That voice message was said on a call. */
  call?: boolean;
  callId?: string;
  callTurnId?: string;
  /** A sticker she sent, by its key. */
  sticker?: string;
  /** Files attached: their names and sizes, for the web page (the content is in the message's parts). */
  files?: AttachedFile[];
  /** The message she replied to. */
  quote?: { who: "user" | "assistant"; text: string };
  /** The group chat it was handed to it from (groupHear). */
  group?: string;
};

// The lines webSay puts in front of her words for the model, taken off again on the web page.
export const QUOTE_MARK = /^\[replying to (?:your|their own) message: "[^\]]*"\]\n?/;
const STICKER_MARK = /\[sticker [^\]]*\]\n?/;

/** "0:12" → 12. */
function secondsOf(clockText: string): number {
  const [minutes, seconds] = clockText.split(":").map(Number);
  return minutes * 60 + seconds;
}

/**
 * The page's own notices (the model was changed) among the conversation, each before the first line that came
 * after it. Lines without a time (a letter) keep their place.
 */
function withNotices(lines: WebLine[], notices: WebNotice[]): WebLine[] {
  // Notices older than everything shown are left out: their moment has scrolled away with the chat.
  const shownFrom = lines.find((line) => line.at !== null)?.at ?? Infinity;
  let next = notices.findIndex((notice) => notice.at >= shownFrom);
  if (next < 0) return lines;
  const out: WebLine[] = [];
  const add = (notice: { id: string; at: number; text: string }) =>
    out.push({ id: notice.id, role: "assistant", kind: "notice", text: notice.text, at: notice.at, via: null });
  for (const line of lines) {
    while (next < notices.length && line.at !== null && notices[next].at < line.at) add(notices[next++]);
    out.push(line);
  }
  for (const notice of notices.slice(next)) add(notice);
  return out;
}

/** The user's own words for the web view, separate from attachments and material read from a share. */
export function withoutFiles(message: { parts: readonly { type: string; text?: string }[] }): string {
  return textOf({ parts: message.parts.filter((part) =>
    !pictureKey(part) && !isShareContext(part) && !(part.type === "text" && part.text?.startsWith(ATTACH_MARK))
  ) }).trim();
}

function attachedFiles(message: { parts: readonly { type: string; text?: string }[] }, saved?: AttachedFile[]): AttachedFile[] {
  const marks = message.parts.slice(1).flatMap((part) => {
    const file = part.type === "text" ? attachedFileOf(part.text ?? "") : null;
    return file ? [{ key: file.key, name: file.name, size: file.size }] : [];
  });
  return saved?.length
    ? saved.map((file, index) => !file.key && marks[index]?.name === file.name ? { ...file, key: marks[index].key } : file)
    : marks;
}

export function textOf(message: { parts?: readonly { type: string; text?: string }[] } | undefined): string {
  return (message?.parts ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("");
}

type WebHistoryHost = {
  sql: Sql;
  execSql(query: string, values: SqlStorageValue[]): SqlStorageCursor<Record<string, SqlStorageValue>>;
  residentId(): string;
  session(): Pick<ThinkSession, "sessionId" | "getMessage" | "getRecentHistory"> & Partial<Pick<ThinkSession, "getCompactions">>;
  fullHistory?: () => Promise<SessionMessage[]>;
  contextWindows?: () => readonly ContextWindow[];
  hydrationByteBudget(): number;
  stickers(): Pick<StickerService, "byKey" | "sentStickers">;
  media(): Pick<MediaStore, "spokenAllOf" | "keptAmong" | "voiceText">;
  madeFiles(): Pick<MadeFiles, "ofReplies">;
  tasks(): Pick<TasksService, "cards">;
  voice(): Pick<VoiceService, "getFinishingVoice" | "callTiming"> & Partial<Pick<VoiceService, "emitCallEvent">>;
  calls(): Pick<ProactiveCallService, "hasTurnCall" | "touchWebSeen" | "noteWebSeen" | "expireOverdueProactiveCalls" | "incoming">;
  machine(): Pick<MachineService, "webWaiting">;
  voiceDesign(): Pick<VoiceDesignService, "view">;
  chatTurn(): ChatTurn | null;
};

type WebTurn = {
  speech?: ReplyVoice;
  callTurnId?: string;
  callId?: string;
  onCall: boolean;
  exposed: boolean;
};

/** The web poll's revision, cached projections and live overlay. Think owns the transcript. */
export class WebHistoryService {
  #drafts = new Map<string, WebDraft>();
  #draftActive: (() => boolean) | null = null;
  #webTurns = new Map<string, WebTurn>();

  constructor(private readonly host: WebHistoryHost) {}

  resetTurn(): void {
    // A failed turn can finish before an assistant row exists, so no response hook is guaranteed.
    this.#drafts.clear();
    for (const web of this.#webTurns.values()) web.speech?.cancel();
    this.#webTurns.clear();
    this.#draftActive = null;
  }

  startDraft(
    id: string, via: "web" | "telegram" | "wecom" | "checkin", prefix: string,
    speechForTurn: () => ReplyVoice | undefined, active: () => boolean, call?: Pick<WebSaidMeta, "callId" | "callTurnId">
  ): void {
    const draft = new WebDraft(`live_${id}`, Date.now(), via);
    if (prefix) draft.chunk({ type: "text-delta", text: prefix });
    this.#drafts.set(id, draft);
    if (via === "web") {
      const speech = speechForTurn();
      if (prefix) speech?.push(prefix);
      this.#webTurns.set(id, { speech, ...call, onCall: call !== undefined, exposed: Boolean(prefix) });
      if (call?.callId && call.callTurnId) {
        const ids = { callId: call.callId, turnId: call.callTurnId };
        this.host.voice().emitCallEvent?.({ type: "turn_start", ...ids, requestId: id });
        if (prefix) this.host.voice().emitCallEvent?.({ type: "text", ...ids, delta: prefix });
      }
    }
    this.#draftActive = active;
  }

  activeDraft(): boolean { return this.#draftActive?.() ?? false; }
  webTurn(id: string): WebTurn | undefined { return this.#webTurns.get(id); }
  clearWebTurn(id: string): void { this.#webTurns.delete(id); }
  cancelSpeech(id: string): void { this.#webTurns.get(id)?.speech?.cancel(); }

  canSupersedeCallTurn(requestId: string, callId?: string): boolean {
    const turn = this.#webTurns.get(requestId);
    return turn?.onCall === true && !turn.exposed && turn.callId === callId;
  }

  markCallTurnExposed(callTurnId: string): void {
    for (const turn of this.#webTurns.values()) {
      if (turn.callTurnId === callTurnId) turn.exposed = true;
    }
  }

  clearDraft(id: string | undefined): void {
    if (id && this.#drafts.delete(id)) this.webChanged();
    if (!this.#drafts.size) this.#draftActive = null;
  }

  onChunk(id: string, chunk: { type: string; [key: string]: unknown }): void {
    this.#drafts.get(id)?.chunk(chunk);
    const turn = this.#webTurns.get(id);
    if (chunk.type === "text-delta" && typeof chunk.text === "string") {
      if (turn?.callTurnId && chunk.text.trim()) this.host.voice().callTiming.markLlmFirstToken(turn.callTurnId);
      if (turn?.callId && turn.callTurnId) this.host.voice().emitCallEvent?.({ type: "text", callId: turn.callId, turnId: turn.callTurnId, delta: chunk.text });
      turn?.speech?.push(chunk.text);
    }
    if (turn?.callId && turn.callTurnId && chunk.type === "tool-call" && typeof chunk.toolName === "string") {
      this.host.voice().emitCallEvent?.({ type: "tool", callId: turn.callId, turnId: turn.callTurnId, name: chunk.toolName, state: "start" });
    }
    if (turn && chunk.type === "tool-call" && chunk.toolName === "send_voice") {
      // The tool can deliver a voice message straight to a messenger.
      turn.exposed = true;
      turn.speech?.cancel();
    }
  }

  afterToolCall(ctx: ToolCallResultContext): void {
    const draft = ctx.requestId ? this.#drafts.get(ctx.requestId) : undefined;
    const turn = ctx.requestId ? this.#webTurns.get(ctx.requestId) : undefined;
    if (turn?.callId && turn.callTurnId) {
      this.host.voice().emitCallEvent?.({ type: "tool", callId: turn.callId, turnId: turn.callTurnId, name: ctx.toolName, state: "done" });
    }
    draft?.chunk({
      type: ctx.success ? "tool-result" : "tool-error",
      toolCallId: ctx.toolCallId,
      toolName: ctx.toolName,
      input: ctx.input,
      ...(ctx.success ? { output: ctx.output } : { error: String(ctx.error) })
    });
  }

  /** Insert dividers in transcript order, including when a boundary message is folded or hidden. */
  private async withWindowDividers(messages: SessionMessage[]): Promise<(SessionMessage | { window: ContextWindow })[]> {
    const windows = this.host.contextWindows?.() ?? [];
    if (!windows.length || !messages.length) return messages;
    const session = this.host.session();
    const compactions = await session.getCompactions?.() ?? [];
    const bounds = new Map(compactions.map((record) => [`compaction_${record.id}`, record]));
    const first = messages[0];
    const start = rowSeq(this.host.sql, session.sessionId, bounds.get(first.id)?.fromMessageId ?? first.id);
    // The web history's own byte budget can trim the start of the transcript.
    let next = start === null ? 0 : windows.findIndex((window) => window.afterSeq >= start);
    if (next < 0) return messages;
    const transcript: (SessionMessage | { window: ContextWindow })[] = [];
    for (const message of messages) {
      if (next < windows.length) {
        const folded = bounds.get(message.id);
        const from = rowSeq(this.host.sql, session.sessionId, folded?.fromMessageId ?? message.id);
        while (next < windows.length && from !== null && windows[next].afterSeq < from) transcript.push({ window: windows[next++] });
        const endId = folded?.toMessageId ?? message.id;
        const to = folded ? rowSeq(this.host.sql, session.sessionId, endId) : from;
        transcript.push(message);
        while (next < windows.length && (windows[next].afterMessageId === endId || (to !== null && windows[next].afterSeq <= to))) {
          transcript.push({ window: windows[next++] });
        }
      } else {
        transcript.push(message);
      }
    }
    for (const window of windows.slice(next)) transcript.push({ window });
    return transcript;
  }

  /** Read the stored branch once, keeping the light web projection in memory instead of the SDK's raw messages. */
  private async readWebHistory(): Promise<StoredWebHistory> {
    const lines: WebLine[] = [];
    const taskIds = new Map<string, string[]>();
    let via: WebLine["via"] = null;
    let callTurnId: string | undefined;
    // The task the latest note was about: its card goes with the reply to it.
    let about: string | null = null;
    const messages = this.host.fullHistory ? await this.host.fullHistory()
      : (await this.host.session().getRecentHistory(this.host.hydrationByteBudget())).messages;
    for (const message of await this.withWindowDividers(messages)) {
      if ("window" in message) {
        const { id, at } = message.window;
        lines.push({ id: `window_${id}`, role: "assistant", kind: "window", text: NEW_WINDOW_DIVIDER_TEXT, at, via: null });
        via = null;
        about = null;
        callTurnId = undefined;
        continue;
      }
      const text = textOf(message).trim();
      const meta = message.metadata as { at?: number; messenger?: { messengerId?: string; message?: { createdAt?: string } } } | undefined;
      const sentAt = meta?.messenger?.message?.createdAt;
      const at = meta?.at ?? (sentAt ? new Date(sentAt).getTime() : null);
      if (message.id.startsWith("compaction_")) {
        lines.push({ id: message.id, role: "assistant", kind: "letter", text, at: null, via: null });
        continue;
      }
      if (message.role === "user") {
        callTurnId = undefined;
        about = taskOfNote(text);
        if (about) {
          via = "task";
          continue;
        }
        if (isCheckin(text) || isProactiveCallNote(text)) {
          via = "checkin";
          continue;
        }
        const own = message.metadata as WebSaidMeta | undefined;
        callTurnId = own?.call ? own.callTurnId : undefined;
        via = own?.group ? "group" : meta?.messenger ? (meta.messenger.messengerId === "wecom" ? "wecom" : "telegram") : "web";
        // What a group chat handed it, and its answer, are on the group's page, not in this chat.
        if (via === "group") continue;
        const pictures = message.parts.filter(isPicturePart).length;
        // Pictures that aged out of the conversation before media were kept: only their mark is left.
        const gone = text.match(EVICTED_PICTURE)?.length ?? 0;
        let voice: WebLine["voice"];
        let said = withoutFiles(message).replace(EVICTED_PICTURE, "").replace(REFUSED_PICTURE, "\n[图片被退回]").trim().replace(STAMP_PREFIX, "");
        if (own?.quote) said = said.replace(QUOTE_MARK, "");
        if (own?.sticker) said = said.replace(STICKER_MARK, "");
        said = said
          .replace(VOICE_MARK, (_, length?: string, missed?: string) => {
            voice ??= {
              key: own?.voice?.key ?? null,
              seconds: length ? secondsOf(length) : (own?.voice?.seconds ?? null),
              ...(missed ? { missed: true } : {})
            };
            return "";
          })
          .trim();
        const sticker = own?.sticker ? this.host.stickers().byKey(own.sticker) : null;
        const attached = attachedFiles(message, own?.files);
        lines.push({
          id: message.id,
          role: "user",
          kind: "chat",
          text: [said, ...Array(gone).fill("[图片]")].filter(Boolean).join("\n"),
          at,
          via,
          ...(pictures ? { pictures } : {}),
          ...(attached.length ? { attached } : {}),
          ...(voice ? { voice } : {}),
          ...(callTurnId ? { callTurnId } : {}),
          ...(own?.quote ? { quote: own.quote } : {}),
          ...(own?.sticker ? { stickers: [{ url: `${residentPrefix(this.host.residentId())}/stickers/${own.sticker}`, video: sticker?.video ?? false }] } : {})
        });
        continue;
      }
      if (message.role !== "assistant") continue;
      const activity = activityOf(message.parts);
      const stickers = this.host.stickers().sentStickers(message.parts as never);
      const said = withoutStickerMarks(text);
      if (!said && !activity.length && !stickers) {
        about = null;
        continue;
      }
      // A check-in or a thread's report it passed on says nothing; a group chat's answer was posted there.
      if (((via === "checkin" || via === "task") && said === SKIP) || via === "group") continue;
      if (via === "checkin" && placedProactiveCall(message.parts)) continue;
      const ids = taskIdsOf(message.parts, about);
      if (ids.length) taskIds.set(message.id, ids);
      about = null;
      lines.push({
        id: message.id,
        role: "assistant",
        kind: "chat",
        text: said,
        at,
        via,
        ...(activity.length ? { activity } : {}),
        ...(callTurnId ? { callTurnId } : {}),
        ...(stickers ? { stickers } : {})
      });
    }
    return { lines, taskIds };
  }

  /** Refresh cards and attachments when their stores change, without walking the message branch again. */
  private async projectWebHistory(): Promise<StoredWebView> {
    const read = this.#webHistoryRead ??= this.readWebHistory();
    const { lines, taskIds } = await read.catch((error) => {
      if (this.#webHistoryRead === read) this.#webHistoryRead = null;
      throw error;
    });
    const replies = lines.filter((line) => line.role === "assistant" && line.kind === "chat").map((line) => line.id);
    const media = this.host.media();
    const spoken = media.spokenAllOf(replies);
    const keptIds = lines.filter((line) => line.role === "user" && line.voice?.key).map((line) => line.id);
    for (const [id, voices] of spoken) {
      for (const [index, voice] of voices.entries()) {
        keptIds.push(`${id}#${voice.key}`);
        if (index === 0) keptIds.push(id);
      }
    }
    const kept = media.keptAmong(keptIds);
    const files = this.host.madeFiles().ofReplies(replies);
    const cards = new Map(this.host.tasks().cards([...new Set([...taskIds.values()].flat())])?.map((card) => [card.id, card]));
    const decorated = lines.map((line) => {
      const voices = (spoken.get(line.id) ?? []).map((voice, index) => ({
        ...voice,
        ...(kept.has(`${line.id}#${voice.key}`) || (index === 0 && kept.has(line.id)) ? { kept: true } : {})
      }));
      const voice = voices[0];
      const finishing = voice ? undefined : this.host.voice().getFinishingVoice(line.id);
      const liveVoice = finishing?.live();
      const voicePending = Boolean(finishing);
      const made = files.get(line.id);
      const tasks = taskIds.get(line.id)?.map((id) => cards.get(id)).filter((card) => card !== undefined);
      const isKept = kept.has(line.id) || voices.some(item => item.kept);
      // Her own recordings keep their transcript and any translation by audio key.
      const own = line.role === "user" && line.voice?.key ? media.voiceText(line.voice.key) : null;
      const ownVoice = own && line.voice
        ? { ...line.voice, ...(own.text ? { text: own.text } : {}), ...(own.translation ? { translation: own.translation } : {}) }
        : line.voice;
      const ownChanged = ownVoice !== line.voice;
      if (!voice && !liveVoice && !voicePending && !made && !tasks?.length && !isKept && !ownChanged) return line;
      return {
        ...line,
        ...(voice ? { voice, voices } : {}),
        ...(ownVoice && line.role === "user" ? { voice: ownVoice } : {}),
        ...(liveVoice ? { liveVoice } : {}),
        ...(voicePending ? { voicePending } : {}),
        ...(made ? { files: made } : {}),
        ...(tasks?.length ? { tasks } : {}),
        ...(isKept ? { kept: true as const } : {})
      };
    });
    return { lines: decorated, notices: this.notices() };
  }

  /** The page's stored conversation plus a transient draft. Never edit the shared stored lines. */
  private async webHistory(): Promise<WebLine[]> {
    const projection = this.#webProjection ??= this.projectWebHistory();
    const { lines: stored, notices } = await projection.catch((error) => {
      if (this.#webProjection === projection) this.#webProjection = null;
      throw error;
    });
    const lines = this.#drafts.size ? [...stored] : stored;
    // Only include a running draft when the SDK has not already exposed its assistant row.
    for (const [requestId, draft] of this.#drafts) {
      if (this.host.calls().hasTurnCall(requestId)) continue;
      if (!this.#draftActive?.()) {
        this.#drafts.delete(requestId);
        this.#webTurns.get(requestId)?.speech?.cancel();
        this.webChanged();
        continue;
      }
      if (draft.via === "checkin") continue;
      const finalUser = lines.findLastIndex((line) => line.role === "user");
      const partialIndex = lines.findIndex((line, i) => i > finalUser && line.role === "assistant" && line.kind === "chat");
      const turn = this.#webTurns.get(requestId);
      const voice = turn?.speech?.live();
      const activity = activityOf(draft.parts);
      const text = withoutStickerMarks(textOf({ parts: draft.parts }), true);
      const stickers = this.host.stickers().sentStickers(draft.parts);
      const tasks = this.host.tasks().cards(taskIdsOf(draft.parts, null));
      if (partialIndex >= 0) {
        const partial = { ...lines[partialIndex], pending: true };
        if (activity.length) partial.activity = activity;
        if (voice) partial.liveVoice = voice;
        if (turn?.callTurnId) partial.callTurnId = turn.callTurnId;
        if (text) partial.text = text;
        if (stickers) partial.stickers = stickers;
        if (tasks) partial.tasks = tasks;
        if (turn && (partial.text.trim() || partial.liveVoice || partial.stickers?.length)) turn.exposed = true;
        lines[partialIndex] = partial;
      } else if (text || activity.length || stickers || voice) {
        if (turn && (text.trim() || voice || stickers?.length)) turn.exposed = true;
        lines.push({ id: draft.id, role: "assistant", kind: "chat", text, at: draft.at, via: draft.via, activity, pending: true, ...(voice ? { liveVoice: voice } : {}), ...(turn?.callTurnId ? { callTurnId: turn.callTurnId } : {}), ...(stickers ? { stickers } : {}), ...(tasks ? { tasks } : {}) });
      }
    }
    this.host.calls().touchWebSeen();
    return withNotices(lines, notices);
  }

  /**
   * The search on the web page: messages of hers and its on the current branch whose words contain the query,
   * newest first, the ones a handoff letter folded away included. A page at a time; `next` continues it.
   */
  async webChatSearch(raw: string, before?: number): Promise<{ results: ChatHit[]; next: number | null } | { error: string }> {
    const asked = searchQuery(raw);
    if ("error" in asked) return asked;
    return this.chatHits(asked.query, before, SEARCH_PAGE);
  }

  /**
   * Up to `page` hits for `query`, newest first, before the message at `before` (seq) if given; `next` continues.
   * `skip`: a message left out (the one a turn that searches with find answers, which has the words in it).
   */
  async chatHits(query: string, before: number | undefined, page: number, skip = "", minSeq = 0): Promise<{ results: ChatHit[]; next: number | null }> {
    const sessionId = this.host.session().sessionId;
    const below = before ?? Number.MAX_SAFE_INTEGER;
    const candidates = this.branchRows().filter((row) => row.seq > minSeq && row.seq < below).sort((a, b) => b.seq - a.seq);
    const scanned = candidates.slice(0, SEARCH_SCAN);
    // Long messages keep the rest of their JSON in continuation rows: those are read whole and checked here.
    const found = scanned.length ? this.host.sql<{ id: string; seq: number }>`
      SELECT id, seq FROM cf_agents_session_messages WHERE session_id = ${sessionId}
        AND id IN (SELECT value FROM json_each(${JSON.stringify(scanned.map((row) => row.id))}))
        AND (content_chunks > 0 OR content LIKE ${storedLike(query)} ESCAPE '\\')` : [];
    // Sorted here, not in SQL: SQLite's sort is billed as more rows read.
    found.sort((a, b) => b.seq - a.seq);
    const kept = found.slice(0, SEARCH_ROWS);
    const rows = kept.length ? this.host.sql<{ id: string; seq: number; content: string; chunks: number; created_at: number }>`
      SELECT id, seq, content, content_chunks AS chunks, created_at FROM cf_agents_session_messages
      WHERE session_id = ${sessionId} AND id IN (SELECT value FROM json_each(${JSON.stringify(kept.map((row) => row.id))}))` : [];
    rows.sort((a, b) => b.seq - a.seq);
    const results: ChatHit[] = [];
    for (const row of rows) {
      if (row.id === skip) continue;
      const message = await this.storedMessage(row);
      const line = message && this.plainLine(message, row.created_at);
      const hit = line && hitIn(line, line.search, query);
      if (!hit) continue;
      results.push(hit);
      if (results.length === page) return { results, next: row.seq };
    }
    const next = found.length > SEARCH_ROWS ? kept.at(-1)!.seq : candidates.length > SEARCH_SCAN ? scanned.at(-1)!.seq : null;
    return { results, next };
  }

  /**
   * The current branch, root first: from the resident's own walk (path-cache.ts), or, when that failed, walked
   * here as far back as Sessions reads.
   */
  private branchRows(): { id: string; seq: number }[] {
    const session = this.host.session();
    const walked = walkedBranch(session);
    if (walked) return walked;
    const rows = this.host.sql<{ id: string; seq: number; depth: number }>`
      WITH RECURSIVE path(id, depth) AS (
        SELECT id, 0 FROM cf_agents_session_messages WHERE session_id = ${session.sessionId}
          AND seq = (SELECT MAX(seq) FROM cf_agents_session_messages WHERE session_id = ${session.sessionId})
        UNION ALL
        SELECT m.parent_id, p.depth + 1 FROM path p JOIN cf_agents_session_messages m ON m.session_id = ${session.sessionId} AND m.id = p.id
        WHERE m.parent_id IS NOT NULL AND p.depth < ${SESSIONS_CEILING}
      )
      SELECT p.id, m.seq, p.depth FROM path p JOIN cf_agents_session_messages m ON m.session_id = ${session.sessionId} AND m.id = p.id`;
    return rows.sort((a, b) => b.depth - a.depth);
  }

  /** A hit opened on the web page: the messages around it on the current branch, it marked. */
  async webChatAround(id: string, minSeq = 0): Promise<{ lines: ChatLine[] } | { error: string }> {
    const sessionId = this.host.session().sessionId;
    const path = this.branchRows().filter((row) => row.seq > minSeq);
    const at = path.findIndex((row) => row.id === id);
    if (at < 0) return { error: "这条已经不在现在的聊天里了" };
    // Notes and empty turns are left out, so a few more are read than are shown.
    const ids = path.slice(Math.max(0, at - 3 * AROUND), at + 3 * AROUND + 1).map((row) => row.id);
    const rows = this.host.sql<{ id: string; seq: number; content: string; chunks: number; created_at: number }>`
      SELECT id, seq, content, content_chunks AS chunks, created_at FROM cf_agents_session_messages
      WHERE session_id = ${sessionId} AND id IN (SELECT value FROM json_each(${JSON.stringify(ids)})) ORDER BY seq`;
    const lines: ChatLine[] = [];
    for (const row of rows) {
      const message = await this.storedMessage(row);
      const line = message && this.plainLine(message, row.created_at);
      if (line) lines.push({ id: line.id, role: line.role, text: line.text, at: line.at, ...(row.id === id ? { hit: true as const } : {}) });
    }
    const hit = lines.findIndex((line) => line.hit);
    if (hit < 0) return { error: "这条没有能显示的字" };
    return { lines: lines.slice(Math.max(0, hit - AROUND), hit + AROUND + 1).map((line) => ({ ...line, text: line.text.slice(0, 1500) })) };
  }

  /** A stored message row as the message it holds; one with continuation rows is read through the session. */
  private async storedMessage(row: { id: string; content: string; chunks: number }): Promise<UIMessage | null> {
    if (row.chunks > 0) return ((await this.host.session().getMessage(row.id).catch(() => null)) as UIMessage | null) ?? null;
    try {
      return JSON.parse(row.content) as UIMessage;
    } catch {
      return null;
    }
  }

  /**
   * A message as the search shows it: her words or its, without the marks only the model reads (the time stamp,
   * a quote, a sticker, a voice message), and the text the words are looked for in (chat-search.ts); null for the
   * system's notes, a check-in it passed on and the letters.
   */
  private plainLine(message: UIMessage, createdAt: number): (ChatLine & { search: string }) | null {
    if (message.id.startsWith("compaction_") || (message.role !== "user" && message.role !== "assistant")) return null;
    const parts = message.parts.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : []));
    const text = parts.join("").trim();
    const meta = message.metadata as { at?: number; messenger?: { message?: { createdAt?: string } } } | undefined;
    const sentAt = meta?.messenger?.message?.createdAt;
    const at = meta?.at ?? (sentAt ? new Date(sentAt).getTime() : createdAt);
    if (message.role === "assistant") {
      const said = withoutStickerMarks(text);
      return said && said !== SKIP
        ? { id: message.id, role: "assistant", text: said, at, search: searchable(parts, [SENT_STICKER, PIC_SUMMARY, UNCLOSED_PIC_SUMMARY]) }
        : null;
    }
    if (isNote(text) || isCheckin(text) || taskOfNote(text)) return null;
    const userParts = message.parts.flatMap((part) =>
      part.type === "text" && !pictureKey(part) && !isShareContext(part) && !part.text?.startsWith(ATTACH_MARK) ? [part.text ?? ""] : []
    );
    const said = userParts
      .join("")
      .replace(EVICTED_PICTURE, "[图片]")
      .replace(REFUSED_PICTURE, "[图片被退回]")
      .trim()
      .replace(STAMP_PREFIX, "")
      .replace(GROUP_HEAD, "")
      .replace(QUOTE_MARK, "")
      .replace(STICKER_MARK, "[表情包]")
      .replace(VOICE_MARK, "")
      .trim();
    if (!said) return null;
    const search = searchable(userParts, [EVICTED_PICTURE, REFUSED_PICTURE, STAMP_PREFIX, GROUP_HEAD, QUOTE_MARK, STICKER_MARK, VOICE_MARK]);
    return { id: message.id, role: "user", text: said, at, search };
  }

  /** The web page's own notices, oldest first: a few weeks of them. */
  private notices(): { id: string; at: number; text: string }[] {
    this.host.sql`CREATE TABLE IF NOT EXISTS res_web_notices (at INTEGER NOT NULL, text TEXT NOT NULL)`;
    return this.host.sql<{ rowid: number; at: number; text: string }>`SELECT rowid, at, text FROM res_web_notices ORDER BY at`.map((row) => ({
      id: `notice_${row.rowid}`,
      at: row.at,
      text: row.text
    }));
  }

  addNotice(text: string): void {
    this.notices();
    this.host.sql`INSERT INTO res_web_notices (at, text) VALUES (${Date.now()}, ${text})`;
    this.host.sql`DELETE FROM res_web_notices WHERE at < ${Date.now() - 30 * 86400_000} OR rowid NOT IN (SELECT rowid FROM res_web_notices ORDER BY at DESC LIMIT 50)`;
    this.webChanged();
  }

  // ---- The web poll's version and its two cached views ----
  // Only a stored message or sticker change invalidates the branch projection. Other writes refresh its cards,
  // attachments and notices. Draft text is always added live. A new instance gets a fresh version and cold caches.

  #webBoot = crypto.randomUUID().slice(0, 8);
  #webRev = 0;
  #webHistoryRead: Promise<StoredWebHistory> | null = null;
  #webProjection: Promise<StoredWebView> | null = null;

  /** Something the web page shows has changed. */
  webChanged(): void {
    this.#webRev += 1;
    this.#webProjection = null;
  }

  webHistoryChanged(): void {
    this.#webHistoryRead = null;
    this.webChanged();
  }

  /**
   * The sql tag for a store the web page shows from (tasks, voices): a write that changes a row changes the version.
   * One that changes none does not: every look reads the waiting list, whose reads first clear out old rows, and
   * counting those would give every look a new version, so the page would never get `same` back (webLook).
   */
  sqlShownOnWeb(changed = () => this.webChanged()): Sql {
    return (strings, ...values) => {
      if (!/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(strings[0])) return this.host.sql(strings, ...values) as never;
      const query = strings.reduce((text, part, i) => text + part + (i < values.length ? "?" : ""), "");
      const cursor = this.host.execSql(query, values as SqlStorageValue[]);
      const rows = cursor.toArray();
      if (cursor.rowsWritten > 0) changed();
      return rows as never;
    };
  }

  /**
   * Return `same` for an unchanged version without a live draft. A draft is overlaid on the cached conversation.
   */
  async webLook(since: string | null): Promise<({ data: WebLine[]; rev: string } | { same: true; rev: string }) & { turn: ChatTurn | null; permissions: ReturnType<typeof chatPermissions>; waiting: ReturnType<MachineService["webWaiting"]>; voiceDesign: WebVoiceDesign | null; incomingCall: IncomingCallView | null }> {
    const now = Date.now();
    const calls = this.host.calls();
    calls.noteWebSeen(now);
    await calls.expireOverdueProactiveCalls(now);
    const waiting = this.host.machine().webWaiting();
    const permissions = chatPermissions(waiting.items);
    const voiceDesign = this.host.voiceDesign().view();
    const incomingCall = calls.incoming(now);
    const rev = `${this.#webBoot}.${this.#webRev}`;
    const turn = this.host.chatTurn();
    if (since && since === rev && !this.#drafts.size) {
      return { same: true, rev, turn, permissions, waiting, voiceDesign, incomingCall };
    }
    return { data: await this.webHistory(), rev, turn, permissions, waiting, voiceDesign, incomingCall };
  }
}
