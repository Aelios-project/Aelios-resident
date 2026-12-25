import { generateText, type LanguageModel } from "ai";
import { LOCAL_TASK_OUTPUT, handedPath, type Task, type TaskStore, type ThreadWorkerPort } from "../cloud-tasks";
import { TOKEN_PAGE, WORKFLOW, dispatchHands, fingerprint, setUpHands, type HandsRepo } from "../hands-repo";
import { fromOpenAI, toOpenAI } from "../openai-chat";
import { checkWait, startWait, type Wait, type WaitHost } from "../thread-wait";
import type { StepLike } from "../usage";
import type { WaitRequest } from "../web/http-request";
import type { SiteKey } from "../web/site-keys";

const HANDS_MODEL_CALLS = 40;
const HANDS_FILES = 100;
const HANDS_FILES_BYTES = 50 * 1024 * 1024;
const HANDS_MODEL_MINUTES = 5;

type HandsHost = {
  storage: Pick<DurableObjectStorage, "get" | "put" | "delete">;
  apiBase?: string;
  tasks(): TaskStore;
  threads: Pick<ThreadWorkerPort, "get">;
  githubToken(): string;
  noteOrigin(origin: string): Promise<void>;
  scheduleQuiet(id: string): Promise<unknown>;
  scheduleWait(seconds: number, payload: { id: string; round: number }): Promise<unknown>;
  threadModel(task: Task): { name: string; model: LanguageModel };
  cacheOptions(): NonNullable<Parameters<typeof generateText>[0]["providerOptions"]>;
  recordUsage(step: StepLike): void;
  siteKeys(): readonly SiteKey[];
  reportProgress(id: string, code: string, line: string): Promise<unknown>;
};

/** GitHub Actions transport and the files and waits shared with local task threads. */
export class HandsService {
  constructor(private readonly host: HandsHost) {}

  async githubStatus() {
    const token = this.host.githubToken();
    const kept = token ? await this.host.storage.get<HandsRepo & { key: string }>("hands_repo") : undefined;
    const current = kept && kept.key.startsWith(`${await fingerprint(token)}:`) ? kept : null;
    const problem = token && !current ? ((await this.host.storage.get<string>("hands_problem")) ?? "") : "";
    return { on: Boolean(token), repo: current ? `${current.owner}/${current.repo}` : "", url: current?.url ?? "", problem, tokenPage: TOKEN_PAGE };
  }

  async webGitHubSetup<T>(origin: string, view: () => Promise<T>): Promise<T | { error: string }> {
    await this.host.noteOrigin(origin);
    const token = this.host.githubToken();
    if (!token) return { error: "请先启用线程，再填写 GitHub Token" };
    const repo = await this.handsRepo(token, true);
    return "error" in repo ? repo : view();
  }

  startWait(task: Task, request: WaitRequest): Promise<string> {
    return startWait(this.waitHost(), task, request);
  }

  waitFor(id: string): Promise<Wait | undefined> {
    return this.host.storage.get<Wait>(`thread_wait:${id}`);
  }

  private async handsRepo(token: string, again = false): Promise<HandsRepo | { error: string }> {
    const key = `${await fingerprint(token)}:${await fingerprint(WORKFLOW)}`;
    const kept = await this.host.storage.get<HandsRepo & { key: string }>("hands_repo");
    if (!again && kept?.key === key) return kept;
    const repo = await setUpHands(token, this.host.apiBase);
    if ("error" in repo) {
      await this.host.storage.delete("hands_repo");
      await this.host.storage.put("hands_problem", repo.error);
      return repo;
    }
    await this.host.storage.put("hands_repo", { ...repo, key });
    await this.host.storage.delete("hands_problem");
    return repo;
  }

  /** A new workflow may take a few seconds to appear. A removed workflow is installed again. */
  async fireHands(job: string): Promise<{ sessionId: string; sessionUrl: string } | { error: string }> {
    const token = this.host.githubToken();
    const origin = (await this.host.storage.get<string>("origin")) ?? "";
    if (!origin) return { error: "无法获取住户的网址，请先在网页中发送一条消息" };
    let repo = await this.handsRepo(token);
    for (let attempt = 0; ; attempt++) {
      if ("error" in repo) return repo;
      const fired = await dispatchHands(repo, token, job, origin, this.host.apiBase);
      if (!("error" in fired) || !fired.missing || attempt >= 3) return "error" in fired ? { error: fired.error } : fired;
      await new Promise((resolve) => setTimeout(resolve, this.host.apiBase ? 50 : 2000 * (attempt + 1)));
      if (attempt === 0) repo = await this.handsRepo(token, true);
    }
  }

  private handsTask(id: string, code: string): Task | { status: number; error: string } {
    const task = this.host.tasks().reporting(id, code);
    if (!task) return { status: 403, error: "unknown task, or the wrong code" };
    if (task === "expired") return { status: 410, error: "this task is too old" };
    if (task.runs !== "linux") return { status: 403, error: "this task does not run on GitHub Actions" };
    if (!["sent", "working"].includes(task.status)) return { status: 409, error: "this task is finished" };
    return task;
  }

  /** GitHub's Re-run may bring back a task that failed or went quiet. */
  async handsToken(id: string, code: string): Promise<{ status: number; body: { github_token?: string; error?: string; finished?: boolean } }> {
    const store = this.host.tasks();
    const earlier = store.reporting(id, code);
    if (earlier && earlier !== "expired" && store.rerun(id)) {
      await this.host.storage.delete([`hands_calls:${id}`, `hands_files:${id}`]);
      await this.host.scheduleQuiet(id);
    }
    const task = this.handsTask(id, code);
    if ("error" in task) return { status: task.status, body: { error: task.error, ...(task.status === 409 ? { finished: true } : {}) } };
    const token = this.host.githubToken();
    return token ? { status: 200, body: { github_token: token } } : { status: 409, body: { error: "no GitHub token is set" } };
  }

  /** Uses the resident's configured model without passing its credentials to GitHub. */
  async handsModel(id: string, code: string, body: unknown): Promise<{ status: number; json: string }> {
    const failed = (status: number, message: string) => ({ status, json: JSON.stringify({ error: { message } }) });
    const task = this.handsTask(id, code);
    if ("error" in task) return failed(task.status, task.error);
    const calls = ((await this.host.storage.get<number>(`hands_calls:${id}`)) ?? 0) + 1;
    if (calls > HANDS_MODEL_CALLS) return failed(429, `at most ${HANDS_MODEL_CALLS} model calls per task`);
    await this.host.storage.put(`hands_calls:${id}`, calls);
    const request = fromOpenAI(body);
    if ("error" in request) return failed(400, request.error);
    const { name, model } = this.host.threadModel(task);
    try {
      const result = await generateText({
        model,
        instructions: request.instructions || undefined,
        messages: request.messages,
        tools: request.tools,
        maxOutputTokens: LOCAL_TASK_OUTPUT,
        providerOptions: this.host.cacheOptions(),
        abortSignal: AbortSignal.timeout(HANDS_MODEL_MINUTES * 60_000),
        onStepEnd: (step) => this.host.recordUsage(step)
      });
      return { status: 200, json: JSON.stringify(toOpenAI(result, name)) };
    } catch (error) {
      console.error("hands: model call failed", { error: String(error) });
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || /aborted due to timeout/i.test(error.message));
      if (timedOut) return failed(504, `the model did not answer within ${HANDS_MODEL_MINUTES} minutes`);
      return failed(502, `the model call failed: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
    }
  }

  async handsFile(id: string, code: string, path: string, bytes: Uint8Array): Promise<{ status: number; body: { ok?: boolean; error?: string } }> {
    const task = this.handsTask(id, code);
    if ("error" in task) return { status: task.status, body: { error: task.error } };
    const where = handedPath(path);
    if (!where) return { status: 400, body: { error: "the path must be relative, without dot files or .." } };
    if (!bytes.length) return { status: 400, body: { error: "the file is empty" } };
    const problem = await this.keepTaskFile(task, where, bytes);
    return problem ? { status: 429, body: { error: problem } } : { status: 200, body: { ok: true } };
  }

  private waitHost(): WaitHost {
    const store = this.host.tasks();
    return {
      load: (id) => this.waitFor(id),
      store: (id, wait) => this.host.storage.put(`thread_wait:${id}`, wait),
      later: async (id, round, seconds) => void (await this.host.scheduleWait(seconds, { id, round })),
      working: (id) => {
        const task = store.get(id);
        return task && (task.status === "sent" || task.status === "working") ? task : null;
      },
      keys: () => this.host.siteKeys(),
      save: (task, path, bytes) => this.keepTaskFile(task, path, bytes),
      progress: async (task, line) => void (await this.host.reportProgress(task.id, store.codeOf(task.id) ?? "", line)),
      wake: async (task, submission, brief) => {
        await (await this.host.threads.get(task.root)).enqueue({ id: task.id, code: store.codeOf(task.id) ?? "", brief, submission });
      }
    };
  }

  async threadWaitCheck(payload: { id: string; round: number }): Promise<void> {
    await checkWait(this.waitHost(), payload.id, payload.round);
  }

  async keepTaskFile(task: Task, path: string, bytes: Uint8Array): Promise<string | null> {
    const sent = (await this.host.storage.get<{ files: number; bytes: number }>(`hands_files:${task.id}`)) ?? { files: 0, bytes: 0 };
    if (sent.files >= HANDS_FILES || sent.bytes + bytes.length > HANDS_FILES_BYTES) {
      return `at most ${HANDS_FILES} files and ${HANDS_FILES_BYTES / 1024 / 1024} MB per task`;
    }
    await this.host.storage.put(`hands_files:${task.id}`, { files: sent.files + 1, bytes: sent.bytes + bytes.length });
    const thread = await this.host.threads.get(task.root);
    await thread.keepFile(path, bytes);
    this.host.tasks().noteFiles(task.root, await thread.listFiles());
    return null;
  }
}
