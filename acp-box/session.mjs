// One helper session for one conversation of the resident: an ACP process (started by a plug) and its session, kept
// alive while the box runs. Each turn sends only what is new. The cloud keeps the whole conversation, so nothing of it
// is stored here: a session that is gone (the box restarted, it errored, it sat idle, or the resident compacted or
// edited its conversation) is dropped, with its throwaway home, and the next turn starts a new one seeded from the
// resident's current messages (prompt.mjs).
//
// The resident's tools reach the helper through an MCP server the box serves (tools.mjs). A call parks there, the
// reply streams back with the call and ends, the resident runs the tool itself, and its next request carries the
// result, which answers the parked call; the same helper then goes on, and its next reply streams to that request.
// Pictures the helper made during a reply go back as `image` lines just before the reply ends (pictures.mjs).

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { AcpConnection, AcpError, PROTOCOL_VERSION } from "./acp.mjs";
import { gatherPictures, newCollection, notePictures } from "./pictures.mjs";
import { noteSearch } from "./searches.mjs";
import { callResult, searchOf, toolsFor } from "./tools.mjs";

// How long a reply that reached a tool call waits for more calls (and for the text before them to arrive).
const GRACE_MS = 300;
// How long a turn that stopped at the resident's calls waits for their results before the session is dropped.
export const WAIT_MS = Number(process.env.BOX_WAIT_MS || 9 * 60_000);
export const TURN_MS = Number(process.env.BOX_TURN_MS || 30 * 60_000);
export const DEFAULT_STALL_MS = 180_000;
// A session nobody talked to for this long is dropped (its process and files go).
export const IDLE_MS = Number(process.env.BOX_IDLE_MS || 60 * 60_000);
// A helper that has not asked for the resident's tools this long after it started will not (Kiro waits 30 seconds at most).
const TOOLS_MS = Number(process.env.BOX_TOOLS_MS || 40_000);

function stallMs() {
  const value = Number(process.env.BOX_STALL_MS);
  return Number.isFinite(value) && value >= 1 && value <= 2_147_483_647 ? value : DEFAULT_STALL_MS;
}

const UNANSWERED = { content: [{ type: "text", text: "No result came back for this call." }], isError: true };
const LATE = { content: [{ type: "text", text: "Call this tool again once the other results are in." }], isError: true };

/** The text with the helper and MCP credentials taken out. */
export function scrub(text, ...secrets) {
  return secrets.reduce((clean, secret) => secret ? clean.replaceAll(secret, "[key]") : clean, String(text));
}

// Live sessions by their MCP address, by the id of each call they wait on, and by conversation key.
export const byAddress = new Map();
export const byCall = new Map();
export const byConversation = new Map();
// Conversations started over once because the helper could not read whether it may use tools; not again until it could.
const startedOver = new Set();

function effortOf(turn) {
  return turn.helper === "agy" && typeof turn.effort === "string" ? turn.effort : null;
}

/** What a live helper was started with: its model, effort, prompt and tools, and whether it may search. */
export function fingerprintOf(turn, plug) {
  const effort = effortOf(turn);
  const { search, leftOut } = searchOf(plug, turn);
  return createHash("sha256").update(JSON.stringify([turn.helper ?? "kiro", turn.model, turn.system, toolsFor(turn.tools, leftOut), search, ...(effort ? [effort] : [])])).digest("hex");
}

export class Session {
  #dropping = null;

  constructor({ plug, turn, key, ctx }) {
    this.id = randomUUID();
    // Any program on this machine can reach the loopback port, so the session's MCP server also wants a key only its helper has.
    this.secret = randomBytes(32).toString("hex");
    Object.assign(this, { plug, key, ctx, model: turn.model, system: turn.system, apiKey: String(turn.key ?? "").trim() });
    this.effort = effortOf(turn);
    this.fingerprint = fingerprintOf(turn, plug);
    const { search, leftOut } = searchOf(plug, turn);
    this.tools = toolsFor(turn.tools, leftOut);
    this.search = search;
    this.searches = new Map();
    // Searches to tell the resident of, until a reply takes them along.
    this.searched = [];
    // The helper asked for the tools (tools.mjs), or why it says it leaves them out.
    this.listed = false;
    this.toolsOff = null;
    this.openedAt = Date.now();
    this.reply = null;
    this.asked = [];
    this.parked = new Map();
    this.credits = null;
    this.dropped = false;
    this.dropReason = null;
    // What this session has sent as pictures, so a reply that goes on after the resident's tools does not resend them.
    this.sentPictures = new Set();
    this.pictureRoots = [];
    this.opening = false;
    this.collecting = false;
    this.timer = null;
    this.turnTimer = null;
    this.stallTimer = null;
    // What the helper has been told: { count, hash } of the resident's messages up to its last request.
    this.sync = null;
  }

  /** Whether the helper is opening, a reply is streaming, or a turn is waiting on results. */
  get busy() {
    return this.opening || Boolean(this.reply) || this.asked.length > 0;
  }

  _armStall() {
    this._clearStall();
    const reply = this.reply;
    if (this.dropped || !reply || reply.calls.length) return;
    this.stallTimer = setTimeout(() => {
      if (this.reply !== reply || reply.calls.length) return;
      void this.drop(`${this.plug.name} stopped responding; the session was restarted, please try again`);
    }, stallMs());
    this.stallTimer.unref?.();
  }

  _clearStall() {
    clearTimeout(this.stallTimer);
    this.stallTimer = null;
  }

  /** Starts the helper and opens its session. Throws what went wrong. */
  async open(signal) {
    const cancel = () => void this.drop("cancelled");
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
    try {
      if (this.dropped) throw new Error(this.dropReason);
      byAddress.set(this.id, this);
      // The box owns this directory even when the helper uses the machine's actual home.
      this.home = await mkdtemp(join(tmpdir(), "acp-box-"));
      this.home = await realpath(this.home);
      this.work = join(this.home, "work");
      await mkdir(this.work, { mode: 0o700 });
      const home = this.plug.realHome ? (process.env.HOME || homedir()) : this.home;
      const endpoint = this.plug.mcpPathSecret ? `${this.id}/${this.secret}` : this.id;
      const tool = this.tools.length ? { url: `${this.ctx.base()}/mcp/${endpoint}`, secret: this.secret, timeoutMs: WAIT_MS + 60_000 } : null;
      const run = { home, work: this.work, key: this.apiKey, system: this.system, model: this.model, tool, search: this.search };
      // Pictures the helper made are only read from these folders (pictures.mjs).
      this.pictureRoots = [this.work, ...(this.plug.pictureDirs?.({ home }) ?? [])];
      this.pictureHome = home;
      let created;
      try {
        created = await this._start(run, tool);
      } catch (error) {
        // A helper that refuses an optional tool of the plug's gets one more try without it.
        if (this.dropped || !this.plug.retryWithout?.(`${this._failure(error)}\n${this.conn?.stderr ?? ""}`)) throw error;
        await this.conn?.close(0);
        this.conn = null;
        created = await this._start(run, tool);
      }
      this.sessionId = created.sessionId;
      await this.plug.configureSession?.(this.conn, created, { model: this.model, effort: this.effort });
    } catch (error) {
      if (this.dropped) {
        // Cancellation can come before the temporary directory exists.
        if (!this.conn && this.home) await rm(this.home, { recursive: true, force: true }).catch(() => {});
        throw new Error(this.dropReason);
      }
      throw new Error(scrub(this._failure(error), this.apiKey, this.secret).slice(0, 400));
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }

  /** Writes the plug's files, starts the helper and opens a session: what session/new answered. */
  async _start(run, tool) {
    await this.plug.setup(run);
    if (this.dropped) throw new Error(this.dropReason);
    this.conn = new AcpConnection(this.plug.launch(run), {
      onNotification: (method, params) => this._update(method, params),
      onRequest: async (method, params) => {
        if (method !== "session/request_permission") throw new AcpError("method not found", -32601);
        this._armStall();
        return this.plug.permission?.(params) ?? { outcome: { outcome: "cancelled" } };
      }
    }).start();
    const initialized = await this.conn.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: "acp-box", version: "1" } }, 30_000);
    this.supportsImages = initialized.agentCapabilities?.promptCapabilities?.image === true;
    const mcpServers = this.plug.mcpServers?.(tool) ?? [];
    const created = await this.conn.request("session/new", { cwd: this.work, mcpServers }, 60_000);
    if (typeof created.sessionId !== "string" || !created.sessionId) throw new AcpError("the helper gave no session id", -32603);
    return created;
  }

  _failure(error, fallback = String(error)) {
    const lines = this.conn?.stderr.trim().split("\n") ?? [];
    if (this.plug.name === "agy") {
      if (error instanceof AcpError && error.message) return error.message;
      const detail = lines.find((line) => /unknown agent|agent\b.*not found|unknown flag|flag provided but not defined|failed to resolve components|unknown component/i.test(line));
      if (detail) return detail.trim();
    }
    return lines.at(-1) || error?.message || fallback;
  }

  /**
   * Why the model has none of the resident's tools: what the helper says, or "missing" when it just never asked for
   * them. Null when it has them; undefined while that is not known, or not watched for.
   */
  _withoutTools() {
    if (!this.plug.toolsOff || !this.tools.length) return undefined;
    if (this.listed) return null;
    return this.toolsOff ?? (Date.now() - this.openedAt > TOOLS_MS ? "missing" : undefined);
  }

  _update(method, params) {
    this.toolsOff ??= this.plug.toolsOff?.(method, params) ?? null;
    if (!this.collecting) return;
    const credits = this.plug.credits(method, params);
    if (credits !== null) this.credits = credits;
    if (method !== "session/update") return;
    this._armStall();
    const update = params?.update;
    // Pages a search found may link pictures: none of them are the helper's own.
    if (this.search && noteSearch(update, this.searches, (searched) => this.tell(searched))) return;
    if (this.reply) notePictures(update, this.reply.pictures);
    if (update?.content?.type !== "text" || !update.content.text) return;
    // Thought chunks come from models that think (Kiro sends them when the model's reasoning is on).
    if (update.sessionUpdate === "agent_message_chunk") this.say(update.content.text);
    else if (update.sessionUpdate === "agent_thought_chunk") this.reply?.write({ thought: update.content.text });
  }

  /** A piece of the reply. After a search of the helper's own it starts a new paragraph: "let me look" is not run into the answer. */
  say(text) {
    const reply = this.reply;
    if (!reply) return;
    const piece = reply.said && reply.looked ? text.trimStart() && `\n\n${text.trimStart()}` : text;
    if (!piece) return;
    Object.assign(reply, { said: true, looked: false });
    reply.write({ text: piece });
  }

  /** A search of the helper's own, with the reply streaming now or the next one. */
  tell(searched) {
    if (searched) this.searched.push(searched);
    if (searched && this.reply) this.reply.looked = true;
    if (this.reply) for (const one of this.searched.splice(0)) this.reply.write({ searched: one });
  }

  /** Streams the next reply to this /turn; settles when that reply ended (at calls, or at the end of the turn). */
  _attach(write, signal, sync) {
    clearTimeout(this.timer);
    this.sync = sync;
    return new Promise((resolve) => {
      const reply = { write, resolve, calls: [], timer: null, signal, cancel: null, pictures: newCollection() };
      this.reply = reply;
      this.tell();
      reply.cancel = () => this.reply === reply && void this.drop("cancelled");
      if (signal.aborted) reply.cancel();
      else {
        signal.addEventListener("abort", reply.cancel, { once: true });
        this._armStall();
      }
    });
  }

  /** Sends the helper new input; settles when its reply ended. */
  prompt(text, write, signal, sync) {
    const prompt = typeof text === "string" ? [{ type: "text", text }] : text;
    if (prompt.some((block) => block.type === "image") && !this.supportsImages) {
      const helper = this.plug.name === "agy" ? "agy" : "Kiro CLI";
      write({ error: `The helper does not support image prompts. Update ${helper} or use a model with image support.` });
      return this.drop("image prompts unsupported");
    }
    const replied = this._attach(write, signal, sync);
    if (this.dropped) return replied;
    this.collecting = true;
    const stuck = this.turnTimer = setTimeout(() => void this.drop("the turn took too long"), TURN_MS);
    stuck.unref?.();
    this.conn
      .request("session/prompt", { sessionId: this.sessionId, prompt })
      .then(async (result) => {
        if (this.dropped) return;
        const reason = String(result.stopReason ?? "end_turn");
        if (reason !== "end_turn") return this.drop(reason === "cancelled" ? "cancelled" : `the helper stopped (${reason})`);
        const reply = this.reply;
        await this._sendPictures(reply);
        if (this.dropped || this.reply !== reply) return;
        if (this.listed) startedOver.delete(this.key);
        // What could not be read once often can the next time: this session ends, and the next turn opens another.
        const again = Boolean(this.key) && this._withoutTools() === "unread" && !startedOver.has(this.key);
        if (again) startedOver.add(this.key);
        this.finish(null, again ? undefined : this._withoutTools());
        // Idle: kept for the next turn of the conversation; a turn on its own ends its session.
        if (!this.key || again) return this.drop("done");
        this.timer = setTimeout(() => void this.drop("idle"), IDLE_MS);
        this.timer.unref?.();
      })
      .catch((error) => this.drop(`the helper stopped: ${this._failure(error, "no answer")}`))
      .finally(() => {
        clearTimeout(stuck);
        if (this.turnTimer === stuck) this.turnTimer = null;
      });
    return replied;
  }

  finish(failure, toolsOff) {
    const reply = this.reply;
    if (!reply) return;
    this.reply = null;
    clearTimeout(reply.timer);
    reply.signal.removeEventListener("abort", reply.cancel);
    this._clearStall();
    try {
      reply.write(failure ? { error: scrub(failure, this.apiKey, this.secret).slice(0, 400) } : { done: { credits: this.credits, ...(toolsOff === undefined ? {} : { toolsOff }) } });
    } catch {
      // A broken reply transport must not keep this turn or its helper alive.
    } finally {
      this.credits = null;
      reply.resolve();
    }
  }

  /** The helper called a tool (an MCP tools/call): its result, once the resident has sent it. */
  call(params) {
    const reply = this.reply;
    if (this.dropped) return Promise.resolve(UNANSWERED);
    if (!reply) return Promise.resolve(LATE);
    const id = `toolu_${randomBytes(12).toString("hex")}`;
    reply.calls.push({ id, name: String(params?.name ?? ""), input: params?.arguments ?? {} });
    this._clearStall();
    reply.timer ??= setTimeout(() => this._stopAt(reply), GRACE_MS);
    return new Promise((resolve) => this.parked.set(id, resolve));
  }

  /** The pictures a reply made, as lines before it ends; none once the reply is no longer this session's. */
  async _sendPictures(reply) {
    if (!reply) return;
    const log = (line) => console.log(`${this.plug.name}: ${line}`);
    const scan = this.plug.pictureScanDirs?.({ home: this.pictureHome, sessionId: this.sessionId }) ?? [];
    const pictures = await gatherPictures(reply.pictures, { work: this.work, roots: this.pictureRoots, scan, sent: this.sentPictures, log });
    if (this.reply !== reply || this.dropped) return;
    for (const image of pictures) reply.write({ image });
  }

  /** The reply reached its calls: it ends with them, and the turn waits for the resident's results. */
  async _stopAt(reply) {
    if (this.reply !== reply || this.dropped) return;
    await this._sendPictures(reply);
    if (this.reply !== reply || this.dropped) return;
    this.asked = reply.calls;
    for (const use of this.asked) {
      byCall.set(use.id, this);
      reply.write({ tool: use });
    }
    this.timer = setTimeout(() => void this.drop("the resident's results did not come back"), WAIT_MS);
    this.credits = null;
    this.finish(null);
  }

  /** Whether these results answer the calls this turn waits on, and nothing else. */
  answers(results) {
    return !this.dropped && this.asked.length > 0 && results.every((block) => this.asked.some((use) => use.id === block?.tool_use_id));
  }

  /** The resident's results: the parked calls get them, and the next reply streams to this /turn. */
  go(results, write, signal, sync) {
    const asked = this.asked;
    this.asked = [];
    for (const use of asked) byCall.delete(use.id);
    const replied = this._attach(write, signal, sync);
    for (const use of asked) {
      const block = results.find((item) => item.tool_use_id === use.id);
      const answer = this.parked.get(use.id);
      this.parked.delete(use.id);
      answer?.(block ? callResult(block) : UNANSWERED);
    }
    return replied;
  }

  /** Ends the session: the process stops, its files go, and a reply still streaming ends with the reason. */
  drop(reason) {
    if (this.#dropping) return this.#dropping;
    this.dropped = true;
    this.dropReason = reason;
    this.opening = false;
    this.#dropping = this._dropNow(reason);
    return this.#dropping;
  }

  async _dropNow(reason) {
    clearTimeout(this.timer);
    clearTimeout(this.turnTimer);
    this._clearStall();
    for (const use of this.asked) if (byCall.get(use.id) === this) byCall.delete(use.id);
    for (const resolve of this.parked.values()) resolve(UNANSWERED);
    this.parked.clear();
    byAddress.delete(this.id);
    if (this.key && byConversation.get(this.key) === this) byConversation.delete(this.key);
    if (!["done", "idle"].includes(reason)) this.finish(reason);
    await this._closeProcess();
    if (this.home) await rm(this.home, { recursive: true, force: true }).catch(() => {});
  }

  /** Stops the helper process of this session and waits for it (and its group) to be gone; a plug with no
   * long-lived connection overrides what stopping means here (codex-turn.mjs). */
  async _closeProcess() {
    await this.conn?.close(0);
  }
}
