import assert from 'node:assert/strict';
import vm from 'node:vm';
import { html, context } from "./harness.mjs";

// Letter settings: one visible threshold, two conditions, and a fixed recent-chat budget instead of a second knob.
const letterPage = vm.runInContext('testPage()', context);
const thinkingGroup = letterPage.CONFIG_GROUPS.find((group) => group.id === 'letter');
const threshold = thinkingGroup.fields.find((meta) => meta.key === 'LETTER_TOKEN_THRESHOLD');
const idle = thinkingGroup.fields.find((meta) => meta.key === 'LETTER_IDLE_MINUTES');
assert.ok(threshold, 'the token threshold has its own setting');
assert.equal(letterPage.CONFIG_GROUPS.flatMap((group) => group.fields).filter((meta) => meta.key === threshold.key).length, 1);
assert.equal(Boolean(threshold.more), false, 'the threshold is visible without opening 更多设置');
assert.equal(letterPage.shown(threshold), true);
assert.ok(!html.includes('KEEP_RECENT_TOKENS'), 'the retired recent-token setting is absent from the page');
letterPage.config = { fields: [
  { key: threshold.key, kind: 'text', value: '', fromWorker: '' },
  { key: idle.key, kind: 'text', value: '', fromWorker: '' }
] };
assert.equal(letterPage.field(threshold.key).kind, 'text', 'use the ordinary settings input');
assert.equal(letterPage.placeholderFor(threshold), '30000');
assert.equal(letterPage.textInEffect(threshold), '30000');
assert.match(letterPage.helpFor(threshold), /大于 8000 的整数/);
assert.match(letterPage.helpFor(threshold), /达到该长度并空闲一段时间后/);
assert.match(letterPage.helpFor(threshold), /最近约 8000 token 的原文保留/);
assert.ok(letterPage.CONFIG_GROUPS.flatMap((group) => group.fields).every((meta) => (meta.help || '').length <= 120), 'nobody reads a wall of text');
assert.match(letterPage.helpFor(idle), /off 关闭/);
console.log('PASS letter settings expose the threshold, remove the old knob, and say both conditions in a line or two');
// Exercise the real save/clear flow rather than the stub used by the earlier picker tests.
const letterCalls = [];
letterPage.notify = () => {};
letterPage.api = async (path, options) => {
  letterCalls.push([path, options && options.body]);
  if (path === '/web/letter') return {};
  return { fields: letterPage.config.fields.map((field) => field.key === options.body.key ? { ...field, value: options.body.text } : field) };
};
letterPage.fillDrafts();
letterPage.configDraft[idle.key] = '40';
letterPage.configDraft[threshold.key] = '50000';
assert.equal(letterPage.configDirty(threshold.key), true);
await letterPage.saveConfig(threshold.key, letterPage.configDraft[threshold.key]);
assert.equal(letterPage.textInEffect(threshold), '50000');
assert.equal(letterPage.savedHere(threshold.key), true);
assert.equal(letterPage.configDirty(threshold.key), false);
assert.equal(letterPage.configDraft[idle.key], '40', 'saving the threshold leaves other drafts intact');
await letterPage.saveConfig(threshold.key, '');
assert.equal(letterPage.textInEffect(threshold), '30000');
assert.equal(letterPage.savedHere(threshold.key), false);
assert.equal(letterPage.configDraft[threshold.key], '');
assert.deepEqual(JSON.parse(JSON.stringify(letterCalls)), [
  ['/web/config', { key: 'LETTER_TOKEN_THRESHOLD', text: '50000' }],
  ['/web/letter', null],
  ['/web/config', { key: 'LETTER_TOKEN_THRESHOLD', text: '' }],
  ['/web/letter', null]
]);
letterPage.field(threshold.key).fromWorker = '50000';
assert.equal(letterPage.textInEffect(threshold), '50000');
assert.equal(letterPage.placeholderFor(threshold), '50000');
assert.match(letterPage.helpFor(threshold), /当前使用 Cloudflare 中的 LETTER_TOKEN_THRESHOLD/);
console.log('PASS the letter threshold uses the normal save/clear API, refreshes letter state, and inherits Cloudflare or the default');
// Writing and delivery have independent outcomes. Missing fields never imply an empty successful handoff.
const statePage = vm.runInContext('testPage()', context);
statePage.notify = () => {};
for (const response of [null, {}, { write: null }, { delivery: {} }, { write: {}, delivery: { latest: {} } }]) {
  statePage.setLetter(response);
  assert.equal(statePage.letterCanRetry(), false);
  assert.equal(statePage.letterLine(), '尚未写过交接信');
}
const at = Date.UTC(2026, 9, 25, 12);
const when = statePage.fmt(at);
for (const [state, line] of [
  ['writing', '正在写…'], ['recovering', '正在写…'], ['written', when + ' 已写好'],
  ['empty', '暂无可整理的内容'], ['failed', '上一封未完成，聊天内容已保留'], ['future', '尚未写过交接信']
]) {
  statePage.setLetter({ write: { state, at } });
  assert.equal(statePage.letterLine(), line);
  assert.equal(statePage.sectionNeeds('letter'), state === 'failed');
}
statePage.setLetter({ write: { state: 'written', at: NaN }, delivery: { pending: -1, failed: '1', blocked: Infinity, latest: { at: 1e100 } } });
assert.equal(statePage.letterLine(), '尚未写过交接信');
assert.equal(statePage.letter.delivery.latest.at, null);
assert.equal(statePage.letterCanRetry(), false);
console.log('PASS letter write states distinguish failure, no content, and recovery; missing or invalid fields are safe');
const unsafeError = '发送失败：<img src=x onerror=unsafe()> & "请重试"';
const snapshot = (status, failed = 0, blocked = 0, canRetry = failed > 0 || blocked > 0) => ({
  canRetry,
  write: { state: 'written', at, error: unsafeError },
  delivery: { pending: 2, failed, blocked, latest: { id: 'letter_1', at, status, attempts: 6, lastError: unsafeError, sentAt: status === 'sent' ? at + 1000 : null } }
});
for (const [status, line] of [['pending', '，正在保存到 Aelios'], ['sent', '，已保存到 Aelios'], ['failed', '，未能保存到 Aelios'], ['blocked', '，Aelios 设置已变更，暂停保存']]) {
  statePage.setLetter(snapshot(status, status === 'failed' ? 1 : 0, status === 'blocked' ? 1 : 0));
  assert.equal(statePage.letterLine(), when + ' 已写好' + line);
  assert.equal(statePage.letterCanRetry(), status === 'failed' || status === 'blocked');
  assert.equal(statePage.sectionNeeds('letter'), statePage.letterCanRetry());
}
// Older failures must remain retryable even when the latest letter was sent successfully.
statePage.setLetter(snapshot('sent', 3, 4));
assert.equal(statePage.letterCanRetry(), true);
assert.equal(statePage.letterLine(), when + ' 已写好，已保存到 Aelios，另有 7 封未保存');
assert.equal(statePage.rowText('letter'), '需要处理');
// Failures left only for an earlier Aelios address or namespace: retrying cannot resend them, so no button.
statePage.setLetter(snapshot('failed', 2, 1, false));
assert.equal(statePage.letterCanRetry(), false);
assert.equal(statePage.letterLine(), when + ' 已写好，未能保存到 Aelios，另有 2 封未保存');
statePage.setLetter(snapshot('sent', 3, 4));
const letterPanel = html.slice(html.indexOf(`<template x-if="configSection === 'letter'">`), html.indexOf(`<template x-if="configSection === 'push'">`));
assert.ok(letterPanel.length > 0 && !letterPanel.includes('x-html'));
for (const binding of ['letterLine()', 'letter.write && letter.write.error', 'letter.delivery.latest && letter.delivery.latest.lastError', 'letterError']) {
  assert.ok(letterPanel.includes('x-text="' + binding + '"'), binding + ' uses text-only binding');
}
assert.equal(statePage.letter.write.error, unsafeError, 'raw error is kept as text, not interpolated into HTML');
assert.equal(statePage.letter.delivery.latest.lastError, unsafeError);
assert.ok(letterPanel.includes('x-show="letterCanRetry()"') && letterPanel.includes('@click="handoff()"') && letterPanel.includes('@click="newWindow()"'));
console.log('PASS one line says how the last letter went and how many are left; retry visibility follows what retry can resend, including older failures; error bindings use x-text, never x-html');
const retryCalls = [];
statePage.api = async (path, options) => {
  retryCalls.push([path, options]);
  assert.equal(statePage.letterBusy, 'retry');
  await statePage.retryLetter(); // A second click while in flight sends nothing.
  return snapshot('blocked', 0, 4); // Still paused after the retry, not reported as delivered.
};
await statePage.retryLetter();
assert.deepEqual(JSON.parse(JSON.stringify(retryCalls)), [['/web/letter/retry', { method: 'POST' }]]);
assert.equal(statePage.letterCanRetry(), true);
assert.match(statePage.letterLine(), /暂停保存/);
assert.equal(statePage.letterBusy, '');
statePage.api = async (path, options) => { retryCalls.push([path, options]); return snapshot('sent'); };
await statePage.retryLetter();
assert.equal(statePage.letterCanRetry(), false);
await statePage.retryLetter();
assert.equal(retryCalls.length, 2, 'pending-only or sent states cannot trigger a retry');
statePage.setLetter(snapshot('failed', 1));
statePage.configBusy = 'AELIOS_URL';
await statePage.retryLetter();
assert.equal(retryCalls.length, 2, 'do not retry while saving a target change');
statePage.configBusy = '';
statePage.api = async () => { throw new Error(unsafeError); };
await statePage.retryLetter();
assert.equal(statePage.letterBusy, '');
assert.equal(statePage.letterCanRetry(), true, 'request failure preserves retryable deliveries');
assert.match(statePage.letterError, /^重新发送失败：/);
await statePage.loadLetter();
assert.equal(statePage.letterBusy, '');
assert.match(statePage.letterError, /^交接信状态加载失败/);
assert.match(statePage.letterLine(), /已写好/, 'a read failure does not invent an empty or failed write');
assert.equal(statePage.sectionNeeds('letter'), true);
statePage.api = async () => ({});
await statePage.loadLetter();
assert.equal(statePage.letterError, '');
assert.equal(statePage.letter.write, null);
console.log('PASS retry sends only POST /web/letter/retry, handles paused targets and duplicate clicks, and preserves state on network errors');
// Open/save must read the status endpoint. A status read failure must not turn a successful config save into a failure.
const configPage = vm.runInContext('testPage()', context);
const configCalls = [];
configPage.notify = () => {};
for (const name of ['loadMcp', 'loadPlayground', 'loadWorks', 'loadSites', 'loadStickers', 'loadTasks', 'loadAlarms', 'loadPushState', 'loadUpdate']) configPage[name] = async () => {};
let failRead = false;
configPage.api = async (path, options) => {
  configCalls.push(path);
  if (path === '/web/letter') {
    if (failRead) throw new Error('暂时无法读取');
    return snapshot('sent');
  }
  assert.equal(path, '/web/config');
  return { fields: [{ key: 'LETTER_TOKEN_THRESHOLD', kind: 'text', value: options ? options.body.text : '', fromWorker: '' }] };
};
await configPage.openSection('letter');
assert.deepEqual(configCalls, ['/web/letter', '/web/config']);
assert.equal(configPage.view, 'config');
assert.equal(configPage.letter.write.state, 'written');
failRead = true;
await configPage.saveConfig('LETTER_TOKEN_THRESHOLD', '50000');
assert.deepEqual(configCalls.slice(2), ['/web/config', '/web/letter']);
assert.equal(configPage.field('LETTER_TOKEN_THRESHOLD').value, '50000');
assert.equal(configPage.configError.LETTER_TOKEN_THRESHOLD, '');
assert.match(configPage.letterError, /交接信状态加载失败/);
assert.equal(configPage.configBusy, '');
console.log('PASS opening and saving config read /web/letter; a failed status read does not misreport a successful settings save');
