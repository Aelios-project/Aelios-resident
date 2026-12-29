import { aeliosConfig, type AeliosConfig } from "../aelios";
import type { Asking, Link } from "../aelios-admin";
import { DEFAULT_RESIDENT } from "../residents";

/**
 * How it stands. Until it is settled: "pending", "keep" (the same, and what it talks as now stays if it is there),
 * "back" (what it had with this address before, unless another resident has it by now) or "choose". "done": the identity and space saved here were found, not typed.
 */
const MARK = "aelios_match";
/** What was saved as identity and space with each address it was connected to before, the one left last at the end. */
const BEFORE = "aelios_before";
const IDENTITY = "AELIOS_IDENTITY";
const NAMESPACE = "AELIOS_NAMESPACE";
/** Saving a setting waits this long for it; it goes on by itself, and the page says it is not finished. */
const PATIENCE_MS = 3_000;

/** `moved`: the connection changed just now, so what the page shows is from before. `reason`: why it is pending. */
export type LinkState = { state: "ready" | "pending" | "choose"; choices?: { slug: string; name: string }[]; moved?: boolean; reason?: string };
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
  writer(): Promise<{ aeliosSource(): Promise<AeliosConfig | null>; linkAssistant(config: AeliosConfig, me: Asking, pick?: string | null): Promise<Link> }>;
  /** Settled; `found`: it talks as another assistant now. */
  settled(found: boolean): Promise<void>;
  waitUntil(work: Promise<unknown>): void;
};

/**
 * The identity and memory space in Aelios, found or made for this resident instead of typed: when it is first connected,
 * goes to another Aelios, or was just made. One in use is left as it is, on its defaults too: another space would look
 * like its memories were gone. Never where either was given by hand, and never without the main key.
 */
export class AeliosLinkService {
  #last: Promise<unknown> = Promise.resolve();

  #running: Promise<LinkState> | null = null;

  constructor(private readonly host: LinkHost) {}

  private get mark(): string { return this.host.setting(MARK) ?? ""; }
  /** Not settled yet, and how; null when it is. */
  waiting(): "pending" | "choose" | null { return this.mark === "choose" ? "choose" : ["pending", "keep", "back"].includes(this.mark) ? "pending" : null; }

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

  private before(): Record<string, [identity: string, namespace: string]> {
    return JSON.parse(this.host.setting(BEFORE) ?? "{}");
  }

  /** One of Aelios' settings was saved. `last`: the connection until then. */
  async saved(key: string, last: AeliosConfig | null): Promise<void> {
    if (key === IDENTITY || key === NAMESPACE) return this.host.removeSetting(MARK);
    if (this.byHand()) return;
    const config = aeliosConfig(this.host.cfg());
    const waiting = this.waiting();
    if (last && !waiting && last.url !== config?.url) {
      const { [last.url]: _, ...rest } = this.before();
      this.host.saveSetting(BEFORE, JSON.stringify({ ...rest, [last.url]: this.now() }));
    }
    if (!config) return this.settle();
    const been = this.before()[config.url];
    if (last?.url === config.url) {
      // Another key alone changes nothing for one that is settled.
      if (!waiting) return;
    } else if (been) {
      // It never settled anywhere else in between: that is still what it talks as.
      const still = (!last || this.mark === "keep") && Object.keys(this.before()).at(-1) === config.url && String(been) === String(this.now());
      if (still) this.host.saveSetting(MARK, "keep");
      else this.start("back");
    }
    // The same key at another address is the same Aelios at a new one, as far as can be told.
    else if (last?.key === config.key && (!waiting || this.mark === "keep")) this.host.saveSetting(MARK, "keep");
    else this.start("pending");
    await this.soon(this.next());
  }

  private now(): [identity: string, namespace: string] {
    return [this.host.setting(`env:${IDENTITY}`) ?? "", this.host.setting(`env:${NAMESPACE}`) ?? ""];
  }

  private start(mark: "pending" | "back"): void {
    this.give("", "");
    this.host.saveSetting(MARK, mark);
  }

  private async soon(work: Promise<unknown>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([work, new Promise((resolve) => { timer = setTimeout(resolve, PATIENCE_MS); })]);
    clearTimeout(timer);
  }

  /** A resident just made. */
  async join(): Promise<void> {
    if (this.byHand()) return;
    this.host.saveSetting(MARK, "pending");
    await this.soon(this.next());
  }

  /** Goes on with what is not settled yet. `pick`: the assistant the user chose, "" for a new one. */
  look(pick?: string): Promise<LinkState> {
    return pick === undefined && this.#running ? this.#running : this.next(pick);
  }

  private next(pick?: string): Promise<LinkState> {
    const mine: Promise<LinkState> = this.#last
      .then(() => this.run(pick))
      .catch((error): LinkState => {
        console.error("aelios: assistant not found", { error: String(error) });
        return { state: "pending" };
      })
      .finally(() => { if (this.#running === mine) this.#running = null; });
    this.#last = this.#running = mine;
    // The page may be closed meanwhile.
    this.host.waitUntil(mine);
    return mine;
  }

  private give(identity: string, namespace: string): void {
    this.host.storeConfig(IDENTITY, identity);
    this.host.storeConfig(NAMESPACE, namespace);
  }

  /** As it is now. */
  private async stay(): Promise<LinkState> {
    this.settle();
    await this.host.settled(false);
    return READY;
  }

  private async run(pick?: string): Promise<LinkState> {
    if (!this.waiting()) return READY;
    const own = aeliosConfig(this.host.cfg());
    const writer = await this.host.writer();
    // One just made has none of its own: that of the first resident that has. Kept here only once an assistant is found.
    const config = own ?? (await writer.aeliosSource());
    if (!config || this.byHand()) return this.stay();
    const mark = this.mark;
    const been = mark === "back" && own ? this.before()[own.url] : undefined;
    const me: Asking = { id: this.host.residentId(), keep: mark === "keep" || been ? been?.[0] || own?.identity : undefined, back: been && (been[1] || own?.namespace), name: this.host.cfg().RESIDENT_NAME?.trim() ?? "", ...this.host.model() };
    const link = await writer.linkAssistant(config, me, pick ?? (mark === "choose" ? null : undefined));
    // Changed meanwhile: by hand, which stands, or to another connection, which is looked at next.
    const now = aeliosConfig(this.host.cfg());
    if (!this.waiting() || now?.url !== own?.url || now?.key !== own?.key) return { state: this.waiting() ?? "ready" };
    if (link.state === "pending") return link;
    if (link.state === "kept" && been) {
      this.give(...been);
      this.settle();
      await this.host.settled(true);
      return { state: "ready", moved: true };
    }
    if (link.state === "manual" || link.state === "kept") return this.stay();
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
    await this.host.settled(true);
    return { state: "ready", moved: true };
  }
}
