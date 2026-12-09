// Boxes that dial out: the pairing and routing store (src/box-registry.ts), the wire (src/box-protocol.ts), the turns
// in flight (src/box-turns.ts) and the box's side of the socket (acp-box/link.mjs), joined by a fake WebSocket pair.
// No Worker, no real helper. The real Durable Object (hibernation, revoke closing the socket) is the `box` phase of
// test/run.mjs. Usage: node test/box-link.mjs
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mock } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "box-link-"));
await build({ entryPoints: ["src/box-registry.ts", "src/box-protocol.ts", "src/box-turns.ts"], bundle: true, platform: "node", format: "esm", outdir: dir, outExtension: { ".js": ".mjs" }, logLevel: "error" });
const at = (path) => import(pathToFileURL(join(process.cwd(), path)).href);
const { BoxRegistry, BoxError } = await at(join(dir, "box-registry.mjs"));
const protocol = await at(join(dir, "box-protocol.mjs"));
const { BoxTurns } = await at(join(dir, "box-turns.mjs"));
const { runLink, REVOKED, CLOSE_GRACE_MS } = await at("acp-box/link.mjs");
const config = await at("acp-box/config.mjs");
const { createEngines, KIRO_UNREACHABLE, upstreamCheck, UPSTREAM_MS } = await at("acp-box/engines.mjs");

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
const logRecord = (lines, label) => JSON.parse(lines.find((line) => line.startsWith(label)).slice(label.length));
const refused = (status) => (error) => error instanceof BoxError && error.status === status;

function registry() {
  const db = new DatabaseSync(":memory:");
  const sql = (strings, ...values) => {
    const statement = db.prepare(strings.join("?"));
    return /^\s*SELECT/i.test(strings[0]) ? statement.all(...values) : (statement.run(...values), []);
  };
  const atomic = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      db.exec("COMMIT");
      return out;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  return { db, store: new BoxRegistry(sql, atomic) };
}
async function paired(store, name = "Box") {
  const { code } = await store.code();
  return store.pair({ code, name });
}

await step("pairing: a code works once, only before it expires; the token is kept hashed", async () => {
  const { db, store } = registry();
  const { code } = await store.code();
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const first = await store.pair({ code: code.toLowerCase(), name: "Home Mac" });
  assert.match(first.token, /^bt_[0-9a-f]{16}\.[0-9a-f]{64}$/);
  await assert.rejects(store.pair({ code, name: "again" }), refused(403));
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM res_box").all()).includes(first.token.split(".")[1]), "only a hash is kept");
  const late = await store.code();
  db.prepare("UPDATE res_box_code SET expires_at = ?").run(Date.now() - 1);
  await assert.rejects(store.pair({ code: late.code, name: "late" }), refused(403));
  await assert.rejects(store.pair({ code: late.code, name: "x", extra: 1 }), refused(400));
});

await step("wrong codes are counted and turned away after ten", async () => {
  const { store } = registry();
  for (let i = 0; i < 10; i += 1) await assert.rejects(store.pair({ code: "AAAA-BBBB" }), refused(403));
  const { code } = await store.code();
  await assert.rejects(store.pair({ code }), refused(429));
});

await step("a token is known until revoked; a wrong or made-up one is not", async () => {
  const { store } = registry();
  const { boxId, token } = await paired(store, "VPS");
  assert.equal((await store.authenticate(token)).name, "VPS");
  assert.equal(await store.authenticate(`${token.slice(0, -1)}${token.endsWith("0") ? "1" : "0"}`), null);
  assert.equal(await store.authenticate(`bt_${"0".repeat(16)}.${"0".repeat(64)}`), null);
  assert.equal(await store.authenticate("nonsense"), null);
  store.revoke(boxId);
  assert.equal(await store.authenticate(token), null);
  assert.throws(() => store.revoke(boxId), refused(404));
});

await step("plug routing: the newest connected box serves, unless the owner picked one; offline boxes never", async () => {
  const { store } = registry();
  const a = await paired(store, "A");
  const b = await paired(store, "B");
  store.hello(a.boxId, "A", ["kiro", "claude"]);
  await tick(3);
  store.hello(b.boxId, "B", ["kiro"], { claude: "No Claude setup token on this machine" });
  const both = new Set([a.boxId, b.boxId]);
  assert.equal(store.pick("kiro", both).name, "B", "the most recently connected");
  assert.equal(store.pick("claude", both).name, "A", "B is down for claude");
  store.serve("kiro", a.boxId);
  assert.equal(store.pick("kiro", both).name, "A", "the owner's choice");
  assert.equal(store.pick("kiro", new Set([b.boxId])).name, "B", "a chosen box that is offline falls back to the other");
  assert.equal(store.pick("kiro", new Set()), null);
  assert.equal(store.pick("antigravity", both), null);
  assert.throws(() => store.serve("claude", b.boxId), refused(400), "a box cannot serve a plug it does not offer");
  const list = store.list(new Set([a.boxId]));
  assert.deepEqual(list.map((box) => [box.name, box.online, box.serves]), [["A", true, ["kiro", "claude"]], ["B", false, []]]);
  assert.equal(list[1].unavailable.claude, "No Claude setup token on this machine");
  store.revoke(a.boxId);
  assert.equal(store.pick("kiro", both).name, "B", "revoking drops the choice");
});

await step("the wire: only the frames the protocol names, with exactly their fields", () => {
  const id = "a".repeat(32);
  const ok = protocol.parseBoxFrame(JSON.stringify({ t: "hello", proto: "aelios-box/1", name: "Mac\n", plugs: ["kiro", "claude", "kiro"], down: { claude: "no token" } }));
  assert.deepEqual(ok, { t: "hello", proto: "aelios-box/1", name: "Mac", plugs: ["kiro"], down: { claude: "no token" } });
  assert.deepEqual(protocol.parseBoxFrame(JSON.stringify({ t: "line", id, line: { text: "x" } })), { t: "line", id, line: { text: "x" } });
  assert.deepEqual(protocol.parseBoxFrame(JSON.stringify({ t: "end", id })), { t: "end", id });
  const bad = [
    { t: "hello", proto: "aelios-box/2", name: "x", plugs: [] },
    { t: "hello", proto: "aelios-box/1", name: "x", plugs: ["Bad Plug"] },
    { t: "hello", proto: "aelios-box/1", name: "x", plugs: [], token: "sneaky" },
    { t: "line", id, line: { text: "x" }, extra: 1 },
    { t: "line", id: "short", line: {} },
    { t: "line", id, line: [] },
    { t: "end", id, line: {} },
    { t: "turn", id, plug: "kiro", body: {} },
    { t: "nope" }
  ];
  for (const frame of bad) assert.equal(protocol.parseBoxFrame(JSON.stringify(frame)), null, JSON.stringify(frame));
  assert.equal(protocol.parseBoxFrame("not json"), null);
  assert.equal(protocol.parseBoxFrame(new ArrayBuffer(2)), null);
  assert.equal(protocol.plugOfModel("kiro/auto"), "kiro");
  assert.equal(protocol.plugOfModel("agy/gemini-test"), "agy");
  assert.equal(protocol.plugOfModel("claude-code/claude-opus-5-5"), "claude");
  assert.equal(protocol.plugOfModel("anthropic/claude-opus-5-5"), null);
});

// ---- A fake WebSocket pair: the box's link on one end, the hub's side (BoxTurns + the frame parser) on the other ----

/** The hub end of a connection: what box-hub.ts does with a socket, on plain objects. */
function hubSide() {
  const turns = new BoxTurns();
  const state = { sockets: [], hellos: [], seenToken: [] };
  const net = {
    state,
    turns,
    /** The box's WebSocket class. `valid` says whether the token is known (a revoked box is closed with 4401).
     *  The next `failDials` dials never open: an error alone, as on Node 22, or with `closeAfterError` a close right
     *  after it in the same task, as on Node 24. */
    Socket: class {
      constructor(url, options) {
        this.url = url;
        this.readyState = 0;
        state.seenToken.push(options.headers.authorization);
        this.peer = { send: (data) => this.onmessage?.({ data }), close: (code, reason) => this.#closed(code, reason) };
        state.sockets.push(this);
        queueMicrotask(() => {
          if (net.valid === false) return this.#closed(REVOKED);
          if (net.failDials > 0) {
            net.failDials -= 1;
            this.onerror?.({ message: "Received network error or non-101 status code." });
            if (!net.closeAfterError) return;
            this.readyState = 3;
            return this.onclose?.({ code: 1006, reason: "", wasClean: false });
          }
          this.readyState = 1;
          this.owner = `box.${state.sockets.length}`;
          this.onopen?.();
        });
      }

      send(data) {
        const frame = protocol.parseBoxFrame(data);
        if (data === "ping") return queueMicrotask(() => this.onmessage?.({ data: "pong" }));
        if (!frame) return this.#closed(4400);
        if (frame.t === "hello") state.hellos.push(frame);
        else if (frame.t === "line") turns.line(this.owner, frame.id, frame.line, this.peer);
        else turns.end(this.owner, frame.id);
      }

      close(code = 1000, reason) {
        this.#closed(code, reason);
      }

      #closed(code, reason = "") {
        if (this.readyState === 3) return;
        this.readyState = 3;
        if (this.owner) turns.lost(this.owner, "the box disconnected");
        queueMicrotask(() => this.onclose?.({ code, reason, wasClean: code !== 1006 }));
      }
    },
    /** The resident sends a turn down the live socket. */
    turn(plug, body) {
      const live = state.sockets.findLast((socket) => socket.readyState === 1);
      return turns.start(live.owner, live.peer, plug, body);
    }
  };
  return net;
}

const read = async (response) => (await response.text()).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
const FAST = { min: 5, max: 20 };

await step("a fake box over a socket pair: hello, a streamed turn, and the plug it was sent to", async () => {
  const net = hubSide();
  const seen = [];
  const engines = { kiro: { check: async () => null, turn: async (body, write) => (seen.push(body), write({ text: "Hello " }), write({ text: "there" }), write({ done: { credits: 0.2 } })) },
    claude: { check: async () => "No Claude setup token on this machine", turn: async () => assert.fail("a plug that is down never runs") } };
  const link = runLink({ url: "wss://r.example/box/v1/link", token: "bt_x", name: "Mac", engines, WebSocketImpl: net.Socket, backoff: FAST });
  await tick(20);
  assert.equal(net.state.seenToken[0], "Bearer bt_x");
  assert.deepEqual(net.state.hellos[0], { t: "hello", proto: "aelios-box/1", name: "Mac", plugs: ["kiro"], down: { claude: "No Claude setup token on this machine" } });
  const lines = await read(net.turn("kiro", { model: "auto", messages: [] }));
  assert.deepEqual(lines, [{ text: "Hello " }, { text: "there" }, { done: { credits: 0.2 } }]);
  assert.deepEqual(seen, [{ model: "auto", messages: [] }]);
  link.stop();
});

await step("a plug that is down answers a turn with an error line, never runs", async () => {
  const net = hubSide();
  const engines = { claude: { check: async () => "down", turn: async () => assert.fail("never") } };
  const link = runLink({ url: "wss://r/box/v1/link", token: "t", name: "M", engines, WebSocketImpl: net.Socket, backoff: FAST });
  await tick(20);
  assert.deepEqual(net.state.hellos[0].plugs, []);
  const lines = await read(net.turn("claude", { model: "x" }));
  assert.equal(lines.length, 1);
  assert.match(lines[0].error, /cannot serve claude now: down/);
  link.stop();
});

await step("the reader stopping sends cancel, and the box's turn is aborted", async () => {
  const net = hubSide();
  let aborted = false;
  const engines = { kiro: { check: async () => null, turn: (body, write, signal) => new Promise((resolve) => (write({ text: "start" }), signal.addEventListener("abort", () => ((aborted = true), resolve()), { once: true }))) } };
  const link = runLink({ url: "wss://r/box/v1/link", token: "t", name: "M", engines, WebSocketImpl: net.Socket, backoff: FAST });
  await tick(20);
  const reader = net.turn("kiro", { model: "auto" }).body.getReader();
  assert.deepEqual(JSON.parse(new TextDecoder().decode((await reader.read()).value)), { text: "start" });
  await reader.cancel();
  await tick(20);
  assert.equal(aborted, true);
  assert.equal(net.turns.open, 0);
  link.stop();
});

await step("no credential crosses the socket, whatever an engine or a turn says", async () => {
  const net = hubSide();
  const KEY = "ksk_must_not_travel_0123456789";
  const engines = { kiro: { check: async () => null, turn: async (body, write) => write({ error: `401 unauthorized for ${KEY}` }) } };
  const sentByBox = [];
  const Spy = class extends net.Socket {
    send(data) {
      sentByBox.push(data);
      super.send(data);
    }
  };
  const link = runLink({ url: "wss://r/box/v1/link", token: "bt_secret", name: "M", engines, secrets: () => [KEY], WebSocketImpl: Spy, backoff: FAST });
  await tick(20);
  const lines = await read(net.turn("kiro", { model: "auto" }));
  assert.equal(lines[0].error, "401 unauthorized for [key]");
  assert.ok(sentByBox.every((frame) => !frame.includes(KEY) && !frame.includes("bt_secret")), "neither a helper key nor the box's own token is ever sent");
  link.stop();
});

await step("a picture's own bytes are not blanked (a short key inside base64 would break it), its other fields are", async () => {
  const net = hubSide();
  const KEY = "QUJD";
  const data = `${KEY}${"A".repeat(40)}`;
  const engines = { kiro: { check: async () => null, turn: async (body, write) => {
    write({ image: { name: `${KEY}.png`, mimeType: "image/png", data } });
    write({ done: { credits: null } });
  } } };
  const link = runLink({ url: "wss://r/box/v1/link", token: "bt_secret", name: "M", engines, secrets: () => [KEY], backoff: FAST, WebSocketImpl: net.Socket });
  await tick(20);
  const lines = await read(net.turn("kiro", { model: "auto" }));
  assert.deepEqual(lines[0], { image: { name: "[key].png", mimeType: "image/png", data } });
  link.stop();
});

await step("turn logs carry correlation, counts, tool names and scrubbed errors", async () => {
  const net = hubSide();
  const logs = [];
  const sent = [];
  const key = "ksk_fixture_secret";
  const token = "bt_fixture_secret";
  const secret = "a".repeat(64);
  const endpoint = `http://127.0.0.1:1/mcp/12345678-1234-1234-1234-123456789abc/${secret}`;
  const padding = "x".repeat(175);
  const error = `failed ${key} ${token}\n${padding} ${endpoint}`;
  assert.ok(error.length > 240);
  const engines = { agy: { check: async () => null, turn: async (body, write) => {
    if (body.fail) throw new Error(error);
    write({ tool: { id: "call", name: "memory_recall", input: { query: "private arguments" } } });
    write({ done: { credits: null } });
  } } };
  class SpySocket extends net.Socket {
    send(data) {
      const frame = protocol.parseBoxFrame(data);
      if (frame?.t === "end") sent.push(frame.id);
      super.send(data);
    }
  }
  const link = runLink({ url: "wss://r", token, name: "M", engines, secrets: () => [key],
    WebSocketImpl: SpySocket, backoff: FAST, log: (line) => logs.push(line) });
  try {
    await tick(20);
    await read(net.turn("agy", { messages: ["private message", "more private text"], results: ["private result"] }));
    const lines = await read(net.turn("agy", { fail: true }));
    const [done, failed] = sent.map((id) => `turn ${id.slice(0, 8)} `);
    assert.deepEqual(logRecord(logs, `${done}start `), { plug: "agy", messages: 2, results: 1 });
    assert.deepEqual(logRecord(logs, `${done}tool `), { plug: "agy", tool: "memory_recall" });
    const end = logRecord(logs, `${done}end `);
    assert.deepEqual(end, { plug: "agy", status: "done", ms: end.ms });
    const failure = logRecord(logs, `${failed}end `);
    const scrubbed = `failed [key] [key]\n${padding} http://127.0.0.1:1/mcp/[key]`;
    assert.deepEqual(failure, { plug: "agy", status: "error", error: scrubbed, ms: failure.ms });
    assert.deepEqual(lines, [{ error: scrubbed }]);
    assert.ok(logs.every((line) => !line.includes(key) && !line.includes(token) && !line.includes(secret) && !/private|\n/.test(line)));
  } finally {
    link.stop();
  }
});

await step("the box's engines use the machine's key; a key or helper in the turn is replaced", async () => {
  const creds = { kiro: "ksk_local_0123456789abcdef" };
  const { createEngines: make } = await at("acp-box/engines.mjs");
  const engines = make(creds, { base: () => "http://127.0.0.1:1" }, { reachable: async () => true });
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

await step("agy checks its executable and reports missing Google sign-in", async () => {
  const bin = process.env.AGY_BIN;
  const engine = createEngines({}, { base: () => "" }).agy;
  const fake = join(dir, "fake-agy");
  const script = `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo 1.5.20
  exit 0
fi
`;
  try {
    process.env.AGY_BIN = join(dir, "not-installed");
    assert.match(await engine.check(), /agy is not installed/);
    process.env.AGY_BIN = resolve(fake);
    writeFileSync(fake, `${script}echo 'Authentication required' >&2\nexit 1\n`, { mode: 0o755 });
    assert.match(await engine.check(), /agy acp --login.*sign in with Google/);
    writeFileSync(fake, `${script}echo gemini-test\n`);
    assert.equal(await engine.check(), null);
  } finally {
    if (bin === undefined) delete process.env.AGY_BIN;
    else process.env.AGY_BIN = bin;
  }
});

await step("a check that reaches a helper's provider runs on start, rarely on reconnect, and on the timer only after a failed turn", async () => {
  let clock = 0;
  let asked = 0;
  let answer = null;
  const check = upstreamCheck(async () => (asked++, answer), { failedTurn: /sign in/i, now: () => clock });
  assert.equal(await check("start"), null);
  assert.equal(asked, 1);
  for (let i = 0; i < 300; i++) await check("timer");
  assert.equal(asked, 1, "the 5-minute re-check does not ask the provider");
  clock += UPSTREAM_MS - 1;
  await check("connect");
  assert.equal(asked, 1, "a reconnect inside the interval does not ask");
  clock += 1;
  await check("connect");
  assert.equal(asked, 2, "a reconnect after the interval asks once");
  await check("connect");
  assert.equal(asked, 2);
  check.turned({ status: "error", error: "the helper ended without a result" });
  await check("timer");
  assert.equal(asked, 2, "a failure that is not about signing in does not ask");
  answer = "Not signed in";
  check.turned({ status: "error", error: "Please sign in again" });
  assert.equal(await check("timer"), "Not signed in", "a sign-in failure makes the next re-check ask");
  assert.equal(asked, 3);
  assert.equal(await check("timer"), "Not signed in");
  assert.equal(asked, 3, "and only that once");
  check.turned({ status: "done" });
  assert.equal(await check("timer"), null, "a turn that went well marks it working without asking");
  assert.equal(asked, 3);
  // Kiro's reachability carries no key; it is tried again on the timer only while it says Kiro is down.
  let reach = false;
  let tries = 0;
  const reachable = upstreamCheck(async () => (tries++, reach ? null : "down"), { whileDown: true, now: () => clock });
  assert.equal(await reachable("start"), "down");
  reach = true;
  assert.equal(await reachable("timer"), null);
  await reachable("timer");
  await reachable("timer");
  assert.equal(tries, 2, "once it is up the timer leaves it alone");
});

await step("the agy plug asks agy's model list on start and after a sign-in failure, not on the timer", async () => {
  const bin = process.env.AGY_BIN;
  const fake = join(dir, "fake-agy-count");
  const calls = join(dir, "agy-calls");
  writeFileSync(calls, "");
  writeFileSync(fake, `#!/bin/sh\necho "$1" >> '${calls}'\nif [ "$1" = "--version" ]; then echo 1.5.21; exit 0; fi\necho gemini-test\n`, { mode: 0o755 });
  const models = () => readFileSync(calls, "utf8").split("\n").filter((line) => line === "models").length;
  try {
    process.env.AGY_BIN = resolve(fake);
    const engine = createEngines({}, { base: () => "" }).agy;
    assert.equal(await engine.check("start"), null);
    assert.equal(models(), 1);
    for (let i = 0; i < 5; i++) assert.equal(await engine.check("timer"), null);
    await engine.check("connect");
    assert.equal(models(), 1, "neither the timer nor a quick reconnect lists models again");
    const versions = () => readFileSync(calls, "utf8").split("\n").filter((line) => line === "--version").length;
    assert.equal(versions(), 7, "whether agy is installed is local and looked at every time");
    engine.turned({ status: "error", error: "agy: Authentication required, sign in with Google" });
    assert.equal(await engine.check("timer"), null);
    assert.equal(models(), 2, "a turn that failed on sign-in checks again");
    // Kiro: the key and kiro-cli are local and checked every time; the reachability probe follows the same rule.
    const kiroBin = process.env.KIRO_BIN;
    process.env.KIRO_BIN = process.execPath;
    let probes = 0;
    try {
      const kiro = createEngines({ kiro: "ksk_x" }, { base: () => "" }, { reachable: async () => (probes++, true) }).kiro;
      assert.equal(await kiro.check("start"), null);
      for (let i = 0; i < 5; i++) await kiro.check("timer");
      assert.equal(probes, 1);
    } finally {
      if (kiroBin === undefined) delete process.env.KIRO_BIN;
      else process.env.KIRO_BIN = kiroBin;
    }
  } finally {
    if (bin === undefined) delete process.env.AGY_BIN;
    else process.env.AGY_BIN = bin;
  }
});

await step("a lost box ends its turn with the reason and only the new turn replies on reconnect", async () => {
  const net = hubSide();
  const logs = [];
  const frames = [];
  const finishOld = Promise.withResolvers();
  let aborted = false;
  let oldId;
  const whens = [];
  const ends = [];
  const engines = { agy: { check: async (when) => (whens.push(when), null), turned: (end) => ends.push(end.status), turn: async (body, write, signal) => {
    if (body.hang) {
      write({ text: "half" });
      signal.addEventListener("abort", () => { aborted = true; }, { once: true });
      await finishOld.promise;
      write({ error: "old turn ended" });
      return;
    }
    write({ text: "new reply" });
    write({ done: { credits: null } });
  } } };
  class SpySocket extends net.Socket {
    send(data) {
      const frame = protocol.parseBoxFrame(data);
      if (frame?.t === "line" || frame?.t === "end") {
        if (frame.line?.text === "half") oldId = frame.id;
        frames.push({ owner: this.owner, id: frame.id });
      }
      super.send(data);
    }
  }
  const link = runLink({ url: "wss://r/box/v1/link", token: "bt_test", name: "M", engines, WebSocketImpl: SpySocket, backoff: FAST, log: (line) => logs.push(line) });
  try {
    await tick(20);
    const reply = net.turn("agy", { model: "default", hang: true });
    net.state.sockets[0].peer.send(JSON.stringify({ t: "turn", id: "b".repeat(32), plug: "agy", body: {}, extra: "refused" }));
    net.state.sockets[0].peer.send(JSON.stringify({ t: "hello" }));
    net.state.sockets[0].peer.close(1006);
    assert.deepEqual(await read(reply), [{ text: "half" }, { error: "the box disconnected" }]);
    const closed = logRecord(logs, "disconnected; ");
    assert.deepEqual(closed, { code: 1006, reason: null, wasClean: false, localClose: null, openMs: closed.openMs,
      lastPingAgoMs: null, lastPongAgoMs: null, activeTurns: 1 });
    assert.ok(closed.openMs >= 0);
    assert.equal(aborted, true);
    await tick(80);
    assert.equal(net.state.hellos.length, 2, "it dialed again and said hello again");
    assert.deepEqual(await read(net.turn("agy", { model: "default" })), [{ text: "new reply" }, { done: { credits: null } }]);
    assert.deepEqual(whens.slice(0, 2), ["start", "connect"], "the first hello is a start, the next a reconnect");
    await tick();
    assert.deepEqual(ends, ["done"], "the plug hears how its turn ended");
    finishOld.resolve();
    await tick();
    assert.ok(oldId);
    assert.deepEqual(frames.filter((frame) => frame.id === oldId), [{ owner: "box.1", id: oldId }]);
    assert.equal(logRecord(logs, `turn ${oldId.slice(0, 8)} end `).error, "old turn ended");
    assert.deepEqual(ends, ["done", "error"]);
    assert.equal(net.turns.open, 0);
  } finally {
    finishOld.resolve();
    link.stop();
  }
});

await step("a silent link records its last ping and pong and its local close request", async () => {
  const net = hubSide();
  const logs = [];
  class QuietSocket extends net.Socket {
    send(data) {
      if (data !== "ping") super.send(data);
    }
  }
  mock.timers.enable({ apis: ["Date", "setInterval"], now: 0 });
  const link = runLink({ url: "wss://r", token: "bt_test", engines: {}, name: "M", WebSocketImpl: QuietSocket, log: (line) => logs.push(line) });
  try {
    await tick();
    mock.timers.tick(25_000);
    net.state.sockets[0].peer.send("pong");
    for (let i = 0; i < 4; i++) mock.timers.tick(25_000);
    await tick();
    const closed = logRecord(logs, "disconnected; ");
    assert.deepEqual(closed, { code: 4000, reason: "silent", wasClean: true, localClose: "silent",
      openMs: 125_000, lastPingAgoMs: 25_000, lastPongAgoMs: 100_000, activeTurns: 0 });
  } finally {
    link.stop();
    mock.timers.reset();
  }
});

await step("socket errors and peer close reasons stay on one line with credentials removed", async () => {
  const net = hubSide();
  const logs = [];
  const link = runLink({ url: "wss://r", token: "bt_test", engines: {}, name: "M", secrets: () => ["test_key"],
    WebSocketImpl: net.Socket, log: (line) => logs.push(line) });
  try {
    await tick();
    const ws = net.state.sockets[0];
    const cause = Object.assign(new Error("read test_key"), { code: "ECONNRESET" });
    ws.onerror({ error: new Error("failed bt_test\nupgrade", { cause }) });
    ws.peer.close(4000, "replaced bt_test test_key");
    await tick();
    assert.ok(logs.every((line) => !/bt_test|test_key|\n/.test(line)));
    const error = logRecord(logs, "WebSocket error; ");
    assert.deepEqual(error, { message: "failed [key]\nupgrade", code: null, cause: "read [key]", causeCode: "ECONNRESET" });
    const closed = logRecord(logs, "disconnected; ");
    assert.equal(closed.reason, "replaced [key] [key]");
    assert.equal(closed.localClose, null);
  } finally {
    link.stop();
  }
});

await step("a dial that never opens is dialed again, once, whether or not a close follows its error", async () => {
  for (const closeAfterError of [false, true]) {
    const net = hubSide();
    net.failDials = 2;
    net.closeAfterError = closeAfterError;
    const logs = [];
    const link = runLink({ url: "wss://r", token: "t", engines: {}, name: "M", WebSocketImpl: net.Socket, backoff: FAST, log: (line) => logs.push(line) });
    await tick(100);
    assert.equal(net.state.sockets.length, 3, `two failed dials, one that opened, no more (close after error: ${closeAfterError})`);
    assert.equal(net.state.hellos.length, 1);
    const lost = logs.filter((line) => line.startsWith("disconnected; ")).map((line) => JSON.parse(line.slice("disconnected; ".length)));
    assert.deepEqual(lost.map(({ code, openMs }) => ({ code, openMs })), [{ code: 1006, openMs: null }, { code: 1006, openMs: null }]);
    link.stop();
  }
});

await step("a close the resident never answers is given up after a few seconds, and the box dials again", async () => {
  const net = hubSide();
  const logs = [];
  // A resident that is gone: no pong, and no answer to the box's close, so Node 22 would never fire close.
  class GoneSocket extends net.Socket {
    send(data) {
      if (data !== "ping") super.send(data);
    }
    close() {
      this.readyState = 2;
    }
  }
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 0 });
  const link = runLink({ url: "wss://r", token: "t", engines: {}, name: "M", WebSocketImpl: GoneSocket, backoff: FAST, log: (line) => logs.push(line) });
  try {
    await flush();
    for (let i = 0; i < 4; i++) mock.timers.tick(25_000);
    assert.ok(logs.includes("closing WebSocket; silent"));
    assert.ok(!logs.some((line) => line.startsWith("disconnected; ")), "it waits a little for the close to be answered");
    mock.timers.tick(CLOSE_GRACE_MS);
    assert.deepEqual(logRecord(logs, "disconnected; "), { code: 1006, reason: null, wasClean: false, localClose: "silent",
      openMs: 105_000, lastPingAgoMs: 30_000, lastPongAgoMs: null, activeTurns: 0 });
    mock.timers.tick(FAST.max * 2);
    await flush();
    assert.equal(net.state.hellos.length, 2, "it dialed again and said hello again");
    // The first socket's close, should it ever come, changes nothing.
    net.state.sockets[0].onclose({ code: 1006, reason: "", wasClean: false });
    mock.timers.tick(FAST.max * 2);
    await flush();
    assert.equal(net.state.sockets.length, 2);
  } finally {
    link.stop();
    mock.timers.reset();
  }
});

await step("a revoked box is closed with 4401 and stops for good, not retrying", async () => {
  const net = hubSide();
  net.valid = false;
  const link = runLink({ url: "wss://r/box/v1/link", token: "t", name: "M", engines: {}, WebSocketImpl: net.Socket, backoff: FAST });
  assert.deepEqual(await link.finished, { revoked: true });
  await tick(60);
  assert.equal(net.state.sockets.length, 1, "no second attempt");
});

await step("config: the token and the helpers' keys are files only their owner can read", async () => {
  const home = mkdtempSync(join(tmpdir(), "box-config-"));
  try {
    const sub = join(home, "cfg");
    await config.saveLink(sub, { resident: "https://r.example", token: "bt_a.b" });
    assert.equal(statSync(join(sub, "box.json")).mode & 0o777, 0o600);
    assert.equal(statSync(sub).mode & 0o777, 0o700);
    assert.deepEqual(await config.loadLink(sub), { resident: "https://r.example", token: "bt_a.b" });
    const asked = [];
    const found = await config.loadCredentials(sub, { env: { KIRO_API_KEY: "from-env" }, ask: async (plug) => (asked.push(plug), plug === "claude" ? "typed-token" : "") });
    assert.deepEqual(found, { kiro: "from-env", claude: "typed-token" });
    assert.deepEqual(asked, ["claude"], "the environment is not asked twice");
    assert.equal(statSync(join(sub, "creds.json")).mode & 0o777, 0o600);
    assert.deepEqual(await config.loadCredentials(sub, { env: {} }), { claude: "typed-token" });
    assert.ok(!readFileSync(join(sub, "creds.json"), "utf8").includes("from-env"), "an environment key is not copied to disk");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

await step("service lifecycle: a revoked box exits 2 and systemd does not restart it", async () => {
  const unit = readFileSync("acp-box/install.sh", "utf8");
  assert.match(unit, /^Restart=always$/m, "it still comes back after a crash");
  assert.match(unit, /^RestartPreventExitStatus=2$/m, "but not after a revoke");
  assert.match(readFileSync("acp-box/main.mjs", "utf8"), /if \(revoked\) process\.exit\(2\);/, "the revoke exit code the unit relies on");
});

rmSync(dir, { recursive: true, force: true });
if (failures) {
  console.log(`${failures} failed`);
  process.exit(1);
}
console.log("all passed");
process.exit(0);
