import assert from 'node:assert/strict';
import vm from 'node:vm';
import { html, markdown } from "./harness.mjs";

// If markdown.js never runs (an extension or a stale cache blocked it), a reply still shows its words as text.
{
  const at = html.indexOf('<script type="module" src="/markdown.js"></script>');
  const inline = [...html.slice(0, at).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes("directive('markdown'"));
  assert.ok(inline, 'a plain-text x-markdown comes before markdown.js');
  const listeners = [];
  const directives = {};
  const fallbackDoc = { addEventListener(name, fn) { if (name === 'alpine:init') listeners.push(fn); } };
  const win = { Alpine: { directive(name, fn) { directives[name] = fn; } } };
  vm.runInNewContext(inline, { document: fallbackDoc, window: win });
  for (const fn of listeners) fn();
  const el = { style: {}, textContent: '' };
  const text = '第一段 <b>不是标签</b>\n第二行';
  directives.markdown(el, { expression: 'b.text' }, { evaluateLater: () => (done) => done(text), effect: (fn) => fn() });
  assert.equal(el.textContent, text, 'the fallback shows the words as text, tags included');
  assert.equal(el.style.whiteSpace, 'pre-wrap');
}
console.log('markdown fallback ok');
