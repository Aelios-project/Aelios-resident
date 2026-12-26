// Exercise the actual stream transform and web projection, including legacy timestamps, without a Worker.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
const compiled = await build({
  stdin: { contents: `export { splitAside } from './src/gpt-aside'; export { isGptChat } from './src/gpt-run';
    export { activityOf, historyActivity } from './src/web/history';`, resolveDir: process.cwd(), loader: "ts" },
  bundle: true, platform: "node", format: "esm", write: false
});
const { splitAside, isGptChat, activityOf, historyActivity } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString("base64")}`);
for (const model of ["openai/gpt-4o", "openai/gpt-5-chat-latest", "openai/gpt-6.3-astra", "chatgpt/gpt-5", "codex/gpt-5.6", "openrouter/openai/gpt-5.6:floor", "custom-x/[pool]GPT5.6-sol", "custom-x/gpt-5-6-sol"]) assert.ok(isGptChat(model), model);
for (const model of ["openai/whisper", "openai/gpt-image-1", "custom-x/gpt-4o-realtime-preview", "custom-gpt-5.6/deepseek-chat", "custom-x/notgpt-5", "google/gemini-3-pro", "anthropic/claude-opus-5-5", "kiro/auto"]) assert.ok(!isGptChat(model), model);

const delta = text => ({ type: "text-delta", id: "t", text });
const end = { type: "text-end", id: "t" };
const call = { type: "tool-call", toolCallId: "call", toolName: "test", input: {} };
const native = { type: "reasoning-delta", id: "r", text: "Planning pixel-art layout", providerMetadata: { openai: { reasoningEncryptedContent: "SEALED" } } };
async function run(chunks) {
  const display = { gpt: true };
  const stream = splitAside(display)({});
  const writer = stream.writable.getWriter();
  const out = [], frames = [];
  const read = stream.readable.pipeTo(new WritableStream({ write: part => { out.push(part); } }));
  for (const part of chunks) {
    await writer.write(typeof part === "string" ? delta(part) : part);
    frames.push([display.aside, out.map(p => p.type === "text-delta" ? p.text : "").join("")]);
  }
  await writer.close();
  await read;
  return { frames, display, out, text: out.filter(p => p.type === "text-delta").map(p => p.text).join("") };
}
const whole = "  \n<aside>心里 1 < 2。</aside>正文<aside>这里保留</aside>";
for (let i = 0; i <= whole.length; i++) {
  const got = await run([whole.slice(0, i), whole.slice(i), end]);
  assert.equal(got.display.aside, "心里 1 < 2。");
  assert.equal(got.text, "正文<aside>这里保留</aside>");
}
const live = await run([native, ..."<aside>甲乙</aside>收到", end]);
assert.equal(live.out[0], native);
assert.deepEqual(live.frames.slice(8, 11), [["甲", ""], ["甲乙", ""], ["甲乙", ""]]);
assert.ok(live.frames.every(([a, t]) => !/[<>]/.test((a || "") + t)));
assert.deepEqual(live.frames.at(-3), ["甲乙", "收"]);
assert.equal((await run(["直", "接", end])).frames[0][1], "直");
for (const raw of ["```html\n<aside>示例</aside>\n```", "正文<aside>示例</aside>", "<aside class='a'>HTML</aside>", "<asparagus>"]) assert.equal((await run([...raw, end])).text, raw);
for (const stop of [end, call, { type: "abort" }, { type: "error" }, { type: "finish-step" }, null]) {
  const got = await run(["<aside>漏了结束标签\n正常回复", "</as", ...(stop ? [stop] : [])]);
  assert.equal(got.text, "漏了结束标签\n正常回复");
  assert.equal(got.display.aside, undefined);
  if (stop) assert.equal(got.out.at(-1), stop);
}
const after = await run([call, { type: "finish-step" }, "<aside>先想想</aside>结果", end, call, "<aside>正文</aside>", end]);
assert.equal(after.text, "结果<aside>正文</aside>");
assert.equal(after.display.aside, "先想想");
assert.deepEqual(activityOf([native, { type: "reasoning", text: "summary" }], (await run(["<aside>  </aside>OK", end])).display), []);
console.log("PASS GPT names, every tag split, live output, no tag flash, tools, malformed input, abort and flush");

const db = new DatabaseSync(":memory:");
const sql = (strings, ...values) => db.prepare(strings.join("?")).all(...values);
const old = [10, 20, 30, 40, 50].map(at => ({ role: "assistant", metadata: { at }, parts: [{ type: "reasoning", text: "summary" }] }));
old[4].metadata.gpt = false;
old.push({ ...old[0], metadata: null });
assert.ok(old.map(historyActivity(sql, old)).every(a => a.length === 1));
db.exec(`CREATE TABLE res_usage (at INTEGER, model TEXT, kind TEXT, step INTEGER);
  INSERT INTO res_usage VALUES (11,'openai/gpt-5','trial',0), (12,'deepseek/r1','chat',0), (23,'chatgpt/gpt-5','chat',0),
    (42,'custom-x/gpt-5.4','chat',0), (51,'openai/gpt-5','chat',0)`);
assert.deepEqual(old.map(historyActivity(sql, old)).map(a => a.length), [1, 0, 1, 0, 1, 1]);
db.close();
console.log("PASS legacy GPT summaries use the right turn, never the current model or an auxiliary call");
