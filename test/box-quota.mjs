// What each helper has left (acp-box/quota.mjs, the `quota` frame of src/box-protocol.ts, the registry's store): the
// parsers against outputs captured from real helpers (test/quota-samples/, sanitized), the reader's caching and
// backoff, Kiro's /usage through the fake `kiro-cli acp` (test/fake-acp.cjs), agy's through the fake agy
// (test/fake-agy.cjs), the box answering an ask over a fake socket, and what the resident keeps. No Worker, no real
// helper, no quota spent. Usage: node test/box-quota.mjs
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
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
const { SAY } = quota;
const { runLink, FEATURES_HEADER } = await at("acp-box/link.mjs");

const sample = (name) => readFileSync(join("test/quota-samples", name), "utf8");
const work = mkdtempSync(join(tmpdir(), "box-quota-"));
// Claude Code's working folder, which run.mjs makes, is this test's own.
process.env.BOX_CWD = join(work, "chat");
const claudeRun = await at("acp-box/claude/run.mjs");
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
const fakeAgy = (name, env = {}) => wrapper(name, "test/fake-agy.cjs", { FAKE_AGY_LOG: LOG, FAKE_AGY_VERSION: "1.5.21", ...env });
const asked = () => logged().filter((entry) => entry.usage).length;
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const T0 = Date.UTC(2026, 11, 9, 5, 40);
const EMAIL = "someone@example.com";
const boxLog = [];
quota.configureQuota({ dir: null, log: (line) => boxLog.push(line) });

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
  const none = await quota.claudeQuota(undefined, T0);
  assert.deepEqual([none.meters, none.note], [[], SAY.claudeNone]);
  quota.noteClaudeLimits(JSON.parse(sample("claude-rate-limit-event.json")).rate_limit_info, T0);
  assert.deepEqual(await quota.claudeQuota(undefined, T0), {
    at: T0,
    meters: [{ name: "5h", left: 88, resetsAt: 1796809800_000 }, { name: "7d", left: 89, resetsAt: 1796796000_000 }],
    note: SAY.claudeFrom
  });
});

await step("Claude: readings merge by window; an event without utilization keeps what is known; a passed reset shows none", async () => {
  quota.resetQuota();
  const five = { utilization: 0.2, resetsAt: 1796809800, status: "allowed" };
  quota.noteClaudeLimits({ status: "allowed", unifiedWindows: { five_hour: five } }, T0);
  quota.noteClaudeLimits({ status: "allowed", rateLimitType: "seven_day", utilization: 30, resetsAt: 1796796000_000 }, T0 + 1);
  quota.noteClaudeLimits({ status: "allowed" }, T0 + 2);
  quota.noteClaudeLimits({ status: "allowed", rateLimitType: "five_hour", resetsAt: 1796809800 }, T0 + 3);
  let read = await quota.claudeQuota(undefined, T0);
  assert.deepEqual(read.meters, [{ name: "5h", left: 80, resetsAt: 1796809800_000 }, { name: "7d", left: 70, resetsAt: 1796796000_000 }],
    "a percent (30) and milliseconds are read as such; status-only events wipe nothing");
  assert.equal(read.at, T0 + 1);
  read = await quota.claudeQuota(undefined, 1796796000_000);
  assert.deepEqual(read.meters[1], { name: "7d", left: null, resetsAt: 1796796000_000 }, "a window past its reset is not shown with its old percent");
  quota.noteClaudeLimits({ rateLimitType: "five_hour", resetsAt: 1796827800, status: "allowed" }, T0 + 4);
  assert.equal((await quota.claudeQuota(undefined, T0)).meters[0].left, null, "a new window with no utilization yet is unknown");
  quota.noteClaudeLimits({ status: "rejected", rateLimitType: "five_hour" }, T0 + 5);
  assert.equal((await quota.claudeQuota(undefined, T0)).meters[0].left, 0);
});

await step("Claude: claude/run.mjs hands the SDK's rate_limit_event to the quota while the turn streams on", async () => {
  quota.resetQuota();
  const lines = [];
  await claudeRun.turn({ model: "claude-opus-5-5", system: "s", history: [], prompt: [{ type: "text", text: "hi" }] }, (line) => lines.push(line), new AbortController().signal, {
    credential: () => "",
    async *query() {
      yield { type: "system", subtype: "init" };
      yield JSON.parse(sample("claude-rate-limit-event.json"));
      for (const event of [
        { type: "message_start", message: { id: "m", role: "assistant", model: "claude-opus-5-5", usage: { input_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "OK" } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
        { type: "message_stop" }
      ]) yield { type: "stream_event", event };
      yield { type: "rate_limit_event", rate_limit_info: { status: "allowed" } };
      yield { type: "result", subtype: "success", is_error: false };
    }
  });
  assert.ok(lines.some((line) => line.e?.type === "message_stop"), "the reply still streams");
  assert.ok(!lines.some((line) => line.error), JSON.stringify(lines));
  assert.deepEqual((await quota.claudeQuota(undefined, T0)).meters.map((meter) => meter.left), [88, 89]);
});

await step("Kiro: /usage's data gives the plan, its credits with the reset date, and bonus credits with expiry; names are scrubbed", async () => {
  const report = quota.kiroReport(JSON.parse(sample("kiro-usage.json")), T0);
  assert.equal(report.plan, "KIRO PRO");
  assert.deepEqual(report.meters, [
    { name: "Credits", left: 0, used: 1000, limit: 1000, unit: "credits", resetsAt: Date.UTC(2027, 0, 1) },
    { name: "Promo bonus", left: 0, used: 4000, limit: 4000, unit: "credits", expiresAt: T0 + 23 * 86_400_000 },
    { name: "Event bonus credits", left: 83.8, used: 1616.25, limit: 10000, unit: "credits", expiresAt: T0 + 53 * 86_400_000 }
  ]);
  const odd = quota.kiroReport({ success: true, data: { planName: `PRO for ${EMAIL}`, bonusCredits: [{ name: "/home/someone gift abcdefghijklmnopqrstuvwxyz0123", used: 1, total: 2 }] } }, T0);
  assert.equal(odd.plan, "PRO for [email]");
  assert.equal(odd.meters[0].name, "~ gift [token]");
  assert.equal(quota.kiroReport({ success: false, message: EMAIL }, T0).error, SAY.kiroNone);
});

await step("agy: /usage's groups give each bucket; refusals map to fixed sentences; only num_turns > 0 counts as spent", async () => {
  const report = quota.agyReport(sample("agy-usage.json"), T0);
  assert.deepEqual(report.meters, [
    { name: "Gemini Models · 7d", left: 98.6, resetsAt: Date.parse("2026-12-13T03:42:15Z") },
    { name: "Gemini Models · 5h", left: 98.4, resetsAt: Date.parse("2026-12-09T09:49:50Z") },
    { name: "Claude and GPT models · 7d", left: 100 },
    { name: "Claude and GPT models · 5h", left: 100 }
  ]);
  const cases = [
    [sample("agy-unsigned.txt"), SAY.agySignedOut, true],
    [sample("agy-not-eligible.txt"), SAY.agyVerify, true],
    [sample("agy-usage-error.json"), SAY.agyVerify, true],
    [JSON.stringify({ status: "ERROR", error: "PERMISSION_DENIED (code 403)" }), SAY.agyDenied, true],
    [JSON.stringify({ status: "ERROR", error: `quota lookup failed for ${EMAIL} at /home/someone/.gemini` }), SAY.agyNone, false],
    [JSON.stringify({ status: "SUCCESS", num_turns: 0, result: { usage: "a new shape" } }), SAY.agyNone, false],
    ["", SAY.agyNone, false]
  ];
  for (const [output, sentence, stop] of cases) {
    const got = quota.agyReport(output, T0);
    assert.deepEqual([got.error, Boolean(got.stop), Boolean(got.spent)], [sentence, stop, false], output.slice(0, 60));
  }
  const spent = quota.agyReport(JSON.stringify({ status: "SUCCESS", num_turns: 1 }), T0);
  assert.deepEqual([spent.error, spent.stop, spent.spent], [SAY.agyTurn, true, true]);
});

await step("scrubbing: links, emails, home folders and token-like strings never leave the box", () => {
  assert.equal(quota.scrubText(`see https://x.y/z?a=1 for ${EMAIL} in /home/someone/.config and C:\\Users\\Someone\\x token ya29.abcdefghijklmnopqrstuvwxyz012345`, 200),
    "see for [email] in ~/.config and ~\\x token ya29.[token]");
});

await step("the reader keeps a reading 15 minutes, backs off failures up to hours, and stops on what only a person can fix", async () => {
  let now = 0;
  let reads = 0;
  let next = () => ({ at: now, meters: [] });
  const read = quota.quotaReader(async () => (reads += 1, next()), { now: () => now });
  await Promise.all([read(), read(), read()]);
  assert.equal(reads, 1, "callers share one read");
  now = quota.OK_MS - 1;
  await read();
  assert.equal(reads, 1);
  now = quota.OK_MS;
  next = () => ({ at: now, meters: [], error: SAY.kiroNone });
  await read();
  const waits = [];
  for (let i = 0; i < 9; i += 1) {
    const before = reads;
    const start = now;
    while (reads === before) {
      now += 60_000;
      await read();
    }
    waits.push(now - start);
  }
  assert.deepEqual(waits.slice(0, 4), [5, 10, 20, 40].map((m) => m * 60_000), "each failure in a row waits twice as long");
  assert.equal(waits.at(-1), 6 * 60 * 60_000, "up to 6 hours");
  next = () => ({ at: now, meters: [], error: SAY.agyVerify, stop: true });
  now += 7 * 60 * 60_000;
  const stopped = await read();
  assert.equal(stopped.stop, undefined, "stop stays on the box");
  const count = reads;
  now += 100 * 60 * 60_000;
  assert.equal((await read()).error, SAY.agyVerify);
  assert.equal(reads, count, "not tried again");
  next = () => ({ at: now, meters: [{ name: "5h", left: 1 }] });
  read.recovered();
  assert.equal((await read()).meters.length, 1, "a turn that went well lets it read again");
});

await step("the reader gives the last reading while a turn runs, and a read that hangs ends at its deadline", async () => {
  let reads = 0;
  const busy = quota.quotaReader(async () => (reads += 1, { at: Date.now(), meters: [] }), { skipWhenBusy: true });
  assert.equal((await busy({ busy: true })).note, SAY.busy);
  assert.equal(reads, 0, "nothing run during a turn");
  const stuck = quota.quotaReader(() => new Promise(() => {}), { deadlineMs: 50 });
  assert.equal((await stuck()).error, SAY.late);
  assert.equal((await stuck()).error, SAY.late, "and the next ask is not stuck behind it");
});

await step("Kiro: the box opens kiro-cli acp in a throwaway home, asks /usage with no prompt, within a deadline", async () => {
  const before = new Set(readdirSync(tmpdir()).filter((name) => name.startsWith("acp-box-")));
  const KEY = "ksk_quota_0123456789abcdef";
  writeFileSync(LOG, "");
  process.env.KIRO_BIN = wrapper("kiro-cli", "test/fake-acp.cjs", { FAKE_LOG: LOG });
  const report = await quota.kiroQuota(KEY);
  assert.deepEqual([report.plan, report.meters.length], ["KIRO PRO", 3]);
  const entries = logged();
  const start = entries.find((entry) => entry.start).start;
  assert.deepEqual(start.args, ["acp", "--agent", "resident", "--model", "auto", "--trust-tools="]);
  assert.equal(start.env.KIRO_API_KEY, KEY, "the machine's key, as a turn has it");
  assert.deepEqual(entries.find((entry) => entry.execute).execute.command, { command: "usage", args: {} });
  assert.ok(!entries.some((entry) => entry.prompt), "no prompt: no credits spent");

  process.env.KIRO_BIN = wrapper("kiro-hang", "test/fake-acp.cjs", { FAKE_LOG: LOG, FAKE_KIRO_QUOTA: "hang" });
  const started = Date.now();
  assert.equal((await quota.kiroQuota(KEY, 600)).error, SAY.kiroLate);
  assert.ok(Date.now() - started < 5000);
  process.env.KIRO_BIN = wrapper("kiro-auth", "test/fake-acp.cjs", { FAKE_LOG: LOG, FAKE_KIRO_QUOTA: "auth" });
  boxLog.length = 0;
  const auth = await quota.kiroQuota(KEY);
  assert.deepEqual([auth.error, auth.stop], [SAY.kiroAuth, true]);
  assert.ok(!JSON.stringify(auth).includes("example.com"));
  assert.match(boxLog.join("\n"), /401 Unauthorized.*\[email\]/, "what Kiro said stays in the box's log, scrubbed");
  process.env.KIRO_BIN = join(work, "no-such-kiro");
  assert.equal((await quota.kiroQuota(KEY)).error, SAY.kiroNone);
  const after = readdirSync(tmpdir()).filter((name) => name.startsWith("acp-box-") && !before.has(name));
  assert.deepEqual(after, [], "every home is removed");
});

await step("agy: an older agy is not asked; 1.5.21 answers; a signed-out one is ended at the deadline", async () => {
  writeFileSync(LOG, "");
  assert.deepEqual([(await quota.agyQuota({ bin: fakeAgy("agy-old", { FAKE_AGY_VERSION: "1.5.20" }) })).error, asked()], [SAY.agyOld, 0], "checked for free first");
  const ok = await quota.agyQuota({ bin: fakeAgy("agy") });
  assert.equal(ok.meters.length, 4);
  assert.deepEqual(logged().find((entry) => entry.usage).usage.args, ["-p", "/usage", "--output-format", "json"]);
  const unsigned = await quota.agyQuota({ bin: fakeAgy("agy-unsigned", { FAKE_AGY_AUTH_FAIL: "1" }), deadlineMs: 800 });
  assert.equal(unsigned.error, SAY.agySignedOut);
  assert.equal((await quota.agyQuota({ bin: join(work, "no-such-agy") })).error, SAY.agyMissing);
  const slow = join(work, "agy-slow");
  writeFileSync(slow, "#!/bin/sh\nsleep 5\necho 1.5.21\n", { mode: 0o755 });
  assert.equal((await quota.agyQuota({ bin: slow, deadlineMs: 300 })).error, SAY.agyLate, "slow to start is not missing");
});

await step("agy: one that ignores SIGTERM is killed with its whole process group at the deadline", async () => {
  const pids = join(work, "pids.json");
  const started = Date.now();
  const report = await quota.agyQuota({ bin: fakeAgy("agy-hang", { FAKE_AGY_HANG: "1", FAKE_AGY_PIDS: pids }), deadlineMs: 800 });
  assert.equal(report.error, SAY.agyLate);
  assert.ok(Date.now() - started < 5000);
  const [agy, child] = JSON.parse(readFileSync(pids, "utf8"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(!alive(agy) && !alive(child), "agy and what it started are gone");
});

await step("agy: a version on stderr is read; one that cannot be read is not called old; a held-open answer is still read", async () => {
  writeFileSync(LOG, "");
  const onStderr = await quota.agyQuota({ bin: fakeAgy("agy-stderr", { FAKE_AGY_VERSION_ON_STDERR: "1" }) });
  assert.equal(onStderr.meters.length, 4, "1.5.21 on stderr is 1.5.21");
  writeFileSync(LOG, "");
  const unknown = await quota.agyQuota({ bin: fakeAgy("agy-odd", { FAKE_AGY_VERSION: "agy dev build" }) });
  assert.equal(unknown.error, SAY.agyVersion);
  assert.ok(!unknown.stop, "not a state only a person can fix: asked again later");
  assert.equal(asked(), 0, "and /usage is not asked of it");
  const oldOne = await quota.agyQuota({ bin: fakeAgy("agy-old2", { FAKE_AGY_VERSION: "1.4.9" }) });
  assert.deepEqual([oldOne.error, oldOne.stop], [SAY.agyOld, true]);
  const pids = join(work, "held.json");
  const started = Date.now();
  const held = await quota.agyQuota({ bin: fakeAgy("agy-held", { FAKE_AGY_HOLD: "1", FAKE_AGY_PIDS: pids }), deadlineMs: 800 });
  assert.equal(held.meters.length, 4, "the whole answer was printed before the deadline");
  assert.ok(Date.now() - started < 5000);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(!alive(JSON.parse(readFileSync(pids, "utf8"))[0]), "the child holding the pipes is gone");
});

await step("on quit, a helper still running for a quota read is killed with its group", async () => {
  const pids = join(work, "quit.json");
  const reading = quota.agyQuota({ bin: fakeAgy("agy-quit", { FAKE_AGY_HANG: "1", FAKE_AGY_PIDS: pids }), deadlineMs: 30_000 });
  const started = Date.now();
  while (!existsSync(pids) && Date.now() - started < 5000) await new Promise((resolve) => setTimeout(resolve, 50));
  quota.stopHelpers();
  const report = await reading;
  assert.ok(Date.now() - started < 5000, "it did not wait for the deadline");
  assert.ok(report.error);
  const [agy, child] = JSON.parse(readFileSync(pids, "utf8"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(!alive(agy) && !alive(child));
});

await step("agy: its error text, an email in it, stays in the box's log; the resident gets a fixed sentence", async () => {
  boxLog.length = 0;
  const report = await quota.agyQuota({ bin: fakeAgy("agy-error", { FAKE_AGY_ERROR: `quota lookup failed for ${EMAIL} under /home/someone` }) });
  assert.equal(report.error, SAY.agyNone);
  assert.ok(!JSON.stringify(report).includes("example") && !JSON.stringify(report).includes("someone"));
  assert.match(boxLog.join("\n"), /quota agy: .*\[email\] under ~/);
});

await step("agy: a version that sent /usage to the model is remembered on disk and not asked again, until agy is updated", async () => {
  const state = mkdtempSync(join(work, "state-"));
  quota.configureQuota({ dir: state, log: (line) => boxLog.push(line) });
  writeFileSync(LOG, "");
  const turned = fakeAgy("agy-turn", { FAKE_AGY_MODEL_TURN: "1", FAKE_AGY_VERSION: "1.6.0" });
  assert.equal((await quota.agyQuota({ bin: turned })).error, SAY.agyTurn);
  assert.deepEqual(JSON.parse(readFileSync(join(state, "agy-usage.json"), "utf8")), { noUsage: "1.6.0" });
  assert.equal(statSync(join(state, "agy-usage.json")).mode & 0o777, 0o600);
  // A box that restarted (a fresh reader) still does not ask it.
  const fresh = quota.quotaReader(() => quota.agyQuota({ bin: turned }));
  assert.equal((await fresh()).error, SAY.agyTurn);
  assert.equal(asked(), 1, "asked once, ever");
  assert.equal((await quota.agyQuota({ bin: fakeAgy("agy-new", { FAKE_AGY_VERSION: "1.6.1" }) })).meters.length, 4, "a new version is asked");
  quota.configureQuota({ dir: null, log: (line) => boxLog.push(line) });
});

await step("the wire: a quota frame is cleaned field by field; a bad entry is dropped, not the connection", () => {
  const frame = parseBoxFrame(JSON.stringify({ t: "quota", plugs: {
    kiro: { at: 5, plan: "PRO\u0000", secret: "x", meters: [{ name: "Credits", left: 140, used: 3, limit: 10, unit: "credits", extra: 1 }, { name: 7, left: "x", used: -1 }, null] },
    agy: { at: Date.now() + 60_000, meters: "no", error: "e".repeat(400), off: true },
    "Bad plug": {},
    claude: "not a report"
  } }));
  assert.deepEqual(Object.keys(frame.plugs), ["kiro", "agy"]);
  assert.deepEqual(frame.plugs.kiro, { at: 5, plan: "PRO", meters: [{ name: "Credits", left: 100, used: 3, limit: 10, unit: "credits" }, { name: "?", left: null }] });
  assert.ok(frame.plugs.agy.at <= Date.now(), "a time ahead of the resident's is the resident's now");
  assert.deepEqual([frame.plugs.agy.error.length, frame.plugs.agy.off, frame.plugs.agy.meters], [140, true, []]);
  assert.deepEqual(parseBoxFrame(JSON.stringify({ t: "quota", plugs: {} })), { t: "quota", plugs: {} }, "done");
  for (const bad of [{ t: "quota", plugs: {}, extra: 1 }, { t: "quota", plugs: [] }, { t: "quota", plugs: "x" }, { t: "quota" }]) {
    assert.equal(parseBoxFrame(JSON.stringify(bad)), null, JSON.stringify(bad));
  }
});

await step("the resident keeps each box's last reading per plug, drops plugs it no longer offers, and a revoked box's", async () => {
  const db = new DatabaseSync(":memory:");
  const sql = (strings, ...values) => {
    const statement = db.prepare(strings.join("?"));
    return /^\s*SELECT/i.test(strings[0]) ? statement.all(...values) : (statement.run(...values), []);
  };
  const store = new BoxRegistry(sql);
  const pair = async (name) => store.pair({ code: (await store.code()).code, name });
  const a = await pair("Mac");
  const b = await pair("Cloud");
  const rows = () => store.quotas().map((row) => [row.boxName, row.plug, row.report.at]);
  store.quota(a.boxId, { kiro: { at: 1, meters: [] } });
  store.quota(a.boxId, { claude: { at: 2, meters: [{ name: "5h", left: 50 }] } });
  store.quota(b.boxId, { agy: { at: 3, meters: [] } });
  assert.deepEqual(rows(), [["Mac", "claude", 2], ["Mac", "kiro", 1], ["Cloud", "agy", 3]]);
  // Paired in the same millisecond, they still come in the order they were paired (box ids are random).
  db.exec("UPDATE res_box SET created_at = 1");
  assert.deepEqual(rows(), [["Mac", "claude", 2], ["Mac", "kiro", 1], ["Cloud", "agy", 3]], "same created_at, paired order");
  assert.deepEqual(store.list(new Set()).map((box) => box.name), ["Mac", "Cloud"]);
  store.quota(a.boxId, { claude: { at: 4, meters: [] } });
  assert.deepEqual(rows(), [["Mac", "claude", 4], ["Mac", "kiro", 1], ["Cloud", "agy", 3]], "one plug's reading leaves the others");
  store.hello(a.boxId, "Mac", ["claude"], { kiro: "No Kiro API key on this machine" });
  assert.deepEqual(rows(), [["Mac", "claude", 4], ["Cloud", "agy", 3]]);
  store.revoke(b.boxId);
  store.quota(b.boxId, { agy: { at: 5, meters: [] } });
  assert.deepEqual(rows().map(([name]) => name), ["Mac"]);
});

/** A box over a fake socket: what it sent, and a way to send it frames. */
async function fakeBox(engines, options = {}) {
  const sent = [];
  const box = { sent, headers: null };
  class Socket {
    constructor(url, init) {
      box.socket = this;
      box.headers = init.headers;
      this.readyState = 1;
      setTimeout(() => this.onopen?.(), 1);
    }
    send(data) { sent.push(data); }
    close() { this.readyState = 3; }
  }
  box.link = runLink({ url: "wss://r.example/box/v1/link", token: "bt_x", name: "Mac", engines, WebSocketImpl: Socket, backoff: { min: 5, max: 20 }, ...options });
  await new Promise((resolve) => setTimeout(resolve, 30));
  box.frames = () => sent.map((data) => JSON.parse(data)).filter((frame) => frame.t === "quota");
  box.ask = async (ms = 50) => {
    box.socket.onmessage({ data: JSON.stringify({ t: "quota" }) });
    await new Promise((resolve) => setTimeout(resolve, ms));
  };
  return box;
}

await step("the box says it answers quota asks; it answers one plug at a time, cheapest first, then done; keys blanked", async () => {
  const KEY = "sk-ant-oat-quota-secret-123";
  const order = [];
  const engines = {
    agy: { check: async () => null, turn: async () => {}, quota: async () => (order.push("agy"), { at: 1, meters: [] }) },
    kiro: { check: async () => "No Kiro API key on this machine", turn: async () => {}, quota: async () => assert.fail("a plug that is down is not asked") },
    claude: { check: async () => null, turn: async () => {}, quota: async () => (order.push("claude"), { at: 1, meters: [{ name: "5h", left: 40 }], note: `token ${KEY}` }) }
  };
  const box = await fakeBox(engines, { secrets: () => [KEY] });
  assert.equal(box.headers[FEATURES_HEADER], "quota");
  assert.equal(box.frames().length, 0, "nothing unasked");
  box.socket.onmessage({ data: JSON.stringify({ t: "quota", extra: 1 }) });
  await box.ask();
  assert.deepEqual(order, ["claude", "agy"]);
  assert.deepEqual(box.frames().map((frame) => Object.keys(frame.plugs)), [["claude"], ["agy"], []], "an ask with an unknown field is dropped");
  assert.equal(box.frames()[0].plugs.claude.note, "token [key]");
  for (const data of box.sent.filter((one) => one.includes('"quota"'))) assert.ok(parseBoxFrame(data));
  box.link.stop();
});

await step("the box: a reader that throws gives a fixed sentence; a running turn is passed on; a good turn lets readings retry", async () => {
  let release;
  const seen = [];
  let recovered = 0;
  const agyQuota = async (options) => (seen.push(options), { at: 1, meters: [] });
  agyQuota.recovered = () => (recovered += 1);
  const engines = {
    agy: { check: async () => null, turn: async (body, write) => (await new Promise((resolve) => (release = resolve)), write({ done: { credits: null } })), quota: agyQuota },
    kiro: { check: async () => null, turn: async () => {}, quota: async () => { throw new Error(`failed for ${EMAIL}`); } }
  };
  const lines = [];
  const box = await fakeBox(engines, { log: (line) => lines.push(line) });
  box.socket.onmessage({ data: JSON.stringify({ t: "turn", id: "a".repeat(32), plug: "agy", body: {} }) });
  await box.ask();
  assert.deepEqual(seen, [{ busy: true }]);
  const kiro = box.frames().find((frame) => frame.plugs.kiro).plugs.kiro;
  assert.equal(kiro.error, SAY.failed);
  assert.ok(!JSON.stringify(box.frames()).includes("example.com"));
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(recovered, 1);
  await box.ask();
  assert.deepEqual(seen.at(-1), { busy: false });
  box.link.stop();
});

await step("BOX_QUOTA=off or AGY_QUOTA=off: the box runs nothing for those helpers and says they are off", async () => {
  const ran = [];
  const engines = Object.fromEntries(["claude", "kiro", "agy"].map((plug) => [plug, { check: async () => null, turn: async () => {}, quota: async () => (ran.push(plug), { at: 1, meters: [] }) }]));
  const box = await fakeBox(engines);
  try {
    process.env.AGY_QUOTA = "off";
    await box.ask();
    assert.deepEqual(ran, ["claude", "kiro"]);
    const agy = box.frames().find((frame) => frame.plugs.agy).plugs.agy;
    assert.deepEqual([agy.off, agy.meters, agy.note], [true, [], SAY.off]);
    assert.equal(parseBoxFrame(JSON.stringify({ t: "quota", plugs: { agy } })).plugs.agy.off, true, "the resident keeps it");
    process.env.BOX_QUOTA = " OFF ";
    ran.length = 0;
    await box.ask();
    assert.deepEqual(ran, []);
    assert.ok(quota.quotaOff("kiro") && quota.quotaOff("claude"));
    delete process.env.BOX_QUOTA;
    assert.ok(!quota.quotaOff("kiro") && quota.quotaOff("agy"));
  } finally {
    delete process.env.AGY_QUOTA;
    delete process.env.BOX_QUOTA;
    box.link.stop();
  }
});

assert.ok(!existsSync(join(process.cwd(), "agy-usage.json")));
rmSync(work, { recursive: true, force: true });
rmSync(dir, { recursive: true, force: true });
console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
