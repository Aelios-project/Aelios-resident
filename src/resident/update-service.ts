import type { AeliosConfig } from "../aelios";
import { aeliosInstall, aeliosToken, aeliosTokenForget, aeliosUpdate, isMain, type AeliosUpdate } from "../aelios-admin";
import { TOKEN_PAGE_BOTH, type Running, type Source, type UpdateView, updateConnect, updateForget, updateStart, updateView } from "../self-update";

/** `aelios`: how Aelios' own update stands; null when no resident holds its main key. */
export type UpdateInfo = UpdateView & { aelios: AeliosUpdate | null };

// The Aelios that is updated from here and what it said last. The address stays, so that an Aelios that is down is
// still known to be the one.
const AELIOS_KEY = "self_update_aelios";
const AELIOS_FRESH_MS = 10 * 60_000;
type Seen = { url: string; view?: AeliosUpdate | null; at?: number };

/** Updating itself from the signed releases (self-update.ts), and Aelios before it; only the first resident keeps this. */
export class UpdateService {
  /** `own` and `peer`: where this resident's Aelios and the others' are. */
  constructor(
    private readonly host: { env: Env; ctx: DurableObjectState; residentId: string },
    private readonly residentIds: () => string[],
    private readonly own: () => AeliosConfig | null,
    private readonly peer: (id: string) => Promise<{ aeliosConfig(): Promise<AeliosConfig | null> }>
  ) {}

  private get store() { return this.host.ctx.storage; }

  /** Where releases come from: git.dan9.si, or RESIDENT_UPSTREAM_URL for a copy published elsewhere (still signed by RELEASE_KEYS). */
  private source(): Source {
    return { upstream: this.host.env.RESIDENT_UPSTREAM_URL?.trim() || undefined, token: this.host.env.RESIDENT_UPDATE_CLOUDFLARE_TOKEN?.trim() || undefined };
  }

  /** The Aelios updated from here: that of the first resident on the list holding a main key. */
  private async aelios(): Promise<AeliosConfig | null> {
    const seen = await this.store.get<Seen>(AELIOS_KEY);
    for (const id of this.residentIds()) {
      const config = id === this.host.residentId ? this.own() : await this.peer(id).then((resident) => resident.aeliosConfig()).catch(() => null);
      const main = config && (await isMain(config));
      if (!config || main === false) continue;
      if (main && seen?.url !== config.url) await this.store.put(AELIOS_KEY, { url: config.url } satisfies Seen);
      if (main || seen?.url === config.url) return config;
    }
    return null;
  }

  private async aeliosInfo(fresh: boolean): Promise<AeliosUpdate | null> {
    const config = await this.aelios();
    if (!config) return null;
    const seen = await this.store.get<Seen>(AELIOS_KEY);
    if (!fresh && seen?.view !== undefined && seen.view?.state !== "running" && Date.now() - (seen.at ?? 0) < AELIOS_FRESH_MS) return seen.view;
    const view = await aeliosUpdate(config);
    if (view?.state !== "unreachable") await this.store.put(AELIOS_KEY, { url: config.url, view, at: Date.now() } satisfies Seen);
    return view;
  }

  /** The update card on the settings page: this version, the newest release, how the last update went, and Aelios' own. */
  async info(running: Running, fresh: boolean): Promise<UpdateInfo> {
    const view = await updateView(this.store, running, fresh, this.source());
    const aelios = await this.aeliosInfo(fresh || view.state === "running");
    return { ...view, aelios, ...(aelios ? { tokenPage: TOKEN_PAGE_BOTH } : {}) };
  }

  /**
   * Keep the Cloudflare token the update uses, once it is shown to find this very Worker, and give it to Aelios if it
   * has none. Each checks it for itself: one of them taking it is enough when the other already has one.
   */
  async connect(running: Running, token: string): Promise<{ error?: string; aelios?: string }> {
    const had = (await updateView(this.store, running, false, this.source())).connected;
    const own = await updateConnect(this.store, running, token);
    const config = await this.aelios();
    if (!config) return { error: own.error };
    const theirs = await aeliosToken(config, token.trim());
    await this.askAgain(config);
    if (own.error && !(had && theirs.kept)) return { error: own.error };
    return { aelios: theirs.error };
  }

  /** Drop the kept token and what the last update did, in Aelios too. */
  async forget(running: Running): Promise<{ error?: string }> {
    const done = await updateForget(this.store, running);
    const config = done.error ? null : await this.aelios();
    if (config) {
      await aeliosTokenForget(config);
      await this.askAgain(config);
    }
    return done;
  }

  /** Start installing the newest releases, Aelios' first; the page follows it with info. */
  async start(running: Running): Promise<{ error?: string }> {
    const config = await this.aelios();
    return updateStart(this.store, running, (work) => this.host.ctx.waitUntil(work), this.source(), config ? async () => {
      await aeliosInstall(config);
      await this.askAgain(config);
    } : undefined);
  }

  private askAgain(config: AeliosConfig) { return this.store.put(AELIOS_KEY, { url: config.url } satisfies Seen); }
}
