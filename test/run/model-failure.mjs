import assert from "node:assert/strict";
import { MOCK, log, post, sent, step, waitForSends, web } from "./helpers.mjs";

const KEY = "test-web-key";
const fault = (faults) => fetch(`${MOCK}/__faults`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(faults) });
/** `run` with these mock faults on, and off again afterwards whatever happens, so one failed step does not spill over. */
const failing = async (faults, run) => {
  await fault(faults);
  try {
    await run();
  } finally {
    await fault(Object.fromEntries(Object.keys(faults).map((key) => [key, null])));
  }
};
/** Her line and what follows it hold only the notice: no reply, nothing broken off. */
const onlyNotice = (after, text) => {
  assert.deepEqual(after.slice(1).filter((line) => line.role !== "user").map((line) => [line.kind, line.text]), [["notice", text]]);
};
const lines = async () => (await (await web("/web/messages", KEY)).json()).data;
/** What the page shows from her line that says `text` on: her line and everything after it. */
const from = async (text) => {
  const all = await lines();
  const at = all.findLastIndex((line) => line.role === "user" && line.text === text);
  assert.ok(at >= 0, `her line ${text}: ${JSON.stringify(all.slice(-3))}`);
  return all.slice(at);
};

const LIMIT = "Aelios 网关回了 503，Aelios 那个 Worker 超了 Cloudflare 的资源限额（Error 1102）";
// Aelios' model endpoint failing every call (mock-server.mjs faults.gateway), and what she is told about it.
const FAILURES = [
  ["html503", LIMIT],
  ["text503", LIMIT],
  ["json503", "Aelios 网关回了 503 overloaded_error"],
  ["drop", "和 Aelios 网关的连接断了"],
  ["midstream", "Aelios 网关的回复传到一半断了"]
];

// A turn whose model call fails: on the web page and at the door she is told why in one line; her message stays, a
// reply broken off leaves nothing behind, and sending again is answered. Aelios' memory being down stops no turn.
export async function modelFailure() {
  await fetch(`${MOCK}/__reset`);

  await step("with Aelios' memory down (boot packet, recall) the chat goes on", () => failing({ memory: "down" }, async () => {
    // The scripted model calls memory_recall for 查记忆 (Aelios' recall); the first turn also asks for the boot packet.
    let response = await web("/web/say", KEY, { text: "查记忆" });
    assert.deepEqual(await response.json(), { status: "completed" });
    const down = (await log()).filter((e) => e.kind === "aelios.down").map((e) => e.path);
    assert.ok(down.includes("/v1/memory_boot") && down.includes("/v1/memory/recall"), JSON.stringify(down));
    const after = await from("查记忆");
    assert.ok(after.some((line) => line.role === "assistant" && line.kind === "chat"), JSON.stringify(after));
    assert.ok(!after.some((line) => line.kind === "notice"), "nothing to tell her");
    // Through Aelios' gateway too: the model answers while its memory endpoints do not.
    response = await web("/web/model", KEY, { text: "anthropic/claude-test" });
    assert.equal(response.status, 200);
    response = await web("/web/say", KEY, { text: "记忆挂了也能聊" });
    assert.deepEqual(await response.json(), { status: "completed" });
    assert.match((await from("记忆挂了也能聊"))[1]?.text ?? "", /^Aelios 收到 \d+ 条/);
    const before = (await sent()).length;
    await post("TG 记忆挂了");
    assert.match((await waitForSends(before, 1))[0], /^Aelios 收到 \d+ 条/);
  }));

  for (const [kind, reason] of FAILURES) {
    await step(`Aelios' gateway fails (${kind}): the web page says why after her message, and keeps nothing else`, () => failing({ gateway: kind }, async () => {
      const said = `网页 ${kind}`;
      const ingested = (await log()).filter((e) => e.kind === "aelios.ingest").length;
      const response = await web("/web/say", KEY, { text: said });
      assert.deepEqual(await response.json(), { status: "error" });
      const after = await from(said);
      onlyNotice(after, `这一轮没回出来：${reason}。再发一次试试`);
      const text = JSON.stringify(after);
      assert.ok(!/说到一半|PRIVATE|<html|http:\/\/|Ray ID/i.test(text), text);
      // Aelios records her turns as they pass through it; the resident itself writes nothing for a failed one.
      assert.equal((await log()).filter((e) => e.kind === "aelios.ingest").length, ingested, "no ingest for a failed turn");
    }));

    await step(`Aelios' gateway fails (${kind}): Telegram gets the door's error line with why`, () => failing({ gateway: kind }, async () => {
      const before = (await sent()).length;
      await post(`TG ${kind}`);
      const [out] = await waitForSends(before, 1);
      // Words already streamed cannot be taken back, so after them the door's own line goes as before.
      assert.equal(out, kind === "midstream" ? "我这边出错了，没能回你。再发一次试试？" : `我这边出错了，没能回你：${reason}。再发一次试试？`);
      // Telegram stamps her line to the second, so the web step's notice from just before can sort after it too.
      const after = await from(`TG ${kind}`);
      assert.equal(after.at(-1)?.text, `这一轮没回出来：${reason}。再发一次试试`);
      assert.ok(!after.some((line) => line.kind === "chat" && line.role === "assistant"), JSON.stringify(after));
    }));
  }

  await step("on chat completions too (a Workers AI id through Aelios): a 503 and a stream broken off", async () => {
    let response = await web("/web/model", KEY, { text: "@cf/test/glm" });
    assert.equal(response.status, 200);
    for (const [kind, reason] of [["html503", LIMIT], ["midstream", "Aelios 网关的回复传到一半断了"]]) {
      await failing({ gateway: kind }, async () => {
        const said = `换个接口也一样 ${kind}`;
        const failed = await web("/web/say", KEY, { text: said });
        assert.deepEqual(await failed.json(), { status: "error" });
        onlyNotice(await from(said), `这一轮没回出来：${reason}。再发一次试试`);
      });
    }
    response = await web("/web/model", KEY, { text: "anthropic/claude-test" });
    assert.equal(response.status, 200);
  });

  await step("sent again once Aelios is back: answered, with her earlier words and no broken-off reply", async () => {
    const response = await web("/web/say", KEY, { text: "好了吗" });
    assert.deepEqual(await response.json(), { status: "completed" });
    const after = await from("好了吗");
    assert.match(after[1]?.text ?? "", /^Aelios 收到 \d+ 条/);
    const turn = (await log()).filter((e) => e.kind === "aelios.messages").at(-1);
    const body = JSON.stringify(turn.body.messages);
    assert.match(body, /网页 midstream/);
    assert.ok(!body.includes("说到一半"), "the broken-off words are not in the conversation");
    assert.ok(!body.includes("这一轮没回出来"), "the notice is the page's, not the model's");
    assert.ok(!body.includes("我这边出错了"), "the door's error line is not part of the conversation");
    assert.match(body, /TG json503/, "her Telegram message is kept too");
  });
}
