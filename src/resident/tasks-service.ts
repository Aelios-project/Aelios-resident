import { webSearchTool } from "agents/websearch/ai-sdk";
import { asSchema, tool, type JSONSchema7, type LanguageModel, type ToolSet, type UIMessage } from "ai";
import { z } from "zod";
import { aeliosConfig, memoryTools } from "../aelios";
import { keep, loadAll, markedFile, type Attachment } from "../attachments";
import {
  LOCAL_QUIET_MAX_MINUTES, LOCAL_QUIET_MINUTES, QUIET_MINUTES, TASKS_PER_TURN, TaskStore, TASK_DESCRIPTION,
  carriesOnUnasked, localBrief, parseProgress, parseResult, payload, quietNote, resultNote, taskOfNote,
  type NewTask, type Task, type TaskCard, type TaskExecution, type TaskRoutes, type ThreadWorkerPort
} from "../cloud-tasks";
import { fakeModel } from "../fake-model";
import { findTools, type FindHost } from "../find-tools";
import { fileTools, type FileHost } from "../made-files";
import type { WorkKind } from "../machine";
import { GRANTED_TEXT } from "../machine-grant";
import type { MediaStore } from "../media-store";
import type { Sql } from "../sticker-store";
import { RECOMMENDED_ROLES, ROLES_MAX, RoleStore, unknownRole, withRole, type Role } from "../task-roles";
import { carryOver, markTakenOver, stillTakeable, unfinishedWithTitle } from "../takeover";
import type { Effort } from "../thinking";
import { submissionOf } from "../thread-wait";
import type { StepLike } from "../usage";
import { webFetchTool, type Reader } from "../web/fetch";
import { httpRequestTool } from "../web/http-request";
import { searchSource } from "../web/search";
import type { SiteKey } from "../web/site-keys";
import type { HandsService } from "./hands-service";
import type { MachineService } from "./machine-service";
import { ThreadViewService, type WebThread } from "./thread-view";

export type { WebThread, WebThreadLine } from "./thread-view";

const DEFAULT_THREAD_MODEL = "@cf/zai-org/glm-4.7-flash";

/** cloud_task's input. */
type TaskInput = { title: string; job: string; repo?: string; follow_up_of?: string; execution?: TaskExecution; role?: string; files?: string[] };

type TaskSchedule = [seconds: number, callback: "taskQuiet", data: { id: string }]
  | [seconds: number, callback: "runLocalTask", data: { id: string; code: string }];
type TasksHost = Pick<FindHost, "chatHits" | "chatAround"> & {
  sql: Sql;
  env: Pick<Env, "CLOUD_TASK_QUIET_MINUTES" | "CLOUD_TASK_API_BASE" | "FAKE_MODEL">;
  cfg(): Env;
  timeZone(): string;
  threads: ThreadWorkerPort;
  machine(): Pick<MachineService, "active" | "enqueue" | "unsettled" | "answered" | "expire" | "asked" | "grantFor" | "asks" | "steps" | "webMachineSteps" | "helperForThread" | "pushWaitingAsks">;
  hands(): Pick<HandsService, "fireHands" | "keepTaskFile" | "startWait" | "waitFor" | "githubStatus">;
  model(id: string, effort?: Effort): LanguageModel;
  requestId(): string | undefined;
  writingLetter(): boolean;
  fromUser(id: string): boolean;
  messages(): readonly UIMessage[];
  textOf(message: UIMessage | undefined): string;
  media(): MediaStore;
  schedule(...call: TaskSchedule): Promise<unknown>;
  removeThreadNotes(root: string): void;
  webFetchOn(): boolean;
  webReader(): Reader;
  pictureTools(): ToolSet;
  mcpTools(): ToolSet;
  siteKeys(): readonly SiteKey[];
  recordUsage(step: StepLike): void;
  submitMessages(messages: UIMessage[], options: { idempotencyKey: string }): Promise<unknown>;
  noteOrigin(origin: string): Promise<void>;
  origin(): Promise<string | undefined>;
  webSay(text: string): Promise<{ status: string } | { error: string }>;
};

/** Owns task admission, execution and role settings. */
export class TasksService {
  private readonly threadView: ThreadViewService;

  constructor(private readonly host: TasksHost) {
    this.threadView = new ThreadViewService({
      store: () => this.store(),
      syncPrs: () => this.syncPrs(),
      isOn: () => this.isOn(),
      machine: () => this.host.machine(),
      threads: host.threads
    });
  }

  startTurn(): void {
    if (this.#turnTasks.size > 20) this.#turnTasks.clear();
  }

  clearTurn(requestId: string): void { this.#turnTasks.delete(requestId); }
  sentToday(): number { return this.store().sentToday(); }
  open(): number { return this.store().open(); }

  #taskStore: TaskStore | null = null;
  // Tasks each running turn has sent.
  #turnTasks = new Map<string, number>();

  store(): TaskStore {
    return this.#taskStore ??= new TaskStore(this.host.sql);
  }

  #roleStore: RoleStore | null = null;
  private taskRoles(): RoleStore {
    return this.#roleStore ??= new RoleStore(this.host.sql);
  }

  /** The settings page's roles: saved (added or changed) or removed; the list as it now is. */
  webSaveRole(input: { name?: unknown; template?: unknown; model?: unknown; machineModel?: unknown; family?: unknown }): { roles: Role[] } | { error: string } {
    const saved = this.taskRoles().save(input);
    return "error" in saved ? saved : { roles: this.taskRoles().list() };
  }

  webRemoveRole(name: string): { roles: Role[] } {
    this.taskRoles().remove(name);
    return { roles: this.taskRoles().list() };
  }

  // Off unless they turn it on. Threads here need nothing more; a GitHub token adds GitHub Actions.
  isOn(): boolean {
    return this.host.cfg().CLOUD_TASKS?.trim().toLowerCase() === "on";
  }

  // http_request for threads here (web/http-request.ts): off unless they turn it on, and only with background help.
  private threadHttpOn(): boolean {
    return this.isOn() && this.host.cfg().CLOUD_TASK_HTTP?.trim().toLowerCase() === "on";
  }

  /** Their GitHub token, for the hands on GitHub Actions (hands-repo.ts); "" without one. */
  githubToken(): string {
    return this.isOn() ? (this.host.cfg().CLOUD_TASK_GITHUB_TOKEN?.trim() ?? "") : "";
  }

  /** Where jobs can run besides the resident's own threads. */
  private taskRoutes(): TaskRoutes {
    return { linux: Boolean(this.githubToken()), machine: this.isOn() && Boolean(this.host.machine().active()) };
  }

  /** How it stands, for the settings page and /status. */
  mode(): "off" | "local" | "linux" {
    if (!this.isOn()) return "off";
    return this.taskRoutes().linux ? "linux" : "local";
  }

  quietMinutes(): number {
    const minutes = Number(this.host.env.CLOUD_TASK_QUIET_MINUTES);
    return Number.isFinite(minutes) && minutes > 0 ? minutes : QUIET_MINUTES;
  }

  /**
   * The model threads work with, here and on GitHub Actions: the task's role's when it has one, else the one picked
   * for threads, else Workers AI's.
   */
  private threadModel(task?: Task): string {
    const own = task?.role ? this.taskRoles().get(task.role)?.model : "";
    if (own) return own;
    const picked = this.host.cfg().CLOUD_TASK_MODEL?.trim();
    if (picked) return picked;
    return this.host.env.FAKE_MODEL === "true" ? "fake" : DEFAULT_THREAD_MODEL;
  }

  /**
   * The threads' model as something to call: through Aelios (marked auxiliary, so nothing is recorded) or a box.
   * `effort` sets how hard it thinks, for one-shot work outside a thread (the voice translation).
   */
  threadModelToCall(task?: Task, effort?: Effort) {
    const name = this.threadModel(task);
    if (name === "fake" && this.host.env.FAKE_MODEL === "true") return { name, model: fakeModel() };
    return { name, model: this.host.model(name, effort) };
  }

  /**
   * cloud_task, and find (find-tools.ts), which finds earlier work and talk again, once
   * CLOUD_TASKS is on: a resident kept for chatting alone carries none of them. Their words and choices are the
   * same whatever is set up, so the prompt cache holds when a place is turned on or off (TASK_DESCRIPTION); sendTask
   * picks the place.
   */
  tools(fileHost: FileHost): ToolSet {
    if (!this.isOn()) return {};
    return {
      cloud_task: tool({
        description: TASK_DESCRIPTION,
        inputSchema: z.object({
          title: z.string().describe("A few words in their language, for the task's card."),
          job: z.string().describe("The whole job, for a thread that knows nothing else."),
          repo: z.string().optional().describe("owner/name of the GitHub repository to work in, if there is one."),
          execution: z.enum(["local", "linux", "machine"]).optional().describe("Where it runs, from the description. Leave it out for the usual place."),
          files: z.array(z.string()).max(3).optional().describe("Keys (key=…) of files they attached in the chat, to hand to the thread. Only for a thread on their machine."),
          follow_up_of: z.string().optional().describe("The id (t_…) of an earlier task or thread this one continues; find finds it."),
          role: z.string().optional().describe("A role from their settings page (coder, reviewer, researcher, or one they added): its instructions go before your job and its threads use its model, so write only what this job needs. A follow-up keeps its thread's role.")
        }),
        execute: async (input) => this.sendTask(input as TaskInput)
      }),
      ...findTools(this.findHost()),
      ...fileTools(fileHost)
    };
  }

  /** Tasks waiting on a pull request learn from GitHub that it was merged or closed (cached, failures ignored). */
  private async syncPrs(): Promise<void> {
    await this.store().syncPrs(this.githubToken(), this.host.env.CLOUD_TASK_API_BASE).catch(() => {});
  }

  /** What find needs (find-tools.ts). */
  private findHost(): FindHost {
    const { threads } = this.host;
    return {
      store: this.store(),
      tz: this.host.timeZone(),
      syncPrs: () => this.syncPrs(),
      threadStarted: (root) => threads.has(root),
      threadSteps: (root) => this.host.machine().steps(root, 5),
      threadFiles: async (root) => (threads.has(root) ? (await threads.get(root)).listFiles().catch(() => null) : null),
      threadFile: async (root, path) => (threads.has(root) ? (await threads.get(root)).fileBytes(path).catch(() => null) : null),
      chatHits: (query, before, page, skip) => this.host.chatHits(query, before, page, skip),
      chatAround: (id) => this.host.chatAround(id),
      answering: () => this.host.messages().findLast((message) => message.role === "user")?.id ?? ""
    };
  }

  /** The place a job asked for in cloud_task goes to: local, or linux when it is set up. */
  private placeFor(asked: TaskExecution | undefined): TaskExecution | undefined | { error: string } {
    if (!asked || asked === "local" || this.taskRoutes()[asked]) return asked;
    if (asked === "machine") return { error: "Not sent: no machine is paired with this resident (settings page → 后台帮忙). Tell them." };
    return { error: `Not sent: ${asked} is not set up on their settings page; only local is. Send it to local if a thread without a shell can do it, or tell them.` };
  }

  /**
   * Why no task can be sent in this turn; null when one can. Without them asking, only the thread whose report this
   * turn answers can be carried on (carriesOnUnasked).
   */
  private taskRefusal(follows: Task | null): string | null {
    const id = this.host.requestId();
    const reported = taskOfNote(this.host.textOf(this.host.messages().findLast((message) => message.role === "user")));
    const unasked = follows !== null && reported !== null && this.store().get(reported)?.root === follows.root && carriesOnUnasked(follows);
    if (!id || this.host.writingLetter() || !(this.host.fromUser(id) || unasked)) return "Not sent: a task is sent only when they ask for it in a message of theirs.";
    if ((this.#turnTasks.get(id) ?? 0) >= TASKS_PER_TURN) return `Not sent: at most ${TASKS_PER_TURN} tasks per reply.`;
    return null;
  }

  private async sendTask(input: TaskInput): Promise<Record<string, unknown>> {
    const earlier = input.follow_up_of?.trim() ?? "";
    // Any task of a thread, or the thread itself: it carries on from the thread's newest task.
    const follows = earlier ? this.store().continuing(earlier) : null;
    const refused = this.taskRefusal(follows);
    if (refused) return { error: refused };
    if (earlier && !follows) {
      const named = this.store().get(earlier);
      if (this.store().latest(named?.root ?? earlier)?.runs === "retired") return { error: `Thread ${earlier} ran on a line that is no longer in use: it cannot be carried on. Send a new task instead.` };
      return { error: `No task or thread ${earlier}. find with in threads finds them.` };
    }
    const roles = this.taskRoles();
    const roleName = input.role?.trim().toLowerCase() || follows?.role || "";
    const role = roleName ? roles.get(roleName) : null;
    if (roleName && !role && input.role?.trim()) return { error: unknownRole(roleName, roles.list()) };
    const execution = this.placeFor(input.execution);
    if (typeof execution === "object") return execution;
    const id = this.host.requestId()!;
    this.#turnTasks.set(id, (this.#turnTasks.get(id) ?? 0) + 1);
    // A new thread on the machine whose title is an unfinished thread's takes that work over (takeover.ts).
    const taken = !follows && execution === "machine" ? unfinishedWithTitle(this.store(), input.title, (root) => this.host.machine().unsettled(root)) : null;
    const sentJob = role ? withRole(role, input.job) : input.job;
    const job = taken ? carryOver(sentJob, taken, this.store()) : sentJob;
    const unasked = this.host.fromUser(id) ? 0 : follows!.unasked + 1;
    const files: Attachment[] = [];
    const sent = this.host.messages().filter((message) => message.role === "user").map((message) => this.host.textOf(message));
    for (const key of input.files ?? []) {
      const kept = this.host.media().get(key);
      const file = kept && markedFile(sent, key, kept.bytes.length);
      if (!file) return { error: `No attached file with key ${key}.` };
      files.push(file);
    }
    const task = await this.startTask(
      { title: input.title, job, repo: input.repo?.trim() || follows?.repo, follows: follows?.id, execution, role: role?.name ?? "", unasked },
      follows,
      files
    );
    if ("error" in task) return { error: task.error };
    // startTask awaits scheduling: the old thread may have changed while the new work was being sent.
    if (taken && stillTakeable(this.store(), taken, (root) => this.host.machine().unsettled(root))) {
      markTakenOver(this.store(), taken, task.root);
      this.host.machine().answered(taken.root);
    }
    return { task: task.id, title: task.title, runs: task.runs, session_url: task.sessionUrl, note: `Sent. Its result comes back to you later as a note.${taken ? ` It carries over the unfinished work of thread ${taken.root}.` : ""}` };
  }

  /** Adds a task and either starts it on a thread here or on GitHub Actions; sets a quiet check too. */
  private async startTask(input: NewTask, follows: Task | null, files: Attachment[] = [], grant = ""): Promise<Task | { error: string }> {
    if (!this.isOn()) return { error: "后台帮忙关着" };
    const routes = this.taskRoutes();
    // A follow-up stays where its thread ran, while that is still set up.
    const stays = follows && (follows.runs === "local" || (follows.runs !== "retired" && routes[follows.runs])) ? follows.runs : null;
    const execution: TaskExecution = input.execution ?? stays ?? "local";
    if (execution === "linux" && !routes.linux) return { error: "还没接 GitHub Actions：设置页里填一个 GitHub token" };
    // A thread on the machine stays there: its session is there.
    if (follows?.runs === "machine" && execution !== "machine") return { error: "这条线程在机器上，接着做也只能在机器上；要换地方就新派一单" };
    if (files.length && execution !== "machine") return { error: "Files and pictures only go to a thread on their machine; this one runs elsewhere." };
    const store = this.store();
    const added = store.add({ ...input, execution });
    if ("error" in added) return added;
    if (execution === "machine") {
      // Theirs goes in at once (the running turn stops); the resident's own follow-up waits its turn.
      const kind: WorkKind = input.direct ? "say" : follows ? "mail" : "job";
      try {
        this.host.machine().enqueue(added.task, kind, input.job, files, this.taskRoles().get(added.task.role), grant);
      } catch (error) {
        store.drop(added.task.id);
        return { error: error instanceof Error ? error.message : String(error) };
      }
      store.sent(added.task.id, "");
      await this.host.schedule(this.quietMinutes() * 60, "taskQuiet", { id: added.task.id });
      await this.pruneTasks();
      return store.get(added.task.id) ?? added.task;
    }
    if (execution === "local") {
      store.sent(added.task.id, "");
      try {
        await this.host.schedule(1, "runLocalTask", { id: added.task.id, code: added.code });
      } catch (error) {
        store.drop(added.task.id);
        return { error: `线程没排上：${error instanceof Error ? error.message : String(error)}` };
      }
      await this.host.schedule(Math.min(this.quietMinutes(), LOCAL_QUIET_MINUTES) * 60, "taskQuiet", { id: added.task.id });
      await this.pruneTasks();
      return store.get(added.task.id) ?? added.task;
    }
    const job = payload(added.task, added.code, follows);
    const fired = await this.host.hands().fireHands(job);
    if ("error" in fired) {
      store.drop(added.task.id);
      return fired;
    }
    store.sent(added.task.id, fired.sessionUrl);
    await this.host.schedule(this.quietMinutes() * 60, "taskQuiet", { id: added.task.id });
    await this.pruneTasks();
    return store.get(added.task.id) ?? added.task;
  }

  /** Keeps the newest tasks; a thread with no task left goes too, with its files. */
  private async pruneTasks(): Promise<void> {
    for (const root of this.store().prune()) {
      this.host.removeThreadNotes(root);
      if (!this.host.threads.has(root)) continue;
      await this.host.threads.delete(root).catch((error) => console.error("task: thread not deleted", { error: String(error) }));
    }
  }

  /** Tools a thread here may use: search, web pages, APIs when allowed, memory, notebook, MCP, and reporting. Its files are its own. */
  private localTaskTools(task: Task, code: string): ToolSet {
    const tools: ToolSet = {};
    const memory = aeliosConfig(this.host.cfg());
    if (memory) Object.assign(tools, memoryTools(memory));
    const source = searchSource(this.host.cfg());
    if (source) {
      tools.web_search = webSearchTool({
        source,
        description: "Search the web for current information: news, facts, prices, events. Open a result with web_fetch.",
        maxDescriptionChars: 400
      });
    }
    if (this.host.webFetchOn()) tools.web_fetch = webFetchTool(this.host.webReader());
    Object.assign(tools, this.host.pictureTools());
    if (this.threadHttpOn()) {
      tools.http_request = httpRequestTool(this.host.siteKeys(), (path, bytes) => this.host.hands().keepTaskFile(task, path, bytes), (request) => this.host.hands().startWait(task, request));
    }
    Object.assign(tools, this.host.mcpTools());
    tools.report_progress = tool({
      description: "Send one short progress line in the job's language while you work.",
      inputSchema: z.object({ line: z.string().describe("What step you are on, in one short line.") }),
      execute: async ({ line }) => (await this.taskReport(task.id, code, "progress", { line })).body
    });
    tools.report_result = tool({
      description: "Report the result once when you are done, or stuck on something only they can decide.",
      inputSchema: z.object({
        status: z.enum(["done", "failed", "needs_you"]),
        summary: z.string().describe("A few sentences in the job's language: what you did, the files you made, and what they need to know or decide."),
        links: z.array(z.string()).optional().describe("Relevant https links, at most 8."),
        choices: z
          .array(z.string())
          .optional()
          .describe("With needs_you: up to 4 short answers they can pick with one tap, a few words each, in the job's language.")
      }),
      execute: async (input) => (await this.taskReport(task.id, code, "result", input)).body
    });
    return tools;
  }

  private workerTask(id: string, code: string): Task {
    const task = this.store().reporting(id, code);
    if (!task || task === "expired") throw new Error("Invalid task capability");
    return task;
  }

  /** Host-only provider settings and JSON tool descriptors; never inserted into the thread's history. */
  async taskWorkerConfig(id: string, code: string) {
    const task = this.workerTask(id, code);
    const tools = this.localTaskTools(task, code);
    const descriptors = await Promise.all(Object.entries(tools).map(async ([name, item]) => ({
      name, description: typeof item.description === "string" ? item.description : "", schema: await asSchema(item.inputSchema).jsonSchema as JSONSchema7
    })));
    const model = this.threadModel(task);
    return {
      model, memory: aeliosConfig(this.host.cfg()),
      tools: descriptors
    };
  }

  /** Runs one of the host's tools for a thread. What goes back is what the model would see here (toModelOutput). */
  async taskWorkerTool(id: string, code: string, name: string, input: unknown) {
    const task = this.workerTask(id, code);
    if (!["sent", "working"].includes(task.status)) return { error: "Task already finished" };
    const item = this.localTaskTools(task, code)[name];
    if (!item?.execute) throw new Error("Unknown task tool");
    const schema = asSchema(item.inputSchema);
    const checked = schema.validate ? await schema.validate(input) : { success: true as const, value: input };
    if (!checked.success) throw new Error("Invalid task tool input");
    const toolCallId = `task_${id}`;
    const output = await item.execute(checked.value as never, { toolCallId, messages: [], context: undefined });
    if (!item.toModelOutput) return output;
    const shown = await item.toModelOutput({ toolCallId, input: checked.value as never, output });
    return shown.type === "text" || shown.type === "json" ? shown.value : output;
  }

  async taskWorkerUsage(id: string, code: string, step: StepLike): Promise<void> {
    this.workerTask(id, code);
    this.host.recordUsage(step);
  }

  async taskWorkerFinished(id: string, code: string, result: unknown, submission?: string): Promise<void> {
    const task = this.workerTask(id, code);
    // A turn that ended to wait on a slow job: the task is still at work, and the turn the wait wakes brings the
    // answer (that one counts, even if it ends before the wait has noted that it woke it).
    const wait = await this.host.hands().waitFor(id);
    if (wait?.pending && submission !== submissionOf(id, wait)) return;
    if (["sent", "working", "quiet"].includes(task.status)) await this.taskReport(id, code, "result", result);
  }

  /** Starts a task on its thread here: the thread keeps its conversation and files, and does its tasks in turn. */
  async runLocalTask(job: { id: string; code: string }): Promise<void> {
    const task = this.workerTask(job.id, job.code);
    if (!["sent", "working"].includes(task.status)) return;
    try {
      const child = await this.host.threads.get(task.root);
      // A task that follows one done elsewhere brings its report; one done here is in the thread already.
      const follows = task.follows ? this.store().get(task.follows) : null;
      // The one-time reporting code belongs to host RPC, never to model-visible messages.
      await child.enqueue({ id: task.id, code: job.code, brief: localBrief(task, follows && follows.runs !== "local" ? follows : null) });
    } catch (error) {
      console.error("task: thread did not start", { error: String(error) });
      await this.taskWorkerFinished(job.id, job.code, { status: "failed", summary: "线程没能开起来。" });
    }
  }

  /** A report from a task's session: a progress line, or its result (which the resident then tells them about). */
  async taskReport(id: string, code: string, kind: "progress" | "result", body: unknown): Promise<{ status: number; body: { ok?: boolean; error?: string } }> {
    const store = this.store();
    const task = store.reporting(id, code);
    if (!task) return { status: 403, body: { error: "unknown task, or the wrong code" } };
    if (task === "expired") return { status: 410, body: { error: "this task is too old to report" } };
    if (kind === "progress") {
      const progress = parseProgress(body);
      if ("error" in progress) return { status: 400, body: progress };
      return store.progress(id, progress.line) ? { status: 200, body: { ok: true } } : { status: 429, body: { error: "too many progress lines" } };
    }
    const result = parseResult(body);
    if ("error" in result) return { status: 400, body: result };
    if (store.result(id, result)) await this.tellAboutTask(store.get(id)!, (task) => resultNote(task));
    await this.host.machine().pushWaitingAsks();
    return { status: 200, body: { ok: true } };
  }

  /**
   * Scheduled at sending: a task that has not reported by then has gone quiet, unless progress is still coming.
   * A thread here is asked first: its result may not have got through (Think does not retry that call).
   */
  async taskQuiet(payload: { id: string }): Promise<void> {
    const store = this.store();
    const pending = store.get(payload.id);
    if (pending?.runs === "local" && (pending.status === "sent" || pending.status === "working")) {
      const code = store.codeOf(pending.id) ?? "";
      // Waiting on a slow job is still being at work; after one, its latest turn is the one to look at.
      const wait = await this.host.hands().waitFor(pending.id);
      const report = wait?.pending
        ? null
        : this.host.threads.has(pending.root)
          ? await (await this.host.threads.get(pending.root)).finishedReport(submissionOf(pending.id, wait)).catch(() => null)
          : { status: "failed", summary: "线程没开起来。" };
      if (report) {
        await this.taskWorkerFinished(pending.id, code, report);
        return;
      }
      // Still at work: look again in a while, up to a few hours.
      if (Date.now() - pending.createdAt < LOCAL_QUIET_MAX_MINUTES * 60_000) {
        await this.host.schedule(LOCAL_QUIET_MINUTES * 60, "taskQuiet", payload);
        return;
      }
    }
    if (pending?.runs === "machine") this.host.machine().expire();
    const decided = store.quiet(payload.id);
    if (decided === "wait") {
      await this.host.schedule(60 * 60, "taskQuiet", payload);
      return;
    }
    const task = decided === "quiet" ? store.get(payload.id) : null;
    if (!task) return;
    const minutes = task.runs === "local" ? LOCAL_QUIET_MAX_MINUTES : this.quietMinutes();
    const n = minutes >= 60 ? Math.round(minutes / 60) : Math.max(1, Math.round(minutes));
    await this.tellAboutTask(task, (t) => quietNote(t, `${n} ${minutes >= 60 ? "hour" : "minute"}${n === 1 ? "" : "s"}`));
  }

  /** A turn of the resident's, after any running one, in which it tells them what became of a task. */
  async tellAboutTask(task: Task, note: (task: Task) => string): Promise<void> {
    const at = Date.now();
    const message = { id: `task_${task.id}_${at}`, role: "user", parts: [{ type: "text", text: note(task) }], metadata: { at } } as UIMessage;
    await this.host.submitMessages([message], { idempotencyKey: message.id }).catch((error) => console.error("task: note not queued", { error: String(error) }));
  }

  /** The current cards of the tasks a reply sent or reported on. */
  cards(ids: readonly string[]): TaskCard[] | undefined {
    if (!ids.length) return undefined;
    const store = this.store();
    const cards = ids.map((id) => store.get(id)).filter((task): task is Task => Boolean(task)).map((task) => store.card(task));
    return cards.length ? cards : undefined;
  }

  /** The settings page's 后台帮忙: how it is set up, the scheduled task's prompt, the recent tasks. */
  async webTasks(origin?: string): Promise<{
    on: boolean;
    configured: boolean;
    mode: "off" | "local" | "linux";
    origin: string;
    github: { on: boolean; repo: string; url: string; problem: string; tokenPage: string };
    today: number;
    tasks: TaskCard[];
    open: number;
    roles: Role[];
    recommendedRoles: readonly Role[];
    rolesMax: number;
  }> {
    if (origin) await this.host.noteOrigin(origin);
    const own = (await this.host.origin()) ?? "";
    const mode = this.mode();
    const github = await this.host.hands().githubStatus();
    return {
      on: this.isOn(),
      configured: mode !== "off",
      mode,
      github,
      origin: own,
      today: this.store().sentToday(),
      tasks: this.store().recent(10).map((task) => this.store().card(task)),
      // Threads at work or waiting for her, as 线程 lists them (tests are not threads): the count on its button.
      open: this.store()
        .threads()
        .filter((thread) => thread.status === "sent" || thread.status === "working" || thread.waiting).length,
      roles: this.taskRoles().list(),
      recommendedRoles: RECOMMENDED_ROLES,
      rolesMax: ROLES_MAX
    };
  }

  /** The settings page's 试一下: a small task that only reports back, on GitHub Actions if that is set up. */
  async webTestTask(origin: string, place?: TaskExecution): Promise<Awaited<ReturnType<TasksService["webTasks"]>> | { error: string }> {
    await this.host.noteOrigin(origin);
    const job =
      'This is a test from the resident\'s settings page, to see that a thread starts and can report back. Do nothing else: send the progress line "收到了", then report the result with status done and the summary "接通了".';
    const routes = this.taskRoutes();
    const execution: TaskExecution = place ?? (routes.linux ? "linux" : "local");
    const task = await this.startTask({ title: "接通测试", job, test: true, execution }, null);
    return "error" in task ? task : this.webTasks();
  }

  webThreads() { return this.threadView.webThreads(); }
  webThread(root: string) { return this.threadView.webThread(root); }
  webThreadFile(root: string, path: string) { return this.threadView.webThreadFile(root, path); }

  /**
   * What they write to a thread here themselves: it goes to that thread as a task of its own, not to the resident.
   * `grant` is set only by her 允许 on an approval card (webChoose): the machine allows that one action once.
   */
  async webThreadSay(root: string, text: string, attached: { pictures?: unknown; files?: unknown } = {}, grant = ""): Promise<WebThread | { error: string }> {
    if (!this.isOn()) return { error: "后台帮忙关着" };
    const tasks = this.store().thread(root);
    const latest = tasks.at(-1);
    if (!latest) return { error: "没有这条线程，可能太旧被清掉了" };
    if (latest.runs !== "local" && latest.runs !== "machine") return { error: "这条线程不在住户这里，去它自己的会话里说" };
    const loaded = loadAll(attached.pictures, attached.files);
    if ("error" in loaded) return loaded;
    if (loaded.length && latest.runs !== "machine") return { error: "图片和文件只能发给在机器上跑的线程" };
    let job = text.trim();
    if (!job && !loaded.length) return { error: "写点什么再发" };
    if (loaded.length) job = `${job}${job ? "\n\n" : ""}[attached: ${loaded.map((item) => item.name).join(", ")}]`;
    const files = loaded.length ? keep(this.host.media(), loaded) : [];
    if ("error" in files) return files;
    // On the machine their words go straight to its session, stopping a running turn (machine.ts).
    const started = await this.startTask({ title: tasks[0].title, job, repo: latest.repo, follows: latest.id, execution: latest.runs, direct: true }, latest, files, grant);
    if ("error" in started) for (const file of files) this.host.media().remove(file.key);
    else if (latest.runs === "machine") this.host.machine().answered(root); // their words answer what the thread asked
    return "error" in started ? started : this.webThread(root);
  }

  /** An answer picked on a thread's card that waits for their decision: to the thread, or else to the resident. */
  async webChoose(taskId: string, choice: string): Promise<{ ok: true } | { error: string }> {
    const store = this.store();
    const task = store.get(taskId);
    // A machine ask can still be open when its task is no longer the thread's newest, or when it lists no options.
    const open = task?.runs === "machine" && this.host.machine().asked(task.root, taskId);
    if (!task || (!store.choose(taskId, choice) && !open)) return { error: "这张卡已经不等你选了" };
    // 允许 on an approval that ran out of time: the machine allows that same action once, without asking again.
    const grant = open && choice === "允许" ? this.host.machine().grantFor(task.root, taskId) : "";
    if (task.runs === "local" || task.runs === "machine") {
      const said = await this.webThreadSay(task.root, grant ? GRANTED_TEXT : choice, {}, grant);
      if (!("error" in said)) return { ok: true };
    }
    const sent = await this.host.webSay(`关于「${task.title}」：${choice}`);
    if ("error" in sent) return sent;
    if (task.runs === "machine") this.host.machine().answered(task.root, taskId);
    return { ok: true };
  }
  /** She says a task that waits for her needs nothing more: its card stops asking. The resident is not told. */
  webSettle(taskId: string): { ok: true } | { error: string } {
    const task = this.store().get(taskId);
    const cleared = task?.runs === "machine" && this.host.machine().answered(task.root, taskId);
    return this.store().settle(taskId) || cleared ? { ok: true } : { error: "这张卡已经不等你了" };
  }
}
