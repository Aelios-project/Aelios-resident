// A turn whose model call failed (Aelios' gateway answered 503, the connection dropped, the stream broke off) leaves
// her message unanswered. Where she waits for the reply (the web page, Telegram, WeCom) she is told in one line which
// end did not answer and with what status, so she knows what happened and that sending again is the way on.
// Only the status, the provider's own short error type and Cloudflare's 1102 are named: never the body itself, an
// address, a key or a header. Turns nobody waits for (a check-in, a heartbeat, an alarm, the letter) say nothing.

import { errorType } from "./refused-pictures";

type Failure = { statusCode?: unknown; responseBody?: unknown; message?: unknown; name?: unknown; cause?: unknown; lastError?: unknown };

/** Cloudflare's own page when a Worker is cut off for CPU or memory: Error 1102 "Worker exceeded resource limits". */
const CLOUDFLARE_LIMIT = /error code:?\s*1102|error 1102|exceeded resource limits|exceeded cpu/i;
/**
 * A connection that went away: workerd's "Network connection lost.", Node's "fetch failed" (which the AI SDK hands on
 * as "Cannot connect to API: …") and the socket errors under it. Not "terminated" or a bare "socket", which an abort
 * or a timeout can say too.
 */
const CONNECTION = /network connection lost|fetch failed|cannot connect to api|connection (?:reset|refused|closed)|ECONNRESET|ECONNREFUSED|EPIPE/i;
/** A call that ran out of time (AbortSignal.timeout throws a TimeoutError). */
const TIMEOUT = /timed out|timeout/i;

/** The failure itself: the AI SDK gives up after its retries with a RetryError around the last one. */
function lastOf(error: unknown): Failure {
  const failure = (error && typeof error === "object" ? error : {}) as Failure;
  return failure.lastError && typeof failure.lastError === "object" ? lastOf(failure.lastError) : failure;
}

const textOf = (value: unknown): string =>
  typeof value === "string" ? value : value && typeof value === "object" && typeof (value as Failure).message === "string" ? (value as { message: string }).message : "";

/**
 * Why the turn got no answer, in a few words ("Aelios 网关回了 503"), or null when the error says nothing a person
 * could act on. `aelios`: the turn's model goes through Aelios' gateway rather than straight to a model.
 */
export function failureReason(error: unknown, aelios: boolean): string | null {
  const failure = lastOf(error);
  const end = aelios ? "Aelios 网关" : "模型";
  const status = typeof failure.statusCode === "number" ? failure.statusCode : null;
  const body = typeof failure.responseBody === "string" ? failure.responseBody : "";
  const message = textOf(failure) || textOf(error);
  const cause = textOf(failure.cause);
  if (status !== null && status >= 200 && status < 300) {
    // A 2xx is a failure only while its answer was read: the connection lost on the way (the AI SDK's "Failed to
    // process successful response", the cause saying why) is a reply broken off. "Invalid JSON response" and the
    // like are not, and are not worth guessing at.
    return CONNECTION.test(cause) ? `${end}的回复传到一半断了` : null;
  }
  if (status !== null) {
    // Error 1102 is Cloudflare cutting a Worker off; through Aelios that Worker is Aelios.
    if (aelios && CLOUDFLARE_LIMIT.test(body)) return `${end}回了 ${status}，Aelios 那个 Worker 超了 Cloudflare 的资源限额（Error 1102）`;
    const type = errorType(body);
    return `${end}回了 ${status}${type ? ` ${type}` : ""}`;
  }
  if (CONNECTION.test(message) || CONNECTION.test(cause)) return `和${aelios ? " " : ""}${end}的连接断了`;
  if (failure.name === "TimeoutError" || TIMEOUT.test(message)) return `${end}等太久没回`;
  return null;
}

/** The parts of a reply that are only what the model said or thought on the way. */
const WORDS = new Set(["text", "reasoning", "step-start"]);

/**
 * Whether a reply is a failed one that holds only words broken off (WebChatService.dropBrokenReply deletes it). One in
 * which a tool ran is not: it keeps what the tool did, such as a file make_file made.
 */
export function brokenOff(result: { status: string; message: { parts: readonly { type: string }[] } }): boolean {
  return result.status === "error" && result.message.parts.every((part) => WORDS.has(part.type));
}

/** On Telegram and WeCom: the door's own error line, with the reason when there is one. */
export const doorFailureText = (reason: string | null) =>
  reason ? `我这边出错了，没能回你：${reason}。再发一次试试？` : "我这边出错了，没能回你。再发一次试试？";

/** On the web page, a notice after her message (not part of the conversation the model reads). */
export const webFailureNotice = (reason: string | null) =>
  reason ? `这一轮没回出来：${reason}。再发一次试试` : "这一轮没回出来，再发一次试试";
