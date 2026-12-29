import type { AeliosConfig } from "../aelios";
import { keepModel, linkAssistant, listModel, type Asking, type Link } from "../aelios-admin";
import { DEFAULT_RESIDENT } from "../residents";

/** How long a resident has to write down what it was given. */
const GIVEN_MS = 60_000;

/**
 * Every change to Aelios' configuration, one at a time: a part of it is replaced whole, so two at once would lose one.
 * Only the first resident's is used, whichever resident the change is for (services.ts, aeliosWriter).
 */
export class AeliosConfigService {
  #last: Promise<unknown> = Promise.resolve();
  /** Assistants just given out, which their residents may not have written down yet. */
  #given = new Map<string, { config: AeliosConfig; until: number }>();

  /** The residents on the list, and the Aelios each is connected to. */
  constructor(
    private readonly ids: () => string[] = () => [],
    private readonly configOf: (id: string) => Promise<AeliosConfig | null> = async () => null
  ) {}

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.#last.then(work, work);
    this.#last = mine.catch(() => undefined);
    return mine;
  }

  /** Memory for a model under the assistant `config` names; what went wrong, if it did. */
  keepModel(config: AeliosConfig, model: string): Promise<string | undefined> {
    return this.inTurn(() => keepModel(config, model));
  }

  /** On the owner's model list, if there is one. */
  listModel(config: AeliosConfig, model: string): Promise<void> {
    return this.inTurn(() => listModel(config, model));
  }

  /** The assistant a resident talks as, not one another resident on the same Aelios does. The first one counts off the list too. */
  linkAssistant(config: AeliosConfig, me: Asking, pick?: string | null): Promise<Link> {
    return this.inTurn(async () => {
      const others = await Promise.all([...new Set([DEFAULT_RESIDENT, ...this.ids()])].filter((id) => id !== me.id).map((id) => this.configOf(id)));
      for (const [id, given] of this.#given) {
        if (Date.now() > given.until) this.#given.delete(id);
        else if (id !== me.id) others.push(given.config);
      }
      const link = await linkAssistant(config, me, others.filter((one) => one !== null && (one.url === config.url || one.key === config.key)) as AeliosConfig[], pick);
      const given = link.state === "ready" ? { identity: link.slug, namespace: link.namespace }
        : link.state === "kept" && me.back !== undefined ? { identity: me.keep ?? "", namespace: me.back } : null;
      if (given) this.#given.set(me.id, { config: { ...config, ...given }, until: Date.now() + GIVEN_MS });
      return link;
    });
  }

  /** The connection of the first resident that has one, for a resident just made. From resident to resident only: it holds the key. */
  async aeliosSource(): Promise<AeliosConfig | null> {
    for (const id of this.ids()) {
      const config = await this.configOf(id);
      if (config) return config;
    }
    return null;
  }
}
