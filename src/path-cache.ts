import type { ThinkSession } from "@cloudflare/think";
import type { HistoryReadOptions, RecentHistoryResult, SessionMessage, SessionRowStat, StoredCompaction } from "agents/sessions";
import type { Sql } from "./sticker-store";

// Sessions walks the branch from its leaf to the root on every history read, and Cloudflare bills every row that walk
// touches: about five per message. A long conversation so read its whole length on each wake and each web page
// refresh, against the Free plan's 5 million rows a day. Sessions (agents 0.30.1) also stops after 10,000 messages,
// and past that the first message, where every letter starts, drops out of the walk: the letters stop applying.
// This walks the branch itself, as far as PATH_CEILING, keeps the walk in storage and next time walks only the
// messages added since. A trigger marks the saved walk stale in the same transaction as any update or deletion of a
// message it covers. Up to 10,000 messages the reads return what Sessions returns. PATH_CACHE=off keeps nothing:
// every read walks the whole branch. Only when this code's own walk fails do the reads go to Sessions.

/** The longest branch walked. Past it the newest letter stands in for everything before its end. */
export const PATH_CEILING = 100_000;
// The newest messages stay out of the saved walk: a reply is rewritten or taken back there.
const KEEP_FRESH = 32;
// Not back at the saved walk after this many rows: walk the whole branch again.
const SUFFIX_MAX = 512;
// A whole walk asks for this many rows at a time.
const WALK_CHUNK = 10_000;
// The saved walk is split into rows of about this size; a stored value holds at most 2 MB.
const PART_BYTES = 256 * 1024;
const MAX_ROW_BYTES = 64 * 1024;
// The saved rows' shape. A row of another shape is ignored and replaced.
const FORMAT = 1;
const OVERLAY = "compaction_";
const TRIGGERS = ["res_path_saved_update", "res_path_saved_delete"];
const INDEX = "res_session_messages_seq";

type Walked = { id: string; role: string; bytes: number; tokenEstimate: number; seq: number };
type Saved = { leafId: string; walked: Walked[]; oldestParent: string | null; parts: number };
type Found = { rows: SessionRowStat[]; complete: boolean; cut: boolean };

const kind = (error: unknown) => ({ error: error instanceof Error ? error.name : typeof error });
const encoder = new TextEncoder();

export class PathCache {
  #ready = false;
  // Saving failed: every read walks the whole branch. Broken: the walk itself failed, Sessions answers.
  #failed = false;
  #broken = false;
  #tooLong = false;
  #exact = 0;
  #verify = false;
  #memory = new Map<string, Saved>();
  #last = new Map<string, { leafId: string; lastId: string | null; complete: boolean }>();

  constructor(private readonly sql: Sql, private readonly saving: () => boolean = () => true) {}

  /**
   * Run work that must read the branch as it is stored: what a letter folds is permanent. The first read inside
   * checks the saved walk against a fresh walk of the ids; the reads after it use the saved walk again.
   */
  async exact<T>(work: () => Promise<T>): Promise<T> {
    if (this.#exact++ === 0) this.#verify = true;
    try {
      return await work();
    } finally {
      this.#exact--;
    }
  }

  /** False once this code's own walk failed: until the next start Sessions answers every read. */
  serves(): boolean {
    return !this.#broken;
  }

  private ensure(): void {
    if (this.#ready) return;
    this.sql`CREATE TABLE IF NOT EXISTS res_path_saved (session_id TEXT PRIMARY KEY, format INTEGER NOT NULL,
      leaf_id TEXT NOT NULL, max_seq INTEGER NOT NULL, oldest_parent TEXT, parts INTEGER NOT NULL, rows INTEGER NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS res_path_part (session_id TEXT NOT NULL, part INTEGER NOT NULL, walked TEXT NOT NULL,
      PRIMARY KEY (session_id, part))`;
    this.sql`CREATE TABLE IF NOT EXISTS res_path_stale (session_id TEXT PRIMARY KEY)`;
    const present = new Set(this.sql<{ name: string }>`SELECT name FROM sqlite_master
      WHERE name IN (${TRIGGERS[0]}, ${TRIGGERS[1]}, ${INDEX})`.map((row) => row.name));
    if (!TRIGGERS.every((name) => present.has(name))) {
      // No trigger watched the messages (first start, or the table was rebuilt): nothing saved can be trusted.
      this.sql`DELETE FROM res_path_saved`;
      this.sql`DELETE FROM res_path_part`;
      this.sql`DELETE FROM res_path_stale`;
      // Earlier versions kept the walk in a single row, which a branch past about 20,000 messages outgrows.
      this.sql`DROP TRIGGER IF EXISTS res_path_walk_update`;
      this.sql`DROP TRIGGER IF EXISTS res_path_walk_delete`;
      this.sql`DROP TRIGGER IF EXISTS res_path_cache_update`;
      this.sql`DROP TRIGGER IF EXISTS res_path_cache_delete`;
      this.sql`DROP TABLE IF EXISTS res_path_walk`;
      this.sql`DROP TABLE IF EXISTS res_path_cache`;
      this.sql`CREATE TRIGGER IF NOT EXISTS res_path_saved_update AFTER UPDATE ON cf_agents_session_messages
        WHEN OLD.seq <= (SELECT max_seq FROM res_path_saved WHERE session_id = OLD.session_id)
        BEGIN INSERT OR IGNORE INTO res_path_stale (session_id) VALUES (OLD.session_id); END`;
      this.sql`CREATE TRIGGER IF NOT EXISTS res_path_saved_delete AFTER DELETE ON cf_agents_session_messages
        WHEN OLD.seq <= (SELECT max_seq FROM res_path_saved WHERE session_id = OLD.session_id)
        BEGIN INSERT OR IGNORE INTO res_path_stale (session_id) VALUES (OLD.session_id); END`;
    }
    // Sessions finds the newest message by seq once per wake; without an index that reads every message.
    if (!present.has(INDEX)) this.sql`CREATE INDEX IF NOT EXISTS res_session_messages_seq ON cf_agents_session_messages (session_id, seq)`;
    this.#ready = true;
  }

  /** The rows Session.getHistoryRowStats() returns, walked as far as PATH_CEILING; null to ask Sessions itself. */
  stats(sessionId: string, leafId: string | null | undefined, records: readonly StoredCompaction[]): Found | null {
    this.#last.delete(sessionId);
    if (this.#broken) return null;
    if (!this.#failed && this.saving()) {
      try {
        return this.read(sessionId, leafId, records, true);
      } catch (error) {
        this.#failed = true;
        this.#memory.clear();
        console.error("path cache: not saving the walk until the next start, walking the whole branch on each read", kind(error));
      }
    }
    try {
      return this.read(sessionId, leafId, records, false);
    } catch (error) {
      this.#broken = true;
      console.error("path cache: off until the next start, reading through Sessions", kind(error));
      return null;
    }
  }

  /** Whether the branch the last read walked reaches its root, if that read ended at this leaf. */
  complete(sessionId: string, leafId: string): boolean | undefined {
    const last = this.#last.get(sessionId);
    return last && (last.leafId === leafId || last.lastId === leafId) ? last.complete : undefined;
  }

  private read(sessionId: string, leafId: string | null | undefined, records: readonly StoredCompaction[], saving: boolean): Found | null {
    if (saving) this.ensure();
    const current = !leafId;
    const leaf = current
      ? this.sql<{ id: string }>`SELECT id FROM cf_agents_session_messages WHERE session_id = ${sessionId} ORDER BY seq DESC LIMIT 1`[0]?.id
      : leafId;
    if (!leaf) return null;
    const saved = saving ? this.saved(sessionId) : null;
    let walked: Walked[] | null = null;
    let oldestParent: string | null = null;
    let extended = false;
    if (saved) {
      const suffix = this.walk(sessionId, leaf, SUFFIX_MAX, saved.leafId);
      if (suffix.rows[0]?.id === saved.leafId) {
        walked = [...saved.walked, ...suffix.rows.slice(1)];
        oldestParent = saved.oldestParent;
        extended = walked.length <= PATH_CEILING + 1;
        if (!extended) {
          const cut = walked.length - (PATH_CEILING + 1);
          oldestParent = walked[cut - 1].id;
          walked = walked.slice(cut);
        }
        if (this.#exact && this.#verify) {
          this.#verify = false;
          if (!this.matches(sessionId, leaf, walked, oldestParent)) {
            console.error("path cache: the saved walk did not match the branch; walking it again");
            this.sql`DELETE FROM res_path_saved WHERE session_id = ${sessionId}`;
            this.#memory.delete(sessionId);
            walked = null;
            extended = false;
          }
        }
      }
    }
    const full = !walked;
    if (!walked) {
      const all = inChunks((from, depth) => this.walk(sessionId, from, depth, ""), leaf);
      if (!all.rows.length) return null;
      ({ rows: walked, oldestParent } = all);
      if (this.#exact) this.#verify = false;
    }
    // Stopped at the ceiling with more before it, as opposed to a missing parent, which is no branch at all.
    const cut = oldestParent !== null && walked.length === PATH_CEILING + 1;
    // A missing parent or a cycle is never saved.
    const sound = (rows: Walked[]) => (oldestParent === null || cut) && new Set(rows.map((row) => row.id)).size === rows.length;
    const savedAt = saved ? walked.findLastIndex((row) => row.id === saved.leafId) : -1;
    if (saving && current && (full || walked.length - 1 - savedAt > 2 * KEEP_FRESH) && sound(walked)) {
      this.save(sessionId, walked, oldestParent, extended ? saved : null);
    }
    const hidden = new Set(records.map((record) => `${OVERLAY}${record.id}`));
    let visible = walked.filter((row) => !hidden.has(row.id));
    if (cut) visible = this.bridge(sessionId, visible, records);
    const rows = visible.map(({ id, role, bytes, tokenEstimate }) => ({ id, role, bytes, tokenEstimate }));
    const complete = oldestParent === null;
    this.#last.set(sessionId, { leafId: leaf, lastId: rows.at(-1)?.id ?? null, complete });
    return { rows, complete, cut };
  }

  /**
   * Past the ceiling the first message, where the letters start, is not walked, so no letter would apply and the
   * model would get raw history up to its byte budget. The newest letter that ends among the walked rows stands in
   * for everything before its end: its first message, then the walk from its last. The branch is not complete, so
   * no new letter is written on it.
   */
  private bridge(sessionId: string, rows: Walked[], records: readonly StoredCompaction[]): Walked[] {
    const at = new Map(rows.map((row, index) => [row.id, index]));
    let end = -1;
    let from = "";
    for (const record of records) {
      const index = at.get(record.toMessageId);
      if (index === undefined || at.has(record.fromMessageId) || index < end) continue;
      end = index;
      from = record.fromMessageId;
    }
    if (end < 0) return rows;
    const [first] = this.sql<Walked>`SELECT id, role, 0 AS bytes, token_estimate AS tokenEstimate, seq
      FROM cf_agents_session_messages WHERE session_id = ${sessionId} AND id = ${from}`;
    return first ? [first, ...rows.slice(end)] : rows;
  }

  /** A walk of the ids alone, from the leaf: the same rows and the same oldest parent as the walk given. */
  private matches(sessionId: string, leafId: string, walked: Walked[], oldestParent: string | null): boolean {
    const found = inChunks((from, depth) => {
      const rows = this.sql<{ id: string; parent: string | null; depth: number }>`
        WITH RECURSIVE path(id, parent_id, depth) AS (
          SELECT id, parent_id, 0 FROM cf_agents_session_messages
          WHERE session_id = ${sessionId} AND id = ${from}
          UNION ALL
          SELECT m.id, m.parent_id, p.depth + 1 FROM cf_agents_session_messages m
          JOIN path p ON m.id = p.parent_id
          WHERE m.session_id = ${sessionId} AND p.depth < ${depth}
        )
        SELECT id, parent_id AS parent, depth FROM path`;
      // Sorted here, not in SQL: SQLite's sort is billed as more rows read.
      rows.sort((a, b) => b.depth - a.depth);
      return { rows, oldestParent: rows[0]?.parent ?? null };
    }, leafId);
    return found.rows.length === walked.length && found.oldestParent === oldestParent
      && found.rows.every((row, index) => row.id === walked[index].id);
  }

  private saved(sessionId: string): Saved | null {
    const [head] = this.sql<{ leaf_id: string; format: number; parts: number; rows: number; oldest_parent: string | null; stale: number }>`
      SELECT leaf_id, format, parts, rows, oldest_parent,
      EXISTS (SELECT 1 FROM res_path_stale WHERE session_id = ${sessionId}) AS stale FROM res_path_saved WHERE session_id = ${sessionId}`;
    if (!head || head.stale || head.format !== FORMAT) {
      this.#memory.delete(sessionId);
      return null;
    }
    const memory = this.#memory.get(sessionId);
    if (memory?.leafId === head.leaf_id && memory.parts === head.parts && memory.walked.length === head.rows) return memory;
    const parts = this.sql<{ part: number; walked: string }>`
      SELECT part, walked FROM res_path_part WHERE session_id = ${sessionId} ORDER BY part`;
    const loaded = parseWalk(head.leaf_id, head.oldest_parent, head.parts, head.rows, parts);
    // Rows that do not read back are replaced by the next whole walk.
    if (!loaded) return null;
    this.#memory.set(sessionId, loaded);
    return loaded;
  }

  /** previous: the saved walk this one extends, whose full parts are stored already and stay as they are. */
  private save(sessionId: string, walked: Walked[], oldestParent: string | null, previous: Saved | null): void {
    const end = walked.length - 1 - KEEP_FRESH;
    if (end < 0) return;
    const kept = walked.slice(0, end + 1);
    const parts: string[] = [];
    let part: string[] = [];
    let size = 0;
    for (const row of kept) {
      const text = JSON.stringify([row.id, row.role, row.bytes, row.tokenEstimate, row.seq]);
      const bytes = encoder.encode(text).byteLength + 1;
      if (bytes > MAX_ROW_BYTES) {
        if (!this.#tooLong) console.log("path cache: a message id is too long to save; walking the branch on every read");
        this.#tooLong = true;
        return;
      }
      if (part.length && size + bytes > PART_BYTES) {
        parts.push(`[${part.join(",")}]`);
        part = [];
        size = 0;
      }
      part.push(text);
      size += bytes;
    }
    parts.push(`[${part.join(",")}]`);
    // The same rows from the start split at the same places, so every part but the old last one is unchanged.
    const unchanged = previous ? Math.max(0, Math.min(previous.parts - 1, parts.length - 1)) : 0;
    // The trigger watches every message up to the newest saved one, whatever order their seq runs in.
    const maxSeq = kept.reduce((max, row) => Math.max(max, row.seq), 0);
    for (let index = unchanged; index < parts.length; index++) {
      this.sql`INSERT OR REPLACE INTO res_path_part (session_id, part, walked) VALUES (${sessionId}, ${index}, ${parts[index]})`;
    }
    this.sql`DELETE FROM res_path_part WHERE session_id = ${sessionId} AND part >= ${parts.length}`;
    this.sql`INSERT OR REPLACE INTO res_path_saved (session_id, format, leaf_id, max_seq, oldest_parent, parts, rows)
      VALUES (${sessionId}, ${FORMAT}, ${kept[end].id}, ${maxSeq}, ${oldestParent}, ${parts.length}, ${kept.length})`;
    this.sql`DELETE FROM res_path_stale WHERE session_id = ${sessionId}`;
    this.#memory.set(sessionId, { leafId: kept[end].id, oldestParent, walked: kept, parts: parts.length });
  }

  /**
   * Root → leaf rows of the branch ending at leafId, at most depth + 1 of them, stopping early at stopId (included).
   * The same rows and byte count as the Sessions walk (agents 0.30.1 _pathRows), hidden overlay rows included.
   * CROSS JOIN keeps SQLite on the walked rows, not scanning every message through the seq index.
   */
  private walk(sessionId: string, leafId: string, depth: number, stopId: string) {
    const found = this.sql<Walked & { parent: string | null; depth: number }>`
      WITH RECURSIVE path(id, parent_id, depth) AS (
        SELECT id, parent_id, 0 FROM cf_agents_session_messages
        WHERE session_id = ${sessionId} AND id = ${leafId}
        UNION ALL
        SELECT m.id, m.parent_id, p.depth + 1 FROM cf_agents_session_messages m
        JOIN path p ON m.id = p.parent_id
        WHERE m.session_id = ${sessionId} AND p.depth < ${depth} AND p.id != ${stopId}
      )
      SELECT path.id AS id, path.parent_id AS parent, am.seq AS seq, am.role AS role,
        LENGTH(CAST(am.content AS BLOB)) + CASE WHEN am.content_chunks = 0 THEN 0
          ELSE COALESCE((
            SELECT SUM(LENGTH(CAST(c.content AS BLOB)))
            FROM cf_agents_session_message_chunks c
            WHERE c.session_id = am.session_id AND c.id = am.id
          ), 0) END
        + COALESCE((
            SELECT SUM((meta.bytes + 2) / 3 * 4)
            FROM cf_agents_session_attachment_refs r
            JOIN cf_agents_session_attachment_meta meta ON meta.hash = r.hash
            WHERE r.session_id = am.session_id AND r.message_id = am.id
          ), 0) AS bytes,
        am.token_estimate AS tokenEstimate, path.depth AS depth
      FROM path CROSS JOIN cf_agents_session_messages am
        ON am.session_id = ${sessionId} AND am.id = path.id`;
    found.sort((a, b) => b.depth - a.depth);
    return {
      rows: found.map(({ id, role, bytes, tokenEstimate, seq }) => ({ id, role, bytes, tokenEstimate, seq })),
      oldestParent: found[0]?.parent ?? null
    };
  }
}

/**
 * The branch from a leaf as far as PATH_CEILING, root first, walked WALK_CHUNK rows at a time: a branch of
 * PATH_CEILING messages is never one query's result in memory at once. walk(from, depth) returns at most depth + 1
 * rows, root first, and the parent of the first.
 */
function inChunks<T extends { id: string }>(walk: (from: string, depth: number) => { rows: T[]; oldestParent: string | null }, leafId: string) {
  const chunks: T[][] = [];
  let next: string | null = leafId;
  let left = PATH_CEILING + 1;
  let oldestParent: string | null = null;
  while (next !== null && left > 0) {
    const take = Math.min(left, WALK_CHUNK);
    const chunk = walk(next, take - 1);
    if (!chunk.rows.length) break;
    chunks.unshift(chunk.rows);
    left -= chunk.rows.length;
    oldestParent = next = chunk.oldestParent;
    // Fewer than asked: the root, or a parent that is not there.
    if (chunk.rows.length < take) break;
  }
  return { rows: chunks.flat(), oldestParent };
}

function parseWalk(leafId: string, oldestParent: string | null, count: number, total: number,
  parts: readonly { part: number; walked: string }[]): Saved | null {
  if (parts.length !== count || parts.some((row, index) => row.part !== index)) return null;
  try {
    const walked: Walked[] = [];
    for (const { walked: text } of parts) {
      const rows: unknown = JSON.parse(text);
      if (!Array.isArray(rows) || !rows.length) return null;
      for (const row of rows) {
        if (!Array.isArray(row) || row.length !== 5 || typeof row[0] !== "string" || typeof row[1] !== "string"
          || !row.slice(2).every((value) => Number.isSafeInteger(value))) return null;
        walked.push({ id: row[0], role: row[1], bytes: row[2], tokenEstimate: row[3], seq: row[4] });
      }
    }
    return walked.length === total && walked.at(-1)?.id === leafId ? { leafId, oldestParent, walked, parts: count } : null;
  } catch {
    return null;
  }
}

type PathSession = Pick<ThinkSession, "sessionId" | "getHistoryRowStats" | "getHistory" | "getRecentHistory" | "getCompactions" | "getMessage">;

/** Sessions planOverlays (agents 0.30.1): root → leaf, the newest record starting here that ends on the branch. */
function segments(ids: readonly string[], records: readonly StoredCompaction[]) {
  const at = new Map(ids.map((id, index) => [id, index]));
  const out: ({ record: StoredCompaction } | { id: string })[] = [];
  for (let i = 0; i < ids.length;) {
    const record = records.filter((r) => r.fromMessageId === ids[i] && (at.get(r.toMessageId) ?? -1) >= i).at(-1);
    if (record) {
      out.push({ record });
      i = at.get(record.toMessageId)! + 1;
    } else {
      out.push({ id: ids[i++] });
    }
  }
  return out;
}

/**
 * Serve this session's row stats and history reads from this walk. Install before anything binds these methods
 * (effective-history.ts); a read it cannot answer goes to Sessions.
 */
export function installPathCache(session: PathSession, paths: PathCache): void {
  const sdk = {
    stats: session.getHistoryRowStats.bind(session),
    history: session.getHistory.bind(session),
    recent: session.getRecentHistory.bind(session)
  };
  async function read(leafId: string | null | undefined) {
    if (!paths.serves()) return null;
    const records = await session.getCompactions();
    const found = paths.stats(session.sessionId, leafId, records);
    return found && { ...found, records };
  }
  async function hydrate(rows: readonly SessionRowStat[], records: readonly StoredCompaction[], signal?: AbortSignal) {
    const messages: SessionMessage[] = [];
    for (const part of segments(rows.map((row) => row.id), records)) {
      signal?.throwIfAborted();
      if ("record" in part) {
        messages.push({ id: `${OVERLAY}${part.record.id}`, role: "assistant", parts: [{ type: "text", text: part.record.summary }], createdAt: new Date() });
        continue;
      }
      const message = await session.getMessage(part.id);
      if (message) messages.push(message);
    }
    return messages;
  }
  session.getHistoryRowStats = async (leafId) => (await read(leafId))?.rows ?? sdk.stats(leafId);
  session.getHistory = async (leafIdOrOptions?: string | null | HistoryReadOptions) => {
    const options: HistoryReadOptions = leafIdOrOptions && typeof leafIdOrOptions === "object"
      ? leafIdOrOptions : { leafId: leafIdOrOptions ?? undefined };
    const found = await read(options.leafId);
    if (!found) return sdk.history(options);
    const messages = await hydrate(found.rows, found.records, options.signal);
    return options.newestFirst ? messages.reverse() : messages;
  };
  session.getRecentHistory = async (maxContentBytes: number, options?: number | Pick<HistoryReadOptions, "leafId">): Promise<RecentHistoryResult> => {
    const leafId = typeof options === "object" ? options.leafId : undefined;
    const found = await read(leafId);
    if (!found) return sdk.recent(maxContentBytes, typeof options === "object" ? options : undefined);
    const stats = found.rows;
    if (!stats.length) return { messages: [], truncated: false, totalContentBytes: 0 };
    const totalContentBytes = stats.reduce((sum, row) => sum + row.bytes, 0);
    let start = stats.length - 1;
    let used = stats[start].bytes;
    while (start > 0 && used + stats[start - 1].bytes <= maxContentBytes) used += stats[--start].bytes;
    const messages = await hydrate(stats.slice(start), found.records);
    return { messages, truncated: start > 0 || found.cut, totalContentBytes };
  };
}
