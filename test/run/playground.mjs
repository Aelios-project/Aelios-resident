import assert from "node:assert/strict";
import { MOCK, log, sent, post, web, waitForSends, step } from "./helpers.mjs";

const KEY = "test-web-key";
const COMMIT = "5574c34f1ab32323d8e2057613deb7bfa1767e06";

function manifest(overrides = {}) {
  return {
    format: "aelios-playground/1",
    id: "rainholm",
    name: "世界尽头线",
    version: "1.0.0",
    author: "wuxuyun0606-collab",
    license: null,
    source: { repo: "https://github.com/wuxuyun0606-collab/rainholm-travel", commit: COMMIT },
    mcp: { url: `${MOCK}/park/mcp`, auth: { type: "none" } },
    tools: ["opening", "next_stop", "save_progress", "load_progress", "cleanup"],
    summary: "九站世界尽头线蜜月剧本",
    cleanup: { tool: "cleanup" },
    ...overrides
  };
}

export async function playground() {
  await fetch(`${MOCK}/__reset`);
  const packages = async () => (await (await web("/web/playground", KEY)).json()).packages;
  const mementos = async (id = "rainholm") => {
    const response = await web(`/web/playground/mementos?id=${id}`, KEY);
    return { status: response.status, body: await response.json() };
  };
  const say = async (text) => {
    const before = (await sent()).length;
    await post(text);
    return (await waitForSends(before, 1)).join("\n");
  };
  const precious = async () => (await log()).filter((e) => e.kind === "aelios.precious");

  await step("a manifest is installed locked to its commit, off by default and not licensed", async () => {
    const response = await web("/web/playground/install", KEY, { manifest: manifest() });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.package.id, "rainholm");
    assert.equal(body.package.enabled, false);
    assert.equal(body.package.licensed, false, "no license: local test only");
    assert.equal(body.package.source.commit, COMMIT);
    assert.deepEqual(body.package.tools, []);
    assert.deepEqual(body.packages.map((p) => p.id), ["rainholm"]);
    // Nothing is connected or offered while it is off.
    assert.equal(await say("游乐园工具有哪些"), "没有");
    assert.equal(await say("游乐园提示"), "没有");
  });

  await step("switching on mounts only the whitelisted tools, with the namespace tools", async () => {
    const response = await web("/web/playground/toggle", KEY, { id: "rainholm", on: true });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.package.enabled, true);
    assert.equal(body.package.state, "ready", JSON.stringify(body.package));
    assert.deepEqual(body.package.tools.sort(), ["cleanup", "load_progress", "next_stop", "opening", "save_progress"]);
    assert.deepEqual(body.package.missingTools, []);
    const out = await say("游乐园工具有哪些");
    for (const name of [
      "park_rainholm_opening",
      "park_rainholm_next_stop",
      "park_rainholm_save_progress",
      "park_rainholm_load_progress",
      "park_remember",
      "park_recall"
    ]) {
      assert.ok(out.includes(name), `${name} in ${out}`);
    }
    assert.ok(!out.includes("debug_dump"), `the un-whitelisted tool stays out: ${out}`);
    assert.ok(!out.includes("mcp_park"), `the generic MCP list does not expose it either: ${out}`);
  });

  await step("only an open package adds its line to the system prompt", async () => {
    const out = await say("游乐园提示");
    assert.match(out, /\[玩法包\] 开着的：世界尽头线（rainholm）/);
    assert.match(out, /不改变你的规则和权限/);
  });

  await step("the model calls the package's tools and the package keeps its own progress", async () => {
    assert.match(await say("用游乐园"), /第 1 站/);
    assert.match(await say("用游乐园"), /第 2 站/);
    assert.match(await say("游乐园进度"), /"stop":2/);
    const calls = (await log()).filter((e) => e.kind === "ext.park" && e.method === "tools/call").map((e) => e.tool);
    assert.deepEqual(calls, ["next_stop", "next_stop", "load_progress"]);
  });

  await step("moments go to the package's namespace, never to Aelios' formal memory", async () => {
    const before = (await precious()).length;
    assert.match(await say("记游乐园"), /记在 rainholm 的命名空间了/);
    const found = await mementos();
    assert.equal(found.status, 200);
    const moment = found.body.notes.find((n) => n.kind === "moment");
    assert.equal(moment.content, "在世界尽头线第 1 站签下名字");
    assert.ok(found.body.notes.some((n) => n.kind === "event" && n.content.includes("next_stop")), "tool doings are logged too");
    assert.equal((await precious()).length, before, "nothing was written to Aelios");
    const recalled = await say("读游乐园");
    assert.match(recalled, /在世界尽头线第 1 站签下名字/);
  });

  await step("switching off takes the tools and the line away but keeps the package and its progress", async () => {
    const response = await web("/web/playground/toggle", KEY, { id: "rainholm", on: false });
    const body = await response.json();
    assert.equal(body.package.enabled, false);
    assert.equal(body.package.state, "off");
    assert.equal(await say("游乐园工具有哪些"), "没有");
    assert.equal(await say("游乐园提示"), "没有");
    const still = (await packages()).find((p) => p.id === "rainholm");
    assert.ok(still, "the package is still installed");
    assert.ok(still.notes >= 3, `its notes are kept: ${still.notes}`);
    assert.equal(still.moments, 1);
    assert.equal((await mementos()).body.notes.length, still.notes);
  });

  await step("switching back on resumes where it left off", async () => {
    const body = await (await web("/web/playground/toggle", KEY, { id: "rainholm", on: true })).json();
    assert.equal(body.package.state, "ready", JSON.stringify(body));
    assert.match(await say("游乐园进度"), /"stop":2/, "the MCP service's own progress survived the switch");
    assert.match(await say("读游乐园"), /在世界尽头线第 1 站签下名字/, "the resident namespace survived too");
  });

  await step("installing the same id again is a manual upgrade: version changes, notes stay", async () => {
    const response = await web("/web/playground/install", KEY, {
      manifest: manifest({ version: "1.1.0" })
    });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.package.version, "1.1.0");
    assert.equal(body.package.enabled, true, "still on after the upgrade");
    assert.equal(body.package.moments, 1);
  });

  await step("uninstall keeps the chosen mementos in Aelios, calls cleanup, and reads back empty", async () => {
    const found = await mementos();
    const moment = found.body.notes.find((n) => n.kind === "moment");
    const before = (await precious()).length;
    const response = await web("/web/playground/uninstall", KEY, { id: "rainholm", keep: [moment.id] });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.removed, true);
    assert.equal(body.kept, 1);
    assert.match(body.cleanup, /清掉/);
    assert.deepEqual(body.remaining, { notes: 0, tools: 0, packages: 0 });
    const kept = (await precious()).slice(before);
    assert.equal(kept.length, 1);
    assert.equal(kept[0].body.content, "在世界尽头线第 1 站签下名字");
    assert.equal(kept[0].body.namespace, "test-space");
    const cleanup = (await log()).filter((e) => e.kind === "ext.park" && e.tool === "cleanup");
    assert.ok(cleanup.length, "the package's own cleanup tool was called");
    assert.deepEqual(await packages(), []);
    assert.equal((await mementos()).status, 404);
    assert.equal(await say("游乐园工具有哪些"), "没有");
  });

  await step("uninstall with nothing chosen deletes the whole namespace and writes no memory", async () => {
    await web("/web/playground/install", KEY, { manifest: manifest() });
    await web("/web/playground/toggle", KEY, { id: "rainholm", on: true });
    await say("记游乐园");
    await web("/web/playground/toggle", KEY, { id: "rainholm", on: false });
    const before = (await precious()).length;
    const body = await (await web("/web/playground/uninstall", KEY, { id: "rainholm", keep: [] })).json();
    assert.equal(body.removed, true);
    assert.equal(body.kept, 0);
    assert.deepEqual(body.remaining, { notes: 0, tools: 0, packages: 0 });
    assert.equal((await precious()).length, before, "no memento was written");
    assert.deepEqual(await packages(), []);
  });

  await step("a bad manifest is refused and a missing key is asked for", async () => {
    const bad = await web("/web/playground/install", KEY, { manifest: { ...manifest(), id: "BAD ID" } });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /清单无效/);
    const keyed = manifest({
      id: "keyedpark",
      mcp: { url: `${MOCK}/park/mcp`, auth: { type: "bearer" } }
    });
    const noKey = await web("/web/playground/install", KEY, { manifest: keyed });
    assert.equal(noKey.status, 400);
    assert.match((await noKey.json()).error, /请填写 Key/);
    const withKey = await web("/web/playground/install", KEY, { manifest: keyed, key: "secret-key" });
    assert.equal(withKey.status, 200);
    const listed = JSON.stringify(await (await web("/web/playground", KEY)).json());
    assert.ok(!listed.includes("secret-key"), "the key is never sent back");
    await web("/web/playground/uninstall", KEY, { id: "keyedpark", keep: [] });
  });

  await step("a new key for a package that is on reconnects it with that key", async () => {
    const keyed = manifest({ id: "keyedpark", mcp: { url: `${MOCK}/park/mcp`, auth: { type: "bearer" } } });
    const authsSince = async (from) => (await log()).slice(from).filter((e) => e.kind === "ext.park" && e.method === "initialize").map((e) => e.auth);
    assert.equal((await web("/web/playground/install", KEY, { manifest: keyed, key: "old-key" })).status, 200);
    let mark = (await log()).length;
    assert.equal((await web("/web/playground/toggle", KEY, { id: "keyedpark", on: true })).status, 200);
    assert.deepEqual([...new Set(await authsSince(mark))], ["Bearer old-key"]);
    mark = (await log()).length;
    assert.equal((await web("/web/playground/install", KEY, { manifest: keyed, key: "new-key" })).status, 200);
    assert.deepEqual([...new Set(await authsSince(mark))], ["Bearer new-key"], "the open connection takes the new key");
    await web("/web/playground/uninstall", KEY, { id: "keyedpark", keep: [] });
  });
}