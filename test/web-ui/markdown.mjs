import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { html, context, page, copy, taskCard } from "./harness.mjs";

// Markdown: parsed into plain nodes, drawn with createElement and textContent only; nothing is read as HTML, and a
// link opens only an http(s) address.
const md = vm.runInContext('parseMarkdown', context);
const mdReport = '报告已写好。\n\n1. **Web Push 通道**：走 FCM。\n2. **替代方案**：\n   - **ntfy**：要自己有服务器。\n   - *Gotify*：同样要自建。';
assert.deepEqual(copy(md(mdReport)), [
  { t: 'p', c: [{ t: 'text', v: '报告已写好。' }] },
  { t: 'ol', start: 1, items: [
    [{ t: 'p', c: [{ t: 'strong', c: [{ t: 'text', v: 'Web Push 通道' }] }, { t: 'text', v: '：走 FCM。' }] }],
    [{ t: 'p', c: [{ t: 'strong', c: [{ t: 'text', v: '替代方案' }] }, { t: 'text', v: '：' }] },
      { t: 'ul', items: [
        [{ t: 'p', c: [{ t: 'strong', c: [{ t: 'text', v: 'ntfy' }] }, { t: 'text', v: '：要自己有服务器。' }] }],
        [{ t: 'p', c: [{ t: 'em', c: [{ t: 'text', v: 'Gotify' }] }, { t: 'text', v: '：同样要自建。' }] }]
      ] }]
  ] }
]);
const table = md('| 浏览器 | 推送 |\n|---|:-:|\n| Chrome | 走 **FCM** |\n| 小米 | 不支持 |')[0];
assert.equal(table.t, 'table');
assert.deepEqual(copy(table.head.map((cell) => cell[0].v)), ['浏览器', '推送']);
assert.equal(table.rows.length, 2);
assert.equal(table.rows[0][1][1].t, 'strong');
assert.deepEqual(copy(md('```js\nconst a = 1;\n\n<b>x</b>\n```')), [{ t: 'pre', v: 'const a = 1;\n\n<b>x</b>' }], 'code keeps its blank lines and its brackets, as text');
assert.deepEqual(copy(md('# 大标题\n### 小标题\n---\n> 引一句\n~~划掉~~ `code`').map((block) => block.t)), ['h3', 'h4', 'hr', 'blockquote', 'p']);
assert.deepEqual(copy(md('第一行\n第二行')[0].c), [{ t: 'text', v: '第一行' }, { t: 'br' }, { t: 'text', v: '第二行' }], 'a line break stays one');
const unsafe = md('<script>alert(1)</script> <img src=x onerror=alert(1)> [点我](javascript:alert(1)) [好的](https://a.example/p?q=1) 看 https://b.example/x）。 snake_case_name')[0].c;
assert.equal(unsafe[0].t, 'text');
assert.ok(unsafe[0].v.startsWith('<script>alert(1)</script> <img src=x onerror=alert(1)> [点我](javascript:alert(1))'), 'HTML and a javascript: link stay words');
assert.deepEqual(copy(unsafe.filter((node) => node.t === 'a').map((node) => node.href)), ['https://a.example/p?q=1', 'https://b.example/x'], 'an address ends before the punctuation after it');
assert.ok(!unsafe.some((node) => node.t === 'em'), 'snake_case is not italics');
assert.equal(vm.runInContext('markdownPlain', context)('1. **Web Push**：走 [FCM](https://x.example)。\n2. 第二'), 'Web Push：走 FCM。 第二');
// Drawn into a stand-in document: only the elements it knows, words as text nodes, links only to http(s).
const made = [];
const fakeDoc = {
  createElement(tag) {
    const el = { tag, attrs: {}, children: [], className: '', ownerDocument: fakeDoc,
      appendChild(child) { this.children.push(child); return child; },
      removeChild(child) { this.children.splice(this.children.indexOf(child), 1); },
      get firstChild() { return this.children[0] || null; },
      setAttribute(name, value) { this.attrs[name] = value; },
      set textContent(value) { this.children = [{ text: String(value) }]; } };
    made.push(tag);
    return el;
  },
  createTextNode(text) { return { text }; }
};
const target = fakeDoc.createElement('div');
target.appendChild({ text: 'old' });
made.length = 0;
vm.runInContext('renderMarkdown', context)(target, mdReport + '\n\n[坏的](javascript:alert(1)) [好的](https://a.example) <script>x</script>\n\n| a | b |\n|---|---|\n| 1 | 2 |');
assert.ok(made.every((tag) => ['p', 'strong', 'em', 'ol', 'ul', 'li', 'a', 'div', 'table', 'thead', 'tbody', 'tr', 'th', 'td'].includes(tag)), made.join(','));
const links = [];
const walk = (el) => { if (el.tag === 'a') links.push(el.attrs); (el.children || []).forEach(walk); };
walk(target);
assert.deepEqual(links, [{ href: 'https://a.example', target: '_blank', rel: 'noopener noreferrer' }]);
assert.ok(!JSON.stringify(target).includes('"old"'), 'what was there before is replaced');
assert.ok(JSON.stringify(target).includes('<script>x</script>'), 'kept as words in a text node');
assert.ok(html.includes('x-markdown="b.text"') && html.includes('x-markdown="line.text"') && html.includes('x-markdown="fileView.text"'), 'its replies, a thread, and a Markdown file');
assert.ok(!html.includes('x-markdown="row.line.text"'), 'her own words are left as she wrote them');
console.log('PASS Markdown is drawn from a tree of nodes with createElement and textContent: HTML stays words, links only to http(s)');

// A reply with a code block is not split into bubbles at the code's blank lines.
assert.deepEqual(copy(page.bubblesOf({ role: 'assistant', text: '看这个：\n\n```\na\n\nb\n```\n\n好了' }).map((b) => b.text)), ['看这个：', '```\na\n\nb\n```', '好了']);
console.log('PASS a fenced code block stays in one bubble');

// A thread's card shows once, under the newest line about it, as a small card: the report itself is in the thread.
const cardPage = vm.runInContext('testPage()', context);
const doneTask = { id: 't_0123456789', title: '查网页推送', status: 'done', summary: '报告已写好。\n\n1. **Web Push 通道**：走 FCM。', links: ['https://dev.mi.com/a'], sessionUrl: '', waiting: false, thread: 't_0123456789' };
cardPage.lines = [
  { id: 'a1', role: 'assistant', kind: 'chat', via: 'web', text: '派出去了', at: 1, tasks: [{ ...doneTask, status: 'working', summary: '' }] },
  { id: 'a2', role: 'assistant', kind: 'chat', via: 'task', text: '线程交差了', at: 2, tasks: [doneTask] }
];
const cardRows = cardPage.rows().filter((row) => row.type === 'line');
assert.deepEqual(copy(cardRows.map((row) => row.cards.map((card) => card.status))), [[], ['done']], 'once, where it was reported');
assert.equal(cardPage.taskPreview(doneTask), '报告已写好。 Web Push 通道：走 FCM。', 'a preview without the marks');
assert.ok(taskCard.includes('class="note" x-show="taskPreview(task)" x-text="taskPreview(task)"'));
assert.match(readFileSync('public/app.css', 'utf8'), /\.ccard \.note \{[^}]*-webkit-line-clamp: 2/, 'two lines at most');
console.log('PASS a thread shows once in the chat, as a small card with two lines of its report');

// A Markdown file of a thread is drawn as Markdown.
const filePage = vm.runInContext('testPage()', context);
filePage.thread = { ...filePage.thread, id: 't_0123456789', loaded: true };
filePage.api = async () => new TextEncoder().encode('# 报告\n\n- 一');
await filePage.viewFile({ path: '小米网页推送报告.md', size: 10 });
assert.equal(filePage.fileView.kind, 'markdown');
console.log('PASS a thread\'s .md file is shown as Markdown');
