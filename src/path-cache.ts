import type { ThinkSession } from "@cloudflare/think";
import type { HistoryReadOptions, RecentHistoryResult, SessionMessage, SessionRowStat, StoredCompaction } from "agents/sessions";
import type { Sql } from "./sticker-store";

// Sessions walks the branch from its leaf to the root on every history read, and Cloudflare bills every row that walk
// touches: about five per message. A long conversation so read its whole length on each wake and each web page
// refresh, against the Free plan's 5 million rows a day. This keeps the walk in one stored row and next time walks
// only the messages added since. A trigger marks the saved walk stale in the same transaction as any update or
// deletion of a message it covers. What the reads return is what Sessions (agents 0.30.1) returns.

// Pinned Sessions walk ceiling: the root row is depth 0, so a walk returns at most 10,001 rows.
const MAX_DEPTH = 10_000;
// The newest messages stay out of the saved walk: a reply is rewritten or taken back there.
const KEEP_FRESH = 32;
// Not back at the saved walk after this many rows: walk the whole branch again.
const SUFFIX_MAX = 512;
// A stored value holds at most 2 MB; a longer walk is kept in memory only.
const MAX_SAVED_CHARS = 1_800_000;
const OVERLAY = "compaction_";

type Walked = { id: string; role: string; bytes: number; tokenEstimate: number; seq: number };
type Saved = { leafId: string; walked: Walked[]; oldestParent: string | null };
type Found = { leafId: string; rows: SessionRowStat[]; complete: boolean; walked: number; oldestParent: string | null };

export class PathCache {
  #ready = new Set<string>();
  #memory = new Map<string, Saved>();
  #last = new Map<string, { leafId: string; complete: boolean }>();

  constructor(private readonly sql: Sql) {}

  private ensure(sessionId: string): void {
    if (this.#ready.has(sessionId)) return;
    this.sql`CREATE TABLE IF NOT EXISTS res_path_cache (session_id TEXT PRIMARY KEY, leaf_id TEXT NOT NULL,
      leaf_seq INTEGER NOT NULL, oldest_parent TEXT, walked TEXT NOT NULL, stale INTEGER NOT NULL DEFAULT 0)`;
    // Sessions finds the newest message by seq once per wake; without an index that reads every message.
    this.sql`CREATE INDEX IF NOT EXISTS res_session_messages_seq ON cf_agents_session_messages (session_id, seq)`;
    this.sql`CREATE TRIGGER IF NOT EXISTS res_path_cache_update AFTER UPDATE ON cf_agents_session_messages
      WHEN OLD.seq <= (SELECT leaf_seq FROM res_path_cache WHERE session_id = OLD.session_id)
      BEGIN UPDATE res_path_cache SET stale = 1 WHERE session_id = OLD.session_id; END`;
    this.sql`CREATE TRIGGER IF NOT EXISTS res_path_cache_delete AFTER DELETE ON cf_agents_session_messages
      WHEN OLD.seq <= (SELECT leaf_seq FROM res_path_cache WHERE session_id = OLD.session_id)
      BEGIN UPDATE res_path_cache SET stale = 1 WHERE session_id = OLD.session_id; END`;
    this.#ready.add(sessionId);
  }

  /** The rows Session.getHistoryRowStats() returns, or null to ask Sessions itself. */
  stats(sessionId: string, leafId: string | null | undefined, compactionIds: readonly string[]): Found | null {
    this.ensure(sessionId);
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

  /** Whether the branch from this leaf reaches its root within the Sessions walk, if the last walk was from it. */
  complete(sessionId: string, leafId: string): boolean | undefined {
    const last = this.#last.get(sessionId);
    return last?.leafId === leafId ? last.complete : undefined;
  }

  private saved(sessionId: string): Saved | null {
    const [head] = this.sql<{ leaf_id: string; stale: number }>`SELECT leaf_id, stale FROM res_path_cache WHERE session_id = ${sessionId}`;
    if (!head || head.stale) {
      this.#memory.delete(sessionId);
      return null;
    }
    const memory = this.#memory.get(sessionId);
    if (memory?.leafId === head.leaf_id) return memory;
    const [row] = this.sql<{ leaf_id: string; oldest_parent: string | null; walked: string }>`
      SELECT leaf_id, oldest_parent, walked FROM res_path_cache WHERE session_id = ${sessionId}`;
    if (!row) return null;
    const walked = (JSON.parse(row.walked) as [string, string, number, number][])
      .map(([id, role, bytes, tokenEstimate]) => ({ id, role, bytes, tokenEstimate, seq: 0 }));
    const loaded = { leafId: row.leaf_id, oldestParent: row.oldest_parent, walked };
    this.#memory.set(sessionId, loaded);
    return loaded;
  }

  private save(sessionId: string, walked: Walked[], oldestParent: string | null): void {
    const end = walked.length - 1 - KEEP_FRESH;
    // Rows loaded from the saved walk carry no seq; the saved leaf moves only onto a freshly walked row.
    if (end < 0 || !walked[end].seq) return;
    const kept = walked.slice(0, end + 1);
    const text = JSON.stringify(kept.map((row) => [row.id, row.role, row.bytes, row.tokenEstimate]));
    if (text.length > MAX_SAVED_CHARS) return;
    this.sql`INSERT OR REPLACE INTO res_path_cache (session_id, leaf_id, leaf_seq, oldest_parent, walked, stale)
      VALUES (${sessionId}, ${kept[end].id}, ${kept[end].seq}, ${oldestParent}, ${text}, 0)`;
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
