// OpenAI's own GPT on the Responses API, in pro mode and on flex (src/gpt-run.ts) through the real AI SDK adapters, with synthetic answers. No network.
// Usage: node test/gpt-run.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { generateText, streamText, jsonSchema, stepCountIs, tool } from "ai";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync("node_modules/.cache/gpt-run-");
const out = join(dir, "test.mjs");
await build({ stdin: { contents: 'export { aeliosModel } from "./src/via-aelios.ts"; export * from "./src/gpt-run.ts"; export { entryOf } from "./src/usage.ts";', resolveDir: process.cwd(), loader: "ts" }, bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "error" });
const { aeliosModel, gptOnResponses, gptRunFor, gptRunOf, forgetHeld, entryOf } = await import(pathToFileURL(resolve(out)).href);
rmSync(resolve(dir), { recursive: true, force: true });

const memory = { url: "https://memory.example", key: "fixture", namespace: "default", identity: "test" };
const CHAT = "https://memory.example/test/v1/chat/completions";
const RESPONSES = "https://memory.example/test/v1/responses";
const SOL = "openai/gpt-5.6-sol";
const both = { pro: true, flex: true };

// ---- which models take what ----
assert.deepEqual(gptRunOf({ GPT_PRO: " ON ", GPT_FLEX: "off" }), { pro: true, flex: false });
assert.deepEqual(gptRunOf({}), { pro: false, flex: false });
for (const [id, pro, flex] of [
  [SOL, true, true], ["openai/gpt-5.6-luna", true, true], ["openai/gpt-6-astra", true, true], ["openai/gpt-6.1-terra-2026-09-01", true, true],
  ["openai/gpt-6.2-sol", true, false], ["openai/gpt-6.3-astra", false, false], ["openai/gpt-7-sol", false, false],
  ["openai/gpt-5.5", false, true], ["openai/gpt-5.5-pro", false, true], ["openai/gpt-5.4-mini", false, true],
  ["openai/gpt-5-chat-latest", false, false], ["openai/gpt-4.1", false, false],
  ["chatgpt/gpt-5.6-sol", false, false], ["openrouter/openai/gpt-5.6-sol", false, false], ["custom-x/gpt-5.6-sol", false, false], ["anthropic/claude-opus-5.6", false, false]
]) assert.deepEqual(gptRunFor(id, both), { pro, flex }, id);
assert.deepEqual(gptRunFor(SOL, { pro: false, flex: false }), { pro: false, flex: false }, "only what was asked for");
for (const [id, on] of [[SOL, true], ["openai/gpt-6.3-astra", true], ["openai/gpt-7-sol", true], ["openai/gpt-5.5", true], ["openai/gpt-5.4-mini", true], ["openai/gpt-5.2", false], ["openai/gpt-4.1", false],
  ["openai/gpt-6-chat", false], ["chatgpt/gpt-6.3-astra", false], ["custom-x/gpt-5.6-sol", false], ["openrouter/openai/gpt-6.1-sol", false]]) {
  assert.equal(gptOnResponses(id), on, id);
  assert.equal(aeliosModel(memory, id).provider === "aelios.responses", on, id);
}
console.log("PASS GPT-5.4 and later go on the Responses API, and pro and flex only to the models that take them");

// ---- answers ----
const usage = { input_tokens: 13_500, input_tokens_details: { cached_tokens: 5_700, cache_write_tokens: 0 }, output_tokens: 290, output_tokens_details: { reasoning_tokens: 200 }, total_tokens: 13_790 };
const thought = { id: "rs_1", type: "reasoning", summary: [{ type: "summary_text", text: "Weighed it." }], encrypted_content: "SEALED" };
const call = { id: "fc_1", type: "function_call", call_id: "call_1", name: "ping", arguments: '{"value":1}', status: "completed" };
const words = { id: "msg_1", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "OK", annotations: [] }] };
function responsesAnswer(stream, items, tier = "flex") {
  const response = { id: "resp_1", object: "response", created_at: 0, model: "gpt-5.6-sol", status: "completed", service_tier: tier, output: items, usage, error: null, incomplete_details: null };
  if (!stream) return Response.json(response);
  const events = [{ type: "response.created", response: { ...response, status: "in_progress", output: [], usage: null } }];
  items.forEach((item, output_index) => {
    events.push({ type: "response.output_item.added", output_index, item: item.type === "message" ? { ...item, content: [] } : item.type === "reasoning" ? { ...item, summary: [], encrypted_content: "" } : { ...item, arguments: "" } });
    if (item.type === "reasoning") events.push({ type: "response.reasoning_summary_part.added", item_id: item.id, output_index, summary_index: 0, part: { type: "summary_text", text: "" } }, { type: "response.reasoning_summary_text.delta", item_id: item.id, output_index, summary_index: 0, delta: "Weighed it." });
    if (item.type === "message") events.push({ type: "response.output_text.delta", item_id: item.id, output_index, content_index: 0, delta: "OK" });
    events.push({ type: "response.output_item.done", output_index, item });
  });
  events.push({ type: "response.completed", response });
  return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}
const chatAnswer = () => Response.json({ id: "c", object: "chat.completion", created: 0, model: "gpt-5.6-sol", choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } });
const refusal = (status, error, headers) => Response.json({ error: { type: "invalid_request_error", ...error } }, { status, headers });

const realFetch = globalThis.fetch;
/** Runs `work` with each request answered by `answer(body, how many before it)`; returns what was sent. */
async function sending(answer, work) {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push({ url: String(url), body, headers: new Headers(init.headers) });
    return answer(body, sent.length - 1);
  };
  return { result: await work(), sent };
}
const tools = { ping: tool({ inputSchema: jsonSchema({ type: "object", properties: { value: { type: "number" }, note: { type: "string" } }, required: ["value"] }), execute: async () => "pong" }) };
// The adapter's warnings end up in the Worker's log.
const warned = [];
globalThis.AI_SDK_LOG_WARNINGS = ({ warnings }) => warned.push(...warnings);
const earlier = [
  { role: "user", content: "早" },
  // Another model's thinking, and what is left of GPT's own once a turn is stored (Agents takes the sealed part off).
  { role: "assistant", content: [{ type: "reasoning", text: "old thought", providerOptions: { anthropic: { signature: "sig" } } }, { type: "text", text: "早呀" }] },
  { role: "assistant", content: [{ type: "reasoning", text: "old thought" }] }
];

try {
  // ---- a turn with a tool, in pro mode on flex ----
  for (const stream of [false, true]) {
    forgetHeld();
    let reported = null;
    const model = aeliosModel(memory, SOL, { gpt: both, thinking: { effort: () => "high" }, report: (status) => (reported = status), redo: () => "again-1" });
    const options = { model, system: "You are Danjiu.", messages: [...earlier, { role: "user", content: "ping 一下" }], tools, stopWhen: stepCountIs(2), temperature: 0.5, maxOutputTokens: 900,
      providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } } };
    const { result, sent } = await sending(
      (body, before) => { const answer = responsesAnswer(body.stream, before ? [thought, words] : [thought, call]); answer.headers.set("x-aelios-memory", "injected"); return answer; },
      async () => { const run = stream ? streamText(options) : await generateText(options); return { text: await run.text, steps: await run.steps }; }
    );
    assert.equal(result.text, "OK");
    assert.equal(sent.length, 2);
    for (const { url, body, headers } of sent) {
      assert.equal(url, RESPONSES);
      assert.equal(body.model, SOL, "the name Aelios lists it by");
      assert.deepEqual(body.reasoning, { mode: "pro", summary: "auto", effort: "high" });
      assert.equal(body.service_tier, "flex");
      // Aelios turns down requests that lean on what OpenAI kept.
      assert.equal(body.store, false);
      assert.equal(body.previous_response_id, undefined);
      assert.ok(!body.input.some((item) => item.type === "item_reference"));
      assert.deepEqual(body.include, ["reasoning.encrypted_content"]);
      assert.equal(body.max_output_tokens, 900);
      assert.equal(body.temperature, undefined);
      assert.equal(body.reasoning_effort, undefined);
      assert.deepEqual(body.tools.map((item) => [item.name, item.strict]), [["ping", false]], "optional parameters stay optional");
      assert.ok(!JSON.stringify(body).includes("old thought"), "earlier thinking stays here");
      assert.equal(headers.get("x-aelios-purpose"), null);
      assert.equal(headers.get("x-aelios-request-id"), "again-1");
    }
    assert.deepEqual(sent[0].body.input.map((item) => item.role), ["developer", "user", "assistant", "user"]);
    assert.ok(warned.length && !JSON.stringify(warned).includes("old thought"), "nor in the log");
    // The thinking of the turn under way goes back with the tool's result.
    const [seal, asked, got] = sent[1].body.input.slice(-3);
    assert.deepEqual([seal.type, seal.encrypted_content, asked.type, got.type, got.call_id], ["reasoning", "SEALED", "function_call", "function_call_output", "call_1"]);
    assert.equal(reported, "injected");
    assert.equal(result.steps[0].reasoningText, "Weighed it.");
    const row = entryOf(result.steps[1], { kind: "chat", via: "web" }, 0, "1h");
    assert.deepEqual([row.model, row.run, row.input, row.cacheRead, row.output, row.reasoning], [SOL, "pro flex", 7_800, 5_700, 290, 200]);
    console.log(`PASS ${stream ? "streamed" : "whole"}: a pro turn on flex, its tool call, its summary and its row`);
  }

  const say = (options, prompt = "你好") => async () => generateText({ model: aeliosModel(memory, SOL, options), prompt, maxRetries: 0 });

  // ---- a turn it starts itself: not something she said, and not in pro mode ----
  const note = "(Not from them: a check-in.) Say hello.";
  let { sent } = await sending((body) => responsesAnswer(body.stream, [words]), say({ gpt: both }, note));
  assert.equal(sent[0].headers.get("x-aelios-purpose"), "auxiliary");
  assert.deepEqual([sent[0].body.service_tier, sent[0].body.reasoning?.mode], ["flex", undefined]);

  // ---- one without the other, and neither ----
  let plain;
  const whole = (body) => responsesAnswer(body.stream, [words]);
  ({ sent } = await sending(whole, say({ gpt: { pro: false, flex: true }, thinking: { effort: "max" } })));
  assert.deepEqual([sent[0].url, sent[0].body.service_tier, sent[0].body.reasoning], [RESPONSES, "flex", { summary: "auto", effort: "max" }]);
  ({ sent, result: plain } = await sending(whole, say({ thinking: { effort: null } })));
  assert.deepEqual([sent[0].url, sent[0].body.service_tier, sent[0].body.reasoning], [RESPONSES, undefined, { summary: "auto" }], "the model's own effort");
  assert.equal(entryOf(plain.steps[0], { kind: "chat", via: "web" }, 0, "1h").run, undefined);
  ({ sent } = await sending(whole, say({ auxiliary: true })));
  assert.deepEqual([sent[0].url, sent[0].body.reasoning, sent[0].body.store], [RESPONSES, undefined, false], "work outside the conversation keeps the model's own way");
  // GPT before 5.4 stays on chat completions, where flex goes too.
  const older = (options) => async () => generateText({ model: aeliosModel(memory, "openai/gpt-5.2", options), prompt: "你好", maxRetries: 0 });
  ({ sent } = await sending(chatAnswer, older({ gpt: both, thinking: { effort: "low" } })));
  assert.deepEqual([sent[0].url, sent[0].body.service_tier, sent[0].body.reasoning_effort, sent[0].body.reasoning], [CHAT, "flex", "low", undefined]);
  ({ sent, result: plain } = await sending(chatAnswer, older({})));
  assert.deepEqual([sent[0].url, sent[0].body.service_tier], [CHAT, undefined]);
  assert.equal(entryOf(plain.steps[0], { kind: "chat", via: "web" }, 0, "1h").run, undefined);
  console.log("PASS pro and flex work apart, and older GPT stays on chat completions");

  // ---- no room on flex ----
  forgetHeld();
  const noRoom = () => refusal(429, { code: "flex_unavailable", message: "Flex is at capacity." }, { "retry-after": "2" });
  let result;
  ({ sent, result } = await sending((body) => (body.service_tier === "flex" ? noRoom() : responsesAnswer(false, [words])), say({ gpt: both })));
  assert.deepEqual(sent.map(({ body }) => body.service_tier), ["flex", "default"]);
  assert.equal(entryOf(result.steps[0], { kind: "chat", via: "web" }, 0, "1h").run, "pro", "charged at the standard price");
  ({ sent } = await sending((body) => responsesAnswer(body.stream, [words]), say({ gpt: both })));
  assert.deepEqual(sent.map(({ body }) => body.service_tier), ["default"], "OpenAI said to wait before asking for flex again");
  await new Promise((done) => setTimeout(done, 2_050));
  ({ sent } = await sending((body) => responsesAnswer(body.stream, [words]), say({ gpt: both })));
  assert.deepEqual(sent.map(({ body }) => body.service_tier), ["flex"]);
  // Cloudflare's own billing answers a flex request at the standard tier, and says so only in the answer.
  for (const stream of [false, true]) {
    const work = async () => {
      const ask = { model: aeliosModel(memory, SOL, { gpt: both }), prompt: "你好", maxRetries: 0 };
      return stream ? { steps: await streamText(ask).steps } : generateText(ask);
    };
    ({ result } = await sending((body) => responsesAnswer(body.stream, [words], "default"), work));
    assert.equal(entryOf(result.steps[0], { kind: "chat", via: "web" }, 0, "1h").run, "pro", "flex is what OpenAI ran, not what was asked");
  }
  // Another 429 is hers to see.
  ({ sent } = await sending(() => refusal(429, { code: "insufficient_quota", message: "You exceeded your current quota." }), async () => assert.rejects(say({ gpt: both }), /quota/)));
  assert.equal(sent.length, 1);
  console.log("PASS a turn flex has no room for goes out at the standard price");

  // ---- what a model turns down ----
  for (const [name, error, left] of [
    ["mode", { param: "reasoning.mode", message: "Unsupported value: 'pro' is not supported with this model." }, { summary: "auto", effort: "xhigh" }],
    ["summary", { param: "reasoning.summary", message: "Your organization must be verified to generate reasoning summaries." }, { mode: "pro", effort: "xhigh" }],
    ["effort", { param: "reasoning.effort", message: "Unsupported value: 'xhigh' is not supported with this model." }, { mode: "pro", summary: "auto", effort: "high" }]
  ]) {
    forgetHeld();
    ({ sent } = await sending((body, before) => (before ? responsesAnswer(body.stream, [words]) : refusal(400, error)), say({ gpt: both, thinking: { effort: "xhigh" } })));
    assert.deepEqual(sent.map(({ body }) => body.reasoning), [{ mode: "pro", summary: "auto", effort: "xhigh" }, left], name);
    ({ sent } = await sending((body) => responsesAnswer(body.stream, [words]), say({ gpt: both, thinking: { effort: "xhigh" } })));
    assert.equal(sent.length, 1);
    if (name !== "effort") assert.deepEqual(sent[0].body.reasoning, left, `${name} is not asked for again at once`);
  }
  forgetHeld();
  ({ sent } = await sending((body, before) => (before ? chatAnswer() : refusal(400, { param: "service_tier", message: "Flex is not available for this model." })), older({ gpt: both })));
  assert.deepEqual(sent.map(({ body }) => body.service_tier), ["flex", "default"]);
  // A 400 about something else is not tried again.
  ({ sent } = await sending(() => refusal(400, { param: "input[1].content", message: "Invalid image." }), async () => assert.rejects(say({ gpt: both }), /Invalid image/)));
  assert.equal(sent.length, 1);
  console.log("PASS what a model turns down is left out, and other errors stay as they are");
} finally { globalThis.fetch = realFetch; }
