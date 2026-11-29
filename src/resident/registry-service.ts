import type { KeptVoices } from "../kept-voices";
import { DEFAULT_RESIDENT, RESIDENTS_MAX, residentIdProblem } from "../residents";
import { deleteWebhook, type TelegramConfig } from "../telegram";
import type { SqlTag } from "./types";

const RESIDENT_WIPE_RETRY_SECONDS = 5 * 60;
// Removed with the rest of the target resident's storage when the wipe succeeds.
const FORGETTING = "resident_forgetting";

type WipeJob = { id: string; wait?: number };
type RegistryPeer = {
  residentForgetProblem(): Promise<string | null>;
  residentForgetting(): Promise<void>;
  residentForget(): Promise<void>;
  residentForgotten(): Promise<boolean>;
};
type RegistryHost = {
  sql: SqlTag;
  residentId: string;
  storage: Pick<DurableObjectStorage, "get" | "put">;
  scheduleWipe(seconds: number, job: WipeJob): Promise<unknown>;
  telegramConfig(): TelegramConfig;
  keptVoices(): Pick<KeptVoices, "forgetProblem" | "forgetAll">;
  destroy(): Promise<void>;
  residentStub(id: string): Promise<RegistryPeer>;
};

/** The default resident owns the directory and coordinates removal of other residents. */
export class ResidentRegistryService {
  constructor(private readonly host: RegistryHost) {}

  /** Rows being deleted keep their id (gone: since when) until everything the resident kept is wiped. */
  private residentRows(): { id: string; at: number; gone: number }[] {
    this.host.sql`CREATE TABLE IF NOT EXISTS res_residents (id TEXT PRIMARY KEY, at INTEGER NOT NULL, gone INTEGER NOT NULL DEFAULT 0)`;
    return this.host.sql<{ id: string; at: number; gone: number }>`SELECT id, at, gone FROM res_residents ORDER BY at, id`;
  }

  /** The other residents' ids, oldest first, not the ones being deleted. Only the default resident keeps the list. */
  residentIds(): string[] {
    return this.host.residentId === DEFAULT_RESIDENT ? this.residentRows().filter((row) => !row.gone).map((row) => row.id) : [];
  }

  /** When it last said something (a reply, a check-in, an alarm, a task result), for the sidebar; 0 for never. */
  async saidAt(): Promise<number> {
    return (await this.host.storage.get<number>("said_at")) ?? 0;
  }

  /** For the Worker, before it hands an address under /r/<id> to that resident. */
  residentKnown(id: string): boolean {
    return this.residentIds().includes(id);
  }

  /** A new resident on the list. Its Durable Object starts empty the first time it is spoken to. */
  residentAdd(id: string): { ok: true } | { error: string } {
    if (this.host.residentId !== DEFAULT_RESIDENT) return { error: "住户名单在第一个住户那里" };
    const problem = residentIdProblem(id);
    if (problem) return { error: problem };
    const rows = this.residentRows();
    const same = rows.find((row) => row.id === id);
    // Until the old one is wiped, the same id would open on what is left of it, or be wiped with it.
    if (same) return { error: same.gone ? "这个代号的住户还在删，过一会儿再建" : "已经有这个代号的住户了" };
    if (rows.filter((row) => !row.gone).length >= RESIDENTS_MAX) return { error: `最多再加 ${RESIDENTS_MAX} 个住户` };
    this.host.sql`INSERT INTO res_residents (id, at) VALUES (${id}, ${Date.now()})`;
    return { ok: true };
  }

  /**
   * Deletes another resident. It goes off the list at once (the Worker stops answering for it) but keeps its row
   * until everything it kept is wiped; a wipe that fails is tried again later. Whether it is all gone now.
   */
  async residentRemove(id: string): Promise<{ ok: true } | { error: string; status: number }> {
    if (this.host.residentId !== DEFAULT_RESIDENT) return { error: "住户名单在第一个住户那里", status: 400 };
    const row = this.residentRows().find((row) => row.id === id);
    if (!row) return { error: "没有这个住户", status: 404 };
    if (!row.gone) {
      // Kept voices of it in an R2 bucket no longer bound would be left there, out of reach: not until it is bound.
      const problem = await (await this.host.residentStub(id)).residentForgetProblem();
      if (problem) return { error: problem, status: 409 };
      // The next try is set before anything else, so a wipe cut off at any point (a deploy, an eviction) still ends.
      await this.host.scheduleWipe(RESIDENT_WIPE_RETRY_SECONDS, { id, wait: RESIDENT_WIPE_RETRY_SECONDS });
      this.host.sql`UPDATE res_residents SET gone = ${Date.now()} WHERE id = ${id}`;
    }
    return (await this.residentWiping(id)) ? { ok: true } : { error: "它已经下线了，东西还没删干净，过几分钟会自己再删一次", status: 502 };
  }

  // One wipe per resident at a time, so a late one never runs after its id is free again.
  #wiping = new Map<string, Promise<boolean>>();

  private residentWiping(id: string): Promise<boolean> {
    let wipe = this.#wiping.get(id);
    if (!wipe) {
      wipe = this.residentWipe(id).finally(() => this.#wiping.delete(id));
      this.#wiping.set(id, wipe);
    }
    return wipe;
  }

  private async residentWipe(id: string): Promise<boolean> {
    // A fresh stub for each call: the wipe ends the resident's isolate, and the stub with it.
    const resident = () => this.host.residentStub(id);
    try {
      await (await resident()).residentForgetting();
      // destroy() ends its isolate, so this call can come back as an error even when it went through.
      const ended = await (await resident()).residentForget().then(
        () => null,
        (error: unknown) => String(error)
      );
      if (!(await (await resident()).residentForgotten())) throw new Error(`its storage is still there (${ended ?? "no error"})`);
      this.host.sql`DELETE FROM res_residents WHERE id = ${id} AND gone > 0`;
      return true;
    } catch (error) {
      console.log("residents: not wiped yet, trying again later", { id, error: String(error) });
      return false;
    }
  }

  /**
   * The next try at a wipe, unless it is done. It sets the one after first, waiting twice as long each time up to
   * six hours, so tries never stop while something of the resident is left. Once done, the one left does nothing.
   */
  async residentWipeAgain(payload: WipeJob): Promise<void> {
    if (!this.residentRows().some((row) => row.id === payload.id && row.gone)) return;
    const wait = Math.min((payload.wait ?? RESIDENT_WIPE_RETRY_SECONDS) * 2, 6 * 60 * 60);
    await this.host.scheduleWipe(wait, { id: payload.id, wait });
    await this.residentWiping(payload.id);
  }

  /**
   * Another resident about to be deleted: its bot stops sending here, and it is marked. Only the wipe that follows
   * (residentForget) removes the mark, so a resident still marked afterwards was not wiped.
   */
  async residentForgetting(): Promise<void> {
    if (this.host.residentId === DEFAULT_RESIDENT) throw new Error("the default resident is never deleted");
    const config = this.host.telegramConfig();
    // Best effort: off the list, its webhook address answers 404 anyway.
    if (config.token) await deleteWebhook(config);
    await this.host.storage.put(FORGETTING, true);
  }

  /** Why this resident cannot be deleted yet, if it cannot (kept-voices.ts forgetProblem). */
  async residentForgetProblem(): Promise<string | null> {
    return this.host.keptVoices().forgetProblem();
  }

  /** Everything it keeps goes (conversation, settings, stickers, alarms, kept voices in R2). Ends this resident's isolate. */
  async residentForget(): Promise<void> {
    if (this.host.residentId === DEFAULT_RESIDENT) throw new Error("the default resident is never deleted");
    // Before the SQLite that lists them goes; if this fails, the wipe is tried again.
    await this.host.keptVoices().forgetAll();
    await this.host.destroy();
  }

  /** Whether the wipe went through: the mark residentForgetting left is gone with everything else. */
  async residentForgotten(): Promise<boolean> {
    return (await this.host.storage.get(FORGETTING)) === undefined;
  }
}
