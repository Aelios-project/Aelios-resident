import { aeliosConfig, type AeliosConfig } from "../aelios";
import type { Asking, Link } from "../aelios-admin";
import { DEFAULT_RESIDENT } from "../residents";

/** How it stands: "pending" and "choose" until it is settled, "done" once the identity and space saved here are its own finding. */
const MARK = "aelios_match";
const IDENTITY = "AELIOS_IDENTITY";
const NAMESPACE = "AELIOS_NAMESPACE";

/** `moved`: the connection changed just now, so what the page shows is from before. */
export type LinkState = { state: "ready" | "pending" | "choose"; choices?: { slug: string; name: string }[]; moved?: boolean };
const READY: LinkState = { state: "ready" };

type LinkHost = {
  env: Pick<Env, "AELIOS_IDENTITY" | "AELIOS_NAMESPACE">;
  residentId(): string;
  cfg(): Env;
  setting(key: string): string | undefined;
  saveSetting(key: string, value: string): void;
  removeSetting(key: string): void;
  storeConfig(key: string, value: string): void;
  /** The model it talks with, by Aelios' name for it; `box`: it is on a box, and this is the default one. */
  model(): { model: string; box: boolean };
  /** The first resident's (aelios-config-service.ts). */
  writer(): Promise<{ aeliosSource(): Promise<AeliosConfig | null>; linkAssistant(config: AeliosConfig, me: Asking, pick?: string): Promise<Link> }>;
  /** It talks as another assistant now. */
  linked(): Promise<void>;
  waitUntil(work: Promise<unknown>): void;
};

/**
 * The identity and memory space in Aelios, found or made for this resident instead of typed. Only after its address or
 * key is saved, or for a resident just made; never where either was given by hand, and never without the main key.
 */
export class AeliosLinkService {
  #last: Promise<unknown> = Promise.resolve();

  constructor(private readonly host: LinkHost) {}

  private get mark(): string { return this.host.setting(MARK) ?? ""; }
  waiting(): boolean { return this.mark === "pending" || this.mark === "choose"; }

  private byHand(): boolean {
    const { env } = this.host;
    if (this.host.residentId() === DEFAULT_RESIDENT && (env.AELIOS_IDENTITY?.trim() || env.AELIOS_NAMESPACE?.trim())) return true;
    return !this.mark && Boolean(this.host.setting(`env:${IDENTITY}`) || this.host.setting(`env:${NAMESPACE}`));
  }

  /** Not to be found now: what was found before stands, and otherwise it is as if it was never looked for. */
  private settle(): void {
    if (this.host.setting(`env:${IDENTITY}`) && this.mark) this.host.saveSetting(MARK, "done");
    else this.host.removeSetting(MARK);
  }

  /** One of Aelios' settings was saved. `before`: the connection until then. */
  async saved(key: string, value: string, before: AeliosConfig | null): Promise<void> {
    if (key === IDENTITY || key === NAMESPACE) return this.host.removeSetting(MARK);
    const config = aeliosConfig(this.host.cfg());
    if (!config) return this.settle();
    if (this.byHand() || !(value || this.mark)) return;
    // Another Aelios: an assistant of the same name there is another one.
    if (this.mark && before?.url !== config.url) this.give("", "");
    this.host.saveSetting(MARK, "pending");
    await this.look();
  }

  /** A resident just made. */
  async join(): Promise<void> {
    if (this.byHand()) return;
    this.host.saveSetting(MARK, "pending");
    await this.look();
  }

  /** Goes on with what is not settled yet. `pick`: the assistant the user chose, "" for a new one. */
  look(pick?: string): Promise<LinkState> {
    const mine = this.#last.then(() => this.run(pick)).catch((error): LinkState => {
      console.error("aelios: assistant not found", { error: String(error) });
      return { state: "pending" };
    });
    this.#last = mine;
    // The page may be closed meanwhile.
    this.host.waitUntil(mine);
    return mine;
  }

  private give(identity: string, namespace: string): void {
    this.host.storeConfig(IDENTITY, identity);
    this.host.storeConfig(NAMESPACE, namespace);
  }

  private async run(pick?: string): Promise<LinkState> {
    if (!this.waiting()) return READY;
    const own = aeliosConfig(this.host.cfg());
    const writer = await this.host.writer();
    // One just made has none of its own: that of the first resident that has. Kept here only once an assistant is found.
    const config = own ?? (await writer.aeliosSource());
    if (!config || this.byHand()) {
      this.settle();
      return READY;
    }
    const me: Asking = { id: this.host.residentId(), keep: this.host.setting(`env:${IDENTITY}`) ?? "", name: this.host.cfg().RESIDENT_NAME?.trim() ?? "", ...this.host.model() };
    const link = await writer.linkAssistant(config, me, pick);
    // Changed meanwhile: by hand, which stands, or to another connection, which is looked at next.
    const now = aeliosConfig(this.host.cfg());
    if (!this.waiting() || now?.url !== own?.url || now?.key !== own?.key) return { state: this.waiting() ? "pending" : "ready" };
    if (link.state === "pending") return { state: "pending" };
    if (link.state === "manual") {
      this.settle();
      return READY;
    }
    if (link.state === "choose") {
      // Until then it talks as the key's first one, as with nothing filled in.
      this.give("", "");
      this.host.saveSetting(MARK, "choose");
      return { state: "choose", choices: link.choices };
    }
    if (!own) {
      this.host.storeConfig("AELIOS_URL", config.url);
      this.host.storeConfig("AELIOS_API_KEY", config.key);
    }
    this.give(link.slug, link.namespace);
    this.host.saveSetting(MARK, "done");
    await this.host.linked();
    return { state: "ready", moved: true };
  }
}
