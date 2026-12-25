import assert from 'node:assert/strict';
import { html, page } from "./harness.mjs";

// Keys for sites web_fetch reads (and threads' API calls): there while reading pages is on, or threads can call APIs.
page.config = { fields: [
  { key: 'WEB_FETCH', kind: 'choice', value: 'off', fromWorker: '', choices: ['on', 'off'] },
  { key: 'CLOUD_TASKS', kind: 'choice', value: 'on', fromWorker: '', choices: ['on', 'off'] },
  { key: 'CLOUD_TASK_HTTP', kind: 'choice', value: 'on', fromWorker: '', choices: ['on', 'off'] }
] };
page.sites = [{ host: 'gated.example', names: ['CF-Access-Client-Id', 'CF-Access-Client-Secret'] }];
assert.equal(page.threadApis(), true);
page.config.fields[1].value = 'off';
assert.equal(page.threadApis(), false, 'not without threads');
assert.ok(html.includes('x-if="configSection === \'web\' && (inEffect(metaOf(\'WEB_FETCH\')) !== \'off\' || threadApis())"') && html.includes('sitePreset(\'access\')'));
assert.match(html, /仅在访问该网站时使用，模型无法读取/);
console.log('PASS keys for sites: there while reading pages is on, or threads can call APIs');
// The key is typed as name : value rows; the page joins them into the lines the resident reads.
page.toggleSite();
assert.equal(page.siteKind(), 'token', 'a token unless told otherwise');
assert.equal(page.siteKeyText(), '', 'nothing typed yet');
page.siteDraft.site = 'gated.example';
page.sitePreset('access');
assert.deepEqual(Array.from(page.siteDraft.lines, (line) => line.name), ['CF-Access-Client-Id', 'CF-Access-Client-Secret']);
assert.equal(page.siteKind(), 'access');
page.siteDraft.lines[0].value = ' id.access ';
assert.equal(page.siteKeyText(), '', 'a row with no value is not a key yet');
page.siteDraft.lines[1].value = 'CF-Access-Client-Secret: s3cret';
assert.equal(page.siteKeyText(), 'CF-Access-Client-Id: id.access\nCF-Access-Client-Secret: s3cret', 'a value pasted with its name in front');
page.siteDraft.lines.push({ name: 'X-Extra：', value: '1' });
assert.equal(page.siteKeyText().split('\n')[2], 'X-Extra: 1', 'a colon typed after the name');
page.siteDraft = { site: 'raw.githubusercontent.com', lines: [{ name: '', value: 'github_pat_1' }] };
page.sitePreset('token');
assert.deepEqual(JSON.parse(JSON.stringify(page.siteDraft.lines)), [{ name: 'Authorization', value: 'github_pat_1' }], 'a value already typed stays');
assert.equal(page.siteKeyText(), 'Authorization: Bearer github_pat_1');
page.siteDraft.lines[0].value = 'token abc';
assert.equal(page.siteKeyText(), 'Authorization: token abc', 'a value with its own scheme is left alone');
console.log('PASS keys for sites: name : value rows become the key, presets fill the names, pasted names are dropped');
// A saved key is replaced in place: the pencil fills in its site and header names, and saving says it was swapped.
assert.match(html, /@click="editSite\(site\); sectionAdd = true" title="更换密钥"/);
page.sites = [{ host: 'www.xiaohongshu.com', names: ['Cookie'] }];
page.editSite(page.sites[0]);
assert.equal(page.siteKind(), 'cookie');
assert.deepEqual(JSON.parse(JSON.stringify(page.siteDraft)), { site: 'www.xiaohongshu.com', lines: [{ name: 'Cookie', value: '' }] });
assert.equal(page.siteReplacing(), true);
page.siteDraft.lines[0].value = 'web_session=new';
const siteCalls = [];
const siteNotes = [];
page.api = async (path, options) => { siteCalls.push([path, options && options.body]); return { sites: page.sites }; };
page.notify = (text) => siteNotes.push(text);
await page.addSite();
assert.deepEqual(JSON.parse(JSON.stringify(siteCalls)), [['/web/sites', { site: 'www.xiaohongshu.com', key: 'Cookie: web_session=new' }]]);
assert.match(siteNotes[0], /已更新/);
page.siteDraft = { site: 'new.example', lines: [{ name: '', value: '' }] };
assert.equal(page.siteReplacing(), false, 'a site not saved yet is added, not replaced');
console.log('PASS keys for sites: a saved key is swapped from its own row');
// The heartbeat is on unless turned off, alarms off unless turned on; her alarms are listed below.
const chatGroup = page.CONFIG_GROUPS.find((group) => group.id === 'heartbeat');
const chatMeta = (key) => chatGroup.fields.find((meta) => meta.key === key);
page.config = { fields: [
  { key: 'TG_ALLOWED', kind: 'text', value: '@her', fromWorker: '' },
  { key: 'CHECKIN_SCHEDULE', kind: 'text', value: '', fromWorker: '' },
  { key: 'HEARTBEAT', kind: 'text', value: '', fromWorker: '' },
  { key: 'ALARMS', kind: 'choice', value: '', fromWorker: '', choices: ['on', 'off'] }
] };
assert.equal(page.textInEffect(chatMeta('HEARTBEAT')), '3', 'three times unless set');
assert.deepEqual(Array.from(page.picksFor(chatMeta('HEARTBEAT'))), ['0', '1', '3', '5', '10']);
assert.equal(page.inEffect(chatMeta('ALARMS')), 'off');
page.alarms = { on: false, limit: 10, alarms: [{ id: 'a_1', note: '叫她起床', next: '10-25 周日 09:00', when: '每天 09:00' }] };
const calls = [];
page.api = async (path, options) => { calls.push([path, options && options.body]); return { on: true, limit: 10, alarms: [] }; };
page.notify = () => {};
await page.removeAlarm(page.alarms.alarms[0]);
assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['/web/alarms/remove', { id: 'a_1' }]]);
assert.equal(page.alarms.alarms.length, 0);
assert.ok(html.includes('x-if="configSection === \'heartbeat\' && alarms.alarms.length"') && html.includes('removeAlarm(alarm)'));
console.log('PASS heartbeat three times and alarms off by default; alarms listed and deleted on the same page');
// Only a Xiaohongshu/rednote site key that actually has a Cookie offers the one-time copy. The request carries
// the host only; the cookie value stays on the server.
assert.match(html, /applySiteToAll\(site\)/);
assert.equal(page.isXhsCookie({ host: 'www.xiaohongshu.com', names: ['Cookie'] }), true);
assert.equal(page.isXhsCookie({ host: 'xiaohongshu.com', names: ['cookie', 'X-Other'] }), true);
assert.equal(page.isXhsCookie({ host: 'www.rednote.com', names: ['Cookie'] }), true);
assert.equal(page.isXhsCookie({ host: 'www.xiaohongshu.com', names: ['Authorization'] }), false);
assert.equal(page.isXhsCookie({ host: 'example.com', names: ['Cookie'] }), false);
{
  const calls = [];
  page.api = async (path, options) => {
    calls.push([path, options && options.body]);
    return { residents: [{ id: 'mochi', name: '麻薯', overwritten: true }] };
  };
  page.notify = () => {};
  await page.applySiteToAll({ host: 'www.xiaohongshu.com', names: ['Cookie'] });
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], '/web/residents/apply-all?host=www.xiaohongshu.com');
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1])), ['/web/residents/apply-all', { host: 'www.xiaohongshu.com' }]);
}
console.log('PASS apply to all residents: only the Xiaohongshu Cookie row offers it, and no cookie value is sent');
