import type { StepContext, Think, ThinkModel } from "@cloudflare/think";
import { generateText, type LanguageModel, type ToolSet, type UIMessage } from "ai";
import { aeliosConfig, automaticRecall, ingest, type AeliosConfig, type RecallContext } from "../aelios";
import { localOf } from "../alarms";
import { plugOfModel } from "../box-protocol";
import { BOX_OFFLINE_NOTICE, boxOnline, boxTurn, toolsOffNotice } from "../box-use";
import type { CacheControl } from "../cache-window";
import { claudeCodeModel, isClaudeCode, type Segment } from "../claude-code";
import { fakeModel } from "../fake-model";
import { agyModel, codexModel, isAgy, isCodex, isKiro, kiroModel } from "../kiro-box";
import { hearsSound } from "../hears";
import { pictureReader, seesPictures, videoDescriber } from "../media-describe";
import type { MediaStore } from "../media-store";
import { noModel } from "../no-model";
import { capturePicture, pictureTools } from "../picture-summary";
import type { Sql } from "../sticker-store";
import { geminiGuardsOf } from "../gemini-guards";
import { GPT_RUN_STALL_MS, gptRunFor, gptRunOf, isGptChat, isRelayed, relayKnown, thinksUnseen, type GptTakes } from "../gpt-run";
import { effortOf, type Effort } from "../thinking";
import { USAGE_KEEP_DAYS, UsageStore, creditsEntry, entryOf, usageSpans, type StepLike, type UsageLabel, type UsageRow, type UsageTotals } from "../usage";
import { MEMORY_HEADER, aeliosModel, onMessages, type Thinking } from "../via-aelios";
import { SMALL_MODEL_TIMEOUT_MS, SMALL_OUTPUT_TOKENS, WORK_MODEL_TIMEOUT_MS, translateText } from "../voice-translate";
import { DEFAULT_COMPRESS_MODEL, type Compressor } from "../web/compress";
import { readerFor, webFetchVia, type Reader } from "../web/fetch";
import type { Searched } from "../web/learn";
import { withXhsShare } from "../web/share-context";
import type { ConfigService } from "./config-service";
import type { LastUsage } from "./types";
import { QUOTE_MARK, STAMP_PREFIX, withoutFiles } from "./web-history-service";

/** How long a picked model may take to say its one word: a slow relay or a box just waking up needs more than half a minute. */
const TRIAL_TIMEOUT_MS = 90_000;

type ModelHost = {
  env: Env;
  sql: Sql;
  storage: Pick<DurableObjectStorage, "get" | "put" | "delete" | "transactionSync">;
  cfg(): Env;
  timeZone(): string;
  sessionId(): string;
  windowMarkSalt?: () => string;
  residentId(): string;
  currentModel(): string;
  defaultModel(): string;
  isVoiceDesignTurn(): boolean;
  redoId(): string | null;
  requestId(): string | undefined;
  isStopped?(requestId: string): boolean;
  cacheOptions(): { anthropic: { cacheControl: CacheControl } };
  resolveModel(model: ThinkModel): LanguageModel;
  getGateway(model: string): ReturnType<Think<Env>["getGateway"]>;
  siteKeys(): ReturnType<ConfigService["siteKeys"]>;
  pageCache(): ReturnType<ConfigService["pageCache"]>;
  media(): MediaStore;
  addNotice(text: string): void;
  /** A picture the model made in this turn, for the reply (media-lifecycle-service.ts). */
  handPicture?(file: { name: string; bytes: Uint8Array }): void;
  noteSearch?(found: Searched): void;
  waitUntil(work: Promise<unknown>): void;
};

/** Model selection, auxiliary readers, memory adapters and the resulting usage. */
export class ModelService {
  #usageStore: UsageStore | null = null;
  #usageLabels = new Map<string, UsageLabel>();

  constructor(private readonly host: ModelHost) {}

  labelTurn(requestId: string, label: UsageLabel): void {
    if (this.#usageLabels.size > 20) this.#usageLabels.clear();
    this.#usageLabels.set(requestId, label);
  }

  clearTurn(requestId: string): void { this.#usageLabels.delete(requestId); }

  webFetchStatus(): string {
    return this.webFetchOn() ? webFetchVia(readerFor(this.host.cfg(), this.compressor())) : "关";
  }

  /**
   * The model the conversation runs on: a box (claude-code/…, kiro/…, agy/…, codex/…), or Aelios, which recalls and records
   * (via-aelios.ts). With neither set up it fails with NO_MODEL.
   * `thinking: false` for work outside the conversation, which keeps the model's own way of thinking; `effort` sets
   * how hard it thinks instead, for one-shot work such as a translation (voice-translate.ts). `beside` for a call that
   * goes on from the conversation and is kept nowhere (besideModel).
   */
  chatModel(id: string, { auxiliary = false, thinking: asked = true, call = false, beside = false, effort }: { auxiliary?: boolean; thinking?: boolean; call?: boolean; beside?: boolean; effort?: Effort } = {}): ThinkModel {
    if (id === "fake" && this.host.env.FAKE_MODEL === "true") {
      return fakeModel(this.host.env.TG_API_BASE?.trim() || this.host.env.AELIOS_URL?.trim() || undefined);
    }
    const thinking: Thinking | undefined = effort ? { effort } : asked ? { effort: () => this.thinkingEffort(call) } : undefined;
    // Claude on her own subscription goes to the Claude box, with or without Aelios (claude-code.ts).
    if (isClaudeCode(id)) return this.claudeCode(id, { auxiliary, beside, thinking });
    if (isKiro(id)) return this.kiro(id, auxiliary);
    if (isAgy(id)) return this.agy(id, { auxiliary, thinking });
    if (isCodex(id)) return this.codex(id, auxiliary);
    const memory = aeliosConfig(this.host.cfg());
    if (!memory) return noModel();
    // What Aelios did about memory on her turn, kept so the web page and /status can say when it is off.
    const report = (status: string) => {
      this.host.waitUntil(this.host.storage.put("aelios_memory", { status, model: id, at: Date.now() }));
    };
    // Think uses an empty ID for its primary session. The Durable Object owns that transcript.
    const outside = auxiliary || beside || this.host.isVoiceDesignTurn();
    return aeliosModel(memory, id, {
      auxiliary: outside,
      // ChatGPT's image_generation tool, on the plan (chatgpt/…) only, when the owner turned it on.
      ...(outside ? {} : { images: { on: () => this.host.cfg().IMAGE_GENERATION?.trim().toLowerCase() === "on", picture: (file) => this.host.handPicture?.(file) } }),
      report,
      thinking,
      redo: () => this.host.redoId(),
      session: () => this.host.sessionId(),
      guards: () => geminiGuardsOf(this.host.cfg()),
      // Pro mode and flex are for the conversation. A model being tried has 90 seconds to answer, and on a call every
      // second before the first word is heard.
      ...(asked && !outside && !call ? { gpt: gptRunOf(this.host.cfg()), relays: this.host.storage } : {})
    });
  }

  /**
   * The conversation's model for one call beside it (turn-lifecycle-service.ts): set up as for a turn, thinking
   * included, so the request matches what the cache holds, but nothing is recalled, recorded or kept of it. Null for
   * a box with a live session per conversation (Kiro, agy, Codex): one more message there would be in the chat.
   */
  besideModel(): LanguageModel | null {
    const id = this.host.currentModel();
    const plug = plugOfModel(id);
    return plug && plug !== "claude" ? null : this.host.resolveModel(this.chatModel(id, { beside: true }));
  }

  /** Whether the conversation runs on a GPT, for what its instructions hold (gpt-aside.ts). */
  chatIsGpt(): boolean { return isGptChat(this.host.currentModel()); }

  /** Whether her turns' model goes through Aelios' gateway (chatModel), rather than to a box or the test's model. */
  throughAelios(): boolean {
    const id = this.host.currentModel();
    const own = (id === "fake" && this.host.env.FAKE_MODEL === "true") || isClaudeCode(id) || isKiro(id) || isAgy(id) || isCodex(id);
    return !own && Boolean(aeliosConfig(this.host.cfg()));
  }

  /**
   * `claude-code/<model>`: the turn goes to the Claude box, signed in with her setup token. The conversation keeps
   * what the box wrote for it (res_claude_code), and with Aelios connected the resident recalls and records her
   * turns itself, since they do not pass through Aelios. Work outside the conversation is one call, nothing kept; a
   * call beside it is sent what the box wrote for the conversation, which is what the cache was made from.
   */
  private claudeCode(id: string, { auxiliary, beside, thinking }: { auxiliary: boolean; beside: boolean; thinking?: Thinking }): ThinkModel {
    const memory = auxiliary || beside || this.host.isVoiceDesignTurn() ? null : aeliosConfig(this.host.cfg());
    return claudeCodeModel(
      id,
      {
        send: (body) => boxTurn(this.host.env, this.host.residentId(), "claude", body),
        ...(auxiliary ? {} : { searched: (found) => { if (!beside) this.host.noteSearch?.(found); }, segments: { load: () => this.claudeCodeHeld(), save: (segments) => { if (!beside) this.holdClaudeCode(segments); } } }),
        ...(memory ? this.memoryHooks(memory, id) : {})
      },
      thinking
    );
  }

  /** Recall before a turn and record after it, for models that do not pass through Aelios themselves. */
  private memoryHooks(memory: AeliosConfig, id: string) {
    // The recall of the turn under way, confirmed by that turn's record (a turn that fails records nothing).
    let recalled: { said: string; id: string } | null = null;
    return {
      recall: async (said: string, history: RecallContext) => {
        const { patch, recallId } = await this.recallFor(memory, said, history);
        recalled = recallId ? { said, id: recallId } : null;
        return patch;
      },
      record: (said: string, reply: string) => {
        const recallId = recalled?.said === said ? recalled.id : undefined;
        recalled = null;
        this.host.waitUntil(
          ingest(memory, [{ role: "user", content: said }, { role: "assistant", content: reply }], "aelios-resident", recallId).then((kept) =>
            this.host.storage.put("aelios_memory", { status: kept ? "on" : "off", model: id, at: Date.now() })
          )
        );
      }
    };
  }

  /** `kiro/<model>`: the turn goes to the Kiro box, signed in with the owner's Kiro API key (kiro-box.ts). */
  private kiro(id: string, auxiliary: boolean): ThinkModel {
    const memory = auxiliary || this.host.isVoiceDesignTurn() ? null : aeliosConfig(this.host.cfg());
    return kiroModel(id, {
      // The box keeps one helper per resident. A new window invalidates the helper's transcript marks.
      ...(auxiliary ? {} : { conversation: this.host.residentId(), markSalt: this.host.windowMarkSalt?.() }),
      send: (body) => boxTurn(this.host.env, this.host.residentId(), "kiro", body),
      credits: (credits) => this.recordCredits(credits, id),
      ...(auxiliary ? {} : { toolsOff: (why: string | null) => this.host.waitUntil(this.noteToolsOff(why)) }),
      ...(auxiliary ? {} : { picture: (file) => this.host.handPicture?.(file), searched: (found) => this.host.noteSearch?.(found) }),
      ...(memory ? this.memoryHooks(memory, id) : {})
    });
  }

  /** Said in the chat once, until the tools are back: every reply without them ends the same way. */
  private async noteToolsOff(why: string | null): Promise<void> {
    const said = await this.host.storage.get<string>("tools_off");
    if (why === (said ?? null)) return;
    if (why === null) return void (await this.host.storage.delete("tools_off"));
    await this.host.storage.put("tools_off", why);
    this.host.addNotice(toolsOffNotice(why));
  }

  /** Antigravity runs its native agent on the box and reads attached files in its workspace. */
  private agy(id: string, { auxiliary, thinking }: { auxiliary: boolean; thinking?: Thinking }): ThinkModel {
    const memory = auxiliary || this.host.isVoiceDesignTurn() ? null : aeliosConfig(this.host.cfg());
    return agyModel(id, {
      ...(auxiliary ? {} : { conversation: this.host.residentId(), markSalt: this.host.windowMarkSalt?.() }),
      thinking,
      send: (body) => boxTurn(this.host.env, this.host.residentId(), "agy", body),
      // A picture the agent made on the box (generate_image, a file it wrote) comes back for the reply.
      ...(auxiliary ? {} : { picture: (file) => this.host.handPicture?.(file), searched: (found) => this.host.noteSearch?.(found) }),
      file: (key) => {
        const media = this.host.media();
        return media.kindOf(key) === "file" ? media.get(key) : null;
      },
      ...(memory ? this.memoryHooks(memory, id) : {})
    });
  }

  /** `codex/<model>`: the turn goes to the Codex box, signed in with the owner's ChatGPT plan (kiro-box.ts). */
  private codex(id: string, auxiliary: boolean): ThinkModel {
    const memory = auxiliary || this.host.isVoiceDesignTurn() ? null : aeliosConfig(this.host.cfg());
    return codexModel(id, {
      ...(auxiliary ? {} : { conversation: this.host.residentId(), markSalt: this.host.windowMarkSalt?.() }),
      send: (body) => boxTurn(this.host.env, this.host.residentId(), "codex", body),
      ...(auxiliary ? {} : { picture: (file) => this.host.handPicture?.(file), searched: (found) => this.host.noteSearch?.(found) }),
      file: (key) => {
        const media = this.host.media();
        return media.kindOf(key) === "file" ? media.get(key) : null;
      },
      ...(memory ? this.memoryHooks(memory, id) : {})
    });
  }

  /** What the Claude box holds of the conversation, message by message (claude-code.ts). */
  private ensureClaudeSegments(): void {
    this.host.sql`CREATE TABLE IF NOT EXISTS res_claude_code (pos INTEGER PRIMARY KEY, fp TEXT NOT NULL, entries TEXT)`;
  }

  clearClaudeCodeSegments(): void {
    this.ensureClaudeSegments();
    this.host.sql`DELETE FROM res_claude_code`;
  }

  private claudeCodeHeld(): Segment[] {
    this.ensureClaudeSegments();
    return this.host.sql<{ fp: string; entries: string | null }>`SELECT fp, entries FROM res_claude_code ORDER BY pos`.map((row) => ({
      fp: row.fp,
      entries: row.entries ? (JSON.parse(row.entries) as unknown[]) : null
    }));
  }

  /** Keeps what the box holds after a turn, rewriting only from the first message that changed. */
  private holdClaudeCode(segments: Segment[]): void {
    this.ensureClaudeSegments();
    const old = this.host.sql<{ fp: string; empty: number }>`SELECT fp, entries IS NULL AS empty FROM res_claude_code ORDER BY pos`;
    let from = 0;
    while (from < segments.length && from < old.length && old[from].fp === segments[from].fp && Boolean(old[from].empty) === !segments[from].entries) from += 1;
    this.host.storage.transactionSync(() => {
      this.host.sql`DELETE FROM res_claude_code WHERE pos >= ${from}`;
      for (let pos = from; pos < segments.length; pos += 1) {
        const { fp, entries } = segments[pos];
        this.host.sql`INSERT INTO res_claude_code (pos, fp, entries) VALUES (${pos}, ${fp}, ${entries ? JSON.stringify(entries) : null})`;
      }
    });
  }

  /** What Aelios brings up for her words, as a note after them, and the recall_id to confirm it with; an empty patch
   * when nothing, or Aelios cannot be asked. */
  private async recallFor(memory: AeliosConfig, said: string, history: RecallContext): Promise<{ patch: string; recallId?: string }> {
    // Her words without the time stamp every message of hers starts with.
    const query = said.replace(STAMP_PREFIX, "");
    if (!query.trim()) return { patch: "" };
    try {
      return await automaticRecall(memory, query, history, AbortSignal.timeout(5_000));
    } catch (error) {
      console.error("box: recall failed", { error: String(error) });
      return { patch: "" };
    }
  }

  /** Whether Aelios kept no memory on her latest turn with the model now in use. */
  async memoryOff(): Promise<boolean> {
    if (!aeliosConfig(this.host.cfg())) return false;
    const last = await this.host.storage.get<{ status: string; model: string }>("aelios_memory");
    return last?.status === "off" && last.model === (this.host.currentModel());
  }

  /**
   * The model web_fetch shrinks long pages with: WEB_FETCH_MODEL, any id the model picker takes. A Workers AI id
   * runs on Cloudflare here; any other goes through Aelios when it is connected (marked auxiliary, so nothing is
   * recorded). Null when it is "off" or cannot be used.
   */
  compressor(kind: "compress" | "learn" | "file" | "translation" = "compress"): Compressor | null {
    const name = this.host.cfg().WEB_FETCH_MODEL?.trim() || DEFAULT_COMPRESS_MODEL;
    const onWorkersAi = name.startsWith("@cf/");
    if (name.toLowerCase() === "off" || (onWorkersAi ? !this.host.env.AI : !aeliosConfig(this.host.cfg()))) return null;
    try {
      return {
        name,
        model: this.host.resolveModel(onWorkersAi ? name : this.chatModel(name, { auxiliary: true, thinking: false })),
        onStep: (step) => this.recordUsage(step, { kind, via: "" })
      };
    } catch (error) {
      console.error("web_fetch: WEB_FETCH_MODEL cannot be used", { name, error: String(error) });
      return null;
    }
  }

  attachmentPictureReader() { return pictureReader(this.compressor("file")); }

  webFetchOn(): boolean {
    return this.host.cfg().WEB_FETCH?.trim().toLowerCase() !== "off";
  }

  /**
   * read_attached_picture (picture-summary.ts). In the chat, Claude on the Messages API sees the picture itself in the
   * tool's result; another chat model that sees pictures gets it in a message right after (beforeStep); a task's
   * thread and any other model get the web reader's description of it.
   */
  pictureTools(inChat: boolean): ToolSet {
    const model = this.host.currentModel();
    const box = Boolean(plugOfModel(model));
    const sees = inChat && (model === "fake" || (onMessages(model) && !box));
    const follows = inChat && !sees && !box && seesPictures(model);
    return pictureTools(() => this.host.media(), { sees: () => sees, follows: () => follows, reader: () => pictureReader(this.compressor()) });
  }

  webReader(): Reader {
    const keys = this.host.siteKeys();
    const ai = this.host.env.AI;
    const compressor = this.compressor();
    const name = compressor?.name;
    // A box model's web reader uses the box, which has no video input route.
    const memory = name && !plugOfModel(name) ? aeliosConfig(this.host.cfg()) : null;
    const pictures = pictureReader(compressor);
    return readerFor(this.host.cfg(), compressor, this.host.pageCache(), keys, {
      picture: (picture, signal) => capturePicture(this.host.media(), pictures, picture, signal),
      pictureModel: pictures?.model,
      video: videoDescriber(compressor, { memory, ai, gateway: (model) => this.host.getGateway(model) })
    });
  }

  /** Her message with what a shared Xhs link holds added after it. Her pictures go as they are (picture-summary.ts). */
  async prepareIncoming(message: UIMessage, signal = AbortSignal.timeout(90_000)): Promise<UIMessage> {
    if (!this.webFetchOn() || this.host.cfg().XHS_READ?.trim().toLowerCase() !== "on") return message;
    const said = withoutFiles(message).replace(STAMP_PREFIX, "").replace(QUOTE_MARK, "");
    return withXhsShare(message, said, () => this.webReader(), signal);
  }

  /**
   * What a turn runs with besides the picked model. One whose box is not connected runs on the default model, and the
   * chat says so; a call has its own thinking. A GPT is silent while it thinks (chat-reasoning.ts): in pro mode, on flex,
   * at the two highest efforts and on the Codex box it gets longer before it counts as stuck.
   */
  async turnModel(call = false): Promise<{ gpt: boolean; hears?: boolean; model?: ThinkModel; chatStreamStallTimeoutMs?: number }> {
    const id = this.host.currentModel();
    if ((await boxOnline(this.host.env, this.host.residentId(), id)) === false) {
      this.host.addNotice(BOX_OFFLINE_NOTICE(id));
      const fallback = this.host.defaultModel();
      return { gpt: isGptChat(fallback), hears: hearsSound(fallback), model: this.chatModel(fallback, { call }) };
    }
    const run = gptRunFor(id, gptRunOf(this.host.cfg()));
    const slow = (run.pro || run.flex) && !(await this.relayRefused(id));
    const gpt = isGptChat(id);
    const hears = hearsSound(id);
    if (call) return slow || this.thinkingEffort(true) !== this.thinkingEffort(false) ? { gpt, hears, model: this.chatModel(id, { call }) } : { gpt, hears };
    const silent = slow || (thinksUnseen(id) && (isCodex(id) || /^(?:xhigh|max)$/.test(this.thinkingEffort(false) ?? "")));
    return silent ? { gpt, hears, chatStreamStallTimeoutMs: Math.max(GPT_RUN_STALL_MS, Number(this.host.cfg().CHAT_STALL_SECONDS) * 1000 || 0) } : { gpt, hears };
  }

  /** Whether a relay's GPT was asked for pro mode or flex and does not have the API for it. */
  private async relayRefused(id: string): Promise<boolean> {
    return isRelayed(id) && (await relayKnown(id, this.host.storage)) === false;
  }

  /** For the settings page. */
  async gptTakes(): Promise<GptTakes> {
    const model = this.host.currentModel();
    return { model, aside: isGptChat(model), ...gptRunFor(model, { pro: true, flex: true }), refused: await this.relayRefused(model) };
  }

  private thinkingEffort(call: boolean) {
    const cfg = this.host.cfg();
    const choice = call ? cfg.CALL_THINKING_EFFORT?.trim().toLowerCase() : undefined;
    return effortOf(choice && choice !== "same" ? choice : cfg.THINKING_EFFORT);
  }

  /**
   * Token use of each model step: the latest one for /status and the web page, and a row in the usage timeline.
   */
  async onStepFinish(step: StepContext): Promise<void> {
    const requestId = this.host.requestId();
    if (requestId && this.host.isStopped?.(requestId)) return;
    this.recordUsage(step, (requestId && this.#usageLabels.get(requestId)) || { kind: "chat", via: "" });
    const usage = step.usage;
    if (!usage?.inputTokens) return;
    await this.host.storage.put<LastUsage>("last_usage", {
      at: Date.now(),
      input: usage.inputTokens,
      cacheRead: usage.inputTokenDetails?.cacheReadTokens ?? 0,
      cacheWrite: usage.inputTokenDetails?.cacheWriteTokens ?? 0,
      output: usage.outputTokens ?? 0
    });
  }

  private usageStore(): UsageStore {
    this.#usageStore ??= new UsageStore(this.host.sql);
    return this.#usageStore;
  }

  /** A row in the usage timeline for one call to a model. Never fails the call it records. */
  recordUsage(step: StepLike, label: UsageLabel): void {
    try {
      const entry = entryOf(step, label, Date.now(), this.host.cfg().CACHE_TTL?.trim() === "5m" ? "5m" : "1h");
      if (entry) this.usageStore().add(entry);
    } catch (error) {
      console.error("usage: call not recorded", { error: String(error) });
    }
  }

  /** A row in the usage timeline for a Kiro call: its credits, labeled as the token rows of the same turn are. */
  private recordCredits(credits: number, model: string): void {
    try {
      const requestId = this.host.requestId();
      if (requestId && this.host.isStopped?.(requestId)) return;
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
    const spans = usageSpans(now, localOf(now, this.host.timeZone()));
    const totals = before === null ? { today: store.totals(spans.today), week: store.totals(spans.week), month: store.totals(spans.month) } : null;
    return { totals, ...store.rows(before), keepDays: USAGE_KEEP_DAYS };
  }

  async lastUsage(): Promise<LastUsage | null> {
    return (await this.host.storage.get<LastUsage>("last_usage")) ?? null;
  }

  /**
   * The voice page's translation button: one call outside the conversation, on the small model web_fetch uses
   * (compressor(): Workers AI's GLM-4.7-Flash by default, thinking off), fast and free. When that cannot be used
   * (no Workers AI binding, WEB_FETCH_MODEL off) or fails (its free allowance used up, an outage), it goes to the
   * resident's work model (voice-translate.ts).
   */
  async translate(text: string, workModel: () => LanguageModel): Promise<string> {
    const small = this.compressor("translation");
    if (small) {
      try {
        return await translateText(small.model, text, { name: small.name, onStep: small.onStep, timeoutMs: SMALL_MODEL_TIMEOUT_MS, maxOutputTokens: SMALL_OUTPUT_TOKENS });
      } catch (error) {
        // Its free allowance used up for the day, an outage, a timeout: the work model still answers.
        console.error("voice: small model could not translate, trying the work model", { name: small.name, error: String(error).slice(0, 200) });
      }
    }
    const onStep = (step: StepLike) => this.recordUsage(step, { kind: "translation", via: "" });
    return translateText(workModel(), text, { onStep, timeoutMs: WORK_MODEL_TIMEOUT_MS });
  }

  async tryModel(model: string): Promise<boolean> {
    const patience = AbortSignal.timeout(TRIAL_TIMEOUT_MS);
    const result = await generateText({
      model: this.host.resolveModel(this.chatModel(model, { auxiliary: true })),
      // Shaped like a real turn (a system prompt and the cache marker), so a model that would fail in the chat fails here.
      system: "You are a test assistant.",
      prompt: "Reply with one word: ok",
      maxOutputTokens: 64,
      providerOptions: this.host.cacheOptions(),
      abortSignal: patience,
      onStepEnd: (step) => this.recordUsage(step, { kind: "trial", via: "" })
    }).catch((error) => {
      throw patience.aborted ? new Error(`${TRIAL_TIMEOUT_MS / 1000} 秒内未响应，请稍后再试`) : error;
    });
    return result.response.headers?.[MEMORY_HEADER] !== "off";
  }
}
