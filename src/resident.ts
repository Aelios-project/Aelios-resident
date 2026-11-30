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
import type { ModelMessage, ToolSet, UIMessage } from "ai";
import { aeliosConfig, fetchBoot, ingest, memoryTools, pin } from "./aelios";
import { keptPrefix } from "./kept-voices";
import { quietAfterTools } from "./after-tools";
import { cacheTtlMs, opensWindow } from "./cache-window";
import { buildContext } from "./request-context";
import { historyAnchor, historyCutoff, historyForWindow } from "./cache-history";
import { installEffectiveHistory } from "./effective-history";
import { historyPathComplete } from "./history-path";
import { TaskWorker } from "./task-worker";
import { ALARM_PREFIX, CHAT_RULES, DEFAULT_PERSONA, SKIP, checkinPrompt, isCheckin, isNote, stamp } from "./prompts";
import { placedProactiveCall, proactiveCallPromptHint } from "./proactive-call";
import { ProactiveCallService } from "./resident/proactive-call-service";
import { VoiceDesignService, VOICE_DESIGN_PREFIX } from "./resident/voice-design-service";
import { VoiceService } from "./resident/voice-service";
import { claudeOnRunPath } from "./claude-run";
import { ConfigService } from "./resident/config-service";
import { ChannelsService } from "./resident/channels-service";
import { DEFAULT_RESIDENT, residentPrefix } from "./residents";
import { shrinkWith, takePictures } from "./pictures";
import { withMessengerFiles } from "./messenger-files";
import { withFollowingPictures, withoutOpenedPictures } from "./picture-summary";
import { MediaStore, type MediaFile } from "./media-store";
import type { PushTarget } from "./web-push";
import { FcmClient } from "./fcm";
import { PushService } from "./resident/push-service";
import type { WebIdentity } from "./resident/types";
import { chatIdOf, splitIntoBubbles } from "./telegram";
import type { Sql } from "./sticker-store";
import { canSend, userOf, wecomConfig } from "./wecom";
import { taskOfNote, threadName, type TaskExecution, type ThreadWorkerPort } from "./cloud-tasks";
import { MachineService } from "./resident/machine-service";
import { HandsService } from "./resident/hands-service";
import { TasksService } from "./resident/tasks-service";
import { openFileTools } from "./file-summary";
import { stickerMarks, withoutStickerMarks } from "./sticker-marks";
import type { StickerFile } from "./stickers";
import { StickerService } from "./resident/stickers-service";
import {
  VOICE_MARK, byWhatItIs, dialectOf, heard, hearing, needsText, replyOf, speaker, unmarked, voiceRules
} from "./voice";
import { webFetchTool } from "./web/fetch";
import { searchSource } from "./web/search";
import { GROUP_HEAD, type GroupSticker } from "./group";
import { GroupService } from "./resident/groups-service";
import { ResidentRegistryService } from "./resident/registry-service";
import type { MadeFiles } from "./made-files";
import { usageLabel, type StepLike } from "./usage";
import { searched, type Searched } from "./web/learn";
import { type Running, type Source, type UpdateView, updateConnect, updateForget, updateStart, updateView } from "./self-update";
import { callbackPage } from "./mcp-servers";
import { McpService, wrapMcpOAuthProvider } from "./resident/mcp-service";
import { AlarmsService } from "./resident/alarms-service";
import { LettersService, idleMinutes } from "./resident/letters-service";
import { MediaLifecycleService, userMessageBefore } from "./resident/media-lifecycle-service";
import { ModelService } from "./resident/model-service";
import { QUOTE_MARK, STAMP_PREFIX, textOf, withoutFiles, WebHistoryService, type WebSaidMeta } from "./resident/web-history-service";
import { WebChatService, type WebSay } from "./resident/web-chat-service";

export type { WebSay } from "./resident/web-chat-service";
export type { WebLine } from "./resident/web-history-service";

// The page makes the avatar a 512-pixel square before it comes.
const AVATAR_MAX_BYTES = 512 * 1024;
// Claude models ("anthropic/…") go out on Anthropic's Messages API, where this asks for prompt caching:
// persona, rules, boot packet and the earlier turns are read from cache on the next turn, for an hour by
// default (CACHE_TTL=5m for five minutes; an hour costs 2x the input price to write, five minutes 1.25x).
// Other providers ignore options under "anthropic".
function promptCache(env: Env) {
  const ttl: "5m" | "1h" = env.CACHE_TTL?.trim() === "5m" ? "5m" : "1h";
  return { anthropic: { cacheControl: { type: "ephemeral" as const, ttl } } };
}

function num(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Token use of the latest model call. Input includes the cached part. */
export type { LastUsage } from "./resident/types";

export type { TelegramState } from "./resident/channels-service";

export type { WebThread, WebThreadLine } from "./resident/tasks-service";

export type { WebModel, WebModels, WebPersona } from "./resident/config-service";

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

  override onChunk({ chunk }: ChunkContext): void {
    const id = this.activeTurn?.requestId;
    if (id) this.webHistoryService().onChunk(id, chunk as { type: string; [key: string]: unknown });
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
  #groupsService?: GroupService;
  #registryService?: ResidentRegistryService;
  #mcpService?: McpService;

  #pushService?: PushService;

  // Lazily created once per object lifetime; mark ready only after the DDL succeeds.
  private turnTableReady = false;

  private ensureTurnTable(): void {
    if (this.turnTableReady) return;
    this.sql`CREATE TABLE IF NOT EXISTS res_turn_flags (request_id TEXT NOT NULL, flag TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (request_id, flag))`;
    this.turnTableReady = true;
  }

  // Kept in SQLite too, so a turn that resumes after a restart still knows what it was.
  private markTurn(id: string, flag: "their" | "outside"): void {
    this.ensureTurnTable();
    this.sql`INSERT OR IGNORE INTO res_turn_flags VALUES (${id}, ${flag}, ${Date.now()})`;
    if (flag === "their") this.#theirTurns.add(id);
    if (flag === "outside") this.#readOutside.add(id);
  }

  private restoreTurn(id: string): void {
    this.ensureTurnTable();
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
    this.webHistoryService().afterToolCall(ctx);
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
    await this.lettersService().recoverOnStart(kind);
    await this.alarmsService().recoverOnStart(kind);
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
      writingLetter: () => this.lettersService().writing(),
      addNotice: (text) => this.addNotice(text),
      webHistoryChanged: () => this.webHistoryChanged(),
      media: () => this.media(),
      avatarMaxBytes: AVATAR_MAX_BYTES,
      groupIcon: (key) => this.groupsService().isIcon(key),
      lastUsage: () => this.modelService().lastUsage(),
      memoryOff: () => this.modelService().memoryOff(),
      tryModel: (model) => this.modelService().tryModel(model),
      telegramState: () => this.channelsService().telegramState(),
      wecomState: () => this.channelsService().wecomState(),
      telegramToken: () => this.telegramToken(),
      telegramTokenChanged: (before) => this.channelsService().telegramTokenChanged(before),
      reconcileSchedules: () => this.internal_reconcileScheduledTasks(),
      rearmAlarms: () => this.alarmsService().rearmAlarms(),
      canOfferProactiveCall: () => this.canOfferProactiveCall(),
      cancelProactiveCalls: () => this.proactiveCallService().cancelRingingCalls("config_off"),
      resetWecom: () => this.channelsService().resetWecom(),
      forgetAeliosBoot: () => this.ctx.storage.delete("aelios_boot"),
      retryLetterDelivery: (memory) => this.lettersService().retryDelivery(memory)
    });
  }

  override getModel(): ThinkModel {
    return this.modelService().chatModel(this.savedModel() || this.defaultModel);
  }

  private savedModel(): string { return this.configService().savedModel(); }
  private get defaultModel(): string { return this.configService().defaultModel; }

  #models?: ModelService;

  private modelService(): ModelService {
    return this.#models ??= new ModelService({
      env: this.env,
      sql: (strings, ...values) => this.sql(strings, ...(values as never[])),
      storage: this.ctx.storage,
      cfg: () => this.cfg,
      timeZone: () => this.tz,
      sessionId: () => this.ctx.id.toString(),
      residentId: () => this.residentId,
      currentModel: () => this.savedModel() || this.defaultModel,
      defaultModel: () => this.defaultModel,
      isVoiceDesignTurn: () => this.isVoiceDesignTurn(),
      redoId: () => this.webChatService().redoId(),
      requestId: () => this.activeTurn?.requestId,
      cacheOptions: () => promptCache(this.cfg),
      resolveModel: (model) => this.resolveModel(model),
      getGateway: (model) => this.getGateway(model),
      siteKeys: () => this.configService().siteKeys(),
      pageCache: () => this.configService().pageCache(),
      media: () => this.media(),
      addNotice: (text) => this.addNotice(text),
      waitUntil: (work) => this.ctx.waitUntil(work)
    });
  }

  override async onStepFinish(step: StepContext): Promise<void> {
    this.setWindow("used_at", Date.now());
    return this.modelService().onStepFinish(step);
  }

  webUsage(before: number | null) { return this.modelService().webUsage(before); }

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
      letters: () => this.lettersService().letters(),
      writeLetter: () => this.lettersService().writeLetter("handoff"),
      model: () => this.savedModel() || this.defaultModel,
      personas: () => this.configService().personas(1),
      idleMinutes: () => idleMinutes(this.cfg),
      letterThreshold: () => this.lettersService().letterThreshold(),
      promptCacheTtl: () => promptCache(this.cfg).anthropic.cacheControl.ttl,
      letterWrite: () => this.webLetter().write,
      letterDelivery: () => this.lettersService().deliveryStatus(),
      lastUsage: () => this.modelService().lastUsage(),
      memoryOff: () => this.modelService().memoryOff(),
      webFetchStatus: () => this.modelService().webFetchStatus(),
      siteKeys: () => this.configService().siteKeys(),
      heartbeatOn: () => this.lettersService().heartbeatOn(),
      heartbeatTimes: () => this.lettersService().heartbeatTimes(),
      quietHoursLine: () => this.lettersService().quietHoursLine(),
      alarmsOn: () => this.alarmsService().alarmsOn(),
      alarmCount: () => this.alarmsService().count(),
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
      const shrink = shrinkWith(this.env.IMAGES);
      const pictured = await takePictures(message, listened ?? context, download, shrink);
      message = await withMessengerFiles(pictured.message, pictured.remainingContext, {
        download, shrink, failedDownloads: pictured.failedDownloads, media: () => this.media(), ai: this.env.AI,
        aux: () => this.modelService().compressor("file"), pictureReader: () => this.modelService().attachmentPictureReader()
      });
    }
    if (typeof message !== "string") message = await this.modelService().prepareIncoming(message);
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
    if (this.modelService().webFetchOn()) tools.web_fetch = webFetchTool(this.modelService().webReader());
    Object.assign(tools, this.modelService().pictureTools(true));
    Object.assign(
      tools,
      openFileTools(() => this.media()),
      this.stickerService().tools(),
      this.voiceService().tools(),
      this.proactiveCallService().tools(),
      this.tasksService().tools(this.mediaLifecycle().fileHost()),
      this.alarmsService().alarmTools(),
      this.configService().ownPersonaTools(),
      this.mcpService().manageTools(),
      this.mcpService().tools()
    );
    return tools;
  }

  #alarmsService?: AlarmsService;

  private alarmsService(): AlarmsService {
    return this.#alarmsService ??= new AlarmsService({
      sql: (strings, ...values) => this.sql(strings, ...(values as never[])),
      env: this.env,
      cfg: () => this.cfg,
      timeZone: () => this.tz,
      requestId: () => this.activeTurn?.requestId,
      writingLetter: () => this.lettersService().writing(),
      fromUser: (id) => this.#theirTurns.has(id),
      canOfferProactiveCall: (now) => this.canOfferProactiveCall(now),
      schedule: (when, callback, payload, options) => this.schedule(when, callback, payload, options),
      cancelSchedule: (id) => this.cancelSchedule(id),
      submitMessages: (messages, options) => this.submitMessages(messages, options),
      inspectSubmission: (id) => this.inspectSubmission(id)
    });
  }

  async alarmRings(payload: { id: string; at?: number }): Promise<void> { return this.alarmsService().alarmRings(payload); }
  webAlarms() { return this.alarmsService().webAlarms(); }
  async webEditAlarm(id: string, when: string) { return this.alarmsService().webEditAlarm(id, when); }
  async webRemoveAlarm(id: string) { return this.alarmsService().webRemoveAlarm(id); }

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
      replyActive: () => Boolean(this.activeTurn || this.webHistoryService().activeDraft()),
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
      recordUsage: (step) => this.modelService().recordUsage(step, { kind: "worker", via: "" }),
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
      model: (id) => this.resolveModel(this.modelService().chatModel(id, { auxiliary: true, thinking: false })),
      requestId: () => this.activeTurn?.requestId,
      writingLetter: () => this.lettersService().writing(),
      fromUser: (id) => this.#theirTurns.has(id),
      messages: () => this.messages,
      textOf,
      media: () => this.media(),
      schedule: (seconds, callback, payload) => this.schedule(seconds, callback, payload),
      removeThreadNotes: (root) => this.webChatService().removeThreadNotes(root),
      webFetchOn: () => this.modelService().webFetchOn(),
      webReader: () => this.modelService().webReader(),
      pictureTools: () => this.modelService().pictureTools(false),
      mcpTools: () => this.mcpService().tools(),
      siteKeys: () => this.configService().siteKeys(),
      recordUsage: (step) => this.modelService().recordUsage(step, { kind: "worker", via: "" }),
      submitMessages: (messages, options) => this.submitMessages(messages, options),
      noteOrigin: (origin) => this.noteOrigin(origin),
      origin: () => this.ctx.storage.get<string>("origin"),
      chatHits: (query, before, page, skip) => this.webHistoryService().chatHits(query, before, page, skip),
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
  #mediaLifecycle?: MediaLifecycleService;

  private mediaLifecycle(): MediaLifecycleService {
    return this.#mediaLifecycle ??= new MediaLifecycleService({
      cfg: () => this.cfg,
      timeZone: () => this.tz,
      storage: this.ctx.storage,
      messages: () => this.messages,
      requestId: () => this.lettersService().writing() ? null : (this.activeTurn?.requestId ?? null),
      trigger: () => this.activeTurn?.trigger,
      turnThread: (id) => this.#turnThread.get(id),
      herThread: () => this.herThread(),
      telegramConfig: () => this.channelsService().telegramConfig(),
      wecomApi: () => this.channelsService().wecomApi(),
      media: () => this.media(),
      madeFiles: () => this.madeFiles(),
      compressor: () => this.modelService().compressor("learn"),
      updateMessage: (message) => this.updateMessageInHistory(message),
      toHer: (text) => this.toHer(text),
      waitUntil: (work) => this.ctx.waitUntil(work)
    });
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
      isLetterTurn: () => this.lettersService().writing(),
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

  /** Pictures read_attached_picture opened this turn for a model that takes them only in her messages. */
  override beforeStep(ctx: PrepareStepContext): StepConfig | void {
    const messages = withFollowingPictures(ctx.messages, this.media());
    // StepConfig omits model from a union with undefined, which loses its fields in the type; messages is supported.
    if (messages) return { messages } as StepConfig;
  }

  webSites() { return this.configService().webSites(); }
  webAddSite(site: string, key: string) { return this.configService().webAddSite(site, key); }
  webRemoveSite(host: string) { return this.configService().webRemoveSite(host); }

  override async beforeTurn(ctx: TurnContext): Promise<TurnConfig> {
    if (this.#theirTurns.size > 20) this.#theirTurns.clear();
    if (this.#readOutside.size > 20) this.#readOutside.clear();
    if (ctx.requestId) this.restoreTurn(ctx.requestId);
    const letter = this.lettersService().letterJob();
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
    this.lettersService().beginTurn(letter, askedForThisTurn);
    if (ctx.requestId) {
      this.modelService().labelTurn(
        ctx.requestId,
        usageLabel({
          asked: askedForThisTurn,
          letter: this.lettersService().writing(),
          task: taskOfNote(askedForThisTurn) !== null,
          messenger: ctx.messenger?.messengerId,
          proactive: !voiceDesign && (ctx.trigger === "scheduled" || ctx.trigger === "submission"),
          group: GROUP_HEAD.test(askedForThisTurn.replace(STAMP_PREFIX, ""))
        })
      );
    }
    const webHistory = this.webHistoryService();
    webHistory.resetTurn();
    const lastSaid = this.messages.findLast((message) => message.role === "user")?.metadata as WebSaidMeta | undefined;
    const onCall = !ctx.messenger && !proactive && !voiceDesign && !this.lettersService().writing() && lastSaid?.call === true
      && /\[voice(?: \d+:\d\d)?(?:, could not be heard)?, on a call\]/.test(askedForThisTurn);
    const callTurnId = onCall ? lastSaid?.callTurnId : undefined;
    this.voiceService().startTurn(callTurnId);
    // A turn in a group chat shows on the group's page, not in this chat.
    if (ctx.requestId && !this.lettersService().writing() && !lastSaid?.group) {
      const via = ctx.messenger
        ? ctx.messenger.messengerId === "wecom"
          ? "wecom"
          : "telegram"
        : !voiceDesign && (proactive || proactiveCallTurn)
          ? "checkin"
          : "web";
      const previous = ctx.trigger === "recovery-continue" ? this.messages.at(-1) : undefined;
      // Think appends recovery-continue to its saved assistant leaf. A retry generates a new reply.
      const prefix = previous?.role === "assistant" ? textOf(previous) : "";
      // activeTurn is async-context-local; a separate history RPC must check it inside the captured turn.
      const withinTurn = AsyncLocalStorage.snapshot();
      const active = () => withinTurn(() => this.activeTurn?.requestId === ctx.requestId);
      webHistory.startDraft(ctx.requestId, via, prefix, () => voiceDesign ? undefined : this.voiceService().webSpeech(Boolean(lastSaid?.voice), onCall, callTurnId), active, callTurnId);
      this.webChatService().startTurn(ctx.requestId, active);
      this.webChanged();
    }
    const thread = ctx.messenger?.thread;
    // Where she last wrote from is where messages outside a turn go.
    if (thread?.isDirectMessage && (await this.herThread()) !== thread.id) {
      await this.ctx.storage.put("door_thread", thread.id);
    }
    const messengerTurn = requestId && thread && !this.lettersService().writing();
    this.stickerService().startTurn(messengerTurn ? thread.id : undefined);
    if (messengerTurn) {
      if (this.#turnThread.size > 20) this.#turnThread.clear();
      this.#turnThread.set(requestId, thread.id);
    }
    if (ctx.requestId) {
      // "" is no message's id: the latest message of anyone's.
      const asked = userMessageBefore(this.messages, "")?.text ?? "";
      this.proactiveCallService().startTurn(ctx.requestId, !voiceDesign && !this.lettersService().writing() && proactiveCallTurn);
      // Cleared as a turn starts, never during one: a turn's count of tasks cannot be reset under it.
      this.tasksService().startTurn();
      if (!voiceDesign && !proactive && !this.lettersService().writing() && asked && !isNote(asked)) {
        this.markTurn(ctx.requestId, "their");
        // When they last wrote, from the start of their turn: a heartbeat due while it runs sees it and passes.
        await this.ctx.storage.put("their_last_at", Date.now());
        await this.lettersService().stopHeartbeats();
        await this.proactiveCallService().cancelRingingCalls("user_replied");
      }
    }
    // Recheck after the auxiliary prompt has actually been persisted, including concurrent appends.
    if (this.lettersService().writing()) {
      const admission = await this.historyControl().admission(0);
      if (admission === "incomplete") throw new Error("Letter history branch is not verified to its root; original chat was not folded.");
      if (admission === "budget") throw new Error("Letter history exceeds the safe hydration budget; original chat was not folded.");
    }
    const chatCache = promptCache(this.cfg).anthropic.cacheControl;
    const messages = await this.mediaLifecycle().markBeforeSwapped(withoutOpenedPictures(this.windowHistory(ctx.messages)).messages, this.lettersService().writing() ? null : chatCache);
    const boot = await this.boot();
    const stickers = this.stickerList();
    // Only our own tools: Think's workspace file tools would cost tokens every turn and do nothing here.
    const own = Object.keys(this.getTools());
    return {
      ...(await this.modelService().offlineBoxModel(onCall)),
      ...buildContext({
        stableInstructions: [ctx.system, stickers, boot && `[长期记忆开机包]\n${boot}`],
        messages,
        cache: this.lettersService().writing() ? { letter: this.letterCache() } : { chat: chatCache }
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

  /** Persist only the view boundary, not another copy of private messages or media. Restarts keep the same view. */
  private windowHistory(messages: ModelMessage[]): ModelMessage[] {
    this.sql`CREATE TABLE IF NOT EXISTS res_cache_history (id INTEGER PRIMARY KEY CHECK (id = 1), opened_at INTEGER NOT NULL, cutoff INTEGER NOT NULL, anchor TEXT NOT NULL)`;
    const [saved] = this.sql<{ opened_at: number; cutoff: number; anchor: string }>`SELECT opened_at, cutoff, anchor FROM res_cache_history WHERE id = 1`;
    // A letter reads the preceding turn's view, including when the cache has expired. Fold only AFTER writing it.
    const openedAt = this.lettersService().writing() && saved ? saved.opened_at : this.cacheWindow();
    // Model-message indices are not Sessions IDs. A branch/deletion/byte-budget slide invalidates the coordinate.
    const reusable = saved?.opened_at === openedAt && saved.cutoff <= messages.length && saved.anchor === historyAnchor(messages, saved.cutoff);
    const cutoff = reusable ? saved.cutoff : historyCutoff(messages);
    if (!reusable) {
      this.sql`INSERT OR REPLACE INTO res_cache_history VALUES (1, ${openedAt}, ${cutoff}, ${historyAnchor(messages, cutoff)})`;
    }
    return historyForWindow(messages, cutoff);
  }

  /** Aelios' boot packet, fetched once per cache window, so a new diary never changes a cached prompt. */
  private async boot(): Promise<string> {
    const memory = aeliosConfig(this.cfg);
    if (!memory) return "";
    const cached = await this.ctx.storage.get<{ text: string; at: number }>("aelios_boot");
    // The letter turn keeps the packet the conversation already has, so its request still matches the cache.
    if (cached && (this.lettersService().writing() || cached.at >= this.cacheWindow())) return cached.text;
    // Aelios out of reach: keep the packet the conversation has rather than drop it from the prompt.
    const text = (await fetchBoot(memory)) ?? cached?.text ?? "";
    await this.ctx.storage.put("aelios_boot", { text, at: Date.now() });
    return text;
  }

  // ---- the prompt cache's window (cache-window.ts) ----

  private ensureWindowTable(): void {
    this.sql`CREATE TABLE IF NOT EXISTS res_cache_window (k TEXT PRIMARY KEY, v INTEGER NOT NULL)`;
  }

  private windowState(): Map<string, number> {
    this.ensureWindowTable();
    return new Map(this.sql<{ k: string; v: number }>`SELECT k, v FROM res_cache_window`.map((row) => [row.k, row.v]));
  }

  private setWindow(key: "used_at" | "opened_at" | "folded", value: number): void {
    this.ensureWindowTable();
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
    if (current.openedAt !== null && (this.lettersService().writing() || this.lettersService().letterJob() || !opensWindow(current, now, cacheTtlMs(this.cfg.CACHE_TTL)))) return current.openedAt;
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
    return this.lettersService().configureSession(session);
  }

  #letters?: LettersService;

  private lettersService(): LettersService {
    return this.#letters ??= new LettersService({
      sql: (strings, ...values) => this.sql(strings, ...(values as never[])),
      storage: this.ctx.storage,
      cfg: () => this.cfg,
      timeZone: () => this.tz,
      currentModel: () => this.savedModel() || this.defaultModel,
      cacheTtl: () => promptCache(this.cfg).anthropic.cacheControl.ttl,
      activeTurn: () => Boolean(this.activeTurn),
      canOfferProactiveCall: (now) => this.canOfferProactiveCall(now),
      session: () => this.session,
      historyControl: (session) => this.historyControl(session),
      hydrationByteBudget: () => this.hydrationByteBudget,
      markFolded: () => this.setWindow("folded", 1),
      schedule: this.schedule.bind(this),
      cancelSchedule: (id) => this.cancelSchedule(id),
      saveMessages: (messages) => this.saveMessages(messages),
      submitMessages: (messages, options) => this.submitMessages(messages, options),
      waitUntil: (work) => this.ctx.waitUntil(work)
    });
  }

  webLetter() { return this.lettersService().webLetter(); }
  webRetryLetters() { return this.lettersService().webRetryLetters(); }
  async deliverLetters(): Promise<void> { return this.lettersService().deliverLetters(); }
  async resumeLetter(): Promise<void> { return this.lettersService().resumeLetter(); }
  async idleLetter(): Promise<void> { return this.lettersService().idleLetter(); }
  async heartbeatAgain(payload: { n: number }): Promise<void> { return this.lettersService().heartbeatAgain(payload); }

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
    this.mediaLifecycle().noteRefusal(error);
  }

  /** A failure thrown before the stream started comes here instead. */
  override onChatError(error: unknown, ctx?: ChatErrorContext): unknown {
    this.mediaLifecycle().noteRefusal(error);
    return super.onChatError(error, ctx);
  }

  override async onChatResponse(result: ChatResponseResult): Promise<void> {
    const webHistory = this.webHistoryService();
    webHistory.clearDraft(result.requestId);
    const searches = (result.requestId && this.#searches.get(result.requestId)) || [];
    const web = result.requestId ? webHistory.webTurn(result.requestId) : undefined;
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
        webHistory.clearWebTurn(result.requestId);
        this.#searches.delete(result.requestId);
        this.#theirTurns.delete(result.requestId);
        this.#readOutside.delete(result.requestId);
        this.clearTurn(result.requestId);
        this.#turnThread.delete(result.requestId);
        this.tasksService().clearTurn(result.requestId);
        this.modelService().clearTurn(result.requestId);
        this.proactiveCallService().clearTurn(result.requestId);
      }
      const before = userMessageBefore(this.messages, result.message.id);
      const letters = this.lettersService();
      const letter = letters.letterJob();
      if (letter && before?.id === letter.promptId) {
        await letters.finishLetter(letter, result.status);
        return;
      }
      if (await this.webChatService().finishTurn(result)) {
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
        await this.lettersService().stopHeartbeats();
      }
      await this.lettersService().planIdleLetter(activity);
      if (result.status !== "completed") {
        if (result.requestId) this.stickerService().discardRequest(result.requestId);
        return;
      }
      await this.mediaLifecycle().swapPictures(result.message);
      await this.mediaLifecycle().noteOpenedPictures(result.message);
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
      if (fromThem && !proactive && searches.length) this.mediaLifecycle().learn(asked, searches, reply);
    } finally {
      if (!finishingVoice && speech && this.voiceService().isFinishingVoice(result.message.id, speech)) {
        this.voiceService().dropWebVoice(result.message.id);
      }
    }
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

  #webHistoryService?: WebHistoryService;
  #webChatService?: WebChatService;

  private webHistoryService(): WebHistoryService {
    return this.#webHistoryService ??= new WebHistoryService({
      sql: (strings, ...values) => this.sql(strings, ...(values as never[])),
      execSql: (query, values) => this.ctx.storage.sql.exec(query, ...values),
      residentId: () => this.residentId,
      session: () => this.session,
      hydrationByteBudget: () => this.hydrationByteBudget,
      stickers: () => this.stickerService(),
      media: () => this.media(),
      madeFiles: () => this.madeFiles(),
      tasks: () => this.tasksService(),
      voice: () => this.voiceService(),
      calls: () => this.proactiveCallService(),
      machine: () => this.machineService(),
      voiceDesign: () => this.voiceDesignService(),
      chatTurn: () => this.webChatService().currentTurn()
    });
  }

  private webChatService(): WebChatService {
    return this.#webChatService ??= new WebChatService({
      env: this.env,
      sql: (strings, ...values) => this.sql(strings, ...(values as never[])),
      visibleSql: () => this.sqlShownOnWeb(),
      cfg: () => this.cfg,
      timeZone: () => this.tz,
      delayMs: () => num(this.env.DEBOUNCE_SECONDS, 3) * 1000,
      session: () => this.session,
      messages: () => this.messages,
      saveMessages: (messages) => this.saveMessages(messages),
      prepareIncoming: (message, signal) => this.modelService().prepareIncoming(message, signal),
      stickers: () => this.stickerService(),
      voice: () => this.voiceService(),
      media: () => this.media(),
      fileCompressor: () => this.modelService().compressor("file"),
      activeDraft: () => this.webHistoryService().activeDraft(),
      letterPending: () => Boolean(this.lettersService().letterJob()),
      threadFile: (id, path) => this.webThreadFile(id, path),
      annotationModel: () => this.resolveModel(this.modelService().chatModel(this.savedModel() || this.defaultModel, { auxiliary: true, thinking: false })),
      recordUsage: (step, label) => this.modelService().recordUsage(step, label),
      cancelSpeech: (id) => this.webHistoryService().cancelSpeech(id),
      cancelChat: (id, reason) => this.cancelChat(id, reason),
      webChanged: () => this.webChanged()
    });
  }

  private webChanged(): void { this.webHistoryService().webChanged(); }
  private webHistoryChanged(): void { this.webHistoryService().webHistoryChanged(); }
  private sqlShownOnWeb(changed?: () => void): Sql { return this.webHistoryService().sqlShownOnWeb(changed); }
  private addNotice(text: string): void { this.webHistoryService().addNotice(text); }
  private madeFiles(): MadeFiles { return this.webChatService().madeFiles(); }

  async webLook(since: string | null) { return this.webHistoryService().webLook(since); }
  async webChatSearch(raw: string, before?: number) { return this.webHistoryService().webChatSearch(raw, before); }
  async webChatAround(id: string) { return this.webHistoryService().webChatAround(id); }
  async webSay(input: WebSay) { return this.webChatService().webSay(input); }
  async webTakeBack(id: string, again: boolean) { return this.webChatService().webTakeBack(id, again); }
  async webPicture(id: string, n: number) { return this.webChatService().webPicture(id, n); }
  webFile(key: string) { return this.webChatService().webFile(key); }
  async webReadingNotes(input: unknown, revision: unknown) { return this.webChatService().webReadingNotes(input, revision); }
  async webReadingNote(input: unknown, revision: unknown, selection: unknown) { return this.webChatService().webReadingNote(input, revision, selection); }
  webStop(requestId?: string) { return this.webChatService().webStop(requestId); }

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

  // ---- the web door's own things: pictures, voices, the avatar and name, notices, commands ----

  #mediaStore: MediaStore | null = null;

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
      stopHeartbeats: () => this.lettersService().stopHeartbeats(),
      planIdleLetter: (activity) => this.lettersService().planIdleLetter(activity),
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
      (key) => this.webChatService().removeReadingNotes({ key }),
      // A file removed while in R2 (a reply taken back): its copy there goes too, once R2 is bound.
      () => this.ctx.waitUntil(this.voiceService().clearKeptCopies().catch(() => {})),
      // The name a voice sent to R2 by the earlier draft went under.
      (key) => `${keptPrefix(this.residentId)}${key}`
    );
    return this.#mediaStore;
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
  webMediaStream(key: string): ReadableStream<Uint8Array> | null { return this.voiceService().webMediaStream(key); }
  async webSpeak(id: string) { return this.voiceService().webSpeak(id); }
  async webRealtimeSttToken() { return this.voiceService().webRealtimeSttToken(); }
  webCallTiming(input: unknown) { return this.voiceService().webCallTiming(input); }
  async webKeepVoice(id: string, on: boolean) { return this.voiceService().webKeepVoice(id, on); }
  webKeptVoices() { return this.voiceService().webKeptVoices(); }

  async webCommand(name: string) { return this.channelsService().webCommand(name); }

  webIdentity(): WebIdentity { return this.configService().webIdentity(); }
  avatarType() { return this.configService().avatarType(); }
  webSetAvatar(bytes: Uint8Array) { return this.configService().webSetAvatar(bytes); }
  webRemoveAvatar() { return this.configService().webRemoveAvatar(); }
  avatarFile(key: string): MediaFile | null { return this.configService().avatarFile(key); }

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

  async webModel() { return this.configService().webModel(); }
  async webModels() { return this.configService().webModels(); }
  async webSetModel(id: string) { return this.configService().webSetModel(id); }
  async webPersona() { return this.configService().webPersona(); }
  async webSetPersona(text: string) { return this.configService().webSetPersona(text); }
  async webConfig() { return this.configService().webConfig(); }
  async webSetConfig(key: string, raw: string, provider?: string) { return this.configService().webSetConfig(key, raw, provider); }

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
      webPicturePart: (picture) => this.webChatService().webPicturePart(picture),
      groupSticker: (key) => this.stickerService().groupSticker(key),
      sentStickers: (parts) => this.stickerService().sentStickers(parts as never),
      prepareIncoming: (message) => this.modelService().prepareIncoming(message),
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
