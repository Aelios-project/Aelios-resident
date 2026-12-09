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
// every read walks the whole branch. When this code's own walk fails, Sessions answers for a while.

/** The longest branch walked. Past it the newest letter stands in for everything before its end. */
export const PATH_CEILING = 100_000;
/** How far Sessions itself walks back (agents 0.30.1), which is what a read gets when this code's walk failed. */
export const SESSIONS_CEILING = 10_000;
// The newest messages stay out of the saved walk: a reply is rewritten or taken back there.
const KEEP_FRESH = 32;
// Not back at the saved walk after this many rows: walk the whole branch again.
const SUFFIX_MAX = 512;
// A whole walk asks for this many rows at a time.
const WALK_CHUNK = 10_000;
// The saved walk is split into rows of about this size; a stored value holds at most 2 MB.
const PART_BYTES = 256 * 1024;
const MAX_ROW_BYTES = 64 * 1024;
// After a failure, how long before saving, or walking at all, is tried again.
const RETRY_MS = 5 * 60_000;
// The saved rows' shape. A row of another shape is ignored and replaced.
const FORMAT = 2;
const OVERLAY = "compaction_";
const TRIGGERS = ["res_path_saved_update", "res_path_saved_delete"];
const INDEX = "res_session_messages_seq";

type Walked = { id: string; role: string; bytes: number; tokenEstimate: number; seq: number };
/**
 * How a walk ended: at the root; at PATH_CEILING with more before it; at a parent that is not stored; or at a
 * message it had walked already. Kept with the saved walk, not inferred from its length.
 */
type Ending = "root" | "cut" | "missing" | "cycle";
type Walk = { rows: Walked[]; oldestParent: string | null; ending: Ending };
type Saved = Walk & { leafId: string; parts: number };
type Found = { rows: SessionRowStat[]; complete: boolean; truncated: boolean };
type Options = { transaction?: (work: () => void) => void; now?: () => number };

const ENDINGS: readonly string[] = ["root", "cut", "missing", "cycle"];
const kind = (error: unknown) => ({ error: error instanceof Error ? error.name : typeof error });
const encoder = new TextEncoder();

export class PathCache {
  #ready = false;
  // When saving the walk last failed (every read walks the whole branch), and when the walk itself last failed
  // (Sessions answers). Both are tried again after RETRY_MS.
  #savingFailedAt = Number.NEGATIVE_INFINITY;
  #brokenAt = Number.NEGATIVE_INFINITY;
  #exact = 0;
  #verify = false;
  #memory = new Map<string, Saved>();
  // Whether the branch ending at a leaf (or at its last visible row) reaches its root, per session, for a few leaves.
  #complete = new Map<string, Map<string, boolean>>();
  private readonly transaction: (work: () => void) => void;
  private readonly now: () => number;

  constructor(private readonly sql: Sql, private readonly saving: () => boolean = () => true, options: Options = {}) {
    this.transaction = options.transaction ?? ((work) => work());
    this.now = options.now ?? (() => Date.now());
  }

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

  private broken(): boolean {
    return this.now() - this.#brokenAt < RETRY_MS;
  }

  /** False for a while after this code's own walk failed: Sessions answers the reads then. */
  serves(): boolean {
    return !this.broken();
  }

  /** How far back the reads reach now: PATH_CEILING, or Sessions' own limit while it answers. */
  longest(): number {
    return this.broken() ? SESSIONS_CEILING : PATH_CEILING;
  }

  private ensure(): void {
    if (this.#ready) return;
    this.sql`CREATE TABLE IF NOT EXISTS res_path_saved (session_id TEXT PRIMARY KEY, format INTEGER NOT NULL,
      leaf_id TEXT NOT NULL, max_seq INTEGER NOT NULL, oldest_parent TEXT, ending TEXT NOT NULL, parts INTEGER NOT NULL,
      rows INTEGER NOT NULL)`;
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
    return this.attempt((saving) => this.read(sessionId, leafId, records, saving));
  }

  /**
   * The ids and seq of the branch ending at leafId (default: the newest message), root first, as far as PATH_CEILING:
   * every message on it, the ones letters folded and hidden rows included. null when this code's walk failed.
   */
  branch(sessionId: string, leafId?: string | null): { id: string; seq: number }[] | null {
    return this.attempt((saving) => this.walkBranch(sessionId, leafId, saving).rows);
  }

  /**
   * Metadata-only length and root-reachability of the branch ending at leafId (default: the newest message).
   * null when this code's walk failed.
   */
  branchMeta(sessionId: string, leafId?: string | null): { length: number; complete: boolean } | null {
    return this.attempt((saving) => {
      const walked = this.walkBranch(sessionId, leafId, saving);
      return { length: walked.rows.length, complete: walked.complete };
    });
  }

  private walkBranch(sessionId: string, leafId: string | null | undefined, saving: boolean): { rows: { id: string; seq: number }[]; complete: boolean } {
    const leaf = leafId || this.newest(sessionId);
    if (!leaf) return { rows: [], complete: true };
    if (saving) {
      if (!leafId) {
        const walk = this.walked(sessionId, leaf, true, true);
        return { rows: walk.rows, complete: walk.ending === "root" };
      }
      this.ensure();
      const saved = this.saved(sessionId);
      if (saved && !(this.#exact && this.#verify)) {
        const suffix = this.ids(sessionId, leaf, SUFFIX_MAX, saved.leafId);
        if (suffix.rows[0]?.id === saved.leafId) {
          const rows = [...saved.rows, ...suffix.rows.slice(1)];
          if (rows.length <= PATH_CEILING + 1) {
            return { rows, complete: saved.ending === "root" };
          }
          return { rows: rows.slice(rows.length - (PATH_CEILING + 1)), complete: false };
        }
      }
    }
    // Not saved (or an explicit leaf outside the saved tail): walk the ids alone, at a fifth of the rows.
    const walk = this.whole(sessionId, leaf, (from, depth) => this.ids(sessionId, from, depth));
    return { rows: walk.rows, complete: walk.ending === "root" && (!leafId || walk.rows.length > 0) };
  }

  private attempt<T>(work: (saving: boolean) => T): T | null {
    if (this.broken()) return null;
    if (this.saving() && this.now() - this.#savingFailedAt >= RETRY_MS) {
      try {
        return work(true);
      } catch (error) {
        this.#savingFailedAt = this.now();
        this.#ready = false;
        this.#memory.clear();
        console.error("path cache: saving the walk failed; walking the whole branch on each read, trying again in 5 minutes", kind(error));
      }
    }
    try {
      return work(false);
    } catch (error) {
      this.#brokenAt = this.now();
      this.#complete.clear();
      console.error("path cache: the walk failed; Sessions answers, 10,000 messages back at most, trying again in 5 minutes", kind(error));
      return null;
    }
  }

  /** Whether the branch a recent read walked to this leaf reaches its root; undefined if none did. */
  complete(sessionId: string, leafId: string): boolean | undefined {
    return this.#complete.get(sessionId)?.get(leafId);
  }

  private remember(sessionId: string, ids: readonly (string | null)[], complete: boolean): void {
    const known = this.#complete.get(sessionId) ?? new Map<string, boolean>();
    this.#complete.set(sessionId, known);
    for (const id of ids) {
      if (id === null) continue;
      known.delete(id);
      known.set(id, complete);
    }
    while (known.size > 16) known.delete(known.keys().next().value!);
  }

  private newest(sessionId: string): string | undefined {
    return this.sql<{ id: string }>`SELECT id FROM cf_agents_session_messages WHERE session_id = ${sessionId} ORDER BY seq DESC LIMIT 1`[0]?.id;
  }

  private read(sessionId: string, leafId: string | null | undefined, records: readonly StoredCompaction[], saving: boolean): Found | null {
    const leaf = leafId || this.newest(sessionId);
    if (!leaf) return null;
    const walk = this.walked(sessionId, leaf, saving, !leafId);
    if (!walk.rows.length) return null;
    const hidden = new Set(records.map((record) => `${OVERLAY}${record.id}`));
    let visible = hidden.size ? walk.rows.filter((row) => !hidden.has(row.id)) : walk.rows;
    let bridged = false;
    if (walk.ending === "cut") ({ rows: visible, bridged } = this.bridge(sessionId, visible, records));
    const rows = visible.map(({ id, role, bytes, tokenEstimate }) => ({ id, role, bytes, tokenEstimate }));
    const complete = walk.ending === "root" || bridged;
    this.remember(sessionId, [leaf, rows.at(-1)?.id ?? null], complete);
    return { rows, complete, truncated: walk.ending === "cut" && !bridged };
  }

  /** The branch ending at leaf, from the saved walk when saving. current: the leaf is the newest message. */
  private walked(sessionId: string, leaf: string, saving: boolean, current: boolean): Walk {
    if (saving) this.ensure();
    const saved = saving ? this.saved(sessionId) : null;
    let walk: Walk | null = null;
    let extended = false;
    if (saved) {
      const suffix = this.walk(sessionId, leaf, SUFFIX_MAX, saved.leafId);
      if (suffix.rows[0]?.id === saved.leafId) {
        walk = { rows: [...saved.rows, ...suffix.rows.slice(1)], oldestParent: saved.oldestParent, ending: saved.ending };
        extended = true;
        if (walk.rows.length > PATH_CEILING + 1) {
          // Past the ceiling every part starts somewhere else, so all of them are written again (every
          // 2 * KEEP_FRESH messages).
          const cut = walk.rows.length - (PATH_CEILING + 1);
          walk = { rows: walk.rows.slice(cut), oldestParent: walk.rows[cut - 1].id, ending: "cut" };
          extended = false;
        }
        if (this.#exact && this.#verify) {
          this.#verify = false;
          if (!this.matches(sessionId, leaf, walk)) {
            console.error("path cache: the saved walk did not match the branch; walking it again");
            this.sql`DELETE FROM res_path_saved WHERE session_id = ${sessionId}`;
            this.#memory.delete(sessionId);
            walk = null;
            extended = false;
          }
        }
      }
    }
    const full = !walk;
    if (!walk) {
      walk = this.whole(sessionId, leaf, (from, depth) => this.walk(sessionId, from, depth, ""));
      if (this.#exact) this.#verify = false;
    }
    const savedAt = saved ? walk.rows.findLastIndex((row) => row.id === saved.leafId) : -1;
    if (saving && current && walk.rows.length && (full || walk.rows.length - 1 - savedAt > 2 * KEEP_FRESH)) {
      this.save(sessionId, walk, extended ? saved : null);
    }
    return walk;
  }

  /**
   * Past the ceiling the first message, where the letters start, is not walked, so no letter would apply and the
   * model would get raw history up to its byte budget. The newest letter that ends among the walked rows stands in
   * for everything before its end: its first message, then the walk from its last. When that first message is a
   * root, the letter covers everything before its end and the view is whole: a new letter can be written on it, and
   * it starts there too, so the next read stands it in instead.
   */
  private bridge(sessionId: string, rows: Walked[], records: readonly StoredCompaction[]): { rows: Walked[]; bridged: boolean } {
    const at = new Map(rows.map((row, index) => [row.id, index]));
    let end = -1;
    let from = "";
    for (const record of records) {
      const index = at.get(record.toMessageId);
      if (index === undefined || at.has(record.fromMessageId) || index < end) continue;
      end = index;
      from = record.fromMessageId;
    }
    if (end < 0) return { rows, bridged: false };
    const [first] = this.sql<Walked & { root: number }>`SELECT id, role, 0 AS bytes, token_estimate AS tokenEstimate, seq,
      parent_id IS NULL AS root FROM cf_agents_session_messages WHERE session_id = ${sessionId} AND id = ${from}`;
    if (!first) return { rows, bridged: false };
    const { root, ...standIn } = first;
    return { rows: [standIn, ...rows.slice(end)], bridged: Boolean(root) };
  }

  /** A walk of the ids alone, from the leaf: the same rows and the same end as the walk given. */
  private matches(sessionId: string, leafId: string, walk: Walk): boolean {
    const found = this.whole(sessionId, leafId, (from, depth) => this.ids(sessionId, from, depth));
    return found.rows.length === walk.rows.length && found.oldestParent === walk.oldestParent && found.ending === walk.ending
      && found.rows.every((row, index) => row.id === walk.rows[index].id);
  }

  /** Root → leaf ids and seq of the branch ending at leafId, at most depth + 1 of them, stopping at stopId if given. */
  private ids(sessionId: string, leafId: string, depth: number, stopId = "") {
    const rows = this.sql<{ id: string; seq: number; parent: string | null; depth: number }>`
      WITH RECURSIVE path(id, parent_id, seq, depth) AS (
        SELECT id, parent_id, seq, 0 FROM cf_agents_session_messages
        WHERE session_id = ${sessionId} AND id = ${leafId}
        UNION ALL
        SELECT m.id, m.parent_id, m.seq, p.depth + 1 FROM cf_agents_session_messages m
        JOIN path p ON m.id = p.parent_id
        WHERE m.session_id = ${sessionId} AND p.depth < ${depth} AND p.id != ${stopId}
      )
      SELECT id, parent_id AS parent, seq, depth FROM path`;
    // Sorted here, not in SQL: SQLite's sort is billed as more rows read.
    rows.sort((a, b) => b.depth - a.depth);
    return { rows, oldestParent: rows[0]?.parent ?? null };
  }

  private exists(sessionId: string, id: string): boolean {
    return this.sql`SELECT 1 FROM cf_agents_session_messages WHERE session_id = ${sessionId} AND id = ${id}`.length > 0;
  }

  /**
   * The branch from a leaf as far as PATH_CEILING, root first, walked WALK_CHUNK rows at a time: a branch of
   * PATH_CEILING messages is never one query's result in memory at once. A cycle stops the walk at the first message
   * it reaches again. walk(from, depth) returns at most depth + 1 rows, root first, and the parent of the first.
   */
  private whole<T extends { id: string }>(sessionId: string, leafId: string,
    walk: (from: string, depth: number) => { rows: T[]; oldestParent: string | null }): { rows: T[]; oldestParent: string | null; ending: Ending } {
    const chunks: T[][] = [];
    const seen = new Set<string>();
    let next: string | null = leafId;
    let total = 0;
    let oldestParent: string | null = null;
    while (next !== null && total < PATH_CEILING + 1) {
      const take = Math.min(PATH_CEILING + 1 - total, WALK_CHUNK);
      const chunk = walk(next, take - 1);
      if (!chunk.rows.length) break;
      // Leaf to root: the first id seen twice closes a cycle.
      for (let index = chunk.rows.length - 1; index >= 0; index--) {
        const id = chunk.rows[index].id;
        if (seen.has(id)) {
          chunks.unshift(chunk.rows.slice(index + 1));
          return { rows: chunks.flat(), oldestParent: id, ending: "cycle" };
        }
        seen.add(id);
      }
      chunks.unshift(chunk.rows);
      total += chunk.rows.length;
      oldestParent = next = chunk.oldestParent;
      // Fewer than asked: the root, or a parent that is not there.
      if (chunk.rows.length < take) break;
    }
    const rows = chunks.flat();
    const ending: Ending = oldestParent === null ? "root"
      : rows.length === PATH_CEILING + 1 && this.exists(sessionId, oldestParent) ? "cut" : "missing";
    return { rows, oldestParent, ending };
  }

  private saved(sessionId: string): Saved | null {
    const [head] = this.sql<{ leaf_id: string; format: number; parts: number; rows: number; oldest_parent: string | null; ending: string; stale: number }>`
      SELECT leaf_id, format, parts, rows, oldest_parent, ending,
      EXISTS (SELECT 1 FROM res_path_stale WHERE session_id = ${sessionId}) AS stale FROM res_path_saved WHERE session_id = ${sessionId}`;
    // A missing parent stored since is no trigger's business: look for it.
    if (!head || head.stale || head.format !== FORMAT || !ENDINGS.includes(head.ending)
      || (head.ending === "missing" && head.oldest_parent !== null && this.exists(sessionId, head.oldest_parent))) {
      this.#memory.delete(sessionId);
      return null;
    }
    const memory = this.#memory.get(sessionId);
    if (memory?.leafId === head.leaf_id && memory.parts === head.parts && memory.rows.length === head.rows) return memory;
    const parts = this.sql<{ part: number; walked: string }>`
      SELECT part, walked FROM res_path_part WHERE session_id = ${sessionId} ORDER BY part`;
    const loaded = parseWalk(head.leaf_id, head.oldest_parent, head.ending as Ending, head.parts, head.rows, parts);
    // Rows that do not read back are replaced by the next whole walk.
    if (!loaded) return null;
    this.#memory.set(sessionId, loaded);
    return loaded;
  }

  /** previous: the saved walk this one extends, whose full parts are stored already and stay as they are. */
  private save(sessionId: string, walk: Walk, previous: Saved | null): void {
    const end = walk.rows.length - 1 - KEEP_FRESH;
    if (end < 0) return;
    const kept = walk.rows.slice(0, end + 1);
    const parts: string[] = [];
    let part: string[] = [];
    let size = 0;
    for (const row of kept) {
      const text = JSON.stringify([row.id, row.role, row.bytes, row.tokenEstimate, row.seq]);
      const bytes = encoder.encode(text).byteLength + 1;
      if (bytes > MAX_ROW_BYTES) throw new RangeError("a message id is too long to save");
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
    // One transaction: a head never points at parts half written.
    this.transaction(() => {
      for (let index = unchanged; index < parts.length; index++) {
        this.sql`INSERT OR REPLACE INTO res_path_part (session_id, part, walked) VALUES (${sessionId}, ${index}, ${parts[index]})`;
      }
      this.sql`DELETE FROM res_path_part WHERE session_id = ${sessionId} AND part >= ${parts.length}`;
      this.sql`INSERT OR REPLACE INTO res_path_saved (session_id, format, leaf_id, max_seq, oldest_parent, ending, parts, rows)
        VALUES (${sessionId}, ${FORMAT}, ${kept[end].id}, ${maxSeq}, ${walk.oldestParent}, ${walk.ending}, ${parts.length}, ${kept.length})`;
      this.sql`DELETE FROM res_path_stale WHERE session_id = ${sessionId}`;
    });
    this.#memory.set(sessionId, { leafId: kept[end].id, oldestParent: walk.oldestParent, ending: walk.ending, rows: kept, parts: parts.length });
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

function parseWalk(leafId: string, oldestParent: string | null, ending: Ending, count: number, total: number,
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
    return walked.length === total && walked.at(-1)?.id === leafId ? { leafId, oldestParent, ending, rows: walked, parts: count } : null;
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
const branches = new WeakMap<object, PathCache>();

/**
 * The ids and seq of the session's branch ending at leafId (default: newest), root first, as far as PATH_CEILING,
 * every message on it included; null when no PathCache serves this session (then walk it some other way).
 */
export function walkedBranch(session: { sessionId: string }, leafId?: string | null): { id: string; seq: number }[] | null {
  return branches.get(session)?.branch(session.sessionId, leafId) ?? null;
}

/**
 * Length and root-reachability of the session's branch ending at leafId (default: newest);
 * undefined when no PathCache is installed on this session, null when its walk failed.
 */
export function walkedBranchMeta(
  session: { sessionId: string },
  leafId?: string | null
): { length: number; complete: boolean } | null | undefined {
  const cache = branches.get(session);
  return cache ? cache.branchMeta(session.sessionId, leafId) : undefined;
}

/** The current branch, root first; when the resident's own walk failed, walked as far back as Sessions reads. */
export function branchIds(sql: Sql, session: { sessionId: string }): { id: string; seq: number }[] {
  const walked = walkedBranch(session);
  if (walked) return walked;
  const rows = sql<{ id: string; seq: number; depth: number }>`
    WITH RECURSIVE path(id, depth) AS (
      SELECT id, 0 FROM cf_agents_session_messages WHERE session_id = ${session.sessionId}
        AND seq = (SELECT MAX(seq) FROM cf_agents_session_messages WHERE session_id = ${session.sessionId})
      UNION ALL
      SELECT m.parent_id, p.depth + 1 FROM path p JOIN cf_agents_session_messages m ON m.session_id = ${session.sessionId} AND m.id = p.id
      WHERE m.parent_id IS NOT NULL AND p.depth < ${SESSIONS_CEILING}
    )
    SELECT p.id, m.seq, p.depth FROM path p JOIN cf_agents_session_messages m ON m.session_id = ${session.sessionId} AND m.id = p.id`;
  return rows.sort((a, b) => b.depth - a.depth);
}

export function installPathCache(session: PathSession, paths: PathCache): void {
  branches.set(session, paths);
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
    return { messages, truncated: start > 0 || found.truncated, totalContentBytes };
  };
}
