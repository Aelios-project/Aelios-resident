// Unit tests for the one-click update from signed releases (src/self-update.ts), against a fake git.dan9.si and a
// fake Cloudflare API. Usage: node test/self-update.mjs
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "resident-self-update-"));
await build({ entryPoints: ["src/self-update.ts"], bundle: true, platform: "node", format: "esm", outfile: join(dir, "self-update.mjs"), logLevel: "error" });
const u = await import(pathToFileURL(join(process.cwd(), dir, "self-update.mjs")).href);
rmSync(dir, { recursive: true, force: true });

async function test(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.log(`FAIL ${name}: ${error.stack}`);
    process.exitCode = 1;
  }
}

// ---- a release, signed with a key made for the test ----

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const KEY = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
const other = generateKeyPairSync("ed25519");
const UPSTREAM = "https://forge.test/o/resident";
const MIGRATIONS = [
  { tag: "v1", new_sqlite_classes: ["Resident"] },
  { tag: "v2", new_sqlite_classes: ["ClaudeBox"] },
  { tag: "v3", renamed_classes: [{ from: "ClaudeBox", to: "BoxHub" }] }
];

function makeRelease(version, { tamper, key = privateKey, migrations = MIGRATIONS } = {}) {
  const code = Buffer.from(`export default { fetch() { return new Response("${version}"); } };`);
  const files = [
    { path: "/index.html", type: "text/html; charset=utf-8", bytes: Buffer.from(`<h1>${version}</h1>`) },
    { path: "/app.js", type: "text/javascript; charset=utf-8", bytes: Buffer.from("console.log(1)") }
  ];
  let offset = 0;
  const place = (bytes) => ({ offset: (offset += bytes.length) - bytes.length, length: bytes.length });
  const manifest = {
    format: 1,
    project: "aelios-resident",
    version,
    commit: "c".repeat(40),
    metadata: {
      main_module: "index.js",
      bindings: [{ name: "RESIDENT", type: "durable_object_namespace", class_name: "Resident" }],
      keep_bindings: ["plain_text", "json", "secret_text", "secret_key"],
      assets: { config: { run_worker_first: ["/web/*"], _headers: "/\n  Content-Security-Policy: frame-src blob:\n" } }
    },
    migrations,
    modules: [{ name: "index.js", type: "application/javascript+module", ...place(code) }],
    assets: files.map((f) => ({ path: f.path, hash: createHash("md5").update(f.path + version).digest("hex"), size: f.bytes.length, type: f.type, ...place(f.bytes) })),
    payload: null
  };
  const raw = Buffer.concat([code, ...files.map((f) => f.bytes)]);
  const packed = gzipSync(raw);
  manifest.payload = { sha256: createHash("sha256").update(packed).digest("hex"), size: packed.length, raw: raw.length };
  const bytes = Buffer.from(JSON.stringify(manifest));
  const signature = sign(null, bytes, key).toString("base64");
  return { version, manifest, files: { "resident-release.json": tamper === "manifest" ? Buffer.from(JSON.stringify({ ...manifest, commit: "d".repeat(40) })) : bytes, "resident-release.json.sig": Buffer.from(signature), "resident-release.bin.gz": tamper === "payload" ? gzipSync(Buffer.concat([raw.subarray(1), Buffer.from("x")])) : packed }, code, assetFiles: files };
}

// ---- the fake git.dan9.si and Cloudflare ----

function world({ release, accounts = { acc1: { "aelios-resident": "ver-live" } }, migrationTag = "v3", have = [], tokenOk = true } = {}) {
  const calls = [];
  const state = { put: null, uploads: [] };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const ok = (result) => json({ success: true, errors: [], result });
  const fetcher = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    const method = init.method ?? "GET";
    calls.push(`${method} ${url.host}${url.pathname}`);
    if (url.host === "forge.test") {
      if (url.pathname === "/api/v1/repos/o/resident/releases/latest") {
        if (!release) return json({ message: "not found" }, 404);
        return json({ tag_name: release.version, assets: Object.keys(release.files).map((name) => ({ name, browser_download_url: `${UPSTREAM}/releases/download/${release.version}/${name}` })) });
      }
      const name = url.pathname.split("/").pop();
      return release?.files[name] ? new Response(release.files[name]) : new Response("no", { status: 404 });
    }
    assert.equal(url.host, "api.cloudflare.com");
    const auth = new Headers(init.headers).get("authorization");
    const path = url.pathname.replace("/client/v4", "");
    if (path.endsWith("/workers/assets/upload")) {
      assert.equal(auth, "Bearer upload-session");
      assert.equal(url.searchParams.get("base64"), "true");
      const form = init.body;
      for (const [hash, file] of form) state.uploads.push({ hash, type: file.type, bytes: Buffer.from(await file.text(), "base64") });
      return ok({ jwt: "assets-done" });
    }
    if (!tokenOk || auth !== "Bearer good-token-0123456789abcdefghijklmnop") return json({ success: false, errors: [{ code: 10000, message: "Authentication error" }] }, 403);
    if (path === "/accounts") return ok(Object.keys(accounts).map((id) => ({ id })));
    let m = /^\/accounts\/(\w+)\/workers\/scripts$/.exec(path);
    if (m) return ok(Object.keys(accounts[m[1]] ?? {}).map((id) => ({ id })));
    m = /^\/accounts\/(\w+)\/workers\/scripts\/([^/]+)\/deployments$/.exec(path);
    if (m) {
      const version = accounts[m[1]]?.[decodeURIComponent(m[2])];
      return version ? ok({ deployments: [{ versions: [{ version_id: version, percentage: 100 }] }] }) : json({ success: false, errors: [{ message: "not found" }] }, 404);
    }
    m = /^\/accounts\/(\w+)\/workers\/scripts\/([^/]+)\/assets-upload-session$/.exec(path);
    if (m) {
      const manifest = JSON.parse(init.body).manifest;
      state.session = manifest;
      const missing = Object.values(manifest).map((f) => f.hash).filter((h) => !have.includes(h));
      return ok({ jwt: "upload-session", buckets: missing.length ? [missing] : [] });
    }
    m = /^\/accounts\/(\w+)\/workers\/services\/([^/]+)$/.exec(path);
    if (m) return ok({ default_environment: { script: { migration_tag: migrationTag } } });
    m = /^\/accounts\/(\w+)\/workers\/scripts\/([^/]+)$/.exec(path);
    if (m && method === "PUT") {
      assert.equal(url.searchParams.get("bindings_inherit"), "strict");
      const form = init.body;
      state.put = { account: m[1], script: decodeURIComponent(m[2]), metadata: JSON.parse(form.get("metadata")), modules: {} };
      for (const [name, value] of form) if (name !== "metadata") state.put.modules[name] = { type: value.type, bytes: Buffer.from(await value.arrayBuffer()) };
      return ok({ id: "x" });
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { fetcher, calls, state };
}

function memoryStore() {
  const map = new Map();
  return {
    map,
    get: async (k) => (map.has(k) ? structuredClone(map.get(k)) : undefined),
    put: async (k, v) => void map.set(k, structuredClone(v)),
    delete: async (k) => map.delete(k)
  };
}

const TOKEN = "good-token-0123456789abcdefghijklmnop";
const source = (w) => ({ fetcher: w.fetcher, upstream: UPSTREAM, keys: [KEY] });

// ---- tests ----

await test("versions: newer only when it really is, and an unknown running version is older", () => {
  assert.equal(u.isNewer("v1.2.0", "v1.1.9"), true);
  assert.equal(u.isNewer("v1.2.0", "v1.2.0"), false);
  assert.equal(u.isNewer("v1.10.0", "v1.9.0"), true);
  assert.equal(u.isNewer("v1.0.0", "v2.0.0"), false);
  assert.equal(u.isNewer("v1.0.0", null), true);
  assert.equal(u.isNewer("nonsense", null), false);
});

await test("the token page asks for Workers Scripts edit only", () => {
  const url = new URL(u.TOKEN_PAGE);
  assert.deepEqual(JSON.parse(url.searchParams.get("permissionGroupKeys")), [{ key: "workers_scripts", type: "edit" }]);
});

await test("a signed release is read; a changed manifest, another key or a changed payload is refused", async () => {
  const good = makeRelease("v1.1.0");
  const found = await u.latestRelease(source(world({ release: good })));
  assert.equal(found.manifest.version, "v1.1.0");
  const payload = await u.payloadOf(found, world({ release: good }).fetcher);
  assert.equal(Buffer.from(payload.subarray(0, good.code.length)).toString(), good.code.toString());

  await assert.rejects(u.latestRelease(source(world({ release: makeRelease("v1.1.0", { tamper: "manifest" }) }))), /签名校验失败/);
  await assert.rejects(u.latestRelease(source(world({ release: makeRelease("v1.1.0", { key: other.privateKey }) }))), /签名校验失败/);
  const badPayload = makeRelease("v1.1.0", { tamper: "payload" });
  const w = world({ release: badPayload });
  await assert.rejects(u.payloadOf(await u.latestRelease(source(w)), w.fetcher), /与签名不符/);
  await assert.rejects(u.latestRelease(source(world({}))), /暂无可更新的版本/);
});

await test("a manifest whose version is not the release's tag is refused", async () => {
  const r = makeRelease("v1.1.0");
  const w = world({ release: { ...r, version: "v9.9.9" } });
  await assert.rejects(u.latestRelease(source(w)), /格式无效/);
});

await test("migrations: none when up to date, the rest after the live tag, all for a new script, stop on a strange tag", () => {
  assert.equal(u.migrationsFor(MIGRATIONS, "v3"), undefined);
  assert.deepEqual(u.migrationsFor(MIGRATIONS, "v2"), { old_tag: "v2", new_tag: "v3", steps: [{ renamed_classes: [{ from: "ClaudeBox", to: "BoxHub" }] }] });
  assert.equal(u.migrationsFor(MIGRATIONS, null).steps.length, 3);
  assert.throws(() => u.migrationsFor(MIGRATIONS, "v9"), /不包含当前的存储版本/);
});

await test("findSelf finds the script running this version, in whichever account, and nothing else", async () => {
  const w = world({ accounts: { a1: { other: "x", "aelios-resident": "not-me" }, a2: { "my-resident": "ver-live", web: "y" } } });
  assert.deepEqual(await u.findSelf({ token: TOKEN, fetcher: w.fetcher }, "ver-live"), { account: "a2", script: "my-resident" });
  assert.equal(await u.findSelf({ token: TOKEN, fetcher: w.fetcher }, "nobody"), null);
});

await test("install uploads only the files Cloudflare lacks, keeps bindings, adds the missing migration and tags the version", async () => {
  const r = makeRelease("v1.1.0");
  const have = [r.manifest.assets[0].hash];
  const w = world({ release: r, migrationTag: "v2", have });
  const release = await u.latestRelease(source(w));
  const payload = await u.payloadOf(release, w.fetcher);
  const steps = [];
  await u.install({ token: TOKEN, fetcher: w.fetcher }, { account: "acc1", script: "aelios-resident" }, release, payload, (s) => steps.push(s));
  assert.deepEqual(steps, ["上传网页文件", "检查存储", "切换到新版本"]);
  assert.deepEqual(w.state.uploads.map((f) => f.hash), [r.manifest.assets[1].hash]);
  assert.equal(w.state.uploads[0].bytes.toString(), "console.log(1)");
  assert.equal(w.state.uploads[0].type, "text/javascript; charset=utf-8");
  const { metadata, modules } = w.state.put;
  assert.equal(metadata.assets.jwt, "assets-done");
  assert.deepEqual(metadata.assets.config, r.manifest.metadata.assets.config, "with what public/_headers adds: the page's policy lives there");
  assert.deepEqual(metadata.keep_bindings, ["plain_text", "json", "secret_text", "secret_key"]);
  assert.deepEqual(metadata.migrations, { old_tag: "v2", new_tag: "v3", steps: [{ renamed_classes: [{ from: "ClaudeBox", to: "BoxHub" }] }] });
  assert.equal(metadata.annotations["workers/tag"], "v1.1.0");
  assert.equal(modules["index.js"].bytes.toString(), r.code.toString());
  assert.equal(modules["index.js"].type, "application/javascript+module");
});

await test("install with nothing new to upload uses the session's token and sends no migrations", async () => {
  const r = makeRelease("v1.1.0");
  const w = world({ release: r, have: r.manifest.assets.map((a) => a.hash) });
  const release = await u.latestRelease(source(w));
  await u.install({ token: TOKEN, fetcher: w.fetcher }, { account: "acc1", script: "aelios-resident" }, release, await u.payloadOf(release, w.fetcher));
  assert.equal(w.state.uploads.length, 0);
  assert.equal(w.state.put.metadata.assets.jwt, "upload-session");
  assert.equal("migrations" in w.state.put.metadata, false);
});

await test("connect keeps a token only when it finds this Worker", async () => {
  const store = memoryStore();
  const running = { tag: "v1.0.0", id: "ver-live" };
  const w = world({});
  assert.match((await u.updateConnect(store, running, "short", w.fetcher)).error, /格式无效/);
  assert.match((await u.updateConnect(store, running, "wrong-token-0123456789abcdefghijklmnop", w.fetcher)).error, /没有修改 Worker 的权限/);
  assert.match((await u.updateConnect(store, { tag: "v1.0.0", id: "elsewhere" }, TOKEN, w.fetcher)).error, /无法访问此住户/);
  assert.match((await u.updateConnect(store, { tag: null, id: null }, TOKEN, w.fetcher)).error, /手动更新一次/);
  assert.deepEqual(await u.updateConnect(store, running, ` ${TOKEN} `, w.fetcher), { script: "aelios-resident" });
  assert.equal(store.map.get("self_update").token, TOKEN);
});

await test("the whole update: view says newer, start installs in the background, view says done; never downgrades", async () => {
  const store = memoryStore();
  const running = { tag: "v1.0.0", id: "ver-live" };
  const r = makeRelease("v1.1.0");
  const w = world({ release: r });
  let view = await u.updateView(store, running, false, source(w));
  assert.equal(view.latest, "v1.1.0");
  assert.equal(view.newer, true);
  assert.equal(view.canUpdate, false); // no token yet
  await u.updateConnect(store, running, TOKEN, w.fetcher);
  view = await u.updateView(store, running, false, source(w));
  assert.equal(view.canUpdate, true);
  const work = [];
  assert.deepEqual(await u.updateStart(store, running, (p) => work.push(p), source(w)), {});
  assert.match((await u.updateStart(store, running, () => {}, source(w))).error, /正在更新/);
  await Promise.all(work);
  view = await u.updateView(store, running, false, source(w));
  assert.equal(view.state, "done");
  assert.equal(view.goal, "v1.1.0");
  assert.equal(w.state.put.script, "aelios-resident");

  // Newer code already running: the release is older, nothing is uploaded.
  const w2 = world({ release: makeRelease("v1.0.5") });
  const work2 = [];
  await u.updateStart(store, { tag: "v1.1.0", id: "ver-live" }, (p) => work2.push(p), source(w2));
  await Promise.all(work2);
  assert.equal(w2.state.put, null);
  assert.equal((await u.updateView(store, { tag: "v1.1.0", id: "ver-live" }, true, source(w2))).newer, false);
});

await test("a failed update says why and can be tried again", async () => {
  const store = memoryStore();
  const running = { tag: "v1.0.0", id: "ver-live" };
  const good = world({ release: makeRelease("v1.1.0") });
  await u.updateConnect(store, running, TOKEN, good.fetcher);
  const bad = world({ release: makeRelease("v1.1.0", { tamper: "payload" }) });
  const work = [];
  await u.updateStart(store, running, (p) => work.push(p), source(bad));
  await Promise.all(work);
  const view = await u.updateView(store, running, false, source(bad));
  assert.equal(view.state, "failed");
  assert.match(view.error, /与签名不符/);
  assert.equal(bad.state.put, null);
  assert.equal(view.canUpdate, true);
});

await test("the real public key in RELEASE_KEYS is a 32-byte Ed25519 key", () => {
  for (const key of u.RELEASE_KEYS) assert.equal(Buffer.from(key, "base64").length, 32);
});

await test("a token from the RESIDENT_UPDATE_CLOUDFLARE_TOKEN secret updates without one being pasted, and is never stored", async () => {
  const store = memoryStore();
  const running = { tag: "v1.0.0", id: "ver-live" };
  const w = world({ release: makeRelease("v1.1.0") });
  const withSecret = { ...source(w), token: TOKEN };
  assert.equal((await u.updateView(store, running, false, source(w))).canUpdate, false);
  const view = await u.updateView(store, running, false, withSecret);
  assert.equal(view.connected, true);
  assert.equal(view.canUpdate, true);
  const work = [];
  assert.deepEqual(await u.updateStart(store, running, (p) => work.push(p), withSecret), {});
  await Promise.all(work);
  assert.equal(w.state.put.script, "aelios-resident");
  assert.equal((await u.updateView(store, running, false, withSecret)).state, "done");
  assert.ok(!JSON.stringify([...store.map.values()]).includes(TOKEN), "the secret's token is not copied into storage");
});
