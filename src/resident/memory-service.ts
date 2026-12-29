// 长期记忆: what Aelios remembers, as the page's own list: memories, precious moments and the notebook. Aelios keeps all of
// it (/v1/memory, /v1/precious, /v1/notebook) and nothing is written down here; the page gets an id, the words and a day.
//
// A key that is bound to one space (IM_API_KEY, MEMORY_MCP_API_KEY) is quietly answered from that space when it names
// another. Only /v1/memory can be told to refuse instead and says which space it read, so nothing of the other two is
// read or written before a look there has come back from this resident's own space.
import { aelios, type AeliosConfig } from "../aelios";

export type MemoryKind = "memory" | "precious" | "notebook";
/** `text` is left out of the notebook's list: a page is read when it is opened. `name` is a page's. A memory's `seen` goes
 * back with a correction; `sourced`: it has sources, and this Aelios can keep them when only the wording is corrected. */
export type MemoryItem = { id: string; date: string; text?: string; name?: string; seen?: string; sourced?: boolean };
/** ready: false when this key cannot reach this resident's space: the page shows none of it. */
export type MemoryList = { ready: boolean; items: MemoryItem[]; next: string | null };
type Failed = { error: string; status?: number };
type Row = { id: string; type?: string; backed?: boolean; name?: string; content?: string; created_at?: string; updated_at?: string; source_message_ids?: string[] };
type Answer = { status: number; body: Record<string, unknown> };

const UNREACHED: Failed = { error: "无法连接 Aelios，请重试" };
const NOT_OURS: Failed = { error: "当前 API Key 无法使用此记忆空间" };
const NONE: MemoryList = { ready: false, items: [], next: null };
const LOOK_MS = 10_000;
/** Taking a memory out also takes out what was made from it. */
const DELETE_MS = 30_000;
const SPACE_KEPT_MS = 10 * 60_000;
const PER_PAGE = 30;
const SEARCH_MAX = 50;
const PRECIOUS_MAX = 200;
const WORLD = "world_fact";
/** Aelios' own kinds (its src/memory/canonicalTypes.ts), so that what it learned from the web does not fill the search. */
const TYPES = ["fact", "event", "preference", "relationship", "boundary", "habit", "decision", "note"];
const PATHS: Record<MemoryKind, string> = { memory: "/v1/memory", precious: "/v1/precious", notebook: "/v1/notebook" };

const isKind = (kind: unknown): kind is MemoryKind => kind === "memory" || kind === "precious" || kind === "notebook";
// "." and ".." would be taken out of the address, and the rest of it be another one.
const isId = (id: unknown): id is string => typeof id === "string" && id.length > 0 && id.length <= 200 && !/^\.{1,2}$/.test(id);
const rowsOf = (answer: Answer): Row[] => (Array.isArray(answer.body.data) ? (answer.body.data as Row[]) : []).filter((row) => isId(row?.id));
const failed = (status: number, what: string): Failed => (status === 401 ? { error: "API Key 不正确" } : { error: `${what}（${status}），请重试` });
const kept = (row: Row): MemoryItem => ({ id: row.id, text: row.content ?? "", date: row.created_at ?? "" });
const pageOf = (row: Row): MemoryItem => ({ id: row.id, name: row.name ?? "", date: row.updated_at ?? "" });

export class MemoryService {
  /** The connection last seen to read its own space. `proofread`: its Aelios can keep a memory's sources (supports_proofread). */
  #space: { of: string; until: number; proofread: boolean } | null = null;

  constructor(private readonly config: () => AeliosConfig | null) {}

  private remembered(row: Row): MemoryItem {
    return { ...kept(row), seen: row.updated_at ?? "", sourced: Boolean(this.#space?.proofread && row.source_message_ids?.length) };
  }

  private async ask(config: AeliosConfig, path: string, init: { method?: string; body?: object; ms?: number } = {}): Promise<Answer | null> {
    try {
      const response = await aelios(config, path, {
        method: init.method ?? "GET",
        headers: { "X-Aelios-Require-Namespace": "1" },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(init.ms ?? LOOK_MS)
      });
      const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      return { status: response.status, body: body && typeof body === "object" ? body : {} };
    } catch {
      return null;
    }
  }

  private path(config: AeliosConfig, kind: MemoryKind, id = "", query: Record<string, string> = {}): string {
    return `${PATHS[kind]}${id && `/${encodeURIComponent(id)}`}?${new URLSearchParams({ namespace: config.namespace, ...query })}`;
  }

  /** What went wrong with reading, or null. "none": this key does not read here. */
  private wrong(answer: Answer | null): Failed | "none" | null {
    if (!answer) return UNREACHED;
    if (answer.status === 403 || answer.status === 409) return "none";
    if (answer.status === 401) return failed(401, "");
    return answer.status === 200 ? null : UNREACHED;
  }

  private async memories(config: AeliosConfig, query: Record<string, string>): Promise<MemoryList | Failed> {
    const answer = await this.ask(config, this.path(config, "memory", "", { status: "active", exclude_type: WORLD, ...query }));
    const wrong = this.wrong(answer);
    if (wrong || answer!.body.namespace !== config.namespace) {
      this.#space = null;
      return wrong && wrong !== "none" ? wrong : NONE;
    }
    this.#space = { of: JSON.stringify([config.url, config.key, config.namespace]), until: Date.now() + SPACE_KEPT_MS, proofread: answer!.body.supports_proofread === true };
    const paging = answer!.body.paging as { cursor?: string | null; has_more?: boolean } | undefined;
    return {
      ready: true,
      // An Aelios from before exclude_type gives what it learned from the web too.
      items: rowsOf(answer!).filter((row) => row.type !== WORLD).map((row) => this.remembered(row)),
      next: (paging?.has_more && paging.cursor) || null
    };
  }

  /** Whether this key reads and writes this resident's own space. */
  private async space(config: AeliosConfig): Promise<"ours" | "none" | Failed> {
    const known = this.#space;
    if (known && known.of === JSON.stringify([config.url, config.key, config.namespace]) && Date.now() < known.until) return "ours";
    const seen = await this.memories(config, { limit: "1" });
    return "error" in seen ? seen : seen.ready ? "ours" : "none";
  }

  async list(cursor: string): Promise<MemoryList | Failed> {
    const config = this.config();
    return config ? this.memories(config, { limit: String(PER_PAGE), ...(cursor ? { cursor } : {}) }) : NONE;
  }

  async search(query: string): Promise<MemoryList | Failed> {
    const config = this.config();
    if (!config) return NONE;
    const space = await this.space(config);
    if (space !== "ours") return space === "none" ? NONE : space;
    const answer = await this.ask(config, "/v1/memory/search", { method: "POST", body: { query, namespace: config.namespace, top_k: SEARCH_MAX, types: TYPES } });
    const wrong = this.wrong(answer);
    if (wrong) return wrong === "none" ? NONE : wrong;
    // backed false: left in the vector index with no memory behind it, so it cannot be opened, corrected or taken out.
    const found = rowsOf(answer!).filter((row) => row.type !== WORLD && row.backed !== false);
    return { ready: true, items: found.map((row) => this.remembered(row)), next: null };
  }

  async all(kind: "precious" | "notebook"): Promise<MemoryList | Failed> {
    const config = this.config();
    if (!config) return NONE;
    const space = await this.space(config);
    if (space !== "ours") return space === "none" ? NONE : space;
    const answer = await this.ask(config, this.path(config, kind, "", kind === "precious" ? { limit: String(PRECIOUS_MAX) } : {}));
    const wrong = this.wrong(answer);
    if (wrong) return wrong === "none" ? NONE : wrong;
    return { ready: true, items: rowsOf(answer!).map(kind === "precious" ? kept : pageOf), next: null };
  }

  /** For opening, changing or taking out one of them: the connection, once it is known to be this resident's space. */
  private async own(): Promise<{ config: AeliosConfig } | Failed> {
    const config = this.config();
    if (!config) return { error: "未连接 Aelios" };
    const space = await this.space(config);
    return space === "ours" ? { config } : space === "none" ? NOT_OURS : space;
  }

  /** A page of the notebook, whole. */
  async page(id: unknown): Promise<MemoryItem | Failed> {
    const own = await this.own();
    return "error" in own ? own : this.read(own.config, id);
  }

  private async read(config: AeliosConfig, id: unknown): Promise<MemoryItem | Failed> {
    const answer = isId(id) ? await this.ask(config, this.path(config, "notebook", id)) : { status: 404, body: {} };
    if (!answer) return UNREACHED;
    const row = answer.body.data as Row | undefined;
    if (answer.status === 404) return { error: "此页不存在", status: 404 };
    return answer.status === 200 && row?.id ? { ...pageOf(row), text: row.content ?? "" } : failed(answer.status, "打开失败");
  }

  /** `seen`: when it was last changed, as it was opened: one changed since is not written over. `proofread`: only the wording
   * of a memory is corrected, so it keeps its sources; otherwise Aelios lets go of them. */
  async save(input: { kind?: unknown; id?: unknown; text?: unknown; seen?: unknown; proofread?: unknown }): Promise<MemoryItem | Failed> {
    const { kind, id } = input;
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (!isId(id) || (kind !== "memory" && kind !== "notebook")) return { error: "此内容不支持修改" };
    if (!text) return { error: "内容不能为空" };
    const own = await this.own();
    if ("error" in own) return own;
    if (kind === "notebook") {
      const now = await this.read(own.config, id);
      if ("error" in now) return now;
      // The same words there already: an earlier save whose answer was lost.
      if (now.text === text) return now;
      if (now.date !== input.seen) return { error: "此页在编辑期间已更新", status: 409 };
    }
    // The words alone: Aelios leaves what is not named as it is (a memory's kind, weight and tags), the same as its admin
    // page sending them back unchanged.
    const more = kind === "memory" ? { ...(typeof input.seen === "string" && input.seen ? { expected_updated_at: input.seen } : {}), ...(input.proofread === true ? { proofread: true } : {}) } : {};
    const answer = await this.ask(own.config, this.path(own.config, kind, id), { method: "PATCH", body: { namespace: own.config.namespace, content: text, ...more } });
    if (!answer) return UNREACHED;
    const row = answer.body.data as Row | undefined;
    if (answer.status === 200 && row?.id) return kind === "memory" ? this.remembered(row) : { ...pageOf(row), text: row.content ?? text };
    if (answer.status === 404) return { error: kind === "memory" ? "此记忆不存在" : "此页不存在", status: 404 };
    const type = (answer.body.error as { type?: string } | undefined)?.type;
    if (type === "memory_changed") {
      // The same words there already: an earlier save whose answer was lost.
      const now = (await this.ask(own.config, this.path(own.config, kind, id)))?.body.data as Row | undefined;
      return now?.content === text ? this.remembered(now) : { error: "此记忆已在别处更新，请复制修改内容后重新打开", status: 409 };
    }
    return type === "scoped_decision_immutable" ? { error: "此记忆不支持修改" } : failed(answer.status, "保存失败");
  }

  /** `gone`: every id that went, with what Aelios had made from a memory. */
  async delete(kind: unknown, id: unknown): Promise<{ gone: string[] } | Failed> {
    if (!isKind(kind) || !isId(id)) return { error: "此内容不存在" };
    const own = await this.own();
    if ("error" in own) return own;
    const answer = await this.ask(own.config, this.path(own.config, kind, id), { method: "DELETE", ms: DELETE_MS });
    if (!answer) return UNREACHED;
    // Gone already is what was asked for.
    if (answer.status !== 200 && answer.status !== 404) return failed(answer.status, "删除失败");
    const others = (answer.body.data as { withdrawn_memories?: unknown } | undefined)?.withdrawn_memories;
    return { gone: [id, ...(Array.isArray(others) ? others.filter(isId) : [])] };
  }
}
