// Voice messages she keeps (语音收藏 on the web page): hers or the resident's, a call's included. A kept voice is never
// pruned and does not count towards the media store's limit (media-store.ts). With an R2 bucket bound as KEPT_VOICES,
// its audio moves there and leaves the Durable Object's SQLite; without one, it stays where it is, only marked kept.
// Kept no more, it comes back into SQLite (from the bucket, if it went there) and is pruned like any other.

import type { KeptVoice, MediaFile, MediaStore } from "./media-store";

/** The part of an R2 bucket used here. */
export type KeptBucket = Pick<R2Bucket, "put" | "get" | "delete" | "list">;

/**
 * Where a kept voice's file goes in the bucket: residents on one Worker share it, each under its own id. The name is
 * new each time the file goes, so a late delete of an earlier copy (let go on one device, kept again on another)
 * never takes the copy that is there now.
 */
export function keptObjectKey(resident: string, key: string): string {
  return `${keptPrefix(resident)}${key}-${crypto.randomUUID().slice(0, 8)}`;
}

export function keptPrefix(resident: string): string {
  return `voices/${resident}/`;
}

export class KeptVoices {
  /** Keeping and letting go wait for each other, so two devices at once end the way the last one asked. */
  #turn: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly media: MediaStore,
    private readonly bucket: KeptBucket | null,
    private readonly resident: string
  ) {}

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#turn.then(work, work);
    this.#turn = done.catch(() => {});
    return done;
  }

  /** Keeps a voice; with a bucket, its files move there. False when its audio is no longer all here. */
  keep(voice: Omit<KeptVoice, "keptAt" | "memory">): Promise<boolean> {
    return this.inTurn(async () => {
      if (!this.media.keep(voice)) return false;
      if (this.bucket) for (const key of voice.keys) await this.moveAway(this.bucket, key);
      return true;
    });
  }

  private async moveAway(bucket: KeptBucket, key: string): Promise<void> {
    if (this.media.isAway(key)) return;
    const file = this.media.get(key);
    if (!file) return;
    const object = keptObjectKey(this.resident, key);
    try {
      await bucket.put(object, file.bytes, { httpMetadata: { contentType: file.type } });
    } catch (error) {
      // It stays in SQLite, kept all the same.
      console.error("kept voices: could not move a voice to R2", { error: String(error) });
      return;
    }
    // Let go, removed or sent already while it was being written: it stays as it is, and this copy goes.
    if (!this.media.sendAway(key, object)) await bucket.delete(object).catch(() => {});
  }

  /**
   * A voice kept no more. Its files come back from the bucket first, so nothing is lost: a file the bucket no
   * longer has is removed. Then the store is pruned as usual, which may take the oldest of them at once.
   */
  unkeep(message: string): Promise<{ ok: true } | { error: string }> {
    return this.inTurn(async () => {
      const voice = this.media.kept(message);
      if (!voice) return { ok: true as const };
      const away = voice.keys.flatMap((key) => {
        const object = this.media.awayTo(key);
        return object ? [{ key, object }] : [];
      });
      if (away.length && !this.bucket) return { error: "这段语音存在 R2 里，可现在没有绑 KEPT_VOICES：绑回去再取消收藏" };
      const lost: string[] = [];
      for (const { key, object } of away) {
        const found = await this.bucket!.get(object);
        if (found) this.media.bringBack(key, object, new Uint8Array(await found.arrayBuffer()));
        if (this.media.awayTo(key) === object) lost.push(key);
      }
      this.media.unkeep(message);
      for (const key of lost) this.media.remove(key);
      // Only the copies read back here: their names are never used again.
      for (const { key, object } of away) if (!lost.includes(key)) await this.bucket!.delete(object).catch(() => {});
      this.media.prune();
      return { ok: true as const };
    });
  }

  /** A voice file, from SQLite or, kept in the bucket, from there. */
  async file(key: string): Promise<MediaFile | null> {
    const here = this.media.get(key);
    const away = this.media.awayTo(key);
    if (here || !this.bucket || !away) return here;
    const about = this.media.about(key);
    const object = about && (await this.bucket.get(away));
    return about && object ? { type: about.type, seconds: about.seconds, bytes: new Uint8Array(await object.arrayBuffer()) } : null;
  }

  /**
   * Why this resident cannot be deleted yet, if it cannot: voices of it are in the bucket, and the bucket is not bound
   * now, so deleting it would leave them there with nothing to find them by.
   */
  forgetProblem(): string | null {
    return !this.bucket && this.media.anyAway() ? "它的语音收藏存在 R2 里，可现在没有绑 KEPT_VOICES：绑回去再删，不然那些语音会留在 R2 里" : null;
  }

  /** Everything this resident has in the bucket goes, when the resident itself does. Throws when it cannot (forgetProblem). */
  async forgetAll(): Promise<void> {
    const problem = this.forgetProblem();
    if (problem) throw new Error(problem);
    if (!this.bucket) return;
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({ prefix: keptPrefix(this.resident), ...(cursor ? { cursor } : {}) });
      if (page.objects.length) await this.bucket.delete(page.objects.map((object) => object.key));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
}
