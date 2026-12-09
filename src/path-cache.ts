import type { ThinkSession } from "@cloudflare/think";
import type { HistoryReadOptions, RecentHistoryResult, SessionMessage, SessionRowStat, StoredCompaction } from "agents/sessions";
import type { Sql } from "./sticker-store";

// Sessions walks the branch from its leaf to the root on every history read, and Cloudflare bills every row that walk
// touches: about five per message. A long conversation so read its whole length on each wake and each web page
// refresh, against the Free plan's 5 million rows a day. This keeps the walk in one stored row and next time walks
// only the messages added since. A trigger marks the saved walk stale in the same transaction as any update or
// deletion of a message it covers. What the reads return is what Sessions (agents 0.30.1) returns; anything that
// goes wrong here, and every read while a letter is written, goes to Sessions itself. PATH_CACHE=off turns it off.

// Pinned Sessions walk ceiling: the root row is depth 0, so a walk returns at most 10,001 rows.
const MAX_DEPTH = 10_000;
// The newest messages stay out of the saved walk: a reply is rewritten or taken back there.
const KEEP_FRESH = 32;
// Not back at the saved walk after this many rows: walk the whole branch again.
const SUFFIX_MAX = 512;
// A stored value holds at most 2 MB; a longer walk is kept in memory only.
const MAX_SAVED_BYTES = 1_800_000;
// The saved row's shape. A row of another shape is ignored and replaced.
const FORMAT = 1;
const OVERLAY = "compaction_";
const TRIGGERS = ["res_path_walk_update", "res_path_walk_delete"];
const INDEX = "res_session_messages_seq";

type Walked = { id: string; role: string; bytes: number; tokenEstimate: number; seq: number };
type Saved = { leafId: string; walked: Walked[]; oldestParent: string | null };
type Found = { leafId: string; rows: SessionRowStat[]; complete: boolean; walked: number; oldestParent: string | null };

const kind = (error: unknown) => ({ error: error instanceof Error ? error.name : typeof error });
const encoder = new TextEncoder();

export class PathCache {
  #ready = false;
  #failed = false;
  #tooLong = false;
  #exact = 0;
  #memory = new Map<string, Saved>();
  #last = new Map<string, { leafId: string; complete: boolean }>();

  constructor(private readonly sql: Sql, private readonly enabled: () => boolean = () => true) {}

  /** Run work with every read going to Sessions itself: what a letter folds is permanent. */
  async exact<T>(work: () => Promise<T>): Promise<T> {
    this.#exact++;
    try {
      return await work();
    } finally {
      this.#exact--;
    }
  }

  private on(): boolean {
    return !this.#failed && this.#exact === 0 && this.enabled();
  }

  private ensure(): void {
    if (this.#ready) return;
    this.sql`CREATE TABLE IF NOT EXISTS res_path_walk (session_id TEXT PRIMARY KEY, format INTEGER NOT NULL,
      leaf_id TEXT NOT NULL, max_seq INTEGER NOT NULL, oldest_parent TEXT, walked TEXT NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS res_path_stale (session_id TEXT PRIMARY KEY)`;
    const present = new Set(this.sql<{ name: string }>`SELECT name FROM sqlite_master
      WHERE name IN (${TRIGGERS[0]}, ${TRIGGERS[1]}, ${INDEX})`.map((row) => row.name));
    if (!TRIGGERS.every((name) => present.has(name))) {
      // No trigger watched the messages (first start, or the table was rebuilt): nothing saved can be trusted.
      this.sql`DELETE FROM res_path_walk`;
      this.sql`DELETE FROM res_path_stale`;
      this.sql`DROP TRIGGER IF EXISTS res_path_cache_update`;
      this.sql`DROP TRIGGER IF EXISTS res_path_cache_delete`;
      this.sql`DROP TABLE IF EXISTS res_path_cache`;
      this.sql`CREATE TRIGGER IF NOT EXISTS res_path_walk_update AFTER UPDATE ON cf_agents_session_messages
        WHEN OLD.seq <= (SELECT max_seq FROM res_path_walk WHERE session_id = OLD.session_id)
        BEGIN INSERT OR IGNORE INTO res_path_stale (session_id) VALUES (OLD.session_id); END`;
      this.sql`CREATE TRIGGER IF NOT EXISTS res_path_walk_delete AFTER DELETE ON cf_agents_session_messages
        WHEN OLD.seq <= (SELECT max_seq FROM res_path_walk WHERE session_id = OLD.session_id)
        BEGIN INSERT OR IGNORE INTO res_path_stale (session_id) VALUES (OLD.session_id); END`;
    }
    // Sessions finds the newest message by seq once per wake; without an index that reads every message.
    if (!present.has(INDEX)) this.sql`CREATE INDEX IF NOT EXISTS res_session_messages_seq ON cf_agents_session_messages (session_id, seq)`;
    this.#ready = true;
  }

  /** The rows Session.getHistoryRowStats() returns, or null to ask Sessions itself. */
  stats(sessionId: string, leafId: string | null | undefined, compactionIds: readonly string[]): Found | null {
    if (!this.on()) return null;
    try {
      return this.cachedStats(sessionId, leafId, compactionIds);
    } catch (error) {
      this.#failed = true;
      this.#memory.clear();
      this.#last.clear();
      console.error("path cache: off until the next start, reading through Sessions", kind(error));
      return null;
    }
  }

  /** Whether the branch from this leaf reaches its root within the Sessions walk, if the last walk was from it. */
  complete(sessionId: string, leafId: string): boolean | undefined {
    if (!this.on()) return undefined;
    const last = this.#last.get(sessionId);
    return last?.leafId === leafId ? last.complete : undefined;
  }

  private cachedStats(sessionId: string, leafId: string | null | undefined, compactionIds: readonly string[]): Found | null {
    this.ensure();
    const current = !leafId;
    const leaf = current
      ? this.sql<{ id: string }>`SELECT id FROM cf_agents_session_messages WHERE session_id = ${sessionId} ORDER BY seq DESC LIMIT 1`[0]?.id
      : leafId;
    if (!leaf) return null;
    const saved = this.saved(sessionId);
    let walked: Walked[] | null = null;
    let oldestParent: string | null = null;
    let full = false;
    if (saved) {
      const suffix = this.walk(sessionId, leaf, SUFFIX_MAX, saved.leafId);
      if (suffix.rows[0]?.id === saved.leafId) {
        walked = [...saved.walked, ...suffix.rows.slice(1)];
        oldestParent = saved.oldestParent;
      }
    }
    if (!walked) {
      // Another branch's leaf is for Sessions to read; the saved walk follows the current branch.
      if (!current) return null;
      const all = this.walk(sessionId, leaf, MAX_DEPTH, "");
      if (!all.rows.length) return null;
      ({ rows: walked, oldestParent } = all);
      full = true;
    }
    if (walked.length > MAX_DEPTH + 1) {
      const cut = walked.length - (MAX_DEPTH + 1);
      oldestParent = walked[cut - 1].id;
      walked = walked.slice(cut);
    }
    // A missing parent is not the depth limit, and a cycle is no branch: such a walk is never saved.
    const sound = (rows: Walked[]) => (oldestParent === null || rows.length === MAX_DEPTH + 1) && new Set(rows.map((row) => row.id)).size === rows.length;
    const savedAt = saved ? walked.findLastIndex((row) => row.id === saved.leafId) : -1;
    if (current && (full || walked.length - 1 - savedAt > 2 * KEEP_FRESH) && sound(walked)) this.save(sessionId, walked, oldestParent);
    const hidden = new Set(compactionIds.map((id) => `${OVERLAY}${id}`));
    const rows = walked.filter((row) => !hidden.has(row.id)).map(({ id, role, bytes, tokenEstimate }) => ({ id, role, bytes, tokenEstimate }));
    const complete = oldestParent === null;
    this.#last.set(sessionId, { leafId: leaf, complete });
    return { leafId: leaf, rows, complete, walked: walked.length, oldestParent };
  }

  private saved(sessionId: string): Saved | null {
    const [head] = this.sql<{ leaf_id: string; format: number; stale: number }>`SELECT leaf_id, format,
      EXISTS (SELECT 1 FROM res_path_stale WHERE session_id = ${sessionId}) AS stale FROM res_path_walk WHERE session_id = ${sessionId}`;
    if (!head || head.stale || head.format !== FORMAT) {
      this.#memory.delete(sessionId);
      return null;
    }
    const memory = this.#memory.get(sessionId);
    if (memory?.leafId === head.leaf_id) return memory;
    const [row] = this.sql<{ leaf_id: string; oldest_parent: string | null; walked: string }>`
      SELECT leaf_id, oldest_parent, walked FROM res_path_walk WHERE session_id = ${sessionId}`;
    const loaded = row && parseWalk(row.leaf_id, row.oldest_parent, row.walked);
    // A row that does not read back is replaced by the next whole walk.
    if (!loaded) return null;
    this.#memory.set(sessionId, loaded);
    return loaded;
  }

  private save(sessionId: string, walked: Walked[], oldestParent: string | null): void {
    const end = walked.length - 1 - KEEP_FRESH;
    if (end < 0) return;
    const kept = walked.slice(0, end + 1);
    const text = JSON.stringify(kept.map((row) => [row.id, row.role, row.bytes, row.tokenEstimate, row.seq]));
    if (encoder.encode(text).byteLength > MAX_SAVED_BYTES) {
      if (!this.#tooLong) console.log("path cache: the branch is too long to save; walking it on every read");
      this.#tooLong = true;
      return;
    }
    // The trigger watches every message up to the newest saved one, whatever order their seq runs in.
    const maxSeq = kept.reduce((max, row) => Math.max(max, row.seq), 0);
    this.sql`INSERT OR REPLACE INTO res_path_walk (session_id, format, leaf_id, max_seq, oldest_parent, walked)
      VALUES (${sessionId}, ${FORMAT}, ${kept[end].id}, ${maxSeq}, ${oldestParent}, ${text})`;
    this.sql`DELETE FROM res_path_stale WHERE session_id = ${sessionId}`;
    this.#memory.set(sessionId, { leafId: kept[end].id, oldestParent, walked: kept });
  }

  /**
   * Root → leaf rows of the branch ending at leafId, at most depth + 1 of them, stopping early at stopId (included).
   * The same rows and byte count as the Sessions walk (agents 0.30.1 _pathRows), hidden overlay rows included.
   * CROSS JOIN keeps SQLite on the walked rows, not scanning every message through the seq index.
   */
  private walk(sessionId: string, leafId: string, depth: number, stopId: string) {
    const found = this.sql<Walked & { parent: string | null }>`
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
        am.token_estimate AS tokenEstimate
      FROM path CROSS JOIN cf_agents_session_messages am
        ON am.session_id = ${sessionId} AND am.id = path.id
      ORDER BY path.depth DESC`;
    return {
      rows: found.map(({ id, role, bytes, tokenEstimate, seq }) => ({ id, role, bytes, tokenEstimate, seq })),
      oldestParent: found[0]?.parent ?? null
    };
  }
}

function parseWalk(leafId: string, oldestParent: string | null, text: string): Saved | null {
  try {
    const rows: unknown = JSON.parse(text);
    if (!Array.isArray(rows) || !rows.length) return null;
    const walked: Walked[] = [];
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 5 || typeof row[0] !== "string" || typeof row[1] !== "string"
        || !row.slice(2).every((value) => Number.isSafeInteger(value))) return null;
      walked.push({ id: row[0], role: row[1], bytes: row[2], tokenEstimate: row[3], seq: row[4] });
    }
    return walked.at(-1)!.id === leafId ? { leafId, oldestParent, walked } : null;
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
 * Serve this session's row stats and history reads from the saved walk. Install before anything binds these
 * methods (effective-history.ts); a read the cache cannot answer goes to Sessions as before.
 */
export function installPathCache(session: PathSession, paths: PathCache): void {
  const sdk = {
    stats: session.getHistoryRowStats.bind(session),
    history: session.getHistory.bind(session),
    recent: session.getRecentHistory.bind(session)
  };
  async function read(leafId: string | null | undefined) {
    const records = await session.getCompactions();
    const found = paths.stats(session.sessionId, leafId, records.map((record) => record.id));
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
    const capped = found.walked > MAX_DEPTH && found.oldestParent !== null;
    return { messages, truncated: start > 0 || capped, totalContentBytes };
  };
}
