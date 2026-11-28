import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync('public/index.html', 'utf8');
for (const input of [
  "saveTextDraft('chat', resident, '', $event.target.value)",
  "saveTextDraft('group', '', group.id, $event.target.value)",
  "saveTextDraft('thread', resident, thread.id, $event.target.value)"
]) assert.ok(html.includes(input), `input saves its own draft: ${input}`);

const data = new Map();
let blocked = false;
const storage = {
  getItem(key) { if (blocked) throw new Error('blocked'); return data.get(key) ?? null; },
  setItem(key, value) { if (blocked) throw new Error('blocked'); data.set(key, value); },
  removeItem(key) { if (blocked) throw new Error('blocked'); data.delete(key); }
};
const context = vm.createContext({
  localStorage: storage, location: { search: '' }, URLSearchParams,
  history: { replaceState() {} }, document: { documentElement: { dataset: {} } },
  window: {}, setTimeout, clearTimeout, console
});
for (const file of ['public/group.js', 'public/attach.js', 'public/app.js']) vm.runInContext(readFileSync(file, 'utf8'), context);
function page() {
  const p = vm.runInContext('resident()', context);
  p.$refs = {};
  p.$nextTick = fn => fn();
  p.authed = true;
  p.check = async () => {};
  p.resetVoiceDesign = () => {};
  p.clearVoicePlayback = () => {};
  p.closeFile = () => {};
  p.setLetter = () => {};
  p.scrollSoon = () => {};
  p.waitingRead = () => {};
  p.loadThread = async id => { p.thread.id = id; };
  p.loadGroup = () => {};
  return p;
}
function type(p, kind, owner, id, text) {
  if (kind === 'chat') p.draft = text;
  if (kind === 'group') p.group.draft = text;
  if (kind === 'thread') p.threadDraft = text;
  p.saveTextDraft(kind, owner, id, text);
}

const p = page();
type(p, 'chat', 'default', '', '  第一行\n第二行  ');
await p.switchResident('other');
assert.equal(p.draft, '');
type(p, 'chat', 'other', '', '另一个住户');
await p.switchResident('default');
assert.equal(p.draft, '  第一行\n第二行  ');
const reopened = page();
assert.equal(reopened.loadTextDraft('chat', 'default', ''), '  第一行\n第二行  ', 'a fresh page restores the exact text');
assert.equal(reopened.loadTextDraft('chat', 'other', ''), '另一个住户');
const login = page();
login.check = vm.runInContext('resident()', context).check;
login.api = async path => path === '/web/check' ? { name: '测试' } : { data: [] };
login.took = value => value.data;
for (const name of ['loadPersona', 'loadModel', 'loadTasks', 'loadAlarms', 'loadPushState', 'loadResidents']) login[name] = async () => {};
login.poll = () => {};
await login.check('test-key');
assert.equal(login.draft, '  第一行\n第二行  ', 'logging in restores the current resident after a reload');
p.saveTextDraft('chat', 'default', '', '其他标签页修改');
assert.equal(reopened.loadTextDraft('chat', 'default', ''), '其他标签页修改', 'a fresh read sees changes from another page');
p.prefill('/handoff');
assert.equal(page().loadTextDraft('chat', 'default', ''), '/handoff', 'programmatic prefill is saved');
p.send = async () => {};
await p.sendDraft();
assert.equal(page().loadTextDraft('chat', 'default', ''), '', 'sent chat text is removed');
assert.equal(page().loadTextDraft('chat', 'other', ''), '另一个住户');

p.openGroup('g1');
type(p, 'group', '', 'g1', '群一');
p.openGroup('g2');
type(p, 'group', '', 'g2', '群二');
p.openGroup('g1');
assert.equal(p.group.draft, '群一');
p.resident = 'other';
p.openGroup('g1');
assert.equal(p.group.draft, '群一', 'a group is shared across residents');
p.residents.list = [{ id: 'default', name: '小猫' }];
p.callInGroup('default');
assert.equal(page().loadTextDraft('group', '', 'g1'), '群一 @小猫 ');
let resolveGroup;
p.api = () => new Promise(resolve => { resolveGroup = resolve; });
const groupSend = p.sayInGroup();
type(p, 'group', '', 'g1', '发送期间新写的');
resolveGroup({ line: { seq: 1 } });
await groupSend;
assert.equal(p.group.draft, '发送期间新写的');
assert.equal(page().loadTextDraft('group', '', 'g1'), '发送期间新写的', 'a late response does not erase new words');
p.api = async () => { throw new Error('offline'); };
await p.sayInGroup();
assert.equal(page().loadTextDraft('group', '', 'g1'), '发送期间新写的', 'failure retains text');
p.api = async () => ({ line: { seq: 2 } });
await p.sayInGroup();
assert.equal(page().loadTextDraft('group', '', 'g1'), '');
assert.equal(page().loadTextDraft('group', '', 'g2'), '群二');
type(p, 'group', '', 'g1', '稍后发出');
p.api = () => new Promise(resolve => { resolveGroup = resolve; });
const switchedGroupSend = p.sayInGroup();
p.openGroup('g2');
resolveGroup({ line: { seq: 3 } });
await switchedGroupSend;
assert.equal(p.group.draft, '群二', 'a late response does not change another group');
assert.equal(page().loadTextDraft('group', '', 'g1'), '');

await p.openThread('t1');
type(p, 'thread', 'other', 't1', '线程一');
await p.openThread('t2');
type(p, 'thread', 'other', 't2', '线程二');
await p.openThread('t1');
assert.equal(p.threadDraft, '线程一');
let resolveThread;
p.api = () => new Promise(resolve => { resolveThread = resolve; });
const threadSend = p.sayToThread();
await p.openThread('t2');
resolveThread({ id: 't1' });
await threadSend;
assert.equal(p.thread.id, 't2');
assert.equal(p.threadDraft, '线程二', 'late response does not change the open thread');
assert.equal(page().loadTextDraft('thread', 'other', 't1'), '');
assert.equal(page().loadTextDraft('thread', 'other', 't2'), '线程二');
await p.openThread('t1');
type(p, 'thread', 'other', 't1', '另一个住户的线程');
p.resident = 'default';
p.thread.id = '';
await p.openThread('t1');
assert.equal(p.threadDraft, '', 'thread IDs are also scoped by resident');

blocked = true;
const privatePage = page();
type(privatePage, 'chat', 'default', '', '只能放在内存');
await privatePage.switchResident('other');
await privatePage.switchResident('default');
assert.equal(privatePage.draft, '只能放在内存', 'blocked storage still allows switching in this page');
console.log('PASS text drafts: resident, group and thread isolation, restore, sends, late replies and blocked storage');
