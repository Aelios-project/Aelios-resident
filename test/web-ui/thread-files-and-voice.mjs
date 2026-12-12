import assert from 'node:assert/strict';
import vm from 'node:vm';
import { html, context, page, copy } from "./harness.mjs";

// Threads: a file is fetched as bytes and shown by its kind; a page only inside a sandboxed frame.
assert.ok(html.includes('<iframe class="file-page" sandbox="allow-scripts"'), 'a page runs apart from this one');
assert.ok(!/sandbox="[^"]*allow-same-origin/.test(html));
assert.equal(page.runsText('local'), '在住户这里干');
assert.equal(page.runsText('linux'), '在 GitHub Actions 上干');
assert.equal(page.sizeText(512), '512 B');
assert.equal(page.sizeText(2048), '2.0 KB');
page.thread = { ...page.thread, id: 't_0123456789', loaded: true };
const files = { 'index.html': '<h1>你好</h1><script>1</script>', 'notes.md': '# 笔记', 'logo.png': '\x89PNG', 'voice/hello.mp3': 'ID3\u0003', 'clip.mp4': '\u0000ftyp', 'blob.bin': '\u0000\u0001' };
const fetched = [];
page.api = async (path, options) => {
  fetched.push(path);
  assert.ok(options && options.bytes, 'a file comes as bytes');
  const name = new URL(path, 'https://r.example').searchParams.get('path');
  return new TextEncoder().encode(files[name]);
};
await page.viewFile({ path: 'index.html', size: 10 });
assert.equal(page.fileView.kind, 'html');
assert.equal(page.fileView.text, files['index.html']);
assert.equal(fetched[0], '/web/thread/file?id=t_0123456789&path=index.html');
await page.viewFile({ path: 'notes.md', size: 6 });
assert.equal(page.fileView.kind, 'markdown');
await page.viewFile({ path: 'logo.png', size: 4 });
assert.equal(page.fileView.kind, 'image');
assert.match(page.fileView.url, /^blob:/);
// Sounds and videos play in place (an API a thread called made them).
await page.viewFile({ path: 'voice/hello.mp3', size: 4 });
assert.equal(page.fileView.kind, 'audio');
assert.match(page.fileView.url, /^blob:/);
await page.viewFile({ path: 'clip.mp4', size: 4 });
assert.equal(page.fileView.kind, 'video');
assert.ok(html.includes('<audio class="file-media" controls :src="fileView.url"></audio>') && html.includes('<video class="file-media" controls playsinline :src="fileView.url"></video>'));
await page.viewFile({ path: 'blob.bin', size: 2 });
assert.equal(page.fileView.kind, 'other');
assert.equal(page.fileView.text, '');
// A saved range inside the scrollable plain text reader must move its own viewport.
{
  const reader = vm.runInContext('resident()', context);
  reader.fileView = { kind: 'text' };
  context.NodeFilter = { SHOW_TEXT: 4 };
  context.window.getSelection = () => ({ removeAllRanges() {}, addRange() {} });
  const quote = '目标';
  const text = '字'.repeat(200) + quote;
  let outerScrolled = false;
  const root = {
    textContent: text, scrollHeight: 1400, clientHeight: 400, clientTop: 0, scrollTop: 0,
    getBoundingClientRect: () => ({ top: 50 }),
    scrollIntoView() { outerScrolled = true; },
    ownerDocument: {
      createTreeWalker: () => ({ nextNode: () => ({ length: text.length, parentElement: root }) }),
      createRange: () => ({
        setStart(node, start) { this.startContainer = node; assert.equal(start, 200); },
        setEnd(_node, end) { assert.equal(end, 202); },
        getClientRects: () => [{ top: 600, height: 20 }]
      })
    }
  };
  reader.showReadingPassage({ querySelector: () => root }, { start: 200, end: 202, quote });
  assert.equal(root.scrollTop, 360);
  assert.equal(outerScrolled, true);
  delete context.window.getSelection;
  delete context.NodeFilter;
}
// A live player waits for the next ordered clip and survives the draft becoming a saved reply.
let audio;
context.Audio = class {
  constructor() { audio = this; }
  pause() {}
  async play() {}
};
let releaseAudio;
const voiceRequests = [];
let voicePolls = 0;
const voicePage = vm.runInContext('resident()', context);
voicePage.api = async (path) => {
  if (path.startsWith('/web/messages')) {
    voicePolls++;
    return { data: [{ id: 'saved', voice: { key: 'first', parts: ['first', 'second'] } }] };
  }
  voiceRequests.push(path);
  if (path.endsWith('late')) return new Promise(resolve => { releaseAudio = resolve; });
  return new Blob(['sound']);
};
await voicePage.play('first', null, { key: 'first', live: true });
audio.onended();
assert.equal(voicePage.playing, 'first', 'wait for the rest of the live voice');
const realTimer = context.setTimeout;
let voiceTick;
context.setTimeout = fn => { voiceTick = fn; };
context.document.hidden = true;
voicePage.authed = true;
voicePage.isNearBottom = () => false;
voicePage.poll();
await voiceTick();
await new Promise(resolve => setTimeout(resolve, 0));
audio.onended();
assert.equal(voicePage.playing, '');
assert.equal(voicePolls, 1, 'refresh a playing live voice even when the page is hidden');
await voiceTick();
assert.equal(voicePolls, 1, 'an idle hidden page skips history polling');
context.document.hidden = false;
context.setTimeout = realTimer;
assert.deepEqual(voiceRequests, ['/web/media?key=first&part=1', '/web/media?key=second&part=1']);
const late = voicePage.play('late');
voicePage.stopPlaying();
releaseAudio(new Blob(['stale']));
await late;
assert.equal(voicePage.playing, '', 'a cancelled request cannot start playing later');

// A call: what she says between pauses goes out as a voice message marked as a call, its reply's voice plays as it
// comes, talking over it stops it, and the call goes back to listening when it is done.
{
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  const ticks = [];
  context.setInterval = (fn) => { ticks.push(fn); return ticks.length; };
  context.clearInterval = () => {};
  let processor;
  const stopped = [];
  context.navigator = { mediaDevices: { async getUserMedia(wanted) {
    for (const name of ['echoCancellation', 'noiseSuppression', 'autoGainControl']) assert.equal(wanted.audio[name], true);
    return { getTracks: () => [{ stop() { stopped.push('track'); } }] };
  } } };
  context.window.AudioContext = class {
    constructor() { this.sampleRate = 48000; this.state = 'running'; this.destination = {}; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createScriptProcessor() { processor = { connect() {}, disconnect() {} }; return processor; }
    async close() { stopped.push('context'); }
  };
  const callPage = vm.runInContext('resident()', context);
  const nextTick = () => new Promise(resolve => setTimeout(resolve, 0));
  const notes = [];
  callPage.notify = (text) => notes.push(text);
  let config = { voice: { gap: 'off' } };
  const checks = [];
  callPage.api = async (path, options) => {
    if (path === '/web/call/turn') return new Promise((resolve, reject) => {
      assert.equal(atob(options.body.data).slice(0, 4), 'RIFF');
      checks.push({ resolve, reject, signal: options.signal });
    });
    if (path === '/web/config') return config;
    if (path.startsWith('/web/media')) return new Blob(['sound']);
    return { data: callPage.lines };
  };
  callPage.poll = () => {};
  await callPage.startCall();
  assert.equal(callPage.calling, null, 'no call while it cannot speak');
  assert.match(notes.at(-1), /还不会说话/);
  assert.deepEqual(stopped.splice(0), ['context'], 'nothing left open');
  config = { voice: { gap: null } };
  await callPage.startCall();
  assert.deepEqual(copy(callPage.calling), { phase: 'listening' });
  const chunk = (level) => ({ inputBuffer: { getChannelData: () => new Float32Array(4096).fill(level) } });
  const hear = (level, times, ms = 85) => { for (let i = 0; i < times; i++) { now += ms; processor.onaudioprocess(chunk(level)); } };
  const sent = [];
  callPage.send = (payload, shown) => { sent.push({ payload, shown }); };
  hear(0.001, 5);
  hear(0.03, 1);
  assert.equal(callPage.calling.phase, 'listening', 'one loud chunk is not talking');
  hear(0.001, 1);
  hear(0.03, 2);
  assert.equal(callPage.calling.phase, 'hearing');
  hear(0.03, 12);
  hear(0.001, 10);
  assert.equal(sent.length, 0, 'an 850 ms pause leaves a thought open');
  hear(0.001, 1);
  assert.equal(sent.length, 1, 'the pause sends what she said');
  assert.equal(sent[0].payload.call, true);
  assert.equal(atob(sent[0].payload.voice.data).slice(0, 4), 'RIFF');
  assert.ok(sent[0].shown.voice.seconds > 1);
  assert.equal(callPage.calling.phase, 'thinking');
  // A cough is not sent.
  hear(0.03, 2);
  hear(0.001, 12);
  assert.equal(sent.length, 1, 'too short to be words');
  assert.equal(callPage.calling.phase, 'thinking');
  // Its reply's voice plays as soon as it has one.
  const turnId = sent[0].payload.callTiming.turnId;
  callPage.lines = [{ id: 'live_1', role: 'assistant', kind: 'chat', pending: true, text: '嗯', callTurnId: turnId }];
  ticks[0]();
  assert.equal(callPage.calling.phase, 'thinking', 'no voice yet');
  callPage.lines = [{ id: 'live_1', role: 'assistant', kind: 'chat', pending: true, text: '嗯', callTurnId: turnId, voice: { key: 'r1' } }];
  ticks[0]();
  assert.equal(callPage.calling.phase, 'speaking');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(callPage.playing, 'r1');
  // Default half duplex blocks even loud speaker leakage during playback and for 400 ms afterwards.
  hear(0.1, 8);
  assert.equal(callPage.calling.phase, 'speaking');
  assert.equal(callPage.playing, 'r1');
  audio.onended();
  ticks[0]();
  hear(0.1, 4);
  assert.notEqual(callPage.calling.phase, 'hearing', 'the playback tail does not start an utterance');
  hear(0.1, 2);
  assert.equal(callPage.calling.phase, 'hearing');
  hear(0.1, 8);
  hear(0.001, 11);
  assert.equal(sent.length, 2);
  callPage.endCall();
  assert.equal(callPage.calling, null);

  // The opt-in restores loud interruption while leaving quiet echo below that threshold.
  config = { voice: { gap: null, callBargeIn: true } };
  await callPage.startCall();
  hear(0.06, 10);
  hear(0.001, 11);
  const other = sent.at(-1).payload.callTiming.turnId;
  callPage.lines = [{ id: 'live_2', role: 'assistant', kind: 'chat', callTurnId: other, voice: { key: 'r2', live: true } }];
  ticks.at(-1)();
  await new Promise((resolve) => setTimeout(resolve, 0));
  hear(0.025, 5);
  assert.equal(callPage.calling.phase, 'speaking', 'quiet leakage cannot interrupt');
  hear(0.04, 2);
  assert.equal(callPage.calling.phase, 'speaking', 'a brief sound cannot interrupt');
  hear(0.025, 1);
  hear(0.04, 3);
  assert.equal(callPage.calling.phase, 'speaking', 'the loud samples must be consecutive');
  hear(0.04, 1);
  assert.equal(callPage.calling.phase, 'hearing');
  assert.equal(callPage.playing, '', 'about 340 ms of softer speech interrupts');
  hear(0.04, 6);
  hear(0.001, 11);
  assert.equal(sent.length, 4);
  assert.equal(sent.at(-1).payload.callTiming.overlapped, true);
  callPage.endCall();
  assert.deepEqual(stopped, ['track', 'context', 'track', 'context'], 'each call lets go of its microphone');

  config = { voice: { gap: null, smartTurn: true } };
  await callPage.startCall();
  hear(0.04, 8);
  hear(0.001, 5);
  assert.equal(checks.length, 0);
  hear(0.001, 1);
  assert.equal(checks.length, 1, 'probe near 500 ms without submitting');
  assert.equal(sent.length, 4);
  checks[0].resolve({ complete: false });
  await nextTick();
  hear(0.001, 25);
  assert.equal(sent.length, 4, 'an unfinished thought is held past 900 ms');
  hear(0.04, 3);
  hear(0.001, 6);
  checks[1].resolve({ complete: false });
  await nextTick();
  hear(0.001, 29);
  assert.equal(sent.length, 4, 'the new pause gets its own deadline');
  hear(0.001, 1);
  assert.equal(sent.length, 5, 'the 3 second cap submits the utterance');
  hear(0.04, 8);
  hear(0.001, 6);
  const stale = checks[2];
  hear(0.035, 3);
  stale.resolve({ complete: true });
  await nextTick();
  assert.equal(stale.signal.aborted, true);
  assert.equal(sent.length, 5, 'a stale positive result cannot cut off resumed speech');
  hear(0.001, 6);
  checks[3].resolve({ complete: true });
  await nextTick();
  assert.equal(sent.length, 6, 'confirmed completion submits without waiting for the fallback');
  for (const [fail, count] of [[check => check.resolve({ fallback: true }), 6], [check => check.reject(new Error('unavailable')), 7]]) {
    hear(0.04, 8);
    hear(0.001, 6);
    fail(checks.at(-1));
    await nextTick();
    hear(0.001, 4);
    assert.equal(sent.length, count);
    hear(0.001, 1);
    assert.equal(sent.length, count + 1, 'missing decision uses the 900 ms pause');
  }
  assert.equal(sent.at(-1).payload.callTiming.overlapped, false);

  const BrowserURL = context.URL;
  const appended = [];
  let media;
  let source;
  let providerFinished = false;
  let plays = 0;
  const streamedKey = 'b'.repeat(32);
  const played = [];
  context.window.ManagedMediaSource = class extends EventTarget {
    static isTypeSupported(type) { return type === 'audio/mpeg'; }
    constructor() { super(); media = this; }
    addSourceBuffer(type) {
      assert.equal(type, 'audio/mpeg');
      const buffer = new EventTarget();
      buffer.appendBuffer = bytes => {
        appended.push([...bytes]);
        queueMicrotask(() => buffer.dispatchEvent(new Event('updateend')));
      };
      return buffer;
    }
    endOfStream() { this.ended = true; }
  };
  context.URL = class extends BrowserURL {
    static createObjectURL(value) { return value === media ? 'blob:live' : BrowserURL.createObjectURL(value); }
  };
  Object.defineProperty(audio, 'src', { configurable: true, set(url) {
    if (url === 'blob:live') queueMicrotask(() => media.dispatchEvent(new Event('sourceopen')));
  } });
  audio.play = async () => {
    assert.equal(audio.disableRemotePlayback, true);
    assert.equal(providerFinished, false, 'play is called while the provider still has audio to send');
    plays++;
  };
  callPage.api = async (path, options) => {
    if (path === '/web/call/timing') { played.push(options.body); return { ok: true }; }
    assert.equal(path, `/web/media?key=${streamedKey}&part=1`);
    assert.equal(options.stream, true);
    return { body: new ReadableStream({ start(controller) { source = controller; } }) };
  };
  const streaming = callPage.play(streamedKey, null, { key: streamedKey, live: true }, 'streamed-turn');
  await nextTick();
  source.enqueue(Uint8Array.of(73, 68, 51, 4));
  await nextTick();
  assert.deepEqual(appended, [[73, 68, 51, 4]]);
  assert.equal(plays, 1);
  assert.equal(played[0].key, streamedKey);
  assert.equal(played[0].turnId, 'streamed-turn');
  assert.equal(media.ended, undefined);
  providerFinished = true;
  source.enqueue(Uint8Array.of(5, 6));
  source.close();
  await streaming;
  assert.deepEqual(appended, [[73, 68, 51, 4], [5, 6]]);
  assert.equal(media.ended, true);
  callPage.endCall();
  delete audio.src;
  delete context.window.ManagedMediaSource;
  context.URL = BrowserURL;

  const activity = [];
  callPage.api = async (path, options) => {
    if (path === '/web/call/timing') {
      activity.push(copy(options.body));
      return { ok: true };
    }
    assert.equal(path, '/web/config');
    return { voice: { gap: null } };
  };
  const pending = [];
  callPage.send = (payload) => new Promise((resolve) => pending.push({ ...payload.callTiming, resolve }));
  const say = () => { hear(0.04, 8); hear(0.001, 11); return pending.at(-1); };
  const heard = (id, turn) => ({ id, role: 'user', kind: 'chat', via: 'web', callTurnId: turn.turnId });
  const reply = (id, turn) => ({ id, role: 'assistant', kind: 'chat', callTurnId: turn.turnId, voice: { key: id } });
  const followed = [];
  callPage.play = async (key, url, voice, turnId) => { followed.push([key, turnId]); };

  await callPage.startCall();
  callPage.lines = [];
  const first = say();
  assert.deepEqual(activity, [], 'the first sentence does not hold an earlier burst');
  hear(0.04, 2);
  assert.deepEqual(activity.at(-1), { callId: first.callId, speaking: true });
  hear(0.001, 11);
  assert.equal(pending.length, 1, 'the cough was discarded');
  assert.deepEqual(activity.splice(0), [{ callId: first.callId, speaking: true }, { callId: first.callId, speaking: false }]);
  const second = say();
  assert.notEqual(first.turnId, second.turnId);
  assert.deepEqual(activity, [{ callId: first.callId, speaking: true }]);
  first.resolve({ status: 'aborted' });
  await nextTick();
  callPage.lines = [heard('voice-1', first), heard('voice-2', second), reply('cancelled', first)];
  callPage.chatTurn = { requestId: 'merged-reply' };
  callPage.followCall();
  assert.deepEqual(followed, []);
  callPage.lines.push(reply('merged', second));
  callPage.followCall();
  assert.deepEqual(followed, [['merged', second.turnId]]);
  second.resolve({ status: 'completed' });
  callPage.endCall();

  await callPage.startCall();
  callPage.lines = [];
  const original = say();
  callPage.lines = [heard('voice-3', original)];
  assert.equal(callPage.outbox.length, 0, 'the original user row is already visible');
  activity.length = 0;
  const echo = say();
  echo.resolve({ status: 'echo_dropped' });
  await nextTick();
  assert.deepEqual(activity, [{ callId: original.callId, speaking: true }, { callId: original.callId, speaking: false }]);
  assert.equal(callPage.calling.phase, 'thinking');
  callPage.followCall();
  callPage.lines.push(reply('original', original));
  callPage.followCall();
  assert.deepEqual(followed.at(-1), ['original', original.turnId]);
  original.resolve({ status: 'completed' });
  callPage.endCall();
  Date.now = realNow;
  delete context.navigator;
  delete context.window.AudioContext;
  console.log('PASS a call: sends what she says between pauses, plays the reply, stops when talked over, listens again');
}

// A reply with several voice messages exposes each of them, and the translation button caches by audio key.
{
  const multi = vm.runInContext('resident()', context);
  const line = { id: 'm4', role: 'assistant', kind: 'chat', text: '', voices: [
    { key: 'v1', seconds: 1, text: 'こんにちは' },
    { key: 'v2', seconds: 2, text: '二番目' },
    { key: 'v3', seconds: 3, text: '三番目' },
    { key: 'v4', seconds: 4, text: '四番目' }
  ] };
  assert.deepEqual(copy(multi.voicesOf(line)).map(voice => voice.key), ['v1', 'v2', 'v3', 'v4']);
  assert.deepEqual(copy(multi.voicesOf({ voice: line.voices[0] })).map(voice => voice.key), ['v1'], 'older single-voice lines still render');
  assert.equal(multi.canTranslate(line, line.voices[0]), true);
  assert.equal(multi.canTranslate(line, { key: 'v5', seconds: 1 }), false, 'no words, no translation button');
  const sent = { ...line, text: '补发文字', voices: [line.voices[0], { key: 'v6', seconds: 1 }] };
  assert.equal(multi.canTranslate(sent, sent.voices[1]), false, 'of several voices, one without its own words has no button');
  assert.equal(multi.canTranslate(sent, sent.voices[0]), true);
  const readOut = { id: 'm5', role: 'assistant', kind: 'chat', text: '念出来的话', voices: [{ key: 'v7', seconds: 1 }] };
  assert.equal(multi.canTranslate(readOut, readOut.voices[0]), true, 'a single read-out still translates the message text');
  const calls = [];
  multi.api = async (path, options) => { calls.push([path, options]); return { translation: '第二条' }; };
  multi.resettle = () => {};
  await multi.translateVoice(line, line.voices[1]);
  assert.deepEqual(copy(calls), [['/web/voice/translate', { method: 'POST', body: { id: 'm4', key: 'v2' } }]]);
  assert.equal(multi.translationOf(line.voices[1]), '第二条');
  await multi.translateVoice(line, line.voices[1]);
  assert.equal(calls.length, 1, 'a translated voice is not translated again');

  // A refresh that replaces the lines while the model works: the translation still shows on the new voice object.
  let answer;
  multi.api = async () => new Promise(resolve => { answer = resolve; });
  const asked = multi.translateVoice(line, line.voices[2]);
  assert.equal(multi.translating.v3, true, 'the button shows it is working');
  const fresh = { key: 'v3', seconds: 3, text: '三番目' };
  answer({ translation: '第三条' });
  await asked;
  assert.equal(multi.translationOf(fresh), '第三条', 'a voice from a later refresh keeps the translation');
  assert.equal(multi.translating.v3, undefined);

  // A failure, or an answer without a translation, is said in a notice rather than doing nothing.
  const notices = [];
  multi.notify = message => notices.push(message);
  multi.api = async () => { throw new Error('翻译失败：模型 90 秒内没有译完，请再试一次'); };
  await multi.translateVoice(line, line.voices[3]);
  multi.api = async () => ({});
  await multi.translateVoice(line, line.voices[3]);
  assert.deepEqual(notices, ['翻译失败：模型 90 秒内没有译完，请再试一次', '没有拿到译文，请再试一次']);
  assert.equal(multi.translationOf(line.voices[3]), '');
  assert.equal(multi.translating.v4, undefined, 'the button can be pressed again');
}

// The 译 button: not disabled before a translation starts, disabled while one is under way, and a click asks for one.
// Alpine 3.14.9's bind turns an undefined result from an expression containing a dot into "" (see its bind
// directive), and "" still sets a boolean attribute such as disabled — so a bare translating[key] lookup,
// undefined while idle, would disable the button for good. Replay that conversion on the real expressions.
{
  const buttons = [...html.matchAll(/<button class="translate"[^>]*>/g)].map(match => match[0]);
  assert.equal(buttons.length, 2, 'one 译 button for a multi-voice line, one for a single-voice line');
  assert.deepEqual(buttons.map(button => button.match(/@click="([^"]*)"/)[1]).sort(),
    ['translateVoice(row.line, row.line.voice)', 'translateVoice(row.line, voice)'], 'both buttons ask for a translation on click');
  const disabledOf = (button, translatePage, row, voice) => {
    const expression = button.match(/:disabled="([^"]*)"/)[1];
    let value = new Function('translating', 'voice', 'row', `return (${expression});`)(translatePage.translating, voice, row);
    if (value === undefined && expression.includes('.')) value = '';
    return ![null, undefined, false].includes(value);
  };
  const translatePage = vm.runInContext('resident()', context);
  const voice = { key: 'tv1', seconds: 1, text: 'Hello there' };
  const line = { id: 'mt1', role: 'assistant', kind: 'chat', text: 'Hello there', voice };
  const row = { line };
  assert.equal(translatePage.canTranslate(line, voice), true, 'a voice with words and no translation can be translated');
  assert.equal(translatePage.translationOf(voice), '', 'and has no translation yet');
  assert.deepEqual(buttons.map(button => disabledOf(button, translatePage, row, voice)), [false, false],
    'neither 译 button is disabled before a translation starts');
  const calls = [];
  let answer;
  translatePage.api = (path, options) => { calls.push([path, options]); return new Promise(resolve => { answer = resolve; }); };
  translatePage.resettle = () => {};
  translatePage.notify = () => { throw new Error('a translation under way should not be reported as failed'); };
  const asking = translatePage.translateVoice(line, voice);
  assert.deepEqual(copy(calls), [['/web/voice/translate', { method: 'POST', body: { id: 'mt1', key: 'tv1' } }]],
    'clicking 译 sends the translation request');
  assert.deepEqual(buttons.map(button => disabledOf(button, translatePage, row, voice)), [true, true],
    'both 译 buttons are disabled while the translation is under way');
  answer({ translation: '你好' });
  await asking;
  assert.equal(translatePage.translationOf(voice), '你好');
  assert.deepEqual(buttons.map(button => disabledOf(button, translatePage, row, voice)), [false, false],
    'and neither is disabled once it is done');
  console.log('PASS 译 button: enabled with words and no translation, a click sends /web/voice/translate, disabled only while it runs');
}

// A file a reply handed over (make_file): fetched by its key, on a page of its own; back closes it.
assert.ok(html.includes('@click="openChatFile(f)"'), 'a file card under the reply');
page.closeFile();
files['计划.md'] = '# 计划';
page.api = async (path, options) => {
  fetched.push(path);
  assert.ok(options && options.bytes);
  return new TextEncoder().encode(files['计划.md']);
};
page.openChatFile({ key: 'a'.repeat(32), name: '计划.md', size: 8 });
assert.equal(page.view, 'file');
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(fetched.at(-1), '/web/file?key=' + 'a'.repeat(32));
assert.deepEqual([page.fileView.path, page.fileView.kind, page.fileView.text], ['计划.md', 'markdown', '# 计划']);
page.goBack();
assert.deepEqual([page.view, page.fileView.path, page.fileView.key], ['chat', '', '']);
page.closeFile();
assert.equal(page.fileView.path, '');
assert.equal(page.backText(), '回到聊天');

// The same native PDF preview opens a user's attachment and a PDF from the resident.
assert.match(html, /@click="openChatFile\(f, true\)" :disabled="!f.key"/);
assert.match(html, /<iframe class="file-page" :src="fileView.url"[^>]+title="PDF 预览"/);
const pdf = new TextEncoder().encode('%PDF-1.7');
page.api = async (path, options) => { fetched.push(path); assert.ok(options.bytes); return pdf; };
for (const attached of [true, false]) {
  await page.openChatFile({ key: 'b'.repeat(32), name: '报告.pdf', size: pdf.length }, attached);
  assert.equal(page.fileView.kind, 'pdf');
  assert.equal(fetched.at(-1), '/web/file?key=' + 'b'.repeat(32));
  assert.equal((await (await fetch(page.fileView.url)).blob()).type, 'application/pdf');
  page.goBack();
}
const downloads = [];
const saveFile = page.saveFile;
page.saveFile = (file) => downloads.push(file);
for (const name of ['报告.docx', '笔记.txt']) await page.openChatFile({ key: 'c'.repeat(32), name, size: 10 }, true);
assert.deepEqual(downloads.map((file) => file.path), ['报告.docx', '笔记.txt']);
assert.equal(page.view, 'chat');
page.saveFile = saveFile;

// Inline Markdown contributes its displayed characters to a reading anchor.
const { markdownText } = await import('../../public/markdown.js');
assert.equal(markdownText('这段有**斜线**和[链接](https://r.example)。'), '这段有斜线和链接。');
assert.match(html, /@click="saveReadingNote\(\)"/);
assert.match(html, /x-text="note\.note"/);

page.view = 'thread';
assert.equal(page.backText(), '回到线程');
page.view = 'chat';
console.log('PASS threads: files come as bytes and show as text, a picture, or a page in a sandboxed frame');
