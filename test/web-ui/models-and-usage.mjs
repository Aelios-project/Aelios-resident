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
assert.match(plain.pickerNote(), /未连接 Aelios.*「长期记忆」.*盒子/, 'without Aelios the picker says the chat has no model');
assert.deepEqual(titles(plain), ['当前使用', '常用', 'Anthropic', 'OpenAI', 'Workers AI · Meta']);
assert.equal(plain.entry('anthropic/claude-opus-5-5').desc, 'Opus.', 'the catalog still describes a model spelled the other way');
assert.equal(plain.entry('anthropic/claude-opus-5-5').id, 'anthropic/claude-opus-5-5', 'and the spelling it was given is kept');
console.log('PASS without Aelios the picker browses the shipped catalog as before');

const waiting = pickerPage({ aelios: true });
assert.equal(waiting.pickerMode(), 'loading');
assert.match(waiting.pickerNote(), /正在加载模型列表/);
assert.deepEqual(titles(waiting), ['当前使用'], 'no catalog flashes up while Aelios is being asked');
console.log('PASS while Aelios is being asked the picker shows what is in use, not the catalog');

const curated = pickerPage({ aelios: true, aeliosModels: aeliosList(listed), model: { ...plain.model, model: 'chatgpt/gpt-5', recent: ['openai/gpt-5'] } });
assert.equal(curated.pickerMode(), 'aelios');
assert.deepEqual(titles(curated), ['当前使用', '最近使用', '常用', 'openrouter'], 'the model in use and the favourite are not listed a second time under their own provider');
assert.deepEqual(ids(curated, '常用'), ['anthropic/claude-opus-5-5'], 'a favourite Aelios lists is shown under the id Aelios lists it by');
assert.equal(curated.pickerGroups().find((group) => group.title === '常用').items[0].main, true);
assert.deepEqual(ids(curated, 'openrouter'), ['openrouter/openai/gpt-6.1-sol:floor']);
assert.equal(curated.pickerGroups().find((group) => group.title === 'openrouter').items[0].main, false, 'a model that would not remember is marked');
assert.ok(!titles(curated).some((title) => /^(Anthropic|OpenAI|Workers AI)/.test(title)), 'the shipped catalog is not browsed');
assert.equal(curated.pickerNote(), '');
assert.equal(curated.entry('anthropic/claude-opus-5-5').desc, 'Opus.', 'the catalog still describes a listed model');
assert.equal(curated.entry('anthropic/claude-opus-5-5').main, true);
console.log('PASS with Aelios connected the picker browses its model list, once per model, marks the ones that would not remember');

const searching = pickerPage({ aelios: true, aeliosModels: aeliosList(listed) });
searching.picker.q = '5.5';
assert.deepEqual(ids(searching, '搜索结果'), ['anthropic/claude-opus-5-5'], 'a search with dots finds a dashed version');
searching.picker.q = 'sol:floor';
assert.deepEqual(ids(searching, '搜索结果'), ['openrouter/openai/gpt-6.1-sol:floor']);
searching.picker.q = 'custom-mine/tiny';
assert.deepEqual(titles(searching), ['自定义'], 'an id nobody lists can still be typed in');
assert.deepEqual(ids(searching, '自定义'), ['custom-mine/tiny']);
searching.picker.q = 'anthropic/claude-opus-5.5';
assert.equal(searching.flatPicker()[0].id, 'anthropic/claude-opus-5.5', 'a typed id comes first, exactly as typed, even when Aelios lists another spelling');
assert.deepEqual(ids(searching, '搜索结果'), ['anthropic/claude-opus-5-5'], 'and the listed spelling is still there to pick');
searching.picker.q = 'anthropic/claude-opus-5-5';
assert.ok(!titles(searching).includes('自定义'), 'an id Aelios lists exactly is not "not listed"');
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
assert.deepEqual(titles(huge), ['当前使用'], 'an uncurated catalog is searched, not browsed');
assert.match(huge.pickerNote(), /共 200 个模型/);
huge.picker.q = 'model-1';
assert.equal(ids(huge, '搜索结果').length, 60, 'and search shows at most 60');
const small = pickerPage({ aelios: true, aeliosModels: aeliosList(everything.slice(0, 40), false) });
assert.ok(titles(small).includes('openrouter'), 'a short list is browsed even when nobody curated it');
assert.equal(small.pickerNote(), '');
console.log('PASS an uncurated catalog of hundreds is searched rather than drawn in full');

const down = pickerPage({ aelios: true, aeliosModels: aeliosList([], false, 'Aelios answered 401') });
assert.equal(down.pickerMode(), 'catalog');
assert.match(down.pickerNote(), /加载失败（Aelios answered 401）.*内置列表/);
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

// With Aelios' main key a model picked gets memory, and what the list does not have is searched for in Aelios.
{
  const page = pickerPage({ aelios: true, resident: 'default', notify() {}, refresh: async () => {} });
  const paths = [];
  const answers = {};
  page.api = (path, init) => {
    paths.push(path);
    if (path === '/web/models') return Promise.resolve({ aelios: true, models: listed, curated: true, manage: true });
    if (path === '/web/config') return Promise.resolve({ fields: [] });
    return new Promise((resolve, reject) => { answers[init ? path : decodeURIComponent(path.split('q=')[1])] = { resolve, reject }; });
  };
  const settled = () => new Promise((resolve) => setTimeout(resolve, 330));
  await page.loadAeliosModels();
  assert.ok(page.pickerGroups().every((group) => group.items.every((item) => item.main !== false)), 'nothing is marked: it would get memory');
  const type = (q) => { page.picker.q = q; page.searchMore(); };
  for (const q of ['k', 'ki', 'kim']) type(q);
  assert.equal(page.picker.more.busy, true);
  await settled();
  type('gpt');
  await settled();
  assert.deepEqual(paths.slice(1), ['/web/models/search?q=kim', '/web/models/search?q=gpt'], 'asked once the typing stops');
  answers.gpt.resolve({ models: [{ id: 'openai/gpt-7', owner: 'openai' }, { id: 'chatgpt/gpt-5', owner: 'chatgpt' }] });
  await settled();
  answers.kim.resolve({ models: [{ id: 'moonshot/kimi-k3.2', owner: 'moonshot' }] });
  await settled();
  assert.deepEqual(titles(page), ['搜索结果', '更多模型']);
  assert.deepEqual(ids(page, '更多模型'), ['openai/gpt-7'], 'a late answer does not replace a newer one, and what the list has is there once');
  type('zzz');
  await settled();
  answers.zzz.reject(new Error('更多模型加载失败'));
  await settled();
  assert.deepEqual([page.picker.more.busy, page.picker.more.error], [false, '更多模型加载失败']);
  type('');
  assert.equal(page.picker.more.error, '');
  // The page has everything when there is no list, and another key cannot ask.
  for (const patch of [{ curated: false }, { manage: false }]) {
    const quiet = pickerPage({ aelios: true, aeliosModels: { ...aeliosList(listed), manage: true, ...patch }, api: () => assert.fail('nothing to ask') });
    quiet.picker.q = 'kimi';
    quiet.searchMore();
    assert.equal(quiet.picker.more.busy, false);
  }
  // The line on the chat page turns memory on for the model in use, once, without the picker.
  page.model = { ...plain.model, memoryOff: true, manage: true };
  assert.match(page.memoryNudge(), /点击启用/);
  const first = page.enableMemory();
  const second = page.enableMemory();
  assert.match(page.memoryNudge(), /正在启用/);
  answers['/web/model/memory'].resolve({ ...plain.model });
  await Promise.all([first, second]);
  assert.deepEqual([paths.filter((path) => path === '/web/model/memory').length, page.model.memoryOff, page.enabling, page.picker.open], [1, false, false, false]);
  let opened = 0;
  page.openPicker = () => { opened += 1; };
  page.model = { ...plain.model, memoryOff: true, manage: false };
  assert.match(page.memoryNudge(), /点击更换/);
  await page.enableMemory();
  assert.equal(opened, 1, 'with another key it opens the picker as before');
}
console.log('PASS with the main key: no marks, the rest of the catalog under 更多模型, and memory turned on for the model in use');

const same = pickerPage({ model: { ...plain.model, model: 'anthropic/claude-opus-5.5' } });
same.api = async () => { throw new Error('picking the model already in use must not try it again'); };
same.picker.open = true;
await same.chooseModel('anthropic/claude-opus-5.5');
assert.equal(same.picker.open, false);
const other = pickerPage({ model: { ...plain.model, model: 'anthropic/claude-opus-5.5' } });
const posted = [];
other.api = async (path, init) => { if (!init) return { fields: [] }; posted.push([path, init.body.text]); return { ...plain.model, model: init.body.text }; };
other.refresh = async () => {};
other.notify = () => {};
other.picker.open = true;
await other.chooseModel('anthropic/claude-opus-5-5');
assert.deepEqual(posted, [['/web/model', 'anthropic/claude-opus-5-5']], 'another spelling is another pick, saved exactly as picked');
console.log('PASS choosing the model in use just closes the picker; another spelling is saved as picked');

// A slow trial: the picker can be closed meanwhile, and either end is said on the page.
for (const [answer, said, model] of [
  [{ ...plain.model, model: 'custom-kc/slow' }, /^已切换到/, 'custom-kc/slow'],
  [{ error: '模型测试失败：90 秒内未响应，请稍后再试' }, /90 秒内未响应/, 'anthropic/claude-opus-5.5']
]) {
  const waiting = pickerPage({ model: { ...plain.model, model: 'anthropic/claude-opus-5.5' } });
  const notices = [];
  let finish;
  waiting.api = () => new Promise((resolve) => { finish = resolve; });
  waiting.refresh = async () => {};
  waiting.notify = (text) => notices.push(text);
  waiting.picker.open = true;
  const picked = waiting.chooseModel('custom-kc/slow');
  waiting.closePicker();
  assert.equal(waiting.picker.open, false, 'the picker closes while the trial runs');
  finish(answer);
  await picked;
  assert.equal(notices.length, 1);
  assert.match(notices[0], said);
  assert.equal(waiting.model.model, model, 'a failed trial changes nothing');
  assert.equal(waiting.picker.busy, '');
}
// Gone to another resident meanwhile: its picker is free, and the old trial's end says nothing there.
const moved = pickerPage({ authed: true, resident: 'default', check: async () => {}, clearVoicePlayback() {}, notify: () => assert.fail('nothing to say on the other resident') });
const trials = [];
moved.api = () => new Promise((resolve, reject) => { trials.push(reject); });
const left = moved.chooseModel('custom-kc/slow');
moved.closePicker();
await moved.switchResident('b');
assert.equal(moved.picker.busy, '', 'a switch frees the picker');
moved.picker.open = true;
const mine = moved.chooseModel('custom-kc/slow');
trials[0](new TypeError('Load failed'));
await left;
assert.deepEqual([moved.picker.busy, moved.picker.error], ['custom-kc/slow', '']);
trials[1](new Error('没额度'));
await mine;
assert.deepEqual([moved.picker.busy, moved.picker.error], ['', '没额度']);
console.log('PASS a slow trial can be left alone: the picker closes and the page says how it ended');


// The usage timeline: a row on the resident's page opens it; three sums on top, then one row per call.
assert.ok(html.includes("view === 'usage'"));
const timeline = vm.runInContext('testPage()', context);
const usageAsked = [];
const usageTotals = (calls, extra = {}) => ({ calls, input: 1000, cacheRead: 9000, cacheWrite: 0, output: 500, reasoning: 100, cost: 0.0123, unpriced: 0, ...extra });
const firstRows = [
  { id: 3, at: Date.now(), model: 'anthropic/claude-opus-5-5', kind: 'chat', via: 'telegram', step: 0, input: 12, cacheRead: 30000, cacheWrite: 400, cacheWrite1h: 400, output: 250, reasoning: 80, tools: ['memory_recall'], cost: 0.0123 },
  { id: 2, at: Date.now(), model: '@cf/zai-org/glm-4.7-flash', kind: 'compress', via: '', step: 0, input: 2000, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 100, reasoning: 0, tools: [], cost: null }
];
timeline.api = async (path) => {
  usageAsked.push(path);
  return path === '/web/usage'
    ? { totals: { today: usageTotals(2), week: usageTotals(9, { unpriced: 3 }), month: usageTotals(4, { unpriced: 4, cost: 0 }) }, rows: firstRows, more: true, keepDays: 90 }
    : { totals: null, rows: [{ ...firstRows[1], id: 1 }], more: false, keepDays: 90 };
};
timeline.homeNow = 'settings';
await timeline.openUsage();
assert.equal(timeline.view, 'usage');
assert.equal(timeline.usage.rows.length, 2);
assert.equal(timeline.totalCost(timeline.usage.totals.today), '$0.012');
assert.equal(timeline.totalCalls(timeline.usage.totals.week), '9 次');
assert.equal(timeline.unpricedText(timeline.usage.totals.week), '3 次未定价');
assert.equal(timeline.unpricedText(timeline.usage.totals.today), '');
assert.equal(timeline.unpricedText(timeline.usage.totals.month), '', 'all unpriced is said by the cost line');
assert.equal(timeline.totalCost(timeline.usage.totals.month), '未定价');
assert.equal(timeline.hitText(timeline.usage.totals.today), '90%');
assert.equal(timeline.hitText({ input: 0, cacheRead: 0, cacheWrite: 0 }), '—');
assert.equal(timeline.totalTokens(timeline.usage.totals.today), 'in 10k · out 500');
assert.equal(timeline.kindText(firstRows[0]), '聊天 · Telegram');
assert.equal(timeline.kindText({ ...firstRows[0], via: '', kind: 'heartbeat', step: 1 }), '主动联系 · 工具调用后');
assert.equal(timeline.kindText(firstRows[1]), '网页摘要');
assert.equal(timeline.rowNums(firstRows[0]), 'new 12 · read 30,000 · write 400 (1h) · out 250 (think 80)');
assert.equal(timeline.rowNums({ ...firstRows[0], cacheWrite1h: 0 }), 'new 12 · read 30,000 · write 400 (5m) · out 250 (think 80)');
assert.equal(timeline.rowNums({ ...firstRows[0], cacheWrite1h: 100 }), 'new 12 · read 30,000 · write 400 (1h 100) · out 250 (think 80)');
assert.equal(timeline.rowNums(firstRows[1]), 'new 2,000 · read 0 · write 0 · out 100');
assert.equal(timeline.rowNums({ ...firstRows[0], model: 'openrouter/openai/gpt-6.2-astra-pro' }), 'new 12 · read 30,000 · write 400 · out 250 (think 80)');
assert.equal(timeline.rowNums({ ...firstRows[0], model: 'custom-kc/k3.2-flash' }), 'new 12 · read 30,000 · write 400 · out 250 (think 80)');
assert.equal(timeline.money(1.234), '$1.23');
assert.equal(timeline.money(0.00042), '$0.0004');
await timeline.moreUsage();
assert.deepEqual(usageAsked, ['/web/usage', '/web/usage?before=2'], 'the usage page asks no box for its quota: that is its own page');
assert.equal(timeline.usage.rows.length, 3);
assert.equal(timeline.usage.more, false);
timeline.goBack();
assert.equal(timeline.view, 'settings', 'back to settings, where it was opened from');
console.log('PASS the usage timeline opens from settings, sums today, 7 and 30 days, lists each call and pages back');

// What the helpers have left is with the boxes (test/web-ui/helper-quota.mjs): nothing of it on the usage page.
const usageMarkup = html.slice(html.indexOf("<section class=\"page\" x-show=\"authed && view === 'usage'\""), html.indexOf('<!-- ===== 收藏'));
assert.ok(usageMarkup.length > 100);
assert.doesNotMatch(usageMarkup, /帮手额度|boxQuota|meterLeft/, 'the usage page lists model calls only');
console.log('PASS the usage page no longer carries the helper quota');
