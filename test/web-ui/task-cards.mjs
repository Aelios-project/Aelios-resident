import assert from 'node:assert/strict';
import vm from 'node:vm';
import { html, context, page, copy, markup, taskCard } from "./harness.mjs";

// Cloud tasks: a card under the reply that sent it, escaped, with https links only; the settings shown once it is on.
const task = { id: 't_0123456789', title: '<b>修</b>错字', status: 'done', sessionUrl: 'https://claude.ai/code/session_1', progress: '', summary: '好了"<img src=x onerror=unsafe()>',
  links: ['https://github.com/o/r/pull/7', 'javascript:unsafe()', 'http://example.com/a'], test: false };
assert.deepEqual(copy(page.taskLinks(task)), [{ url: 'https://claude.ai/code/session_1', text: '打开会话' }, { url: 'https://github.com/o/r/pull/7', text: 'r #7' }], 'https links only');
assert.deepEqual(copy(page.taskLinks({ ...task, sessionUrl: 'javascript:unsafe()', links: [] })), []);
assert.equal(page.taskStatusText('done'), '做完了');
assert.equal(page.taskNote(task), task.summary, 'the title and summary are bound as text, never as HTML');
assert.equal(page.taskNote({ ...task, status: 'working', progress: '改到一半', summary: '' }), '改到一半');
assert.equal(page.taskNote({ ...task, status: 'sent', progress: '', summary: '' }), '派出去了，等它开工');
assert.ok(markup.indexOf('<template x-for="task in row.cards"') > markup.indexOf("row.line.role === 'assistant'") && markup.indexOf('<template x-for="task in row.cards"') < markup.indexOf('<!-- her message -->'), "only under the resident's own lines");
assert.ok(taskCard.includes('@click="openThread(task.thread)" title="打开线程" aria-label="打开线程"><i class="i i-open" aria-hidden="true"></i></button>'), 'a card opens its thread, by an icon with its name');
// Every card has the same way in, whether or not the thread ran in a session elsewhere: the thread, which has the
// session and the links.
const cardActs = taskCard.slice(taskCard.indexOf('<div class="acts">\n                    <button class="icon-btn sm" type="button" x-show="!task.test" @click="openThread(task.thread)" title="打开线程" aria-label="打开线程"><i class="i i-open" aria-hidden="true"></i></button>'));
assert.ok(cardActs.length > 0);
assert.ok(!cardActs.slice(0, cardActs.indexOf('</div>')).includes('<a '), 'no link on the card itself');
// A thread that needs her: its choices are buttons, and the one she picks is said back.
assert.ok(taskCard.includes('@click="choose(task, choice)" x-text="choice"'));
assert.ok(taskCard.includes("x-text=\"'你选了：' + task.chosen\""));
const chose = [];
const chooser = vm.runInContext('testPage()', context);
chooser.notify = () => {};
chooser.poll = async () => {};
chooser.loadTasks = async () => {};
chooser.refresh = async () => {};
chooser.api = async (path, options) => { chose.push([path, options && options.body]); return { ok: true }; };
const asking = { ...task, status: 'needs_you', choices: ['用 A', '用 B'], chosen: null };
await chooser.choose(asking, '用 B');
assert.deepEqual(copy(chose), [['/web/task/choose', { id: 't_0123456789', text: '用 B' }]]);
assert.equal(asking.chosen, '用 B', 'the card shows the choice right away');
await chooser.choose(asking, '用 A');
assert.equal(chose.length, 1, 'a choice is made once');
const refused = { ...asking, chosen: null };
chooser.api = async () => { throw new Error('这张卡已经不等你选了'); };
await chooser.choose(refused, '用 A');
assert.equal(refused.chosen, null, 'a choice that did not get through can be made again');
assert.equal(chooser.sending, 0);
const taskGroup = page.CONFIG_GROUPS.find((group) => group.id === 'tasks');
const taskField = (key) => taskGroup.fields.find((field) => field.key === key);
const taskFields = (on) => [
  { key: 'CLOUD_TASKS', kind: 'choice', value: on, fromWorker: '', choices: ['on', 'off'] },
  { key: 'CLOUD_TASK_GITHUB_TOKEN', kind: 'secret', value: '', fromWorker: '', saved: false, workerHas: false },
  { key: 'CLOUD_TASK_HTTP', kind: 'choice', value: '', fromWorker: '', choices: ['on', 'off'] },
  { key: 'CLOUD_TASK_MODEL', kind: 'text', value: '', fromWorker: '' }
];
assert.deepEqual(Array.from(taskGroup.fields, (field) => field.key), ['CLOUD_TASKS', 'CLOUD_TASK_GITHUB_TOKEN', 'CLOUD_TASK_HTTP', 'CLOUD_TASK_MODEL']);
const github = { on: false, repo: '', url: '', problem: '', tokenPage: 'https://github.com/settings/tokens/new?scopes=repo,workflow&description=Aelios-resident' };
page.config = { fields: taskFields('') };
page.cloud = { on: false, configured: false, origin: 'https://r.example', github, today: 0, limit: 10, tasks: [] };
assert.equal(page.inEffect(taskField('CLOUD_TASKS')), 'off', 'off unless turned on');
assert.equal(page.shown(taskField('CLOUD_TASK_GITHUB_TOKEN')), false);
assert.equal(page.shown(taskField('CLOUD_TASK_HTTP')), false, 'calling APIs only shows with background help on');
assert.equal(page.inEffect(taskField('CLOUD_TASK_HTTP')), 'off', 'and is off unless turned on');
assert.equal(page.sectionSummary('tasks'), '关');
assert.ok(!page.sectionNeeds('tasks'));
page.config = { fields: taskFields('on') };
assert.equal(page.shown(taskField('CLOUD_TASK_GITHUB_TOKEN')), true);
assert.ok(page.sectionNeeds('tasks'), 'not known to be set up until the resident says so');
page.cloud = { ...page.cloud, on: true, configured: true, mode: 'local', today: 2 };
assert.equal(page.sectionSummary('tasks'), '自己的线程 · 24 小时内派了 2 单');
assert.ok(!page.sectionNeeds('tasks'), 'threads here need nothing more');
assert.equal(page.shown(taskField('CLOUD_TASK_HTTP')), true);
page.config.fields[2].value = 'on';
assert.equal(page.sectionSummary('tasks'), '自己的线程 · 能调 API · 24 小时内派了 2 单');
page.config.fields[2].value = '';
page.cloud = { ...page.cloud, mode: 'linux', github: { ...github, on: true, repo: 'octo/resident-hands', url: 'https://github.com/octo/resident-hands' } };
assert.equal(page.sectionSummary('tasks'), '自己的线程 + GitHub Actions · 24 小时内派了 2 单');
assert.ok(!page.sectionNeeds('tasks'));
page.cloud = { ...page.cloud, github: { ...github, on: true, problem: '这个 token 写不了工作流文件：生成时要勾上 workflow。' } };
assert.ok(page.sectionNeeds('tasks'), 'a token that could not set the repository up needs looking at');
// Plain words: one short line each, and the steps folded away.
assert.match(page.groupHint(taskGroup), /线程/);
assert.ok(!/Think|SQLite|子 agent|Harness|Cursor|Secrets|MODEL_NAME/.test(page.groupHint(taskGroup) + taskGroup.fields.map((field) => page.helpFor(field)).join('')));
assert.match(page.helpFor(taskField('CLOUD_TASK_GITHUB_TOKEN')), /可不填/);
assert.ok([page.groupHint(taskGroup), ...taskGroup.fields.map((field) => page.helpFor(field))].every((text) => text.length <= 50), 'one short line each');
assert.ok(html.includes('<summary>怎么接</summary>'), 'the how-to is folded away');
assert.ok(html.includes(':href="cloud.github.tokenPage"') && html.includes('去 GitHub 生成 token'), 'one tap to make the token, with its scopes ticked');
assert.ok(html.includes('私有仓库 <code>resident-hands</code>'));
assert.ok(!/Allow GitHub Actions to create|MODEL_BASE_URL|RESIDENT_URL|scripts\/hands\.mjs|Cursor|cursor\.com|linuxAvailable/.test(html), 'nothing to set up by hand on GitHub');
// A new GitHub token sets the repository up at once; 试一下 next to it tries GitHub Actions itself.
const githubCalls = [];
const githubPage = Object.assign(Object.create(Object.getPrototypeOf(page)), page, {
  cloudBusy: false,
  api: async (path, init) => { githubCalls.push([path, init && init.body]); return { ...page.cloud, github: { ...github, on: true, repo: 'octo/resident-hands' } }; }
});
await githubPage.setUpGitHub();
await githubPage.testTask('linux');
assert.equal(JSON.stringify(githubCalls), JSON.stringify([['/web/tasks/github', {}], ['/web/tasks/test', { execution: 'linux' }]]));
assert.equal(githubPage.cloud.github.repo, 'octo/resident-hands');
// The threads' model: offered once tasks are on; empty means Workers AI's, not the chat's.
const taskModel = taskField('CLOUD_TASK_MODEL');
assert.equal(page.shown(taskModel), true, 'the model is offered once tasks are on');
assert.equal(taskGroup.title, '后台帮忙');
assert.match(page.helpFor(taskModel), /Workers AI 的 glm-4\.7-flash/);
assert.ok(!html.includes('copilot/'));
assert.equal(page.picksFor(taskModel).join('|'), 'anthropic/claude-haiku-5.5|anthropic/claude-sonnet-5.5');
assert.equal(page.pickLabel(taskModel, 'anthropic/claude-haiku-5.5'), 'Claude Haiku（示例）');
assert.equal(page.textInEffect(taskModel), '', 'empty means Workers AI\'s glm-4.7-flash, here and on GitHub Actions');
page.config = { fields: taskFields('on').map((field) => field.key === 'CLOUD_TASK_MODEL' ? { ...field, value: 'my-provider/my-model' } : field) };
assert.equal(page.textInEffect(taskModel), 'my-provider/my-model');
assert.equal(page.linkText('https://github.com/o/r/pull/7'), 'r #7');
console.log('PASS cloud tasks: a card under the reply, escaped and https only; the settings appear once it is turned on');

// Roles: icon buttons with names, a model picked from a list or written in, saved and removed through the API.
assert.ok(html.includes('aria-label="加一个角色" title="加一个角色"') && html.includes('@click="removeRole(row.role)" aria-label="删掉" title="删掉"'));
page.model = { ...page.model, model: 'anthropic/claude-opus-5.5', recent: ['custom/my-model', 'anthropic/claude-opus-5.5'] };
page.aeliosModels = { loaded: true, curated: true, items: [{ id: 'openai/gpt-5.5' }], error: '' };
const picks = page.roleModels();
assert.deepEqual([...picks.slice(0, 3)], ['anthropic/claude-opus-5.5', 'custom/my-model', 'anthropic/claude-sonnet-5.5']);
assert.ok(picks.includes('@cf/zai-org/glm-4.7-flash') && picks.at(-1) === 'openai/gpt-5.5');
assert.equal(new Set(picks).size, picks.length, 'each once');
page.editRole({ name: 'coder', template: '改代码。', model: 'custom/my-model' });
assert.deepEqual([page.roleEdit.fresh, page.roleEdit.pick, page.roleEdit.own], [false, 'custom/my-model', '']);
page.editRole({ name: 'rev', template: 'x', model: 'anthropic/claude-sonnet-5.5', machineModel: 'claude-sonnet-4-6', family: 'anthropic' });
assert.deepEqual([page.roleEdit.pick, page.roleEdit.machineModel, page.roleEdit.family], ['anthropic/claude-sonnet-5.5', 'claude-sonnet-4-6', 'anthropic'], 'the machine model is its own field, next to the threads\' model');
page.editRole({ name: 'odd', template: 'x', model: 'someone/unlisted' });
assert.deepEqual([page.roleEdit.pick, page.roleEdit.own], ['…', 'someone/unlisted'], 'a model not in the list is shown written in');
assert.equal(page.roleModelText({ model: '' }), '线程的模型');
assert.ok(html.includes('x-show="machine.machine || roleEdit.machineModel" x-model="roleEdit.machineModel"'), 'the machine model is asked for only with a machine paired, or when the card already has one');
page.cloud = { ...page.cloud, roles: [{ name: 'coder', template: '改代码。', model: '' }] };
const roleCalls = [];
page.api = async (path, options) => {
  roleCalls.push([path, options.body]);
  return { roles: [{ name: 'coder', template: '改代码。', model: '' }, { name: 'tester', template: '跑测试。', model: 'x/own' }] };
};
// The one being edited shows its form in its place; a new one gets a row of its own at the end.
assert.equal(page.roleRows().map((row) => row.key).join('|'), 'coder');
page.editRole(page.cloud.roles[0]);
assert.deepEqual([page.editingRole(page.roleRows()[0]), page.roleRows().length], [true, 1]);
page.editRole(null);
const rows = page.roleRows();
assert.deepEqual([rows.length, page.editingRole(rows[0]), page.editingRole(rows[1])], [2, false, true]);
Object.assign(page.roleEdit, { name: 'tester', template: '跑测试。', pick: '…', own: ' x/own ', machineModel: ' gpt-5.5-codex ', family: 'openai' });
await page.saveRole();
assert.equal(JSON.stringify(roleCalls.at(-1)), JSON.stringify(['/web/tasks/roles', { name: 'tester', template: '跑测试。', model: 'x/own', machineModel: 'gpt-5.5-codex', family: 'openai' }]));
assert.equal(page.roleEdit, null);
assert.equal(page.cloud.roles.map((role) => role.name).join('|'), 'coder|tester');
page.api = async (path, options) => { roleCalls.push([path, options.body]); return { roles: [] }; };
await page.removeRole({ name: 'tester' });
assert.equal(JSON.stringify(roleCalls.at(-1)), JSON.stringify(['/web/tasks/roles/remove', { name: 'tester' }]));
assert.equal(page.cloud.roles.length, 0);
page.api = async () => { throw new Error('名字用小写英文字母开头'); };
page.editRole(null);
Object.assign(page.roleEdit, { name: '测试', template: 'x' });
await page.saveRole();
assert.equal(page.roleError, '名字用小写英文字母开头');
assert.ok(page.roleEdit, 'what she wrote stays to fix');
page.roleEdit = null;
console.log('PASS roles: icon buttons, a model from the list or written in, saved and removed');

// Recommendations are opt-in, saved individually, and never overwrite an installed name.
assert.ok(html.includes('@click="installRecommendedRole(pack)"') && html.includes('x-text="pack.template"'));
assert.ok(html.includes('recommendedRoleFull() || recommendedRoleInstalled(pack)'));
assert.ok(html.indexOf('<script src="/recommended-roles.js"></script>') < html.indexOf('<script src="/app.js"></script>'));
page.cloud = { roles: [], rolesMax: 4 };
assert.equal(page.recommendedRoleFull(), false, 'old responses without a catalog still work');
const installedPacks = [];
page.api = async (path, options) => {
  installedPacks.push([path, copy(options.body)]);
  return { roles: [...copy(page.cloud.roles), copy(options.body)] };
};
for (const name of ['full-stop', 'council', 'babysit-pr', 'file-pr']) {
  const pack = { name, template: 'Instructions for ' + name, model: '' };
  assert.equal(page.recommendedRoleInstalled(pack), false);
  await page.installRecommendedRole(pack);
  assert.equal(page.recommendedRoleInstalled(pack), true);
  assert.deepEqual(installedPacks.at(-1), ['/web/tasks/roles', pack]);
  await page.installRecommendedRole({ ...pack, template: 'Must not overwrite' });
  assert.equal(installedPacks.length, page.cloud.roles.length, 'same-name install is a no-op');
}
assert.equal(page.recommendedRoleFull(), true);
await page.installRecommendedRole({ name: 'extra', template: 'x', model: '' });
assert.equal(installedPacks.length, 4, 'the server-provided role limit applies');
page.cloud.rolesMax = 12;
page.roleEdit = { name: 'unsaved' };
await page.installRecommendedRole({ name: 'extra', template: 'x', model: '' });
assert.equal(installedPacks.length, 4, 'installing does not discard an open editor');
page.roleEdit = null;
let releaseInstall;
page.api = () => new Promise((resolve) => { releaseInstall = resolve; });
const pendingInstall = page.installRecommendedRole({ name: 'extra', template: 'x', model: '' });
assert.equal(page.roleBusy, true);
await page.installRecommendedRole({ name: 'another', template: 'x', model: '' });
releaseInstall({ roles: copy(page.cloud.roles) });
await pendingInstall;
assert.equal(page.roleBusy, false);
page.api = async () => { throw new Error('Install failed'); };
const beforeFailedInstall = copy(page.cloud.roles);
await page.installRecommendedRole({ name: 'extra', template: 'x', model: '' });
assert.equal(page.roleError, 'Install failed');
assert.deepEqual(copy(page.cloud.roles), beforeFailedInstall);
assert.equal(page.roleBusy, false);
console.log('PASS recommended roles: opt-in installs, duplicates, limits, busy and failure handling');
