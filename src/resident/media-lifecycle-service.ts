import type { ModelMessage, UIMessage } from "ai";
import { aeliosConfig } from "../aelios";
import type { CacheControl } from "../cache-window";
import { handPicture, type FileHost, type MadeFiles } from "../made-files";
import type { MediaStore } from "../media-store";
import { pictureKey, swapSummarizedPictures } from "../picture-summary";
import { refusalOf, refusedNotice, withoutRefused } from "../refused-pictures";
import { chatIdOf, sendDocument, sendMedia } from "../telegram";
import { userOf, WecomError } from "../wecom";
import type { Compressor } from "../web/compress";
import { learnFromSearch, type Searched } from "../web/learn";
import type { ChannelsService } from "./channels-service";
import { textOf } from "./web-history-service";

/** The keys of the pictures the last turn swapped for its summaries, until the next request has been marked for them. */
const SWAPPED_PICTURES = "pic_swapped";
/** Tool calls of the last reply that showed the model a kept picture, whose results the next request rewrites. */
const OPENED_PICTURES = "pic_opened";

export function userMessageBefore(messages: readonly UIMessage[], id: string): { id: string; text: string } | null {
  const index = messages.findIndex((message) => message.id === id);
  for (let i = (index < 0 ? messages.length : index) - 1; i >= 0; i -= 1) {
    if (messages[i].role === "user") return { id: messages[i].id, text: textOf(messages[i]).trim() };
  }
  return null;
}

type MediaLifecycleHost = {
  cfg(): Env;
  timeZone(): string;
  storage: Pick<DurableObjectStorage, "get" | "put" | "delete">;
  messages(): UIMessage[];
  requestId(): string | null;
  trigger(): string | undefined;
  turnThread(id: string): string | undefined;
  herThread(): Promise<string | null>;
  telegramConfig(): ReturnType<ChannelsService["telegramConfig"]>;
  wecomApi(): ReturnType<ChannelsService["wecomApi"]>;
  media(): MediaStore;
  madeFiles(): MadeFiles;
  compressor(): Compressor | null;
  updateMessage(message: UIMessage): Promise<unknown>;
  toHer(text: string): Promise<boolean>;
  waitUntil(work: Promise<unknown>): void;
};

/** Files sent by a reply, picture cleanup, and facts learned after a turn. */
export class MediaLifecycleService {
  constructor(private readonly host: MediaLifecycleHost) {}

  fileHost(): FileHost {
    return {
      turn: () => (this.host.requestId()),
      made: (turn) => this.host.madeFiles().madeIn(turn),
      pictureSeen: (turn, mark) => this.host.madeFiles().pictureSeen(turn, mark),
      keep: (turn, name, type, bytes) => {
        const kept = this.host.media().put("file", type, bytes);
        if (!("error" in kept)) this.host.madeFiles().add(turn, kept.key, name, bytes.length);
        return kept;
      },
      send: async (turn, file) => {
        const trigger = this.host.trigger();
        const thread = this.host.turnThread(turn) ?? (trigger === "scheduled" || trigger === "submission" ? await this.host.herThread() : null);
        const chat = thread ? chatIdOf(thread) : null;
        const user = thread ? userOf(thread) : null;
        if (chat) await this.toTelegram(chat, file);
        else if (user) {
          // WeCom shows a JPEG or PNG as a picture; anything else, or one it turns down, goes as a file. Only a
          // refusal from WeCom itself is sure to have sent nothing: a lost answer may have, and is not sent again.
          const api = this.host.wecomApi();
          if (/^image\/(png|jpeg)$/.test(file.type)) {
            await api.sendFile(user, "image", file).catch((error) => {
              if (!(error instanceof WecomError)) throw error;
              return api.sendFile(user, "file", file);
            });
          } else await api.sendFile(user, "file", file);
        }
        return chat ? "Telegram" : user ? "WeCom" : null;
      }
    };
  }

  /**
   * A PNG, JPEG or WebP picture as a photo and a GIF as an animation; a photo Telegram turns down, and anything else,
   * as a file. sendMedia returns Telegram's refusal (nothing was sent) and throws when the answer was lost (it may have
   * been), which is not sent again; sendDocument throws for either.
   */
  private async toTelegram(chat: string, file: { name: string; type: string; bytes: Uint8Array }): Promise<void> {
    const kind = /^image\/(png|jpeg|webp)$/.test(file.type) ? "photo" : file.type === "image/gif" ? "animation" : null;
    if (kind && !("error" in (await sendMedia(this.host.telegramConfig(), chat, { kind, file })))) return;
    await sendDocument(this.host.telegramConfig(), chat, file);
  }

  /**
   * A picture the model made in this turn (an agy box's image, a ChatGPT image_generation result): kept under the
   * reply on the web page and sent to the chat the turn answers, in the background. Nothing for a turn that has no
   * reply to show it under, past the limit, bytes that are no picture, or one handed over already; only the reason is
   * logged. One that could not reach her chat says so on the web page (`notice`), where it shows.
   */
  handPicture(file: { name?: string; bytes: Uint8Array }, notice: (text: string) => void): void {
    const handed = handPicture(this.fileHost(), file);
    if ("error" in handed) return void console.log("picture not handed over", { error: handed.error, size: file.bytes.length });
    this.host.waitUntil(handed.sent.catch((error) => {
      const reason = String(error instanceof Error ? error.message : error).slice(0, 160);
      console.error("picture not sent to the chat", { error: reason });
      notice(`画的图 ${handed.picture.name} 没能发到聊天里（${reason}），在网页上这条回复下面能看到`);
    }));
  }

  async clearPictureCacheHints(): Promise<void> {
    await this.host.storage.delete([SWAPPED_PICTURES, OPENED_PICTURES]);
  }

  #takingOut: Promise<void> = Promise.resolve();

  noteRefusal(error: unknown): void {
    const reason = refusalOf(error);
    if (!reason) return;
    // One at a time: the same failure can come by both ways, and she should be told once.
    this.#takingOut = this.#takingOut.then(() => this.takeOutRefusedPictures(reason));
    this.host.waitUntil(this.#takingOut);
  }

  private async takeOutRefusedPictures(reason: string): Promise<void> {
    try {
      const changed = withoutRefused(this.host.messages(), reason);
      if (!changed.length) return;
      for (const message of changed) await this.host.updateMessage(message);
      console.log("pictures refused by the provider, taken out", { reason, messages: changed.length });
      await this.host.toHer(refusedNotice(reason));
    } catch (error) {
      console.error("could not take out refused pictures", { error: String(error) });
    }
  }

  /**
   * Her pictures of the turn this reply answers (her messages since its last reply), swapped once for the summaries
   * the reply ends with (picture-summary.ts). A picture without a well-formed summary stays as it was. Only the kind
   * of failure and the time are logged, never what a picture or a summary holds.
   */
  async swapPictures(reply: UIMessage): Promise<void> {
    const messages = this.host.messages();
    const found = messages.findIndex((message) => message.id === reply.id);
    const theirs: UIMessage[] = [];
    for (let i = (found < 0 ? messages.length : found) - 1; i >= 0 && messages[i].role === "user"; i -= 1) theirs.unshift(messages[i]);
    if (!theirs.some((message) => message.parts.some((part) => part.type === "file" && part.mediaType?.startsWith("image/")))) return;
    const started = Date.now();
    try {
      const swap = swapSummarizedPictures(theirs, textOf(reply), this.host.media());
      for (const message of swap.changed) await this.host.updateMessage(message);
      const keys = swap.changed.flatMap((message) => message.parts.flatMap((part) => pictureKey(part) ?? []));
      if (keys.length) await this.host.storage.put(SWAPPED_PICTURES, keys);
      if (swap.missing || swap.unstored) {
        console.log("pic-summary: pictures kept as they were", {
          pictures: swap.pictures, swapped: swap.swapped, missing: swap.missing, unstored: swap.unstored, ms: Date.now() - started
        });
      }
    } catch (error) {
      console.error("pic-summary: swap failed", { kind: error instanceof Error ? error.name : typeof error, ms: Date.now() - started });
    }
  }

  /** The pictures this reply opened with read_attached_picture and was shown (picture-summary.ts). */
  async noteOpenedPictures(reply: UIMessage): Promise<void> {
    const ids = reply.parts.flatMap((part) => {
      const call = part as { type: string; toolCallId?: string; state?: string; output?: { shown?: boolean } };
      return call.type === "tool-read_attached_picture" && call.state === "output-available" && call.output?.shown && call.toolCallId ? [call.toolCallId] : [];
    });
    if (ids.length) await this.host.storage.put(OPENED_PICTURES, ids);
  }

  /**
   * The request right after pictures were swapped for their summaries, or after an opened picture's result became its
   * placeholder: its messages changed from that one on, so the message before it is marked for the cache, which still
   * holds the conversation up to there.
   */
  async markBeforeSwapped(messages: ModelMessage[], cache: CacheControl | null): Promise<ModelMessage[]> {
    const keys = (await this.host.storage.get<string[]>(SWAPPED_PICTURES)) ?? [];
    const opened = (await this.host.storage.get<string[]>(OPENED_PICTURES)) ?? [];
    if (!keys.length && !opened.length) return messages;
    await this.host.storage.delete([SWAPPED_PICTURES, OPENED_PICTURES]);
    if (!cache) return messages;
    const marks = keys.map((key) => `[attached picture key=${key}]`);
    const changed = messages.findIndex((message) => Array.isArray(message.content) && (message.role === "user"
      ? message.content.some((part) => part.type === "text" && marks.some((mark) => part.text.startsWith(mark)))
      : message.role === "tool" && message.content.some((part) => part.type === "tool-result" && opened.includes(part.toolCallId))));
    if (changed < 1) return messages;
    return messages.map((message, i) => i === changed - 1
      ? ({ ...message, providerOptions: { ...message.providerOptions, anthropic: { ...message.providerOptions?.anthropic, cacheControl: cache } } } as ModelMessage)
      : message);
  }

  /** What lasts from her turn's web searches goes into Aelios as world knowledge (web/learn.ts), after the reply. */
  learn(asked: string, searches: Searched[], reply: string): void {
    const memory = aeliosConfig(this.host.cfg());
    const compressor = this.host.cfg().WEB_LEARN?.trim().toLowerCase() === "off" || !memory ? null : this.host.compressor();
    const model = compressor?.model;
    if (!memory || !model) return;
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: this.host.timeZone(), year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    this.host.waitUntil(
      learnFromSearch({ model, memory, asked, searches, reply, day, onStep: compressor?.onStep })
        .then(({ saved, skipped }) => console.log("learn: facts saved from web search", { saved, skipped }))
        .catch((error) => console.error("learn: failed", { error: String(error) }))
    );
  }
}
