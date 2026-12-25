import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { PNG, zip } from "../zip.mjs";
import { WORKER, MOCK, sleep, log, sent, web, step } from "./helpers.mjs";

export async function webSuite() {
  await fetch(`${MOCK}/__reset`);
  const KEY = "test-web-key";
  const json = async (path, body) => {
    const response = await web(path, KEY, body);
    return { status: response.status, data: await response.json() };
  };
  const set = async (settings) => {
    for (const [key, text] of Object.entries(settings)) {
      const response = await web("/web/config", KEY, { key, text });
      assert.equal(response.status, 200, `${key}: ${await response.clone().text()}`);
    }
  };
  const lines = async () => (await json("/web/messages")).data.data;
  const say = async (body) => {
    const { status, data } = await json("/web/say", body);
    assert.equal(status, 200, JSON.stringify(data));
    return data;
  };
  // A 16 kHz mono WAV of silence, as the page records one.
  const wav = (seconds) => {
    const n = 16000 * seconds;
    const b = Buffer.alloc(44 + n * 2);
    b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12);
    b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24);
    b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
    return b.toString("base64");
  };
  const png = Buffer.from(PNG).toString("base64");

  await step("words from the web are answered there and not sent to Telegram; pictures go with them and are shown from /web/picture", async () => {
    assert.deepEqual(await say({ text: "你好" }), { status: "completed" });
    assert.deepEqual(await say({ text: "看图", pictures: [{ data: png }, { data: png }] }), { status: "completed" });
    const all = await lines();
    const mine = all.findLast((line) => line.role === "user");
    assert.deepEqual([mine.text, mine.pictures, mine.via], ["看图", 2, "web"]);
    assert.equal(all.at(-1).text, "看到 2 张图。", "the model saw both");
    const picture = await web(`/web/picture?id=${encodeURIComponent(mine.id)}&n=1`, KEY);
    assert.equal(picture.status, 200);
    assert.match(picture.headers.get("content-type"), /^image\//);
    assert.equal((await sent()).length, 0, "nothing went to Telegram");
  });

  await step("a picture that is not one, or an empty message, is refused and nothing is saved", async () => {
    const before = (await lines()).length;
    const bad = await json("/web/say", { text: "x", pictures: [{ data: Buffer.from("<svg></svg>").toString("base64") }] });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /图片格式不受支持/);
    assert.equal((await json("/web/say", { text: "x", pictures: [{ data: "%%%" }] })).status, 400);
    assert.deepEqual(await say({ text: "   " }), { status: "empty" });
    assert.equal((await lines()).length, before);
  });

  await step("quoting a line: the model is told what she replies to, and the page shows the quote", async () => {
    const reply = (await lines()).findLast((line) => line.role === "assistant");
    await say({ text: "回你这句", quote: reply.id });
    const all = await lines();
    const mine = all.findLast((line) => line.role === "user");
    assert.deepEqual([mine.text, mine.quote], ["回你这句", { who: "assistant", text: "看到 2 张图。" }]);
    assert.match(all.at(-1).text, /\[replying to your message: "看到 2 张图。"\]\n回你这句/);
    await say({ text: "引用一条没有的", quote: "no-such-message" });
    assert.equal((await lines()).findLast((line) => line.role === "user").quote, undefined, "a quote it cannot find is left out");
  });

  await step("a file sent from the web shows as `attached` chips, not as text; a refused sticker keeps no file", async () => {
    const contents = Buffer.from("hello notes");
    const pdf = Buffer.from("%PDF-1.7 synthetic fixture");
    const data = contents.toString("base64");
    await say({ text: "看看这个", files: [{ name: "notes.txt", data }, { name: "original.pdf", data: pdf.toString("base64") }] });
    const mine = (await lines()).findLast((line) => line.role === "user");
    assert.equal(mine.text, "看看这个", "the file is not in the words");
    assert.deepEqual(mine.attached.map(({ name, size }) => ({ name, size })), [
      { name: "notes.txt", size: contents.length }, { name: "original.pdf", size: pdf.length }
    ]);
    for (const [index, file] of mine.attached.entries()) {
      assert.match(file.key, /^[a-f0-9]{32}$/);
      const path = `/web/file?key=${file.key}`;
      assert.equal((await web(path, "wrong-key")).status, 401);
      const downloaded = await web(path, KEY);
      assert.equal(downloaded.status, 200);
      assert.equal(downloaded.headers.get("content-disposition"), "attachment");
      assert.equal(downloaded.headers.get("cache-control"), "no-store");
      assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), index ? pdf : contents);
    }
    assert.ok(!JSON.stringify(mine).includes("[attached file"), "no mark on the page");
    const before = (await lines()).length;
    const refused = await json("/web/say", { text: "x", files: [{ name: "b.txt", data }], sticker: "no/such" });
    assert.equal(refused.status, 400);
    assert.equal((await lines()).length, before, "nothing saved");
  });

  await step("a voice message recorded on the web is kept to play back and, with no one to hear it, marked unheard", async () => {
    await say({ voice: { data: wav(2) } });
    const all = await lines();
    const mine = all.findLast((line) => line.role === "user");
    assert.equal(mine.voice.seconds, 2);
    assert.equal(mine.voice.missed, true);
    assert.match(mine.voice.key, /^[0-9a-f]{32}$/);
    assert.match(all.at(-1).text, /\[voice 0:02, could not be heard\]/, "the model is told");
    const audio = await web(`/web/media?key=${mine.voice.key}`, KEY);
    assert.equal(audio.status, 200);
    assert.equal(audio.headers.get("content-type"), "audio/wav");
    assert.equal(audio.headers.get("content-security-policy"), "sandbox");
    assert.equal((await audio.arrayBuffer()).byteLength, 44 + 16000 * 2 * 2);
    assert.equal((await web(`/web/media?key=${mine.voice.key}`, "wrong")).status, 401);
    assert.equal((await web("/web/media?key=../../x", KEY)).status, 404);
    const garbled = await json("/web/say", { voice: { data: Buffer.from("not audio at all").toString("base64") } });
    assert.equal(garbled.status, 400);
  });

  await step("with a voice set up, her web voice message is heard, the reply comes with its voice, and any reply can be read out", async () => {
    await set({ VOICE_BASE_URL: `${MOCK}/voice`, VOICE_API_KEY: "test-voice-key", VOICE_PROVIDER: "elevenlabs", VOICE_ID: "voice-123" });
    await say({ voice: { data: wav(1) } });
    let all = await lines();
    const mine = all.findLast((line) => line.role === "user");
    assert.deepEqual([mine.text, mine.voice.seconds, Boolean(mine.voice.missed)], ["网页上说的话", 1, false]);
    // For a short reply the voice can finish a moment after the text.
    const start = Date.now();
    while (!(all.at(-1).voice && all.at(-1).voice.key) && Date.now() - start < 15000) {
      await sleep(300);
      all = await lines();
    }
    const spoken = all.at(-1).voice;
    assert.ok(spoken && /^[0-9a-f]{32}$/.test(spoken.key), "the reply to a voice message has its voice");
    assert.equal((await web(`/web/media?key=${spoken.key}`, KEY)).headers.get("content-type"), "audio/mpeg");
    const earlier = all.find((line) => line.role === "assistant" && !line.voice);
    const read = await json("/web/speak", { id: earlier.id });
    assert.equal(read.status, 200, JSON.stringify(read.data));
    assert.match(read.data.key, /^[0-9a-f]{32}$/);
    const again = await json("/web/speak", { id: earlier.id });
    assert.equal(again.data.key, read.data.key, "read once, kept");
    assert.equal((await lines()).find((line) => line.id === earlier.id).voice.key, read.data.key, "and shown with the message");
    assert.equal((await json("/web/speak", { id: mine.id })).status, 400, "only its own lines");
    assert.equal((await sent()).length, 0, "nothing went to Telegram");
    // send_voice in a turn on the web, with no Telegram or WeCom chat: made all the same, and shown with its reply.
    await set({ VOICE_REPLY: "tool" });
    await say({ text: "发条语音" });
    all = await lines();
    const sentVoice = all.findLast((line) => line.role === "assistant");
    assert.ok(sentVoice.activity.some((item) => item.name === "send_voice" && /Sent as a voice message/.test(item.output)), JSON.stringify(sentVoice.activity));
    assert.match(sentVoice.voice?.key ?? "", /^[0-9a-f]{32}$/, "the voice it sent is on the web page");
    assert.equal((await web(`/web/media?key=${sentVoice.voice.key}`, KEY)).headers.get("content-type"), "audio/mpeg");
    // On a call the reply is said back even though replies here go out as text, and the page shows her words only.
    await say({ voice: { data: wav(1) }, call: true });
    all = await lines();
    const onCall = all.findLast((line) => line.role === "user");
    assert.deepEqual([onCall.text, onCall.voice.seconds], ["网页上说的话", 1], "the call's mark is taken off");
    let callReply = all.at(-1);
    for (const until = Date.now() + 15000; !callReply.voice?.key && Date.now() < until; callReply = (await lines()).at(-1)) await sleep(300);
    assert.match(callReply.voice?.key ?? "", /^[0-9a-f]{32}$/, "the reply on a call has its voice");
    await set({ VOICE_PROVIDER: "", VOICE_ID: "", VOICE_API_KEY: "", VOICE_BASE_URL: "", VOICE_REPLY: "" });
    assert.equal((await json("/web/speak", { id: earlier.id })).data.key, read.data.key, "a voice already made still plays");
    const unspoken = (await lines()).find((line) => line.role === "assistant" && !line.voice);
    assert.match((await json("/web/speak", { id: unspoken.id })).data.error ?? "", /尚未设置语音/);
  });

  await step("语音收藏: her voice and a call's reply are kept (no R2 bound here), listed, downloadable, and let go again; the words go to Aelios", async () => {
    const all = await lines();
    const hers = all.findLast((line) => line.role === "user" && line.voice?.key);
    const its = all.findLast((line) => line.role === "assistant" && line.voice?.key);
    const precious = async () => (await log()).filter((e) => e.kind === "aelios.precious");
    const before = (await precious()).length;
    const looked = async () => (await log()).filter((e) => e.kind === "aelios.precious.list").length;
    // Saved in Aelios but its answer lost: kept, and the next keep finds it there instead of saving it again.
    await fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ preciousLost: 1 }), headers: { "content-type": "application/json" } });
    assert.deepEqual((await json("/web/voice/keep", { id: hers.id })).data, { kept: true, memory: false });
    assert.equal(await looked(), 0);
    // Saved, its answer lost, and not in the list when looked for (written late, or older than the latest 200), by an
    // Aelios that did not know client_key then: written again with its key, Aelios gives that one back, not a copy.
    await fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ preciousHidden: 1, preciousKeyless: 1 }), headers: { "content-type": "application/json" } });
    assert.deepEqual((await json("/web/voice/keep", { id: its.id })).data, { kept: true, memory: false });
    for (const line of [hers, its]) assert.deepEqual((await json("/web/voice/keep", { id: line.id })).data, { kept: true, memory: true });
    assert.equal(await looked(), 2, "looked once each, for the ones whose answer was lost");
    const sameAgain = (await log()).filter((e) => e.kind === "aelios.precious.same");
    assert.equal(sameAgain.length, 1, "the late one was asked again with its key, and given back");
    const [mine, reply] = (await precious()).slice(before);
    assert.equal(sameAgain[0].body.client_key, reply.body.client_key);
    assert.match(mine.body.client_key, new RegExp(`^aelios-resident/default/voice/${hers.id}$`));
    assert.match(mine.body.content, new RegExp(`^我的语音：「${hers.text}」（语音收藏，resident 音频 ${hers.voice.key}）$`));
    assert.ok(reply.body.content.includes(its.voice.key) && its.voice.text && reply.body.content.includes(its.voice.text), reply.body.content);
    assert.deepEqual((await json("/web/voice/keep", { id: hers.id })).data, { kept: true, memory: true }, "kept twice, it goes into Aelios once");
    assert.equal((await precious()).length, before + 2);

    const shown = await lines();
    assert.equal(shown.find((line) => line.id === hers.id).kept, true);
    assert.equal(shown.find((line) => line.id === its.id).kept, true);
    const listed = (await json("/web/voice/kept")).data.voices;
    assert.deepEqual(listed.map((voice) => voice.id).sort(), [hers.id, `${its.id}#${its.voice.key}`].sort());
    assert.deepEqual(listed.find((voice) => voice.id === hers.id).voice, { key: hers.voice.key, seconds: hers.voice.seconds });
    const download = await web(`/web/media?key=${hers.voice.key}&download=1`, KEY);
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-disposition"), new RegExp(`attachment; filename="voice-${hers.voice.key}\\.wav"`));

    assert.match((await json("/web/voice/keep", { id: all.find((line) => line.role === "user" && !line.voice).id })).data.error, /没有可收藏的语音/);
    assert.equal((await json("/web/voice/keep", { id: "no-such-message" })).status, 400);

    assert.deepEqual((await json("/web/voice/keep", { id: its.id, on: false })).data, { kept: false });
    assert.equal((await lines()).find((line) => line.id === its.id).kept, undefined);
    assert.deepEqual((await json("/web/voice/kept")).data.voices.map((voice) => voice.id), [hers.id]);
    assert.equal((await web(`/web/media?key=${its.voice.key}`, KEY)).status, 200, "let go, it plays until it is pruned like any other");

    // Kept again after being let go, its words are already in Aelios: not written a second time.
    assert.deepEqual((await json("/web/voice/keep", { id: its.id })).data, { kept: true, memory: true });
    assert.equal((await precious()).length, before + 2, "kept again, it does not go into Aelios again");
    assert.deepEqual((await json("/web/voice/kept")).data.voices.map((voice) => voice.id).sort(), [hers.id, `${its.id}#${its.voice.key}`].sort());
    assert.deepEqual((await json("/web/voice/keep", { id: its.id, on: false })).data, { kept: false });
  });

  await step("calls transcribe live or fall back, filter playback echo and respect the separate thinking effort", async () => {
    const callId = crypto.randomUUID();
    const timing = (overlapped = false) => {
      const now = Date.now();
      return { callId, turnId: crypto.randomUUID(), lastSpeechAt: now - 980, vadEndAt: now - 80, sttDoneAt: now - 30, overlapped };
    };
    await set({ VOICE_BASE_URL: `${MOCK}/voice`, VOICE_API_KEY: "test-voice-key", VOICE_PROVIDER: "elevenlabs", VOICE_ID: "voice-123", VOICE_REPLY: "tool" });
    try {
      const call = async (transcript, callTiming) => say({ voice: { data: wav(1), transcript, sttMode: transcript ? "realtime" : "batch" }, call: true, callTiming });
      const speechCalls = async () => (await log()).filter((item) => item.kind === "voice" && item.endpoint === "v1/speech-to-text").length;
      assert.equal((await web("/web/voice/realtime-token", "wrong", {})).status, 401);
      assert.equal((await web("/web/call/turn", "wrong", { data: wav(1) })).status, 401);
      assert.deepEqual(await json("/web/call/turn", { data: wav(1) }), { status: 200, data: { fallback: true } });
      const token = await web("/web/voice/realtime-token", KEY, {});
      assert.equal(token.headers.get("cache-control"), "no-store");
      assert.deepEqual(await token.json(), { token: "stub-realtime-token", wsUrl: `${MOCK.replace(/^http/, "ws")}/voice/v1/speech-to-text/realtime` });
      assert.deepEqual((await json("/web/config")).data.voice, { hears: "scribe", gap: null, keyFrom: null, callBargeIn: false, realtimeStt: true, smartTurn: false });
      const first = timing();
      const sttBefore = await speechCalls();
      await call("实时识别保留的句子", first);
      assert.equal(await speechCalls(), sttBefore, "browser transcript skips the batch endpoint");
      const user = (await lines()).findLast((line) => line.role === "user");
      assert.deepEqual([user.text, user.callTurnId], ["实时识别保留的句子", first.turnId]);
      const play = async (turn) => {
        let answer;
        for (const until = Date.now() + 15_000; Date.now() < until;) {
          answer = (await lines()).findLast((line) => line.role === "assistant" && line.callTurnId === turn.turnId && line.voice?.key);
          if (answer) break;
          await sleep(50);
        }
        assert.ok(answer?.text && answer.voice?.key, "call reply has its turn ID and a playable key");
        for (const key of answer.voice.parts ?? [answer.voice.key]) {
          const played = await json("/web/call/timing", { callId, turnId: turn.turnId, key, playStartAt: Date.now() });
          assert.deepEqual(played, { status: 200, data: { ok: true } });
        }
        return answer;
      };
      const answer = await play(first);
      assert.deepEqual(await call(answer.text, timing(true)), { status: "completed" }, "half duplex never filters a transcript");
      await set({ CALL_BARGE_IN: "on" });
      assert.deepEqual(await call(answer.text, timing()), { status: "completed" }, "no playback overlap, no echo filter");
      const beforeEcho = (await lines()).length;
      assert.deepEqual(await call("实时识别保留的句子", timing(true)), { status: "echo_dropped" });
      assert.equal((await lines()).length, beforeEcho, "echo adds no user or assistant line");
      const farewell = timing();
      await call("晚安，早点睡", farewell);
      assert.match((await play(farewell)).text, /晚安，早点睡/);
      assert.deepEqual(await call("晚安", timing(true)), { status: "completed" }, "a short goodnight stays in chat");
      assert.equal((await lines()).findLast((line) => line.role === "user").text, "晚安");
      await call(null, timing());
      assert.equal(await speechCalls(), sttBefore + 1);
      assert.equal((await lines()).findLast((line) => line.role === "user").text, "网页上说的话");

      await set({ THINKING_EFFORT: "xhigh" });
      assert.equal((await json("/web/model", { text: "anthropic/claude-opus-5-5" })).status, 200);
      const effort = async () => (await log()).findLast((item) => item.kind === "aelios.messages").body.output_config?.effort;
      await call("请读一下今天的天气", timing());
      assert.equal(await effort(), "xhigh", "the call defaults to the global effort");
      await set({ CALL_THINKING_EFFORT: "low" });
      await call("今天去公园走走", timing());
      assert.equal(await effort(), "low");
      await say({ text: "网页打字问候" });
      assert.equal(await effort(), "xhigh", "ordinary chat keeps the global effort");

      const chatEffort = async () => (await log()).findLast((item) => item.kind === "aelios.chat").body.reasoning_effort;
      for (const [model, callLevel, chatLevel] of [["openai/gpt-5", "minimal", "high"],
        ["google-ai-studio/gemini-4-hydrogen", "low", "xhigh"]]) {
        assert.equal((await json("/web/model", { text: model })).status, 200);
        await set({ CALL_THINKING_EFFORT: "same" });
        await call("通话跟随全局设置", timing());
        assert.equal(await chatEffort(), chatLevel, model);
        await set({ CALL_THINKING_EFFORT: "minimal" });
        await call("通话使用自己的设置", timing());
        assert.equal(await chatEffort(), callLevel, model);
        await say({ text: "网页聊天使用全局设置" });
        assert.equal(await chatEffort(), chatLevel, model);
      }
      await set({ CALL_THINKING_EFFORT: "auto" });
      await call("通话使用模型默认档位", timing());
      assert.equal(await chatEffort(), undefined);
    } finally {
      await json("/web/model", { text: "fake" });
      await set({ VOICE_PROVIDER: "", VOICE_ID: "", VOICE_API_KEY: "", VOICE_BASE_URL: "", VOICE_REPLY: "", THINKING_EFFORT: "", CALL_THINKING_EFFORT: "", CALL_BARGE_IN: "" });
    }
  });

  await step("a call pushes status and first audio immediately and saves the complete MP3", async () => {
    const faults = (delay) => fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ voiceStreamDelayMs: delay }), headers: { "content-type": "application/json" } });
    const callId = crypto.randomUUID(), turnId = crypto.randomUUID();
    const abort = new AbortController();
    await set({ VOICE_BASE_URL: `${MOCK}/voice`, VOICE_API_KEY: "test-voice-key", VOICE_PROVIDER: "elevenlabs", VOICE_ID: "voice-123", VOICE_REPLY: "tool" });
    await faults(350);
    try {
      const eventsPath = `/web/call/events?callId=${callId}`;
      assert.equal((await web(eventsPath, "wrong")).status, 401);
      const events = await fetch(WORKER + eventsPath, { headers: { "x-web-key": KEY }, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]) });
      assert.equal(events.status, 200);
      assert.match(events.headers.get("content-type"), /^text\/event-stream/);
      const records = createInterface({ input: Readable.fromWeb(events.body) })[Symbol.asyncIterator]();
      const readEvent = async (type) => {
        for (;;) {
          const { done, value } = await records.next();
          assert.equal(done, false, `call stream closed before ${type}`);
          if (!value.startsWith("data: ")) continue;
          const event = JSON.parse(value.slice(6));
          if (event.type === type) return event;
        }
      };
      assert.deepEqual(await readEvent("ready"), { type: "ready", callId });
      const sentAt = Date.now();
      const started = say({ voice: { data: wav(1), transcript: "请慢慢说一段话", sttMode: "realtime" }, call: true,
        callTiming: { callId, turnId, vadEndAt: sentAt, immediate: true } });
      assert.equal((await readEvent("turn_start")).turnId, turnId);
      const turnStartMs = Date.now() - sentAt;
      assert.ok(turnStartMs < 1500, `confirmed turns skip the 1500 ms burst window, measured ${turnStartMs} ms`);
      assert.equal((await readEvent("text")).turnId, turnId);
      const { key } = await readEvent("clip");
      const part = `/web/media?key=${key}&part=1`;
      assert.equal((await web(part, "wrong")).status, 401);
      const response = await web(part, KEY);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const reader = response.body.getReader();
      const first = await reader.read();
      const playStartAt = Date.now();
      assert.equal(first.done, false);
      assert.equal(Buffer.from(first.value.subarray(0, 3)).toString(), "ID3");
      assert.equal((await log()).some(item => item.kind === "voice.stream.end"), false, "the first audio bytes precede provider EOF");
      assert.equal((await json("/web/call/timing", { callId, turnId, key, playStartAt })).status, 200);
      const parts = [Buffer.from(first.value)];
      for (let next = await reader.read(); !next.done; next = await reader.read()) parts.push(Buffer.from(next.value));
      const wholeClipAt = Date.now();
      const audio = Buffer.concat(parts);
      assert.ok(audio.length > first.value.length);
      assert.deepEqual(await started, { status: "completed" });
      const ended = await readEvent("turn_end");
      assert.deepEqual([ended.turnId, ended.hasVoice, ended.parts?.[0]], [turnId, true, key]);
      const saved = await web(part, KEY);
      assert.deepEqual(Buffer.from(await saved.arrayBuffer()), audio);
      assert.equal((await web(`/web/media?key=${key}`, KEY)).status, 200);
      console.log("call-stream-fixture:", JSON.stringify({ turnStartMs, beforeWholeClipMs: wholeClipAt - playStartAt }));
    } finally {
      abort.abort();
      await faults(0);
      await set({ VOICE_PROVIDER: "", VOICE_ID: "", VOICE_API_KEY: "", VOICE_BASE_URL: "", VOICE_REPLY: "" });
    }
  });

  await step("call bursts answer consecutive utterances together and replace only an unheard reply", async () => {
    const audio = wav(1);
    const startCall = () => {
      const callId = crypto.randomUUID();
      return (text) => {
        const turnId = crypto.randomUUID();
        const vadEndAt = Date.now();
        const result = say({ voice: { data: audio, transcript: text, sttMode: "realtime" }, call: true,
          callTiming: { callId, turnId, vadEndAt, sttDoneAt: vadEndAt } });
        return { callId, turnId, result };
      };
    };
    const wait = async (find) => {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const { data } = await json("/web/messages");
        const match = find(data);
        if (match) return match;
        await sleep(40);
      }
      assert.fail("the expected call state did not arrive");
    };
    const usage = async () => (await json("/web/usage")).data.rows[0]?.id ?? 0;
    const faults = async (body) => {
      const response = await fetch(`${MOCK}/__faults`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      assert.equal(response.status, 200);
    };
    const drafts = (state, turn) => state.data.filter((line) => line.role === "assistant" && line.callTurnId === turn.turnId);
    const combined = async (first, second, oldStatus, count, firstText, secondText) => {
      assert.deepEqual(await Promise.all([first.result, second.result]), [{ status: oldStatus }, { status: "completed" }]);
      const { voice } = await wait((state) => drafts(state, second).find((line) => line.voice?.key));
      const added = (await lines()).slice(count);
      assert.deepEqual(added.map(({ role, text, callTurnId }) => [role, text, callTurnId]), [
        ["user", firstText, first.turnId], ["user", secondText, second.turnId],
        ["assistant", `这一轮收到 2 条：${firstText} / ${secondText}`, second.turnId]
      ]);
      assert.ok(added.every((line) => !line.pending && !line.liveVoice && !line.voicePending));
      assert.equal((await web(`/web/media?key=${voice.key}`, KEY)).status, 200);
      assert.equal((await json("/web/call/timing", { callId: second.callId, turnId: second.turnId, key: voice.key, playStartAt: Date.now() })).status, 200);
    };

    await set({ VOICE_BASE_URL: `${MOCK}/voice`, VOICE_API_KEY: "test-voice-key", VOICE_PROVIDER: "elevenlabs", VOICE_ID: "voice-123", VOICE_REPLY: "tool" });
    try {
      let call = startCall();
      let count = (await lines()).length;
      let used = await usage();
      let first = call("连发第一句");
      await sleep(400);
      await combined(first, call("连发第二句"), "completed", count, "连发第一句", "连发第二句");
      assert.equal(await usage(), used + 1, "one model call for a burst");

      const speaking = async (turn, active) => {
        assert.deepEqual(await json("/web/call/timing", { callId: turn.callId, speaking: active }), { status: 200, data: { ok: true } });
      };
      call = startCall();
      count = (await lines()).length;
      used = await usage();
      first = call("窗口内先说一句");
      await sleep(1100);
      await speaking(first, true);
      await sleep(1000);
      const held = (await json("/web/messages")).data;
      assert.equal(held.turn, null);
      assert.equal(held.data.length, count, "the burst stays open while the second sentence is still being recorded");
      await combined(first, call("连发开口后说完"), "completed", count, "窗口内先说一句", "连发开口后说完");
      assert.equal(await usage(), used + 1, "speech started inside the window still makes one model call");

      first = startCall()("咳嗽之后再回这句");
      await sleep(400);
      await speaking(first, true);
      await sleep(1600);
      await speaking(first, false);
      assert.deepEqual(await Promise.race([first.result, sleep(2500).then(() => null)]), { status: "completed" }, "discarding a cough releases the burst immediately");

      call = startCall();
      count = (await lines()).length;
      used = await usage();
      first = call("先想想再说第一句");
      await wait((state) => state.turn && state.data.some((line) => line.role === "user" && line.callTurnId === first.turnId));
      await combined(first, call("连发补充第二句"), "aborted", count, "先想想再说第一句", "连发补充第二句");
      assert.equal(await usage(), used + 1, "the aborted stream added no usage row");

      await faults({ slowRecallMs: 4000 });
      call = startCall();
      count = (await lines()).length;
      first = call("帮我查记忆");
      await wait((state) => state.turn && drafts(state, first).some((line) => line.pending && !line.text.trim() && !line.liveVoice
        && line.activity?.some((item) => item.type === "tool" && item.name === "memory_recall")));
      await combined(first, call("连发补一句"), "aborted", count, "帮我查记忆", "连发补一句");
      await faults({ slowRecallMs: 0 });

      for (const play of [false, true]) {
        call = startCall();
        count = (await lines()).length;
        first = call("流式语音测试");
        const exposed = await wait((state) => state.turn && drafts(state, first).find((line) => line.pending && line.text.trim() && (!play || line.liveVoice?.key)));
        if (play) {
          const key = exposed.liveVoice.key;
          const response = await web(`/web/media?key=${key}&part=1`, KEY);
          assert.equal(response.status, 200);
          await response.arrayBuffer();
          assert.equal((await json("/web/call/timing", { callId: first.callId, turnId: first.turnId, key, playStartAt: Date.now() })).status, 200);
        } else assert.equal(exposed.liveVoice, undefined, "text alone has already been delivered");
        const second = call("连发另起一句");
        assert.deepEqual(await Promise.all([first.result, second.result]), [{ status: "completed" }, { status: "completed" }]);
        assert.deepEqual((await lines()).slice(count).map(({ role, callTurnId }) => [role, callTurnId]), [
          ["user", first.turnId], ["assistant", first.turnId], ["user", second.turnId], ["assistant", second.turnId]
        ]);
        assert.equal((await lines()).at(-1).text, "这一轮收到 1 条：连发另起一句");
      }
    } finally {
      await faults({ slowRecallMs: 0 });
      await set({ VOICE_PROVIDER: "", VOICE_ID: "", VOICE_API_KEY: "", VOICE_BASE_URL: "", VOICE_REPLY: "" });
    }
  });

  await step("live speech starts while the web reply is still being written, replays, and is cancelled with its turn", async () => {
    await set({ VOICE_BASE_URL: `${MOCK}/voice`, VOICE_API_KEY: "test-voice-key",
      VOICE_PROVIDER: "elevenlabs", VOICE_ID: "voice-123", VOICE_REPLY: "always" });
    const start = () => web("/web/say", KEY, { text: "流式语音测试" });
    const wait = async (find) => {
      const until = Date.now() + 18000;
      while (Date.now() < until) {
        const { data } = await json("/web/messages");
        const found = find(data);
        if (found) return found;
        await sleep(80);
      }
      assert.fail("did not see the expected voice in web history");
    };
    const capturing = start();
    const draft = await wait(({ data }) => data.find(line => line.pending && line.liveVoice?.live));
    assert.match(draft.text, /第一句话/);
    assert.doesNotMatch(draft.text, /末尾/);
    assert.equal((await web("/web/media?key=" + draft.liveVoice.key + "&part=1", KEY)).status, 200);
    assert.equal((await capturing).status, 200);
    const completed = await wait(({ data }) => data.find(line => !line.pending && line.voice?.key === draft.liveVoice.key && !line.voice.live));
    assert.match(completed.text, /末尾/);
    assert.ok(completed.voice.parts.length > 1);
    assert.equal(completed.voice.parts[0], draft.liveVoice.key);
    assert.deepEqual((await json("/web/speak", { id: completed.id })).data, completed.voice);
    const legacy = await web("/web/media?key=" + completed.voice.key, KEY);
    const joined = await legacy.arrayBuffer();
    const parts = await Promise.all(completed.voice.parts.map(async (key) => {
      const file = await web("/web/media?key=" + key + "&part=1", KEY);
      assert.equal(file.status, 200);
      return file.arrayBuffer();
    }));
    assert.ok(joined.byteLength > parts[0].byteLength, "the original media URL still plays the whole reply");

    const stopping = start();
    const { turn, voice } = await wait(({ data, turn }) => {
      const line = data.find(line => line.pending && line.liveVoice?.live);
      return line && turn && { turn, voice: line.liveVoice };
    });
    const stopped = await json("/web/stop", { requestId: turn.requestId });
    assert.equal(stopped.data.status, "stopping");
    await stopping;
    assert.equal((await web("/web/media?key=" + voice.key, KEY)).status, 404);
    assert.ok((await lines()).every(line => line.voice?.key !== voice.key));
    await set({ VOICE_PROVIDER: "", VOICE_ID: "", VOICE_API_KEY: "", VOICE_BASE_URL: "", VOICE_REPLY: "" });
  });

  await step("a sticker of hers from an imported pack: the model reads what it means, the page shows it", async () => {
    const pack = zip([
      { name: "pack.json", data: JSON.stringify({ format: "resident-stickers/1", name: "Mine", stickers: [{ id: "hug", file: "hug.png", emoji: "🤗", when: "A hug." }] }), deflate: true },
      { name: "hug.png", data: PNG, deflate: true }
    ]);
    const imported = await fetch(`${WORKER}/web/stickers/import?name=mine.zip`, { method: "POST", headers: { "x-web-key": KEY, "content-type": "application/zip" }, body: pack });
    assert.equal(imported.status, 200, await imported.clone().text());
    const packs = (await json("/web/stickers")).data.packs;
    const key = packs.flatMap((p) => p.stickers).find((s) => s.emoji === "🤗").key;
    await say({ sticker: key });
    const all = await lines();
    const mine = all.findLast((line) => line.role === "user");
    assert.deepEqual([mine.text, mine.stickers], ["", [{ url: `/stickers/${key}`, video: false }]]);
    assert.match(all.at(-1).text, /\[sticker 🤗 A hug\.\]/);
    assert.equal((await json("/web/say", { sticker: "0".repeat(24) })).status, 400, "only stickers from a pack that is on");
  });

  await step("the buttons for /status, /letter and /handoff answer as the commands do; nothing else runs", async () => {
    const status = await json("/web/command", { name: "status" });
    assert.equal(status.status, 200);
    assert.match(status.data.text, /模型/);
    assert.equal((await json("/web/command", { name: "letter" })).status, 200);
    const other = await json("/web/command", { name: "rm" });
    assert.deepEqual([other.status, other.data.error], [400, "命令不存在"]);
  });

  await step("a model change shows as a line in the chat, at the time it happened", async () => {
    const picked = await json("/web/model", { text: "fake" });
    assert.equal(picked.status, 200, JSON.stringify(picked.data));
    const notice = (await lines()).findLast((line) => line.kind === "notice");
    assert.ok(notice, "a notice line");
    assert.match(notice.text, /fake/);
    assert.ok(notice.at > 0);
  });

  await step("its name and avatar: set on its page, shown to the page, the home-screen app and its icon", async () => {
    let check = (await json("/web/check")).data;
    assert.deepEqual([check.name, check.avatar], ["住户", null]);
    assert.equal((await web("/web/config", KEY, { key: "RESIDENT_NAME", text: "名".repeat(21) })).status, 400, "at most 20 characters");
    await set({ RESIDENT_NAME: "小助手" });
    const upload = await fetch(`${WORKER}/web/avatar`, { method: "POST", headers: { "x-web-key": KEY, "content-type": "image/png" }, body: PNG });
    assert.equal(upload.status, 200, await upload.clone().text());
    const { avatar } = await upload.json();
    assert.match(avatar, /^\/avatar\/[0-9a-f]{32}$/);
    check = (await json("/web/check")).data;
    assert.deepEqual([check.name, check.avatar], ["小助手", avatar]);
    const shown = await fetch(`${WORKER}${avatar}`);
    assert.equal(shown.status, 200, "public, like a sticker");
    assert.equal(shown.headers.get("content-type"), "image/png");
    const app = await fetch(`${WORKER}/manifest.webmanifest`);
    assert.match(app.headers.get("content-type"), /manifest\+json/);
    const manifest = await app.json();
    assert.deepEqual([manifest.id, manifest.name, manifest.display, manifest.start_url], ["/", "小助手", "standalone", "/?r=default"]);
    assert.equal(manifest.icons[0].src, avatar);
    const notPicture = await fetch(`${WORKER}/web/avatar`, { method: "POST", headers: { "x-web-key": KEY, "content-type": "image/png" }, body: "hello" });
    assert.equal(notPicture.status, 400);
    const tooBig = await fetch(`${WORKER}/web/avatar`, { method: "POST", headers: { "x-web-key": KEY, "content-type": "image/png" }, body: new Uint8Array(600 * 1024) });
    assert.equal(tooBig.status, 413);
    assert.equal((await fetch(`${WORKER}/web/avatar`, { method: "POST", body: PNG })).status, 401, "only with the web key");
    assert.deepEqual((await json("/web/avatar/remove", {})).data, { id: "default", name: "小助手", avatar: null });
    assert.equal((await fetch(`${WORKER}${avatar}`)).status, 404, "a removed avatar is gone");
    assert.equal((await (await fetch(`${WORKER}/manifest.webmanifest`)).json()).icons[0].src, "/icon-192.png");
  });

  await step("notifications: the page gets the resident's own key; a device that is not a push service is refused", async () => {
    const state = (await json("/web/push")).data;
    assert.match(state.publicKey, /^[A-Za-z0-9_-]{87}$/, "an uncompressed P-256 key, base64url");
    assert.equal(state.devices, 0);
    assert.equal((await json("/web/push")).data.publicKey, state.publicKey, "made once, kept");
    for (const subscription of [null, { endpoint: "http://push.example/x", keys: { p256dh: "a", auth: "b" } }, { endpoint: "https://push.example/x" }]) {
      assert.equal((await json("/web/push/subscribe", { subscription })).status, 400, JSON.stringify(subscription));
    }
    assert.deepEqual((await json("/web/push/test", {})).data, { sent: 0, failed: [] }, "no device, nothing sent");
    assert.equal((await web("/web/push", "wrong")).status, 401);
  });

  await step("an alarm it set can be moved from the page: a daily one to another time, a one-time one to another day", async () => {
    await set({ ALARMS: "on" });
    await say({ text: "每天早上叫我" });
    await say({ text: "等会儿提醒我喝水" });
    const { alarms } = (await json("/web/alarms")).data;
    const daily = alarms.find((alarm) => alarm.note === "叫她起床");
    const once = alarms.find((alarm) => alarm.note === "提醒她喝水");
    assert.deepEqual([daily.edit, daily.time, once.edit], ["time", "09:00", "date"]);
    const moved = await json("/web/alarms/edit", { id: daily.id, when: "07:30" });
    assert.equal(moved.status, 200, JSON.stringify(moved.data));
    const now = moved.data.alarms.find((alarm) => alarm.id === daily.id);
    assert.deepEqual([now.when, now.time], ["每天 07:30", "07:30"]);
    assert.match(now.next, / 07:30$/);
    const later = new Date(Date.now() + 3 * 86400_000);
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(later);
    const onceMoved = await json("/web/alarms/edit", { id: once.id, when: `${day} 21:15` });
    assert.equal(onceMoved.status, 200, JSON.stringify(onceMoved.data));
    assert.deepEqual(Object.values((({ date, time }) => ({ date, time }))(onceMoved.data.alarms.find((alarm) => alarm.id === once.id))), [day, "21:15"]);
    assert.match((await json("/web/alarms/edit", { id: once.id, when: "2001-01-01 09:00" })).data.error, /需在 1 分钟之后/);
    assert.match((await json("/web/alarms/edit", { id: daily.id, when: "七点" })).data.error, /请填写时间/);
    assert.equal((await json("/web/alarms/edit", { id: "a_nope", when: "07:30" })).status, 400);
    const card = (await lines()).find((line) => line.role === "assistant" && (line.activity ?? []).some((item) => item.name === "set_alarm"));
    assert.ok(card, "the reply that set it carries the set_alarm call its card is drawn from");
  });

  await step("a thread that needs her offers answers; the one she taps is said to the resident, once", async () => {
    await set({ CLOUD_TASKS: "on", CLOUD_TASK_GITHUB_TOKEN: "good-token" });
    await json("/web/tasks");
    await say({ text: "Actions派活" });
    const fire = (await log()).filter((e) => e.kind === "github.dispatch").at(-1);
    const [, id, code] = fire.body.inputs.job.match(/^task: (t_[0-9a-f]{10})\ncode: ([0-9a-f]{32})\n/) ?? [];
    assert.ok(id && code);
    const asked = await fetch(`${WORKER}/tasks/${id}/result`, { method: "POST", headers: { "content-type": "application/json", "x-task-code": code },
      body: JSON.stringify({ status: "needs_you", summary: "用哪个标题？", choices: ["短的", "长的", "短的"] }) });
    assert.equal(asked.status, 200);
    const start = Date.now();
    let card;
    while (!card && Date.now() - start < 15000) {
      card = (await lines()).flatMap((line) => line.tasks ?? []).find((task) => task.id === id && task.status === "needs_you");
      if (!card) await sleep(300);
    }
    assert.ok(card, "the card shows it waits for her");
    assert.deepEqual([card.choices, card.chosen], [["短的", "长的"], ""]);
    assert.equal((await json("/web/task/choose", { id, text: "中等的" })).status, 400, "only an answer it offered");
    const chose = await json("/web/task/choose", { id, text: "长的" });
    assert.equal(chose.status, 200, JSON.stringify(chose.data));
    const all = await lines();
    assert.equal(all.findLast((line) => line.role === "user").text, "关于「修 README 的错字」：长的");
    assert.equal(all.flatMap((line) => line.tasks ?? []).find((task) => task.id === id).chosen, "长的");
    assert.equal((await json("/web/task/choose", { id, text: "短的" })).status, 400, "once");
    assert.equal(all.flatMap((line) => line.tasks ?? []).find((task) => task.id === id).waiting, false, "a pick deals with it");
  });

  await step("a look with the version the page has gets 'the same' back, reading nothing, until something it shows changes", async () => {
    const look = async (since) => (await json(`/web/messages${since ? `?since=${encodeURIComponent(since)}` : ""}`)).data;
    // The turn, approvals and waiting list come with every look (chat-permissions.ts); `same` is about the conversation.
    const same = async (since) => {
      const { same, rev, data } = await look(since);
      return { same, rev, data };
    };
    const first = await look();
    assert.ok(Array.isArray(first.data) && /^[0-9a-f]{8}\.\d+$/.test(first.rev), JSON.stringify(first.rev));
    assert.deepEqual(await same(first.rev), { same: true, rev: first.rev, data: undefined });
    assert.ok(Array.isArray((await look("0000000.0")).data), "another version (a page from before a restart) reads all of it");
    let rev = first.rev;
    const changed = async (what) => {
      const now = await look(rev);
      assert.ok(Array.isArray(now.data) && now.rev !== rev, `${what} changes the version`);
      assert.deepEqual(await same(now.rev), { same: true, rev: now.rev, data: undefined }, `and then it is the same again (${what})`);
      rev = now.rev;
    };
    await say({ text: "又来一句" });
    await changed("her words and the reply");
    assert.equal((await json("/web/model", { text: "" })).status, 200);
    await changed("a notice in the chat");
    await say({ text: "Actions派活" });
    await changed("a thread sent");
    const fire = (await log()).filter((e) => e.kind === "github.dispatch").at(-1);
    const [, id, code] = fire.body.inputs.job.match(/^task: (t_[0-9a-f]{10})\ncode: ([0-9a-f]{32})\n/) ?? [];
    assert.equal((await fetch(`${WORKER}/tasks/${id}/progress`, { method: "POST", headers: { "content-type": "application/json", "x-task-code": code }, body: JSON.stringify({ line: "改到一半" }) })).status, 200);
    await changed("a thread's progress on its card");
  });

  await step("one that waits for her with nothing to pick is put aside with 不用了, and stops asking everywhere", async () => {
    const fire = (await log()).filter((e) => e.kind === "github.dispatch").at(-1);
    const [, id, code] = fire.body.inputs.job.match(/^task: (t_[0-9a-f]{10})\ncode: ([0-9a-f]{32})\n/) ?? [];
    const asked = await fetch(`${WORKER}/tasks/${id}/result`, { method: "POST", headers: { "content-type": "application/json", "x-task-code": code },
      body: JSON.stringify({ status: "needs_you", summary: "要你看一下 PR。" }) });
    assert.equal(asked.status, 200);
    const waiting = async () => ({
      card: (await lines()).flatMap((line) => line.tasks ?? []).find((task) => task.id === id)?.waiting,
      recent: (await json("/web/tasks")).data.tasks.find((task) => task.id === id)?.waiting,
      thread: (await json("/web/threads")).data.threads.find((thread) => thread.id === id)?.waiting,
      page: (await json(`/web/thread?id=${id}`)).data.tasks.find((task) => task.id === id)?.waiting
    });
    const start = Date.now();
    while (!(await waiting()).card && Date.now() - start < 15000) await sleep(300);
    assert.deepEqual(await waiting(), { card: true, recent: true, thread: true, page: true });
    assert.equal((await json("/web/tasks")).data.open, 1, "the count on the threads button");
    assert.equal((await json("/web/tasks/test", {})).status, 200);
    assert.equal((await json("/web/tasks")).data.open, 1, "a test from the settings page is not counted: it is not a thread");
    assert.equal((await json("/web/task/settle", { id: "t_0000000000" })).status, 400);
    const before = (await lines()).length;
    assert.deepEqual((await json("/web/task/settle", { id })).data, { ok: true });
    assert.deepEqual(await waiting(), { card: false, recent: false, thread: false, page: false });
    assert.equal((await json("/web/tasks")).data.open, 0, "nothing left on the threads button");
    assert.equal((await lines()).length, before, "the resident is not told");
    assert.match((await json("/web/task/settle", { id })).data.error, /已不需要处理/, "once");
    assert.equal((await web("/web/task/settle", "wrong", { id })).status, 401);
  });

  await step("search: any words of hers or its, newest first, a page at a time, and the messages around a hit", async () => {
    const find = (q, before) => json(`/web/search?q=${encodeURIComponent(q)}${before ? `&before=${before}` : ""}`);
    await say({ text: '那家店叫"蓝月亮"\n记得带 100% 的伞_明天 D:\\照片 Moonlight CAFÉ  au lait' });
    const moon = (await find("蓝月亮")).data;
    assert.equal(moon.next, null);
    const mine = moon.results.find((hit) => hit.role === "user");
    assert.ok(mine, JSON.stringify(moon));
    assert.equal(mine.match, "蓝月亮");
    assert.equal(mine.before, '那家店叫"');
    assert.equal(mine.after, '" 记得带 100% 的伞_明天 D:\\照片 Moonlight CAFÉ au lait', "on one line, without the time stamp");
    assert.equal(typeof mine.at, "number");
    assert.ok(moon.results.some((hit) => hit.role === "assistant"), "its words too");
    assert.equal(moon.results[0].role, "assistant", "newest first");
    // Quotes, line breaks and backslashes are escaped in the stored JSON; % and _ are LIKE's wildcards; across a
    // line break and a run of spaces, and a letter outside ASCII in the other case (test/chat-search.mjs has more).
    for (const q of ['"蓝月亮"', "100%", "伞_明", "D:\\照片", "moonlight", "  蓝月亮  ", '蓝月亮" 记得', "café au lait"]) {
      const { status, data } = await find(q);
      assert.equal(status, 200, q);
      assert.ok(data.results.some((hit) => hit.id === mine.id), `${q}: ${JSON.stringify(data)}`);
    }
    const empty = await find("   ");
    assert.equal(empty.status, 400);
    assert.equal(empty.data.error, "请输入搜索内容");
    assert.equal((await find("长".repeat(51))).status, 400);
    assert.deepEqual((await find("没人说过的一句话")).data, { results: [], next: null });
    assert.equal((await web("/web/search?q=x", "wrong")).status, 401);

    const around = (await json(`/web/search/around?id=${encodeURIComponent(mine.id)}`)).data;
    const at = around.lines.findIndex((line) => line.hit);
    assert.ok(at > 0, JSON.stringify(around));
    assert.equal(around.lines[at].id, mine.id);
    assert.equal(around.lines[at].text, '那家店叫"蓝月亮"\n记得带 100% 的伞_明天 D:\\照片 Moonlight CAFÉ  au lait', "as she wrote it");
    assert.equal(around.lines[at + 1]?.role, "assistant", "its reply after it");
    assert.ok(around.lines.length <= 9);
    assert.equal((await json("/web/search/around?id=nope")).status, 404);

    for (let i = 1; i <= 16; i += 1) await say({ text: `翻页测试 ${i}` });
    const first = (await find("翻页测试")).data;
    assert.equal(first.results.length, 30, "her 16 and its 16, 30 on a page");
    assert.ok(first.next, "more to come");
    assert.equal(first.results[0].role, "assistant");
    assert.match(first.results[0].after, /^ 16 /);
    const second = (await find("翻页测试", first.next)).data;
    assert.equal(second.next, null);
    assert.deepEqual(second.results.map((hit) => hit.role), ["assistant", "user"]);
    assert.equal(second.results[1].after, " 1", "her first one last");
    assert.equal(new Set([...first.results, ...second.results].map((hit) => hit.id)).size, 32);
  });

  await step("its latest reply can be taken back: deleted, or answered again; not an earlier one, not while it replies", async () => {
    const take = (id, again) => json("/web/take-back", { id, ...(again ? { again: true } : {}) });
    await say({ text: "先说一句" });
    await say({ text: "重来测试" });
    let all = await lines();
    const first = all.at(-1);
    assert.equal(first.text, "第 1 回");
    assert.equal(all.at(-3).role, "assistant");
    assert.deepEqual(await take(all.at(-3).id), { status: 400, data: { error: "只能删除最后一条消息" } }, "not an earlier reply");
    assert.deepEqual(await take(all.at(-2).id), { status: 400, data: { error: "消息不存在" } }, "not her message");
    assert.deepEqual(await take(first.id, true), { status: 200, data: { status: "completed" } });
    all = await lines();
    assert.deepEqual(all.slice(-2).map((line) => [line.role, line.text]), [["user", "重来测试"], ["assistant", "第 2 回"]], "answered again");
    assert.ok(!all.some((line) => line.id === first.id), "the old reply is gone");
    assert.deepEqual(await take(all.at(-1).id), { status: 200, data: { status: "removed" } });
    all = await lines();
    assert.equal(all.at(-1).text, "重来测试", "deleted: her message is the last one again");
    await say({ text: "你上一句说了什么" });
    all = await lines();
    assert.match(all.at(-1).text, /^上一句：收到：.*先说一句/s, "the model no longer sees what was taken back");
    const slow = say({ text: "慢慢说" });
    await sleep(800);
    assert.deepEqual(await take(all.at(-1).id), { status: 400, data: { error: "正在回复，请稍后再试" } });
    await slow;
    assert.equal((await web("/web/take-back", "wrong", { id: "x" })).status, 401);
  });

  await step("messages sent in a row are answered as one turn, each still its own line (web-burst.ts)", async () => {
    const before = (await lines()).length;
    const said = [];
    for (const text of ["连发一", "连发二", "连发三"]) {
      said.push(say({ text }));
      await sleep(300); // DEBOUNCE_SECONDS is 1 in wrangler.test.jsonc
    }
    assert.deepEqual(await Promise.all(said), [{ status: "completed" }, { status: "completed" }, { status: "completed" }]);
    const added = (await lines()).slice(before);
    assert.deepEqual(added.map((line) => [line.role, line.text]), [["user", "连发一"], ["user", "连发二"], ["user", "连发三"], ["assistant", "这一轮收到 3 条：连发一 / 连发二 / 连发三"]]);
  });
}
