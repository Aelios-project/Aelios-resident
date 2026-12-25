import type { UIMessage } from "ai";
import {
  GROUPS_MAX, GROUP_PICTURES_MAX, GROUP_TEXT_MAX, GroupStore, HER,
  afterTurn, cleanReply, groupConfigFrom, groupHeard, membersOf, named, speakersFor,
  type Group, type GroupLine, type GroupSticker, type Member
} from "../group";
import type { MediaFile, MediaStore } from "../media-store";
import { base64 } from "../pictures";
import { stamp } from "../prompts";
import { DEFAULT_RESIDENT } from "../residents";
import { withoutStickerMarks } from "../sticker-marks";
import type { Sql } from "../sticker-store";
import { sniff } from "../stickers";
import type { StickerDisplay } from "./stickers-service";
import type { WebIdentity } from "./types";

// The next message restarts a round that has been still for longer than a member can speak.
const GROUP_WAIT_MS = 5 * 60_000;
const GROUP_STALE_MS = GROUP_WAIT_MS + 60_000;

type GroupsView = { groups: ReturnType<GroupStore["views"]> };
type GroupInput = { text?: unknown; pictures?: unknown; sticker?: unknown };
type GroupHearing = { group: string; text: string; pictures?: { type: string; bytes: Uint8Array }[] };
type GroupReply = { text: string; stickers: GroupSticker[] } | { error: string };
type GroupPeer = {
  webIdentity(): Promise<WebIdentity>;
  groupSticker(key: string): Promise<GroupSticker | null>;
  groupHear(heard: GroupHearing): Promise<GroupReply>;
};
type GroupHost = {
  sql: Sql;
  residentId: string;
  avatarMaxBytes: number;
  timeZone(): string;
  media(): Pick<MediaStore, "put" | "get" | "remove">;
  residentIds(): string[];
  webIdentity(): WebIdentity;
  webPicturePart(picture: { data?: unknown }): Promise<UIMessage["parts"][number] | { error: string }>;
  groupSticker(key: string): GroupSticker | null;
  sentStickers(parts: UIMessage["parts"]): StickerDisplay[] | undefined;
  prepareIncoming(message: UIMessage): Promise<UIMessage>;
  saveMessages(messages: () => Promise<UIMessage[]>): Promise<{ status: string }>;
  messages(): readonly UIMessage[];
  textOf(message: UIMessage): string;
  scheduleTurn(id: string): Promise<unknown>;
  residentStub(id: string): Promise<GroupPeer>;
};

/** Group state lives on the first resident. Each member answers with its own Think session. */
export class GroupService {
  #groupStore?: GroupStore;

  constructor(private readonly host: GroupHost) {}

  isIcon(key: string): boolean { return this.groupStore().isIcon(key); }

  private groupStore(): GroupStore {
    return this.#groupStore ??= new GroupStore(this.host.sql);
  }

  /** Every resident's id, in the sidebar's order. */
  private everyResident(): string[] {
    return [DEFAULT_RESIDENT, ...this.host.residentIds()];
  }

  /** Every resident with the name the groups call it by. */
  private async groupPeople(): Promise<Member[]> {
    return Promise.all(
      this.everyResident().map(async (id) => ({ id, name: id === this.host.residentId ? this.host.webIdentity().name : (await (await this.host.residentStub(id)).webIdentity()).name }))
    );
  }

  webGroups(): GroupsView {
    return { groups: this.groupStore().views(this.everyResident()) };
  }

  async webGroupCreate(body: Record<string, unknown>): Promise<{ group: Group } | { error: string }> {
    if (this.groupStore().list().length >= GROUPS_MAX) return { error: `最多 ${GROUPS_MAX} 个群聊` };
    const checked = groupConfigFrom(body, this.everyResident());
    if ("error" in checked) return checked;
    return { group: this.groupStore().create(named(checked.config, await this.groupPeople())) };
  }

  webGroup(id: string, after: number | null, before: number | null): Record<string, unknown> {
    return this.groupStore().view(id, this.everyResident(), after, before);
  }

  /**
   * A message of hers in a group (words, pictures, a sticker from the packs of resident `sticker.from`): kept, and
   * those who answer it lined up (groupTurn). Whoever was still to answer her last message does not; one answering
   * now finishes first.
   */
  async webGroupSay(id: string, input: GroupInput): Promise<{ line: GroupLine } | { error: string }> {
    const said = String(input.text ?? "").trim();
    if (said.length > GROUP_TEXT_MAX) return { error: `一条最多 ${GROUP_TEXT_MAX} 字` };
    const shown = Array.isArray(input.pictures) ? input.pictures.slice(0, GROUP_PICTURES_MAX) : [];
    const pictures: { type: string; bytes: Uint8Array }[] = [];
    for (const picture of shown) {
      const part = await this.host.webPicturePart(picture as { data?: unknown });
      if ("error" in part) return part;
      const { mediaType, url } = part as { mediaType: string; url: string };
      pictures.push({ type: mediaType, bytes: Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0)) });
    }
    let sticker: GroupSticker | null = null;
    const asked = input.sticker as { from?: unknown; key?: unknown } | undefined;
    if (asked) {
      const from = String(asked.from ?? "");
      if (!this.everyResident().includes(from)) return { error: "此表情所在的表情包未启用" };
      const key = String(asked.key ?? "");
      sticker = from === this.host.residentId ? this.host.groupSticker(key) : await (await this.host.residentStub(from)).groupSticker(key);
      if (!sticker) return { error: "此表情所在的表情包未启用" };
    }
    if (!said && !pictures.length && !sticker) return { error: "请输入消息" };
    const everyone = await this.groupPeople();
    const store = this.groupStore();
    const group = store.get(id);
    if (!group) return { error: "群聊不存在" };
    const keys: string[] = [];
    for (const picture of pictures) {
      const kept = this.host.media().put("picture", picture.type, picture.bytes);
      if ("error" in kept) return kept;
      keys.push(kept.key);
    }
    const line = store.add(id, HER, said, "say", { pictures: keys, stickers: sticker ? [sticker] : [] });
    const members = everyone.filter((person) => group.members.includes(person.id));
    const queue = speakersFor(said, members, group, store.lastSaid(id), { everyone });
    const round = { ...group.round, root: line.seq, order: queue, n: 1, queue, spoke: false };
    const idle = !round.running || Date.now() - round.since > GROUP_STALE_MS;
    if (!idle || !queue.length) {
      store.setRound(id, round);
      return { line };
    }
    store.setRound(id, { ...round, speaking: "", since: Date.now(), epoch: round.epoch + 1, running: true });
    await this.host.scheduleTurn(id);
    return { line };
  }

  /** One of the pictures of line `seq` in a group, for the web page. */
  groupPicture(id: string, seq: number, n: number): MediaFile | null {
    const key = this.groupStore().pictures(id, seq)[n];
    return key ? this.host.media().get(key) : null;
  }

  webGroupStop(id: string): { ok: true } | { error: string } {
    return this.groupStore().stop(id);
  }

  async webGroupConfig(id: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.groupStore().get(id)) return { error: "群聊不存在" };
    const checked = groupConfigFrom(body, this.everyResident());
    if ("error" in checked) return checked;
    this.groupStore().update(id, named(checked.config, await this.groupPeople()));
    return this.webGroup(id, null, null);
  }

  /** A group's icon from the web page: a square picture, made small there first, like the avatar. */
  webGroupIcon(id: string, bytes: Uint8Array): GroupsView | { error: string } {
    if (!this.groupStore().get(id)) return { error: "群聊不存在" };
    const type = sniff(bytes);
    if (type !== "image/png" && type !== "image/jpeg" && type !== "image/webp") return { error: "图标仅支持 PNG、JPEG 或 WebP" };
    if (bytes.length > this.host.avatarMaxBytes) return { error: `图标最多 ${this.host.avatarMaxBytes / 1024} KB` };
    const saved = this.host.media().put("avatar", type, bytes);
    if ("error" in saved) return saved;
    const before = this.groupStore().setIcon(id, saved.key);
    if (before) this.host.media().remove(before);
    return this.webGroups();
  }

  webGroupIconRemove(id: string): GroupsView {
    const before = this.groupStore().setIcon(id, "");
    if (before) this.host.media().remove(before);
    return this.webGroups();
  }

  /** A group goes, with what was said in it, its pictures and icon; what its members heard stays in their own conversations. */
  webGroupRemove(id: string): GroupsView {
    for (const key of this.groupStore().remove(id)) this.host.media().remove(key);
    return this.webGroups();
  }

  /**
   * One answer in a group, then the next one is scheduled: the first in line is handed what it has not heard there,
   * answers in its own conversation (groupHear), and its answer goes into the group. One with nothing new to hear (in
   * a later round, the others passed) is not asked.
   */
  async groupTurn({ id }: { id: string }): Promise<void> {
    const store = this.groupStore();
    const start = store.get(id)?.round;
    if (!start) return;
    const speaker = start.queue[0];
    if (!speaker) return store.setRound(id, { ...start, speaking: "", running: false });
    store.setRound(id, { ...start, queue: start.queue.slice(1), speaking: speaker, since: Date.now(), running: true });
    const everyone = await this.groupPeople();
    const names = Object.fromEntries(everyone.map((person) => [person.id, person.name]));
    const group = store.get(id);
    const members = group ? membersOf(group, this.everyResident()) : [];
    const unheard = group && members.includes(speaker) ? store.unheard(id, speaker, group.seen[speaker] ?? 0) : null;
    let reply: { text: string; stickers?: GroupSticker[] } | { error: string } = { text: "" };
    if (group && unheard?.lines.length) {
      const others = members.filter((member) => member !== speaker).map((member) => names[member]);
      const text = groupHeard(unheard.lines, unheard.cut, { group: group.name, me: names[speaker], others, names, round: start.n, rounds: group.rounds });
      const heard = { group: group.name, text, pictures: this.groupPictures(id, unheard.lines) };
      store.setSeen(id, speaker, unheard.last);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const hearing = speaker === this.host.residentId ? this.groupHear(heard) : (await this.host.residentStub(speaker)).groupHear(heard);
        const late = new Promise<{ error: string }>((resolve) => {
          timer = setTimeout(() => resolve({ error: `超过 ${GROUP_WAIT_MS / 60_000} 分钟未回复，之后的回复会显示在它的私聊中` }), GROUP_WAIT_MS);
        });
        reply = await Promise.race([hearing, late]);
      } catch (error) {
        reply = { error: String(error instanceof Error ? error.message : error).slice(0, 200) };
      } finally {
        clearTimeout(timer);
      }
    }
    const now = store.get(id);
    if (!now) return;
    const said = "text" in reply && Boolean(reply.text || reply.stickers?.length);
    if ("error" in reply) store.add(id, speaker, `${names[speaker] ?? speaker} 回复失败：${reply.error}`, "note");
    else if (said) store.add(id, speaker, reply.text, "say", { stickers: reply.stickers });
    // A round started again meanwhile (this one had stopped moving) is the new turn's to move on.
    if (now.round.epoch !== start.epoch) return;
    const round = afterTurn(now.round, { root: start.root, said }, now.rounds);
    store.setRound(id, round);
    if (round.running) await this.host.scheduleTurn(id);
  }

  /** The pictures in lines a member is handed, the latest few, from the media store. */
  private groupPictures(id: string, lines: readonly GroupLine[]): { type: string; bytes: Uint8Array }[] {
    const keys = lines.flatMap((line) => (line.pictures ? this.groupStore().pictures(id, line.seq) : []));
    return keys.slice(-GROUP_PICTURES_MAX).flatMap((key) => {
      const file = this.host.media().get(key);
      return file ? [{ type: file.type, bytes: file.bytes }] : [];
    });
  }

  /**
   * This resident's turn in a group, asked by the default resident: what was said there (and its pictures) goes into
   * its own conversation as a message of hers, it answers as in any turn (its tools and Aelios memory included;
   * nothing goes to Telegram), and its answer and stickers go back to the group: "" when it passes.
   */
  async groupHear(heard: GroupHearing): Promise<GroupReply> {
    const at = Date.now();
    const id = `group_${crypto.randomUUID()}`;
    const parts = [
      { type: "text", text: `[${stamp(new Date(at), this.host.timeZone())}] ${heard.text}` },
      ...(heard.pictures ?? []).map((picture) => ({ type: "file", mediaType: picture.type, url: `data:${picture.type};base64,${base64(picture.bytes)}` }))
    ];
    const { status } = await this.host.saveMessages(async () => [await this.host.prepareIncoming({ id, role: "user", parts, metadata: { at, group: heard.group } } as UIMessage)]);
    if (status !== "completed") return { error: `回复未完成（${status}）` };
    const messages = this.host.messages();
    const asked = messages.findIndex((message) => message.id === id);
    const answer = asked < 0 ? undefined : messages.slice(asked + 1).find((message) => message.role === "assistant");
    if (!answer) return { text: "", stickers: [] };
    const stickers = (this.host.sentStickers(answer.parts) ?? []).map((shown) => this.host.groupSticker(shown.url.split("/").pop() ?? "") ?? { ...shown, mark: "[sticker]" });
    return { text: cleanReply(withoutStickerMarks(this.host.textOf(answer)), this.host.webIdentity().name), stickers };
  }
}
