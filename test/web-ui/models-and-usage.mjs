import assert from 'node:assert/strict';
import vm from 'node:vm';
import { html, context } from "./harness.mjs";

// The model picker. Without Aelios it browses the catalog the page ships with; with Aelios connected it browses
// Aelios' own model list (what can actually be picked there), falling back to the catalog when that cannot be had.
const pickerPage = (patch = {}) => {
  const picker = vm.runInContext('testPage()', context);
  picker.catalog = [
    { id: 'anthropic/claude-opus-5.5', name: 'claude-opus-5.5', provider: 'Anthropic', hosted: false, desc: 'Opus.' },
    { id: 'openai/gpt-5', name: 'gpt-5', provider: 'OpenAI', hosted: false, desc: 'GPT.' },
    { id: '@cf/zai-org/glm-4.7-flash', name: 'glm-4.7-flash', provider: 'Zhipu AI', hosted: true, desc: 'GLM.' },
    { id: 'anthropic/claude-sonnet-4.5', name: 'claude-sonnet-4.5', provider: 'Anthropic', hosted: false, desc: 'Sonnet.' },
    { id: 'openai/gpt-4o', name: 'gpt-4o', provider: 'OpenAI', hosted: false, desc: '4o.' },
    { id: '@cf/meta/llama-3.3', name: 'llama-3.3', provider: 'Meta', hosted: true, desc: 'Llama.' }
  ];
  picker.model = { model: 'openai/gpt-5', at: null, fallback: '@cf/zai-org/glm-4.7-flash', recent: [], lastUsage: null, memoryOff: false };
  return Object.assign(picker, patch);
};
// Arrays made inside the page's context have another Array; copy them out so deepEqual compares like with like.
const titles = (picker) => Array.from(picker.pickerGroups().map((group) => group.title));
const ids = (picker, title) => Array.from(picker.pickerGroups().find((group) => group.title === title)?.items.map((item) => item.id) ?? []);
const aeliosList = (items, curated = true, error = '') => ({ loaded: true, items, curated, error });
const listed = [
  { id: 'chatgpt/gpt-5', owner: 'chatgpt', main: true },
  { id: 'openrouter/openai/gpt-6.1-sol:floor', owner: 'openrouter', main: false },
  { id: 'anthropic/claude-opus-5-5', owner: 'anthropic', main: true }
];

const plain = pickerPage();
assert.equal(plain.canon('anthropic/claude-opus-5.5'), 'anthropic/claude-opus-5.5');
assert.equal(plain.canon('@cf/zai-org/glm-4.7-flash'), 'workers-ai/@cf/zai-org/glm-4.7-flash');
assert.equal(plain.canon('custom-relay/anthropic/claude-sonnet-4.5'), 'custom-relay/anthropic/claude-sonnet-4.5');
assert.equal(plain.same('anthropic/claude-opus-5.5', 'anthropic/claude-opus-5-5'), false, 'two spellings are two ids: neither is swapped for the other');
assert.equal(plain.same('@cf/zai-org/glm-4.7-flash', 'workers-ai/@cf/zai-org/glm-4.7-flash'), true);
assert.equal(plain.same('openai/gpt-5', 'openai/gpt-4'), false);
assert.equal(plain.same('', ''), false);
console.log('PASS an id is only the same id when it is the same string');

assert.equal(plain.pickerMode(), 'catalog');
assert.match(plain.pickerNote(), /没连 Aelios.*没有模型可用.*AELIOS_URL 和 AELIOS_API_KEY.*盒子/, 'without Aelios the picker says the chat has no model');
assert.deepEqual(titles(plain), ['正在用', '常用', 'Anthropic', 'OpenAI', 'Workers AI · Meta']);
assert.equal(plain.entry('anthropic/claude-opus-5-5').desc, 'Opus.', 'the catalog still describes a model spelled the other way');
assert.equal(plain.entry('anthropic/claude-opus-5-5').id, 'anthropic/claude-opus-5-5', 'and the spelling it was given is kept');
console.log('PASS without Aelios the picker browses the shipped catalog as before');

const waiting = pickerPage({ aelios: true });
assert.equal(waiting.pickerMode(), 'loading');
assert.match(waiting.pickerNote(), /正在取 Aelios/);
assert.deepEqual(titles(waiting), ['正在用'], 'no catalog flashes up while Aelios is being asked');
console.log('PASS while Aelios is being asked the picker shows what is in use, not the catalog');

const curated = pickerPage({ aelios: true, aeliosModels: aeliosList(listed), model: { ...plain.model, model: 'chatgpt/gpt-5', recent: ['openai/gpt-5'] } });
assert.equal(curated.pickerMode(), 'aelios');
assert.deepEqual(titles(curated), ['正在用', '最近用过', '常用', 'openrouter'], 'the model in use and the favourite are not listed a second time under their own provider');
assert.deepEqual(ids(curated, '常用'), ['anthropic/claude-opus-5-5'], 'a favourite Aelios lists is shown under the id Aelios lists it by');
assert.equal(curated.pickerGroups().find((group) => group.title === '常用').items[0].main, true);
assert.deepEqual(ids(curated, 'openrouter'), ['openrouter/openai/gpt-6.1-sol:floor']);
assert.equal(curated.pickerGroups().find((group) => group.title === 'openrouter').items[0].main, false, 'a model that would not remember is marked');
assert.ok(!titles(curated).some((title) => /^(Anthropic|OpenAI|Workers AI)/.test(title)), 'the shipped catalog is not browsed');
assert.match(curated.pickerNote(), /你在 Aelios 里存的模型清单/);
assert.equal(curated.entry('anthropic/claude-opus-5-5').desc, 'Opus.', 'the catalog still describes a listed model');
assert.equal(curated.entry('anthropic/claude-opus-5-5').main, true);
console.log('PASS with Aelios connected the picker browses its model list, once per model, marks the ones that would not remember');

const searching = pickerPage({ aelios: true, aeliosModels: aeliosList(listed) });
searching.picker.q = '5.5';
assert.deepEqual(ids(searching, '搜到的'), ['anthropic/claude-opus-5-5'], 'a search with dots finds a dashed version');
searching.picker.q = 'sol:floor';
assert.deepEqual(ids(searching, '搜到的'), ['openrouter/openai/gpt-6.1-sol:floor']);
searching.picker.q = 'custom-mine/tiny';
assert.deepEqual(titles(searching), ['目录里没有'], 'an id nobody lists can still be typed in');
assert.deepEqual(ids(searching, '目录里没有'), ['custom-mine/tiny']);
searching.picker.q = 'anthropic/claude-opus-5.5';
assert.equal(searching.flatPicker()[0].id, 'anthropic/claude-opus-5.5', 'a typed id comes first, exactly as typed, even when Aelios lists another spelling');
assert.deepEqual(ids(searching, '搜到的'), ['anthropic/claude-opus-5-5'], 'and the listed spelling is still there to pick');
searching.picker.q = 'anthropic/claude-opus-5-5';
assert.ok(!titles(searching).includes('目录里没有'), 'an id Aelios lists exactly is not "not listed"');
assert.equal(searching.flatPicker()[0].id, 'anthropic/claude-opus-5-5');
console.log('PASS search runs over Aelios\' list (dots or dashes), and a typed id comes first as typed');

// Cloudflare's catalog, which Aelios hands over when no list is saved, has odd entries for the same model: the nearest
// one is picked, not the first in the catalog's order.
const odd = ['anthropic/anthropic/claude-opus-5.5-fast', 'anthropic/claude-opus-5-5-fast', 'anthropic/anthropic/claude-opus-5.5',
  'anthropic/claude-opus-5-5', 'anthropic/claude-opus-5.5:batch', 'anthropic/claude-opus-5.5', 'openrouter/anthropic/claude-opus-5.5']
  .map((id) => ({ id, owner: id.split('/')[0] }));
const catalogSearch = pickerPage({ aelios: true, aeliosModels: aeliosList([...odd, ...Array.from({ length: 150 }, (_, i) => ({ id: `openrouter/vendor/filler-${i}`, owner: 'openrouter' }))], false) });
for (const [query, first] of [['claude-opus-5.5', 'anthropic/claude-opus-5.5'], ['opus 5.5', 'anthropic/claude-opus-5.5'],
  ['claude-opus-5-5', 'anthropic/claude-opus-5-5'], ['anthropic/claude-opus-5.5', 'anthropic/claude-opus-5.5']]) {
  catalogSearch.picker.q = query;
  assert.equal(catalogSearch.flatPicker()[0].id, first, query);
}
console.log('PASS in Cloudflare\'s catalog a search picks the plain id, not …-fast, …:batch or anthropic/anthropic/…');

const everything = Array.from({ length: 200 }, (_, i) => ({ id: `openrouter/vendor/model-${i}`, owner: 'openrouter' }));
const huge = pickerPage({ aelios: true, aeliosModels: aeliosList(everything, false) });
assert.deepEqual(titles(huge), ['正在用'], 'an uncurated catalog is searched, not browsed');
assert.match(huge.pickerNote(), /一共 200 个模型/);
huge.picker.q = 'model-1';
assert.equal(ids(huge, '搜到的').length, 60, 'and search shows at most 60');
const small = pickerPage({ aelios: true, aeliosModels: aeliosList(everything.slice(0, 40), false) });
assert.ok(titles(small).includes('openrouter'), 'a short list is browsed even when nobody curated it');
assert.equal(small.pickerNote(), '');
console.log('PASS an uncurated catalog of hundreds is searched rather than drawn in full');

const down = pickerPage({ aelios: true, aeliosModels: aeliosList([], false, 'Aelios answered 401') });
assert.equal(down.pickerMode(), 'catalog');
assert.match(down.pickerNote(), /没取到（Aelios answered 401）.*自带的目录/);
assert.ok(titles(down).includes('Anthropic'));
const empty = pickerPage({ aelios: true, aeliosModels: aeliosList([], false) });
assert.equal(empty.pickerMode(), 'catalog');
assert.equal(empty.pickerNote(), '');
console.log('PASS when Aelios cannot give a list the picker falls back to the shipped catalog and says why');

const loader = pickerPage({ aelios: true });
const asked = [];
loader.api = async (path) => { asked.push(path); return { aelios: true, models: listed, curated: true }; };
await loader.loadAeliosModels();
assert.deepEqual(asked, ['/web/models']);
assert.deepEqual([loader.aeliosModels.loaded, loader.aeliosModels.items.length, loader.aeliosModels.curated, loader.aeliosModels.error], [true, 3, true, '']);
loader.api = async () => { throw new Error('网页门断了'); };
await loader.loadAeliosModels();
assert.deepEqual([loader.aeliosModels.loaded, loader.aeliosModels.items.length, loader.aeliosModels.error], [true, 0, '网页门断了']);
loader.api = async (path) => ({ aelios: true, models: [], curated: false, error: 'Aelios answered 401' });
await loader.loadAeliosModels();
assert.equal(loader.aeliosModels.error, 'Aelios answered 401');
const offline = pickerPage({ aelios: false });
offline.api = async () => { throw new Error('should not be asked'); };
await offline.loadAeliosModels();
assert.equal(offline.aeliosModels.loaded, false);
console.log('PASS the list is fetched from /web/models only when Aelios is connected, and a failure is kept as a reason');

const same = pickerPage({ model: { ...plain.model, model: 'anthropic/claude-opus-5.5' } });
same.api = async () => { throw new Error('picking the model already in use must not try it again'); };
same.picker.open = true;
await same.chooseModel('anthropic/claude-opus-5.5');
assert.equal(same.picker.open, false);
const other = pickerPage({ model: { ...plain.model, model: 'anthropic/claude-opus-5.5' } });
const posted = [];
other.api = async (path, init) => { posted.push([path, init?.body?.text]); return { ...plain.model, model: init.body.text }; };
other.refresh = async () => {};
other.notify = () => {};
other.picker.open = true;
await other.chooseModel('anthropic/claude-opus-5-5');
assert.deepEqual(posted, [['/web/model', 'anthropic/claude-opus-5-5']], 'another spelling is another pick, saved exactly as picked');
console.log('PASS choosing the model in use just closes the picker; another spelling is saved as picked');


// The usage timeline: a row on the profile page opens it; three sums on top, then one row per call.
assert.ok(html.includes('<button class="li" type="button" @click="openUsage()"><span class="name">用量</span><span class="val" x-text="usageToday()"></span>'));
assert.ok(html.includes("view === 'usage'"));
const timeline = vm.runInContext('testPage()', context);
const usageAsked = [];
const usageTotals = (calls, extra = {}) => ({ calls, input: 1000, cacheRead: 9000, cacheWrite: 0, output: 500, reasoning: 100, cost: 0.0123, unpriced: 0, ...extra });
const firstRows = [
  { id: 3, at: Date.now(), model: 'anthropic/claude-opus-5-5', kind: 'chat', via: 'telegram', step: 0, input: 12, cacheRead: 30000, cacheWrite: 400, cacheWrite1h: 400, output: 250, reasoning: 80, tools: ['memory_recall'], cost: 0.0123 },
  { id: 2, at: Date.now(), model: '@cf/zai-org/glm-4.7-flash', kind: 'compress', via: '', step: 0, input: 2000, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 100, reasoning: 0, tools: [], cost: null }
];
const quotaAnswer = { asking: false, quotas: [
  { boxId: 'b1', boxName: 'Mac', plug: 'kiro', report: { at: Date.now(), plan: 'KIRO PRO', meters: [
    { name: 'Credits', left: 0, used: 1000, limit: 1000, unit: 'credits', resetsAt: Date.UTC(2027, 0, 1) },
    { name: 'Event bonus', left: 83.84, used: 1616.25, limit: 10000, unit: 'credits', expiresAt: Date.now() + 86400000 }] } },
  { boxId: 'b1', boxName: 'Mac', plug: 'claude', report: { at: Date.now(), meters: [], note: 'No Claude turn on this box since it started' } },
  { boxId: 'b2', boxName: 'Cloud', plug: 'agy', report: { at: Date.now(), meters: [], error: 'Not signed in to agy' } }
] };
timeline.api = async (path) => {
  usageAsked.push(path);
  if (path === '/web/boxes/quota') return quotaAnswer;
  return path === '/web/usage'
    ? { totals: { today: usageTotals(2), week: usageTotals(9, { unpriced: 3 }), month: usageTotals(4, { unpriced: 4, cost: 0 }) }, rows: firstRows, more: true, keepDays: 90 }
    : { totals: null, rows: [{ ...firstRows[1], id: 1 }], more: false, keepDays: 90 };
};
await timeline.openUsage();
assert.equal(timeline.view, 'usage');
assert.equal(timeline.usage.rows.length, 2);
assert.equal(timeline.totalCost(timeline.usage.totals.today), '$0.012');
assert.equal(timeline.totalCalls(timeline.usage.totals.week), '9 次');
assert.equal(timeline.unpricedText(timeline.usage.totals.week), '3 次没价格');
assert.equal(timeline.unpricedText(timeline.usage.totals.today), '');
assert.equal(timeline.unpricedText(timeline.usage.totals.month), '', 'all unpriced is said by the cost line');
assert.equal(timeline.totalCost(timeline.usage.totals.month), '没有价格');
assert.equal(timeline.hitText(timeline.usage.totals.today), '90%');
assert.equal(timeline.hitText({ input: 0, cacheRead: 0, cacheWrite: 0 }), '—');
assert.equal(timeline.totalTokens(timeline.usage.totals.today), 'in 10k · out 500');
assert.equal(timeline.kindText(firstRows[0]), '聊天 · Telegram');
assert.equal(timeline.kindText({ ...firstRows[0], via: '', kind: 'heartbeat', step: 1 }), '心跳 · 工具后');
assert.equal(timeline.kindText(firstRows[1]), '压缩网页');
assert.equal(timeline.rowNums(firstRows[0]), 'new 12 · read 30,000 · write 400 (1h) · out 250 (think 80)');
assert.equal(timeline.rowNums({ ...firstRows[0], cacheWrite1h: 0 }), 'new 12 · read 30,000 · write 400 (5m) · out 250 (think 80)');
assert.equal(timeline.rowNums({ ...firstRows[0], cacheWrite1h: 100 }), 'new 12 · read 30,000 · write 400 (1h 100) · out 250 (think 80)');
assert.equal(timeline.rowNums(firstRows[1]), 'new 2,000 · read 0 · write 0 · out 100');
assert.equal(timeline.rowNums({ ...firstRows[0], model: 'openrouter/openai/gpt-6.2-astra-pro' }), 'new 12 · read 30,000 · write 400 · out 250 (think 80)');
assert.equal(timeline.money(1.234), '$1.23');
assert.equal(timeline.money(0.00042), '$0.0004');
await timeline.moreUsage();
assert.deepEqual(usageAsked, ['/web/boxes/quota', '/web/usage', '/web/usage?before=2']);
assert.equal(timeline.usage.rows.length, 3);
assert.equal(timeline.usage.more, false);
assert.equal(timeline.backText(), '回去');
timeline.goBack();
assert.equal(timeline.view, 'profile', 'back to the profile it was opened from');
console.log('PASS the usage timeline opens from the profile, sums today, 7 and 30 days, lists each call and pages back');

// Helper quota (帮手额度): what each box's helpers have left, as the boxes last reported it.
const quotaMarkup = html.slice(html.indexOf('<div class="quota"'), html.indexOf('<template x-for="row in usage.rows"'));
assert.match(quotaMarkup, /帮手额度/);
assert.match(quotaMarkup, /x-text="quotaHead\(item\)"/);
assert.match(quotaMarkup, /x-text="meterLeft\(meter\)"/);
assert.match(quotaMarkup, /x-text="item.report.error"/);
const [credits, claude, agyRow] = timeline.boxQuota.list;
assert.equal(timeline.boxQuota.list.length, 3, 'the usage page loads the quota when it opens');
assert.equal(timeline.quotaHead(credits), 'Kiro · KIRO PRO · Mac');
assert.equal(timeline.quotaHead(agyRow), 'Antigravity · Cloud');
assert.equal(timeline.meterLeft(credits.report.meters[0]), '剩 0%');
assert.equal(timeline.meterLeft(credits.report.meters[1]), '剩 83.8%');
assert.equal(timeline.meterLeft({ name: 'x', left: null }), '不知道');
assert.equal(timeline.meterLeft({ name: 'x', left: null, resetsAt: Date.now() - 1000 }), '已重置', 'a window whose reset has passed');
assert.match(timeline.meterDetail(credits.report.meters[1]), /^用了 1616.25 \/ 10000 credits · 约 \d+-\d+ 过期$/, 'Kiro counts whole days: the date is rough');
assert.equal(timeline.meterDetail({ name: '5h', left: null, resetsAt: Date.now() - 1000 }), '', 'a reset already passed is not shown as coming');
assert.match(quotaMarkup, /x-show="item.report.off">关闭/, 'a helper whose reading is turned off on the box says so');
assert.match(timeline.meterDetail(credits.report.meters[0]), /^用了 1000 \/ 1000 credits · .+ 重置$/);
assert.match(timeline.meterDetail(credits.report.meters[1]), /^用了 1616.25 \/ 10000 credits · .+ 过期$/);
assert.equal(timeline.meterDetail({ name: '5h', left: 40 }), '');
assert.match(timeline.quotaChecked(claude), /^查于 \d\d:\d\d$/);
const asking = vm.runInContext('testPage()', context);
let quotaCalls = 0;
asking.view = 'usage';
asking.api = async () => (quotaCalls += 1, { quotas: [], asking: true });
const timers = [];
context.setTimeout = (fn) => timers.push(fn);
try {
  await asking.loadQuota();
  assert.equal(asking.boxQuota.asking, true);
  assert.equal(timers.length, 1, 'the boxes being asked are looked at again');
  while (timers.length) await timers.shift()();
  assert.equal(quotaCalls, 13, 'a box that never finishes is given up after a few tries');
  // It stops as soon as the boxes have answered.
  quotaCalls = 0;
  asking.api = async () => (quotaCalls += 1, { quotas: quotaAnswer.quotas, asking: quotaCalls < 3 });
  await asking.loadQuota();
  while (timers.length) await timers.shift()();
  assert.equal(quotaCalls, 3);
  assert.equal(asking.boxQuota.asking, false);
  assert.equal(asking.boxQuota.list.length, 3);
  // Leaving the page stops it.
  quotaCalls = 0;
  asking.api = async () => (quotaCalls += 1, { quotas: [], asking: true });
  await asking.loadQuota();
  asking.view = 'chat';
  while (timers.length) await timers.shift()();
  assert.equal(quotaCalls, 1);
} finally {
  context.setTimeout = setTimeout;
}
asking.api = async () => { throw new Error('offline'); };
await asking.loadQuota(true);
assert.deepEqual(Array.from(asking.boxQuota.list), []);
console.log('PASS the usage page shows each box helper\'s quota: plan, left, used of limit, reset or expiry, last checked, and why when unknown');
