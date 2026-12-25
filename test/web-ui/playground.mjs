import assert from 'node:assert/strict';
import vm from 'node:vm';
import { page, copy, context } from './harness.mjs';
import { headersOf } from '../support/public-files.mjs';

page.notify = () => {};
page.config = { fields: [{}] };
// Play packages are MCP servers: they are on that page, and the playground is only what is kept in it.
page.mcp = { servers: [{ name: 'demo' }] };
page.playground = {
  packages: [
    { id: 'rainholm', name: '世界尽头线', enabled: false, state: 'off', tools: [], notes: 3, moments: 1 },
    { id: 'coread', name: '共读室', enabled: true, state: 'ready', tools: ['list_books', 'read_book'], notes: 0, moments: 0 }
  ],
  max: 8
};
assert.equal(page.rowText('mcp'), '');
assert.ok(!page.sectionNeeds('mcp'));
assert.equal(page.playgroundText(page.playground.packages[0]), '已关闭 · 3 条记录');
assert.equal(page.playgroundText(page.playground.packages[1]), '2 个工具 · 0 条记录');
page.playground.packages[1].state = 'failed';
assert.ok(page.sectionNeeds('mcp'));
assert.match(page.playgroundText(page.playground.packages[1]), /连接失败/);
console.log('PASS play packages show with the MCP servers, and the playground says how many works it has');

// Install: a pasted manifest wins; a repository is the other way; bad JSON is refused before any call.
const calls = [];
page.playground = { packages: [], max: 8 };
page.playgroundDraft = { repo: '', commit: '', key: 'k1', manifest: '{"format":"aelios-playground/1","id":"x"}' };
page.api = async (path, options) => {
  calls.push([path, options]);
  return { package: { id: 'x' }, packages: [{ id: 'x' }] };
};
await page.installPlayground();
assert.equal(calls[0][0], '/web/playground/install');
assert.deepEqual(copy(calls[0][1].body), { key: 'k1', manifest: { format: 'aelios-playground/1', id: 'x' } });
assert.deepEqual(copy(page.playground.packages), [{ id: 'x' }]);
assert.deepEqual(copy(page.playgroundDraft), { repo: '', commit: '', key: '', manifest: '' });

page.playgroundDraft = { repo: '', commit: '', key: '', manifest: '{not json' };
await page.installPlayground();
assert.equal(page.playgroundError, '清单不是有效的 JSON');
assert.equal(calls.length, 1, 'no request was made');

page.playgroundDraft = { repo: 'https://github.com/meowmana/coread', commit: '38c5345', key: '', manifest: '' };
await page.installPlayground();
assert.deepEqual(copy(calls[1][1].body), { key: '', repo: 'https://github.com/meowmana/coread', commit: '38c5345' });
console.log('PASS installing takes a pasted manifest or a repository, and bad JSON never leaves the page');

// Toggle updates the one package in place.
page.playground = { packages: [{ id: 'x', name: 'X', enabled: false, state: 'off', tools: [], notes: 0, moments: 0 }], max: 8 };
page.api = async (path, options) => {
  assert.equal(path, '/web/playground/toggle');
  assert.deepEqual(copy(options.body), { id: 'x', on: true });
  return { package: { ...page.playground.packages[0], enabled: true, state: 'ready', tools: ['opening'] } };
};
await page.togglePlayground(page.playground.packages[0]);
assert.equal(page.playground.packages[0].enabled, true);
assert.deepEqual(copy(page.playground.packages[0].tools), ['opening']);
console.log('PASS toggling updates that package in place');

// Uninstall: mementos load first, only the ticked ones are kept, and the read-back is shown.
page.playground = { packages: [{ id: 'x', name: 'X', enabled: true, state: 'ready', tools: [], notes: 2, moments: 1 }], max: 8 };
const uninstall = [];
page.api = async (path, options) => {
  if (path.startsWith('/web/playground/mementos')) {
    return { package: { id: 'x', name: 'X' }, notes: [{ id: 'n1', kind: 'moment', content: '签字' }, { id: 'n2', kind: 'event', content: 'next_stop()' }] };
  }
  if (path === '/web/playground/uninstall') {
    uninstall.push(copy(options.body));
    return { removed: true, kept: 1, cleanup: null, remaining: { notes: 0, tools: 0, packages: 0 } };
  }
  if (path === '/web/playground') return { packages: [], max: 8 };
  throw new Error('unexpected ' + path);
};
await page.openUninstall(page.playground.packages[0]);
assert.equal(page.playgroundOpen, 'x');
assert.equal(page.playgroundMementos.notes.length, 2);
page.playgroundMementos.keep.n1 = true;
await page.uninstallPlayground(page.playground.packages[0], true);
assert.deepEqual(uninstall, [{ id: 'x', keep: ['n1'] }]);
assert.equal(page.playgroundOpen, '');
assert.equal(page.playgroundResult, '已卸载，1 条记录已存入长期记忆');
assert.deepEqual(copy(page.playground.packages), []);
console.log('PASS uninstall keeps only the ticked mementos, and says when something was left behind');

// ---- the works ----
const kept = [];
page.notify = (text) => kept.push(text);
page.identity = { name: '小满', avatar: null };
page.worksLoaded = true;
page.works = [{ id: 'w_000000000001', name: '五子棋', icon: '⚫', version: 2, origins: ['file:k1'], maker: 'resident', saved: 1, about: '' }];
const whole = '<!doctype html>\n<html><head><title>小 &amp; 店</title></head><body>\n\n</body></html>';
const line = {
  id: 'm1', role: 'assistant', text: '写好啦\n\n```html\n' + whole + '\n```\n\n开一局？\n\n```js\nlet a = 1;\n```',
  files: [{ key: 'k1', name: 'gomoku.html', size: 9 }, { key: 'k2', name: 'plan.md', size: 9 }],
  activity: [
    { type: 'tool', id: 't1', name: 'playground', state: 'output-available', input: '{"action":"edit"}', output: '{"id":"w_000000000001","name":"旧名字","version":2}' },
    { type: 'tool', id: 't2', name: 'playground', state: 'output-available', input: '{"action":"list"}', output: '{"works":[]}' },
    { type: 'tool', id: 't3', name: 'playground', state: 'output-available', input: '{}', output: '{"id":"w_00000000dead","name":"删掉了的","version":1}' }
  ]
};
assert.deepEqual(copy(page.playCards(line)).map(({ name, sub, work }) => [name, sub, work ?? null]), [
  ['五子棋', '已更新到第 2 版', 'w_000000000001'], ['五子棋', '已在游乐园', 'w_000000000001'], ['小 & 店', '可添加到游乐园', null]
]);
assert.deepEqual(copy(page.bubblesOf(line)).map((bubble) => bubble.text), ['写好啦', '开一局？', '```js\nlet a = 1;\n```'], 'a whole page is a card, other code stays in the words');
const writing = { id: 'm2', role: 'assistant', pending: true, text: '等我写\n```html\n<!doctype html>\n<html><body>' };
assert.equal(page.playCards(writing)[0].writing, true);
assert.deepEqual(copy(page.bubblesOf(writing)).map((bubble) => bubble.text), ['等我写']);
assert.deepEqual(copy(page.playCards({ id: 'm3', role: 'user', text: line.text })), [], 'what the user pasted is left as it is');
console.log('PASS a page the resident made, sent as a file or wrote into the chat is a card');

// Kept: a page goes as it is, one of the same name is asked about, and then it opens.
const adds = [];
const opened = [];
page.openGame = async (id) => { opened.push(id); };
let same = { id: 'w_000000000001', name: '小 & 店' };
page.api = async (path, options = {}) => {
  adds.push([path, options.raw ? await options.raw.text() : copy(options.body ?? null)]);
  if (same) { const answer = { same }; same = null; return answer; }
  return { work: { id: 'w_000000000002', origins: [] }, works: page.works, plays: { used: 0, limit: 100 } };
};
const { Blob: had, URLSearchParams: hadToo } = context;
context.Blob = Blob;
context.URLSearchParams = URLSearchParams;
await page.playCard(page.playCards(line)[2]);
assert.equal(adds[0][0], '/web/works/add?origin=chat%3Am1%3A0');
assert.equal(adds[0][1], whole);
assert.equal(page.park.same.name, '小 & 店');
assert.deepEqual(opened, []);
page.api = async (path, options = {}) => { adds.push([path]); return { work: { id: 'w_000000000001', origins: [] }, works: page.works }; };
await page.keepSame(true);
assert.match(adds.at(-1)[0], /replace=w_000000000001/);
assert.deepEqual(opened, ['w_000000000001']);
await page.keepFile({ key: 'k9', path: 'a.html' });
assert.equal(adds.at(-1)[0], '/web/works/add');
console.log('PASS keeping a page sends it as it is and asks when the name is taken');

// Written by another AI: the prompt goes out with the guide in it, and what comes back is found in whatever was copied.
page.api = async (path) => { assert.equal(path, '/web/works/guide'); return { guide: '# 指南' }; };
Object.assign(page.park, { same: null, idea: '', error: '', busy: '' });
page.configSection = 'playground';
await page.addHere();
assert.deepEqual([page.sectionAdd, page.park.guided], [true, true]);
const copied = [];
const hadNavigator = context.navigator;
context.navigator = { clipboard: { writeText: async (text) => { copied.push(text); } } };
await page.copyPrompt();
page.park.idea = ' 两个人轮流画画猜词 ';
await page.copyPrompt();
assert.equal(page.park.prompt, '');
context.navigator = {};
await page.copyPrompt();
assert.equal(page.park.prompt, copied[1], 'where nothing can be copied for them, they can copy it themselves');
context.navigator = hadNavigator;
assert.match(copied[0], /先问我两三句/);
assert.match(copied[1], /我想玩的：两个人轮流画画猜词\n/);
assert.doesNotMatch(copied[1], /先问我/);
for (const text of copied) { assert.ok(text.endsWith('# 指南')); assert.ok(!text.includes(page.identity.name), 'nothing of the resident goes out'); }
const brought = [];
page.api = async (path, options) => { brought.push([path, await options.raw.text()]); return { work: { id: 'w_000000000003', origins: [] }, works: page.works }; };
const paste = async (value) => { const target = { value }; await page.pastePage({ target }); return target.value; };
const words = '好的，这是你要的页面，直接存成文件就能玩：';
for (const text of [whole, words + '\n\n```html\n' + whole + '\n```\n\n要改就跟我说。', words + '\nhtml\nCopy code\n' + whole + '\n\n要改就跟我说。']) {
  assert.equal(await paste(text), '', 'the box is free again');
  assert.deepEqual(brought.pop(), ['/web/works/add?', whole]);
}
const fenced = whole.replace('<body>', '<body><script>const md = `\n```\nx\n```\n`;</script>');
await paste('```html\n' + fenced + '\n```');
assert.equal(brought.pop()[1], fenced, 'a fence inside the page does not cut it');
assert.equal(await paste('还在打字'), '还在打字');
await paste(words + whole.slice(0, -8));
assert.match(page.park.error, /内容不完整/);
await paste(words.repeat(4));
assert.match(page.park.error, /未识别到网页代码/);
assert.deepEqual(brought, []);
console.log('PASS the prompt for another AI carries the guide, and a page is found in what was copied back');

// The window: which classes the shell gets, and what goes along with a message.
page.authed = true;
page.view = 'chat';
page.game = { id: 'w_000000000001', mode: 'split', chat: false, version: 1 };
page.gameSide = false;
const on = () => Object.entries(page.gameClass()).filter(([, value]) => value).map(([name]) => name);
assert.deepEqual(on(), ['with-game', 'game-over']);
page.gameSide = true;
page.game.mode = 'fill';
page.game.chat = true;
assert.deepEqual(on(), ['with-game', 'game-fill', 'game-chat', 'game-side']);
page.view = 'config';
assert.deepEqual(on(), []);
page.view = 'chat';
page.tookWorks({ works: page.works });
assert.equal(page.game.newer, true, 'the resident changed it: the window offers the new version');
page.tookWorks({ works: [] });
assert.equal(page.game, null, 'a removed work closes');
console.log('PASS the window follows where the page is and what happens to its work');

// Closed: the resident is asked for its note only when it may play.
const closes = [];
kept.length = 0;
const answers = [{ writing: true }];
page.api = async (path, options) => { closes.push([path, copy(options.body)]); return answers.shift(); };
let act;
page.notify = (text, offered) => { kept.push(text); act = offered; };
const close = async (play = 'on') => { page.game = { id: 'w_000000000001', mode: 'split', play }; await page.closeGame(); assert.equal(page.game, null); };
for (const play of ['off', 'on']) await close(play);
assert.deepEqual(closes, [['/web/works/close', { id: 'w_000000000001' }]]);
assert.deepEqual([kept, act.label], [['小满正在写这一局的小结'], '取消']);
// Whichever the server took it for, a game or a look, the other is one tap away; nothing is offered after that.
for (const [answer, label, then, note, said] of [
  [{ writing: true }, '取消', { writing: false, dropped: true }, false, '已取消'],
  [{ writing: true }, '取消', { writing: false, dropped: false }, false, '小结已写入聊天'],
  [{ writing: false, short: true }, '写小结', { writing: true }, true, '小满正在写这一局的小结'],
  [{ writing: false, short: true }, '写小结', { writing: false }, true, '无法写小结']
]) {
  answers.push(answer, then);
  await close();
  assert.equal(act.label, label);
  await act.run();
  assert.deepEqual(closes.at(-1), ['/web/works/close', { id: 'w_000000000001', note }]);
  assert.deepEqual([kept.at(-1), act ?? null], [said, null]);
}
// Open again by the time the answer comes: nothing is offered for a window that is there.
kept.length = 0;
answers.push({ writing: true });
page.game = { id: 'w_000000000001', mode: 'split', play: 'on' };
const closing = page.closeGame();
page.game = { id: 'w_000000000001', mode: 'split', play: 'on' };
await closing;
assert.deepEqual(kept, []);
page.game = null;
answers.push({ writing: false });
await close();
assert.deepEqual(kept, [], 'nothing happened in it: nothing is said');
const hadLines = page.lines;
const at = new Date(2026, 11, 24, 20, 33).getTime();
page.lines = [
  { id: 'a', role: 'assistant', kind: 'chat', text: '来', at: at - 1, via: 'web' },
  { id: 'played_1', role: 'assistant', kind: 'played', text: '我赢了', at, via: null, played: { name: '五子棋', icon: '⚫', from: at - 23 * 60_000, to: at } }
];
assert.deepEqual(copy(page.rows()).map((row) => row.type), ['day', 'line', 'played']);
assert.equal(page.playedWhen(page.lines[1]), '20:10 – 20:33');
assert.deepEqual([page.takeBackable(page.lines[0]), page.takeBackable(page.lines[1])], [false, true]);
page.lines = hadLines;
console.log('PASS a game put away leaves a card in the chat, which can be deleted while it is the last thing there');

// The document: the policy and the host come before anything the page wrote, whatever it begins with.
const make = vm.runInContext('playgroundDocument', context);
const boot = { run: 'r1', saves: { k: '"</script><b>\u2028"' }, theme: { name: 'dark', colours: {} }, limits: {} };
const made = make('\uFEFF<!-- hi -->\n<!DOCTYPE html>\n<html lang="zh"><head><title>x</title></head></html>', boot, ['cdn.example.com']);
assert.ok(made.startsWith('<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\';'));
assert.ok(made.includes("connect-src data: blob: https://cdn.example.com wss://cdn.example.com;"));
assert.equal(made.match(/<\/script>/g).length, 1, 'what is saved cannot end the script');
const lines = Number(/"lines":(\d+)/.exec(made)[1]);
assert.equal(made.split('\n')[lines + 2], '<html lang="zh"><head><title>x</title></head></html>', 'a line of an error is a line of the page');
assert.ok(make('<canvas></canvas>', boot, []).startsWith('<meta charset'), 'a page without a doctype stays without one');
assert.equal(headersOf('/')['content-security-policy'], 'frame-src blob:', 'a frame can never go to an address');
console.log('PASS the frame gets its policy first, and nothing it saved can break out of the script');
page.works = [];
page.worksLoaded = false;
// The scenarios after this one run without them.
Object.assign(context, { Blob: had, URLSearchParams: hadToo });
