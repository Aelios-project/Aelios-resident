import assert from 'node:assert/strict';
import { page, copy } from './harness.mjs';

page.notify = () => {};
page.config = { fields: [{}] };
page.playground = { packages: [], max: 8 };
assert.equal(page.sectionSummary('playground'), '还没装');
page.playground = {
  packages: [
    { id: 'rainholm', name: '世界尽头线', enabled: false, state: 'off', tools: [], notes: 3, moments: 1 },
    { id: 'coread', name: '共读室', enabled: true, state: 'ready', tools: ['list_books', 'read_book'], notes: 0, moments: 0 }
  ],
  max: 8
};
assert.equal(page.sectionSummary('playground'), '2 个包 · 1 开着');
assert.ok(!page.sectionNeeds('playground'));
assert.equal(page.playgroundText(page.playground.packages[0]), '关着 · 3 条记忆（1 个瞬间）');
assert.equal(page.playgroundText(page.playground.packages[1]), '开着 · 2 个工具 · 0 条记忆');
page.playground.packages[1].state = 'failed';
assert.ok(page.sectionNeeds('playground'));
assert.match(page.playgroundText(page.playground.packages[1]), /连不上/);
console.log('PASS the playground row summarizes packages, open state and a service that is down');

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
assert.equal(page.playgroundError, '清单不是 JSON');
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
assert.match(page.playgroundResult, /留下 1 条纪念/);
assert.match(page.playgroundResult, /notes 0、tools 0、packages 0/);
assert.deepEqual(copy(page.playground.packages), []);
console.log('PASS uninstall keeps only the ticked mementos and shows the empty read-back');