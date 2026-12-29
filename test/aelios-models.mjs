// Models in Aelios with its main key (src/aelios-admin.ts, src/resident/aelios-config-service.ts): memory for one that is
// picked, one change of its configuration at a time, and the search over its whole catalog. Aelios is a fake one.
// Usage: node test/aelios-models.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { fakeAeliosConfig } from "./support/aelios-config.mjs";

const dir = mkdtempSync(join(tmpdir(), "aelios-models-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
const outfile = join(dir, "models.mjs");
await build({ stdin: { contents: 'export * from "./src/aelios-admin"; export { AeliosConfigService } from "./src/resident/aelios-config-service";', resolveDir: process.cwd() }, bundle: true, platform: "node", format: "esm", outfile, logLevel: "error" });
const u = await import(pathToFileURL(outfile));

const KEY = "CHATBOX_API_KEY";
const homes = new Map();
globalThis.fetch = async (input, init = {}) => {
  const at = new URL(String(input));
  const { status = 200, body, html } = await homes.get(at.host)(init.method ?? "GET", at.pathname, init.body ? JSON.parse(init.body) : undefined);
  return html ? new Response(html, { status }) : Response.json(body, { status });
};
let count = 0;
function home(options, identity = "") {
  const fake = fakeAeliosConfig(options);
  const host = `aelios-${++count}.test`;
  homes.set(host, fake.answer);
  return { at: fake.at, config: { url: `https://${host}`, key: "k", namespace: "default", identity } };
}
const quiet = console.error;
async function test(name, fn) {
  console.error = () => {};
  try { await fn(); console.log(`PASS ${name}`); } catch (error) { console.log(`FAIL ${name}: ${error.stack}`); process.exitCode = 1; } finally { console.error = quiet; }
}
const two = () => [
  { slug: "phone", keys: ["IM_API_KEY"], models: ["a"] },
  { slug: "home", keys: ["IM_API_KEY", KEY], models: ["*claude*"], codingFilter: false, next: [1] },
  { slug: "work", keys: [KEY], models: ["b"] }
];

await test("the assistant Aelios itself would take: the one named, or the key's first", async () => {
  for (const [identity, index] of [["", 1], ["home", 1], ["work", 2]]) {
    const h = home({ identities: two() }, identity);
    assert.equal(await u.keepModel(h.config, "x/new"), undefined);
    const want = two();
    want[index].models.push("x/new");
    assert.deepEqual(h.at.config.identities, want);
    assert.ok(!("modelList" in h.at.config), "an empty list shows everything: it is not begun");
    assert.deepEqual(h.at.asked, ["GET", "PATCH", "GET"].map((method) => `${method} /api/gateway/config`));
  }
  // The name of one that is another key's.
  const h = home({ identities: two() }, "phone");
  assert.match(await u.keepModel(h.config, "x/new"), /没有此 API Key 可用的身份「phone」/);
  assert.match(await u.keepModel(home({ identities: two().slice(0, 1) }).config, "x/new"), /请先在 Aelios 后台添加/);
  assert.deepEqual(h.at.config.identities, two());
});

await test("the limits: 64 models is said, a list of 300 is left as it is", async () => {
  const many = (n) => Array.from({ length: n }, (_, i) => `v/m${i}`);
  const full = home({ identities: [{ slug: "home", keys: [KEY], models: many(64) }], modelList: ["a"] });
  assert.match(await u.keepModel(full.config, "x/new"), /已达 64 个/);
  assert.deepEqual(full.at.config.modelList, ["a"]);
  const list = home({ identities: [{ slug: "home", keys: [KEY], models: many(63) }], modelList: many(300) });
  assert.equal(await u.keepModel(list.config, "x/new"), undefined);
  assert.deepEqual([list.at.config.identities[0].models.length, list.at.config.modelList.length], [64, 300]);
});

await test("the answer to a change lost: what is there counts. One not kept, or no Aelios: said", async () => {
  const h = home({ identities: two(), modelList: ["a"] });
  h.at.lose = true;
  assert.equal(await u.keepModel(h.config, "x/new"), undefined);
  assert.deepEqual(h.at.config.modelList, ["a", "x/new"]);
  h.at.refuse = "home: maxMemoryChars must be 256–24000";
  const refused = await u.keepModel(h.config, "x/other");
  assert.match(refused, /^Aelios 未接受此设置，请在 Aelios 后台检查助手和模型清单（home: maxMemoryChars/);
  assert.doesNotMatch(refused, /重试/);
  h.at.refuse = "";
  h.at.drop = true;
  assert.equal(await u.keepModel(h.config, "x/other"), u.NOT_KEPT);
  h.at.down = true;
  assert.equal(await u.keepModel(h.config, "x/other"), u.NOT_KEPT);
});

await test("several at once go one after another, also after one that failed", async () => {
  const h = home({ identities: two(), modelList: ["a"], wait: 5 });
  const writer = new u.AeliosConfigService();
  const names = ["x/1", "x/2", "x/1", "x/3"];
  const answers = await Promise.all([writer.keepModel({ ...h.config, identity: "nobody" }, "x/0"), ...names.map((name) => writer.keepModel(h.config, name))]);
  assert.match(answers.shift(), /身份「nobody」/);
  assert.deepEqual(answers, [undefined, undefined, undefined, undefined]);
  assert.deepEqual(h.at.config.identities[1].models, ["*claude*", "x/1", "x/2", "x/3"]);
  assert.deepEqual(h.at.config.modelList, ["a", "x/1", "x/2", "x/3"]);
});

await test("a model that has memory goes on the list alone; an empty or a full list is left as it is", async () => {
  const h = home({ identities: two(), modelList: ["a"] });
  for (let i = 0; i < 2; i += 1) await u.listModel(h.config, "x/claude-new");
  assert.deepEqual([h.at.config.modelList, h.at.config.identities], [["a", "x/claude-new"], two()]);
  for (const modelList of [undefined, Array.from({ length: 300 }, (_, i) => `m${i}`)]) {
    const other = home({ identities: two(), modelList });
    await u.listModel(other.config, "x/claude-new");
    assert.deepEqual([other.at.config.modelList, other.at.asked.length], [modelList, 1]);
  }
  h.at.down = true;
  await u.listModel(h.config, "x/other");
});

await test("the key was changed in Aelios: said as with any other key, and looked at anew", async () => {
  let main = true;
  homes.set("changed.test", () => (main ? { body: { hasToken: true } } : { status: 401, body: {} }));
  const config = { url: "https://changed.test", key: "k", namespace: "", identity: "" };
  assert.equal(await u.holdsMain(config), true);
  main = false;
  assert.equal(await u.keepModel(config, "x/new"), u.NOT_MANAGED);
  assert.equal(await u.holdsMain(config), false);
});

await test("the catalog: every word, dots or dashes, nearest first, 60 at most, not what the list has; asked for once", async () => {
  const catalog = ["openrouter/anthropic/claude-opus-5.5", "anthropic/claude-opus-5-5-fast", "anthropic/claude-opus-5-5", "anthropic/claude-opus-5.5", ...Array.from({ length: 3000 }, (_, i) => `vendor/filler-${i}`)];
  const h = home({ identities: two(), modelList: ["vendor/filler-1"], catalog, chatgpt: ["chatgpt/gpt-6"] });
  const ids = async (q) => (await u.findModels(h.config, q)).map((one) => one.id);
  assert.deepEqual((await Promise.all([ids("claude-opus-5.5"), ids("OPUS 5-5")]))[0], ["anthropic/claude-opus-5.5", "openrouter/anthropic/claude-opus-5.5", "anthropic/claude-opus-5-5", "anthropic/claude-opus-5-5-fast"]);
  assert.equal((await ids("opus 5-5")).length, 4);
  assert.deepEqual(await u.findModels(h.config, "gpt-6"), [{ id: "chatgpt/gpt-6", owner: "chatgpt" }]);
  const filler = await ids("filler-1");
  assert.equal(filler.length, 60);
  assert.ok(!filler.includes("vendor/filler-1"));
  assert.deepEqual(await ids("  "), []);
  assert.equal(h.at.asked.length, 1);
});

await test("a catalog that did not come is asked for again", async () => {
  const h = home({ identities: two(), catalog: ["x/a"], reason: "upstream-error" });
  await assert.rejects(u.findModels(h.config, "a"));
  h.at.reason = "";
  assert.equal((await u.findModels(h.config, "a")).length, 1);
});

await test("whether the key is the main one: only Aelios' own no is a no, and it is remembered", async () => {
  let asked = 0;
  let next;
  homes.set("who.test", () => { asked += 1; return next; });
  const config = { url: "https://who.test", key: "k", namespace: "", identity: "" };
  for (const answer of [{ status: 403, html: "<h1>Blocked</h1>" }, { status: 404, html: "nothing here yet" }, { status: 503, body: {} }]) {
    next = answer;
    assert.equal(await u.holdsMain(config), null);
  }
  next = { body: { hasToken: false } };
  assert.equal(await u.holdsMain(config), true);
  next = { status: 401, body: {} };
  assert.deepEqual([await u.holdsMain(config), asked], [true, 4]);
  assert.equal(await u.holdsMain({ ...config, key: "im" }), false);
});
