import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { context, html } from "./harness.mjs";

// Its page: who it is on top, then a row for each thing (HOME, test/web-ui/settings.mjs), and nothing said that a row says.
const profile = html.slice(html.indexOf('<!-- ===== the resident\'s page'), html.indexOf('<!-- ===== the persona ===== -->'));
assert.ok(profile.includes('x-for="row in rows"') && profile.includes('@click="openRow(row.id)"') && profile.includes('x-text="rowText(row.id)"'));
assert.ok(profile.includes(':aria-current="paned && rowOf() === row.id ? \'page\' : null"'), 'on a wide screen the open row is marked');
assert.match(readFileSync('public/app.css', 'utf8'), /\.page > \* \{ flex-shrink: 0; \}/);
assert.match(readFileSync('public/settings.css', 'utf8'), /\.shell\.two-pane \{ display: grid;/);
console.log('PASS its page: a row for each thing, beside what is open on a wide screen, and it scrolls');

{
  const page = vm.runInContext('testPage()', context);
  const url = context.URL;
  const gone = [];
  let made = 0;
  context.URL = Object.assign(function () {}, { createObjectURL: () => `blob:${made += 1}`, revokeObjectURL: (one) => gone.push(one) });
  try {
    page.authed = true;
    page.view = 'chat';
    page.api = async () => ({ size: 0 });
    await page.loadWallpaper();
    assert.equal(page.hung(), false, 'an empty answer is none');
    page.api = async () => ({ size: 9 });
    await page.loadWallpaper();
    assert.deepEqual([page.wallpaper, page.hung()], ['blob:1', true]);
    page.view = 'config';
    assert.equal(page.hung(), false, 'behind the chat only');
    await page.loadWallpaper();
    page.hangWallpaper(null);
    assert.deepEqual([page.wallpaper, gone], ['', ['blob:1', 'blob:2']]);
  } finally {
    context.URL = url;
  }
  // As text it would replace what x-show sets, and the picture would be behind every page.
  assert.match(html, /class="wallpaper" x-show="hung\(\)" :style="\{/);

  // Picked for one resident, and another is open by the time the picture is small: it is nobody's.
  const shrink = context.shrinkPicture;
  const sent = [];
  context.shrinkPicture = async () => { page.resident = 'two'; return { size: 9, type: 'image/webp' }; };
  page.api = async (path) => { sent.push(path); return {}; };
  for (const pick of ['pickWallpaper', 'pickAvatar']) {
    page.resident = 'default';
    await page[pick]({ target: { files: [{}], value: 'x' } });
  }
  context.shrinkPicture = shrink;
  assert.deepEqual([sent, page.wallpaperBusy, page.avatarBusy], [[], false, false]);
}
console.log('PASS the wallpaper: behind the chat only, and let go when another takes its place');
