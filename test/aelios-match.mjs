// Which assistant of Aelios a resident is, found instead of typed (src/aelios-match.ts, src/resident/aelios-link-service.ts):
// the names alone, then residents whose settings are saved as the page saves them (config-service.ts), over a fake Aelios. Usage: node test/aelios-match.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { fakeAeliosConfig } from "./support/aelios-config.mjs";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync("node_modules/.cache/aelios-match-");
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
const outfile = resolve(dir, "match.mjs");
await build({ stdin: { contents: `export * from "./src/aelios-match"; export { aeliosConfig } from "./src/aelios";
  export { AeliosConfigService } from "./src/resident/aelios-config-service"; export { ConfigService } from "./src/resident/config-service";`, resolveDir: process.cwd(), loader: "ts" },
  bundle: true, packages: "external", platform: "node", format: "esm", outfile, logLevel: "error" });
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
  const say = (found) => ("claim" in found ? `claim ${found.claim.slug}` : "keep" in found ? "keep" : "create" in found ? `create ${found.create.slug}/${found.create.namespace}` : `choose ${found.choose.map((a) => a.slug)}`);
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
    // What it talks as now stays while it is there, whoever else does too.
    ["keep", [one("a"), one("b")], [], "default", "b"],
    ["keep", [one("a"), one("b")], [at("b")], "default", "b"],
    ["keep", [one("a"), one("b")], [at("a")], "default", ""],
    ["keep", [one("mochi", "x")], [at("mochi", "x")], "mochi", "mochi"],
    ["choose a,b", [one("a"), one("b")], [], "default", "gone"],
    ["claim b", [one("a"), one("b")], [], "default", undefined, "b"],
    ["choose a", [one("a"), one("b")], [at("b")], "default", undefined, "b"],
    ["create home/default", [one("a"), one("b")], [], "default", undefined, ""],
    // The only one, but another resident remembers in its space already: not without asking.
    ["choose b", [one("b", "mochi")], [at("mochi")], "default"],
    ["choose b", [one("a", "ours"), one("b", "ours")], [at("a", "ours")], "default"],
    // One with its own name is set up that way in Aelios.
    ["claim mochi", [one("home", "default"), one("mochi", "default")], [at("home", "default")], "mochi"],
    ["create home-2/home-2", [one("home"), one("b")], [], "default", undefined, ""],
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
/** An Aelios whose main key is "main", another of its keys "im"; it knows no other. */
function aelios(options) {
  const fake = fakeAeliosConfig(options);
  const host = `match-${++count}.test`;
  homes.set(host, (method, path, body, key) => {
    if (path === "/v1/models") return { status: /^Bearer (main|im)$/.test(key) ? 200 : 401, body: { data: [] } };
    return key === "Bearer main" ? fake.answer(method, path, body) : { status: 401, body: {} };
  });
  return { at: fake.at, url: `https://${host}`, slugs: () => fake.at.config.identities.map((a) => `${a.slug}/${u.spaceOf(a)}`), patched: () => fake.at.asked.filter((a) => a.startsWith("PATCH")).length };
}
/** A house on one Worker: `vars` are Cloudflare's. `slow`: ms between what the first resident answers and the others hearing it. */
function house(vars = {}, { slow = 0 } = {}) {
  const all = new Map();
  const queue = new u.AeliosConfigService(() => [...all.keys()], async (id) => all.get(id)?.config() ?? null);
  const writer = { aeliosSource: () => queue.aeliosSource(), linkAssistant: async (...asked) => {
    const link = await queue.linkAssistant(...asked);
    if (slow) await new Promise((done) => setTimeout(done, slow));
    return link;
  } };
  const resident = (id = "default", rows = {}) => {
    const db = new DatabaseSync(":memory:");
    const sql = (strings, ...values) => {
      const statement = db.prepare(strings.join("?"));
      if (statement.columns().length) return statement.all(...values);
      statement.run(...values);
      return [];
    };
    const it = { linked: 0, letters: 0, forgets: 0 };
    const none = async () => ({});
    const service = new u.ConfigService({
      env: vars, residentId: () => id, sql, storeSql: sql, telegramState: none, wecomState: none, gptTakes: none, canOfferProactiveCall: () => true,
      aeliosWriter: async () => writer, waitUntil() {}, forgetMemoryOff: async () => { it.linked += 1; }, forgetAeliosBoot: async () => { it.forgets += 1; },
      retryLetterDelivery: (memory) => { it.letters += 1; it.seen = memory && [memory.identity, memory.namespace]; }
    });
    for (const [key, value] of Object.entries({ model: MODEL, ...rows })) service.saveSetting(key, value);
    const get = (key) => service.settings(key)?.value;
    Object.assign(it, {
      service, config: () => u.aeliosConfig(service.cfg), mark: (value) => service.saveSetting("aelios_match", value),
      save: async (key, value) => assert.equal((await service.webSetConfig(key, value)).error, undefined),
      connect: async (home, key = "main") => { await it.save("AELIOS_URL", home.url); await it.save("AELIOS_API_KEY", key); },
      join: () => service.link.join(), look: (pick) => service.link.look(pick),
      is: () => [get("env:AELIOS_IDENTITY"), get("env:AELIOS_NAMESPACE"), get("aelios_match")],
      talks: () => { const { identity, namespace } = it.config(); return [identity, namespace]; }
    });
    all.set(id, it);
    return it;
  };
  return { resident };
}
const DOWN = "无法连接 Aelios，请稍后重试";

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
  assert.deepEqual([mochi.config(), mochi.is(), home.at.asked.length], [null, [undefined, undefined, undefined], 0]);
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
  const it = house().resident("default", { model: "kiro/auto" });
  await it.connect(home);
  assert.deepEqual([it.is()[0], home.patched()], ["home", 0]);
  const empty = aelios();
  const second = house().resident("default", { model: "kiro/auto" });
  await second.connect(empty);
  assert.deepEqual(empty.at.config.identities[0].models, ["workers-ai/@cf/zai-org/glm-4.7-flash"]);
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
  assert.deepEqual([alone.config(), alone.is()], [null, [undefined, undefined, undefined]]);
});

await test("cut off half way: the connection stands, the next look goes on, and there is one assistant", async () => {
  const home = aelios();
  const it = house().resident();
  home.at.down = true;
  await it.connect(home);
  assert.deepEqual([it.is(), it.config().url, await it.look()], [[undefined, undefined, "pending"], home.url, { state: "pending", reason: DOWN }]);
  home.at.down = false;
  // Taken in, the answer lost; then the resident goes down before it is written here.
  home.at.lose = true;
  assert.deepEqual(await it.look(), { state: "ready", moved: true });
  for (const key of ["AELIOS_IDENTITY", "AELIOS_NAMESPACE"]) it.service.storeConfig(key, "");
  it.mark("pending");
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

await test("in use on its defaults, connected again or with another key: it talks as and remembers where it did, and Aelios is as it was", async () => {
  // What a search would find is another space for each: the assistants were given spaces of their own in Aelios.
  const home = aelios({ identities: [one("first", "ours"), { ...one("wangshu", "moon"), models: ["other"] }] });
  for (const vars of [{}, { AELIOS_URL: home.url, AELIOS_API_KEY: "main" }]) {
    const { resident } = house(vars);
    const own = vars.AELIOS_URL ? {} : { "env:AELIOS_URL": home.url, "env:AELIOS_API_KEY": "main" };
    for (const [it, talks] of [[resident("default", own), ["", "default"]], [resident("wangshu", own), ["wangshu", "wangshu"]]]) {
      const same = (when) => assert.deepEqual([it.talks(), it.is(), home.patched(), it.linked], [talks, [undefined, undefined, undefined], 0, 0], when);
      same("before");
      const asked = home.at.asked.length;
      for (const key of ["main", "im", "typo", "main"]) { await it.save("AELIOS_API_KEY", key); same(key); }
      await it.save("AELIOS_URL", `${home.url}/`);
      same("the same address");
      assert.equal(home.at.asked.length, asked, "nothing is even asked");
      if (vars.AELIOS_URL) continue;
      // The key cleared first, and then the new one.
      await it.save("AELIOS_API_KEY", "");
      await it.save("AELIOS_API_KEY", "main");
      same("cleared and typed again");
      // The same Aelios under another address, which was mistyped at first.
      homes.set("moved.test", homes.get(new URL(home.url).host));
      await it.save("AELIOS_URL", "https://typo.test");
      assert.deepEqual([it.talks(), it.service.link.waiting()], [talks, "pending"]);
      await it.save("AELIOS_URL", "https://moved.test");
      same("moved");
    }
  }
});

await test("found before: another key changes nothing, another Aelios is looked at, and back again is back", async () => {
  const home = aelios({ identities: [one("a"), one("b")] });
  const { resident } = house();
  const it = resident();
  await it.connect(home);
  await it.look("b");
  const asked = home.at.asked.length;
  for (const key of ["main", "im", "main"]) await it.save("AELIOS_API_KEY", key);
  assert.deepEqual([it.is(), home.at.asked.length], [["b", "b", "done"], asked]);
  const other = aelios({ identities: [one("d"), one("c")] });
  homes.set(new URL(other.url).host, ((answer) => (method, path, body, key) => answer(method, path, body, key === "Bearer theirs" ? "Bearer main" : "Bearer none"))(homes.get(new URL(other.url).host)));
  await it.save("AELIOS_URL", other.url);
  assert.deepEqual([it.is(), await it.look()], [["b", "b", "keep"], { state: "pending", reason: "API Key 不正确" }]);
  await it.save("AELIOS_API_KEY", "theirs");
  assert.deepEqual(it.is(), [undefined, undefined, "choose"], "it has none of that name");
  await it.look("c");
  assert.deepEqual(it.is(), ["c", "c", "done"]);
  await it.connect(home);
  assert.deepEqual([it.is(), home.patched()], [["b", "b", "done"], 0]);
  // By hand from here on, the installer's way too, which saves the same name after the key.
  await it.save("AELIOS_IDENTITY", "a");
  await it.connect(aelios());
  assert.deepEqual(it.is(), ["a", "b", undefined]);
});

await test("at a new address that cannot be reached yet, another key does not make it look anew", async () => {
  const home = aelios({ identities: [one("a"), one("b", "bb")] });
  for (const [rows, is] of [[{ "env:AELIOS_IDENTITY": "b", "env:AELIOS_NAMESPACE": "bb", aelios_match: "done" }, ["b", "bb", "done"]], [{}, [undefined, undefined, undefined]]]) {
    const { resident } = house();
    const it = resident("default", { "env:AELIOS_URL": "https://old.test", "env:AELIOS_API_KEY": "old", ...rows });
    // Typed for another resident meanwhile, which is allowed: it is still this one's.
    resident("mochi", { "env:AELIOS_URL": home.url, "env:AELIOS_API_KEY": "main", "env:AELIOS_IDENTITY": "b" });
    home.at.down = true;
    await it.save("AELIOS_URL", home.url);
    await it.save("AELIOS_API_KEY", "main");
    assert.deepEqual(it.is(), [is[0], is[1], "keep"]);
    home.at.down = false;
    assert.deepEqual([await it.look(), it.is(), home.patched()], [{ state: "ready" }, is, 0]);
  }
});

await test("back where it was: not to an assistant or a space another resident has by now, which is asked about", async () => {
  for (const taken of [{ "env:AELIOS_IDENTITY": "wangshu", "env:AELIOS_NAMESPACE": "wangshu" }, { "env:AELIOS_IDENTITY": "x", "env:AELIOS_NAMESPACE": "wangshu" }, null]) {
    for (const rows of [{}, { "env:AELIOS_IDENTITY": "wangshu", "env:AELIOS_NAMESPACE": "wangshu", aelios_match: "done" }]) {
      const home = aelios({ identities: [one("wangshu"), one("x"), one("y")] });
      const { resident } = house();
      const it = resident("wangshu", { "env:AELIOS_URL": home.url, "env:AELIOS_API_KEY": "main", ...rows });
      const before = [it.is(), it.talks()];
      await it.connect(aelios({ identities: [one("wangshu")] }));
      if (taken) resident("mochi", { "env:AELIOS_URL": home.url, "env:AELIOS_API_KEY": "main", ...taken });
      await it.save("AELIOS_URL", home.url);
      if (!taken) { assert.deepEqual([it.is(), it.talks()], before); continue; }
      const { state, choices } = await it.look();
      assert.deepEqual([it.is(), state, choices.some((a) => a.slug === taken["env:AELIOS_IDENTITY"]), home.patched()], [[undefined, undefined, "choose"], "choose", false, 0]);
      await it.look("y");
      assert.deepEqual(it.is(), ["y", "y", "done"]);
    }
  }
  // Only cleared and typed again, it was never away: still its own.
  const home = aelios({ identities: [one("wangshu")] });
  const { resident } = house();
  const it = resident("wangshu", { "env:AELIOS_URL": home.url, "env:AELIOS_API_KEY": "main" });
  resident("mochi", { "env:AELIOS_URL": home.url, "env:AELIOS_API_KEY": "main", "env:AELIOS_IDENTITY": "wangshu" });
  await it.save("AELIOS_API_KEY", "");
  await it.save("AELIOS_API_KEY", "main");
  assert.deepEqual([it.is(), it.talks()], [[undefined, undefined, undefined], ["wangshu", "wangshu"]]);
});

await test("a key mistyped at first is not taken for one that is not the main one", async () => {
  const home = aelios();
  const it = house().resident();
  await it.connect(home, "typo");
  assert.deepEqual([it.is(), await it.look()], [[undefined, undefined, "pending"], { state: "pending", reason: "API Key 不正确" }]);
  await it.save("AELIOS_API_KEY", "main");
  assert.deepEqual(it.is(), ["home", "default", "done"]);
});

await test("the only assistant left, in a space another resident has on its defaults: the user chooses", async () => {
  const home = aelios({ identities: [one("cat", "wangshu"), one("wangshu")] });
  const { resident } = house();
  resident("wangshu", { "env:AELIOS_URL": home.url, "env:AELIOS_API_KEY": "main" });
  const it = resident();
  await it.connect(home);
  assert.deepEqual([it.is()[2], await it.look()], ["choose", { state: "choose", choices: [{ slug: "cat", name: "cat" }] }]);
  await it.look("cat");
  assert.deepEqual(it.is(), ["cat", "wangshu", "done"]);
});

await test("two at once, the answer slow to reach the first: never the same assistant", async () => {
  const home = aelios({ identities: [one("mochi")] });
  const { resident } = house({}, { slow: 40 });
  const [first, mochi] = [resident(), resident("mochi")];
  await first.save("AELIOS_URL", home.url);
  await Promise.all([first.save("AELIOS_API_KEY", "main"), mochi.save("AELIOS_URL", home.url).then(() => mochi.save("AELIOS_API_KEY", "main"))]);
  assert.deepEqual([first.is()[0], mochi.is()[0], home.slugs()], ["mochi", "mochi-2", ["mochi/mochi", "mochi-2/mochi-2"]]);
});

await test("a slow Aelios: the setting is saved soon, and what is left goes on, once", async () => {
  const home = aelios({ wait: 1300 });
  const it = house().resident();
  const started = Date.now();
  await it.connect(home);
  assert.ok(Date.now() - started < 3500, String(Date.now() - started));
  assert.deepEqual([it.is(), it.letters], [[undefined, undefined, "pending"], 1], "no letters to a space it is about to leave");
  assert.deepEqual([await it.look(), it.is(), it.seen, home.patched()], [{ state: "ready", moved: true }, ["home", "default", "done"], ["home", "default"], 1]);
});

await test("typed while it was being looked for: what was typed stands", async () => {
  const slow = aelios({ wait: 20 });
  const typed = house().resident();
  await typed.save("AELIOS_URL", slow.url);
  const looking = typed.save("AELIOS_API_KEY", "main");
  await typed.save("AELIOS_IDENTITY", "mine");
  await looking;
  assert.deepEqual([typed.is(), typed.linked], [["mine", undefined, undefined], 0]);
});
