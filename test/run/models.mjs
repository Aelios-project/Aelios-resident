import assert from "node:assert/strict";
import { MOCK, log, sleep, step, web } from "./helpers.mjs";

/** The model picker with Aelios' main key: what it picks gets memory in Aelios. */
export async function models() {
  const KEY = "test-web-key";
  const json = async (path, body) => (await web(path, KEY, body)).json();
  const saved = async () => (await fetch(`${MOCK}/__aelios-config`)).json();
  const home = { slug: "home", namespace: "default", keys: ["CHATBOX_API_KEY"], models: ["*claude*"], userName: "小满", later: { kept: true } };
  const im = { slug: "phone", keys: ["IM_API_KEY"], models: ["*gpt*"] };
  const mochi = { slug: "mochi", keys: ["CHATBOX_API_KEY"], models: ["*claude*"] };
  const catalog = ["anthropic/claude-opus-5-5", "openai/gpt-5", "deepseek/deepseek-v4", "moonshot/kimi-k3.2", "moonshot/kimi-k3.2-flash", "vendor/broken-one"];
  const setUp = (more) => fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ aeliosUpdate: {}, aeliosConfig: { identities: [im, home, mochi], modelList: ["anthropic/claude-opus-5-5"], catalog, ...more } }) });
  await fetch(`${MOCK}/__reset`);
  await setUp();
  await json("/web/residents", { id: "mochi", name: "麻薯" });

  await step("a model of the catalog is searched for and picked: memory and the list each get it, and nothing else changes", async () => {
    const list = await json("/web/models");
    assert.deepEqual([list.manage, list.curated, list.models.length], [true, true, 1]);
    const { models: found } = await json("/web/models/search?q=kimi");
    assert.deepEqual(found.map((one) => one.id), ["moonshot/kimi-k3.2", "moonshot/kimi-k3.2-flash"]);
    const before = await saved();
    const picked = await json("/web/model", { text: "moonshot/kimi-k3.2" });
    assert.deepEqual([picked.model, picked.memoryOff], ["moonshot/kimi-k3.2", false]);
    assert.deepEqual(await saved(), { ...before, identities: [im, { ...home, models: ["*claude*", "moonshot/kimi-k3.2"] }, mochi], modelList: ["anthropic/claude-opus-5-5", "moonshot/kimi-k3.2"] });
    // Picked again: it has memory now, and nothing is asked of the configuration.
    const asked = (await log()).filter((e) => e.kind === "aelios.gateway").length;
    await json("/web/model", { text: "moonshot/kimi-k3.2" });
    assert.equal((await log()).filter((e) => e.kind === "aelios.gateway").length, asked);
  });

  await step("a model that fails its trial, or a change Aelios does not keep: nothing is switched", async () => {
    const before = await saved();
    assert.match((await json("/web/model", { text: "vendor/broken-one" })).error, /^模型测试失败：.*no credit left/);
    assert.deepEqual(await saved(), before);
    await setUp({ identities: [{ ...home, models: Array.from({ length: 64 }, (_, i) => `m${i}`) }, mochi] });
    assert.equal((await json("/web/model", { text: "openai/gpt-5" })).error, "此助手的模型已达 64 个，请先在 Aelios 后台删减");
    await setUp({ identities: [mochi] });
    assert.equal((await json("/r/mochi/web/config", { key: "AELIOS_IDENTITY", text: "nobody" })).error, undefined);
    assert.equal((await json("/r/mochi/web/model", { text: "openai/gpt-5" })).error, "模型可用，但未能启用长期记忆，请重试");
    await json("/r/mochi/web/config", { key: "AELIOS_IDENTITY", text: "" });
    assert.equal((await json("/web/model")).model, "moonshot/kimi-k3.2");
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
