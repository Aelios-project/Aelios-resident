// A turn through Codex (`codex exec --json`), the non-ACP plug. One reply segment is one exec process: it
// streams JSONL events (thread.started, item.completed with agent_message/reasoning text, turn.completed,
// turn.failed), the next user message resumes the thread id it reported (`exec resume`). The resident's tools
// reach Codex through the box's loopback MCP server (local.mjs, config in plugs/codex.mjs): a call parks like
// an ACP session's, the reply ends at the calls, and the resident's results unpark it inside the same exec
// process, which then goes on streaming to the next request. A session that is gone is seeded again from the
// resident's messages (prompt.mjs), exactly as session.mjs does for the ACP plugs.
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gatherPictures, newCollection } from "./pictures.mjs";
import { buildPrompt, materializeFiles, messagesProblem, plan, retainedMessages } from "./prompt.mjs";
import codex, { codexArgs, codexEnv, linkAuth, writeConfig } from "./plugs/codex.mjs";
import { byAddress, byCall, fingerprintOf, scrub, DEFAULT_STALL_MS, WAIT_MS } from "./session.mjs";
import { callResult, toolsFor } from "./tools.mjs";

const GRACE_MS = 300;
const TURN_MS = Number(process.env.BOX_TURN_MS || 30 * 60_000);
const IDLE_MS = Number(process.env.BOX_IDLE_MS || 60 * 60_000);
const UNANSWERED = { content: [{ type: "text", text: "No result came back for this call." }], isError: true };
const LATE = { content: [{ type: "text", text: "Call this tool again once the other results are in." }], isError: true };
const MIME_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

function stallMs() {
  const value = Number(process.env.BOX_STALL_MS);
  return Number.isFinite(value) && value >= 1 && value <= 2_147_483_647 ? value : DEFAULT_STALL_MS;
}

/** Live codex sessions by conversation key (`codex:<id>`), and every one by its MCP address (byAddress). */
export const codexSessions = new Map();

/** Checks a turn's body; the reason it cannot run, or null. */
export function problem(turn) {
  if (!turn || typeof turn !== "object") return "turn must be a JSON object";
  if (turn.helper !== undefined && turn.helper !== "codex") return "unknown helper";
  if (typeof turn.system !== "string") return "no system prompt";
  if (turn.conversation !== undefined && (typeof turn.conversation !== "string" || !turn.conversation)) return "conversation must be a non-empty string";
  return messagesProblem(turn.messages, turn.conversation !== undefined) ?? codex.problem(turn);
}

/** Images of a turn's messages saved into the work folder, their paths noted beside their message. */
async function withImages(work, messages) {
  if (!messages.some((message) => message.images?.length)) return messages;
  const dir = join(work, "images");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  let n = 0;
  const out = [];
  for (const message of messages) {
    const notes = [];
    for (const image of message.images ?? []) {
      n += 1;
      const path = join(dir, `image-${n}.${MIME_EXT[image.mimeType] ?? "png"}`);
      await writeFile(path, Buffer.from(image.data, "base64"), { mode: 0o600 });
      notes.push(`[Image saved at ${path}]`);
    }
    out.push(notes.length ? { ...message, text: `${message.text}\n${notes.join("\n")}` } : message);
  }
  return out;
}

/** The prompt one exec process gets: the resident's system prompt as developer instructions, then the conversation. */
function segmentPrompt(system, body, fresh) {
  const head = fresh
    ? `You are the resident of this conversation. Follow these system instructions as developer instructions:\n\n${system}\n\nReply as You, to the User's last message, and write only the reply. Use the resident's tools when they serve the reply; do not run shell commands or edit files for it.\n\n---\n\n`
    : "";
  return `${head}${typeof body === "string" ? body : body.map((block) => block.text ?? "").join("")}`;
}

export class CodexSession {
  #dropping = null;

  constructor({ turn, key, ctx }) {
    this.id = randomUUID();
    this.secret = randomBytes(32).toString("hex");
    this.plug = codex;
    Object.assign(this, { key, ctx, model: turn.model, system: turn.system });
    this.fingerprint = fingerprintOf({ ...turn, helper: "codex" });
    this.tools = toolsFor(turn.tools);
    this.reply = null;
    this.asked = [];
    this.parked = new Map();
    this.dropped = false;
    this.dropReason = null;
    this.sentPictures = new Set();
    this.threadId = null;
    this.child = null;
    this.stderr = "";
    this.buffer = "";
    this.seen = new Map(); // item id -> text already streamed, so a completed item is not sent twice
    this.timer = null;
    this.turnTimer = null;
    this.stallTimer = null;
    this.sync = null;
    this.opening = false;
  }

  get busy() {
    return this.opening || Boolean(this.reply) || this.asked.length > 0;
  }

  #armStall() {
    clearTimeout(this.stallTimer);
    const reply = this.reply;
    if (this.dropped || !reply || reply.calls.length) return;
    this.stallTimer = setTimeout(() => {
      if (this.reply !== reply || reply.calls.length) return;
      void this.drop("codex stopped responding; the session was restarted, please try again");
    }, stallMs());
    this.stallTimer.unref?.();
  }

  #attach(write, signal, sync) {
    clearTimeout(this.timer);
    this.sync = sync;
    return new Promise((resolve) => {
      const reply = { write, resolve, calls: [], timer: null, signal, cancel: null, pictures: newCollection() };
      this.reply = reply;
      reply.cancel = () => this.reply === reply && void this.drop("cancelled");
      if (signal.aborted) reply.cancel();
      else {
        signal.addEventListener("abort", reply.cancel, { once: true });
        this.#armStall();
      }
    });
  }

  finish(failure) {
    const reply = this.reply;
    if (!reply) return;
    this.reply = null;
    clearTimeout(reply.timer);
    reply.signal.removeEventListener("abort", reply.cancel);
    clearTimeout(this.stallTimer);
    this.stallTimer = null;
    try {
      reply.write(failure ? { error: scrub(failure, this.secret).slice(0, 400) } : { done: { credits: null } });
    } catch {
      // A broken reply transport must not keep this turn or its helper alive.
    } finally {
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
    clearTimeout(this.stallTimer);
    reply.timer ??= setTimeout(() => void this.#stopAt(reply), GRACE_MS);
    return new Promise((resolve) => this.parked.set(id, resolve));
  }

  async #sendPictures(reply) {
    if (!reply) return;
    const log = (line) => console.log(`codex: ${line}`);
    const pictures = await gatherPictures(reply.pictures, { work: this.work, roots: [this.work], scan: [], sent: this.sentPictures, log });
    if (this.reply !== reply || this.dropped) return;
    for (const image of pictures) reply.write({ image });
  }

  /** The reply reached its calls: it ends with them, and the turn waits for the resident's results. */
  async #stopAt(reply) {
    if (this.reply !== reply || this.dropped) return;
    await this.#sendPictures(reply);
    if (this.reply !== reply || this.dropped) return;
    this.asked = reply.calls;
    for (const use of this.asked) {
      byCall.set(use.id, this);
      reply.write({ tool: use });
    }
    this.timer = setTimeout(() => void this.drop("the resident's results did not come back"), WAIT_MS);
    this.finish(null);
  }

  answers(results) {
    return !this.dropped && this.asked.length > 0 && results.every((block) => this.asked.some((use) => use.id === block?.tool_use_id));
  }

  /** The resident's results: the parked calls get them, and the same exec process goes on streaming. */
  go(results, write, signal, sync) {
    const asked = this.asked;
    this.asked = [];
    for (const use of asked) byCall.delete(use.id);
    const replied = this.#attach(write, signal, sync);
    for (const use of asked) {
      const block = results.find((item) => item.tool_use_id === use.id);
      const answer = this.parked.get(use.id);
      this.parked.delete(use.id);
      answer?.(block ? callResult(block) : UNANSWERED);
    }
    return replied;
  }

  /** Starts one exec process for a prompt and streams its events to the attached reply. */
  #run(prompt) {
    this.seen.clear(); // a resumed thread's items are new items, whatever ids they carry
    const { command, args, env } = this.launch;
    const child = this.child = spawn(command, args, { cwd: this.work, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
    child.stdout.setEncoding("utf8").on("data", (chunk) => this.#read(chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (this.stderr = (this.stderr + chunk).slice(-4000)));
    child.on("error", (error) => this.#ended(new Error(`codex did not start: ${error.code ?? error.message}`)));
    child.on("close", (code) => this.#ended(code === 0 ? null : new Error(this.#failure(code))));
    this.turnTimer = setTimeout(() => void this.drop("the turn took too long"), TURN_MS);
    this.turnTimer.unref?.();
    this.#armStall();
  }

  #failure(code) {
    const said = this.stderr.trim().split("\n").filter(Boolean).at(-1);
    return said || `codex exited (${code})`;
  }

  #read(chunk) {
    this.buffer += chunk;
    let at;
    while ((at = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, at).trim();
      this.buffer = this.buffer.slice(at + 1);
      if (!line) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue; // codex may print stray non-JSON lines
      }
      this.#event(event);
    }
  }

  /** One JSONL event: stream its text, keep its thread id, end the segment at turn.completed. */
  #event(event) {
    if (this.dropped) return;
    this.#armStall();
    if (event?.type === "thread.started" && typeof event.thread_id === "string") this.threadId = event.thread_id;
    const item = event?.item;
    if ((event?.type === "item.completed" || event?.type === "item.updated" || event?.type === "item.started") && item && typeof item.text === "string") {
      const kind = item.type === "agent_message" ? "text" : item.type === "reasoning" ? "thought" : null;
      if (kind) {
        const sent = this.seen.get(item.id) ?? 0;
        if (item.text.length > sent) {
          this.reply?.write(kind === "text" ? { text: item.text.slice(sent) } : { thought: item.text.slice(sent) });
          this.seen.set(item.id, item.text.length);
        }
        return;
      }
    }
    if (event?.type === "turn.completed") void this.#completed();
    else if (event?.type === "turn.failed") this.#fail(String(event.error?.message ?? "codex turn failed"));
    else if (event?.type === "error" && typeof event.message === "string") this.#fail(event.message);
  }

  async #completed() {
    if (this.dropped) return;
    clearTimeout(this.turnTimer);
    const reply = this.reply;
    await this.#sendPictures(reply);
    if (this.dropped || this.reply !== reply) return;
    this.finish(null);
    this.child = null;
    if (!this.key) return void this.drop("done");
    this.timer = setTimeout(() => void this.drop("idle"), IDLE_MS);
    this.timer.unref?.();
  }

  #fail(message) {
    if (this.dropped) return;
    void this.drop(scrub(message, this.secret).slice(0, 400) || "codex turn failed");
  }

  #ended(error) {
    clearTimeout(this.turnTimer);
    this.child = null;
    if (this.dropped || !this.reply) return;
    if (error) this.#fail(error.message);
  }

  /** Sets up the session home (work folder, sign-in link, config) without starting codex yet. */
  async prepare(signal) {
    const cancel = () => void this.drop("cancelled");
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
    try {
      if (this.dropped) throw new Error(this.dropReason);
      byAddress.set(this.id, this);
      this.home = await realpath(await mkdtemp(join(tmpdir(), "acp-box-")));
      this.work = join(this.home, "work");
      await mkdir(this.work, { mode: 0o700 });
      await linkAuth(this.home);
      const tool = this.tools.length ? { url: `${this.ctx.base()}/mcp/${this.id}`, secret: this.secret } : null;
      await writeConfig(this.home, tool);
      if (this.dropped) throw new Error(this.dropReason);
      this.launch = { command: process.env.CODEX_BIN || "codex", args: codexArgs({ model: this.model, threadId: null }), env: codexEnv(this.home, this.secret) };
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }

  /** Attaches a reply stream; the exec process started next streams to it. */
  attach(write, signal, sync) {
    return this.#attach(write, signal, sync);
  }

  /** Starts the first exec process of this session. */
  start(prompt) {
    this.#run(prompt);
  }

  /** Resumes the thread for the next user message: a fresh exec process in the same home and work folder. */
  resume(prompt) {
    this.launch = { ...this.launch, args: codexArgs({ model: this.model, threadId: this.threadId }) };
    this.#run(prompt);
  }

  drop(reason) {
    if (this.#dropping) return this.#dropping;
    this.dropped = true;
    this.dropReason = reason;
    this.opening = false;
    this.#dropping = this.#dropNow(reason);
    return this.#dropping;
  }

  async #dropNow(reason) {
    clearTimeout(this.timer);
    clearTimeout(this.turnTimer);
    clearTimeout(this.stallTimer);
    for (const use of this.asked) if (byCall.get(use.id) === this) byCall.delete(use.id);
    for (const resolve of this.parked.values()) resolve(UNANSWERED);
    this.parked.clear();
    byAddress.delete(this.id);
    if (this.key && codexSessions.get(this.key) === this) codexSessions.delete(this.key);
    if (!["done", "idle"].includes(reason)) this.finish(reason);
    const child = this.child;
    this.child = null;
    if (child?.pid) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {}
      setTimeout(() => {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }, 1000).unref?.();
    }
    if (this.home) await rm(this.home, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * A turn: the results a running turn waits on, or a new turn. Settles when its reply has ended (at its calls,
 * or at the end of the turn). Without a conversation id the turn is on its own; with one, the thread is kept
 * and resumed while nothing it cannot change differs, as session.mjs keeps an ACP session.
 */
export async function takeCodexTurn(turn, write, signal, ctx) {
  const results = Array.isArray(turn.results) ? turn.results : [];
  const sync = { count: turn.messages.length, hash: turn.messages.at(-1).mark };
  const waiter = byCall.get(results[0]?.tool_use_id);
  if (waiter?.answers?.(results) && waiter instanceof CodexSession) return waiter.go(results, write, signal, sync);
  for (const block of results) await byCall.get(block?.tool_use_id)?.drop("its calls were answered another way");
  const key = turn.conversation ? `codex:${turn.conversation}` : null;
  const live = key ? codexSessions.get(key) : null;
  const next = live && !live.busy && live.threadId && live.fingerprint === fingerprintOf({ ...turn, helper: "codex" }) ? plan(turn.messages, live.sync, turn.note) : null;
  const resume = next?.resume === true;
  if (!resume && signal.aborted) {
    write({ error: "cancelled" });
    return;
  }
  const session = resume ? live : new CodexSession({ turn, key, ctx });
  session.opening = true;
  if (key && !resume) codexSessions.set(key, session);
  const checkActive = () => {
    if (session.dropped || signal.aborted) throw new Error(session.dropReason ?? "cancelled");
  };
  try {
    if (!resume) {
      await live?.drop("replaced");
      checkActive();
      await session.prepare(signal);
    }
    const planned = next ?? plan(turn.messages, null, turn.note);
    const messages = resume ? planned.fresh : planned.spoken;
    const retained = resume ? messages : retainedMessages(messages);
    const omitted = resume ? 0 : messages.length - retained.length;
    const pictured = await withImages(session.work, retained);
    const materialized = await materializeFiles(session.work, pictured);
    const body = buildPrompt([...messages.slice(0, omitted), ...materialized], turn.note, !resume);
    checkActive();
    const replied = session.attach(write, signal, sync);
    session.opening = false;
    if (resume) session.resume(body);
    else session.start(segmentPrompt(turn.system, body, true));
    return replied;
  } catch (error) {
    const reason = session.dropReason ?? (signal.aborted ? "cancelled" : null);
    await session.drop(reason ?? "failed");
    write({ error: scrub(reason ?? (error instanceof Error ? error.message : String(error)), session.secret).slice(0, 400) });
  }
}
