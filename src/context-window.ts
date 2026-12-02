import type { Sql } from "./sticker-store";

export type ContextWindow = { id: number; at: number; afterMessageId: string; afterSeq: number };

export const NEW_WINDOW_CONFIRM_MS = 60_000;
export const NEW_WINDOW_DIVIDER_TEXT = "已开新窗口 · 以上内容不再带入上下文";

/** The durable cut points of the resident's conversation. The transcript stays in Sessions. */
export class ContextWindowStore {
  #ready = false;

  constructor(private readonly sql: Sql) {}

  private ensureTable(): void {
    if (this.#ready) return;
    this.sql`CREATE TABLE IF NOT EXISTS res_context_windows (id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL, after_message_id TEXT NOT NULL, after_seq INTEGER NOT NULL)`;
    this.#ready = true;
  }

  latest(): ContextWindow | null {
    this.ensureTable();
    return this.sql<ContextWindow>`SELECT id, at, after_message_id AS afterMessageId, after_seq AS afterSeq
      FROM res_context_windows ORDER BY id DESC LIMIT 1`[0] ?? null;
  }

  list(): ContextWindow[] {
    this.ensureTable();
    return this.sql<ContextWindow>`SELECT id, at, after_message_id AS afterMessageId, after_seq AS afterSeq
      FROM res_context_windows ORDER BY id ASC`;
  }

  open(afterMessageId: string, afterSeq: number, at = Date.now()): ContextWindow {
    this.ensureTable();
    const [window] = this.sql<ContextWindow>`INSERT INTO res_context_windows (at, after_message_id, after_seq)
      VALUES (${at}, ${afterMessageId}, ${afterSeq})
      RETURNING id, at, after_message_id AS afterMessageId, after_seq AS afterSeq`;
    return window;
  }
}

export function rowSeq(sql: Sql, sessionId: string, id: string): number | null {
  try {
    const [row] = sql<{ seq: number }>`SELECT seq FROM cf_agents_session_messages
      WHERE session_id = ${sessionId} AND id = ${id} LIMIT 1`;
    return row?.seq ?? null;
  } catch (error) {
    if (error instanceof Error && error.message.includes("no such table: cf_agents_session_messages")) return null;
    throw error;
  }
}

export function hasMessagesAfter(sql: Sql, sessionId: string, afterSeq: number | null): boolean {
  try {
    return sql`SELECT 1 FROM cf_agents_session_messages WHERE session_id = ${sessionId} AND seq > ${afterSeq ?? 0} LIMIT 1`.length > 0;
  } catch (error) {
    if (error instanceof Error && error.message.includes("no such table: cf_agents_session_messages")) return false;
    throw error;
  }
}

export function countWindowCompactions(sql: Sql, sessionId: string, compactions: readonly { fromMessageId: string }[], afterSeq: number | null): number {
  if (afterSeq === null) return compactions.length;
  return compactions.filter(({ fromMessageId }) => (rowSeq(sql, sessionId, fromMessageId) ?? afterSeq) > afterSeq).length;
}

const NEW_WINDOW_RECEIPT_TTL_MS = 10 * 60_000;
type MessengerNew = { action: "duplicate" } | { action: "arm" } | { action: "confirm"; token: string };

/** A chat user's confirmation expires independently of the transport's delivery receipts. */
export class NewWindowConfirmStore {
  constructor(private readonly sql: Sql) {}

  private ensureTables(): void {
    this.sql`CREATE TABLE IF NOT EXISTS res_new_window_confirm (id INTEGER PRIMARY KEY CHECK (id = 1),
      caller_key TEXT NOT NULL, at INTEGER NOT NULL, token TEXT NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS res_new_window_receipts (receipt_key TEXT PRIMARY KEY, at INTEGER NOT NULL)`;
  }

  private pruneReceipts(now: number): void {
    this.sql`DELETE FROM res_new_window_receipts WHERE at < ${now - NEW_WINDOW_RECEIPT_TTL_MS}
      OR receipt_key NOT IN (SELECT receipt_key FROM res_new_window_receipts ORDER BY at DESC, rowid DESC LIMIT 50)`;
  }

  inspectMessengerNew(callerKey: string, messageId: string, now = Date.now()): MessengerNew {
    this.ensureTables();
    this.pruneReceipts(now);
    const receiptKey = JSON.stringify([callerKey, messageId]);
    if (this.sql`SELECT 1 FROM res_new_window_receipts WHERE receipt_key = ${receiptKey}`.length) return { action: "duplicate" };
    const [pending] = this.sql<{ token: string }>`SELECT token FROM res_new_window_confirm
      WHERE id = 1 AND caller_key = ${callerKey} AND at BETWEEN ${now - NEW_WINDOW_CONFIRM_MS} AND ${now}`;
    return pending ? { action: "confirm", token: pending.token } : { action: "arm" };
  }

  arm(callerKey: string, messageId: string, now = Date.now()): string {
    this.ensureTables();
    const token = crypto.randomUUID();
    this.recordReceipt(callerKey, messageId, now);
    this.sql`INSERT OR REPLACE INTO res_new_window_confirm VALUES (1, ${callerKey}, ${now}, ${token})`;
    return token;
  }

  consumeIfValid(callerKey: string, token: string, messageId: string, now = Date.now()): boolean {
    const step = this.inspectMessengerNew(callerKey, messageId, now);
    if (step.action !== "confirm" || step.token !== token) return false;
    this.recordReceipt(callerKey, messageId, now);
    this.cancel();
    return true;
  }

  cancel(): void {
    this.sql`CREATE TABLE IF NOT EXISTS res_new_window_confirm (id INTEGER PRIMARY KEY CHECK (id = 1),
      caller_key TEXT NOT NULL, at INTEGER NOT NULL, token TEXT NOT NULL)`;
    this.sql`DELETE FROM res_new_window_confirm`;
  }

  private recordReceipt(callerKey: string, messageId: string, now: number): void {
    this.sql`INSERT OR IGNORE INTO res_new_window_receipts VALUES (${JSON.stringify([callerKey, messageId])}, ${now})`;
    this.pruneReceipts(now);
  }
}
