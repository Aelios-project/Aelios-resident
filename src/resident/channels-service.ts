import type { ThinkSession } from "@cloudflare/think";
import {
  chatSdkMessenger, defaultChatSdkEvent, type MessengerDefinition, type MessengerEvent,
  type NormalizedMessengerDefinition, type ThinkMessengers
} from "@cloudflare/think/messengers";
import telegramMessenger from "@cloudflare/think/messengers/telegram";
import type { Adapter } from "chat";
import { aeliosConfig } from "../aelios";
import type { NewWindowConfirmStore } from "../context-window";
import type { NewWindowCheck, NewWindowConfirmation, NewWindowResult } from "./cache-window-service";
import { LETTER_KEEP_TOKENS, chatTokens } from "../fold";
import type { LetterStateStore, WriteState } from "../letter-state";
import { letterDeliveryStatus, letterWriteStatus } from "../letter-status";
import type { McpServerView } from "../mcp-servers";
import type { Download } from "../pictures";
import { stamp } from "../prompts";
import { doorFailureText } from "../turn-failure";
import { PATH_CEILING } from "../path-cache";
import { residentPage } from "../residents";
import {
  COMMANDS, TELEGRAM_WEBHOOK_PATH, deleteWebhook, getMe, sendBubbles, setMenu, setWebhook, splitIntoBubbles,
  timingSafeEqual, useBubbles, webhookInfo, type BubbleAdapter, type TelegramConfig, type VoiceOut
} from "../telegram";
import { noteVoiceLengths, speaker } from "../voice";
import {
  HOLD_DUE_HEADER, WECOM_WEBHOOK_PATH, WecomAdapter, WecomApi, canSend, wecomConfig, wecomGap, wecomVerify, type Abilities
} from "../wecom";
import { WecomHold, holdSeconds, type HoldDue } from "../wecom-hold";
import { searchEngines } from "../web/search";
import type { LastUsage, LetterOutcome } from "./types";

const EMPTY_REPLY = "（我好像没说出话来，再发一次？）";
const EMPTY_WINDOW = "现在已经在新窗口里了，前面没有上下文。";

export type CommandCaller = { key: string; messageId?: string };

/** Telegram as the settings page shows it: where the token is set, the bot, and whether its updates come here. */
export type TelegramState = {
  from: "page" | "cloudflare" | null;
  bot: string | null;
  here: boolean;
  error: string | null;
  lastError: { at: number; reason: string } | null;
};

export type WecomState = {
  gap: string | null;
  allowed: string[];
  relay: Abilities | null;
  error: { at: number; reason: string } | null;
  refused: { at: number; user: string } | null;
};

type Posted = { id: string; threadId: string };
type ChannelsHost = {
  cfg(): Env;
  apiBase?: string;
  timeZone(): string;
  storage: Pick<DurableObjectStorage, "get" | "put" | "delete">;
  setting(key: string): string | undefined;
  saveSetting(key: string, value: string): void;
  removeSetting(key: string): void;
  hasSavedBotToken(): boolean;
  saveWebhookSecret(value: string): void;
  noteOrigin(origin: string): Promise<void>;
  restart(reason: string): void;
  /**
   * The resident itself: work kept going after a request answers, and for a WeCom hold (wecom-hold.ts) whether her
   * WeCom turn is running, its timer, which calls the resident's wecomHoldDue, and a request to its own handler, as if
   * it had come from the Worker (Think's messengers are there).
   */
  resident: {
    ctx: Pick<DurableObjectState, "waitUntil">;
    readonly activeTurn?: unknown;
    getMessengerContext(): { thread: { id: string } } | undefined;
    debounceMs(): number;
    schedule(when: number, callback: "wecomHoldDue", payload: HoldDue): Promise<{ id: string }>;
    cancelSchedule(id: string): Promise<boolean>;
    onRequest(request: Request): Response | Promise<Response>;
  };
  hasPendingSticker(thread: string): boolean;
  flushStickers(thread: string): Promise<Posted | null>;
  markedSticker(thread: string, handle: string): Promise<Posted | null>;
  voiceReply(thread: string): VoiceOut | null;
  spokeInstead(): Posted | null;
  session(): Pick<ThinkSession, "getRecentHistory" | "getCompactions">;
  hydrationByteBudget(): number;
  /** Whether the branch read reaches its root, and how far back reads reach now (path-cache.ts). */
  historyState(): Promise<{ complete: boolean; longest: number }>;
  windowCompactionCount(compactions: readonly { fromMessageId: string }[]): number;
  confirmStore(): NewWindowConfirmStore;
  canOpenNewWindow(): NewWindowCheck;
  openNewWindow(confirm?: NewWindowConfirmation): Promise<NewWindowResult>;
  letters(): { at: number; text: string }[];
  writeLetter(): Promise<LetterOutcome>;
  model(): string;
  personas(): { at: number; text: string }[];
  idleMinutes(): number;
  letterThreshold(): number;
  promptCacheTtl(): string;
  letterWrite(): WriteState | null;
  letterDelivery(): ReturnType<LetterStateStore["summary"]>;
  lastUsage(): Promise<LastUsage | null>;
  memoryOff(): Promise<boolean>;
  webFetchStatus(): string;
  siteKeys(): readonly { host: string }[];
  heartbeatOn(): boolean;
  heartbeatTimes(): number;
  quietHoursLine(): string;
  alarmsOn(): boolean;
  alarmCount(): number;
  callsOn(): boolean;
  stickersOn(): boolean;
  stickerSummary(): string;
  voiceLine(): Promise<string>;
  taskMode(): "off" | "local" | "linux";
  cloudTasksOn(): boolean;
  tasksSentToday(): number;
  tasksOpen(): number;
  webMcp(): { servers: McpServerView[] };
};

/** Which bot's menu button was set to open which page: the bot's id (the token's public part) and the page. */
function menuMark(token: string, page: string): string {
  return `${token.split(":")[0]} ${page} ${COMMANDS.map(({ command }) => command).join(",")}`;
}

/** Whether both of `setMenu`'s steps went through: the commands and the menu button. One of them failing means the
 * mark is not set, so the next start asks Telegram again instead of leaving the commands undone for good. */
function menuSet(result: { setMyCommands?: unknown; setChatMenuButton?: unknown }): boolean {
  return Boolean((result.setMyCommands as { ok?: boolean } | undefined)?.ok) && Boolean((result.setChatMenuButton as { ok?: boolean } | undefined)?.ok);
}

function usageLine(usage: LastUsage | null): string {
  if (!usage) return "上一次调用模型：还没有";
  const share = Math.round((usage.cacheRead / usage.input) * 100);
  return `上一次调用模型：输入 ${usage.input} token，其中缓存读 ${usage.cacheRead}（${share}%）、写 ${usage.cacheWrite}，输出 ${usage.output}`;
}

/** Put her local time in front of the first message of a burst, so the model knows when she wrote. */
function stampEvent(event: MessengerEvent, timeZone: string): MessengerEvent {
  const first = event.skipped?.[0] ?? event.message;
  if (first) first.text = `[${stamp(new Date(first.createdAt ?? Date.now()), timeZone)}] ${first.text}`;
  return event;
}

/** Telegram and WeCom connections and the slash commands shared with the web door. */
export class ChannelsService {
  constructor(private readonly host: ChannelsHost) {}

  download(wecom: boolean): Download | null {
    if (wecom) return (id) => this.wecomFile(id);
    if (!this.#telegramFile) this.getMessengers();
    return this.#telegramFile;
  }

  async resetWecom(): Promise<void> {
    this.#wecomApi = null;
    this.#wecomTrouble = false;
    await this.host.storage.delete("wecom_error");
  }

  /**
   * Telegram, when its bot token is set (on the settings page or in Cloudflare; read once, at start, so a new token
   * restarts the resident: restartForTelegram). WeCom always: its settings are read as each message comes, and
   * while they are empty it answers nothing.
   */
  getMessengers(): ThinkMessengers {
    const messengers: ThinkMessengers = {};
    const telegram = this.telegramMessenger();
    if (telegram) messengers.telegram = telegram;
    messengers.wecom = this.wecomMessenger();
    return messengers;
  }

  private telegramMessenger(): MessengerDefinition | null {
    const token = this.host.cfg().TG_BOT_TOKEN?.trim();
    const secretToken = this.host.cfg().TG_WEBHOOK_SECRET?.trim();
    if (!token || !secretToken) return null;
    const definition = telegramMessenger({
      token,
      secretToken,
      userName: this.host.cfg().TG_BOT_USERNAME?.trim().replace(/^@/, "") || this.telegramBot()?.username || "resident_bot",
      apiBaseUrl: this.host.apiBase?.trim() || undefined,
      // Telegram and the web page share this agent's one conversation.
      conversation: "self",
      respondTo: ["direct-message"],
      delivery: {
        splitText: splitIntoBubbles,
        emptyResponseText: EMPTY_REPLY,
        errorResponseText: doorFailureText(null),
        interruptedResponseText: "刚才回到一半断了，再发一次好吗？"
      },
      toEvent: (input) =>
        noteVoiceLengths(stampEvent(defaultChatSdkEvent({ ...definition, id: "telegram" } as NormalizedMessengerDefinition, input), this.host.timeZone()))
    });
    const adapter = definition.adapter as unknown as BubbleAdapter & { downloadFile: Download };
    this.bubbles(adapter);
    this.#telegramFile = (fileId) => adapter.downloadFile(fileId);
    return definition;
  }

  /** How a door posts a reply: a paragraph at a time, with its sticker after it, or as one voice message. */
  private bubbles(adapter: BubbleAdapter): void {
    useBubbles(adapter, {
      // A reply that is only a sticker: the sticker is the reply, not "I said nothing".
      keepLast: (thread, text) => !(text.trim() === EMPTY_REPLY && this.host.hasPendingSticker(thread)),
      after: (thread) => this.host.flushStickers(thread),
      sticker: (thread, handle) => this.host.markedSticker(thread, handle),
      nothing: EMPTY_REPLY,
      voice: (thread) => this.host.voiceReply(thread),
      // send_voice said it all and the model wrote nothing more: no "I said nothing" line after it.
      instead: (_thread, text) => (text.trim() === EMPTY_REPLY ? this.host.spokeInstead() : null)
    });
  }

  /** WeCom's door (wecom.ts). The adapter checks each push against the settings in effect. */
  private wecomMessenger(): MessengerDefinition {
    const adapter = new WecomAdapter({
      config: () => wecomConfig(this.host.cfg()),
      api: this.wecomApi(),
      userName: "resident",
      waitUntil: (work) => this.host.resident.ctx.waitUntil(work),
      command: (name, caller) => this.command(name, caller),
      onUserMessage: () => this.clearNewWindowConfirm(),
      refused: (user) => this.host.storage.put("wecom_refused", { user, at: Date.now() }),
      hold: this.wecomHold,
      burstMs: () => this.host.resident.debounceMs(),
      answering: (thread) => Boolean(this.host.resident.activeTurn) && this.host.resident.getMessengerContext()?.thread.id === thread
    });
    const definition = chatSdkMessenger({
      adapter: adapter as unknown as Adapter,
      provider: "wecom",
      userName: "resident",
      // The same one conversation as Telegram and the web page.
      conversation: "self",
      respondTo: ["direct-message"],
      // WeCom's signature is checked by the adapter, which opens the push with the same keys.
      verifyWebhook: false,
      delivery: {
        splitText: splitIntoBubbles,
        emptyResponseText: EMPTY_REPLY,
        errorResponseText: doorFailureText(null),
        interruptedResponseText: "刚才回到一半断了，再发一次好吗？"
      },
      toEvent: (input) => stampEvent(defaultChatSdkEvent({ ...definition, id: "wecom" } as NormalizedMessengerDefinition, input), this.host.timeZone())
    });
    this.bubbles(adapter as unknown as BubbleAdapter);
    return definition;
  }

  #wecomApi: WecomApi | null = null;
  #wecomTrouble = false;

  /** Pictures she sends on WeCom with no words, held in storage until her words come (wecom-hold.ts). */
  #wecomHold: WecomHold | null = null;
  private get wecomHold(): WecomHold {
    return this.#wecomHold ??= new WecomHold({
      storage: this.host.storage,
      seconds: () => holdSeconds(this.host.cfg().WECOM_HOLD_SECONDS),
      schedule: (seconds, due) => this.host.resident.schedule(seconds, "wecomHoldDue", due),
      cancelSchedule: (id) => this.host.resident.cancelSchedule(id)
    });
  }

  /**
   * A WeCom hold's time ran out with no words from her: what is held is answered by itself. It goes in the way a push
   * does, through Think's messenger, which is what answers on WeCom; the adapter checks the hold's token.
   */
  async wecomHoldDue(due: HoldDue): Promise<void> {
    const response = await this.host.resident.onRequest(
      new Request(`https://resident${WECOM_WEBHOOK_PATH}`, {
        method: "POST",
        headers: { [HOLD_DUE_HEADER]: "1", "content-type": "application/json" },
        body: JSON.stringify(due)
      })
    );
    if (!response.ok && response.status !== 404) console.error("wecom: a held picture was not answered yet", { status: response.status });
  }

  /** WeCom's API through the relay. What last went wrong is kept for /status and the settings page. */
  wecomApi(): WecomApi {
    this.#wecomApi ??= new WecomApi(
      () => wecomConfig(this.host.cfg()),
      { get: (key) => this.host.storage.get(key), put: (key, value) => this.host.storage.put(key, value) },
      (problem) => {
        if (problem) {
          this.#wecomTrouble = true;
          console.error("wecom: call failed", { problem });
          void this.host.storage.put("wecom_error", { at: Date.now(), reason: problem });
        } else if (this.#wecomTrouble) {
          this.#wecomTrouble = false;
          void this.host.storage.delete("wecom_error");
        }
      }
    );
    return this.#wecomApi;
  }

  /** WeCom checking the app's message URL (a GET), for the Worker. */
  async wecomVerify(search: string): Promise<{ status: number; body: string }> {
    return wecomVerify(wecomConfig(this.host.cfg()), new URLSearchParams(search));
  }

  /** A file she sent on WeCom. A voice message comes as AMR, which nothing here hears: the relay makes it MP3. */
  private async wecomFile(mediaId: string): Promise<Uint8Array> {
    const api = this.wecomApi();
    const bytes = await api.download(mediaId);
    if (String.fromCharCode(...bytes.subarray(0, 5)) !== "#!AMR") return bytes;
    if (!(await api.abilities())?.mp3) return bytes;
    return api.convert("mp3", bytes).catch((error) => {
      console.error("wecom: voice message not converted", { error: String(error) });
      return bytes;
    });
  }

  /** Downloads a file she sent on Telegram (set by getMessengers). */
  #telegramFile: Download | null = null;

  clearNewWindowConfirm(): void { this.host.confirmStore().cancel(); }

  private async messengerNew(caller?: CommandCaller): Promise<string> {
    if (!caller?.messageId) return "这条消息缺少编号，请再发一次 /new。";
    const { key: callerKey, messageId } = caller;
    const confirm = this.host.confirmStore();
    const step = confirm.inspectMessengerNew(callerKey, messageId);
    if (step.action === "duplicate") return "";
    if (step.action === "arm") {
      const check = this.host.canOpenNewWindow();
      if (check.status === "busy") return check.error;
      if (check.status === "empty") return EMPTY_WINDOW;
      confirm.arm(callerKey, messageId);
      return "确认开新窗口吗？旧聊天仍可在网页里翻看和搜索。接下来的对话从新的上下文开始，仍可使用 Aelios 的长期记忆。\n\n60 秒内再发一次 /new 确认。发别的消息会自动取消。";
    }
    const result = await this.host.openNewWindow({ callerKey, token: step.token, messageId });
    if (result.status === "busy") return result.error;
    if (result.status === "empty") return EMPTY_WINDOW;
    if (result.status === "cancelled") {
      return confirm.inspectMessengerNew(callerKey, messageId).action === "duplicate" ? ""
        : "这次确认已失效。如需开新窗口，请再发一次 /new。";
    }
    return "已开新窗口，前面的上下文已清空，直接接着聊就行。";
  }

  /** Slash commands, answered by the Worker without a model turn. */
  async command(name: string, caller?: CommandCaller): Promise<string> {
    if (name === "new") return this.messengerNew(caller);
    this.clearNewWindowConfirm();
    switch (name) {
      case "start":
        return "在的，直接跟我说话就行。\n/status 看状态，/letter 看最近一封交接信，/handoff 现在就写交接信，/new 开新窗口。";
      case "status":
        return this.status();
      case "letter": {
        const [latest] = this.host.letters();
        return latest ? `${stamp(new Date(latest.at), this.host.timeZone())} 写的：\n\n${latest.text}` : "还没写过交接信。";
      }
      case "handoff": {
        const outcome = await this.host.writeLetter();
        if (outcome.status === "empty") return "现在聊得还不多，没什么要收起来的。";
        if (outcome.status === "pending") return "交接信正在写或恢复中，请稍后用 /status 查看，不会重复开一轮写信。";
        if (outcome.status === "failed") return `交接信没写成：${outcome.error ?? "模型调用未能完成。"}\n原始聊天没有收起，可以再发 /handoff 重试。`;
        const [latest] = this.host.letters();
        if (!latest) return "交接信状态尚未恢复完成，请稍后用 /status 查看。";
        return `交接信写好了，旧的聊天收起来了：\n\n${latest.text}`;
      }
      default:
        return "这个命令我不认识。可以用 /status、/letter、/handoff、/new。";
    }
  }

  private async status(): Promise<string> {
    // What the resident carries: the same bounded read Think hydrates, never the whole stored branch.
    const recent = await this.host.session().getRecentHistory(this.host.hydrationByteBudget());
    const history = recent.messages;
    const state = await this.host.historyState();
    const fallback = state.longest < PATH_CEILING ? `；住户自己读聊天分支出错，暂时退回框架，往回最多读 ${state.longest / 10_000} 万条` : "";
    const partial = !recent.truncated
      ? fallback && `（${fallback.slice(1)}）`
      : state.complete
        ? `（超过约 32 MiB，只装得下最近一段${fallback}）`
        : fallback
          ? `（聊天分支超过 ${state.longest / 10_000} 万条或不完整，只装得下最近一段${fallback}）`
          : `（聊天分支超过 ${state.longest / 10_000} 万条而最近这段里没有交接信，或分支不完整，只装得下最近一段）`;
    const compactions = await this.host.session().getCompactions();
    const tokens = chatTokens(history);
    const model = this.host.model();
    const [persona] = this.host.personas();
    return [
      `模型：${model}`,
      persona?.text
        ? `人设：网页上填的，${persona.text.length} 字，${stamp(new Date(persona.at), this.host.timeZone())} 改的`
        : "人设：还没填，先用默认的一句（网页门右上角的铅笔）",
      `对话：${history.length} 条${partial}，约 ${tokens} token（写信后固定保留最近约 ${LETTER_KEEP_TOKENS} token 原始聊天，整轮问答不拆开；交接信另算）`,
      `交接信：${this.host.idleMinutes() ? `对话达到 ${this.host.letterThreshold()} token 且没动静 ${this.host.idleMinutes()} 分钟才自动写，` : "自动写信已关，"}/handoff 可提前写；缓存 ${this.host.promptCacheTtl()}`,
      `已写交接信：${this.host.windowCompactionCount(compactions)} 封`,
      `写信状态：${letterWriteStatus(this.host.letterWrite())}`,
      `交接信同步：${letterDeliveryStatus(this.host.letterDelivery())}`,
      usageLine(await this.host.lastUsage()),
      `长期记忆 Aelios：${
        !aeliosConfig(this.host.cfg())
          ? "关"
          : (await this.host.memoryOff())
            ? "接着，但这个模型不在 Aelios 那个身份的主模型里，上一句没想起旧事、也没记下来"
            : "开，聊天从 Aelios 过，想起旧事和记下来都由它做"
      }`,
      `查网页：搜索 ${searchEngines(this.host.cfg()).join(" → ") || "关"}；读网页 ${this.host.webFetchStatus()}${
        this.host.siteKeys().length ? `；带钥匙的网站：${this.host.siteKeys().map((key) => key.host).join("、")}` : ""
      }`,
      `主动找你：${this.host.cfg().CHECKIN_SCHEDULE?.trim() || "关"}`,
      `心跳：${
        this.host.heartbeatOn()
          ? `开，没动静 ${Math.max(1, Math.round(this.host.idleMinutes()))} 分钟、尚不需要写信时问它要不要找你，一段沉默最多 ${this.host.heartbeatTimes()} 次；${this.host.quietHoursLine()}`
          : !this.host.heartbeatTimes()
            ? "关"
            : "不问（当前模型没有 Anthropic 缓存，或缓存 5 分钟、交接信关着）"
      }`,
      `闹钟：${this.host.alarmsOn() ? `开，它定了 ${this.host.alarmCount()} 个` : this.host.alarmCount() ? `关，留着 ${this.host.alarmCount()} 个不响` : "关"}`,
      `主动来电：${this.host.callsOn() ? (speaker(this.host.cfg()) ? `开（网页门，${this.host.quietHoursLine()}）` : "开，但还没配好声音") : "关"}`,
      `表情包：${this.host.stickersOn() ? `开，${this.host.stickerSummary()}` : "关"}`,
      await this.host.voiceLine(),
      `后台帮忙：${
        {
          off: "关",
          local: "开，交给自己的线程",
          linux: "开，交给自己的线程，要跑命令的交给 GitHub Actions"
        }[this.host.taskMode()]
      }${this.host.cloudTasksOn() ? `；24 小时内派了 ${this.host.tasksSentToday()} 单，在干的 ${this.host.tasksOpen()} 单` : ""}`,
      `别的 MCP：${
        this.host.webMcp()
          .servers.map((server) => `${server.name}（${server.state === "ready" ? `${server.tools} 个工具` : server.state === "authenticating" ? "等你授权" : "没连上"}）`)
          .join("、") || "没接"
      }`,
      await this.wecomLine()
    ].join("\n");
  }

  /** How WeCom stands, for /status and the settings page. */
  async wecomState(): Promise<WecomState> {
    const gap = wecomGap(this.host.cfg());
    const config = wecomConfig(this.host.cfg());
    const refused = (await this.host.storage.get<{ at: number; user: string }>("wecom_refused")) ?? null;
    return {
      gap,
      allowed: config?.allowed ?? [],
      relay: canSend(config) ? await this.wecomApi().abilities() : null,
      error: config ? ((await this.host.storage.get<{ at: number; reason: string }>("wecom_error")) ?? null) : null,
      // Only someone still shut out.
      refused: refused && config && !config.allowed.includes(refused.user.toLowerCase()) ? refused : null
    };
  }

  private async wecomLine(): Promise<string> {
    const state = await this.wecomState();
    if (state.gap === "off") return "企业微信：没接";
    if (state.gap) return `企业微信：还差 ${state.gap}`;
    const who = state.allowed.length ? `放行 ${state.allowed.join("、")}` : "谁都不回（WECOM_ALLOWED 空着）";
    const relay = !state.relay
      ? "转发机连不上"
      : state.relay.amr
        ? "转发机能转语音"
        : "转发机没装转码，语音回复改发文字";
    const error = state.error ? `；${stamp(new Date(state.error.at), this.host.timeZone())} 出错：${state.error.reason}` : "";
    const refused = state.refused ? `；${stamp(new Date(state.refused.at), this.host.timeZone())} 挡下了 ${state.refused.user}` : "";
    return `企业微信：${who}；${relay}${error}${refused}`;
  }

  /** Slash commands from the web page's buttons: the same answers Telegram gets. */
  async webCommand(name: string): Promise<{ text: string } | { error: string }> {
    if (name === "new") {
      const result = await this.host.openNewWindow();
      if (result.status === "busy") return { error: result.error };
      if (result.status === "cancelled") return { error: "开新窗口的请求已失效，请再试一次。" };
      return { text: result.status === "empty" ? EMPTY_WINDOW : "已开新窗口，前面的上下文已清空。" };
    }
    if (!["status", "letter", "handoff"].includes(name)) return { error: "没有这个命令" };
    return { text: await this.command(name) };
  }

  /** Who may talk to the resident on Telegram (TG_ALLOWED as now in effect), for the Worker's check. */
  telegramAllowed(): string {
    return this.host.cfg().TG_ALLOWED ?? "";
  }

  /** For the Worker, before it reads an update: whether a bot is set up and the update carries its webhook secret. */
  telegramGate(given: string): boolean {
    const secret = this.host.cfg().TG_WEBHOOK_SECRET?.trim();
    return Boolean(this.telegramConfig().token && secret && timingSafeEqual(given, secret));
  }

  /** The bot token in effect, for the Worker to check what the Mini App signed with it; "" when there is none. */
  telegramToken(): string {
    return this.telegramConfig().token;
  }

  /** A slash command from Telegram, answered there without a model turn. */
  async telegramCommand(name: string, chatId: string, messageId?: string): Promise<void> {
    const reply = await this.command(name, { key: `tg:${chatId}`, messageId });
    if (reply) await sendBubbles(this.telegramConfig(), chatId, reply, { bubbles: false });
  }

  /** /tg/setup, for a webhook secret set in Cloudflare: the secret given must be that one. */
  async telegramSetup(given: string, origin: string): Promise<{ status: number; text: string; json: boolean }> {
    if (!this.telegramConfig().token) return { status: 400, text: "no bot token yet: fill it in on the settings page (聊天渠道 → Telegram), which connects it", json: false };
    const secret = this.host.cfg().TG_WEBHOOK_SECRET?.trim();
    if (!secret) return { status: 400, text: "no TG_WEBHOOK_SECRET: connect from the settings page (聊天渠道 → Telegram) instead, which makes one", json: false };
    if (!timingSafeEqual(given, secret)) return { status: 401, text: "unauthorized", json: false };
    // The address an MCP sign-in started from the chat comes back to.
    await this.host.noteOrigin(origin);
    return { status: 200, text: JSON.stringify((await this.connectTelegram(origin)).result), json: true };
  }

  /** The settings page's 「重新接一次」: the bot pointed at this address again. */
  async webTelegramConnect(): Promise<{ telegram: TelegramState } | { error: string }> {
    if (!this.telegramConfig().token) return { error: "还没填 bot token" };
    const origin = await this.host.storage.get<string>("origin");
    if (!origin) return { error: "不知道住户的网址：从住户自己的网址打开设置页再试" };
    const done = await this.connectTelegram(origin);
    if (done.error) return { error: done.error };
    return { telegram: await this.telegramState() };
  }

  /**
   * A new bot token from the settings page: the old bot stops sending here, the new one is pointed here, and the
   * resident starts again, since Telegram's side of it is built once, at start.
   */
  async telegramTokenChanged(before: string): Promise<void> {
    const after = this.telegramConfig().token;
    if (before === after) return;
    if (before) await deleteWebhook({ ...this.telegramConfig(), token: before });
    this.host.removeSetting("tg:bot");
    const origin = await this.host.storage.get<string>("origin");
    if (after && origin) await this.connectTelegram(origin);
    this.restartSoon("the Telegram bot token changed");
  }

  /**
   * Points the bot at this resident: the token checked with getMe, a webhook secret made when there is none, then
   * the webhook, the commands and (over https) the menu button that opens the web page as a Mini App.
   */
  private async connectTelegram(origin: string): Promise<{ result: Record<string, unknown>; error?: string }> {
    const config = this.telegramConfig();
    const me = await getMe(config);
    if ("error" in me) return { result: { getMe: { ok: false, description: me.error } }, error: `Telegram 不认这个 token：${me.error}` };
    this.host.saveSetting("tg:bot", JSON.stringify({ username: me.username }));
    let secret = this.host.cfg().TG_WEBHOOK_SECRET?.trim();
    const made = !secret;
    if (!secret) {
      // Made here and kept with the settings, never shown: only Telegram and the Worker's check need it.
      secret = Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) => byte.toString(16).padStart(2, "0")).join("");
      this.host.saveWebhookSecret(secret);
    }
    // Telegram only opens Mini Apps from https; over http (local tests) the menu button is left alone.
    const https = origin.startsWith("https:");
    try {
      const result = await setWebhook(config, `${origin}${TELEGRAM_WEBHOOK_PATH}`, secret, https ? { miniAppUrl: residentPage(origin) } : {});
      if (!https) result.setChatMenuButton = { skipped: "the Mini App needs https; open the settings page on the https address" };
      if (menuSet(result)) this.host.saveSetting("tg:menu", menuMark(config.token, residentPage(origin)));
      const hook = result.setWebhook as { ok?: boolean; description?: string } | undefined;
      return hook?.ok ? { result } : { result, error: `Telegram 没接受这个地址：${hook?.description ?? "setWebhook 失败"}` };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { result: { setWebhook: { ok: false, description: reason } }, error: `连不上 Telegram：${reason}` };
    } finally {
      // Only once Telegram has been told everything: starting again cuts off what is still being asked of it,
      // the menu button last of all.
      if (made) this.restartSoon("a Telegram webhook secret was made");
    }
  }

  /**
   * The commands and the menu button that opens the web page, for a bot connected here before there was one, or
   * cut off while being connected: set when the resident starts, once for each bot and address, and only while the
   * bot's updates come here (a bot moved to another resident keeps that one's button).
   */
  async repairMenuButton(): Promise<void> {
    const config = this.telegramConfig();
    const origin = await this.host.storage.get<string>("origin");
    if (!config.token || !origin?.startsWith("https:")) return;
    const page = residentPage(origin);
    if (this.host.setting("tg:menu") === menuMark(config.token, page)) return;
    const hook = await webhookInfo(config);
    if ("error" in hook || hook.url !== `${origin}${TELEGRAM_WEBHOOK_PATH}`) return;
    const menu = await setMenu(config, page);
    if (menuSet(menu)) this.host.saveSetting("tg:menu", menuMark(config.token, page));
    else console.error("tg: menu and commands not set", { commands: menu.setMyCommands.description, description: menu.setChatMenuButton?.description });
  }

  /** The bot the token belongs to, as Telegram last said. */
  private telegramBot(): { username: string } | null {
    try {
      const value = this.host.setting("tg:bot");
      return value === undefined ? null : JSON.parse(value) as { username: string };
    } catch {
      return null;
    }
  }

  /** Telegram on the settings page: whether a token is set and where, the bot, and whether its updates come here. */
  async telegramState(): Promise<TelegramState> {
    const config = this.telegramConfig();
    const from = this.host.hasSavedBotToken() ? "page" : config.token ? "cloudflare" : null;
    if (!from) return { from, bot: null, here: false, error: null, lastError: null };
    const [me, hook, origin] = await Promise.all([getMe(config), webhookInfo(config), this.host.storage.get<string>("origin")]);
    if ("error" in me) return { from, bot: null, here: false, error: `Telegram 不认这个 token：${me.error}`, lastError: null };
    if (this.telegramBot()?.username !== me.username) this.host.saveSetting("tg:bot", JSON.stringify({ username: me.username }));
    if ("error" in hook) return { from, bot: me.username, here: false, error: hook.error, lastError: null };
    const here = origin ? hook.url === `${origin}${TELEGRAM_WEBHOOK_PATH}` : Boolean(hook.url);
    // An error from the last day is worth showing; an old one Telegram still remembers is not.
    const lastError = hook.lastError && hook.lastErrorAt && Date.now() - hook.lastErrorAt < 86_400_000 ? { at: hook.lastErrorAt, reason: hook.lastError } : null;
    return { from, bot: me.username, here, error: null, lastError };
  }

  /**
   * Starts the resident again in a moment, after this request has answered: what was built at start (Telegram's
   * messenger) is built again from the settings now in effect. A reply being written then is picked up again.
   */
  private restartSoon(reason: string): void {
    if (this.#restarting) return;
    this.#restarting = true;
    this.host.resident.ctx.waitUntil(
      (async () => {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        console.log("resident: starting again", { reason });
        // The runtime logs this as an uncaught error; the next request starts the resident afresh.
        this.host.restart(`starting again: ${reason}`);
      })()
    );
  }

  #restarting = false;

  telegramConfig(): TelegramConfig {
    return { token: this.host.cfg().TG_BOT_TOKEN?.trim() ?? "", apiBase: this.host.apiBase };
  }
}
