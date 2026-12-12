import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join(realpathSync("node_modules/.cache"), "voice-service-"));
let VoiceService, MediaStore;
try {
  await build({ entryPoints: { voice: "src/resident/voice-service.ts", media: "src/media-store.ts" },
    bundle: true, platform: "node", format: "esm", outdir: dir, outExtension: { ".js": ".mjs" }, logLevel: "error" });
  ({ VoiceService } = await import(pathToFileURL(join(dir, "voice.mjs"))));
  ({ MediaStore } = await import(pathToFileURL(join(dir, "media.mjs"))));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

function fixture(t, translate) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const media = new MediaStore((strings, ...values) => {
    const statement = db.prepare(strings.join("?"));
    const bound = values.map(value => value instanceof ArrayBuffer ? new Uint8Array(value) : value);
    return statement.columns().length ? statement.all(...bound) : (statement.run(...bound), []);
  });
  const messages = new Map();
  const memories = new Map();
  const writes = [];
  let changes = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(new URL(url).pathname, "/v1/precious");
    if (options.method !== "POST") return Response.json({ data: [...memories.values()] });
    const body = JSON.parse(options.body);
    writes.push(body);
    assert.ok(body.client_key);
    if (!memories.has(body.client_key)) memories.set(body.client_key, { id: `precious-${memories.size}`, content: body.content });
    return Response.json({ data: memories.get(body.client_key) });
  });
  const service = new VoiceService({
    cfg: () => ({ AELIOS_URL: "https://synthetic.test", AELIOS_API_KEY: "test-only" }),
    residentId: "default", name: () => "住户", media: () => media,
    message: async id => messages.get(id) ?? null,
    textOf: message => message.text, userVoiceText: message => message.text,
    translate, webChanged: () => { changes += 1; }
  });
  const put = (kind = "spoken") => media.put(kind, "audio/mpeg", new Uint8Array([1, 2, 3]), 1).key;
  const reply = (id, text, parts = []) => messages.set(id, { id, role: "assistant", text, parts });
  return { media, messages, memories, writes, service, put, reply, changes: () => changes };
}

for (const removed of ["message", "binding", "audio", "user audio"]) {
  test(`a translation in flight cannot re-create text after removal of ${removed}`, async t => {
    const started = Promise.withResolvers();
    const translated = Promise.withResolvers();
    const f = fixture(t, () => { started.resolve(); return translated.promise; });
    const id = "message";
    const key = f.put(removed === "user audio" ? "voice" : "spoken");
    if (removed === "user audio") {
      f.messages.set(id, { id, role: "user", text: "原文", metadata: { voice: { key } } });
      f.media.putVoiceText(key, "原文");
    } else {
      f.reply(id, "原文");
      f.media.saySpoken(id, key, undefined, "原文");
    }
    const pending = f.service.webTranslateVoice(id, key);
    await started.promise;
    if (removed === "message") f.messages.delete(id);
    else if (removed === "binding") f.media.removeSpoken(id);
    else f.media.remove(key);
    const previous = f.media.voiceText(key);
    translated.resolve("译文");
    // Her pruned recording still gets its words translated, but nothing is cached for a removed key.
    if (removed === "user audio") assert.deepEqual(await pending, { translation: "译文" });
    else assert.match((await pending).error, /找不到|已经不在/);
    assert.deepEqual(f.media.voiceText(key), previous);
    if (removed !== "message") assert.equal(previous, null);
    assert.equal(f.changes(), 0);
  });
}

test("her recording whose audio was pruned still translates its words, without caching them", async t => {
  let calls = 0;
  const f = fixture(t, async text => { calls += 1; assert.equal(text, "她说的话"); return "译文"; });
  const key = f.put("voice");
  f.messages.set("hers", { id: "hers", role: "user", text: "她说的话", metadata: { voice: { key } } });
  f.media.remove(key);
  for (let i = 0; i < 2; i++) assert.deepEqual(await f.service.webTranslateVoice("hers", key), { translation: "译文" });
  assert.equal(f.media.voiceText(key), null);
  assert.equal(f.media.kindOf(key), null);
  assert.equal(f.changes(), 0);
  assert.equal(calls, 2, "not cached, so asked again");
  const other = f.put("voice");
  assert.match((await f.service.webTranslateVoice("hers", other)).error, /不在这条消息里/, "only her own message's key");
});

test("translation of a current voice is cached and does not call the model twice", async t => {
  let calls = 0;
  const f = fixture(t, async text => { calls += 1; assert.equal(text, "原文"); return "译文"; });
  const key = f.put();
  f.reply("message", "补发文字");
  f.media.saySpoken("message", key, undefined, "原文");
  for (let i = 0; i < 2; i++) assert.deepEqual(await f.service.webTranslateVoice("message", key), { translation: "译文" });
  assert.deepEqual({ ...f.media.voiceText(key) }, { text: "原文", translation: "译文" });
  assert.equal(calls, 1);
  assert.equal(f.changes(), 1);
});

test("precious voice records use the selected audio text and legacy read-outs can use the message", async t => {
  const f = fixture(t, async () => assert.fail("should not translate missing voice text"));
  const tool = { type: "tool-send_voice" };
  const scenarios = [
    { id: "single", text: "补发文字", parts: [tool], words: ["真正说的话"], expected: ["真正说的话"] },
    { id: "multi", text: "另一句补发文字", parts: [tool], words: ["第一段", "第二段"], expected: ["第一段", "第二段"] },
    { id: "readout", text: "要念的内容", words: ["要念的内容"], expected: ["要念的内容"] },
    { id: "old-readout", text: "旧朗读", words: [undefined], expected: ["旧朗读"] },
    { id: "old-tool", text: "不能当作原文", parts: [{ type: "dynamic-tool", toolName: "send_voice" }],
      words: [undefined], expected: ["（没听清）"] }
  ];
  for (const { id, text, parts, words, expected } of scenarios) {
    f.reply(id, text, parts);
    const keys = words.map(word => {
      const key = f.put();
      f.media.appendSpoken(id, key, undefined, word);
      return key;
    });
    for (const [index, key] of keys.entries()) {
      assert.deepEqual(await f.service.webKeepVoice(id, true, key), { kept: true, memory: true });
      const memory = f.memories.get(`aelios-resident/default/voice/${id}#${key}`);
      assert.equal(memory?.content, `住户的语音：「${expected[index]}」（语音收藏，resident 音频 ${key}）`);
    }
    if (id === "old-tool") assert.match((await f.service.webTranslateVoice(id, keys[0])).error, /没有原文/);
  }
});

for (const legacy of [false, true]) {
  test(`clearing the first voice preserves separate, deduplicated keepsakes${legacy ? " with an old bare id" : ""}`, async t => {
    const f = fixture(t);
    const id = "two-voices";
    const a = f.put(), b = f.put();
    f.reply(id, "补发文字", [{ type: "tool-send_voice" }]);
    f.media.saySpoken(id, a, undefined, "第一段");
    f.media.appendSpoken(id, b, undefined, "第二段");
    const firstId = legacy ? id : `${id}#${a}`;
    if (legacy) {
      const oldKey = `aelios-resident/default/voice/${firstId}`;
      f.media.keep({ message: id, role: "assistant", text: "第一段", keys: [a], seconds: 1, at: null });
      f.media.keptInMemory(id, "precious-old");
      f.memories.set(oldKey, { id: "precious-old", content: `住户的语音：「第一段」（语音收藏，resident 音频 ${a}）` });
    }
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(await f.service.webKeepVoice(id, true), { kept: true, memory: true });
      assert.deepEqual(f.media.kept(firstId)?.keys, [a]);
      assert.deepEqual(await f.service.webKeepVoice(id, false), { kept: false });
      assert.equal(f.media.kept(firstId), null);
    }
    f.media.remove(a);
    assert.deepEqual(f.media.spokenAllFor(id).map(voice => voice.key), [b]);
    assert.deepEqual(await f.service.webKeepVoice(id, true, b), { kept: true, memory: true });
    assert.deepEqual(await f.service.webKeepVoice(id, true, b), { kept: true, memory: true });
    assert.deepEqual(await f.service.webKeepVoice(id, false, b), { kept: false });
    assert.deepEqual(await f.service.webKeepVoice(id, true, b), { kept: true, memory: true });
    assert.equal(f.memories.size, 2);
    assert.equal(f.writes.length, legacy ? 1 : 2);
    assert.match(f.memories.get(`aelios-resident/default/voice/${firstId}`).content, new RegExp(`第一段.*${a}`));
    assert.match(f.memories.get(`aelios-resident/default/voice/${id}#${b}`).content, new RegExp(`第二段.*${b}`));
  });
}
