// memory_journal: the model's own journal in Aelios, through Aelios' MCP `journal` tool, with scripted HTTP.
// An Aelios from before the journal answers "Unknown tool: journal"; the tool says so and the turn goes on.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "memory-journal-"));
await build({
  entryPoints: ["src/aelios.ts", "src/prompts.ts", "src/cloud-tasks-protocol.ts"],
  platform: "node", format: "esm", packages: "external", bundle: true, outdir: dir, outExtension: { ".js": ".mjs" }
});
const load = name => import(pathToFileURL(join(dir, name + ".mjs")).href);
const { memoryTools } = await load("aelios");
const { chatRules } = await load("prompts");
const { localStepProgress } = await load("cloud-tasks-protocol");
rmSync(dir, { recursive: true, force: true });

const config = { url: "https://memory.invalid", key: "test-key", namespace: "home", identity: "" };
const calls = [];
let answer = () => ({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify({ data: { id: "jnl_1", created: true } }) }] } });
globalThis.fetch = async (url, init) => {
  assert.equal(url, config.url + "/mcp");
  assert.equal(init.headers.authorization, "Bearer test-key");
  const body = JSON.parse(init.body);
  calls.push(body);
  const reply = answer(body);
  return reply instanceof Response ? reply : Response.json(reply);
};
const journal = memoryTools(config).memory_journal;
let passed = 0;
const step = async (name, fn) => { await fn(); passed += 1; console.log(`ok   ${name}`); };

await step("the tool is there with a short description and the journal's actions", async () => {
  assert.ok(journal, "memory_journal is one of the memory tools");
  assert.ok(journal.description.length < 300, journal.description);
  assert.match(journal.description, /never recalled/);
});

await step("write, list, search, read and delete go to Aelios' journal tool in the resident's space", async () => {
  assert.match(await journal.execute({ action: "write", content: "今天过得很好。", date: "2026-12-18" }), /jnl_1/);
  await journal.execute({ action: "list", date: "2026-12-18" });
  await journal.execute({ action: "search", query: "很好", from: "2026-12-01", to: "2026-12-18", offset: 20 });
  await journal.execute({ action: "read", id: "jnl_1" });
  await journal.execute({ action: "delete", id: "jnl_1" });
  assert.deepEqual(calls.map((c) => [c.method, c.params.name, c.params.arguments]), [
    ["tools/call", "journal", { action: "write", content: "今天过得很好。", date: "2026-12-18", namespace: "home" }],
    ["tools/call", "journal", { action: "list", date: "2026-12-18", namespace: "home" }],
    ["tools/call", "journal", { action: "search", query: "很好", from: "2026-12-01", to: "2026-12-18", offset: 20, namespace: "home" }],
    ["tools/call", "journal", { action: "read", id: "jnl_1", namespace: "home" }],
    ["tools/call", "journal", { action: "delete", id: "jnl_1", namespace: "home" }]
  ]);
});

await step("a whole 8000-character entry comes back uncut", async () => {
  const content = `${"字".repeat(7990)}结尾在这里`;
  answer = () => ({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify({ data: { id: "jnl_1", content } }, null, 2) }] } });
  assert.ok((await journal.execute({ action: "read", id: "jnl_1" })).includes("结尾在这里"));
});

await step("an Aelios without the journal: a plain answer, no exception", async () => {
  answer = () => ({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: "Unknown tool: journal" }] } });
  assert.equal(await journal.execute({ action: "write", content: "x" }),
    "This Aelios has no journal yet (it needs an update); nothing was written or read.");
  answer = () => ({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: "Entry is too long (8001 characters); one entry holds at most 8000. Split it into several entries" }] } });
  assert.match(await journal.execute({ action: "write", content: "x" }), /^memory unavailable: Entry is too long/);
  answer = () => new Response("down", { status: 502 });
  assert.equal(await journal.execute({ action: "list" }), "memory unavailable: journal: HTTP 502");
  answer = () => { throw new TypeError("fetch failed"); };
  assert.equal(await journal.execute({ action: "list" }), "memory unavailable: fetch failed");
});

await step("the chat rules point diary-style notes to memory_journal; progress lines name the journal", async () => {
  for (const rules of [chatRules(true), chatRules(false)]) {
    assert.match(rules, /save one line of it with memory_remember; your own reflections on the day and diary-style notes go in memory_journal\./);
  }
  assert.equal(localStepProgress("memory_journal", { action: "write" }), "正在保存手记");
  assert.equal(localStepProgress("memory_journal", { action: "search", query: "x" }), "正在搜索手记");
  assert.equal(localStepProgress("memory_journal", { action: "list" }), "正在查看手记");
});

console.log(`memory-journal: ${passed} passed`);
