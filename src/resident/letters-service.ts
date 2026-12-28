import type { SessionMessage, ThinkSession } from "@cloudflare/think";
import type { UIMessage } from "ai";
import { aeliosConfig, type AeliosConfig } from "../aelios";
import { EffectiveHistoryError, type installEffectiveHistory } from "../effective-history";
import { foldIntoLetter, letterTokenThreshold, olderRange, reachesLetterThreshold } from "../fold";
import { kimiCaches } from "../kimi-cache";
import { readAuxiliaryAnswer, removeAuxiliaryTurn } from "../letter-auxiliary";
import { deliverLetter } from "../letter-delivery";
import { resumeLetterCompaction } from "../letter-recovery";
import { LetterStateStore, type WriteState } from "../letter-state";
import { proactiveCallPromptHint } from "../proactive-call";
import { HEARTBEATS, MAX_HEARTBEATS, LETTER_PREFIX, SKIP, heartbeatPrompt, letterPrompt, stamp } from "../prompts";
import { inQuietHours, quietHoursInWords, quietHoursOf } from "../quiet-hours";
import { PATH_CEILING, SESSIONS_CEILING, walkedBranchMeta } from "../path-cache";
import type { Sql } from "../sticker-store";
import { UsageStore } from "../usage";
import { onMessages } from "../via-aelios";
import type { LetterOutcome } from "./types";

type LetterJob = {
  promptId: string;
  reason: "idle" | "handoff";
  fromMessageId: string;
  toMessageId: string;
  summary: string | null;
  createdAt: number;
};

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

/** Minutes of quiet after which the letter is written, while the conversation is still in the cache. 0 = never. */
export function idleMinutes(env: Env): number {
  const ttl = env.CACHE_TTL?.trim() === "5m" ? 5 : 60;
  const setting = env.LETTER_IDLE_MINUTES?.trim().toLowerCase();
  if (setting === "off") return 0;
  const minutes = Number(setting);
  // Later than the cache lasts, the letter would read the whole conversation at full price: keep it inside.
  if (setting && Number.isFinite(minutes) && minutes >= 0) return Math.min(minutes, ttl - 1);
  return ttl === 5 ? 4 : 55;
}

type LetterSchedule =
  | [delay: number, callback: "idleLetter"]
  | [delay: number, callback: "heartbeatAgain", payload: { n: number }]
  | [delay: number, callback: "resumeLetter", payload: { promptId?: string; after?: number }, options: { idempotent: true }]
  | [when: Date, callback: "deliverLetters", payload: { at: number }, options: { idempotent: true }];

type LettersHost = {
  sql: Sql;
  storage: Pick<DurableObjectStorage, "get" | "put" | "delete" | "transactionSync">;
  cfg(): Env;
  timeZone(): string;
  currentModel(): string;
  cacheTtl(): "5m" | "1h";
  activeTurn(): boolean;
  hasContextWindow?: () => boolean;
  canOfferProactiveCall(now: number): boolean;
  session(): ThinkSession;
  historyControl(session?: ThinkSession): Pick<ReturnType<typeof installEffectiveHistory>, "admission" | "recovery">
    & { exact?<T>(work: () => Promise<T>): Promise<T>; longest?(): number };
  hydrationByteBudget(): number;
  markFolded(): void;
  schedule(...call: LetterSchedule): Promise<{ id: string }>;
  cancelSchedule(id: string): Promise<boolean>;
  saveMessages(messages: UIMessage[]): Promise<{ status: string }>;
  submitMessages(messages: UIMessage[], options: { idempotencyKey: string }): Promise<unknown>;
  waitUntil(work: Promise<unknown>): void;
};

/** Durable handoff letters and the quiet period that decides when to write one. */

export class LettersService {
  private letterTableReady = false;

  constructor(private readonly host: LettersHost) {}

  writing(): boolean { return this.#letterPromptId !== null; }
  busy(): boolean { return Boolean(this.#letterPromise || this.#letterPromptId || this.letterJob()); }

  beginTurn(job: LetterJob | null, asked: string): void {
    this.#letterPromptId = job && asked.startsWith(LETTER_PREFIX) ? job.promptId : null;
    this.#letterReason = job?.reason ?? "handoff";
  }

  async recoverOnStart(kind: (error: unknown) => { error: string }): Promise<void> {
    try {
      if (this.letterJob()) await this.host.schedule(1, "resumeLetter", {}, { idempotent: true });
    } catch (error) {
      console.error("startup: letter recovery scheduling failed; durable job retained for retry", kind(error));
    }
    try {
      const memory = aeliosConfig(this.host.cfg());
      if (memory) this.letterState().resumeBlocked(memory, Date.now());
    } catch (error) {
      console.error("startup: blocked letter restoration failed; durable deliveries retained for retry", kind(error));
    }
    try {
      await this.armLetterDelivery();
    } catch (error) {
      console.error("startup: letter delivery scheduling failed; durable deliveries retained for retry", kind(error));
    }
  }

  retryDelivery(memory: AeliosConfig | null): void {
    if (memory) this.letterState().resumeBlocked(memory, Date.now());
    this.host.waitUntil(this.deliverLetters());
  }

  configureSession(session: ThinkSession) {
    if (this.#configuredSessions.has(session)) return session;
    this.#configuredSessions.add(session);
    // No immediate token-triggered compaction: automatic letters need BOTH the threshold and quiet time.
    // Think still calls Session.compact(leafId) inside an admitted turn when the model's context overflows.
    // Its own walk stops after 10,000 messages and skips incomplete branches; past or at that ceiling, or when
    // the branch cannot be verified to its root, return null before SDK hydration instead of writing a letter
    // (saving a letter runs saveMessages(), which cannot re-enter an admitted Think turn).
    this.host.historyControl?.(session);
    const fold = foldIntoLetter((range) => this.letterTurn(range), () => {
      this.#short = true;
    });
    const compact = session.compact.bind(session);
    session.compact = async (leafId) => {
      const meta = walkedBranchMeta(session, leafId);
      if (meta === null) {
        console.log("letter: skipping Think overflow compaction; branch metadata unavailable");
        return null;
      }
      if (meta !== undefined && (!meta.complete || meta.length >= SESSIONS_CEILING)) {
        console.log("letter: skipping Think overflow compaction; branch is at or past 10,000 messages or incomplete", {
          length: meta.length,
          complete: meta.complete,
        });
        return null;
      }
      return compact(leafId);
    };
    return session
      .onCompaction(async (messages) => {
        if (messages.length >= SESSIONS_CEILING) {
          console.log("letter: skipping Think overflow compaction; branch is at or past 10,000 messages");
          return null;
        }
        return fold(messages);
      })
      .onCompactionError((error) => console.error("letter: compaction failed", { error: String(error) }));
  }

  letterThreshold(): number {
    return letterTokenThreshold(this.host.cfg().LETTER_TOKEN_THRESHOLD);
  }

  /** No automatic letter yet: below its threshold, or no older original chat to fold. */
  #short = false;
  /** Why the letter being written is written. Set while it is written. */
  #letterReason: "idle" | "handoff" = "handoff";
  /** The letter prompt's id while its turn runs, so onChatResponse and boot() can tell that turn apart. */
  #letterPromptId: string | null = null;
  #letterPromise: Promise<unknown> | null = null;
  #letterAttempted = false;
  #letterState: LetterStateStore | null = null;
  #letterDelivery: Promise<void> | null = null;
  #configuredSessions = new WeakSet<ThinkSession>();

  private letterState(): LetterStateStore {
    this.#letterState ??= new LetterStateStore(this.host.sql);
    return this.#letterState;
  }

  deliveryStatus() { return this.letterState().summary(); }

  /** Safe status only: neither letter contents, provider responses, URLs nor keys leave this API. */
  webLetter(): { write: WriteState | null; delivery: ReturnType<LetterStateStore["summary"]>; canRetry: boolean } {
    const latest = this.letters()[0];
    return {
      write: this.letterState().readWrite() ?? (latest ? { state: "written", at: latest.at } : null),
      delivery: this.deliveryStatus(),
      // Letters for an earlier Aelios address or namespace stay counted, but retrying cannot send them.
      canRetry: this.letterState().canRetry(aeliosConfig(this.host.cfg()))
    };
  }

  webRetryLetters(): ReturnType<LettersService["webLetter"]> {
    this.letterState().retry(Date.now(), aeliosConfig(this.host.cfg()));
    this.host.waitUntil(this.deliverLetters());
    return this.webLetter();
  }

  /** A durable wake-up also covers a process lost after an attempt was claimed but before its response. */
  private async armLetterDelivery(): Promise<void> {
    const next = this.letterState().nextAt();
    const previous = await this.host.storage.get<string>("letter_delivery_schedule");
    if (next === null) {
      if (previous) await this.host.cancelSchedule(previous).catch(() => false);
      await this.host.storage.delete("letter_delivery_schedule");
      return;
    }
    // The SDK stores schedules in whole seconds. Round UP so a callback cannot run before nextAt,
    // deduplicate against its still-running row, then disappear without delivering or rearming.
    const when = Math.ceil(Math.max(Date.now() + 1000, next) / 1000) * 1000;
    const planned = await this.host.schedule(new Date(when), "deliverLetters", { at: next }, { idempotent: true });
    await this.host.storage.put("letter_delivery_schedule", planned.id);
    if (previous && previous !== planned.id) await this.host.cancelSchedule(previous).catch(() => false);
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
    const memory = aeliosConfig(this.host.cfg());
    if (memory) store.resumeBlocked(memory, Date.now());
    try {
      // Bound each wake-up; remaining due jobs get another durable wake-up.
      for (let n = 0; n < 5; n += 1) {
        const row = store.due(Date.now());
        if (!row) break;
        const target = aeliosConfig(this.host.cfg());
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
  letterJob(): LetterJob | null {
    if (!this.letterTableReady) {
      this.host.sql`CREATE TABLE IF NOT EXISTS res_letter_job (id INTEGER PRIMARY KEY CHECK (id = 1), prompt_id TEXT NOT NULL,
        reason TEXT NOT NULL, from_message_id TEXT NOT NULL, to_message_id TEXT NOT NULL, summary TEXT, created_at INTEGER NOT NULL)`;
      this.letterTableReady = true;
    }
    const [row] = this.host.sql<{ prompt_id: string; reason: "idle" | "handoff"; from_message_id: string; to_message_id: string; summary: string | null; created_at: number }>`
      SELECT * FROM res_letter_job WHERE id = 1`;
    return row
      ? { promptId: row.prompt_id, reason: row.reason, fromMessageId: row.from_message_id, toMessageId: row.to_message_id, summary: row.summary, createdAt: row.created_at }
      : null;
  }

  private saveLetterJob(job: LetterJob): void {
    this.letterJob();
    this.host.sql`INSERT OR REPLACE INTO res_letter_job VALUES
      (1, ${job.promptId}, ${job.reason}, ${job.fromMessageId}, ${job.toMessageId}, ${job.summary}, ${job.createdAt})`;
  }

  private deleteLetterJob(promptId: string): void {
    this.letterJob();
    this.host.sql`DELETE FROM res_letter_job WHERE id = 1 AND prompt_id = ${promptId}`;
  }

  /**
   * The handoff letter, written as one more turn of the same conversation: the request is the chat's own
   * (system prompt, tools, every earlier message, exactly as the last turn sent them) plus one prompt at the
   * end, so all of it is read from the prompt cache. finishLetter then takes the prompt and the letter out of
   * the conversation again, and compaction folds the older turns into the letter.
   */
  private async letterTurn(range: { fromMessageId: string; toMessageId: string }): Promise<string> {
    // She came back just as the quiet time ran out: no letter now, her turn plans the next one.
    if (this.#letterReason === "idle" && this.host.activeTurn()) return "";
    const existing = this.letterJob();
    if (existing) {
      return existing.summary && existing.fromMessageId === range.fromMessageId && existing.toMessageId === range.toMessageId ? existing.summary : "";
    }
    this.#letterAttempted = true;
    const createdAt = Date.now();
    const prompt: UIMessage = {
      id: `letter_${crypto.randomUUID()}`,
      role: "user",
      parts: [{ type: "text", text: letterPrompt(stamp(new Date(createdAt), this.host.timeZone()), this.#letterReason === "idle") }]
    };
    this.host.storage.transactionSync(() => {
      this.saveLetterJob({ promptId: prompt.id, reason: this.#letterReason, ...range, summary: null, createdAt });
      this.letterState().write({ state: "writing", at: createdAt });
    });
    this.#letterPromptId = prompt.id;
    try {
      const status = (await this.host.saveMessages([prompt])).status;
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

  /** Also when the response hook is replayed after a restart, outside writeLetter. */
  async finishLetter(job: LetterJob, status: string): Promise<void> {
    return this.exactly(() => this.performFinishLetter(job, status));
  }

  private async performFinishLetter(job: LetterJob, status: string): Promise<void> {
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
    const summary = `[Handoff letter you wrote on ${stamp(new Date(job.createdAt), this.host.timeZone())}]\n${letter}`;
    const memory = aeliosConfig(this.host.cfg());
    this.host.storage.transactionSync(() => {
      this.letters();
      // A response hook replayed after a restart finds the letter already kept.
      const fresh = !this.host.sql`SELECT 1 FROM res_letters WHERE at = ${job.createdAt}`.length;
      if (fresh) this.host.sql`INSERT INTO res_letters (at, text) VALUES (${job.createdAt}, ${letter})`;
      this.saveLetterJob({ ...job, summary });
      this.letterState().write({ state: "recovering", at: job.createdAt });
      if (memory) this.letterState().enqueue({ id: job.promptId, at: job.createdAt, text: letter, target: memory });
    });
    if (memory) this.host.waitUntil(this.deliverLetters());
    // The prompt and the letter leave the conversation, or every later turn would carry them.
    await this.takeOut(job.promptId);
  }

  async resumeLetter(): Promise<void> {
    return this.letterExclusive(() => this.exactly(() => this.performResumeLetter()));
  }

  private async performResumeLetter(): Promise<void> {
    const job = this.letterJob();
    if (!job) return;
    if (!job.summary) {
      this.letterState().write({ state: "recovering", at: job.createdAt });
      if (Date.now() - job.createdAt < 10 * 60_000) {
        // A running one-shot still participates in SDK deduplication. Use a fresh wake cursor,
        // or completion deletes our only recovery wake-up instead of scheduling another poll.
        await this.host.schedule(5, "resumeLetter", { promptId: job.promptId, after: Date.now() }, { idempotent: true });
      } else {
        await this.takeOut(job.promptId);
        this.deleteLetterJob(job.promptId);
        this.failLetter("上次写信中断后未能完成；原始聊天仍保留，可重新写信。");
      }
      return;
    }
    await this.commitSavedLetter(job);
  }

  private async commitSavedLetter(job: LetterJob): Promise<boolean> {
    if (job.summary === null) return false;
    await this.takeOut(job.promptId);
    const session = this.host.session();
    // A saved letter already read its range. Reconstruct only IDs/overlays to commit it,
    // even if later user messages now exceed the full-body hydration budget.
    const view = await this.host.historyControl(session).recovery().catch((error: unknown) => {
      if (error instanceof EffectiveHistoryError && error.code === "incomplete") return null;
      throw error;
    });
    if (!view) {
      // Keep the saved letter and its queued delivery, and free the writer for later letters.
      this.failLetter(`${this.unreadable()}：交接信已保存并同步，但较早的聊天未能整理。`);
      this.deleteLetterJob(job.promptId);
      return false;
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
    this.host.markFolded();
    this.letterState().write({ state: "written", at: job.createdAt });
    this.deleteLetterJob(job.promptId);
    return true;
  }

  private async answerAfter(id: string): Promise<SessionMessage[]> {
    return readAuxiliaryAnswer(this.host.session(), id, this.host.hydrationByteBudget());
  }

  /** Remove only the auxiliary turn by branch metadata; never hydrate unrelated original chat. */
  private async takeOut(id: string): Promise<void> {
    await removeAuxiliaryTurn(this.host.session(), id);
  }

  /** Why a letter cannot read the whole branch, in words (path-cache.ts). */
  private unreadable(): string {
    const longest = this.host.historyControl?.().longest?.() ?? PATH_CEILING;
    return longest < PATH_CEILING
      ? `读取聊天分支失败，暂时最多读取最近 ${longest / 10_000} 万条`
      : `聊天分支超过 ${longest / 10_000} 万条且最近一段中没有交接信，或分支不完整`;
  }

  /** What a letter folds stays folded: its reads check the saved walk against the branch first (path-cache.ts). */
  private exactly<T>(work: () => Promise<T>): Promise<T> {
    const exact = this.host.historyControl?.().exact;
    return exact ? exact(work) : work();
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

  async writeLetter(reason: "idle" | "handoff"): Promise<LetterOutcome> {
    if (this.#letterPromise) return { status: "pending" };
    return this.letterExclusive(() => this.performWriteLetter(reason));
  }

  /** Keep no-content, failed generation, saved-but-recovering and completed letters distinct. */
  private async performWriteLetter(reason: "idle" | "handoff"): Promise<LetterOutcome> {
    const existing = this.letterJob();
    if (existing) {
      await this.exactly(() => this.performResumeLetter());
      if (this.letterJob()) return { status: "pending" };
      return existing.summary ? { status: "written" } : { status: "failed", error: this.letterState().readWrite()?.error };
    }
    this.#letterReason = reason;
    this.#letterAttempted = false;
    // Cleared before, not after: a message that arrives while the letter is written sets it again.
    await this.host.storage.put("wrote_since_letter", false);
    try {
      // The range comes from complete history, but Think hydrates model input under a byte budget.
      // Never summarize/fold messages the writer might not receive. Inspect sizes, not the payloads.
      // An idle check that finds too little to write stops at the saved walk; a letter that is written reads
      // again, checking the saved walk against the branch first.
      const short = reason === "idle" ? await this.admitted("check") : null;
      if (short) return short;
      return await this.exactly(async () => await this.admitted("write") ?? this.foldWithLetter(reason, await this.host.session().getHistory()));
    } catch {
      if (this.letterJob()?.summary) {
        this.letterState().write({ state: "recovering", at: Date.now() });
        await this.host.schedule(5, "resumeLetter", {}, { idempotent: true });
        return { status: "pending" };
      }
      // The writer's own failure says more than this, when it got that far.
      const error = (this.#letterAttempted && this.letterState().readWrite?.()?.error) || "写信未能完成，原始聊天仍保留。";
      this.failLetter(error);
      return { status: "failed", error };
    } finally {
      this.#letterReason = "handoff";
    }
  }

  /** null when the letter can go on; on "check" (an idle letter), also when there is too little to write. */
  private async admitted(step: "check" | "write"): Promise<LetterOutcome | null> {
    const admission = await this.host.historyControl().admission(64 * 1024);
    if (admission !== "fits") {
      const error = admission === "incomplete"
        ? `${this.unreadable()}，模型无法读取最早的聊天和旧交接信，本次未整理。`
        : "聊天内容超过可读取的范围（约 32 MiB），本次未整理。";
      this.failLetter(error);
      return { status: "failed", error };
    }
    if (step === "write") return null;
    if (reachesLetterThreshold(await this.host.session().getHistory(), this.letterThreshold())) return null;
    this.#short = true;
    return { status: "empty" };
  }

  /**
   * Write the letter for the turns before the kept recent chat, then fold them into it. Not Session.compact(): its
   * own walk of the branch stops after 10,000 messages, where these reads go on (path-cache.ts).
   */
  private async foldWithLetter(reason: "idle" | "handoff", history: SessionMessage[]): Promise<LetterOutcome> {
    const range = olderRange(history);
    if (!range) {
      this.#short = true;
      if (reason === "handoff") this.letterState().write({ state: "empty", at: Date.now() });
      return { status: "empty" };
    }
    // resumeLetterCompaction widens the range over earlier letters, as compact() does.
    const summary = await this.letterTurn(range);
    const job = this.letterJob();
    if (summary.trim() && job?.summary && await this.commitSavedLetter(job)) return { status: "written" };
    if (!summary.trim() && !this.#letterAttempted) return { status: "empty" };
    return { status: "failed", error: this.letterState().readWrite()?.error ?? "写信未能完成。" };
  }

  async resetForNewWindow(): Promise<void> {
    await this.host.storage.put("wrote_since_letter", false);
    const idle = await this.host.storage.get<string>("idle_letter");
    if (idle) await this.host.cancelSchedule(idle).catch(() => false);
    await this.host.storage.delete("idle_letter");
    await this.stopHeartbeats();
  }

  /**
   * After a turn: plan the idle check. Her message or a completed alarm moves it to LETTER_IDLE_MINUTES
   * from now; a check-in/heartbeat leaves an existing deadline alone. The caller keeps real-user identity
   * and their_last_at separate from this activity clock.
   */
  async planIdleLetter(resetDeadline: boolean): Promise<void> {
    const minutes = idleMinutes(this.host.cfg());
    const previous = await this.host.storage.get<string>("idle_letter");
    if (previous && !resetDeadline) return;
    if (previous) await this.host.cancelSchedule(previous).catch(() => false);
    if (!minutes || !(await this.host.storage.get<boolean>("wrote_since_letter"))) {
      await this.host.storage.delete("idle_letter");
      return;
    }
    const schedule = await this.host.schedule(minutes * 60, "idleLetter");
    await this.host.storage.put("idle_letter", schedule.id);
  }

  /**
   * Called LETTER_IDLE_MINUTES (55) after the last turn. Only write if the carried chat also reaches
   * LETTER_TOKEN_THRESHOLD; otherwise this is the heartbeat's moment, even when there is older chat to fold.
   */
  async idleLetter(): Promise<void> {
    await this.host.storage.delete("idle_letter");
    // Turned off since this check was planned.
    if (!idleMinutes(this.host.cfg())) return;
    if (!(await this.host.storage.get<boolean>("wrote_since_letter"))) return;
    // Checked last: a turn that is running now plans its own letter when it ends.
    if (this.host.activeTurn()) return;
    this.#short = false;
    const outcome = await this.writeLetter("idle");
    if (outcome.status === "empty" && this.#short && !this.host.activeTurn()) await this.heartbeat(1);
  }

  /**
   * The heartbeat (HEARTBEAT): when the quiet time ends but the automatic letter is not due yet, the
   * resident is asked whether it would like to reach out, and again each LETTER_IDLE_MINUTES after, up to HEARTBEAT
   * times (3 unless set) until they write. Each one reads the cache the one before kept warm, so each costs about
   * one message. Only with the one-hour cache, Claude's or Kimi's: with five minutes it would be gone by then.
   */
  heartbeatTimes(): number {
    const setting = this.host.cfg().HEARTBEAT?.trim().toLowerCase() ?? "";
    if (!setting || setting === "on") return HEARTBEATS;
    if (setting === "off") return 0;
    const times = Number(setting);
    return Number.isInteger(times) && times >= 0 ? Math.min(times, MAX_HEARTBEATS) : HEARTBEATS;
  }

  heartbeatOn(): boolean {
    const model = this.host.currentModel();
    const cached = model === "fake" || onMessages(model) || kimiCaches(model);
    return cached && this.heartbeatTimes() > 0 && this.host.cacheTtl() === "1h" && idleMinutes(this.host.cfg()) > 0;
  }

  /** The n-th heartbeat of this quiet time, and the next one planned if there are more to come. */
  private async heartbeat(n: number): Promise<void> {
    const times = this.heartbeatTimes();
    if (!this.heartbeatOn() || n > times) return;
    const at = Date.now();
    const minutes = idleMinutes(this.host.cfg());
    const lastFromThem = (await this.host.storage.get<number>("their_last_at")) ?? at - minutes * 60_000;
    // They wrote since: a turn of theirs may be running now, which activeTurn cannot see from a scheduled call.
    // Half the quiet time leaves room for a schedule that runs a moment early.
    if (at - lastFromThem < (minutes * 60_000) / 2) return;
    // Quiet hours (QUIET_HOURS): not asked, and the rest of this quiet time's count is dropped. By the morning the
    // cache is long cold, so asking then would cost the whole conversation; their next message starts a new count.
    if (inQuietHours(quietHoursOf(this.host.cfg().QUIET_HOURS), at, this.host.timeZone())) {
      console.log("heartbeat: quiet hours, not asking", { n, times });
      return;
    }
    // A route may keep Kimi's cache for five minutes whatever it was asked for. When the heartbeat before this one
    // found little of the conversation there, each one after it would cost all of it: enough for this quiet time.
    if (n > 1 && kimiCaches(this.host.currentModel()) && new UsageStore(this.host.sql).beganCold("heartbeat", lastFromThem)) {
      console.log("heartbeat: the cache did not last, not asking again", { n, times });
      return;
    }
    const quiet = Math.max(1, Math.round((at - lastFromThem) / 60_000));
    const text = heartbeatPrompt(
      stamp(new Date(at), this.host.timeZone()),
      quiet,
      n,
      times,
      this.host.canOfferProactiveCall(at) ? proactiveCallPromptHint() : ""
    );
    const message = { id: `heartbeat_${at}`, role: "user", parts: [{ type: "text", text }], metadata: { at } } as UIMessage;
    await this.host.submitMessages([message], { idempotencyKey: message.id }).catch((error) => console.error("heartbeat: not queued", { error: String(error) }));
    if (n < times) {
      const next = await this.host.schedule(minutes * 60, "heartbeatAgain", { n: n + 1 });
      await this.host.storage.put("heartbeat", next.id);
    }
  }

  /** /status: the quiet hours, in the time zone they are read in. */
  quietHoursLine(): string {
    const hours = quietHoursOf(this.host.cfg().QUIET_HOURS);
    return hours ? `${quietHoursInWords(hours)}（${this.host.timeZone()}）免打扰` : "无免打扰时段";
  }

  async heartbeatAgain(payload: { n: number }): Promise<void> {
    await this.host.storage.delete("heartbeat");
    await this.heartbeat(payload.n);
  }

  /** They wrote: this quiet time is over, and the next starts its count again. */
  async stopHeartbeats(): Promise<void> {
    const planned = await this.host.storage.get<string>("heartbeat");
    if (!planned) return;
    await this.host.cancelSchedule(planned).catch(() => false);
    await this.host.storage.delete("heartbeat");
  }

  letters(): { at: number; text: string }[] {
    this.host.sql`CREATE TABLE IF NOT EXISTS res_letters (at INTEGER NOT NULL, text TEXT NOT NULL)`;
    return this.host.sql<{ at: number; text: string }>`SELECT at, text FROM res_letters ORDER BY at DESC LIMIT 1`;
  }
}
