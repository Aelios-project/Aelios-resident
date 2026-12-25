import assert from 'node:assert/strict';
import vm from 'node:vm';
import { html, context } from './harness.mjs';
import { SAY } from '../../acp-box/quota.mjs';

// What the helpers of the boxes have left, on the boxes' own page. Their row on the resident's page uses the readings
// the resident has (no box asked); only the page asks the boxes.
const MIN = 60_000;
const quotaList = () => [
  { boxId: 'b1', boxName: 'Mac', plug: 'kiro', report: { at: Date.now() - 5 * MIN, plan: 'KIRO PRO', meters: [
    { name: 'Credits', left: 40, used: 600, limit: 1000, unit: 'credits', resetsAt: Date.now() + 9 * 86400000 },
    { name: 'Event bonus', left: 83.84, used: 1616.25, limit: 10000, unit: 'credits', expiresAt: Date.now() + 86400000 }] } },
  { boxId: 'b1', boxName: 'Mac', plug: 'agy', report: { at: Date.now() - 9 * MIN, meters: [
    { name: 'Gemini Models · 7d', left: 98.6, resetsAt: Date.now() + 86400000 },
    { name: 'Gemini Models · 5h', left: 98.4, resetsAt: Date.now() + 3600000 },
    { name: 'Claude and GPT models · 7d', left: 21 },
    { name: 'Claude and GPT models · 5h', left: 3, resetsAt: Date.now() + 47 * MIN },
    { name: 'Flash · 5h', left: 1, resetsAt: Date.now() - MIN }] } },
  { boxId: 'b1', boxName: 'Mac', plug: 'claude', report: { at: Date.now() - MIN, note: SAY.claudeFrom, meters: [
    { name: '5h', left: 62, resetsAt: Date.now() + 2 * 3600000 }, { name: '7d', left: 14 }] } },
  { boxId: 'b2', boxName: 'Cloud', plug: 'claude', report: { at: Date.now(), meters: [], note: SAY.claudeNone } },
  { boxId: 'b2', boxName: 'Cloud', plug: 'agy', report: { at: Date.now(), meters: [], note: SAY.off, off: true } },
  { boxId: 'b2', boxName: 'Cloud', plug: 'kiro', report: { at: Date.now(), meters: [], error: SAY.kiroAuth } }
];

// ---- its row on the resident's page: the boxes, which say something only when a helper is running out ----
const profile = vm.runInContext('testPage()', context);
const asked = [];
profile.api = async (path) => {
  asked.push(path);
  if (path.startsWith('/web/boxes/quota')) return { quotas: quotaList(), asking: false };
  if (path === '/web/usage') return { totals: null, rows: [], more: false, keepDays: 90 };
  if (path === '/web/config') return { fields: [] };
  throw new Error('not here: ' + path);
};
assert.equal(profile.rowText('boxes'), '');
await profile.openProfile();
await new Promise((resolve) => setTimeout(resolve, 0));
const quotaAsks = asked.filter((path) => path.startsWith('/web/boxes/quota'));
assert.deepEqual(quotaAsks, ['/web/boxes/quota?ask=0'], 'the profile page reads the stored readings and asks no box');
assert.equal(profile.view, 'profile');
assert.deepEqual({ ...profile.quotaSummary() }, { text: 'Antigravity 5h 剩余 3%', level: 'out' }, 'the tightest meter of all; a window already reset does not count');
profile.boxQuota.list = quotaList().filter((item) => item.plug === 'claude');
assert.deepEqual({ ...profile.quotaSummary() }, { text: 'Claude 7d 剩余 14%', level: 'low' });
assert.equal(profile.rowText('boxes'), 'Claude 7d 剩余 14%');
assert.ok(profile.sectionNeeds('boxes'));
profile.boxQuota.list = quotaList().slice(0, 1);
assert.deepEqual({ ...profile.quotaSummary() }, { text: 'Kiro Credits 剩余 40%', level: '' });
assert.equal(profile.rowText('boxes'), '', 'plenty left: nothing to say');
profile.boxQuota = { loaded: true, list: quotaList().slice(3), asking: false };
assert.equal(profile.rowText('boxes'), '', 'readings with no number');
console.log('PASS the row of the boxes speaks up when a helper is running out, from the stored readings, and asks no box');

// ---- the page ----
const page = html.slice(html.indexOf(`x-if="configSection === 'boxes'"`), html.indexOf(`x-if="configSection === 'im'"`));
assert.match(page, /正在读取额度…/);
assert.match(page, /x-text="quotaChecked\(item\)"/, 'when it was read, so a number that does not move is not a surprise');
assert.match(page, /class="qbar" aria-hidden="true"/, 'the bar is decoration: the number is in the text');
assert.doesNotMatch(page, /刷新|refresh/i, 'no refresh button: the box keeps a reading 15 minutes');

const quota = vm.runInContext('testPage()', context);
quota.view = quota.homeNow = 'settings';
const quotaAsked = [];
quota.api = async (path) => (quotaAsked.push(path), path === '/web/boxes' ? { boxes: [] } : path === '/web/config' ? { fields: [] } : { quotas: quotaList(), asking: false });
await quota.openSection('boxes');
assert.deepEqual(quotaAsked, ['/web/boxes', '/web/boxes/quota', '/web/config'], 'only the page of the boxes asks them');
assert.deepEqual(Array.from(quota.quotaCards().map((item) => item.boxName + ' ' + item.plug)),
  ['Mac claude', 'Mac kiro', 'Mac agy', 'Cloud claude', 'Cloud kiro', 'Cloud agy'], 'by box, then Claude, Kiro, agy');
quota.goBack();
assert.equal(quota.view, 'settings', 'back to settings, where it was opened from');

const [kiro, agy, claude, noted, off, failed] = quotaList();
assert.equal(quota.plugTitle('agy'), 'Antigravity');
assert.equal(quota.meterLeft(kiro.report.meters[0]), '剩余 40%');
assert.equal(quota.meterLeft(kiro.report.meters[1]), '剩余 84%');
assert.equal(quota.meterLeft({ name: 'x', left: 4.24 }), '剩余 4.2%', 'a small number keeps its tenth');
assert.equal(quota.meterLeft({ name: 'x', left: 0 }), '剩余 0%');
assert.equal(quota.meterLeft({ name: 'x', left: null }), '未知');
assert.equal(quota.meterLeft({ name: 'x', left: null, resetsAt: Date.now() - 1000 }), '已重置', 'a window whose reset has passed');
assert.equal(quota.meterLeft({ name: 'x', left: 12, resetsAt: Date.now() - 1000 }), '已重置', 'its old percent is not shown');
assert.equal(quota.meterNumber({ name: 'x', left: 62 }), '62%');
assert.equal(quota.meterLevel({ name: 'x', left: 62 }), '');
assert.equal(quota.meterLevel({ name: 'x', left: 19.9 }), 'low');
assert.equal(quota.meterLevel({ name: 'x', left: 5 }), 'out');
assert.equal(quota.meterLevel({ name: 'x', left: 0 }), 'out');
assert.equal(quota.meterLevel({ name: 'x', left: null }), '');
assert.equal(quota.meterWidth({ name: 'x', left: 40 }), '40%');
assert.equal(quota.meterWidth({ name: 'x', left: 0.2 }), '1.5%', 'a sliver still shows');
assert.equal(quota.meterWidth({ name: 'x', left: null }), '0%');
assert.match(quota.meterDetail(kiro.report.meters[0]), /^已用 600 \/ 1000 credits · .+ 重置$/);
assert.match(quota.meterDetail(kiro.report.meters[1]), /^已用 1616.25 \/ 10000 credits · 约 \d+-\d+ 过期$/, 'Kiro counts whole days: the date is rough');
assert.equal(quota.meterDetail({ name: '5h', left: null, resetsAt: Date.now() - 1000 }), '已重置', 'a reset already passed is not shown as coming');
assert.equal(quota.meterDetail({ name: '5h', left: 40 }), '');
assert.match(quota.quotaChecked(claude), /^更新于 \d\d:\d\d$/);
console.log('PASS the quota page: one card per helper per box, left in large type, low and nearly empty marked, details and when it was read');

// agy's meters in groups, 5h before 7d; any other name stays a flat list in the order sent.
const groups = quota.meterGroups(agy.report);
assert.deepEqual(Array.from(groups.map((group) => group.title)), ['Gemini Models', 'Claude and GPT models', 'Flash']);
assert.deepEqual(Array.from(groups[0].meters.map((one) => one.label)), ['5h', '7d']);
assert.equal(groups[0].meters[0].meter.left, 98.4);
const flat = quota.meterGroups(claude.report);
assert.equal(flat.length, 1);
assert.equal(flat[0].title, '');
assert.deepEqual(Array.from(flat[0].meters.map((one) => one.label)), ['5h', '7d']);
const mixed = quota.meterGroups({ meters: [{ name: 'Weekly · ', left: 1 }, { name: 'G · 7d', left: 2 }, { name: 'Odd', left: 3 }] });
assert.deepEqual(Array.from(mixed.map((group) => group.title)), ['', 'G']);
assert.deepEqual(Array.from(mixed[0].meters.map((one) => one.label)), ['Weekly · ', 'Odd'], 'a name without the shape is not split');
assert.deepEqual(Array.from(quota.meterGroups({ meters: [] })), []);
const odd = quota.meterGroups({ meters: [{ name: 'constructor · 5h', left: 1 }, { name: '__proto__ · 7d', left: 2 }, { name: 'toString · 5h', left: 3 }] });
assert.deepEqual(Array.from(odd.map((group) => group.title)), ['constructor', '__proto__', 'toString'], 'a group named like something every object has');
console.log('PASS agy\'s meters are grouped by model group with 5h and 7d side by side; other names stay a flat list');

// What a card says besides its numbers, in Chinese.
assert.deepEqual({ ...quota.quotaState(off) }, { text: '盒子已关闭额度读取', cls: 'off' });
assert.deepEqual({ ...quota.quotaState(failed) }, { text: 'Kiro 登录无效，请检查盒子机器上的 KIRO_API_KEY', cls: 'error' });
assert.deepEqual({ ...quota.quotaState(noted) }, { text: '盒子启动后尚未使用 Claude，使用一次后显示额度', cls: 'note' });
assert.deepEqual({ ...quota.quotaState(claude) }, { text: '数据来自最近一次 Claude 回复', cls: 'note' });
assert.equal(quota.quotaState(kiro), null);
assert.deepEqual({ ...quota.quotaState({ report: { at: 1, meters: [] } }) }, { text: '暂无数据', cls: 'note' });
quota.boxQuota.asking = true;
assert.equal(quota.quotaState({ report: { at: 1, meters: [] } }).text, '正在读取…');
quota.boxQuota.asking = false;
assert.equal(quota.quotaState({ report: { at: 1, meters: [], error: 'Something new from a newer box' } }).text, 'Something new from a newer box', 'a sentence the page does not know is shown as it came');
// The table covers every fixed sentence the box can send, word for word, and only those.
const said = quota.quotaSaid;
assert.deepEqual(Object.keys(said).sort(), Object.values(SAY).sort(), 'one Chinese line for each of the box\'s sentences');
for (const word of ['constructor', 'toString', '__proto__']) assert.equal(quota.quotaSay(word), word, 'a word every object has is not looked up');
assert.equal(quota.quotaSay(''), '');
for (const [english, chinese] of Object.entries(said)) {
  assert.equal(quota.quotaSay(english), chinese);
  assert.match(chinese, /[\u4e00-\u9fff]/, english);
  assert.ok(chinese.length <= 40, 'short: ' + chinese);
}
assert.equal(quota.quotaSay(''), '');
console.log('PASS the box\'s English sentences show in Chinese; one the page does not know shows as it came');

// Asking: look again every 5 seconds while the boxes are asked, up to 12 times, and stop when the page is left.
const asking = vm.runInContext('testPage()', context);
let quotaCalls = 0;
asking.view = 'config';
asking.configSection = 'boxes';
asking.api = async () => (quotaCalls += 1, { quotas: [], asking: true });
const timers = [];
context.setTimeout = (fn, ms) => timers.push([fn, ms]);
try {
  await asking.loadQuota();
  assert.equal(asking.boxQuota.asking, true);
  assert.equal(timers.length, 1, 'the boxes being asked are looked at again');
  assert.equal(timers[0][1], 5000);
  while (timers.length) await timers.shift()[0]();
  assert.equal(quotaCalls, 13, 'a box that never finishes is given up after a few tries');
  assert.equal(asking.boxQuota.asking, false, 'and the page stops saying it is asking');
  quotaCalls = 0;
  asking.api = async () => (quotaCalls += 1, { quotas: quotaList(), asking: quotaCalls < 3 });
  await asking.loadQuota();
  while (timers.length) await timers.shift()[0]();
  assert.equal(quotaCalls, 3, 'it stops as soon as the boxes have answered');
  assert.equal(asking.boxQuota.asking, false);
  assert.equal(asking.boxQuota.list.length, 6);
  quotaCalls = 0;
  asking.api = async () => (quotaCalls += 1, { quotas: [], asking: true });
  await asking.loadQuota();
  asking.view = 'profile';
  while (timers.length) await timers.shift()[0]();
  assert.equal(quotaCalls, 1, 'leaving the page stops it');
} finally {
  context.setTimeout = setTimeout;
}
// An answer for the resident switched away from is dropped.
let release;
asking.api = () => new Promise((resolve) => { release = resolve; });
const late = asking.loadQuota(0);
asking.resetQuota();
release({ quotas: quotaList(), asking: false });
await late;
assert.deepEqual(Array.from(asking.boxQuota.list), [], 'the earlier resident\'s readings are not shown');
asking.api = async () => { throw new Error('offline'); };
await asking.loadQuota(0);
assert.equal(asking.boxQuota.asking, false);
assert.equal(asking.boxQuota.loaded, true);
console.log('PASS the quota page asks the boxes, looks again while they answer, stops when left, and drops a switched-away answer');
