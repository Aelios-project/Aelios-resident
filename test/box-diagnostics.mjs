// Fake socket and local SQLite only. No service install, network or real helper login.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { build } from "esbuild";
import { runLink } from "../acp-box/link.mjs";
import { boxVersion, validVersion, writeBoxVersion } from "../acp-box/version.mjs";

const compiled = await build({ stdin: {
  contents: 'export { BoxRegistry } from "./src/box-registry.ts"; export { cleanVersion, parseBoxFrame } from "./src/box-protocol.ts";',
  resolveDir: process.cwd(), loader: "ts"
}, bundle: true, format: "esm", platform: "node", write: false, logLevel: "error" });
const { BoxRegistry, cleanVersion, parseBoxFrame } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].contents).toString("base64")}`);

const pause = async (condition) => {
  for (let i = 0; i < 100; i++) {
    if (condition()) return;
    await setImmediate();
  }
  assert.fail("fake WebSocket lifecycle did not progress");
};

test("versions use only short header-safe identifiers", () => {
  for (const version of ["v1.2.3", "v1.2.3-9-gf00b4r-dirty", "dev+3_build"]) {
    assert.equal(cleanVersion(version), version);
    assert.equal(validVersion(version), version);
  }
  for (const invalid of [null, 1, "", "path/with/slashes", "two words", "v1.2.3\n", "x".repeat(33)]) {
    assert.equal(cleanVersion(invalid), null);
    assert.equal(validVersion(invalid), null);
  }
});

test("version follows installed metadata, Git, then a real package version", (t) => {
  const root = mkdtempSync(join(tmpdir(), "box-version-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo);
  writeFileSync(join(repo, "package.json"), '{"version":"0.0.0"}');
  assert.equal(boxVersion(repo), "dev");
  writeFileSync(join(repo, "package.json"), '{"version":"1.2.3"}');
  assert.equal(boxVersion(repo), "1.2.3");
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  git("init", "-q");
  git("add", "package.json");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture");
  git("tag", "v2.0.0");
  assert.equal(boxVersion(repo), "v2.0.0");
  writeFileSync(join(repo, "version.json"), '{"version":"bad/path"}');
  assert.equal(boxVersion(repo), "v2.0.0", "reject unsafe installed value before falling back to Git");
  writeFileSync(join(repo, "version.json"), '{"version":"v3.0.0"}');
  assert.equal(boxVersion(repo), "v3.0.0", "installed metadata wins over Git");
  const installed = join(root, "installed");
  const cli = fileURLToPath(new URL("../acp-box/version.mjs", import.meta.url));
  assert.equal(execFileSync(process.execPath, [cli, "--write", installed, "--dir", repo], { encoding: "utf8" }).trim(), "v3.0.0");
  assert.deepEqual(JSON.parse(readFileSync(join(installed, "version.json"), "utf8")), { version: "v3.0.0" });
  assert.equal(boxVersion(installed), "v3.0.0");
  assert.throws(() => writeBoxVersion(installed, "bad/path"), /invalid box version/);
  const metadata = join(installed, "version.json");
  const untouched = join(root, "untouched.json");
  writeFileSync(untouched, 'original content');
  rmSync(metadata);
  symlinkSync(untouched, metadata);
  assert.equal(writeBoxVersion(installed, "v3.0.1"), "v3.0.1");
  assert.equal(readFileSync(untouched, "utf8"), "original content", "version writes must not follow an existing symlink");
  assert.equal(boxVersion(installed), "v3.0.1");
  assert.equal(execFileSync(process.execPath, [cli, "--write", installed, "--version=-test"], { encoding: "utf8" }).trim(), "-test");
  assert.match(readFileSync("acp-box/install.sh", "utf8"), /version\.mjs" --write \/opt\/aelios-box/);
});

test("version header preserves the old hello frame; quota receives and discards log no raw frame details", async () => {
  let socket;
  const sent = [], logs = [];
  class FakeSocket {
    constructor(url, options) { this.headers = options.headers; this.readyState = 0; socket = this; }
    open() { this.readyState = 1; this.onopen?.(); }
    send(data) { sent.push(data); }
    receive(data) { this.onmessage?.({ data }); }
    close(code, reason) {
      this.readyState = 2;
      queueMicrotask(() => { this.readyState = 3; this.onclose?.({ code, reason, wasClean: true }); });
    }
  }
  const quota = Promise.withResolvers();
  const token = "bt_fake-diagnostic-test-token";
  const link = runLink({ url: "wss://example.invalid/box/v1/link", token, name: "test-box", version: "v1.2.3",
    engines: { agy: { check: async () => null, quota: () => quota.promise } }, log: (line) => logs.push(line), WebSocketImpl: FakeSocket });
  try {
    await pause(() => socket);
    socket.open();
    assert.equal(socket.headers["x-aelios-box-version"], "v1.2.3");
    assert.equal(socket.headers["x-aelios-box-features"], "quota");
    const expected = { t: "hello", proto: "aelios-box/1", name: "test-box", plugs: ["agy"], down: {} };
    assert.deepEqual(JSON.parse(sent[0]), expected, "the old resident accepts exactly these fields");
    assert.deepEqual(parseBoxFrame(sent[0]), expected);
    assert.ok(logs.some((line) => line.startsWith("connected; plugs: agy") && line.includes("v1.2.3")));
    socket.receive(new ArrayBuffer(3));
    socket.receive(`NOT JSON ${token}`);
    socket.receive("[]");
    socket.receive(JSON.stringify({ t: token, payload: token }));
    socket.receive(JSON.stringify({ t: "quota", unexpected: token }));
    socket.receive('{"t":"quota"}');
    socket.receive('{"t":"quota"}');
    assert.ok(logs.some((line) => /quota start/i.test(line)));
    assert.ok(logs.some((line) => /already measuring/i.test(line)));
    for (const reason of ["non-string message", "invalid json", "invalid frame", "unknown frame", "invalid quota frame"]) {
      assert.ok(logs.includes(`dropped frame; ${reason}`), `reports ${reason} without payload`);
    }
    quota.resolve({ at: Date.now(), meters: [] });
    await pause(() => sent.includes('{"t":"quota","plugs":{}}'));
  } finally {
    quota.resolve({ at: Date.now(), meters: [] });
    link.stop();
  }
  await pause(() => socket.readyState === 3);
  socket.receive(JSON.stringify({ t: token }));
  assert.ok(logs.includes("dropped frame; stale socket"));
  assert.ok(logs.every((line) => !line.includes(token) && !line.includes("NOT JSON") && !line.includes("unexpected")));
});

test("a version metadata upgrade does not break the legacy nine-column pairing insert", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE res_box (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, name TEXT NOT NULL, plugs TEXT NOT NULL,
      down TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, last_seen_at INTEGER, connected_at INTEGER, revoked_at INTEGER)`);
    const legacyPair = (id) => db.prepare("INSERT INTO res_box VALUES (?, ?, ?, '[]', '{}', 1, NULL, NULL, NULL)").run(id, "synthetic-hash", "old box");
    legacyPair("first");
    const sql = (strings, ...params) => db.prepare(strings.join("?")).all(...params);
    const registry = new BoxRegistry(sql);
    assert.equal(registry.list(new Set())[0].version, null);
    registry.hello("first", "box", ["agy"], {}, "v1.2.3");
    assert.equal(registry.list(new Set(["first"]))[0].version, "v1.2.3");
    legacyPair("after-rollback");
    assert.equal(db.prepare("PRAGMA table_info(res_box)").all().length, 9);
    assert.equal(registry.list(new Set()).find((row) => row.id === "after-rollback").version, null);
    registry.hello("first", "box", ["agy"], {});
    assert.equal(registry.list(new Set())[0].version, null, "a reconnect without a version cannot keep a stale one");
    registry.hello("first", "box", ["agy"], {}, "v1.2.4");
    registry.revoke("first");
    assert.deepEqual(db.prepare("SELECT * FROM res_box_version").all(), []);
  } finally { db.close(); }
});
