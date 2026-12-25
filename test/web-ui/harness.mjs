import { loadAppScripts, loadPageHtml } from '../support/web-page.mjs';
import { markdownPlain, parseMarkdown, renderMarkdown } from '../../public/markdown.js';
// The page's renderer is plain JS: exercise its real functions without a live account.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const html = loadPageHtml();
const markdown = readFileSync('public/markdown.js', 'utf8');
assert.ok(html.includes('<script src="/app.js"></script>'), 'the page loads its script from /app.js');
const resized = [];
const context = vm.createContext({ addEventListener() {}, document: { documentElement: { dataset: { theme: 'dark' } }, querySelector: () => null }, localStorage: { getItem() { return ''; }, setItem() {}, removeItem() {} }, setTimeout, clearTimeout, console, Date, URL, Blob, AbortController, TextDecoder, TextEncoder, atob, btoa, crypto, confirm: () => true, window: {}, ResizeObserver: class { constructor(fn) { resized.push(fn); } observe() {} } });
Object.assign(context, { markdownPlain, parseMarkdown, renderMarkdown });
const code = loadAppScripts(context, { extra: 'all' });

// See every object passed to the real composer, including all optional browser features.
vm.runInContext(`
  const composeForTest = composeResidentPage;
  composeResidentPage = (parts) => {
    const keys = new Set();
    for (const part of parts) for (const key of Reflect.ownKeys(part)) {
      if (keys.has(key)) throw new Error('Duplicate page property: ' + String(key));
      keys.add(key);
    }
    return composeForTest(parts);
  };
`, context);
// What Alpine would add to the page's state.
vm.runInContext('function testPage() { var p = resident(); p.$nextTick = function (fn) { fn(); }; p.$refs = {}; return p; }', context);
const page = vm.runInContext('testPage()', context);
assert.equal(typeof Object.getOwnPropertyDescriptor(page, 'personaDirty').get, 'function');
page.personaDraft = 'changed';
assert.equal(page.personaDirty, true);
page.personaDraft = '';
assert.equal(page.personaDirty, false);
const copy = (value) => JSON.parse(JSON.stringify(value));
const markup = html.slice(html.indexOf('<template x-for="row in rows()"'), html.indexOf('<footer class="compose"'));
const taskCard = markup.slice(markup.indexOf('<template x-for="task in row.cards"'));

export { html, markdown, code, resized, context, page, copy, markup, taskCard };
