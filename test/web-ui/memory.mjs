import assert from 'node:assert/strict';
import vm from 'node:vm';
import { context, copy, html } from './harness.mjs';

// 长期记忆 (public/app/memory.js): three lists, one of them opened, and answers that come late.
const settle = () => new Promise((done) => setImmediate(done));
const originalConfirm = context.confirm;
const all = (items, more = {}) => ({ ready: true, items, next: null, ...more });
const one = (id, text = id) => ({ id, text, date: '2026-12-28T10:00:00Z', seen: '1', sourced: false });
const FIELDS = [{ key: 'AELIOS_URL', kind: 'text', value: 'https://a.example', fromWorker: '' }, { key: 'AELIOS_NAMESPACE', kind: 'text', value: '', fromWorker: '' }];
/** Every request waits in `asked` until the test answers it. */
const fresh = (more = {}) => {
  const page = vm.runInContext('testPage()', context);
  const asked = [];
  page.check = async () => {};
  page.clearVoicePlayback = () => {};
  page.config.fields = copy(FIELDS);
  page.fillDrafts();
  Object.assign(page, { authed: true, aelios: true, resident: 'default', view: 'profile', homeNow: 'profile', said: [], asked, ...more });
  page.notify = (text) => page.said.push(text);
  // Which assistant it is was settled long ago, as for nearly everyone; what else that can be is further down.
  page.api = (path, options) => path === '/web/memory/link' ? Promise.resolve({ state: 'ready' }) : new Promise((resolve, reject) => asked.push({ path, body: options?.body && copy(options.body), resolve, reject }));
  return page;
};
const texts = (page) => copy(page.memoryList().items.map((item) => item.text ?? item.name));

{
  const page = fresh();
  page.openRow('aelios');
  assert.deepEqual([page.view, page.rowOf(), page.memory.ready, page.asked[0].path], ['memory', 'aelios', null, '/web/memory'], 'its row opens what is remembered');
  // Tabs tapped faster than the answers come: each answer is its own tab's.
  page.showMemoryTab('precious');
  page.showMemoryTab('notebook');
  page.showMemoryTab('memory');
  page.showMemoryTab('precious');
  assert.deepEqual(page.asked.map((ask) => ask.path), ['/web/memory', '/web/memory/precious', '/web/memory/notebook'], 'none is asked for twice');
  page.asked[2].resolve(all([{ id: 'n', name: '进度', date: '' }]));
  page.asked[0].resolve(all([one('m1'), one('m2')], { next: 'c1' }));
  await settle();
  assert.deepEqual([page.memory.ready, texts(page)], [true, []]);
  page.asked[1].resolve(all([one('p')]));
  await settle();
  assert.deepEqual(texts(page), ['p']);
  page.showMemoryTab('memory');
  assert.deepEqual([texts(page), page.asked.length], [['m1', 'm2'], 3]);
  // The next page, one of which was on the first until it was changed; tapped twice, asked for once.
  page.loadMemory('memory', true);
  page.loadMemory('memory', true);
  assert.deepEqual(page.asked.slice(3).map((ask) => ask.path), ['/web/memory?cursor=c1']);
  page.asked[3].resolve(all([one('m1'), one('m3')]));
  await settle();
  assert.deepEqual([texts(page), page.memoryList().next], [['m1', 'm2', 'm3'], null]);

  // Searched, and emptied before the answer came: the late one is not shown.
  page.searchMemory(' 雪 ');
  assert.equal(page.asked[4].path, `/web/memory?q=${encodeURIComponent('雪')}`);
  page.searchMemory('');
  page.asked[5].resolve(all([one('m1')]));
  await settle();
  page.asked[4].resolve(all([one('雪')]));
  await settle();
  assert.deepEqual([texts(page), page.memoryEmpty()], [['m1'], '暂无记忆']);
  page.searchMemory('雨');
  assert.equal(page.memoryEmpty(), '未找到相关记忆');
  page.asked[6].reject(new Error('无法连接 Aelios，请重试'));
  await settle();
  assert.deepEqual([page.memoryList().error, page.memoryList().busy], ['无法连接 Aelios，请重试', false]);
}

// Another resident's, there and back: what the first was still waiting for is nobody's.
{
  const page = fresh();
  page.openRow('aelios');
  const [late] = page.asked;
  await page.switchResident('b');
  await page.switchResident('default');
  late.resolve(all([one('旧')]));
  await settle();
  assert.deepEqual([texts(page), page.memory.ready], [[], null]);
}

// A key that cannot reach this space: no lists, and nothing kept of what was there.
{
  const page = fresh();
  page.openRow('aelios');
  page.asked[0].resolve({ ready: false, items: [], next: null });
  await settle();
  assert.equal(page.memory.ready, false);
  assert.match(html, /class="seg wide"[^>]*x-show="memoryShown\(\) && memory\.ready"/);
}

// Opened: a precious one is read only, a memory can be corrected, and what is not saved is asked about.
{
  const page = fresh();
  page.openRow('aelios');
  page.asked[0].resolve(all([one('m1', '三楼')]));
  await settle();
  page.openEntry('precious', one('p', '原话'));
  assert.deepEqual([page.memory.entry.edit, page.memory.entry.text], [false, '原话']);
  page.goBack();
  assert.deepEqual([page.view, page.memory.entry], ['memory', null], 'back to the list first');

  page.openEntry('memory', page.memoryList().items[0]);
  page.memory.entry.draft = '四楼';
  let questions = 0;
  let answer = false;
  context.confirm = () => { questions += 1; return answer; };
  page.goBack();
  page.openRow('letter');
  await page.switchResident('b');
  assert.deepEqual([questions, page.memory.entry.draft, page.view, page.resident], [3, '四楼', 'memory', 'default']);
  page.saveEntry();
  page.saveEntry();
  assert.deepEqual(page.asked.slice(1).map((ask) => ask.body), [{ kind: 'memory', id: 'm1', text: '四楼', seen: '1' }], 'tapped twice, sent once');
  page.asked[1].reject(new Error('保存失败（500），请重试'));
  await settle();
  assert.deepEqual([page.memory.entry.draft, page.memory.entry.error, page.memory.entry.busy], ['四楼', '保存失败（500），请重试', false]);
  page.saveEntry();
  page.memory.entry.draft = '四楼半';
  page.asked[2].resolve({ ...one('m1', '四楼'), seen: '2' });
  await settle();
  assert.deepEqual([page.memory.entry.draft, page.entryDirty(), texts(page)], ['四楼半', true, ['四楼']], 'typed on meanwhile');
  page.saveEntry();
  assert.equal(page.asked[3].body.seen, '2', 'over what was just saved');
  page.asked[3].resolve(one('m1', '四楼半'));
  await settle();
  assert.deepEqual([page.memory.entry, texts(page), page.said.at(-1)], [null, ['四楼半'], '已保存']);

  // Taken out: asked once, sent once, and what was made from it leaves the list too.
  page.memoryList().items.push(one('m2'), one('m3'));
  answer = true;
  page.openEntry('memory', page.memoryList().items[0]);
  const before = page.asked.length;
  page.deleteEntry();
  page.deleteEntry();
  assert.deepEqual(page.asked.slice(before).map((ask) => ask.body), [{ kind: 'memory', id: 'm1' }]);
  page.asked.at(-1).resolve({ gone: ['m1', 'm3'] });
  await settle();
  assert.deepEqual([page.memory.entry, texts(page)], [null, ['m2']]);
}

// 仅校对 goes along only when it is ticked, on a memory with sources; one changed since is said, and the list asked for again.
{
  const page = fresh();
  context.confirm = () => { throw new Error('a memory is not asked about'); };
  page.openRow('aelios');
  page.asked[0].resolve(all([{ ...one('m1', '三楼。。'), sourced: true }]));
  await settle();
  page.openEntry('memory', page.memoryList().items[0]);
  assert.deepEqual([page.memory.entry.sourced, page.memory.entry.proofread], [true, false]);
  page.memory.entry.draft = '三楼。';
  page.memory.entry.proofread = true;
  page.saveEntry();
  assert.deepEqual(page.asked[1].body, { kind: 'memory', id: 'm1', text: '三楼。', seen: '1', proofread: true });
  page.asked[1].reject(Object.assign(new Error('此记忆已在别处更新，请复制修改内容后重新打开'), { status: 409 }));
  await settle();
  assert.deepEqual([page.memory.entry.error, page.memory.entry.draft, page.asked.length, page.asked[2].path], ['此记忆已在别处更新，请复制修改内容后重新打开', '三楼。', 3, '/web/memory']);
}

// A page of the notebook is read when it is opened; one left before it came is not the next one's.
{
  const page = fresh();
  context.confirm = () => { throw new Error('nothing was changed'); };
  page.openRow('aelios');
  page.openEntry('notebook', { id: 'a', name: '甲', date: '1' });
  assert.deepEqual([page.memory.entry.loading, page.memory.entry.edit, page.entryTitle()], [true, false, '甲']);
  page.goBack();
  page.openEntry('notebook', { id: 'b', name: '乙', date: '1' });
  page.asked[2].resolve({ id: 'b', name: '乙', text: '乙文', date: '2' });
  await settle();
  page.asked[1].resolve({ id: 'a', name: '甲', text: '甲文', date: '2' });
  await settle();
  assert.deepEqual([page.memory.entry.id, page.memory.entry.draft, page.memory.entry.edit, page.memory.entry.date], ['b', '乙文', true, '2']);
}

// The resident wrote the page meanwhile: asked before it is written over, and again if it wrote once more.
{
  const page = fresh();
  page.openRow('aelios');
  page.openEntry('notebook', { id: 'a', name: '甲', date: '1' });
  page.asked[1].resolve({ id: 'a', name: '甲', text: '旧', date: '1' });
  await settle();
  page.memory.entry.draft = '我写的';
  const questions = [];
  let answer = false;
  context.confirm = (words) => { questions.push(words); return answer; };
  const changed = async (date) => {
    page.asked.at(-1).reject(Object.assign(new Error('此页在编辑期间已更新'), { status: 409 }));
    await settle();
    assert.equal(page.asked.at(-1).path, '/web/memory/page?id=a');
    page.asked.at(-1).resolve({ id: 'a', name: '甲', text: '它写的', date });
    await settle();
  };
  page.saveEntry();
  await changed('2');
  assert.deepEqual([questions, page.memory.entry.draft, page.memory.entry.busy, page.entryDirty(), page.asked.length], [['此页在编辑期间已更新，是否覆盖？'], '我写的', false, true, 4], 'no: still here, nothing sent');
  answer = true;
  page.saveEntry();
  await changed('2');
  await changed('3');
  assert.deepEqual([questions.length, page.asked.at(-1).body.seen, page.asked.at(-1).body.text], [3, '3', '我写的']);
  page.asked.at(-1).resolve({ id: 'a', name: '甲', text: '我写的', date: '4' });
  await settle();
  assert.deepEqual([page.memory.entry, page.said], [null, ['已保存']]);
}

// A page that could not be read is not deleted unseen; nor one still on its way.
{
  const page = fresh();
  context.confirm = () => { throw new Error('asked'); };
  page.openRow('aelios');
  page.openEntry('notebook', { id: 'a', name: '甲', date: '1' });
  await page.deleteEntry();
  page.asked[1].reject(new Error('无法连接 Aelios，请重试'));
  await settle();
  await page.deleteEntry();
  assert.deepEqual([page.memory.entry.error, page.entryRead(), page.asked.length], ['无法连接 Aelios，请重试', false, 2]);
  assert.match(html, /:disabled="!entryRead\(\) \|\| memory\.entry\.busy" @click="deleteEntry\(\)"/);
}

// The connection: all there is without Aelios; once it is made, what is remembered takes its place.
{
  const page = fresh({ aelios: false });
  page.openRow('aelios');
  assert.deepEqual([page.view, page.asked.length], ['memory', 0]);
  page.configDraft.AELIOS_URL = 'https://b.example';
  let questions = 0;
  context.confirm = () => { questions += 1; return false; };
  page.goBack();
  assert.deepEqual([questions, page.view], [1, 'memory'], 'an address typed and not saved is asked about');
  page.api = async (path) => path === '/web/config' ? { fields: [{ ...FIELDS[0], value: 'https://b.example' }, FIELDS[1]] } : path === '/web/check' ? { aelios: true } : path === '/web/memory/link' ? { state: 'ready' } : path === '/web/memory' ? all([one('m1')]) : {};
  page.loadLetter = async () => {};
  await page.saveConfig('AELIOS_URL', 'https://b.example');
  await settle();
  assert.deepEqual([page.aelios, page.memory.linkOpen, texts(page)], [true, false, ['m1']]);
  // Changed later, with the lines open: they stay open, and the lists are the new connection's.
  page.memory.linkOpen = true;
  page.memory.lists.precious.items = [one('p')];
  await page.saveConfig('AELIOS_NAMESPACE', '');
  assert.deepEqual([page.memory.linkOpen, page.memory.lists.precious.items.length], [true, 0]);
}
// Which assistant it is, not settled yet: nothing of another one is shown; a tap on one is all there is to it.
{
  const page = fresh();
  const links = [];
  const { api } = page;
  page.loadModel = async () => {};
  page.api = (path, options) => path === '/web/memory/link' ? new Promise((resolve, reject) => links.push({ body: options?.body && copy(options.body), resolve, reject }))
    : path === '/web/check' ? Promise.resolve({ aelios: true }) : path === '/web/config' ? Promise.resolve({ fields: [FIELDS[0], { ...FIELDS[1], value: 'work' }] }) : api(path, options);
  page.openRow('aelios');
  page.asked[0].resolve(all([one('m1')]));
  await settle();
  assert.equal(page.memoryShown(), false, 'not before it is known whose they are');
  links[0].resolve({ state: 'choose', choices: [{ slug: 'home', name: '小满' }, { slug: 'work', name: 'work' }] });
  await settle();
  assert.deepEqual([page.memoryShown(), page.linkSaid(), page.memory.choices.length], [false, '', 2]);
  page.linkMemory('work');
  page.linkMemory('');
  assert.deepEqual(links.slice(1).map((ask) => ask.body), [{ slug: 'work' }], 'tapped twice, sent once');
  links[1].reject(new Error('没有网络'));
  await settle();
  assert.deepEqual([page.memory.link, page.memory.linking, page.said.at(-1)], ['choose', false, '没有网络']);
  page.linkMemory('work');
  links[2].resolve({ state: 'ready', moved: true });
  await settle();
  links[3].resolve({ state: 'ready' });
  page.asked.at(-1).resolve(all([one('w')]));
  await settle();
  assert.deepEqual([page.memoryShown(), texts(page), page.linkSaid(), page.configDraft.AELIOS_NAMESPACE, links.length], [true, ['w'], '已连接', 'work', 4]);

  // Not finished: said beside the connection. An answer that never came hides nothing.
  page.openMemory();
  links[4].resolve({ state: 'pending' });
  await settle();
  assert.deepEqual([page.memoryShown(), page.linkSaid()], [true, '未完成']);
  page.resetMemory();
  page.openMemory();
  links[5].reject(new Error('没有网络'));
  await settle();
  assert.equal(page.memoryShown(), true);
}
// Saved, and which assistant it is not settled within the time that waits for: not said to be connected; what is found
// in the meantime is read again.
{
  const page = fresh({ aelios: false, view: 'memory' });
  let waiting = 'pending';
  let read = 0;
  const { api } = page;
  page.loadModel = page.loadLetter = async () => {};
  page.api = (path, options) => path === '/web/check' ? Promise.resolve({ aelios: true, link: waiting }) : path === '/web/config' ? Promise.resolve({ fields: options ? copy(FIELDS) : (read += 1, [FIELDS[0], { ...FIELDS[1], value: 'home' }]) })
    : path === '/web/memory/link' ? Promise.resolve({ state: 'ready' }) : api(path, options);
  const saving = page.saveConfig('AELIOS_URL', 'https://a.example');
  await saving;
  waiting = null;
  await settle();
  await settle();
  assert.deepEqual([page.said.includes('已连接'), read, page.configDraft.AELIOS_NAMESPACE, page.memory.link], [false, 1, 'home', 'ready']);
  page.aelios = false;
  await page.saveConfig('AELIOS_URL', 'https://a.example');
  assert.equal(page.said.at(-1), '已连接');
}
context.confirm = originalConfirm;
console.log('PASS 长期记忆: three lists that do not mix, one opened, corrected and taken out, and its connection');
