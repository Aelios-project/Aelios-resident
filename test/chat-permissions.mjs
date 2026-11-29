// Shared approval state, chat rendering, and the permission-report push trigger.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';
import { build } from 'esbuild';

const bundled = await build({
  stdin: { contents: `
    export { MachineService } from './src/resident/machine-service.ts';
    export { TaskStore } from './src/cloud-tasks.ts';
    export { chatPermissions } from './src/chat-permissions.ts';
  `, resolveDir: process.cwd() },
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const { MachineService, TaskStore, chatPermissions } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`
);

async function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const sql = (strings, ...values) => {
    const statement = db.prepare(strings.join('?'));
    if (statement.columns().length) return statement.all(...values);
    statement.run(...values);
    return [];
  };
  const tasks = new TaskStore(sql);
  const pushes = [];
  const host = new MachineService({
    sql, quietSql: sql, atomic: (operation) => operation(), tasks: () => tasks,
    pushEnabled: () => true, name: () => 'Synthetic resident',
    push: async (message) => { pushes.push(message); }
  });
  const { body: { token } } = await host.machineRegister({ label: 'Synthetic runner' }, true);
  await host.machineRequest(token, 'heartbeat', {});
  const { task } = tasks.add({ title: 'Synthetic approval', job: 'Run a command', execution: 'machine' });
  host.enqueue(task, 'job', 'Run a command');
  const { body: { work } } = await host.machineRequest(token, 'poll', { claimKey: 'ck_aaaaaaaa' });
  const report = { workId: work.workId, token: work.token, id: 'p_0123456789', state: 'held', title: 'Run command', kind: 'other', detail: 'example --check' };
  return { host, token, report, pushes };
}

await test('a live approval appears in chat and pushes once on the held report', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.host.machineRequest(f.token, 'permission', f.report)).status, 200);
  const cards = chatPermissions(f.host.webWaiting().items);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].detail, 'example --check');
  assert.equal(f.pushes.length, 1);
  assert.equal(f.pushes[0].tag, 'permission');
  await f.host.machineRequest(f.token, 'permission', f.report);
  assert.equal(f.pushes.length, 1, 'repeat reports do not push again');
  const bad = { ...f.report, token: 'invalid' };
  assert.equal((await f.host.machineRequest(f.token, 'permission', bad)).status, 409);
  assert.equal(f.pushes.length, 1);
});

await test('answering in Waiting or closing on the desktop clears the shared chat projection', async (t) => {
  for (const settle of ['allow', 'deny', 'desktop']) {
    const f = await fixture(t);
    await f.host.machineRequest(f.token, 'permission', f.report);
    if (settle === 'desktop') await f.host.machineRequest(f.token, 'permission', { workId: f.report.workId, token: f.report.token, id: f.report.id, state: 'closed' });
    else assert.ok(!('error' in f.host.webWaitingPermission(f.report.id, settle === 'allow')));
    assert.deepEqual(chatPermissions(f.host.webWaiting().items), [], settle);
    assert.deepEqual(f.host.webWaiting().items, [], settle);
  }
});

function page() {
  const context = vm.createContext({ document: { documentElement: { dataset: {} } }, localStorage: { getItem() { return ''; }, setItem() {}, removeItem() {} }, window: {}, console, Date, setTimeout, clearTimeout });
  for (const path of ['public/app.js', 'public/waiting.js', 'public/chat-permissions.js']) vm.runInContext(readFileSync(path, 'utf8'), context);
  return vm.runInContext('resident()', context);
}
const item = { id: 't:perm:p_0123456789', kind: 'permission', perm: 'p_0123456789', detail: '<script>unsafe</script>' };
await test('same-version polling synchronizes cards and clears decisions made elsewhere', () => {
  const p = page();
  p.took({ same: true, rev: '1', permissions: [item] });
  assert.equal(p.rows().filter((row) => row.type === 'permission').length, 1);
  const question = { id: 't:ask:q', kind: 'ask', askKind: 'question', thread: 't', options: ['A'] };
  p.took({ same: true, rev: '1', permissions: [], waiting: { items: [question], open: 1, unread: {} } });
  assert.equal(p.rows().filter((row) => row.type === 'permission').length, 0);
  assert.equal(p.waitList.items.length, 1, 'a remaining question survives the permission closure');
  assert.equal(p.waitList.items[0].id, question.id);
});
await test('typed receipt approvals appear in chat and route both decisions to the original task', async () => {
  const approval = { id: 't:ask:a', kind: 'ask', askKind: 'permission', task: 'original-task', options: [] };
  assert.equal(chatPermissions([approval, { ...approval, askKind: 'question' }]).length, 1);
  for (const allow of [true, false]) {
    const p = page();
    p.syncChatPermissions({ permissions: [approval] });
    const calls = [];
    p.api = async (route, options) => { calls.push([route, options]); return { items: [], open: 0, unread: {} }; };
    p.refresh = async () => p.took({ same: true, permissions: [] });
    await p.answerChatPermission(approval, allow);
    assert.equal(calls[0][0], '/web/task/choose');
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0][1].body)), { id: 'original-task', text: allow ? '允许' : '拒绝' });
    assert.equal(p.chatPermissions.length, 0);
  }
});

await test('chat Allow and Deny use the shared authenticated endpoint and refresh both projections', async () => {
  for (const allow of [true, false]) {
    const p = page();
    p.syncChatPermissions({ permissions: [item] });
    const calls = [];
    p.api = async (route, options) => { calls.push([route, options]); return { items: [], open: 0, unread: {} }; };
    p.refresh = async () => p.took({ same: true, permissions: [] });
    await p.answerChatPermission(item, allow);
    assert.equal(calls[0][0], '/web/waiting/permission');
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0][1].body)), { id: item.perm, allow });
    assert.equal(p.chatPermissions.length, 0);
    assert.equal(p.waitList.items.length, 0);
  }
  const html = readFileSync('public/index.html', 'utf8');
  assert.ok(html.includes('x-text="row.permission.detail"'), 'command is rendered as text');
  assert.ok(html.includes(':disabled="Boolean(choosing)"'), 'double decisions are disabled');
});
