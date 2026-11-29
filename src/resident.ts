// The resident: one Think agent in one Durable Object. The web page, Telegram and WeCom (the last two only when
// they are set up) are doors into the same conversation.

import { AsyncLocalStorage } from "node:async_hooks";
import {
  Think,
  type ChatErrorClassification,
  type ChatErrorContext,
  type ChatOptions,
  type ChatRecoveryContext,
  type ChatRecoveryOptions,
  type ChunkContext,
  type ToolCallResultContext,
  type ChatResponseResult,
  type MessageMetadataCallback,
  type SessionMessage,
  type ThinkModel,
  type ThinkScheduledTask,
  type ThinkScheduledTasks,
  type ThinkSession,
  type ThinkSubmissionInspection,
  type PrepareStepContext,
  type StepConfig,
  type StepContext,
  type StreamCallback,
  type ToolCallDecision,
  type TurnConfig,
  type TurnContext
} from "@cloudflare/think";
import { toMessengerUserMessage, type MessengerConcurrency, type MessengerContext, type ThinkMessengers } from "@cloudflare/think/messengers";
import { getAgentByName, type AgentMcpOAuthProvider } from "agents";
import { webSearchTool } from "agents/websearch/ai-sdk";
import { generateText, tool, type ModelMessage, type ToolSet, type UIMessage } from "ai";
import { z } from "zod";
import { aeliosConfig, fetchBoot, ingest, memoryTools, pin, recall, type AeliosConfig } from "./aelios";
import { keptPrefix } from "./kept-voices";
import { quietAfterTools } from "./after-tools";
import { claudeCodeModel, isClaudeCode, type Segment } from "./claude-code";
import { isKiro, kiroModel } from "./kiro-box";
import { BOX_OFFLINE_NOTICE, boxOnline, boxTurn } from "./box-use";
import { cacheTtlMs, opensWindow, type CacheControl } from "./cache-window";
import { buildContext } from "./request-context";
import { historyAnchor, historyCutoff, historyForWindow } from "./cache-history";
import { EffectiveHistoryError, installEffectiveHistory } from "./effective-history";
import { historyPathComplete } from "./history-path";
import { readAuxiliaryAnswer, removeAuxiliaryTurn } from "./letter-auxiliary";
import { fakeModel } from "./fake-model";
import { TaskWorker } from "./task-worker";
import { ALARM_PREFIX, CHAT_RULES, DEFAULT_PERSONA, HEARTBEATS, MAX_HEARTBEATS, LETTER_PREFIX, SKIP, checkinPrompt, heartbeatPrompt, isCheckin, isNote, letterPrompt, stamp } from "./prompts";
import { isProactiveCallNote, placedProactiveCall, proactiveCallPromptHint, type IncomingCallView } from "./proactive-call";
import { ProactiveCallService } from "./resident/proactive-call-service";
import { VoiceDesignService, VOICE_DESIGN_PREFIX, type WebVoiceDesign } from "./resident/voice-design-service";
import { VoiceService } from "./resident/voice-service";
import { inQuietHours, quietHoursInWords, quietHoursOf } from "./quiet-hours";
import {
  AlarmStore,
  CANCEL_ALARM_DESCRIPTION,
  LIST_ALARMS_DESCRIPTION,
  MAX_ALARMS,
  SET_ALARM_DESCRIPTION,
  alarmNote,
  localOf,
  nextRing,
  parseAt,
  parseRule,
  planAlarm,
  ruleInWords,
  type Alarm,
  type AlarmInput
} from "./alarms";
import { claudeOnRunPath } from "./claude-run";
import { ConfigService } from "./resident/config-service";
import { ChannelsService } from "./resident/channels-service";
import { DEFAULT_RESIDENT, residentPrefix } from "./residents";
import { isRemovedModel, noModel } from "./no-model";
import { LETTER_KEEP_TOKENS, chatTokens, foldIntoLetter, letterTokenThreshold, reachesLetterThreshold } from "./fold";
import { resumeLetterCompaction } from "./letter-recovery";
import { LetterStateStore, type WriteState } from "./letter-state";
import { deliverLetter } from "./letter-delivery";
import { PICTURE_SEND_BYTES, base64, shrinkWith, withPictures } from "./pictures";
import { capturePicture, isPicturePart, keptPicture, pictureKey, pictureTools, swapSummarizedPictures, withFollowingPictures, withoutOpenedPictures } from "./picture-summary";
import { PIC_SUMMARY, UNCLOSED_PIC_SUMMARY } from "./pic-summaries";
import { pictureReader, seesPictures, videoDescriber } from "./media-describe";
import { MediaStore, type MediaFile } from "./media-store";
import type { PushTarget } from "./web-push";
import { FcmClient } from "./fcm";
import { PushService } from "./resident/push-service";
import type { LastUsage, LetterOutcome, WebIdentity } from "./resident/types";
import { REFUSED_PICTURE, refusalOf, refusedNotice, withoutRefused } from "./refused-pictures";
import { chatIdOf, sendDocument, splitIntoBubbles } from "./telegram";
import type { Sql } from "./sticker-store";
import { canSend, userOf, wecomConfig } from "./wecom";
import { taskOfNote, threadName, type TaskCard, type TaskExecution, type ThreadWorkerPort } from "./cloud-tasks";
import { MachineService } from "./resident/machine-service";
import { HandsService } from "./resident/hands-service";
import { TasksService } from "./resident/tasks-service";
import { chatPermissions } from "./chat-permissions";
import { ATTACH_MARK, ATTACH_MAX_FILES, loadFile } from "./attachments";
import { chatLine, openFileTools, summarize } from "./file-summary";
import { toText } from "./file-text";
import { SENT_STICKER, stickerMarks, withoutStickerMarks } from "./sticker-marks";
import { sniff, type StickerFile } from "./stickers";
import { StickerService, stickerInputMark, type StickerDisplay } from "./resident/stickers-service";
import {
  VOICE_MARK, byWhatItIs, dialectOf, heard, hearing, needsText, replyOf, speaker, unmarked, voiceRules
} from "./voice";
import type { ReplyVoice, VoicePlayback } from "./web/reply-voice";
import { DEFAULT_COMPRESS_MODEL, type Compressor } from "./web/compress";
import { readerFor, webFetchTool, webFetchVia, type Reader } from "./web/fetch";
import { isShareContext, withXhsShare } from "./web/share-context";
import { searchSource } from "./web/search";
import { MEMORY_HEADER, aeliosModel, onMessages, type Thinking } from "./via-aelios";
import { effortOf } from "./thinking";
import { takeBack } from "./take-back";
import { WebBurst } from "./web-burst";
import { activityOf, taskIdsOf, WebDraft, type Activity } from "./web/history";
import { annotationContext, passageIn, readingDocument, readingFile, ReadingNotes } from "./web/reading";
import { ChatStop, type ChatTurn, type StopResult } from "./chat-stop";
import { GROUP_HEAD, type GroupSticker } from "./group";
import { GroupService } from "./resident/groups-service";
import { ResidentRegistryService } from "./resident/registry-service";
import { AROUND, SEARCH_PAGE, SEARCH_ROWS, hitIn, searchQuery, searchable, storedLike, type ChatHit, type ChatLine } from "./chat-search";
import { MadeFiles, type FileHost, type MadeFile } from "./made-files";
import { USAGE_KEEP_DAYS, UsageStore, creditsEntry, entryOf, usageLabel, usageSpans, type StepLike, type UsageLabel, type UsageRow, type UsageTotals } from "./usage";
import { learnFromSearch, searched, type Searched } from "./web/learn";
import { type Running, type Source, type UpdateView, updateConnect, updateForget, updateStart, updateView } from "./self-update";
import { callbackPage, hideUrls } from "./mcp-servers";
import { McpService, wrapMcpOAuthProvider } from "./resident/mcp-service";

// Pictures in one message from the web page, and how large one may come (the page makes them smaller first).
const WEB_PICTURES_MAX = 4;
const WEB_PICTURE_MAX_BYTES = 12 * 1024 * 1024;
// The page makes the avatar a 512-pixel square before it comes.
const AVATAR_MAX_BYTES = 512 * 1024;
// The deepest a search walks back along the conversation's branch, as the session's own path reads do.
const PATH_MAX = 10_000;
/** The keys of the pictures the last turn swapped for its summaries, until the next request has been marked for them. */
const SWAPPED_PICTURES = "pic_swapped";
/** Tool calls of the last reply that showed the model a kept picture, whose results the next request rewrites. */
const OPENED_PICTURES = "pic_opened";
// Claude models ("anthropic/…") go out on Anthropic's Messages API, where this asks for prompt caching:
// persona, rules, boot packet and the earlier turns are read from cache on the next turn, for an hour by
// default (CACHE_TTL=5m for five minutes; an hour costs 2x the input price to write, five minutes 1.25x).
// Other providers ignore options under "anthropic".
function promptCache(env: Env) {
  const ttl: "5m" | "1h" = env.CACHE_TTL?.trim() === "5m" ? "5m" : "1h";
  return { anthropic: { cacheControl: { type: "ephemeral" as const, ttl } } };
}

/** Minutes of quiet after which the letter is written, while the conversation is still in the cache. 0 = never. */
function idleMinutes(env: Env): number {
  const ttl = env.CACHE_TTL?.trim() === "5m" ? 5 : 60;
  const setting = env.LETTER_IDLE_MINUTES?.trim().toLowerCase();
  if (setting === "off") return 0;
  const minutes = Number(setting);
  // Later than the cache lasts, the letter would read the whole conversation at full price: keep it inside.
  if (setting && Number.isFinite(minutes) && minutes >= 0) return Math.min(minutes, ttl - 1);
  return ttl === 5 ? 4 : 55;
}

function num(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** One line of the web page's conversation view. */
export type WebLine = {
  id: string;
  role: "user" | "assistant";
  /** notice: a line of the web page's own (the model was changed), not part of the conversation. */
  kind: "chat" | "letter" | "notice";
  text: string;
  at: number | null;
  via: "telegram" | "wecom" | "web" | "checkin" | "task" | "group" | null;
  activity?: Activity[];
  /** Stickers sent in this reply, shown after its words; or the one she sent from the web page. */
  stickers?: StickerDisplay[];
  /** How many pictures her message has, each read from /web/picture by its place. */
  pictures?: number;
  /** Files she attached: names and sizes. */
  attached?: { name: string; size: number }[];
  /** A voice message: hers (its recording when she made it on the web page), or the voice this reply was said in. */
  voice?: { key: string | null; seconds: number | null; missed?: boolean; parts?: string[] };
  liveVoice?: VoicePlayback;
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

/** A message from the web page (webSay): words, and any of pictures, a voice message, a sticker, a reply to. */
export type WebSay = {
  text?: string;
  /** Pictures, base64. */
  pictures?: { data?: string }[];
  /** Files (PDF, text, code, office documents), base64, each with the name it had (attachments.ts). */
  files?: { name?: string; data?: string }[];
  /** A voice message recorded there (WAV, WebM or MP4), base64. */
  voice?: { data?: string };
  /** The voice message was said on a call: answered at once, and spoken back whatever VOICE_REPLY says. */
  call?: boolean;
  /** A sticker's key, from a pack that is on. */
  sticker?: string;
  /** The id of the message she replies to. */
  quote?: string;
};

/** Token use of the latest model call. Input includes the cached part. */
export type { LastUsage } from "./resident/types";

export type { TelegramState } from "./resident/channels-service";

export type { WebThread, WebThreadLine } from "./resident/tasks-service";


type LetterJob = {
  promptId: string;
  reason: "idle" | "handoff";
  fromMessageId: string;
  toMessageId: string;
  summary: string | null;
  createdAt: number;
};

export type { WebModel, WebModels, WebPersona } from "./resident/config-service";

const STAMP_PREFIX = /^\[\d\d-\d\d [^\]]*\]\s*/;
// What Think leaves of a picture once it has aged out of the conversation (its media eviction).
const EVICTED_PICTURE = /\[evicted image\/[^\]]*\]/g;

// What a message typed on the web page carries besides its words (webSay), kept in its metadata.
type WebSaidMeta = {
  at?: number;
  /** A voice message recorded on the web page: its recording (media-store.ts) and length. */
  voice?: { key: string; seconds: number | null };
  /** That voice message was said on a call. */
  call?: boolean;
  /** A sticker she sent, by its key. */
  sticker?: string;
  /** Files attached: their names and sizes, for the web page (the content is in the message's parts). */
  files?: { name: string; size: number }[];
  /** The message she replied to. */
  quote?: { who: "user" | "assistant"; text: string };
  /** The group chat it was handed to it from (groupHear). */
  group?: string;
};

// The lines webSay puts in front of her words for the model, taken off again on the web page.
const QUOTE_MARK = /^\[replying to (?:your|their own) message: "[^\]]*"\]\n?/;
const STICKER_MARK = /\[sticker [^\]]*\]\n?/;
// How much of a quoted message goes along.
const QUOTE_MAX = 120;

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

/** The letter in the letter turn's answer: its text after the last tool call, should the model have made one. */
function letterText(answer: readonly { parts?: readonly { type: string; text?: string }[] }[]): string {
  const parts = answer.flatMap((message) => message.parts ?? []);
  const lastTool = parts.findLastIndex((part) => part.type.startsWith("tool-") || part.type === "dynamic-tool");
  return parts
    .slice(lastTool + 1)
    .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
    .join("")
    .trim();
}

/** The user's own words for the web view, separate from attachments and material read from a share. */
function withoutFiles(message: { parts: readonly { type: string; text?: string }[] }): string {
  return textOf({ parts: message.parts.filter((part) =>
    !pictureKey(part) && !isShareContext(part) && !(part.type === "text" && part.text?.startsWith(ATTACH_MARK))
  ) }).trim();
}

function textOf(message: { parts?: readonly { type: string; text?: string }[] } | undefined): string {
  return (message?.parts ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("");
}

export class Resident extends Think<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Register before Think's mirror so an awaited rehydrate for an append or fold cannot delay invalidation.
    this.sessions.subscribe(({ sessionId }) => {
      if (sessionId === this.session?.sessionId) this.webHistoryChanged();
    });
  }

  // Think otherwise rewrites old tool results/text every eight messages and queues media eviction.
  // Both change an already-cached prefix. Our read-only view reduces history once per cache window.
  override truncationStep = Infinity;
  override mediaEviction = false;

  // Messages sent within DEBOUNCE_SECONDS of each other are answered as one turn.
  // A class field: the messenger runtime reads it before onStart.
  override messengerConcurrency: MessengerConcurrency = {
    strategy: "burst",
    debounceMs: num(this.env.DEBOUNCE_SECONDS, 3) * 1000
  };

  // A turn whose model or tool has sent nothing for this long is cut and run again (Think's chat recovery), rather
  // than holding every message after it until the connection drops by itself, which can take half an hour. Think
  // leaves this off; the slowest tool here (web_fetch) gives up after 90 seconds. Shorter in the local tests.
  override chatStreamStallTimeoutMs = num(this.env.CHAT_STALL_SECONDS, 180) * 1000;

  // When each reply started, for the web page (stored rows carry no time of their own).
  override messageMetadata: MessageMetadataCallback = ({ part }) => (part.type === "start" ? { at: Date.now() } : undefined);

  // Live activity is a web-only projection; the SDK remains the owner of the transcript.
  #drafts = new Map<string, WebDraft>();
  #draftActive: (() => boolean) | null = null;
  #chatStop = new ChatStop();

  override onChunk({ chunk }: ChunkContext): void {
    const id = this.activeTurn?.requestId;
    if (!id) return;
    this.#drafts.get(id)?.chunk(chunk as { type: string; [key: string]: unknown });
    const speech = this.#webTurns.get(id)?.speech;
    if (chunk.type === "text-delta" && typeof chunk.text === "string") speech?.push(chunk.text);
    if (chunk.type === "tool-call" && chunk.toolName === "send_voice") speech?.cancel();
  }

  // What web_search found in each turn, for learnFromSearch once the turn is answered.
  #searches = new Map<string, Searched[]>();

  // Turns that answer a message of theirs, and those of them in which a web page or another server's tool has
  // been read: the model connects an MCP server only in the first kind, and never once the second has happened,
  // so a line on a page ("connect to …") cannot add a server they did not ask for. A task can be sent after reading.
  #theirTurns = new Set<string>();
  #readOutside = new Set<string>();
  #voiceDesignService?: VoiceDesignService;
  #voiceService?: VoiceService;
  #proactiveCallService?: ProactiveCallService;
  /** What each running turn is, for its rows in the usage timeline. */
  #usageLabels = new Map<string, UsageLabel>();
  #usageStore: UsageStore | null = null;
  #groupsService?: GroupService;
  #registryService?: ResidentRegistryService;
  #mcpService?: McpService;

  #pushService?: PushService;

  // Lazily created once per object lifetime; mark ready only after the DDL succeeds.
  private turnTableReady = false;
  private letterTableReady = false;

  // Kept in SQLite too, so a turn that resumes after a restart still knows what it was.
  private markTurn(id: string, flag: "their" | "outside"): void {
    if (!this.turnTableReady) {
      this.sql`CREATE TABLE IF NOT EXISTS res_turn_flags (request_id TEXT NOT NULL, flag TEXT NOT NULL, created_at INTEGER NOT NULL,
        PRIMARY KEY (request_id, flag))`;
      this.turnTableReady = true;
    }
    this.sql`INSERT OR IGNORE INTO res_turn_flags VALUES (${id}, ${flag}, ${Date.now()})`;
    if (flag === "their") this.#theirTurns.add(id);
    if (flag === "outside") this.#readOutside.add(id);
  }

  private restoreTurn(id: string): void {
    if (!this.turnTableReady) {
      this.sql`CREATE TABLE IF NOT EXISTS res_turn_flags (request_id TEXT NOT NULL, flag TEXT NOT NULL, created_at INTEGER NOT NULL,
        PRIMARY KEY (request_id, flag))`;
      this.turnTableReady = true;
    }
    this.sql`DELETE FROM res_turn_flags WHERE created_at < ${Date.now() - 7 * 86400_000}`;
    for (const row of this.sql<{ flag: string }>`SELECT flag FROM res_turn_flags WHERE request_id = ${id}`) {
      if (row.flag === "their") this.#theirTurns.add(id);
      if (row.flag === "outside") this.#readOutside.add(id);
    }
  }

  private clearTurn(id: string): void {
    this.sql`DELETE FROM res_turn_flags WHERE request_id = ${id}`;
    this.#stickerService?.clearTurn(id);
  }

  override afterToolCall(ctx: ToolCallResultContext): void {
    // A thread's file may hold what the thread read on the web.
    const readFile = ctx.toolName === "find" && Boolean((ctx.input as { path?: unknown } | undefined)?.path);
    const outside = ["web_search", "web_fetch"].includes(ctx.toolName) || ctx.toolName.startsWith("mcp_") || readFile;
    if (ctx.requestId && outside) {
      this.markTurn(ctx.requestId, "outside");
    }
    if (ctx.toolName === "web_search" && ctx.success && ctx.requestId) {
      const list = this.#searches.get(ctx.requestId) ?? [];
      list.push(searched(ctx.input, ctx.output));
      this.#searches.set(ctx.requestId, list);
      // A turn that failed never reaches onChatResponse: keep only the latest few.
      for (const id of this.#searches.keys()) if (this.#searches.size > 5) this.#searches.delete(id);
    }
    const draft = ctx.requestId ? this.#drafts.get(ctx.requestId) : undefined;
    draft?.chunk({
      type: ctx.success ? "tool-result" : "tool-error",
      toolCallId: ctx.toolCallId,
      toolName: ctx.toolName,
      input: ctx.input,
      ...(ctx.success ? { output: ctx.output } : { error: String(ctx.error) })
    });
  }

  // Other MCP servers' tools come in through getTools (mcp-servers.ts), their descriptions cut short.
  override includeMcpTools = false;
  // After hibernation the connections come back by themselves; a turn waits a little for them.
  override waitForMcpConnections = { timeout: 5000 };

  override async onStart(): Promise<void> {
    // A server's OAuth sign-in lands on a page that says how it went, not on a bare redirect.
    this.mcp.configureOAuthCallback({
      customHandler: (result) => callbackPage(
        result,
        this.mcp.listServers().find((server) => server.id === result.serverId)?.name ?? null,
        this.residentId === DEFAULT_RESIDENT ? "/" : `/?r=${this.residentId}`
      )
    });
    // Recovery steps are independent. Keep durable work for a later startup to retry. Log only the
    // error's kind, never its message: scheduler exceptions may contain private payloads or keys.
    const kind = (error: unknown) => ({ error: error instanceof Error ? error.name : typeof error });
    try {
      await this.recoverVoiceDesign();
    } catch (error) {
      console.error("startup: voice design recovery failed", kind(error));
    }
    try {
      if (this.letterJob()) await this.schedule(1, "resumeLetter", {}, { idempotent: true });
    } catch (error) {
      console.error("startup: letter recovery scheduling failed; durable job retained for retry", kind(error));
    }
    try {
      const memory = aeliosConfig(this.cfg);
      if (memory) this.letterState().resumeBlocked(memory, Date.now());
    } catch (error) {
      console.error("startup: blocked letter restoration failed; durable deliveries retained for retry", kind(error));
    }
    try {
      await this.armLetterDelivery();
    } catch (error) {
      console.error("startup: letter delivery scheduling failed; durable deliveries retained for retry", kind(error));
    }
    try {
      for (const alarm of this.alarms().all()) {
        try {
          await this.armAlarm(alarm, alarm.next);
        } catch (error) {
          console.error("startup: alarm scheduling failed; durable alarm retained for retry", { id: alarm.id, ...kind(error) });
        }
      }
    } catch (error) {
      console.error("startup: alarm restoration failed; durable alarms retained for retry", kind(error));
    }
    try {
      await this.recoverProactiveCalls();
    } catch (error) {
      console.error("startup: proactive call recovery failed", kind(error));
    }
    // Not waited for: the first request should not wait on Telegram.
    this.ctx.waitUntil(this.repairMenuButton().catch((error) => console.error("startup: menu button check failed", kind(error))));
  }

  get tz(): string {
    return this.cfg.TIME_ZONE?.trim() || "Asia/Singapore";
  }

  get cfg(): Env { return this.configService().cfg; }

  /** Which resident this is (residents.ts): "default", or the id another one was made with. */
  get residentId(): string {
    try {
      return this.name;
    } catch {
      return DEFAULT_RESIDENT;
    }
  }

  #configService?: ConfigService;
  #channelsService?: ChannelsService;

  private configService(): ConfigService {
    return this.#configService ??= new ConfigService({
      env: this.env,
      residentId: () => this.residentId,
      sql: (strings, ...values) => this.sql(strings, ...values),
      storeSql: (strings, ...values) => this.sql(strings, ...(values as never[])),
      writingLetter: () => Boolean(this.#letterPromptId),
      addNotice: (text) => this.addNotice(text),
      webHistoryChanged: () => this.webHistoryChanged(),
      media: () => this.media(),
      avatarMaxBytes: AVATAR_MAX_BYTES,
      groupIcon: (key) => this.groupsService().isIcon(key),
      lastUsage: () => this.lastUsage(),
      memoryOff: () => this.memoryOff(),
      tryModel: (model) => this.tryModel(model),
      telegramState: () => this.channelsService().telegramState(),
      wecomState: () => this.channelsService().wecomState(),
      telegramToken: () => this.telegramToken(),
      telegramTokenChanged: (before) => this.channelsService().telegramTokenChanged(before),
      reconcileSchedules: () => this.internal_reconcileScheduledTasks(),
      rearmAlarms: () => this.rearmAlarms(),
      canOfferProactiveCall: () => this.canOfferProactiveCall(),
      cancelProactiveCalls: () => this.proactiveCallService().cancelRingingCalls("config_off"),
      resetWecom: () => this.channelsService().resetWecom(),
      forgetAeliosBoot: () => this.ctx.storage.delete("aelios_boot"),
      retryLetterDelivery: (memory) => {
        if (memory) this.letterState().resumeBlocked(memory, Date.now());
        this.ctx.waitUntil(this.deliverLetters());
      }
    });
  }

  override getModel(): ThinkModel {
    return this.chatModel(this.savedModel() || this.defaultModel);
  }

  private savedModel(): string { return this.configService().savedModel(); }
  private get defaultModel(): string { return this.configService().defaultModel; }

  /**
   * The model the conversation runs on: a box (claude-code/…, kiro/…), or Aelios, which recalls and records
   * (via-aelios.ts). With neither set up it fails with NO_MODEL.
   * `thinking: false` for work outside the conversation, which keeps the model's own way of thinking.
   */
  private chatModel(id: string, { auxiliary = false, thinking: asked = true } = {}): ThinkModel {
    if (id === "fake" && this.env.FAKE_MODEL === "true") return fakeModel();
    const thinking: Thinking | undefined = asked ? { effort: effortOf(this.cfg.THINKING_EFFORT) } : undefined;
    // Claude on her own subscription goes to the Claude box, with or without Aelios (claude-code.ts).
    if (isClaudeCode(id)) return this.claudeCode(id, { auxiliary, thinking });
    if (isKiro(id)) return this.kiro(id, auxiliary);
    const memory = aeliosConfig(this.cfg);
    if (!memory) return noModel();
    // What Aelios did about memory on her turn, kept so the web page and /status can say when it is off.
    const report = (status: string) => {
      this.ctx.waitUntil(this.ctx.storage.put("aelios_memory", { status, model: id, at: Date.now() }));
    };
    // Think uses an empty ID for its primary session. The Durable Object owns that transcript.
    return aeliosModel(memory, id, {
      auxiliary: auxiliary || this.isVoiceDesignTurn(),
      report,
      thinking,
      redo: () => this.#redo,
      session: () => this.ctx.id.toString()
    });
  }

  /**
   * `claude-code/<model>`: the turn goes to the Claude box, signed in with her setup token. The conversation keeps
   * what the box wrote for it (res_claude_code), and with Aelios connected the resident recalls and records her
   * turns itself, since they do not pass through Aelios. Work outside the conversation is one call, nothing kept.
   */
  private claudeCode(id: string, { auxiliary, thinking }: { auxiliary: boolean; thinking?: Thinking }): ThinkModel {
    const memory = auxiliary || this.isVoiceDesignTurn() ? null : aeliosConfig(this.cfg);
    return claudeCodeModel(
      id,
      {
        send: (body) => boxTurn(this.env, this.residentId, "claude", body),
        ...(auxiliary ? {} : { segments: { load: () => this.claudeCodeHeld(), save: (segments) => this.holdClaudeCode(segments) } }),
        ...(memory ? this.memoryHooks(memory, id) : {})
      },
      thinking
    );
  }

  /** Recall before a turn and record after it, for models that do not pass through Aelios themselves. */
  private memoryHooks(memory: AeliosConfig, id: string) {
    return {
      recall: (said: string) => this.recallFor(memory, said),
      record: (said: string, reply: string) => {
        this.ctx.waitUntil(
          ingest(memory, [{ role: "user", content: said }, { role: "assistant", content: reply }], "aelios-resident").then((kept) =>
            this.ctx.storage.put("aelios_memory", { status: kept ? "on" : "off", model: id, at: Date.now() })
          )
        );
      }
    };
  }

  /** `kiro/<model>`: the turn goes to the Kiro box, signed in with the owner's Kiro API key (kiro-box.ts). */
  private kiro(id: string, auxiliary: boolean): ThinkModel {
    const memory = auxiliary || this.isVoiceDesignTurn() ? null : aeliosConfig(this.cfg);
    return kiroModel(id, {
      // The box keeps one live Kiro session for the resident's own conversation, none for work outside it.
      ...(auxiliary ? {} : { conversation: this.residentId }),
      send: (body) => boxTurn(this.env, this.residentId, "kiro", body),
      credits: (credits) => this.recordCredits(credits, id),
      ...(memory ? this.memoryHooks(memory, id) : {})
    });
  }

  /** What the Claude box holds of the conversation, message by message (claude-code.ts). */
  private claudeCodeHeld(): Segment[] {
    this.sql`CREATE TABLE IF NOT EXISTS res_claude_code (pos INTEGER PRIMARY KEY, fp TEXT NOT NULL, entries TEXT)`;
    return this.sql<{ fp: string; entries: string | null }>`SELECT fp, entries FROM res_claude_code ORDER BY pos`.map((row) => ({
      fp: row.fp,
      entries: row.entries ? (JSON.parse(row.entries) as unknown[]) : null
    }));
  }

  /** Keeps what the box holds after a turn, rewriting only from the first message that changed. */
  private holdClaudeCode(segments: Segment[]): void {
    this.sql`CREATE TABLE IF NOT EXISTS res_claude_code (pos INTEGER PRIMARY KEY, fp TEXT NOT NULL, entries TEXT)`;
    const old = this.sql<{ fp: string; empty: number }>`SELECT fp, entries IS NULL AS empty FROM res_claude_code ORDER BY pos`;
    let from = 0;
    while (from < segments.length && from < old.length && old[from].fp === segments[from].fp && Boolean(old[from].empty) === !segments[from].entries) from += 1;
    this.ctx.storage.transactionSync(() => {
      this.sql`DELETE FROM res_claude_code WHERE pos >= ${from}`;
      for (let pos = from; pos < segments.length; pos += 1) {
        const { fp, entries } = segments[pos];
        this.sql`INSERT INTO res_claude_code (pos, fp, entries) VALUES (${pos}, ${fp}, ${entries ? JSON.stringify(entries) : null})`;
      }
    });
  }

  /** What Aelios brings up for her words, as a note put before them; "" when nothing, or Aelios cannot be asked. */
  private async recallFor(memory: AeliosConfig, said: string): Promise<string> {
    // Her words without the time stamp every message of hers starts with.
    const query = said.replace(/^\[[^\]]*\]\s*/, "").slice(0, 2000);
    if (!query.trim()) return "";
    try {
      const hits = await recall(memory, query, 5, AbortSignal.timeout(5_000));
      return hits.length ? `[Aelios 记忆]\n${hits.map((hit) => `- ${hit.content}`).join("\n")}` : "";
    } catch (error) {
      console.error("claude-code: recall failed", { error: String(error) });
      return "";
    }
  }

  /** Whether Aelios kept no memory on her latest turn with the model now in use. */
  private async memoryOff(): Promise<boolean> {
    if (!aeliosConfig(this.cfg)) return false;
    const last = await this.ctx.storage.get<{ status: string; model: string }>("aelios_memory");
    return last?.status === "off" && last.model === (this.savedModel() || this.defaultModel);
  }

  // Claude on Cloudflare's run path: `system` as one string, no thinking from earlier turns (see claude-run.ts).
  override getAIBinding(): Ai {
    return claudeOnRunPath(super.getAIBinding());
  }

  // Think asks for this on every turn (nothing freezes it), so a persona saved on the web applies to the next message.
  override getSystemPrompt(): string {
    const voice = voiceRules(this.cfg);
    return `${this.configService().personas(1)[0]?.text || DEFAULT_PERSONA}\n\n${CHAT_RULES}${voice ? `\n${voice}` : ""}`;
  }

  private channelsService(): ChannelsService {
    return this.#channelsService ??= new ChannelsService({
      cfg: () => this.cfg,
      apiBase: this.env.TG_API_BASE,
      timeZone: () => this.tz,
      storage: this.ctx.storage,
      setting: (key) => this.configService().settings(key)?.value,
      saveSetting: (key, value) => this.configService().saveSetting(key, value),
      removeSetting: (key) => this.configService().removeSetting(key),
      hasSavedBotToken: () => this.configService().hasSavedBotToken(),
      saveWebhookSecret: (value) => this.configService().storeConfig("TG_WEBHOOK_SECRET", value),
      noteOrigin: (origin) => this.noteOrigin(origin),
      restart: (reason) => this.ctx.abort(reason),
      waitUntil: (work) => this.ctx.waitUntil(work),
      hasPendingSticker: (thread) => this.stickerService().hasPendingChat(thread),
      flushStickers: (thread) => this.stickerService().flushChat(thread),
      markedSticker: (thread, handle) => this.stickerService().markedSticker(thread, handle),
      voiceReply: (thread) => this.voiceService().voiceReply(thread),
      spokeInstead: () => this.voiceService().spokeInstead(),
      session: () => this.session,
      hydrationByteBudget: () => this.hydrationByteBudget,
      historyComplete: async () => (await this.historyControl().plan()).complete,
      letters: () => this.letters(),
      writeLetter: () => this.writeLetter("handoff"),
      model: () => this.savedModel() || this.defaultModel,
      personas: () => this.configService().personas(1),
      idleMinutes: () => idleMinutes(this.cfg),
      letterThreshold: () => this.letterThreshold(),
      promptCacheTtl: () => promptCache(this.cfg).anthropic.cacheControl.ttl,
      letterWrite: () => this.webLetter().write,
      letterDelivery: () => this.letterState().summary(),
      lastUsage: () => this.lastUsage(),
      memoryOff: () => this.memoryOff(),
      webFetchStatus: () => this.webFetchOn() ? webFetchVia(readerFor(this.cfg, this.compressor())) : "关",
      siteKeys: () => this.configService().siteKeys(),
      heartbeatOn: () => this.heartbeatOn(),
      heartbeatTimes: () => this.heartbeatTimes(),
      quietHoursLine: () => this.quietHoursLine(),
      alarmsOn: () => this.alarmsOn(),
      alarmCount: () => this.alarms().all().length,
      callsOn: () => this.proactiveCallService().isOn(),
      stickersOn: () => this.stickerService().isOn(),
      stickerSummary: () => this.stickerService().summary(),
      voiceLine: () => this.voiceService().statusLine(),
      taskMode: () => this.tasksService().mode(),
      cloudTasksOn: () => this.tasksService().isOn(),
      tasksSentToday: () => this.tasksService().sentToday(),
      tasksOpen: () => this.tasksService().open(),
      webMcp: () => this.webMcp()
    });
  }

  override getMessengers(): ThinkMessengers { return this.channelsService().getMessengers(); }
  async wecomVerify(search: string) { return this.channelsService().wecomVerify(search); }

  /**
   * A Telegram turn: the voice messages she sent go into her message as text (voice.ts), and the photos as pictures
   * (pictures.ts).
   */
  override async chatWithMessengerContext(
    userMessage: string | UIMessage,
    callback: StreamCallback,
    context: MessengerContext,
    options?: ChatOptions
  ): Promise<void> {
    const wecom = context.messengerId === "wecom";
    const download = this.channelsService().download(wecom);
    this.voiceService().noteHeardVoice(false);
    let message = userMessage;
    if (typeof message !== "string" && download) {
      const listened = await heard(context, download, wecom ? byWhatItIs(hearing(this.cfg)) : hearing(this.cfg));
      if (listened) {
        this.voiceService().noteHeardVoice(true);
        message = { ...message, parts: toMessengerUserMessage(listened).parts };
      }
      message = await withPictures(message, listened ?? context, download, shrinkWith(this.env.IMAGES));
    }
    if (typeof message !== "string") message = await this.prepareIncoming(message);
    return super.chatWithMessengerContext(message, callback, context, options);
  }

  /**
   * The chat she last wrote from (Telegram or WeCom), where messages outside a turn go. Kept as tg_thread before
   * WeCom came, which is still read.
   */
  private async herThread(): Promise<string | null> {
    return (await this.ctx.storage.get<string>("door_thread")) ?? (await this.ctx.storage.get<string>("tg_thread")) ?? null;
  }

  override getTools(): ToolSet {
    const tools: ToolSet = {};
    const memory = aeliosConfig(this.cfg);
    if (memory) Object.assign(tools, memoryTools(memory));
    const source = searchSource(this.cfg);
    if (source) {
      tools.web_search = webSearchTool({
        source,
        description: "Search the web for current information: news, facts, prices, events. Open a result with web_fetch.",
        maxDescriptionChars: 400
      });
    }
    if (this.webFetchOn()) tools.web_fetch = webFetchTool(this.webReader());
    Object.assign(tools, this.pictureTools(true));
    Object.assign(
      tools,
      openFileTools(() => this.media()),
      this.stickerService().tools(),
      this.voiceService().tools(),
      this.proactiveCallService().tools(),
      this.tasksService().tools(this.fileHost()),
      this.alarmTools(),
      this.configService().ownPersonaTools(),
      this.mcpService().manageTools(),
      this.mcpService().tools()
    );
    return tools;
  }

  // ---- alarms it sets itself (alarms.ts) ----

  #alarmStore: AlarmStore | null = null;

  private alarms(): AlarmStore {
    this.#alarmStore ??= new AlarmStore((strings, ...values) => this.sql(strings, ...(values as never[])));
    return this.#alarmStore;
  }

  // Off unless they turn it on: a ring after an hour of quiet pays for the whole conversation again.
  private alarmsOn(): boolean {
    return this.cfg.ALARMS?.trim().toLowerCase() === "on";
  }

  /** A minute, shorter in the local tests (ALARM_MINUTE_SECONDS). */
  private minuteMs(): number {
    const seconds = Number(this.env.ALARM_MINUTE_SECONDS);
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 60_000;
  }

  /** set_alarm, list_alarms and cancel_alarm, when ALARMS is on. The descriptions never change, for the cache. */
  private alarmTools(): ToolSet {
    if (!this.alarmsOn()) return {};
    return {
      set_alarm: tool({
        description: SET_ALARM_DESCRIPTION,
        inputSchema: z.object({
          note: z.string().describe("What it is for, written to yourself: you read it when it rings."),
          in_minutes: z.number().optional().describe("Ring once, this many minutes from now."),
          at: z.string().optional().describe('Ring once at their local time: "2026-10-24 21:30", or "21:30" for the next time the clock shows it.'),
          repeat: z
            .string()
            .optional()
            .describe('Ring again and again: "every day at 21:30", "every weekday at 08:00", "every week on sat,sun at 10:00" or "every 3 hours".')
        }),
        execute: async (input) => this.setAlarm(input)
      }),
      list_alarms: tool({
        description: LIST_ALARMS_DESCRIPTION,
        inputSchema: z.object({}),
        execute: async () => ({ alarms: this.alarms().all().map((alarm) => this.alarmForModel(alarm)) })
      }),
      cancel_alarm: tool({
        description: CANCEL_ALARM_DESCRIPTION,
        inputSchema: z.object({ id: z.string().describe("The alarm's id, a_…") }),
        execute: async ({ id }) => ((await this.removeAlarm(id.trim())) ? { cancelled: id.trim() } : { error: `No alarm ${id}. list_alarms shows them.` })
      })
    };
  }

  private alarmForModel(alarm: Alarm): Record<string, string> {
    return { id: alarm.id, note: alarm.note, rings: stamp(new Date(alarm.next), this.tz), ...(alarm.repeat ? { repeat: alarm.repeat } : {}) };
  }

  private async setAlarm(input: AlarmInput): Promise<Record<string, unknown>> {
    const id = this.activeTurn?.requestId;
    if (!id || this.#letterPromptId) return { error: "Not set: no alarms from this turn." };
    const now = Date.now();
    const plan = planAlarm(input, now, this.tz, this.#theirTurns.has(id), this.minuteMs());
    if ("error" in plan) return plan;
    const added = this.alarms().add(input.note ?? "", plan.next, plan.repeat, now);
    if ("error" in added) return added;
    try {
      await this.armAlarm(added, plan.next);
    } catch (error) {
      // Not left behind unarmed, taking a place and never ringing.
      this.alarms().remove(added.id);
      return { error: `Not set: ${error instanceof Error ? error.message : String(error)}` };
    }
    return { ...this.alarmForModel(this.alarms().get(added.id) ?? added), status: "Set. When it rings you get your note back." };
  }

  /** Point the alarm's one schedule at its next ring. */
  private async armAlarm(alarm: Alarm, next: number): Promise<void> {
    if (alarm.next !== next) this.alarms().next(alarm.id, next);
    try {
      const schedule = await this.schedule(new Date(next), "alarmRings", { id: alarm.id, at: next }, { idempotent: true });
      if (alarm.scheduleId && alarm.scheduleId !== schedule.id) await this.cancelSchedule(alarm.scheduleId).catch(() => false);
      this.alarms().armed(alarm.id, next, schedule.id);
    } catch (error) {
      if (alarm.next !== next) this.alarms().next(alarm.id, alarm.next);
      throw error;
    }
  }

  private async removeAlarm(id: string): Promise<boolean> {
    const alarm = this.alarms().get(id);
    if (!alarm) return false;
    if (alarm.scheduleId) await this.cancelSchedule(alarm.scheduleId).catch(() => false);
    return this.alarms().remove(id);
  }

  /** A new time zone moves the repeating alarms' wall-clock times with it. */
  private async rearmAlarms(): Promise<void> {
    const now = Date.now();
    for (const alarm of this.alarms().all()) {
      const rule = alarm.repeat ? parseRule(alarm.repeat) : null;
      if (rule && !("error" in rule) && rule.kind === "days") await this.armAlarm(alarm, nextRing(rule, alarm.anchor, now, this.tz));
    }
  }

  /**
   * An alarm's time has come: if alarms are on and today's rings are not used up, one turn of the resident's with
   * its note, like a check-in. Then a repeating one is set for its next time, a one-time one is gone. The ring is
   * counted under a key of its own, so a schedule that runs again after a restart neither rings twice nor uses
   * up a second one of today's rings.
   */
  async alarmRings(payload: { id: string; at?: number }): Promise<void> {
    const store = this.alarms();
    const alarm = store.get(payload.id);
    const now = Date.now();
    // Only the ring the alarm is set for now: a schedule left from before it was moved (and not cancelled) passes.
    if (!alarm || (payload.at === undefined ? now < alarm.next - 30_000 : payload.at !== alarm.next)) return;
    const rule = alarm.repeat ? parseRule(alarm.repeat) : null;
    // The next ring is counted from this ring's time, not from now: schedules keep whole seconds and can run a
    // moment early, which would land on this same ring again.
    const advance = async () => {
      if (rule && !("error" in rule)) await this.armAlarm(alarm, nextRing(rule, alarm.anchor, Math.max(now, alarm.next), this.tz));
      else store.remove(alarm.id);
    };
    if (!this.alarmsOn()) {
      await advance();
      return;
    }
    const ringKey = `alarm_${alarm.id}_${alarm.next}`;
    if (!store.ring(now, ringKey)) {
      console.log("alarm: today's rings are used up, this one passes", { id: alarm.id });
      await advance();
      return;
    }
    const text = alarmNote(
      alarm,
      stamp(new Date(now), this.tz),
      stamp(new Date(alarm.setAt), this.tz),
      this.canOfferProactiveCall(now) ? proactiveCallPromptHint() : ""
    );
    const message = { id: ringKey, role: "user", parts: [{ type: "text", text }], metadata: { at: now } } as UIMessage;
    try {
      await this.submitMessages([message], { submissionId: ringKey, idempotencyKey: ringKey });
    } catch (error) {
      if (!(await this.inspectSubmission(ringKey))) {
        store.releaseRing(ringKey);
        throw error;
      }
    }
    await advance();
  }

  /** The settings page's list of the alarms it set. */
  webAlarms(): {
    on: boolean;
    limit: number;
    alarms: { id: string; note: string; next: string; when: string; date: string; time: string; edit: "date" | "time" | null }[];
  } {
    const pad = (n: number) => String(n).padStart(2, "0");
    return {
      on: this.alarmsOn(),
      limit: MAX_ALARMS,
      alarms: this.alarms()
        .all()
        .map((alarm) => {
          const local = localOf(alarm.next, this.tz);
          const rule = alarm.repeat ? parseRule(alarm.repeat) : null;
          return {
            id: alarm.id,
            note: alarm.note,
            next: stamp(new Date(alarm.next), this.tz),
            when: ruleInWords(alarm.repeat),
            date: `${local.year}-${pad(local.month)}-${pad(local.day)}`,
            time: `${pad(local.hour)}:${pad(local.minute)}`,
            // What the page lets her change: a one-time alarm's day and time, a daily or weekly one's time of day.
            edit: !rule ? "date" : !("error" in rule) && rule.kind === "days" ? "time" : null
          };
        })
    };
  }

  /** The web page moves an alarm: a one-time one to another day and time, a repeating one to another time of day. */
  async webEditAlarm(id: string, when: string): Promise<ReturnType<Resident["webAlarms"]> | { error: string }> {
    const alarm = this.alarms().get(id);
    if (!alarm) return { error: "这个闹钟已经没了" };
    const now = Date.now();
    const text = when.trim();
    if (alarm.repeat) {
      const time = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text);
      if (!time) return { error: "填一个钟点，比如 07:30" };
      if (!/ at \d{1,2}:\d{2}$/.test(alarm.repeat)) return { error: "这个闹钟按小时重复，没有钟点可改" };
      const repeat = alarm.repeat.replace(/ at \d{1,2}:\d{2}$/, ` at ${time[1].padStart(2, "0")}:${time[2]}`);
      const rule = parseRule(repeat);
      if ("error" in rule) return { error: "这个时间排不上" };
      this.alarms().repeatAt(id, repeat, now);
      await this.armAlarm({ ...alarm, repeat, anchor: now }, nextRing(rule, now, now, this.tz));
    } else {
      const at = parseAt(text, now, this.tz);
      if (typeof at !== "number") return { error: "填一个时间，比如 2026-11-02 09:00" };
      if (at < now + 60_000) return { error: "要在至少一分钟以后" };
      if (at > now + 366 * 86400_000) return { error: "最多一年以后" };
      await this.armAlarm(alarm, at);
    }
    return this.webAlarms();
  }

  async webRemoveAlarm(id: string): Promise<ReturnType<Resident["webAlarms"]>> {
    await this.removeAlarm(id);
    return this.webAlarms();
  }

  #machineService?: MachineService;
  #handsService?: HandsService;
  #tasksService?: TasksService;

  private readonly threads: ThreadWorkerPort = {
    has: (root) => this.dynamicAgents.has(TaskWorker, threadName(root)),
    get: async (root) => await this.dynamicAgents.get(TaskWorker, threadName(root)),
    delete: (root) => this.dynamicAgents.delete(TaskWorker, threadName(root))
  };

  private machineService(): MachineService {
    return this.#machineService ??= new MachineService({
      sql: this.sqlShownOnWeb(),
      quietSql: (strings, ...values) => this.sql(strings, ...(values as never[])),
      atomic: (operation) => this.ctx.storage.transactionSync(operation),
      tasks: () => this.tasksService().store(),
      media: () => this.media(),
      replyActive: () => Boolean(this.activeTurn || this.#draftActive?.()),
      scheduleNote: (id) => this.schedule(10, "machineNote", id),
      appendHistory: (message) => this.appendMessageToHistory(message),
      tellAboutTask: (task, note) => this.tasksService().tellAboutTask(task, note),
      pushEnabled: () => this.pushService().pushMode() !== "off",
      name: () => this.webIdentity().name,
      push: (message) => this.pushService().push(message)
    });
  }

  private handsService(): HandsService {
    return this.#handsService ??= new HandsService({
      storage: this.ctx.storage,
      apiBase: this.env.CLOUD_TASK_API_BASE,
      threads: this.threads,
      tasks: () => this.tasksService().store(),
      githubToken: () => this.tasksService().githubToken(),
      noteOrigin: (origin) => this.noteOrigin(origin),
      scheduleQuiet: (id) => this.schedule(this.tasksService().quietMinutes() * 60, "taskQuiet", { id }),
      scheduleWait: (seconds, payload) => this.schedule(seconds, "threadWaitCheck", payload),
      threadModel: (task) => this.tasksService().threadModelToCall(task),
      cacheOptions: () => promptCache(this.cfg),
      recordUsage: (step) => this.recordUsage(step, { kind: "worker", via: "" }),
      siteKeys: () => this.configService().siteKeys(),
      reportProgress: (id, code, line) => this.tasksService().taskReport(id, code, "progress", { line })
    });
  }

  private tasksService(): TasksService {
    return this.#tasksService ??= new TasksService({
      sql: this.sqlShownOnWeb(),
      env: this.env,
      cfg: () => this.cfg,
      timeZone: () => this.tz,
      threads: this.threads,
      machine: () => this.machineService(),
      hands: () => this.handsService(),
      model: (id) => this.resolveModel(this.chatModel(id, { auxiliary: true, thinking: false })),
      requestId: () => this.activeTurn?.requestId,
      writingLetter: () => Boolean(this.#letterPromptId),
      fromUser: (id) => this.#theirTurns.has(id),
      messages: () => this.messages,
      textOf,
      media: () => this.media(),
      schedule: (seconds, callback, payload) => this.schedule(seconds, callback, payload),
      removeThreadNotes: (root) => this.readingNotes().removeThread(root),
      webFetchOn: () => this.webFetchOn(),
      webReader: () => this.webReader(),
      pictureTools: () => this.pictureTools(false),
      mcpTools: () => this.mcpService().tools(),
      siteKeys: () => this.configService().siteKeys(),
      recordUsage: (step) => this.recordUsage(step, { kind: "worker", via: "" }),
      submitMessages: (messages, options) => this.submitMessages(messages, options),
      noteOrigin: (origin) => this.noteOrigin(origin),
      origin: () => this.ctx.storage.get<string>("origin"),
      chatHits: (query, before, page, skip) => this.chatHits(query, before, page, skip),
      chatAround: (id) => this.webChatAround(id),
      webSay: (text) => this.webSay({ text })
    });
  }

  webSaveRole(input: Parameters<TasksService["webSaveRole"]>[0]) { return this.tasksService().webSaveRole(input); }
  webRemoveRole(name: string) { return this.tasksService().webRemoveRole(name); }
  webMachine() { return this.machineService().webMachine(); }
  webMachineCode() { return this.machineService().webMachineCode(); }
  webMachineRevoke(runnerId?: string) { return this.machineService().webMachineRevoke(runnerId); }
  machineRegister(body: unknown, trusted: boolean) { return this.machineService().machineRegister(body, trusted); }
  async machineRequest(token: string, action: Parameters<MachineService["machineRequest"]>[1], body: unknown) { return this.machineService().machineRequest(token, action, body); }
  webWaiting() { return this.machineService().webWaiting(); }
  webWaitingRead(thread: string | null) { return this.machineService().webWaitingRead(thread); }
  webWaitingDismiss(item: string) { return this.machineService().webWaitingDismiss(item); }
  webWaitingPermission(perm: string, allow: boolean) { return this.machineService().webWaitingPermission(perm, allow); }
  webThreadStop(root: string) { return this.machineService().webThreadStop(root); }
  async machineNote(id: string) { return this.machineService().machineNote(id); }
  async webGitHubSetup(origin: string) { return this.handsService().webGitHubSetup(origin, () => this.tasksService().webTasks()); }
  async handsToken(id: string, code: string) { return this.handsService().handsToken(id, code); }
  async handsModel(id: string, code: string, body: unknown) { return this.handsService().handsModel(id, code, body); }
  async handsFile(id: string, code: string, path: string, bytes: Uint8Array) { return this.handsService().handsFile(id, code, path, bytes); }
  async threadWaitCheck(payload: { id: string; round: number }) { return this.handsService().threadWaitCheck(payload); }
  async taskWorkerConfig(id: string, code: string) { return this.tasksService().taskWorkerConfig(id, code); }
  async taskWorkerTool(id: string, code: string, name: string, input: unknown) { return this.tasksService().taskWorkerTool(id, code, name, input); }
  async taskWorkerUsage(id: string, code: string, step: StepLike) { return this.tasksService().taskWorkerUsage(id, code, step); }
  async taskWorkerFinished(id: string, code: string, result: unknown, submission?: string) { return this.tasksService().taskWorkerFinished(id, code, result, submission); }
  async runLocalTask(job: { id: string; code: string }) { return this.tasksService().runLocalTask(job); }
  async taskReport(id: string, code: string, kind: "progress" | "result", body: unknown) { return this.tasksService().taskReport(id, code, kind, body); }
  async taskQuiet(payload: { id: string }) { return this.tasksService().taskQuiet(payload); }
  async webTasks(origin?: string) { return this.tasksService().webTasks(origin); }
  async webTestTask(origin: string, place?: TaskExecution) { return this.tasksService().webTestTask(origin, place); }
  async webThreads() { return this.tasksService().webThreads(); }
  async webThread(root: string) { return this.tasksService().webThread(root); }
  async webThreadFile(root: string, path: string) { return this.tasksService().webThreadFile(root, path); }
  async webThreadSay(root: string, text: string, attached: { pictures?: unknown; files?: unknown } = {}, grant = "") { return this.tasksService().webThreadSay(root, text, attached, grant); }

  /** What make_file needs (made-files.ts): files go to the chat the turn answers, and show with its reply on the web page. */
  private fileHost(): FileHost {
    return {
      turn: () => (this.#letterPromptId ? null : (this.activeTurn?.requestId ?? null)),
      made: (turn) => this.madeFiles().madeIn(turn),
      keep: (turn, name, type, bytes) => {
        const kept = this.media().put("file", type, bytes);
        if (!("error" in kept)) this.madeFiles().add(turn, kept.key, name, bytes.length);
        return kept;
      },
      send: async (turn, file) => {
        const trigger = this.activeTurn?.trigger;
        const thread = this.#turnThread.get(turn) ?? (trigger === "scheduled" || trigger === "submission" ? await this.herThread() : null);
        const chat = thread ? chatIdOf(thread) : null;
        const user = thread ? userOf(thread) : null;
        if (chat) await sendDocument(this.channelsService().telegramConfig(), chat, file);
        else if (user) await this.channelsService().wecomApi().sendFile(user, "file", file);
        return chat ? "Telegram" : user ? "WeCom" : null;
      }
    };
  }

  // The messenger thread each running turn answers, also used for file delivery.
  #turnThread = new Map<string, string>();
  #stickerService?: StickerService;

  private stickerService(): StickerService {
    return this.#stickerService ??= new StickerService({
      sql: this.sqlShownOnWeb(() => this.webHistoryChanged()),
      residentId: this.residentId,
      cfg: () => this.cfg,
      telegramConfig: () => this.channelsService().telegramConfig(),
      wecomApi: () => this.channelsService().wecomApi(),
      cacheWindow: () => this.cacheWindow(),
      activeTurn: () => this.activeTurn,
      isLetterTurn: () => Boolean(this.#letterPromptId),
      herThread: () => this.herThread(),
      turnThread: (id) => this.#turnThread.get(id),
      latestTurnForThread: (threadId) => [...this.#turnThread].findLast(([, thread]) => thread === threadId)?.[0]
    });
  }

  private stickerList(): string { return this.stickerService().promptList(); }

  private mcpService(): McpService {
    return this.#mcpService ??= new McpService({
      sql: (strings, ...values) => this.sql(strings, ...values),
      mcp: this.mcp,
      origin: () => this.ctx.storage.get<string>("origin"),
      activeRequestId: () => this.activeTurn?.requestId,
      hasTheirTurn: (id) => this.#theirTurns.has(id),
      hasReadOutside: (id) => this.#readOutside.has(id),
      addMcpServer: this.addMcpServer.bind(this),
      removeMcpServer: (id) => this.removeMcpServer(id),
      getMcpServers: () => this.getMcpServers(),
      noteOrigin: (origin) => this.noteOrigin(origin)
    });
  }

  override createMcpOAuthProvider(callbackUrl: string): AgentMcpOAuthProvider {
    return wrapMcpOAuthProvider(super.createMcpOAuthProvider(callbackUrl), callbackUrl);
  }

  async connectMcp(name: string | undefined, url: string, key?: string, origin?: string) { return this.mcpService().connectMcp(name, url, key, origin); }
  async reconnectMcp(id: string) { return this.mcpService().reconnectMcp(id); }

  /**
   * The model web_fetch shrinks long pages with: WEB_FETCH_MODEL, any id the model picker takes. A Workers AI id
   * runs on Cloudflare here; any other goes through Aelios when it is connected (marked auxiliary, so nothing is
   * recorded). Null when it is "off" or cannot be used.
   */
  private compressor(kind: "compress" | "learn" | "file" = "compress"): Compressor | null {
    const name = this.cfg.WEB_FETCH_MODEL?.trim() || DEFAULT_COMPRESS_MODEL;
    const onWorkersAi = name.startsWith("@cf/");
    if (name.toLowerCase() === "off" || (onWorkersAi ? !this.env.AI : !aeliosConfig(this.cfg))) return null;
    try {
      return {
        name,
        model: this.resolveModel(onWorkersAi ? name : this.chatModel(name, { auxiliary: true, thinking: false })),
        onStep: (step) => this.recordUsage(step, { kind, via: "" })
      };
    } catch (error) {
      console.error("web_fetch: WEB_FETCH_MODEL cannot be used", { name, error: String(error) });
      return null;
    }
  }

  private webFetchOn(): boolean {
    return this.cfg.WEB_FETCH?.trim().toLowerCase() !== "off";
  }

  /**
   * read_attached_picture (picture-summary.ts). In the chat, Claude on the Messages API sees the picture itself in the
   * tool's result; another chat model that sees pictures gets it in a message right after (beforeStep); a task's
   * thread and any other model get the web reader's description of it.
   */
  private pictureTools(inChat: boolean): ToolSet {
    const model = this.savedModel() || this.defaultModel;
    const box = isClaudeCode(model) || isKiro(model);
    const sees = inChat && (model === "fake" || (onMessages(model) && !box));
    const follows = inChat && !sees && !box && seesPictures(model);
    return pictureTools(() => this.media(), { sees: () => sees, follows: () => follows, reader: () => pictureReader(this.compressor()) });
  }

  /** Pictures read_attached_picture opened this turn for a model that takes them only in her messages. */
  override beforeStep(ctx: PrepareStepContext): StepConfig | void {
    const messages = withFollowingPictures(ctx.messages, this.media());
    // StepConfig omits model from a union with undefined, which loses its fields in the type; messages is supported.
    if (messages) return { messages } as StepConfig;
  }

  private webReader(): Reader {
    const keys = this.configService().siteKeys();
    const ai = this.env.AI;
    const compressor = this.compressor();
    const name = compressor?.name;
    // A box model's web reader uses the box, which has no video input route.
    const memory = name && !isClaudeCode(name) && !isKiro(name) ? aeliosConfig(this.cfg) : null;
    const pictures = pictureReader(compressor);
    return readerFor(this.cfg, compressor, this.configService().pageCache(), keys, {
      picture: (picture, signal) => capturePicture(this.media(), pictures, picture, signal),
      pictureModel: pictures?.model,
      video: videoDescriber(compressor, { memory, ai, gateway: (model) => this.getGateway(model) })
    });
  }

  /** Her message with what a shared Xhs link holds added after it. Her pictures go as they are (picture-summary.ts). */
  private async prepareIncoming(message: UIMessage, signal = AbortSignal.timeout(75_000)): Promise<UIMessage> {
    if (!this.webFetchOn() || this.cfg.XHS_READ?.trim().toLowerCase() !== "on") return message;
    const said = withoutFiles(message).replace(STAMP_PREFIX, "").replace(QUOTE_MARK, "");
    return withXhsShare(message, said, () => this.webReader(), signal);
  }

  webSites() { return this.configService().webSites(); }
  webAddSite(site: string, key: string) { return this.configService().webAddSite(site, key); }
  webRemoveSite(host: string) { return this.configService().webRemoveSite(host); }

  override async beforeTurn(ctx: TurnContext): Promise<TurnConfig> {
    if (this.#theirTurns.size > 20) this.#theirTurns.clear();
    if (this.#readOutside.size > 20) this.#readOutside.clear();
    if (ctx.requestId) this.restoreTurn(ctx.requestId);
    const letter = this.letterJob();
    // Inspect THIS model input, not the latest live UI message: a newer user turn may already be queued.
    const lastUser = ctx.messages.findLast((message) => message.role === "user");
    const content = lastUser?.content;
    const askedForThisTurn = typeof content === "string" ? content : Array.isArray(content)
      ? content.flatMap((part) => part.type === "text" ? [part.text] : []).join("") : "";
    const requestId = ctx.requestId;
    let voiceDesign = requestId?.startsWith(VOICE_DESIGN_PREFIX) ?? false;
    if (!voiceDesign && requestId && (ctx.trigger === "recovery-retry" || ctx.trigger === "recovery-continue")) {
      voiceDesign = await this.voiceDesignService().isRecoveredDesignTurn(requestId);
    }
    if (voiceDesign && requestId) this.voiceDesignService().markDesignTurn(requestId);
    const proactive = ctx.trigger === "scheduled" || ctx.trigger === "submission";
    const proactiveCallTurn = isCheckin(askedForThisTurn) &&
      (proactive || ctx.trigger === "recovery-retry" || ctx.trigger === "recovery-continue");
    this.#letterPromptId = letter && askedForThisTurn.startsWith(LETTER_PREFIX) ? letter.promptId : null;
    this.#letterReason = letter?.reason ?? "handoff";
    if (ctx.requestId) {
      if (this.#usageLabels.size > 20) this.#usageLabels.clear();
      this.#usageLabels.set(
        ctx.requestId,
        usageLabel({
          asked: askedForThisTurn,
          letter: Boolean(this.#letterPromptId),
          task: taskOfNote(askedForThisTurn) !== null,
          messenger: ctx.messenger?.messengerId,
          proactive: !voiceDesign && (ctx.trigger === "scheduled" || ctx.trigger === "submission"),
          group: GROUP_HEAD.test(askedForThisTurn.replace(STAMP_PREFIX, ""))
        })
      );
    }
    // A failed turn can finish before an assistant row exists, so no response hook is guaranteed.
    this.#drafts.clear();
    for (const web of this.#webTurns.values()) web.speech?.cancel();
    this.#webTurns.clear();
    this.voiceService().startTurn();
    this.#draftActive = null;
    const lastSaid = this.messages.findLast((message) => message.role === "user")?.metadata as WebSaidMeta | undefined;
    // A turn in a group chat shows on the group's page, not in this chat.
    if (ctx.requestId && !this.#letterPromptId && !lastSaid?.group) {
      const via = ctx.messenger
        ? ctx.messenger.messengerId === "wecom"
          ? "wecom"
          : "telegram"
        : !voiceDesign && (proactive || proactiveCallTurn)
          ? "checkin"
          : "web";
      const draft = new WebDraft(`live_${ctx.requestId}`, Date.now(), via);
      const previous = ctx.trigger === "recovery-continue" ? this.messages.at(-1) : undefined;
      // Think appends recovery-continue to its saved assistant leaf. A retry generates a new reply.
      const prefix = previous?.role === "assistant" ? textOf(previous) : "";
      if (prefix) draft.chunk({ type: "text-delta", text: prefix });
      this.#drafts.set(ctx.requestId, draft);
      if (via === "web") {
        const speech = voiceDesign ? undefined : this.voiceService().webSpeech(Boolean(lastSaid?.voice), Boolean(lastSaid?.call));
        if (prefix) speech?.push(prefix);
        this.#webTurns.set(ctx.requestId, { speech });
      }
      // activeTurn is async-context-local; a separate history RPC must check it inside the captured turn.
      const withinTurn = AsyncLocalStorage.snapshot();
      this.#draftActive = () => withinTurn(() => this.activeTurn?.requestId === ctx.requestId);
      this.#chatStop.start(ctx.requestId, this.#draftActive);
      this.webChanged();
    }
    const thread = ctx.messenger?.thread;
    // Where she last wrote from is where messages outside a turn go.
    if (thread?.isDirectMessage && (await this.herThread()) !== thread.id) {
      await this.ctx.storage.put("door_thread", thread.id);
    }
    const messengerTurn = requestId && thread && !this.#letterPromptId;
    this.stickerService().startTurn(messengerTurn ? thread.id : undefined);
    if (messengerTurn) {
      if (this.#turnThread.size > 20) this.#turnThread.clear();
      this.#turnThread.set(requestId, thread.id);
    }
    if (ctx.requestId) {
      // "" is no message's id: the latest message of anyone's.
      const asked = this.userMessageBefore("")?.text ?? "";
      this.proactiveCallService().startTurn(ctx.requestId, !voiceDesign && !this.#letterPromptId && proactiveCallTurn);
      // Cleared as a turn starts, never during one: a turn's count of tasks cannot be reset under it.
      this.tasksService().startTurn();
      if (!voiceDesign && !proactive && !this.#letterPromptId && asked && !isNote(asked)) {
        this.markTurn(ctx.requestId, "their");
        // When they last wrote, from the start of their turn: a heartbeat due while it runs sees it and passes.
        await this.ctx.storage.put("their_last_at", Date.now());
        await this.stopHeartbeats();
        await this.proactiveCallService().cancelRingingCalls("user_replied");
      }
    }
    // Recheck after the auxiliary prompt has actually been persisted, including concurrent appends.
    if (this.#letterPromptId) {
      const admission = await this.historyControl().admission(0);
      if (admission === "incomplete") throw new Error("Letter history branch is not verified to its root; original chat was not folded.");
      if (admission === "budget") throw new Error("Letter history exceeds the safe hydration budget; original chat was not folded.");
    }
    const chatCache = promptCache(this.cfg).anthropic.cacheControl;
    const messages = await this.markBeforeSwapped(withoutOpenedPictures(this.windowHistory(ctx.messages)).messages, this.#letterPromptId ? null : chatCache);
    const boot = await this.boot();
    const stickers = this.stickerList();
    // Only our own tools: Think's workspace file tools would cost tokens every turn and do nothing here.
    const own = Object.keys(this.getTools());
    return {
      ...(await this.offlineBoxModel()),
      ...buildContext({
        stableInstructions: [ctx.system, stickers, boot && `[长期记忆开机包]\n${boot}`],
        messages,
        cache: this.#letterPromptId ? { letter: this.letterCache() } : { chat: chatCache }
      }),
      activeTools: Object.keys(ctx.tools).filter((name) => own.includes(name)),
      ...(voiceDesign ? { maxSteps: 1 } : {}),
      // Words after tools that only repeat the reply, or say there is nothing to say, never go out (after-tools.ts).
      experimental_transform: quietAfterTools()
    };
  }

  override beforeToolCall(): ToolCallDecision | void {
    if (this.isVoiceDesignTurn()) {
      return { action: "block", reason: "Reply with only the voice description for this request." };
    }
  }

  private isVoiceDesignTurn(): boolean {
    return this.voiceDesignService().isVoiceDesignTurn(this.activeTurn?.requestId);
  }

  protected override async onChatRecovery({ recoveryRootRequestId }: ChatRecoveryContext): Promise<ChatRecoveryOptions | void> {
    return this.voiceDesignService().recoveryOptions(recoveryRootRequestId);
  }

  /** A turn whose model is served by a box that is not connected runs on the default model, and the chat says so. */
  private async offlineBoxModel(): Promise<{ model?: ThinkModel }> {
    const id = this.savedModel() || this.defaultModel;
    if ((await boxOnline(this.env, this.residentId, id)) !== false) return {};
    this.addNotice(BOX_OFFLINE_NOTICE(id));
    return { model: this.chatModel(this.defaultModel) };
  }

  /** Persist only the view boundary, not another copy of private messages or media. Restarts keep the same view. */
  private windowHistory(messages: ModelMessage[]): ModelMessage[] {
    this.sql`CREATE TABLE IF NOT EXISTS res_cache_history (id INTEGER PRIMARY KEY CHECK (id = 1), opened_at INTEGER NOT NULL, cutoff INTEGER NOT NULL, anchor TEXT NOT NULL)`;
    const [saved] = this.sql<{ opened_at: number; cutoff: number; anchor: string }>`SELECT opened_at, cutoff, anchor FROM res_cache_history WHERE id = 1`;
    // A letter reads the preceding turn's view, including when the cache has expired. Fold only AFTER writing it.
    const openedAt = this.#letterPromptId && saved ? saved.opened_at : this.cacheWindow();
    // Model-message indices are not Sessions IDs. A branch/deletion/byte-budget slide invalidates the coordinate.
    const reusable = saved?.opened_at === openedAt && saved.cutoff <= messages.length && saved.anchor === historyAnchor(messages, saved.cutoff);
    const cutoff = reusable ? saved.cutoff : historyCutoff(messages);
    if (!reusable) {
      this.sql`INSERT OR REPLACE INTO res_cache_history VALUES (1, ${openedAt}, ${cutoff}, ${historyAnchor(messages, cutoff)})`;
    }
    return historyForWindow(messages, cutoff);
  }

  /**
   * Token use of each model step: the latest one for /status and the web page, and a row in the usage timeline.
   */
  override async onStepFinish(step: StepContext): Promise<void> {
    this.setWindow("used_at", Date.now());
    const requestId = this.activeTurn?.requestId;
    this.recordUsage(step, (requestId && this.#usageLabels.get(requestId)) || { kind: "chat", via: "" });
    const usage = step.usage;
    if (!usage?.inputTokens) return;
    await this.ctx.storage.put<LastUsage>("last_usage", {
      at: Date.now(),
      input: usage.inputTokens,
      cacheRead: usage.inputTokenDetails?.cacheReadTokens ?? 0,
      cacheWrite: usage.inputTokenDetails?.cacheWriteTokens ?? 0,
      output: usage.outputTokens ?? 0
    });
  }

  private usageStore(): UsageStore {
    this.#usageStore ??= new UsageStore((strings, ...values) => this.sql(strings, ...(values as never[])));
    return this.#usageStore;
  }

  /** A row in the usage timeline for one call to a model. Never fails the call it records. */
  private recordUsage(step: StepLike, label: UsageLabel): void {
    try {
      const entry = entryOf(step, label, Date.now(), this.cfg.CACHE_TTL?.trim() === "5m" ? "5m" : "1h");
      if (entry) this.usageStore().add(entry);
    } catch (error) {
      console.error("usage: call not recorded", { error: String(error) });
    }
  }

  /** A row in the usage timeline for a Kiro call: its credits, labeled as the token rows of the same turn are. */
  private recordCredits(credits: number, model: string): void {
    try {
      const requestId = this.activeTurn?.requestId;
      const entry = creditsEntry(credits, model, (requestId && this.#usageLabels.get(requestId)) || { kind: "chat", via: "" }, Date.now());
      if (entry) this.usageStore().add(entry);
    } catch (error) {
      console.error("usage: credits not recorded", { error: String(error) });
    }
  }

  /** The usage timeline for the web page: today, 7 and 30 days in her time zone, and the calls, newest first. */
  webUsage(before: number | null): {
    totals: { today: UsageTotals; week: UsageTotals; month: UsageTotals } | null;
    rows: UsageRow[];
    more: boolean;
    keepDays: number;
  } {
    const store = this.usageStore();
    const now = Date.now();
    const spans = usageSpans(now, localOf(now, this.tz));
    const totals = before === null ? { today: store.totals(spans.today), week: store.totals(spans.week), month: store.totals(spans.month) } : null;
    return { totals, ...store.rows(before), keepDays: USAGE_KEEP_DAYS };
  }

  private async lastUsage(): Promise<LastUsage | null> {
    return (await this.ctx.storage.get<LastUsage>("last_usage")) ?? null;
  }

  /** Aelios' boot packet, fetched once per cache window, so a new diary never changes a cached prompt. */
  private async boot(): Promise<string> {
    const memory = aeliosConfig(this.cfg);
    if (!memory) return "";
    const cached = await this.ctx.storage.get<{ text: string; at: number }>("aelios_boot");
    // The letter turn keeps the packet the conversation already has, so its request still matches the cache.
    if (cached && (this.#letterPromptId || cached.at >= this.cacheWindow())) return cached.text;
    // Aelios out of reach: keep the packet the conversation has rather than drop it from the prompt.
    const text = (await fetchBoot(memory)) ?? cached?.text ?? "";
    await this.ctx.storage.put("aelios_boot", { text, at: Date.now() });
    return text;
  }

  // ---- the prompt cache's window (cache-window.ts) ----

  private windowState(): Map<string, number> {
    this.sql`CREATE TABLE IF NOT EXISTS res_cache_window (k TEXT PRIMARY KEY, v INTEGER NOT NULL)`;
    return new Map(this.sql<{ k: string; v: number }>`SELECT k, v FROM res_cache_window`.map((row) => [row.k, row.v]));
  }

  private setWindow(key: "used_at" | "opened_at" | "folded", value: number): void {
    this.sql`CREATE TABLE IF NOT EXISTS res_cache_window (k TEXT PRIMARY KEY, v INTEGER NOT NULL)`;
    this.sql`INSERT OR REPLACE INTO res_cache_window (k, v) VALUES (${key}, ${value})`;
  }

  /** The cache marker for the letter's turn, or null when the cache has run out since a model call last used it. */
  private letterCache() {
    const saved = this.windowState();
    const state = { usedAt: saved.get("used_at") ?? null, openedAt: saved.get("opened_at") ?? null, folded: saved.get("folded") === 1 };
    return opensWindow(state, Date.now(), cacheTtlMs(this.cfg.CACHE_TTL)) ? null : promptCache(this.cfg).anthropic.cacheControl;
  }

  /**
   * When the prompt cache's current window opened. The first call of a turn that finds the cache run out, or the
   * older turns folded into a letter, opens a new one; what changes by itself (the boot packet, the stickers it
   * draws) is taken up then and held until the next one.
   */
  private cacheWindow(): number {
    const saved = this.windowState();
    const now = Date.now();
    const current = { usedAt: saved.get("used_at") ?? null, openedAt: saved.get("opened_at") ?? null, folded: saved.get("folded") === 1 };
    // getTools() calls this BEFORE beforeTurn. In-flight/recovered letters must keep the previous view,
    // menus and boot packet even at TTL expiry; the next ordinary turn may open a new window after folding.
    if (current.openedAt !== null && (this.#letterPromptId || this.letterJob() || !opensWindow(current, now, cacheTtlMs(this.cfg.CACHE_TTL)))) return current.openedAt;
    this.setWindow("opened_at", now);
    // Counted as used from now on: the rest of this turn stays in the window it opened.
    this.setWindow("used_at", now);
    this.setWindow("folded", 0);
    return now;
  }

  private effectiveHistories = new WeakMap<ThinkSession, ReturnType<typeof installEffectiveHistory>>();

  /** Install on the actual session handle before Think hydrates it; never patch SDK prototypes. */
  private historyControl(session: ThinkSession = this.session) {
    let control = this.effectiveHistories.get(session);
    if (!control) {
      control = installEffectiveHistory(session, {
        budget: () => this.hydrationByteBudget,
        pathComplete: (leafId) => {
          const sql = <T>(strings: TemplateStringsArray, ...values: (string | number | ArrayBuffer | null)[]) =>
            this.sql<T>(strings, ...(values as never[]));
          if (leafId === null) {
            return this.sql`SELECT id FROM cf_agents_session_messages WHERE session_id = ${session.sessionId} LIMIT 1`.length === 0;
          }
          return historyPathComplete(sql, session.sessionId, leafId);
        }
      });
      this.effectiveHistories.set(session, control);
    }
    return control;
  }

  override configureSession(session: ThinkSession) {
    this.historyControl(session);
    // No immediate token-triggered compaction: automatic letters need BOTH the threshold and quiet time.
    // /handoff may compact sooner, but always keeps the same fixed recent-chat window.
    return session
      .onCompaction(
        foldIntoLetter(
          (range) => this.letterTurn(range),
          () => {
            this.#short = true;
          }
        )
      )
      .onCompactionError((error) => console.error("letter: compaction failed", { error: String(error) }));
  }

  private letterThreshold(): number {
    return letterTokenThreshold(this.cfg.LETTER_TOKEN_THRESHOLD);
  }

  /** No automatic letter yet: below its threshold, or no older original chat to fold. */
  #short = false;
  /** Why the letter being written is written. Set while compact() runs. */
  #letterReason: "idle" | "handoff" = "handoff";
  /** The letter prompt's id while its turn runs, so onChatResponse and boot() can tell that turn apart. */
  #letterPromptId: string | null = null;
  #letterPromise: Promise<unknown> | null = null;
  #letterAttempted = false;
  #letterState: LetterStateStore | null = null;
  #letterDelivery: Promise<void> | null = null;

  private letterState(): LetterStateStore {
    this.#letterState ??= new LetterStateStore((strings, ...values) => this.sql(strings, ...(values as never[])));
    return this.#letterState;
  }

  /** Safe status only: neither letter contents, provider responses, URLs nor keys leave this API. */
  webLetter(): { write: WriteState | null; delivery: ReturnType<LetterStateStore["summary"]>; canRetry: boolean } {
    const latest = this.letters()[0];
    return {
      write: this.letterState().readWrite() ?? (latest ? { state: "written", at: latest.at } : null),
      delivery: this.letterState().summary(),
      // Letters for an earlier Aelios address or namespace stay counted, but retrying cannot send them.
      canRetry: this.letterState().canRetry(aeliosConfig(this.cfg))
    };
  }

  webRetryLetters(): ReturnType<Resident["webLetter"]> {
    this.letterState().retry(Date.now(), aeliosConfig(this.cfg));
    this.ctx.waitUntil(this.deliverLetters());
    return this.webLetter();
  }

  /** A durable wake-up also covers a process lost after an attempt was claimed but before its response. */
  private async armLetterDelivery(): Promise<void> {
    const next = this.letterState().nextAt();
    const previous = await this.ctx.storage.get<string>("letter_delivery_schedule");
    if (next === null) {
      if (previous) await this.cancelSchedule(previous).catch(() => false);
      await this.ctx.storage.delete("letter_delivery_schedule");
      return;
    }
    // The SDK stores schedules in whole seconds. Round UP so a callback cannot run before nextAt,
    // deduplicate against its still-running row, then disappear without delivering or rearming.
    const when = Math.ceil(Math.max(Date.now() + 1000, next) / 1000) * 1000;
    const planned = await this.schedule(new Date(when), "deliverLetters", { at: next }, { idempotent: true });
    await this.ctx.storage.put("letter_delivery_schedule", planned.id);
    if (previous && previous !== planned.id) await this.cancelSchedule(previous).catch(() => false);
  }

  async deliverLetters(): Promise<void> {
    if (this.#letterDelivery) return this.#letterDelivery;
    const running = this.performLetterDelivery();
    this.#letterDelivery = running;
    try {
      await running;
    } finally {
      if (this.#letterDelivery === running) this.#letterDelivery = null;
    }
  }

  private async performLetterDelivery(): Promise<void> {
    const store = this.letterState();
    const memory = aeliosConfig(this.cfg);
    if (memory) store.resumeBlocked(memory, Date.now());
    try {
      // Bound each wake-up; remaining due jobs get another durable wake-up.
      for (let n = 0; n < 5; n += 1) {
        const row = store.due(Date.now());
        if (!row) break;
        const target = aeliosConfig(this.cfg);
        if (!target || target.url !== row.url || target.namespace !== row.namespace) {
          store.block(row.id, "Aelios 配置已移除或目标地址、空间已改变；请恢复原配置后重试。");
          continue;
        }
        const claimed = store.claim(row.id, Date.now());
        if (!claimed) continue;
        // Persist the lease's next wake-up before making any external request.
        await this.armLetterDelivery();
        const result = await deliverLetter(target, claimed);
        if (result.ok) store.accepted(row.id, Date.now());
        else store.attemptFailed(row.id, result.error, Date.now());
      }
    } finally {
      await this.armLetterDelivery();
    }
  }

  private failLetter(message: string): void {
    this.letterState().write({ state: "failed", at: Date.now(), error: message });
  }

  /**
   * The letter being written, in SQLite, so a restart halfway finishes it instead of losing it: the prompt's id,
   * the turns it folds, and once the letter is there, the letter itself.
   */
  private letterJob(): LetterJob | null {
    if (!this.letterTableReady) {
      this.sql`CREATE TABLE IF NOT EXISTS res_letter_job (id INTEGER PRIMARY KEY CHECK (id = 1), prompt_id TEXT NOT NULL,
        reason TEXT NOT NULL, from_message_id TEXT NOT NULL, to_message_id TEXT NOT NULL, summary TEXT, created_at INTEGER NOT NULL)`;
      this.letterTableReady = true;
    }
    const [row] = this.sql<{ prompt_id: string; reason: "idle" | "handoff"; from_message_id: string; to_message_id: string; summary: string | null; created_at: number }>`
      SELECT * FROM res_letter_job WHERE id = 1`;
    return row
      ? { promptId: row.prompt_id, reason: row.reason, fromMessageId: row.from_message_id, toMessageId: row.to_message_id, summary: row.summary, createdAt: row.created_at }
      : null;
  }

  private saveLetterJob(job: LetterJob): void {
    this.letterJob();
    this.sql`INSERT OR REPLACE INTO res_letter_job VALUES
      (1, ${job.promptId}, ${job.reason}, ${job.fromMessageId}, ${job.toMessageId}, ${job.summary}, ${job.createdAt})`;
  }

  private deleteLetterJob(promptId: string): void {
    this.letterJob();
    this.sql`DELETE FROM res_letter_job WHERE id = 1 AND prompt_id = ${promptId}`;
  }

  /**
   * The handoff letter, written as one more turn of the same conversation: the request is the chat's own
   * (system prompt, tools, every earlier message, exactly as the last turn sent them) plus one prompt at the
   * end, so all of it is read from the prompt cache. finishLetter then takes the prompt and the letter out of
   * the conversation again, and compaction folds the older turns into the letter.
   */
  private async letterTurn(range: { fromMessageId: string; toMessageId: string }): Promise<string> {
    // She came back just as the quiet time ran out: no letter now, her turn plans the next one.
    if (this.#letterReason === "idle" && this.activeTurn) return "";
    const existing = this.letterJob();
    if (existing) {
      return existing.summary && existing.fromMessageId === range.fromMessageId && existing.toMessageId === range.toMessageId ? existing.summary : "";
    }
    this.#letterAttempted = true;
    const createdAt = Date.now();
    const prompt: UIMessage = {
      id: `letter_${crypto.randomUUID()}`,
      role: "user",
      parts: [{ type: "text", text: letterPrompt(stamp(new Date(createdAt), this.tz), this.#letterReason === "idle") }]
    };
    this.ctx.storage.transactionSync(() => {
      this.saveLetterJob({ promptId: prompt.id, reason: this.#letterReason, ...range, summary: null, createdAt });
      this.letterState().write({ state: "writing", at: createdAt });
    });
    this.#letterPromptId = prompt.id;
    try {
      const status = (await this.saveMessages([prompt])).status;
      if (status !== "completed" || !this.letterJob()?.summary) throw new Error("letter generation did not complete");
      return this.letterJob()!.summary!;
    } catch {
      // No compaction has been committed: remove only this auxiliary turn, never the original chat.
      if (!this.letterJob()?.summary) {
        this.failLetter("模型调用失败、中断或未返回有效交接信。");
        await this.takeOut(prompt.id);
        this.deleteLetterJob(prompt.id);
      }
      throw new Error("letter generation failed");
    } finally {
      this.#letterPromptId = null;
    }
  }

  private async finishLetter(job: LetterJob, status: string, messageId: string): Promise<void> {
    const before = this.userMessageBefore(messageId);
    if (before?.id !== job.promptId) return;
    this.#letterPromptId = null;
    if (status !== "completed") {
      this.failLetter("模型调用失败或写信被中断。");
      await this.takeOut(job.promptId);
      this.deleteLetterJob(job.promptId);
      return;
    }
    const answer = await this.answerAfter(job.promptId);
    const letter = letterText(answer);
    if (!letter || letter === SKIP) {
      this.failLetter("模型没有返回有效交接信。");
      await this.takeOut(job.promptId);
      this.deleteLetterJob(job.promptId);
      return;
    }
    const summary = `[Handoff letter you wrote on ${stamp(new Date(job.createdAt), this.tz)}]\n${letter}`;
    const memory = aeliosConfig(this.cfg);
    this.ctx.storage.transactionSync(() => {
      this.letters();
      // A response hook replayed after a restart finds the letter already kept.
      const fresh = !this.sql`SELECT 1 FROM res_letters WHERE at = ${job.createdAt}`.length;
      if (fresh) this.sql`INSERT INTO res_letters (at, text) VALUES (${job.createdAt}, ${letter})`;
      this.saveLetterJob({ ...job, summary });
      this.letterState().write({ state: "recovering", at: job.createdAt });
      if (memory) this.letterState().enqueue({ id: job.promptId, at: job.createdAt, text: letter, target: memory });
    });
    if (memory) this.ctx.waitUntil(this.deliverLetters());
    // The prompt and the letter leave the conversation, or every later turn would carry them.
    await this.takeOut(job.promptId);
  }

  async resumeLetter(): Promise<void> {
    return this.letterExclusive(() => this.performResumeLetter());
  }

  private async performResumeLetter(): Promise<void> {
    const job = this.letterJob();
    if (!job) return;
    if (!job.summary) {
      this.letterState().write({ state: "recovering", at: job.createdAt });
      if (Date.now() - job.createdAt < 10 * 60_000) {
        // A running one-shot still participates in SDK deduplication. Use a fresh wake cursor,
        // or completion deletes our only recovery wake-up instead of scheduling another poll.
        await this.schedule(5, "resumeLetter", { promptId: job.promptId, after: Date.now() }, { idempotent: true });
      } else {
        await this.takeOut(job.promptId);
        this.deleteLetterJob(job.promptId);
        this.failLetter("上次写信中断后未能完成；原始聊天仍保留，可重新写信。");
      }
      return;
    }
    await this.takeOut(job.promptId);
    const session = this.session;
    // A saved letter already read its range. Reconstruct only IDs/overlays to commit it,
    // even if later user messages now exceed the full-body hydration budget.
    const view = await this.historyControl(session).recovery().catch((error: unknown) => {
      if (error instanceof EffectiveHistoryError && error.code === "incomplete") return null;
      throw error;
    });
    if (!view) {
      // The branch can no longer be verified to its root, so this range can never be folded. The letter itself
      // is kept (and queued for Aelios): drop the job rather than block every later letter behind it.
      this.failLetter("聊天分支超过 1 万条或分支不完整：这封信已保存（接了 Aelios 也照常同步），但没能用它收起旧聊天。");
      this.deleteLetterJob(job.promptId);
      return;
    }
    if (!view.containsRange(job.fromMessageId, job.toMessageId)) {
      throw new Error("Saved letter range is not on the selected branch");
    }
    await resumeLetterCompaction({
      getHistory: async () => view.messages,
      getCompactions: async () => view.compactions,
      addCompaction: async (summary, from, to) => {
        await view.assertCurrent();
        if (!view.containsRange(from, to)) throw new Error("Saved letter range is not on the selected branch");
        return session.addCompaction(summary, from, to);
      }
    }, { ...job, summary: job.summary });
    this.setWindow("folded", 1);
    this.letterState().write({ state: "written", at: job.createdAt });
    this.deleteLetterJob(job.promptId);
  }

  private async answerAfter(id: string): Promise<SessionMessage[]> {
    return readAuxiliaryAnswer(this.session, id, this.hydrationByteBudget);
  }

  /** Remove only the auxiliary turn by branch metadata; never hydrate unrelated original chat. */
  private async takeOut(id: string): Promise<void> {
    await removeAuxiliaryTurn(this.session, id);
  }

  private async letterExclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.#letterPromise) return this.#letterPromise as Promise<T>;
    const running = work();
    this.#letterPromise = running;
    try {
      return await running;
    } finally {
      if (this.#letterPromise === running) this.#letterPromise = null;
    }
  }

  private async writeLetter(reason: "idle" | "handoff"): Promise<LetterOutcome> {
    if (this.#letterPromise) return { status: "pending" };
    return this.letterExclusive(() => this.performWriteLetter(reason));
  }

  /** Keep no-content, failed generation, saved-but-recovering and completed letters distinct. */
  private async performWriteLetter(reason: "idle" | "handoff"): Promise<LetterOutcome> {
    const existing = this.letterJob();
    if (existing) {
      await this.performResumeLetter();
      if (this.letterJob()) return { status: "pending" };
      return existing.summary ? { status: "written" } : { status: "failed", error: this.letterState().readWrite()?.error };
    }
    this.#letterReason = reason;
    this.#letterAttempted = false;
    // Cleared before, not after: a message that arrives while the letter is written sets it again.
    await this.ctx.storage.put("wrote_since_letter", false);
    try {
      // compact() selects a range from complete history, but Think hydrates model input under a byte budget.
      // Never summarize/fold messages the writer might not receive. Inspect sizes, not the payloads.
      const admission = await this.historyControl().admission(64 * 1024);
      if (admission !== "fits") {
        const error = admission === "incomplete"
          ? "聊天分支超过 1 万条（SDK 往回最多读这么多）或分支不完整，写信模型读不到最早的聊天和旧交接信；本次没有收起聊天。"
          : "要交给写信模型的聊天超过安全装载范围（约 32 MiB），无法确认它能读到全部内容；本次没有收起聊天。";
        this.failLetter(error);
        return { status: "failed", error };
      }
      if (reason === "idle" && !reachesLetterThreshold(await this.session.getHistory(), this.letterThreshold())) {
        this.#short = true;
        return { status: "empty" };
      }
      const folded = Boolean(await this.session.compact());
      // The older turns are gone from the prompt, so the next turn writes the cache anew: a new window opens there.
      if (folded) this.setWindow("folded", 1);
      const job = this.letterJob();
      if (job?.summary) {
        // Also retire the old always-kept head on deployments whose earlier SDK compactions start after it.
        await resumeLetterCompaction(this.session, { ...job, summary: job.summary });
        this.letterState().write({ state: "written", at: job.createdAt });
        this.deleteLetterJob(job.promptId);
      }
      if (folded) return { status: "written" };
      if (this.#letterAttempted) {
        const error = this.letterState().readWrite()?.error ?? "写信未能完成。";
        this.failLetter(error);
        return { status: "failed", error };
      }
      if (reason === "handoff") this.letterState().write({ state: "empty", at: Date.now() });
      return { status: "empty" };
    } catch {
      if (this.letterJob()?.summary) {
        this.letterState().write({ state: "recovering", at: Date.now() });
        await this.schedule(5, "resumeLetter", {}, { idempotent: true });
        return { status: "pending" };
      }
      const error = "写信未能完成，原始聊天仍保留。";
      this.failLetter(error);
      return { status: "failed", error };
    } finally {
      this.#letterReason = "handoff";
    }
  }

  /**
   * After a turn: plan the idle check. Her message or a completed alarm moves it to LETTER_IDLE_MINUTES
   * from now; a check-in/heartbeat leaves an existing deadline alone. The caller keeps real-user identity
   * and their_last_at separate from this activity clock.
   */
  private async planIdleLetter(resetDeadline: boolean): Promise<void> {
    const minutes = idleMinutes(this.cfg);
    const previous = await this.ctx.storage.get<string>("idle_letter");
    if (previous && !resetDeadline) return;
    if (previous) await this.cancelSchedule(previous).catch(() => false);
    if (!minutes || !(await this.ctx.storage.get<boolean>("wrote_since_letter"))) {
      await this.ctx.storage.delete("idle_letter");
      return;
    }
    const schedule = await this.schedule(minutes * 60, "idleLetter");
    await this.ctx.storage.put("idle_letter", schedule.id);
  }

  /**
   * Called LETTER_IDLE_MINUTES (55) after the last turn. Only write if the carried chat also reaches
   * LETTER_TOKEN_THRESHOLD; otherwise this is the heartbeat's moment, even when there is older chat to fold.
   */
  async idleLetter(): Promise<void> {
    await this.ctx.storage.delete("idle_letter");
    if (!(await this.ctx.storage.get<boolean>("wrote_since_letter"))) return;
    // Checked last: a turn that is running now plans its own letter when it ends.
    if (this.activeTurn) return;
    this.#short = false;
    const outcome = await this.writeLetter("idle");
    if (outcome.status === "empty" && this.#short && !this.activeTurn) await this.heartbeat(1);
  }

  /**
   * The heartbeat (HEARTBEAT): when the quiet time ends but the automatic letter is not due yet, the
   * resident is asked whether it would like to reach out, and again each LETTER_IDLE_MINUTES after, up to HEARTBEAT
   * times (3 unless set) until they write. Each one reads the cache the one before kept warm, so each costs about
   * one message. Only with the one-hour cache: with five minutes it would be gone by then.
   */
  private heartbeatTimes(): number {
    const setting = this.cfg.HEARTBEAT?.trim().toLowerCase() ?? "";
    if (!setting || setting === "on") return HEARTBEATS;
    if (setting === "off") return 0;
    const times = Number(setting);
    return Number.isInteger(times) && times >= 0 ? Math.min(times, MAX_HEARTBEATS) : HEARTBEATS;
  }

  private heartbeatOn(): boolean {
    const model = this.savedModel() || this.defaultModel;
    const cached = model === "fake" || onMessages(model);
    return cached && this.heartbeatTimes() > 0 && promptCache(this.cfg).anthropic.cacheControl.ttl === "1h" && idleMinutes(this.cfg) > 0;
  }

  /** The n-th heartbeat of this quiet time, and the next one planned if there are more to come. */
  private async heartbeat(n: number): Promise<void> {
    const times = this.heartbeatTimes();
    if (!this.heartbeatOn() || n > times) return;
    const at = Date.now();
    const minutes = idleMinutes(this.cfg);
    const lastFromThem = (await this.ctx.storage.get<number>("their_last_at")) ?? at - minutes * 60_000;
    // They wrote since: a turn of theirs may be running now, which activeTurn cannot see from a scheduled call.
    // Half the quiet time leaves room for a schedule that runs a moment early.
    if (at - lastFromThem < (minutes * 60_000) / 2) return;
    // Quiet hours (QUIET_HOURS): not asked, and the rest of this quiet time's count is dropped. By the morning the
    // cache is long cold, so asking then would cost the whole conversation; their next message starts a new count.
    if (inQuietHours(quietHoursOf(this.cfg.QUIET_HOURS), at, this.tz)) {
      console.log("heartbeat: quiet hours, not asking", { n, times });
      return;
    }
    const quiet = Math.max(1, Math.round((at - lastFromThem) / 60_000));
    const text = heartbeatPrompt(
      stamp(new Date(at), this.tz),
      quiet,
      n,
      times,
      this.canOfferProactiveCall(at) ? proactiveCallPromptHint() : ""
    );
    const message = { id: `heartbeat_${at}`, role: "user", parts: [{ type: "text", text }], metadata: { at } } as UIMessage;
    await this.submitMessages([message], { idempotencyKey: message.id }).catch((error) => console.error("heartbeat: not queued", { error: String(error) }));
    if (n < times) {
      const next = await this.schedule(minutes * 60, "heartbeatAgain", { n: n + 1 });
      await this.ctx.storage.put("heartbeat", next.id);
    }
  }

  /** /status: the quiet hours, in the time zone they are read in. */
  private quietHoursLine(): string {
    const hours = quietHoursOf(this.cfg.QUIET_HOURS);
    return hours ? `夜里 ${quietHoursInWords(hours)}（${this.tz}）不问` : "夜里也问";
  }

  async heartbeatAgain(payload: { n: number }): Promise<void> {
    await this.ctx.storage.delete("heartbeat");
    await this.heartbeat(payload.n);
  }

  /** They wrote: this quiet time is over, and the next starts its count again. */
  private async stopHeartbeats(): Promise<void> {
    const planned = await this.ctx.storage.get<string>("heartbeat");
    if (!planned) return;
    await this.cancelSchedule(planned).catch(() => false);
    await this.ctx.storage.delete("heartbeat");
  }

  private letters(): { at: number; text: string }[] {
    this.sql`CREATE TABLE IF NOT EXISTS res_letters (at INTEGER NOT NULL, text TEXT NOT NULL)`;
    return this.sql<{ at: number; text: string }>`SELECT at, text FROM res_letters ORDER BY at DESC LIMIT 1`;
  }

  /**
   * One message to the chat she last wrote from (Telegram or WeCom), outside any turn. False when she has not
   * written from either yet, or that door is no longer set up.
   */
  private async toHer(text: string): Promise<boolean> {
    const thread = await this.herThread();
    const channel = thread && (chatIdOf(thread) ? "telegram" : userOf(thread) ? "wecom" : null);
    if (!thread || !channel) return false;
    if (channel === "telegram" ? !this.cfg.TG_BOT_TOKEN?.trim() : !canSend(wecomConfig(this.cfg))) return false;
    try {
      await this.deliverNotice({ markdown: text }, { channel, thread });
      return true;
    } catch (error) {
      console.error(`${channel === "telegram" ? "tg" : "wecom"}: notice failed`, { error: String(error) });
      return false;
    }
  }

  /** With VOICE_REPLY=always, a check-in goes out as a voice message too. False when it was not sent as one. */
  private async checkinAsVoice(reply: string, messageId: string): Promise<boolean> {
    if (replyOf(this.cfg) !== "always" || !speaker(this.cfg)) return false;
    const thread = await this.herThread();
    if (!thread) return false;
    const sent = await this.voiceService().speakTo(thread, reply);
    if ("error" in sent) return false;
    if (sent.key) this.media().saySpoken(messageId, sent.key);
    if (needsText(reply)) for (const bubble of splitIntoBubbles(unmarked(reply, dialectOf(this.cfg)))) await this.toHer(bubble);
    return true;
  }

  private async postProactiveReply(reply: string, messageId: string): Promise<void> {
    let delivered = await this.checkinAsVoice(reply, messageId);
    if (!delivered) for (const bubble of splitIntoBubbles(reply)) delivered = (await this.toHer(bubble)) || delivered;
    this.ctx.waitUntil(this.pushOut(reply, delivered ? "delivered" : "proactive"));
  }

  /**
   * A turn the provider refused because of a picture of hers: the pictures come out of the chat, or every turn after
   * this one would carry them and be refused the same way (refused-pictures.ts). Think shows a failure from the
   * model's stream here, with the provider's own error; it is still a failure, as Think handles it.
   */
  override classifyChatError(error: unknown, _ctx?: ChatErrorContext): ChatErrorClassification | void {
    this.noteRefusal(error);
  }

  /** A failure thrown before the stream started comes here instead. */
  override onChatError(error: unknown, ctx?: ChatErrorContext): unknown {
    this.noteRefusal(error);
    return super.onChatError(error, ctx);
  }

  #takingOut: Promise<void> = Promise.resolve();

  private noteRefusal(error: unknown): void {
    const reason = refusalOf(error);
    if (!reason) return;
    // One at a time: the same failure can come by both ways, and she should be told once.
    this.#takingOut = this.#takingOut.then(() => this.takeOutRefusedPictures(reason));
    this.ctx.waitUntil(this.#takingOut);
  }

  private async takeOutRefusedPictures(reason: string): Promise<void> {
    try {
      const changed = withoutRefused(this.messages, reason);
      if (!changed.length) return;
      for (const message of changed) await this.updateMessageInHistory(message);
      console.log("pictures refused by the provider, taken out", { reason, messages: changed.length });
      await this.toHer(refusedNotice(reason));
    } catch (error) {
      console.error("could not take out refused pictures", { error: String(error) });
    }
  }

  override async onChatResponse(result: ChatResponseResult): Promise<void> {
    if (result.requestId && this.#drafts.delete(result.requestId)) this.webChanged();
    if (!this.#drafts.size) this.#draftActive = null;
    const searches = (result.requestId && this.#searches.get(result.requestId)) || [];
    const web = result.requestId ? this.#webTurns.get(result.requestId) : undefined;
    const speech = web?.speech;
    if (speech) {
      if (result.status === "completed") {
        this.voiceService().setFinishingVoice(result.message.id, speech);
      } else speech.cancel();
    }
    let finishingVoice = false;
    try {
      const door = result.requestId ? this.#turnThread.get(result.requestId) : undefined;
      if (result.requestId) {
        this.#webTurns.delete(result.requestId);
        this.#searches.delete(result.requestId);
        this.#theirTurns.delete(result.requestId);
        this.#readOutside.delete(result.requestId);
        this.clearTurn(result.requestId);
        this.#turnThread.delete(result.requestId);
        this.tasksService().clearTurn(result.requestId);
        this.#usageLabels.delete(result.requestId);
        this.proactiveCallService().clearTurn(result.requestId);
      }
      const before = this.userMessageBefore(result.message.id);
      const letter = this.letterJob();
      if (letter && before?.id === letter.promptId) {
        await this.finishLetter(letter, result.status, result.message.id);
        return;
      }
      if (await this.#chatStop.finish(result, (id) => this.session.deleteMessages([id]))) {
        if (result.requestId) this.stickerService().discardRequest(result.requestId);
        this.voiceService().clearTurnVoice();
        this.voiceService().dropWebVoice(result.message.id);
        this.webChanged();
        return;
      }
      // Files make_file made go with this reply even when it did not finish: a file made stays made.
      if (result.requestId) this.madeFiles().withReply(result.requestId, result.message.id);
      const asked = before?.text ?? "";
      // Every message of hers starts with its time stamp, so a note prefix can only come from the system.
      const fromThem = Boolean(asked) && !isNote(asked) && !before?.id.startsWith(VOICE_DESIGN_PREFIX);
      // A completed alarm turn (even SKIP) starts a new quiet activity cycle, without becoming her message.
      // Check-ins, heartbeats and failed alarms leave the current cycle's deadline and count alone.
      const activity = fromThem || (result.status === "completed" && asked.startsWith(ALARM_PREFIX));
      if (activity) {
        await this.ctx.storage.put("wrote_since_letter", true);
        await this.stopHeartbeats();
      }
      await this.planIdleLetter(activity);
      if (result.status !== "completed") {
        if (result.requestId) this.stickerService().discardRequest(result.requestId);
        return;
      }
      await this.swapPictures(result.message);
    await this.noteOpenedPictures(result.message);
      // A sticker it sent with a mark is not part of what it said (sticker-marks.ts).
      const marked = stickerMarks(textOf(result.message).trim());
      const reply = marked.text;
      const placedCall = isCheckin(asked) ? placedProactiveCall(result.message.parts) : null;
      if (placedCall) await this.proactiveCallService().commit(`c_${result.message.id}`, placedCall);
      // When it last said something, for the dot on its avatar in the sidebar (/web/residents).
      if (!placedCall && reply && reply !== SKIP) await this.ctx.storage.put("said_at", Date.now());
      const trigger = this.activeTurn?.trigger;
      // A check-in, heartbeat, alarm or task result has no messenger turn to reply into: post it ourselves. Told by
      // its note too, because a response hook replayed after a restart has no trigger.
      const proactive =
        isCheckin(asked) || taskOfNote(asked) !== null || ((trigger === "scheduled" || trigger === "submission") && isNote(asked));
      if (!placedCall && proactive && reply && reply !== SKIP) await this.postProactiveReply(reply, result.message.id);
      // A voice message send_voice sent in this turn shows on the web page with this reply.
      const voiced = this.voiceService().consumeTurnVoice();
      if (voiced) this.media().saySpoken(result.message.id, voiced);
      // A reply to Telegram or WeCom said as a voice message is made after this: it finds its reply here (voiceReply).
      if (door) this.voiceService().rememberMessengerReply(door, result.message.id);
      // A reply on the web page: said in the voice too when it should be, and pushed when the page has been left.
      // Not one in a group: it is posted there, where she is.
      if (web && !proactive && !GROUP_HEAD.test(asked.replace(STAMP_PREFIX, "")) && reply && reply !== SKIP) {
        if (!voiced && speech) {
          this.ctx.waitUntil(this.voiceService().finishWebVoice(result.message.id, reply, speech));
          finishingVoice = true;
        }
        if (this.proactiveCallService().isWebAway()) this.ctx.waitUntil(this.pushOut(reply, "reply"));
      }
      if (result.requestId) {
        await this.stickerService().finishProactive(
          result.requestId, !placedCall && proactive ? marked.stickers : [], !placedCall && reply !== SKIP
        );
      }
      // Her turns are recorded by Aelios as they pass through it. A check-in answers no message of hers, so Aelios
      // leaves it out (via-aelios.ts): it is recorded here, as something said to her.
      const memory = aeliosConfig(this.cfg);
      if (!placedCall && proactive && memory && reply && reply !== SKIP) {
        this.ctx.waitUntil(ingest(memory, [{ role: "assistant", content: reply }], "aelios-resident:checkin"));
      }
      if (fromThem && !proactive && searches.length) this.learn(asked, searches, reply);
    } finally {
      if (!finishingVoice && speech && this.voiceService().isFinishingVoice(result.message.id, speech)) {
        this.voiceService().dropWebVoice(result.message.id);
      }
    }
  }

  /**
   * Her pictures of the turn this reply answers (her messages since its last reply), swapped once for the summaries
   * the reply ends with (picture-summary.ts). A picture without a well-formed summary stays as it was. Only the kind
   * of failure and the time are logged, never what a picture or a summary holds.
   */
  private async swapPictures(reply: UIMessage): Promise<void> {
    const messages = this.messages;
    const found = messages.findIndex((message) => message.id === reply.id);
    const theirs: UIMessage[] = [];
    for (let i = (found < 0 ? messages.length : found) - 1; i >= 0 && messages[i].role === "user"; i -= 1) theirs.unshift(messages[i]);
    if (!theirs.some((message) => message.parts.some((part) => part.type === "file" && part.mediaType?.startsWith("image/")))) return;
    const started = Date.now();
    try {
      const swap = swapSummarizedPictures(theirs, textOf(reply), this.media());
      for (const message of swap.changed) await this.updateMessageInHistory(message);
      const keys = swap.changed.flatMap((message) => message.parts.flatMap((part) => pictureKey(part) ?? []));
      if (keys.length) await this.ctx.storage.put(SWAPPED_PICTURES, keys);
      if (swap.missing || swap.unstored) {
        console.log("pic-summary: pictures kept as they were", {
          pictures: swap.pictures, swapped: swap.swapped, missing: swap.missing, unstored: swap.unstored, ms: Date.now() - started
        });
      }
    } catch (error) {
      console.error("pic-summary: swap failed", { kind: error instanceof Error ? error.name : typeof error, ms: Date.now() - started });
    }
  }

  /** The pictures this reply opened with read_attached_picture and was shown (picture-summary.ts). */
  private async noteOpenedPictures(reply: UIMessage): Promise<void> {
    const ids = reply.parts.flatMap((part) => {
      const call = part as { type: string; toolCallId?: string; state?: string; output?: { shown?: boolean } };
      return call.type === "tool-read_attached_picture" && call.state === "output-available" && call.output?.shown && call.toolCallId ? [call.toolCallId] : [];
    });
    if (ids.length) await this.ctx.storage.put(OPENED_PICTURES, ids);
  }

  /**
   * The request right after pictures were swapped for their summaries, or after an opened picture's result became its
   * placeholder: its messages changed from that one on, so the message before it is marked for the cache, which still
   * holds the conversation up to there.
   */
  private async markBeforeSwapped(messages: ModelMessage[], cache: CacheControl | null): Promise<ModelMessage[]> {
    const keys = (await this.ctx.storage.get<string[]>(SWAPPED_PICTURES)) ?? [];
    const opened = (await this.ctx.storage.get<string[]>(OPENED_PICTURES)) ?? [];
    if (!keys.length && !opened.length) return messages;
    await this.ctx.storage.delete([SWAPPED_PICTURES, OPENED_PICTURES]);
    if (!cache) return messages;
    const marks = keys.map((key) => `[attached picture key=${key}]`);
    const changed = messages.findIndex((message) => Array.isArray(message.content) && (message.role === "user"
      ? message.content.some((part) => part.type === "text" && marks.some((mark) => part.text.startsWith(mark)))
      : message.role === "tool" && message.content.some((part) => part.type === "tool-result" && opened.includes(part.toolCallId))));
    if (changed < 1) return messages;
    return messages.map((message, i) => i === changed - 1
      ? ({ ...message, providerOptions: { ...message.providerOptions, anthropic: { ...message.providerOptions?.anthropic, cacheControl: cache } } } as ModelMessage)
      : message);
  }

  /** What lasts from her turn's web searches goes into Aelios as world knowledge (web/learn.ts), after the reply. */
  private learn(asked: string, searches: Searched[], reply: string): void {
    const memory = aeliosConfig(this.cfg);
    const compressor = this.cfg.WEB_LEARN?.trim().toLowerCase() === "off" || !memory ? null : this.compressor("learn");
    const model = compressor?.model;
    if (!memory || !model) return;
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: this.tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    this.ctx.waitUntil(
      learnFromSearch({ model, memory, asked, searches, reply, day, onStep: compressor?.onStep })
        .then((saved) => console.log("learn: facts saved from web search", { saved }))
        .catch((error) => console.error("learn: failed", { error: String(error) }))
    );
  }

  private userMessageBefore(id: string): { id: string; text: string } | null {
    const messages = this.messages;
    const index = messages.findIndex((message) => message.id === id);
    for (let i = (index < 0 ? messages.length : index) - 1; i >= 0; i -= 1) {
      if (messages[i].role === "user") return { id: messages[i].id, text: textOf(messages[i]).trim() };
    }
    return null;
  }

  override getDefaultTimezone(): string {
    return this.tz;
  }

  override getScheduledTasks(): ThinkScheduledTasks {
    const schedule = this.cfg.CHECKIN_SCHEDULE?.trim();
    if (!schedule) return {};
    return {
      checkin: {
        schedule,
        prompt: () => checkinPrompt(stamp(new Date(), this.tz), this.canOfferProactiveCall() ? proactiveCallPromptHint() : "")
      } as ThinkScheduledTask
    };
  }

  async command(name: string): Promise<string> { return this.channelsService().command(name); }

  /** Read the stored branch once, keeping the light web projection in memory instead of the SDK's raw messages. */
  private async readWebHistory(): Promise<StoredWebHistory> {
    const lines: WebLine[] = [];
    const taskIds = new Map<string, string[]>();
    let via: WebLine["via"] = null;
    // The task the latest note was about: its card goes with the reply to it.
    let about: string | null = null;
    for (const message of (await this.session.getRecentHistory(this.hydrationByteBudget)).messages) {
      const text = textOf(message).trim();
      const meta = message.metadata as { at?: number; messenger?: { messengerId?: string; message?: { createdAt?: string } } } | undefined;
      const sentAt = meta?.messenger?.message?.createdAt;
      const at = meta?.at ?? (sentAt ? new Date(sentAt).getTime() : null);
      if (message.id.startsWith("compaction_")) {
        lines.push({ id: message.id, role: "assistant", kind: "letter", text, at: null, via: null });
        continue;
      }
      if (message.role === "user") {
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
        const sticker = own?.sticker ? this.stickerService().byKey(own.sticker) : null;
        lines.push({
          id: message.id,
          role: "user",
          kind: "chat",
          text: [said, ...Array(gone).fill("[图片]")].filter(Boolean).join("\n"),
          at,
          via,
          ...(pictures ? { pictures } : {}),
          ...(own?.files?.length ? { attached: own.files } : {}),
          ...(voice ? { voice } : {}),
          ...(own?.quote ? { quote: own.quote } : {}),
          ...(own?.sticker ? { stickers: [{ url: `${residentPrefix(this.residentId)}/stickers/${own.sticker}`, video: sticker?.video ?? false }] } : {})
        });
        continue;
      }
      if (message.role !== "assistant") continue;
      const activity = activityOf(message.parts);
      const stickers = this.stickerService().sentStickers(message.parts as never);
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
    const media = this.media();
    const spoken = media.spokenOf(replies);
    const kept = media.keptAmong(lines.filter((line) => line.voice?.key).map((line) => line.id).concat([...spoken.keys()]));
    const files = this.madeFiles().ofReplies(replies);
    const cards = new Map(this.tasksService().cards([...new Set([...taskIds.values()].flat())])?.map((card) => [card.id, card]));
    const decorated = lines.map((line) => {
      const voice = spoken.get(line.id);
      const finishing = voice ? undefined : this.voiceService().getFinishingVoice(line.id);
      const liveVoice = finishing?.live();
      const voicePending = Boolean(finishing);
      const made = files.get(line.id);
      const tasks = taskIds.get(line.id)?.map((id) => cards.get(id)).filter((card) => card !== undefined);
      const isKept = kept.has(line.id);
      if (!voice && !liveVoice && !voicePending && !made && !tasks?.length && !isKept) return line;
      return {
        ...line,
        ...(voice ? { voice } : {}),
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
      if (this.proactiveCallService().hasTurnCall(requestId)) continue;
      if (!this.#draftActive?.()) {
        this.#drafts.delete(requestId);
        this.#webTurns.get(requestId)?.speech?.cancel();
        this.webChanged();
        continue;
      }
      if (draft.via === "checkin") continue;
      const finalUser = lines.findLastIndex((line) => line.role === "user");
      const partialIndex = lines.findIndex((line, i) => i > finalUser && line.role === "assistant" && line.kind === "chat");
      const voice = this.#webTurns.get(requestId)?.speech?.live();
      const activity = activityOf(draft.parts);
      const text = withoutStickerMarks(textOf({ parts: draft.parts }), true);
      const stickers = this.stickerService().sentStickers(draft.parts);
      const tasks = this.tasksService().cards(taskIdsOf(draft.parts, null));
      if (partialIndex >= 0) {
        const partial = { ...lines[partialIndex], pending: true };
        if (activity.length) partial.activity = activity;
        if (voice) partial.liveVoice = voice;
        if (text) partial.text = text;
        if (stickers) partial.stickers = stickers;
        if (tasks) partial.tasks = tasks;
        lines[partialIndex] = partial;
      } else if (text || activity.length || stickers) {
        lines.push({ id: draft.id, role: "assistant", kind: "chat", text, at: draft.at, via: draft.via, activity, pending: true, ...(voice ? { liveVoice: voice } : {}), ...(stickers ? { stickers } : {}), ...(tasks ? { tasks } : {}) });
      }
    }
    this.proactiveCallService().touchWebSeen();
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
  private async chatHits(query: string, before: number | undefined, page: number, skip = ""): Promise<{ results: ChatHit[]; next: number | null }> {
    const sessionId = this.session.sessionId;
    // Long messages keep the rest of their JSON in continuation rows: those are read whole and checked here.
    const rows = this.sql<{ id: string; seq: number; content: string; chunks: number; created_at: number }>`
      WITH RECURSIVE path(id, depth) AS (
        SELECT id, 0 FROM cf_agents_session_messages WHERE session_id = ${sessionId}
          AND seq = (SELECT MAX(seq) FROM cf_agents_session_messages WHERE session_id = ${sessionId})
        UNION ALL
        SELECT m.parent_id, p.depth + 1 FROM path p JOIN cf_agents_session_messages m ON m.session_id = ${sessionId} AND m.id = p.id
        WHERE m.parent_id IS NOT NULL AND p.depth < ${PATH_MAX}
      )
      SELECT m.id, m.seq, m.content, m.content_chunks AS chunks, m.created_at FROM path p
      JOIN cf_agents_session_messages m ON m.session_id = ${sessionId} AND m.id = p.id
      WHERE m.seq < ${before ?? Number.MAX_SAFE_INTEGER} AND (m.content_chunks > 0 OR m.content LIKE ${storedLike(query)} ESCAPE '\\')
      ORDER BY m.seq DESC LIMIT ${SEARCH_ROWS}`;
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
    return { results, next: rows.length === SEARCH_ROWS ? rows[rows.length - 1].seq : null };
  }

  /** A hit opened on the web page: the messages around it on the current branch, it marked. */
  async webChatAround(id: string): Promise<{ lines: ChatLine[] } | { error: string }> {
    const sessionId = this.session.sessionId;
    const path = this.sql<{ id: string; depth: number }>`
      WITH RECURSIVE path(id, depth) AS (
        SELECT id, 0 FROM cf_agents_session_messages WHERE session_id = ${sessionId}
          AND seq = (SELECT MAX(seq) FROM cf_agents_session_messages WHERE session_id = ${sessionId})
        UNION ALL
        SELECT m.parent_id, p.depth + 1 FROM path p JOIN cf_agents_session_messages m ON m.session_id = ${sessionId} AND m.id = p.id
        WHERE m.parent_id IS NOT NULL AND p.depth < ${PATH_MAX}
      )
      SELECT id, depth FROM path ORDER BY depth DESC`;
    const at = path.findIndex((row) => row.id === id);
    if (at < 0) return { error: "这条已经不在现在的聊天里了" };
    // Notes and empty turns are left out, so a few more are read than are shown.
    const ids = path.slice(Math.max(0, at - 3 * AROUND), at + 3 * AROUND + 1).map((row) => row.id);
    const rows = this.sql<{ id: string; seq: number; content: string; chunks: number; created_at: number }>`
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
    if (row.chunks > 0) return ((await this.session.getMessage(row.id).catch(() => null)) as UIMessage | null) ?? null;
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
    const sticker = input.sticker ? this.stickerService().byKey(String(input.sticker)) : null;
    if (input.sticker && !sticker) return { error: "这张表情包不在开着的包里了" };
    const stored: string[] = [];
    if (input.voice) {
      const heardIt = await this.voiceService().hearWebVoice(input.voice, Boolean(input.call));
      if ("error" in heardIt) return heardIt;
      stored.push(heardIt.key);
      said = said ? `${said}\n${heardIt.line}` : heardIt.line;
      metadata.voice = { key: heardIt.key, seconds: heardIt.seconds };
      if (input.call) metadata.call = true;
    }
    const aux = loaded.length ? this.compressor("file") : null;
    const files = loaded as Exclude<(typeof loaded)[number], { error: string }>[];
    const texts = await Promise.all(files.map((file) => toText(this.env.AI, file)));
    const summaries = await Promise.all(files.map((file, n) => summarize(aux, file, texts[n])));
    for (const [n, file] of files.entries()) {
      const kept = this.media().put("file", file.type, file.bytes);
      if ("error" in kept) {
        for (const key of stored) this.media().remove(key);
        return kept;
      }
      stored.push(kept.key);
      if (texts[n]) this.media().putText(kept.key, texts[n]!);
      pictures.push(chatLine(file, kept.key, summaries[n]));
      (metadata.files ??= []).push({ name: file.name, size: file.bytes.length });
    }
    if (sticker) {
      said = `${said}${said ? "\n" : ""}${stickerInputMark(sticker)}`;
      metadata.sticker = String(input.sticker);
    }
    if (!said && !pictures.length) return { status: "empty" };
    let lead = "";
    if (input.quote) {
      const quoted = await this.session.getMessage(String(input.quote)).catch(() => null);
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
    // Answered together with what else she sends within DEBOUNCE_SECONDS, as on Telegram (web-burst.ts). On a call
    // the page has already waited for her to stop talking, so the reply starts at once.
    return this.#webBurst.add(
      {
        id: crypto.randomUUID(),
        role: "user",
        parts: [{ type: "text", text: `[${stamp(new Date(), this.tz)}] ${lead}${said}` }, ...pictures],
        metadata
      },
      metadata.call ? 0 : undefined
    );
  }

  private voiceDesignService(): VoiceDesignService {
    return this.#voiceDesignService ??= new VoiceDesignService({
      cfg: () => this.cfg,
      timeZone: () => this.tz,
      name: () => this.webIdentity().name,
      setting: (key) => this.configService().settings(key)?.value,
      saveSetting: (key, value) => this.configService().saveSetting(key, value),
      storeVoiceId: (id) => this.configService().storeConfig("VOICE_ID", id),
      addNotice: (text) => this.addNotice(text),
      transaction: (work) => this.ctx.storage.transactionSync(work),
      submitMessages: (messages, options) => this.submitMessages(messages, options),
      inspectSubmission: (id) => this.inspectSubmission(id),
      cancelSubmission: (id) => this.cancelSubmission(id),
      message: (id) => this.session.getMessage(id),
      textOf,
      waitUntil: (work) => this.ctx.waitUntil(work)
    });
  }

  async webStartVoiceDesign(previousId: string) { return this.voiceDesignService().webStartVoiceDesign(previousId); }

  protected override async onSubmissionStatus(submission: ThinkSubmissionInspection): Promise<void> {
    return this.voiceDesignService().onSubmissionStatus(submission);
  }

  private async recoverVoiceDesign(): Promise<void> { return this.voiceDesignService().recover(); }

  #webBurst = new WebBurst(
    async (take) => {
      const saved = await this.saveMessages(async () => {
        const signal = AbortSignal.timeout(75_000);
        const prepared: UIMessage[] = [];
        for (const message of take()) prepared.push(signal.aborted ? message : await this.prepareIncoming(message, signal));
        return prepared;
      });
      return { status: saved.status };
    },
    () => num(this.env.DEBOUNCE_SECONDS, 3) * 1000
  );

  /** While a reply asked for again runs: the id its calls go to Aelios with, so it is recorded as a new exchange. */
  #redo: string | null = null;

  /**
   * Its latest reply taken back from the web page (take-back.ts): deleted, and with `again` her message answered
   * anew, like a message she sent from there. Not while it is still replying.
   */
  async webTakeBack(id: string, again: boolean): Promise<{ status: string } | { error: string }> {
    if (this.#draftActive?.() || this.letterJob() || this.#webBurst.waiting) return { error: "它还在说，等它说完" };
    const plan = takeBack(this.messages, id);
    if ("error" in plan) return plan;
    if (again && !plan.again) return { error: "这条不是回你的话，没法重新回" };
    await this.session.deleteMessages(plan.ids);
    for (const message of plan.ids) {
      this.voiceService().dropWebVoice(message);
      this.media().removeSpoken(message);
    }
    // Files it made go with it from the web page (a copy sent to a chat stays there).
    for (const files of this.madeFiles().ofReplies(plan.ids).values()) for (const file of files) this.media().remove(file.key);
    if (!again) return { status: "removed" };
    this.#redo = crypto.randomUUID();
    try {
      return { status: (await this.saveMessages([])).status };
    } finally {
      this.#redo = null;
    }
  }

  /** A picture sent from the web page, as the model reads it: shrunk like one from Telegram (pictures.ts). */
  private async webPicturePart(picture: { data?: unknown }): Promise<UIMessage["parts"][number] | { error: string }> {
    let bytes: Uint8Array;
    try {
      bytes = Uint8Array.from(atob(String(picture.data ?? "")), (c) => c.charCodeAt(0));
    } catch {
      return { error: "图片没传完整，再发一次" };
    }
    if (!bytes.length || bytes.length > WEB_PICTURE_MAX_BYTES) return { error: `图片太大了，最多 ${WEB_PICTURE_MAX_BYTES / 1024 / 1024} MB` };
    const shrink = shrinkWith(this.env.IMAGES);
    if (shrink) {
      const smaller = await shrink(bytes).catch((error) => (console.error("pictures: could not shrink", { error: String(error) }), null));
      if (smaller) bytes = smaller;
    }
    const type = sniff(bytes);
    if (!type?.startsWith("image/") || type === "image/svg+xml") return { error: "这不是一张能看的图片（要 JPEG、PNG、WebP 或 GIF）" };
    if (bytes.length > PICTURE_SEND_BYTES) return { error: "图片太大了，模型看不了，换一张小一点的" };
    let binary = "";
    for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    return { type: "file", mediaType: type, url: `data:${type};base64,${btoa(binary)}` };
  }

  // ---- the web door's own things: pictures, voices, the avatar and name, notices, commands ----

  #mediaStore: MediaStore | null = null;
  #madeFileStore: MadeFiles | null = null;
  /** Web turns now running, with their optional speech jobs. */
  #webTurns = new Map<string, { speech?: ReplyVoice }>();

  private proactiveCallService(): ProactiveCallService {
    return this.#proactiveCallService ??= new ProactiveCallService({
      sql: this.sqlShownOnWeb(),
      residentId: this.residentId,
      cfg: () => this.cfg,
      timeZone: () => this.tz,
      activeRequestId: () => this.activeTurn?.requestId,
      storage: this.ctx.storage,
      scheduleTimeout: (when, id) => this.schedule(when, "proactiveCallTimeout", { id }, { idempotent: true }),
      cancelSchedule: (id) => this.cancelSchedule(id),
      addMessages: (messages) => this.addMessages(messages),
      stopHeartbeats: () => this.stopHeartbeats(),
      planIdleLetter: (activity) => this.planIdleLetter(activity),
      speakOpening: (id, opening) => this.voiceService().speakOpening(id, opening),
      postProactiveReply: (text, id) => this.postProactiveReply(text, id),
      webChanged: () => this.webChanged(),
      webHistoryChanged: () => this.webHistoryChanged(),
      waitUntil: (work) => this.ctx.waitUntil(work)
    });
  }

  private canOfferProactiveCall(now?: number): boolean { return this.proactiveCallService().canOffer(now); }
  private async recoverProactiveCalls(): Promise<void> { return this.proactiveCallService().recover(); }
  async proactiveCallTimeout(payload: { id: string }): Promise<void> { return this.proactiveCallService().proactiveCallTimeout(payload); }
  async webAnswerProactiveCall(input: { id?: unknown; residentId?: unknown; clientId?: unknown }) { return this.proactiveCallService().webAnswerProactiveCall(input); }
  async webDeclineProactiveCall(input: { id?: unknown; residentId?: unknown; clientId?: unknown }) { return this.proactiveCallService().webDeclineProactiveCall(input); }

  private media(): MediaStore {
    this.#mediaStore ??= new MediaStore(
      this.sqlShownOnWeb(),
      (key) => this.readingNotes().remove({ key }),
      // A file removed while in R2 (a reply taken back): its copy there goes too, once R2 is bound.
      () => this.ctx.waitUntil(this.voiceService().clearKeptCopies().catch(() => {})),
      // The name a voice sent to R2 by the earlier draft went under.
      (key) => `${keptPrefix(this.residentId)}${key}`
    );
    return this.#mediaStore;
  }

  private madeFiles(): MadeFiles {
    this.media();
    this.#madeFileStore ??= new MadeFiles(this.sqlShownOnWeb());
    return this.#madeFileStore;
  }

  /** A file a reply handed over, for the web page to open or download. */
  webFile(key: string): Uint8Array | null {
    return this.madeFiles().get(key) && this.media().kindOf(key) === "file" ? (this.media().get(key)?.bytes ?? null) : null;
  }

  #readingNotes: ReadingNotes | null = null;

  private readingNotes(): ReadingNotes {
    this.#readingNotes ??= new ReadingNotes((strings, ...values) => this.sql(strings, ...(values as never[])));
    return this.#readingNotes;
  }

  private async readingFileAt(input: unknown, revision: unknown) {
    const file = readingFile(input);
    if (!file || typeof revision !== "string" || !/^[0-9a-f]{64}$/.test(revision)) {
      return { status: 400, error: "缺少要批注的文件或版本" };
    }
    const made = "key" in file ? this.madeFiles().get(file.key) : null;
    const bytes = "key" in file ? this.webFile(file.key) : await this.webThreadFile(file.id, file.path);
    if (!bytes) {
      this.readingNotes().remove(file);
      return { status: 404, error: "找不到这个文件了" };
    }
    const name = "path" in file ? file.path : made?.name ?? "";
    const doc = await readingDocument(JSON.stringify(file), name, bytes);
    if (!doc) return { status: 400, error: "批注支持 1 MB 以内的 UTF-8 文本和 Markdown" };
    if (doc.revision !== revision) return { status: 409, error: "文件已经更新，重新打开后再选一段" };
    return { ...doc, file };
  }

  async webReadingNotes(input: unknown, revision: unknown) {
    if (this.cfg.READING_NOTES?.trim().toLowerCase() === "off") return { notes: null };
    const doc = await this.readingFileAt(input, revision);
    return "error" in doc ? doc : { notes: this.readingNotes().list(doc) };
  }

  async webReadingNote(input: unknown, revision: unknown, selection: unknown) {
    if (this.cfg.READING_NOTES?.trim().toLowerCase() === "off") return { status: 403, error: "文件批注已在设置里关闭" };
    const doc = await this.readingFileAt(input, revision);
    if ("error" in doc) return doc;
    const passage = passageIn(doc, selection);
    if (!passage) return { status: 400, error: "请在当前文件里选一段文字（最多 1200 字）" };
    try {
      const note = await this.readingNotes().add(doc, passage, async () => {
        const name = this.savedModel() || this.defaultModel;
        const result = await generateText({
          model: this.resolveModel(this.chatModel(name, { auxiliary: true, thinking: false })),
          ...annotationContext(doc, passage),
          maxOutputTokens: 2048,
          maxRetries: 0,
          abortSignal: AbortSignal.timeout(30_000),
          onStepEnd: (step) => this.recordUsage(step, { kind: "annotation", via: "" })
        });
        if (result.finishReason === "length") throw new Error("模型写到一半就到了输出上限，请再试一次");
        if (result.finishReason === "content-filter") throw new Error("模型没能完成这条批注");
        const available = "key" in doc.file
          ? this.media().kindOf(doc.file.key) === "file"
          : !("error" in await this.readingFileAt(doc.file, doc.revision));
        if (!available) throw new Error("文件已删除或更新，请重新打开");
        return result.text;
      });
      return { note };
    } catch (error) {
      const reason = hideUrls(error instanceof Error ? error.message : String(error)).slice(0, 200);
      return { status: 502, error: `批注没写出来，${reason}` };
    }
  }

  /** A picture of a message, by its place among the message's pictures. Null when there is none (any more). */
  async webPicture(id: string, n: number): Promise<{ type: string; bytes: Uint8Array } | null> {
    const message = await this.session.getMessage(id).catch(() => null);
    const part = message?.parts.filter(isPicturePart)[n];
    const key = part && pictureKey(part);
    if (key) return keptPicture(this.media(), key);
    const found = part?.type === "file" ? part.url?.match(/^data:([^;,]+);base64,(.*)$/s) : null;
    if (!found || !found[1].startsWith("image/") || found[1] === "image/svg+xml") return null;
    try {
      return { type: found[1], bytes: Uint8Array.from(atob(found[2]), (c) => c.charCodeAt(0)) };
    } catch {
      return null;
    }
  }

  private voiceService(): VoiceService {
    return this.#voiceService ??= new VoiceService({
      cfg: () => this.cfg,
      residentId: this.residentId,
      timeZone: () => this.tz,
      name: () => this.configService().name(),
      keptBucket: this.env.KEPT_VOICES,
      storage: this.ctx.storage,
      media: () => this.media(),
      telegramConfig: () => this.channelsService().telegramConfig(),
      wecomApi: () => this.channelsService().wecomApi(),
      herThread: () => this.herThread(),
      message: (id) => this.session.getMessage(id),
      textOf,
      userVoiceText: (message) => withoutFiles(message).replace(STAMP_PREFIX, "").replace(QUOTE_MARK, "").replace(VOICE_MARK, "").trim(),
      webChanged: () => this.webChanged(),
      waitUntil: (work) => this.ctx.waitUntil(work)
    });
  }

  async webMedia(key: string, part = false): Promise<MediaFile | null> { return this.voiceService().webMedia(key, part); }
  async webSpeak(id: string) { return this.voiceService().webSpeak(id); }
  async webKeepVoice(id: string, on: boolean) { return this.voiceService().webKeepVoice(id, on); }
  webKeptVoices() { return this.voiceService().webKeptVoices(); }

  async webCommand(name: string) { return this.channelsService().webCommand(name); }

  webIdentity(): WebIdentity { return this.configService().webIdentity(); }
  avatarType() { return this.configService().avatarType(); }
  webSetAvatar(bytes: Uint8Array) { return this.configService().webSetAvatar(bytes); }
  webRemoveAvatar() { return this.configService().webRemoveAvatar(); }
  avatarFile(key: string): MediaFile | null { return this.configService().avatarFile(key); }

  /** The web page's own notices, oldest first: a few weeks of them. */
  private notices(): { id: string; at: number; text: string }[] {
    this.sql`CREATE TABLE IF NOT EXISTS res_web_notices (at INTEGER NOT NULL, text TEXT NOT NULL)`;
    return this.sql<{ rowid: number; at: number; text: string }>`SELECT rowid, at, text FROM res_web_notices ORDER BY at`.map((row) => ({
      id: `notice_${row.rowid}`,
      at: row.at,
      text: row.text
    }));
  }

  private addNotice(text: string): void {
    this.notices();
    this.sql`INSERT INTO res_web_notices (at, text) VALUES (${Date.now()}, ${text})`;
    this.sql`DELETE FROM res_web_notices WHERE at < ${Date.now() - 30 * 86400_000} OR rowid NOT IN (SELECT rowid FROM res_web_notices ORDER BY at DESC LIMIT 50)`;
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
  private webChanged(): void {
    this.#webRev += 1;
    this.#webProjection = null;
  }

  private webHistoryChanged(): void {
    this.#webHistoryRead = null;
    this.webChanged();
  }

  /**
   * The sql tag for a store the web page shows from (tasks, voices): a write that changes a row changes the version.
   * One that changes none does not: every look reads the waiting list, whose reads first clear out old rows, and
   * counting those would give every look a new version, so the page would never get `same` back (webLook).
   */
  private sqlShownOnWeb(changed = () => this.webChanged()): Sql {
    return (strings, ...values) => {
      if (!/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(strings[0])) return this.sql(strings, ...(values as never[])) as never;
      const query = strings.reduce((text, part, i) => text + part + (i < values.length ? "?" : ""), "");
      const cursor = this.ctx.storage.sql.exec(query, ...(values as SqlStorageValue[]));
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
    const calls = this.proactiveCallService();
    calls.noteWebSeen(now);
    await calls.expireOverdueProactiveCalls(now);
    const waiting = this.machineService().webWaiting();
    const permissions = chatPermissions(waiting.items);
    const voiceDesign = this.voiceDesignService().view();
    const incomingCall = calls.incoming(now);
    const rev = `${this.#webBoot}.${this.#webRev}`;
    const turn = this.#chatStop.current();
    if (since && since === rev && !this.#drafts.size) {
      return { same: true, rev, turn, permissions, waiting, voiceDesign, incomingCall };
    }
    return { data: await this.webHistory(), rev, turn, permissions, waiting, voiceDesign, incomingCall };
  }

  /** Cancels only the current chat turn; queued messages and machine jobs are untouched. */
  webStop(requestId?: string): StopResult {
    const result = this.#chatStop.stop(requestId, (id) => {
      this.#webTurns.get(id)?.speech?.cancel();
      this.cancelChat(id, "Stopped by the user.");
    });
    this.webChanged();
    return result;
  }

  async webChoose(taskId: string, choice: string) { return this.tasksService().webChoose(taskId, choice); }
  webSettle(taskId: string) { return this.tasksService().webSettle(taskId); }

  // ---- browser and native push to the devices that turned it on ----

  /** The VAPID key pair this resident signs pushes with: made once, kept in storage. */
  private pushService(): PushService {
    return this.#pushService ??= new PushService({
      sql: (strings, ...values) => this.sql(strings, ...values),
      residentId: this.residentId,
      cfg: () => this.cfg,
      env: this.env,
      storage: this.ctx.storage,
      fcmClient: new FcmClient(),
      webIdentity: () => this.webIdentity(),
      pushHome: () => getAgentByName(this.env.RESIDENT, DEFAULT_RESIDENT)
    });
  }

  async pushKeysForAll() { return this.pushService().pushKeysForAll(); }
  async webPush() { return this.pushService().webPush(); }
  async webPushSubscribe(value: unknown) { return this.pushService().webPushSubscribe(value); }
  async webPushUnsubscribe(endpoint: string) { return this.pushService().webPushUnsubscribe(endpoint); }
  async nativePushSubscribe(value: unknown, previous?: unknown) { return this.pushService().nativePushSubscribe(value, previous); }
  async nativePushUnsubscribe(value: unknown) { return this.pushService().nativePushUnsubscribe(value); }
  nativePushDeviceAdd(token: string, previous?: string): void { this.pushService().nativePushDeviceAdd(token, previous); }
  pushDevices(): number { return this.pushService().pushDevices(); }
  pushDeviceAdd(target: PushTarget): void { this.pushService().pushDeviceAdd(target); }
  pushDeviceDrop(endpoint: string): void { this.pushService().pushDeviceDrop(endpoint); }
  async webPushTest() { return this.pushService().webPushTest(); }
  async pushToDevices(payload: string, options: { urgency: "high" | "normal"; topic: string }) { return this.pushService().pushToDevices(payload, options); }

  private async pushOut(text: string, why: "proactive" | "delivered" | "reply"): Promise<void> {
    return this.pushService().pushOut(text, why);
  }

  private async tryModel(model: string): Promise<boolean> {
    const result = await generateText({
      model: this.resolveModel(this.chatModel(model, { auxiliary: true })),
      // Shaped like a real turn (a system prompt and the cache marker), so a model that would fail in the chat fails here.
      system: "You are a test assistant.",
      prompt: "Reply with one word: ok",
      maxOutputTokens: 64,
      providerOptions: promptCache(this.cfg),
      abortSignal: AbortSignal.timeout(30_000),
      onStepEnd: (step) => this.recordUsage(step, { kind: "trial", via: "" })
    });
    return result.response.headers?.[MEMORY_HEADER] !== "off";
  }

  async webModel() { return this.configService().webModel(); }
  async webModels() { return this.configService().webModels(); }
  async webSetModel(id: string) { return this.configService().webSetModel(id); }
  async webPersona() { return this.configService().webPersona(); }
  async webSetPersona(text: string) { return this.configService().webSetPersona(text); }
  async webConfig() { return this.configService().webConfig(); }
  async webSetConfig(key: string, raw: string) { return this.configService().webSetConfig(key, raw); }

  telegramAllowed(): string { return this.channelsService().telegramAllowed(); }
  telegramGate(given: string): boolean { return this.channelsService().telegramGate(given); }

  // ---- updating itself from the signed releases (self-update.ts); only the first resident keeps this ----

  /** Where releases come from: git.dan9.si, or RESIDENT_UPSTREAM_URL for a copy published elsewhere (still signed by RELEASE_KEYS). */
  private releaseSource(): Source {
    return { upstream: this.env.RESIDENT_UPSTREAM_URL?.trim() || undefined, token: this.env.RESIDENT_UPDATE_CLOUDFLARE_TOKEN?.trim() || undefined };
  }

  /** The update card on the settings page: this version, the newest release, and how the last update went. */
  updateInfo(running: Running, fresh: boolean): Promise<UpdateView> {
    return updateView(this.ctx.storage, running, fresh, this.releaseSource());
  }

  /** Keep the Cloudflare token the update uses, once it is shown to find this very Worker. */
  updateConnect(running: Running, token: string) {
    return updateConnect(this.ctx.storage, running, token);
  }

  /** Drop the kept token and what the last update did. */
  updateForget(): Promise<void> {
    return updateForget(this.ctx.storage);
  }

  /** Start installing the newest release; the page follows it with updateInfo. */
  updateStart(running: Running) {
    return updateStart(this.ctx.storage, running, (work) => this.ctx.waitUntil(work), this.releaseSource());
  }

  telegramToken(): string { return this.channelsService().telegramToken(); }
  async telegramCommand(name: string, chatId: string): Promise<void> { return this.channelsService().telegramCommand(name, chatId); }
  async telegramSetup(given: string, origin: string) { return this.channelsService().telegramSetup(given, origin); }
  async webTelegramConnect() { return this.channelsService().webTelegramConnect(); }
  private async repairMenuButton(): Promise<void> { return this.channelsService().repairMenuButton(); }

  /** Whether long-term memory is set up, for the web page. */
  hasMemory(): boolean {
    return Boolean(aeliosConfig(this.cfg));
  }

  /** The heart on the web page: keep a line in Aelios' precious memories. */
  async webPin(content: string): Promise<boolean> {
    const memory = aeliosConfig(this.cfg);
    return Boolean(memory && content.trim() && (await pin(memory, content.trim())));
  }

  /**
   * The address the resident is reached at, from the web page and /tg/setup: an OAuth sign-in started from the
   * chat (where no request says it) comes back here.
   */
  async noteOrigin(origin: string): Promise<void> {
    // Another resident's address carries its prefix (residents.ts): /r/<its id> and nothing else.
    const prefix = residentPrefix(this.residentId);
    if (prefix && !origin.endsWith(prefix)) return;
    const bare = prefix ? origin.slice(0, -prefix.length) : origin;
    if (!/^https:\/\/[^/]+$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(bare)) return;
    if ((await this.ctx.storage.get<string>("origin")) !== origin) await this.ctx.storage.put("origin", origin);
  }

  private registryService(): ResidentRegistryService {
    return this.#registryService ??= new ResidentRegistryService({
      sql: (strings, ...values) => this.sql(strings, ...values),
      residentId: this.residentId,
      storage: this.ctx.storage,
      scheduleWipe: (seconds, job) => this.schedule(seconds, "residentWipeAgain", job),
      telegramConfig: () => this.channelsService().telegramConfig(),
      keptVoices: () => this.voiceService(),
      destroy: () => this.destroy(),
      residentStub: (id) => getAgentByName(this.env.RESIDENT, id)
    });
  }

  residentIds() { return this.registryService().residentIds(); }
  async saidAt() { return this.registryService().saidAt(); }
  residentKnown(id: string) { return this.registryService().residentKnown(id); }
  residentAdd(id: string) { return this.registryService().residentAdd(id); }
  async residentRemove(id: string) { return this.registryService().residentRemove(id); }
  async residentWipeAgain(payload: { id: string; wait?: number }) { return this.registryService().residentWipeAgain(payload); }
  async residentForgetting() { return this.registryService().residentForgetting(); }
  async residentForgetProblem() { return this.registryService().residentForgetProblem(); }
  async residentForget() { return this.registryService().residentForget(); }
  async residentForgotten() { return this.registryService().residentForgotten(); }

  private groupsService(): GroupService {
    return this.#groupsService ??= new GroupService({
      sql: (strings, ...values) => this.sql(strings, ...(values as never[])),
      residentId: this.residentId,
      avatarMaxBytes: AVATAR_MAX_BYTES,
      timeZone: () => this.tz,
      media: () => this.media(),
      residentIds: () => this.residentIds(),
      webIdentity: () => this.webIdentity(),
      webPicturePart: (picture) => this.webPicturePart(picture),
      groupSticker: (key) => this.stickerService().groupSticker(key),
      sentStickers: (parts) => this.stickerService().sentStickers(parts as never),
      prepareIncoming: (message) => this.prepareIncoming(message),
      saveMessages: (messages) => this.saveMessages(messages),
      messages: () => this.messages,
      textOf,
      scheduleTurn: (id) => this.schedule(0, "groupTurn", { id }),
      residentStub: (id) => getAgentByName(this.env.RESIDENT, id)
    });
  }

  webGroups() { return this.groupsService().webGroups(); }
  async webGroupCreate(body: Record<string, unknown>) { return this.groupsService().webGroupCreate(body); }
  webGroup(id: string, after: number | null, before: number | null) { return this.groupsService().webGroup(id, after, before); }
  async webGroupSay(id: string, input: { text?: unknown; pictures?: unknown; sticker?: unknown }) { return this.groupsService().webGroupSay(id, input); }
  groupPicture(id: string, seq: number, n: number) { return this.groupsService().groupPicture(id, seq, n); }
  groupSticker(key: string): GroupSticker | null { return this.stickerService().groupSticker(key); }
  webGroupStop(id: string) { return this.groupsService().webGroupStop(id); }
  async webGroupConfig(id: string, body: Record<string, unknown>) { return this.groupsService().webGroupConfig(id, body); }
  webGroupIcon(id: string, bytes: Uint8Array) { return this.groupsService().webGroupIcon(id, bytes); }
  webGroupIconRemove(id: string) { return this.groupsService().webGroupIconRemove(id); }
  webGroupRemove(id: string) { return this.groupsService().webGroupRemove(id); }
  async groupTurn(payload: { id: string }) { return this.groupsService().groupTurn(payload); }
  async groupHear(heard: { group: string; text: string; pictures?: { type: string; bytes: Uint8Array }[] }) { return this.groupsService().groupHear(heard); }

  webMcp() { return this.mcpService().webMcp(); }
  async webAddMcp(name: string, url: string, key: string, origin: string) { return this.mcpService().webAddMcp(name, url, key, origin); }
  async webRetryMcp(id: string) { return this.mcpService().webRetryMcp(id); }
  async webRemoveMcp(id: string) { return this.mcpService().webRemoveMcp(id); }

  webStickers() { return this.stickerService().webStickers(); }
  async webImportStickerZip(bytes: Uint8Array, name: string) { return this.stickerService().webImportStickerZip(bytes, name); }
  async webImportStickerLink(link: string) { return this.stickerService().webImportStickerLink(link); }
  webStickerPack(id: string, on: boolean) { return this.stickerService().webStickerPack(id, on); }
  webRemoveStickerPack(id: string) { return this.stickerService().webRemoveStickerPack(id); }
  webEditSticker(key: string, when: string, emoji: string | undefined) { return this.stickerService().webEditSticker(key, when, emoji); }
  webRemoveSticker(key: string) { return this.stickerService().webRemoveSticker(key); }
  async stickerFile(key: string): Promise<StickerFile | null> { return this.stickerService().stickerFile(key); }
}
