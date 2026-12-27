// The Codex plug against a fake `codex` (test/fake-codex.cjs): a streamed exec turn, thread resume, a resident
// tool call parked inside the exec process, a stopped turn, a missing sign-in, the app-server quota read with
// its reader back-off and off switch, and the resident routing `codex/…` to the plug. No real codex, no account.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { createEngines, codexSignedIn } from "../acp-box/engines.mjs";
import { startLocal } from "../acp-box/local.mjs";
import codex, { codexArgs, codexEnv, configToml, linkAuth, realCodexHome, reclaimAuth } from "../acp-box/plugs/codex.mjs";
import { codexQuota, codexReport, offReport, quotaOff, quotaReader, SAY } from "../acp-box/quota.mjs";
import { byAddress, byConversation, TURN_MS } from "../acp-box/session.mjs";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync("node_modules/.cache/codex-box-");
const temp = mkdtempSync(join(tmpdir(), "fake-codex-"));
const home = join(temp, "login-home");
const log = join(temp, "log.ndjson");
const modeFile = join(temp, "mode.txt");
const bin = join(temp, "codex");
const shellArg = (value) => `'${value.replaceAll("'", "'\\''")}'`;
mkdirSync(join(home, ".codex"), { recursive: true });
writeFileSync(join(home, ".codex", "auth.json"), '{"synthetic":true}');
writeFileSync(log, "");
writeFileSync(modeFile, "ok");
const fake = fileURLToPath(new URL("./fake-codex.cjs", import.meta.url));
writeFileSync(bin, `#!/bin/sh\nFAKE_CODEX_LOG=${shellArg(log)} FAKE_CODEX_MODE_FILE=${shellArg(modeFile)} exec ${shellArg(process.execPath)} ${shellArg(fake)} "$@"\n`, { mode: 0o755 });
const oldEnv = Object.fromEntries(["HOME", "CODEX_HOME", "CODEX_BIN", "CODEX_QUOTA", "BOX_QUOTA", "BOX_STALL_MS"].map((key) => [key, process.env[key]]));
Object.assign(process.env, { HOME: home, CODEX_HOME: join(home, ".codex"), CODEX_BIN: bin });
const setMode = (mode) => writeFileSync(modeFile, mode);
const said = (text, mark, who = "User") => ({ who, text, mark });
const tools = [{ name: "memory_recall", description: "recall", input_schema: { type: "object", properties: { query: { type: "string" } } } }];

let local;
try {
  await build({ entryPoints: ["src/kiro-box.ts", "src/box-protocol.ts"], bundle: true, platform: "node", format: "esm", outdir: dir, outExtension: { ".js": ".mjs" }, logLevel: "error" });
  const worker = await import(pathToFileURL(resolve(dir, "kiro-box.mjs")));
  const protocol = await import(pathToFileURL(resolve(dir, "box-protocol.mjs")));
  local = await startLocal();
  const engines = createEngines({}, { base: local.base });
  const logged = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map(JSON.parse);
  const execs = () => logged().filter((entry) => entry.exec).map((entry) => entry.exec);
  const lastExec = () => execs().at(-1);
  async function until(check) {
    const deadline = Date.now() + 5000;
    while (!check()) {
      assert.ok(Date.now() < deadline, "timed out waiting for fake codex");
      await delay(10);
    }
  }
  const processGone = (pid) => until(() => {
    try {
      process.kill(pid, 0);
    } catch (error) {
      return error.code === "ESRCH";
    }
    if (process.platform === "linux") {
      try {
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        const closeParen = stat.lastIndexOf(")");
        if (closeParen >= 0) {
          const state = stat.slice(closeParen + 1).trimStart()[0];
          if (state === "Z" || state === "X") return true;
        }
      } catch (error) {
        if (error.code === "ENOENT") return true;
      }
    }
    return false;
  });
  async function engineTurn(body, { signal = new AbortController().signal, lines = [] } = {}) {
    await engines.codex.turn({ model: "gpt-test", system: "SYSTEM", messages: [said("hi", "m1")], ...body },
      (line) => lines.push(line), signal);
    return lines;
  }
  const joined = (lines) => lines.filter((line) => line.text).map((line) => line.text).join("");
  // What console.log printed while `run` ran.
  async function logsOf(run) {
    const printed = [];
    const original = console.log;
    console.log = (...args) => printed.push(args.join(" "));
    try {
      await run();
    } finally {
      console.log = original;
    }
    return printed;
  }
  const filesUnder = (root) => readdirSync(root, { recursive: true }).filter((name) => statSync(join(root, name)).isFile()).length;

  await test("the plug's command, env and config: exec --json, model only when named, the token by env var only", () => {
    assert.deepEqual(codexArgs({ model: "gpt-test", threadId: null }),
      ["exec", "--json", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", "-m", "gpt-test", "-"]);
    assert.deepEqual(codexArgs({ model: "default", threadId: "t-1" }),
      ["exec", "--json", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", "resume", "t-1", "-"]);
    assert.equal(codex.problem({ model: "gpt-test" }), null);
    assert.match(codex.problem({ model: "--help" }), /not a valid/);
    const env = codexEnv("/tmp/codex-home", "the-token", { PATH: "/bin", KIRO_API_KEY: "hidden", CODEX_HOME: "/elsewhere" });
    assert.deepEqual(env, { HOME: "/tmp/codex-home", CODEX_HOME: "/tmp/codex-home", NO_COLOR: "1", AELIOS_RESIDENT_MCP_TOKEN: "the-token", PATH: "/bin" });
    const toml = configToml({ url: "http://127.0.0.1:9/mcp/x" });
    assert.match(toml, /\[mcp_servers\.resident\]/);
    assert.match(toml, /bearer_token_env_var = "AELIOS_RESIDENT_MCP_TOKEN"/);
    assert.ok(!toml.includes("the-token"), "the secret never lands in a file");
    assert.match(toml, /^web_search = "disabled"$/m, "no search where the resident may not");
    const search = configToml(null, 600, true);
    assert.ok(search.indexOf('web_search = "live"') > 0 && !search.includes("["), "a key of its own, before any table");
    assert.match(toml, /tool_timeout_sec = 600/, "a resident tool may outlast codex's own default timeout");
    assert.equal(realCodexHome({ CODEX_HOME: "/x/codex" }), "/x/codex");
    assert.equal(realCodexHome({ HOME: "/h" }), "/h/.codex");
  });

  await test("a turn streams thought and text, ends done, and resumes its thread next time with only what is new", async () => {
    setMode("ok");
    // With the web search on, as it nearly always is: Codex's own, and the thread still goes on.
    const searching = { ownSearch: true, tools: [...tools, { name: "web_search", input_schema: { type: "object" } }] };
    const first = await engineTurn({ conversation: "chat", ...searching });
    assert.equal(joined(first), "Hello from codex", JSON.stringify(first));
    assert.ok(first.some((line) => line.thought === "thinking out loud"), JSON.stringify(first));
    assert.deepEqual(first.at(-1), { done: { credits: null } });
    const started = lastExec();
    assert.match(started.prompt, /SYSTEM/);
    assert.match(started.prompt, /User: hi/);
    assert.ok(started.args.includes("-m") && started.args.includes("gpt-test"));
    assert.equal(started.authLinked, true, "the box user's sign-in is linked into the session home");
    assert.match(started.config, /mcp_servers\.resident/);
    assert.match(started.config, /web_search = "live"/);
    assert.equal(started.hasMcpToken, true);
    assert.ok(!started.config.includes(byConversation.get("codex:chat").secret));

    const second = await engineTurn({
      conversation: "chat",
      ...searching,
      messages: [said("hi", "m1"), said("Hello from codex", "m2", "You"), said("again", "m3")]
    });
    assert.equal(joined(second), "Hello from codex");
    const resumed = lastExec();
    assert.ok(resumed.args.includes("resume") && resumed.args.includes("fake-thread-1"), JSON.stringify(resumed.args));
    assert.match(resumed.prompt, /User: again/);
    assert.doesNotMatch(resumed.prompt, /User: hi/);
    assert.doesNotMatch(resumed.prompt, /SYSTEM/);
    await byConversation.get("codex:chat").drop("done");
  });

  await test("a resident tool call parks inside the exec process and its result continues the same process", async () => {
    setMode("ok");
    const before = execs().length;
    const first = await engineTurn({ conversation: "tools", tools, messages: [said("use memory", "m1")] });
    const call = first.find((line) => line.tool)?.tool;
    assert.deepEqual(call && [call.name, call.input], ["memory_recall", { query: "hello" }], JSON.stringify(first));
    assert.deepEqual(logged().findLast((entry) => entry.tools)?.tools, ["memory_recall"]);
    const second = await engineTurn({
      conversation: "tools",
      tools,
      messages: [said("use memory", "m1"), said("the result", "m2")],
      results: [{ tool_use_id: call.id, content: "remembered" }]
    });
    assert.equal(joined(second), "Memory: remembered", JSON.stringify(second));
    assert.equal(execs().length, before + 1, "one exec process for both segments");
    assert.equal(logged().findLast((entry) => entry.toolResult)?.toolResult, "remembered");
    await byConversation.get("codex:tools").drop("done");
  });

  await test("a turn stopped midway ends cancelled and its process group is gone", async () => {
    setMode("hang");
    const stop = new AbortController();
    const lines = [];
    const turn = engineTurn({ messages: [said("hang forever", "m1")] }, { signal: stop.signal, lines });
    // Stopped once it has said something: on a busy machine the process is up well before its first words.
    await until(() => joined(lines) === "partial reply");
    const pid = lastExec().pid;
    stop.abort();
    await turn;
    assert.equal(joined(lines), "partial reply");
    assert.deepEqual(lines.at(-1), { error: "cancelled" }, JSON.stringify(lines));
    await processGone(pid);
    setMode("ok");
  });

  await test("not signed in: the check says so in a fixed sentence and a turn's failure says not logged in", async () => {
    setMode("signedout");
    const fresh = createEngines({}, { base: local.base });
    assert.match(await fresh.codex.check("start"), /Not signed in to Codex: run codex login/);
    const lines = await engineTurn({ messages: [said("hi", "m1")] });
    assert.match(lines.at(-1).error ?? "", /Not logged in/, JSON.stringify(lines));
    assert.match(worker.acpError("Not logged in (401)", "codex"), /Codex sign-in is missing.*codex login/);
    setMode("ok");
    assert.equal(await createEngines({}, { base: local.base }).codex.check("start"), null);
    setMode("login-hang");
    const hung = await codexSignedIn(bin, 400);
    assert.match(hung, /did not answer in time/);
    assert.doesNotMatch(hung, /Not signed in to Codex/);
    setMode("login-killed");
    const killed = await codexSignedIn(bin, 5000);
    assert.match(killed, /stopped before it answered/);
    setMode("ok");
  });

  await test("quota: the assumed app-server sample parses to 5h and 7d meters; empty answers fail in a fixed sentence", () => {
    // Assumed shape, isolated in codexReport (acp-box/quota.mjs): rateLimits.primary/secondary with
    // usedPercent, windowDurationMins, resetsAt (seconds), plus planType.
    const resetsAt = 1_800_000_000;
    const report = codexReport({
      rateLimits: {
        planType: "plus",
        primary: { usedPercent: 30, windowDurationMins: 300, resetsAt },
        secondary: { usedPercent: 70, windowDurationMins: 10080, resetsAt: resetsAt + 86400 }
      }
    }, 1_700_000_000_000);
    assert.equal(report.plan, "plus");
    assert.deepEqual(report.meters, [
      { name: "5h", left: 70, resetsAt: resetsAt * 1000 },
      { name: "7d", left: 30, resetsAt: (resetsAt + 86400) * 1000 }
    ]);
    const snake = codexReport({ rate_limits: { primary: { used_percent: 10, window_duration_mins: 300, resets_at: resetsAt } } }, 1_700_000_000_000);
    assert.deepEqual(snake.meters, [{ name: "5h", left: 90, resetsAt: resetsAt * 1000 }]);
    assert.equal(codexReport({}, 1_700_000_000_000).error, SAY.codexNone);
    assert.equal(codexReport(null, 1_700_000_000_000).error, SAY.codexNone);
  });

  await test("quota: a reading through the fake app server; a failure backs off 5, 10 minutes; busy asks run nothing", async () => {
    setMode("ok");
    const asked = () => logged().filter((entry) => entry.appServer?.method === "account/rateLimits/read").length;
    const report = await codexQuota({ bin });
    assert.deepEqual(report.meters.map((meter) => [meter.name, meter.left]), [["5h", 70], ["7d", 30]]);
    assert.equal(report.plan, "plus");

    setMode("quota-empty");
    let now = 0;
    const reads = quotaReader(async () => ({ ...(await codexQuota({ bin })), at: now }), { now: () => now, skipWhenBusy: true });
    const before = asked();
    assert.equal((await reads()).error, SAY.codexNone);
    assert.equal(asked(), before + 1);
    await reads();
    assert.equal(asked(), before + 1, "a failure is kept, not re-asked at once");
    now += 5 * 60_000 - 1;
    await reads();
    assert.equal(asked(), before + 1);
    now += 1;
    assert.equal((await reads()).error, SAY.codexNone);
    assert.equal(asked(), before + 2, "asked again at 5 minutes");
    now += 5 * 60_000;
    await reads();
    assert.equal(asked(), before + 2, "the next failure waits 10 minutes");
    now += 5 * 60_000;
    await reads();
    assert.equal(asked(), before + 3);
    setMode("ok");

    const busyReads = quotaReader(() => codexQuota({ bin }), { skipWhenBusy: true });
    const busyBefore = asked();
    assert.equal((await busyReads({ busy: true })).note, SAY.busy);
    assert.equal(asked(), busyBefore, "nothing is run while a turn runs");

    setMode("quota-fail");
    const stopped = await codexQuota({ bin });
    assert.deepEqual([stopped.error, stopped.stop], [SAY.codexSignedOut, true], "a refused sign-in is a stop, read again only after restart or a good turn");
    setMode("ok");
  });

  await test("CODEX_QUOTA=off turns the reading off for this plug alone", () => {
    assert.equal(quotaOff("codex", { CODEX_QUOTA: "off" }), true);
    assert.equal(quotaOff("codex", { CODEX_QUOTA: "on" }), false);
    assert.equal(quotaOff("codex", { BOX_QUOTA: "off" }), true);
    assert.equal(quotaOff("agy", { CODEX_QUOTA: "off" }), false);
    assert.deepEqual(offReport(123), { at: 123, meters: [], off: true, note: SAY.off });
  });

  await test("the resident's own picture is saved for the helper, not sent back as its picture, on first and resumed turns", async () => {
    setMode("ok");
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]).toString("base64");
    const withPic = (text, mark, who = "User") => ({ who, text, mark, images: [{ type: "image", data: png, mimeType: "image/png" }] });
    const first = await engineTurn({ conversation: "pics", tools, messages: [withPic("look at this", "m1")] });
    assert.equal(joined(first), "Hello from codex", JSON.stringify(first));
    assert.deepEqual(first.filter((line) => line.image), [], "her picture is not echoed back as the helper's");
    assert.match(lastExec().prompt, /\[Image saved at .*attachments.image-1\.png\]/);
    const second = await engineTurn({
      conversation: "pics",
      tools,
      messages: [withPic("look at this", "m1"), said("Hello from codex", "m2", "You"), withPic("and this one", "m3")]
    });
    assert.equal(joined(second), "Hello from codex", JSON.stringify(second));
    assert.deepEqual(second.filter((line) => line.image), []);
    assert.ok(lastExec().args.includes("resume"));
    // Named once per session: the resumed turn's picture never overwrites the first turn's, which the thread still names.
    assert.match(lastExec().prompt, /and this one\n\[Image saved at .*attachments.image-2\.png\]/, JSON.stringify(lastExec().prompt));
    const work = byConversation.get("codex:pics").work;
    assert.ok(existsSync(join(work, "attachments", "image-1.png")) && existsSync(join(work, "attachments", "image-2.png")));
    await byConversation.get("codex:pics").drop("done");
  });

  await test("pictures codex saves in CODEX_HOME/generated_images reach the resident, each once; skills/ pictures never", async () => {
    setMode("draw");
    try {
      const drawn = () => logged().filter((entry) => entry.drew).map((entry) => entry.drew);
      const first = await engineTurn({ conversation: "draw", tools, messages: [said("draw a cat", "m1")] });
      assert.equal(joined(first), "Hello from codex", JSON.stringify(first));
      const firstImages = first.filter((line) => line.image).map((line) => line.image);
      const firstFile = drawn().at(-1);
      assert.match(firstFile, /generated_images\/fake-thread-1\/exec-\d+\.png$/);
      assert.deepEqual(firstImages.map((image) => image.name), [firstFile.split("/").at(-1)], JSON.stringify(firstImages.map((image) => image.name)));
      assert.equal(firstImages[0].mimeType, "image/png");
      assert.deepEqual(Buffer.from(firstImages[0].data, "base64"), readFileSync(firstFile));
      assert.ok(first.findIndex((line) => line.image) < first.findIndex((line) => line.done), "pictures come before done");
      const session = byConversation.get("codex:draw");
      assert.ok(existsSync(join(session.home, "skills", "imagegen", "assets", "icon.png")), "the skill's png was there, fresh, and was not sent");

      const second = await engineTurn({
        conversation: "draw",
        tools,
        messages: [said("draw a cat", "m1"), said("Hello from codex", "m2", "You"), said("now a dog", "m3")]
      });
      assert.ok(lastExec().args.includes("resume"));
      const secondFile = drawn().at(-1);
      assert.notEqual(secondFile, firstFile);
      assert.ok(existsSync(firstFile), "the first picture is still in the folder the box scans");
      assert.deepEqual(second.filter((line) => line.image).map((line) => line.image.name), [secondFile.split("/").at(-1)], "only the resumed turn's new picture");
      await session.drop("done");
    } finally {
      setMode("ok");
    }
  });

  await test("a resume that fails before producing anything is retried seeded in the same turn", async () => {
    setMode("resume-fail");
    // The first turn is fresh (no resume yet), so it succeeds and learns a thread id.
    const first = await engineTurn({ conversation: "retry", tools });
    assert.equal(joined(first), "Hello from codex", JSON.stringify(first));
    const before = execs().length;
    let second;
    const printed = await logsOf(async () => {
      second = await engineTurn({
        conversation: "retry",
        tools,
        messages: [said("hi", "m1"), said("Hello from codex", "m2", "You"), said("again", "m3")]
      });
    });
    assert.ok(printed.some((line) => /^codex: resume failed \(thread not found\), retrying seeded; stderr: thread not found$/.test(line)), JSON.stringify(printed));
    assert.equal(joined(second), "Hello from codex", "no error reaches the resident for a dead thread");
    assert.ok(!second.some((line) => line.error), JSON.stringify(second));
    const tried = execs().slice(before);
    assert.equal(tried.length, 2, "the failed resume, then the seeded retry");
    assert.ok(tried[0].args.includes("resume"));
    assert.match(tried[1].prompt, /SYSTEM/);
    assert.match(tried[1].prompt, /User: hi/);
    assert.match(tried[1].prompt, /User: again/);
    setMode("ok");
    await byConversation.get("codex:retry").drop("done");
  });

  await test("a process that ends while a tool call is parked drops the session instead of resuming against it", async () => {
    setMode("tool-die");
    const first = await engineTurn({ conversation: "tool-die", tools, messages: [said("use memory", "m1")] });
    const call = first.find((line) => line.tool)?.tool;
    assert.equal(call?.name, "memory_recall", JSON.stringify(first));
    await until(() => !byConversation.has("codex:tool-die"));
    setMode("ok");
  });

  await test("a normal end kills what the helper left in its process group, and drop waits then removes the home", async () => {
    setMode("linger");
    const lines = await engineTurn({ conversation: "linger", tools });
    assert.equal(joined(lines), "Hello from codex", JSON.stringify(lines));
    const lingerPid = logged().findLast((entry) => entry.lingerPid)?.lingerPid;
    assert.ok(lingerPid, "the fake left a sleeper behind");
    await processGone(lingerPid);
    const session = byConversation.get("codex:linger");
    const home = session.home;
    const pid = lastExec().pid;
    // The exec process exited long ago: drop signals nothing (its pid may belong to another group by now).
    const signalled = [];
    const kill = process.kill;
    process.kill = (target, signal) => {
      signalled.push([target, signal]);
      return kill.call(process, target, signal);
    };
    try {
      await session.drop("done");
    } finally {
      process.kill = kill;
    }
    assert.deepEqual(signalled, [], "no signal goes to a process that already exited");
    assert.equal(existsSync(home), false, "the session home (with its codex sessions) is gone");
    await processGone(pid);
    setMode("ok");
  });


  await test("a background child that inherited the helper's stdout is killed with its group when the helper exits", async () => {
    setMode("linger-stdout");
    const lines = await engineTurn({ conversation: "linger-stdout", tools });
    assert.equal(joined(lines), "Hello from codex", JSON.stringify(lines));
    const lingerPid = logged().findLast((entry) => entry.lingerPid)?.lingerPid;
    assert.ok(lingerPid, "the fake left a sleeper behind");
    await processGone(lingerPid); // before any drop: the helper's exit cleared its group
    await byConversation.get("codex:linger-stdout").drop("done");
    setMode("ok");
  });

  await test("a resumed turn that fails with turn.failed: the retry stops the old process and clears its turn timer", async () => {
    setMode("resume-turnfailed");
    const first = await engineTurn({ conversation: "retry-hang", tools });
    assert.equal(joined(first), "Hello from codex", JSON.stringify(first));
    const before = execs().length;
    // Every turn timer set during this turn, and whether it was cleared.
    const turnTimers = new Set();
    const cleared = new Set();
    const [set, clear] = [globalThis.setTimeout, globalThis.clearTimeout];
    globalThis.setTimeout = (fn, ms, ...rest) => {
      const handle = set(fn, ms, ...rest);
      if (ms === TURN_MS) turnTimers.add(handle);
      return handle;
    };
    globalThis.clearTimeout = (handle) => {
      cleared.add(handle);
      return clear(handle);
    };
    let second;
    try {
      second = await engineTurn({
        conversation: "retry-hang",
        tools,
        messages: [said("hi", "m1"), said("Hello from codex", "m2", "You"), said("again", "m3")]
      });
    } finally {
      Object.assign(globalThis, { setTimeout: set, clearTimeout: clear });
    }
    assert.equal(joined(second), "Hello from codex", JSON.stringify(second));
    const tried = execs().slice(before);
    assert.equal(tried.length, 2, "the failed resume, then the seeded retry");
    assert.ok(tried[0].args.includes("resume"));
    await processGone(tried[0].pid); // the failed resume hung on; the retry stopped its group
    assert.equal(turnTimers.size, 2, "one turn timer per exec run");
    for (const handle of turnTimers) assert.ok(cleared.has(handle), "no turn timer is left to drop this session later");
    await byConversation.get("codex:retry-hang").drop("done");
    setMode("ok");
  });

  await test("a resumed turn that fails with turn.failed and exits 0 before seedBuild resolves still runs the seeded retry", async () => {
    setMode("resume-turnfailed-exit0");
    const first = await engineTurn({ conversation: "retry-exit0", tools });
    assert.equal(joined(first), "Hello from codex", JSON.stringify(first));
    const session = byConversation.get("codex:retry-exit0");
    const before = execs().length;
    let releaseSeed;
    const seedReady = new Promise((resolve) => (releaseSeed = resolve));
    const lines = [];
    const replyDone = session.prompt(
      "User: again",
      (line) => lines.push(line),
      new AbortController().signal,
      { count: 3, hash: "m3" },
      async () => {
        await seedReady;
        return "User: hi\nYou: Hello from codex\nUser: again";
      }
    );
    const failedChild = session.child;
    const closed = new Promise((resolve) => failedChild.once("close", resolve));
    await closed;
    await delay(20);
    assert.equal(session.dropped, false, "exit 0 after turn.failed must not drop the session while seedBuild is pending");
    releaseSeed();
    await replyDone;
    assert.equal(joined(lines), "Hello from codex", JSON.stringify(lines));
    assert.deepEqual(lines.at(-1), { done: { credits: null } }, JSON.stringify(lines));
    const tried = execs().slice(before);
    assert.equal(tried.length, 2, "the failed resume, then the seeded retry");
    assert.ok(tried[0].args.includes("resume"));
    assert.ok(!tried[1].args.includes("resume"));
    assert.match(tried[1].prompt, /SYSTEM/);
    assert.match(tried[1].prompt, /User: again/);
    await session.drop("done");

    // If seedBuild rejects after exit 0, the earlier specific turn.failed message is preserved.
    await engineTurn({ conversation: "retry-exit0-reject", tools });
    const session2 = byConversation.get("codex:retry-exit0-reject");
    let rejectSeed;
    const seedFail = new Promise((_, reject) => (rejectSeed = reject));
    const lines2 = [];
    const replyDone2 = session2.prompt(
      "User: again",
      (line) => lines2.push(line),
      new AbortController().signal,
      { count: 3, hash: "m3" },
      () => seedFail
    );
    const closed2 = new Promise((resolve) => session2.child.once("close", resolve));
    await closed2;
    await delay(20);
    assert.equal(session2.dropped, false);
    rejectSeed(new Error("seed failed"));
    await replyDone2;
    assert.deepEqual(lines2.at(-1), { error: "no rollout found for thread" }, JSON.stringify(lines2));
    setMode("ok");
  });

  await test("resumed turns write nothing again: the session's files do not grow with each turn", async () => {
    setMode("ok");
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5, 6, 7, 8]).toString("base64");
    const history = [{
      who: "User", text: "here are files", mark: "m1",
      images: [{ type: "image", data: png, mimeType: "image/png" }],
      files: [{ name: "notes.txt", data: Buffer.from("synthetic notes").toString("base64"), mimeType: "text/plain" }]
    }, said("Hello from codex", "m2", "You")];
    await engineTurn({ conversation: "files", tools, messages: history.slice(0, 1) });
    const work = byConversation.get("codex:files").work;
    const counts = [filesUnder(work)];
    for (let n = 3; n <= 8; n += 2) {
      history.push(said(`more ${n}`, `m${n}`), said("Hello from codex", `m${n + 1}`, "You"));
      const lines = await engineTurn({ conversation: "files", tools, messages: history.slice(0, -1) });
      assert.equal(joined(lines), "Hello from codex", JSON.stringify(lines));
      assert.ok(lastExec().args.includes("resume"));
      counts.push(filesUnder(work));
    }
    assert.equal(counts[0], 2, "the first turn saved the picture and the file");
    assert.deepEqual(counts, counts.map(() => counts[0]), `files per turn: ${counts}`);
    await byConversation.get("codex:files").drop("done");
  });

  await test("a sign-in codex refreshed by replacing the link is written back to the real auth.json at drop", async () => {
    const real = join(home, ".codex", "auth.json");
    try {
      setMode("refresh-rename");
      await engineTurn({ conversation: "refresh", tools });
      const printed = await logsOf(() => byConversation.get("codex:refresh").drop("done"));
      const written = JSON.parse(readFileSync(real, "utf8"));
      assert.equal(written.synthetic, true);
      assert.equal(written.refreshed, lastExec().pid, "the refreshed copy reached the machine's auth.json");
      assert.equal(statSync(real).mode & 0o777, 0o600);
      assert.ok(printed.some((line) => /^codex: .*written back to the machine's auth\.json$/.test(line)), JSON.stringify(printed));
      assert.ok(printed.every((line) => !line.includes("refreshed\":")), "the contents are never logged");
      assert.deepEqual(readdirSync(join(home, ".codex")), ["auth.json"], "no temporary file is left beside it");

      // The machine's own file changed meanwhile (a new login, say): it is newer than this session knows, and is kept.
      writeFileSync(real, '{"synthetic":true}');
      await engineTurn({ conversation: "refresh-late", tools });
      writeFileSync(real, '{"synthetic":true,"relogged":1}');
      const later = await logsOf(() => byConversation.get("codex:refresh-late").drop("done"));
      assert.equal(readFileSync(real, "utf8"), '{"synthetic":true,"relogged":1}');
      assert.ok(later.some((line) => /changed meanwhile/.test(line)), JSON.stringify(later));
    } finally {
      writeFileSync(real, '{"synthetic":true}');
      setMode("ok");
    }
  });

  await test("concurrent reclaimAuth on the same linked.real serializes write-back so sessions cannot overwrite each other", async () => {
    const fixture = mkdtempSync(join(temp, "reclaim-race-"));
    const realHome = join(fixture, "real");
    const real = join(realHome, "auth.json");
    const [h1, h2, h3] = ["s1", "s2", "s3"].map((name) => join(fixture, name));
    mkdirSync(realHome, { recursive: true });
    for (const dirPath of [h1, h2, h3]) mkdirSync(dirPath, { recursive: true });
    writeFileSync(real, '{"synthetic":true,"session":0}', { mode: 0o600 });

    const [l1, l2] = await Promise.all([linkAuth(h1, realHome), linkAuth(h2, realHome)]);
    for (const [dirPath, n] of [[h1, 1], [h2, 2]]) {
      rmSync(join(dirPath, "auth.json"));
      writeFileSync(join(dirPath, "auth.json"), JSON.stringify({ synthetic: true, session: n }), { mode: 0o600 });
    }
    const [logs1, logs2] = [[], []];
    await Promise.all([
      reclaimAuth(h1, l1, (line) => logs1.push(line)),
      reclaimAuth(h2, l2, (line) => logs2.push(line))
    ]);
    assert.deepEqual(JSON.parse(readFileSync(real, "utf8")), { synthetic: true, session: 1 }, "first write-back wins and second does not overwrite");
    assert.ok(logs1.some((line) => /written back to the machine's auth\.json$/.test(line)), JSON.stringify(logs1));
    assert.ok(logs2.some((line) => /changed meanwhile/.test(line)), JSON.stringify(logs2));
    assert.deepEqual(readdirSync(realHome), ["auth.json"]);

    // After the concurrent chain finishes and cleans up its tail, a subsequent reclaim still succeeds.
    const l3 = await linkAuth(h3, realHome);
    rmSync(join(h3, "auth.json"));
    writeFileSync(join(h3, "auth.json"), '{"synthetic":true,"session":3}', { mode: 0o600 });
    const logs3 = [];
    await reclaimAuth(h3, l3, (line) => logs3.push(line));
    assert.deepEqual(JSON.parse(readFileSync(real, "utf8")), { synthetic: true, session: 3 });
    assert.ok(logs3.some((line) => /written back to the machine's auth\.json$/.test(line)), JSON.stringify(logs3));

    // Also verify two concurrent fake sessions dropping together serialize against the shared fake auth.json.
    const sharedReal = join(home, ".codex", "auth.json");
    try {
      writeFileSync(sharedReal, '{"synthetic":true}', { mode: 0o600 });
      setMode("refresh-rename");
      await engineTurn({ conversation: "refresh-race-1", tools });
      const firstPid = lastExec().pid;
      await engineTurn({ conversation: "refresh-race-2", tools });
      const printed = await logsOf(() => Promise.all([
        byConversation.get("codex:refresh-race-1").drop("done"),
        byConversation.get("codex:refresh-race-2").drop("done")
      ]));
      assert.equal(JSON.parse(readFileSync(sharedReal, "utf8")).refreshed, firstPid);
      assert.equal(printed.filter((line) => /written back to the machine's auth\.json$/.test(line)).length, 1, JSON.stringify(printed));
      assert.equal(printed.filter((line) => /changed meanwhile/.test(line)).length, 1, JSON.stringify(printed));
    } finally {
      writeFileSync(sharedReal, '{"synthetic":true}', { mode: 0o600 });
      setMode("ok");
    }
  });

  await test("turn.failed fails the turn, a reconnect error event does not, and garbled lines are skipped", async () => {
    setMode("turnfailed");
    const failed = await engineTurn({});
    assert.match(failed.at(-1).error ?? "", /boom turn failed/, JSON.stringify(failed));
    setMode("error-exit");
    const errored = await engineTurn({});
    assert.match(errored.at(-1).error ?? "", /usage limit reached/, "the error event's message is the failure's reason");
    setMode("turnfail-events");
    const reconnected = await engineTurn({});
    assert.equal(joined(reconnected), "Hello from codex", JSON.stringify(reconnected));
    assert.deepEqual(reconnected.at(-1), { done: { credits: null } });
    setMode("garbled");
    const garbled = await engineTurn({ conversation: "garbled", tools });
    assert.equal(joined(garbled), "Hello from codex", JSON.stringify(garbled));
    await byConversation.get("codex:garbled").drop("done");
    setMode("ok");
  });

  await test("the resident routes codex/… to a box plug named codex and streams its reply", async () => {
    setMode("ok");
    assert.equal(protocol.plugOfModel("codex/gpt-test"), "codex");
    assert.equal(protocol.plugOfModel("codex/default"), "codex");
    assert.equal(worker.isCodex("codex/gpt-test"), true);
    const sent = [];
    const fetch = worker.kiroFetch({
      plug: "codex",
      send: async (body) => {
        sent.push(JSON.parse(body));
        const lines = await engineTurn(JSON.parse(body));
        return new Response(lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
      }
    });
    const response = await fetch("ignored", {
      body: JSON.stringify({
        model: "gpt-test", // what the Anthropic provider sends for codexModel("codex/gpt-test", …)
        system: "PERSONA",
        stream: true,
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }]
      })
    });
    assert.equal(response.status, 200);
    const streamed = await response.text();
    assert.match(streamed, /Hello /);
    assert.match(streamed, /from codex/);
    assert.equal(sent[0].model, "gpt-test", "the resident strips the codex/ prefix");
    assert.ok(!("helper" in sent[0]) && !("key" in sent[0]));
  });
} finally {
  await Promise.all([...byConversation.values()].map((session) => session.drop("done")));
  await Promise.all([...byAddress.values()].map((session) => session.drop?.("done")));
  local?.server.close();
  local?.server.closeAllConnections?.();
  for (const [key, value] of Object.entries(oldEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(temp, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
}
