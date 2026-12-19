// A turn whose model call failed (Aelios' gateway answered 503, the connection dropped, the stream broke off) leaves
// her message unanswered. Where she waits for the reply (the web page, Telegram, WeCom) she is told in one line which
// end did not answer and with what status, so she knows what happened and that sending again is the way on.
// Only the status, the provider's own short error type and Cloudflare's 1102 are named: never the body itself, an
// address, a key or a header. Turns nobody waits for (a check-in, a heartbeat, an alarm, the letter) say nothing.

import { errorType } from "./refused-pictures";

type Failure = { statusCode?: unknown; responseBody?: unknown; message?: unknown; lastError?: unknown };

/** Cloudflare's own page when a Worker is cut off for CPU or memory: Error 1102 "Worker exceeded resource limits". */
const CLOUDFLARE_LIMIT = /error code:?\s*1102|error 1102|exceeded resource limits|exceeded cpu/i;
/** A connection that went away before or while the answer came. */
const CONNECTION = /network connection lost|fetch failed|connection (?:reset|refused|closed)|econn|socket|terminated/i;

/** The failure itself: the AI SDK gives up after its retries with a RetryError around the last one. */
function lastOf(error: unknown): Failure {
  const failure = (error && typeof error === "object" ? error : {}) as Failure;
  return failure.lastError && typeof failure.lastError === "object" ? lastOf(failure.lastError) : failure;
}

/**
 * Why the turn got no answer, in a few words ("Aelios 网关回了 503"), or null when the error says nothing a person
 * could act on. `aelios`: the turn's model goes through Aelios' gateway rather than straight to a model.
 */
export function failureReason(error: unknown, aelios: boolean): string | null {
  const failure = lastOf(error);
  const end = aelios ? "Aelios 网关" : "模型";
  const status = typeof failure.statusCode === "number" ? failure.statusCode : null;
  const body = typeof failure.responseBody === "string" ? failure.responseBody : "";
  const message = typeof failure.message === "string" ? failure.message : String(error ?? "");
  if (status !== null && status >= 200 && status < 300) return `${end}的回复传到一半断了`;
  if (status !== null) {
    if (CLOUDFLARE_LIMIT.test(body)) return `${end}回了 ${status}，${aelios ? "Aelios 那个" : "那边的"} Worker 超了 Cloudflare 的资源限额（Error 1102）`;
    const type = errorType(body);
    return `${end}回了 ${status}${type ? ` ${type}` : ""}`;
  }
  if (CONNECTION.test(message)) return `连不上${aelios ? " " : ""}${end}，连接断了`;
  return null;
}

/** On Telegram and WeCom: the door's own error line, with the reason when there is one. */
export const doorFailureText = (reason: string | null) =>
  reason ? `我这边出错了，没能回你：${reason}。再发一次试试？` : "我这边出错了，没能回你。再发一次试试？";

/** On the web page, a notice after her message (not part of the conversation the model reads). */
export const webFailureNotice = (reason: string | null) =>
  reason ? `这一轮没回出来：${reason}。再发一次试试` : "这一轮没回出来，再发一次试试";
