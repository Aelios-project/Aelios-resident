// The 译 button's model call (src/voice-translate.ts): on the small model with thinking off, or through the real
// Aelios adapters on the work model with little thinking asked for and room left for what remains; a clear error
// when no translation came.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync("node_modules/.cache/voice-translate-");
const out = join(dir, "test.mjs");
await build({ stdin: { contents: 'export { aeliosModel } from "./src/via-aelios.ts"; export * from "./src/voice-translate.ts";', resolveDir: process.cwd(), loader: "ts" }, bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "error", external: ["ai"] });
const { aeliosModel, translateText, TRANSLATE_EFFORT, TRANSLATE_OUTPUT_TOKENS } = await import(pathToFileURL(resolve(out)).href);
rmSync(resolve(dir), { recursive: true, force: true });

// A model as the AI SDK sees it (Workers AI's, on the compressor path), keeping what each call was given.
function smallModel(text, calls) {
  return {
    specificationVersion: "v4", provider: "workers-ai", modelId: "@cf/zai-org/glm-4.7-flash", supportedUrls: {},
    async doGenerate(options) {
      calls.push(options);
      return { content: [{ type: "text", text }], finishReason: { unified: "stop", raw: "stop" }, usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } }, warnings: [] };
    },
    async doStream() { throw new Error("not used"); }
  };
}

const memory = { url: "https://memory.example", key: "fixture", namespace: "default", identity: "test" };
// What chatModel(name, { auxiliary: true, effort: TRANSLATE_EFFORT }) builds for a model through Aelios.
const modelOf = (id) => aeliosModel(memory, id, { auxiliary: true, thinking: { effort: TRANSLATE_EFFORT } });
const usage = { prompt_tokens: 40, completion_tokens: 1990, total_tokens: 2030, completion_tokens_details: { reasoning_tokens: 1990 } };
const chat = (content, finish = "stop") => Response.json({ id: "fixture", object: "chat.completion", created: 0, model: "gpt-5.5", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: finish }], usage });
const messages = (text) => Response.json({ id: "msg_fixture", type: "message", role: "assistant", model: "claude-opus-5", content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 40, output_tokens: 20 } });

let passed = 0;
async function test(name, run) {
  await run();
  passed += 1;
  console.log(`ok - ${name}`);
}

const realFetch = globalThis.fetch;
try {
  await test("the small model is asked with thinking off, and its tokens are told to the usage timeline", async () => {
    const calls = [];
    const steps = [];
    assert.equal(await translateText(smallModel("你好", calls), "こんにちは", { name: "@cf/zai-org/glm-4.7-flash", onStep: (step) => steps.push(step) }), "你好");
    assert.deepEqual(calls[0].providerOptions?.["workers-ai"], { chat_template_kwargs: { enable_thinking: false } });
    assert.equal(calls[0].maxOutputTokens, TRANSLATE_OUTPUT_TOKENS);
    const system = calls[0].prompt.find((message) => message.role === "system").content;
    assert.match(system, /^You are a translator\./);
    assert.doesNotMatch(system, /no_think/);
    assert.equal(steps.length, 1);
    await translateText(smallModel("你好", calls), "こんにちは", { name: "@cf/qwen/qwen3-30b-a3b-fp8" });
    assert.match(calls[1].prompt.find((message) => message.role === "system").content, /\/no_think$/, "Qwen3 is told not to think in its prompt");
  });

  await test("on the work model, a GPT reasoning model is asked for low effort, with room for its thinking, and a think block is left out", async () => {
    const requests = [];
    globalThis.fetch = async (url, init) => {
      requests.push({ url: String(url), body: JSON.parse(init.body), headers: new Headers(init.headers) });
      return chat("<think>敬語をどう訳すか</think>你好，今天也辛苦了。");
    };
    const steps = [];
    const translation = await translateText(modelOf("openai/gpt-5.5"), "こんにちは、今日もお疲れさま。", { onStep: (step) => steps.push(step) });
    assert.equal(translation, "你好，今天也辛苦了。");
    assert.equal(requests.length, 1);
    const [{ url, body, headers }] = requests;
    assert.equal(url, "https://memory.example/test/v1/chat/completions");
    assert.equal(body.reasoning_effort, "low");
    assert.ok((body.max_completion_tokens ?? body.max_tokens) >= TRANSLATE_OUTPUT_TOKENS, "the budget leaves room for thinking");
    assert.equal(headers.get("x-aelios-purpose"), "auxiliary", "outside the conversation: nothing recalled or recorded");
    assert.match(body.messages[0].content, /You are a translator\./);
    assert.equal(steps.length, 1, "the call's tokens are told to the usage timeline");
  });

  await test("on the work model, Claude is asked for low effort on the Messages route", async () => {
    let body;
    globalThis.fetch = async (url, init) => {
      assert.equal(String(url), "https://memory.example/test/v1/messages");
      body = JSON.parse(init.body);
      return messages("你好");
    };
    assert.equal(await translateText(modelOf("anthropic/claude-opus-5"), "こんにちは"), "你好");
    assert.equal(body.output_config?.effort, "low");
    assert.ok(body.max_tokens >= TRANSLATE_OUTPUT_TOKENS);
  });

  await test("a reply that ran out of room while thinking says so instead of coming back empty", async () => {
    globalThis.fetch = async () => chat("", "length");
    await assert.rejects(translateText(modelOf("openai/gpt-5.5"), "長い話"), /到了输出上限还没写出译文/);
    globalThis.fetch = async () => chat("<think>まだ考え中</think>");
    await assert.rejects(translateText(modelOf("openai/gpt-5.5"), "長い話"), /模型没有返回译文/);
  });

  await test("a model that takes too long gives a timeout the page can show", async () => {
    globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    });
    // AbortSignal.timeout's timer does not keep Node running by itself.
    const awake = setTimeout(() => {}, 5_000);
    try {
      await assert.rejects(translateText(modelOf("openai/gpt-5.5"), "長い話", { timeoutMs: 50 }), { message: "模型 1 秒内没有译完，请再试一次" });
    } finally {
      clearTimeout(awake);
    }
  });

  await test("a timeout is still a timeout when the abort comes back as a plain AbortError", async () => {
    globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("The operation was aborted"), { name: "AbortError" })), { once: true });
    });
    const awake = setTimeout(() => {}, 5_000);
    try {
      await assert.rejects(translateText(modelOf("openai/gpt-5.5"), "長い話", { timeoutMs: 50 }), { message: "模型 1 秒内没有译完，请再试一次" });
    } finally {
      clearTimeout(awake);
    }
  });

  await test("the output budget can be set per model", async () => {
    const calls = [];
    await translateText(smallModel("你好", calls), "こんにちは", { maxOutputTokens: 4000 });
    assert.equal(calls[0].maxOutputTokens, 4000);
  });
} finally {
  globalThis.fetch = realFetch;
}
console.log(`voice-translate: ${passed} passed`);
