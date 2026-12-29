// Unit tests for what a web search leaves in Aelios (src/web/learn.ts). Usage: node test/learn.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { MockLanguageModelV4 } from "ai/test";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "resident-learn-"));
const out = join(dir, "learn.mjs");
await build({ entryPoints: ["src/web/learn.ts"], bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "error", external: ["ai"] });
const { asMemory, knownFacts, learnFromSearch, learnPrompt, parseFacts, rememberWrote, searched, MAX_FACTS } = await import(pathToFileURL(join(process.cwd(), out)).href);
rmSync(dir, { recursive: true, force: true });

async function test(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.log(`FAIL ${name}: ${error.message}`);
    process.exitCode = 1;
  }
}

const response = { query: "抹茶和煎茶的区别", results: [{ title: "抹茶 - 维基百科", url: "https://zh.wikipedia.org/wiki/抹茶", description: "抹茶是用碾茶磨成的粉。" }] };

await test("a search is read as its query and the results as the model saw them", () => {
  const one = searched({ query: "抹茶和煎茶的区别" }, response);
  assert.equal(one.query, "抹茶和煎茶的区别");
  assert.match(one.results, /zh\.wikipedia\.org/);
  assert.match(one.results, /碾茶/);
  assert.equal(searched({}, "plain text").results, "plain text");
});

await test("the prompt carries the question, every search and the answer, the results cut to size", () => {
  const prompt = learnPrompt("[10-15 11:00 周三] 抹茶和煎茶有啥区别", [{ query: "a", results: "x".repeat(20000) }, { query: "b", results: "more" }], "答复");
  assert.match(prompt, /抹茶和煎茶有啥区别/);
  assert.match(prompt, /Search: a/);
  assert.match(prompt, /答复$/);
  assert.ok(prompt.length < 13000, String(prompt.length));
});

await test("facts are read from the JSON, keys cleaned, repeats and extras dropped", () => {
  const facts = parseFacts(`好的：{"facts":[
    {"key":"Matcha vs Sencha!","content":"抹茶是碾茶磨成的粉，煎茶是蒸青后揉捻的叶茶。(zh.wikipedia.org)"},
    {"key":"matcha-vs-sencha","content":"重复"},
    {"key":"","content":"没有 key"},
    {"key":"b","content":"二"},{"key":"c","content":"三"}]}`);
  assert.equal(facts.length, MAX_FACTS);
  assert.deepEqual(facts[0], { key: "matcha-vs-sencha", content: "抹茶是碾茶磨成的粉，煎茶是蒸青后揉捻的叶茶。(zh.wikipedia.org)" });
  assert.deepEqual(parseFacts('{"facts":[]}'), []);
  assert.deepEqual(parseFacts("不是 JSON"), []);
  assert.equal(asMemory({ key: "k", content: "一句话" }, "2026-10-15"), "（2026-10-15 搜网）一句话");
});

await test("what is already kept is listed by key, without its date, cut short and within a total", () => {
  const row = (fact_key, content) => ({ id: "m", type: "world_fact", fact_key, content });
  const list = (rows) => knownFacts(JSON.stringify({ data: rows, paging: {} }));
  assert.equal(list([row("world:matcha", "（2026-10-15 搜网）抹茶是\n碾茶磨成的粉。"), row("user:tea", "不是搜来的"), row(null, "没有 key")]), "matcha: 抹茶是 碾茶磨成的粉。");
  // A note is shown whole, as long as a fact can be: the sentence that replaces it has to carry it over.
  assert.ok(list([row("world:long", `（2026-10-15 搜网）${"长".repeat(400)}`)]).endsWith("长"));
  assert.ok(list([row("world:longer", "长".repeat(401))]).endsWith("长…"));
  const many = list(Array.from({ length: 200 }, (_, i) => row(`world:k${i}`, "长".repeat(400))));
  assert.ok(many.length <= 10000, String(many.length));
  assert.match(many, /^k0: /);
  assert.equal(knownFacts("not json"), "");
  assert.equal(knownFacts("{}"), "");
  assert.match(learnPrompt("问", [], "答", "matcha: 抹茶"), /^Notes already kept[^\n]*\nmatcha: 抹茶\n\nThey asked:/);
  assert.match(learnPrompt("问", [], "答"), /^They asked:/);
});

await test("each fact is saved with remember as world knowledge under a stable key; a failed one does not stop the rest", async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, auth: init.headers.authorization, ...body.params });
    if (body.params.name === "list_memories") return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text",
      text: JSON.stringify({ data: [{ fact_key: "world:sencha", content: "（2026-10-01 搜网）煎茶是蒸青的叶茶。" }] }) }] } });
    if (body.params.arguments.fact_key === "world:broken") return new Response("no", { status: 500 });
    return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "{}" }] } });
  };
  try {
    let read = "";
    const model = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => ({
        content: [{ type: "text", text: (read = prompt.at(-1).content[0].text) && '{"facts":[{"key":"broken","content":"坏的"},{"key":"matcha","content":"抹茶是碾茶磨成的粉。(zh.wikipedia.org)"}]}' }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: { inputTokens: { total: 10 }, outputTokens: { total: 10 } },
        warnings: []
      })
    });
    const saved = await learnFromSearch({
      model,
      memory: { url: "https://aelios.example", key: "k", namespace: "default", identity: "" },
      asked: "抹茶是什么",
      searches: [searched({ query: "抹茶" }, response)],
      reply: "抹茶是碾茶磨的粉。",
      day: "2026-10-15"
    });
    assert.deepEqual(saved, { saved: 1, skipped: 0 });
    assert.equal(calls.length, 3);
    // What is already kept is read first, world knowledge only, and shown to the picking model.
    assert.equal(calls[0].name, "list_memories");
    assert.equal(calls[0].arguments.type, "world_fact");
    assert.equal(calls[0].arguments.namespace, "default");
    assert.match(read, /sencha: 煎茶是蒸青的叶茶。/);
    const ok = calls[2];
    assert.equal(ok.url, "https://aelios.example/mcp");
    assert.equal(ok.auth, "Bearer k");
    assert.equal(ok.name, "remember");
    assert.deepEqual(ok.arguments, {
      content: "（2026-10-15 搜网）抹茶是碾茶磨成的粉。(zh.wikipedia.org)",
      fact_key: "world:matcha",
      type: "world_fact",
      tags: ["搜网"],
      importance: 0.4,
      namespace: "default"
    });
  } finally {
    globalThis.fetch = realFetch;
  }
});

await test("a fact Aelios answers with needs_decision is not counted as saved; replaced and reused ones are", async () => {
  const answers = {
    "world:fresh": { data: { id: "mem_1", created: true, replaced: null, action: "created" } },
    "world:again": { data: { id: "mem_2", created: false, replaced: null, action: "reused" } },
    "world:newer": { data: { id: "mem_3", created: true, replaced: "mem_0", action: "replaced" } },
    "world:held": { data: { id: null, created: false, replaced: null, action: "needs_decision",
      candidates: [{ id: "mem_0", content: "旧的", fact_key: "world:held", score: null, valid_as_of: null, valid_until: null }] } }
  };
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (_url, init) => {
    const { name, arguments: args } = JSON.parse(init.body).params;
    // An Aelios that cannot list them: the picking goes on without.
    if (name === "list_memories") return new Response("no", { status: 500 });
    calls += 1;
    const key = args.fact_key;
    return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(answers[key], null, 2) }] } });
  };
  try {
    const facts = ["again", "held"].map((key) => ({ key, content: `${key} 的说法。(synthetic.example)` }));
    const model = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: "text", text: JSON.stringify({ facts }) }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: { inputTokens: { total: 10 }, outputTokens: { total: 10 } },
        warnings: []
      })
    });
    const result = await learnFromSearch({
      model,
      memory: { url: "https://aelios.example", key: "k", namespace: "default", identity: "" },
      asked: "合成问题",
      searches: [searched({ query: "合成" }, response)],
      reply: "合成回答。",
      day: "2026-10-15"
    });
    // No retry and no decision made here: one call per fact.
    assert.equal(calls, 2);
    assert.deepEqual(result, { saved: 1, skipped: 1 });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(rememberWrote(JSON.stringify(answers["world:fresh"])), true);
  assert.equal(rememberWrote(JSON.stringify(answers["world:newer"])), true);
  assert.equal(rememberWrote(JSON.stringify(answers["world:held"])), false);
  assert.equal(rememberWrote("{}"), true);
  assert.equal(rememberWrote("not json"), true);
});

await test("the same thing looked up again is kept under the key it already has", async () => {
  const kept = new Map([["world:gl-mt3000-router", "（2026-10-01 搜网）GL-MT3000 有 512MB 内存。(synthetic.example)"]]);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const { name, arguments: args } = JSON.parse(init.body).params;
    if (name === "remember") kept.set(args.fact_key, args.content);
    const data = name === "remember" ? { id: "mem_1", action: "replaced" } : [...kept].map(([fact_key, content]) => ({ fact_key, content }));
    return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify({ data }) }] } });
  };
  try {
    // A picking model that does as told: takes the key it is shown.
    const model = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        const [, key, note] = prompt.at(-1).content[0].text.match(/^([a-z0-9-]+): (.+?)。/m);
        return {
          content: [{ type: "text", text: JSON.stringify({ facts: [{ key, content: `${note}，默认地址 192.168.8.1。(synthetic.example)` }] }) }],
          finishReason: { unified: "stop", raw: "stop" },
          usage: { inputTokens: { total: 10 }, outputTokens: { total: 10 } },
          warnings: []
        };
      }
    });
    const result = await learnFromSearch({
      model,
      memory: { url: "https://aelios.example", key: "k", namespace: "default", identity: "" },
      asked: "它的后台地址是多少",
      searches: [searched({ query: "GL-MT3000 默认地址" }, response)],
      reply: "192.168.8.1。",
      day: "2026-10-15"
    });
    assert.deepEqual(result, { saved: 1, skipped: 0 });
    assert.deepEqual([...kept], [["world:gl-mt3000-router", "（2026-10-15 搜网）GL-MT3000 有 512MB 内存，默认地址 192.168.8.1。(synthetic.example)"]]);
  } finally {
    globalThis.fetch = realFetch;
  }
});
