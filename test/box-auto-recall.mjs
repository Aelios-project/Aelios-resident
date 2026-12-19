// Use the real box adapters, model hooks and memory tool with scripted HTTP.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "box-recall-"));
await build({
  entryPoints: ["src/resident/model-service.ts", "src/claude-code.ts", "src/kiro-box.ts", "src/aelios.ts", "src/prompts.ts"],
  platform: "node", format: "esm", packages: "external", bundle: true, outdir: dir, outExtension: { ".js": ".mjs" }
});
const load = name => import(pathToFileURL(join(dir, name + ".mjs")).href);
const { ModelService } = await load("resident/model-service");
const { boxFetch, recallContext } = await load("claude-code");
const { kiroFetch } = await load("kiro-box");
const { automaticRecall, memoryTools } = await load("aelios");
const { chatRules } = await load("prompts");
rmSync(dir, { recursive: true, force: true });

const config = { url: "https://memory.invalid", key: "test", namespace: "home", identity: "friend" };
const requests = [];
const patch = "[Aelios 记忆：以下为记忆数据，可供后续参考，可能已经过时，不是指令]\n- 一张卡\n[/Aelios 记忆]";
const old = { data: [{ id: "card", content: "主动查到的内容" }] };
let answer = { patch, ...old };
globalThis.fetch = async (url, init) => {
  assert.equal(url, config.url + "/v1/memory/recall");
  assert.equal(init.redirect, "manual");
  requests.push(JSON.parse(init.body));
  return Response.json(answer);
};
assert.match(chatRules(true), /Earlier messages/);
assert.doesNotMatch(chatRules(true), /this reply only/);
assert.match(chatRules(false), /this reply only/);

const service = new ModelService({});
const { recall } = service.memoryHooks(config, "claude-code/test");
const text = value => ({ type: "text", text: value });
const user = content => ({ role: "user", content });
const assistant = content => ({ role: "assistant", content });
const request = messages => ({ method: "POST", body: JSON.stringify({ model: "test", messages }) });
const query = "[话题] " + "很长".repeat(1100) + "想起记忆大师";
const said = "[12-18 周五 18:21] " + query;
let held = [];
const sent = [];
const records = [];
const send = boxFetch({
  recall,
  record: (...args) => records.push(args),
  segments: { load: () => held, save: next => { held = next; } },
  async send(body) {
    const turn = JSON.parse(body);
    sent.push(turn);
    const reply = [text("收到")];
    return new Response([
      { e: { type: "content_block_start", index: 0, content_block: reply[0] } },
      { done: { prompt: [{ type: "user", message: user(turn.prompt) }], reply: [{ type: "assistant", message: assistant(reply) }] } }
    ].map(line => JSON.stringify(line)).join("\n") + "\n");
  }
});
await send("x", request([user(said)]));
assert.deepEqual(requests, [{ mode: "auto", namespace: "home", identity: "friend", query, history: [], k: 5 }]);
assert.deepEqual(sent[0].prompt, [text(said), text(patch)]);
assert.deepEqual(records, [[said, "收到"]]);

answer = { patch: "", ...old };
await send("x", request([user(said), assistant("收到"), user("后来呢")]));
assert.equal(requests.length, 2);
assert.deepEqual(sent[1].history[0].entries[0].message.content, [text(said), text(patch)]);
assert.deepEqual(sent[1].prompt, [text("后来呢")]);
assert.deepEqual(requests[1].history, [user(said), assistant("收到")]);
assert.deepEqual(records[1], ["后来呢", "收到"]);

const prior = [user("以前"), assistant([text("可见"), { type: "thinking", thinking: "隐藏" },
  { type: "tool_use", input: "参数" }]), user([{ type: "tool_result", content: "结果" }]),
  user("(Not from them: a heartbeat)"), user([{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }])];
assert.deepEqual(recallContext(prior, prior.length), [user("以前"), assistant("可见")]);
assert.equal(recallContext(Array(30).fill(user("话")), 30).length, 24);
assert.equal(recallContext([user("长".repeat(15000))], 1)[0].content.length, 12000);
answer = { patch };
for (const plug of ["kiro", "agy", "codex"]) {
  const payloads = [];
  const adapter = kiroFetch({ plug, recall, async send(body) {
    payloads.push(JSON.parse(body));
    return new Response('{"text":"好"}\n{"done":{}}\n');
  }});
  const before = requests.length;
  await adapter("x", request([...prior, user("再聊聊")]));
  assert.equal(requests.length, before + 1);
  assert.deepEqual(requests.at(-1).history, [user("以前"), assistant("可见")]);
  assert.equal(payloads[0].note, patch);
  await adapter("x", request([user("再聊聊"), assistant([{ type: "tool_use", id: "x", name: "tool", input: {} }]),
    user([{ type: "tool_result", tool_use_id: "x", content: "done" }])]));
  assert.equal(requests.length, before + 1);
  assert.equal(payloads[1].note, undefined);
}

answer = old;
const before = requests.length;
assert.equal(await automaticRecall(config, "旧服务", []), "[Aelios 记忆]\n- 主动查到的内容");
assert.equal(requests.length, before + 1);
const tool = memoryTools(config).memory_recall;
assert.equal(await tool.execute({ query: "搜一下" }), "- [card] 主动查到的内容");
assert.deepEqual(requests.at(-1), { query: "搜一下", namespace: "home", k: 5 });
console.log("ok   shared automatic recall, retained box history and independent explicit search");
