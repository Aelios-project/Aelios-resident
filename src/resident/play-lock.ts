// One part at a time for a resident, at a page of its own or as a guest (WorksService). A page gives the number of the
// run it is in with each question (WorksService.open): the page loaded again, or the work opened anew on another device,
// has a higher one than what was there before, and does not wait for a question nobody may be waiting for any more.
import { hideUrls } from "../mcp-servers";
import { type PlayFailure, type PlayResult, within } from "./play-guests";

type Part = { work: string; call: string; run: number; abort: AbortController; done: Promise<unknown>; passed: boolean };
type Asking = { work: string; call: string; run?: number };

/** What is stopped lets go at once, and a guest within a moment of its own (play-guests.ts). */
const LET_GO_MS = 3_000;

export class PlayLock {
  #part: Part | null = null;

  /**
   * Whether a question has to wait for the one there is. Only a later run of the same work does not: never an earlier
   * one, so two pages that are both open cannot go on taking it from each other.
   */
  busy({ work, run = 0 }: Asking): boolean {
    return this.#part !== null && !(this.#part.work === work && run > this.#part.run);
  }

  /** With `run`, only what that run asked: each counts its calls from 1. */
  stop(work: unknown, call?: unknown, run?: unknown): void {
    const part = this.#part;
    if (part?.work === work && (call === undefined || part?.call === call) && (run === undefined || part?.run === run)) part?.abort.abort();
  }

  /** Holds it while `play` runs, for one that is not `busy`; what an earlier run asked is stopped first. */
  hold({ work, call, run = 0 }: Asking, play: (signal: AbortSignal) => Promise<PlayResult>): Promise<PlayResult> {
    const before = this.#part;
    const part: Part = { work, call, run, abort: new AbortController(), done: Promise.resolve(), passed: false };
    this.#part = part;
    if (before) {
      before.passed = true;
      before.abort.abort();
    }
    const answer = this.answered(part, before, play);
    part.done = answer;
    return answer;
  }

  private async answered(part: Part, before: Part | null, play: (signal: AbortSignal) => Promise<PlayResult>): Promise<PlayResult> {
    const { signal } = part.abort;
    try {
      if (before) await within(LET_GO_MS, before.done).catch(() => {});
      signal.throwIfAborted();
      return await play(signal);
    } catch (error) {
      if (part.passed) return { code: "busy", error: "已在其他窗口继续" } satisfies PlayFailure;
      if (signal.aborted) return { code: "cancelled", error: "已取消" };
      if (error instanceof Error && error.name === "TimeoutError") return { code: "timeout", error: "响应超时" };
      return { code: "failed", error: `请求失败：${hideUrls(error instanceof Error ? error.message : String(error)).slice(0, 160)}` };
    } finally {
      if (this.#part === part) this.#part = null;
    }
  }
}
