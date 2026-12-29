import assert from "node:assert/strict";
import { WORKER, MOCK, log, post, web, waitForSends, step } from "./helpers.mjs";

export async function migrate() {
  await fetch(`${MOCK}/__reset`);
  await step("the old MODEL variable is carried onto the web setting once", async () => {
    const model = await (await fetch(`${WORKER}/web/model`, { headers: { "x-web-key": "test-web-key" } })).json();
    assert.equal(model.model, "fake");
    assert.equal(typeof model.at, "number");
    await post("你好");
    await waitForSends(0, 2);
  });
}

export async function noModel() {
  await fetch(`${MOCK}/__reset`);
  await step("a provider of your own (custom/…) is refused, with nothing called", async () => {
    const response = await web("/web/model", "test-web-key", { text: "custom/nous/claude-test" });
    assert.equal(response.status, 400, "refused");
    assert.match((await response.json()).error, /已不受支持/);
    assert.equal((await log()).filter((e) => e.kind.startsWith("custom")).length, 0);
  });

  await step("without Aelios or a box a model is not accepted, and says why in one line", async () => {
    const response = await web("/web/model", "test-web-key", { text: "anthropic/claude-opus-5-5" });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /暂无可用的模型，请先连接 Aelios/);
  });

  await step("without Aelios the picker is told to keep to its own catalog", async () => {
    const list = await (await web("/web/models", "test-web-key")).json();
    assert.deepEqual(list, { aelios: false, models: [], curated: false, manage: false });
    assert.equal((await log()).filter((e) => e.kind === "aelios.models").length, 0, "nothing is asked of an Aelios that is not connected");
  });
}
