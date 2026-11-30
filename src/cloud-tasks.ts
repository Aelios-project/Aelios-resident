import type { Sql } from "./sticker-store";
import {
  ASKED_SHOWN, FILES_KEPT, FILES_LOOKS, FILES_SHOWN, FOUND_MAX, GITHUB_API, JOB_MAX, NOTICES_MAX,
  PR_CHECK_SECONDS, PROGRESS_MAX, QUIET_MAX_MINUTES, REPORT_DAYS, REPORT_SHOWN, TASKS_KEPT, TITLE_MAX,
  cardOf, clip, oneLine, prPath,
  type FoundThread, type NewTask, type Task, type TaskCard, type TaskRuns, type TaskStatus,
  type ThreadCard, type ThreadFileEntry
} from "./cloud-tasks-protocol";

export {
  TASKS_PER_TURN, UNASKED_FOLLOW_UPS, QUIET_MINUTES, REPORT_DAYS, THREAD_ID, REPORT_MAX_BYTES,
  FOUND_MAX, payload, parseResult, parseProgress, LOCAL_TASK_STEPS, LOCAL_TASK_OUTPUT,
  LOCAL_QUIET_MINUTES, LOCAL_QUIET_MAX_MINUTES, threadName, LOCAL_TASK_SYSTEM, localStepProgress,
  extractHttpsLinks, localBrief, TASK_NOTE_PREFIX, resultNote, carriesOnUnasked, quietNote, taskOfNote,
  TASK_DESCRIPTION, cardOf, THREAD_FILE_MAX, handedPath, PR_CHECK_SECONDS, prPath
} from "./cloud-tasks-protocol";
export type {
  TaskStatus, TaskExecution, TaskRuns, Task, TaskCard, TaskRoutes, ThreadFileEntry, ThreadLine,
  ThreadFile, ThreadWorkerPort, FoundThread, ThreadCard, NewTask
} from "./cloud-tasks-protocol";

// ---- the tasks, in the resident's own SQLite ----

type Row = {
  id: string;
  code: string;
  title: string;
  job: string;
  repo: string;
  follows: string;
  root: string;
  runs: string;
  direct: number;
  role: string;
  unasked: number;
  status: TaskStatus;
  session_url: string;
  progress: string;
  progress_at: number | null;
  progress_count: number;
  summary: string;
  links: string;
  choices: string;
  chosen: string;
  reason: string;
  note: string;
  queued: number;
  settled: number;
  notices: number;
  test: number;
  created_at: number;
  updated_at: number;
};

function taskOf(row: Row): Task {
  return {
    id: row.id,
    title: row.title,
    job: row.job,
    repo: row.repo,
    follows: row.follows,
    root: row.root || row.id,
    runs: (row.runs === "local" || row.runs === "linux" || row.runs === "machine" ? row.runs : "retired") as TaskRuns,
    direct: Boolean(row.direct),
    role: row.role ?? "",
    unasked: row.unasked ?? 0,
    status: row.status,
    sessionUrl: row.session_url,
    progress: row.progress,
    progressAt: row.progress_at,
    summary: row.summary,
    links: JSON.parse(row.links || "[]") as string[],
    choices: JSON.parse(row.choices || "[]") as string[],
    chosen: row.chosen ?? "",
    reason: row.reason ?? "",
    note: row.note ?? "",
    queued: Boolean(row.queued),
    // A pick made before settled was kept counts too.
    settled: Boolean(row.settled) || Boolean(row.chosen),
    test: Boolean(row.test),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function hex(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Same length, same time whatever the bytes: a code is not guessed one character at a time. */
function sameCode(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export class TaskStore {
  /** When each task's pull request was last asked about (this isolate only: a restart asks once more). */
  readonly #prChecked = new Map<string, number>();
  #threadHeads: { card: Readonly<ThreadCard>; latest: Readonly<Task> }[] | null = null;

  // Task mutations go through this tag so polling never needs to rescan an unchanged task table.
  private writeTask: Sql = (strings, ...values) => {
    this.#threadHeads = null;
    return this.sql(strings, ...values);
  };

  constructor(private readonly sql: Sql) {
    sql`CREATE TABLE IF NOT EXISTS res_tasks (id TEXT PRIMARY KEY, code TEXT NOT NULL, title TEXT NOT NULL, job TEXT NOT NULL,
      repo TEXT NOT NULL, follows TEXT NOT NULL, status TEXT NOT NULL, session_url TEXT NOT NULL, progress TEXT NOT NULL,
      progress_at INTEGER, progress_count INTEGER NOT NULL, summary TEXT NOT NULL, links TEXT NOT NULL, notices INTEGER NOT NULL,
      test INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`;
    // The files each thread here had when last looked at (find), so a search need not wake every thread.
    sql`CREATE TABLE IF NOT EXISTS res_thread_files (root TEXT PRIMARY KEY, files TEXT NOT NULL, at INTEGER NOT NULL)`;
    // Columns threads added; a table from before gets them once.
    for (const [column, add] of [
      ["root", () => sql`ALTER TABLE res_tasks ADD COLUMN root TEXT NOT NULL DEFAULT ''`],
      ["runs", () => sql`ALTER TABLE res_tasks ADD COLUMN runs TEXT NOT NULL DEFAULT ''`],
      ["direct", () => sql`ALTER TABLE res_tasks ADD COLUMN direct INTEGER NOT NULL DEFAULT 0`],
      ["choices", () => sql`ALTER TABLE res_tasks ADD COLUMN choices TEXT NOT NULL DEFAULT '[]'`],
      ["chosen", () => sql`ALTER TABLE res_tasks ADD COLUMN chosen TEXT NOT NULL DEFAULT ''`],
      ["settled", () => sql`ALTER TABLE res_tasks ADD COLUMN settled INTEGER NOT NULL DEFAULT 0`],
      ["role", () => sql`ALTER TABLE res_tasks ADD COLUMN role TEXT NOT NULL DEFAULT ''`],
      ["unasked", () => sql`ALTER TABLE res_tasks ADD COLUMN unasked INTEGER NOT NULL DEFAULT 0`],
      ["reason", () => sql`ALTER TABLE res_tasks ADD COLUMN reason TEXT NOT NULL DEFAULT ''`],
      ["note", () => sql`ALTER TABLE res_tasks ADD COLUMN note TEXT NOT NULL DEFAULT ''`],
      ["queued", () => sql`ALTER TABLE res_tasks ADD COLUMN queued INTEGER NOT NULL DEFAULT 0`]
    ] as const) {
      try {
        if (column === "root") sql`SELECT root FROM res_tasks LIMIT 0`;
        else if (column === "runs") sql`SELECT runs FROM res_tasks LIMIT 0`;
        else if (column === "direct") sql`SELECT direct FROM res_tasks LIMIT 0`;
        else if (column === "choices") sql`SELECT choices FROM res_tasks LIMIT 0`;
        else if (column === "chosen") sql`SELECT chosen FROM res_tasks LIMIT 0`;
        else if (column === "settled") sql`SELECT settled FROM res_tasks LIMIT 0`;
        else if (column === "role") sql`SELECT role FROM res_tasks LIMIT 0`;
        else if (column === "reason") sql`SELECT reason FROM res_tasks LIMIT 0`;
        else if (column === "note") sql`SELECT note FROM res_tasks LIMIT 0`;
        else if (column === "queued") sql`SELECT queued FROM res_tasks LIMIT 0`;
        else sql`SELECT unasked FROM res_tasks LIMIT 0`;
      } catch {
        add();
      }
    }
    // A reply's task card counts and compares tasks in its own thread.
    sql`CREATE INDEX IF NOT EXISTS res_tasks_root_created ON res_tasks (root, created_at)`;
  }

  /** A new task, not sent yet: its id and its one-time code. */
  add(input: NewTask): { task: Task; code: string } | { error: string } {
    const title = oneLine(input.title, TITLE_MAX);
    const job = clip(input.job, JOB_MAX);
    if (!title || !job) return { error: "A task needs a title and a job." };
    const repo = oneLine(input.repo ?? "", 100);
    if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) return { error: "repo is owner/name, like octocat/hello-world." };
    const id = `t_${hex(5)}`;
    const code = hex(16);
    const now = Date.now();
    const follows = input.follows ? this.get(input.follows) : null;
    const root = follows?.root ?? id;
    this.writeTask`INSERT INTO res_tasks (id, code, title, job, repo, follows, root, runs, direct, role, unasked, status, session_url, progress,
      progress_at, progress_count, summary, links, notices, test, created_at, updated_at)
      VALUES (${id}, ${code}, ${title}, ${job}, ${repo}, ${input.follows ?? ""}, ${root}, ${input.execution ?? "local"},
      ${input.direct ? 1 : 0}, ${input.role ?? follows?.role ?? ""}, ${input.unasked ?? 0}, ${"sent"}, ${""}, ${""}, ${null}, ${0}, ${""}, ${"[]"}, ${0}, ${input.test ? 1 : 0}, ${now}, ${now})`;
    return { task: this.get(id)!, code };
  }

  get(id: string): Task | null {
    const [row] = this.sql<Row>`SELECT * FROM res_tasks WHERE id = ${id}`;
    return row ? taskOf(row) : null;
  }

  /** A task and its code, for the host's own reports on a local thread's behalf. */
  codeOf(id: string): string | null {
    const [row] = this.sql<{ code: string }>`SELECT code FROM res_tasks WHERE id = ${id}`;
    return row?.code ?? null;
  }

  /** The task a report is for, if its code is right and it is not too old to report. */
  reporting(id: string, code: string): Task | null | "expired" {
    const [row] = this.sql<Row>`SELECT * FROM res_tasks WHERE id = ${id}`;
    if (!row || !sameCode(row.code, code)) return null;
    return Date.now() - row.created_at > REPORT_DAYS * 86_400_000 ? "expired" : taskOf(row);
  }

  sent(id: string, sessionUrl: string): void {
    this.writeTask`UPDATE res_tasks SET session_url = ${sessionUrl}, updated_at = ${Date.now()} WHERE id = ${id}`;
  }

  /**
   * A GitHub Actions run started again with GitHub's "Re-run", which brings the same task and code: a task that
   * failed or went quiet takes up its work again, with a fresh card. False for any other.
   */
  rerun(id: string): boolean {
    const task = this.get(id);
    if (!task || task.runs !== "linux" || (task.status !== "failed" && task.status !== "quiet")) return false;
    this.writeTask`UPDATE res_tasks SET status = ${"working"}, progress = ${""}, progress_at = ${null}, progress_count = ${0}, summary = ${""},
      links = ${"[]"}, choices = ${"[]"}, reason = ${""}, note = ${""}, queued = ${0}, chosen = ${""}, settled = ${0}, updated_at = ${Date.now()} WHERE id = ${id}`;
    return true;
  }

  /** A task that could not be sent is not kept: it cost nothing and counts for nothing. */
  drop(id: string): void {
    this.writeTask`DELETE FROM res_tasks WHERE id = ${id}`;
  }

  /** `queued`: this line says it waits in line (the machine is at work on something else); any later line says it no longer does. */
  progress(id: string, line: string, queued = false): boolean {
    const [row] = this.sql<{ progress_count: number }>`SELECT progress_count FROM res_tasks WHERE id = ${id}`;
    if (!row || row.progress_count >= PROGRESS_MAX) return false;
    const now = Date.now();
    this.writeTask`UPDATE res_tasks SET progress = ${line}, progress_at = ${now}, progress_count = progress_count + 1, updated_at = ${now}, queued = ${queued ? 1 : 0},
      status = CASE WHEN status IN ('sent', 'quiet') THEN 'working' ELSE status END WHERE id = ${id}`;
    return true;
  }

  /**
   * Saves a result. Returns whether it should start a turn of the resident's (a few per task at most): not for a
   * test, and not for what they wrote to a thread themselves (they read the answer there).
   */
  result(id: string, result: { status: TaskStatus; summary: string; links: string[]; choices?: string[]; reason?: string; note?: string }): boolean {
    this.writeTask`UPDATE res_tasks SET status = ${result.status}, summary = ${result.summary}, links = ${JSON.stringify(result.links)},
      choices = ${JSON.stringify(result.choices ?? [])}, reason = ${result.reason ?? ""}, note = ${result.note ?? ""}, queued = ${0}, chosen = ${""}, settled = ${0}, updated_at = ${Date.now()}, notices = notices + 1 WHERE id = ${id}`;
    const [row] = this.sql<{ notices: number; test: number; direct: number }>`SELECT notices, test, direct FROM res_tasks WHERE id = ${id}`;
    return Boolean(row && !row.test && !row.direct && row.notices <= NOTICES_MAX);
  }

  /** A task's state moved by the world outside (a pull request merged): not a report, so no notice and no turn. */
  moved(id: string, status: TaskStatus, summary: string, reason = ""): void {
    this.writeTask`UPDATE res_tasks SET status = ${status}, summary = ${summary}, choices = ${"[]"}, reason = ${reason}, queued = ${0}, chosen = ${""}, updated_at = ${Date.now()} WHERE id = ${id}`;
  }

  /**
   * Tasks that wait for them on a pull request: the newest of their thread, needs_you, with a pull request link.
   * Each pull request is asked about at most once every PR_CHECK_SECONDS, and one that cannot be asked is left as it
   * is. Merged: the task is done, and its summary says when. Closed without merging: it failed, and says so.
   * Never throws.
   */
  async syncPrs(token: string, apiBase?: string, doFetch: typeof fetch = fetch): Promise<void> {
    if (!token) return;
    const base = apiBase?.trim() ? apiBase.trim().replace(/\/+$/, "") : GITHUB_API;
    const now = Date.now();
    const waiting = this.sql<Row>`SELECT * FROM res_tasks WHERE test = 0 AND status = 'needs_you' ORDER BY created_at DESC, rowid DESC LIMIT 20`
      .map(taskOf)
      .filter((task) => this.latest(task.root)?.id === task.id);
    await Promise.all(
      waiting.map(async (task) => {
        const path = prPath(task.links);
        if (!path || now - (this.#prChecked.get(task.id) ?? 0) < PR_CHECK_SECONDS * 1000) return;
        this.#prChecked.set(task.id, now);
        try {
          const response = await doFetch(`${base}${path}`, {
            headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "aelios-resident" },
            signal: AbortSignal.timeout(10_000)
          });
          if (!response.ok) return;
          const pr = (await response.json()) as { state?: string; merged?: boolean; merged_at?: string | null; closed_at?: string | null };
          if (pr.merged || pr.merged_at) {
            this.moved(task.id, "done", `${task.summary}\nPR 已于 ${pr.merged_at ?? "刚才"} 合并`.trim());
          } else if (pr.state === "closed") {
            this.moved(task.id, "failed", `${task.summary}\nPR 已关闭，没有合并${pr.closed_at ? `（${pr.closed_at}）` : ""}`.trim());
          }
        } catch {
          // Leave the task as it was; the next listing asks again.
        }
      })
    );
  }

  /** The answer they picked on a card that waits for their decision; false when it waits for none (or no longer). */
  choose(id: string, choice: string): boolean {
    const task = this.get(id);
    if (!task || !this.card(task).waiting || !task.choices.includes(choice)) return false;
    this.writeTask`UPDATE res_tasks SET chosen = ${choice}, settled = ${1}, updated_at = ${Date.now()} WHERE id = ${id}`;
    return true;
  }

  /** They say a task that waits for them needs nothing more: it stops waiting. False when it was not waiting. */
  settle(id: string): boolean {
    const task = this.get(id);
    if (!task || !this.card(task).waiting) return false;
    this.writeTask`UPDATE res_tasks SET settled = ${1}, updated_at = ${Date.now()} WHERE id = ${id}`;
    return true;
  }

  /** A task as the web page shows it, knowing whether a later task of its thread carried it on. */
  card(task: Task): TaskCard {
    const [{ n }] = this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM res_tasks WHERE (root = ${task.root} OR id = ${task.root}) AND test = 0 AND (created_at < ${task.createdAt} OR (created_at = ${task.createdAt} AND rowid <= (SELECT rowid FROM res_tasks WHERE id = ${task.id})))`;
    return cardOf(task, task.status !== "needs_you" || this.latest(task.root)?.id === task.id, Math.max(1, n));
  }

  /**
   * What to do about a task that has not reported: wait longer (it is still sending progress), say it has gone
   * quiet, or nothing (it has reported, or it was said already).
   */
  quiet(id: string): "wait" | "quiet" | null {
    const task = this.get(id);
    if (!task || (task.status !== "sent" && task.status !== "working")) return null;
    const age = Date.now() - task.createdAt;
    if (task.progressAt && Date.now() - task.progressAt < 60 * 60_000 && age < QUIET_MAX_MINUTES * 60_000) return "wait";
    this.writeTask`UPDATE res_tasks SET status = ${"quiet"}, updated_at = ${Date.now()} WHERE id = ${id}`;
    return task.test || task.direct ? null : "quiet";
  }

  /** Tasks the resident sent in the last day, for the daily limit. */
  sentToday(): number {
    const [row] = this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM res_tasks WHERE created_at > ${Date.now() - 86_400_000} AND direct = 0`;
    return row?.n ?? 0;
  }

  open(): number {
    const [row] = this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM res_tasks WHERE status IN ('sent', 'working')`;
    return row?.n ?? 0;
  }

  recent(limit = 20): Task[] {
    return this.sql<Row>`SELECT * FROM res_tasks ORDER BY created_at DESC, rowid DESC LIMIT ${limit}`.map(taskOf);
  }

  /** The newest task of a thread. */
  latest(root: string): Task | null {
    const [row] = this.sql<Row>`SELECT * FROM res_tasks WHERE root = ${root} OR id = ${root} ORDER BY created_at DESC, rowid DESC LIMIT 1`;
    return row ? taskOf(row) : null;
  }

  /** A thread's tasks, oldest first. */
  thread(root: string): Task[] {
    return this.sql<Row>`SELECT * FROM res_tasks WHERE root = ${root} OR id = ${root} ORDER BY created_at ASC, rowid ASC`.map(taskOf);
  }

  /** Threads, the one with the newest task first. Tests are left out. */
  threads(limit = 30): ThreadCard[] {
    return this.threadsWithLatest(limit).map(({ card }) => ({ ...card }));
  }

  /** Both views used by the waiting list, from one ordered scan shared across polls. */
  threadsWithLatest(limit: number) {
    this.#threadHeads ??= this.readThreadHeads();
    return this.#threadHeads.slice(0, Math.max(0, Math.ceil(limit)));
  }

  private readThreadHeads() {
    const cards = new Map<string, ThreadCard>();
    const latest = new Map<string, Task>();
    for (const row of this.sql<Row>`SELECT * FROM res_tasks ORDER BY created_at DESC, rowid DESC`) {
      const task = taskOf(row);
      // Match latest(root), including a legacy root row or a newer test in the same thread.
      if (!latest.has(task.root)) latest.set(task.root, task);
      if (!latest.has(task.id)) latest.set(task.id, task);
      if (task.test) continue;
      const card = cards.get(task.root);
      // Newest first, so the title ends up the first task's: a thread keeps its name.
      if (card) {
        card.tasks += 1;
        card.title = task.title;
        // An earlier task of it is at work: the thread works, whatever waits behind.
        if ((task.status === "sent" || task.status === "working") && !task.queued) card.queued = false;
      } else {
        const waiting = task.status === "needs_you" && !task.settled;
        const queued = task.queued && (task.status === "sent" || task.status === "working");
        cards.set(task.root, { id: task.root, title: task.title, status: task.status, runs: task.runs, tasks: 1, updatedAt: task.updatedAt, waiting, queued });
      }
    }
    return [...cards].map(([root, card]) => ({ card, latest: latest.get(root)! }));
  }

  /**
   * The task a follow-up of `id` carries on from: the newest task of the thread `id` belongs to (`id` may be any of
   * its tasks, or the thread's own id even once its first task is gone). null when there is no such thread, or it
   * ran on a retired line (listed only: it is never carried on, nor moved to another place).
   */
  continuing(id: string): Task | null {
    const named = this.get(id);
    const latest = this.latest(named?.root ?? id);
    return latest && !latest.test && latest.runs !== "retired" ? latest : null;
  }

  /** The files a thread here had when last looked at, and when that was; null when it has not been looked at. */
  filesOf(root: string): { files: ThreadFileEntry[]; at: number } | null {
    const [row] = this.sql<{ files: string; at: number }>`SELECT files, at FROM res_thread_files WHERE root = ${root}`;
    return row ? { files: JSON.parse(row.files) as ThreadFileEntry[], at: row.at } : null;
  }

  /** What a thread here has now, as its own listFiles gives it. */
  noteFiles(root: string, files: ThreadFileEntry[]): void {
    const kept = files.slice(0, FILES_KEPT).map(({ path, size, at }) => ({ path, size, at }));
    this.sql`INSERT INTO res_thread_files (root, files, at) VALUES (${root}, ${JSON.stringify(kept)}, ${Date.now()})
      ON CONFLICT(root) DO UPDATE SET files = excluded.files, at = excluded.at`;
  }

  /** Threads here whose files have not been looked at since their newest task changed, the newest first. */
  staleFiles(limit = FILES_LOOKS): string[] {
    return this.sql<{ root: string }>`SELECT t.root AS root FROM res_tasks t LEFT JOIN res_thread_files f ON f.root = t.root
      WHERE t.runs = 'local' AND t.root != '' AND t.test = 0
      GROUP BY t.root HAVING MAX(f.at) IS NULL OR MAX(f.at) < MAX(t.updated_at)
      ORDER BY MAX(t.updated_at) DESC LIMIT ${limit}`.map((row) => row.root);
  }

  /**
   * Threads whose words contain any of `words` (separated by spaces, letters in either case): what each task was
   * asked, its title, what it reported and its links, and the names of the files it made. The ones with more of the
   * words first, then the newest; with no words, the newest threads. With `span`, only threads with a task sent or
   * updated in it. Tests are left out.
   */
  find(words: string, limit = FOUND_MAX, span?: { from: number; to: number }): FoundThread[] {
    const terms = words.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    const inSpan = (at: number) => !span || (at >= span.from && at < span.to);
    const byRoot = new Map<string, Task[]>();
    for (const task of this.sql<Row>`SELECT * FROM res_tasks WHERE test = 0 ORDER BY created_at DESC, rowid DESC`.map(taskOf)) {
      const list = byRoot.get(task.root);
      if (list) list.push(task);
      else byRoot.set(task.root, [task]);
    }
    const found: (FoundThread & { hits: number })[] = [];
    for (const [root, tasks] of byRoot) {
      // Newest first: the last one is where the thread started.
      if (!tasks.some((task) => inSpan(task.createdAt) || inSpan(task.updatedAt))) continue;
      const files = this.filesOf(root)?.files ?? [];
      const said = tasks.flatMap((task) => [task.title, task.job, task.summary, ...task.links]).join("\n").toLowerCase();
      const named = files.map((file) => file.path.toLowerCase());
      const hits = terms.filter((term) => said.includes(term) || named.some((path) => path.includes(term))).length;
      if (terms.length && !hits) continue;
      const latest = tasks[0];
      const reported = tasks.find((task) => task.summary);
      const linked = tasks.find((task) => task.links.length);
      // Files whose names have the words come first.
      const hasWord = (path: string) => terms.some((term) => path.toLowerCase().includes(term));
      const paths = [...files.filter((file) => hasWord(file.path)), ...files.filter((file) => !hasWord(file.path))].map((file) => file.path);
      found.push({
        hits,
        id: root,
        title: tasks.at(-1)!.title,
        status: latest.status,
        runs: latest.runs,
        tasks: tasks.length,
        updatedAt: Math.max(...tasks.map((task) => task.updatedAt)),
        asked: oneLine(tasks.at(-1)!.job, ASKED_SHOWN),
        progress: latest.status === "sent" || latest.status === "working" ? oneLine(latest.progress, ASKED_SHOWN) : "",
        report: reported ? oneLine(reported.summary, REPORT_SHOWN) : "",
        links: linked?.links.slice(0, 4) ?? [],
        files: paths.slice(0, FILES_SHOWN),
        moreFiles: Math.max(0, paths.length - FILES_SHOWN)
      });
    }
    // A stable sort: among threads with as many of the words, the newest stay first.
    return found.sort((a, b) => b.hits - a.hits).slice(0, limit).map(({ hits: _, ...thread }) => thread);
  }

  /**
   * Keeps the newest tasks. Returns the threads that ran here or on GitHub Actions and have no task left, so the host
   * can delete them with their files.
   */
  prune(): string[] {
    // Threads here, and ones on GitHub Actions, which keep the files their runs handed back here.
    const before = new Set(this.sql<{ root: string }>`SELECT DISTINCT root FROM res_tasks WHERE runs IN ('local', 'linux') AND root != ''`.map((row) => row.root));
    this.writeTask`DELETE FROM res_tasks WHERE id NOT IN (SELECT id FROM res_tasks ORDER BY created_at DESC, rowid DESC LIMIT ${TASKS_KEPT})`;
    this.sql`DELETE FROM res_thread_files WHERE root NOT IN (SELECT root FROM res_tasks)`;
    const after = new Set(this.sql<{ root: string }>`SELECT DISTINCT root FROM res_tasks WHERE runs IN ('local', 'linux') AND root != ''`.map((row) => row.root));
    return [...before].filter((root) => !after.has(root));
  }
}
