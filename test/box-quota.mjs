// What each helper has left (acp-box/quota.mjs, the `quota` frame of src/box-protocol.ts, the registry's store): the
// parsers against outputs captured from real helpers (test/quota-samples/, sanitized), Kiro's /usage through the fake
// `kiro-cli acp` (test/fake-acp.cjs), agy's through the fake agy (test/fake-agy.cjs), the box answering an ask over
// a fake socket, and what the resident keeps. No Worker, no real helper, no quota spent. Usage: node test/box-quota.mjs
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "box-quota-"));
await build({ entryPoints: ["src/box-registry.ts", "src/box-protocol.ts"], bundle: true, platform: "node", format: "esm", outdir: dir, outExtension: { ".js": ".mjs" }, logLevel: "error" });
const at = (path) => import(pathToFileURL(join(process.cwd(), path)).href);
const { BoxRegistry } = await at(join(dir, "box-registry.mjs"));
const { parseBoxFrame } = await at(join(dir, "box-protocol.mjs"));
const quota = await at("acp-box/quota.mjs");
const { runLink } = await at("acp-box/link.mjs");

const sample = (name) => readFileSync(join("test/quota-samples", name), "utf8");
const work = mkdtempSync(join(tmpdir(), "box-quota-"));
const LOG = join(work, "log.ndjson");
writeFileSync(LOG, "");
const logged = () => readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
/** A wrapper the plug can run: the fakes get what they need from it, since the plugs pass on only a few names. */
function wrapper(name, script, env) {
  const bin = join(work, name);
  const vars = Object.entries(env).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(" ");
  writeFileSync(bin, `#!/bin/sh\n${vars} exec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(process.cwd(), script))} "$@"\n`);
  chmodSync(bin, 0o755);
  return bin;
}
const T0 = Date.UTC(2026, 11, 9, 5, 40);

let failures = 0;
async function step(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${name}\n${error.stack ?? error}`);
  }
}

await step("Claude: a turn's rate_limit_event gives the 5-hour and 7-day windows left and when they reset", async () => {
  quota.resetQuota();
  const none = await quota.claudeQuota();
  assert.deepEqual(none.meters, []);
  assert.match(none.note, /No Claude turn/);
  const event = JSON.parse(sample("claude-rate-limit-event.json"));
  quota.noteClaudeLimits(event.rate_limit_info, T0);
  assert.deepEqual(await quota.claudeQuota(), {
    at: T0,
    meters: [{ name: "5h", left: 88, resetsAt: 1796809800_000 }, { name: "7d", left: 89, resetsAt: 1796796000_000 }],
    note: "From the last Claude turn on this box"
  });
  // An older CLI with only the representative window, and a window that is used up.
  assert.deepEqual(quota.claudeReport({ status: "rejected", rateLimitType: "seven_day_opus", resetsAt: 10 }, T0).meters, [{ name: "7d Opus", left: 0, resetsAt: 10_000 }]);
  assert.deepEqual(quota.claudeReport({ status: "allowed" }, T0).meters, [], "no window named: nothing guessed");
});

await step("Kiro: /usage's data gives the plan, its credits with the reset date, and bonus credits with expiry", async () => {
  const report = quota.kiroReport(JSON.parse(sample("kiro-usage.json")), T0);
  assert.equal(report.plan, "KIRO PRO");
  assert.deepEqual(report.meters, [
    { name: "Credits", left: 0, used: 1000, limit: 1000, unit: "credits", resetsAt: Date.UTC(2027, 0, 1) },
    { name: "Promo bonus", left: 0, used: 4000, limit: 4000, unit: "credits", expiresAt: T0 + 23 * 86_400_000 },
    { name: "Event bonus credits", left: 83.8, used: 1616.25, limit: 10000, unit: "credits", expiresAt: T0 + 53 * 86_400_000 }
  ]);
  assert.match(quota.kiroReport({ success: false, message: "no" }, T0).error, /did not report/);
});

await step("agy: /usage's groups give each 5-hour and weekly bucket; the epoch is no reset time; not signed in is said", async () => {
  const report = quota.agyReport(sample("agy-usage.json"), T0);
  assert.deepEqual(report.meters, [
    { name: "Gemini Models · 7d", left: 98.6, resetsAt: Date.parse("2026-12-13T03:42:15Z") },
    { name: "Gemini Models · 5h", left: 98.4, resetsAt: Date.parse("2026-12-09T09:49:50Z") },
    { name: "Claude and GPT models · 7d", left: 100 },
    { name: "Claude and GPT models · 5h", left: 100 }
  ]);
  const unsigned = quota.agyReport(sample("agy-unsigned.txt"), T0);
  assert.match(unsigned.error, /Not signed in to agy/);
  assert.doesNotMatch(JSON.stringify(unsigned), /accounts\.google|client_id/, "the sign-in link is not passed on");
  // agy's own refusals (an account Google wants verified) are said as agy said them, without links, and are not
  // taken for an agy that answers /usage with a model turn.
  assert.equal(quota.agyReport(sample("agy-usage-error.json"), T0).error, "agy: /usage failed: retrieving quota summary: failed to retrieve user quota summary: PERMISSION_DENIED (code 403): Verify your account to continue.".slice(0, 135));
  const eligible = quota.agyReport(sample("agy-not-eligible.txt"), T0);
  assert.match(eligible.error, /^agy: Eligibility check failed: .*not eligible/);
  assert.doesNotMatch(eligible.error, /https?:/);
  assert.equal(quota.agyReport(sample("agy-usage.json"), T0).meters.length, 4, "and the next answer is read as before");
});

await step("cached: a reading is kept for its time, shared while it is read, and a failure is kept too", async () => {
  let now = 0;
  let reads = 0;
  let fail = false;
  const read = quota.cached(async () => {
    reads += 1;
    if (fail) throw new Error("helper broke");
    return { at: now, meters: [] };
  }, 1000, () => now);
  await Promise.all([read(), read(), read()]);
  assert.equal(reads, 1);
  now = 999;
  await read();
  assert.equal(reads, 1);
  now = 1000;
  fail = true;
  assert.equal((await read()).error, "helper broke");
  await read();
  assert.equal(reads, 2, "a failure is not asked again at once");
});

await step("Kiro: the box opens kiro-cli acp in its own throwaway home, asks /usage with no prompt, and cleans up", async () => {
  const before = new Set(readdirSync(tmpdir()).filter((name) => name.startsWith("acp-box-")));
  process.env.KIRO_BIN = wrapper("kiro-cli", "test/fake-acp.cjs", { FAKE_LOG: LOG });
  const KEY = "ksk_quota_0123456789abcdef";
  const report = await quota.kiroQuota(KEY);
  assert.equal(report.plan, "KIRO PRO");
  assert.equal(report.meters.length, 3);
  const entries = logged();
  const start = entries.find((entry) => entry.start).start;
  assert.deepEqual(start.args, ["acp", "--agent", "resident", "--model", "auto", "--trust-tools="]);
  assert.equal(start.env.KIRO_API_KEY, KEY, "the machine's key, as a turn has it");
  assert.equal(start.agent.prompt, "");
  assert.deepEqual(entries.find((entry) => entry.execute).execute.command, { command: "usage", args: {} });
  assert.ok(!entries.some((entry) => entry.prompt), "no prompt: no credits spent");
  const after = readdirSync(tmpdir()).filter((name) => name.startsWith("acp-box-") && !before.has(name));
  assert.deepEqual(after, [], "the home is removed");
  process.env.KIRO_BIN = join(work, "no-such-kiro");
  const broken = await quota.kiroQuota(KEY);
  assert.match(broken.error, /Kiro could not report its usage/);
  assert.ok(!JSON.stringify(broken).includes(KEY));
});

await step("agy: the box runs agy -p /usage as its own user; one not signed in is ended by the timeout", async () => {
  quota.resetQuota();
  writeFileSync(LOG, "");
  const ok = await quota.agyQuota(wrapper("agy", "test/fake-agy.cjs", { FAKE_AGY_LOG: LOG }));
  assert.equal(ok.meters.length, 4);
  assert.deepEqual(logged()[0].usage.args, ["-p", "/usage", "--output-format", "json"]);
  const started = Date.now();
  const unsigned = await quota.agyQuota(wrapper("agy-unsigned", "test/fake-agy.cjs", { FAKE_AGY_AUTH_FAIL: "1" }), 800);
  assert.match(unsigned.error, /Not signed in to agy/);
  assert.ok(Date.now() - started < 5000);
});

await step("agy: one that sends /usage to the model is not asked again, so the page never spends its quota", async () => {
  quota.resetQuota();
  writeFileSync(LOG, "");
  const turned = await quota.agyQuota(wrapper("agy-turn", "test/fake-agy.cjs", { FAKE_AGY_MODEL_TURN: "1", FAKE_AGY_LOG: LOG }));
  assert.match(turned.error, /does not answer \/usage without a model turn/);
  const again = await quota.agyQuota(wrapper("agy-turn", "test/fake-agy.cjs", { FAKE_AGY_MODEL_TURN: "1", FAKE_AGY_LOG: LOG }));
  assert.match(again.error, /does not answer/);
  assert.equal(logged().length, 1, "asked once");
  quota.resetQuota();
});

await step("the wire: a quota frame is cleaned field by field; a bad plug name or an extra top-level field is refused", () => {
  const frame = parseBoxFrame(JSON.stringify({ t: "quota", plugs: {
    kiro: { at: 5, plan: "PRO\u0000", secret: "x", meters: [{ name: "Credits", left: 140, used: 3, limit: 10, unit: "credits", extra: 1 }, { name: 7, left: "x", used: -1 }, null] },
    agy: { at: Date.now() + 60_000, meters: "no", error: "e".repeat(400) }
  } }));
  assert.equal(frame.t, "quota");
  assert.deepEqual(frame.plugs.kiro, { at: 5, plan: "PRO", meters: [{ name: "Credits", left: 100, used: 3, limit: 10, unit: "credits" }, { name: "?", left: null }] });
  assert.ok(frame.plugs.agy.at <= Date.now(), "a time ahead of the resident's is the resident's now");
  assert.equal(frame.plugs.agy.error.length, 140);
  assert.deepEqual(frame.plugs.agy.meters, []);
  for (const bad of [{ t: "quota", plugs: { "Bad plug": {} } }, { t: "quota", plugs: {}, extra: 1 }, { t: "quota", plugs: [] }, { t: "quota", plugs: { kiro: "x" } }, { t: "quota" }]) {
    assert.equal(parseBoxFrame(JSON.stringify(bad)), null, JSON.stringify(bad));
  }
});

await step("the resident keeps each box's last answer per plug; a new answer replaces it; revoking drops it", async () => {
  const db = new DatabaseSync(":memory:");
  const sql = (strings, ...values) => {
    const statement = db.prepare(strings.join("?"));
    return /^\s*SELECT/i.test(strings[0]) ? statement.all(...values) : (statement.run(...values), []);
  };
  const store = new BoxRegistry(sql);
  const pair = async (name) => store.pair({ code: (await store.code()).code, name });
  const a = await pair("Mac");
  const b = await pair("Cloud");
  store.quota(a.boxId, { kiro: { at: 1, meters: [] }, claude: { at: 2, meters: [{ name: "5h", left: 50 }] } });
  store.quota(b.boxId, { agy: { at: 3, meters: [] } });
  assert.deepEqual(store.quotas().map((row) => [row.boxName, row.plug, row.report.at]), [["Mac", "claude", 2], ["Mac", "kiro", 1], ["Cloud", "agy", 3]]);
  store.quota(a.boxId, { claude: { at: 4, meters: [] } });
  assert.deepEqual(store.quotas().map((row) => [row.boxName, row.plug, row.report.at]), [["Mac", "claude", 4], ["Cloud", "agy", 3]]);
  store.revoke(b.boxId);
  store.quota(b.boxId, { agy: { at: 5, meters: [] } });
  assert.deepEqual(store.quotas().map((row) => row.boxName), ["Mac"], "a revoked box's answer is dropped");
});

await step("the box answers an ask with the plugs that are up, keys blanked; it never sends one unasked", async () => {
  const sent = [];
  let socket;
  class Socket {
    constructor() {
      socket = this;
      this.readyState = 1;
      setTimeout(() => this.onopen?.(), 1);
    }
    send(data) { sent.push(data); }
    close() { this.readyState = 3; }
  }
  const KEY = "sk-ant-oat-quota-secret-123";
  const engines = {
    claude: { check: async () => null, turn: async () => {}, quota: async () => ({ at: 1, meters: [{ name: "5h", left: 40 }], note: `token ${KEY}` }) },
    kiro: { check: async () => "No Kiro API key on this machine", turn: async () => {}, quota: async () => assert.fail("a plug that is down is not asked") },
    agy: { check: async () => null, turn: async () => {}, quota: async () => { throw new Error("broke"); } }
  };
  const link = runLink({ url: "wss://r.example/box/v1/link", token: "bt_x", name: "Mac", engines, secrets: () => [KEY], WebSocketImpl: Socket, backoff: { min: 5, max: 20 } });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(sent.filter((data) => data.includes('"quota"')).length, 0, "nothing unasked");
  socket.onmessage({ data: JSON.stringify({ t: "quota", extra: 1 }) });
  socket.onmessage({ data: JSON.stringify({ t: "quota" }) });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const answers = sent.map((data) => JSON.parse(data)).filter((frame) => frame.t === "quota");
  assert.equal(answers.length, 1, "an ask with a field the protocol does not name is dropped");
  assert.deepEqual(Object.keys(answers[0].plugs).sort(), ["agy", "claude"]);
  assert.equal(answers[0].plugs.claude.note, "token [key]");
  assert.equal(answers[0].plugs.agy.error, "broke");
  assert.ok(parseBoxFrame(sent.find((data) => data.includes('"quota"'))), "the resident takes the box's answer");
  link.stop();
});

rmSync(work, { recursive: true, force: true });
rmSync(dir, { recursive: true, force: true });
console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
