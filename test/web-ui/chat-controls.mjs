import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { html, resized, context, copy } from "./harness.mjs";

// Alarms it set show as cards: still there (with how it repeats), or gone.
const ring = vm.runInContext('testPage()', context);
ring.alarms = { on: true, limit: 10, alarms: [{ id: 'a_1', note: '叫她起床', next: '10-26 周一 09:00', when: '每天 09:00', edit: 'time', date: '', time: '09:00' }] };
const setAlarm = (id, output) => ({ type: 'tool', id, name: 'set_alarm', input: '{}', output: JSON.stringify(output), state: 'output-available' });
const cards = ring.alarmCardsOf({ activity: [setAlarm('x', { id: 'a_1', note: '叫她起床', rings: '明天 09:00', repeat: 'every day' }), setAlarm('y', { id: 'a_2', note: '喝水', rings: '15:00' }), { type: 'tool', id: 'z', name: 'set_alarm', input: '{}', output: 'not json', state: 'output-available' }] });
assert.deepEqual(copy(cards.map((card) => [card.id, card.rings, card.when, card.alive])), [['a_1', '10-26 周一 09:00', '每天 09:00', true], ['a_2', '15:00', '一次', false]]);
assert.equal(ring.nextAlarm(), '1 个 · 下次 10-26 周一 09:00');
ring.editAlarm(cards[0].alarm);
assert.deepEqual(copy([ring.alarmEdit.open, ring.alarmEdit.id, ring.alarmEdit.kind, ring.alarmEdit.time]), [true, 'a_1', 'time', '09:00']);
console.log('PASS alarms it set are cards in the chat, alive or gone, and can be moved from there');

// Notifications are offered once in the chat, where the browser can have them, and not again after 以后再说.
const asker = vm.runInContext('testPage()', context);
asker.lines = [1, 2, 3].map((n) => ({ id: 'l' + n, role: 'user', text: 'x', kind: 'chat', via: 'web', at: n }));
Object.assign(asker.push, { supported: true, on: false, ios: false, standalone: false, asked: '' });
assert.equal(asker.pushInvite(), true);
asker.miniApp = true;
assert.equal(asker.pushInvite(), false, 'not inside Telegram');
asker.miniApp = false;
asker.push.ios = true;
assert.equal(asker.pushInvite(), false, 'on iPhone only once it is on the home screen');
asker.push.standalone = true;
assert.equal(asker.pushInvite(), true);
asker.dismissPush();
assert.equal(asker.pushInvite(), false);
assert.ok(readFileSync('public/sw.js', 'utf8').includes("addEventListener('push'"));
console.log('PASS notifications are offered once, only where they can work');

// The conversation keeps to its bottom while she is there: new lines, however tall, the keyboard or the + panel
// making it shorter, a sticker loading. Scrolled up, it stays where she reads, and opening a fold does not pull it.
const scroller = vm.runInContext('testPage()', context);
const listeners = {};
const stream = { scrollHeight: 2000, scrollTop: 1400, clientHeight: 600, addEventListener(name, fn) { listeners[name] = fn; } };
scroller.$refs = { stream };
scroller.authed = true;
for (const name of ['loadModel', 'loadAlarms', 'loadTasks']) scroller[name] = async () => {};
let served = [{ id: 'a', role: 'assistant', text: '早', kind: 'chat', via: 'web', at: 1 }];
// New lines make the conversation taller once Alpine has drawn them.
let grow = 0;
scroller.$nextTick = (fn) => { stream.scrollHeight += grow; grow = 0; fn(); };
scroller.api = async () => { grow = 900; return { data: served }; };
await scroller.refresh();
assert.equal(stream.scrollTop, stream.scrollHeight, 'at the bottom, it follows a line taller than the margin');
scroller.watchStream();
assert.equal(resized.length, 1);
assert.ok(listeners.load && listeners.loadeddata, 'pictures and stickers that load are followed too');
stream.clientHeight = 300;
stream.scrollTop = 1800;
resized[0]();
assert.equal(stream.scrollTop, stream.scrollHeight, 'the keyboard opens: still the last line above the box');
stream.scrollHeight += 200;
listeners.load();
assert.equal(stream.scrollTop, stream.scrollHeight, 'a sticker loads: still at the bottom');
stream.scrollTop = 500;
scroller.onScroll();
assert.equal(scroller.nearBottom, false);
served = [...served, { id: 'b', role: 'assistant', text: '在吗', kind: 'chat', via: 'web', at: 2 }];
await scroller.refresh();
stream.scrollHeight += grow; // drawn all the same
grow = 0;
assert.deepEqual([stream.scrollTop, scroller.unseen], [500, 1], 'scrolled up: it stays, and counts what came');
resized[0]();
listeners.load();
assert.equal(stream.scrollTop, 500, 'the keyboard or a picture does not pull her down');
stream.scrollTop = stream.scrollHeight - stream.clientHeight;
scroller.onScroll();
assert.equal(scroller.nearBottom, true);
stream.scrollHeight += 800;
scroller.toggleBusy('b');
assert.equal(scroller.nearBottom, false, 'opening a fold at the bottom moves the bottom away');
resized[0]();
assert.equal(stream.scrollTop, stream.scrollHeight - 800 - stream.clientHeight, 'so what she opened stays in view');
console.log('PASS the conversation keeps to its bottom while she is there (new lines, the keyboard, a sticker loading), and stays put when she has scrolled up or opened a fold');

// + opens what it can do, the smiley the stickers, with no tabs between them; the same button again closes it.
const panelPage = vm.runInContext('testPage()', context);
let stickerLoads = 0;
panelPage.loadStickerList = () => { stickerLoads += 1; };
panelPage.togglePanel('tools');
assert.deepEqual([panelPage.panel, panelPage.panelTab], ['open', 'tools']);
panelPage.togglePanel('stickers');
assert.deepEqual([panelPage.panel, panelPage.panelTab, stickerLoads], ['open', 'stickers', 1], 'the smiley switches to the stickers');
panelPage.togglePanel('stickers');
assert.equal(panelPage.panel, '', 'and closes them');
panelPage.togglePanel();
assert.equal(panelPage.panelTab, 'tools');
panelPage.togglePanel('tools');
assert.equal(panelPage.panel, '');
assert.ok(!html.includes('class="tabs"'), 'no 功能 / 表情包 tabs');
assert.ok(html.includes(`@click="togglePanel('tools')"`) && html.includes(`@click="togglePanel('stickers')"`));
console.log('PASS + opens what it can do and the smiley the stickers, without tabs');
