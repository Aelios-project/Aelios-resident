import type { KeptVoices } from "../kept-voices";
import { DEFAULT_RESIDENT, RESIDENTS_MAX, residentIdProblem } from "../residents";
import { TELEGRAM_WEBHOOK_PATH, deleteWebhook, webhookInfo, type TelegramConfig } from "../telegram";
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
  away(): boolean;
  setAway(on: boolean): Promise<void>;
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

  /** The residents' ids: the default one unless it is off the list, then the others, oldest first, not the ones being deleted. Only the default resident keeps the list. */
  residentIds(): string[] {
    if (this.host.residentId !== DEFAULT_RESIDENT) return [];
    const others = this.residentRows().filter((row) => !row.gone).map((row) => row.id);
    return this.host.away() ? others : [DEFAULT_RESIDENT, ...others];
  }

  /** When it last said something (a reply, a check-in, an alarm, a task result), for the sidebar; 0 for never. */
  async saidAt(): Promise<number> {
    return (await this.host.storage.get<number>("said_at")) ?? 0;
  }

  /** For the Worker, before it hands an address under /r/<id> to that resident. */
  residentKnown(id: string): boolean {
    return this.residentIds().includes(id);
  }

  /** A new resident on the list. Its Durable Object starts empty the first time it is spoken to; the default one comes back as it was. */
  async residentAdd(id: string): Promise<{ ok: true } | { error: string }> {
    if (this.host.residentId !== DEFAULT_RESIDENT) return { error: "请在第一个住户中管理住户列表" };
    if (id === DEFAULT_RESIDENT && this.host.away()) {
      await this.host.setAway(false);
      return { ok: true };
    }
    const problem = residentIdProblem(id);
    if (problem) return { error: problem };
    const rows = this.residentRows();
    const same = rows.find((row) => row.id === id);
    // Until the old one is wiped, the same id would open on what is left of it, or be wiped with it.
    if (same) return { error: same.gone ? "此代号的住户正在删除，请稍后再创建" : "代号已被使用" };
    if (rows.filter((row) => !row.gone).length >= RESIDENTS_MAX) return { error: `最多添加 ${RESIDENTS_MAX} 个住户` };
    this.host.sql`INSERT INTO res_residents (id, at) VALUES (${id}, ${Date.now()})`;
    return { ok: true };
  }

  /**
   * Deletes another resident. It goes off the list at once (the Worker stops answering for it) but keeps its row
   * until everything it kept is wiped; a wipe that fails is tried again later. Whether it is all gone now.
   * The default resident only goes off the list (residentAway). One resident always stays.
   */
  async residentRemove(id: string): Promise<{ ok: true } | { error: string; status: number }> {
    if (this.host.residentId !== DEFAULT_RESIDENT) return { error: "请在第一个住户中管理住户列表", status: 400 };
    const row = this.residentRows().find((row) => row.id === id);
    const last = { error: "至少保留一个住户", status: 400 };
    if (id === DEFAULT_RESIDENT && !this.host.away()) return this.residentIds().length < 2 ? last : this.residentAway();
    if (!row) return { error: "住户不存在", status: 404 };
    if (!row.gone) {
      // Kept voices of it in an R2 bucket no longer bound would be left there, out of reach: not until it is bound.
      const problem = await (await this.host.residentStub(id)).residentForgetProblem();
      if (problem) return { error: problem, status: 409 };
      // The next try is set before anything else, so a wipe cut off at any point (a deploy, an eviction) still ends.
      await this.host.scheduleWipe(RESIDENT_WIPE_RETRY_SECONDS, { id, wait: RESIDENT_WIPE_RETRY_SECONDS });
      // Asked last: the default one may have been taken off meanwhile.
      if (this.residentIds().length < 2) return last;
      this.host.sql`UPDATE res_residents SET gone = ${Date.now()} WHERE id = ${id}`;
    }
    return (await this.residentWiping(id)) ? { ok: true } : { error: "住户已移除，剩余数据将在几分钟后自动清理", status: 502 };
  }

  /**
   * The default resident off the list. The list itself, the devices, the group chats and the updates live in it, so
   * nothing is wiped: it is not written to and starts nothing itself (AWAY), until it is added again as "default".
   */
  private async residentAway(): Promise<{ ok: true }> {
    await this.host.setAway(true);
    await this.releaseBot();
    return { ok: true };
  }

  /** Its bot stops sending here. Left alone when another resident has it by now, or when Telegram does not say who does. */
  private async releaseBot(): Promise<void> {
    const config = this.host.telegramConfig();
    if (!config.token) return;
    const [hook, origin] = await Promise.all([webhookInfo(config), this.host.storage.get<string>("origin")]);
    if ("error" in hook || (origin && hook.url !== `${origin}${TELEGRAM_WEBHOOK_PATH}`)) return;
    await deleteWebhook(config);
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
    // Best effort: off the list, its webhook address answers 404 anyway.
    await this.releaseBot();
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
