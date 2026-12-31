// Other residents at a playground work (docs/playground-guide.md, `who`). The resident whose page it is keeps the work,
// its log, the lock and the cancel (WorksService.play); a guest is only handed the question and answers as itself, with
// its own model, chat and limits (WorksService.playFor). A page learns of a guest what Guest holds, and no more.
import type { PlayAsk } from "../works";
import { plain } from "../works";
import type { WebIdentity } from "./types";

export type PlayFailure = { code: "denied" | "limit" | "busy" | "timeout" | "cancelled" | "failed" | "format"; error: string };
export type PlayResult = { answer: Record<string, unknown> } | PlayFailure;
export type Guest = WebIdentity;
/** `call` is new for every question: what it is cancelled by. `alone`: the page may load from outside sites. */
export type GuestQuestion = { call: string; work: string; name: string; host: string; ask: PlayAsk; log: string[]; others: string[]; alone: boolean };
/** What the host wrote about a sitting, for those who had a seat in it. */
export type GuestNote = { key: string; name: string; icon: string; host: string; from: number; to: number; note: string };

/** What a resident does for another one's page. Answers go as JSON text: any page's `reply` can be in them. */
export type PlayPeer = {
  playGuest(): Promise<Guest | null>;
  playFor(question: GuestQuestion): Promise<string>;
  playForStop(call: string): Promise<void>;
  playForNote(note: GuestNote): Promise<void>;
};

const NO_SEAT = "这位住户无法陪玩";
/** Said to the page instead of the guest's own words, which can tell of its settings and its provider. */
const TOLD: Partial<Record<PlayFailure["code"], string>> = { denied: NO_SEAT, limit: "今日陪玩次数已达上限", failed: "请求失败" };

/** Everybody on the list of residents (residents.ts), and how one of them is reached. */
export type House = { me(): Guest; residentIds(): Promise<string[]>; peer(id: string): Promise<PlayPeer> };

/** The others in the house, from where one resident sits. */
export class PlayTable {
  constructor(private readonly house: House) {}

  /** What this resident is called in a log that others read. */
  name(): string {
    return seatName(this.house.me().name);
  }

  /** Whom a page asks: "" for the resident it is open at. */
  seatOf(who: string): string {
    return who === this.house.me().id ? "" : who;
  }

  // Looked up each time: asking one that was deleted would bring it back empty.
  private async others(): Promise<string[]> {
    return (await this.house.residentIds()).filter((id) => id !== this.house.me().id);
  }

  async guests(): Promise<Guest[]> {
    const asked = await Promise.allSettled((await this.others()).map(async (id) => (await this.house.peer(id)).playGuest()));
    return asked.flatMap((one) => (one.status === "fulfilled" && one.value ? [one.value] : []));
  }

  async guest(who: string): Promise<Guest | PlayFailure> {
    const known = (await this.others()).includes(who) && (await (await this.house.peer(who)).playGuest());
    return known || { code: "denied", error: NO_SEAT };
  }

  /** A signal does not reach another object, so the guest is told to stop, over the same stub: that keeps the two in order. */
  async ask(who: string, question: Omit<GuestQuestion, "call">, signal: AbortSignal): Promise<PlayResult> {
    const peer = await this.house.peer(who);
    signal.throwIfAborted();
    const call = crypto.randomUUID();
    const stop = () => void peer.playForStop(call).catch(() => {});
    signal.addEventListener("abort", stop, { once: true });
    try {
      const read = JSON.parse(await peer.playFor({ ...question, call })) as PlayResult;
      signal.throwIfAborted();
      if ("code" in read && read.code === "failed") console.error("playground: a guest could not answer", { who, error: read.error });
      return "code" in read ? { code: read.code, error: TOLD[read.code] ?? read.error } : read;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  /** Each has it in its own chat from then on. One that cannot be reached goes without. */
  async tell(seats: readonly string[], note: GuestNote): Promise<void> {
    if (!seats.length) return;
    const there = await this.others().catch((): string[] => []);
    await Promise.allSettled(seats.filter((id) => there.includes(id)).map(async (id) => (await this.house.peer(id)).playForNote(note)));
  }
}

/** How a guest's part is kept in the work's log: whose it is in the kind, and its name, for whoever reads the log, in front. */
export const guestMove = ({ id, name }: Guest, line: string) => ({ kind: `played:${id}` as const, content: `${seatName(name)}: ${line}` });

export const seatName = (name: string) => plain(name, 40).replaceAll(": ", "：");

/** Whose part a line of the log is ("" for the resident whose page it is); null when the page told it. */
export function moveIn({ kind, content }: { kind: string; content: string }): { who: string; name: string; did: string } | null {
  if (kind === "played") return { who: "", name: "", did: content };
  if (!kind.startsWith("played:")) return null;
  const at = content.indexOf(": ");
  return { who: kind.slice("played:".length), name: content.slice(0, at), did: content.slice(at + 2) };
}
