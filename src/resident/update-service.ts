import { type Running, type Source, type UpdateView, updateConnect, updateForget, updateStart, updateView } from "../self-update";

/** Updating itself from the signed releases (self-update.ts); only the first resident keeps this. */
export class UpdateService {
  constructor(private readonly host: { env: Env; ctx: DurableObjectState }) {}

  /** Where releases come from: git.dan9.si, or RESIDENT_UPSTREAM_URL for a copy published elsewhere (still signed by RELEASE_KEYS). */
  private source(): Source {
    return { upstream: this.host.env.RESIDENT_UPSTREAM_URL?.trim() || undefined, token: this.host.env.RESIDENT_UPDATE_CLOUDFLARE_TOKEN?.trim() || undefined };
  }

  /** The update card on the settings page: this version, the newest release, and how the last update went. */
  info(running: Running, fresh: boolean): Promise<UpdateView> { return updateView(this.host.ctx.storage, running, fresh, this.source()); }

  /** Keep the Cloudflare token the update uses, once it is shown to find this very Worker. */
  connect(running: Running, token: string) { return updateConnect(this.host.ctx.storage, running, token); }

  /** Drop the kept token and what the last update did. */
  forget(): Promise<void> { return updateForget(this.host.ctx.storage); }

  /** Start installing the newest release; the page follows it with info. */
  start(running: Running) { return updateStart(this.host.ctx.storage, running, (work) => this.host.ctx.waitUntil(work), this.source()); }
}
