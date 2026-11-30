/** A clip still arriving from the provider. Readers can catch up from its first byte. */
export class LiveAudioStream {
  private readonly chunks: Uint8Array[] = [];
  private readonly waiting = new Set<() => void>();
  private finished = false;
  private error?: Error;
  private size = 0;

  push(chunk: Uint8Array): void {
    if (this.finished || !chunk.byteLength) return;
    this.chunks.push(chunk);
    this.size += chunk.byteLength;
    this.wake();
  }

  finish(): void {
    this.finished = true;
    this.wake();
  }

  fail(error: unknown): void {
    if (this.finished) return;
    this.error = error instanceof Error ? error : new Error(String(error));
    this.finish();
  }

  bytes(): Uint8Array {
    const audio = new Uint8Array(this.size);
    let at = 0;
    for (const chunk of this.chunks) {
      audio.set(chunk, at);
      at += chunk.byteLength;
    }
    return audio;
  }

  open(): ReadableStream<Uint8Array> {
    let index = 0;
    let wake: (() => void) | undefined;
    let cancelled = false;
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        if (index === this.chunks.length && !this.finished) {
          await new Promise<void>(resolve => { wake = resolve; this.waiting.add(resolve); });
          wake = undefined;
        }
        if (cancelled) return;
        if (this.error) controller.error(this.error);
        else if (index < this.chunks.length) controller.enqueue(this.chunks[index++]);
        else controller.close();
      },
      cancel: () => {
        cancelled = true;
        if (wake) { this.waiting.delete(wake); wake(); }
      }
    });
  }

  private wake(): void {
    for (const ready of this.waiting) ready();
    this.waiting.clear();
  }
}
