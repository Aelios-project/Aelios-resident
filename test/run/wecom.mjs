import assert from "node:assert/strict";
import crypto from "node:crypto";
import { GIF, WEBM, zip } from "../zip.mjs";
import { WORKER, MOCK, sleep, log, plain, sent, post, web, waitForSends, step } from "./helpers.mjs";

const KEY = "test-web-key";
const CORP = "wwtest0001";
const AGENT = "1000002";
const TOKEN = "wecomTestToken42";
const AES = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
const RELAY_KEY = "relay-key-for-tests-0123456789abcdef";
const set = async (settings) => {
  for (const [key, text] of Object.entries(settings)) {
    const response = await web("/web/config", KEY, { key, text });
    assert.equal(response.status, 200, `${key}: ${await response.clone().text()}`);
  }
};
const state = async () => (await (await web("/web/config", KEY)).json()).wecom;
const ofKind = async (kind) => (await log()).filter((e) => e.kind === kind);
const wecomSent = async () => ofKind("wecom.send");
const texts = async () => (await wecomSent()).filter((e) => e.body.msgtype === "text").map((e) => e.body.text.content);
const waitFor = async (read, before, count, timeoutMs = 20000) => {
  const start = Date.now();
  for (;;) {
    const all = await read();
    if (all.length >= before + count) return all.slice(before);
    if (Date.now() - start > timeoutMs) throw new Error(`timed out: wanted ${count} more, have ${all.length - before}: ${JSON.stringify(all.slice(before))}`);
    await sleep(200);
  }
};
// What WeCom does: AES-256-CBC with the EncodingAESKey, 16 random bytes, the length, the XML, the CorpID, padded to 32.
const encrypt = (text, corp = CORP) => {
  const key = Buffer.from(`${AES}=`, "base64");
  const message = Buffer.from(text);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(message.length);
  let plain = Buffer.concat([crypto.randomBytes(16), length, message, Buffer.from(corp)]);
  const pad = 32 - (plain.length % 32);
  plain = Buffer.concat([plain, Buffer.alloc(pad, pad)]);
  const cipher = crypto.createCipheriv("aes-256-cbc", key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(plain), cipher.final()]).toString("base64");
};
const sign = (timestamp, nonce, encrypted, token = TOKEN) =>
  crypto.createHash("sha1").update([token, timestamp, nonce, encrypted].sort().join("")).digest("hex");
const signed = (encrypted, { token, timestamp = Math.floor(Date.now() / 1000) } = {}) => {
  const nonce = `n${Math.floor(Math.random() * 1e9)}`;
  return `msg_signature=${sign(String(timestamp), nonce, encrypted, token)}&timestamp=${timestamp}&nonce=${nonce}`;
};
let msgId = 7000000000000000;
const push = async (fields, { user = "HerUser", token, timestamp, corp } = {}) => {
  const all = { ToUserName: CORP, FromUserName: user, CreateTime: String(Math.floor(Date.now() / 1000)), AgentID: AGENT, MsgId: String(msgId++), ...fields };
  const xml = `<xml>${Object.entries(all).map(([k, v]) => `<${k}><![CDATA[${v}]]></${k}>`).join("")}</xml>`;
  const encrypted = encrypt(xml, corp);
  const response = await fetch(`${WORKER}/messengers/wecom/webhook?${signed(encrypted, { token, timestamp })}`, {
    method: "POST",
    headers: { "content-type": "text/xml" },
    body: `<xml><ToUserName><![CDATA[${CORP}]]></ToUserName><Encrypt><![CDATA[${encrypted}]]></Encrypt><AgentID><![CDATA[${AGENT}]]></AgentID></xml>`
  });
  return { status: response.status, body: await response.text(), fields: all };
};
const verify = async (echo, options) => {
  const encrypted = encrypt(echo);
  const response = await fetch(`${WORKER}/messengers/wecom/webhook?${signed(encrypted, options)}&echostr=${encodeURIComponent(encrypted)}`);
  return { status: response.status, body: await response.text() };
};

export async function wecom() {
  await fetch(`${MOCK}/__reset`);
  await step("off until it is set up: the address answers nothing, and the settings page says it is not connected", async () => {
    assert.equal((await state()).gap, "off");
    assert.equal((await verify("123")).status, 404);
    assert.equal((await push({ MsgType: "text", Content: "hi" })).status, 404);
    assert.equal((await ofKind("wecom.send")).length, 0);
  });

  await step("bad values are not saved", async () => {
    for (const [key, text, error] of [
      ["WECOM_CORP_ID", "corp", /ww 开头/],
      ["WECOM_AGENT_ID", "12a", /数字/],
      ["WECOM_AES_KEY", "short", /43 位/],
      ["WECOM_RELAY_KEY", "short", /32 位/],
      ["WECOM_RELAY_URL", "ftp://x", /https/]
    ]) {
      const response = await web("/web/config", KEY, { key, text });
      assert.equal(response.status, 400, key);
      assert.match((await response.json()).error, error);
    }
  });

  await step("with the CorpID, Token and EncodingAESKey saved, WeCom's check of the address passes (before the relay works)", async () => {
    await set({ WECOM_CORP_ID: CORP, WECOM_TOKEN: TOKEN, WECOM_AES_KEY: AES });
    assert.equal((await state()).gap, "WECOM_AGENT_ID");
    const ok = await verify("1616140317555161061");
    assert.deepEqual(ok, { status: 200, body: "1616140317555161061" });
    assert.equal((await verify("x", { token: "wrongToken" })).status, 403, "a wrong signature");
    assert.equal((await verify("x", { timestamp: Math.floor(Date.now() / 1000) - 2 * 3600 })).status, 403, "an old one");
    const config = JSON.stringify(await (await web("/web/config", KEY)).json());
    assert.ok(!config.includes(TOKEN) && !config.includes(AES), "the secrets are not sent back");
  });

  await step("someone not let in gets no answer, and the settings page shows who it was", async () => {
    assert.equal((await push({ MsgType: "text", Content: "你好" })).status, 200);
    await sleep(1500);
    assert.equal((await wecomSent()).length, 0);
    assert.equal((await state()).refused?.user, "HerUser");
  });

  await step("a push that is not signed with her Token, or not for her enterprise, is refused", async () => {
    assert.equal((await push({ MsgType: "text", Content: "x" }, { token: "otherToken" })).status, 403);
    assert.equal((await push({ MsgType: "text", Content: "x" }, { corp: "wwsomeoneelse" })).status, 403);
  });

  await step("filled in, the relay is asked what it can do and she is let in (her UserID in any case)", async () => {
    await set({ WECOM_AGENT_ID: AGENT, WECOM_SECRET: "wecom-secret", WECOM_RELAY_URL: `${MOCK}/wecom-relay`, WECOM_RELAY_KEY: RELAY_KEY, WECOM_ALLOWED: "heruser" });
    const now = await state();
    assert.equal(now.gap, null);
    assert.deepEqual(now.relay, { amr: true, mp3: true, gif: true, png: true });
    assert.deepEqual(now.allowed, ["heruser"]);
    assert.equal(now.refused, null, "no longer shut out");
  });

  let first;
  await step("a message gets two text messages back, with the time stamp the model saw, sent through the relay", async () => {
    const before = (await wecomSent()).length;
    first = await push({ MsgType: "text", Content: "你好" });
    assert.deepEqual([first.status, first.body], [200, ""]);
    const out = await waitFor(wecomSent, before, 2);
    assert.match(out[0].body.text.content, /^收到：\[\d\d-\d\d 周. \d\d:\d\d\] 你好$/);
    assert.equal(out[1].body.text.content, "这是第二个气泡。");
    assert.deepEqual([out[0].body.touser, out[0].body.agentid, out[0].body.msgtype], ["HerUser", 1000002, "text"]);
    assert.equal((await ofKind("wecom.gettoken")).length, 1, "one access token, kept");
  });

  await step("the same push again (WeCom retries when slow) is not answered twice", async () => {
    const before = (await wecomSent()).length;
    await push({ MsgType: "text", Content: "你好", MsgId: first.fields.MsgId });
    await sleep(2500);
    assert.equal((await wecomSent()).length, before);
  });

  await step("the web page shows her WeCom message as from WeCom", async () => {
    const lines = (await (await web("/web/messages", KEY)).json()).data;
    const mine = lines.findLast((line) => line.role === "user");
    assert.equal(mine.via, "wecom");
  });

  await step("an expired access token is replaced and the message still goes out", async () => {
    await fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ wecomExpire: true }) });
    const before = (await wecomSent()).length;
    await push({ MsgType: "text", Content: "过期了吗" });
    const out = await waitFor(wecomSent, before, 2);
    assert.match(out[0].body.text.content, /过期了吗/);
    assert.equal((await ofKind("wecom.gettoken")).length, 2);
  });

  await step("a long reply is cut into messages of at most 2048 bytes, nothing lost", async () => {
    const long = "长".repeat(1500);
    const before = (await texts()).length;
    await push({ MsgType: "text", Content: long });
    const out = await waitFor(texts, before, 4);
    const reply = out.slice(0, -1);
    assert.ok(reply.length >= 3, `${reply.length} pieces`);
    assert.ok(reply.every((text) => Buffer.byteLength(text) <= 2048));
    assert.equal(reply.join("").replace(/^收到：\[[^\]]+\] /, ""), long);
  });

  await step("/status is answered without the model, with a line for WeCom", async () => {
    const before = (await texts()).length;
    await push({ MsgType: "text", Content: "/status" });
    const [status] = await waitFor(texts, before, 1);
    assert.match(status, /企业微信：放行 heruser；转发机能转语音/);
  });

  await step("a picture she sends comes down through the relay and reaches the model as a picture (PNG, as it is)", async () => {
    const before = (await texts()).length;
    await push({ MsgType: "image", MediaId: "pic-1", PicUrl: "http://example.com/x.png" });
    await sleep(500);
    await push({ MsgType: "text", Content: "看图" });
    const out = await waitFor(texts, before, 1);
    assert.match(out.join("\n"), /看到 1 张图/);
    assert.ok((await ofKind("wecom.get")).some((e) => e.id === "pic-1"));
  });

  // WECOM_HOLD_SECONDS is 4 in wrangler.test.jsonc, DEBOUNCE_SECONDS 1.
  await step("pictures with no words wait for her words, past the burst: one turn with all of them, nothing after", async () => {
    // The last turn is over: a picture while her turn is still being answered goes with it instead.
    await sleep(2000);
    const before = (await texts()).length;
    const first = await push({ MsgType: "image", MediaId: "pic-2", PicUrl: "http://example.com/2.png" });
    assert.deepEqual([first.status, first.body], [200, ""]);
    await sleep(300);
    await push({ MsgType: "image", MediaId: "pic-3", PicUrl: "http://example.com/3.png" });
    await push({ MsgType: "image", MediaId: "pic-2", MsgId: first.fields.MsgId }, { timestamp: Number(first.fields.CreateTime) });
    await sleep(2500);
    assert.equal((await texts()).length, before, "no answer to the pictures alone");
    assert.ok(!(await ofKind("wecom.get")).some((e) => e.id === "pic-2" || e.id === "pic-3"), "not even downloaded yet");
    await push({ MsgType: "text", Content: "看图，刚才那两张" });
    const out = await waitFor(texts, before, 1);
    assert.match(out[0], /^看到 2 张图/, "both pictures, once each, in her turn");
    await sleep(4500);
    assert.equal((await texts()).length, before + 1, "the hold's timer found nothing left");
  });

  await step("a picture and no words: answered by itself once WECOM_HOLD_SECONDS have passed", async () => {
    const before = (await texts()).length;
    const start = Date.now();
    await push({ MsgType: "image", MediaId: "pic-4", PicUrl: "http://example.com/4.png" });
    await sleep(2500);
    assert.equal((await texts()).length, before, "still waiting for her words");
    const out = await waitFor(texts, before, 1);
    assert.ok(Date.now() - start >= 3500, `answered after ${Date.now() - start} ms`);
    assert.match(out[0], /^收到：\[\d\d-\d\d 周. \d\d:\d\d\]/);
    assert.ok((await ofKind("wecom.get")).some((e) => e.id === "pic-4"), "the picture came down for the model");
  });

  await step("a picture right after her words is not held: it goes with them, in the same turn", async () => {
    const before = (await texts()).length;
    const start = Date.now();
    await push({ MsgType: "text", Content: "看图" });
    await sleep(300);
    await push({ MsgType: "image", MediaId: "pic-5", PicUrl: "http://example.com/5.png" });
    const out = await waitFor(texts, before, 1);
    assert.match(out[0], /^看到 1 张图/);
    assert.ok(Date.now() - start < 3500, `answered after ${Date.now() - start} ms, not after a hold`);
    await sleep(4500);
    assert.equal((await texts()).length, before + 1, "and not answered again by itself");
  });

  await step("stickers are off on WeCom unless turned on: the mark is only taken out, nothing is uploaded", async () => {
    const body = zip([
      { name: "pack.json", data: JSON.stringify({ format: "resident-stickers/1", name: "Test", stickers: [{ id: "wave", file: "wave.gif", emoji: "👋", when: "Say hi.", telegram: "wave.webm" }] }) },
      { name: "wave.gif", data: GIF },
      { name: "wave.webm", data: WEBM }
    ]);
    const imported = await fetch(`${WORKER}/web/stickers/import?name=test.zip`, { method: "POST", headers: { "x-web-key": KEY, "content-type": "application/zip" }, body });
    assert.equal(imported.status, 200, await imported.clone().text());
    const uploads = (await ofKind("wecom.upload")).length;
    const said = (await texts()).length;
    await push({ MsgType: "text", Content: "发表情" });
    assert.deepEqual(await waitFor(texts, said, 2), ["嗨～", "再说一句。"]);
    await sleep(1000);
    assert.equal((await ofKind("wecom.upload")).length, uploads, "nothing uploaded");
  });

  await step("turned on, a sticker goes out after its paragraph, as a still PNG uploaded to WeCom", async () => {
    await set({ WECOM_STICKERS: "on" });
    const converts = (await ofKind("wecom.convert")).length;
    const before = (await wecomSent()).length;
    await push({ MsgType: "text", Content: "发表情" });
    const out = await waitFor(wecomSent, before, 1);
    const last = out.at(-1);
    await sleep(1500);
    const all = (await wecomSent()).slice(before);
    const image = all.find((e) => e.body.msgtype === "image");
    assert.ok(image, JSON.stringify(all.map((e) => e.body.msgtype)) + JSON.stringify(last.body));
    const upload = (await ofKind("wecom.upload")).at(-1);
    assert.deepEqual([upload.type, upload.media.type, upload.media.file, upload.filelength], ["image", "image/png", "sticker.png", true]);
    assert.equal(upload.media.head.slice(1, 4), "PNG", "the GIF made a PNG");
    const colour = await web("/web/config", KEY, { key: "WECOM_STICKER_BACKGROUND", text: "red" });
    assert.equal(colour.status, 400);
    assert.match((await colour.json()).error, /#EDEDED/);
    assert.equal((await ofKind("wecom.convert")).length, converts, "by the resident, not the relay");
    assert.equal(image.body.image.media_id.startsWith("wecom-media-"), true);
    assert.deepEqual(all.map((e) => e.body.msgtype === "text" ? e.body.text.content : e.body.msgtype), ["嗨～", "image", "再说一句。"], "right after its paragraph");
  });

  await step("with a voice set up, her voice message (AMR) is made MP3 by the relay, heard, and answered with a WeCom voice message (AMR)", async () => {
    await set({ VOICE_BASE_URL: `${MOCK}/voice`, VOICE_API_KEY: "test-voice-key", VOICE_PROVIDER: "elevenlabs", VOICE_ID: "voice-123" });
    const before = (await wecomSent()).length;
    await push({ MsgType: "voice", MediaId: "voice-1", Format: "amr" });
    const out = await waitFor(wecomSent, before, 1);
    await sleep(1500);
    const all = (await wecomSent()).slice(before);
    assert.deepEqual(all.map((e) => e.body.msgtype), ["voice"], "the reply is the voice message only: " + JSON.stringify(out.map((e) => e.body)));
    const converts = await ofKind("wecom.convert");
    assert.deepEqual(converts.slice(-2).map((e) => [e.to, e.head.slice(0, 5)]), [["mp3", "#!AMR"], ["amr", "ID3\u0004\u0000"]]);
    const stt = (await ofKind("voice")).find((e) => e.endpoint === "v1/speech-to-text" && e.body?.file?.type === "audio/mpeg");
    assert.ok(stt, "heard as MP3");
    const tts = (await ofKind("voice")).at(-1);
    assert.match(tts.body.text, /企微里说的话/);
    const upload = (await ofKind("wecom.upload")).at(-1);
    assert.deepEqual([upload.type, upload.media.type, upload.media.file, upload.media.head.slice(0, 5)], ["voice", "audio/amr", "voice.amr", "#!AMR"]);
  });

  await step("send_voice sends to WeCom when that is where she last wrote", async () => {
    const before = (await wecomSent()).length;
    await push({ MsgType: "text", Content: "发条语音" });
    const out = await waitFor(wecomSent, before, 1);
    await sleep(1500);
    assert.deepEqual((await wecomSent()).slice(before).map((e) => e.body.msgtype), ["voice"], JSON.stringify(out.map((e) => e.body)));
  });

  await step("a relay installed without --media: voice replies go out as text, the settings page says why, a GIF sticker still goes", async () => {
    await fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ wecomMedia: false }) });
    // Saving a WeCom setting asks the relay again.
    await set({ WECOM_RELAY_URL: `${MOCK}/wecom-relay/` });
    assert.equal((await state()).relay.amr, false);
    const before = (await wecomSent()).length;
    await push({ MsgType: "voice", MediaId: "voice-2", Format: "amr" });
    const out = await waitFor(wecomSent, before, 2);
    assert.deepEqual(out.map((e) => e.body.msgtype), ["text", "text"]);
    assert.match(out[0].body.text.content, /\[voice, could not be heard\]/);
    // A GIF sticker needs no relay to become a still picture.
    const uploads = (await ofKind("wecom.upload")).length;
    const said = (await wecomSent()).length;
    await push({ MsgType: "text", Content: "发表情" });
    await waitFor(wecomSent, said, 1);
    await sleep(1500);
    const sticker = (await ofKind("wecom.upload")).slice(uploads);
    assert.deepEqual(sticker.map((e) => [e.type, e.media.type]), [["image", "image/png"]]);
    await fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ wecomMedia: true }) });
    await set({ VOICE_PROVIDER: "off" });
  });

  await step("a wrong relay key: nothing goes out, and the settings page and /status say why", async () => {
    await set({ WECOM_RELAY_KEY: "x".repeat(40) });
    await push({ MsgType: "text", Content: "钥匙错了" });
    await sleep(3000);
    const now = await state();
    assert.equal(now.relay, null);
    assert.match(now.error?.reason ?? "", /钥匙/);
    assert.ok((await ofKind("wecom.refused")).length > 0);
    await set({ WECOM_RELAY_KEY: RELAY_KEY });
    assert.equal((await state()).error, null, "cleared once the setting changes");
  });

  await step("a cloud task's result, outside any turn, goes to WeCom, where she last wrote", async () => {
    await set({ CLOUD_TASKS: "on", CLOUD_TASK_GITHUB_TOKEN: "good-token" });
    await web("/web/tasks", "test-web-key");
    const before = (await texts()).length;
    await push({ MsgType: "text", Content: "Actions派活" });
    await waitFor(texts, before, 1);
    const fire = (await ofKind("github.dispatch")).at(-1);
    const [, id, code] = fire.body.inputs.job.match(/^task: (t_[0-9a-f]{10})\ncode: ([0-9a-f]{32})\n/) ?? [];
    assert.ok(id && code);
    await sleep(1500);
    const after = (await texts()).length;
    const done = await fetch(`${WORKER}/tasks/${id}/result`, { method: "POST", headers: { "content-type": "application/json", "x-task-code": code }, body: JSON.stringify({ status: "done", summary: "改好了。" }) });
    assert.equal(done.status, 200);
    const out = await waitFor(texts, after, 1);
    assert.match(out.join("\n"), /云端回来了/);
  });

  await step("a turn whose model call fails (Aelios' gateway 503, or broken off): WeCom gets the door's error line", async () => {
    assert.equal((await web("/web/model", KEY, { text: "anthropic/claude-test" })).status, 200);
    await fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ gateway: "json503" }) });
    try {
      const before = (await texts()).length;
      await push({ MsgType: "text", Content: "模型挂了" });
      assert.deepEqual(await waitFor(texts, before, 1), ["我这边出错了，没能回你：Aelios 网关回了 503 overloaded_error。再发一次试试？"]);
      // Broken off after words: the door's own line, as on Telegram (words streamed cannot be taken back).
      await fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ gateway: "midstream" }) });
      await push({ MsgType: "text", Content: "说一半就断" });
      assert.deepEqual(await waitFor(texts, before + 1, 1), ["我这边出错了，没能回你。再发一次试试？"]);
    } finally {
      await fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ gateway: null }) });
      assert.equal((await web("/web/model", KEY, { text: "fake" })).status, 200);
    }
  });

  await step("Telegram still works next to it, and once she writes there, what goes out of turn goes there", async () => {
    const before = (await sent()).length;
    await post("TG 也在");
    const out = await waitForSends(before, 2);
    assert.match(out[0], /TG 也在/);
    await post("Actions派活");
    await waitForSends(before + 2, 1);
    const fire = (await ofKind("github.dispatch")).at(-1);
    const [, id, code] = fire.body.inputs.job.match(/^task: (t_[0-9a-f]{10})\ncode: ([0-9a-f]{32})\n/) ?? [];
    await sleep(1500);
    const tg = (await sent()).length;
    const wecom = (await texts()).length;
    await fetch(`${WORKER}/tasks/${id}/result`, { method: "POST", headers: { "content-type": "application/json", "x-task-code": code }, body: JSON.stringify({ status: "done", summary: "又改好了。" }) });
    assert.match((await waitForSends(tg, 1)).join("\n"), /云端回来了/);
    assert.equal((await texts()).length, wecom, "not to WeCom");
  });
}

/**
 * A hold outlives the resident starting again (wecom-hold-1, then the Worker restarted on the same state with
 * --var WECOM_HOLD_SECONDS:30, then wecom-hold-2). Her picture's time runs out in a resident no push has woken since,
 * and Other's held picture is still there for Other's words.
 */
export async function wecomHold(phase) {
  const touser = (who) => async () => (await wecomSent()).filter((e) => e.body.touser === who && e.body.msgtype === "text").map((e) => e.body.text.content);
  if (phase === "wecom-hold-1") {
    await fetch(`${MOCK}/__reset`);
    await step("set up, two people's pictures with no words are held", async () => {
      await set({
        WECOM_CORP_ID: CORP, WECOM_TOKEN: TOKEN, WECOM_AES_KEY: AES, WECOM_AGENT_ID: AGENT, WECOM_SECRET: "wecom-secret",
        WECOM_RELAY_URL: `${MOCK}/wecom-relay`, WECOM_RELAY_KEY: RELAY_KEY, WECOM_ALLOWED: "heruser, other"
      });
      assert.equal((await push({ MsgType: "image", MediaId: "pic-held-her", MsgId: "8100000000000001" })).status, 200);
      await sleep(10_000);
      assert.equal((await push({ MsgType: "image", MediaId: "pic-held-other", MsgId: "8100000000000002" }, { user: "Other" })).status, 200);
      await sleep(1500);
      assert.equal((await wecomSent()).length, 0, "nothing answered yet");
    });
    return;
  }
  await step("started again: her picture is answered by itself when its time runs out, though no push came since", async () => {
    const out = await waitFor(touser("HerUser"), 0, 1, 40_000);
    assert.match(out[0], /^收到：/);
    assert.ok((await ofKind("wecom.get")).some((e) => e.id === "pic-held-her"));
    assert.equal((await touser("Other")()).length, 0, "Other's is still held");
  });
  await step("started again: Other's held picture goes with Other's words, as one turn", async () => {
    await push({ MsgType: "text", Content: "看图", MsgId: "8100000000000003" }, { user: "Other" });
    const out = await waitFor(touser("Other"), 0, 1);
    assert.match(out[0], /^看到 1 张图/);
    await sleep(2000);
    assert.equal((await touser("Other")()).length, 1);
  });
  await step("a picture sent while her turn is still being answered, past the burst window, is not held: answered right after", async () => {
    const before = (await touser("HerUser")()).length;
    await push({ MsgType: "text", Content: "慢慢说", MsgId: "8100000000000004" });
    // The burst window (1 s) and the moment after it (1 s) are over; the reply takes 4 s more.
    await sleep(3000);
    assert.ok((await touser("HerUser")()).length < before + 3, "still being answered");
    const start = Date.now();
    await push({ MsgType: "image", MediaId: "pic-while-answering", MsgId: "8100000000000005" });
    const out = await waitFor(touser("HerUser"), before, 4, 15_000);
    assert.deepEqual(out.slice(0, 3), ["第一段，慢慢说。", "第二段，还在说。", "第三段，说完了。"]);
    assert.match(out[3], /^收到：/, "the picture, answered after it");
    assert.ok(Date.now() - start < 15_000, "not after WECOM_HOLD_SECONDS (30 s)");
  });
}
