// The box's checks of its own helpers (acp-box/engines.mjs): whether kiro-cli and agy run on this machine, how rarely
// a signed-in account is asked, and how a helper that was down comes back. Shell scripts stand in for the helpers.
// Usage: node test/box-helpers.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ACCOUNT_MS, KIRO_UNREACHABLE, accountCheck, agyHereCheck, agySignedIn, createEngines, localCheck } from "../acp-box/engines.mjs";
import * as quota from "../acp-box/quota.mjs";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "box-helpers-"));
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
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (ready, what) => {
  for (let i = 0; i < 400; i++) {
    if (await ready()) return;
    await tick(10);
  }
  assert.fail(`never: ${what}`);
};

await step("the box's engines use the machine's key; a key or helper in the turn is replaced", async () => {
  const creds = { kiro: "ksk_local_0123456789abcdef" };
  const engines = createEngines(creds, { base: () => "http://127.0.0.1:1" }, { reachable: async () => true });
  // Without a model the turn is turned down before any helper starts, and the line says why.
  const lines = [];
  await engines.kiro.turn({ key: "from-the-wire", helper: "other", system: "", messages: [] }, (line) => lines.push(line), new AbortController().signal);
  assert.deepEqual(lines.map((line) => Object.keys(line)), [["error"]]);
  assert.ok(!JSON.stringify(lines).includes("from-the-wire"));
});

await step("Kiro without IPv4 egress is announced as down with a one-line reason, not tried every turn", async () => {
  const bin = process.env.KIRO_BIN;
  process.env.KIRO_BIN = process.execPath;
  try {
    const unreachable = createEngines({ kiro: "ksk_x" }, { base: () => "" }, { reachable: async () => false });
    assert.equal(await unreachable.kiro.check(), KIRO_UNREACHABLE);
    assert.ok(KIRO_UNREACHABLE.length <= 140 && !KIRO_UNREACHABLE.includes("\n"));
    assert.match(KIRO_UNREACHABLE, /IPv4/);
    const fine = createEngines({ kiro: "ksk_x" }, { base: () => "" }, { reachable: async () => true });
    assert.equal(await fine.kiro.check(), null);
    const keyless = createEngines({}, { base: () => "" }, { reachable: async () => true });
    assert.match(await keyless.kiro.check(), /No Kiro API key/);
    assert.match(await createEngines({}, { base: () => "" }).claude.check(), /No Claude setup token/);
  } finally {
    if (bin === undefined) delete process.env.KIRO_BIN;
    else process.env.KIRO_BIN = bin;
  }
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const withEnv = async (vars, fn) => {
  const before = Object.fromEntries(Object.keys(vars).map((name) => [name, process.env[name]]));
  Object.assign(process.env, vars);
  try {
    return await fn();
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
};
// A shell helper that writes each command it was started with to `calls`, then does `body`.
const counting = (name, calls, body) => {
  const file = resolve(join(dir, name));
  writeFileSync(file, `#!/bin/sh\necho "$1" >> '${calls}'\n${body}\n`, { mode: 0o755 });
  return file;
};
const lines = (file, what) => readFileSync(file, "utf8").split("\n").filter((line) => (what ? line === what : line)).length;

await step("agy checks its executable and reports missing Google sign-in", async () => {
  let clock = 0;
  const engine = createEngines({}, { base: () => "" }, { now: () => clock }).agy;
  const fake = join(dir, "fake-agy");
  const script = `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo 1.5.20
  exit 0
fi
`;
  await withEnv({ AGY_BIN: join(dir, "not-installed") }, async () => {
    assert.match(await engine.check("start"), /agy is not installed/);
    process.env.AGY_BIN = resolve(fake);
    writeFileSync(fake, `${script}echo 'Authentication required' >&2\nexit 1\n`, { mode: 0o755 });
    assert.match(await engine.check("timer"), /agy acp --login.*sign in with Google/, "installed since: the next timer sees it");
    writeFileSync(fake, `${script}echo 'Error: Eligibility check failed: Verify your account to continue.' >&2\necho 'https://accounts.google.com/v3/signin/continue?plt=EXAMPLE' >&2\nexit 1\n`);
    clock += ACCOUNT_MS.every;
    assert.match(await engine.check("connect"), /Google asks to verify this agy account/, "not taken for a signed-out agy, though its link says signin");
    writeFileSync(fake, `${script}echo gemini-test\n`);
    clock += ACCOUNT_MS.downStart;
    assert.match(await engine.check("connect"), /verify/, "a reconnect does not ask again");
    assert.equal(await engine.check("start"), null, "signed in and the box restarted: it works again");
  });
});

await step("agy's account check: rare whatever it said; a restart recovers a plug that was down; failed turns an hour apart", async () => {
  let clock = 0;
  let asked = 0;
  let answer = null;
  const check = accountCheck(async () => (asked++, answer), { now: () => clock });
  assert.equal(await check("start"), null, "no record: checked");
  assert.equal(asked, 1);
  for (let i = 0; i < 300; i++) await check("timer");
  assert.equal(asked, 1, "the 5-minute re-check does not ask a working account");
  clock = ACCOUNT_MS.every - 1;
  await Promise.all([check("start"), check("connect")]);
  assert.equal(asked, 1, "a restart or reconnect inside 6 hours does not ask");
  clock = ACCOUNT_MS.every;
  assert.equal([await check("connect"), asked][1], 2, "after 6 hours it asks once");
  clock += 100 * ACCOUNT_MS.every;
  for (let i = 0; i < 300; i++) await check("timer");
  assert.equal(asked, 2, "the re-check never asks a working account on its own, however old the check");
  assert.equal([await check("connect"), asked][1], 3);
  // A failure the check cannot see (a bare 403) sets nothing off.
  for (let i = 0; i < 50; i++) {
    check.turned({ status: "error", error: "PERMISSION_DENIED 403" });
    clock += 5 * MINUTE;
    await check("timer");
  }
  assert.equal(asked, 3, "50 failed turns it cannot explain ask nothing");
  // A sign-in failure lets the timer ask, at most once an hour.
  const from = clock;
  for (let i = 0; i < 24; i++) {
    check.turned({ status: "error", error: "Authentication required: sign in again" });
    clock += 5 * MINUTE;
    await check("timer");
  }
  assert.equal(clock - from, 2 * HOUR);
  assert.equal(asked, 5, "24 failed turns in two hours: asked twice, an hour apart");
  // Google asks to verify the account: found once, then the plug is down and asked once in 6 hours, turn or no turn.
  answer = "Google asks to verify this agy account";
  check.turned({ status: "error", error: "Eligibility check failed: Verify your account to continue" });
  clock += HOUR;
  assert.equal(await check("timer"), answer);
  const down = asked;
  for (let i = 0; i < 71; i++) {
    check.turned({ status: "error", error: "Verify your account to continue https://accounts.google.com/v3/signin/continue" });
    clock += 5 * MINUTE;
    await check("timer");
    await check("connect");
  }
  assert.equal(asked, down, "a plug that is down is not asked again inside 6 hours, by the timer or a reconnect");
  clock += 5 * MINUTE;
  assert.equal([await check("timer"), asked][1], down + 1, "then once");
  // A restart asks sooner (she signed in again), 5 minutes apart.
  clock += ACCOUNT_MS.downStart - 1;
  await check("start");
  assert.equal(asked, down + 1, "a crash loop inside 5 minutes does not ask");
  answer = null;
  clock += 1;
  assert.equal(await check("start"), null, "signed in, restarted: back at once");
  // Down, then a turn that went well (it cannot happen on a down plug, but a good turn is always a good check).
  answer = "Not signed in";
  clock += ACCOUNT_MS.every;
  assert.equal(await check("start"), "Not signed in");
  const before = asked;
  check.turned({ status: "done" });
  clock += ACCOUNT_MS.every - 1;
  assert.equal(await check("connect"), null, "a turn that went well is a good check; nothing is run");
  assert.equal(asked, before);
  // The clock set back while the box runs: the check counts from the new time, and is due 6 hours on, not never.
  clock -= 1000 * ACCOUNT_MS.every;
  assert.equal([await check("connect"), asked][1], before);
  clock += ACCOUNT_MS.every;
  assert.equal([await check("connect"), asked][1], before + 1);
});

await step("agy's account check survives restarts: a crash loop asks once, and the record is the box's own 0600 file", async () => {
  const state = mkdtempSync(join(dir, "account-"));
  quota.configureQuota({ dir: state });
  try {
    let clock = 1_000_000;
    let asked = 0;
    let answer = null;
    // A box restarting every 5 seconds for an hour (Restart=always, RestartSec=5), each a fresh process.
    for (let i = 0; i < 720; i++) {
      const check = accountCheck(async () => (asked++, answer), { now: () => clock });
      await check("start");
      clock += 5000;
    }
    assert.equal(asked, 1, "a signed-in account is asked once, not 720 times");
    const file = join(state, "agy-account.json");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { at: 1_000_000, why: null });
    // Down: 5 minutes apart at most, so signing in and restarting recovers quickly but a loop stays bounded.
    answer = "Not signed in";
    clock += ACCOUNT_MS.every;
    asked = 0;
    for (let i = 0; i < 720; i++) {
      const check = accountCheck(async () => (asked++, answer), { now: () => clock });
      await check("start");
      clock += 5000;
    }
    assert.ok(asked <= 13, `at most once in 5 minutes (${asked})`);
    // A turn that went well is kept too.
    const check = accountCheck(async () => (asked++, answer), { now: () => clock });
    await check("timer");
    check.turned({ status: "done" });
    await tick(20);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).why, null);
    const later = asked;
    await accountCheck(async () => (asked++, answer), { now: () => clock })("start");
    assert.equal(asked, later, "the next start trusts it");
  } finally {
    quota.configureQuota({});
  }
});

await step("agy's account is asked once however many checks come while it answers", async () => {
  let asked = 0;
  const answer = Promise.withResolvers();
  const check = accountCheck(() => (asked++, answer.promise));
  const all = Promise.all([check("timer"), tick().then(() => check("connect")), tick().then(() => check("start"))]);
  await tick(20);
  answer.resolve(null);
  assert.deepEqual(await all, [null, null, null]);
  assert.equal(asked, 1);
});

await step("AGY_ACCOUNT_CHECK=off: agy models is never run; an installed agy counts as usable", async () => {
  const calls = join(dir, "off-calls");
  writeFileSync(calls, "");
  const bin = counting("agy-off", calls, `[ "$1" = "--version" ] && { echo 1.5.21; exit 0; }\necho 'Authentication required' >&2; exit 1`);
  await withEnv({ AGY_BIN: bin, AGY_ACCOUNT_CHECK: "off" }, async () => {
    const engine = createEngines({}, { base: () => "" }).agy;
    assert.equal(await engine.check("start"), null);
    engine.turned({ status: "error", error: "Authentication required" });
    await engine.check("timer");
    await engine.check("connect");
    assert.equal(lines(calls, "models"), 0);
    process.env.AGY_BIN = join(dir, "not-installed");
    await until(async () => {
      await engine.check("connect");
      return /agy is not installed/.test(String(await engine.check("timer")));
    }, "it still has to be installed");
  });
});

await step("a helper too slow to answer at first comes back by itself, and a working one is not dropped for being slow", async () => {
  const LATE = "agy did not answer in time on this machine";
  const MISSING = "agy is not installed on this machine";
  // What each run answers; a run waits until it is let go.
  const runs = [];
  const check = localCheck(() => new Promise((done) => runs.push(done)));
  const answer = async (said) => { runs.shift()(said); await tick(); };

  // Started on a cold disk: down, and looked at again by the next timer, not at the next lost connection.
  const start = check("start");
  await answer(LATE);
  assert.equal(await start, LATE);
  const timer = check("timer");
  assert.equal(runs.length, 1, "the timer looks again while it is down");
  await answer(null);
  assert.equal(await timer, null);

  // The resident was updated: the box is back at once, with the look at agy behind it.
  assert.equal(await check("connect"), null, "nothing is waited for");
  assert.equal(runs.length, 1);
  assert.equal(await check("timer"), null, "nor started twice");
  await answer(LATE);
  assert.equal(await check("timer"), null, "it ran before: slow is not gone");
  assert.equal(runs.length, 0, "and the timer starts nothing for a helper that works");

  // Taken away: the next timer says so, and a reconnect still waits for nothing.
  await check("connect");
  await answer(MISSING);
  const gone = check("timer");
  await answer(MISSING);
  assert.equal(await gone, MISSING);
  assert.equal(await check("connect"), MISSING);
  await answer(null);
  assert.equal(await check("connect"), null, "back again");
  await answer(null);

  // A look that breaks changes nothing, and the next one is made all the same.
  let broken = true;
  const shaky = localCheck(async () => { if (broken) throw new Error("no more processes"); return null; });
  await assert.rejects(shaky("start"));
  broken = false;
  assert.equal(await shaky("timer"), null);
});

await step("why a helper does not run is said as it is", async () => {
  const denied = join(dir, "agy-denied");
  writeFileSync(denied, "#!/bin/sh\necho 1.5.21\n", { mode: 0o644 });
  assert.equal(await agyHereCheck(resolve(denied)), "agy could not run on this machine (EACCES)");
  assert.equal(await agyHereCheck(counting("agy-broken", join(dir, "broken-calls"), "exit 3")), "agy --version failed on this machine (exit 3)");
  assert.equal(await agyHereCheck(join(dir, "no-such-agy")), "agy is not installed on this machine");
});

await step("the 5-minute re-check starts no process for a helper that works: 300 ticks, none", async () => {
  const calls = join(dir, "tick-calls");
  writeFileSync(calls, "");
  const agy = counting("agy-tick", calls, `[ "$1" = "--version" ] && { echo 1.5.21; exit 0; }\necho gemini-test`);
  const kiro = counting("kiro-tick", calls, "echo 1.0.0");
  let probes = 0;
  await withEnv({ AGY_BIN: agy, KIRO_BIN: kiro }, async () => {
    const engines = createEngines({ kiro: "ksk_x" }, { base: () => "" }, { reachable: async () => (probes++, true) });
    assert.equal(await engines.agy.check("start"), null);
    assert.equal(await engines.kiro.check("start"), null);
    const started = lines(calls);
    assert.equal(started, 3, "agy --version, agy models, kiro-cli --version");
    for (let i = 0; i < 300; i++) {
      assert.equal(await engines.agy.check("timer"), null);
      assert.equal(await engines.kiro.check("timer"), null);
    }
    assert.equal(lines(calls), started, "no process on the timer");
    assert.equal(probes, 1, "and Kiro's reachability, being up, is not asked again");
    await engines.agy.check("connect");
    await until(() => lines(calls, "--version") === 3, "a new connection looks at the executables again");
    assert.equal(lines(calls, "models"), 1, "but not at the account");
  });
});

await step("a check whose helper ignores SIGTERM and holds its pipes is killed with its group at the deadline", async () => {
  const pids = join(dir, "check-pids");
  const bin = resolve(join(dir, "agy-stuck"));
  writeFileSync(bin, `#!/bin/sh\ntrap '' TERM\necho 'Authentication required: open the link in a browser'\nsleep 60 &\necho $! > '${pids}'\nsleep 60\n`, { mode: 0o755 });
  const started = Date.now();
  assert.match(await agySignedIn(bin, 500), /Not signed in to agy/);
  assert.equal(await agyHereCheck(bin, 500), "agy did not answer in time on this machine");
  assert.ok(Date.now() - started < 4000, "neither waited for the helper");
  await tick(200);
  const child = Number(readFileSync(pids, "utf8"));
  assert.throws(() => process.kill(child, 0), "the child holding the pipes is gone");
});

rmSync(dir, { recursive: true, force: true });
console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
