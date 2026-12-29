// Which assistant of Aelios a resident is, found instead of typed (src/aelios-match.ts, src/resident/aelios-link-service.ts):
// the names alone, then residents over a fake Aelios. Usage: node test/aelios-match.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { fakeAeliosConfig } from "./support/aelios-config.mjs";

const dir = mkdtempSync(join(tmpdir(), "aelios-match-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
const outfile = join(dir, "match.mjs");
await build({ stdin: { contents: `export * from "./src/aelios-match"; export { aeliosConfig } from "./src/aelios"; export { residentEnv } from "./src/residents";
  export { AeliosConfigService } from "./src/resident/aelios-config-service"; export { AeliosLinkService } from "./src/resident/aelios-link-service";`, resolveDir: process.cwd(), loader: "ts" },
  bundle: true, platform: "node", format: "esm", outfile, logLevel: "error",
  plugins: [{ name: "mcp", setup: (it) => it.onLoad({ filter: /src\/mcp\.ts$/ }, () => ({ loader: "ts", contents: "export const callMcpTool = null;" })) }] });
const u = await import(pathToFileURL(outfile));

const KEY = "CHATBOX_API_KEY";
const MODEL = "vendor/model";
const quiet = console.error;
async function test(name, fn) {
  console.error = () => {};
  try { await fn(); console.log(`PASS ${name}`); } catch (error) { console.log(`FAIL ${name}: ${error.stack}`); process.exitCode = 1; } finally { console.error = quiet; }
}
const one = (slug, namespace, keys = [KEY]) => ({ slug, ...(namespace ? { namespace } : {}), keys, models: ["*"] });
const at = (identity, namespace = identity) => ({ identity, namespace });

await test("the names alone: whom the first resident and another one take, and what is made", () => {
  const say = (found) => ("claim" in found ? `claim ${found.claim.slug}` : "create" in found ? `create ${found.create.slug}/${found.create.namespace}` : `choose ${found.choose.map((a) => a.slug)}`);
  const phone = one("phone", "default", ["IM_API_KEY"]);
  for (const [want, assistants, others, id, keep, pick] of [
    ["create home/default", [], [], "default"],
    ["claim xiaoman", [one("xiaoman", "ours")], [], "default"],
    ["choose a,b", [one("a"), one("b")], [], "default"],
    ["claim b", [one("a"), one("b")], [at("a")], "default"],
    ["claim b", [phone, one("b")], [], "default"],
    ["create home/default", [one("mochi")], [at("mochi")], "default"],
    ["create home-2/home-2", [phone], [], "default"],
    ["create home-2/home-2", [one("home", "x")], [at("home", "x")], "default"],
    ["claim b", [one("a"), one("b")], [], "default", "b"],
    ["choose a,b", [one("a"), one("b")], [], "default", "gone"],
    ["claim b", [one("a"), one("b")], [], "default", "", "b"],
    ["choose a", [one("a"), one("b")], [at("b")], "default", "", "b"],
    ["create home/default", [one("a"), one("b")], [], "default", "", ""],
    ["create home-2/home-2", [one("home"), one("b")], [], "default", "b", ""],
    // Another resident: its own name, and no other.
    ["create mochi/mochi", [one("home", "default")], [at("", "default")], "mochi"],
    ["claim mochi", [one("home", "default"), one("mochi", "cat")], [at("home", "default")], "mochi"],
    ["create mochi/mochi", [one("a"), one("b")], [at("a")], "mochi"],
    // The first one has no identity filled in, and talks as the key's first assistant: this one.
    ["create mochi-2/mochi-2", [one("mochi")], [at("", "default")], "mochi"],
    ["create mochi-2/mochi-2", [one("mochi")], [at("mochi")], "mochi"],
    ["create mochi-2/mochi-2", [one("Mochi")], [], "mochi"],
    ["create mochi-2/mochi-2", [one("mochi", "", ["IM_API_KEY"])], [], "mochi"],
    ["create mochi-2/mochi-2", [one("cat", "mochi")], [], "mochi"],
    ["create mochi-2/mochi-2", [], [at("cat", "mochi")], "mochi"],
    ["create mochi-3/mochi-3", [one("cat", "mochi"), one("mochi-2", "x")], [], "mochi"],
    ["claim mochi-2", [one("cat", "mochi"), one("mochi-2", "mochi-2")], [], "mochi"],
    ...["admin", "v1", "api", "health", "mcp"].map((id) => [`create ${id}-2/${id}-2`, [], [], id])
  ]) assert.equal(say(u.findAssistant(assistants, others, id, keep, pick)), want, JSON.stringify([want, id, assistants, others]));
  assert.deepEqual([["*claude*"], ["VENDOR/*"], ["model"], ["vendor.model"], []].map((models) => u.remembers(models, "vendor/model")), [false, true, true, false, false]);
});

const homes = new Map();
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  const { status = 200, body } = await homes.get(url.host)(init.method ?? "GET", url.pathname, init.body ? JSON.parse(init.body) : undefined, init.headers.authorization);
  return Response.json(body, { status });
};
let count = 0;
/** An Aelios whose main key is "main". */
function aelios(options) {
  const fake = fakeAeliosConfig(options);
  const host = `match-${++count}.test`;
  homes.set(host, (method, path, body, key) => (key === "Bearer main" ? fake.answer(method, path, body) : { status: 401, body: {} }));
  return { at: fake.at, url: `https://${host}`, slugs: () => fake.at.config.identities.map((a) => `${a.slug}/${u.spaceOf(a)}`), patched: () => fake.at.asked.filter((a) => a.startsWith("PATCH")).length };
}
/** A house on one Worker: `vars` are Cloudflare's. */
function house(vars = {}) {
  const all = new Map();
  const writer = new u.AeliosConfigService(() => [...all.keys()], async (id) => all.get(id)?.config() ?? null);
  const resident = (id = "default", rows = {}) => {
    const kept = new Map(Object.entries(rows));
    const saved = () => Object.fromEntries([...kept].filter(([key]) => key.startsWith("env:")).map(([key, value]) => [key.slice(4), value]));
    const cfg = () => ({ ...Object.fromEntries(["AELIOS_URL", "AELIOS_API_KEY", "AELIOS_IDENTITY", "AELIOS_NAMESPACE"].map((key) => [key, u.residentEnv(vars, id, saved())[key]])), ...saved() });
    const store = (key, value) => (value ? kept.set(`env:${key}`, value) : kept.delete(`env:${key}`));
    const it = { kept, linked: 0, talks: { model: MODEL, box: false }, config: () => u.aeliosConfig(cfg()) };
    const link = new u.AeliosLinkService({
      env: vars, residentId: () => id, cfg, setting: (key) => kept.get(key), saveSetting: (key, value) => kept.set(key, value), removeSetting: (key) => kept.delete(key),
      storeConfig: store, model: () => it.talks, writer: async () => writer, waitUntil: () => {},
      linked: async () => { it.linked += 1; it.seen = [it.config().identity, it.config().namespace]; }
    });
    // As ConfigService.webSetConfig.
    it.save = async (key, value) => { const before = it.config(); store(key, value); await link.saved(key, value, before); };
    it.connect = async (home, key = "main") => { await it.save("AELIOS_URL", home.url); await it.save("AELIOS_API_KEY", key); };
    it.join = () => link.join();
    it.look = (pick) => link.look(pick);
    it.is = () => [kept.get("env:AELIOS_IDENTITY"), kept.get("env:AELIOS_NAMESPACE"), kept.get("aelios_match")];
    all.set(id, it);
    return it;
  };
  return { resident };
}

await test("an identity or a space given by hand, on the page or in Cloudflare: nothing is changed, nothing asked, whatever is saved", async () => {
  for (const [rows, vars] of [[{ "env:AELIOS_IDENTITY": "work" }, {}], [{ "env:AELIOS_NAMESPACE": "ours" }, {}], [{}, { AELIOS_IDENTITY: "work" }], [{}, { AELIOS_NAMESPACE: "default" }]]) {
    const home = aelios({ identities: [one("home", "default")] });
    const it = house(vars).resident("default", rows);
    const before = JSON.stringify([it.is(), home.at.config]);
    await it.connect(home);
    await it.save("AELIOS_API_KEY", "main");
    await it.save("AELIOS_URL", `${home.url}/`);
    assert.deepEqual(await it.look(), { state: "ready" });
    assert.deepEqual([JSON.stringify([it.is(), home.at.config]), home.at.asked.length, it.linked], [before, 0, 0], before);
  }
  // Another resident too; what Cloudflare has is the first one's only.
  const home = aelios();
  const it = house({ AELIOS_IDENTITY: "work" }).resident("mochi", { "env:AELIOS_IDENTITY": "mine" });
  await it.connect(home);
  assert.deepEqual([it.is(), home.at.asked.length], [["mine", undefined, undefined], 0]);
  // Neither was given and nothing is saved: opening the page starts nothing.
  const old = house({ AELIOS_URL: home.url, AELIOS_API_KEY: "main" }).resident();
  assert.deepEqual([await old.look(), old.is(), home.at.asked.length], [{ state: "ready" }, [undefined, undefined, undefined], 0]);
});

await test("another key than the main one: as if it had never been looked for", async () => {
  const home = aelios({ identities: [one("home", "default")] });
  const { resident } = house();
  const it = resident();
  await it.connect(home, "im");
  assert.deepEqual([it.is(), await it.look(), it.linked], [[undefined, undefined, undefined], { state: "ready" }, 0]);
  // Nor is it handed to a new resident.
  const mochi = resident("mochi");
  await mochi.join();
  assert.deepEqual([[...mochi.kept], home.at.asked.length], [[], 0]);
});

await test("the first resident: a new assistant, the only one, or a choice that is asked for", async () => {
  const empty = aelios();
  const it = house().resident("default", { "env:RESIDENT_NAME": "小满" });
  await it.save("AELIOS_API_KEY", "main");
  assert.deepEqual(it.is(), [undefined, undefined, undefined], "not with the key alone");
  await it.save("AELIOS_URL", empty.url);
  assert.deepEqual(empty.at.config.identities, [{ slug: "home", namespace: "default", keys: [KEY], models: [MODEL], assistantName: "小满" }]);
  assert.deepEqual([it.is(), it.seen], [["home", "default", "done"], ["home", "default"]], "both are saved before the boot packet and the letters");

  const theirs = { ...one("xiaoman", "ours"), models: ["*claude*"], later: { kept: true } };
  const single = aelios({ identities: [theirs], modelList: ["a"] });
  const other = house().resident();
  await other.connect(single);
  assert.deepEqual([other.is(), single.at.config.identities, single.at.config.modelList], [["xiaoman", "ours", "done"], [{ ...theirs, models: ["*claude*", MODEL] }], ["a", MODEL]]);

  const many = aelios({ identities: [{ ...one("a"), assistantName: "阿一" }, one("b", "bb"), one("c")] });
  const third = house().resident();
  await third.connect(many);
  const choose = { state: "choose", choices: [{ slug: "a", name: "阿一" }, { slug: "b", name: "b" }, { slug: "c", name: "c" }] };
  assert.deepEqual([third.is(), await third.look(), many.patched(), third.linked], [[undefined, undefined, "choose"], choose, 0, 0]);
  const [picked, again] = await Promise.all([third.look("b"), third.look("")]);
  assert.deepEqual([picked, again, third.is(), many.patched()], [{ state: "ready", moved: true }, { state: "ready" }, ["b", "bb", "done"], 0], "tapped twice, done once");
  const fourth = house().resident();
  await fourth.connect(many);
  await fourth.look("");
  assert.deepEqual([fourth.is(), many.slugs()], [["home", "default", "done"], ["a/a", "b/bb", "c/c", "home/default"]]);
});

await test("a box's model is not put in Aelios, except where there is no other", async () => {
  const home = aelios({ identities: [one("home", "default")].map((a) => ({ ...a, models: ["*claude*"] })) });
  const it = house().resident();
  it.talks = { model: MODEL, box: true };
  await it.connect(home);
  assert.deepEqual([it.is()[0], home.patched()], ["home", 0]);
  const empty = aelios();
  const second = house().resident();
  second.talks = { model: MODEL, box: true };
  await second.connect(empty);
  assert.deepEqual(empty.at.config.identities[0].models, [MODEL]);
});

await test("new residents: the first one's connection, and an assistant and a space each, also at once", async () => {
  const home = aelios({ wait: 3 });
  const { resident } = house();
  await resident().connect(home);
  const made = ["mochi", "admin", "home"].map((id) => resident(id));
  await Promise.all(made.map((it) => it.join()));
  assert.deepEqual(made.map((it) => it.is()), [["mochi", "mochi", "done"], ["admin-2", "admin-2", "done"], ["home-2", "home-2", "done"]]);
  assert.deepEqual(made.map((it) => [it.config().url, it.config().key]), Array(3).fill([home.url, "main"]));
  assert.deepEqual(home.slugs(), ["home/default", "mochi/mochi", "admin-2/admin-2", "home-2/home-2"]);
  // Deleted and made again: its own from before, and no second one.
  const back = resident("admin");
  await back.join();
  assert.deepEqual([back.is(), home.slugs().length], [["admin-2", "admin-2", "done"], 4]);
  // Without Aelios in the house nothing happens.
  const alone = house().resident("mochi");
  await alone.join();
  assert.deepEqual([...alone.kept], []);
});

await test("cut off half way: the connection stands, the next look goes on, and there is one assistant", async () => {
  const home = aelios();
  const it = house().resident();
  home.at.down = true;
  await it.connect(home);
  assert.deepEqual([it.is(), it.config().url, await it.look()], [[undefined, undefined, "pending"], home.url, { state: "pending" }]);
  home.at.down = false;
  // Taken in, the answer lost; then the resident goes down before it is written here.
  home.at.lose = true;
  assert.deepEqual(await it.look(), { state: "ready", moved: true });
  for (const key of ["env:AELIOS_IDENTITY", "env:AELIOS_NAMESPACE"]) it.kept.delete(key);
  it.kept.set("aelios_match", "pending");
  await Promise.all([it.look(), it.look()]);
  assert.deepEqual([it.is(), home.slugs()], [["home", "default", "done"], ["home/default"]]);
  // A new resident while Aelios is away: nothing is handed on yet, and its page goes on with it.
  const { resident } = house();
  await resident().connect(home);
  home.at.down = true;
  const mochi = resident("mochi");
  await mochi.join();
  assert.deepEqual([mochi.config(), mochi.is()], [null, [undefined, undefined, "pending"]]);
  home.at.down = false;
  await mochi.look();
  assert.deepEqual([mochi.is(), mochi.config().key], [["mochi", "mochi", "done"], "main"]);
});

await test("changed later: found again only where it was found before; by hand stands", async () => {
  const home = aelios({ identities: [one("a"), one("b")] });
  const it = house().resident();
  await it.connect(home);
  await it.look("b");
  await it.save("AELIOS_API_KEY", "main");
  assert.deepEqual(it.is(), ["b", "b", "done"], "the assistant is still there");
  await it.save("AELIOS_API_KEY", "im");
  assert.deepEqual(it.is(), ["b", "b", "done"]);
  await it.save("AELIOS_API_KEY", "");
  assert.deepEqual(it.is(), ["b", "b", "done"]);
  await it.save("AELIOS_API_KEY", "main");
  // Another Aelios, with several too: nothing of the last one is left meanwhile.
  await it.save("AELIOS_URL", aelios({ identities: [one("b"), one("c")] }).url);
  assert.deepEqual(it.is(), [undefined, undefined, "choose"]);
  const last = aelios();
  await it.save("AELIOS_URL", last.url);
  assert.deepEqual(it.is(), ["home", "default", "done"]);
  // By hand from here on, the installer's way too, which saves the same name after the key.
  await it.save("AELIOS_IDENTITY", "home");
  await it.save("AELIOS_URL", home.url);
  assert.deepEqual(it.is(), ["home", "default", undefined]);
  // Typed while it was being looked for.
  const slow = aelios({ wait: 20 });
  const typed = house().resident();
  await typed.save("AELIOS_URL", slow.url);
  const looking = typed.save("AELIOS_API_KEY", "main");
  await typed.save("AELIOS_IDENTITY", "mine");
  await looking;
  assert.deepEqual([typed.is(), typed.linked], [["mine", undefined, undefined], 0]);
});
