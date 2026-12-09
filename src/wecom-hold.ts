// On WeCom, a picture or a video often comes before the words that go with it ("look at this" typed after the photo
// went out). One that comes with no words, while nothing of hers is waiting for an answer there, is held: kept in the
// resident's storage, so it outlives the resident going to sleep, and answered with the words she sends next, as one
// turn. More pictures join it. When no words come within WECOM_HOLD_SECONDS (two minutes by default) of the first,
// what is held is answered by itself, as it would have been without the hold. Voice messages are words (they are
// heard), and so are locations and links: they are never held, and they bring what is held with them.

/** A WeCom push, as wecom.ts keeps it: its XML fields. */
type Push = Record<string, string>;

export const HOLD_SECONDS = 120;
const KEY_PREFIX = "wecom_hold:";

/** WECOM_HOLD_SECONDS: how long a picture with no words waits for them; 0 or off holds nothing. */
export function holdSeconds(value: string | undefined): number {
  const text = value?.trim().toLowerCase() ?? "";
  if (!text) return HOLD_SECONDS;
  if (text === "off") return 0;
  const seconds = Number(text);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, 24 * 60 * 60) : HOLD_SECONDS;
}

/** A push that is only a picture or a video, with nothing to read or hear. */
export function onlyMedia(push: Push): boolean {
  return (push.MsgType === "image" || push.MsgType === "video") && Boolean(push.MediaId);
}

/** What the timer carries: whose hold, and which one (a hold answered early leaves its timer finding nothing). */
export type HoldDue = { user: string; token: string };

type Held = { pushes: Push[]; token: string; at: number; scheduleId?: string };

export type HoldHost = {
  storage: Pick<DurableObjectStorage, "get" | "put" | "delete">;
  seconds(): number;
  schedule(seconds: number, due: HoldDue): Promise<{ id: string }>;
  cancelSchedule(id: string): Promise<boolean>;
};

/** What she sent on WeCom and is held, one hold per person (her UserID). */
export class WecomHold {
  constructor(private readonly host: HoldHost) {}

  private key(user: string): string {
    return `${KEY_PREFIX}${user.toLowerCase()}`;
  }

  seconds(): number {
    return this.host.seconds();
  }

  async holding(user: string): Promise<boolean> {
    return Boolean(await this.host.storage.get<Held>(this.key(user)));
  }

  /** Holds a push: the first starts the timer; one already held (WeCom sending it again) is not held twice. */
  async add(user: string, push: Push): Promise<void> {
    const key = this.key(user);
    const held = await this.host.storage.get<Held>(key);
    if (held) {
      if (push.MsgId && held.pushes.some((one) => one.MsgId === push.MsgId)) return;
      held.pushes.push(push);
      await this.host.storage.put(key, held);
      return;
    }
    const token = crypto.randomUUID();
    await this.host.storage.put(key, { pushes: [push], token, at: Date.now() } satisfies Held);
    const { id } = await this.host.schedule(Math.max(1, this.seconds()), { user, token });
    // Read again: another picture may have joined while the timer was being set.
    const now = await this.host.storage.get<Held>(key);
    if (now?.token === token) await this.host.storage.put(key, { ...now, scheduleId: id });
    else await this.host.cancelSchedule(id).catch(() => false);
  }

  /** What is held for her, taken out (her words came): its timer is stopped. */
  async take(user: string): Promise<Push[]> {
    const key = this.key(user);
    const held = await this.host.storage.get<Held>(key);
    if (!held) return [];
    await this.host.storage.delete(key);
    if (held.scheduleId) await this.host.cancelSchedule(held.scheduleId).catch(() => false);
    return held.pushes;
  }

  /** The timer: what is held, taken out, when it is still the hold the timer was set for; null when it is not. */
  async due(due: HoldDue): Promise<Push[] | null> {
    const key = this.key(due.user);
    const held = await this.host.storage.get<Held>(key);
    if (!held || held.token !== due.token) return null;
    await this.host.storage.delete(key);
    return held.pushes;
  }
}
