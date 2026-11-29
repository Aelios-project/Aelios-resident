import assert from "node:assert/strict";
import { MOCK, sleep, log, sent, post, web, waitForSends, step } from "./helpers.mjs";

export async function stall() {
  await fetch(`${MOCK}/__reset`);
  await step("a turn whose model goes quiet is cut and run again, and she gets the reply", async () => {
    const before = (await sent()).length;
    const started = Date.now();
    assert.equal((await post("卡住测试")).status, 200);
    const out = await waitForSends(before, 1, 30000);
    assert.ok(out.some((text) => text.includes("刚才卡住了，现在好了。")), JSON.stringify(out));
    // Cut after CHAT_STALL_SECONDS (2), not held until the connection drops.
    assert.ok(Date.now() - started < 25000);
  });
  await step("a message after it is answered as usual", async () => {
    const before = (await sent()).length;
    await post("你好");
    const out = await waitForSends(before, 1, 20000);
    assert.ok(out.length >= 1, JSON.stringify(out));
  });
  await step("the recovered web reply speaks the saved prefix and its continuation", async () => {
    const key = "test-web-key";
    for (const [name, text] of Object.entries({
      VOICE_PROVIDER: "elevenlabs", VOICE_API_KEY: "test-voice-key", VOICE_ID: "voice-123",
      VOICE_BASE_URL: "http://127.0.0.1:9999/voice", VOICE_REPLY: "always"
    })) {
      const config = await web("/web/config", key, { key: name, text });
      assert.equal(config.status, 200, await config.text());
    }
    const send = web("/web/say", key, { text: "语音续写测试" });
    const prefix = "这段是恢复前已经写下的第一句话。";
    const suffix = "这段是恢复之后接着写的末尾，现在答完了。";
    const deadline = Date.now() + 25000;
    let reply;
    while (Date.now() < deadline && !reply) {
      const { data } = await (await web("/web/messages", key)).json();
      reply = data.find(line => !line.pending && line.text === prefix + suffix && line.voice?.key);
      if (!reply) await sleep(150);
    }
    assert.equal((await send).status, 200);
    assert.ok(reply?.voice, "the same assistant message contains both halves and has saved audio");
    assert.equal((await web("/web/media?key=" + reply.voice.key, key)).status, 200);
    const spoken = (await log()).filter(entry => entry.kind === "voice").map(entry => entry.body.text);
    assert.match(spoken.join(""), /恢复前已经写下的第一句话。.*恢复之后接着写的末尾/);
  });
}

export async function crash1() {
  await fetch(`${MOCK}/__reset`);
  await post("慢慢说");
  const start = Date.now();
  while (!(await sent()).length) {
    if (Date.now() - start > 20000) throw new Error("no first bubble");
    await sleep(100);
  }
  console.log("first bubble out:", JSON.stringify(await sent()));
}

export async function crash2() {
  await sleep(15000);
  console.log("after restart she got:", JSON.stringify(await sent()));
}
