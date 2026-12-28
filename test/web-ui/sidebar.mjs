import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { html, code, context } from "./harness.mjs";

// The computer layout (app.css from WIDE_SCREEN up, in a browser or the DSH panel): a line under each name in the
// sidebar, the sidebar folded away and back, and the resident's own card. Below that width it stays the phone's drawer.
const css = readFileSync('public/app.css', 'utf8');
assert.ok(css.includes('@media (min-width: 920px)') && code.includes("var WIDE_SCREEN = '(min-width: 920px)'"), 'the script and the style sheet change layout at the same width');
for (const part of ['class="rail-head"', 'class="rail-current"', '@click="showChat()"', '@click="foldRail()"', '@click="openRail()"', 'class="ident"', 'x-text="residentSub(r)"', 'x-text="groupSub(g)"']) {
  assert.ok(html.includes(part), `the page has ${part}`);
}
assert.match(css, /\.rail-head, \.rail-current, \.rail-item \.sub \{ display: none; \}/, 'the sidebar\'s extras are hidden on a phone');
assert.match(css, /\.ident \{ display: contents; \}/, 'the phone\'s top bar keeps its one row');
const wide = vm.runInContext('testPage()', context);
wide.scrollSoon = () => {};
wide.resident = 'default';
wide.residents.list = [{ id: 'default', name: '住户', avatar: null, saidAt: 5 }, { id: 'b', name: 'B', avatar: null, saidAt: 9 }, { id: 'c', name: 'C', avatar: null, saidAt: 0 }];
wide.residents.seen = { default: 5, b: 1, c: 0 };
assert.equal(wide.residentSub(wide.residents.list[1]), '有新消息');
assert.equal(wide.residentSub(wide.residents.list[2]), '暂无消息');
wide.residents.seen.b = 9;
assert.match(wide.residentSub(wide.residents.list[1]), /^最近消息 \d/);
assert.equal(wide.groupSub({ members: ['default', 'b'] }), '2 个住户的群聊');
assert.equal(wide.groupSub({}), '群聊');
context.matchMedia = () => ({ matches: false });
wide.railFolded = true;
wide.openRail();
assert.deepEqual([wide.residents.open, wide.railFolded], [true, true], 'on a phone the button opens the drawer');
context.matchMedia = () => ({ matches: true });
wide.residents.open = false;
wide.railFolded = false;
wide.foldRail();
assert.equal(wide.railFolded, true, 'folded away');
wide.openRail();
assert.deepEqual([wide.residents.open, wide.railFolded], [false, false], 'on a wide screen the button brings the sidebar back');
wide.view = 'search';
wide.showChat();
assert.equal(wide.view, 'chat', 'the card goes back to its chat');
let profiled = false;
wide.openProfile = () => { profiled = true; };
wide.showChat();
assert.equal(profiled, true, 'and from the chat it shows who it is');
delete context.matchMedia;
console.log('PASS the computer layout: a line under each name, the sidebar folds away and back (a drawer on a phone), the resident\'s card goes to its chat');

// The first resident is only taken off the list, after a yes; the others are deleted, their id typed. Either way the
// page goes on to the first one left.
{
  const page = vm.runInContext('testPage()', context);
  page.switchResident = async (id) => { page.resident = id; };
  page.notify = (text) => { page.notified = text; };
  const calls = [];
  page.api = async (path, options) => {
    calls.push([path, options.body.id]);
    return { residents: page.residents.list.filter((r) => r.id !== options.body.id) };
  };
  const asked = [];
  let yes = false;
  context.confirm = (text) => { asked.push(text); return yes; };
  context.prompt = (text) => { asked.push(text); return 'b'; };
  page.resident = 'default';
  page.identity = { name: '旧', avatar: null };
  page.residents.list = [{ id: 'default' }, { id: 'b' }, { id: 'c' }];
  await page.removeResident();
  assert.deepEqual([calls.length, page.resident], [0, 'default'], 'nothing happens without a yes');
  yes = true;
  await page.removeResident();
  assert.match(asked.at(-1), /代号填 default 即可恢复/);
  assert.deepEqual([calls.at(-1), page.resident, page.notified], [['/web/residents/remove', 'default'], 'b', '已移除']);
  await page.removeResident();
  assert.match(asked.at(-1), /无法恢复/);
  assert.deepEqual([calls.at(-1), page.resident, page.notified], [['/web/residents/remove', 'b'], 'c', '已删除']);
  assert.ok(html.includes(`x-show="residents.list.length > 1 && !miniApp"`), 'no such button for the last one');
  context.confirm = () => true;
  delete context.prompt;
}
console.log('PASS leaving the list: the first resident is taken off after a yes and can come back, the others are deleted by typing the id, the page opens the first one left');
