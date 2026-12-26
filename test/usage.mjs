// Unit tests for the usage timeline (src/usage.ts) and the price list it uses (src/prices.ts).
// Usage: node test/usage.mjs
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "resident-usage-"));
const out = join(dir, "usage.mjs");
await build({
  stdin: { contents: 'export * from "./src/usage.ts"; export * from "./src/prices.ts"; export { noteKind, checkinPrompt, heartbeatPrompt, letterPrompt, ALARM_PREFIX } from "./src/prompts.ts";', resolveDir: process.cwd(), loader: "ts" },
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: out,
  logLevel: "error"
});
const u = await import(pathToFileURL(join(process.cwd(), out)).href);
rmSync(dir, { recursive: true, force: true });

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} is not ${expected}`);

// ---- model names ----
for (const [name, key] of [
  ["anthropic/claude-opus-5.5", "opus-5-5"],
  ["anthropic/claude-opus-5-5", "opus-5-5"],
  ["claude-opus-5-5", "opus-5-5"],
  ["custom-nous/anthropic/claude-opus-5.5", "opus-5-5"],
  ["vertex/claude-opus-5-5", "opus-5-5"],
  ["claude-opus-5-5@20260101", "opus-5-5"],
  ["claude-opus-5-5[1m]", "opus-5-5"],
  ["claude-opus-5", "opus-5"],
  ["claude-opus-4-5-20251101", "opus-4-5"],
  ["claude-sonnet-4-20250514", "sonnet-4"],
  ["us.anthropic.claude-sonnet-4-6", "sonnet-4-6"],
  ["claude-fable-5-1", "fable-5-1"],
  ["anthropic/claude-fable-5.2", "fable-5-2"],
  ["Claude-Haiku-5.5", "haiku-5-5"],
  ["claude-3-5-haiku-20241022", "haiku-3-5"],
  ["@cf/zai-org/glm-4.7-flash", null],
  ["openai/gpt-5.6-sol", "gpt-5.6-sol"],
  ["custom-x/openai/GPT-6.1-Sol", "gpt-6.1-sol"],
  ["gpt-4.1-2025-04-14", "gpt-4.1"],
  ["chatgpt/gpt-6.2-sol", "gpt-6.2-sol"],
  ["openai/gpt-6.2-astra-2026-11-18", "gpt-6.2-astra"],
  ["openrouter/openai/gpt-6.2-astra-pro", "gpt-6.2-astra"],
  ["openrouter/openai/gpt-6.2-sol-pro-20261117", "gpt-6.2-sol"],
  ["openrouter/openai/gpt-6.2-astra-pro:batch", null],
  ["openrouter/openai/gpt-5.6-sol-pro", "gpt-5.6-sol"],
  ["openrouter/openai/gpt-6-luna-pro", "gpt-6-luna"],
  ["openrouter/openai/gpt-6.3-astra-pro", null],
  ["gpt-5.5-pro", "gpt-5.5-pro"],
  ["chatgpt/gpt-6.3-astra", "gpt-6.3-astra"],
  ["claude-opus-5-6", "opus-5-6"],
  ["custom-kc/k3.2-flash", "kimi-k3.2-flash"],
  ["moonshotai/kimi-k3", "kimi-k3"],
  ["@cf/moonshotai/kimi-k2.7-code", "kimi-k2.7-code"],
  ["custom-x/kimi/K3.1-Pro", "kimi-k3.1-pro"],
  ["moonshotai/kimi-k3:batch", null],
  ["kimi-k2-0905-preview", null],
  ["google-ai-studio/gemini-4-neon", "gemini-4-neon"],
  ["google/gemini-3.1-pro", "gemini-3.1-pro"],
  ["gemini-3.1-pro-preview", "gemini-3.1-pro"],
  ["gemini-3.1-pro-preview-customtools", "gemini-3.1-pro"],
  ["google/gemini-3-flash-preview", "gemini-3-flash"],
  ["gemini-2.5-flash-preview-tts", null],
  ["google/gemini-2.5-pro", null],
  ["custom-x/gemini-claude-opus-4-5-thinking", "opus-4-5"],
  ["gpt-5-chat-latest", null],
  ["gpt-5.3-codex", null],
  ["kiro/auto", null],
  ["", null]
]) {
  assert.equal(u.priceKey(name), key, name);
}
console.log("PASS a model is priced by its name whatever wraps it, and a dated or prefixed name is the same model");

// ---- prices ----
const opus = u.priceFor("anthropic/claude-opus-5.5");
assert.deepEqual(opus, { input: 4, write5m: 5, write1h: 8, read: 0.2, output: 20 });
assert.equal(u.priceFor("claude-fable-5-1").read, 0.25);
assert.deepEqual(u.priceFor("anthropic/claude-fable-5.2"), { input: 8, write5m: 10, write1h: 16, read: 0.2, output: 40 });
assert.deepEqual(u.priceFor("claude-mythos-5-2"), u.priceFor("claude-fable-5-2"));
assert.equal(u.priceFor("claude-sonnet-5-5").read, 0.1);
assert.equal(u.priceFor("claude-sonnet-5").read, 0.2);
assert.equal(u.priceFor("claude-opus-4-8").read, 0.5);
assert.equal(u.priceFor("@cf/zai-org/glm-4.7-flash"), null);
// Haiku 5.5 is dearer over 100,000 prompt tokens, cache reads included.
assert.equal(u.priceFor("claude-haiku-5-5", 100_000).input, 0.1);
assert.equal(u.priceFor("claude-haiku-5-5", 100_001).input, 0.5);
assert.equal(u.priceFor("claude-opus-5-5", 900_000).input, 4);
// 1M input = $4, 1M cache read = $0.20, 1M 5-minute write = $5, 1M 1-hour write = $8, 1M output = $20.
near(u.costOf("claude-opus-5-5", { input: 1_000_000, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0 }), 4);
near(u.costOf("claude-opus-5-5", { input: 0, cacheRead: 1_000_000, cacheWrite: 0, cacheWrite1h: 0, output: 0 }), 0.2);
near(u.costOf("claude-opus-5-5", { input: 0, cacheRead: 0, cacheWrite: 1_000_000, cacheWrite1h: 0, output: 0 }), 5);
near(u.costOf("claude-opus-5-5", { input: 0, cacheRead: 0, cacheWrite: 1_000_000, cacheWrite1h: 1_000_000, output: 0 }), 8);
near(u.costOf("claude-opus-5-5", { input: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 1_000_000 }), 20);
// A turn as the resident makes it: 12 new, 30,000 read, 400 written for an hour, 250 out.
near(u.costOf("anthropic/claude-opus-5-5", { input: 12, cacheRead: 30_000, cacheWrite: 400, cacheWrite1h: 400, output: 250 }), (12 * 4 + 30_000 * 0.2 + 400 * 8 + 250 * 20) / 1e6);
// A long Haiku 5.5 prompt is priced at the higher rate in full, even the part read from the cache.
near(u.costOf("claude-haiku-5-5", { input: 1_000, cacheRead: 150_000, cacheWrite: 0, cacheWrite1h: 0, output: 1_000 }), (1_000 * 0.5 + 150_000 * 0.05 + 1_000 * 2.5) / 1e6);
assert.equal(u.costOf("@cf/zai-org/glm-4.7-flash", { input: 1, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 1 }), null);
console.log("PASS each call is priced at Anthropic's list price, with each model's own cache-read rate, 5-minute and 1-hour writes, and Haiku 5.5's long-prompt rate");
// GPT: OpenAI's list price, one 30-minute write rate, and a dearer rate in full past 272,000 prompt tokens.
assert.deepEqual(u.priceFor("openai/gpt-6.1-sol"), { input: 2, write5m: 2.5, write1h: 2.5, read: 0.1, output: 10 });
assert.equal(u.priceFor("gpt-6.1-sol", 272_000).input, 2);
assert.equal(u.priceFor("gpt-6.1-sol", 272_001).input, 4);
// GPT-5.6 Sol's promotion ended with November.
const [SOL_PROMOTION_OVER] = u.PRICE_DAYS;
assert.equal(u.priceFor("gpt-5.6-sol", 150_000, SOL_PROMOTION_OVER - 1).input, 4);
assert.deepEqual(u.priceFor("gpt-5.6-sol", 150_000, SOL_PROMOTION_OVER), { input: 5, write5m: 6.25, write1h: 6.25, read: 0.5, output: 30 });
assert.equal(u.priceFor("gpt-5.6-sol", 300_000, SOL_PROMOTION_OVER - 1).output, 30);
assert.deepEqual(u.priceFor("gpt-5.6-sol", 300_000, SOL_PROMOTION_OVER), { input: 10, write5m: 12.5, write1h: 12.5, read: 1, output: 45 });
assert.equal(u.priceFor("gpt-5-mini", 900_000).input, 0.25);
near(u.costOf("openai/gpt-6.1-sol", { input: 400, cacheRead: 600, cacheWrite: 0, cacheWrite1h: 0, output: 20 }), (400 * 2 + 600 * 0.1 + 20 * 10) / 1e6);
for (const [name, standard, long] of [
  ["chatgpt/gpt-6.2-sol", { input: 2, write5m: 2.5, write1h: 2.5, read: 0.1, output: 10 }, { input: 4, write5m: 5, write1h: 5, read: 0.2, output: 15 }],
  ["chatgpt/gpt-6.3-astra", { input: 8, write5m: 10, write1h: 10, read: 0.4, output: 40 }, { input: 16, write5m: 20, write1h: 20, read: 0.8, output: 60 }],
  ["openai/gpt-6.2-astra", { input: 8, write5m: 10, write1h: 10, read: 0.4, output: 40 }, { input: 16, write5m: 20, write1h: 20, read: 0.8, output: 60 }],
  ["openrouter/openai/gpt-6.2-astra-pro", { input: 8, write5m: 10, write1h: 10, read: 0.4, output: 40 }, { input: 16, write5m: 20, write1h: 20, read: 0.8, output: 60 }]
]) {
  assert.deepEqual(u.priceFor(name), standard);
  assert.deepEqual(u.priceFor(name, 272_000), standard);
  assert.deepEqual(u.priceFor(name, 272_001), long);
  const tokens = { input: 400, cacheRead: 1024, cacheWrite: 1536, cacheWrite1h: 0, output: 50 };
  near(u.costOf(name, tokens), (400 * standard.input + 1024 * standard.read + 1536 * standard.write5m + 50 * standard.output) / 1e6);
}
assert.equal(u.KIRO_USD_PER_CREDIT, 0.02);
console.log("PASS GPT is priced at OpenAI's list price, long prompts past 272,000 tokens at the long rate, and Kiro at $20 for 1,000 credits");
// Kimi and Gemini, and the changes Google announced: a call keeps the price of its day.
const [, NEW_YEAR, GEMINI_WRITES] = u.PRICE_DAYS;
assert.deepEqual([NEW_YEAR, GEMINI_WRITES].map((day) => new Date(day).toISOString()), ["2027-01-01T08:00:00.000Z", "2027-01-12T08:00:00.000Z"]);
assert.deepEqual(u.priceFor("claude-opus-5-6"), u.priceFor("claude-opus-5-5"));
assert.deepEqual(u.priceFor("claude-sonnet-5-6"), u.priceFor("claude-sonnet-5-5"));
assert.deepEqual(u.priceFor("custom-kc/k3.2-flash"), { input: 0.3, write5m: 0.3, write1h: 0.6, read: 0.006, output: 1.2 });
assert.deepEqual(u.priceFor("@cf/moonshotai/kimi-k2.6"), { input: 0.95, write5m: 0.95, write1h: 0.95, read: 0.16, output: 4 });
assert.deepEqual(u.priceFor("google/gemini-3.1-pro", 200_000), { input: 2, write5m: 2, write1h: 2, read: 0.2, output: 12 });
assert.deepEqual(u.priceFor("google/gemini-3.1-pro", 200_001), { input: 4, write5m: 4, write1h: 4, read: 0.4, output: 18 });
assert.deepEqual(u.priceFor("google/gemini-3.8-flash", 0, NEW_YEAR - 1), { input: 0.75, write5m: 0.75, write1h: 0.75, read: 0.075, output: 3.75 });
assert.deepEqual(u.priceFor("google/gemini-3.8-flash", 0, NEW_YEAR), { input: 1.5, write5m: 1.5, write1h: 1.5, read: 0.15, output: 7.5 });
assert.equal(u.priceFor("gemini-4-neon", 0, GEMINI_WRITES - 1).write5m, 3);
assert.deepEqual(u.priceFor("gemini-4-neon", 0, GEMINI_WRITES), { input: 3, write5m: 3.75, write1h: 3.75, read: 0.15, output: 15 });
assert.deepEqual(u.priceFor("google-vertex-ai/google/gemini-4-argon", 0, GEMINI_WRITES), u.priceFor("gemini-4-carbon", 0, GEMINI_WRITES));
console.log("PASS Kimi and Gemini are priced at their list prices, Gemini 3.1 Pro dearer past 200,000 tokens, and an announced change counts from its day");

// ---- turn labels ----
const now = "2026-10-27 12:00";
assert.equal(u.noteKind("[10-27 12:00] 在吗"), null);
assert.equal(u.noteKind(u.checkinPrompt(now)), "checkin");
assert.equal(u.noteKind(u.heartbeatPrompt(now, 30, 1, 3)), "heartbeat");
assert.equal(u.noteKind(`${u.ALARM_PREFIX}: 喝水)`), "alarm");
assert.equal(u.noteKind(u.letterPrompt(now, true)), "letter");
assert.equal(u.noteKind("(Not from them: something else.)"), "note");
assert.deepEqual(u.usageLabel({ asked: "[10-27] hi", letter: false, task: false, proactive: false }), { kind: "chat", via: "web" });
assert.deepEqual(u.usageLabel({ asked: "[10-27] hi", letter: false, task: false, messenger: "telegram", proactive: false }), { kind: "chat", via: "telegram" });
assert.deepEqual(u.usageLabel({ asked: "[10-27] hi", letter: false, task: false, messenger: "wecom", proactive: false }), { kind: "chat", via: "wecom" });
assert.deepEqual(u.usageLabel({ asked: "[10-27] [group chat \"周末\" with them and 旦九, where you are 麻薯. …]\n嗯", letter: false, task: false, proactive: false, group: true }), { kind: "group", via: "web" });
assert.deepEqual(u.usageLabel({ asked: u.checkinPrompt(now), letter: false, task: false, proactive: true }), { kind: "checkin", via: "" });
assert.deepEqual(u.usageLabel({ asked: u.heartbeatPrompt(now, 30, 1, 3), letter: false, task: false, proactive: true }), { kind: "heartbeat", via: "" });
assert.deepEqual(u.usageLabel({ asked: u.letterPrompt(now, false), letter: true, task: false, proactive: false }), { kind: "letter", via: "" });
assert.deepEqual(u.usageLabel({ asked: "(Not from them: a task t_0123456789 reported.)", letter: false, task: true, proactive: true }), { kind: "task", via: "" });
console.log("PASS each turn is labelled by what it answers (theirs, a check-in, a heartbeat, an alarm, the letter, a task) and the door it came in by");

// ---- rows from steps ----
const label = { kind: "chat", via: "telegram" };
const anthropicStep = {
  stepNumber: 1,
  model: { provider: "anthropic.messages", modelId: "anthropic/claude-opus-5-5" },
  usage: {
    inputTokens: 30_412,
    inputTokenDetails: { noCacheTokens: 12, cacheReadTokens: 30_000, cacheWriteTokens: 400 },
    outputTokens: 250,
    outputTokenDetails: { textTokens: 170, reasoningTokens: 80 },
    raw: { input_tokens: 12, cache_read_input_tokens: 30_000, cache_creation_input_tokens: 400, cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 300 } }
  },
  toolCalls: [{ toolName: "memory_recall" }, { toolName: "web_search" }, { toolName: "memory_recall" }],
  text: "this is never kept"
};
const entry = u.entryOf(anthropicStep, label, 1000, "1h");
assert.deepEqual(entry, {
  kind: "chat",
  via: "telegram",
  at: 1000,
  model: "anthropic/claude-opus-5-5",
  step: 1,
  input: 12,
  cacheRead: 30_000,
  cacheWrite: 400,
  cacheWrite1h: 300,
  output: 250,
  reasoning: 80,
  tools: ["memory_recall", "web_search"]
});
assert.ok(!JSON.stringify(entry).includes("never kept"));
// A provider that does not split the write: it is taken to be the TTL the resident asked for.
const unsplit = { ...anthropicStep, usage: { ...anthropicStep.usage, raw: undefined } };
assert.equal(u.entryOf(unsplit, label, 1, "1h").cacheWrite1h, 400);
assert.equal(u.entryOf(unsplit, label, 1, "5m").cacheWrite1h, 0);
// An OpenAI-style answer: cached reads only, no breakdown of the rest.
const openai = { model: { modelId: "openai/gpt-5.6-sol" }, usage: { inputTokens: 1_000, inputTokenDetails: { cacheReadTokens: 600 }, outputTokens: 20, outputTokenDetails: {} } };
assert.deepEqual(
  { input: u.entryOf(openai, label, 1, "1h").input, read: u.entryOf(openai, label, 1, "1h").cacheRead, write: u.entryOf(openai, label, 1, "1h").cacheWrite },
  { input: 400, read: 600, write: 0 }
);
// A normalized GPT write must not inherit the resident's Claude cache lifetime.
const pro = u.entryOf({ ...openai, model: { modelId: "openrouter/openai/gpt-6.2-astra-pro" }, usage: {
  ...openai.usage, inputTokenDetails: { noCacheTokens: 250, cacheReadTokens: 600, cacheWriteTokens: 150 },
  outputTokenDetails: { reasoningTokens: 12 }
} }, label, 1, "1h");
assert.deepEqual([pro.input, pro.cacheRead, pro.cacheWrite, pro.cacheWrite1h, pro.output, pro.reasoning], [250, 600, 150, 0, 20, 12]);
near(u.costOf(pro.model, pro), (250 * 8 + 600 * 0.4 + 150 * 10 + 20 * 40) / 1e6);
// Nor must a Kimi one: its writes are five-minute ones unless asked otherwise.
const kimi = u.entryOf({ ...openai, model: { modelId: "custom-kc/k3.2-flash" }, usage: {
  ...openai.usage, inputTokenDetails: { noCacheTokens: 250, cacheReadTokens: 600, cacheWriteTokens: 150 }
} }, label, 1, "1h");
assert.deepEqual([kimi.input, kimi.cacheRead, kimi.cacheWrite, kimi.cacheWrite1h], [250, 600, 150, 0]);
// Asked for an hour (kimi-cache.ts), the write is priced as one: $0.60 per million on K3.2 Flash, twice the input.
const kimiHour = u.entryOf({ ...openai, model: { modelId: "custom-kc/k3.2-flash" }, response: { headers: { "x-resident-cache-ttl": "1h" } },
  usage: { ...openai.usage, raw: { prompt_tokens_details: { cached_tokens: 600, cache_write_tokens: 150 } } } }, label, 1, "1h");
assert.deepEqual([kimiHour.input, kimiHour.cacheRead, kimiHour.cacheWrite, kimiHour.cacheWrite1h], [250, 600, 150, 150]);
near(u.costOf(kimiHour.model, kimiHour), (250 * 0.3 + 600 * 0.006 + 150 * 0.6 + 20 * 1.2) / 1e6);
// Nothing reported, nothing recorded.
assert.equal(u.entryOf({ usage: { inputTokens: undefined, inputTokenDetails: {}, outputTokens: undefined, outputTokenDetails: {} } }, label, 1, "1h"), null);
assert.equal(u.entryOf({}, label, 1, "1h"), null);
console.log("PASS a row keeps a step's tokens, its 1-hour share of the cache write, its thinking and tool names, and no words");

// ---- the store ----
const db = new DatabaseSync(":memory:");
const sql = (strings, ...values) => {
  const statement = db.prepare(strings.join("?"));
  if (statement.columns().length) return statement.all(...values);
  statement.run(...values);
  return [];
};
const store = new u.UsageStore(sql);
new u.UsageStore(sql); // a second start finds the table already there
const DAY = 86_400_000;
const t0 = Date.parse("2026-10-27T04:00:00Z");
const row = (at, extra = {}) => ({ ...entry, at, ...extra });
store.add(row(t0 - 100 * DAY)); // older than 90 days: gone at the next prune
store.add(row(t0 - 10 * DAY));
store.add(row(t0 - 3 * DAY, { model: "@cf/zai-org/glm-4.7-flash", cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, input: 2_000, tools: [] }));
store.add(row(t0 - 60_000));
store.add(row(t0, { model: "claude-haiku-5-5", input: 1_000, cacheRead: 150_000, cacheWrite: 0, cacheWrite1h: 0, output: 1_000 }));
assert.equal(sql`SELECT COUNT(*) AS n FROM res_usage`[0].n, 4);
const local = { hour: 12, minute: 0 }; // 04:00Z is noon in Shanghai
const spans = u.usageSpans(t0, local);
assert.equal(spans.today, Date.parse("2026-10-26T16:00:00Z"));
assert.equal(spans.week, spans.today - 6 * DAY);
assert.equal(spans.month, spans.today - 29 * DAY);
const today = store.totals(spans.today);
assert.equal(today.calls, 2);
assert.equal(today.unpriced, 0);
near(today.cost, u.costOf("anthropic/claude-opus-5-5", entry) + u.costOf("claude-haiku-5-5", { input: 1_000, cacheRead: 150_000, cacheWrite: 0, cacheWrite1h: 0, output: 1_000 }));
assert.equal(today.cacheRead, 180_000);
const week = store.totals(spans.week);
assert.equal(week.calls, 3);
assert.equal(week.unpriced, 1);
assert.equal(week.input, 12 + 2_000 + 1_000);
assert.equal(store.totals(spans.month).calls, 4);
const first = store.rows(null, 2);
assert.equal(first.rows.length, 2);
assert.equal(first.more, true);
assert.equal(first.rows[0].model, "claude-haiku-5-5");
assert.deepEqual(first.rows[1].tools, ["memory_recall", "web_search"]);
near(first.rows[1].cost, u.costOf("anthropic/claude-opus-5-5", entry));
const next = store.rows(first.rows[1].id, 2);
assert.equal(next.rows.length, 2);
assert.equal(next.more, false);
assert.equal(next.rows[0].cost, null);
assert.deepEqual(next.rows[0].tools, []);
// A turn began cold when its first call found little in the cache, whatever the calls after its tools read.
const beats = new DatabaseSync(":memory:");
const beatStore = new u.UsageStore((strings, ...values) => {
  const statement = beats.prepare(strings.join("?"));
  if (statement.columns().length) return statement.all(...values);
  statement.run(...values);
  return [];
});
const beat = (at, step, input, cacheRead, kind = "heartbeat") => beatStore.add({ ...entry, kind, at, step, input, cacheRead, cacheWrite: 0, cacheWrite1h: 0 });
beat(t0, 0, 9_000, 0, "chat");
assert.equal(beatStore.beganCold("heartbeat", t0), false, "none yet");
beat(t0 + 1, 0, 300, 9_000);
assert.equal(beatStore.beganCold("heartbeat", t0), false);
beat(t0 + 2, 0, 9_300, 0);
beat(t0 + 3, 1, 100, 9_300);
assert.equal(beatStore.beganCold("heartbeat", t0), true);
assert.equal(beatStore.beganCold("heartbeat", t0 + 3), false, "of an earlier quiet time");
// Kiro reports credits, not tokens: a row of credits is priced at $20 for 1,000, and a table made before the column existed gains it.
const before = store.totals(spans.today).cost;
store.add(u.creditsEntry(0.25, "kiro/auto", label, t0 - 1000));
store.add(u.creditsEntry(0.5, "kiro/auto", label, t0 - 500));
assert.equal(u.creditsEntry(0, "kiro/auto", label, t0), null);
assert.equal(store.totals(spans.today).credits, 0.75);
assert.equal(store.totals(spans.today).unpriced, 0, "calls with credits are not counted as unpriced");
assert.equal(store.totals(spans.week).unpriced, 1, "the model without a price is still counted");
assert.equal(store.rows(null, 1).rows[0].credits, 0.5);
near(store.rows(null, 1).rows[0].cost, 0.01);
near(store.totals(spans.today).cost - before, 0.015);
// Each model gets the long rate past its own line: Haiku 5.5 past 100,000, Gemini 3.1 Pro past 200,000, GPT past 272,000.
const banded = new DatabaseSync(":memory:");
const bandedStore = new u.UsageStore((strings, ...values) => {
  const statement = banded.prepare(strings.join("?"));
  if (statement.columns().length) return statement.all(...values);
  statement.run(...values);
  return [];
});
const prompt = (model, input) => ({ ...entry, model, at: t0, input, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0 });
bandedStore.add(prompt("gpt-6.1-sol", 150_000));
bandedStore.add(prompt("gpt-6.1-sol", 300_000));
bandedStore.add(prompt("claude-haiku-5-5", 150_000));
bandedStore.add(prompt("gemini-3.1-pro", 150_000));
bandedStore.add(prompt("gemini-3.1-pro", 250_000));
near(bandedStore.totals(0).cost, (150_000 * 2 + 300_000 * 4 + 150_000 * 0.5 + 150_000 * 2 + 250_000 * 4) / 1e6);
// totals() groups in SQL what rows() prices one by one: around every price change and every long-prompt line, for the
// models that change or have a long rate, both must come to the same money.
for (const day of u.PRICE_DAYS) for (const at of [day - 1, day]) for (const line of [0, ...u.LONG_PROMPTS]) for (const more of [0, 1])
  for (const model of ["gpt-5.6-sol", "gemini-3.8-flash", "gemini-4-neon", "gemini-3.1-pro", "claude-haiku-5-5", "custom-kc/k3.2-flash"])
    bandedStore.add({ ...prompt(model, line + more), at, output: 1_000 });
for (const at of [NEW_YEAR, GEMINI_WRITES]) bandedStore.add({ ...prompt("gemini-4-neon", 1_000), at, cacheWrite: 5_000 });
const every = bandedStore.rows(null, 1_000).rows;
assert.equal(every.length, bandedStore.totals(0).calls);
assert.ok(Math.abs(every.reduce((sum, one) => sum + one.cost, 0) - bandedStore.totals(0).cost) < 1e-9);
near(every[0].cost - every[1].cost, (5_000 * 0.75) / 1e6);
// GPT on flex is half price; in pro mode the prompt is several passes added up, which does not make it a long one.
const runs = [["flex", 0.5, 1], ["pro", 1, 0], ["pro flex", 0.5, 0], [undefined, 1, 1]];
for (const [run, rate, long] of runs) {
  const was = bandedStore.totals(0).cost;
  bandedStore.add({ ...prompt("openai/gpt-6.1-sol", 300_000), run });
  const cost = (rate * 300_000 * (long ? 4 : 2)) / 1e6;
  const [one] = bandedStore.rows(null, 1).rows;
  assert.equal(one.run, run);
  near(one.cost, cost);
  assert.ok(Math.abs(bandedStore.totals(0).cost - was - cost) < 1e-9, String(run));
}
const ranOn = (modelId, serviceTier) => u.entryOf({ model: { modelId }, usage: { inputTokens: 5, outputTokens: 1 }, response: { headers: { "x-resident-gpt-run": "pro flex" } }, ...(serviceTier ? { providerMetadata: { openai: { serviceTier } } } : {}) }, label, 0, "1h").run;
assert.deepEqual([ranOn("openai/gpt-5.2"), ranOn("openai/gpt-5.6-sol", "default"), ranOn("openrouter/openai/gpt-5.6-sol", "flex"), ranOn("openrouter/openai/gpt-5.6-sol", "default"), ranOn("custom-x/gpt-5.6-sol")],
  ["pro flex", "pro", "pro flex", "pro", "pro"]);
const old = new DatabaseSync(":memory:");
const oldSql = (strings, ...values) => {
  const statement = old.prepare(strings.join("?"));
  if (statement.columns().length) return statement.all(...values);
  statement.run(...values);
  return [];
};
old.exec("CREATE TABLE res_usage (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, model TEXT NOT NULL, kind TEXT NOT NULL, via TEXT NOT NULL, step INTEGER NOT NULL, input INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, cache_write_1h INTEGER NOT NULL, output INTEGER NOT NULL, reasoning INTEGER NOT NULL, tools TEXT NOT NULL)");
old.exec("INSERT INTO res_usage VALUES (1, 5, 'openrouter/openai/gpt-6.2-astra-pro', 'chat', 'telegram', 0, 250, 600, 150, 150, 20, 12, '')");
const migrated = new u.UsageStore(oldSql);
const oldPro = migrated.rows(null).rows[0];
assert.equal(oldPro.credits, 0);
near(oldPro.cost, u.costOf(pro.model, pro));
near(migrated.totals(0).cost, oldPro.cost);
assert.equal(migrated.totals(0).unpriced, 0);
console.log("PASS credits rows are priced into the totals, each model takes its own long-prompt rate, and an older table gets the column");
console.log("PASS the store sums today, 7 and 30 days from her midnight, pages back by row, prices on reading, and drops rows older than 90 days");
