import assert from "node:assert/strict";
import { MOCK, sleep, log, sent, post, web, waitForSends, fillChat, step } from "./helpers.mjs";

export async function idle() {
  await fetch(`${MOCK}/__reset`);
  const KEY = "test-web-key";
  const letters = async () => (await log()).filter((e) => e.kind === "aelios.ingest" && e.body.source === "aelios-resident:letter");
  await web("/web/config", KEY, { key: "HEARTBEAT", text: "0" });

  await step("quiet time alone does not write a letter, even with more than 8000 tokens of chat", async () => {
    await fillChat(); // ~11600 tokens: foldable, but below the 30000 automatic threshold.
    await sleep(6000);
    assert.equal((await letters()).length, 0);
    const { data } = await (await web("/web/messages", KEY)).json();
    assert.ok(!data.some((line) => line.kind === "letter"));
  });

  await step("50000 and 30000 are trigger settings, not retention budgets", async () => {
    const response = await web("/web/config", KEY, { key: "LETTER_TOKEN_THRESHOLD", text: "50000" });
    assert.equal(response.status, 200);
    await fillChat(6); // ~35000 total: above 30000 but below the selected 50000.
    await sleep(6000);
    assert.equal((await letters()).length, 0);
    const changed = await web("/web/config", KEY, { key: "LETTER_TOKEN_THRESHOLD", text: "30000" });
    assert.equal(changed.status, 200);
    assert.equal((await web("/web/config", KEY, { key: "HEARTBEAT", text: "3" })).status, 200);
  });

  await step("crossing the threshold while chatting does not write immediately; a new message resets the quiet timer", async () => {
    await fillChat(1);
    await sleep(500);
    assert.equal((await letters()).length, 0, "a threshold is not an immediate trigger");
    await fillChat(1);
    await sleep(1000);
    assert.equal((await letters()).length, 0, "still within the new message's quiet time");
  });

  await step("threshold AND quiet time writes silently, keeps about 8000 original tokens and carries the letter", async () => {
    const before = (await sent()).length;
    const start = Date.now();
    let ingest = [];
    while (!ingest.length) {
      if (Date.now() - start > 20000) throw new Error("no letter after threshold and quiet time");
      await sleep(200);
      ingest = await letters();
    }
    assert.match(ingest[0].body.messages[0].content, /^（交接信）亲爱的下一个我.*（前文和上一轮一字不差）（缓存标记在上一轮那句）/);
    assert.deepEqual((await sent()).slice(before), [], "the idle letter sends her nothing, even with heartbeat enabled");
    const { data: lines } = await (await web("/web/messages", KEY)).json();
    assert.equal(lines.filter((line) => line.kind === "letter").length, 1);
    const original = lines.filter((line) => line.kind === "chat");
    const chars = original.reduce((sum, line) => sum + line.text.length, 0);
    assert.ok(chars > 7000 && chars < 8100, `fixed recent chat, not the 30000 trigger: ${chars} chars`);
    assert.ok(!original.some((line) => line.text.startsWith("交接信测试材料 1：")), "the first messages are folded too");
    assert.ok(!lines.some((line) => line.text.includes("time to write a handoff letter")), "the letter prompt is gone again");
    assert.equal((await web("/web/config", KEY, { key: "HEARTBEAT", text: "0" })).status, 200);
    const mark = (await sent()).length;
    await post("交接信在吗");
    assert.deepEqual(await waitForSends(mark, 1), ["交接信在。"]);
  });

  await step("after a letter, a short new exchange does not cause another letter at the next quiet time", async () => {
    await sleep(8000);
    assert.equal((await letters()).length, 1);
  });
}
