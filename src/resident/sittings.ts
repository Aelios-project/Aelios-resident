// A sitting: the time the two of them spend at one of the playground's works, from the first time something happens in
// it, or it asks the resident to play, until it is put away. The resident goes back to the chat with a note of what
// went on, written as itself (WorksService.wrapUp). What the page asks in between never goes into the chat: every move
// would wait its turn with their messages.
import type { UIMessage } from "ai";
import { withoutPicSummaries } from "../pic-summaries";
import { SKIP, isNote } from "../prompts";
import { withoutStickerMarks } from "../sticker-marks";
import { plain } from "../works";
import type { SqlTag } from "./types";
import { QUOTE_MARK, STAMP_PREFIX, textOf, withoutFiles } from "./web-history-service";

export type Sitting = {
  work: string;
  /** What happened in the work after this belongs to it. 0: nobody sits at it now. */
  began: number;
  /** When the note is written unless something happens before: soon after it is put away, else after the quiet time. */
  due: number;
  /** 0: the page is open. 1: put away. 2: put away, and they asked for the note. */
  away: number;
  tries: number;
  ended: number;
};

/** A page left without being closed (the phone put down) is put away after this long. */
export const QUIET_MS = 30 * 60_000;
/** Once put away, they have this long to say that they want no note of it, or that they do. */
export const AWAY_MS = 10_000;
const AGAIN_MS = 10 * 60_000;
export const TRIES = 3;
const LETTER_CHARS = 6000;
const CHAT_CHARS = 6000;
const LINE_CHARS = 300;

export class Sittings {
  #ready = false;

  constructor(private readonly host: { sql: SqlTag; wake(seconds: number): Promise<unknown> }) {}

  private get sql(): SqlTag {
    if (!this.#ready) {
      // opening, seen and quiet hold nothing any more: the chat is read as it is at each move.
      this.host.sql`CREATE TABLE IF NOT EXISTS playground_sittings (work TEXT PRIMARY KEY, began INTEGER NOT NULL, opening TEXT NOT NULL, seen TEXT NOT NULL,
        due INTEGER NOT NULL, away INTEGER NOT NULL, quiet INTEGER NOT NULL, tries INTEGER NOT NULL, ended INTEGER NOT NULL)`;
      this.#ready = true;
    }
    return this.host.sql;
  }

  private row(work: string): Sitting | null {
    return this.sql<Sitting>`SELECT * FROM playground_sittings WHERE work = ${work}`[0] ?? null;
  }

  began(work: string): number {
    return this.row(work)?.began ?? 0;
  }

  /** When the last note about it was written, or it was found that there is none to write. */
  ended(work: string): number {
    return this.row(work)?.ended ?? 0;
  }

  /** The resident is asked for its part, or something happened: the sitting goes on, or begins now if nobody sat at the work. */
  async at(work: string, openedAt: number): Promise<void> {
    const now = Date.now();
    const known = this.row(work);
    // Before the row is there or moved on: without a wake-up planned, a page left open would never get its note.
    if (!known?.began || known.due < now) await this.host.wake(QUIET_MS / 1000);
    // As it is by now: the window may have been closed, or the note written, while that was planned.
    const before = this.row(work);
    if (before?.began) {
      // On its way when the window was closed: the note is due, and this does not put it off. Opened again, it goes on.
      if (before.away && openedAt - 1 <= before.began) return;
      this.sql`UPDATE playground_sittings SET due = ${now + QUIET_MS}, away = 0, tries = 0 WHERE work = ${work}`;
      return;
    }
    // What the page told since it was opened is part of it, but nothing an earlier note has already told.
    const began = Math.max(openedAt - 1, before?.ended ?? 0, now - 12 * 3_600_000);
    this.sql`INSERT OR REPLACE INTO playground_sittings (work, began, opening, seen, due, away, quiet, tries, ended)
      VALUES (${work}, ${began}, '', '', ${now + QUIET_MS}, 0, 0, 0, ${before?.ended ?? 0})`;
  }

  /** Something happened in the work: it is not left yet. */
  stir(work: string): void {
    this.sql`UPDATE playground_sittings SET due = ${Date.now() + QUIET_MS} WHERE work = ${work} AND began > 0 AND away = 0`;
  }

  /** The page was closed, or they asked for the note after that (`wanted`). Null when nobody sat at it, or it is open again. */
  async putAway(work: string, wanted: boolean): Promise<Sitting | null> {
    const wait = wanted ? 0 : AWAY_MS;
    const known = this.row(work);
    if (!known?.began || (wanted && !known.away)) return null;
    this.sql`UPDATE playground_sittings SET due = ${Date.now() + wait}, away = ${wanted ? 2 : Math.max(1, known.away)} WHERE work = ${work}`;
    const row = this.row(work);
    await this.host.wake(Math.max(1, wait / 1000));
    return row;
  }

  /** Opened again before its note was written, as after a slip of the finger: they go on, and there is none yet. */
  reopened(work: string): void {
    this.sql`UPDATE playground_sittings SET due = ${Date.now() + QUIET_MS}, away = 0 WHERE work = ${work} AND began > 0 AND away > 0`;
  }

  /** They want no note of what was put away. False when it is too late for that, or there was none to come. */
  drop(work: string): boolean {
    const known = this.row(work);
    if (!known?.began || !known.away) return false;
    this.sql`UPDATE playground_sittings SET began = 0, ended = ${Date.now()}, away = 0, tries = 0 WHERE work = ${work}`;
    return true;
  }

  /** The one put away last whose note is not in the chat yet. */
  waiting(): Sitting | null {
    return this.sql<Sitting>`SELECT * FROM playground_sittings WHERE began > 0 AND away > 0 ORDER BY due DESC LIMIT 1`[0] ?? null;
  }

  due(): Sitting[] {
    return this.sql<Sitting>`SELECT * FROM playground_sittings WHERE began > 0 AND due <= ${Date.now()} ORDER BY due`;
  }

  /** Before a note is asked for: if that comes to nothing, or this object goes, it is tried again later. */
  trying(sitting: Sitting): Sitting {
    this.sql`UPDATE playground_sittings SET due = ${Date.now() + AGAIN_MS}, tries = tries + 1 WHERE work = ${sitting.work}`;
    return this.row(sitting.work)!;
  }

  /** The note is written, or there is none to write. They may have sat down again meanwhile: that goes on from here. */
  over(sitting: Sitting, at: number): void {
    const resumed = this.row(sitting.work)?.due !== sitting.due;
    this.sql`UPDATE playground_sittings SET began = ${resumed ? at : 0}, ended = ${at}, tries = 0 WHERE work = ${sitting.work}`;
    if (!resumed) this.sql`UPDATE playground_sittings SET away = 0 WHERE work = ${sitting.work}`;
  }

  /** Wakes the resident again while somebody still sits somewhere. */
  async wakeNext(): Promise<void> {
    const [{ due }] = this.sql<{ due: number | null }>`SELECT MIN(due) AS due FROM playground_sittings WHERE began > 0`;
    if (due) await this.host.wake(Math.max(1, Math.ceil((due - Date.now()) / 1000)));
  }

  remove(work: string): void {
    this.sql`DELETE FROM playground_sittings WHERE work = ${work}`;
  }
}

/**
 * The end of the chat as text: what the two of them said, a line each, back to the handoff letter that holds what came
 * before. The system's notes, group chats and calls to tools are left out.
 */
export function chatSoFar(messages: readonly UIMessage[], most: number): { letter: string; lines: string[] } {
  const lines: string[] = [];
  let chars = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.id.startsWith("compaction_")) return { letter: textOf(message).trim().slice(0, LETTER_CHARS), lines };
    if (lines.length >= most || chars >= CHAT_CHARS) continue;
    const theirs = message.role === "user";
    if ((!theirs && message.role !== "assistant") || (message.metadata as { group?: string } | undefined)?.group) continue;
    const text = theirs ? withoutFiles(message).replace(STAMP_PREFIX, "").replace(QUOTE_MARK, "") : withoutPicSummaries(withoutStickerMarks(textOf(message))).trim();
    if (!text || isNote(text) || text === SKIP) continue;
    lines.unshift(`${theirs ? "They" : "You"}: ${plain(text, LINE_CHARS)}`);
    chars += lines[0].length;
  }
  return { letter: "", lines };
}
