// Voice messages she keeps (语音收藏 on the web page): hers or the resident's, a call's included. A kept voice is never
// pruned and does not count towards the media store's limit (media-store.ts). With an R2 bucket bound as KEPT_VOICES,
// its audio moves there and leaves the Durable Object's SQLite; without one, it stays where it is, only marked kept.
// Kept no more, it comes back into SQLite (from the bucket, if it went there) and is pruned like any other.

import type { KeptVoice, MediaFile, MediaStore } from "./media-store";

/** The part of an R2 bucket used here. */
export type KeptBucket = Pick<R2Bucket, "put" | "get" | "delete" | "list">;

/** Where a kept voice's file is in the bucket: residents on one Worker share it, each under its own id. */
export function keptObjectKey(resident: string, key: string): string {
  return `${keptPrefix(resident)}${key}`;
}

export function keptPrefix(resident: string): string {
  return `voices/${resident}/`;
}

export class KeptVoices {
  constructor(
    private readonly media: MediaStore,
    private readonly bucket: KeptBucket | null,
    private readonly resident: string
  ) {}

  /** Keeps a voice; with a bucket, its files move there. False when its audio is no longer all here. */
  async keep(voice: Omit<KeptVoice, "keptAt" | "memory">): Promise<boolean> {
    if (!this.media.keep(voice)) return false;
    if (this.bucket) for (const key of voice.keys) await this.moveAway(this.bucket, key);
    return true;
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
    // Let go (or removed) while it was being written: it stays here, and the copy goes.
    if (this.media.isKeptFile(key)) this.media.sendAway(key);
    else await bucket.delete(object).catch(() => {});
  }

  /**
   * A voice kept no more. Its files come back from the bucket first, so nothing is lost: a file the bucket no
   * longer has is removed. Then the store is pruned as usual, which may take the oldest of them at once.
   */
  async unkeep(message: string): Promise<{ ok: true } | { error: string }> {
    const voice = this.media.kept(message);
    if (!voice) return { ok: true };
    const away = voice.keys.filter((key) => this.media.isAway(key));
    if (away.length && !this.bucket) return { error: "这段语音存在 R2 里，可现在没有绑 KEPT_VOICES：绑回去再取消收藏" };
    const lost: string[] = [];
    for (const key of away) {
      const object = await this.bucket!.get(keptObjectKey(this.resident, key));
      if (object) this.media.bringBack(key, new Uint8Array(await object.arrayBuffer()));
      if (this.media.isAway(key)) lost.push(key);
    }
    this.media.unkeep(message);
    for (const key of lost) this.media.remove(key);
    for (const key of away) if (!lost.includes(key)) await this.bucket!.delete(keptObjectKey(this.resident, key)).catch(() => {});
    this.media.prune();
    return { ok: true };
  }

  /** A voice file, from SQLite or, kept in the bucket, from there. */
  async file(key: string): Promise<MediaFile | null> {
    const here = this.media.get(key);
    if (here || !this.bucket || !this.media.isAway(key)) return here;
    const about = this.media.about(key);
    const object = about && (await this.bucket.get(keptObjectKey(this.resident, key)));
    return about && object ? { type: about.type, seconds: about.seconds, bytes: new Uint8Array(await object.arrayBuffer()) } : null;
  }

  /** Everything this resident has in the bucket goes, when the resident itself does. */
  async forgetAll(): Promise<void> {
    if (!this.bucket) return;
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({ prefix: keptPrefix(this.resident), ...(cursor ? { cursor } : {}) });
      if (page.objects.length) await this.bucket.delete(page.objects.map((object) => object.key));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
}
