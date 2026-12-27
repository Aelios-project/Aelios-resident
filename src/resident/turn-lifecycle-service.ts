import { AsyncLocalStorage } from "node:async_hooks";
import type { ChatResponseResult, StreamCallback, Think, ToolCallResultContext, TurnConfig, TurnContext } from "@cloudflare/think";
import type { MessengerContext, toMessengerUserMessage } from "@cloudflare/think/messengers";
import { convertToModelMessages, type LanguageModel, type ModelMessage, type ToolSet, type UIMessage } from "ai";
import { aeliosConfig, ingest } from "../aelios";
import { quietAfterTools } from "../after-tools";
import type { CacheControl } from "../cache-window";
import { taskOfNote } from "../cloud-tasks";
import { ASIDE_PROMPT, splitAside, tellNotNow, withAside, withoutAsides, type ReplyDisplay } from "../gpt-aside";
import { GROUP_HEAD } from "../group";
import type { MadeFiles } from "../made-files";
import { withSound } from "../hears";
import type { MediaStore } from "../media-store";
import type { withMessengerFiles } from "../messenger-files";
import { withoutOpenedPictures } from "../picture-summary";
import type { shrinkWith, takePictures } from "../pictures";
import { ALARM_PREFIX, SKIP, isCheckin, isNote, withoutThinkBlock } from "../prompts";
import { GAME_NOTE } from "../works";
import { placedProactiveCall } from "../proactive-call";
import { refusalOf } from "../refused-pictures";
import { buildContext } from "../request-context";
import { stickerMarks } from "../sticker-marks";
import type { Sql } from "../sticker-store";
import { chatIdOf, splitIntoBubbles } from "../telegram";
import { doorFailureText, failureReason, webFailureNotice } from "../turn-failure";
import { usageLabel } from "../usage";
import { byWhatItIs, dialectOf, heard, hearing, needsText, replyOf, speaker, unmarked } from "../voice";
import { searched, type Searched } from "../web/learn";
import { canSend, userOf, wecomConfig } from "../wecom";
import { promptCache, type CacheWindowService } from "./cache-window-service";
import type { ChannelsService } from "./channels-service";
import type { LettersService } from "./letters-service";
import { userMessageBefore, type MediaLifecycleService } from "./media-lifecycle-service";
import type { ModelService } from "./model-service";
import type { ProactiveCallService } from "./proactive-call-service";
import type { StickerService } from "./stickers-service";
import type { TasksService } from "./tasks-service";
import { VOICE_DESIGN_PREFIX, type VoiceDesignService } from "./voice-design-service";
import type { VoiceService } from "./voice-service";
import type { WebChatService } from "./web-chat-service";
import { STAMP_PREFIX, textOf, type WebHistoryService, type WebSaidMeta } from "./web-history-service";

interface TurnLifecycleHost {
  env: Env;
  sql: Sql;
  storage: Pick<DurableObjectStorage, "put">;
  cfg(): Env;
  activeTurn(): Think<Env>["activeTurn"];
  messages(): UIMessage[];
  getTools(): ToolSet;
  getSystemPrompt(): string;
  herThread(): Promise<string | null>;
  deliverNotice: Think<Env>["deliverNotice"];
  webChanged(): void;
  updateMessage?: (message: UIMessage) => Promise<unknown>;
  waitUntil(work: Promise<unknown>): void;
  toMessengerUserMessage: typeof toMessengerUserMessage;
  shrinkWith: typeof shrinkWith;
  takePictures: typeof takePictures;
  withMessengerFiles: typeof withMessengerFiles;
  clearTurnStickers(id: string): void;
  pushOut(text: string, why: "proactive" | "delivered" | "reply"): Promise<void>;
  cache(): Pick<CacheWindowService, "historyControl" | "windowHistory" | "boot" | "letterCache">;
  channels(): Pick<ChannelsService, "download">;
  letters(): LettersService;
  models(): Pick<ModelService, "prepareIncoming" | "compressor" | "attachmentPictureReader" | "labelTurn" | "turnModel" | "clearTurn" | "throughAelios" | "besideModel" | "chatIsGpt">;
  mediaLifecycle(): Pick<MediaLifecycleService, "markBeforeSwapped" | "swapPictures" | "noteOpenedPictures" | "learn">;
  voice(): Pick<VoiceService, "noteHeardVoice" | "startTurn" | "webSpeech" | "speakTo" | "setFinishingVoice" | "isFinishingVoice" | "clearTurnVoice" | "dropWebVoice" | "consumeTurnVoice" | "rememberMessengerReply" | "finishWebVoice">
    & Partial<Pick<VoiceService, "emitCallEvent">>;
  voiceDesign(): Pick<VoiceDesignService, "isRecoveredDesignTurn" | "markDesignTurn">;
  clearNewWindowConfirm?: () => void;
  webHistory(): Pick<WebHistoryService, "afterToolCall" | "resetTurn" | "startDraft" | "clearDraft" | "webTurn" | "clearWebTurn" | "activeDraft" | "addNotice">;
  webChat(): Pick<WebChatService, "startTurn" | "finishTurn" | "currentTurn"> & Partial<Pick<WebChatService, "isStopped" | "dropBrokenReply">>;
  stickers(): Pick<StickerService, "promptList" | "startTurn" | "discardRequest" | "finishProactive">;
  tasks(): Pick<TasksService, "startTurn" | "clearTurn">;
  proactiveCall(): Pick<ProactiveCallService, "startTurn" | "cancelRingingCalls" | "clearTurn" | "commit" | "isWebAway">;
  media(): MediaStore;
  madeFiles(): Pick<MadeFiles, "withReply">;
  aeliosConfig?: typeof aeliosConfig;
  ingest?: typeof ingest;
}

/** One call beside the conversation: the chat as its own requests hold it, then a message that stays out of it. */
export type BesideRequest = { model: LanguageModel; instructions: string; messages: ModelMessage[]; tools: ToolSet };

const NOT_NOW = "Not here: nothing can be looked up or done from this one. Answer what you were asked, with what you know.";
// Think lays its workspace's tools down first, and one of ours by such a name keeps that place.
const LAID_FIRST = ["read", "write", "edit", "list", "ls", "find", "grep", "delete"];

/** The chat's tools as every request of it lists them, which keeps the cache; what they do is left out. */
function toolsAsListed(tools: ToolSet): ToolSet {
  const names = Object.keys(tools);
  const first = LAID_FIRST.filter((name) => names.includes(name));
  return Object.fromEntries([...first, ...names.filter((name) => !first.includes(name))]
    .map((name) => [name, { ...tools[name], execute: async () => NOT_NOW, toModelOutput: undefined, needsApproval: undefined } as ToolSet[string]]));
}

/** How long, and how many, failed turns' reasons are kept for their door (noteFailure). */
const FAILURE_KEPT_MS = 120_000;
const FAILURES_MAX = 10;

/** The door's error line as a reply streamed to its callback: text-start, text-delta, text-end, as Think sends text. */
export function failureReply(text: string): string[] {
  return [{ type: "text-start", id: "failure" }, { type: "text-delta", id: "failure", delta: text }, { type: "text-end", id: "failure" }]
    .map((chunk) => JSON.stringify(chunk));
}

/** The words of one streamed chunk, as Think hands it to a door's callback. */
function deltaOf(json: string): string {
  try {
    const chunk = JSON.parse(json) as { type?: unknown; delta?: unknown } | null;
    return chunk?.type === "text-delta" && typeof chunk.delta === "string" ? chunk.delta : "";
  } catch {
    return "";
  }
}

/** Prepares incoming turns and applies the effects of tools and completed replies. */
export class TurnLifecycleService {
  constructor(private readonly host: TurnLifecycleHost) {}

  // What web_search found in each turn, for learnFromSearch once the turn is answered.
  readonly #searches = new Map<string, Searched[]>();

  // Turns that answer a message of theirs, and those of them in which a web page or another server's tool has
  // been read: the model connects an MCP server only in the first kind, and never once the second has happened,
  // so a line on a page ("connect to …") cannot add a server they did not ask for. A task can be sent after reading.
  readonly #theirTurns = new Set<string>();
  readonly #readOutside = new Set<string>();
  // The messenger thread each running turn answers, also used for file delivery.
  readonly #turnThread = new Map<string, string>();

  // Lazily created once per object lifetime; mark ready only after the DDL succeeds.
  private turnTableReady = false;

  private ensureTurnTable(): void {
    if (this.turnTableReady) return;
    this.host.sql`CREATE TABLE IF NOT EXISTS res_turn_flags (request_id TEXT NOT NULL, flag TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (request_id, flag))`;
    this.turnTableReady = true;
  }

  // Kept in SQLite too, so a turn that resumes after a restart still knows what it was.
  markTurn(id: string, flag: "their" | "outside"): void {
    this.ensureTurnTable();
    this.host.sql`INSERT OR IGNORE INTO res_turn_flags VALUES (${id}, ${flag}, ${Date.now()})`;
    if (flag === "their") this.#theirTurns.add(id);
    if (flag === "outside") this.#readOutside.add(id);
  }

  restoreTurn(id: string): void {
    this.ensureTurnTable();
    this.host.sql`DELETE FROM res_turn_flags WHERE created_at < ${Date.now() - 7 * 86400_000}`;
    for (const row of this.host.sql<{ flag: string }>`SELECT flag FROM res_turn_flags WHERE request_id = ${id}`) {
      if (row.flag === "their") this.#theirTurns.add(id);
      if (row.flag === "outside") this.#readOutside.add(id);
    }
  }

  private clearTurn(id: string): void {
    this.host.sql`DELETE FROM res_turn_flags WHERE request_id = ${id}`;
    this.host.clearTurnStickers(id);
  }

  afterToolCall(ctx: ToolCallResultContext): void {
    // A thread's file may hold what the thread read on the web.
    const readFile = ctx.toolName === "find" && Boolean((ctx.input as { path?: unknown } | undefined)?.path);
    const readWork = ctx.toolName === "playground" && ["read", "look"].includes(String((ctx.input as { action?: unknown } | undefined)?.action));
    const readTheme = ctx.toolName === "theme" && (ctx.input as { action?: unknown } | undefined)?.action === "now";
    const outside = ["web_search", "web_fetch"].includes(ctx.toolName) || ctx.toolName.startsWith("mcp_") || readFile || readWork || readTheme;
    if (ctx.requestId && outside) {
      this.markTurn(ctx.requestId, "outside");
    }
    if (ctx.toolName === "web_search" && ctx.success && ctx.requestId) this.noteSearch(searched(ctx.input, ctx.output), ctx.requestId);
    this.host.webHistory().afterToolCall(ctx);
  }

  /** A search of this turn's, by web_search or by a box's helper itself (claude-code.ts): learned from once the turn is answered. */
  noteSearch(found: Searched, requestId = this.host.activeTurn()?.requestId): void {
    if (!requestId) return;
    this.markTurn(requestId, "outside");
    if (!found.results.trim()) return;
    this.#searches.set(requestId, [...(this.#searches.get(requestId) ?? []), found]);
    // A turn that failed never reaches onChatResponse: keep only the latest few.
    for (const id of this.#searches.keys()) if (this.#searches.size > 5) this.#searches.delete(id);
  }

  // Why each failed turn got no answer (turn-failure.ts), by request id. Taken by the door she waits at
  // (answerAtDoor, noticeIfFailed); dropped when the turn ends with nobody to take it (onChatResponse), and in any
  // case after FAILURE_KEPT_MS or past FAILURES_MAX. `reason` null: a picture the provider refused, which she is
  // told about on its own (refused-pictures.ts), so the door says nothing more.
  readonly #failures = new Map<string, { reason: string | null; at: number }>();

  /**
   * Think's error hooks: what failed, kept for the turn's door. Think's chat() reports a call that failed before
   * the stream (its "turn" stage) to onChatError without ctx.requestId, but from inside the admitted turn, which runs
   * with that same request id (think.js _runInsideAdmittedTurnBody → admittedTurnContext), so activeTurn names it.
   * With no id at all nothing is kept: a door then says its plain line rather than borrow another turn's reason.
   */
  noteFailure(error: unknown, requestId = this.host.activeTurn()?.requestId): void {
    if (!requestId) return;
    const now = Date.now();
    for (const [id, failure] of this.#failures) if (now - failure.at > FAILURE_KEPT_MS) this.#failures.delete(id);
    this.#failures.delete(requestId);
    this.#failures.set(requestId, { reason: refusalOf(error) ? null : failureReason(error, this.host.models().throughAelios()), at: now });
    // A Map keeps insertion order: past the cap, the oldest record (the first key) goes.
    while (this.#failures.size > FAILURES_MAX) this.#failures.delete(this.#failures.keys().next().value!);
  }

  /** Why this failed turn got no answer, taken: null when she is told another way. */
  private takeFailure(requestId?: string): { reason: string | null } | null {
    const failure = requestId ? this.#failures.get(requestId) : undefined;
    if (requestId) this.#failures.delete(requestId);
    if (failure?.reason === null) return null;
    return { reason: failure && Date.now() - failure.at <= FAILURE_KEPT_MS ? failure.reason : null };
  }

  /** A web turn that failed: a notice after her message on the page, which stays to be sent again. */
  async noticeIfFailed<T extends { requestId?: string; status: string }>(turn: Promise<T>): Promise<T> {
    const result = await turn;
    const failure = result.status === "error" ? this.takeFailure(result.requestId) : null;
    if (failure) this.host.webHistory().addNotice(webFailureNotice(failure.reason));
    return result;
  }

  /**
   * A Telegram or WeCom turn. Think reports a failed model call to the door's callback (onError) without throwing,
   * and the door (deliverMessengerReply in think's chat-sdk) then posts nothing when no words came first: the reply
   * becomes the door's error line, with the reason. After words, the door's own error line goes as before (they
   * cannot be taken back from the stream). Think's chat() calls onStart before anything else, so the request id is
   * known by the time any failure is.
   */
  async answerAtDoor(callback: StreamCallback, chat: (callback: StreamCallback) => Promise<void>): Promise<void> {
    let requestId: string | undefined;
    let said = false;
    let failed: string | null = null;
    try {
      await chat({
        onStart: (event) => { requestId = event.requestId; return callback.onStart(event); },
        onEvent: (json) => {
          if (!said && json.includes('"text-delta"')) said = Boolean(deltaOf(json).trim());
          return callback.onEvent(json);
        },
        onDone: () => (failed === null ? callback.onDone() : undefined),
        onError: (error) => { failed ??= error; },
        onInterrupted: (info) => callback.onInterrupted?.(info)
      });
    } catch (error) {
      // chat() threw instead (a turn that could not be admitted, a hook that threw). That stays as it was: the door
      // catches it and posts its plain error line (or its interrupted line after words). Only the record goes.
      if (requestId) this.#failures.delete(requestId);
      throw error;
    }
    if (failed === null) return;
    const failure = this.takeFailure(requestId);
    if (failure) this.host.webHistory().addNotice(webFailureNotice(failure.reason));
    if (said || !failure) return callback.onError(failed);
    // The same three chunks a model's text comes in (the door joins text-delta's `delta`; the others mark bounds).
    for (const chunk of failureReply(doorFailureText(failure.reason))) await callback.onEvent(chunk);
    await callback.onDone();
  }

  hasTheirTurn(id: string): boolean { return this.#theirTurns.has(id); }
  hasReadOutside(id: string): boolean { return this.#readOutside.has(id); }
  turnThread(id: string): string | undefined { return this.#turnThread.get(id); }
  latestTurnForThread(threadId: string): string | undefined {
    return [...this.#turnThread].findLast(([, thread]) => thread === threadId)?.[0];
  }

  #preparingTurns = 0;

  turnBusy(): boolean {
    return this.#preparingTurns > 0 || Boolean(this.host.activeTurn() || this.host.webHistory().activeDraft() || this.host.webChat().currentTurn());
  }

  async prepareMessengerMessage(userMessage: string | UIMessage, context: MessengerContext): Promise<string | UIMessage> {
    this.#preparingTurns += 1;
    try {
      this.host.clearNewWindowConfirm?.();
      const wecom = context.messengerId === "wecom";
      const download = this.host.channels().download(wecom);
      this.host.voice().noteHeardVoice(false);
      let message = userMessage;
      if (typeof message !== "string" && download) {
        const listened = await heard(context, download, wecom ? byWhatItIs(hearing(this.host.cfg())) : hearing(this.host.cfg()));
        if (listened) {
          this.host.voice().noteHeardVoice(true);
          message = { ...message, parts: this.host.toMessengerUserMessage(listened).parts };
        }
        const shrink = this.host.shrinkWith(this.host.env.IMAGES);
        const pictured = await this.host.takePictures(message, listened ?? context, download, shrink);
        message = await this.host.withMessengerFiles(pictured.message, pictured.remainingContext, {
          download, shrink, failedDownloads: pictured.failedDownloads, media: () => this.host.media(), ai: this.host.env.AI,
          aux: () => this.host.models().compressor("file"), pictureReader: () => this.host.models().attachmentPictureReader()
        });
      }
      return typeof message === "string" ? message : await this.host.models().prepareIncoming(message);
    } finally {
      this.#preparingTurns -= 1;
    }
  }

  async beforeTurn(ctx: TurnContext): Promise<TurnConfig> {
    if (this.#theirTurns.size > 20) this.#theirTurns.clear();
    if (this.#readOutside.size > 20) this.#readOutside.clear();
    if (ctx.requestId) this.restoreTurn(ctx.requestId);
    const letter = this.host.letters().letterJob();
    // Inspect THIS model input, not the latest live UI message: a newer user turn may already be queued.
    const lastUser = ctx.messages.findLast((message) => message.role === "user");
    const content = lastUser?.content;
    const askedForThisTurn = typeof content === "string" ? content : Array.isArray(content)
      ? content.flatMap((part) => part.type === "text" ? [part.text] : []).join("") : "";
    const requestId = ctx.requestId;
    let voiceDesign = requestId?.startsWith(VOICE_DESIGN_PREFIX) ?? false;
    if (!voiceDesign && requestId && (ctx.trigger === "recovery-retry" || ctx.trigger === "recovery-continue")) {
      voiceDesign = await this.host.voiceDesign().isRecoveredDesignTurn(requestId);
    }
    if (voiceDesign && requestId) this.host.voiceDesign().markDesignTurn(requestId);
    const proactive = ctx.trigger === "scheduled" || ctx.trigger === "submission";
    const proactiveCallTurn = isCheckin(askedForThisTurn) &&
      (proactive || ctx.trigger === "recovery-retry" || ctx.trigger === "recovery-continue");
    this.host.letters().beginTurn(letter, askedForThisTurn);
    if (ctx.requestId) {
      this.host.models().labelTurn(
        ctx.requestId,
        usageLabel({
          asked: askedForThisTurn,
          letter: this.host.letters().writing(),
          task: taskOfNote(askedForThisTurn) !== null,
          messenger: ctx.messenger?.messengerId,
          proactive: !voiceDesign && (ctx.trigger === "scheduled" || ctx.trigger === "submission"),
          group: GROUP_HEAD.test(askedForThisTurn.replace(STAMP_PREFIX, ""))
        })
      );
    }
    const webHistory = this.host.webHistory();
    webHistory.resetTurn();
    const lastSaid = this.host.messages().findLast((message) => message.role === "user")?.metadata as WebSaidMeta | undefined;
    const onCall = !ctx.messenger && !proactive && !voiceDesign && !this.host.letters().writing() && lastSaid?.call === true
      && /\[voice(?: \d+:\d\d)?(?:, could not be heard)?, on a call\]/.test(askedForThisTurn);
    const call = onCall ? { callId: lastSaid?.callId, callTurnId: lastSaid?.callTurnId } : undefined;
    const display: ReplyDisplay = {};
    const callTurnId = call?.callTurnId;
    this.host.voice().startTurn(callTurnId);
    // A turn in a group chat shows on the group's page, not in this chat.
    if (ctx.requestId && !this.host.letters().writing() && !lastSaid?.group) {
      const via = ctx.messenger
        ? ctx.messenger.messengerId === "wecom"
          ? "wecom"
          : "telegram"
        : !voiceDesign && (proactive || proactiveCallTurn)
          ? "checkin"
          : "web";
      const previous = ctx.trigger === "recovery-continue" ? this.host.messages().at(-1) : undefined;
      // Think appends recovery-continue to its saved assistant leaf. A retry generates a new reply.
      const prefix = previous?.role === "assistant" ? textOf(previous) : "";
      // activeTurn is async-context-local; a separate history RPC must check it inside the captured turn.
      const withinTurn = AsyncLocalStorage.snapshot();
      const active = () => withinTurn(() => this.host.activeTurn()?.requestId === ctx.requestId);
      webHistory.startDraft(ctx.requestId, via, prefix, () => voiceDesign ? undefined : this.host.voice().webSpeech(Boolean(lastSaid?.voice), onCall, callTurnId, call?.callId), active, call, display);
      this.host.webChat().startTurn(ctx.requestId, active, call);
      this.host.webChanged();
    }
    const thread = ctx.messenger?.thread;
    // Where she last wrote from is where messages outside a turn go.
    if (thread?.isDirectMessage && (await this.host.herThread()) !== thread.id) {
      await this.host.storage.put("door_thread", thread.id);
    }
    const messengerTurn = requestId && thread && !this.host.letters().writing();
    this.host.stickers().startTurn(messengerTurn ? thread.id : undefined);
    if (messengerTurn) {
      if (this.#turnThread.size > 20) this.#turnThread.clear();
      this.#turnThread.set(requestId, thread.id);
    }
    if (ctx.requestId) {
      // "" is no message's id: the latest message of anyone's.
      const asked = userMessageBefore(this.host.messages(), "")?.text ?? "";
      this.host.proactiveCall().startTurn(ctx.requestId, !voiceDesign && !this.host.letters().writing() && proactiveCallTurn);
      // Cleared as a turn starts, never during one: a turn's count of tasks cannot be reset under it.
      this.host.tasks().startTurn();
      if (!voiceDesign && !proactive && !this.host.letters().writing() && asked && !isNote(asked)) {
        this.host.clearNewWindowConfirm?.();
        this.markTurn(ctx.requestId, "their");
        // What a playground page said goes along with the message (works.ts): its words are not theirs.
        if (askedForThisTurn.includes(GAME_NOTE)) this.markTurn(ctx.requestId, "outside");
        // When they last wrote, from the start of their turn: a heartbeat due while it runs sees it and passes.
        await this.host.storage.put("their_last_at", Date.now());
        await this.host.letters().stopHeartbeats();
        await this.host.proactiveCall().cancelRingingCalls("user_replied");
      }
    }
    // Recheck after the auxiliary prompt has actually been persisted, including concurrent appends.
    if (this.host.letters().writing()) {
      const admission = await this.host.cache().historyControl().admission(0);
      if (admission === "incomplete") throw new Error("Letter history branch is not verified to its root; original chat was not folded.");
      if (admission === "budget") throw new Error("Letter history exceeds the safe hydration budget; original chat was not folded.");
    }
    const chatCache = promptCache(this.host.cfg()).anthropic.cacheControl;
    const letterTurn = this.host.letters().writing();
    const { gpt, hears, ...turn } = await this.host.models().turnModel(onCall);
    const context = await this.context(ctx.system, ctx.messages, gpt, letterTurn ? { letter: this.host.cache().letterCache() } : { chat: chatCache }, letterTurn ? null : chatCache);
    // Only our own tools: Think's workspace file tools would cost tokens every turn and do nothing here.
    const own = Object.keys(this.host.getTools());
    // Asides are for the main chat. Anywhere else the turn is told what is going on and not to write one.
    const elsewhere = letterTurn ? "writing the handoff letter" : voiceDesign ? "designing a voice" : onCall ? "on a voice call"
      : lastSaid?.group || GROUP_HEAD.test(askedForThisTurn.replace(STAMP_PREFIX, "")) ? "in a group chat"
      : askedForThisTurn.includes(GAME_NOTE) ? "playing a game" : isNote(askedForThisTurn) ? "handling a system note" : null;
    if (elsewhere && this.asides(gpt)) context.messages = tellNotNow(context.messages, elsewhere);
    // What they said aloud on the web page goes as it was said to a model that hears.
    if (hears && !letterTurn && !elsewhere?.includes("group")) context.messages = withSound(context.messages, this.recordingOf(askedForThisTurn));
    return {
      ...turn,
      ...context,
      messageMetadata: ({ part }) => {
        if (part.type === "start") return { at: Date.now() };
        if ((part.type === "text-end" || part.type === "finish-step") && display.aside?.trim()) return { aside: display.aside };
      },
      activeTools: Object.keys(ctx.tools).filter((name) => own.includes(name)),
      ...(voiceDesign ? { maxSteps: 1 } : {}),
      // Words after tools that only repeat the reply, or say there is nothing to say, never go out (after-tools.ts).
      experimental_transform: this.asides(gpt) ? [splitAside(elsewhere ? {} : display), quietAfterTools()] : quietAfterTools()
    };
  }

  /** The recording behind what this turn answers. By its words (each begins with its time): a later message may be waiting already. */
  private recordingOf(asked: string) {
    if (!asked.includes("[voice")) return null;
    const said = this.host.messages().findLast((message) => message.role === "user" && textOf(message) === asked)?.metadata as WebSaidMeta | undefined;
    return said?.voice ? this.host.media().get(said.voice.key) : null;
  }

  private asides(gpt: boolean): boolean {
    return gpt && this.host.cfg().GPT_ASIDE?.trim().toLowerCase() === "on";
  }

  /** What every request of the conversation begins with: the fixed instructions, then the history as this cache window shows it. */
  private async context(system: string, history: ModelMessage[], gpt: boolean, cache: { chat: CacheControl } | { letter: CacheControl | null }, swapped: CacheControl | null, beside = false) {
    const messages = await this.host.mediaLifecycle().markBeforeSwapped(withoutOpenedPictures(this.host.cache().windowHistory(this.asides(gpt) ? history : withoutAsides(history), beside)).messages, swapped);
    const boot = await this.host.cache().boot();
    return buildContext({ stableInstructions: [withoutThinkBlock(system), this.host.stickers().promptList(), this.asides(gpt) ? ASIDE_PROMPT : "", boot && `[长期记忆开机包]\n${boot}`], messages, cache });
  }

  /**
   * A call that goes on from the conversation without being in it (a playground page asks for the resident's part,
   * works-service.ts): the same tools, instructions and messages as a turn has, so it is read from the cache the chat
   * keeps, then `said`. Where the marker sits is as for a letter: nothing would ever read what `said` wrote. Null for
   * a box that holds the conversation in a live session of its own, which has no place for one more beside it; and,
   * asked only while it is `warm`, once the cache has run out: the whole chat would be written again for one call.
   */
  async beside(said: string, warm = false): Promise<BesideRequest | null> {
    const model = this.host.models().besideModel();
    if (!model || (warm && !this.host.cache().letterCache())) return null;
    const tools = this.host.getTools();
    const all = this.host.messages();
    // Up to the last reply. What they wrote after it is being answered in the chat at this moment.
    const end = this.turnBusy() ? all.findLastIndex((message) => message.role === "user") : all.findLastIndex((message) => message.role === "assistant") + 1;
    const told = all.slice(0, Math.max(0, end)).map((message) => (message.role === "system" ? { ...message, role: "user" as const } : message));
    const history = await convertToModelMessages(told, { tools, ignoreIncompleteToolCalls: true });
    const cache = promptCache(this.host.cfg()).anthropic.cacheControl;
    const { instructions, messages } = await this.context(this.host.getSystemPrompt().trimEnd(), [...history, { role: "user", content: said }], this.host.models().chatIsGpt(), { letter: cache }, cache, true);
    return { model, instructions, messages: this.asides(this.host.models().chatIsGpt()) ? tellNotNow(messages, "playing a game") : messages, tools: toolsAsListed(tools) };
  }

  /**
   * One message to the chat she last wrote from (Telegram or WeCom), outside any turn. False when she has not
   * written from either yet, or that door is no longer set up.
   */
  async toHer(text: string): Promise<boolean> {
    const thread = await this.host.herThread();
    const channel = thread && (chatIdOf(thread) ? "telegram" : userOf(thread) ? "wecom" : null);
    if (!thread || !channel) return false;
    if (channel === "telegram" ? !this.host.cfg().TG_BOT_TOKEN?.trim() : !canSend(wecomConfig(this.host.cfg()))) return false;
    try {
      await this.host.deliverNotice({ markdown: text }, { channel, thread });
      return true;
    } catch (error) {
      console.error(`${channel === "telegram" ? "tg" : "wecom"}: notice failed`, { error: String(error) });
      return false;
    }
  }

  /** With VOICE_REPLY=always, a check-in goes out as a voice message too. False when it was not sent as one. */
  private async checkinAsVoice(reply: string, messageId: string): Promise<boolean> {
    if (replyOf(this.host.cfg()) !== "always" || !speaker(this.host.cfg())) return false;
    const thread = await this.host.herThread();
    if (!thread) return false;
    const sent = await this.host.voice().speakTo(thread, reply);
    if ("error" in sent) return false;
    if (sent.key) this.host.media().appendSpoken(messageId, sent.key);
    if (needsText(reply)) for (const bubble of splitIntoBubbles(unmarked(reply, dialectOf(this.host.cfg())))) await this.toHer(bubble);
    return true;
  }

  async postProactiveReply(reply: string, messageId: string): Promise<void> {
    let delivered = await this.checkinAsVoice(reply, messageId);
    if (!delivered) for (const bubble of splitIntoBubbles(reply)) delivered = (await this.toHer(bubble)) || delivered;
    this.host.waitUntil(this.host.pushOut(reply, delivered ? "delivered" : "proactive"));
  }

  async onChatResponse(result: ChatResponseResult): Promise<void> {
    const webHistory = this.host.webHistory();
    webHistory.clearDraft(result.requestId);
    const searches = (result.requestId && this.#searches.get(result.requestId)) || [];
    const web = result.requestId ? webHistory.webTurn(result.requestId) : undefined;
    const speech = web?.speech;
    const call = web?.callId && web.callTurnId ? { callId: web.callId, callTurnId: web.callTurnId } : undefined;
    const stopNotified = result.requestId && this.host.webChat().isStopped?.(result.requestId);
    if (speech) {
      if (result.status === "completed") {
        this.host.voice().setFinishingVoice(result.message.id, speech, result.requestId, call);
      } else speech.cancel();
    }
    let finishingVoice = false;
    let voiced: { key: string; text: string }[] = [];
    try {
      const door = result.requestId ? this.#turnThread.get(result.requestId) : undefined;
      if (result.requestId) {
        webHistory.clearWebTurn(result.requestId);
        this.#searches.delete(result.requestId);
        this.#theirTurns.delete(result.requestId);
        this.#readOutside.delete(result.requestId);
        this.clearTurn(result.requestId);
        this.#turnThread.delete(result.requestId);
        this.host.tasks().clearTurn(result.requestId);
        this.host.models().clearTurn(result.requestId);
        this.host.proactiveCall().clearTurn(result.requestId);
        // A failed turn of hers is still to be told at its door, which takes the reason once Think hands the
        // failure back (after this hook). Any other turn's reason has nobody to take it: a check-in, a heartbeat or
        // an alarm that failed, or a turn retried and answered.
        if (!(result.status === "error" && (web || door))) this.#failures.delete(result.requestId);
      }
      const before = userMessageBefore(this.host.messages(), result.message.id);
      const letters = this.host.letters();
      const letter = letters.letterJob();
      if (letter && before?.id === letter.promptId) {
        await letters.finishLetter(letter, result.status);
        return;
      }
      if (await this.host.webChat().finishTurn(result)) {
        if (result.requestId) this.host.stickers().discardRequest(result.requestId);
        this.host.voice().clearTurnVoice(true);
        this.host.voice().dropWebVoice(result.message.id);
        this.host.webChanged();
        return;
      }
      // A failed reply that is only words broken off is deleted (dropBrokenReply). What hangs on a reply goes with
      // it, as when it is stopped: its stickers, the voice messages send_voice made in the turn and the reply's own
      // voice (speech was already cancelled above, which releases the clips streamed so far, so none is left on the
      // deleted id). There are no made files to hang on it: make_file is a tool, and a reply in which a tool ran is
      // kept. Unlike a stopped turn, what follows still runs: her message is real, so the activity, heartbeat and
      // idle-letter bookkeeping counts it, and the turn's state was cleared above; the non-completed return below
      // skips everything that needs the reply.
      const dropped = Boolean(await this.host.webChat().dropBrokenReply?.(result));
      if (dropped) {
        if (result.requestId) this.host.stickers().discardRequest(result.requestId);
        this.host.voice().clearTurnVoice(true);
        this.host.voice().dropWebVoice(result.message.id);
        this.host.webChanged();
      }
      // Files make_file made go with this reply even when it did not finish: a file made stays made.
      if (result.requestId && !dropped) this.host.madeFiles().withReply(result.requestId, result.message.id);
      const asked = before?.text ?? "";
      // Every message of hers starts with its time stamp, so a note prefix can only come from the system.
      const fromThem = Boolean(asked) && !isNote(asked) && !before?.id.startsWith(VOICE_DESIGN_PREFIX);
      // A completed alarm turn (even SKIP) starts a new quiet activity cycle, without becoming her message.
      // Check-ins, heartbeats and failed alarms leave the current cycle's deadline and count alone.
      const activity = fromThem || (result.status === "completed" && asked.startsWith(ALARM_PREFIX));
      if (activity) {
        await this.host.storage.put("wrote_since_letter", true);
        await this.host.letters().stopHeartbeats();
      }
      await this.host.letters().planIdleLetter(activity);
      if (result.status !== "completed") {
        if (result.requestId) this.host.stickers().discardRequest(result.requestId);
        return;
      }
      // Its aside is kept as part of what it said (gpt-aside.ts).
      const kept = withAside(this.host.messages().find((message) => message.id === result.message.id) ?? result.message);
      if (kept) await this.host.updateMessage?.(kept);
      await this.host.mediaLifecycle().swapPictures(result.message);
      await this.host.mediaLifecycle().noteOpenedPictures(result.message);
      // A sticker it sent with a mark is not part of what it said (sticker-marks.ts).
      const marked = stickerMarks(textOf(result.message).trim());
      const reply = marked.text;
      const placedCall = isCheckin(asked) ? placedProactiveCall(result.message.parts) : null;
      if (placedCall) await this.host.proactiveCall().commit(`c_${result.message.id}`, placedCall);
      // When it last said something, for the dot on its avatar in the sidebar (/web/residents).
      if (!placedCall && reply && reply !== SKIP) await this.host.storage.put("said_at", Date.now());
      const trigger = this.host.activeTurn()?.trigger;
      // A check-in, heartbeat, alarm or task result has no messenger turn to reply into: post it ourselves. Told by
      // its note too, because a response hook replayed after a restart has no trigger.
      const proactive =
        isCheckin(asked) || taskOfNote(asked) !== null || ((trigger === "scheduled" || trigger === "submission") && isNote(asked));
      if (!placedCall && proactive && reply && reply !== SKIP) await this.postProactiveReply(reply, result.message.id);
      // Every voice message send_voice sent in this turn shows on the web page with this reply, in order.
      voiced = this.host.voice().consumeTurnVoice() ?? [];
      if (voiced.length) {
        const [first, ...rest] = voiced;
        this.host.media().saySpoken(result.message.id, first.key, undefined, first.text);
        for (const voice of rest) this.host.media().appendSpoken(result.message.id, voice.key, undefined, voice.text);
      }
      // A reply to Telegram or WeCom said as a voice message is made after this: it finds its reply here (voiceReply).
      if (door) this.host.voice().rememberMessengerReply(door, result.message.id);
      // A reply on the web page: said in the voice too when it should be, and pushed when the page has been left.
      // Not one in a group: it is posted there, where she is.
      if (web && !proactive && !GROUP_HEAD.test(asked.replace(STAMP_PREFIX, "")) && reply && reply !== SKIP) {
        if (!voiced.length && speech) {
          this.host.waitUntil(this.host.voice().finishWebVoice(result.message.id, reply, speech, call));
          finishingVoice = true;
        }
        if (this.host.proactiveCall().isWebAway()) this.host.waitUntil(this.host.pushOut(reply, "reply"));
      }
      if (result.requestId) {
        await this.host.stickers().finishProactive(
          result.requestId, !placedCall && proactive ? marked.stickers : [], !placedCall && reply !== SKIP
        );
      }
      // Her turns are recorded by Aelios as they pass through it. A check-in answers no message of hers, so Aelios
      // leaves it out (via-aelios.ts): it is recorded here, as something said to her.
      const memory = (this.host.aeliosConfig ?? aeliosConfig)(this.host.cfg());
      if (!placedCall && proactive && memory && reply && reply !== SKIP) {
        this.host.waitUntil((this.host.ingest ?? ingest)(memory, [{ role: "assistant", content: reply }], "aelios-resident:checkin"));
      }
      if (fromThem && !proactive && searches.length) this.host.mediaLifecycle().learn(asked, searches, reply);
    } finally {
      if (!finishingVoice && speech && this.host.voice().isFinishingVoice(result.message.id, speech)) {
        this.host.voice().dropWebVoice(result.message.id);
      }
      if (call && !finishingVoice && !stopNotified) {
        this.host.voice().emitCallEvent?.({ type: "turn_end", callId: call.callId, turnId: call.callTurnId,
          messageId: result.message.id, hasVoice: Boolean(voiced.length), ...(result.status === "completed" ? {} : { reason: result.status }) });
      }
    }
  }
}
