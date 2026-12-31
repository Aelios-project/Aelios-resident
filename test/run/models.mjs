import assert from "node:assert/strict";
import { runLink } from "../../acp-box/link.mjs";
import { MOCK, WORKER, log, sleep, step, web } from "./helpers.mjs";

/** The model picker with Aelios' main key: what it picks gets memory in Aelios. */
export async function models() {
  const KEY = "test-web-key";
  const json = async (path, body) => (await web(path, KEY, body)).json();
  const saved = async () => (await fetch(`${MOCK}/__aelios-config`)).json();
  const home = { slug: "home", namespace: "default", keys: ["CHATBOX_API_KEY"], models: ["*claude*"], userName: "小满", later: { kept: true } };
  const im = { slug: "phone", keys: ["IM_API_KEY"], models: ["*gpt*"] };
  const mochi = { slug: "mochi", keys: ["CHATBOX_API_KEY"], models: ["*claude*"] };
  const catalog = ["anthropic/claude-opus-5-5", "openai/gpt-5", "deepseek/deepseek-v4", "moonshot/kimi-k3.2", "moonshot/kimi-k3.2-flash", "vendor/broken-one"];
  const setUp = (more, update = {}) => fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ aeliosUpdate: update, aeliosConfig: { identities: [im, home, mochi], modelList: ["anthropic/claude-opus-5-5"], catalog, ...more } }) });
  await fetch(`${MOCK}/__reset`);
  // Made before Aelios knows the key as its main one, so nothing is added there for it (that is in residents.mjs).
  await json("/web/residents", { id: "mochi", name: "麻薯" });
  await setUp();

  await step("a model of the catalog is searched for and picked: memory and the list each get it, and nothing else changes", async () => {
    const list = await json("/web/models");
    assert.deepEqual([list.manage, list.curated, list.models.length], [true, true, 1]);
    const { models: found } = await json("/web/models/search?q=kimi");
    assert.deepEqual(found.map((one) => one.id), ["moonshot/kimi-k3.2", "moonshot/kimi-k3.2-flash"]);
    const before = await saved();
    const picked = await json("/web/model", { text: "moonshot/kimi-k3.2" });
    assert.deepEqual([picked.model, picked.memoryOff], ["moonshot/kimi-k3.2", false]);
    assert.deepEqual(await saved(), { ...before, identities: [im, { ...home, models: ["*claude*", "moonshot/kimi-k3.2"] }, mochi], modelList: ["anthropic/claude-opus-5-5", "moonshot/kimi-k3.2"] });
    // Picked again: it has memory now, and is on the list.
    const patched = async () => (await log()).filter((e) => e.kind === "aelios.gateway" && e.method === "PATCH").length;
    assert.equal(await patched(), 1);
    await json("/web/model", { text: "moonshot/kimi-k3.2" });
    await sleep(500);
    assert.equal(await patched(), 1);
  });

  await step("a model the assistant's wildcard has already goes on the list only; an empty list stays empty", async () => {
    await setUp();
    const before = await saved();
    assert.equal((await json("/web/model", { text: "anthropic/claude-new" })).model, "anthropic/claude-new");
    let now = await saved();
    for (let i = 0; i < 20 && now.modelList.length < 2; i += 1) { await sleep(200); now = await saved(); }
    assert.deepEqual(now, { ...before, modelList: ["anthropic/claude-opus-5-5", "anthropic/claude-new"] });
    await setUp({ modelList: undefined });
    await json("/web/model", { text: "anthropic/claude-opus-5-5" });
    await sleep(800);
    assert.deepEqual(await saved(), (({ modelList: _, ...rest }) => rest)(before));
    // The list cannot be written: the model is switched all the same.
    await setUp({ refuse: "no" });
    const picked = await json("/web/model", { text: "anthropic/claude-new" });
    assert.deepEqual([picked.error, picked.model], [undefined, "anthropic/claude-new"]);
    await sleep(500);
    await setUp();
    await json("/web/model", { text: "moonshot/kimi-k3.2" });
  });

  await step("a model that fails its trial, or a change Aelios does not keep: nothing is switched", async () => {
    const before = await saved();
    assert.match((await json("/web/model", { text: "vendor/broken-one" })).error, /^模型测试失败：.*no credit left/);
    assert.equal((await web("/web/model", KEY, { text: "vendor/broken-one" })).status, 400, "what makes the page show it as failed");
    assert.deepEqual(await saved(), before);
    await setUp({ identities: [{ ...home, models: Array.from({ length: 64 }, (_, i) => `m${i}`) }, mochi] });
    assert.equal((await json("/web/model", { text: "openai/gpt-5" })).error, "此助手的模型已达 64 个，请先在 Aelios 后台删减");
    await setUp({ identities: [mochi] });
    assert.equal((await json("/r/mochi/web/config", { key: "AELIOS_IDENTITY", text: "nobody" })).error, undefined);
    assert.equal((await json("/r/mochi/web/model", { text: "openai/gpt-5" })).error, "Aelios 中没有此 API Key 可用的身份「nobody」，请检查「长期记忆」中的身份设置");
    await setUp({ refuse: "home: invalid keys" });
    assert.match((await json("/web/model", { text: "openai/gpt-5" })).error, /^Aelios 未接受此设置.*（home: invalid keys）$/);
    await json("/r/mochi/web/config", { key: "AELIOS_IDENTITY", text: "" });
    assert.equal((await json("/web/model")).model, "moonshot/kimi-k3.2");
  });

  await step("Aelios cannot say whether the key is the main one: said as with another key, and nothing is written", async () => {
    // Another key, so that nothing is known of it yet.
    await json("/r/mochi/web/config", { key: "AELIOS_API_KEY", text: "another-key" });
    for (const says of [403, 404, 503]) {
      await setUp({}, { says });
      assert.match((await json("/r/mochi/web/model", { text: "openai/gpt-5" })).error, /^此模型可以使用，但不在 Aelios 身份的主模型列表中/);
      assert.deepEqual((await saved()).identities[2], mochi);
    }
    await json("/r/mochi/web/config", { key: "AELIOS_API_KEY", text: "" });
    await setUp();
  });

  await step("two residents at once, and one of them on two devices: every model is there, once; an empty list stays empty", async () => {
    await setUp({ modelList: undefined, wait: 150 });
    const all = await Promise.all([["", "openai/gpt-5"], ["", "openai/gpt-5"], ["", "moonshot/kimi-k3.2-flash"], ["/r/mochi", "deepseek/deepseek-v4"]].map(([at, text]) => json(`${at}/web/model`, { text })));
    assert.deepEqual(all.map((one) => one.error), [undefined, undefined, undefined, undefined]);
    const { identities, modelList } = await saved();
    assert.deepEqual(identities[1].models.slice(1).sort(), ["moonshot/kimi-k3.2-flash", "openai/gpt-5"]);
    assert.deepEqual(identities[2].models, ["*claude*", "deepseek/deepseek-v4"]);
    assert.equal(modelList, undefined);
  });

  await step("a box's model is never put in Aelios, and one whose turn was not recorded is not offered to be turned on", async () => {
    await setUp();
    const before = await saved();
    const { code } = await json("/web/boxes/code", {});
    const { token } = await (await fetch(`${WORKER}/box/v1/pair`, { method: "POST", body: JSON.stringify({ code, name: "盒子" }) })).json();
    const engine = { check: async () => null, turn: async (body, write) => { write({ text: "ok" }); write({ done: {} }); } };
    const link = runLink({ url: `${WORKER.replace("http", "ws")}/box/v1/link`, token, name: "盒子", version: "v1.0.0-test", engines: { kiro: engine, agy: engine, codex: engine }, backoff: { min: 200, max: 1000 } });
    try {
      for (let i = 0; i < 50 && !(await json("/web/boxes")).boxes.some((box) => box.online); i += 1) await sleep(100);
      for (const text of ["agy/default", "codex/default", "kiro/auto"]) {
        const picked = await json("/web/model", { text });
        assert.deepEqual([picked.error, picked.model], [undefined, text]);
      }
      await sleep(500);
      assert.deepEqual(await saved(), before);
      await fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ memory: "down" }) });
      await json("/web/say", { text: "记住这句" });
      let now = await json("/web/model");
      for (let i = 0; i < 30 && !now.memoryOff; i += 1) { await sleep(200); now = await json("/web/model"); }
      assert.deepEqual([now.memoryOff, now.manage], [true, false], "the main key, and still nothing to turn on");
      assert.equal((await json("/web/model/memory", {})).memoryOff, true, "nor said to be on by a page that is behind");
      assert.deepEqual(await saved(), before);
    } finally {
      link.stop?.();
      link.close?.();
      await fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ memory: "ok" }) });
    }
  });

  await step("the model in use, the default one, lost its memory: the page says it can be turned on, and does", async () => {
    await json("/web/model", { text: "" });
    await setUp();
    // The default here is the scripted model; one of Aelios' stands in for a turn without memory.
    await json("/web/model", { text: "openai/gpt-5" });
    await setUp();
    await json("/web/say", { text: "还记得吗" });
    let now = await json("/web/model");
    for (let i = 0; i < 20 && !now.memoryOff; i += 1) { await sleep(200); now = await json("/web/model"); }
    assert.deepEqual([now.memoryOff, now.manage], [true, true]);
    const at = now.at;
    now = await json("/web/model/memory", {});
    assert.deepEqual([now.error, now.model, now.memoryOff, now.at], [undefined, "openai/gpt-5", false, at]);
    assert.ok((await saved()).identities[1].models.includes("openai/gpt-5"));
    assert.ok(!JSON.stringify([now, await json("/web/models")]).includes("test-key"));
  });
}
