import { tool, type ToolSet } from "ai";
import { z } from "zod";
import type { Rgb } from "../gif";
import type { GroupSticker } from "../group";
import { residentPrefix } from "../residents";
import { stickerMarks } from "../sticker-marks";
import { StickerStore, type PackView, type RemoteSticker, type Sql } from "../sticker-store";
import {
  DEFAULT_WECOM_STICKER_BACKGROUND,
  MAKE_STICKER_DESCRIPTION,
  MAX_STICKERS_PER_PACK,
  MAX_WEB_BYTES,
  MAX_ZIP_BYTES,
  drawSticker,
  emojiOf,
  hexColour,
  isEmojiPackLink,
  readPack,
  slug,
  sniff,
  stickerRules,
  stillSticker,
  telegramSetName,
  unzip,
  type Drawing,
  type StickerFile
} from "../stickers";
import { chatIdOf, downloadFile, getStickerSet, mediaKindOf, sendMedia, type MediaKind, type TelegramConfig } from "../telegram";
import { userOf, wecomProblem, type WecomApi } from "../wecom";
import { validateUrlWithDns } from "../web/validate-url";

const STICKER_TOOLS = new Set(["send_sticker", "make_sticker"]);

export type StickerDisplay = { url: string; video: boolean };
type StickerInput = NonNullable<ReturnType<StickerStore["byKey"]>>;
type StickerHost = {
  sql: Sql;
  residentId: string;
  cfg(): Pick<Env, "STICKERS" | "WECOM_STICKERS" | "WECOM_STICKER_BACKGROUND" | "TG_BOT_TOKEN">;
  telegramConfig(): TelegramConfig;
  wecomApi(): Pick<WecomApi, "abilities" | "convert" | "sendFile">;
  cacheWindow(): number;
  activeTurn(): { requestId?: string; trigger: string } | null | undefined;
  isLetterTurn(): boolean;
  herThread(): Promise<string | null>;
  turnThread(requestId: string): string | undefined;
  latestTurnForThread(threadId: string): string | undefined;
};

/** What a sticker sent by the user means to the model, in the web door and in groups. */
export function stickerInputMark({ emoji, when, handle }: StickerInput): string {
  const what = [emoji, when || handle.split("/")[1]].filter(Boolean).join(" ");
  return `[sticker ${what.replace(/\]/g, "］")}]`;
}

/** Sticker catalog, display, and per-turn delivery for one resident. */
export class StickerService {
  #store?: StickerStore;
  #outbox = new Map<string, string[]>();
  #stickerSent = new Set<string>();
  #stickerFetches = new Map<string, Promise<StickerFile | null>>();
  #stickerFailed = new Map<string, number>();

  constructor(private readonly host: StickerHost) {}

  private store(): StickerStore {
    return this.#store ??= new StickerStore(this.host.sql);
  }

  byKey(key: string): StickerInput | null {
    return this.store().byKey(key);
  }

  isOn(): boolean {
    return this.host.cfg().STICKERS?.trim().toLowerCase() !== "off";
  }

  startTurn(threadId?: string): void {
    // A failed turn's pending sticker does not go out with the next turn in the same chat.
    if (threadId !== undefined) this.#outbox.delete(`chat:${threadId}`);
    if (this.#stickerSent.size > 20) this.#stickerSent.clear();
  }

  clearTurn(requestId: string): void {
    this.#stickerSent.delete(requestId);
  }

  discardRequest(requestId: string): void {
    this.#outbox.delete(`req:${requestId}`);
  }

  hasPendingChat(threadId: string): boolean {
    return Boolean(this.#outbox.get(`chat:${threadId}`)?.length);
  }

  flushChat(threadId: string): Promise<{ id: string; threadId: string } | null> {
    return this.flushStickers(`chat:${threadId}`, threadId);
  }

  /** A proactive message's sticker follows its words. A sticker from make_sticker takes precedence. */
  async finishProactive(requestId: string, markedHandles: readonly string[], allowSend: boolean): Promise<void> {
    const box = `req:${requestId}`;
    if (markedHandles.length && this.isOn() && !this.#outbox.get(box)?.length) {
      const named = markedHandles.map((handle) => this.store().find(handle)).find(Boolean);
      if (named) this.#outbox.set(box, [named.key]);
    }
    if (!this.#outbox.has(box)) return;
    const thread = await this.host.herThread();
    if (!allowSend || !thread) this.discardRequest(requestId);
    else await this.flushStickers(box, thread);
  }

  /** make_sticker, unless STICKERS is off. It sends the others with a mark in its reply (promptList). */
  tools(): ToolSet {
    if (!this.isOn()) return {};
    return {
      make_sticker: tool({
        description: MAKE_STICKER_DESCRIPTION,
        inputSchema: z.object({
          name: z.string().describe("Short, like heart or sleepy."),
          emoji: z.string().describe("One emoji for it."),
          when: z.string().describe("When to send it, in one line, for your later self."),
          palette: z.record(z.string(), z.string()),
          frames: z.array(z.array(z.string())),
          ms: z.union([z.number(), z.array(z.number())]).optional(),
          outline: z.boolean().optional(),
          send: z.boolean().optional()
        }),
        execute: async (input) => this.makeSticker(input)
      })
    };
  }

  /**
   * Every sticker of the packs that are on and how to send one, for the system prompt; "" when there are none or
   * STICKERS is off. Held for the cache window: one it draws joins the list in the next window (sticker-store.ts).
   */
  promptList(): string {
    const lines = this.isOn() ? this.store().menu(this.host.cacheWindow()) : [];
    return lines.length ? stickerRules(lines) : "";
  }

  /** Why no sticker can go out in this turn; null when one can. */
  private async stickerRefusal(): Promise<string | null> {
    const id = this.host.activeTurn()?.requestId;
    if (!id || this.host.isLetterTurn()) return "Not sent: no stickers here.";
    if (this.#stickerSent.has(id)) return "Not sent: one sticker per reply, and this reply already has one.";
    // WeCom shows a GIF as its first frame only, so stickers are off there unless turned on.
    const trigger = this.host.activeTurn()?.trigger;
    const thread = this.host.turnThread(id) ?? (trigger === "scheduled" || trigger === "submission" ? await this.host.herThread() : null);
    if (thread && userOf(thread) && !this.wecomStickersOn()) return "Not sent: stickers do not show in this chat. Say it in words.";
    return null;
  }

  /** Stickers on WeCom, where they arrive as still pictures: off unless WECOM_STICKERS is on. */
  private wecomStickersOn(): boolean {
    return this.host.cfg().WECOM_STICKERS?.trim().toLowerCase() === "on";
  }

  /** A sticker goes out after this turn's words: in her chat, or with a check-in. On the web page it shows by itself. */
  private queueSticker(key: string): void {
    const id = this.host.activeTurn()?.requestId;
    if (!id) return;
    this.#stickerSent.add(id);
    const thread = this.host.turnThread(id);
    const trigger = this.host.activeTurn()?.trigger;
    const box = thread ? `chat:${thread}` : trigger === "scheduled" || trigger === "submission" ? `req:${id}` : null;
    if (box) this.#outbox.set(box, [...(this.#outbox.get(box) ?? []), key]);
  }

  private async makeSticker(input: Drawing & { name: string; emoji: string; when: string; send?: boolean }): Promise<Record<string, unknown>> {
    const send = input.send !== false;
    const refused = this.host.isLetterTurn() ? "Not now." : send ? await this.stickerRefusal() : null;
    if (refused) return { error: refused };
    const drawn = drawSticker(input);
    if ("error" in drawn) return { error: drawn.error };
    const name = slug(String(input.name ?? "")) || `s${Date.now().toString(36)}`;
    const saved = this.store().saveOwn({ name, emoji: emojiOf(input.emoji), when: String(input.when ?? "").trim().slice(0, 160), ...drawn });
    if ("error" in saved) return saved;
    const note = this.listedLater(saved.handle);
    if (!send) return { saved: saved.handle, ...note };
    const row = this.store().find(saved.handle, false);
    if (row) this.queueSticker(row.key);
    return { saved: saved.handle, sent: saved.handle, ...note };
  }

  /** What to tell the model about a sticker it drew that its list does not show yet. */
  private listedLater(handle: string): { note?: string } {
    const lines = this.store().menu(this.host.cacheWindow());
    if (lines.some((line) => line === handle || line.startsWith(`${handle} `))) return {};
    return { note: `Your sticker list shows it from a later conversation; [sticker: ${handle}] sends it already.` };
  }

  /** The stickers waiting in one box, to her chat (a Telegram or WeCom thread). Returns the last one posted. */
  private async flushStickers(box: string, threadId: string | null): Promise<{ id: string; threadId: string } | null> {
    const keys = this.#outbox.get(box) ?? [];
    this.#outbox.delete(box);
    let last: { id: string; threadId: string } | null = null;
    for (const key of keys) if (threadId) last = (await this.stickerTo(threadId, key)) ?? last;
    return last;
  }

  /**
   * The sticker a mark in its reply named (sticker-marks.ts), to her chat now; null when it is not one it has, could
   * not go, or this reply already has its one (make_sticker's). It counts as the reply's one, so make_sticker after
   * it in the same reply sends nothing.
   */
  async markedSticker(threadId: string, handle: string): Promise<{ id: string; threadId: string } | null> {
    const turn = this.host.latestTurnForThread(threadId);
    const taken = Boolean(this.#outbox.get(`chat:${threadId}`)?.length) || Boolean(turn && this.#stickerSent.has(turn));
    const row = this.isOn() && !taken ? this.store().find(handle) : null;
    if (!row) return null;
    if (turn) this.#stickerSent.add(turn);
    return this.stickerTo(threadId, row.key);
  }

  /** One sticker to her chat; null when it could not go out (or stickers are off on WeCom). */
  private async stickerTo(threadId: string, key: string): Promise<{ id: string; threadId: string } | null> {
    const chatId = chatIdOf(threadId);
    const user = userOf(threadId);
    if (chatId) {
      const messageId = await this.deliverSticker(chatId, key);
      return messageId == null ? null : { id: `${chatId}:${messageId}`, threadId };
    }
    if (!user || !this.wecomStickersOn()) return null;
    const messageId = await this.deliverWecomSticker(user, key);
    return messageId == null ? null : { id: messageId, threadId };
  }

  /**
   * One sticker to WeCom, as a still picture (stillSticker): a GIF as a PNG of its fullest frame, a PNG or JPEG as
   * it is, a WebP or WebM (a Telegram sticker) first made a PNG by the relay, when it was installed with --media.
   * WeCom turns a see-through background black, so that is filled with WECOM_STICKER_BACKGROUND. Null when it could
   * not go out.
   */
  private async deliverWecomSticker(user: string, key: string): Promise<string | null> {
    const file = await this.stickerFile(key);
    if (!file) return null;
    const api = this.host.wecomApi();
    const background = this.wecomStickerBackground();
    try {
      let picture = await stillSticker(file, background);
      if (!picture && (file.type === "video/webm" || file.type === "image/webp")) {
        if (!(await api.abilities())?.png) {
          console.log("wecom: sticker not sent: the relay does not convert it", { type: file.type });
          return null;
        }
        const converted = { bytes: await api.convert("png", file.bytes), type: "image/png" };
        picture = (await stillSticker(converted, background)) ?? converted;
      }
      if (!picture) return null;
      const ext = ({ "image/gif": "gif", "image/png": "png", "image/jpeg": "jpg" } as Record<string, string>)[picture.type];
      if (!ext) return null;
      return await api.sendFile(user, "image", { bytes: picture.bytes, type: picture.type, name: `sticker.${ext}` });
    } catch (error) {
      console.error("wecom: sticker not sent", { error: wecomProblem(error) });
      return null;
    }
  }

  /** What a see-through sticker background becomes on WeCom: WeChat's light chat grey unless set; "none" leaves it. */
  private wecomStickerBackground(): Rgb | null {
    const text = this.host.cfg().WECOM_STICKER_BACKGROUND?.trim() || DEFAULT_WECOM_STICKER_BACKGROUND;
    return hexColour(text);
  }

  /**
   * One sticker to her chat: by the file id Telegram keeps it under, else uploaded (and that id kept). A file id
   * that stopped working is dropped and the file uploaded again; a file Telegram will not take as a sticker goes
   * as its web picture (a GIF as an animation, a WebP or any other still picture as a photo).
   */
  private async deliverSticker(chatId: string, key: string): Promise<number | null> {
    const store = this.store();
    const media = store.telegramMedia(key);
    if (!media || !this.host.cfg().TG_BOT_TOKEN?.trim()) return null;
    const config = this.host.telegramConfig();
    let used: { kind: MediaKind; fileId?: string; file?: StickerFile; emoji?: string } = media;
    let sent = await sendMedia(config, chatId, used);
    if ("error" in sent && media.fileId && !store.remoteOnly(key)) {
      store.saveTelegramFile(key, null, null);
      const fresh = store.telegramMedia(key);
      if (fresh) sent = await sendMedia(config, chatId, (used = fresh));
    }
    if ("error" in sent && used.file) {
      const web = store.webFile(key);
      const kind: MediaKind | null = web && "bytes" in web ? (web.type === "image/webp" ? "photo" : mediaKindOf(web.type)) : null;
      if (web && "bytes" in web && kind && (kind !== used.kind || web.type !== used.file.type)) sent = await sendMedia(config, chatId, (used = { kind, file: web }));
    }
    if ("error" in sent) {
      console.error("tg: sticker not sent", { error: sent.error });
      return null;
    }
    // Kept under the kind it went as, so the next time sends it the same way.
    if (sent.fileId && !used.fileId) store.saveTelegramFile(key, sent.fileId, used.kind);
    return sent.messageId;
  }

  /**
   * The stickers a reply sent, as the web page shows them: the one make_sticker sent (or send_sticker, before the
   * marks; kept from a pack turned off since), else the first a mark in its words named that can go now, as on
   * Telegram.
   */
  sentStickers(parts: readonly { type: string; text?: string; toolName?: string; input?: unknown; output?: unknown }[]): StickerDisplay[] | undefined {
    const sent = parts.flatMap((part) => {
      const name = part.toolName ?? (part.type.startsWith("tool-") ? part.type.slice(5) : "");
      const handle = (part.output as { sent?: unknown } | undefined)?.sent;
      return STICKER_TOOLS.has(name) && typeof handle === "string" ? [handle] : [];
    });
    const marked = parts.flatMap((part) => (part.type === "text" ? stickerMarks(part.text ?? "").stickers : []));
    const rows = sent.length
      ? sent.flatMap((handle) => this.store().find(handle, false) ?? [])
      : this.isOn() ? marked.flatMap((handle) => this.store().find(handle) ?? []) : [];
    const shown = (sent.length ? rows : rows.slice(0, 1)).map((row) => ({ url: `${residentPrefix(this.host.residentId)}/stickers/${row.key}`, video: row.web_type === "video/webm" }));
    return shown.length ? shown : undefined;
  }

  /** A sticker of this resident's (in a pack that is on), as a group shows it and its residents read it. */
  groupSticker(key: string): GroupSticker | null {
    const sticker = this.store().byKey(key);
    if (!sticker) return null;
    return { url: `${residentPrefix(this.host.residentId)}/stickers/${key}`, video: sticker.video, mark: stickerInputMark(sticker) };
  }

  summary(): string {
    const on = this.store().view().filter((pack) => pack.enabled);
    const count = on.reduce((sum, pack) => sum + pack.stickers.length, 0);
    return on.length ? `${on.length} 个包 ${count} 张` : "还没有包（它自己画的会放进「它自己画的」）";
  }

  webStickers(): { on: boolean; packs: PackView[]; left: number; skipped?: string[] } {
    return { on: this.isOn(), packs: this.store().view(), left: this.store().catalog().left };
  }

  /** A pack from a zip uploaded on the settings page (or fetched from a link). `name` names a pack without a pack.json. */
  async webImportStickerZip(bytes: Uint8Array, name: string): Promise<{ on: boolean; packs: PackView[]; left: number; skipped?: string[] } | { error: string }> {
    if (bytes.length > MAX_ZIP_BYTES) return { error: `压缩包最多 ${MAX_ZIP_BYTES / 1024 / 1024} MB` };
    let files: Map<string, Uint8Array>;
    try {
      files = await unzip(bytes);
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
    const read = readPack(files, name.trim() || "表情包");
    if ("error" in read) return read;
    const added = this.store().addPack(read.pack, "zip", read.stickers);
    if ("error" in added) return added;
    return { ...this.webStickers(), ...(read.skipped.length ? { skipped: read.skipped.slice(0, 10) } : {}) };
  }

  /** A Telegram sticker pack by its link (t.me/addstickers/…), or a zip by its https address. */
  async webImportStickerLink(link: string): Promise<{ on: boolean; packs: PackView[]; left: number; skipped?: string[] } | { error: string }> {
    if (isEmojiPackLink(link)) return { error: "这是 Telegram 的表情符号包（addemoji），不是贴纸包，机器人发不了；要 t.me/addstickers/… 的链接" };
    const setName = telegramSetName(link);
    if (setName) return this.importTelegramSet(setName);
    let url: URL;
    try {
      url = new URL(link.trim());
    } catch {
      return { error: "认不出这个链接：要 Telegram 贴纸包的 t.me/addstickers/…，或者压缩包的 https 网址" };
    }
    if (url.protocol !== "https:") return { error: "压缩包的网址要 https" };
    // Like web_fetch: no local or private addresses, checked again at every redirect.
    const dns = new Map<string, Promise<string[]>>();
    let current = url.href;
    let response: Response | null = null;
    for (let hop = 0; ; hop += 1) {
      const check = await validateUrlWithDns(current, dns);
      if (!check.valid) return { error: `这个网址不能读：${check.error}` };
      response = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(30_000) }).catch(() => null);
      const location = response && [301, 302, 303, 307, 308].includes(response.status) ? response.headers.get("location") : null;
      if (!location) break;
      await response?.body?.cancel();
      if (hop === 5) return { error: "跳转太多次了" };
      current = new URL(location, current).href;
    }
    if (!response?.ok || !response.body) return { error: `下载不了（${response?.status ?? "连不上"}）` };
    if (Number(response.headers.get("content-length") ?? 0) > MAX_ZIP_BYTES) return { error: `压缩包最多 ${MAX_ZIP_BYTES / 1024 / 1024} MB` };
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_ZIP_BYTES) {
        await reader.cancel();
        return { error: `压缩包最多 ${MAX_ZIP_BYTES / 1024 / 1024} MB` };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    const last = new URL(current).pathname.split("/").pop() ?? "";
    let stem = last;
    try {
      stem = decodeURIComponent(last);
    } catch {
      // A name with a stray % stays as it is.
    }
    stem = stem.replace(/\.zip$/i, "");
    return this.webImportStickerZip(bytes, stem);
  }

  private async importTelegramSet(name: string): Promise<{ on: boolean; packs: PackView[]; left: number; skipped?: string[] } | { error: string }> {
    if (!this.host.cfg().TG_BOT_TOKEN?.trim()) return { error: "要先在设置页「聊天渠道」接好 Telegram 机器人，才能导 Telegram 的贴纸包" };
    const set = await getStickerSet(this.host.telegramConfig(), name).catch((error) => ({ error: String(error) }));
    if ("error" in set) return { error: `Telegram 说找不到这个贴纸包：${set.error.slice(0, 200)}` };
    if (set.sticker_type === "custom_emoji") return { error: "这是表情符号包，不是贴纸包，机器人发不了" };
    const stickers: RemoteSticker[] = set.stickers.slice(0, MAX_STICKERS_PER_PACK).map((sticker, index) => ({
      name: String(index + 1),
      emoji: emojiOf(sticker.emoji),
      when: "",
      fileId: sticker.file_id,
      webRemote: (sticker.is_animated ? sticker.thumbnail?.file_id : sticker.file_id) ?? "",
      webType: sticker.is_video ? "video/webm" : "image/webp"
    }));
    if (!stickers.length) return { error: "这个贴纸包是空的" };
    const info = { id: slug(set.name, 24) || "telegram", name: set.title || set.name, description: "", author: "", license: "", homepage: `https://t.me/addstickers/${set.name}` };
    const added = this.store().addPack(info, "telegram", stickers);
    if ("error" in added) return added;
    const over = set.stickers.length - stickers.length;
    return { ...this.webStickers(), ...(over > 0 ? { skipped: [`一个包最多 ${MAX_STICKERS_PER_PACK} 张，后面 ${over} 张没导`] } : {}) };
  }

  webStickerPack(id: string, on: boolean): { on: boolean; packs: PackView[]; left: number } {
    this.store().setEnabled(id, on);
    return this.webStickers();
  }

  webRemoveStickerPack(id: string): { on: boolean; packs: PackView[]; left: number } {
    this.store().removePack(id);
    return this.webStickers();
  }

  webEditSticker(key: string, when: string, emoji: string | undefined): { on: boolean; packs: PackView[]; left: number } | { error: string } {
    const mark = emoji === undefined ? null : emojiOf(emoji);
    if (emoji?.trim() && !mark) return { error: "emoji 只能填一个表情符号" };
    if (!this.store().edit(key, when.trim().slice(0, 160), mark)) return { error: "这张已经不在了" };
    return this.webStickers();
  }

  webRemoveSticker(key: string): { on: boolean; packs: PackView[]; left: number } {
    this.store().removeSticker(key);
    return this.webStickers();
  }

  /**
   * A sticker's picture for the web page, by its key (public: the key is long and random). One from a Telegram
   * pack is fetched from Telegram the first time and kept.
   */
  async stickerFile(key: string): Promise<StickerFile | null> {
    const store = this.store();
    const file = store.webFile(key);
    if (!file) return null;
    if ("bytes" in file) return file;
    if (!this.host.cfg().TG_BOT_TOKEN?.trim() || !file.remote) return null;
    // Asked for by every page that shows it: fetched once at a time, and one that failed not again for 10 minutes.
    const failed = this.#stickerFailed.get(key);
    if (failed && Date.now() - failed < 10 * 60_000) return null;
    let pending = this.#stickerFetches.get(key);
    if (!pending) {
      pending = (async () => {
        const bytes = await downloadFile(this.host.telegramConfig(), file.remote, MAX_WEB_BYTES).catch(() => null);
        const type = bytes ? sniff(bytes) : null;
        if (!bytes || !type || type === "application/x-tgsticker") {
          if (this.#stickerFailed.size > 200) this.#stickerFailed.clear();
          this.#stickerFailed.set(key, Date.now());
          return null;
        }
        store.saveWeb(key, { bytes, type });
        return { bytes, type };
      })().finally(() => this.#stickerFetches.delete(key));
      this.#stickerFetches.set(key, pending);
    }
    return pending;
  }
}
