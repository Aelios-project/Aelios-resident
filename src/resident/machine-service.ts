import type { UIMessage } from "ai";
import { base64 } from "../base64";
import { resultNote, type Task, type TaskStore } from "../cloud-tasks";
import { MachineError, MachineStore, machineHelper, machineRecord, machineReply, type Finished } from "../machine";
import { wakesResident } from "../machine-wake";
import type { MediaStore } from "../media-store";
import type { Sql } from "../sticker-store";
import { WaitingStore } from "../waiting-store";

type MachineAction = "heartbeat" | "poll" | "receipt" | "progress" | "permission" | "file";
type MachineHost = {
  sql: Sql;
  quietSql: Sql;
  atomic<T>(operation: () => T): T;
  tasks(): TaskStore;
  media(): Pick<MediaStore, "get">;
  replyActive(): boolean;
  scheduleNote(id: string): Promise<unknown>;
  appendHistory(message: UIMessage): Promise<unknown>;
  tellAboutTask(task: Task, note: (task: Task) => string): Promise<void>;
  pushEnabled(): boolean;
  name(): string;
  push(message: { title: string; body: string; tag: string }): Promise<unknown>;
};

/** Owns the runner store, decisions it awaits, and delivery of new permission notifications. */
export class MachineService {
  #machines?: MachineStore;
  #waiting?: WaitingStore;

  constructor(private readonly host: MachineHost) {}

  private machines(): MachineStore {
    return this.#machines ??= new MachineStore(
      this.host.sql, this.host.tasks(), (operation) => this.host.atomic(operation), this.host.quietSql
    );
  }

  private waiting(): WaitingStore {
    return this.#waiting ??= new WaitingStore(this.host.sql, this.host.tasks(), this.machines());
  }

  webMachine() { return this.machines().status(); }
  webMachineCode() { return machineReply(() => this.machines().code()); }
  webMachineRevoke(runnerId?: string) { return machineReply(() => this.machines().revoke(runnerId)); }
  machineRegister(body: unknown, trusted: boolean) { return machineReply(() => this.machines().register(body, trusted)); }

  /** The runner's final receipt starts a resident turn or leaves a record. */
  async machineRequest(token: string, action: MachineAction, body: unknown) {
    const machines = this.machines();
    if (action === "file") return machineReply(async () => this.machineFile(await machines.workFile(token, body)));
    const answer = await machineReply(() => {
      switch (action) {
        case "heartbeat": return machines.heartbeat(token, body);
        case "poll": return machines.poll(token, body);
        case "progress": return machines.progress(token, body);
        case "permission": return machines.permission(token, body);
        default: return machines.receipt(token, body);
      }
    });
    const finished = (answer.body as { finished?: Finished }).finished;
    if (finished) {
      delete (answer.body as { finished?: unknown }).finished;
      if (wakesResident(finished)) await this.host.tellAboutTask(finished.task, resultNote);
      else await this.machineNote(finished.task.id);
      await this.pushWaitingAsks();
    }
    if (action === "permission" && answer.status === 200) await this.pushWaitingAsks();
    return answer;
  }

  private machineFile(file: { key: string; name: string; type: string }) {
    const kept = this.host.media().get(file.key);
    if (!kept) throw new MachineError(404, "UNKNOWN_FILE", "the file is gone");
    return { name: file.name, type: file.type, data: base64(kept.bytes) };
  }

  webWaiting() { return this.waiting().list(); }
  webWaitingRead(thread: string | null) { this.waiting().read(thread); return this.webWaiting(); }
  webWaitingDismiss(item: string) { this.waiting().dismiss(item); return this.webWaiting(); }

  webWaitingPermission(perm: string, allow: boolean) {
    return this.waiting().decide(perm, allow) ? this.webWaiting() : { error: "这条已经处理过了，或者已经过期" };
  }

  /** Each new ask is pushed once, if push is on. It stays out of the conversation. */
  async pushWaitingAsks(): Promise<void> {
    if (!this.host.pushEnabled()) return;
    const title = this.host.name();
    for (const message of this.waiting().unpushed()) await this.host.push({ title, ...message }).catch(() => undefined);
  }

  webThreadStop(root: string): { ok: true } | { error: string } {
    const latest = this.host.tasks().latest(root);
    if (!latest || latest.runs !== "machine" || latest.status !== "working") return { error: "这条线程现在没在机器上跑" };
    try {
      this.machines().enqueue(latest, "cancel", "");
    } catch (error) {
      return { error: error instanceof Error ? error.message : "没能叫停" };
    }
    return { ok: true };
  }

  /** Keep the record without starting a model turn. Wait while a reply is running. */
  async machineNote(id: string): Promise<void> {
    const task = this.host.tasks().get(id);
    if (!task) return;
    if (this.host.replyActive()) {
      await this.host.scheduleNote(id);
      return;
    }
    const at = Date.now();
    await this.host.appendHistory({ id: `machine_${id}`, role: "user", parts: [{ type: "text", text: machineRecord(task) }], metadata: { at } });
  }

  active() { return this.machines().active(); }
  expire() { this.machines().expire(); }
  enqueue(...input: Parameters<MachineStore["enqueue"]>) { this.machines().enqueue(...input); }
  asked(root: string, task: string) { return this.machines().asked(root, task); }
  grantFor(root: string, task: string) { return this.machines().grantFor(root, task); }
  answered(root: string, task?: string) { return this.machines().answered(root, task); }
  unsettled(root: string) { return this.machines().unsettled(root); }
  asks(root: string) { return this.machines().asks(root); }
  steps(root: string, limit: number) { return this.machines().steps.last(root, limit); }
  webMachineSteps(): (root: string, limit: number) => ReturnType<MachineStore["steps"]["last"]> {
    const steps = this.machines().steps;
    return (root, limit) => steps.last(root, limit);
  }
  helperForThread(root: string) {
    const machines = this.machines();
    return machineHelper(machines.status().machine, machines.models.forThread(root));
  }
}
