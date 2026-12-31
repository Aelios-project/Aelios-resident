// The resident: one Think agent in one Durable Object. The web page, Telegram and WeCom (the last two only when
// they are set up) are doors into the same conversation.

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
import type { MessengerConcurrency, MessengerContext, ThinkMessengers } from "@cloudflare/think/messengers";
import type { AgentMcpOAuthProvider } from "agents";
import { webSearchTool } from "agents/websearch/ai-sdk";
import type { ToolSet, UIMessage } from "ai";
import type { CollectRef } from "./collect-tool";
import { aeliosConfig, memoryTools, type AeliosConfig } from "./aelios";
import type { Asking } from "./aelios-admin";
import { claudeOnRunPath } from "./claude-run";
import type { TaskExecution } from "./cloud-tasks";
import { openFileTools } from "./file-summary";
import type { GroupSticker } from "./group";
import { callbackPage } from "./mcp-servers";
import type { MediaFile } from "./media-store";
import { withFollowingPictures } from "./picture-summary";
import { plugOfModel } from "./box-protocol";
import { chatRules, DEFAULT_PERSONA, checkinPrompt, stamp } from "./prompts";
import { proactiveCallPromptHint } from "./proactive-call";
import type { AlarmsService } from "./resident/alarms-service";
import type { LettersService } from "./resident/letters-service";
import type { MachineService } from "./resident/machine-service";
import { MemoryService } from "./resident/memory-service";
import { wrapMcpOAuthProvider } from "./resident/mcp-service";
import type { PlaygroundService } from "./resident/playground-service";
import { ResidentServices } from "./resident/services";
import type { TasksService } from "./resident/tasks-service";
import type { WebIdentity } from "./resident/types";
import type { WebSay } from "./resident/web-chat-service";
import type { GuestNote, GuestQuestion } from "./resident/play-guests";
import { type WorksInput, worksWeb } from "./resident/works-web";
import { DEFAULT_RESIDENT } from "./residents";
import type { UpdateInfo } from "./resident/update-service";
import type { Running } from "./self-update";
import type { StickerFile } from "./stickers";
import type { StepLike } from "./usage";
import { voiceRules } from "./voice";
import type { PushTarget } from "./web-push";
import { webFetchTool } from "./web/fetch";
import { searchSource } from "./web/search";
import { worksTools } from "./works-tool";

export type { WebSay } from "./resident/web-chat-service";
export type { WebLine } from "./resident/web-history-service";

function num(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Token use of the latest model call. Input includes the cached part. */
export type { LastUsage } from "./resident/types";

export type { TelegramState } from "./resident/channels-service";

export type { WebThread, WebThreadLine } from "./resident/tasks-service";

export type { WebModel, WebModels, WebPersona } from "./resident/config-service";

function debounceMs(env: Env): number { return num(env.DEBOUNCE_SECONDS, 3) * 1000; }

export class Resident extends Think<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Register before Think's mirror so an awaited rehydrate for an append or fold cannot delay invalidation.
    this.sessions.subscribe(({ sessionId }) => {
      if (sessionId === this.session?.sessionId) this.#services.webHistory().webHistoryChanged();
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
    debounceMs: debounceMs(this.env)
  };

  // A turn whose model or tool has sent nothing for this long is cut and run again (Think's chat recovery), rather
  // than holding every message after it until the connection drops by itself, which can take half an hour. Think
  // leaves this off; the slowest tool here (web_fetch) gives up after 90 seconds. Shorter in the local tests.
  override chatStreamStallTimeoutMs = num(this.env.CHAT_STALL_SECONDS, 180) * 1000;

  override onChunk({ chunk }: ChunkContext): void {
    const id = this.activeTurn?.requestId;
    if (id) this.#services.webHistory().onChunk(id, chunk as { type: string; [key: string]: unknown });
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

  get cfg(): Env { return this.#services.config().cfg; }

  /** Which resident this is (residents.ts): "default", or the id another one was made with. */
  get residentId(): string {
    try {
      return this.name;
    } catch {
      return DEFAULT_RESIDENT;
    }
  }

  override getModel(): ThinkModel {
    return this.#services.models().chatModel(this.#services.savedModel() || this.#services.defaultModel);
  }

  override async onStepFinish(step: StepContext): Promise<void> {
    this.#services.cacheWindow().setWindow("used_at", Date.now());
    return this.#services.models().onStepFinish(step);
  }

  webUsage(before: number | null) { return this.#services.models().webUsage(before); }

  // Claude on Cloudflare's run path: `system` as one string, no thinking from earlier turns (see claude-run.ts).
  override getAIBinding(): Ai {
    return claudeOnRunPath(super.getAIBinding());
  }

  // Think asks for this on every turn (nothing freezes it), so a persona saved on the web applies to the next message.
  override getSystemPrompt(): string {
    const voice = voiceRules(this.cfg);
    const rules = chatRules(Boolean(plugOfModel(this.#services.savedModel() || this.#services.defaultModel)));
    const park = this.#services.playground().promptLine();
    return `${this.#services.config().personas(1)[0]?.text || DEFAULT_PERSONA}\n\n${rules}${voice ? `\n${voice}` : ""}${park ? `\n\n${park}` : ""}`;
  }

  override getMessengers(): ThinkMessengers { return this.#services.channels().getMessengers(); }
  async wecomVerify(search: string) { return this.#services.channels().wecomVerify(search); }
  async wecomHoldDue(due: { user: string; token: string }): Promise<void> { return this.#services.channels().wecomHoldDue(due); }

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
    const turns = this.#services.turnLifecycle();
    const message = await turns.prepareMessengerMessage(userMessage, context);
    // A failed model call is said at the door, with why (turn-failure.ts).
    return turns.answerAtDoor(callback, (wrapped) => super.chatWithMessengerContext(message, wrapped, context, options));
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
    if (this.#services.models().webFetchOn()) tools.web_fetch = webFetchTool(this.#services.models().webReader());
    Object.assign(tools, this.#services.models().pictureTools(true));
    Object.assign(
      tools,
      openFileTools(() => this.#services.media()),
      this.#services.stickers().tools(),
      this.#services.voice().tools(),
      this.#services.proactiveCall().tools(),
      this.#services.tasks().tools(this.#services.mediaLifecycle().fileHost()),
      this.alarmsService().alarmTools(),
      this.#services.config().ownPersonaTools(),
      this.#services.config().themeTools(),
      memory && this.cfg.COLLECT?.trim().toLowerCase() === "on" ? this.#services.webChat().collection().tools() : {},
      this.#services.mcp().manageTools(),
      this.#services.mcp().tools(),
      this.#services.playground().tools(),
      this.cfg.PLAYGROUND?.trim().toLowerCase() === "off" ? {} : worksTools(this.#services.works())
    );
    return tools;
  }

  async alarmRings(payload: { id: string; at?: number }): Promise<void> { return this.alarmsService().alarmRings(payload); }
  webAlarms() { return this.alarmsService().webAlarms(); }
  async webEditAlarm(id: string, when: string) { return this.alarmsService().webEditAlarm(id, when); }
  async webRemoveAlarm(id: string) { return this.alarmsService().webRemoveAlarm(id); }

  webSaveRole(input: Parameters<TasksService["webSaveRole"]>[0]) { return this.#services.tasks().webSaveRole(input); }
  webRemoveRole(name: string) { return this.#services.tasks().webRemoveRole(name); }
  webMachine() { return this.#services.machine().webMachine(); }
  webMachineCode() { return this.#services.machine().webMachineCode(); }
  webMachineRevoke(runnerId?: string) { return this.#services.machine().webMachineRevoke(runnerId); }
  machineRegister(body: unknown, trusted: boolean) { return this.#services.machine().machineRegister(body, trusted); }
  async machineRequest(token: string, action: Parameters<MachineService["machineRequest"]>[1], body: unknown) { return this.#services.machine().machineRequest(token, action, body); }
  webWaiting() { return this.#services.machine().webWaiting(); }
  webWaitingRead(thread: string | null) { return this.#services.machine().webWaitingRead(thread); }
  webWaitingDismiss(item: string) { return this.#services.machine().webWaitingDismiss(item); }
  webWaitingPermission(perm: string, allow: boolean) { return this.#services.machine().webWaitingPermission(perm, allow); }
  webThreadStop(root: string) { return this.#services.machine().webThreadStop(root); }
  async machineNote(id: string) { return this.#services.machine().machineNote(id); }
  async webGitHubSetup(origin: string) { return this.#services.hands().webGitHubSetup(origin, () => this.#services.tasks().webTasks()); }
  async handsToken(id: string, code: string) { return this.#services.hands().handsToken(id, code); }
  async handsModel(id: string, code: string, body: unknown) { return this.#services.hands().handsModel(id, code, body); }
  async handsFile(id: string, code: string, path: string, bytes: Uint8Array) { return this.#services.hands().handsFile(id, code, path, bytes); }
  async threadWaitCheck(payload: { id: string; round: number }) { return this.#services.hands().threadWaitCheck(payload); }
  async taskWorkerConfig(id: string, code: string) { return this.#services.tasks().taskWorkerConfig(id, code); }
  async taskWorkerTool(id: string, code: string, name: string, input: unknown) { return this.#services.tasks().taskWorkerTool(id, code, name, input); }
  async taskWorkerUsage(id: string, code: string, step: StepLike) { return this.#services.tasks().taskWorkerUsage(id, code, step); }
  async taskWorkerFinished(id: string, code: string, result: unknown, submission?: string) { return this.#services.tasks().taskWorkerFinished(id, code, result, submission); }
  async runLocalTask(job: { id: string; code: string }) { return this.#services.tasks().runLocalTask(job); }
  async taskReport(id: string, code: string, kind: "progress" | "result", body: unknown) { return this.#services.tasks().taskReport(id, code, kind, body); }
  async taskQuiet(payload: { id: string }) { return this.#services.tasks().taskQuiet(payload); }
  async webTasks(origin?: string) { return this.#services.tasks().webTasks(origin); }
  async webTestTask(origin: string, place?: TaskExecution) { return this.#services.tasks().webTestTask(origin, place); }
  async webThreads() { return this.#services.tasks().webThreads(); }
  async webThread(root: string) { return this.#services.tasks().webThread(root); }
  async webThreadFile(root: string, path: string) { return this.#services.tasks().webThreadFile(root, path); }
  async webThreadSay(root: string, text: string, attached: { pictures?: unknown; files?: unknown } = {}, grant = "") { return this.#services.tasks().webThreadSay(root, text, attached, grant); }

  override createMcpOAuthProvider(callbackUrl: string): AgentMcpOAuthProvider {
    return wrapMcpOAuthProvider(super.createMcpOAuthProvider(callbackUrl), callbackUrl);
  }

  async connectMcp(name: string | undefined, url: string, key?: string, origin?: string) { return this.#services.mcp().connectMcp(name, url, key, origin); }
  async reconnectMcp(id: string) { return this.#services.mcp().reconnectMcp(id); }

  /** Pictures read_attached_picture opened this turn for a model that takes them only in her messages. */
  override beforeStep(ctx: PrepareStepContext): StepConfig | void {
    const messages = withFollowingPictures(ctx.messages, this.#services.media());
    // StepConfig omits model from a union with undefined, which loses its fields in the type; messages is supported.
    if (messages) return { messages } as StepConfig;
  }

  webSites() { return this.#services.config().webSites(); }
  webAddSite(site: string, key: string) { return this.#services.config().webAddSite(site, key); }
  webRemoveSite(host: string) { return this.#services.config().webRemoveSite(host); }

  override beforeToolCall(): ToolCallDecision | void {
    if (this.isVoiceDesignTurn()) {
      return { action: "block", reason: "Reply with only the voice description for this request." };
    }
  }

  private isVoiceDesignTurn(): boolean {
    return this.#services.voiceDesign().isVoiceDesignTurn(this.activeTurn?.requestId);
  }

  protected override async onChatRecovery({ recoveryRootRequestId }: ChatRecoveryContext): Promise<ChatRecoveryOptions | void> {
    return this.#services.voiceDesign().recoveryOptions(recoveryRootRequestId);
  }

  webLetter() { return this.lettersService().webLetter(); }
  webRetryLetters() { return this.lettersService().webRetryLetters(); }
  async deliverLetters(): Promise<void> { return this.lettersService().deliverLetters(); }
  async resumeLetter(): Promise<void> { return this.lettersService().resumeLetter(); }
  async idleLetter(): Promise<void> { return this.lettersService().idleLetter(); }
  async heartbeatAgain(payload: { n: number }): Promise<void> { return this.lettersService().heartbeatAgain(payload); }

  /**
   * A turn the provider refused because of a picture of hers: the pictures come out of the chat, or every turn after
   * this one would carry them and be refused the same way (refused-pictures.ts). Think shows a failure from the
   * model's stream here, with the provider's own error; it is still a failure, as Think handles it.
   */
  override classifyChatError(error: unknown, ctx?: ChatErrorContext): ChatErrorClassification | void {
    this.#services.mediaLifecycle().noteRefusal(error);
    this.#services.turnLifecycle().noteFailure(error, ctx?.requestId);
  }

  /** A failure thrown before the stream started comes here instead. */
  override onChatError(error: unknown, ctx?: ChatErrorContext): unknown {
    this.#services.mediaLifecycle().noteRefusal(error);
    this.#services.turnLifecycle().noteFailure(error, ctx?.requestId);
    return super.onChatError(error, ctx);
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

  async command(name: string): Promise<string> { return this.#services.channels().command(name); }

  async webLook(since: string | null) { return this.#services.webHistory().webLook(since); }
  async webChatSearch(raw: string, before?: number) { return this.#services.webHistory().webChatSearch(raw, before); }
  async webChatAround(id: string) { return this.#services.webHistory().webChatAround(id); }
  async webSay(input: WebSay) { return this.#services.webChat().webSay(input); }
  async webTakeBack(id: string, again: boolean) { return this.#services.webChat().webTakeBack(id, again); }
  async webPicture(id: string, n: number) { return this.#services.webChat().webPicture(id, n); }
  webFile(key: string) { return this.#services.webChat().webFile(key); }
  async webCollection(offset: number) { return this.#services.webChat().collection().list(offset); }
  async webCollectState(ref: CollectRef) { return this.#services.webChat().collection().state(ref); }
  async webCollect(ref: CollectRef, input: Record<string, unknown>) { return this.#services.webChat().collection().keep(ref, input); }
  async webLetGo(item: string) { return this.#services.webChat().collection().letGo(item); }
  async webCollectSmall(item: string, small: Record<string, unknown>) { return this.#services.webChat().collection().small(item, small); }
  async webCollectedTicket(item: string) { return this.#services.webChat().collection().ticket(item); }
  /** Where its Aelios is: what a ticket opens is read there by the Worker itself (routes/collection.ts), not through here. */
  async aeliosUrl() { return aeliosConfig(this.cfg)?.url ?? null; }
  /** The first resident updates Aelios with it (resident/update-service.ts). It holds the key: never for a page. */
  async aeliosConfig() { return aeliosConfig(this.cfg); }
  async webCollectedFile(item: string) { return this.#services.webChat().collection().file(item); }
  async webMemories(cursor: string) { return this.#memory.list(cursor); }
  async webMemorySearch(words: string) { return this.#memory.search(words); }
  async webMemoryAll(kind: "precious" | "notebook") { return this.#memory.all(kind); }
  async webNotebookPage(id: string) { return this.#memory.page(id); }
  async webMemorySave(input: Parameters<MemoryService["save"]>[0]) { return this.#memory.save(input); }
  async webMemoryDelete(kind: unknown, id: unknown) { return this.#memory.delete(kind, id); }
  async webReadingNotes(input: unknown, revision: unknown) { return this.#services.webChat().webReadingNotes(input, revision); }
  async webReadingNote(input: unknown, revision: unknown, selection: unknown) { return this.#services.webChat().webReadingNote(input, revision, selection); }
  webStop(requestId?: string) { return this.#services.webChat().webStop(requestId); }

  async webStartVoiceDesign(previousId: string) { return this.#services.voiceDesign().webStartVoiceDesign(previousId); }

  protected override async onSubmissionStatus(submission: ThinkSubmissionInspection): Promise<void> {
    return this.#services.voiceDesign().onSubmissionStatus(submission);
  }

  private async recoverVoiceDesign(): Promise<void> { return this.#services.voiceDesign().recover(); }

  private canOfferProactiveCall(now?: number): boolean { return this.#services.proactiveCall().canOffer(now); }
  private async recoverProactiveCalls(): Promise<void> { return this.#services.proactiveCall().recover(); }
  async proactiveCallTimeout(payload: { id: string }): Promise<void> { return this.#services.proactiveCall().proactiveCallTimeout(payload); }
  async webAnswerProactiveCall(input: { id?: unknown; residentId?: unknown; clientId?: unknown }) { return this.#services.proactiveCall().webAnswerProactiveCall(input); }
  async webDeclineProactiveCall(input: { id?: unknown; residentId?: unknown; clientId?: unknown }) { return this.#services.proactiveCall().webDeclineProactiveCall(input); }

  async webMedia(key: string, part = false): Promise<MediaFile | null> { return this.#services.voice().webMedia(key, part); }
  webMediaStream(key: string): ReadableStream<Uint8Array> | null { return this.#services.voice().webMediaStream(key); }
  async webSpeak(id: string) { return this.#services.voice().webSpeak(id); }
  async webRealtimeSttToken() { return this.#services.voice().webRealtimeSttToken(); }
  webCallTiming(input: unknown) { return this.#services.voice().webCallTiming(input); }
  webCallEvents(callId: string): ReadableStream<Uint8Array> | null { return this.#services.voice().webCallEvents(callId); }
  async webKeepVoice(id: string, on: boolean, key?: string) { return this.#services.voice().webKeepVoice(id, on, key); }
  webKeptVoices() { return this.#services.voice().webKeptVoices(); }
  async webTranslateVoice(id: string, key: string) { return this.#services.voice().webTranslateVoice(id, key); }

  async webCommand(name: string) { return this.#services.channels().webCommand(name); }

  webIdentity(): WebIdentity { return this.#services.config().webIdentity(); }
  avatarType() { return this.#services.config().avatarType(); }
  webSetAvatar(bytes: Uint8Array) { return this.#services.config().webSetAvatar(bytes); }
  webRemoveAvatar() { return this.#services.config().webRemoveAvatar(); }
  webWallpaper(has: string) { return this.#services.config().webWallpaper(has); }
  webSetWallpaper(bytes: Uint8Array | null) { return this.#services.config().webSetWallpaper(bytes); }
  webTheme(id?: string) { return this.#services.config().webTheme(id); }
  webSetTheme(css: string) { return this.#services.config().webSetTheme(css); }
  avatarFile(key: string): MediaFile | null { return this.#services.config().avatarFile(key); }

  async webChoose(taskId: string, choice: string) { return this.#services.tasks().webChoose(taskId, choice); }
  webSettle(taskId: string) { return this.#services.tasks().webSettle(taskId); }

  async pushKeysForAll() { return this.#services.push().pushKeysForAll(); }
  async webPush() { return this.#services.push().webPush(); }
  async webPushSubscribe(value: unknown) { return this.#services.push().webPushSubscribe(value); }
  async webPushUnsubscribe(endpoint: string) { return this.#services.push().webPushUnsubscribe(endpoint); }
  async nativePushSubscribe(value: unknown, previous?: unknown) { return this.#services.push().nativePushSubscribe(value, previous); }
  async nativePushUnsubscribe(value: unknown) { return this.#services.push().nativePushUnsubscribe(value); }
  nativePushDeviceAdd(token: string, previous?: string): void { this.#services.push().nativePushDeviceAdd(token, previous); }
  pushDevices(): number { return this.#services.push().pushDevices(); }
  pushDeviceAdd(target: PushTarget): void { this.#services.push().pushDeviceAdd(target); }
  pushDeviceDrop(endpoint: string): void { this.#services.push().pushDeviceDrop(endpoint); }
  async webPushTest() { return this.#services.push().webPushTest(); }
  async pushToDevices(payload: string, options: { urgency: "high" | "normal"; topic: string }) { return this.#services.push().pushToDevices(payload, options); }

  async webModel() { return this.#services.config().webModel(); }
  async webModels() { return this.#services.config().webModels(); }
  async webSetModel(id: string) { return this.#services.config().webSetModel(id); }
  async webKeepMemory() { return this.#services.config().webKeepMemory(); }
  async webFindModels(query: string) { return this.#services.config().webFindModels(query); }
  /** The first resident writes Aelios' configuration for all of them, one change at a time (resident/aelios-config-service.ts). */
  keepModel(memory: AeliosConfig, name: string) { return this.#services.aeliosWriter.keepModel(memory, name); }
  listModel(memory: AeliosConfig, name: string) { return this.#services.aeliosWriter.listModel(memory, name); }
  linkAssistant(memory: AeliosConfig, me: Asking, pick?: string | null) { return this.#services.aeliosWriter.linkAssistant(memory, me, pick); }
  /** Holds the key: from resident to resident only. */
  aeliosSource() { return this.#services.aeliosWriter.aeliosSource(); }
  async aeliosJoin(): Promise<void> { return this.#services.config().link.join(); }
  async webMemoryLink(pick?: string) { return this.#services.config().link.look(pick); }
  async webPersona() { return this.#services.config().webPersona(); }
  async webSetPersona(text: string) { return this.#services.config().webSetPersona(text); }
  async webConfig() { return this.#services.config().webConfig(); }
  async webSetConfig(key: string, raw: string, provider?: string) { return this.#services.config().webSetConfig(key, raw, provider); }
  webConfigForApplyAll(key: string) { return this.#services.config().webConfigForApplyAll(key); }
  webApplyConfigFrom(key: string, value: string, dryRun = false, provider?: string) { return this.#services.config().webApplyConfigFrom(key, value, dryRun, provider); }
  webXhsCookieForApplyAll(host: string) { return this.#services.config().webXhsCookieForApplyAll(host); }
  webApplyXhsCookieFrom(host: string, cookie: string, dryRun = false) { return this.#services.config().webApplyXhsCookieFrom(host, cookie, dryRun); }

  telegramAllowed(): string { return this.#services.channels().telegramAllowed(); }
  telegramGate(given: string): boolean { return !this.#services.config().away() && this.#services.channels().telegramGate(given); }

  telegramToken(): string { return this.#services.channels().telegramToken(); }
  clearNewWindowConfirm(): void { this.#services.channels().clearNewWindowConfirm(); }
  async telegramCommand(name: string, chatId: string, messageId?: string): Promise<void> { return this.#services.channels().telegramCommand(name, chatId, messageId); }
  async telegramSetup(given: string, origin: string) { return this.#services.channels().telegramSetup(given, origin); }
  async webTelegramConnect() { return this.#services.channels().webTelegramConnect(); }
  private async repairMenuButton(): Promise<void> { return this.#services.channels().repairMenuButton(); }

  residentIds() { return this.#services.registry().residentIds(); }
  async saidAt() { return this.#services.registry().saidAt(); }
  residentKnown(id: string) { return this.#services.registry().residentKnown(id); }
  async residentAdd(id: string) { return this.#services.registry().residentAdd(id); }
  async residentRemove(id: string) { return this.#services.registry().residentRemove(id); }
  async residentWipeAgain(payload: { id: string; wait?: number }) { return this.#services.registry().residentWipeAgain(payload); }
  async residentForgetting() { return this.#services.registry().residentForgetting(); }
  async residentForgetProblem() { return this.#services.registry().residentForgetProblem(); }
  async residentForget() { return this.#services.registry().residentForget(); }
  async residentForgotten() { return this.#services.registry().residentForgotten(); }

  webGroups() { return this.#services.groups().webGroups(); }
  async webGroupCreate(body: Record<string, unknown>) { return this.#services.groups().webGroupCreate(body); }
  webGroup(id: string, after: number | null, before: number | null) { return this.#services.groups().webGroup(id, after, before); }
  async webGroupSay(id: string, input: { text?: unknown; pictures?: unknown; sticker?: unknown }) { return this.#services.groups().webGroupSay(id, input); }
  groupPicture(id: string, seq: number, n: number) { return this.#services.groups().groupPicture(id, seq, n); }
  groupSticker(key: string): GroupSticker | null { return this.#services.stickers().groupSticker(key); }
  webGroupStop(id: string) { return this.#services.groups().webGroupStop(id); }
  async webGroupConfig(id: string, body: Record<string, unknown>) { return this.#services.groups().webGroupConfig(id, body); }
  webGroupIcon(id: string, bytes: Uint8Array) { return this.#services.groups().webGroupIcon(id, bytes); }
  webGroupIconRemove(id: string) { return this.#services.groups().webGroupIconRemove(id); }
  webGroupRemove(id: string) { return this.#services.groups().webGroupRemove(id); }
  async groupTurn(payload: { id: string }) { return this.#services.groups().groupTurn(payload); }
  async groupHear(heard: { group: string; text: string; pictures?: { type: string; bytes: Uint8Array }[] }) { return this.#services.groups().groupHear(heard); }

  webMcp() { return this.#services.mcp().webMcp(); }
  async webAddMcp(name: string, url: string, key: string, origin: string) { return this.#services.mcp().webAddMcp(name, url, key, origin); }
  async webRetryMcp(id: string) { return this.#services.mcp().webRetryMcp(id); }
  async webRemoveMcp(id: string) { return this.#services.mcp().webRemoveMcp(id); }

  webPlayground() { return this.#services.playground().webList(); }
  async webInstallPlayground(input: Parameters<PlaygroundService["install"]>[0]) { return this.#services.playground().install(input); }
  async webTogglePlayground(id: string, on: boolean) { return this.#services.playground().toggle(id, on); }
  webPlaygroundMementos(id: string) { return this.#services.playground().mementos(id); }
  async webUninstallPlayground(id: string, keep: string[]) { return this.#services.playground().uninstall(id, keep); }

  async webWorks(action: string, input: WorksInput) { return worksWeb(this.#services.works(), action, input); }
  playGuest() { return this.#services.works().asGuest(); }
  async playFor(question: GuestQuestion): Promise<string> { return JSON.stringify(await this.#services.works().playFor(question)); }
  playForStop(call: string): void { this.#services.works().stopFor(call); }
  async playForNote(note: GuestNote): Promise<void> { return this.#services.works().noteAsGuest(note); }
  async wrapUpGames(): Promise<void> { return this.#services.works().wrapUp(); }

  webStickers() { return this.#services.stickers().webStickers(); }
  async webImportStickerZip(bytes: Uint8Array, name: string) { return this.#services.stickers().webImportStickerZip(bytes, name); }
  async webImportStickerLink(link: string) { return this.#services.stickers().webImportStickerLink(link); }
  webStickerPack(id: string, on: boolean) { return this.#services.stickers().webStickerPack(id, on); }
  webRemoveStickerPack(id: string) { return this.#services.stickers().webRemoveStickerPack(id); }
  webEditSticker(key: string, when: string, emoji: string | undefined) { return this.#services.stickers().webEditSticker(key, when, emoji); }
  webRemoveSticker(key: string) { return this.#services.stickers().webRemoveSticker(key); }
  async stickerFile(key: string): Promise<StickerFile | null> { return this.#services.stickers().stickerFile(key); }

  override configureSession(session: ThinkSession) { return this.#services.cacheWindow().configureSession(session); }
  override async beforeTurn(ctx: TurnContext): Promise<TurnConfig> { return this.#services.turnLifecycle().beforeTurn(ctx); }
  override afterToolCall(ctx: ToolCallResultContext): void { this.#services.turnLifecycle().afterToolCall(ctx); }
  override async onChatResponse(result: ChatResponseResult): Promise<void> { return this.#services.turnLifecycle().onChatResponse(result); }

  private lettersService(): LettersService { return this.#services.letters(); }
  private alarmsService(): AlarmsService { return this.#services.alarms(); }

  updateInfo(running: Running, fresh: boolean, wait = false): Promise<UpdateInfo> { return this.#services.update().info(running, fresh, wait); }
  updateConnect(running: Running, token: string) { return this.#services.update().connect(running, token); }
  updateForget(running: Running) { return this.#services.update().forget(running); }
  updateStart(running: Running) { return this.#services.update().start(running); }
  /** What the web page opens with, in one call: each call is a trip to wherever the resident lives, and the page waits. */
  /** `open`: this is the default resident, off the list; the page belongs on that one now. */
  async webCheck(origin: string) {
    await this.noteOrigin(origin);
    if (this.#services.config().away()) return { open: this.residentIds()[0] };
    return { aelios: this.#services.hasMemory(), link: this.#services.config().link.waiting(), ...this.webIdentity() };
  }
  async webPin(content: string): Promise<boolean> { return this.#services.webPin(content); }
  async noteOrigin(origin: string): Promise<void> { return this.#services.noteOrigin(origin); }

  #services = this.createServices();
  #memory = new MemoryService(() => aeliosConfig(this.cfg));

  private createServices(): ResidentServices {
    const resident = this;
    return new ResidentServices({
      env: this.env,
      ctx: this.ctx,
      get residentId() { return resident.residentId; },
      get tz() { return resident.tz; },
      get session() { return resident.session; },
      get messages() { return resident.messages; },
      get activeTurn() { return resident.activeTurn; },
      get hydrationByteBudget() { return resident.hydrationByteBudget; },
      get mcp() { return resident.mcp; },
      get dynamicAgents() { return resident.dynamicAgents; },
      debounceMs: () => debounceMs(this.env),
      sql: (strings, ...values) => this.sql(strings, ...(values as never[])),
      resolveModel: (model) => this.resolveModel(model),
      getGateway: (model) => this.getGateway(model),
      schedule: (when, callback, payload, options) => this.schedule(when, callback, payload, options),
      cancelSchedule: (id) => this.cancelSchedule(id),
      saveMessages: (messages) => this.saveMessages(messages),
      syncMessagesFromStorage: () => this.syncMessagesFromStorage(),
      runBetweenTurns: (work) => this._runDetachedDelivery(work, { serialize: true }),
      addMessages: (messages) => this.addMessages(messages),
      submitMessages: (messages, options) => this.submitMessages(messages, options),
      inspectSubmission: (id) => this.inspectSubmission(id),
      cancelSubmission: (id) => this.cancelSubmission(id),
      cancelChat: (id, reason) => this.cancelChat(id, reason),
      appendMessageToHistory: (message) => this.appendMessageToHistory(message),
      updateMessageInHistory: (message) => this.updateMessageInHistory(message),
      addMcpServer: this.addMcpServer.bind(this),
      removeMcpServer: (id) => this.removeMcpServer(id),
      getMcpServers: () => this.getMcpServers(),
      deliverNotice: (notice, target) => this.deliverNotice(notice, target),
      reconcileScheduledTasks: () => this.internal_reconcileScheduledTasks(),
      destroy: () => this.destroy(),
      getTools: () => this.getTools(),
      getSystemPrompt: () => this.getSystemPrompt(),
      onRequest: (request) => this.onRequest(request),
      getMessengerContext: () => this.getMessengerContext()
    });
  }
}
