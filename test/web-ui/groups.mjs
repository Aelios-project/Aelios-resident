import assert from 'node:assert/strict';
import vm from 'node:vm';
import { html, context, copy } from "./harness.mjs";

// The group chat pages (public/group.js): groups made from the sidebar, tapping an avatar calls it, what is said is
// bound as text (a resident's as Markdown, in bubbles), pictures and stickers sent, the settings send who is ticked,
// the icon changed, and what a group handed a resident is marked in its own chat.
const groupMarkup = html.slice(html.indexOf('<!-- ===== a group chat'), html.indexOf('<!-- ===== threads ===== -->'));
assert.ok(groupMarkup.includes('x-text="b.text"') && groupMarkup.includes('x-markdown="b.text"') && !groupMarkup.includes('x-html'), 'what is said in a group is bound as text or Markdown, never as HTML');
assert.ok(html.indexOf('<script src="/group.js"></script>') < html.indexOf('<script src="/app.js"></script>'), 'group.js is there before app.js mixes it in');
const grouper = vm.runInContext('testPage()', context);
grouper.residents.list = [{ id: 'default', name: '旦九', avatar: null }, { id: 'mochi', name: '麻薯', avatar: null }, { id: 'kiki', name: 'Kiki', avatar: null }];
assert.equal(grouper.groupOn(), true);
const groupCalls = [];
let groupAnswer = {};
grouper.api = async (path, options) => { groupCalls.push([path, options && options.body]); return groupAnswer; };
grouper.newGroup();
assert.deepEqual(copy(grouper.groupEdit.on), { default: true, mochi: true, kiki: true }, 'everyone ticked to start with');
grouper.groupEdit.on.kiki = false;
grouper.groupEdit.name = '周末';
groupAnswer = { group: { id: 'g1', name: '周末', members: ['default', 'mochi'], reply: 'all', order: 'list' }, lines: [], more: false, groups: [] };
await grouper.saveGroupEdit();
assert.deepEqual(copy(groupCalls[0]), ['/web/groups', { name: '周末', members: ['default', 'mochi'], reply: 'all', order: 'list', rounds: 3 }], 'three rounds unless set');
assert.deepEqual([grouper.view, grouper.group.id, grouper.groupEdit], ['group', 'g1', null], 'the new group opens');
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(grouper.group.name, '周末');
grouper.group.members = ['default', 'mochi'];
grouper.callInGroup('mochi');
assert.equal(grouper.group.draft, '@麻薯 ');
grouper.group.draft = '你好';
grouper.callInGroup('default');
assert.equal(grouper.group.draft, '你好 @旦九 ');
assert.equal(grouper.groupStatus(), '2 个住户和你');
grouper.group.speaking = 'mochi';
assert.equal(grouper.groupStatus(), '麻薯 正在思考…');
assert.equal(grouper.groupMember('gone').name, 'gone', 'a resident deleted since is shown by its id');
groupAnswer = { line: { seq: 7, author: '', text: '你好 @旦九', at: 1, kind: 'say' } };
grouper.group.draft = '  你好 @旦九 ';
await grouper.sayInGroup();
assert.deepEqual(copy(groupCalls.at(-1)), ['/web/group/say?g=g1', { text: '你好 @旦九' }]);
assert.equal(grouper.group.draft, '');
assert.ok(grouper.group.lines.some((line) => line.seq === 7));
// A reply that reached the server while she was writing is still fetched after her line is put in.
grouper.view = 'group';
grouper.group.lines = [{ seq: 1, author: '', text: '在吗', at: 1, kind: 'say' }];
grouper.group.seen = 1;
groupAnswer = { line: { seq: 3, author: '', text: '人呢', at: 3, kind: 'say' } };
grouper.group.draft = '人呢';
await grouper.sayInGroup();
groupAnswer = { lines: [{ seq: 2, author: 'mochi', text: '在', at: 2, kind: 'say' }, { seq: 3, author: '', text: '人呢', at: 3, kind: 'say' }] };
await grouper.groupNews();
assert.equal(groupCalls.at(-1)[0], '/web/group?g=g1&after=1', 'asked after the last line the server handed it, not her own');
assert.deepEqual(grouper.group.lines.map((line) => line.seq), [1, 2, 3], 'once each, in order');
groupAnswer = { lines: [] };
await grouper.groupNews();
assert.equal(groupCalls.at(-1)[0], '/web/group?g=g1&after=3');
// Pictures picked below the box go with the words and are cleared; a sticker goes on its own, from her packs on the page she came from.
grouper.resident = 'mochi';
grouper.pics = [{ url: 'blob:1', data: 'AAAA' }];
grouper.group.draft = '看图';
assert.equal(grouper.canSayInGroup(), true);
groupAnswer = { line: { seq: 4, author: '', text: '看图', at: 4, kind: 'say', pictures: 1 } };
await grouper.sayInGroup();
assert.deepEqual(copy(groupCalls.at(-1)), ['/web/group/say?g=g1', { text: '看图', pictures: [{ data: 'AAAA' }] }]);
assert.deepEqual([grouper.pics.length, grouper.group.draft], [0, '']);
groupAnswer = { line: { seq: 5, author: '', text: '', at: 5, kind: 'say', stickers: [{ url: '/r/mochi/stickers/' + 'a'.repeat(24), video: false, mark: '[sticker]' }] } };
await grouper.sayInGroup({ key: 'b'.repeat(24) });
assert.deepEqual(copy(groupCalls.at(-1)), ['/web/group/say?g=g1', { sticker: { from: 'mochi', key: 'b'.repeat(24) } }]);
// A resident's words in bubbles as in the chat; only stickers from a resident's own address are shown.
assert.deepEqual(copy(grouper.groupBubbles({ author: 'mochi', text: '好呀\n\n我也去' }).map((b) => b.text)), ['好呀', '我也去']);
assert.deepEqual(copy(grouper.groupBubbles({ author: '', text: '第一行\n\n第二行' }).map((b) => b.text)), ['第一行\n\n第二行'], 'hers stay in one');
assert.equal(grouper.groupStickers({ stickers: [{ url: '/r/mochi/stickers/' + 'c'.repeat(24) }, { url: '/stickers/' + 'd'.repeat(24) }, { url: 'https://evil.example/x.png' }, { url: '/r/mochi/stickers/../x' }] }).length, 2);
assert.deepEqual(copy(grouper.groupPics({ pictures: 6 })), [0, 1, 2, 3]);
// A picture is asked for once while it loads; after switching residents empties the pictures, it is asked again and shown.
let picAsked = 0;
const groupApi = grouper.api;
grouper.api = async (path, options) => {
  if (!path.includes('group/picture')) return groupApi(path, options);
  picAsked += 1;
  return new Blob(['x'], { type: 'image/png' });
};
const pictured = { seq: 4, pictures: 1 };
assert.deepEqual([grouper.groupPicUrl(pictured, 0), grouper.groupPicUrl(pictured, 0), picAsked], ['', '', 1], 'not asked twice while it loads');
await new Promise((resolve) => setTimeout(resolve, 0));
assert.match(grouper.groupPicUrl(pictured, 0), /^blob:/);
grouper.picUrls = {};
grouper.groupPicUrl(pictured, 0);
await new Promise((resolve) => setTimeout(resolve, 0));
assert.deepEqual([/^blob:/.test(grouper.groupPicUrl(pictured, 0)), picAsked], [true, 2], 'asked again once the pictures were emptied, and shown');
grouper.api = groupApi;
grouper.openGroupSettings();
assert.deepEqual(copy(grouper.groupEdit.on), { default: true, mochi: true, kiki: false }, 'its members ticked');
grouper.groupEdit.on.kiki = true;
grouper.groupEdit.reply = 'one';
grouper.groupEdit.rounds = '2';
// The icon: the list that comes back gives it to the sheet, the sidebar and the open group.
groupAnswer = { groups: [{ id: 'g1', name: '周末', members: ['default', 'mochi'], icon: '/avatar/' + 'e'.repeat(32) }] };
await grouper.removeGroupIcon();
assert.equal(groupCalls.at(-1)[0], '/web/group/icon/remove?g=g1');
assert.deepEqual([grouper.groupEdit.icon, grouper.groups[0].icon, grouper.group.config.icon], ['/avatar/' + 'e'.repeat(32), '/avatar/' + 'e'.repeat(32), '/avatar/' + 'e'.repeat(32)]);
groupAnswer = { group: { id: 'g1', name: '周末', members: ['default', 'mochi', 'kiki'], reply: 'one', order: 'list', rounds: 2 }, groups: [] };
await grouper.saveGroupEdit();
assert.deepEqual(copy(groupCalls.find((call) => call[0].startsWith('/web/group/config'))), ['/web/group/config?g=g1', { name: '周末', members: ['default', 'mochi', 'kiki'], reply: 'one', order: 'list', rounds: 2 }]);
assert.equal(grouper.groupEdit, null, 'closed once saved');
console.log('PASS group chat pages: made from the sidebar with who is ticked, an avatar tapped is @ and its name, bubbles as in the chat, pictures and stickers sent, only own stickers shown, a reply not fetched yet is not skipped, a picture asked again after switching residents, rounds and icon in the settings');
