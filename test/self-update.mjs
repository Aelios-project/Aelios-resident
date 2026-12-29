// Unit tests for the one-click update from signed releases (src/self-update.ts), against a fake git.dan9.si and a
// fake Cloudflare API. Usage: node test/self-update.mjs
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { fakeAeliosUpdate } from "./support/aelios-update.mjs";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "resident-self-update-"));
await build({ stdin: { contents: 'export * from "./src/self-update"; export * from "./src/aelios-admin"; export { UpdateService } from "./src/resident/update-service"; export { switchingAnswer } from "./src/routes/switching";', resolveDir: process.cwd() }, bundle: true, platform: "node", format: "esm", outfile: join(dir, "self-update.mjs"), logLevel: "error" });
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
  assert.deepEqual(JSON.parse(new URL(u.TOKEN_PAGE_BOTH).searchParams.get("permissionGroupKeys")).map((one) => one.key), ["workers_scripts", "d1"], "with Aelios, its database too");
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
  assert.deepEqual([view.state, view.step, view.canUpdate], ["running", "切换到新版本", false], "installed, but the old code is still what answers");
  view = await u.updateView(store, { tag: "v1.1.0", id: "new" }, false, source(w));
  assert.deepEqual([view.state, view.goal], ["done", "v1.1.0"]);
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
  assert.equal((await u.updateView(store, { tag: "v1.1.0", id: "new" }, false, withSecret)).state, "done");
  assert.ok(!JSON.stringify([...store.map.values()]).includes(TOKEN), "the secret's token is not copied into storage");
});

// ---- Aelios, updated along with it (src/aelios-admin.ts, src/resident/update-service.ts) ----

u.RELEASE_KEYS.push(KEY); // what the service checks releases against
const realFetch = globalThis.fetch;
const realTimeout = globalThis.setTimeout;
let homes = 0;

/** The first resident's service, its Aelios (each with an address of its own) and the releases it finds. */
function home({ aelios = {}, release = makeRelease("v1.1.0"), residents, secret, script = "ver-live", plain = false } = {}) {
  const w = world({ release, accounts: { acc1: { "aelios-resident": script } } });
  const url = `${plain ? "http" : "https"}://aelios-${++homes}.test`;
  const fake = fakeAeliosUpdate(aelios);
  const order = [];
  globalThis.fetch = async (input, init = {}) => {
    const at = new URL(String(input));
    const method = init.method ?? "GET";
    if (at.host.startsWith("aelios-")) {
      if (at.origin !== url) return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
      if (method === "POST") order.push(`aelios ${at.pathname}`);
      if (fake.at.slow) await new Promise((resolve, reject) => { fake.at.go = resolve; init.signal.addEventListener("abort", () => reject(init.signal.reason)); });
      const { status, body } = await fake.answer(method, at.pathname, init.body ? JSON.parse(init.body) : undefined);
      return typeof body === "string" ? new Response(body, { status }) : Response.json(body, { status });
    }
    if (method === "PUT") order.push("resident");
    return w.fetcher(input, init);
  };
  const store = memoryStore();
  const work = [];
  const config = { url, key: "k", namespace: "default", identity: "" };
  const each = residents?.(config) ?? { default: config };
  const woken = [];
  // Another one over the same storage: the object started again.
  const again = (version) => new u.UpdateService({
    env: { CF_VERSION: version, RESIDENT_UPSTREAM_URL: UPSTREAM, RESIDENT_UPDATE_CLOUDFLARE_TOKEN: secret },
    ctx: { storage: store, waitUntil: (p) => work.push(p) },
    residentId: "default"
  }, () => Object.keys(each), () => each.default, async (id) => ({ aeliosConfig: async () => { woken.push(id); return each[id]; } }));
  return { service: again(), again, woken, each, fake: fake.at, store, order, w, url, finish: () => Promise.all(work) };
}
const V1 = { tag: "v1.0.0", id: "ver-live" };
// Waiting for a new version to go live goes a thousand times faster.
globalThis.setTimeout = (fn, ms, ...more) => realTimeout(fn, ms / 1000, ...more);

await test("Aelios first, then this Worker; the token goes to neither page nor Aelios unasked", async () => {
  const h = home();
  await h.service.connect(V1, TOKEN);
  assert.deepEqual(h.fake.tokens, [], "Aelios has its own");
  let info = await h.service.info(V1, false, true);
  assert.deepEqual(info.aelios, { current: "v1.0.0", latest: "v1.1.0", state: "available", error: null, badToken: false, admin: null });
  assert.equal(info.tokenPage, u.TOKEN_PAGE_BOTH);
  assert.deepEqual(await h.service.start(V1), {});
  assert.match((await h.service.start(V1)).error, /正在更新/);
  assert.match((await h.service.forget(V1)).error, /正在更新/);
  assert.match((await h.service.connect(V1, TOKEN)).error, /正在更新/);
  assert.equal((await h.service.info(V1, false, true)).step, "Aelios");
  await h.finish();
  assert.deepEqual(h.order, ["aelios /api/admin/update", "resident"]);
  info = await h.again().info({ tag: "v1.1.0", id: "new" }, false, true);
  assert.deepEqual([info.state, info.goal, info.aelios.state, info.aelios.current], ["done", "v1.1.0", "current", "v1.1.0"]);
  assert.ok(!JSON.stringify(info).includes(TOKEN));
});

await test("Aelios failing does not stop this Worker, and why it failed is still shown after the restart", async () => {
  const h = home({ aelios: { fail: "cloudflare_permission" }, secret: TOKEN });
  await h.service.start(V1);
  await h.finish();
  assert.deepEqual(h.order, ["aelios /api/admin/update", "resident"]);
  const info = await h.service.info({ tag: "v1.1.0", id: "new" }, false, true);
  assert.deepEqual([info.state, info.newer, info.aelios.state, info.aelios.error], ["done", false, "failed", "Aelios 更新失败：Token 权限不足，请重新获取"]);
  assert.equal(info.aelios.badToken, true);
  h.fake.last = "upload_failed";
  assert.equal((await h.service.info(V1, true, true)).aelios.error, "Aelios 更新失败（upload_failed）");
  h.fake.last = "<b>";
  assert.equal((await h.service.info(V1, true, true)).aelios.error, "Aelios 更新失败（unknown）");
  // Pressed again: what is up to date is left alone.
  h.fake.fail = "";
  await h.service.start({ tag: "v1.1.0", id: "new" });
  await h.finish();
  assert.deepEqual(h.order, ["aelios /api/admin/update", "resident", "aelios /api/admin/update"]);
  assert.equal((await h.service.info(V1, false, true)).aelios.state, "current");
});

await test("the answer to Aelios' install is lost though it went in: the new version is shown, not a failure", async () => {
  const h = home({ aelios: { cut: true, takes: 20_000 }, secret: TOKEN });
  await h.service.start(V1);
  await h.finish();
  assert.deepEqual(h.order, ["aelios /api/admin/update", "resident"]);
  const { aelios } = await h.service.info(V1, false, true);
  assert.deepEqual([aelios.state, aelios.current, aelios.error], ["current", "v1.1.0", null]);
});

await test("an Aelios that never comes up is not waited for longer than it says", async () => {
  const h = home({ aelios: { cut: true, takes: 200_000 } });
  await u.aeliosInstall({ url: h.url, key: "k" }, 1000, 30);
  assert.equal(h.fake.posts, 1);
  h.fake.running = false;
});

await test("one token for both: given to Aelios when it has none that works, and only once it is good here", async () => {
  const h = home({ aelios: { token: false } });
  assert.equal((await h.service.info(V1, false, true)).aelios.state, "setup");
  assert.match((await h.service.connect(V1, "short")).error, /格式无效/);
  assert.match((await h.service.connect(V1, "wrong-token-0123456789abcdefghijklmnop")).error, /权限/);
  assert.deepEqual(h.fake.tokens, [], "what is no good here goes nowhere");
  assert.deepEqual(await h.service.connect(V1, ` ${TOKEN} `), { aelios: undefined });
  assert.deepEqual(h.fake.tokens, [TOKEN]);
  assert.equal((await h.service.info(V1, false, true)).aelios.state, "available");
  // The one it has fails for want of a permission: the next one pasted replaces it.
  h.fake.last = "cloudflare_permission";
  await h.service.connect(V1, TOKEN);
  assert.equal(h.fake.tokens.length, 2);
  // It fails on something else: its token stays.
  h.fake.last = "upload_failed";
  await h.service.connect(V1, TOKEN);
  assert.equal(h.fake.tokens.length, 2);
  // Aelios turning it down is said, and does not undo it here.
  h.fake.last = "worker_not_found";
  h.fake.refuse = "worker_not_found";
  assert.match((await h.service.connect(V1, TOKEN)).aelios, /^此 Token 不属于 Aelios 所在账号/);
  assert.equal((await h.service.info(V1, false, true)).connected, true);
  h.fake.down = true;
  assert.match((await h.service.connect(V1, TOKEN)).aelios, /未同步/);
});

await test("changing the token here leaves the one Aelios was given elsewhere", async () => {
  const h = home();
  await h.service.connect(V1, TOKEN);
  h.fake.asked.length = 0;
  assert.deepEqual(await h.service.forget(V1), {});
  assert.deepEqual([h.fake.asked, h.fake.token], [[], true]);
  assert.equal((await h.service.info(V1, false, true)).connected, false);
});

await test("a token Aelios cannot take is said: one from its secret, an address that is not https", async () => {
  const h = home({ aelios: { secret: true } });
  h.fake.last = "cloudflare_permission";
  assert.match((await h.service.connect(V1, TOKEN)).aelios, /Secret/);
  const plain = home({ aelios: { token: false }, plain: true });
  assert.match((await plain.service.connect(V1, TOKEN)).aelios, /https/);
  assert.deepEqual([h.fake.tokens, plain.fake.tokens], [[], []]);
});

await test("a token kept before is not handed to Aelios by an update", async () => {
  const h = home({ aelios: { token: false }, secret: TOKEN });
  await h.service.start(V1);
  await h.finish();
  assert.deepEqual([h.fake.tokens, h.order], [[], ["resident"]]);
});

await test("without a token here Aelios is still updated, and this Worker is left as it is", async () => {
  const h = home();
  assert.deepEqual(await h.service.start(V1), {});
  await h.finish();
  assert.deepEqual(h.order, ["aelios /api/admin/update"]);
  const info = await h.service.info(V1, false, true);
  assert.deepEqual([info.state, info.newer, info.connected], ["done", true, false]);
});

await test("another key, or no Aelios: the card is what it always was, and nothing is started there", async () => {
  for (const options of [{ aelios: { main: false } }, { residents: () => ({ default: null }) }]) {
    const h = home(options);
    const info = await h.service.info(V1, true, true);
    assert.equal(info.aelios, null);
    assert.equal(info.tokenPage, u.TOKEN_PAGE);
    assert.match((await h.service.start(V1)).error, /请先填写 Cloudflare Token/);
    await h.service.connect(V1, TOKEN);
    await h.service.start(V1);
    await h.finish();
    assert.deepEqual(h.order, ["resident"]);
    assert.deepEqual(h.fake.asked, options.aelios ? ["GET /api/admin/update/cloudflare"] : [], "asked once whose key it is, and nothing that needs the main one");
  }
  const off = home({ aelios: { github: "off" } });
  assert.equal((await off.service.info(V1, true, true)).aelios, null);
});

await test("the first resident on the list with a main key says which Aelios, and the others are not woken each time", async () => {
  const other = home({ aelios: { main: false }, residents: (config) => ({ default: config, two: { ...config, key: "im" }, three: null }) });
  for (let i = 0; i < 3; i += 1) assert.equal((await other.again().info(V1, true, true)).aelios, null);
  assert.deepEqual(other.woken, ["two", "three"]);
  const h = home({ residents: (config) => ({ default: null, two: config, three: null }) });
  assert.equal((await h.service.info(V1, false, true)).aelios.state, "available");
  assert.ok(!h.woken.includes("three"));
  // Its own connection changed: looked for again at once.
  h.each.default = h.each.two;
  h.woken.length = 0;
  assert.equal((await h.service.info(V1, false, true)).aelios.state, "available");
  assert.deepEqual(h.woken, []);
});

await test("Aelios out of reach: said once it is known to be the one, asked again only later, and this Worker still updates", async () => {
  const unknown = home({ secret: TOKEN });
  unknown.fake.down = true;
  for (let i = 0; i < 3; i += 1) assert.equal((await unknown.again().info(V1, true, true)).aelios, null, "whether the key is the main one is not known yet");
  assert.equal(unknown.fake.asked.length, 1);
  const h = home({ secret: TOKEN });
  await h.service.info(V1, true, true);
  h.fake.down = true;
  h.fake.asked.length = 0;
  for (let i = 0; i < 3; i += 1) assert.equal((await h.again().info(V1, true, true)).aelios.state, "unreachable");
  assert.equal(h.fake.asked.length, 1);
  await h.service.start(V1);
  await h.finish();
  assert.deepEqual(h.order, ["resident"]);
});

await test("a page of Cloudflare's own, or a 404 between two deployments, is not taken for another key: Aelios is back a minute later", async () => {
  const now = Date.now;
  try {
    for (const status of [403, 404]) {
      const h = home();
      h.fake.says = status;
      assert.equal((await h.again().info(V1, true, true)).aelios, null, "not known yet");
      h.fake.says = 0;
      Date.now = () => now() + 61_000;
      assert.equal((await h.again().info(V1, false, true)).aelios.state, "available");
      h.fake.says = status;
      assert.equal((await h.again().info(V1, true, true)).aelios.state, "unreachable", "the row stays");
      Date.now = now;
    }
  } finally {
    Date.now = now;
  }
});

await test("a token in Aelios' secret that fails is changed in Cloudflare, not pasted here", async () => {
  const h = home({ aelios: { secret: true }, secret: TOKEN });
  h.fake.last = "cloudflare_permission";
  const { aelios } = await h.service.info(V1, true, true);
  assert.deepEqual([aelios.state, aelios.badToken], ["failed", false]);
  assert.match(aelios.error, /请在 Cloudflare 更换 Secret/);
});

await test("another Aelios was connected and is slow: what the one before said is not shown for it", async () => {
  const h = home();
  assert.equal((await h.service.info(V1, true, true)).aelios.state, "available");
  h.each.default = { ...h.each.default, url: "https://aelios-other.test" };
  const faked = globalThis.setTimeout;
  globalThis.setTimeout = realTimeout;
  const alive = setInterval(() => {}, 1000);
  try {
    const info = await h.again().info(V1, false);
    assert.deepEqual([info.asking, info.aelios], [true, null]);
  } finally {
    clearInterval(alive);
    globalThis.setTimeout = faked;
  }
});

await test("Aelios away for a moment while it is being updated is asked again at once", async () => {
  const h = home({ aelios: { takes: 200_000 }, secret: TOKEN });
  await h.service.info(V1, true, true);
  await h.service.start(V1);
  while (!h.fake.running) await new Promise((resolve) => realTimeout(resolve, 1));
  h.fake.down = true;
  assert.equal((await h.service.info(V1, false, true)).aelios.state, "unreachable");
  h.fake.down = false;
  assert.equal((await h.service.info(V1, false, true)).aelios.state, "running");
  await h.finish();
});

await test("an older Aelios without these endpoints is asked once", async () => {
  const h = home();
  h.fake.old = true;
  for (let i = 0; i < 3; i += 1) assert.equal((await h.again().info(V1, true, true)).aelios, null);
  assert.equal(h.fake.asked.length, 1);
});

await test("a slow Aelios does not hold back this Worker's own row, and is there when asked for again", async () => {
  const h = home();
  await h.service.info(V1, true, true);
  h.fake.slow = true;
  const faked = globalThis.setTimeout;
  globalThis.setTimeout = realTimeout;
  // The limit on a request does not keep Node running by itself.
  const alive = setInterval(() => {}, 1000);
  try {
    const from = Date.now();
    const info = await h.service.info(V1, true);
    assert.ok(Date.now() - from < 1500, `took ${Date.now() - from} ms`);
    assert.deepEqual([info.latest, info.asking, info.aelios.current], ["v1.1.0", true, "v1.0.0"], "with what Aelios said before");
    h.fake.slow = false;
    h.fake.current = "v1.1.0";
    h.fake.go();
    const next = await h.service.info(V1, false);
    assert.deepEqual([next.asking, next.aelios.state], [false, "current"]);
    // One that never answers: after that it is not waited for at all for a while.
    h.fake.slow = true;
    await h.service.info(V1, true, true);
    const then = Date.now();
    const down = await h.service.info(V1, true);
    assert.ok(Date.now() - then < 300, `took ${Date.now() - then} ms`);
    assert.deepEqual([down.asking, down.aelios.state], [false, "unreachable"]);
  } finally {
    clearInterval(alive);
    globalThis.setTimeout = faked;
  }
});

await test("started again while Aelios was being updated: seen at once, blamed on neither, and can be pressed again", async () => {
  const h = home({ aelios: { takes: 200_000 }, secret: TOKEN });
  await h.service.start(V1);
  assert.equal((await h.service.info(V1, false, true)).state, "running");
  const next = h.again();
  const info = await next.info(V1, false, true);
  assert.deepEqual([info.state, info.step, info.canUpdate], ["failed", "Aelios", true]);
  assert.deepEqual(await next.forget(V1), {}, "the token is not locked either");
  await h.finish();
  // While it switches versions being started again is what should happen.
  await h.store.put("self_update", { state: "running", step: "切换到新版本", goal: "v1.1.0", at: Date.now() });
  assert.equal((await h.again().info(V1, false, true)).state, "running");
  await h.store.put("self_update", { state: "running", step: "Aelios", at: Date.now() });
  const both = h.again();
  assert.deepEqual((await Promise.all([both.start(V1), both.start(V1)])).filter((one) => one.error).length, 1);
  await h.finish();
});

await test("a failure from before is not taken for how this update went", async () => {
  const h = home({ aelios: { lost: true } });
  h.fake.last = "upload_failed";
  const from = Date.now();
  await u.aeliosInstall({ url: h.url, key: "k" }, 1000, 60);
  assert.ok(Date.now() - from >= 60, "it kept looking");
  // Failing again after it was seen running is.
  const cut = home({ aelios: { cut: true, fail: "upload_failed", takes: 20_000 } });
  cut.fake.last = "upload_failed";
  const then = Date.now();
  await u.aeliosInstall({ url: cut.url, key: "k" }, 1000, 5000);
  assert.ok(Date.now() - then < 2000);
});

await test("an Aelios built from GitHub: its commit, its page to connect on, and an update that is only started", async () => {
  const h = home({ aelios: { github: "connect" } });
  const { aelios } = await h.service.info(V1, true, true);
  assert.deepEqual([aelios.state, aelios.current, aelios.admin], ["connect", "aaaaaaa", `${h.url}/admin`]);
  h.fake.token = false;
  await h.service.connect(V1, TOKEN);
  assert.deepEqual(h.fake.tokens, [], "it has no use for a Cloudflare token");
  h.fake.github = "available";
  await h.service.start(V1);
  await h.finish();
  assert.deepEqual([h.fake.posts, h.order], [1, ["aelios /api/admin/update", "resident"]]);
  assert.equal((await h.service.info(V1, false, true)).aelios.state, "running");
});

await test("an update cut off by its own switch counts as done once the new version runs", async () => {
  const store = memoryStore();
  await store.put("self_update", { state: "running", step: "切换到新版本", goal: "v1.1.0", at: Date.now() });
  const w = world({ release: makeRelease("v1.1.0") });
  assert.equal((await u.updateView(store, V1, false, source(w))).state, "running");
  assert.equal((await u.updateView(store, { tag: "v1.1.0", id: "new" }, false, source(w))).state, "done");
  assert.equal((await u.updateView(store, { tag: null, id: "from-source" }, false, source(w))).state, "done", "and stays done");
  await store.put("self_update", { state: "running", step: "切换到新版本", goal: "v1.1.0", at: 0 });
  assert.equal((await u.updateView(store, V1, false, source(w))).state, "failed", "it never came: not running for ever");
  assert.equal((await u.updateView(store, { tag: "v1.2.0", id: "later" }, false, source(w))).state, "done", "a later one counts too");
});

await test("cut off by its own switch and written down as failed: done once that version runs, a real failure stays one", async () => {
  const store = memoryStore();
  const w = world({ release: makeRelease("v1.1.0") });
  // The one before went well; what this one installs is what counts.
  await store.put("self_update", { state: "done", goal: "v1.0.0" });
  const cut = { ...source(w), token: TOKEN, fetcher: async (input, init) => {
    if (init?.method === "PUT") throw new Error("Durable Object reset because its code was updated.");
    return w.fetcher(input, init);
  } };
  const work = [];
  await u.updateStart(store, V1, (p) => work.push(p), cut);
  await Promise.all(work);
  let view = await u.updateView(store, V1, false, cut);
  assert.deepEqual([view.state, view.goal, Boolean(view.error)], ["failed", "v1.1.0", true], "it did not arrive");
  view = await u.updateView(store, { tag: "v1.1.0", id: "new" }, false, cut);
  assert.deepEqual([view.state, view.error], ["done", null]);
  assert.deepEqual([store.map.get("self_update").state, store.map.get("self_update").error], ["done", undefined], "written down");
  // Failing before it knew what to install.
  const none = { ...source(world({})), token: TOKEN };
  await u.updateStart(store, { tag: "v1.1.0", id: "new" }, (p) => work.push(p), none);
  await Promise.all(work);
  assert.equal((await u.updateView(store, { tag: "v1.1.0", id: "new" }, false, none)).state, "failed");
});

await test("the Worker in front is new and the object is not yet: still updating, until the object itself is new", async () => {
  const h = home({ secret: TOKEN, aelios: { main: false } });
  const NEW = { tag: "v1.1.0", id: "new" };
  const old = h.again(V1);
  await old.start(V1);
  await h.finish();
  const info = await old.info(NEW, false, true);
  assert.deepEqual([info.state, info.current, info.step], ["running", "v1.0.0", "切换到新版本"]);
  assert.match((await old.start(NEW)).error, /正在更新/, "nor is it installed twice");
  const next = await h.again(NEW).info(NEW, false, true);
  assert.deepEqual([next.state, next.current, next.newer], ["done", "v1.1.0", false]);
});

await test("what the release says about taking new code at once goes to Cloudflare with it", async () => {
  const r = makeRelease("v1.1.0");
  r.manifest.metadata.code_update_strategy = { mode: "immediate" };
  const w = world({ release: r });
  await u.install({ token: TOKEN, fetcher: w.fetcher }, { account: "acc1", script: "aelios-resident" }, { manifest: r.manifest }, Buffer.concat([r.code, ...r.assetFiles.map((f) => f.bytes)]));
  assert.deepEqual(w.state.put.metadata.code_update_strategy, { mode: "immediate" });
});

await test("a resident between two versions: said as updating and not kept; any other failure is not", async () => {
  for (const words of ['The RPC receiver does not implement the method "webMemories".', "Durable Object reset because its code was updated."]) {
    const answer = u.switchingAnswer(new TypeError(words));
    assert.deepEqual([answer.status, answer.headers.get("cache-control"), await answer.json()], [503, "no-store", { error: "正在更新，请稍后重试" }]);
  }
  assert.equal(u.switchingAnswer(new TypeError("x is not a function")), null);
});

globalThis.fetch = realFetch;
globalThis.setTimeout = realTimeout;
