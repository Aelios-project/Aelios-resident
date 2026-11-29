import assert from 'node:assert/strict';
import vm from 'node:vm';
import { html, context, copy } from "./harness.mjs";

// Saying something: the words, pictures and the line she quotes go to /web/say in one request; it shows at once and
// gives way to the server's copy. Two sent together each wait for their own copy; one that failed can be sent again.
const talk = vm.runInContext('testPage()', context);
const said = [];
let serverLines = [];
let answer = { status: 'completed' };
talk.authed = true;
for (const name of ['loadModel', 'loadAlarms', 'loadTasks']) talk[name] = async () => {};
talk.poll = () => {};
talk.api = async (path, options) => {
  if (path === '/web/messages') return { data: serverLines };
  said.push([path, options && options.body]);
  if (answer instanceof Error) throw answer;
  return answer;
};
talk.lines = [{ id: 'a0', role: 'assistant', text: '上次那只猫呢', kind: 'chat', via: 'web', at: 1 }];
talk.quote = { id: 'a0', who: 'assistant', text: '上次那只猫呢' };
talk.pics = [{ url: 'blob:one', data: 'AAAA' }];
talk.draft = '  在这儿  ';
assert.equal(talk.canSend(), true);
const first = talk.sendDraft();
assert.deepEqual(copy(said[0]), ['/web/say', { text: '在这儿', pictures: [{ data: 'AAAA' }], quote: 'a0' }]);
assert.deepEqual([talk.draft, talk.pics.length, talk.quote], ['', 0, null], 'the box is cleared');
assert.equal(talk.outbox.length, 1);
assert.deepEqual(copy([talk.outbox[0].text, talk.outbox[0].pics, talk.outbox[0].quote.id, talk.outbox[0].state]), ['在这儿', ['blob:one'], 'a0', 'sending']);
assert.deepEqual(copy(talk.rows().slice(-2).map((row) => row.type)), ['local', 'typing'], 'shown before the server has it, with the dots under it');
const second = talk.sendSticker({ key: '0123456789abcdef01234567', video: false });
assert.deepEqual(copy(said[1]), ['/web/say', { sticker: '0123456789abcdef01234567' }]);
assert.equal(talk.outbox.length, 2);
// The server has only the first so far: only the first gives way.
serverLines = [...talk.lines, { id: 'u1', role: 'user', text: '在这儿', kind: 'chat', via: 'web', at: 2, pictures: 1 }];
talk.lines = serverLines;
talk.settleOutbox();
assert.deepEqual(copy(talk.outbox.map((item) => item.payload.sticker || item.payload.text)), ['0123456789abcdef01234567']);
talk.settleOutbox();
assert.equal(talk.outbox.length, 1, 'her first line does not settle the second as well');
serverLines = [...serverLines, { id: 'u2', role: 'user', text: '', kind: 'chat', via: 'web', at: 3, stickers: [{ url: '/stickers/0123456789abcdef01234567', video: false }] }];
await Promise.all([first, second]);
assert.equal(talk.outbox.length, 0);
answer = new Error('网断了');
talk.draft = '再说一句';
await talk.sendDraft();
assert.equal(talk.outbox.length, 1);
assert.deepEqual([talk.outbox[0].state, talk.outbox[0].error], ['failed', '网断了']);
assert.equal(talk.sending, 0);
answer = { status: 'completed' };
serverLines = [...serverLines, { id: 'u3', role: 'user', text: '再说一句', kind: 'chat', via: 'web', at: 4 }];
await talk.retry(talk.outbox[0]);
assert.deepEqual(copy(said.at(-1)), ['/web/say', { text: '再说一句' }], 'sent again as it was');
assert.equal(talk.outbox.length, 0);
answer = { status: 'interrupted' };
talk.draft = '喂';
await talk.sendDraft();
assert.match(talk.outbox[0].error, /没回出来（interrupted）/, 'a reply that did not finish says so');
// A file she attaches shows as a card at once, and on the server's copy of her line (never under its replies).
answer = { status: 'completed' };
talk.docs = [{ name: '交接文档.md', size: 2048, data: 'BBBB' }];
const withFile = talk.sendDraft();
assert.deepEqual(copy(said.at(-1)), ['/web/say', { text: '', files: [{ name: '交接文档.md', data: 'BBBB' }] }]);
assert.deepEqual(copy(talk.outbox.at(-1).files), [{ name: '交接文档.md', size: 2048 }], 'the file shows before the server has it');
assert.equal(talk.docs.length, 0, 'the box is cleared');
serverLines = [...talk.lines, { id: 'u5', role: 'user', text: '', kind: 'chat', via: 'web', at: 7, attached: [{ name: '交接文档.md', size: 2048 }] }];
await withFile;
const herRow = html.slice(html.indexOf('<!-- her message -->'), html.indexOf('<!-- what she sent from here'));
const localRow = html.slice(html.indexOf('<!-- what she sent from here'), html.indexOf('<footer class="compose"'));
assert.ok(herRow.includes('x-for="(f, i) in row.line.attached || []"') && herRow.includes('x-text="f.name"'), 'her line shows its files');
assert.ok(localRow.includes('x-for="(f, i) in row.item.files"'), 'what she just sent shows its files');
assert.equal(html.match(/row\.line\.attached/g).length, 1, 'files are drawn in one place only');
console.log('PASS words, pictures, files, a quote and stickers go in one /web/say; each shows at once and gives way to its own copy; a failed one is sent again');

// Quoting from the long-press menu, and how a voice message's length reads.
talk.lines = [{ id: 'a9', role: 'assistant', text: '  好多\n话  ', kind: 'chat', via: 'web', at: 5 }, { id: 'u9', role: 'user', text: '', kind: 'chat', via: 'web', at: 6, voice: { key: null, seconds: 3 } }];
talk.identity.name = '小助手';
talk.menu = { open: true, id: 'a9' };
talk.quoteFromMenu();
assert.deepEqual(copy(talk.quote), { id: 'a9', who: 'assistant', text: ' 好多 话 ' });
assert.equal(talk.menu.open, false);
assert.equal(talk.quoteName('assistant'), '小助手');
assert.equal(talk.quoteName('user'), '你');
talk.menu = { open: true, id: 'u9' };
talk.quoteFromMenu();
assert.equal(talk.quote.text, '[语音]');
assert.equal(talk.voiceLen({ seconds: 3.4 }), '0:03');
assert.equal(talk.voiceLen({ seconds: 75 }), '1:15');
assert.equal(talk.voiceLen({ seconds: 0 }), '');
console.log('PASS a quote is a short excerpt of the line held; voice lengths read as m:ss');

// A touch can finish on the backdrop that appeared while the finger was already down.
const heldMenu = vm.runInContext('testPage()', context);
const heldBubble = { currentTarget: { getBoundingClientRect: () => ({ left: 40, top: 160, bottom: 200 }) } };
const heldLine = { id: 'held-message', role: 'user', text: 'A message' };
heldMenu.openMenu(heldBubble, heldLine);
heldMenu.dismissMenuFromBackdrop();
assert.equal(heldMenu.menu.open, true, 'events without a new backdrop press do not dismiss');
heldMenu.menu.backdropPressed = true;
heldMenu.dismissMenuFromBackdrop();
assert.equal(heldMenu.menu.open, false, 'a new press can dismiss the menu');
heldMenu.openMenu(heldBubble, heldLine);
assert.equal(heldMenu.menu.backdropPressed, false, 'a new menu starts without a backdrop press');
const menuBackdrop = html.match(/<div x-show="menu.open"[^>]*><\/div>/)[0];
assert.ok(menuBackdrop.includes('@pointerdown="menu.backdropPressed = true"'));
assert.ok(menuBackdrop.includes('@pointercancel="menu.backdropPressed = false"'));
assert.ok(menuBackdrop.includes('@click="dismissMenuFromBackdrop()"') && menuBackdrop.includes('@contextmenu.prevent="dismissMenuFromBackdrop()"'));
assert.ok(menuBackdrop.includes('@keydown.escape.window="closeMenu()"'));
console.log('PASS opening the message menu ignores its own backdrop events, and a fresh outside press can dismiss it');

// A recording becomes a 16 kHz mono WAV.
const wav = vm.runInContext('encodeWav([new Float32Array(4800).fill(0.5), new Float32Array(4800).fill(-0.5)], 48000, 16000)', context);
const view = new DataView(wav.buffer);
assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF');
assert.equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE');
assert.equal(view.getUint16(22, true), 1, 'mono');
assert.equal(view.getUint32(24, true), 16000);
assert.equal(view.getUint32(40, true), 3200 * 2, '0.2 s at 16 kHz');
assert.ok(view.getInt16(44, true) > 16000 && view.getInt16(44 + 3199 * 2, true) < -16000);
console.log('PASS a recording is made a 16 kHz mono WAV');
