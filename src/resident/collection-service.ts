// 收藏: pictures and files from the chat that she keeps. They go to Aelios' collection (/v1/collection: the file in its
// R2 bucket, one row in its database), beside what she puts in there herself, and out of reach of this resident's
// 200 MB (media-store.ts). Aelios is the only place that knows what is kept: nothing is written down here, so a thing
// let go there is let go here too. An Aelios without the collection, or without a bucket for it, answers "not ready"
// and the page shows no star.
import { aelios, type AeliosConfig } from "../aelios";

export type CollectedItem = {
  id: string;
  serial: number;
  name: string;
  type: string;
  size: number;
  width: number | null;
  height: number | null;
  note: string;
  date: string;
  thumb: string | null;
};

/** What she wants kept: a picture of a message, by its place there, or a file by its key. */
export type CollectRef = { message: string; n: number } | { key: string };

type Row = Omit<CollectedItem, "date"> & { item_date: string };

export type CollectionHost = {
  residentId: string;
  aelios(): AeliosConfig | null;
  picture(message: string, n: number): Promise<{ type: string; bytes: Uint8Array } | null>;
  /** `name` is null for a file of hers, whose name only its message has: the page says it. */
  file(key: string): { name: string | null; bytes: Uint8Array } | null;
};

const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml",
  pdf: "application/pdf", html: "text/html", htm: "text/html", md: "text/markdown", txt: "text/plain", csv: "text/csv", json: "application/json"
};
const ITEM_ID = /^col_[0-9a-f]{32}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LOOK_MS = 10_000;
/** A file goes over whole: 20 MB at the most (media-store.ts). */
const SEND_MS = 60_000;

/** The place in a message, or the key, that a request from the page names; null when it names neither. */
export function collectRef(input: { message?: unknown; n?: unknown; key?: unknown }): CollectRef | null {
  if (typeof input.key === "string" && /^[0-9a-f]{32}$/.test(input.key)) return { key: input.key };
  const n = Number(input.n);
  if (typeof input.message === "string" && input.message && input.message.length <= 120 && Number.isSafeInteger(n) && n >= 0 && n < 100) {
    return { message: input.message, n };
  }
  return null;
}

function shown({ item_date, ...row }: Row): CollectedItem {
  return { id: row.id, serial: row.serial, name: row.name, type: row.type, size: row.size, width: row.width, height: row.height,
    note: row.note, date: item_date, thumb: row.thumb };
}

export class CollectionService {
  constructor(private readonly host: CollectionHost) {}

  /** The name Aelios knows this one by, so keeping it twice keeps it once. */
  private clientKey(ref: CollectRef): string {
    const own = "key" in ref ? `file/${ref.key}` : `picture/${ref.message}/${ref.n}`;
    return `aelios-resident/${this.host.residentId}/${own}`;
  }

  private path(config: AeliosConfig, rest: string, query: Record<string, string> = {}): string {
    return `/v1/collection${rest}?${new URLSearchParams({ namespace: config.namespace, ...query })}`;
  }

  private async rows(config: AeliosConfig, query: Record<string, string>): Promise<{ storage: boolean; rows: Row[]; next: number | null } | null> {
    try {
      const response = await aelios(config, this.path(config, "", query), { signal: AbortSignal.timeout(LOOK_MS) });
      if (!response.ok) return null;
      const body = (await response.json()) as { data?: Row[]; storage?: boolean; paging?: { next_offset?: number | null } };
      return Array.isArray(body.data) ? { storage: body.storage === true, rows: body.data, next: body.paging?.next_offset ?? null } : null;
    } catch {
      return null;
    }
  }

  /** Whether things can be kept, and whether this one is. */
  async state(ref: CollectRef): Promise<{ ready: boolean; item: string }> {
    const config = this.host.aelios();
    const found = config && (await this.rows(config, { client_key: this.clientKey(ref) }));
    return found?.storage ? { ready: true, item: found.rows[0]?.id ?? "" } : { ready: false, item: "" };
  }

  async list(offset: number): Promise<{ ready: boolean; items: CollectedItem[]; next: number | null }> {
    const config = this.host.aelios();
    const found = config && (await this.rows(config, { limit: "40", offset: String(offset) }));
    return found ? { ready: found.storage, items: found.rows.map(shown), next: found.next } : { ready: false, items: [], next: null };
  }

  /** `small` is the picture made small by the page, for the album. */
  async keep(ref: CollectRef, input: { date?: unknown; small?: unknown; name?: unknown }): Promise<{ item: string } | { error: string }> {
    const config = this.host.aelios();
    if (!config) return { error: "未连接 Aelios" };
    const date = typeof input.date === "string" && DAY.test(input.date) ? input.date : new Date().toISOString().slice(0, 10);
    let file: { name: string; type: string; bytes: Uint8Array } | null = null;
    if ("key" in ref) {
      const kept = this.host.file(ref.key);
      const name = kept?.name ?? (typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 200) : "文件");
      file = kept && { name, bytes: kept.bytes, type: TYPES[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream" };
    } else {
      const picture = await this.host.picture(ref.message, ref.n);
      file = picture && { ...picture, name: `图片 ${date}.${EXTENSIONS[picture.type] ?? "bin"}` };
    }
    if (!file) return { error: "文件已被清理，无法收藏" };
    try {
      const response = await aelios(config, this.path(config, "", { name: file.name, date, source: "apt-127", client_key: this.clientKey(ref) }), {
        method: "POST", headers: { "content-type": file.type }, body: file.bytes as Uint8Array<ArrayBuffer>, signal: AbortSignal.timeout(SEND_MS)
      });
      const body = (await response.json().catch(() => null)) as { data?: { id?: string; thumb?: string | null } } | null;
      if (!response.ok || !body?.data?.id) return { error: `收藏失败（${response.status}），请重试` };
      if (input.small && typeof input.small === "object" && !body.data.thumb) await this.addSmall(config, body.data.id, input.small as Record<string, unknown>);
      return { item: body.data.id };
    } catch {
      return { error: "无法连接 Aelios，请重试" };
    }
  }

  /** Without it the album draws a face of its own for the file: nothing to fail the keeping for. */
  private async addSmall(config: AeliosConfig, id: string, small: Record<string, unknown>): Promise<void> {
    await aelios(config, this.path(config, `/${id}`), {
      method: "PATCH", body: JSON.stringify({ thumb: small.thumb, width: small.width, height: small.height }), signal: AbortSignal.timeout(LOOK_MS)
    }).then((response) => response.body?.cancel(), () => {});
  }

  async letGo(item: string): Promise<{ ok: true } | { error: string }> {
    const config = this.host.aelios();
    if (!config || !ITEM_ID.test(item)) return { error: "收藏不存在" };
    try {
      const response = await aelios(config, this.path(config, `/${item}`), { method: "DELETE", signal: AbortSignal.timeout(LOOK_MS) });
      await response.body?.cancel();
      // Gone already (let go in Aelios, or on another device) is what was asked for.
      return response.ok || response.status === 404 ? { ok: true } : { error: `取消收藏失败（${response.status}），请重试` };
    } catch {
      return { error: "无法连接 Aelios，请重试" };
    }
  }

  /** A kept file's bytes, straight from Aelios. The page makes of them what it shows; they are never a page here. */
  async file(item: string): Promise<ReadableStream<Uint8Array> | null> {
    const config = this.host.aelios();
    if (!config || !ITEM_ID.test(item)) return null;
    const response = await aelios(config, this.path(config, `/${item}/file`)).catch(() => null);
    if (response?.ok) return response.body;
    await response?.body?.cancel();
    return null;
  }
}
