import type { AeliosConfig } from "../aelios";
import { keepModel, listModel } from "../aelios-admin";

/**
 * Every change to Aelios' configuration, one at a time: a part of it is replaced whole, so two at once would lose one.
 * Only the first resident's is used, whichever resident the change is for (services.ts, aeliosWriter).
 */
export class AeliosConfigService {
  #last: Promise<unknown> = Promise.resolve();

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
}
