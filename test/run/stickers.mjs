import assert from "node:assert/strict";
import { GIF, PNG, WEBM, WEBP, zip } from "../zip.mjs";
import { WORKER, MOCK, sleep, log, plain, sent, post, web, waitForSends, step } from "./helpers.mjs";

export async function stickers() {
  await fetch(`${MOCK}/__reset`);
  const KEY = "test-web-key";
  const packs = async () => (await (await web("/web/stickers", KEY)).json()).packs;
  const pack = async (id) => (await packs()).find((p) => p.id === id);
  const tgLog = async (kind) => (await log()).filter((e) => e.kind === `tg.${kind}`);
  // Until Telegram has had one more `kind` call than `count`.
  const oneMore = async (kind, count) => {
    const start = Date.now();
    while ((await tgLog(kind)).length === count) {
      if (Date.now() - start > 20000) throw new Error(`no ${kind}`);
      await sleep(200);
    }
  };
  const ask = async (text) => {
    const r = await web("/web/say", KEY, { text });
    assert.equal(r.status, 200);
    const lines = (await (await web("/web/messages", KEY)).json()).data;
    return lines.filter((line) => line.role === "assistant").at(-1);
  };
  const manifest = {
    format: "resident-stickers/1",
    name: "Test",
    stickers: [
      { id: "wave", file: "wave.gif", emoji: "👋", when: "Say hi.", telegram: "wave.webm" },
      { id: "love", file: "love.png", emoji: "❤️", when: "Love." }
    ]
  };

  await step("a pack is imported from a zip on the settings page", async () => {
    await post("你好");
    await waitForSends(0, 2);
    const body = zip([
      { name: "pack.json", data: JSON.stringify(manifest), deflate: true },
      { name: "wave.gif", data: GIF },
      { name: "wave.webm", data: WEBM },
      { name: "love.png", data: PNG, deflate: true }
    ]);
    const response = await fetch(`${WORKER}/web/stickers/import?name=test.zip`, { method: "POST", headers: { "x-web-key": KEY, "content-type": "application/zip" }, body });
    assert.equal(response.status, 200, await response.clone().text());
    const imported = await response.json();
    assert.equal(imported.left, 0, "every sticker is told to the model");
    const test = imported.packs.find((p) => p.id === "test");
    assert.deepEqual(test.stickers.map((s) => [s.name, s.emoji, s.when]), [["wave", "👋", "Say hi."], ["love", "❤️", "Love."]]);
    assert.ok(test.enabled && test.tokens > 0);
    const shut = await fetch(`${WORKER}/web/stickers/import?name=x.zip`, { method: "POST", headers: { "content-type": "application/zip" }, body });
    assert.equal(shut.status, 401, "not without the web key");
    const bad = await fetch(`${WORKER}/web/stickers/import?name=x.zip`, { method: "POST", headers: { "x-web-key": KEY, "content-type": "application/zip" }, body: "not a zip" });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /不是有效的 ZIP/);
  });

  await step("a sticker's picture is served by its key alone", async () => {
    const wave = (await pack("test")).stickers[0];
    const picture = await fetch(`${WORKER}/stickers/${wave.key}`);
    assert.equal(picture.status, 200);
    assert.equal(picture.headers.get("content-type"), "image/gif");
    assert.deepEqual(Buffer.from(await picture.arrayBuffer()), GIF);
    assert.equal((await fetch(`${WORKER}/stickers/${"0".repeat(24)}`)).status, 404);
    assert.equal((await fetch(`${WORKER}/stickers/not-a-key`)).status, 404);
  });

  await step("a Telegram sticker pack is imported by its link, its pictures fetched from Telegram once", async () => {
    const response = await web("/web/stickers/import", KEY, { url: "https://t.me/addstickers/TestPack" });
    assert.equal(response.status, 200, await response.clone().text());
    const tg = (await response.json()).packs.find((p) => p.id === "testpack");
    assert.equal(tg.name, "Test Pack");
    assert.deepEqual(tg.stickers.map((s) => [s.name, s.emoji, s.video]), [["1", "😀", false], ["2", "🥰", true], ["3", "😴", false]]);
    const video = await fetch(`${WORKER}/stickers/${tg.stickers[1].key}`);
    assert.equal(video.headers.get("content-type"), "video/webm");
    const thumb = await fetch(`${WORKER}/stickers/${tg.stickers[2].key}`);
    assert.equal(thumb.headers.get("content-type"), "image/webp");
    const fetched = (await tgLog("getFile")).length;
    await fetch(`${WORKER}/stickers/${tg.stickers[1].key}`);
    assert.equal((await tgLog("getFile")).length, fetched, "kept after the first time");
    assert.deepEqual((await tgLog("getFile")).map((e) => e.body.file_id).sort(), ["tg-anim-thumb", "tg-video"]);
    for (const [url, error] of [
      ["https://t.me/addstickers/Nope", /未找到/],
      ["https://t.me/addemoji/Abc", /表情符号包/],
      ["hello", /链接无效/],
      ["http://example.com/a.zip", /https/],
      ["https://127.0.0.1:9999/a.zip", /无法访问/]
    ]) {
      const refused = await web("/web/stickers/import", KEY, { url });
      assert.equal(refused.status, 400, url);
      assert.match((await refused.json()).error, error);
    }
  });

  await step("on Telegram the sticker its reply marks goes right after that paragraph, uploaded the first time and sent by its id after", async () => {
    const before = (await sent()).length;
    await post("发表情");
    const out = await waitForSends(before, 2);
    assert.deepEqual(out, ["嗨～", "再说一句。"], "the mark is taken out of the words");
    await sleep(500);
    const all = await log();
    const sticker = all.findLastIndex((e) => e.kind === "tg.sendSticker");
    const said = (text) => all.findLastIndex((e) => e.kind === "tg.sendMessage" && plain(e.body.text ?? "") === text);
    assert.ok(said("嗨～") < sticker && sticker < said("再说一句。"), "the sticker comes after its paragraph");
    const first = all[sticker].body;
    assert.equal(first.multipart, true);
    assert.equal(first.sticker.file, "sticker.webm");
    assert.equal(first.sticker.type, "video/webm");
    assert.equal(first.emoji, "👋");
    await post("发表情");
    await waitForSends(before + 2, 2);
    await sleep(500);
    const again = (await tgLog("sendSticker")).at(-1).body;
    assert.equal(again.multipart, undefined);
    assert.match(again.sticker, /^up-sendSticker-/);
  });

  await step("a sticker can be the whole reply, with no 'said nothing' line", async () => {
    const before = (await sent()).length;
    const stickers = (await tgLog("sendSticker")).length;
    await post("只发表情");
    await oneMore("sendSticker", stickers);
    await sleep(1500);
    assert.deepEqual((await sent()).slice(before), []);
  });

  await step("a mark of a sticker it does not have is only taken out; a reply that was nothing else says it said nothing", async () => {
    const before = (await sent()).length;
    const stickers = (await tgLog("sendSticker")).length;
    await post("发没有的表情");
    assert.deepEqual(await waitForSends(before, 1), ["（回复为空，请重新发送）"]);
    assert.equal((await tgLog("sendSticker")).length, stickers);
  });

  await step("the resident draws a sticker, keeps it in its own pack and sends it (as a GIF on Telegram)", async () => {
    const before = (await sent()).length;
    await post("画一张");
    await waitForSends(before, 1);
    await sleep(800);
    const animations = await tgLog("sendAnimation");
    const animation = animations.at(-1)?.body;
    assert.equal(animations.length, 1, "sent once, as an animation: its mark in the words after it does not send another");
    assert.equal(animation.animation.file, "sticker.gif");
    assert.equal(animation.animation.head, "GIF89a");
    const mine = await pack("mine");
    assert.equal(mine.source, "own");
    assert.deepEqual(mine.stickers.map((s) => [s.name, s.emoji, s.when]), [["heart", "❤️", "When she says she loves me."]]);
    const picture = await fetch(`${WORKER}/stickers/${mine.stickers[0].key}`);
    assert.equal(Buffer.from(await picture.arrayBuffer()).subarray(0, 6).toString(), "GIF89a");
  });

  await step("words, a sticker drawn, then the same words again or 'No response requested.': only the first words go out and stay", async () => {
    for (const asked of ["说完再画", "说完再画，没话说"]) {
      const before = (await sent()).length;
      const drawn = (await tgLog("sendAnimation")).length;
      await post(asked);
      const out = await waitForSends(before, 1);
      assert.equal(out[0], "抱抱你，今天辛苦啦。");
      await oneMore("sendAnimation", drawn);
      await sleep(1500);
      assert.deepEqual((await sent()).slice(before), ["抱抱你，今天辛苦啦。"], asked);
      const kept = (await (await web("/web/messages", KEY)).json()).data.filter((line) => line.role === "assistant").at(-1);
      assert.equal(kept.text, "抱抱你，今天辛苦啦。", "kept once, without the line that said nothing");
    }
  });

  await step("a mark that went out counts as the reply's one sticker: one drawn after it in the same reply is not sent", async () => {
    const before = (await sent()).length;
    const [stickers, drawn] = [(await tgLog("sendSticker")).length, (await tgLog("sendAnimation")).length];
    await post("标记完再画");
    const out = await waitForSends(before, 2);
    assert.equal(out[0], "先发这张");
    assert.match(out[1], /one sticker per reply/);
    await sleep(800);
    assert.deepEqual([(await tgLog("sendSticker")).length, (await tgLog("sendAnimation")).length], [stickers + 1, drawn]);
  });

  await step("one sticker per reply: a second mark is only taken out", async () => {
    const before = (await sent()).length;
    const stickers = (await tgLog("sendSticker")).length;
    await post("发两张");
    assert.deepEqual(await waitForSends(before, 2), ["两张都给你。", "还有这张"]);
    await sleep(800);
    assert.equal((await tgLog("sendSticker")).length, stickers + 1);
  });

  await step("the web page shows the stickers a reply sent, and a web turn sends nothing to Telegram", async () => {
    const lines = (await (await web("/web/messages", KEY)).json()).data.filter((line) => line.role === "assistant" && line.stickers);
    const mine = await pack("mine");
    assert.deepEqual(lines.findLast((line) => line.text === "抱抱你，今天辛苦啦。").stickers, [{ url: `/stickers/${mine.stickers[0].key}`, video: false }], "the one it drew");
    assert.deepEqual(lines.findLast((line) => line.text.startsWith("先发这张")).stickers, [{ url: `/stickers/${(await pack("test")).stickers[0].key}`, video: false }], "the one marked first, as on Telegram");
    assert.deepEqual([lines.at(-1).text, lines.at(-1).stickers], ["两张都给你。\n\n还有这张", [{ url: `/stickers/${(await pack("test")).stickers[0].key}`, video: false }]], "one per reply, the first one marked");
    const tgBefore = (await log()).filter((e) => e.kind.startsWith("tg.send")).length;
    const line = await ask("发表情");
    assert.equal(line.via, "web");
    assert.equal(line.text, "嗨～\n\n再说一句。", "without the mark");
    assert.deepEqual(line.stickers, [{ url: `/stickers/${(await pack("test")).stickers[0].key}`, video: false }]);
    await sleep(500);
    assert.equal((await log()).filter((e) => e.kind.startsWith("tg.send")).length, tgBefore);
  });

  await step("the system prompt lists every sticker of the packs that are on; a pack or the whole thing can be turned off", async () => {
    const tools = async () => (await ask("表情工具有哪些")).text;
    const look = async (since) => (await web(`/web/messages${since ? `?since=${encodeURIComponent(since)}` : ""}`, KEY)).json();
    // The list is held while the cache is warm: the one it drew joins it in the next window, so the prompt stays the same.
    assert.equal(await tools(), "make_sticker；清单：test/wave|test/love|testpack/1|testpack/2|testpack/3", "no send_sticker tool");
    await web("/web/stickers/pack", KEY, { id: "testpack", on: false });
    // A change on the settings page shows from the next message, as any setting does, and the drawn one comes with it.
    assert.equal(await tools(), "make_sticker；清单：mine/heart|test/wave|test/love");
    const shown = await look();
    const marked = shown.data.findLast((line) => line.text.startsWith("嗨～") && line.stickers?.length);
    assert.ok(marked);
    // A mark of a sticker whose pack is off, or with stickers off, goes nowhere: not on Telegram, not on the page.
    await web("/web/stickers/pack", KEY, { id: "test", on: false });
    const hidden = await look(shown.rev);
    assert.equal(hidden.data.find((line) => line.id === marked.id).stickers, undefined, "a pack change refreshes the visible history without a new message");
    const before = (await sent()).length;
    const stickers = (await tgLog("sendSticker")).length;
    await post("发表情");
    assert.deepEqual(await waitForSends(before, 2), ["嗨～", "再说一句。"]);
    await sleep(800);
    assert.equal((await tgLog("sendSticker")).length, stickers);
    assert.deepEqual([(await ask("发表情")).stickers], [undefined], "its pack is off");
    await web("/web/stickers/pack", KEY, { id: "test", on: true });
    const enabled = await look();
    assert.ok(enabled.data.find((line) => line.id === marked.id).stickers?.length);
    const off = await web("/web/config", KEY, { key: "STICKERS", text: "off" });
    assert.equal(off.status, 200);
    assert.equal((await look(enabled.rev)).data.find((line) => line.id === marked.id).stickers, undefined, "the global switch also updates an already open chat");
    assert.equal(await tools(), "没有");
    assert.deepEqual([(await ask("发表情")).stickers], [undefined], "stickers are off");
    assert.match(await (await fetch(`${WORKER}/web/stickers`, { headers: { "x-web-key": KEY } })).text(), /"on":false/);
    await web("/web/config", KEY, { key: "STICKERS", text: "" });
    await web("/web/stickers/pack", KEY, { id: "testpack", on: true });
  });

  await step("what a sticker is for is changed on the settings page; stickers and packs are deleted there", async () => {
    const wave = (await pack("test")).stickers[0];
    const edited = await (await web("/web/stickers/edit", KEY, { key: wave.key, when: "挥手打招呼" })).json();
    assert.equal(edited.packs.find((p) => p.id === "test").stickers[0].when, "挥手打招呼");
    const badEmoji = await web("/web/stickers/edit", KEY, { key: wave.key, when: "x", emoji: "abc" });
    assert.equal(badEmoji.status, 400);
    await web("/web/stickers/delete", KEY, { key: wave.key });
    assert.deepEqual((await pack("test")).stickers.map((s) => s.name), ["love"]);
    assert.equal((await fetch(`${WORKER}/stickers/${wave.key}`)).status, 404);
    await web("/web/stickers/remove", KEY, { id: "testpack" });
    assert.equal(await pack("testpack"), undefined);
  });

  await step("/status says how the stickers are", async () => {
    const before = (await sent()).length;
    await post("/status");
    const out = (await waitForSends(before, 1)).join("\n");
    assert.match(out, /表情包：开，2 个包 2 张/);
  });

  await step("a WebP Telegram will not take as a sticker goes as a photo, and the same way after", async () => {
    const body = zip([{ name: "smile.webp", data: WEBP }]);
    const response = await fetch(`${WORKER}/web/stickers/import?name=still.zip`, { method: "POST", headers: { "x-web-key": KEY, "content-type": "application/zip" }, body });
    assert.equal(response.status, 200, await response.clone().text());
    const photos = (await tgLog("sendPhoto")).length;
    await post("发静图");
    await oneMore("sendPhoto", photos);
    assert.equal((await tgLog("sendSticker")).at(-1).body.sticker?.type, "image/webp", "tried as a sticker first");
    const photo = await tgLog("sendPhoto");
    assert.equal(photo.length, photos + 1);
    assert.equal(photo.at(-1).body.photo.type, "image/webp");
    const stickers = (await tgLog("sendSticker")).length;
    await post("发静图");
    await oneMore("sendPhoto", photos + 1);
    await sleep(500);
    assert.equal((await tgLog("sendSticker")).length, stickers, "not tried as a sticker again");
    assert.match((await tgLog("sendPhoto")).at(-1).body.photo, /^up-sendPhoto-/);
  });
}
