import { type LanguageModel, type ModelMessage, type SystemModelMessage, type UIMessage, stepCountIs, streamText } from "ai";
import type { AeliosConfig } from "../aelios";
import { hideUrls } from "../mcp-servers";
import type { Memento, PlaygroundNotes } from "../playground-notes";
import { stamp } from "../prompts";
import type { StepLike, UsageLabel } from "../usage";
import {
  GUEST_RULES, HOSTS_MAX, KEEP_VERSIONS, MAX_WORKS, PLAY_RULES, SAVE_KEYS_MAX, SAVE_TOTAL_BYTES, WORK_ID, bytesOf, eventIn, factsOf, gameNote, guestWrapLine, nameOf, newWorkId,
  chatAsText, outsideHost, plain, playAnswer, playAsk, playInput, playedLine, savesIn, sourceProblem, wrapInput, wrapLine, type PlayedMeta, type WorkFacts, type WorkWindow
} from "../works";
import { promptCache } from "./cache-window-service";
import { type Guest, type GuestNote, type GuestQuestion, type House, type PlayFailure, type PlayResult, PLAY_TIMEOUT_MS, PlayTable, guestMove, moveIn } from "./play-guests";
import { Sittings, TRIES, chatSoFar, type Sitting } from "./sittings";
import type { BesideRequest } from "./turn-lifecycle-service";
import type { SqlTag } from "./types";

export type WorksHost = {
  sql: SqlTag;
  cfg(): Env;
  timeZone(): string;
  notes(): PlaygroundNotes;
  aelios(): AeliosConfig | null;
  /** A file a reply handed over (made-files.ts), and one of a thread's. */
  chatFile(key: string): Uint8Array | null;
  threadFile(root: string, path: string): Promise<Uint8Array | null>;
  persona(): string;
  /** The chat as it is now. */
  messages(): readonly UIMessage[];
  /** Adds to the chat, between two turns. */
  tell(messages: UIMessage[]): Promise<void>;
  /** Calls wrapUp after so many seconds, also when this object has gone in between. */
  wake(seconds: number): Promise<unknown>;
  /** The chat with one more message after it, read from its cache and kept out of it; null when its model cannot take that, or when `warm` is asked for and the cache has run out. */
  beside(said: string, warm?: boolean): Promise<BesideRequest | null>;
  /** The chat's model for a call that stands by itself: nothing is recalled, recorded or added to it. */
  model(): LanguageModel;
  /** A call read the chat from its cache, which lasts from then on. */
  cacheUsed(): void;
  recordUsage(step: StepLike, label: UsageLabel): void;
  /** The running turn, so that several edits in one reply make one version. */
  turn(): string | undefined;
  /** The other residents, whom a page can ask too. */
  house: House;
};

type Maker = "resident" | "user";
type WorkRow = {
  id: string; name: string; named: number; version: number; hosts: string; play: number; state: string; told_at: number;
  saves_rev: number; created_at: number; updated_at: number; opened_at: number;
};
type VersionRow = { work: string; n: number; source: string; size: number; facts: string; maker: string; origin: string; turn: string; note: string; at: number };
type VersionHead = Omit<VersionRow, "source" | "work"> & { saved: number };

export type WorkView = {
  id: string; name: string; about: string; icon: string; window: WorkWindow; version: number; size: number; maker: Maker; hosts: string[];
  /** Whether the resident plays along and hears of it in the chat: on until the user turns it off. */
  play: "on" | "off";
  /** The files and messages its versions came from, so the page can say "open" where it was kept from. */
  origins: string[];
  saved: number; createdAt: number; updatedAt: number; openedAt: number;
};
export type Draft = { source: string; name?: unknown; note?: unknown; maker: Maker; origin?: string };
type Failure = { error: string };
type Request = Pick<BesideRequest, "model" | "messages"> & { instructions: string | SystemModelMessage; tools?: BesideRequest["tools"]; maxOutputTokens?: number };
/** What a call is counted under and made with. `alone`: with the persona and nothing of the chat. */
type Asked = { work: string; alone: boolean; rules: string };

const PLAYS_DEFAULT = 100;
const PLAYS_A_MINUTE = 20;
/** What a page tells this soon after it was opened is its own beginning, not something they did. */
const OPENING_MS = 10_000;
/** A sitting over sooner than this, in which the resident had fewer parts than that, was a look at the page and no game. */
const LOOK_MS = 2 * 60_000;
const LOOK_PARTS = 3;
/** Longer than any page's source kept twice over; the oldest versions go first. */
const VERSIONS_BYTES = 6 * 1024 * 1024;
const LOG_LINES = 8;
const CHAT_LINES = 40;
const WRAP_LINES = 60;
const NOTE_CHARS = 800;
const DAY_MS = 86_400_000;
/** With nothing new in it, an open work is mentioned again only after this long. */
const TOLD_LASTS_MS = 6 * 3_600_000;

const failed = (error: string): Failure => ({ error });
const isMove = ({ kind }: { kind: string }) => kind === "played" || kind.startsWith("played:");
const listOf = (json: string): string[] => { try { return JSON.parse(json) as string[]; } catch { return []; } };

/** The playground's works: their sources, versions and saves, and the resident's part when one asks for it. */
export class WorksService {
  #ready = false;
  /** One at a time for the whole resident: a page cannot have several answers paid for at once. */
  #playing: { work: string; call: string; abort: AbortController } | null = null;
  /** A guest's question that was called off before it came. */
  #stopped = "";
  readonly #sittings: Sittings;
  readonly #table: PlayTable;
  /** The work whose note is on its way into the chat, which waits for a turn to end: too late to do without it. */
  #telling = "";

  constructor(private readonly host: WorksHost) {
    this.#sittings = new Sittings(host);
    this.#table = new PlayTable(host.house);
  }

  private get sql(): SqlTag {
    if (!this.#ready) {
      const { sql } = this.host;
      sql`CREATE TABLE IF NOT EXISTS playground_works (id TEXT PRIMARY KEY, name TEXT NOT NULL, named INTEGER NOT NULL, version INTEGER NOT NULL,
        hosts TEXT NOT NULL DEFAULT '[]', play INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT '', told_at INTEGER NOT NULL DEFAULT 0,
        saves_rev INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, opened_at INTEGER NOT NULL DEFAULT 0)`;
      sql`CREATE TABLE IF NOT EXISTS playground_versions (work TEXT NOT NULL, n INTEGER NOT NULL, source TEXT NOT NULL, size INTEGER NOT NULL,
        facts TEXT NOT NULL, maker TEXT NOT NULL, origin TEXT NOT NULL, turn TEXT NOT NULL, note TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY (work, n))`;
      // Apart from the source: both in one row could be more than a row holds.
      sql`CREATE TABLE IF NOT EXISTS playground_kept_saves (work TEXT NOT NULL, n INTEGER NOT NULL, saves TEXT NOT NULL, PRIMARY KEY (work, n))`;
      sql`CREATE TABLE IF NOT EXISTS playground_saves (work TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (work, key))`;
      sql`CREATE TABLE IF NOT EXISTS playground_plays (at INTEGER NOT NULL, work TEXT NOT NULL)`;
      this.#ready = true;
    }
    return this.host.sql;
  }

  private row(id: unknown): WorkRow | null {
    return typeof id === "string" && WORK_ID.test(id) ? (this.sql<WorkRow>`SELECT * FROM playground_works WHERE id = ${id}`[0] ?? null) : null;
  }

  private version(work: string, n: number): VersionRow | null {
    return this.sql<VersionRow>`SELECT * FROM playground_versions WHERE work = ${work} AND n = ${n}`[0] ?? null;
  }

  private heads(work: string): VersionHead[] {
    return this.sql<VersionHead>`SELECT n, size, facts, maker, origin, turn, note, at, EXISTS (SELECT 1 FROM playground_kept_saves k WHERE k.work = v.work AND k.n = v.n) AS saved
      FROM playground_versions v WHERE work = ${work} ORDER BY n DESC`;
  }

  private saves(work: string): Record<string, string> {
    return Object.fromEntries(this.sql<{ key: string; value: string }>`SELECT key, value FROM playground_saves WHERE work = ${work} ORDER BY key`.map((row) => [row.key, row.value]));
  }

  private view(row: WorkRow): WorkView {
    const heads = this.heads(row.id);
    const now = heads.find((head) => head.n === row.version) ?? heads[0];
    const facts = JSON.parse(now.facts) as WorkFacts;
    return {
      id: row.id, name: row.name, about: facts.about, icon: facts.icon, window: facts.window, version: row.version, size: now.size, maker: now.maker as Maker,
      hosts: listOf(row.hosts), play: row.play < 0 ? "off" : "on",
      origins: [...new Set(heads.map((head) => head.origin).filter(Boolean))],
      saved: this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM playground_saves WHERE work = ${row.id}`[0].n,
      createdAt: row.created_at, updatedAt: row.updated_at, openedAt: row.opened_at
    };
  }

  list(): WorkView[] {
    return this.sql<WorkRow>`SELECT * FROM playground_works ORDER BY MAX(opened_at, updated_at) DESC, rowid DESC`.map((row) => this.view(row));
  }

  one(id: unknown): WorkView | null {
    const row = this.row(id);
    return row && this.view(row);
  }

  source(id: unknown, version?: number): { name: string; version: number; source: string } | null {
    const row = this.row(id);
    const found = row && this.version(row.id, version ?? row.version);
    return found ? { name: row!.name, version: found.n, source: found.source } : null;
  }

  versions(id: unknown): { n: number; size: number; maker: string; note: string; at: number; saved: boolean }[] {
    const row = this.row(id);
    return row ? this.heads(row.id).map((head) => ({ n: head.n, size: head.size, maker: head.maker, note: head.note, at: head.at, saved: Boolean(head.saved) })) : [];
  }

  /** The bytes of a file that is already here, as a page's source; whichever place it is in. */
  async fileSource(from: { key?: unknown; thread?: unknown; path?: unknown }): Promise<{ source: string; name: string; origin: string } | Failure> {
    const byKey = typeof from.key === "string" && /^[0-9a-f]{32}$/.test(from.key);
    const bytes = byKey ? this.host.chatFile(from.key as string) : await this.host.threadFile(String(from.thread ?? ""), String(from.path ?? ""));
    if (!bytes) return failed("文件不存在");
    try {
      return {
        source: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes),
        name: byKey ? "" : String(from.path).split("/").pop()!,
        origin: byKey ? `file:${from.key}` : `thread:${from.thread}:${from.path}`
      };
    } catch {
      return failed("文件不是 UTF-8 文本");
    }
  }

  /** A work that already has the name this page would get. */
  sameName(draft: Draft): { id: string; name: string } | null {
    const name = nameOf(draft.name, draft.source);
    return this.sql<{ id: string; name: string }>`SELECT id, name FROM playground_works WHERE name = ${name} ORDER BY updated_at DESC`[0] ?? null;
  }

  create(draft: Draft): { work: WorkView } | Failure {
    const problem = sourceProblem(draft.source);
    if (problem) return failed(`网页${problem}`);
    if (this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM playground_works`[0].n >= MAX_WORKS) return failed(`最多保存 ${MAX_WORKS} 个玩法，请先删除一部分`);
    const id = newWorkId();
    const now = Date.now();
    const given = plain(draft.name, 40);
    this.sql`INSERT INTO playground_works (id, name, named, version, created_at, updated_at)
      VALUES (${id}, ${nameOf(given, draft.source)}, ${given && !/\.x?html?$/i.test(given) ? 1 : 0}, 1, ${now}, ${now})`;
    this.addVersion(id, 1, draft, now);
    return { work: this.one(id)! };
  }

  /**
   * A new version of a work. Its saves stay as they are, and the version it takes the place of keeps a copy of them,
   * so going back can bring both. What one reply changes in several edits is one version. The sites it was let through
   * to were for the page as it was: a changed one has to be given them again.
   */
  update(id: unknown, draft: Draft, again = false): { work: WorkView } | Failure {
    const row = this.row(id);
    if (!row) return failed("玩法不存在");
    const problem = sourceProblem(draft.source);
    if (problem) return failed(`网页${problem}`);
    const before = this.version(row.id, row.version)!;
    if (before.source === draft.source && !again) return { work: this.view(row) };
    const now = Date.now();
    const turn = this.turnOf(draft);
    if (!again && turn && before.turn === turn && row.opened_at < before.at) {
      this.sql`UPDATE playground_versions SET source = ${draft.source}, size = ${bytesOf(draft.source)}, facts = ${JSON.stringify(factsOf(draft.source))},
        note = ${plain(draft.note, 120) || before.note}, at = ${now} WHERE work = ${row.id} AND n = ${row.version}`;
    } else {
      this.sql`INSERT OR REPLACE INTO playground_kept_saves (work, n, saves) VALUES (${row.id}, ${row.version}, ${JSON.stringify(this.saves(row.id))})`;
      this.addVersion(row.id, row.version + 1, draft, now);
      this.prune(row.id);
    }
    const given = plain(draft.name, 40);
    const name = given || (row.named ? row.name : nameOf("", draft.source, row.name));
    this.sql`UPDATE playground_works SET version = (SELECT MAX(n) FROM playground_versions WHERE work = ${row.id}), name = ${name},
      named = ${given ? 1 : row.named}, hosts = '[]', updated_at = ${now} WHERE id = ${row.id}`;
    return { work: this.one(row.id)! };
  }

  private turnOf(draft: Draft): string {
    return draft.maker === "resident" ? (this.host.turn() ?? "") : "";
  }

  private addVersion(work: string, n: number, draft: Draft, at: number): void {
    this.sql`INSERT INTO playground_versions (work, n, source, size, facts, maker, origin, turn, note, at) VALUES (${work}, ${n}, ${draft.source}, ${bytesOf(draft.source)},
      ${JSON.stringify(factsOf(draft.source))}, ${draft.maker}, ${draft.origin ?? ""}, ${this.turnOf(draft)}, ${plain(draft.note, 120)}, ${at})`;
  }

  private prune(work: string): void {
    let bytes = 0;
    for (const [index, head] of this.heads(work).entries()) {
      bytes += head.size;
      if (index >= KEEP_VERSIONS || (index >= 3 && bytes > VERSIONS_BYTES)) {
        this.sql`DELETE FROM playground_versions WHERE work = ${work} AND n = ${head.n}`;
        this.sql`DELETE FROM playground_kept_saves WHERE work = ${work} AND n = ${head.n}`;
      }
    }
  }

  /** An earlier version again, as the newest one and as it was made: nothing is lost by going back. Its saves come along when asked. */
  restore(id: unknown, n: number, withSaves: boolean): { work: WorkView } | Failure {
    const row = this.row(id);
    const old = row && this.version(row.id, n);
    if (!row || !old) return failed("版本不存在");
    if (n === row.version) return failed("当前已是此版本");
    const [kept] = this.sql<{ saves: string }>`SELECT saves FROM playground_kept_saves WHERE work = ${row.id} AND n = ${n}`;
    if (withSaves && !kept) return failed("此版本没有存档");
    // With the saves going back too, the ones it has now are kept with the version it leaves, even when the page is the same.
    const back = this.update(row.id, { source: old.source, note: `恢复到第 ${n} 版`, maker: old.maker as Maker, origin: old.origin }, withSaves);
    if ("error" in back || !withSaves) return back;
    this.replaceSaves(row.id, Object.entries(JSON.parse(kept.saves) as Record<string, string>));
    return { work: this.one(row.id)! };
  }

  rename(id: unknown, name: unknown): { work: WorkView } | Failure {
    const row = this.row(id);
    const given = plain(name, 40);
    if (!row) return failed("玩法不存在");
    if (!given) return failed("名称不能为空");
    this.sql`UPDATE playground_works SET name = ${given}, named = 1 WHERE id = ${row.id}`;
    return { work: this.one(row.id)! };
  }

  mementos(id: unknown): Memento[] {
    const row = this.row(id);
    return row ? this.host.notes().mementos(row.id) : [];
  }

  /** Gone with its versions and saves; the chosen moments go to Aelios first. */
  async remove(id: unknown, keep: readonly string[]): Promise<{ removed: true; kept: number } | Failure> {
    const row = this.row(id);
    if (!row) return failed("玩法不存在");
    const aelios = this.host.aelios();
    const chosen = this.host.notes().chosen(row.id, keep, aelios);
    if ("error" in chosen) return chosen;
    const saved = await this.host.notes().keep(row.id, chosen, aelios);
    if ("error" in saved) return saved;
    this.stop(row.id);
    this.sql`DELETE FROM playground_versions WHERE work = ${row.id}`;
    this.sql`DELETE FROM playground_kept_saves WHERE work = ${row.id}`;
    this.sql`DELETE FROM playground_saves WHERE work = ${row.id}`;
    this.sql`DELETE FROM playground_works WHERE id = ${row.id}`;
    this.#sittings.remove(row.id);
    this.host.notes().remove(row.id);
    return { removed: true, kept: saved.kept };
  }

  /** Everything the page needs to run it. */
  open(id: unknown): { work: WorkView; source: string; saves: Record<string, string>; rev: number } | Failure {
    const row = this.row(id);
    if (!row) return failed("玩法不存在");
    this.sql`UPDATE playground_works SET opened_at = ${Date.now()} WHERE id = ${row.id}`;
    this.#sittings.reopened(row.id);
    return { work: this.one(row.id)!, source: this.version(row.id, row.version)!.source, saves: this.saves(row.id), rev: row.saves_rev };
  }

  private replaceSaves(work: string, pairs: readonly [string, string][]): void {
    this.sql`DELETE FROM playground_saves WHERE work = ${work}`;
    for (const [key, value] of pairs) this.sql`INSERT INTO playground_saves (work, key, value, at) VALUES (${work}, ${key}, ${value}, ${Date.now()})`;
    this.sql`UPDATE playground_works SET saves_rev = saves_rev + 1 WHERE id = ${work}`;
  }

  /**
   * What a running page saved. `rev` is the state of the saves it started from: another device that played on since
   * is not written over, the page asks the user which to go on with (`all`: this one's, every key of it).
   */
  save(id: unknown, rev: unknown, changes: unknown, all: boolean): { rev: number } | (Failure & { code: "full" | "moved" | "bad" }) {
    const row = this.row(id);
    const given = savesIn(changes);
    if (!row || !given) return { ...failed("无法保存此存档"), code: "bad" };
    if (!all && rev !== row.saves_rev) return { ...failed("其他设备上有更新的进度"), code: "moved" };
    const next = new Map(all ? [] : Object.entries(this.saves(row.id)));
    for (const key of given.drop) next.delete(key);
    for (const [key, value] of given.set) next.set(key, value);
    let bytes = 0;
    for (const [key, value] of next) bytes += bytesOf(key) + bytesOf(value);
    if (next.size > SAVE_KEYS_MAX || bytes > SAVE_TOTAL_BYTES) return { ...failed(`存档空间已满：最多 ${SAVE_TOTAL_BYTES / 1024} KB、${SAVE_KEYS_MAX} 个键`), code: "full" };
    if (all) this.replaceSaves(row.id, [...next]);
    else {
      for (const key of given.drop) this.sql`DELETE FROM playground_saves WHERE work = ${row.id} AND key = ${key}`;
      for (const [key, value] of given.set) this.sql`INSERT OR REPLACE INTO playground_saves (work, key, value, at) VALUES (${row.id}, ${key}, ${value}, ${Date.now()})`;
      this.sql`UPDATE playground_works SET saves_rev = saves_rev + 1 WHERE id = ${row.id}`;
    }
    return { rev: this.row(row.id)!.saves_rev };
  }

  /** What the user lets it do: have the resident play along, load from one outside site. */
  allow(id: unknown, what: { play?: unknown; host?: unknown; on?: unknown }): { work: WorkView } | Failure {
    const row = this.row(id);
    if (!row) return failed("玩法不存在");
    if (what.host !== undefined) {
      const site = outsideHost(what.host);
      const hosts = listOf(row.hosts).filter((host) => host !== site);
      if (what.on === true) {
        if (!site) return failed("仅允许访问 https 的公开网站");
        if (hosts.length >= HOSTS_MAX) return failed(`每个玩法最多允许访问 ${HOSTS_MAX} 个网站`);
        hosts.push(site);
      }
      this.sql`UPDATE playground_works SET hosts = ${JSON.stringify(hosts)} WHERE id = ${row.id}`;
    }
    if (what.play !== undefined) {
      this.sql`UPDATE playground_works SET play = ${what.play === true ? 1 : -1} WHERE id = ${row.id}`;
      if (what.play !== true) this.stop(row.id);
    }
    return { work: this.one(row.id)! };
  }

  /**
   * Something happened in it. Kept beside the work; no model is called. The two of them sit at it from then on, also
   * when the page never asks the resident for its part: they get their note of it. By itself a page left open gets one
   * such note at most, however much it goes on telling: the next takes somebody who opens or closes it.
   */
  async event(id: unknown, raw: unknown): Promise<{ ok: true } | Failure> {
    const row = this.row(id);
    const event = eventIn(raw);
    if (!row || !event) return failed("event 要有 text 或 state");
    if (event.text) this.host.notes().add(row.id, event.moment ? "moment" : "event", event.text);
    if (event.state) this.sql`UPDATE playground_works SET state = ${event.state} WHERE id = ${row.id}`;
    if (this.untold(row) && this.#sittings.ended(row.id) < row.opened_at) await this.#sittings.at(row.id, row.opened_at);
    else this.#sittings.stir(row.id);
    return { ok: true };
  }

  /** The log as this resident reads it, or a guest (`reader`): "you" is whoever reads, `others` the names of the rest who played. */
  private log(id: string, limit: number, after = 0, reader = ""): { lines: string[]; others: string[] } {
    const others = new Set<string>();
    const lines = this.host.notes().recent(id, limit, after).reverse().map((note) => {
      const move = moveIn(note);
      const name = !move ? "" : move.who === reader ? "you" : move.name || this.#table.name();
      if (move && move.who !== reader) others.add(name);
      return `- ${stamp(new Date(note.created_at), this.host.timeZone())} ${name && `${name}: `}${plain(move ? move.did : note.content, 200)}`;
    });
    return { lines, others: [...others] };
  }

  /** How a work stands, for the resident to look at when it wants to. */
  look(id: string): { state: string; lately: string[]; saved: string[]; openedAt: string } | null {
    const row = this.row(id);
    return row && {
      state: row.state,
      lately: this.log(row.id, 20).lines,
      saved: Object.keys(this.saves(row.id)).slice(0, 40),
      openedAt: row.opened_at ? stamp(new Date(row.opened_at), this.host.timeZone()) : "never"
    };
  }

  /**
   * The block that goes with a message of theirs while a work is open; "" when nothing happened since the last one.
   * With none open, one that was put away a moment ago and whose note is still being written.
   */
  noteFor(id: unknown): string {
    const open = this.row(id);
    const away = open ? null : this.#sittings.waiting();
    const row = open ?? this.row(away?.work);
    if (!row || row.play < 0 || (away && this.looked(row, away))) return "";
    const { lines: since, others } = this.log(row.id, 8, row.told_at);
    if (!since.length && (!open || row.told_at > Date.now() - TOLD_LASTS_MS)) return "";
    this.told(row.id, Date.now());
    return gameNote({ id: row.id, name: row.name, open: Boolean(open), since, state: row.state, others });
  }

  private told(id: string, at: number): void {
    this.sql`UPDATE playground_works SET told_at = ${at} WHERE id = ${id}`;
  }

  // ---- the resident's part ----

  playsADay(): number {
    const set = Number(this.host.cfg().PLAYGROUND_PLAYS?.trim() || PLAYS_DEFAULT);
    return Number.isSafeInteger(set) && set >= 0 ? set : PLAYS_DEFAULT;
  }

  /** Calls to the model in the last 24 hours: no time of day at which a page left open starts over. */
  playsUsed(since = Date.now() - DAY_MS): number {
    this.sql`DELETE FROM playground_plays WHERE at < ${Date.now() - 2 * DAY_MS}`;
    return this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM playground_plays WHERE at > ${since}`[0].n;
  }

  private overLimit(): PlayFailure | null {
    const limit = this.playsADay();
    if (this.playsUsed() >= limit) return { code: "limit", error: limit ? `今日陪玩次数已达上限（${limit} 次）` : "陪玩次数设成了 0" };
    if (this.playsUsed(Date.now() - 60_000) >= PLAYS_A_MINUTE) return { code: "busy", error: "请求过于频繁，请稍后再试" };
    return null;
  }

  stop(id: unknown, call?: unknown): void {
    if (this.#playing?.work === id && (call === undefined || this.#playing?.call === call)) this.#playing?.abort.abort();
  }

  /**
   * A page asks for the resident's part. The model gets the chat as it is and after it what the page says of the game,
   * never its source; none of it goes into the conversation until the sitting is over (wrapUp). An answer that cannot
   * be read is asked for once more; every call counts. With `who` the question goes to that resident, and all the rest
   * stays here.
   */
  async play(id: unknown, call: unknown, raw: unknown): Promise<PlayResult> {
    const row = this.row(id);
    if (!row || row.play < 0) return { code: "denied", error: "陪玩已关闭" };
    if (this.#playing) return { code: "busy", error: "上一步尚未完成" };
    const ask = playAsk(raw);
    if ("error" in ask) return { code: "failed", error: ask.error };
    const who = this.#table.seatOf(ask.who);
    // None are allowed: nobody plays on its pages, and there is no sitting either, whose note would be a call.
    const none: PlayFailure | null = this.playsADay() ? null : who ? { code: "denied", error: "陪玩已关闭" } : this.overLimit();
    if (none) return none;
    return this.answering(row.id, String(call ?? ""), async (signal) => {
      const guest = who ? await this.#table.guest(who, signal) : null;
      if (guest && "code" in guest) return guest;
      // What a guest is told may be for that seat alone: how the work stands is read by this one, in its chat too.
      if (ask.state && !guest) this.sql`UPDATE playground_works SET state = ${ask.state} WHERE id = ${row.id}`;
      await this.#sittings.at(row.id, row.opened_at);
      const { lines: log, others } = this.log(row.id, LOG_LINES, 0, who);
      const alone = listOf(row.hosts).length > 0;
      const read = guest
        ? await this.#table.ask(who, { work: row.id, name: row.name, host: this.#table.name(), ask, log, others, alone }, signal)
        : await this.ask({ work: row.id, alone, rules: PLAY_RULES }, (afterChat) => playInput(ask, row.name, log, afterChat, { others }), ask.keys, signal);
      if ("code" in read) return read;
      const line = playedLine(read.answer);
      const { kind, content } = guest ? guestMove(guest, line) : { kind: "played" as const, content: line };
      if (line) this.host.notes().add(row.id, kind, content);
      this.#sittings.stir(row.id);
      return read;
    });
  }

  /** The one part this resident has at a time, here or as a guest, until it is stopped by the same work and call. */
  private async answering(work: string, call: string, run: (signal: AbortSignal) => Promise<PlayResult>): Promise<PlayResult> {
    const abort = new AbortController();
    const mine = { work, call, abort };
    this.#playing = mine;
    try {
      return await run(abort.signal);
    } catch (error) {
      if (abort.signal.aborted) return { code: "cancelled", error: "已取消" };
      if (error instanceof Error && error.name === "TimeoutError") return { code: "timeout", error: "响应超时" };
      return { code: "failed", error: `请求失败：${hideUrls(error instanceof Error ? error.message : String(error)).slice(0, 160)}` };
    } finally {
      if (this.#playing === mine) this.#playing = null;
    }
  }

  // ---- at another resident's page ----

  /** The residents a page can ask besides this one. */
  async guests(id: unknown): Promise<Guest[]> {
    const row = this.row(id);
    return row && row.play >= 0 && this.playsADay() ? this.#table.guests() : [];
  }

  /** This one as a guest; null when it does not play. */
  asGuest(): Guest | null {
    return this.playsADay() ? this.host.house.me() : null;
  }

  /** Another resident's page asks. The game is kept over there; the model, the chat behind it and the limits are this one's. */
  async playFor({ call, work, name, host, ask, log, others, alone }: GuestQuestion): Promise<PlayResult> {
    if (!this.playsADay()) return { code: "denied", error: "陪玩已关闭" };
    if (this.#stopped === call) return { code: "cancelled", error: "已取消" };
    if (this.#playing) return { code: "busy", error: "上一步尚未完成" };
    return this.answering(call, call, (signal) => this.ask({ work, alone, rules: GUEST_RULES }, (afterChat) => playInput(ask, name, log, afterChat, { others, host }), ask.keys, signal));
  }

  stopFor(call: string): void {
    this.#stopped = call;
    this.stop(call);
  }

  /** The note the host wrote of a sitting this one had a seat in, for its own chat: no model is asked. */
  noteAsGuest({ key, name, icon, host, from, to, note }: GuestNote): void {
    const at = Date.now();
    // Behind a turn that is going on here, which the host does not wait for.
    this.host.house.later(this.host.tell([
      { id: `seat_u_${key}`, role: "user", parts: [{ type: "text", text: guestWrapLine(name, host, this.when(from, to)) }], metadata: { at } },
      { id: `seat_${key}`, role: "assistant", parts: [{ type: "text", text: `${host} 写的：${note}` }], metadata: { at, played: { name, icon, from, to } satisfies PlayedMeta } }
    ]).catch(() => console.error("playground: a guest got no note", { id: this.host.house.me().id })));
  }

  private when(from: number, to: number): string {
    const clock = (time: number) => stamp(new Date(time), this.host.timeZone());
    return `${clock(from)} to ${clock(to)}`;
  }

  /**
   * What the model is sent. The chat itself, and the question after it: the resident is asked in the middle of what
   * the two of them are saying, and all but the question is read from the cache. A model that cannot take that gets the
   * persona and the end of the chat as text. A page let through to a site could pass on what it is told: that one is
   * played with the persona alone. A step they wait for may write a chat gone cold into the cache, as their next
   * message would; the note at the end, which comes by itself, may not (`warm`).
   */
  private async request({ alone, rules }: Asked, input: (afterChat: boolean) => string, warm: boolean): Promise<Request> {
    const beside = alone ? null : await this.host.beside(input(true), warm);
    if (beside) return beside;
    const chat = alone ? "" : chatAsText(chatSoFar(this.host.messages(), CHAT_LINES));
    const content = [this.host.persona(), rules, chat].filter(Boolean).join("\n\n");
    return {
      model: this.host.model(), messages: [{ role: "user", content: input(false) }], maxOutputTokens: 4096,
      instructions: { role: "system", content, providerOptions: promptCache(this.host.cfg()) }
    };
  }

  private async ask(asked: Asked, input: (afterChat: boolean) => string, keys: readonly string[], signal: AbortSignal, limited = true, warm = false): Promise<PlayResult> {
    const count = () => this.sql`INSERT INTO playground_plays (at, work) VALUES (${Date.now()}, ${asked.work})`;
    const more: ModelMessage[] = [];
    let request: Request | null = null;
    for (let tries = 0; ; tries++) {
      const over = limited && this.overLimit();
      if (over) return over;
      request ??= await this.request(asked, input, warm);
      const { tools } = request;
      count();
      const text = await this.said({
        ...request,
        messages: [...request.messages, ...more],
        // A call to one of the chat's tools is told that it is not for now, and the answer comes after that.
        stopWhen: stepCountIs(2),
        maxRetries: 0,
        abortSignal: AbortSignal.any([signal, AbortSignal.timeout(PLAY_TIMEOUT_MS)]),
        onStepEnd: (step) => {
          if (step.stepNumber) count();
          if (tools) this.host.cacheUsed();
          this.host.recordUsage(step, { kind: "play", via: "web" });
        }
      });
      const read = playAnswer(text, keys);
      if ("answer" in read) return read;
      if (tries) return { code: "format", error: "回复格式无效，请重试" };
      more.push(
        { role: "assistant", content: text.trim().slice(0, 2000) || "…" },
        { role: "user", content: `The page could not read that: ${read.problem}. Answer again with only the JSON object.` }
      );
    }
  }

  /** Streamed as the chat's turns are: the tools of a call that is not come out a little different, and nothing of it is in the cache. */
  private async said(call: Parameters<typeof streamText>[0] & { abortSignal: AbortSignal }): Promise<string> {
    let failure: unknown;
    try {
      return await streamText({ ...call, onError: ({ error }) => { failure = error; } }).text;
    } catch (error) {
      throw call.abortSignal.aborted ? call.abortSignal.reason : failure ?? error;
    }
  }

  // ---- back to the chat ----

  /**
   * The page was closed; or, a moment after that, they say whether they want the note (`note`). `short`: there is
   * something to tell, but it was only a look, so none is written unless they ask. `dropped`: none will come.
   */
  async putAway(id: unknown, note?: unknown): Promise<{ writing: boolean; short?: true; dropped?: boolean }> {
    const row = this.row(id);
    if (!row || row.play < 0) return { writing: false };
    if (note === false) return { writing: false, dropped: this.#telling !== row.id && this.#sittings.drop(row.id) };
    if (note !== true && this.untold(row)) await this.#sittings.at(row.id, row.opened_at);
    const sitting = await this.#sittings.putAway(row.id, note === true);
    const notes = sitting ? this.lately(row.id, sitting.began) : [];
    if (!sitting || !notes.length || (this.overLimit()?.code === "limit" && !notes.some(({ kind }) => kind === "played"))) return { writing: false };
    return this.looked(row, sitting) ? { writing: false, short: true } : { writing: true };
  }

  /**
   * They only had a look at how it turned out: nothing happened later than that after it was opened, and the residents
   * hardly had a part. What the page marks as a moment says nothing of it: pages do that as they open. Not so once
   * they ask for the note.
   */
  private looked(row: WorkRow, sitting: Sitting): boolean {
    if (sitting.away > 1) return false;
    const notes = this.lately(row.id, sitting.began);
    // One that goes on after a note was opened before that.
    return notes.filter(isMove).length < LOOK_PARTS && (notes[0]?.created_at ?? 0) - Math.min(sitting.began, row.opened_at) < LOOK_MS;
  }

  /**
   * Nobody sits at it, and yet something happened since it was opened that no note has told. What a page tells as it
   * opens is its own beginning; with its part turned off, or no calls allowed, there is no note to write.
   */
  private untold(row: WorkRow): boolean {
    if (row.play < 0 || !this.playsADay() || this.#sittings.began(row.id)) return false;
    return this.lately(row.id, Math.max(row.opened_at + OPENING_MS, this.#sittings.ended(row.id))).length > 0;
  }

  /** What happened since they sat down, newest first. */
  private lately(id: string, began = this.#sittings.began(id)) {
    return this.host.notes().recent(id, WRAP_LINES, began);
  }

  /** Writes the notes that are due: for works put away, or left for half an hour. */
  async wrapUp(): Promise<void> {
    for (const sitting of this.#sittings.due()) {
      await this.wrap(sitting).catch((error) => console.error("playground: no note yet", { error: error instanceof Error ? error.name : typeof error }));
    }
    await this.#sittings.wakeNext();
  }

  /**
   * A sitting becomes one short note in the chat, in the resident's own words, so that it goes on from there on every
   * door. It costs one call, also past the day's limit when the resident played: a sitting that ran into the limit has
   * the most to tell. One it only looked on at keeps to the limit, so that no page gets calls beyond it by itself.
   */
  private async wrap(due: Sitting): Promise<void> {
    const at = Date.now();
    const row = this.row(due.work);
    if (!row || row.play < 0 || !this.playsADay() || due.tries >= TRIES || !this.lately(due.work, due.began).length || this.looked(row, due)) return this.#sittings.over(due, at);
    const sitting = this.#sittings.trying(due);
    const notes = this.lately(row.id, sitting.began);
    const [from, to] = [notes.at(-1)!.created_at, notes[0].created_at];
    const when = this.when(from, to);
    const { lines, others } = this.log(row.id, WRAP_LINES, sitting.began);
    const told = wrapInput(row.name, when, lines, row.state, others);
    const played = notes.some((note) => note.kind === "played");
    const read = await this.ask({ work: row.id, alone: listOf(row.hosts).length > 0, rules: PLAY_RULES }, () => told, ["note"], new AbortController().signal, !played, true);
    const note = "answer" in read && typeof read.answer.note === "string" ? plain(read.answer.note, NOTE_CHARS) : "";
    // They said meanwhile that they want none.
    if (!note || this.#sittings.began(row.id) !== sitting.began) return;
    const { icon } = this.view(row);
    // The same ids if this is done twice: added once.
    const key = `${row.id}_${sitting.began}`;
    this.#telling = row.id;
    await this.host.tell([
      { id: `played_u_${key}`, role: "user", parts: [{ type: "text", text: wrapLine(row.name, when) }], metadata: { at } },
      { id: `played_${key}`, role: "assistant", parts: [{ type: "text", text: note }], metadata: { at, played: { name: row.name, icon, from, to } satisfies PlayedMeta } }
    ]).finally(() => { this.#telling = ""; });
    this.told(row.id, at);
    this.#sittings.over(sitting, at);
    this.#table.tell(notes.flatMap((one) => moveIn(one)?.who || []), { key, name: row.name, icon, host: this.#table.name(), from, to, note });
  }
}
