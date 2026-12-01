// Unit tests for the Gemini turn guards (src/gemini-guards.ts) and the continuation wrapper
// (src/gemini-continue.ts). Usage: node test/gemini-guards.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "resident-gemini-guards-"));
await build({ entryPoints: ["src/gemini-guards.ts", "src/gemini-continue.ts"], bundle: true, platform: "node", format: "esm", outdir: dir, outExtension: { ".js": ".mjs" }, logLevel: "error" });
const { adultSignalIn, framingApplies, geminiGuardsOf, withFraming, withOutputFloor, FRAMING_NOTE } = await import(pathToFileURL(join(process.cwd(), dir, "gemini-guards.mjs")).href);
const { continuedPrompt, cutShort, withContinuation, MAX_CONTINUATIONS } = await import(pathToFileURL(join(process.cwd(), dir, "gemini-continue.mjs")).href);
rmSync(dir, { recursive: true, force: true });

let queue = Promise.resolve();
function test(name, fn) {
  queue = queue.then(async () => {
    try {
      await fn();
      console.log(`PASS ${name}`);
    } catch (error) {
      console.log(`FAIL ${name}: ${error.message}`);
      process.exitCode = 1;
    }
  });
}

const usage = (output) => ({
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: output, text: output, reasoning: 0 }
});
const prompt = [{ role: "user", content: [{ type: "text", text: "接着写" }] }];

// ---------- the settings, read from env ----------

test("guards come from their settings, and anything unparsable is off", () => {
  assert.deepEqual(geminiGuardsOf({}), { outputFloor: 0, continueOnCut: false, framing: false });
  assert.deepEqual(
    geminiGuardsOf({ GEMINI_OUTPUT_FLOOR: "8192", GEMINI_CONTINUE_ON_CUT: "on", GEMINI_FRAMING: "ON" }),
    { outputFloor: 8192, continueOnCut: true, framing: true });
  assert.deepEqual(
    geminiGuardsOf({ GEMINI_OUTPUT_FLOOR: "off", GEMINI_CONTINUE_ON_CUT: "yes", GEMINI_FRAMING: "" }),
    { outputFloor: 0, continueOnCut: false, framing: false });
});

// ---------- the output floor ----------

test("the floor only ever raises the budget, in the field the request already uses", () => {
  assert.deepEqual(withOutputFloor({}, 8192), { max_tokens: 8192 });
  assert.deepEqual(withOutputFloor({ max_tokens: 100 }, 8192), { max_tokens: 8192 });
  assert.deepEqual(withOutputFloor({ max_tokens: 16000 }, 8192), { max_tokens: 16000 });
  assert.deepEqual(withOutputFloor({ max_completion_tokens: 100 }, 8192), { max_completion_tokens: 8192 });
  const untouched = { max_tokens: 100 };
  assert.equal(withOutputFloor(untouched, 0), untouched);
});

// ---------- the adult gate and the framing note ----------

test("the gate only fires on explicit words, not on ordinary intimacy or daily talk", () => {
  assert.equal(adultSignalIn("今晚想和你做爱"), true);
  assert.equal(adultSignalIn("djb 来了"), true);
  assert.equal(adultSignalIn("CXSB"), true);
  assert.equal(adultSignalIn("we're writing a nsfw scene"), true);
  assert.equal(adultSignalIn("他慢慢解开扣子，低下头吻她的脖子"), false);
  assert.equal(adultSignalIn("明天开车去公司，顺路买杯咖啡"), false);
  assert.equal(adultSignalIn("故事的高潮在第三章"), false);
  assert.equal(adultSignalIn("今天的会开完了，晚上吃什么"), false);
  assert.equal(adultSignalIn("这个函数的裸指针有点危险"), false);
  assert.equal(adultSignalIn("the djbdns server"), false);
  assert.equal(framingApplies({ messages: [
    { role: "user", content: "在吗" },
    { role: "assistant", content: "在的，怎么了" },
    { role: "user", content: "想你了，抱抱亲亲" }
  ] }), false);
  assert.equal(framingApplies({ messages: [
    { role: "user", content: "继续" },
    { role: "assistant", content: "她咬着唇，小穴一阵阵收紧" }
  ] }), true);
});

test("the note is added after the system run, once, and never without messages", () => {
  const body = { messages: [
    { role: "system", content: "人设" },
    { role: "developer", content: "补充" },
    { role: "user", content: "你好" }
  ] };
  const framed = withFraming(body);
  assert.equal(framed.messages.length, 4);
  assert.equal(framed.messages[2].role, "system");
  assert.equal(framed.messages[2].content, FRAMING_NOTE);
  assert.equal(withFraming(framed), framed);
  const bare = { model: "m" };
  assert.equal(withFraming(bare), bare);
});

// ---------- what counts as cut ----------

test("a turn is cut when the route says so, never when it holds a tool call", () => {
  assert.equal(cutShort("content-filter", "", false), true);
  assert.equal(cutShort("content-filter", "写了一半", false), true);
  assert.equal(cutShort("length", "写了一半", false), true);
  assert.equal(cutShort("length", "", false), false);
  assert.equal(cutShort("other", "", false), true);
  assert.equal(cutShort("stop", "写完了", false), false);
  assert.equal(cutShort("content-filter", "", true), false);
  assert.equal(cutShort("tool-calls", "", true), false);
});

test("the continued prompt carries the words so far and asks from exactly there", () => {
  const next = continuedPrompt(prompt, "前半句，");
  assert.equal(next.length, 3);
  assert.deepEqual(next[1], { role: "assistant", content: [{ type: "text", text: "前半句，" }] });
  assert.match(next[2].content[0].text, /cut off/);
  const retry = continuedPrompt(prompt, "");
  assert.equal(retry.length, 2);
  assert.match(retry[1].content[0].text, /came back empty/);
});

// ---------- generate: stitching whole replies ----------

function generateModel(steps) {
  const calls = [];
  return {
    specificationVersion: "v4", provider: "stub", modelId: "stub-1", supportedUrls: {}, calls,
    async doGenerate(options) {
      calls.push(options);
      const step = steps[calls.length - 1];
      return {
        content: step.text ? [{ type: "text", text: step.text }] : [],
        finishReason: { unified: step.finish, raw: step.finish },
        usage: usage(step.text?.length ?? 0),
        warnings: []
      };
    },
    async doStream() { throw new Error("not used"); }
  };
}

test("an emptied reply is asked for again and the answer is what comes back", async () => {
  const inner = generateModel([{ text: "", finish: "content-filter" }, { text: "这回写出来了", finish: "stop" }]);
  const result = await withContinuation(inner).doGenerate({ prompt });
  assert.equal(inner.calls.length, 2);
  assert.deepEqual(result.content, [{ type: "text", text: "这回写出来了" }]);
  assert.equal(result.finishReason.unified, "stop");
});

test("a reply cut at length is continued from its own last words", async () => {
  const inner = generateModel([{ text: "她推开门，", finish: "length" }, { text: "走了进去。", finish: "stop" }]);
  const result = await withContinuation(inner).doGenerate({ prompt });
  assert.equal(inner.calls.length, 2);
  assert.deepEqual(inner.calls[1].prompt[1], { role: "assistant", content: [{ type: "text", text: "她推开门，" }] });
  assert.deepEqual(result.content, [{ type: "text", text: "她推开门，走了进去。" }]);
});

test("a finished reply and a tool turn are left exactly as they are", async () => {
  const done = generateModel([{ text: "写完了", finish: "stop" }]);
  const result = await withContinuation(done).doGenerate({ prompt });
  assert.equal(done.calls.length, 1);
  assert.deepEqual(result.content, [{ type: "text", text: "写完了" }]);
  const calls = [];
  const tooling = {
    specificationVersion: "v4", provider: "stub", modelId: "stub-1", supportedUrls: {},
    async doGenerate(options) {
      calls.push(options);
      return {
        content: [{ type: "tool-call", toolCallId: "c1", toolName: "look", input: "{}" }],
        finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage: usage(0), warnings: []
      };
    },
    async doStream() { throw new Error("not used"); }
  };
  await withContinuation(tooling).doGenerate({ prompt });
  assert.equal(calls.length, 1);
});

test("continuation gives up after the cap and delivers what it has", async () => {
  const inner = generateModel([
    { text: "一，", finish: "length" }, { text: "二，", finish: "length" },
    { text: "三，", finish: "length" }, { text: "四。", finish: "stop" }
  ]);
  const result = await withContinuation(inner).doGenerate({ prompt });
  assert.equal(inner.calls.length, 1 + MAX_CONTINUATIONS);
  assert.deepEqual(result.content, [{ type: "text", text: "一，二，三，" }]);
});

// ---------- stream: one reply out of several attempts ----------

function streamModel(attempts) {
  const calls = [];
  return {
    specificationVersion: "v4", provider: "stub", modelId: "stub-1", supportedUrls: {}, calls,
    async doGenerate() { throw new Error("not used"); },
    async doStream(options) {
      calls.push(options);
      const { id, text, finish } = attempts[calls.length - 1];
      const parts = [
        { type: "stream-start", warnings: [] },
        ...(text ? [
          { type: "text-start", id },
          { type: "text-delta", id, delta: text },
          { type: "text-end", id }
        ] : []),
        { type: "finish", finishReason: { unified: finish, raw: finish }, usage: usage(text?.length ?? 0) }
      ];
      return { stream: new ReadableStream({ start(c) { for (const part of parts) c.enqueue(part); c.close(); } }) };
    }
  };
}

async function collect(stream) {
  const parts = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return parts;
    parts.push(value);
  }
}

test("a streamed reply cut at length arrives as one block and one finish", async () => {
  const inner = streamModel([
    { id: "a", text: "前半句，", finish: "length" },
    { id: "b", text: "后半句。", finish: "stop" }
  ]);
  const { stream } = await withContinuation(inner).doStream({ prompt });
  const parts = await collect(stream);
  assert.equal(inner.calls.length, 2);
  assert.deepEqual(parts.map((p) => p.type), ["stream-start", "text-start", "text-delta", "text-delta", "text-end", "finish"]);
  assert.deepEqual(parts.filter((p) => p.type === "text-delta").map((p) => [p.id, p.delta]), [["a", "前半句，"], ["a", "后半句。"]]);
  assert.equal(parts.at(-1).finishReason.unified, "stop");
  assert.deepEqual(inner.calls[1].prompt[1], { role: "assistant", content: [{ type: "text", text: "前半句，" }] });
});

test("a streamed reply blocked empty is written again from scratch", async () => {
  const inner = streamModel([
    { id: "a", text: "", finish: "content-filter" },
    { id: "b", text: "这回写出来了", finish: "stop" }
  ]);
  const { stream } = await withContinuation(inner).doStream({ prompt });
  const parts = await collect(stream);
  assert.equal(inner.calls.length, 2);
  assert.deepEqual(parts.filter((p) => p.type === "text-delta").map((p) => p.delta), ["这回写出来了"]);
  assert.equal(parts.at(-1).finishReason.unified, "stop");
});

test("a healthy stream passes through untouched", async () => {
  const inner = streamModel([{ id: "a", text: "一切正常", finish: "stop" }]);
  const { stream } = await withContinuation(inner).doStream({ prompt });
  const parts = await collect(stream);
  assert.equal(inner.calls.length, 1);
  assert.deepEqual(parts.map((p) => p.type), ["stream-start", "text-start", "text-delta", "text-end", "finish"]);
});

await queue;
