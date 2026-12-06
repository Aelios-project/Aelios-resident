import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const compiled = await build({
  stdin: { contents: 'export * from "./src/call-guard"; export * from "./src/web-burst"; export * from "./src/web/call-events";', resolveDir: process.cwd() },
  bundle: true, platform: "node", format: "esm", write: false, logLevel: "error"
});
const guard = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString("base64")}`);

await test("transcript similarity recognizes whole and partial speaker echo", () => {
  const reply = "[softly] 明天还有雨，你记得把窗关上。";
  for (const text of ["明天还有雨，你记得把窗关上！", "你记得把窗关上", "明天有雨你记得把窗关上"]) {
    assert.equal(guard.isEchoTranscript(text, [reply]).echo, true);
  }
  assert.equal(guard.isEchoTranscript("我想买张电影票", [reply]).echo, false);
  assert.equal(guard.isEchoTranscript("这附近有点冷", [reply]).echo, false);
  assert.equal(guard.isEchoTranscript("", [reply]).echo, false);
  assert.equal(guard.isEchoTranscript("嗯", ["嗯，我知道了"]).echo, false);
  for (const [heard, spoken] of [["晚安", "晚安，早点睡"], ["好呀", "好呀，我们一会见"], ["是的", "是的，明天会下雨"]]) {
    assert.equal(guard.isEchoTranscript(heard, [spoken]).echo, false, heard);
  }
});

await test("echo filtering requires an explicit playback overlap flag", () => {
  const now = Date.now();
  const timing = { callId: crypto.randomUUID(), turnId: crypto.randomUUID(), vadEndAt: now };
  assert.equal(guard.callInputTiming({ ...timing, overlapped: true }, now).overlapped, true);
  for (const value of [false, undefined, "true"]) {
    assert.equal(guard.callInputTiming({ ...timing, overlapped: value }, now).overlapped, false);
  }
});

await test("only recently played speech from the same call is eligible for echo filtering", () => {
  const echo = new guard.CallEchoGuard();
  const line = "今晚一起看电影";
  echo.speech("key", line);
  assert.equal(echo.check("call", line, 1000).echo, false);
  echo.played("call", "key", 1000);
  assert.equal(echo.check("call", line, 2000).echo, true);
  assert.equal(echo.check("another", line, 2000).echo, false);
  assert.equal(echo.check("call", line, 100000).echo, false);
});

await test("playback emits five timestamps and their intervals once per turn", () => {
  const callId = crypto.randomUUID();
  const turnId = crypto.randomUUID();
  const timing = new guard.CallTimingTracker();
  const logs = [];
  const original = console.log;
  console.log = (label, body) => logs.push([label, JSON.parse(body)]);
  try {
    timing.start({ callId, turnId, vadEndAt: 1000, lastSpeechAt: 350, sttDoneAt: 1180, sttMode: "realtime", sttProvider: "scribe_v2_realtime" });
    timing.markLlmFirstToken(turnId, 1300);
    timing.markLlmFirstToken(turnId, 1450);
    timing.markTtsFirstAudio(turnId, 1500);
    timing.markPlayStart("wrong-call", turnId, 1610);
    timing.markPlayStart(callId, turnId, 1640);
    timing.markPlayStart(callId, turnId, 1650);
  } finally { console.log = original; }
  assert.deepEqual(logs.map(([label, fields]) => [label, fields.stage]), [["call-timing:", "stt"], ["call-timing:", "tts"], ["call-timing:", "playback"]]);
  assert.ok(logs.every(([, fields]) => fields.merged === 1 && fields.superseded === false));
  const [, played] = logs.at(-1);
  assert.deepEqual([played.vadEndAt, played.sttDoneAt, played.llmFirstTokenAt, played.ttsFirstAudioAt, played.playStartAt], [1000, 1180, 1300, 1500, 1640]);
  assert.deepEqual([played.silenceToVadMs, played.silenceToSttMs, played.vadToSttMs, played.sttToLlmMs, played.llmToTtsMs, played.ttsToPlayMs, played.totalMs], [650, 830, 180, 120, 200, 140, 640]);
});

await test("call bursts annotate the reply timing and drop earlier utterance timers", () => {
  assert.equal(guard.CALL_BURST_MS, 1500);
  const tracker = new guard.CallTimingTracker();
  const logs = [];
  const original = console.log;
  console.log = (label, body) => logs.push(JSON.parse(body));
  const start = (turnId) => tracker.start({ callId: "same-call", turnId, vadEndAt: 1000, sttDoneAt: 1100, sttMode: "batch", sttProvider: "scribe_v2" });
  try {
    for (const superseded of [false, true]) {
      const earlier = `${superseded}-earlier`;
      const reply = `${superseded}-reply`;
      start(earlier);
      start(reply);
      if (superseded) tracker.drop(earlier);
      tracker.annotateTurn(reply, { merged: 2, superseded }, superseded ? [] : [earlier]);
      for (const turnId of [earlier, reply]) {
        tracker.markTtsFirstAudio(turnId, 1300);
        tracker.markPlayStart("same-call", turnId, 1400);
      }
    }
  } finally { console.log = original; }
  assert.deepEqual(logs.filter(({ stage }) => stage !== "stt").map(({ turnId, stage, merged, superseded }) => [turnId, stage, merged, superseded]), [
    ["false-reply", "tts", 2, false], ["false-reply", "playback", 2, false],
    ["true-reply", "tts", 2, true], ["true-reply", "playback", 2, true]
  ]);
});

await test("call activity requires a call ID and a boolean speaking flag", () => {
  const callId = crypto.randomUUID();
  for (const speaking of [true, false]) assert.deepEqual(guard.callActivity({ callId, speaking }), { callId, speaking });
  for (const invalid of [null, { callId }, { callId, speaking: "true" }, { callId: "not-a-uuid", speaking: true }]) {
    assert.equal(guard.callActivity(invalid), null);
  }
});

await test("speech can hold a matching open burst past its quiet time and release it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const message = { id: "voice", role: "user", parts: [] };
  const turns = [];
  const burst = new guard.WebBurst(async (take) => {
    turns.push(take());
    return { status: "completed" };
  }, () => guard.CALL_BURST_MS);
  assert.equal(burst.extend(guard.CALL_HOLD_MS), false);
  const done = burst.add(message);
  t.mock.timers.tick(1100);
  assert.equal(burst.extend(guard.CALL_HOLD_MS, () => false), false);
  assert.equal(burst.extend(guard.CALL_HOLD_MS, (messages) => messages.includes(message)), true);
  t.mock.timers.tick(1000);
  assert.deepEqual(turns, []);
  assert.equal(burst.extend(0), true);
  t.mock.timers.tick(1);
  assert.deepEqual(await done, { status: "completed" });
  assert.deepEqual(turns, [[message]]);
});

await test("immediate dispatch requires an explicit boolean and leaves legacy bursts at 1500 ms", () => {
  const now = Date.now();
  const timing = { callId: crypto.randomUUID(), turnId: crypto.randomUUID(), vadEndAt: now };
  assert.equal(guard.callInputTiming({ ...timing, immediate: true }, now).immediate, true);
  for (const immediate of [undefined, false, "true"]) {
    assert.equal(guard.callInputTiming({ ...timing, immediate }, now).immediate, undefined);
  }
  assert.equal(guard.CALL_IMMEDIATE_BURST_MS, 0);
  assert.equal(guard.CALL_BURST_MS, 1500);
});

await test("call event streams isolate calls and clear their heartbeats on cancel and close", async (t) => {
  const beats = new Set();
  t.mock.method(globalThis, "setInterval", (callback, ms) => {
    assert.equal(ms, 15000);
    beats.add(callback);
    return callback;
  });
  t.mock.method(globalThis, "clearInterval", (callback) => beats.delete(callback));
  const hub = new guard.CallEventHub();
  const callId = crypto.randomUUID(), turnId = crypto.randomUUID();
  const ours = hub.subscribe(callId).getReader();
  const other = hub.subscribe("another-call").getReader();
  const raw = async (reader) => new TextDecoder().decode((await reader.read()).value);
  const packet = async (reader) => JSON.parse((await raw(reader)).split("\n")[1].slice(6));
  try {
    assert.deepEqual(await packet(ours), { type: "ready", callId });
    assert.equal((await packet(other)).callId, "another-call");
    for (const data of [
      { type: "turn_start", requestId: "request" }, { type: "text", delta: "在听。" },
      { type: "tool", name: "memory_recall", state: "start" }, { type: "clip", key: "audio", index: 0, live: true },
      { type: "turn_end", hasVoice: true }
    ]) {
      const event = { ...data, callId, turnId };
      hub.emit(event);
      assert.deepEqual(await packet(ours), event);
    }
    for (const beat of beats) beat();
    assert.equal(await raw(other), ": ping\n\n", "other calls receive no text or clip events");
    assert.equal(await raw(ours), ": ping\n\n");
  } finally {
    await ours.cancel();
    assert.equal(beats.size, 1);
    hub.close("another-call");
  }
  assert.equal((await other.read()).done, true);
  assert.equal(beats.size, 0);
});

function mockScribe() {
  const sockets = [];
  const shortTimers = new Map();
  let timer = 0;
  class Socket {
    bufferedAmount = 0;
    messages = [];
    constructor(url) { this.url = new URL(url); sockets.push(this); }
    send(message) { this.messages.push(JSON.parse(message)); }
    receive(message_type, text) { this.onmessage({ data: JSON.stringify({ message_type, text }) }); }
    close() { this.closed = true; }
  }
  const ctx = vm.createContext({ URL, WebSocket: Socket, Date, AbortController, btoa, base64Of: (bytes) => Buffer.from(bytes).toString("base64"),
    setTimeout: (fn, ms) => { shortTimers.set(++timer, [fn, ms]); return timer; }, clearTimeout: (id) => shortTimers.delete(id) });
  for (const file of ["public/app/voice.js", "public/app/call-realtime.js"]) vm.runInContext(readFileSync(file, "utf8"), ctx);
  return { sockets, shortTimers, make: vm.runInContext("createRealtimeStt", ctx) };
}

await test("realtime sends 16 kHz PCM during speech and waits for a committed transcript", async () => {
  const { make, sockets } = mockScribe();
  const realtime = make(async (path, request) => {
    assert.equal(path, "/web/voice/realtime-token");
    assert.equal(request.method, "POST");
    return { token: "single-use-fixture", wsUrl: "wss://stt.example/realtime" };
  });
  const connecting = realtime.connect();
  realtime.push(new Float32Array(4800).fill(0.25), 48000);
  await connecting;
  const socket = sockets[0];
  assert.equal(socket.url.searchParams.get("model_id"), "scribe_v2_realtime");
  assert.equal(socket.url.searchParams.get("token"), "single-use-fixture");
  socket.receive("session_started");
  const audio = socket.messages[0];
  assert.equal(audio.message_type, "input_audio_chunk");
  assert.equal(audio.sample_rate, 16000);
  assert.equal(Buffer.from(audio.audio_base_64, "base64").length, 3200);
  const committed = realtime.commit();
  assert.equal(socket.messages.at(-1).commit, true);
  socket.receive("partial_transcript", "还没完");
  socket.receive("committed_transcript", " 说完了 ");
  assert.equal(await committed, "说完了");
  realtime.close();
  assert.equal(socket.closed, true);
});

await test("failed token, socket and commit each return null for batch fallback", async () => {
  const { make, sockets, shortTimers } = mockScribe();
  const disabled = make(async () => { throw new Error("token request refused"); });
  await disabled.connect();
  assert.equal(await disabled.commit(), null);
  const token = async () => ({ token: "fixture", wsUrl: "wss://stt.example/realtime" });
  for (const failure of ["socket", "timeout"]) {
    const realtime = make(token);
    await realtime.connect();
    const socket = sockets.at(-1);
    socket.receive("session_started");
    const committing = realtime.commit();
    if (failure === "socket") socket.onerror();
    else [...shortTimers.values()].find(([, ms]) => ms === 1500)[0]();
    assert.equal(await committing, null);
    assert.equal(socket.closed, true);
  }
});

await test("a dropped Scribe connection uses WAV for that turn and reconnects with a fresh token", async (t) => {
  const { make, sockets } = mockScribe();
  let now = 10_000, tokens = 0;
  t.mock.method(Date, "now", () => now);
  const captions = [];
  const realtime = make(async () => ({ token: `token-${++tokens}`, wsUrl: "wss://stt.example/realtime" }), {
    onPartial: text => captions.push(text)
  });
  const frame = new Float32Array(4800).fill(0.05);
  await realtime.connect();
  const first = sockets[0];
  first.receive("session_started");
  realtime.push(frame, 48000);
  first.receive("partial_transcript", "这句还在说");
  assert.equal(realtime.getPartial(), "这句还在说");
  assert.deepEqual(captions, ["这句还在说"]);
  const pending = realtime.commit();
  first.onerror();
  assert.equal(await pending, null);
  assert.equal(realtime.isReady(), false);

  now += 1000;
  realtime.push(frame, 48000);
  await new Promise(resolve => setImmediate(resolve));
  const second = sockets[1];
  assert.equal(second.url.searchParams.get("token"), "token-2");
  second.receive("session_started");
  assert.equal(realtime.isReady(), true);
  assert.equal(second.messages.length, 1, "only the replacement turn is on the new socket");
  realtime.discard();
  await new Promise(resolve => setImmediate(resolve));
  const third = sockets[2];
  assert.equal(second.closed, true);
  third.receive("session_started");
  assert.equal(third.messages.length, 0, "discard does not leave old microphone audio at the provider");
  realtime.close();
});
