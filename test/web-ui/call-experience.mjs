import assert from 'node:assert/strict';
import vm from 'node:vm';
import { html, context, copy } from './harness.mjs';

assert.match(html, /class="call-stage" role="dialog"/);
assert.match(html, /class="call-pill" x-show="calling && callUi.minimized"/);
assert.match(html, /x-text="callUi.userCaption"/);
assert.match(html, /x-text="callUi.aiCaption"/);
assert.match(html, /@pointercancel="pttEnd\(false\)"/);

const vad = vm.runInContext('createCallVad()', context);
const frame = (level) => new Float32Array(4096).fill(level);
for (let i = 0; i < 60; i++) assert.equal(vad.measure(frame(0.013), false, false).loud, false);
assert.equal(vad.measure(frame(0.024), false, false).loud, false, 'a bump above the initial threshold is still ambient noise');
assert.equal(vad.measure(frame(0.04), false, false).loud, true);
vad.reset();
assert.equal(vad.measure(frame(0.024), false, false).loud, true, 'a similarly soft voice is detected in a quiet room');
assert.equal(vad.measure(frame(0.014), true, false).loud, true, 'the sustain threshold keeps soft endings');
assert.equal(vad.measure(frame(0.025), false, true).bargeLoud, false, 'speaker leakage does not meet the barge-in threshold');

const original = Object.fromEntries(['Audio', 'AudioWorkletNode', 'navigator', 'setInterval', 'clearInterval'].map(key => [key, context[key]]));
const previousAudioContext = context.window.AudioContext;
const track = { enabled: true, stop() { this.stopped = true; } };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const bodies = [];
const calls = [];
let mic, player, events, eventCallId;
context.setInterval = () => 1;
context.clearInterval = () => {};
context.navigator = { mediaDevices: { async getUserMedia() { return { getTracks: () => [track] }; } } };
context.Audio = class { constructor() { player = this; } pause() {} async play() {} };
context.window.AudioContext = class {
  sampleRate = 48000;
  state = 'running';
  destination = {};
  createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  createScriptProcessor() { return mic = { connect() {}, disconnect() {} }; }
  async close() { this.state = 'closed'; }
};
const page = vm.runInContext('testPage()', context);
page.authed = true;
page.poll = () => {};
page.refresh = async () => {};
page.send = async (payload) => { bodies.push(copy(payload)); return { status: 'completed' }; };
page.api = async (path, options) => {
  calls.push({ path, body: options?.body });
  if (path === '/web/config') return { fields: [], voice: { gap: null } };
  if (path.startsWith('/web/call/events?')) {
    eventCallId = new URL(path, 'https://resident.test').searchParams.get('callId');
    return new Response(new ReadableStream({ start(controller) { events = controller; } }), { headers: { 'content-type': 'text/event-stream' } });
  }
  if (path.startsWith('/web/media?')) return new Blob(['voice']);
  return {};
};

const hear = (count) => {
  for (let i = 0; i < count; i++) mic.onaudioprocess({ inputBuffer: { getChannelData: () => frame(0.07) } });
};
const emit = (type, fields) => {
  const data = new TextEncoder().encode(`event: ${type}\ndata: ${JSON.stringify({ type, callId: eventCallId, ...fields })}\n\n`);
  events.enqueue(data.subarray(0, data.length - 4));
  events.enqueue(data.subarray(data.length - 4));
};
function speak() { page.pttStart(); hear(8); page.pttEnd(); return bodies.at(-1).callTiming.turnId; }

try {
  assert.equal(await page.startCall(), true);
  emit('ready');
  await tick();
  assert.equal(page.callSseConnected(), true);
  page.toggleCallMute();
  assert.equal(track.enabled, false);
  hear(10);
  assert.equal(page.calling.phase, 'listening');
  page.toggleCallMute();
  page.setCallMode('ptt');
  hear(10);
  assert.equal(bodies.length, 0);
  assert.equal(page.calling.phase, 'listening');

  const turnId = speak();
  assert.equal(track.enabled, false, 'releasing a press closes the mic');
  assert.equal(bodies[0].callTiming.immediate, true);
  assert.equal(atob(bodies[0].voice.data).slice(0, 4), 'RIFF');
  emit('turn_start', { turnId, requestId: 'call-request' });
  emit('text', { turnId, delta: '[gentle warm soft voice] 我听见了。' });
  emit('tool', { turnId, name: 'memory_recall', state: 'start' });
  // Synthesis can finish out of order. Wait for clip 0, then prefetch clip 1 while it plays.
  emit('clip', { turnId, key: 'second', index: 1, live: true });
  await tick();
  assert.equal(page.playing, '');
  assert.equal(page.callUi.aiCaption, '我听见了。');
  assert.match(page.callUi.statusHint, /记忆/);
  emit('clip', { turnId, key: 'first', index: 0, live: true });
  await tick();
  assert.equal(page.playing, 'first');
  assert.deepEqual(calls.filter(call => call.path.startsWith('/web/media?')).map(call => call.path), [
    '/web/media?key=first&part=1', '/web/media?key=second&part=1'
  ]);
  assert.equal(calls.some(call => call.path.startsWith('/web/messages')), false, 'audio did not wait for a history poll');

  page.toggleCallMinimize();
  assert.ok(page.callUi.minimized);
  assert.equal(page.view, 'chat');
  page.chatTurn = { requestId: 'unrelated-typed-message' };
  page.interruptCall(false);
  assert.deepEqual(calls.filter(call => call.path === '/web/stop').map(call => copy(call.body)), [{ requestId: 'call-request' }]);
  emit('clip', { turnId, key: 'stale', index: 2, live: true });
  await tick();
  assert.equal(page.playing, '');
  assert.equal(page.calling.phase, 'listening');
  assert.ok(!calls.some(call => call.path.includes('key=stale')));

  const second = speak();
  emit('turn_end', { turnId: second, hasVoice: false });
  await tick();
  assert.equal(page.calling.phase, 'listening');
  speak();
  page.interruptCall(false);
  assert.equal(calls.filter(call => call.path === '/web/stop').length, 1, 'an unidentified call must not stop an unrelated chat');

  const missedClip = speak();
  emit('clip', { turnId: missedClip, key: 'prefix', index: 0, live: true });
  emit('turn_end', { turnId: missedClip, hasVoice: true });
  await tick();
  page.lines = [{ role: 'assistant', callTurnId: missedClip, voice: { key: 'prefix', parts: ['prefix', 'missed-clip'] } }];
  page.syncVoicePlayback();
  await tick();
  assert.ok(calls.some(call => call.path === '/web/media?key=missed-clip&part=1'), 'saved history fills clips missed by the stream');
  page.interruptCall(false);

  const recovered = speak();
  emit('clip', { turnId: recovered, key: 'p0', index: 0, live: true });
  emit('turn_end', { turnId: recovered, hasVoice: true, parts: ['p0', 'p1'] });
  await tick();
  assert.ok(calls.some(call => call.path === '/web/media?key=p1&part=1'), 'the final playlist fills missing audio without a history poll');
  player.onended();
  await tick();
  player.onended();
  assert.equal(page.playing, '', 'the final playlist seals playback after its last clip');
  page.followCall();

  const stopped = speak();
  emit('clip', { turnId: stopped, key: 'stopped-first', index: 0, live: true });
  emit('clip', { turnId: stopped, key: 'stopped-next', index: 1, live: true });
  await tick();
  assert.equal(page.playing, 'stopped-first');
  emit('turn_end', { turnId: stopped, hasVoice: false, reason: 'stopped' });
  await tick();
  assert.equal(page.playing, '', 'a stop from chat also clears audio already queued by the event stream');

  const disconnected = speak();
  emit('clip', { turnId: disconnected, key: 'unfinished', index: 0, live: true });
  await tick();
  assert.equal(page.playing, 'unfinished');
  events.close();
  await tick();
  page.chatTurn = null;
  page.lines = [
    { role: 'user', callTurnId: disconnected },
    { role: 'assistant', callTurnId: disconnected, text: '语音生成中断后留下的文字' }
  ];
  page.syncVoicePlayback();
  assert.equal(page.playing, '', 'the finished history frees playback if the stream missed a failed synthesis');

  page.endCall(true);
  assert.ok(track.stopped, 'hanging up closes the microphone');
  const openingTrack = { stops: 0, stop() { this.stops++; } };
  context.navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [openingTrack] });
  let finishModule;
  let moduleLoading;
  const loading = new Promise(resolve => { moduleLoading = resolve; });
  context.window.AudioContext = class extends context.window.AudioContext {
    audioWorklet = { addModule: () => new Promise(resolve => { finishModule = resolve; moduleLoading(); }) };
  };
  context.AudioWorkletNode = class { port = { close() {} }; connect() {} disconnect() {} };
  const opening = page.startCall();
  await loading;
  try {
    page.clearVoicePlayback();
    assert.equal(openingTrack.stops, 1, 'switching residents closes the microphone while the worklet is loading');
  } finally { finishModule(); }
  assert.equal(await opening, false);
  assert.equal(openingTrack.stops, 1, 'late worklet setup cannot reopen or close the cancelled capture twice');
} finally {
  page.endCall(true);
  Object.assign(context, original);
  context.window.AudioContext = previousAudioContext;
}
console.log('PASS call experience: live ordered audio, transcripts, scoped interruption, adaptive VAD, mute and push-to-talk');
