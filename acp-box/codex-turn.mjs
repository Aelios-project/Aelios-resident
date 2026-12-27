// A turn through Codex (`codex exec --json`), the non-ACP plug. CodexSession extends the ACP Session
// (session.mjs) and inherits its reply/tool/idle/drop bookkeeping; it overrides only how a process is started
// and read: one exec process per reply segment streams JSONL events (thread.started, item.completed with
// agent_message/reasoning text, turn.completed, turn.failed), the next user message resumes the thread id it
// reported (`exec resume`). A resume that fails before anything was produced is retried in the same turn from
// a fresh seed, the way a gone ACP session is reseeded. The resident's tools reach Codex through the box's
// loopback MCP server (local.mjs, config in plugs/codex.mjs): a call parks like an ACP session's, the reply
// ends at the calls, and the resident's results unpark it inside the same exec process.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPrompt, materializeFiles, messagesProblem, plan, retainedMessages } from "./prompt.mjs";
import codex, { codexArgs, codexEnv, linkAuth, reclaimAuth, writeConfig } from "./plugs/codex.mjs";
import { byAddress, byCall, byConversation, fingerprintOf, IDLE_MS, scrub, Session, TURN_MS, WAIT_MS } from "./session.mjs";

const MIME_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

/** Checks a turn's body; the reason it cannot run, or null. */
export function problem(turn) {
  if (!turn || typeof turn !== "object") return "turn must be a JSON object";
  if (turn.helper !== undefined && turn.helper !== "codex") return "unknown helper";
  if (typeof turn.system !== "string") return "no system prompt";
  if (turn.conversation !== undefined && (typeof turn.conversation !== "string" || !turn.conversation)) return "conversation must be a non-empty string";
  return messagesProblem(turn.messages, turn.conversation !== undefined) ?? codex.problem(turn);
}

/**
 * The resident's own pictures saved where the reply's picture scan never looks (attachments/, excluded by
 * pictures.mjs), their paths noted beside their message, and the `images` field that made buildPrompt return
 * blocks dropped so the prompt is text on every segment, fresh or resumed.
 */
async function withImages(work, messages, counter) {
  if (!messages.some((message) => message.images?.length)) return messages;
  const dir = join(work, "attachments");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const out = [];
  for (const message of messages) {
    const { images, ...rest } = message;
    const notes = [];
    for (const image of images ?? []) {
      // A session-wide counter and `wx`: a later turn's picture never overwrites an earlier turn's file,
      // whose path the thread still names.
      let path;
      for (;;) {
        counter.n += 1;
        path = join(dir, `image-${counter.n}.${MIME_EXT[image.mimeType] ?? "png"}`);
        try {
          await writeFile(path, Buffer.from(image.data, "base64"), { flag: "wx", mode: 0o600 });
          break;
        } catch (error) {
          if (error.code !== "EEXIST") throw error;
        }
      }
      notes.push(`[Image saved at ${path}]`);
    }
    out.push(notes.length ? { ...rest, text: `${message.text}\n${notes.join("\n")}` } : rest);
  }
  return out;
}

/** The prompt of a fresh thread: the resident's system prompt (plain text, at the head of the prompt), then the conversation. */
function segmentPrompt(system, body) {
  return `You are the resident of this conversation. Follow these system instructions as developer instructions:\n\n${system}\n\nReply as You, to the User's last message, and write only the reply. Use the resident's tools when they serve the reply; do not run shell commands or edit files for it.\n\n---\n\n${typeof body === "string" ? body : body.map((block) => block.text ?? "").join("")}`;
}

function killGroup(pid, signal = "SIGKILL") {
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}

export class CodexSession extends Session {
  constructor(args) {
    // The ACP Session takes the plug and the turn; helper "codex" puts this plug in its fingerprint.
    super({ ...args, plug: codex, turn: { ...args.turn, helper: "codex" } });
    this.threadId = null;
    this.child = null;
    this.spawned = []; // every exec process started: { child, run, exited, groupKilled, done }
    this.seen = new Map(); // item id -> text already streamed, so a completed item is not sent twice
    this.run = null; // the exec segment now running: { id, resume, produced, completed, failed, buffer, stderr, ... }
    this.seedBuild = null; // builds the seeded prompt a failed resume falls back to, set by prompt()
    this.attachments = { n: 0 }; // session-wide picture counter (withImages)
    this.auth = null; // the sign-in linked in at open(), for reclaimAuth at the end (plugs/codex.mjs)
  }

  /** Sets up the session home (work folder, sign-in link, config); no process starts until prompt(). */
  async open(signal) {
    const cancel = () => void this.drop("cancelled");
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
    try {
      if (this.dropped) throw new Error(this.dropReason);
      byAddress.set(this.id, this);
      this.home = await realpath(await mkdtemp(join(tmpdir(), "acp-box-")));
      this.work = join(this.home, "work");
      await mkdir(this.work, { mode: 0o700 });
      this.auth = await linkAuth(this.home);
      const tool = this.tools.length ? { url: `${this.ctx.base()}/mcp/${this.id}`, secret: this.secret, timeoutMs: WAIT_MS + 60_000 } : null;
      await writeConfig(this.home, tool, (WAIT_MS + 60_000) / 1000, this.search);
      // Pictures the helper made are only read from these folders (pictures.mjs), as in Session.open.
      this.pictureRoots = [this.work, ...(this.plug.pictureDirs?.({ home: this.home }) ?? [])];
      this.pictureHome = this.home;
      if (this.dropped) throw new Error(this.dropReason);
    } catch (error) {
      if (this.dropped) {
        // Cancellation can come before the temporary directory exists (as in Session.open).
        if (!this.child && this.home) await rm(this.home, { recursive: true, force: true }).catch(() => {});
        throw new Error(this.dropReason);
      }
      throw error;
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }

  /** The helper called a tool: the segment has produced something, so a later failure is not retried as a resume. */
  call(params) {
    if (this.run) this.run.produced = true;
    return super.call(params);
  }

  /**
   * One reply segment: attach the reply, then run exec — resuming the thread when there is one, fresh (with
   * the system prompt at its head) otherwise. `seedBuild` builds the seeded prompt a resume that fails
   * before producing anything falls back to — only then, in this same turn and reply.
   */
  prompt(text, write, signal, sync, seedBuild = null) {
    const replied = this._attach(write, signal, sync);
    if (this.dropped) return replied;
    this.seedBuild = seedBuild;
    this.collecting = true;
    if (this.threadId) this._spawn(text, { resume: true });
    else this._spawn(segmentPrompt(this.system, text), { resume: false });
    return replied;
  }

  /**
   * Starts one exec process for a prompt and streams its events to the attached reply. What a previous run
   * left behind is cleared first: its turn timer (else it fires against this healthy run 30 minutes on) and,
   * if it never finished, its process group (the turn.failed retry path replaces a still-running child, whose
   * late close is ignored as another run's). A previous run that completed is left to write out its thread and
   * exit; its own exit clears its group, and drop stops it if it never does.
   */
  _spawn(promptText, { resume }) {
    clearTimeout(this.turnTimer);
    this.turnTimer = null;
    this._clearStall();
    for (const record of this.spawned) {
      // Still running (so its pid is still its own) and never finished: nothing of it is wanted any more.
      if (record.child?.pid && !record.exited && !record.run.completed) {
        killGroup(record.child.pid);
        record.groupKilled = true;
      }
    }
    // Records of processes that are gone are not needed any more (their group was cleared at their exit).
    this.spawned = this.spawned.filter((record) => !record.exited);
    this.seen.clear(); // a resumed thread's items are new items, whatever ids they carry
    const run = this.run = { id: (this.run?.id ?? 0) + 1, resume, produced: false, completed: false, failed: null, buffer: "", stderr: "", lastError: null, ended: false, retry: null };
    const child = this.child = spawn(process.env.CODEX_BIN || "codex", codexArgs({ model: this.model, threadId: resume ? this.threadId : null }), {
      cwd: this.work,
      env: codexEnv(this.home, this.secret),
      detached: true,
      stdio: ["pipe", "pipe", "pipe"]
    });
    let settleDone;
    const record = { child, run, exited: false, groupKilled: false, done: new Promise((resolve) => (settleDone = resolve)) };
    this.spawned.push(record);
    child.stdin.on("error", () => {});
    child.stdin.end(promptText);
    child.stdout.setEncoding("utf8").on("data", (chunk) => this._read(chunk, run));
    child.stdout.on("error", () => {});
    child.stderr.setEncoding("utf8").on("data", (chunk) => (run.stderr = (run.stderr + chunk).slice(-4000)));
    child.stderr.on("error", () => {});
    child.on("error", (error) => {
      if (!child.pid) {
        record.exited = true; // never started: nothing to signal, ever
        settleDone();
      }
      this._ended(run, new Error(`codex did not start: ${error.code ?? error.message}`));
    });
    // `exit`, not `close`, clears the group: a background child the helper started that inherited its stdout
    // holds `close` back until it exits on its own, and is exactly what the group kill is for. Its group is
    // cleared at once (the group id stays reserved while any member lives, so this signal cannot stray).
    child.on("exit", () => {
      record.exited = true;
      settleDone();
      if (child.pid && !record.groupKilled) {
        killGroup(child.pid);
        record.groupKilled = true;
      }
    });
    child.on("close", (code) => this._ended(run, code === 0 ? null : new Error(this._failureLine(code, run))));
    this.turnTimer = setTimeout(() => void this.drop("the turn took too long"), TURN_MS);
    this.turnTimer.unref?.();
    this._armStall();
  }

  _failureLine(code, run) {
    const said = run.stderr.trim().split("\n").filter(Boolean).at(-1);
    const event = run.lastError;
    if (event && said && !said.includes(event)) return `${event} (${said})`;
    return event || said || `codex exited (${code})`;
  }

  _read(chunk, run) {
    run.buffer += chunk;
    let at;
    while ((at = run.buffer.indexOf("\n")) >= 0) {
      const line = run.buffer.slice(0, at).trim();
      run.buffer = run.buffer.slice(at + 1);
      if (!line) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue; // codex may print stray non-JSON lines; a line split across writes is buffered above
      }
      this._event(event, run);
    }
  }

  /** One JSONL event: stream its text, keep its thread id, end the segment at turn.completed. */
  _event(event, run) {
    if (this.dropped || this.run !== run) return;
    this._armStall();
    if (event?.type === "thread.started" && typeof event.thread_id === "string") this.threadId = event.thread_id;
    const item = event?.item;
    if ((event?.type === "item.completed" || event?.type === "item.updated" || event?.type === "item.started") && item && typeof item.text === "string") {
      const kind = item.type === "agent_message" ? "text" : item.type === "reasoning" ? "thought" : null;
      if (kind) {
        const sent = this.seen.get(item.id) ?? 0;
        if (item.text.length > sent) {
          if (this.reply) run.produced = true;
          if (kind === "text") this.say(item.text.slice(sent));
          else this.reply?.write({ thought: item.text.slice(sent) });
          this.seen.set(item.id, item.text.length);
        }
        return;
      }
    }
    // Codex says what it searched for, not what it found.
    if (event?.type === "item.completed" && item?.type === "web_search") this.tell({ query: String(item.query ?? ""), results: "" });
    if (event?.type === "turn.completed") {
      run.completed = true;
      void this._completed(run);
    } else if (event?.type === "turn.failed") {
      run.failed = String(event.error?.message ?? "codex turn failed");
      void this._segmentFailed(run);
    } else if (event?.type === "error" && typeof event.message === "string") {
      // Not fatal: exec reports recoverable reconnects this way. It is logged, and the turn goes on.
      run.lastError = event.message;
      console.log(`codex: exec error event: ${scrub(event.message, this.secret, this.apiKey).slice(0, 240)}`);
    }
  }

  /** A segment completed: pictures, then done — unless the reply already ended at tool calls, in which case
   * this segment was waiting on results (its tool timed out, say) and the session is dropped, never resumed
   * against a process that has finished. */
  async _completed(run) {
    if (this.dropped || this.run !== run) return;
    clearTimeout(this.turnTimer);
    if (!this.reply && this.asked.length > 0) return void this.drop("codex ended before the resident's results came back");
    const reply = this.reply;
    await this._sendPictures(reply);
    if (this.dropped || this.run !== run) return;
    if (this.reply !== reply) {
      // The reply ended at tool calls while pictures were being sent; a completed segment is not resumed.
      if (!this.reply && this.asked.length > 0) void this.drop("codex ended before the resident's results came back");
      return;
    }
    this.finish(null);
    // Idle: kept for the next turn of the conversation; a turn on its own ends its session.
    this._idle();
  }

  /** Nothing streams and nothing waits: kept for the conversation's next turn, or dropped if it has none. */
  _idle() {
    if (!this.key) return void this.drop("done");
    this._armIdle();
  }

  _armIdle() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.drop("idle"), IDLE_MS);
    this.timer.unref?.();
  }

  _segmentFailed(run) {
    if (this.dropped || this.run !== run) return;
    void this._retrySeeded(run, run.failed || "codex turn failed").then((retried) => {
      if (!retried && !this.dropped && this.run === run) void this.drop(run.failed || "codex turn failed");
    });
  }

  /**
   * A resume that failed before producing anything, with a reply still attached: rerun this turn seeded fresh.
   * The seed is built only here, when the retry is really happening. Logged: a silently seeded retry doubles
   * the run and nobody would know the resume is broken. A run that fails twice over (turn.failed, then its
   * exit while the seed is being built) gets the one retry's answer both times, never a drop in between.
   */
  _retrySeeded(run, reason) {
    if (run.retry) return run.retry;
    if (!run.resume || run.produced || !this.reply || !this.seedBuild || this.dropped) return Promise.resolve(false);
    run.retry = this._seedAgain(run, reason);
    return run.retry;
  }

  async _seedAgain(run, reason) {
    const detail = run.stderr.trim().split("\n").filter(Boolean).at(-1);
    console.log(`codex: resume failed (${scrub(String(reason ?? "codex turn failed"), this.secret, this.apiKey).slice(0, 240)}), retrying seeded${detail ? `; stderr: ${scrub(detail, this.secret, this.apiKey).slice(0, 240)}` : ""}`);
    let seed;
    try {
      seed = await this.seedBuild();
    } catch (error) {
      console.log(`codex: seeded retry could not be built (${scrub(error instanceof Error ? error.message : String(error), this.secret, this.apiKey).slice(0, 240)})`);
      return false;
    }
    if (this.dropped || this.run !== run || run.produced || !this.reply) return false;
    this.threadId = null;
    this.seedBuild = null;
    this._spawn(segmentPrompt(this.system, seed), { resume: false });
    return true;
  }

  /** The exec process ended: clear whatever it left in its group, then settle the segment it ran. */
  _ended(run, error) {
    if (this.run !== run) return;
    if (run.ended) return; // `error` and `close` can both arrive for one process
    run.ended = true;
    const record = this.spawned.find((entry) => entry.run === run);
    if (record?.child.pid && !record.groupKilled) {
      killGroup(record.child.pid); // children the helper left behind in its group go too
      record.groupKilled = true;
    }
    clearTimeout(this.turnTimer);
    this.turnTimer = null;
    if (this.dropped) return;
    if (run.completed) {
      // _completed settled it (whatever the exit code) — unless the reply ended at tool calls meanwhile,
      // which a process that has exited can never answer.
      if (!this.reply && this.asked.length > 0) void this.drop("codex ended before the resident's results came back");
      return;
    }
    if (error || run.failed) {
      run.failed ??= error?.message;
      void this._retrySeeded(run, run.failed).then((retried) => {
        if (retried || this.dropped || this.run !== run) return;
        if (this.reply) void this.drop(run.failed);
        else if (this.asked.length > 0) void this.drop("codex ended before the resident's results came back");
        else this._idle();
      });
      return;
    }
    // A clean exit with no turn.completed (the helper gave up mid-segment)...
    if (this.reply) return void this.drop("codex ended without finishing the reply");
    if (this.asked.length > 0) return void this.drop("codex ended before the resident's results came back");
    this._idle();
  }

  /**
   * Stops the exec processes (SIGTERM, then SIGKILL on each live group) and waits until they have exited,
   * before the home goes. A process that already exited is never signalled again: its pid may have been
   * recycled as another session's group leader on this box. Then the sign-in is reclaimed (plugs/codex.mjs).
   */
  async _closeProcess() {
    const live = () => this.spawned.filter((record) => record.child?.pid && !record.exited);
    const wait = (records, ms) => Promise.race([Promise.all(records.map((record) => record.done)), new Promise((resolve) => setTimeout(resolve, ms))]);
    for (const record of live()) killGroup(record.child.pid, "SIGTERM");
    if (live().length) await wait(live(), 1000);
    for (const record of live()) {
      killGroup(record.child.pid);
      record.groupKilled = true;
    }
    if (live().length) await wait(live(), 1000);
    for (const record of live()) killGroup(record.child.pid);
    await reclaimAuth(this.home, this.auth);
  }
}

/**
 * A turn: the results a running turn waits on, or a new turn. Settles when its reply has ended (at its calls,
 * or at the end of the turn), as takeTurn does for the ACP plugs.
 */
export async function takeCodexTurn(turn, write, signal, ctx) {
  const results = Array.isArray(turn.results) ? turn.results : [];
  const sync = { count: turn.messages.length, hash: turn.messages.at(-1).mark };
  const waiter = byCall.get(results[0]?.tool_use_id);
  if (waiter?.answers(results)) return waiter.go(results, write, signal, sync);
  // A turn that waits on some of these calls but is not answered by this request waits for nothing now.
  for (const block of results) await byCall.get(block?.tool_use_id)?.drop("its calls were answered another way");
  const key = turn.conversation ? `codex:${turn.conversation}` : null;
  const live = key ? byConversation.get(key) : null;
  // The live session carries on only if nothing it cannot change differs, and the conversation is what it was told.
  const next = live && !live.busy && live.threadId && live.fingerprint === fingerprintOf({ ...turn, helper: "codex" }, codex) ? plan(turn.messages, live.sync, turn.note) : null;
  const resume = next?.resume === true;
  if (!resume && signal.aborted) {
    write({ error: "cancelled" });
    return;
  }
  const session = resume ? live : new CodexSession({ turn, key, ctx });
  session.opening = true;
  if (resume) clearTimeout(session.timer); // its idle timer must not drop it while this turn gets ready
  if (key && !resume) byConversation.set(key, session);
  const checkActive = () => {
    if (session.dropped || signal.aborted) throw new Error(session.dropReason ?? "cancelled");
  };
  try {
    if (!resume) {
      // A compacted, edited or busy conversation starts with a new session.
      await live?.drop("replaced");
      checkActive();
      await session.open(signal);
    }
    const planned = next ?? plan(turn.messages, null, turn.note);
    const messages = resume ? planned.fresh : planned.spoken;
    const retained = resume ? messages : retainedMessages(messages);
    const omitted = resume ? 0 : messages.length - retained.length;
    const pictured = await withImages(session.work, retained, session.attachments);
    const materialized = await materializeFiles(session.work, pictured);
    const body = buildPrompt([...messages.slice(0, omitted), ...materialized], turn.note, !resume);
    checkActive();
    session.opening = false;
    let seedBuild = null;
    if (resume) {
      // What a failed resume is retried with: the whole conversation, seeded as a fresh thread would be.
      // Built lazily in _retrySeeded only — a healthy resume rewrites nothing (files included).
      seedBuild = async () => {
        const spokenRetained = retainedMessages(planned.spoken);
        const spokenOmitted = planned.spoken.length - spokenRetained.length;
        const spokenReady = await materializeFiles(session.work, await withImages(session.work, spokenRetained, session.attachments));
        return buildPrompt([...planned.spoken.slice(0, spokenOmitted), ...spokenReady], turn.note, true);
      };
    }
    return session.prompt(body, write, signal, sync, seedBuild);
  } catch (error) {
    const reason = session.dropReason ?? (signal.aborted ? "cancelled" : null);
    await session.drop(reason ?? "failed");
    write({ error: scrub(reason ?? (error instanceof Error ? error.message : String(error)), session.apiKey, session.secret).slice(0, 400) });
  }
}
