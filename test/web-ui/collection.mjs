import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { context, copy, html } from './harness.mjs';

// 收藏: the star on a picture seen large and on a file's page, and the page that lists what is kept.
context.URLSearchParams = URLSearchParams;
const fresh = (api) => {
  const page = vm.runInContext('testPage()', context);
  page.field = () => ({ key: 'COLLECT' });
  page.check = async () => {};
  page.clearVoicePlayback = () => {};
  Object.assign(page, { authed: true, aelios: true, resident: 'default', view: 'chat', toast: '', said: [], calls: [] });
  page.notify = (text) => page.said.push(text);
  page.api = async (path, options) => { page.calls.push([path, options?.body ? copy(options.body) : null]); return api(path, options); };
  return page;
};
const item = (id, name, type = 'text/markdown', more = {}) => ({ id: `col_${id.repeat(32)}`, name, type, size: 9, width: null, height: null, note: '', date: '2026-12-28', thumb: null, here: true, ...more });
const settle = () => new Promise((done) => setImmediate(done));

// A star only where there is a place to keep things; what the picture is of is said by its place in the chat.
{
  const page = fresh(async (path) => path.startsWith('/web/collection/state') ? { ready: false, item: '' } : {});
  page.showPicture('blob:1', { message: 'm1', n: 0 }, 1);
  await settle();
  assert.deepEqual([page.lightbox, page.star.ready], ['blob:1', false]);
  await page.toggleStar();
  assert.deepEqual(page.calls.map(([path]) => path), ['/web/collection/state?message=m1&n=0'], 'nothing is kept without a place for it');
  page.closePicture();
  page.showPicture('blob:2');
  assert.equal(page.star.ref, null, 'a picture that is not of the chat has no star');
  const alone = fresh(async () => { throw new Error('asked'); });
  alone.aelios = false;
  alone.showPicture('blob:1', { message: 'm1', n: 0 }, 1);
  assert.equal(alone.calls.length, 0, 'no Aelios: not asked at all');
}

// Keeping it, its day being the day it was said; letting go asks first.
{
  let answer = true;
  context.confirm = () => answer;
  const page = fresh(async (path) => path.includes('/state') ? { ready: true, item: '' } : path.endsWith('/keep') ? { item: `col_${'a'.repeat(32)}` } : { ok: true });
  page.showPicture('blob:1', { message: 'm1', n: 2 }, new Date(2026, 11, 23, 23, 30).getTime());
  await settle();
  await Promise.all([page.toggleStar(), page.toggleStar()]);
  const kept = page.calls.filter(([path]) => path.endsWith('/keep'));
  assert.deepEqual(kept.map(([, body]) => [body.message, body.n, body.date]), [['m1', 2, '2026-12-23']], 'tapped twice, sent once');
  assert.deepEqual([page.star.item.slice(0, 5), page.said], ['col_a', ['已收藏']]);
  answer = false;
  await page.toggleStar();
  assert.ok(page.star.item, 'thought better of it');
  answer = true;
  await page.toggleStar();
  assert.deepEqual([page.star.item, page.star.ready, page.lightbox], ['', true, 'blob:1'], 'let go, and still there to keep again');
  page.closePicture();
  assert.deepEqual([page.lightbox, page.star.ready], ['', false]);
}

// The answer for a picture closed since is not the next one's.
{
  const asks = [];
  const page = fresh(() => new Promise((resolve) => asks.push(resolve)));
  page.showPicture('blob:1', { message: 'm1', n: 0 }, 1);
  page.closePicture();
  page.showPicture('blob:2', { message: 'm2', n: 0 }, 1);
  asks[1]({ ready: true, item: '' });
  await settle();
  asks[0]({ ready: true, item: 'col_old' });
  await settle();
  assert.deepEqual([page.star.ref.message, page.star.ready, page.star.item], ['m2', true, '']);
}

// The page: pictures and files above the voices; a file opened from it goes back to it, and is gone from it once let go.
{
  const list = [item('a', '信.md'), item('b', '下雪.jpg', 'image/jpeg', { thumb: 'data:image/webp;base64,AA', width: 40, height: 20, note: '第一场雪' }),
    item('c', '小时候.mp4', 'video/mp4', { here: false, size: 90 * 1024 * 1024 }), item('d', '大包.zip', 'application/zip', { size: 90 * 1024 * 1024 })];
  const page = fresh(async (path) => path === '/web/collection' ? { ready: true, items: list, next: null }
    : path === '/web/voice/kept' ? { voices: [] } : path.includes('/ticket') ? { ticket: 'f'.repeat(64) } : path.includes('/collection/file') ? new TextEncoder().encode('# 信') : { ok: true });
  const asked = [];
  context.confirm = (words) => { asked.push(words); return true; };
  await page.openCollection();
  await settle();
  assert.deepEqual([page.view, page.collected.items.length, page.collected.ready], ['kept', 4, true]);
  assert.deepEqual([page.stampName(list[0]), page.stampExt(list[0]), page.stampKind(list[0])], ['信', 'MD', 'doc']);
  assert.equal(page.stampStyle(list[1])['--r'], '2.000');
  await page.openCollected(page.collected.items[0]);
  assert.deepEqual([page.view, page.fileView.kind, page.star.ready, page.star.item], ['file', 'markdown', true, list[0].id]);
  assert.ok(!page.calls.some(([path]) => path.startsWith('/web/reading-notes')), 'notes are for files of the chat');
  list.shift();
  await page.toggleStar();
  await settle();
  assert.deepEqual([page.view, page.collected.items.length, page.star.ready], ['kept', 3, false]);

  // Read through a ticket as they are shown: a picture, a video; a very large file is only downloaded.
  await page.openCollected(page.collected.items[0]);
  assert.equal(page.lightbox, `/web/collection/open?item=${list[0].id}&ticket=${'f'.repeat(64)}`);
  assert.deepEqual([page.star.ready, page.star.note], [true, '第一场雪']);
  page.resident = 'b';
  assert.match(await page.collectedLink(list[0].id), /^\/r\/b\/web\/collection\/open\?/, "another resident's own address");
  page.resident = 'default';
  await page.toggleStar();
  assert.match(asked.at(-1), /「下雪\.jpg」.*背面的文字/, 'what goes with it is said');
  assert.equal(page.lightbox, '', 'nothing left to look at');
  await page.openCollected(list[1]);
  assert.deepEqual([page.fileView.kind, page.star.ready], ['video', false], "what was put in on Aelios' own page is let go there");
  page.goBack();
  await settle();
  assert.equal(page.view, 'kept');
  await page.openCollected(list[2]);
  assert.equal(page.fileView.kind, 'other');
  assert.equal(page.calls.filter(([path]) => path.includes('/collection/file')).length, 1, 'only the letter was read into the page');
  await page.switchResident('b');
  assert.deepEqual([page.lightbox, page.collected.items.length, page.star.ready], ['', 0, false], "another resident's are its own");
}

// More of them, and an Aelios that cannot be reached: what was there stays.
{
  let fail = false;
  const page = fresh(async (path) => { if (fail) throw new Error('无法连接'); return path.endsWith('offset=1') ? { ready: true, items: [item('a', '1.md'), item('b', '2.md')], next: null } : { ready: true, items: [item('a', '1.md')], next: 1 }; });
  await page.loadCollected();
  fail = true;
  await page.loadCollected(true);
  assert.deepEqual([page.collected.items.length, page.collected.next, page.collected.busy], [1, 1, false], 'the rest can still be asked for');
  fail = false;
  await page.loadCollected(true);
  assert.deepEqual([copy(page.collected.items.map((one) => one.name)), page.collected.next], [['1.md', '2.md'], null], 'one put in meanwhile does not show another twice');
  fail = true;
  await page.loadCollected();
  assert.deepEqual([page.said, page.collected.items.length, page.collected.ready], [['无法连接', '无法连接'], 2, true]);
}

assert.match(html, /<h1 class="title">收藏<\/h1>/);
assert.ok(!/filter|blend/.test(readFileSync('public/collection.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')), 'a page of stamps scrolls on a phone');
console.log('PASS 收藏: the star on a picture and a file, the page of stamps, and letting go');
