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
  context.navigator = { mediaDevices: { async getUserMedia(wanted) { assert.equal(wanted.audio.echoCancellation, true); return { getTracks: () => [{ stop() { stopped.push('track'); } }] }; } } };
  context.window.AudioContext = class {
    constructor() { this.sampleRate = 48000; this.state = 'running'; this.destination = {}; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createScriptProcessor() { processor = { connect() {}, disconnect() {} }; return processor; }
    async close() { stopped.push('context'); }
  };
  const callPage = vm.runInContext('resident()', context);
  const notes = [];
  callPage.notify = (text) => notes.push(text);
  let config = { voice: { gap: 'off' } };
  callPage.api = async (path) => {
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
  hear(0.001, 9);
  assert.equal(sent.length, 0, 'a short breath is not the end');
  hear(0.001, 3);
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
  callPage.lines = [{ id: 'live_1', role: 'assistant', kind: 'chat', pending: true, text: '嗯' }];
  ticks[0]();
  assert.equal(callPage.calling.phase, 'thinking', 'no voice yet');
  callPage.lines = [{ id: 'live_1', role: 'assistant', kind: 'chat', pending: true, text: '嗯', voice: { key: 'r1', live: true } }];
  ticks[0]();
  assert.equal(callPage.calling.phase, 'speaking');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(callPage.playing, 'r1');
  // Quiet talk under its voice is the speaker's echo; talking clearly over it stops it.
  hear(0.04, 5);
  assert.equal(callPage.calling.phase, 'speaking');
  hear(0.1, 3);
  assert.equal(callPage.calling.phase, 'hearing');
  assert.equal(callPage.playing, '', 'stopped for her');
  hear(0.1, 12);
  hear(0.001, 12);
  assert.equal(sent.length, 2);
  // The saved reply shares the played voice's key: not played again, and the call listens once the turn is done.
  callPage.lines = [{ id: 'saved_1', role: 'assistant', kind: 'chat', text: '嗯', voice: { key: 'r1' } }];
  callPage.chatTurn = null;
  callPage.sending = 0;
  ticks[0]();
  assert.equal(callPage.calling.phase, 'listening');
  assert.equal(callPage.playing, '');
  callPage.endCall();
  assert.equal(callPage.calling, null);
  assert.deepEqual(stopped, ['track', 'context'], 'the microphone is let go');
  Date.now = realNow;
  delete context.navigator;
  delete context.window.AudioContext;
  console.log('PASS a call: sends what she says between pauses, plays the reply, stops when talked over, listens again');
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
