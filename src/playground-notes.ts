// What happened in a play package or a playground work, kept beside it and not in Aelios: its moments and its doings.
// When the thing goes, a few of them can be kept as mementos in Aelios' formal memory, chosen by the user.
import { type AeliosConfig, keepMoment } from "./aelios";
import { MAX_NOTES_PER_PACKAGE, noteText } from "./playground";
import type { Sql } from "./sticker-store";

/** A moment is worth keeping; an event is what went on; played is what the resident did when a work asked it, played:<id> what a guest did (play-guests.ts). */
export type NoteKind = "moment" | "event" | "played" | `played:${string}`;
type NoteRow = { id: string; package_id: string; kind: string; content: string; created_at: number };
export type Memento = { id: string; kind: string; content: string; createdAt: number };

export class PlaygroundNotes {
  constructor(private readonly sql: Sql, private readonly now: () => number) {
    sql`CREATE TABLE IF NOT EXISTS playground_notes (
      id TEXT PRIMARY KEY,
      package_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`;
    sql`CREATE INDEX IF NOT EXISTS playground_notes_by_package ON playground_notes (package_id, created_at)`;
  }

  /** Whether there was anything to keep. The oldest go when a package has MAX_NOTES_PER_PACKAGE. */
  add(owner: string, kind: NoteKind, content: string): boolean {
    const text = noteText(content);
    if (!text) return false;
    this.sql`INSERT INTO playground_notes (id, package_id, kind, content, created_at)
      VALUES (${`n_${crypto.randomUUID()}`}, ${owner}, ${kind}, ${text}, ${this.now()})`;
    this.sql`DELETE FROM playground_notes WHERE package_id = ${owner} AND id NOT IN (
      SELECT id FROM playground_notes WHERE package_id = ${owner} ORDER BY created_at DESC, rowid DESC LIMIT ${MAX_NOTES_PER_PACKAGE}
    )`;
    return true;
  }

  /** The newest ones after a time, newest first. */
  recent(owner: string, limit: number, after = 0): NoteRow[] {
    return this.sql<NoteRow>`SELECT * FROM playground_notes WHERE package_id = ${owner} AND created_at > ${after}
      ORDER BY created_at DESC, rowid DESC LIMIT ${limit}`;
  }

  count(owner: string, kind?: NoteKind): number {
    const rows = kind
      ? this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM playground_notes WHERE package_id = ${owner} AND kind = ${kind}`
      : this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM playground_notes WHERE package_id = ${owner}`;
    return rows[0]?.n ?? 0;
  }

  /** What is offered to keep before it goes: the moments first, then the newest doings. */
  mementos(owner: string): Memento[] {
    return this.sql<NoteRow>`SELECT * FROM playground_notes WHERE package_id = ${owner} AND kind NOT LIKE 'played%'
      ORDER BY CASE kind WHEN 'moment' THEN 0 ELSE 1 END, created_at DESC LIMIT 100`
      .map((note) => ({ id: note.id, kind: note.kind, content: note.content, createdAt: note.created_at }));
  }

  /** The chosen ones, or why they cannot be kept. Nothing is written yet. */
  chosen(owner: string, ids: readonly string[], aelios: AeliosConfig | null): NoteRow[] | { error: string } {
    const wanted = [...new Set(ids.map(String))].slice(0, 50);
    const all = this.sql<NoteRow>`SELECT * FROM playground_notes WHERE package_id = ${owner}`;
    const found = wanted.map((id) => all.find((note) => note.id === id));
    if (found.some((note) => !note)) return { error: "勾选的记录不属于此玩法包" };
    if (found.length && !aelios) return { error: "未连接 Aelios，无法保存记录。可取消勾选后卸载" };
    return found as NoteRow[];
  }

  /** Writes the chosen ones to Aelios. One written twice is kept once: each has its own source key. */
  async keep(owner: string, chosen: readonly NoteRow[], aelios: AeliosConfig | null): Promise<{ kept: number } | { error: string }> {
    let kept = 0;
    for (const note of aelios ? chosen : []) {
      if ((await keepMoment(aelios!, note.content, undefined, `playground:${owner}:${note.id}`)) === null) {
        return { error: `记录存入长期记忆失败${kept ? `，前 ${kept} 条已经存进 Aelios 了，重试不会重复` : ""}。玩法包未卸载，请稍后重试` };
      }
      kept += 1;
    }
    return { kept };
  }

  remove(owner: string): void {
    this.sql`DELETE FROM playground_notes WHERE package_id = ${owner}`;
  }
}
