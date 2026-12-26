// Unit tests for how the chat goes out through Aelios (src/via-aelios.ts). Usage: node test/via-aelios.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "resident-via-aelios-"));
const out = join(dir, "via-aelios.mjs");
await build({ entryPoints: ["src/via-aelios.ts", "src/thinking.ts"], bundle: true, platform: "node", format: "esm", outdir: dir, outExtension: { ".js": ".mjs" }, logLevel: "error" });
const { aeliosBase, aeliosModel, aeliosName, isAuxiliary, listModels, modelsOf, onMessages, refusesImageTool, takesCompletionTokens } = await import(pathToFileURL(join(process.cwd(), out)).href);
const { claudeEffort, claudeOf, effortLevels, effortOf, effortTaken, noteEffort, reasoningEffortFor, withReasoningEffort, withThinking } = await import(pathToFileURL(join(process.cwd(), dir, "thinking.mjs")).href);
rmSync(dir, { recursive: true, force: true });

// One at a time: the async ones swap globalThis.fetch.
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

const note = "(Not from them: a scheduled check-in; it is now 10-15 09:00.) If you would like to reach out…";
const hers = "[10-15 09:01 周四] 早";

test("names: what was picked or typed goes to Aelios as it is; only a bare Workers AI id goes under workers-ai/", () => {
  assert.equal(aeliosName("@cf/zai-org/glm-4.7-flash"), "workers-ai/@cf/zai-org/glm-4.7-flash");
  assert.equal(aeliosName("workers-ai/@cf/zai-org/glm-4.7-flash"), "workers-ai/@cf/zai-org/glm-4.7-flash");
  for (const id of ["anthropic/claude-opus-5.5", "anthropic/claude-opus-5-5", "anthropic/claude-haiku-4.5-20251001",
    "custom-relay/anthropic/claude-sonnet-4.5", "custom-nous/hermes", "openai/gpt-6.1-terra"]) {
    assert.equal(aeliosName(id), id);
  }
});

test("the model goes to Aelios under exactly the name it was picked by", async () => {
  const real = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(init.body).model);
    return Response.json({ id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } });
  };
  try {
    const memory = { url: "https://a.example", key: "k", namespace: "default", identity: "" };
    for (const id of ["anthropic/claude-opus-5.5", "anthropic/claude-opus-5-5"]) {
      await aeliosModel(memory, id, { auxiliary: true }).doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "ok" }] }] });
    }
    assert.deepEqual(sent, ["anthropic/claude-opus-5.5", "anthropic/claude-opus-5-5"]);
  } finally { globalThis.fetch = real; }
});

test("Messages for anthropic/ and anything with claude in it; chat completions for the rest", () => {
  assert.equal(onMessages("anthropic/claude-opus-5.5"), true);
  assert.equal(onMessages("Anthropic/claude-opus-5.5"), true);
  assert.equal(onMessages("custom-nous/claude-sonnet-5.5"), true);
  assert.equal(onMessages("custom-relay/anthropic/Claude-Opus-5.5"), true);
  assert.equal(onMessages("openai/gpt-5"), false);
  assert.equal(onMessages("custom-nous/hermes"), false);
  assert.equal(onMessages("@cf/zai-org/glm-4.7-flash"), false);
});

test("OpenAI's own reasoning models take max_completion_tokens; other models and other providers keep max_tokens", () => {
  for (const name of ["openai/gpt-5.5", "openai/gpt-5", "openai/gpt-5-mini", "openai/gpt-5.1-chat-latest", "openai/gpt-6", "openai/o3", "openai/o4-mini", "OpenAI/GPT-5.5"]) {
    assert.equal(takesCompletionTokens(name), true, name);
  }
  for (const name of ["openai/gpt-5-chat-latest", "openai/gpt-4.1", "openai/gpt-4o", "openai/omni-moderation", "openrouter/openai/gpt-5.5", "custom-relay/gpt-5.5", "chatgpt/gpt-5.5", "gpt-5.5"]) {
    assert.equal(takesCompletionTokens(name), false, name);
  }
});

test("the output cap goes to OpenAI's reasoning models as max_completion_tokens, to the others as max_tokens", async () => {
  const real = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(init.body));
    const message = { role: "assistant", content: "ok" };
    return Response.json({ id: "c", object: "chat.completion", created: 0, model: "m", choices: [{ index: 0, message, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  };
  try {
    const memory = { url: "https://a.example", key: "k", namespace: "default", identity: "" };
    const call = (id) => aeliosModel(memory, id, { auxiliary: true }).doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "ok" }] }], maxOutputTokens: 64 });
    await call("openai/gpt-5.2");
    await call("openai/gpt-4.1");
    assert.equal(sent[0].max_completion_tokens, 64);
    assert.equal("max_tokens" in sent[0], false);
    assert.equal(sent[1].max_tokens, 64);
    assert.equal("max_completion_tokens" in sent[1], false);
  } finally { globalThis.fetch = real; }
});

test("the address: /v1 for the key's first identity, /<identity>/v1 for a named one", () => {
  assert.equal(aeliosBase({ url: "https://a.example", key: "k", namespace: "default", identity: "" }), "https://a.example/v1");
  assert.equal(aeliosBase({ url: "https://a.example", key: "k", namespace: "default", identity: "resident" }), "https://a.example/resident/v1");
});

test("her message is hers, on Messages and on chat completions", () => {
  assert.equal(isAuxiliary({ messages: [{ role: "user", content: [{ type: "text", text: hers }] }] }), false);
  assert.equal(isAuxiliary({ messages: [{ role: "system", content: "persona" }, { role: "user", content: hers }] }), false);
});

test("a check-in or letter turn is auxiliary, also after a tool call within it", () => {
  assert.equal(isAuxiliary({ messages: [{ role: "user", content: [{ type: "text", text: hers }] }, { role: "assistant", content: "嗯" }, { role: "user", content: note }] }), true);
  const toolLoop = [
    { role: "user", content: [{ type: "text", text: note }] },
    { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "web_search", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "…" }] }
  ];
  assert.equal(isAuxiliary({ messages: toolLoop }), true);
  // The same tool loop in her turn stays hers.
  assert.equal(isAuxiliary({ messages: [{ ...toolLoop[0], content: [{ type: "text", text: hers }] }, ...toolLoop.slice(1)] }), false);
  // Chat completions put tool results under their own role.
  assert.equal(isAuxiliary({ messages: [{ role: "user", content: note }, { role: "assistant", tool_calls: [] }, { role: "tool", content: "…" }] }), true);
});

test("the older Chinese note is recognised too", () => {
  assert.equal(isAuxiliary({ messages: [{ role: "user", content: "（这条不是她发的，是定时提醒）" }] }), true);
});

test("thinking: read from the model name; older names and other models are not Claude versions", () => {
  assert.deepEqual(claudeOf("anthropic/claude-opus-5-5"), { family: "opus", version: 5.5 });
  assert.deepEqual(claudeOf("custom-relay/anthropic/claude-sonnet-4.5"), { family: "sonnet", version: 4.5 });
  assert.deepEqual(claudeOf("claude-haiku-4-5-20251001"), { family: "haiku", version: 4.5 });
  assert.deepEqual(claudeOf("claude-opus-5-20260101"), { family: "opus", version: 5 });
  assert.equal(claudeOf("claude-3-7-sonnet-20250219"), null);
  assert.equal(claudeOf("anthropic/claude-test"), null);
  assert.equal(effortOf(" High "), "high");
  assert.equal(effortOf("auto"), null);
  assert.equal(effortOf(undefined), null);
});

test("thinking: request adaptive summaries on supported Claude models", () => {
  const shown = { type: "adaptive", display: "summarized" };
  assert.deepEqual(withThinking({ model: "anthropic/claude-opus-5-5" }, null), { model: "anthropic/claude-opus-5-5", thinking: shown });
  assert.deepEqual(withThinking({ model: "claude-haiku-5-5" }, "low"), { model: "claude-haiku-5-5", thinking: shown, output_config: { effort: "low" } });
  for (const model of ["claude-opus-4-6", "anthropic/claude-sonnet-4.6", "claude-opus-4-7", "claude-opus-4-8", "claude-sonnet-4-8"]) {
    assert.deepEqual(withThinking({ model }, null), { model, thinking: shown });
    assert.deepEqual(withThinking({ model }, "high"), { model, thinking: shown, output_config: { effort: "high" } });
  }
  assert.deepEqual(withThinking({ model: "claude-opus-4-5" }, "max"), { model: "claude-opus-4-5", output_config: { effort: "high" } }, "the nearest it takes");
  assert.deepEqual(withThinking({ model: "claude-opus-4-6" }, "xhigh").output_config, { effort: "high" });
  for (const model of ["claude-sonnet-4-5", "claude-haiku-4-5", "claude-haiku-4-6", "claude-3-7-sonnet-20250219", "openai/gpt-5"]) {
    assert.deepEqual(withThinking({ model }, "high"), { model });
  }
  for (const thinking of [{ type: "adaptive", display: "omitted" }, { type: "disabled" }, { type: "enabled", budget_tokens: 1024 }]) {
    assert.deepEqual(withThinking({ model: "claude-opus-4-6", thinking }, null).thinking, thinking);
  }
  assert.deepEqual(withThinking({ model: "claude-fable-5-1", thinking: { type: "adaptive", display: "omitted" } }, null).thinking, { type: "adaptive", display: "omitted" });
  assert.deepEqual(withThinking({ model: "claude-opus-5-5", output_config: { format: { type: "json_schema" } } }, "high").output_config, { format: { type: "json_schema" }, effort: "high" });
});

test("the levels a model can be asked for, by its name in the picker", () => {
  const all = ["low", "medium", "high", "xhigh", "max"];
  for (const model of ["anthropic/claude-opus-5.6", "claude-code/claude-fable-5-2", "claude-code/default"]) assert.deepEqual(effortLevels(model), all, model);
  assert.deepEqual(effortLevels("anthropic/claude-sonnet-4.6"), ["low", "medium", "high", "max"]);
  assert.deepEqual(effortLevels("openrouter/openai/gpt-5.6-sol"), ["none", ...all]);
  assert.deepEqual(effortLevels("agy/gemini-4-neon"), ["low", "medium", "high", "xhigh"]);
  for (const model of ["custom-kc/k3.2-flash", "moonshot/kimi-k3.2-flash"]) assert.deepEqual(effortLevels(model), all, model);
  for (const model of ["custom-kc/k3.1-pro", "moonshotai/kimi-k3"]) assert.deepEqual(effortLevels(model), ["low", "high", "max"], model);
  for (const model of ["@cf/zai-org/glm-4.7-flash", "deepseek/deepseek-v4", "custom-x/some-new-one"]) assert.deepEqual(effortLevels(model), ["low", "medium", "high", "max"], `${model}: not listed, so asked`);
  for (const model of ["agy/gemini-4-neon-high", "kiro/claude-opus-5.6", "codex/default", "moonshot/kimi-k2.6", "openai/gpt-4o", "custom-x/claude-latest", "anthropic/claude-haiku-4.5"]) assert.deepEqual(effortLevels(model), [], model);
});

test("Claude 4.6 requests a summary through Aelios and the adapter returns it as reasoning", async () => {
  const real = globalThis.fetch;
  const sent = [];
  const model = "anthropic/claude-sonnet-4.6";
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://a.example/v1/messages");
    sent.push(JSON.parse(init.body));
    return Response.json({ id: "m", type: "message", role: "assistant", model, stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 2 },
      content: [{ type: "thinking", thinking: "Checked the alternatives.", signature: "fixture" }, { type: "text", text: "OK" }] });
  };
  try {
    const memory = { url: "https://a.example", key: "k", namespace: "default", identity: "" };
    const prompt = [{ role: "user", content: [{ type: "text", text: "Which option fits?" }] }];
    const result = await aeliosModel(memory, model, { thinking: { effort: null } }).doGenerate({ prompt });
    assert.deepEqual(sent[0].thinking, { type: "adaptive", display: "summarized" });
    assert.equal(sent[0].output_config, undefined);
    assert.equal(result.content.find((part) => part.type === "reasoning")?.text, "Checked the alternatives.");
    await aeliosModel(memory, model, { auxiliary: true }).doGenerate({ prompt });
    assert.equal(sent[1].thinking, undefined);
  } finally { globalThis.fetch = real; }
});

test("thinking: low and high settings use levels the selected model supports", () => {
  const effort = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
  assert.deepEqual(effort.map(level => effortOf(` ${level.toUpperCase()} `)), effort);
  assert.equal(effortOf("huge"), null);
  assert.deepEqual(effort.map(claudeEffort), ["low", "low", "low", "medium", "high", "xhigh", "max"]);
  assert.equal(claudeEffort(null), null);
  for (const level of ["none", "minimal"]) {
    assert.deepEqual(withThinking({ model: "anthropic/claude-opus-5.5" }, level).output_config, { effort: "low" });
  }

  const byRange = [
    [["openai/o3", "openai/o4-mini", "google/gemini-3.8-flash", "google-vertex-ai/gemini-4-carbon", "openrouter/google/gemini-4-argon", "google/gemini-2.5-pro"],
      ["low", "low", "low", "medium", "high", "high", "high"]],
    [["openai/gpt-5", "google/gemini-3.5-flash-lite", "google/gemini-3.6-flash", "google/gemini-3-flash-preview"],
      ["minimal", "minimal", "low", "medium", "high", "high", "high"]],
    [["openai/gpt-5.1"], ["none", "low", "low", "medium", "high", "high", "high"]],
    [["openai/gpt-5.4", "openrouter/openai/gpt-5.2:floor"], ["none", "low", "low", "medium", "high", "xhigh", "xhigh"]],
    [["custom-relay/openai/gpt-6.1-sol"], ["none", "low", "low", "medium", "high", "xhigh", "max"]],
    [["chatgpt/gpt-6.2-sol", "chatgpt/gpt-6.2-astra-2026-11-18"], ["low", "low", "low", "medium", "high", "xhigh", "max"]],
    [["google-ai-studio/gemini-4-hydrogen", "google/gemini-4-neon"], ["low", "low", "low", "medium", "high", "xhigh", "xhigh"]],
    [["google/gemini-3-pro-preview"], ["low", "low", "low", "low", "high", "high", "high"]],
    [["google/gemini-3.1-pro-preview"], ["low", "low", "low", "medium", "high", "high", "high"]],
    [["google/gemini-2.5-flash", "google/gemini-2.5-flash-lite"], ["none", "minimal", "low", "medium", "high", "high", "high"]]
  ];
  for (const [models, levels] of byRange) {
    for (const model of models) assert.deepEqual(effort.map(level => reasoningEffortFor(model, level)), levels, model);
  }
  for (const model of ["openai/gpt-5-chat-latest", "openai/gpt-4.1", "openai/gpt-4o", "openai/gpt-5.4-tts",
    "google/gemini-2.0-flash", "google/gemini-3-pro-image", "google/gemini-4-argon-live", "moonshot/kimi-k2.7-code"]) {
    const body = { model };
    assert.equal(withReasoningEffort(body, "high"), body);
  }
  const body = { model: "openai/gpt-5.4", reasoning_effort: "low" };
  assert.equal(withReasoningEffort(body, "high"), body);
  assert.deepEqual(withReasoningEffort({ model: body.model }, "max"), { ...body, reasoning_effort: "xhigh" });
  noteEffort("custom-x/noted", "high", null);
  assert.deepEqual([effortTaken("custom-x/noted", "high"), effortTaken("custom-x/noted", "low")], [null, undefined]);
  assert.deepEqual(withReasoningEffort({ model: "custom-x/noted" }, "high"), { model: "custom-x/noted" });
});

const reasoningMemory = { url: "https://a.example", key: "k", namespace: "default", identity: "res" };
const reasoningPrompt = [{ role: "user", content: [{ type: "text", text: hers }] }];
const chatReply = () => Response.json({
  id: "c", object: "chat.completion", created: 0, model: "m",
  choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
}, { headers: { "x-aelios-memory": "injected" } });

test("GPT and Gemini requests carry the selected effort, while default and background calls omit it", async () => {
  const real = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (_url, init) => {
    sent.push({ body: JSON.parse(init.body), purpose: new Headers(init.headers).get("x-aelios-purpose") });
    return chatReply();
  };
  try {
    for (const [id, top] of [["openai/gpt-5.2", "xhigh"], ["chatgpt/gpt-6.2-sol", "max"], ["google-ai-studio/gemini-4-hydrogen", "xhigh"]]) {
      let effort = "max";
      const send = model => model.doGenerate({ prompt: reasoningPrompt });
      const model = aeliosModel(reasoningMemory, id, { thinking: { effort: () => effort } });
      await send(model);
      effort = null;
      await send(model);
      await send(aeliosModel(reasoningMemory, id, { auxiliary: true }));
      await send(aeliosModel(reasoningMemory, id, { auxiliary: true, thinking: { effort: "low" } }));
      assert.ok(sent.every(({ body }) => body.model === id));
      assert.deepEqual(sent.map(({ body, purpose }) => [body.reasoning_effort, purpose]),
        [[top, null], [undefined, null], [undefined, "auxiliary"], ["low", "auxiliary"]]);
      sent.length = 0;
    }
  } finally { globalThis.fetch = real; }
});

test("a model nobody listed is asked for the effort, and one that turns it down gets the message without; it is remembered", async () => {
  const real = globalThis.fetch;
  try {
    const say = (id, effort) => aeliosModel(reasoningMemory, id, { thinking: { effort } }).doGenerate({ prompt: reasoningPrompt });
    let sent = [];
    const takes = (levels, refusal) => {
      sent = [];
      globalThis.fetch = async (_url, init) => {
        const { reasoning_effort: level } = JSON.parse(init.body);
        sent.push(level);
        return level === undefined || levels.includes(level) ? chatReply() : refusal();
      };
    };
    // In words of its own, or with the status for a field it does not know: without it at once.
    for (const [id, status, message] of [["custom-x/plain-one", 400, "Extra inputs are not permitted"], ["custom-x/strict-one", 422, "extra_forbidden"]]) {
      takes([], () => Response.json({ error: { message } }, { status }));
      await say(id, "high");
      assert.deepEqual(sent, ["high", undefined], id);
      await say(id, "high");
      assert.deepEqual(sent, ["high", undefined, undefined], "not asked for again at once");
    }
    // One that says it is about the effort: the highest it takes, which is asked for from then on.
    takes(["low", "medium", "high"], () => Response.json({ error: { message: "unsupported", param: "reasoning_effort" } }, { status: 400 }));
    await say("custom-x/gpt-oss-120b", "max");
    await say("custom-x/gpt-oss-120b", "max");
    assert.deepEqual(sent, ["max", "xhigh", "high", "high"]);
    // Something else was wrong: tried once more without, and what it says then is what they are told. Nothing is noted.
    sent = [];
    globalThis.fetch = async (_url, init) => { sent.push(JSON.parse(init.body).reasoning_effort); return Response.json({ error: { message: "too long" } }, { status: 400 }); };
    await assert.rejects(say("custom-x/long-one", "low"), /too long/);
    assert.deepEqual(sent, ["low", undefined]);
    takes(["low"], () => Response.json({}, { status: 400 }));
    await say("custom-x/long-one", "low");
    assert.deepEqual(sent, ["low"]);
    // Kimi's own levels, each as it is.
    takes(["low", "high", "max"], () => Response.json({ error: { message: "bad" } }, { status: 400 }));
    for (const level of ["low", "medium", "high", "max"]) await say("moonshot/kimi-k3.1-pro", level);
    assert.deepEqual(sent, ["low", "low", "high", "max"]);
  } finally { globalThis.fetch = real; }
});

test("Kimi from K3 on gets Claude's cache marker as its own field, and one whose route turns it down gets the message without", async () => {
  const real = globalThis.fetch;
  try {
    let sent = [];
    const mark = (ttl) => ({ anthropic: { cacheControl: { type: "ephemeral", ttl } } });
    const call = (id, options = {}, effort = null) => aeliosModel(reasoningMemory, id, { thinking: { effort } }).doGenerate({ prompt: reasoningPrompt, ...options });
    const takes = (refusal = () => null) => {
      sent = [];
      globalThis.fetch = async (_url, init) => {
        const body = JSON.parse(init.body);
        assert.equal(new Headers(init.headers).get("x-resident-cache-ttl"), null, "kept between the two halves");
        assert.equal(body.cache_control, undefined);
        sent.push(body.prompt_cache_options?.ttl);
        return refusal(body) ?? chatReply();
      };
    };
    takes();
    for (const id of ["custom-kc/k3.2-flash", "moonshot/kimi-k3", "openrouter/moonshotai/kimi-k3.1-pro"]) {
      const { response } = await call(id, { providerOptions: mark("1h") });
      assert.equal(response.headers["x-resident-cache-ttl"], "1h", "the usage timeline prices the write by it");
      await call(id, { providerOptions: mark("5m") });
      await call(id);
      // The letter's turn marks an earlier message instead of the request.
      await call(id, { prompt: [{ ...reasoningPrompt[0], providerOptions: mark("1h") }, ...reasoningPrompt.slice(1)] });
      assert.deepEqual(sent.splice(0), ["1h", "5m", undefined, "1h"], id);
    }
    for (const id of ["moonshot/kimi-k2.6", "@cf/moonshotai/kimi-k3", "custom-x/some-other", "openai/gpt-5"]) await call(id, { providerOptions: mark("1h") });
    assert.deepEqual(sent, [undefined, undefined, undefined, undefined]);
    // A route that does not know the field.
    for (const [id, status] of [["custom-a/k3", 400], ["custom-b/k3", 422]]) {
      takes((body) => body.prompt_cache_options && Response.json({ error: { message: "Extra inputs are not permitted" } }, { status }));
      const { response } = await call(id, { providerOptions: mark("1h") });
      assert.equal(response.headers["x-resident-cache-ttl"], undefined);
      await call(id, { providerOptions: mark("1h") });
      assert.deepEqual(sent, ["1h", undefined, undefined], "not asked for again at once");
    }
    // An older Aelios answers without having passed it on: the write is not taken for an hour's.
    globalThis.fetch = async () => { const reply = chatReply(); reply.headers.set("x-aelios-normalized", "1"); return reply; };
    assert.equal((await call("custom-kc/k3.2-flash", { providerOptions: mark("1h") })).response.headers["x-resident-cache-ttl"], undefined);
    // Something else was wrong: they are told, and nothing is noted of the field.
    takes(() => Response.json({ error: { message: "too long" } }, { status: 400 }));
    await assert.rejects(call("custom-c/k3", { providerOptions: mark("1h") }), /too long/);
    takes();
    await call("custom-c/k3", { providerOptions: mark("1h") });
    assert.deepEqual(sent, ["1h"]);
  } finally { globalThis.fetch = real; }
});

test("only a rejected effort added by the resident gets a bounded step down", async () => {
  const real = globalThis.fetch;
  try {
    const cases = [
      { id: "chatgpt/gpt-6.2-sol", choice: "max", levels: ["max", "xhigh", "high", undefined], param: "reasoning.effort" },
      { id: "google/gemini-4-hydrogen", choice: "max", levels: ["xhigh", "high", undefined], param: "thinking_level" },
      { id: "openai/gpt-5.2", choice: "none", levels: ["none", "low"], param: "reasoning_effort" },
      { id: "openai/gpt-5.2", choice: "high", levels: ["high"], param: "temperature" },
      { id: "openai/gpt-5.2", choice: "high", levels: ["medium"], param: "reasoning_effort", explicit: "medium" }
    ];
    for (const { id, choice, levels, param, explicit } of cases) {
      const sent = [];
      const memoryReports = [];
      const signal = new AbortController().signal;
      const fails = param === "temperature" || explicit !== undefined;
      globalThis.fetch = async (_url, init) => {
        const body = JSON.parse(init.body);
        sent.push(body.reasoning_effort);
        assert.equal(body.model, id);
        assert.equal(body.messages.at(-1).content, hers);
        assert.equal(init.signal, signal);
        assert.equal(init.redirect, "manual");
        assert.equal(new Headers(init.headers).get("x-aelios-request-id"), "retry-test");
        if (!fails && sent.length === levels.length) return chatReply();
        return Response.json({ error: { message: "Unsupported value", param } }, { status: 400, headers: { "x-aelios-memory": "off" } });
      };
      const model = aeliosModel(reasoningMemory, id, { thinking: { effort: choice }, redo: () => "retry-test", report: status => memoryReports.push(status) });
      const result = model.doGenerate({ prompt: reasoningPrompt, abortSignal: signal,
        ...(explicit ? { providerOptions: { openai: { reasoningEffort: explicit } } } : {}) });
      if (fails) await assert.rejects(result, error => error.statusCode === 400);
      else await result;
      assert.deepEqual(sent, levels, id);
      assert.deepEqual(memoryReports, [fails ? "off" : "injected"]);
    }
  } finally { globalThis.fetch = real; }
});

test("Aelios' model list: an id once, who it is from, and whether it gets memory only when Aelios says", () => {
  const body = { object: "list", data: [
    { id: "openai/gpt-5", object: "model", owned_by: "openai", aelios: { main: true } },
    { id: "custom-mine/tiny", owned_by: "custom-mine", aelios: { main: false } },
    { id: "chatgpt/gpt-5", aelios: {} },
    { id: "openai/gpt-5", owned_by: "openai" },
    { id: "has space" }, { id: "" }, { id: 7 }, { nope: true }, null, "text",
    { id: "x".repeat(201) },
    { id: "anthropic/claude-opus-5-5", owned_by: 7, aelios: { main: "yes" } }
  ] };
  assert.deepEqual(modelsOf(body), [
    { id: "openai/gpt-5", owner: "openai", main: true },
    { id: "custom-mine/tiny", owner: "custom-mine", main: false },
    { id: "chatgpt/gpt-5", owner: "" },
    { id: "anthropic/claude-opus-5-5", owner: "" }
  ]);
  for (const nothing of [null, undefined, "x", [], {}, { data: "x" }]) assert.deepEqual(modelsOf(nothing), []);
  assert.equal(modelsOf({ data: Array.from({ length: 6000 }, (_, i) => ({ id: `m/${i}` })) }).length, 5000);
});

test("listModels asks Aelios' model endpoint under the identity with the key, and says whether the owner saved a list", async () => {
  const real = globalThis.fetch;
  const asked = [];
  let answer = () => new Response(JSON.stringify({ data: [{ id: "chatgpt/gpt-5", owned_by: "chatgpt", aelios: { main: true } }] }), { headers: { "x-aelios-models": "list" } });
  globalThis.fetch = async (url, init) => { asked.push({ url: String(url), auth: new Headers(init.headers).get("authorization") }); return answer(); };
  try {
    const named = { url: "https://a.example", key: "k1", namespace: "default", identity: "res" };
    assert.deepEqual(await listModels(named), { models: [{ id: "chatgpt/gpt-5", owner: "chatgpt", main: true }], curated: true });
    assert.deepEqual(asked, [{ url: "https://a.example/res/v1/models", auth: "Bearer k1" }]);
    asked.length = 0;
    answer = () => new Response(JSON.stringify({ data: [{ id: "openai/gpt-5" }] }), { headers: { "x-aelios-models": "upstream" } });
    assert.deepEqual(await listModels({ ...named, identity: "" }), { models: [{ id: "openai/gpt-5", owner: "" }], curated: false });
    assert.equal(asked[0].url, "https://a.example/v1/models");
    answer = () => new Response(JSON.stringify({ data: [] }));
    assert.equal((await listModels(named)).curated, false, "no header, not curated");
    answer = () => new Response("nope", { status: 401 });
    await assert.rejects(listModels(named), /Aelios answered 401/);
    answer = () => new Response("<html>", { status: 200 });
    await assert.rejects(listModels(named));
  } finally { globalThis.fetch = real; }
});

test("ChatGPT sends the supplied session id across turns and model reconstruction", async () => {
  const real = globalThis.fetch;
  const sessions = [];
  globalThis.fetch = async (_url, init) => {
    sessions.push(new Headers(init.headers).get("x-aelios-session-id"));
    return Response.json({ id: "c", object: "chat.completion", created: 0, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] });
  };
  try {
    const memory = { url: "https://a.example", key: "k", namespace: "default", identity: "res" };
    let session = "sdk-session-a";
    const options = { session: () => session };
    const model = aeliosModel(memory, "chatgpt/gpt-6.2-sol", options);
    const call = model => model.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }] });
    await call(model); await call(model);
    await call(aeliosModel(memory, "chatgpt/gpt-6.2-sol", options));
    session = "sdk-session-b";
    await call(model);
    await call(aeliosModel(memory, "openai/gpt-5", options));
    await call(aeliosModel(memory, "chatgpt/gpt-6.2-sol", { auxiliary: true }));
    assert.deepEqual(sessions, ["sdk-session-a", "sdk-session-a", "sdk-session-a", "sdk-session-b", null, null]);
  } finally { globalThis.fetch = real; }
});

test("a reply asked for again goes to Aelios with a request id of its own, so it is recorded as a new exchange", async () => {
  const real = globalThis.fetch;
  const ids = [];
  globalThis.fetch = async (_url, init) => {
    ids.push(new Headers(init.headers).get("x-aelios-request-id"));
    const message = { role: "assistant", content: "好" };
    return Response.json({ id: "c", object: "chat.completion", created: 0, model: "m", choices: [{ index: 0, message, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  };
  try {
    let redo = null;
    const model = aeliosModel({ url: "https://a.example", key: "k", namespace: "default", identity: "" }, "openai/gpt-5", { redo: () => redo });
    const call = () => model.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: hers }] }] });
    await call();
    redo = "again-1";
    await call();
    assert.deepEqual(ids, [null, "again-1"]);
  } finally { globalThis.fetch = real; }
});

test("Gemini requests carry the output floor the owner set; other models and unset guards do not", async () => {
  const real = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (_url, init) => { sent.push(JSON.parse(init.body)); return chatReply(); };
  try {
    const guards = () => ({ outputFloor: 8192, continueOnCut: false, framing: false });
    const gemini = aeliosModel(reasoningMemory, "google-ai-studio/gemini-4-neon", { guards });
    await gemini.doGenerate({ prompt: reasoningPrompt });
    assert.equal(sent.at(-1).max_tokens, 8192);
    await gemini.doGenerate({ prompt: reasoningPrompt, maxOutputTokens: 1024 });
    assert.equal(sent.at(-1).max_tokens, 8192);
    await gemini.doGenerate({ prompt: reasoningPrompt, maxOutputTokens: 16384 });
    assert.equal(sent.at(-1).max_tokens, 16384);
    const plain = aeliosModel(reasoningMemory, "google-ai-studio/gemini-4-neon");
    await plain.doGenerate({ prompt: reasoningPrompt });
    assert.equal(sent.at(-1).max_tokens, undefined);
    const gpt = aeliosModel(reasoningMemory, "openai/gpt-5.2", { guards });
    await gpt.doGenerate({ prompt: reasoningPrompt });
    assert.equal(sent.at(-1).max_tokens, undefined);
  } finally { globalThis.fetch = real; }
});

test("the framing note joins her adult turns on Gemini only: not daily talk, not background calls", async () => {
  const real = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (_url, init) => { sent.push(JSON.parse(init.body)); return chatReply(); };
  const noted = (body) => body.messages.some((m) => m.role === "system" && String(m.content).includes("everyone taking part is an adult"));
  try {
    const guards = () => ({ outputFloor: 0, continueOnCut: false, framing: true });
    const gemini = aeliosModel(reasoningMemory, "google-ai-studio/gemini-4-neon", { guards });
    const adult = [{ role: "user", content: [{ type: "text", text: "今晚想和你做爱" }] }];
    await gemini.doGenerate({ prompt: adult });
    assert.equal(noted(sent.at(-1)), true);
    await gemini.doGenerate({ prompt: reasoningPrompt });
    assert.equal(noted(sent.at(-1)), false);
    const background = aeliosModel(reasoningMemory, "google-ai-studio/gemini-4-neon", { guards, auxiliary: true });
    await background.doGenerate({ prompt: adult });
    assert.equal(noted(sent.at(-1)), false);
    const off = aeliosModel(reasoningMemory, "google-ai-studio/gemini-4-neon", { guards: () => ({ outputFloor: 0, continueOnCut: false, framing: false }) });
    await off.doGenerate({ prompt: adult });
    assert.equal(noted(sent.at(-1)), false);
  } finally { globalThis.fetch = real; }
});

test("on the ChatGPT plan her turns offer image_generation when it is on, and the picture comes out of the stream", async () => {
  const real = globalThis.fetch;
  const bodies = [];
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(12, 1)]);
  const url = `data:image/png;base64,${png.toString("base64")}`;
  const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (!body.stream) {
      return Response.json({ id: "c", object: "chat.completion", created: 0, model: "m",
        choices: [{ index: 0, message: { role: "assistant", content: "画好了", images: [{ type: "image_url", image_url: { url } }] }, finish_reason: "stop" }] });
    }
    const sse = chunk({ role: "assistant", content: "" }) + chunk({ content: "给你画了" }) + chunk({ images: [{ type: "image_url", image_url: { url } }] }) + chunk({ content: "一只猫" }) + chunk({}, "stop") + "data: [DONE]\n\n";
    // Split mid-line, as a network would.
    const bytes = new TextEncoder().encode(sse);
    const cut = Math.floor(bytes.length / 2);
    return new Response(new ReadableStream({ start(c) { c.enqueue(bytes.slice(0, cut)); c.enqueue(bytes.slice(cut)); c.close(); } }), { headers: { "content-type": "text/event-stream" } });
  };
  try {
    const memory = { url: "https://a.example", key: "k", namespace: "default", identity: "" };
    const pictures = [];
    let on = true;
    const images = { on: () => on, picture: (file) => pictures.push(file) };
    const prompt = [{ role: "user", content: [{ type: "text", text: hers }] }];
    const model = aeliosModel(memory, "chatgpt/gpt-6.2-sol", { images });
    const { stream } = await model.doStream({ prompt });
    let said = "";
    for await (const part of stream) if (part.type === "text-delta") said += part.delta;
    assert.equal(said, "给你画了一只猫");
    assert.deepEqual(bodies[0].tools, [{ type: "image_generation" }]);
    assert.deepEqual(pictures.map((file) => [file.name, Buffer.from(file.bytes).equals(png)]), [["picture", true]]);

    const whole = await model.doGenerate({ prompt });
    assert.equal(whole.content.find((part) => part.type === "text").text, "画好了");
    assert.equal(pictures.length, 2);

    on = false;
    await model.doGenerate({ prompt });
    await aeliosModel(memory, "chatgpt/gpt-6.2-sol", { images: { ...images, on: () => true }, auxiliary: true }).doGenerate({ prompt });
    await aeliosModel(memory, "chatgpt/gpt-6.2-sol", { images: { ...images, on: () => true } }).doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: note }] }] });
    await aeliosModel(memory, "openai/gpt-5", { images: { ...images, on: () => true } }).doGenerate({ prompt });
    assert.deepEqual(bodies.slice(2).map((body) => body.tools), [undefined, undefined, undefined, undefined], "off, outside the conversation, a system note, not the plan");
  } finally { globalThis.fetch = real; }
});

test("a route that refuses the image tool gets the same turn without it, and is not offered it again for a while", async () => {
  const real = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.tools?.some((tool) => tool.type === "image_generation")) {
      return Response.json({ error: { message: 'The "image_generation" tool is not available with ChatGPT plan usage.', type: "invalid_request_error", param: "tools.1" } }, { status: 400 });
    }
    return Response.json({ id: "c", object: "chat.completion", created: 0, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] });
  };
  const quiet = console.log;
  console.log = () => {};
  try {
    const memory = { url: "https://a.example", key: "k", namespace: "default", identity: "" };
    const model = aeliosModel(memory, "chatgpt/gpt-6.3-refused", { images: { on: () => true, picture: () => {} } });
    const tools = { memory_recall: { type: "function", name: "memory_recall", inputSchema: { type: "object", properties: {} } } };
    const ask = () => model.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: hers }] }], tools: Object.values(tools) });
    const first = await ask();
    assert.equal(first.content.find((part) => part.type === "text").text, "ok");
    await ask();
    assert.deepEqual(bodies.map((body) => body.tools.map((tool) => tool.type === "function" ? tool.function.name : tool.type)),
      [["memory_recall", "image_generation"], ["memory_recall"], ["memory_recall"]]);
  } finally {
    globalThis.fetch = real;
    console.log = quiet;
  }
});

test("only a 400 about the image tool itself counts as its refusal", () => {
  assert.equal(refusesImageTool('{"error":{"message":"The \\"image_generation\\" tool is not available."}}'), true);
  const plan = (at) => `{"error":{"message":"This capability is not supported.","code":"subscription_sharing_unsupported_capability","param":"tools[${at}]"}}`;
  assert.equal(refusesImageTool(plan(1), 1), true, "the plan's refusal at the image tool's place");
  assert.equal(refusesImageTool(plan(0), 1), false, "the same refusal about a function tool");
  assert.equal(refusesImageTool('{"error":{"code":"subscription_sharing_unsupported_capability","param":"tools"}}', 1), false);
  assert.equal(refusesImageTool('{"error":{"message":"Invalid schema for function memory_recall"}}', 1), false);
});

test("a 400 about another tool is hers to see: the image tool is not dropped or held back for it", async () => {
  const real = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    return Response.json({ error: { message: "This capability is not supported.", code: "subscription_sharing_unsupported_capability", param: "tools[0]" } }, { status: 400 });
  };
  try {
    const memory = { url: "https://a.example", key: "k", namespace: "default", identity: "" };
    const model = aeliosModel(memory, "chatgpt/gpt-6.3-other-tool", { images: { on: () => true, picture: () => {} } });
    const tools = [{ type: "function", name: "memory_recall", inputSchema: { type: "object", properties: {} } }];
    await assert.rejects(model.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }], tools }));
    assert.ok(bodies.length >= 1);
    assert.ok(bodies.every((body) => body.tools.some((tool) => tool.type === "image_generation")), "never sent again without it for this");
    assert.equal(bodies[0].tools.filter((tool) => tool.type === "image_generation").length, 1);
  } finally {
    globalThis.fetch = real;
  }
});
