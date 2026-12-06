export type CallStreamEvent =
  | { type: "ready"; callId: string }
  | { type: "turn_start"; callId: string; turnId: string; requestId: string }
  | { type: "text"; callId: string; turnId: string; delta: string }
  | { type: "tool"; callId: string; turnId: string; name: string; state: "start" | "done" }
  | { type: "clip"; callId: string; turnId: string; key: string; index: number; live: boolean }
  | { type: "turn_end"; callId: string; turnId: string; messageId?: string; hasVoice: boolean; parts?: string[]; reason?: string };

const MAX_CALLS = 16;
const MAX_SUBSCRIBERS = 4;
const MAX_QUEUED_BYTES = 128 * 1024;
const encoder = new TextEncoder();
const ping = encoder.encode(": ping\n\n");

function encode(event: CallStreamEvent): Uint8Array {
  return encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
}

type Subscriber = {
  push(data: Uint8Array): void;
  close(): void;
};

/** Short-lived subscriptions for one Resident. The chat remains the source of truth after a reconnect. */
export class CallEventHub {
  readonly #calls = new Map<string, Set<Subscriber>>();

  subscribe(callId: string, heartbeatMs = 15_000): ReadableStream<Uint8Array> {
    const oldestCall = this.#calls.keys().next().value;
    if (!this.#calls.has(callId) && this.#calls.size >= MAX_CALLS && oldestCall) this.close(oldestCall);
    const subscribers = this.#calls.get(callId) ?? new Set<Subscriber>();
    const oldestSubscriber = subscribers.values().next().value;
    if (subscribers.size >= MAX_SUBSCRIBERS) oldestSubscriber?.close();
    this.#calls.set(callId, subscribers);

    let subscriber: Subscriber;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const remove = () => {
      clearInterval(heartbeat);
      subscribers.delete(subscriber);
      if (!subscribers.size && this.#calls.get(callId) === subscribers) this.#calls.delete(callId);
    };

    return new ReadableStream<Uint8Array>({
      start(controller) {
        subscriber = {
          push(data) {
            // A stalled browser can reconnect and catch up from the chat instead of buffering forever.
            if (controller.desiredSize !== null && controller.desiredSize < data.byteLength) {
              subscriber.close();
              return;
            }
            try { controller.enqueue(data); } catch { remove(); }
          },
          close() {
            remove();
            controller.close();
          }
        };
        subscribers.add(subscriber);
        subscriber.push(encode({ type: "ready", callId }));
        if (heartbeatMs > 0) heartbeat = setInterval(() => subscriber.push(ping), heartbeatMs);
      },
      cancel: remove
    }, new ByteLengthQueuingStrategy({ highWaterMark: MAX_QUEUED_BYTES }));
  }

  emit(event: CallStreamEvent): void {
    const subscribers = this.#calls.get(event.callId);
    if (!subscribers?.size) return;
    const data = encode(event);
    for (const subscriber of subscribers) subscriber.push(data);
  }

  close(callId: string): void {
    for (const subscriber of this.#calls.get(callId) ?? []) subscriber.close();
  }
}
