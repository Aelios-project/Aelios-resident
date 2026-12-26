import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { html, markdown, code, context, page, copy, markup } from "./harness.mjs";

assert.ok(html.includes('<script src="/machine-ask-kind.js"></script>'), 'typed ask labels load on the page');
const typedAskPage = vm.runInContext('testPage()', context);
typedAskPage.thread = { loaded: true, runs: 'machine', helper: 'dsh', status: 'needs_you', tasks: [], asks: [{ kind: 'permission' }] };
assert.match(typedAskPage.threadSub(), /等待批准/);
typedAskPage.thread.asks = [{ kind: 'question' }];
assert.match(typedAskPage.threadSub(), /等待回答/);
typedAskPage.thread.asks = [{}];
assert.ok(!typedAskPage.threadSub().includes('等待批准') && !typedAskPage.threadSub().includes('等待回答'), 'missing kind retains the existing thread status');
// Nothing the model or anyone else wrote is put into the page as HTML: every message, card and tool call is bound with x-text.
assert.ok(!html.includes('x-html'), 'the page never binds HTML');
// A button with only an icon says what it does in title and aria-label.
for (const button of html.match(/<(button|a) class="icon-btn[^>]*>/g)) assert.ok(/ :?aria-label="/.test(button) && / :?title="/.test(button), button);
assert.ok(readFileSync('public/app.css', 'utf8').includes('.i-trash { --i: url("data:image/svg+xml,'), 'icons are masks in the stylesheet');
assert.ok(!code.includes('innerHTML') && !markdown.includes('innerHTML') && !markdown.includes('insertAdjacentHTML') && !markdown.includes('outerHTML'), 'the scripts never write HTML');
assert.ok(html.indexOf('<script type="module" src="/markdown.js"></script>') < html.indexOf('<script src="/app.js"></script>') && html.indexOf('<script src="/app.js"></script>') < html.indexOf('alpine-3.14.9.min.js'), 'x-markdown is there before Alpine starts');
const line = { id: 'quoted"<>', role: 'assistant', text: '答复<script>unsafe</script>', kind: 'chat', via: 'web', at: null, activity: [
  { type: 'reasoning', text: '<img src=x onerror=unsafe()>' },
  { type: 'tool', id: 'one', name: 'web_fetch', input: '{"url":"https://example.com"}', output: '# Example Domain\n</pre><script>unsafe()</script>', state: 'output-available' },
  { type: 'tool', id: 'two', name: 'memory_recall', input: '{"query":"猫"}', output: '小橘', state: 'output-available' }
] };
const said = (one) => page.busyOf(one).words.map((word) => word.say).join(' · ');
const busy = page.busyOf(line);
assert.equal(said(line), '思考过程 · 使用工具 2 次');
assert.equal(busy.live, false);
assert.deepEqual(copy(busy.items.map((item) => [item.kind, item.what || item.text, item.detail || '', item.state || ''])), [['thought', '<img src=x onerror=unsafe()>', '', ''], ['tool', '读取网页', 'https://example.com', ''], ['tool', '检索记忆', '猫', '']]);
assert.deepEqual(copy(busy.words.map((word) => [word.kind, word.n || 0])), [['thought', 0], ['tools', 2]]);
assert.deepEqual(copy(page.busyOf({ activity: [line.activity[1], line.activity[0]] }).items.map((item) => item.kind)), ['tool', 'thought'], 'in the order it went');
assert.deepEqual(copy(busy.items[1].body), [{ label: '参数', text: '{"url":"https://example.com"}' }, { label: '结果', text: '# Example Domain\n</pre><script>unsafe()</script>' }], 'the full arguments and result are kept, to be shown as text');
assert.deepEqual(copy(page.openBusy), {}, 'folded until tapped');
page.toggleBusy(line.id);
assert.equal(page.openBusy[line.id], true);
page.toggleBusy(line.id);
assert.equal(page.openBusy[line.id], false);
assert.deepEqual(copy(page.bubblesOf(line)), [{ text: '答复<script>unsafe</script>', first: true, last: true }]);
assert.equal(page.bubblesOf({ ...line, text: '一\n\n二' }).length, 2, 'a blank line starts a new bubble, as on Telegram');
for (const binding of ['x-markdown="b.text"', ':data-say="word.say"', 'x-text="item.text"', 'x-text="item.what"', 'x-text="item.detail"', 'x-text="part.text"', 'x-text="p.title"', 'x-text="taskTitle(task)"', 'x-text="taskPreview(task)"', 'x-text="row.line.text"']) {
  assert.ok(markup.includes(binding), binding + ' is bound as text');
}
console.log('PASS thoughts and tools fold into one line under the reply, counted per call, kept whole and bound as text');
assert.equal(page.busyOf({ activity: [] }), null);
const withAside = { ...line, activity: [{ type: 'aside', text: '差一点说漏嘴。' }, line.activity[1]] };
assert.equal(said(withAside), '心声 · 使用工具 1 次');
assert.equal(page.busyOf({ ...withAside, pending: true }).items[0].text, '差一点说漏嘴。');
assert.deepEqual(copy(page.bubblesOf(withAside)), copy(page.bubblesOf(line)));
for (const text of ['', ' \n']) assert.equal(page.busyOf({ activity: [{ type: 'aside', text }] }), null);
assert.equal(said({ ...line, activity: [line.activity[0]], pending: true }), '正在思考…');
assert.equal(said({ ...line, pending: true }), '思考过程 · 使用工具 2 次 · 进行中');
assert.equal(page.busyOf({ ...line, pending: true }).live, true);
assert.equal(page.busyOf({ ...line, activity: [{ type: 'reasoning', text: '' }] }), null, 'empty reasoning is not made up');
assert.equal(page.busyOf({ ...line, activity: [{ type: 'tool', id: 'x', name: 'mcp_notion_search', input: '', state: 'input-available' }] }).items[0].what, '使用工具 notion_search');
assert.equal(page.busyOf({ ...line, activity: [{ type: 'tool', id: 'x', name: 'web_search', input: '{}', state: 'output-error', output: 'no' }] }).items[0].state, '失败');
const toolOnly = { ...line, text: '', activity: [line.activity[1]] };
assert.equal(page.bubblesOf(toolOnly).length, 0);
assert.ok(page.busyOf(toolOnly), 'a tool-only reply still shows what it did');
console.log('PASS empty reasoning is not fabricated; running activity and tool-only replies render');
// The pages it read become cards, http(s) only, once each.
const pages = page.pagesOf({ activity: [
  line.activity[1],
  { ...line.activity[1], id: 'again' },
  { type: 'tool', id: 'bad', name: 'web_fetch', input: '{"url":"javascript:unsafe()"}', output: '', state: 'output-available' },
  { type: 'tool', id: 'failed', name: 'web_fetch', input: '{"url":"https://failed.example"}', output: 'nope', state: 'output-error' }
] });
assert.deepEqual(copy(pages), [{ url: 'https://example.com', host: 'example.com', title: 'Example Domain' }]);
console.log('PASS pages it read are cards with their heading, http(s) only and once each');
// The conversation as rows: a day line, a line above what it wrote unasked, notices, the letter, and the dots while it thinks.
const day = Date.UTC(2026, 9, 25, 4);
page.lines = [
  { id: 'u1', role: 'user', text: '早', kind: 'chat', via: 'web', at: day },
  { id: 'a1', role: 'assistant', text: '早呀', kind: 'chat', via: 'web', at: day + 1000 },
  { id: 'n1', role: 'system', text: '换成了 gpt-5', kind: 'notice', at: day + 2000 },
  { id: 'a2', role: 'assistant', text: '想你了', kind: 'chat', via: 'checkin', at: day + 3000 },
  { id: 'a3', role: 'assistant', text: '还有一句', kind: 'chat', via: 'checkin', at: day + 4000 },
  { id: 'l1', role: 'system', text: '信', kind: 'letter', at: day + 86400000 }
];
assert.deepEqual(copy(page.rows().map((row) => row.type)), ['day', 'line', 'line', 'notice', 'why', 'line', 'line', 'day', 'letter'], 'one line above two messages it wrote unasked');
assert.match(page.rows().find((row) => row.type === 'why').text, /^主动联系 · /);
page.lines = [{ id: 'u1', role: 'user', text: '在吗', kind: 'chat', via: 'web', at: null }];
page.sending = 1;
assert.equal(page.rows().at(-1).type, 'typing', 'dots until the reply starts');
page.lines.push({ id: 'a1', role: 'assistant', text: '在', kind: 'chat', via: 'web', at: null, pending: true });
assert.ok(!page.rows().some((row) => row.type === 'typing'), 'no dots once the reply shows');
page.sending = 0;
page.lines = [];
console.log('PASS the conversation becomes rows: days, notices, letters, one line above what it wrote unasked, dots while waiting');
page.miniApp = true;
page.authed = true;
page.miniSession = async () => { throw new Error('请关闭小窗后重新加载'); };
await assert.rejects(page.api('/web/messages'), /重新加载/);
assert.equal(page.authed, false);
assert.match(page.loginError, /重新加载/);
console.log('PASS a failed Mini App renewal visibly returns to the reconnect screen');
assert.ok(!html.includes('<script src="https://telegram.org/'));
assert.ok(html.includes("script.src = 'https://telegram.org/js/telegram-web-app.js'"));
console.log('PASS ordinary WEB_KEY pages do not load Telegram third-party JS');
assert.deepEqual(copy(page.stickersOf({ stickers: [{ url: '/stickers/0123456789abcdef01234567', video: false }, { url: 'https://evil.example/x.gif', video: false }, { url: '/stickers/../web/key', video: false }] })), [{ url: '/stickers/0123456789abcdef01234567', video: false }]);
assert.ok(markup.includes('<video :src="s.url" autoplay loop muted playsinline'));
console.log('PASS stickers show only from the resident itself');
