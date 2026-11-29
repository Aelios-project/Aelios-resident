import type { Task, TaskCard, TaskRuns, TaskStatus, TaskStore, ThreadCard, ThreadFile, ThreadWorkerPort } from "../cloud-tasks";
import type { Ask } from "../machine";
import type { Step } from "../thread-steps";
import type { MachineService } from "./machine-service";

const FILES_ON_REPORT = 8;

/**
 * A line of a thread on the web page: what was asked (the job, or their own words), the thread's own messages (for a
 * thread here), and what each task reported.
 */
export type WebThreadLine = {
  id: string;
  role: "user" | "assistant" | "result";
  text: string;
  steps: string[];
  task?: string;
  direct?: boolean;
  status?: TaskStatus;
  links?: string[];
  sessionUrl?: string;
  /** On a report: the files its task made, to open from right there. */
  files?: ThreadFile[];
  /** On a report from the machine: what the turn left for them along the way (its NOTE: lines). */
  note?: string;
};

/** A thread as the web page opens it. Its lines and files are there for a thread that ran here. */
export type WebThread = {
  id: string;
  title: string;
  runs: TaskRuns;
  status: TaskStatus;
  tasks: TaskCard[];
  lines: WebThreadLine[];
  files: ThreadFile[];
  canSay: boolean;
  /** On the machine: what the thread asks them and has not been resolved. */
  asks?: Ask[];
  /** On the machine: its helper and engine as the runner says now ("kiro · acpx@0.22.0"); "" before a runner that says. */
  helper?: string;
  /** On the machine, while it works: the last few things it did. */
  steps?: Step[];
};

type ThreadViewHost = {
  store(): Pick<TaskStore, "threads" | "thread" | "noteFiles" | "card">;
  syncPrs(): Promise<void>;
  isOn(): boolean;
  machine(): Pick<MachineService, "webMachineSteps" | "asks" | "helperForThread" | "steps">;
  threads: ThreadWorkerPort;
};

/** Projects task records and the child thread into the web page's list and conversation. */
export class ThreadViewService {
  constructor(private readonly host: ThreadViewHost) {}

  /** The web page's 线程: the newest first. */
  async webThreads(): Promise<{ on: boolean; threads: (ThreadCard & { steps?: Step[] })[] }> {
    await this.host.syncPrs();
    const machine = this.host.machine().webMachineSteps();
    // A thread at work on their machine shows what it did last (thread-steps.ts).
    const threads = this.host.store().threads().map((card) => (card.status === "working" && card.runs === "machine" ? { ...card, steps: machine(card.id, 3) } : card));
    return { on: this.host.isOn(), threads };
  }

  /** One thread: its tasks, and for a thread here, its conversation and its files. */
  async webThread(root: string): Promise<WebThread | { error: string }> {
    const tasks = this.host.store().thread(root).filter((task) => !task.test);
    const latest = tasks.at(-1);
    if (!latest) return { error: "没有这条线程，可能太旧被清掉了" };
    let lines: WebThreadLine[] = [];
    let files: ThreadFile[] = [];
    const asked = (task: Task): WebThreadLine => ({ id: `task_${task.id}`, role: "user", text: task.job, steps: [], task: task.id, direct: task.direct });
    // A task's files are the ones written while it was the thread's newest; one written again later is the later one's.
    const madeBy = (task: Task): ThreadFile[] => {
      const next = tasks[tasks.indexOf(task) + 1];
      return files.filter((file) => file.at >= task.createdAt && (!next || file.at < next.createdAt)).slice(0, FILES_ON_REPORT);
    };
    const reported = (task: Task): WebThreadLine => ({
      id: `result_${task.id}`,
      role: "result",
      text: task.summary || task.progress,
      steps: [],
      task: task.id,
      status: task.status,
      links: task.links,
      sessionUrl: task.sessionUrl,
      files: madeBy(task),
      ...(task.note ? { note: task.note } : {})
    });
    if (this.host.threads.has(root)) {
      const child = await this.host.threads.get(root);
      const [view, found] = await Promise.all([child.threadView(), child.listFiles()]);
      files = found;
      this.host.store().noteFiles(root, found);
      // A brief shows as what was asked, and each task's report follows its own messages.
      const byBrief = new Map(tasks.map((task) => [`task_${task.id}`, task]));
      let open: Task | null = null;
      // A thread that finished without report_result reported its last words: they are not shown twice.
      const close = () => {
        if (!open) return;
        const report = reported(open);
        if (report.text && report.text === lines.at(-1)?.text) report.text = "";
        lines.push(report);
        open = null;
      };
      for (const line of view) {
        const task = byBrief.get(line.id);
        if (task) {
          close();
          open = task;
          lines.push({ ...line, ...asked(task) });
        } else lines.push(line);
      }
      close();
      // Tasks the thread has not taken up yet, or ones of this thread that ran elsewhere.
      const seen = new Set(view.map((line) => line.id));
      for (const task of tasks) if (!seen.has(`task_${task.id}`)) lines.push(asked(task), reported(task));
    } else {
      // A thread that ran elsewhere: what was asked and what came back.
      lines = tasks.flatMap((task) => [asked(task), reported(task)]);
    }
    return {
      id: root,
      title: tasks[0].title,
      runs: latest.runs,
      status: latest.status,
      tasks: tasks.map((task) => this.host.store().card(task)),
      lines,
      files,
      canSay: this.host.isOn() && (latest.runs === "local" || latest.runs === "machine"),
      ...(latest.runs === "machine" ? { asks: this.host.machine().asks(root), helper: this.host.machine().helperForThread(root) } : {}),
      ...(latest.runs === "machine" && latest.status === "working" ? { steps: this.host.machine().steps(root, 3) } : {})
    };
  }

  /** A file of a thread here, for the web page to show or download. */
  async webThreadFile(root: string, path: string): Promise<Uint8Array | null> {
    if (!this.host.store().thread(root).length || !this.host.threads.has(root)) return null;
    return (await this.host.threads.get(root)).fileBytes(path);
  }
}
