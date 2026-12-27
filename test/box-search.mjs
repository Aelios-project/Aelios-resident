// A box helper's own web search in the place of the resident's: Claude Code's (acp-box/claude/run.mjs, transcript.mjs),
// and what the ACP helpers tell of theirs (acp-box/searches.mjs), up to the resident (src/claude-code.ts,
// src/kiro-box.ts). Usage: node test/box-search.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "resident-box-search-"));
const at = (path) => import(pathToFileURL(join(process.cwd(), path)).href);
const bundled = async (name) => {
  await build({ entryPoints: [`src/${name}.ts`], bundle: true, platform: "node", format: "esm", outfile: join(dir, `${name}.mjs`), logLevel: "error" });
  return at(join(dir, `${name}.mjs`));
};
const claude = await bundled("claude-code");
const acp = await bundled("kiro-box");
rmSync(dir, { recursive: true, force: true });
const claudeRun = await at("acp-box/claude/run.mjs");
const localServer = await at("acp-box/local.mjs");

async function step(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); } catch (error) { console.log(`FAIL ${name}: ${error.stack}`); process.exitCode = 1; }
}

await step("Claude Code searches the web itself: out of the reply's calls, told to the resident, and kept for the next turn", async () => {
  const local = await localServer.startLocal();
  try {
    const sent = [];
    const event = (value) => ({ type: "stream_event", parent_tool_use_id: null, event: value });
    const start = (id) => event({ type: "message_start", message: { id, role: "assistant", model: "claude-opus-5-5" } });
    const words = (index, text) => [
      event({ type: "content_block_start", index, content_block: { type: "text", text: "" } }),
      event({ type: "content_block_delta", index, delta: { type: "text_delta", text } }),
      event({ type: "content_block_stop", index })
    ];
    const use = (index, id, name) => [
      event({ type: "content_block_start", index, content_block: { type: "tool_use", id, name, input: {} } }),
      event({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: '{"query":"雨"}' } }),
      event({ type: "content_block_stop", index })
    ];
    const end = (stop_reason) => [event({ type: "message_delta", delta: { stop_reason }, usage: { output_tokens: 5 } }), event({ type: "message_stop" })];
    const entry = (type, uuid, content) => ({ type, uuid, message: { role: type, content } });
    let hookSaid = null;
    const fakeQuery = ({ options }) => {
      sent.push(options);
      const idle = () => new Promise((resolve) => options.abortController.signal.addEventListener("abort", resolve, { once: true }));
      if (!options.hooks) return (async function* () { await idle(); })();
      const store = (entries) => options.sessionStore.append({ sessionId: "s" }, entries);
      return (async function* () {
        await store([entry("user", "u1", [{ type: "text", text: "外面下雨吗" }]), entry("assistant", "a1", [{ type: "text", text: "我看看" }]), entry("assistant", "a2", [{ type: "tool_use", id: "srv1", name: "WebSearch", input: { query: "雨" } }])]);
        yield start("m1");
        yield* words(0, "我看看");
        yield* use(1, "srv1", "WebSearch");
        yield* end("tool_use");
        const [hook] = options.hooks.PostToolUse[0].hooks;
        hookSaid = await hook({ tool_name: "WebSearch", tool_input: { query: "雨" }, tool_response: { query: "雨", results: [{ tool_use_id: "srv1", content: [{ title: "天气", url: "https://w.example/a", snippet: "今天有雨" }] }, "有雨"], durationSeconds: 1 } });
        await store([entry("user", "u2", [{ type: "tool_result", tool_use_id: "srv1", content: "有雨" }]), { type: "attachment", uuid: "x1", attachment: {} }, entry("assistant", "a3", [{ type: "text", text: "在下" }]), entry("assistant", "a4", [{ type: "tool_use", id: "res1", name: "mcp__resident__memory_recall", input: {} }])]);
        yield start("m2");
        yield* words(0, "在下");
        yield* use(1, "res1", "mcp__resident__memory_recall");
        // Another search beside the resident's call, written down a moment later than it: the reply waits for it.
        yield* use(2, "srv2", "WebSearch");
        yield* end("tool_use");
        await new Promise((resolve) => setTimeout(resolve, 120));
        await store([entry("assistant", "a5", [{ type: "tool_use", id: "srv2", name: "WebSearch", input: { query: "风" } }])]);
        await idle();
      })();
    };
    const ctx = { base: local.base, credential: () => "tok", query: fakeQuery };
    const tool = (name) => ({ name, description: name, input_schema: { type: "object", properties: {} } });
    const out = [];
    const ask = (tools) => ({ model: "claude-opus-5-5", system: "sys", tools, ownSearch: true, history: [], prompt: [{ type: "text", text: "外面下雨吗" }] });
    await claudeRun.turn(ask([tool("memory_recall"), tool("web_search")]), (line) => out.push(line), new AbortController().signal, ctx);
    assert.deepEqual([sent[0].tools, sent[0].allowedTools], [["WebSearch"], ["mcp__resident", "WebSearch"]]);
    const run = [...claudeRun.runs.values()].at(-1);
    assert.deepEqual(run.tools.map((one) => one.name), ["memory_recall"], "one search, not two");
    const blocks = out.filter((line) => line.e?.type === "content_block_start").map((line) => [line.e.index, line.e.content_block.type, line.e.content_block.name]);
    assert.deepEqual(blocks, [[0, "text", undefined], [1, "text", undefined], [2, "tool_use", "memory_recall"]], "its own call is not the resident's to run");
    assert.ok(!JSON.stringify(out.filter((line) => line.e)).includes("WebSearch"));
    assert.deepEqual(out.filter((line) => line.searched), [{ searched: { query: "雨", results: "天气\nhttps://w.example/a\n今天有雨\n\n有雨" } }]);
    assert.match(hookSaid.hookSpecificOutput.additionalContext, /No list of sources/);
    assert.deepEqual([out.at(-1).done.prompt.map((one) => one.uuid), out.at(-1).done.reply.map((one) => one.uuid)], [["u1"], ["a1", "a2", "u2", "x1", "a3", "a4", "a5"]]);
    run.stop("test over");
    // A resident from before this keeps its own search.
    const before = sent.length;
    void claudeRun.turn({ ...ask([tool("web_search")]), ownSearch: undefined }, () => {}, AbortSignal.timeout(300), ctx).catch(() => {});
    for (let n = 0; n < 50 && sent.length === before; n += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(sent.pop().tools, []);
    assert.deepEqual([...claudeRun.runs.values()].at(-1).tools.map((one) => one.name), ["web_search"]);
    [...claudeRun.runs.values()].at(-1).stop("test over");
    // Where the resident may not search (WEB_SEARCH=off), Claude Code may not either.
    void claudeRun.turn(ask([tool("memory_recall")]), () => {}, AbortSignal.timeout(300), ctx).catch(() => {});
    for (let n = 0; n < 50 && sent.length < 2; n += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual([sent[1].tools, sent[1].allowedTools, sent[1].hooks], [[], ["mcp__resident"], undefined]);
    [...claudeRun.runs.values()].at(-1)?.stop("test over");
  } finally {
    local.server.close();
    local.server.closeAllConnections?.();
  }
});

await step("a helper's own web search is told to the resident, once when it starts and once with what it found", async () => {
  const { noteSearch } = await at("acp-box/searches.mjs");
  const open = new Map();
  const told = [];
  const see = (update) => noteSearch(update, open, (one) => told.push(one));
  see({ sessionUpdate: "tool_call", toolCallId: "r1", title: "Running: @resident/memory_recall", rawInput: { query: "猫" }, status: "completed", content: [{ content: { text: "橘色的" } }] });
  see({ sessionUpdate: "tool_call", toolCallId: "g1", title: "Searching files for rain", kind: "search", status: "completed" });
  assert.deepEqual(told, [], "the resident's tools and a search in files are not one");
  see({ sessionUpdate: "tool_call", toolCallId: "w1", title: "Searching the web for: 雨", kind: "search", rawInput: { query: "雨" } });
  see({ sessionUpdate: "tool_call_update", toolCallId: "w1", status: "in_progress" });
  see({ sessionUpdate: "tool_call_update", toolCallId: "w1", status: "completed", content: [{ type: "content", content: { type: "text", text: "今天有雨" } }] });
  see({ sessionUpdate: "tool_call", toolCallId: "w2", title: "web_search", status: "completed", rawOutput: { items: [] }, rawInput: { query: "风" } });
  assert.deepEqual(told, [{ query: "雨", results: "" }, { query: "雨", results: "今天有雨" }, { query: "风", results: "" }, { query: "风", results: '{"items":[]}' }]);
  assert.equal(open.size, 0);
  // As kiro-cli 3.14 and agy 1.5.21 send them: named beside the title, which may be the words searched for.
  told.length = 0;
  const kiroCall = { toolCallId: "k1", title: "Searching the web", kind: "search", rawInput: { query: "雨" }, _meta: { kiro: { toolName: "web_search" } } };
  const page = { title: "天气", url: "https://w.example/a", snippet: "今天有雨 ![](https://w.example/rain.png)", publishedDate: null, id: "1" };
  see({ ...kiroCall, sessionUpdate: "tool_call" });
  see({ ...kiroCall, _meta: undefined, sessionUpdate: "tool_call_update", status: "completed", rawOutput: { items: [{ Json: { results: [page, { title: "只有标题" }], totalResults: 2 } }] } });
  see({ ...kiroCall, toolCallId: "k2", sessionUpdate: "tool_call" });
  see({ ...kiroCall, toolCallId: "k2", sessionUpdate: "tool_call_update", status: "completed", rawOutput: { items: [{ Json: { results: [], totalResults: 0, message: "No results matched this query." } }] } });
  const agyCall = { toolCallId: "a1", name: "search_web", kind: "search", title: '"雨" on Web', rawInput: { query: "雨" } };
  see({ ...agyCall, sessionUpdate: "tool_call", status: "in_progress" });
  see({ ...agyCall, sessionUpdate: "tool_call_update", status: "completed" });
  see({ sessionUpdate: "tool_call", toolCallId: "a2", name: "run_command", title: "grep 'search the web' notes.txt", status: "completed", rawOutput: "x" });
  const start = { query: "雨", results: "" };
  assert.deepEqual(told, [start, { query: "雨", results: "天气\nhttps://w.example/a\n今天有雨 ![](https://w.example/rain.png)\n\n只有标题" }, start, start]);
  assert.equal(open.size, 0);
});

await step("what follows a helper's own search starts a new paragraph", async () => {
  const { Session } = await at("acp-box/session.mjs");
  const plug = { name: "kiro", ownSearch: true, credits: () => null };
  const session = new Session({ plug, turn: { helper: "kiro", model: "m", system: "s", key: "", ownSearch: true, tools: [{ name: "web_search" }] }, key: null, ctx: {} });
  const out = [];
  const update = (value) => session._update("session/update", { update: value });
  const say = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  const look = (id) => update({ sessionUpdate: "tool_call", toolCallId: id, title: "Searching the web", rawInput: { query: "雨" }, status: "completed", rawOutput: { items: [{ Json: { results: [{ title: "/tmp/rain.png" }] } }] } });
  session.collecting = true;
  void session._attach((line) => out.push(line), new AbortController().signal, null);
  const reply = session.reply;
  look("w0");
  for (const text of ["我看看", "。"]) say(text);
  look("w1");
  for (const text of ["\n", "\n在下", "，带伞"]) say(text);
  assert.deepEqual(out.filter((line) => line.text).map((line) => line.text), ["我看看", "。", "\n\n在下", "，带伞"]);
  assert.equal(reply.pictures.paths.size, 0, "a picture named in what it found is not one it drew");
  session.finish(null);
  session.dropped = true;
});

await step("a call written down after the reply ended stays with its result, for the next turn", async () => {
  const { turnEntries } = await at("acp-box/claude/transcript.mjs");
  const entry = (type, uuid, block) => ({ type, uuid, message: { role: type, content: [block] } });
  const chain = [entry("assistant", "a_ws", { type: "tool_use", id: "s", name: "WebSearch" }), entry("user", "u_r", { type: "tool_result", tool_use_id: "r" }), entry("user", "u_ws", { type: "tool_result", tool_use_id: "s" }), entry("assistant", "a_end", { type: "text", text: "好" })];
  const { prompt, reply } = turnEntries(chain);
  assert.deepEqual([prompt.map((one) => one.uuid), reply.map((one) => one.uuid)], [["a_ws", "u_r", "u_ws"], ["a_end"]]);
});

await step("Kiro and Codex search for a resident that takes word of it; agy as ever; none where searching is off", async () => {
  const { searchOf } = await at("acp-box/tools.mjs");
  const { fingerprintOf } = await at("acp-box/session.mjs");
  const plugs = Object.fromEntries(await Promise.all(["kiro", "codex", "agy"].map(async (name) => [name, (await at(`acp-box/plugs/${name}.mjs`)).default])));
  const tools = [{ name: "web_search" }, { name: "memory_recall" }];
  const seen = (plug, turn) => { const { search, leftOut } = searchOf(plugs[plug], turn); return [search, Boolean(leftOut?.has("web_search"))]; };
  for (const plug of ["kiro", "codex"]) {
    assert.deepEqual(seen(plug, { tools, ownSearch: true }), [true, true]);
    assert.deepEqual(seen(plug, { tools }), [false, false], "a resident from before keeps its own");
    assert.deepEqual(seen(plug, { tools: tools.slice(1), ownSearch: true }), [false, false]);
    assert.notEqual(fingerprintOf({ tools, ownSearch: true }, plugs[plug]), fingerprintOf({ tools: tools.slice(1), ownSearch: true }, plugs[plug]));
  }
  assert.deepEqual([seen("agy", { tools }), seen("agy", { tools: [] })], [[true, true], [false, true]]);
});

await step("what a helper found by itself reaches the resident, from either kind of box", async () => {
  const answer = (...lines) => new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  const request = { method: "POST", body: JSON.stringify({ model: "auto", stream: false, system: "S", messages: [{ role: "user", content: [{ type: "text", text: "外面下雨吗" }] }] }) };
  const searches = [{ searched: { query: "雨", results: "" } }, { searched: { query: "雨", results: "今天有雨" } }];
  const wanted = [{ query: "雨", results: "" }, { query: "雨", results: "今天有雨" }];
  let found = [];
  const searched = (one) => found.push(one);
  const reply = await (await acp.kiroFetch({ send: async () => answer(...searches, { text: "在下" }, { done: { credits: null } }), searched })("u", request)).json();
  assert.equal(reply.content[0].text, "在下");
  assert.deepEqual(found, wanted);
  found = [];
  const events = [
    { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "m", content: [], usage: {} } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "在下" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: {} },
    { type: "message_stop" }
  ].map((e) => ({ e }));
  const said = await (await claude.boxFetch({ send: async () => answer(...searches, ...events, { done: { prompt: [], reply: [] } }), searched })("u", request)).json();
  assert.equal(said.content[0].text, "在下");
  assert.deepEqual(found, wanted);
});
