import type { AeliosConfig } from "../aelios";
import { aeliosInstall, aeliosToken, aeliosUpdate, isMain, type AeliosUpdate } from "../aelios-admin";
import { TOKEN_PAGE_BOTH, type Running, runningOf, type Source, type UpdateView, updateConnect, updateForget, updateStart, updateView, updating } from "../self-update";

/** `aelios`: how Aelios' own update stands; null when no resident holds its main key. `asking`: it is what was known
 * before, and Aelios is still being asked. */
export type UpdateInfo = UpdateView & { aelios: AeliosUpdate | null; asking: boolean };

// Which Aelios is updated from here and what it said last. Kept, so that opening the page neither wakes every resident
// to look for it nor waits for one that is down.
const AELIOS_KEY = "self_update_aelios";
const FRESH_MS = 10 * 60_000;
const DOWN_FRESH_MS = 60_000;
// How long the page waits for Aelios before it gets the rest.
const GRACE_MS = 500;
type Seen = {
  /** The resident whose Aelios it is and its address; none when no one holds a main key. */
  id?: string;
  url?: string;
  /** This resident's own connection when it was looked for: looked for again once that changes. */
  own: string;
  foundAt: number;
  /** Some Aelios could not say whether the key is its main one. */
  unsure: boolean;
  view?: AeliosUpdate | null;
  at: number;
};
const DOWN: AeliosUpdate = { current: null, latest: null, state: "unreachable", error: null, badToken: false, admin: null };

async function markOf(config: AeliosConfig | null): Promise<string> {
  if (!config) return "";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${config.url}\n${config.key}`));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Updating itself from the signed releases (self-update.ts), and Aelios before it; only the first resident keeps this. */
export class UpdateService {
  /** Updates running in this object, and Aelios being asked. */
  private working = 0;
  private turn = 0;
  private looking: Promise<AeliosUpdate | null> | null = null;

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

  /**
   * What runs in this very object. `running` is what the Worker in front of it is: that one is replaced first, and for
   * a moment calls an object that is still the version before.
   */
  private here(running: Running): Running {
    const own = runningOf(this.host.env);
    return { ...(own.id ? own : running), working: this.working > 0 };
  }

  private async configOf(id: string): Promise<AeliosConfig | null> {
    if (id === this.host.residentId) return this.own();
    return this.peer(id).then((resident) => resident.aeliosConfig()).catch(() => null);
  }

  /** The Aelios updated from here: that of the first resident on the list holding a main key. */
  private async aelios(): Promise<AeliosConfig | null> {
    const seen = await this.store.get<Seen>(AELIOS_KEY);
    const own = await markOf(this.own());
    const ids = this.residentIds();
    if (seen && seen.own === own && Date.now() - seen.foundAt < (seen.unsure ? DOWN_FRESH_MS : FRESH_MS)) {
      if (!seen.id) return null;
      const config = ids.includes(seen.id) ? await this.configOf(seen.id) : null;
      if (config && config.url === seen.url) return config;
    }
    const known = new Map<string, boolean | null>();
    let unsure = false;
    let found: { id: string; config: AeliosConfig } | null = null;
    for (const id of ids) {
      const config = await this.configOf(id);
      if (!config) continue;
      const key = `${config.url}\n${config.key}`;
      // One that is down is asked once, whoever else is connected to it.
      const main = known.get(config.url) === null ? null : known.has(key) ? known.get(key)! : await isMain(config);
      known.set(main === null ? config.url : key, main);
      // The one it was before stays the one while it is down.
      if (main || (main === null && seen?.id === id && seen.url === config.url)) {
        found = { id, config };
        unsure = main === null;
        break;
      }
      unsure ||= main === null;
    }
    const same = found && seen?.url === found.config.url;
    await this.store.put(AELIOS_KEY, {
      id: found?.id, url: found?.config.url, own, foundAt: Date.now(), unsure,
      ...(found && unsure ? { view: DOWN, at: Date.now() } : same ? { view: seen.view, at: seen.at } : { at: 0 })
    } satisfies Seen);
    return found?.config ?? null;
  }

  /** What Aelios said last, if it is still the one connected. */
  private async before(): Promise<AeliosUpdate | null> {
    const seen = await this.store.get<Seen>(AELIOS_KEY);
    if (!seen?.view || !seen.id || !this.residentIds().includes(seen.id) || seen.own !== (await markOf(this.own()))) return null;
    return (await this.configOf(seen.id))?.url === seen.url ? seen.view : null;
  }

  /**
   * What Aelios says, or said not long ago; `fresh` asks again, but not one that was just out of reach, unless an
   * update is running (`busy`): Aelios is away for a moment then while it starts again.
   */
  private async look(fresh: boolean, busy: boolean): Promise<AeliosUpdate | null> {
    const config = await this.aelios();
    if (!config) return null;
    const seen = (await this.store.get<Seen>(AELIOS_KEY))!;
    const age = Date.now() - seen.at;
    if (seen.view?.state === "unreachable" ? !busy && age < DOWN_FRESH_MS : !fresh && seen.view !== undefined && seen.view?.state !== "running" && age < FRESH_MS) return seen.view!;
    const turn = this.turn;
    const view = await aeliosUpdate(config);
    const now = await this.store.get<Seen>(AELIOS_KEY);
    // Told to ask again meanwhile: this answer is from before.
    if (now && this.turn === turn && now.url === seen.url) await this.store.put(AELIOS_KEY, { ...now, view, at: Date.now() } satisfies Seen);
    return view;
  }

  /**
   * The update card on the settings page: this version, the newest release, how the last update went, and Aelios' own.
   * It does not wait long for Aelios, unless told to (`wait`): the page asks again for what comes later.
   */
  async info(running: Running, fresh: boolean, wait = false): Promise<UpdateInfo> {
    const here = this.here(running);
    const busy = await updating(this.store, here);
    if (!this.looking) {
      const looking = this.look(fresh || busy, busy).catch(() => null).finally(() => { if (this.looking === looking) this.looking = null; });
      this.looking = looking;
      this.host.ctx.waitUntil(looking);
    }
    const late = Symbol();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const said = wait ? this.looking : Promise.race([this.looking, new Promise<typeof late>((resolve) => { timer = setTimeout(() => resolve(late), GRACE_MS); })]);
    const [view, answer] = await Promise.all([updateView(this.store, here, fresh, this.source()), said]);
    clearTimeout(timer);
    const aelios = answer === late ? await this.before() : answer;
    return { ...view, aelios, asking: answer === late, ...(aelios ? { tokenPage: TOKEN_PAGE_BOTH } : {}) };
  }

  /**
   * Keep the Cloudflare token the update uses, once it is shown to find this very Worker, and only then give it to
   * Aelios, if it has none that works.
   */
  async connect(running: Running, token: string): Promise<{ error?: string; aelios?: string }> {
    const { error } = await updateConnect(this.store, this.here(running), token);
    if (error) return { error };
    const config = await this.aelios();
    if (!config) return {};
    const refused = await aeliosToken(config, token.trim());
    await this.askAgain();
    return { aelios: refused };
  }

  /** Drop the token kept here and what the last update did. Aelios' own is not touched. */
  forget(running: Running): Promise<{ error?: string }> { return updateForget(this.store, this.here(running)); }

  /** Start installing the newest releases, Aelios' first; the page follows it with info. */
  async start(running: Running): Promise<{ error?: string }> {
    const config = await this.aelios();
    // Counted before it is written down that it runs, so nothing in between takes it for one that was cut off.
    const here = this.here(running);
    this.working += 1;
    let work: Promise<unknown> | undefined;
    try {
      return await updateStart(this.store, here, (running) => { work = running; }, this.source(), config ? async () => {
        await aeliosInstall(config);
        await this.askAgain();
      } : undefined);
    } finally {
      const done = () => { this.working -= 1; };
      if (work) this.host.ctx.waitUntil(work.finally(done));
      else done();
    }
  }

  /** What Aelios said is from before; it stays to be shown until the next answer. */
  private async askAgain(): Promise<void> {
    this.looking = null;
    this.turn += 1;
    const seen = await this.store.get<Seen>(AELIOS_KEY);
    if (seen) await this.store.put(AELIOS_KEY, { ...seen, at: 0 } satisfies Seen);
  }
}
