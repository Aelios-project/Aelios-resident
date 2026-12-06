import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const { outputFiles: [bundle] } = await build({
  entryPoints: ["src/web/reply-voice.ts"], bundle: true, platform: "node", format: "esm", write: false
});
const { ReplyVoice } = await import("data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64"));

function fixture(overrides = {}) {
  const calls = [];
  const kept = [];
  const removed = [];
  const tasks = [];
  const job = new ReplyVoice({
    maxBytes: 100,
    speak: (text, { signal }) => new Promise((resolve, reject) => {
      calls.push({ text, signal, reject, resolve: (n) => resolve({ audio: Uint8Array.of(0x49, 0x44, 0x33, n), seconds: n }) });
    }),
    keep: ({ audio }) => {
      const key = String(audio[3]);
      kept.push(key);
      return key;
    },
    release: (key) => removed.push(key),
    changed: () => {},
    waitUntil: (task) => tasks.push(task),
    ...overrides
  });
  return { job, calls, kept, removed, tasks };
}

const first = "这段是第一句话，先从这里慢慢读给你听。";
const second = "这一段还要等一会儿才接着念出来，语音任务可以同时合成，浏览器会记住它原本的位置，所以总会在前一段播完以后才播放这一段。";
const third = "然后才是末尾。";

test("first audio can arrive before the model finishes, out-of-order clips stay behind the first one", async () => {
  const { job, calls, tasks } = fixture();
  job.push(first);
  assert.equal(calls[0].text, first);
  job.push(second + third);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].text, second);

  calls[1].resolve(2);
  await tasks[1];
  assert.equal(job.live(), null);
  calls[0].resolve(1);
  await tasks[0];
  assert.deepEqual(job.live(), { key: "1", parts: ["1", "2"], seconds: 3, live: true });

  const done = job.finish(first + second + third);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].text, third);
  calls[2].resolve(3);
  assert.deepEqual(await done, [
    { key: "1", seconds: 1 }, { key: "2", seconds: 2 }, { key: "3", seconds: 3 }
  ]);
});

test("a call starts with a short complete clause when it has a natural boundary", async () => {
  const ready = [];
  const { job, calls } = fixture({ call: true, clipReady: (...clip) => ready.push(clip) });
  const opening = "嗯，我在呢。";
  job.push(opening);
  assert.equal(calls[0].text, opening);
  const done = job.finish(opening);
  calls[0].resolve(1);
  assert.equal((await done).length, 1);
  assert.deepEqual(ready, [["1", opening, 0, false]]);
});

test("an audio tag at the start stays with its words, and a tag left alone at the end is not sent", async () => {
  // 2026-11-30: "[gentle warm soft voice]" went out alone, ElevenLabs refused it, and the whole reply had no voice.
  const { job, calls } = fixture({ call: true });
  const reply = "[gentle warm soft voice] 谢谢咲咲…今晚最喜欢的礼物，就是你打来这通电话。[sighs]";
  job.push(reply);
  assert.match(calls[0].text, /^\[gentle warm soft voice\] 谢谢咲咲/);
  const done = job.finish(reply);
  for (const [index, call] of calls.entries()) call.resolve(index + 1);
  assert.ok(calls.every((call) => /[^\s]/.test(call.text.replace(/\[[^\]]*\]/g, ""))), "no request is only tags");
  assert.ok((await done).length >= 1);
});

test("a streamed clip is playable before it is complete and keeps the same key", async () => {
  let provider;
  let register;
  const available = new Promise(resolve => { register = resolve; });
  const stored = [];
  const released = [];
  const ready = [];
  let first = 0;
  const { job } = fixture({
    call: true,
    speakStream: async () => new ReadableStream({ start(controller) { provider = controller; } }),
    liveAudio: { register: (key, live) => register({ key, live }), release: (key) => released.push(key) },
    keep: (spoken, key) => { stored.push({ spoken, key }); return key; },
    firstAudio: () => { first++; },
    clipReady: (...clip) => ready.push(clip)
  });
  const opening = "你刚才说的话我听见了。";
  job.push(opening);
  assert.equal(job.live(), null);
  provider.enqueue(Uint8Array.of(0x49, 0x44));
  provider.enqueue(Uint8Array.of(0x33, 4));
  const { key, live } = await available;
  const done = job.finish(opening);
  assert.equal(first, 1);
  assert.deepEqual(ready, [[key, opening, 0, true]]);
  assert.deepEqual(job.live(), { key, seconds: null, live: true });
  const reader = live.open().getReader();
  assert.deepEqual((await reader.read()).value, Uint8Array.of(0x49, 0x44));
  assert.deepEqual((await reader.read()).value, Uint8Array.of(0x33, 4));
  assert.equal(stored.length, 0);
  const rest = reader.read();
  provider.enqueue(Uint8Array.of(3, 2, 1));
  provider.close();
  assert.deepEqual((await rest).value, Uint8Array.of(3, 2, 1));
  assert.equal((await reader.read()).done, true);
  assert.deepEqual(await done, [{ key, seconds: null }]);
  assert.deepEqual(stored, [{ key, spoken: { audio: Uint8Array.of(0x49, 0x44, 0x33, 4, 3, 2, 1), seconds: 0 } }]);
  assert.deepEqual(released, [key]);
});

test("a long reply keeps its live clips and fills only the remaining character budget", async () => {
  const { job, calls, removed, tasks } = fixture();
  job.push(first);
  calls[0].resolve(1);
  await tasks[0];
  const overflow = "这".repeat(2100) + "。";
  job.push(overflow);
  assert.equal(calls[1].text.length + first.length, 2000);
  assert.deepEqual(job.live(), { key: "1", seconds: 1, live: true });

  job.push(third);
  const done = job.finish(first + overflow + third);
  calls[1].resolve(2);
  assert.deepEqual(await done, [{ key: "1", seconds: 1 }, { key: "2", seconds: 2 }]);
  assert.deepEqual(removed, []);
  assert.equal(calls.length, 2);
});

test("an oversized unsegmented tail still leaves a playable prefix when the reply finishes", async () => {
  const { job, calls, removed } = fixture();
  job.push(first);
  const tail = "字".repeat(9000);
  job.push(tail);
  const done = job.finish(first + tail);
  assert.equal(calls[1].text.length, 2000 - first.length);
  calls[0].resolve(1);
  calls[1].resolve(2);
  assert.equal((await done).length, 2);
  assert.deepEqual(removed, []);
});

test("stopping releases ready audio, aborts requests and ignores late results", async () => {
  const { job, calls, kept, removed, tasks } = fixture();
  job.push(first + second);
  calls[0].resolve(1);
  await tasks[0];
  job.cancel();
  assert.ok(calls[1].signal.aborted);
  assert.equal(job.live(), null);
  assert.deepEqual(removed, ["1"]);
  calls[1].resolve(2);
  await tasks[1];
  assert.deepEqual(kept, ["1"]);
  assert.equal(await job.finish(first + second), null);
});

test("a failed clip stops later audio and reports the error when the reply finishes", async () => {
  const { job, calls, removed, tasks } = fixture();
  job.push(first + second);
  calls[0].resolve(1);
  await tasks[0];
  calls[1].reject(new Error("provider busy"));
  await tasks[1];
  assert.equal(job.live(), null);
  assert.deepEqual(removed, ["1"]);
  await assert.rejects(job.finish(first + second), /provider busy/);
});

test("the summaries of her pictures at the end of a reply are never said, however the stream cuts them", async () => {
  const { job, calls } = fixture();
  const block = `<pic-summary n="1">${"她发的购物车截图里是一台咖啡机，标价一千二百九十九元，满一千减一百，她在问今晚要不要下单。".repeat(4)}</pic-summary>`;
  for (const piece of (first + block).match(/[\s\S]{1,3}/g)) job.push(piece);
  const done = job.finish(first);
  for (const call of calls) call.resolve(calls.indexOf(call) + 1);
  await done;
  assert.deepEqual(calls.map((call) => call.text), [first]);
});
