// On WeCom, a picture or a video often comes before the words that go with it ("look at this" typed after the photo
// went out). One that comes with no words, while nothing of hers is waiting for an answer there, is held: kept in the
// resident's storage, so it outlives the resident going to sleep, and answered with the words she sends next, as one
// turn. More pictures join it, up to HOLD_MAX, which are answered at once. When no words come within
// WECOM_HOLD_SECONDS (two minutes by default) of the first, what is held is answered by itself, as it would have been
// without the hold. Voice messages are words (they are heard), and so are locations and links: they are never held,
// and they bring what is held with them. Commands (/status, /new …) are not her words: what is held keeps waiting, and
// after /new it is answered in the new window, with her next words.

import { timingSafeEqual } from "./telegram";

/** A WeCom push, as wecom.ts keeps it: its XML fields. */
type Push = Record<string, string>;

export const HOLD_SECONDS = 120;
/** At most this many pictures wait; the one that makes it this many sends them all on. */
export const HOLD_MAX = 9;
/** A hold that could not be answered for this long (the relay taken away and never put back) is given up. */
const GIVE_UP_MS = 24 * 60 * 60_000;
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

/** What the timer's request carries, or null when it is not that. */
export function dueOf(body: string): HoldDue | null {
  try {
    const parsed = JSON.parse(body) as Partial<HoldDue> | null;
    return typeof parsed?.user === "string" && typeof parsed.token === "string" ? { user: parsed.user, token: parsed.token } : null;
  } catch {
    return null;
  }
}

/**
 * Her messages handed on to be answered, in memory, by UserID. Something of hers is waiting for an answer while one is
 * not answered yet, for the burst window (and a moment more) after one, or while the turn running is hers.
 */
export class Handed {
  #open = new Map<string, number>();
  #at = new Map<string, number>();

  waiting(user: string, burstMs: number, answering: () => boolean): boolean {
    if (this.#open.get(user)) return true;
    if (Date.now() - (this.#at.get(user) ?? 0) < burstMs + 1000) return true;
    return answering();
  }

  /** A message of hers handed on; the function returned marks it answered (once). Synchronous, before any await. */
  mark(user: string): () => void {
    this.#open.set(user, (this.#open.get(user) ?? 0) + 1);
    this.#at.set(user, Date.now());
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const left = (this.#open.get(user) ?? 1) - 1;
      if (left > 0) this.#open.set(user, left);
      else this.#open.delete(user);
    };
  }
}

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

  /**
   * Holds a push: the first starts the timer; one already held (WeCom sending it again) is not held twice. Returns
   * what is to be answered now instead, in order: everything held once there are HOLD_MAX, or when the timer could
   * not be set (nothing is held without a timer). Empty when it is held.
   */
  async add(user: string, push: Push): Promise<Push[]> {
    const key = this.key(user);
    const held = await this.host.storage.get<Held>(key);
    if (held) {
      if (push.MsgId && held.pushes.some((one) => one.MsgId === push.MsgId)) return [];
      held.pushes.push(push);
      if (held.pushes.length >= HOLD_MAX) {
        await this.host.storage.delete(key);
        if (held.scheduleId) await this.host.cancelSchedule(held.scheduleId).catch(() => false);
        return held.pushes;
      }
      await this.host.storage.put(key, held);
      return [];
    }
    const token = crypto.randomUUID();
    await this.host.storage.put(key, { pushes: [push], token, at: Date.now() } satisfies Held);
    let id: string;
    try {
      ({ id } = await this.host.schedule(Math.max(1, this.seconds()), { user, token }));
    } catch (error) {
      console.error("wecom: no timer for a held picture, answered now", { error: String(error) });
      const now = await this.host.storage.get<Held>(key);
      if (now?.token !== token) return [];
      await this.host.storage.delete(key);
      return now.pushes;
    }
    // Read again: another picture may have joined, or her words taken it, while the timer was being set.
    const now = await this.host.storage.get<Held>(key);
    if (now?.token === token) await this.host.storage.put(key, { ...now, scheduleId: id });
    else await this.host.cancelSchedule(id).catch(() => false);
    return [];
  }

  /** What is held for her, taken out (her words came, or it is dropped): its timer is stopped. */
  async take(user: string): Promise<Push[]> {
    const key = this.key(user);
    const held = await this.host.storage.get<Held>(key);
    if (!held) return [];
    await this.host.storage.delete(key);
    if (held.scheduleId) await this.host.cancelSchedule(held.scheduleId).catch(() => false);
    return held.pushes;
  }

  private async current(due: HoldDue): Promise<Held | null> {
    const held = await this.host.storage.get<Held>(this.key(due.user));
    return held && timingSafeEqual(held.token, due.token) ? held : null;
  }

  /** Whether the timer's hold is still there (nothing taken out). */
  async isDue(due: HoldDue): Promise<boolean> {
    return Boolean(await this.current(due));
  }

  /** The timer: what is held, taken out, when it is still the hold the timer was set for; null when it is not. */
  async due(due: HoldDue): Promise<Push[] | null> {
    const held = await this.current(due);
    if (!held) return null;
    await this.host.storage.delete(this.key(due.user));
    return held.pushes;
  }

  /**
   * The timer came while nothing could be answered: it is set again, and the hold stays as it is. Returns false when
   * the hold is GIVE_UP_MS old instead: it is dropped, and no timer is set.
   */
  async postpone(due: HoldDue): Promise<boolean> {
    const before = await this.current(due);
    if (before && Date.now() - before.at >= GIVE_UP_MS) {
      await this.host.storage.delete(this.key(due.user));
      return false;
    }
    const { id } = await this.host.schedule(Math.max(60, this.seconds()), due);
    const held = await this.current(due);
    if (held) await this.host.storage.put(this.key(due.user), { ...held, scheduleId: id });
    else await this.host.cancelSchedule(id).catch(() => false);
    return true;
  }
}
