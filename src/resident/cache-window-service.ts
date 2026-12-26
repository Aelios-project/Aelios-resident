import type { ThinkSession } from "@cloudflare/think";
import type { ModelMessage } from "ai";
import { aeliosConfig, fetchBoot } from "../aelios";
import { historyAnchor, historyCutoff, historyForWindow } from "../cache-history";
import { cacheTtlMs, opensWindow } from "../cache-window";
import { hasMessagesAfter, rowSeq, type ContextWindowStore, type NewWindowConfirmStore } from "../context-window";
import { installEffectiveHistory } from "../effective-history";
import { historyPathComplete } from "../history-path";
import { installPathCache, PathCache } from "../path-cache";
import type { Sql } from "../sticker-store";

// Claude models ("anthropic/…") go out on Anthropic's Messages API, where this asks for prompt caching:
// persona, rules, boot packet and the earlier turns are read from cache on the next turn, for an hour by
// default (CACHE_TTL=5m for five minutes; an hour costs 2x the input price to write, five minutes 1.25x).
// Kimi gets the same in its own words (kimi-cache.ts); other providers ignore options under "anthropic".
export function promptCache(env: Env) {
  const ttl: "5m" | "1h" = env.CACHE_TTL?.trim() === "5m" ? "5m" : "1h";
  return { anthropic: { cacheControl: { type: "ephemeral" as const, ttl } } };
}

type WindowBusy = { status: "busy"; error: string };
export type NewWindowCheck = { status: "ready" } | { status: "empty" } | WindowBusy;
export type NewWindowResult = { status: "opened" | "empty" | "cancelled" } | WindowBusy;
export type NewWindowConfirmation = { callerKey: string; token: string; messageId: string };

interface ContextResetHost {
  windows: ContextWindowStore;
  confirmations: NewWindowConfirmStore;
  transaction<T>(work: () => T): T;
  runBetweenTurns(work: () => Promise<void>): Promise<void>;
  turnBusy(): boolean;
  lettersBusy(): boolean;
  clearClaudeCodeSegments(): void;
  syncMessages(): Promise<unknown>;
  resetLetters(): Promise<void>;
  clearPictureCacheHints(): Promise<void>;
  webHistoryChanged(): void;
}

interface CacheWindowHost {
  sql: Sql;
  storage: Pick<DurableObjectStorage, "get" | "put" | "delete"> & Partial<Pick<DurableObjectStorage, "transactionSync">>;
  contextReset?: ContextResetHost;
  cfg(): Env;
  session(): ThinkSession;
  hydrationByteBudget(): number;
  writingLetter(): boolean;
  hasLetterJob(): boolean;
  configureLetters(session: ThinkSession): ThinkSession;
}

/** Owns the persisted cache boundary and its view of the current session. */
export class CacheWindowService {
  constructor(private readonly host: CacheWindowHost) {}

  private ensureHistoryTable(): void {
    this.host.sql`CREATE TABLE IF NOT EXISTS res_cache_history (id INTEGER PRIMARY KEY CHECK (id = 1), opened_at INTEGER NOT NULL, cutoff INTEGER NOT NULL, anchor TEXT NOT NULL)`;
  }

  resetCacheSync(): void {
    this.setWindow("folded", 1);
    this.ensureHistoryTable();
    this.host.sql`DELETE FROM res_cache_history`;
  }

  async clearBootCache(): Promise<void> {
    await this.host.storage.delete("aelios_boot");
  }

  #openingWindow: Promise<NewWindowResult> | null = null;

  canOpenNewWindow(): NewWindowCheck {
    const reset = this.host.contextReset;
    if (!reset) throw new Error("Missing context reset host");
    const busy = this.windowBusy(reset);
    if (busy) return busy;
    const afterSeq = reset.windows.latest()?.afterSeq ?? null;
    return { status: hasMessagesAfter(this.host.sql, this.host.session().sessionId, afterSeq) ? "ready" : "empty" };
  }

  async openNewWindow(confirmation?: NewWindowConfirmation): Promise<NewWindowResult> {
    if (this.#openingWindow && confirmation) {
      await this.#openingWindow;
      return { status: "cancelled" };
    }
    const check = this.canOpenNewWindow();
    if (check.status !== "ready") return check;
    const reset = this.host.contextReset!;
    let result: NewWindowResult = { status: "cancelled" };
    const opening = this.host.contextReset!.runBetweenTurns(async () => {
      result = await this.openBetweenTurns(reset, confirmation);
    }).then(() => result);
    this.#openingWindow = opening;
    try {
      return await opening;
    } finally {
      this.#openingWindow = null;
    }
  }

  private windowBusy(reset: ContextResetHost): WindowBusy | null {
    if (reset.lettersBusy()) return { status: "busy", error: "交接信正在整理，请稍后再开始新对话。" };
    if (reset.turnBusy() || this.#openingWindow) return { status: "busy", error: "正在回复，请稍后再开始新对话。" };
    return null;
  }

  private async openBetweenTurns(reset: ContextResetHost, confirmation?: NewWindowConfirmation): Promise<NewWindowResult> {
    const session = this.host.session();
    const { leafId, messageIds } = await this.historyControl(session).plan();
    const result = reset.transaction<NewWindowResult>(() => {
      if (reset.lettersBusy()) return { status: "busy", error: "交接信正在整理，请稍后再开始新对话。" };
      if (reset.turnBusy()) return { status: "busy", error: "正在回复，请稍后再开始新对话。" };
      const seq = leafId && messageIds.length ? rowSeq(this.host.sql, session.sessionId, leafId) : null;
      if (seq === null || !leafId) return { status: "empty" };
      if (confirmation) {
        const { callerKey, token, messageId } = confirmation;
        if (!reset.confirmations.consumeIfValid(callerKey, token, messageId)) return { status: "cancelled" };
      } else {
        reset.confirmations.cancel();
      }
      reset.windows.open(leafId, seq);
      this.resetCacheSync();
      reset.clearClaudeCodeSegments();
      return { status: "opened" };
    });
    if (result.status === "opened") {
      try {
        await reset.syncMessages();
        await this.clearBootCache();
        await reset.resetLetters();
        await reset.clearPictureCacheHints();
      } finally {
        reset.webHistoryChanged();
      }
    }
    return result;
  }

  /**
   * Persist only the view boundary, not another copy of private messages or media. Restarts keep the same view.
   * `beside` is a call that is not the conversation's own: should it see another history than the turns do, the
   * boundary they hold in this window stays theirs.
   */
  windowHistory(messages: ModelMessage[], beside = false): ModelMessage[] {
    this.ensureHistoryTable();
    const [saved] = this.host.sql<{ opened_at: number; cutoff: number; anchor: string }>`SELECT opened_at, cutoff, anchor FROM res_cache_history WHERE id = 1`;
    // A letter reads the preceding turn's view, including when the cache has expired. Fold only AFTER writing it.
    const openedAt = this.host.writingLetter() && saved ? saved.opened_at : this.cacheWindow();
    // Model-message indices are not Sessions IDs. A branch/deletion/byte-budget slide invalidates the coordinate.
    const reusable = saved?.opened_at === openedAt && saved.cutoff <= messages.length && saved.anchor === historyAnchor(messages, saved.cutoff);
    const cutoff = reusable ? saved.cutoff : historyCutoff(messages);
    if (!reusable && !(beside && saved?.opened_at === openedAt)) {
      this.host.sql`INSERT OR REPLACE INTO res_cache_history VALUES (1, ${openedAt}, ${cutoff}, ${historyAnchor(messages, cutoff)})`;
    }
    return historyForWindow(messages, cutoff);
  }

  /** Aelios' boot packet, fetched once per cache window, so a new diary never changes a cached prompt. */
  async boot(): Promise<string> {
    const memory = aeliosConfig(this.host.cfg());
    if (!memory) return "";
    const cached = await this.host.storage.get<{ text: string; at: number }>("aelios_boot");
    // The letter turn keeps the packet the conversation already has, so its request still matches the cache.
    if (cached && (this.host.writingLetter() || cached.at >= this.cacheWindow())) return cached.text;
    // Aelios out of reach: keep the packet the conversation has rather than drop it from the prompt.
    const text = (await fetchBoot(memory)) ?? cached?.text ?? "";
    await this.host.storage.put("aelios_boot", { text, at: Date.now() });
    return text;
  }

  // ---- the prompt cache's window (cache-window.ts) ----

  private ensureWindowTable(): void {
    this.host.sql`CREATE TABLE IF NOT EXISTS res_cache_window (k TEXT PRIMARY KEY, v INTEGER NOT NULL)`;
  }

  windowState(): Map<string, number> {
    this.ensureWindowTable();
    return new Map(this.host.sql<{ k: string; v: number }>`SELECT k, v FROM res_cache_window`.map((row) => [row.k, row.v]));
  }

  setWindow(key: "used_at" | "opened_at" | "folded", value: number): void {
    this.ensureWindowTable();
    this.host.sql`INSERT OR REPLACE INTO res_cache_window (k, v) VALUES (${key}, ${value})`;
  }

  /** The cache marker for the letter's turn, or null when the cache has run out since a model call last used it. */
  letterCache() {
    const saved = this.windowState();
    const state = { usedAt: saved.get("used_at") ?? null, openedAt: saved.get("opened_at") ?? null, folded: saved.get("folded") === 1 };
    return opensWindow(state, Date.now(), cacheTtlMs(this.host.cfg().CACHE_TTL)) ? null : promptCache(this.host.cfg()).anthropic.cacheControl;
  }

  /**
   * When the prompt cache's current window opened. The first call of a turn that finds the cache run out, or the
   * older turns folded into a letter, opens a new one; what changes by itself (the boot packet, the stickers it
   * draws) is taken up then and held until the next one.
   */
  cacheWindow(): number {
    const saved = this.windowState();
    const now = Date.now();
    const current = { usedAt: saved.get("used_at") ?? null, openedAt: saved.get("opened_at") ?? null, folded: saved.get("folded") === 1 };
    // getTools() calls this BEFORE beforeTurn. In-flight/recovered letters must keep the previous view,
    // menus and boot packet even at TTL expiry; the next ordinary turn may open a new window after folding.
    if (current.openedAt !== null && (this.host.writingLetter() || this.host.hasLetterJob() || !opensWindow(current, now, cacheTtlMs(this.host.cfg().CACHE_TTL)))) return current.openedAt;
    this.setWindow("opened_at", now);
    // Counted as used from now on: the rest of this turn stays in the window it opened.
    this.setWindow("used_at", now);
    this.setWindow("folded", 0);
    return now;
  }

  private readonly effectiveHistories = new WeakMap<ThinkSession, ReturnType<typeof installEffectiveHistory> & Pick<PathCache, "exact" | "longest">>();
  #paths: PathCache | null = null;

  /** Install on the actual session handle before Think hydrates it; never patch SDK prototypes. */
  historyControl(session: ThinkSession = this.host.session()) {
    let control = this.effectiveHistories.get(session);
    if (!control) {
      // PATH_CACHE=off saves nothing: every read walks the whole branch (path-cache.ts).
      const storage = this.host.storage;
      const paths = this.#paths ??= new PathCache(this.host.sql, () => this.host.cfg?.().PATH_CACHE?.trim().toLowerCase() !== "off",
        { transaction: storage?.transactionSync ? (work) => storage.transactionSync!(work) : undefined });
      // Reads walk only the messages added since the saved walk, not the whole branch, and past Sessions' 10,000.
      installPathCache(session, paths);
      const effective = installEffectiveHistory(session, {
        budget: () => this.host.hydrationByteBudget(),
        startAfter: () => this.host.contextReset?.windows.latest() ?? null,
        rowSeq: (id) => rowSeq(this.host.sql, session.sessionId, id),
        pathComplete: (leafId) => {
          if (leafId === null) {
            return this.host.sql`SELECT id FROM cf_agents_session_messages WHERE session_id = ${session.sessionId} LIMIT 1`.length === 0;
          }
          // Sessions answered the read: its own 10,000-message limit applies.
          return paths.complete(session.sessionId, leafId) ?? historyPathComplete(this.host.sql, session.sessionId, leafId);
        }
      });
      // A letter checks the saved walk against the branch before it reads (path-cache.ts).
      control = Object.assign(effective, { exact: <T>(work: () => Promise<T>) => paths.exact(work), longest: () => paths.longest() });
      this.effectiveHistories.set(session, control);
    }
    return control;
  }

  configureSession(session: ThinkSession) {
    this.historyControl(session);
    return this.host.configureLetters(session);
  }
}
