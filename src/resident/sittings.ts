// A sitting: the time the two of them spend at one of the playground's works, from the first time it asks the resident
// to play until it is put away. The resident comes to it from the chat, with the chat as it was when they sat down, and
// goes back with a note of what went on, written as itself (WorksService.wrapUp). What the page asks in between never
// goes into the chat: every move would wait its turn with their messages, and stand among the chat's tools.
import type { UIMessage } from "ai";
import { withoutPicSummaries } from "../pic-summaries";
import { SKIP, isNote } from "../prompts";
import { withoutStickerMarks } from "../sticker-marks";
import { plain, playOpening } from "../works";
import type { SqlTag } from "./types";
import { QUOTE_MARK, STAMP_PREFIX, textOf, withoutFiles } from "./web-history-service";

export type Sitting = {
  work: string;
  /** What happened in the work after this belongs to it. 0: nobody sits at it now. */
  began: number;
  /** The chat when they sat down, and the last messages in it: more than one, as the latest reply can be taken back. */
  opening: string; seen: string;
  /** When the note is written unless something happens before: at once after it is put away, else after the quiet time. */
  due: number;
  away: number;
  /** The user keeps this work out of the chat: no note either. */
  quiet: number;
  tries: number;
  ended: number;
};

/** A page left without being closed (the phone put down) is put away after this long. */
export const QUIET_MS = 30 * 60_000;
const AGAIN_MS = 10 * 60_000;
export const TRIES = 3;
const LETTER_CHARS = 6000;
const OPENING_LINES = 40;
const OPENING_CHARS = 6000;
const LINE_CHARS = 300;
const SINCE_LINES = 8;
const SEEN = 4;

const seenAt = (messages: readonly UIMessage[], seen: string) => {
  const ids = seen.split(" ");
  return messages.findLastIndex((message) => ids.includes(message.id));
};

export class Sittings {
  #ready = false;

  constructor(private readonly host: { sql: SqlTag; messages(): readonly UIMessage[]; wake(seconds: number): Promise<unknown> }) {}

  private get sql(): SqlTag {
    if (!this.#ready) {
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

  /** The resident is asked for its part: the sitting it belongs to, begun now if nobody sat at the work. */
  async at(work: string, openedAt: number, quiet: boolean): Promise<Sitting> {
    const now = Date.now();
    const before = this.row(work);
    // Before the row is there or moved on: without a wake-up planned, a page left open would never get its note.
    if (!before?.began || before.due < now) await this.host.wake(QUIET_MS / 1000);
    if (before?.began) {
      this.sql`UPDATE playground_sittings SET due = ${now + QUIET_MS}, away = 0, tries = 0, quiet = ${quiet ? 1 : 0} WHERE work = ${work}`;
      return this.current(this.row(work)!);
    }
    // What the page told since it was opened is part of it, but nothing an earlier note has already told.
    const began = Math.max(openedAt - 1, before?.ended ?? 0, now - 12 * 3_600_000);
    this.sql`INSERT OR REPLACE INTO playground_sittings (work, began, opening, seen, due, away, quiet, tries, ended)
      VALUES (${work}, ${began}, '', '', ${now + QUIET_MS}, 0, ${quiet ? 1 : 0}, 0, ${before?.ended ?? 0})`;
    return this.current(this.row(work)!);
  }

  /**
   * The sitting with the chat it goes with. That stays as it was when they sat down, so it is read from the cache,
   * until the chat itself has moved on from it: folded into a handoff letter, or a new window opened.
   */
  private current(sitting: Sitting): Sitting {
    const messages = this.host.messages();
    if (seenAt(messages, sitting.seen) >= 0) return sitting;
    const opening = playOpening(chatSoFar(messages, OPENING_LINES));
    const seen = messages.slice(-SEEN).map((message) => message.id).join(" ");
    this.sql`UPDATE playground_sittings SET opening = ${opening}, seen = ${seen} WHERE work = ${sitting.work}`;
    return { ...sitting, opening, seen };
  }

  /** What they said in the chat since they sat down. */
  since(sitting: Sitting): string[] {
    const messages = this.host.messages();
    return chatSoFar(messages.slice(seenAt(messages, sitting.seen) + 1), SINCE_LINES).lines;
  }

  /** Something happened in the work: it is not left yet. */
  stir(work: string): void {
    this.sql`UPDATE playground_sittings SET due = ${Date.now() + QUIET_MS} WHERE work = ${work} AND began > 0 AND away = 0`;
  }

  /** The page was closed. False when nobody sat at it, or the chat is not to hear of it. */
  putAway(work: string, quiet: boolean): boolean {
    this.sql`UPDATE playground_sittings SET due = ${Date.now()}, away = 1, quiet = ${quiet ? 1 : 0} WHERE work = ${work} AND began > 0`;
    const row = this.row(work);
    return Boolean(row?.began && !row.quiet);
  }

  /** The work put away last whose note is not in the chat yet. */
  waiting(): string | null {
    return this.sql<{ work: string }>`SELECT work FROM playground_sittings WHERE began > 0 AND away = 1 AND quiet = 0 ORDER BY due DESC LIMIT 1`[0]?.work ?? null;
  }

  due(): Sitting[] {
    return this.sql<Sitting>`SELECT * FROM playground_sittings WHERE began > 0 AND due <= ${Date.now()} ORDER BY due`;
  }

  /** Before a note is asked for: if that comes to nothing, or this object goes, it is tried again later. */
  trying(sitting: Sitting): Sitting {
    this.sql`UPDATE playground_sittings SET due = ${Date.now() + AGAIN_MS}, tries = tries + 1 WHERE work = ${sitting.work}`;
    return this.current(this.row(sitting.work)!);
  }

  /** The note is written, or there is none to write. They may have sat down again meanwhile: that goes on from here. */
  over(sitting: Sitting, at: number): void {
    const resumed = this.row(sitting.work)?.due !== sitting.due;
    this.sql`UPDATE playground_sittings SET began = ${resumed ? at : 0}, ended = ${at}, tries = 0 WHERE work = ${sitting.work}`;
    if (!resumed) this.sql`UPDATE playground_sittings SET opening = '', away = 0 WHERE work = ${sitting.work}`;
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
    if (lines.length >= most || chars >= OPENING_CHARS) continue;
    const theirs = message.role === "user";
    if ((!theirs && message.role !== "assistant") || (message.metadata as { group?: string } | undefined)?.group) continue;
    const text = theirs ? withoutFiles(message).replace(STAMP_PREFIX, "").replace(QUOTE_MARK, "") : withoutPicSummaries(withoutStickerMarks(textOf(message))).trim();
    if (!text || isNote(text) || text === SKIP) continue;
    lines.unshift(`${theirs ? "They" : "You"}: ${plain(text, LINE_CHARS)}`);
    chars += lines[0].length;
  }
  return { letter: "", lines };
}
