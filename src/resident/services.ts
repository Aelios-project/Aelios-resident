import type { Think } from "@cloudflare/think";
import { toMessengerUserMessage } from "@cloudflare/think/messengers";
import { getAgentByName } from "agents";
import type { UIMessage } from "ai";
import { aeliosConfig, pin } from "../aelios";
import { threadName, type ThreadWorkerPort } from "../cloud-tasks";
import { ContextWindowStore, NewWindowConfirmStore, countWindowCompactions } from "../context-window";
import { FcmClient } from "../fcm";
import { keptPrefix } from "../kept-voices";
import { MediaStore } from "../media-store";
import { withMessengerFiles } from "../messenger-files";
import { shrinkWith, takePictures } from "../pictures";
import { PlaygroundNotes } from "../playground-notes";
import { DEFAULT_PERSONA } from "../prompts";
import { DEFAULT_RESIDENT, residentPrefix } from "../residents";
import { TaskWorker } from "../task-worker";
import { VOICE_MARK } from "../voice";
import { TRANSLATE_EFFORT } from "../voice-translate";
import { AeliosConfigService } from "./aelios-config-service";
import { AlarmsService } from "./alarms-service";
import { CacheWindowService, promptCache } from "./cache-window-service";
import { ChannelsService } from "./channels-service";
import { ConfigService } from "./config-service";
import { GroupService } from "./groups-service";
import { HandsService } from "./hands-service";
import { LettersService, idleMinutes } from "./letters-service";
import { MachineService } from "./machine-service";
import { McpService } from "./mcp-service";
import { MediaLifecycleService } from "./media-lifecycle-service";
import { ModelService } from "./model-service";
import { ProactiveCallService } from "./proactive-call-service";
import { PlaygroundService } from "./playground-service";
import { PushService } from "./push-service";
import { ResidentRegistryService } from "./registry-service";
import { StickerService } from "./stickers-service";
import { TasksService } from "./tasks-service";
import { TurnLifecycleService } from "./turn-lifecycle-service";
import { UpdateService } from "./update-service";
import { VoiceDesignService } from "./voice-design-service";
import { VoiceService } from "./voice-service";
import { WebChatService } from "./web-chat-service";
import { QUOTE_MARK, STAMP_PREFIX, textOf, withoutFiles, WebHistoryService } from "./web-history-service";
import { WorksService } from "./works-service";

// The page makes the avatar a 512-pixel square before it comes.
const AVATAR_MAX_BYTES = 512 * 1024;

export interface ResidentHost extends Pick<Think<Env>,
  "session" | "messages" | "activeTurn" | "hydrationByteBudget" | "mcp" | "dynamicAgents" |
  "resolveModel" | "getGateway" | "cancelSchedule" | "saveMessages" | "addMessages" |
  "submitMessages" | "inspectSubmission" | "cancelSubmission" | "cancelChat" | "addMcpServer" |
  "removeMcpServer" | "getMcpServers" | "deliverNotice" | "destroy" | "getTools" | "getSystemPrompt" | "onRequest" | "getMessengerContext"
> {
  readonly env: Env;
  readonly ctx: DurableObjectState;
  readonly residentId: string;
  readonly tz: string;
  sql<T>(strings: TemplateStringsArray, ...values: (string | number | boolean | ArrayBuffer | null)[]): T[];
  schedule<T>(
    when: Date | number | string,
    callback: "alarmRings" | "deliverLetters" | "groupTurn" | "heartbeatAgain" | "idleLetter" | "machineNote" |
      "proactiveCallTimeout" | "residentWipeAgain" | "resumeLetter" | "runLocalTask" | "taskQuiet" | "threadWaitCheck" | "wecomHoldDue" | "wrapUpGames",
    payload?: T,
    options?: Parameters<Think<Env>["schedule"]>[3]
  ): Promise<{ id: string }>;
  debounceMs(): number;
  syncMessagesFromStorage(): Promise<UIMessage[]>;
  runBetweenTurns(work: () => Promise<void>): Promise<void>;
  appendMessageToHistory(message: UIMessage): Promise<UIMessage>;
  updateMessageInHistory(message: UIMessage): Promise<UIMessage>;
  reconcileScheduledTasks(): Promise<void>;
}

/** Composes the services for a single Durable Object, on first use. */
export class ResidentServices {
  #configService?: ConfigService;
  #models?: ModelService;
  #channelsService?: ChannelsService;
  #alarmsService?: AlarmsService;
  #machineService?: MachineService;
  #handsService?: HandsService;
  #tasksService?: TasksService;
  #mediaLifecycle?: MediaLifecycleService;
  #stickerService?: StickerService;
  #mcpService?: McpService;
  #playgroundService?: PlaygroundService;
  #playgroundNotes?: PlaygroundNotes;
  #worksService?: WorksService;
  #updateService?: UpdateService;
  readonly aeliosWriter = new AeliosConfigService(() => this.registry().residentIds(), async (id) => (id === this.host.residentId ? aeliosConfig(this.cfg) : (await getAgentByName(this.host.env.RESIDENT, id)).aeliosConfig()));
  #letters?: LettersService;
  #webHistoryService?: WebHistoryService;
  #webChatService?: WebChatService;
  #voiceDesignService?: VoiceDesignService;
  #proactiveCallService?: ProactiveCallService;
  #mediaStore: MediaStore | null = null;
  #voiceService?: VoiceService;
  #pushService?: PushService;
  #registryService?: ResidentRegistryService;
  #groupsService?: GroupService;
  #cacheWindow?: CacheWindowService;
  #turnLifecycle?: TurnLifecycleService;
  private readonly contextWindows: ContextWindowStore;
  private readonly newWindowConfirmations: NewWindowConfirmStore;

  constructor(private readonly host: ResidentHost) {
    this.contextWindows = new ContextWindowStore(host.sql);
    this.newWindowConfirmations = new NewWindowConfirmStore(host.sql);
  }

  private windowMark(): string {
    const window = this.contextWindows.latest();
    return window ? `:w${window.id}` : "";
  }

  private windowStart(): number { return this.contextWindows.latest()?.afterSeq ?? 0; }
  get cfg(): Env { return this.config().cfg; }
  savedModel(): string { return this.config().savedModel(); }
  get defaultModel(): string { return this.config().defaultModel; }

  cacheWindow(): CacheWindowService {
    return this.#cacheWindow ??= new CacheWindowService({
      sql: this.host.sql,
      storage: this.host.ctx.storage,
      cfg: () => this.cfg,
      session: () => this.host.session,
      hydrationByteBudget: () => this.host.hydrationByteBudget,
      writingLetter: () => this.letters().writing(),
      hasLetterJob: () => Boolean(this.letters().letterJob()),
      configureLetters: (session) => this.letters().configureSession(session),
      contextReset: {
        windows: this.contextWindows,
        confirmations: this.newWindowConfirmations,
        transaction: (work) => this.host.ctx.storage.transactionSync(work),
        runBetweenTurns: (work) => this.host.runBetweenTurns(work),
        turnBusy: () => this.turnLifecycle().turnBusy() || this.webChat().burstWaiting,
        lettersBusy: () => this.letters().busy(),
        clearClaudeCodeSegments: () => this.models().clearClaudeCodeSegments(),
        syncMessages: () => this.host.syncMessagesFromStorage(),
        resetLetters: () => this.letters().resetForNewWindow(),
        clearPictureCacheHints: () => this.mediaLifecycle().clearPictureCacheHints(),
        webHistoryChanged: () => this.webHistory().webHistoryChanged()
      }
    });
  }

  turnLifecycle(): TurnLifecycleService {
    return this.#turnLifecycle ??= new TurnLifecycleService({
      env: this.host.env,
      sql: this.host.sql,
      storage: this.host.ctx.storage,
      cfg: () => this.cfg,
      getTools: () => this.host.getTools(), getSystemPrompt: () => this.host.getSystemPrompt(),
      activeTurn: () => this.host.activeTurn,
      messages: () => this.host.messages,
      herThread: () => this.herThread(),
      deliverNotice: this.host.deliverNotice,
      updateMessage: (message) => this.host.updateMessageInHistory(message), webChanged: () => this.webHistory().webChanged(),
      waitUntil: (work) => this.host.ctx.waitUntil(work),
      toMessengerUserMessage,
      shrinkWith,
      takePictures,
      withMessengerFiles,
      clearTurnStickers: (id) => this.#stickerService?.clearTurn(id),
      pushOut: (text, why) => this.push().pushOut(text, why),
      clearNewWindowConfirm: () => this.newWindowConfirmations.cancel(),
      cache: () => this.cacheWindow(),
      channels: () => this.channels(),
      letters: () => this.letters(),
      models: () => this.models(),
      mediaLifecycle: () => this.mediaLifecycle(),
      voice: () => this.voice(),
      voiceDesign: () => this.voiceDesign(),
      webHistory: () => this.webHistory(),
      webChat: () => this.webChat(),
      stickers: () => this.stickers(),
      tasks: () => this.tasks(),
      proactiveCall: () => this.proactiveCall(),
      media: () => this.media(),
      madeFiles: () => this.webChat().madeFiles()
    });
  }

  config(): ConfigService {
    return this.#configService ??= new ConfigService({
      env: this.host.env,
      residentId: () => this.host.residentId,
      sql: this.host.sql,
      storeSql: this.host.sql,
      writingLetter: () => this.letters().writing(),
      addNotice: (text) => this.webHistory().addNotice(text),
      webHistoryChanged: () => this.webHistory().webHistoryChanged(),
      media: () => this.media(),
      avatarMaxBytes: AVATAR_MAX_BYTES,
      groupIcon: (key) => this.groups().isIcon(key),
      lastUsage: () => this.models().lastUsage(),
      memoryOff: () => this.models().memoryOff(), gptTakes: () => this.models().gptTakes(),
      tryModel: (model) => this.models().tryModel(model), forgetMemoryOff: () => this.host.ctx.storage.delete("aelios_memory"),
      aeliosWriter: async () => (this.host.residentId === DEFAULT_RESIDENT ? this.aeliosWriter : getAgentByName(this.host.env.RESIDENT, DEFAULT_RESIDENT)), waitUntil: (work) => this.host.ctx.waitUntil(work),
      telegramState: () => this.channels().telegramState(), wecomState: () => this.channels().wecomState(),
      telegramToken: () => this.channels().telegramToken(), telegramTokenChanged: (before) => this.channels().telegramTokenChanged(before),
      reconcileSchedules: () => this.host.reconcileScheduledTasks(),
      rearmAlarms: () => this.alarms().rearmAlarms(),
      canOfferProactiveCall: () => this.proactiveCall().canOffer(), cancelProactiveCalls: () => this.proactiveCall().cancelRingingCalls("config_off"),
      resetWecom: () => this.channels().resetWecom(),
      forgetAeliosBoot: () => this.host.ctx.storage.delete("aelios_boot"),
      retryLetterDelivery: (memory) => this.letters().retryDelivery(memory)
    });
  }

  models(): ModelService {
    return this.#models ??= new ModelService({
      env: this.host.env,
      sql: this.host.sql,
      storage: this.host.ctx.storage,
      cfg: () => this.cfg,
      timeZone: () => this.host.tz,
      sessionId: () => `${this.host.ctx.id.toString()}${this.windowMark()}`,
      windowMarkSalt: () => this.windowMark(),
      residentId: () => this.host.residentId,
      currentModel: () => this.savedModel() || this.defaultModel,
      defaultModel: () => this.defaultModel,
      isVoiceDesignTurn: () => this.voiceDesign().isVoiceDesignTurn(this.host.activeTurn?.requestId),
      redoId: () => this.webChat().redoId(),
      requestId: () => this.host.activeTurn?.requestId,
      isStopped: (id) => this.webChat().isStopped(id),
      cacheOptions: () => promptCache(this.cfg),
      resolveModel: (model) => this.host.resolveModel(model),
      getGateway: (model) => this.host.getGateway(model),
      siteKeys: () => this.config().siteKeys(), pageCache: () => this.config().pageCache(),
      media: () => this.media(),
      addNotice: (text) => this.webHistory().addNotice(text),
      noteSearch: (found) => this.turnLifecycle().noteSearch(found),
      handPicture: (file) => this.mediaLifecycle().handPicture(file, (text) => this.webHistory().addNotice(text)),
      waitUntil: (work) => this.host.ctx.waitUntil(work)
    });
  }

  channels(): ChannelsService {
    return this.#channelsService ??= new ChannelsService({
      cfg: () => this.cfg,
      apiBase: this.host.env.TG_API_BASE,
      timeZone: () => this.host.tz,
      storage: this.host.ctx.storage,
      setting: (key) => this.config().settings(key)?.value,
      saveSetting: (key, value) => this.config().saveSetting(key, value),
      removeSetting: (key) => this.config().removeSetting(key),
      hasSavedBotToken: () => this.config().hasSavedBotToken(),
      saveWebhookSecret: (value) => this.config().storeConfig("TG_WEBHOOK_SECRET", value),
      noteOrigin: (origin) => this.noteOrigin(origin),
      restart: (reason) => this.host.ctx.abort(reason),
      resident: this.host,
      hasPendingSticker: (thread) => this.stickers().hasPendingChat(thread),
      flushStickers: (thread) => this.stickers().flushChat(thread),
      markedSticker: (thread, handle) => this.stickers().markedSticker(thread, handle),
      voiceReply: (thread) => this.voice().voiceReply(thread),
      spokeInstead: () => this.voice().spokeInstead(),
      session: () => this.host.session,
      hydrationByteBudget: () => this.host.hydrationByteBudget,
      historyState: async () => ({ complete: (await this.cacheWindow().historyControl().plan()).complete, longest: this.cacheWindow().historyControl().longest() }),
      windowCompactionCount: (compactions) => countWindowCompactions(this.host.sql, this.host.session.sessionId, compactions, this.contextWindows.latest()?.afterSeq ?? null),
      confirmStore: () => this.newWindowConfirmations,
      canOpenNewWindow: () => this.cacheWindow().canOpenNewWindow(),
      openNewWindow: (confirm) => this.cacheWindow().openNewWindow(confirm),
      letters: () => this.letters().letters(),
      writeLetter: () => this.letters().writeLetter("handoff"),
      model: () => this.savedModel() || this.defaultModel,
      personas: () => this.config().personas(1),
      idleMinutes: () => idleMinutes(this.cfg),
      letterThreshold: () => this.letters().letterThreshold(),
      promptCacheTtl: () => promptCache(this.cfg).anthropic.cacheControl.ttl,
      letterWrite: () => this.letters().webLetter().write,
      letterDelivery: () => this.letters().deliveryStatus(),
      lastUsage: () => this.models().lastUsage(),
      memoryOff: () => this.models().memoryOff(),
      webFetchStatus: () => this.models().webFetchStatus(),
      siteKeys: () => this.config().siteKeys(),
      heartbeatOn: () => this.letters().heartbeatOn(),
      heartbeatTimes: () => this.letters().heartbeatTimes(),
      quietHoursLine: () => this.letters().quietHoursLine(),
      alarmsOn: () => this.alarms().alarmsOn(),
      alarmCount: () => this.alarms().count(),
      callsOn: () => this.proactiveCall().isOn(),
      stickersOn: () => this.stickers().isOn(),
      stickerSummary: () => this.stickers().summary(),
      voiceLine: () => this.voice().statusLine(),
      taskMode: () => this.tasks().mode(),
      cloudTasksOn: () => this.tasks().isOn(),
      tasksSentToday: () => this.tasks().sentToday(),
      tasksOpen: () => this.tasks().open(),
      webMcp: () => this.mcp().webMcp()
    });
  }

  /**
   * The chat she last wrote from (Telegram or WeCom), where messages outside a turn go. Kept as tg_thread before
   * WeCom came, which is still read.
   */
  async herThread(): Promise<string | null> {
    return (await this.host.ctx.storage.get<string>("door_thread")) ?? (await this.host.ctx.storage.get<string>("tg_thread")) ?? null;
  }

  alarms(): AlarmsService {
    return this.#alarmsService ??= new AlarmsService({
      sql: this.host.sql,
      env: this.host.env,
      cfg: () => this.cfg,
      timeZone: () => this.host.tz,
      requestId: () => this.host.activeTurn?.requestId,
      writingLetter: () => this.letters().writing(),
      fromUser: (id) => this.turnLifecycle().hasTheirTurn(id),
      canOfferProactiveCall: (now) => this.proactiveCall().canOffer(now),
      schedule: (when, callback, payload, options) => this.host.schedule(when, callback, payload, options),
      cancelSchedule: (id) => this.host.cancelSchedule(id),
      submitMessages: (messages, options) => this.host.submitMessages(messages, options),
      inspectSubmission: (id) => this.host.inspectSubmission(id)
    });
  }

  private readonly threads: ThreadWorkerPort = {
    has: (root) => this.host.dynamicAgents.has(TaskWorker, threadName(root)),
    get: async (root) => await this.host.dynamicAgents.get(TaskWorker, threadName(root)),
    delete: (root) => this.host.dynamicAgents.delete(TaskWorker, threadName(root))
  };

  machine(): MachineService {
    return this.#machineService ??= new MachineService({
      sql: this.webHistory().sqlShownOnWeb(),
      quietSql: this.host.sql,
      atomic: (operation) => this.host.ctx.storage.transactionSync(operation),
      tasks: () => this.tasks().store(),
      media: () => this.media(),
      replyActive: () => Boolean(this.host.activeTurn || this.webHistory().activeDraft()),
      scheduleNote: (id) => this.host.schedule(10, "machineNote", id),
      appendHistory: (message) => this.host.appendMessageToHistory(message),
      tellAboutTask: (task, note) => this.tasks().tellAboutTask(task, note),
      pushEnabled: () => this.push().pushMode() !== "off",
      name: () => this.config().webIdentity().name,
      push: (message) => this.push().push(message)
    });
  }

  hands(): HandsService {
    return this.#handsService ??= new HandsService({
      storage: this.host.ctx.storage,
      apiBase: this.host.env.CLOUD_TASK_API_BASE,
      threads: this.threads,
      tasks: () => this.tasks().store(),
      githubToken: () => this.tasks().githubToken(),
      noteOrigin: (origin) => this.noteOrigin(origin),
      scheduleQuiet: (id) => this.host.schedule(this.tasks().quietMinutes() * 60, "taskQuiet", { id }),
      scheduleWait: (seconds, payload) => this.host.schedule(seconds, "threadWaitCheck", payload),
      threadModel: (task) => this.tasks().threadModelToCall(task),
      cacheOptions: () => promptCache(this.cfg),
      recordUsage: (step) => this.models().recordUsage(step, { kind: "worker", via: "" }),
      siteKeys: () => this.config().siteKeys(),
      reportProgress: (id, code, line) => this.tasks().taskReport(id, code, "progress", { line })
    });
  }

  tasks(): TasksService {
    return this.#tasksService ??= new TasksService({
      sql: this.webHistory().sqlShownOnWeb(),
      env: this.host.env,
      cfg: () => this.cfg,
      timeZone: () => this.host.tz,
      threads: this.threads,
      machine: () => this.machine(),
      hands: () => this.hands(),
      model: (id, effort) => this.host.resolveModel(this.models().chatModel(id, { auxiliary: true, thinking: false, effort })),
      requestId: () => this.host.activeTurn?.requestId,
      writingLetter: () => this.letters().writing(),
      fromUser: (id) => this.turnLifecycle().hasTheirTurn(id),
      messages: () => this.host.messages,
      textOf,
      media: () => this.media(),
      schedule: (seconds, callback, payload) => this.host.schedule(seconds, callback, payload),
      removeThreadNotes: (root) => this.webChat().removeThreadNotes(root),
      webFetchOn: () => this.models().webFetchOn(),
      webReader: () => this.models().webReader(),
      pictureTools: () => this.models().pictureTools(false),
      mcpTools: () => this.mcp().tools(),
      siteKeys: () => this.config().siteKeys(),
      recordUsage: (step) => this.models().recordUsage(step, { kind: "worker", via: "" }),
      submitMessages: async (messages, options) => (this.config().away() ? undefined : this.host.submitMessages(messages, options)),
      noteOrigin: (origin) => this.noteOrigin(origin),
      origin: () => this.host.ctx.storage.get<string>("origin"),
      chatHits: (query, before, page, skip) => this.webHistory().chatHits(query, before, page, skip, this.windowStart()),
      chatAround: (id) => this.webHistory().webChatAround(id, this.windowStart()),
      webSay: (text) => this.webChat().webSay({ text })
    });
  }

  mediaLifecycle(): MediaLifecycleService {
    return this.#mediaLifecycle ??= new MediaLifecycleService({
      cfg: () => this.cfg,
      timeZone: () => this.host.tz,
      storage: this.host.ctx.storage,
      messages: () => this.host.messages,
      requestId: () => this.letters().writing() ? null : (this.host.activeTurn?.requestId ?? null),
      trigger: () => this.host.activeTurn?.trigger,
      turnThread: (id) => this.turnLifecycle().turnThread(id),
      herThread: () => this.herThread(),
      telegramConfig: () => this.channels().telegramConfig(),
      wecomApi: () => this.channels().wecomApi(),
      media: () => this.media(),
      madeFiles: () => this.webChat().madeFiles(),
      compressor: () => this.models().compressor("learn"),
      updateMessage: (message) => this.host.updateMessageInHistory(message),
      toHer: (text) => this.turnLifecycle().toHer(text),
      waitUntil: (work) => this.host.ctx.waitUntil(work)
    });
  }

  stickers(): StickerService {
    return this.#stickerService ??= new StickerService({
      sql: this.webHistory().sqlShownOnWeb(() => this.webHistory().webHistoryChanged()),
      residentId: this.host.residentId,
      cfg: () => this.cfg,
      telegramConfig: () => this.channels().telegramConfig(),
      wecomApi: () => this.channels().wecomApi(),
      cacheWindow: () => this.cacheWindow().cacheWindow(),
      activeTurn: () => this.host.activeTurn,
      isLetterTurn: () => this.letters().writing(),
      herThread: () => this.herThread(),
      turnThread: (id) => this.turnLifecycle().turnThread(id),
      latestTurnForThread: (threadId) => this.turnLifecycle().latestTurnForThread(threadId)
    });
  }

  mcp(): McpService {
    return this.#mcpService ??= new McpService({
      sql: this.host.sql,
      mcp: this.host.mcp,
      origin: () => this.host.ctx.storage.get<string>("origin"),
      activeRequestId: () => this.host.activeTurn?.requestId,
      hasTheirTurn: (id) => this.turnLifecycle().hasTheirTurn(id),
      hasReadOutside: (id) => this.turnLifecycle().hasReadOutside(id),
      addMcpServer: this.host.addMcpServer,
      removeMcpServer: (id) => this.host.removeMcpServer(id),
      getMcpServers: () => this.host.getMcpServers(),
      noteOrigin: (origin) => this.noteOrigin(origin)
    });
  }

  playground(): PlaygroundService {
    return this.#playgroundService ??= new PlaygroundService({
      sql: this.host.sql,
      mcp: this.host.mcp,
      addMcpServer: this.host.addMcpServer,
      removeMcpServer: (id) => this.host.removeMcpServer(id),
      notes: () => this.playgroundNotes(),
      aelios: () => aeliosConfig(this.host.env),
      now: () => Date.now()
    });
  }

  private playgroundNotes(): PlaygroundNotes { return this.#playgroundNotes ??= new PlaygroundNotes(this.host.sql, () => Date.now()); }

  works(): WorksService {
    return this.#worksService ??= new WorksService({
      sql: this.host.sql,
      cfg: () => this.cfg, timeZone: () => this.host.tz,
      notes: () => this.playgroundNotes(),
      aelios: () => aeliosConfig(this.cfg),
      chatFile: (key) => this.webChat().webFile(key), threadFile: (id, path) => this.tasks().webThreadFile(id, path),
      persona: () => this.config().personas(1)[0]?.text || DEFAULT_PERSONA,
      messages: () => this.host.messages,
      tell: (messages) => this.host.runBetweenTurns(() => this.host.addMessages(messages)), wake: (seconds) => this.host.schedule(seconds, "wrapUpGames", {}),
      // A turn waits this long for the other servers' tools too (resident.ts): without them the request is another one.
      beside: (said, warm) => this.host.mcp.waitForConnections({ timeout: 5000 }).then(() => this.turnLifecycle().beside(said, warm)), cacheUsed: () => this.cacheWindow().setWindow("used_at", Date.now()),
      model: () => this.host.resolveModel(this.models().chatModel(this.savedModel() || this.defaultModel, { auxiliary: true, thinking: false })),
      recordUsage: (step, label) => this.models().recordUsage(step, label), turn: () => this.host.activeTurn?.requestId,
      house: { me: () => this.config().webIdentity(), later: (work) => this.host.ctx.waitUntil(work), peer: (id) => getAgentByName(this.host.env.RESIDENT, id),
        residentIds: async () => (this.host.residentId === DEFAULT_RESIDENT ? this.registry().residentIds() : (await getAgentByName(this.host.env.RESIDENT, DEFAULT_RESIDENT)).residentIds()) }
    });
  }

  letters(): LettersService {
    return this.#letters ??= new LettersService({
      sql: this.host.sql,
      storage: this.host.ctx.storage,
      cfg: () => this.cfg,
      timeZone: () => this.host.tz,
      currentModel: () => this.savedModel() || this.defaultModel,
      cacheTtl: () => promptCache(this.cfg).anthropic.cacheControl.ttl,
      activeTurn: () => Boolean(this.host.activeTurn),
      hasContextWindow: () => this.contextWindows.latest() !== null,
      canOfferProactiveCall: (now) => this.proactiveCall().canOffer(now),
      session: () => this.host.session,
      historyControl: (session) => this.cacheWindow().historyControl(session),
      hydrationByteBudget: () => this.host.hydrationByteBudget,
      markFolded: () => this.cacheWindow().setWindow("folded", 1),
      schedule: this.host.schedule,
      cancelSchedule: (id) => this.host.cancelSchedule(id),
      saveMessages: (messages) => this.host.saveMessages(messages),
      submitMessages: (messages, options) => this.host.submitMessages(messages, options),
      waitUntil: (work) => this.host.ctx.waitUntil(work)
    });
  }

  webHistory(): WebHistoryService {
    return this.#webHistoryService ??= new WebHistoryService({
      sql: this.host.sql,
      execSql: (query, values) => this.host.ctx.storage.sql.exec(query, ...values),
      residentId: () => this.host.residentId,
      session: () => this.host.session,
      fullHistory: async () => (await this.cacheWindow().historyControl().fullRecentHistory(this.host.hydrationByteBudget)).messages,
      contextWindows: () => this.contextWindows.list(),
      hydrationByteBudget: () => this.host.hydrationByteBudget,
      stickers: () => this.stickers(),
      media: () => this.media(),
      madeFiles: () => this.webChat().madeFiles(),
      tasks: () => this.tasks(),
      voice: () => this.voice(),
      calls: () => this.proactiveCall(),
      machine: () => this.machine(),
      voiceDesign: () => this.voiceDesign(),
      chatTurn: () => this.webChat().currentTurn()
    });
  }

  webChat(): WebChatService {
    return this.#webChatService ??= new WebChatService({
      env: this.host.env, residentId: this.host.residentId, turn: () => this.host.activeTurn?.requestId ?? null,
      sql: this.host.sql,
      visibleSql: () => this.webHistory().sqlShownOnWeb(),
      cfg: () => this.cfg,
      timeZone: () => this.host.tz,
      delayMs: () => this.host.debounceMs(),
      session: () => this.host.session,
      messages: () => this.host.messages,
      clearNewWindowConfirm: () => this.newWindowConfirmations.cancel(),
      saveMessages: (messages) => this.turnLifecycle().noticeIfFailed(this.host.saveMessages(messages)),
      prepareIncoming: (message, signal) => this.models().prepareIncoming(message, signal),
      stickers: () => this.stickers(),
      voice: () => this.voice(),
      media: () => this.media(),
      fileCompressor: () => this.models().compressor("file"),
      activeDraft: () => this.webHistory().activeDraft(),
      canSupersedeCallTurn: (id, callId) => this.webHistory().canSupersedeCallTurn(id, callId),
      clearDraft: (id) => this.webHistory().clearDraft(id),
      letterPending: () => Boolean(this.letters().letterJob()),
      threadFile: (id, path) => this.tasks().webThreadFile(id, path),
      annotationModel: () => this.host.resolveModel(this.models().chatModel(this.savedModel() || this.defaultModel, { auxiliary: true, thinking: false })),
      recordUsage: (step, label) => this.models().recordUsage(step, label),
      gameNote: (work) => this.works().noteFor(work),
      cancelSpeech: (id) => this.webHistory().cancelSpeech(id),
      cancelChat: (id, reason) => this.host.cancelChat(id, reason),
      webChanged: () => this.webHistory().webChanged()
    });
  }

  voiceDesign(): VoiceDesignService {
    return this.#voiceDesignService ??= new VoiceDesignService({
      cfg: () => this.cfg,
      timeZone: () => this.host.tz,
      name: () => this.config().webIdentity().name,
      setting: (key) => this.config().settings(key)?.value,
      saveSetting: (key, value) => this.config().saveSetting(key, value),
      storeVoiceId: (id) => this.config().storeConfig("VOICE_ID", id),
      addNotice: (text) => this.webHistory().addNotice(text),
      transaction: (work) => this.host.ctx.storage.transactionSync(work),
      submitMessages: (messages, options) => this.host.submitMessages(messages, options),
      inspectSubmission: (id) => this.host.inspectSubmission(id),
      cancelSubmission: (id) => this.host.cancelSubmission(id),
      message: (id) => this.host.session.getMessage(id),
      textOf,
      waitUntil: (work) => this.host.ctx.waitUntil(work)
    });
  }

  proactiveCall(): ProactiveCallService {
    return this.#proactiveCallService ??= new ProactiveCallService({
      sql: this.webHistory().sqlShownOnWeb(),
      residentId: this.host.residentId,
      cfg: () => this.cfg,
      timeZone: () => this.host.tz,
      activeRequestId: () => this.host.activeTurn?.requestId,
      storage: this.host.ctx.storage,
      scheduleTimeout: (when, id) => this.host.schedule(when, "proactiveCallTimeout", { id }, { idempotent: true }),
      cancelSchedule: (id) => this.host.cancelSchedule(id),
      addMessages: (messages) => this.host.addMessages(messages),
      stopHeartbeats: () => this.letters().stopHeartbeats(),
      planIdleLetter: (activity) => this.letters().planIdleLetter(activity),
      speakOpening: (id, opening) => this.voice().speakOpening(id, opening),
      postProactiveReply: (text, id) => this.turnLifecycle().postProactiveReply(text, id),
      webChanged: () => this.webHistory().webChanged(),
      webHistoryChanged: () => this.webHistory().webHistoryChanged(),
      waitUntil: (work) => this.host.ctx.waitUntil(work)
    });
  }

  media(): MediaStore {
    this.#mediaStore ??= new MediaStore(
      this.webHistory().sqlShownOnWeb(),
      (key) => this.webChat().removeReadingNotes({ key }),
      // A file removed while in R2 (a reply taken back): its copy there goes too, once R2 is bound.
      () => this.host.ctx.waitUntil(this.voice().clearKeptCopies().catch(() => {})),
      // The name a voice sent to R2 by the earlier draft went under.
      (key) => `${keptPrefix(this.host.residentId)}${key}`
    );
    return this.#mediaStore;
  }

  voice(): VoiceService {
    return this.#voiceService ??= new VoiceService({
      cfg: () => this.cfg,
      residentId: this.host.residentId,
      timeZone: () => this.host.tz,
      name: () => this.config().name(),
      keptBucket: this.host.env.KEPT_VOICES,
      storage: this.host.ctx.storage,
      media: () => this.media(),
      telegramConfig: () => this.channels().telegramConfig(),
      wecomApi: () => this.channels().wecomApi(),
      herThread: () => this.herThread(),
      message: (id) => this.host.session.getMessage(id),
      textOf,
      userVoiceText: (message) => withoutFiles(message).replace(STAMP_PREFIX, "").replace(QUOTE_MARK, "").replace(VOICE_MARK, "").trim(),
      translate: (text) => this.models().translate(text, () => this.tasks().threadModelToCall(undefined, TRANSLATE_EFFORT).model),
      onCallAudioExposed: (turnId) => this.webHistory().markCallTurnExposed(turnId),
      onCallSpeaking: (callId, speaking) => this.webChat().holdCallBurst(callId, speaking),
      webChanged: () => this.webHistory().webChanged(),
      waitUntil: (work) => this.host.ctx.waitUntil(work)
    });
  }

  /** The VAPID key pair this resident signs pushes with: made once, kept in storage. */
  push(): PushService {
    return this.#pushService ??= new PushService({
      sql: this.host.sql,
      residentId: this.host.residentId,
      cfg: () => this.cfg,
      env: this.host.env,
      storage: this.host.ctx.storage,
      fcmClient: new FcmClient(),
      webIdentity: () => this.config().webIdentity(),
      pushHome: () => getAgentByName(this.host.env.RESIDENT, DEFAULT_RESIDENT)
    });
  }

  update(): UpdateService { return this.#updateService ??= new UpdateService(this.host, () => this.registry().residentIds(), () => aeliosConfig(this.cfg), (id) => getAgentByName(this.host.env.RESIDENT, id)); }

  /** Whether long-term memory is set up, for the web page. */
  hasMemory(): boolean { return Boolean(aeliosConfig(this.cfg)); }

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
    const prefix = residentPrefix(this.host.residentId);
    if (prefix && !origin.endsWith(prefix)) return;
    const bare = prefix ? origin.slice(0, -prefix.length) : origin;
    if (!/^https:\/\/[^/]+$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(bare)) return;
    if ((await this.host.ctx.storage.get<string>("origin")) !== origin) await this.host.ctx.storage.put("origin", origin);
  }

  registry(): ResidentRegistryService {
    return this.#registryService ??= new ResidentRegistryService({
      sql: this.host.sql,
      residentId: this.host.residentId,
      storage: this.host.ctx.storage,
      scheduleWipe: (seconds, job) => this.host.schedule(seconds, "residentWipeAgain", job),
      telegramConfig: () => this.channels().telegramConfig(),
      away: () => this.config().away(), setAway: (on) => this.config().setAway(on), keptVoices: () => this.voice(),
      destroy: () => this.host.destroy(),
      residentStub: (id) => getAgentByName(this.host.env.RESIDENT, id)
    });
  }

  groups(): GroupService {
    return this.#groupsService ??= new GroupService({
      sql: this.host.sql,
      residentId: this.host.residentId,
      avatarMaxBytes: AVATAR_MAX_BYTES,
      timeZone: () => this.host.tz,
      media: () => this.media(),
      residentIds: () => this.registry().residentIds(),
      webIdentity: () => this.config().webIdentity(),
      webPicturePart: (picture) => this.webChat().webPicturePart(picture),
      groupSticker: (key) => this.stickers().groupSticker(key),
      sentStickers: (parts) => this.stickers().sentStickers(parts as never),
      prepareIncoming: (message) => this.models().prepareIncoming(message),
      saveMessages: (messages) => this.host.saveMessages(messages),
      messages: () => this.host.messages,
      textOf,
      scheduleTurn: (id) => this.host.schedule(0, "groupTurn", { id }),
      residentStub: (id) => getAgentByName(this.host.env.RESIDENT, id)
    });
  }
}
