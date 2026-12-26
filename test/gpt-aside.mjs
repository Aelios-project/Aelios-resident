// Exercise the actual stream transform and web projection, without a Worker.
import assert from "node:assert/strict";
import { build } from "esbuild";
const compiled = await build({
  stdin: { contents: `export { splitAside, spokenIn, withAside, withoutAsides, tellNotNow, withoutNotNow } from './src/gpt-aside'; export { isGptChat, thinksUnseen } from './src/gpt-run';
    export { activityOf } from './src/web/history'; export { boxMessages } from './src/kiro-messages';`, resolveDir: process.cwd(), loader: "ts" },
  bundle: true, platform: "node", format: "esm", write: false
});
const { splitAside, spokenIn, withAside, withoutAsides, tellNotNow, withoutNotNow, isGptChat, thinksUnseen, activityOf, boxMessages } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString("base64")}`);
for (const model of ["openai/gpt-4o", "openai/gpt-5-chat-latest", "openai/gpt-6.3-astra", "chatgpt/gpt-5", "codex/gpt-5.6", "openrouter/openai/gpt-5.6:floor", "custom-x/[pool]GPT5.6-sol", "custom-x/gpt-5-6-sol"]) assert.ok(isGptChat(model), model);
for (const model of ["openai/whisper", "openai/gpt-image-1", "custom-x/gpt-4o-realtime-preview", "custom-gpt-5.6/deepseek-chat", "custom-x/notgpt-5", "google/gemini-3-pro", "anthropic/claude-opus-5-5", "kiro/auto"]) assert.ok(!isGptChat(model), model);
for (const model of ["openai/gpt-5.6-sol", "openai/o3", "openrouter/openai/o4-mini", "chatgpt/gpt-6.3-astra", "custom-x/GPT5.6", "codex/default", "kiro/gpt-5.6", "agy/gpt-oss-120b"]) assert.ok(thinksUnseen(model), model);
for (const model of ["custom-openai/deepseek-chat", "custom-gpt-5.6/k3.2-flash", "google/gemini-3-pro", "custom-kc/k3.2-flash", "claude-code/claude-opus-5-6", "kiro/auto"]) assert.ok(!thinksUnseen(model), model);

const delta = text => ({ type: "text-delta", id: "t", text });
const end = { type: "text-end", id: "t" };
const call = { type: "tool-call", toolCallId: "call", toolName: "test", input: {} };
const native = { type: "reasoning-delta", id: "r", text: "Planning pixel-art layout", providerMetadata: { openai: { reasoningEncryptedContent: "SEALED" } } };
async function run(chunks) {
  const display = {};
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
// Each block of words may open with one: a word, a tool, then the reply it meant.
const begin = { type: "text-start", id: "t" };
const later = await run([begin, "我看看。", end, call, { type: "finish-step" }, begin, ..."<aside>早想查了。</aside>明天下雨。", end]);
assert.deepEqual([later.text, later.display.aside], ["我看看。明天下雨。", "早想查了。"]);
const both = await run([begin, "<aside>甲</aside>一。", end, call, begin, ..."<aside>乙</aside>二。", end]);
assert.deepEqual([both.text, both.display.aside], ["一。二。", "甲\n\n乙"]);
assert.ok(both.frames.every(([a]) => a === undefined || a.startsWith("甲")), "the first stays while the second is written");
const broken = await run([begin, "<aside>甲</aside>一。", end, begin, "<aside>没写完", end]);
assert.deepEqual([broken.text, broken.display.aside], ["一。没写完", "甲"]);
// Kept as part of the reply: before its first words, once, and never where the words are shown.
const reply = { id: "r", role: "assistant", metadata: { at: 1, aside: "想你" }, parts: [{ type: "step-start" }, { type: "text", text: "回来了。" }, { type: "text", text: "真的。" }] };
const kept = withAside(reply);
assert.deepEqual(kept.parts.map(p => p.text), [undefined, "<aside>想你</aside>回来了。", "真的。"]);
assert.equal(withAside(kept), null);
assert.equal(withAside({ ...reply, metadata: { at: 1 } }), null);
assert.equal(withAside({ ...reply, parts: [] }), null);
assert.equal(spokenIn(kept.parts[1].text), "回来了。");
assert.equal(spokenIn("侧栏：<aside>目录</aside>"), "侧栏：<aside>目录</aside>");
const history = [{ role: "user", content: "<aside>她写的</aside>" }, { role: "assistant", content: kept.parts.slice(1) }, { role: "assistant", content: "<aside>甲</aside>乙" }];
assert.deepEqual(withoutAsides(history).map(m => typeof m.content === "string" ? m.content : m.content.map(p => p.text).join("")), ["<aside>她写的</aside>", "回来了。真的。", "乙"]);
const line = "\n\n<aside-reminder>You are on a voice call now. Don't write an aside.</aside-reminder>";
assert.deepEqual(tellNotNow([{ role: "user", content: "喂" }], "on a voice call"), [{ role: "user", content: "喂" + line }]);
assert.equal(withoutNotNow("喂\n" + line), "喂");
// The box goes by the words that are kept: the line does not make it start its session over.
const marks = async (content) => (await boxMessages([{ role: "user", content }])).map(m => m.mark);
assert.deepEqual(await marks([{ type: "text", text: "喂" }, { type: "text", text: line }]), await marks("喂"));
assert.notDeepEqual(await marks("喂"), await marks("喂？"));
assert.deepEqual(activityOf([], (await run(["<aside>  </aside>OK", end])).display), []);
console.log("PASS GPT names, every tag split, live output, no tag flash, tools, later blocks, malformed input, abort and flush");
