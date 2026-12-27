// One Claude Code session for one turn of the resident's, through the official Claude Agent SDK signed in with the
// owner's own `claude setup-token` (kept on this machine, handed in by the box, never on the wire). The resident
// sends the whole conversation every turn, so a box that restarted carries on. A turn is
//   { model, system, effort?, thinking?, tools?, ownSearch?, history, prompt }, and its reply goes back as lines:
//     { "e": <a streamed Messages API event of the reply> } …
//     { "done": { "prompt": [entries], "reply": [entries] } }   the transcript entries Claude Code wrote for the prompt and its reply
//     { "error": "…" }                                          instead of done when the turn failed
//
// history is the conversation before the prompt, in order. An item is either { entries } (what this box wrote for
// that message on an earlier turn, sent back untouched so the request Claude Code makes matches the one before and
// the prompt cache keeps hitting) or { role, content } (a message the box never saw, written into the transcript).
//
// tools are the resident's (Messages API tool definitions). Claude Code sees them through the box's loopback MCP
// server (local.mjs), and its calls wait there: the reply streams back with its tool_use blocks and ends, the
// resident runs the tools itself, and its next turn, whose prompt is their tool_result blocks, answers the waiting
// calls. The same Claude Code then goes on. A box that no longer has that Claude Code (it restarted, or waited too
// long) tells the calls and their results as text instead. Of Claude Code's own tools only its web search is on, where
// the resident may search the web: Claude Code runs it itself, in the middle of a reply, and what it found goes back as
//     { "searched": { "query", "results" } }
// The others (commands, files) stay off, and so do settings files and every other MCP server. That stripping is why this is the SDK and not an ACP
// adapter (see docs/claude-box.md).

import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { callResult, lastLine, OWN_SEARCH, replyStream, searchesItself, settle, toolsFor, transcript, TOOL_SERVER } from "./transcript.mjs";
import { noteClaudeLimits } from "../quota.mjs";

// Claude Code keys a transcript by its working directory, so it is the same on every turn.
const CWD = process.env.BOX_CWD || join(homedir(), "chat");
// Only what Claude Code needs from the machine's own environment (and, on a developer's machine, its proxy).
const PASSED = ["HOME", "PATH", "LANG", "TZ", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"];
const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
// How long a turn that stopped at the resident's calls waits for their results before it stops.
const WAIT_MS = Number(process.env.BOX_WAIT_MS || 9 * 60_000);
// Claude Code's own limit on one call; above the wait, so the box is what gives up first.
const CALL_MS = WAIT_MS + 60_000;
// How long the end of a reply that stopped at calls waits for Claude Code to write it down.
const WRITTEN_MS = 5000;
// Claude Code steps on in one turn at most this many times (one request each), as a guard.
const MAX_STEPS = 40;
// Claude Code's search asks for a list of sources after every answer; this is a chat.
const IN_CHAT = "You are talking with them in a chat: say what you found the way you talk. No list of sources and no links unless they ask, whatever the search says.";
const FOUND_MAX = 12_000;
const UNANSWERED = { content: [{ type: "text", text: "No result came back for this call." }], isError: true };

// Running turns, by their MCP address (a random id, gone when the turn ends).
export const runs = new Map();
// Turns stopped at the resident's calls, by the id of each call.
const waiting = new Map();

/**
 * One Claude Code session for one turn of the resident's and the steps it takes with the resident's tools. Each reply
 * (one request of Claude Code's) goes to the /turn that is streaming at the time: the turn that started it, then each
 * turn that brought the results of the calls the reply before stopped at.
 */
class Run {
  constructor(tools, search = false) {
    this.id = randomUUID();
    // Any program on this machine can reach the loopback port, so the turn's MCP server also wants a key only its Claude Code has.
    this.secret = randomBytes(32).toString("hex");
    this.tools = tools;
    this.search = search;
    this.appended = [];
    // How much of it earlier replies have sent back already.
    this.sent = 0;
    // What it searched for and found, until a reply takes it along.
    this.found = [];
    this.abort = new AbortController();
    this.failure = null;
    this.ended = false;
    // The reply streaming now: { write, stream, from, resolve }.
    this.reply = null;
    // The calls the last reply stopped at, and per call the MCP request that waits for its result, or the result
    // that came before Claude Code asked.
    this.asked = [];
    this.parked = new Map();
    this.given = new Map();
    this.timer = null;
    this.config = null;
  }

  /** Streams the next reply to this /turn; settles when that reply ended (at calls, or at the end of the turn). */
  attach(write, signal) {
    return new Promise((resolve) => {
      const reply = { write, stream: replyStream((event) => write({ e: event })), from: this.sent, resolve };
      this.reply = reply;
      this.tell();
      // The resident gave up on the reply, while it streamed or before (while the turn was being set up): the turn stops.
      const cancel = () => this.reply === reply && this.stop("cancelled");
      if (signal.aborted) cancel();
      else signal.addEventListener("abort", cancel, { once: true });
    });
  }

  finish(failure) {
    const reply = this.reply;
    if (!reply) return;
    this.reply = null;
    reply.write(lastLine(reply.stream, failure, this.appended.slice(reply.from)));
    this.sent = this.appended.length;
    reply.resolve();
  }

  tell() {
    if (this.reply) for (const searched of this.found.splice(0)) this.reply.write({ searched });
  }

  /** Claude Code searched the web itself: what for, and what came of it, for the resident (it learns from searches). */
  async onSearched({ tool_input: asked, tool_response: answer }) {
    const results = (Array.isArray(answer?.results) ? answer.results : []).flatMap((part) =>
      typeof part === "string" ? [part] : (Array.isArray(part?.content) ? part.content : []).map((hit) => [hit?.title, hit?.url, hit?.snippet].filter(Boolean).join("\n")));
    this.found.push({ query: String(answer?.query ?? asked?.query ?? ""), results: results.join("\n\n").slice(0, FOUND_MAX) });
    this.tell();
    return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: IN_CHAT } };
  }

  event(event) {
    const reply = this.reply;
    if (!reply) {
      if (this.asked.length) this.stop("Claude Code moved on before the resident's tool results arrived");
      return;
    }
    reply.stream.event(event);
    if (event?.type === "message_stop" && reply.stream.calls && reply.stream.uses.length) void this.stopAt(reply);
  }

  /** The reply stopped at the resident's calls: once Claude Code wrote them down, it ends, and the turn waits. */
  async stopAt(reply) {
    const ids = reply.stream.uses.map((use) => use.id);
    const calls = [...ids, ...reply.stream.ownCalls];
    const until = Date.now() + WRITTEN_MS;
    while (!this.ended && !this.abort.signal.aborted && Date.now() < until && !calls.every((id) => this.wrote(id))) {
      await new Promise((done) => setTimeout(done, 20));
    }
    if (this.ended || this.abort.signal.aborted || this.reply !== reply) return;
    this.asked = reply.stream.uses;
    for (const id of ids) waiting.set(id, this);
    this.timer = setTimeout(() => this.stop("the resident's results did not come back"), WAIT_MS);
    this.finish(null);
  }

  wrote(id) {
    return this.appended.some(
      (entry) => entry?.type === "assistant" && Array.isArray(entry.message?.content) && entry.message.content.some((block) => block?.id === id)
    );
  }

  /** Whether this prompt answers the calls this turn waits on, and nothing else. */
  answers(prompt) {
    return !this.abort.signal.aborted && this.asked.length > 0 && prompt.every((block) => block?.type === "tool_result" && this.asked.some((use) => use.id === block.tool_use_id));
  }

  /** The resident's results: the waiting calls get them, and the next reply streams to this /turn. */
  go(prompt, write, signal) {
    clearTimeout(this.timer);
    const asked = this.asked;
    this.asked = [];
    for (const use of asked) waiting.delete(use.id);
    const replied = this.attach(write, signal);
    for (const use of asked) {
      const block = prompt.find((item) => item.tool_use_id === use.id);
      this.answer(use.id, block ? callResult(block) : UNANSWERED);
    }
    return replied;
  }

  answer(id, result) {
    const call = this.parked.get(id);
    if (call) {
      this.parked.delete(id);
      call(result);
    } else this.given.set(id, result);
  }

  /** A call Claude Code makes (an MCP tools/call): its result, once the resident has sent it. */
  call(params, signal) {
    let id = params?._meta?.["claudecode/toolUseId"];
    // Claude Code sends the id of the call along; without it, the call is the first one not asked for yet.
    if (typeof id !== "string") id = [...this.given.keys(), ...this.asked.map((use) => use.id)].find((one) => !this.parked.has(one)) ?? randomUUID();
    const result = this.given.get(id);
    if (result) {
      this.given.delete(id);
      return Promise.resolve(result);
    }
    if (this.ended || this.abort.signal.aborted) return Promise.resolve(UNANSWERED);
    if (signal?.aborted) {
      this.stop("Claude Code dropped the tool call");
      return Promise.resolve(UNANSWERED);
    }
    return new Promise((resolve) => {
      const onAbort = () => {
        if (this.parked.get(id) !== finish) return;
        this.parked.delete(id);
        resolve(UNANSWERED);
        this.stop("Claude Code dropped the tool call");
      };
      const finish = (value) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(value);
      };
      this.parked.set(id, finish);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  stop(reason) {
    if (this.ended) return;
    this.failure ??= reason;
    clearTimeout(this.timer);
    for (const use of this.asked) if (waiting.get(use.id) === this) waiting.delete(use.id);
    this.asked = [];
    this.abort.abort();
  }

  /** Claude Code is done: the reply streaming now (if any) ends, and nothing of the turn stays. */
  async close() {
    this.ended = true;
    clearTimeout(this.timer);
    for (const use of this.asked) if (waiting.get(use.id) === this) waiting.delete(use.id);
    for (const call of this.parked.values()) call(UNANSWERED);
    this.parked.clear();
    runs.delete(this.id);
    this.finish(this.failure);
    if (this.config) {
      const dir = this.config;
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      // Claude Code stopped halfway still writes a few lines (her last words among them) on its way out: removed
      // again once it is gone.
      setTimeout(() => void rm(dir, { recursive: true, force: true }).catch(() => {}), 10_000).unref();
    }
  }

  async start(body, write, signal, ctx) {
    const { model, system, effort, thinking, history, prompt } = body;
    const login = ctx.credential();
    const sessionId = randomUUID();
    const settled = settle(transcript(history, { sessionId, model, cwd: CWD }), prompt);
    const entries = settled.entries;
    const store = {
      load: async (key) => (key.sessionId === sessionId && !key.subpath ? entries : null),
      append: async (key, batch) => {
        if (!key.subpath) this.appended.push(...batch);
      }
    };
    // A config directory of its own for each turn, removed after: nothing of hers stays on the disk.
    this.config = await mkdtemp(join(tmpdir(), "box-"));
    const env = {
      ...Object.fromEntries(PASSED.filter((name) => process.env[name]).map((name) => [name, process.env[name]])),
      CLAUDE_CONFIG_DIR: this.config,
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
      // The resident's tools are always in the request as they are, never behind a search for them.
      ENABLE_TOOL_SEARCH: "false",
      ...(login ? { CLAUDE_CODE_OAUTH_TOKEN: login } : {})
    };
    runs.set(this.id, this);
    const replied = this.attach(write, signal);
    // Cancelled while it was being set up: no Claude Code at all.
    if (this.abort.signal.aborted) {
      void this.close();
      return replied;
    }
    await mkdir(CWD, { recursive: true });
    const query = ctx.query ?? (await import("@anthropic-ai/claude-agent-sdk")).query;
    const options = {
      ...(entries.length ? { resume: sessionId } : {}),
      sessionStore: store,
      sessionStoreFlush: "eager",
      cwd: CWD,
      model,
      tools: this.search ? [OWN_SEARCH] : [],
      // These run without asking; there are no others.
      allowedTools: [...(this.tools.length ? [`mcp__${TOOL_SERVER}`] : []), ...(this.search ? [OWN_SEARCH] : [])],
      ...(this.search ? { hooks: { PostToolUse: [{ matcher: OWN_SEARCH, hooks: [(input) => this.onSearched(input)] }] } } : {}),
      mcpServers: this.tools.length
        ? {
            [TOOL_SERVER]: {
              type: "http",
              url: `${ctx.base()}/mcp/${this.id}`,
              headers: { authorization: `Bearer ${this.secret}` },
              alwaysLoad: true,
              timeout: CALL_MS
            }
          }
        : {},
      strictMcpConfig: true,
      settingSources: [],
      verbatimPrompts: true,
      systemPrompt: { type: "custom", prompt: system, snapshot: false },
      title: "resident",
      includePartialMessages: true,
      maxTurns: MAX_STEPS,
      ...(EFFORTS.has(effort) ? { effort } : {}),
      ...(thinking === "summarized" ? { thinking: { type: "adaptive", display: "summarized" } } : {}),
      env,
      abortController: this.abort
    };
    const told = settled.prompt;
    void this.pump(() =>
      query({
        prompt: (async function* () {
          yield { type: "user", message: { role: "user", content: told }, parent_tool_use_id: null, session_id: "" };
        })(),
        options
      })
    );
    return replied;
  }

  /** Runs Claude Code to the end of the turn, each reply to the /turn streaming at the time. */
  async pump(open) {
    try {
      for await (const message of open()) {
        if (message.type === "stream_event" && !message.parent_tool_use_id) this.event(message.event);
        // The plan's windows, from the answer's own headers: what the usage page shows for Claude (quota.mjs).
        else if (message.type === "rate_limit_event") noteClaudeLimits(message.rate_limit_info);
        else if (message.type === "result" && message.is_error) {
          this.failure ??= String(message.errors?.join("; ") || message.result || message.subtype || "the turn failed").slice(0, 500);
        }
      }
    } catch (error) {
      this.failure ??= this.abort.signal.aborted ? "cancelled" : String(error?.message ?? error).slice(0, 500);
    } finally {
      await this.close();
    }
  }
}

/** A turn: the results a running turn waits on, or a new turn. Settles when its reply has ended. */
export async function turn(body, write, signal, ctx) {
  const { model, system, tools = [], history = [], prompt } = body ?? {};
  if (!Array.isArray(prompt) || !prompt.length) throw new Error("no prompt");
  const run = waiting.get(prompt[0]?.tool_use_id);
  if (run?.answers(prompt)) return run.go(prompt, write, signal);
  // A turn that waits on some of these calls but is not answered by this prompt waits for nothing now.
  for (const block of prompt) waiting.get(block?.tool_use_id)?.stop("its calls were answered another way");
  if (typeof model !== "string" || !model) throw new Error("no model");
  if (typeof system !== "string") throw new Error("no system prompt");
  if (!Array.isArray(history)) throw new Error("history is not a list");
  if (!Array.isArray(tools)) throw new Error("tools is not a list");
  const search = searchesItself(body);
  return new Run(toolsFor(tools, search), search).start(body, write, signal, ctx);
}

