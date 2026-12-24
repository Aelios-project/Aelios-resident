import assert from 'node:assert/strict';
import vm from 'node:vm';
import { html, context } from "./harness.mjs";

// Letter settings: one visible threshold, two conditions, and a fixed recent-chat budget instead of a second knob.
const letterPage = vm.runInContext('testPage()', context);
const thinkingGroup = letterPage.CONFIG_GROUPS.find((group) => group.id === 'thinking');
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
assert.match(letterPage.helpFor(threshold), /只接受大于 8000 的整数/);
assert.match(letterPage.helpFor(threshold), /50000/);
assert.match(letterPage.helpFor(threshold), /当前携带的聊天估算，含旧交接信、工具调用和结果、图片/);
assert.match(letterPage.helpFor(threshold), /不含人设、工具定义和历史思考/);
assert.match(letterPage.helpFor(threshold), /不按累计聊天总量算/);
assert.match(letterPage.helpFor(threshold), /同时满足聊天达到 token 门槛、没人说话达到闲置时间（默认 55 分钟）/);
assert.match(letterPage.helpFor(threshold), /连续聊天即使超过门槛也不会立即写/);
assert.match(letterPage.helpFor(threshold), /固定保留最近约 8000 token 原始聊天，整轮问答不拆开；最近一轮本身超过 8000 时整轮保留/);
assert.match(letterPage.helpFor(threshold), /交接信、人设、工具定义另算/);
assert.match(letterPage.helpFor(threshold), /手动 \/handoff 不受门槛限制，但也要有旧内容可收/);
assert.ok(letterPage.groupHint(thinkingGroup).length <= 40, 'the section itself says it in one short line');
assert.match(letterPage.helpFor(idle), /达到门槛后，也要等这么久没人说话/);
assert.match(letterPage.helpFor(idle), /off 只靠手动 \/handoff/);
assert.match(letterPage.helpFor(letterPage.metaOf('HEARTBEAT')), /还没达到写信门槛，或没有旧内容可收/);
console.log('PASS letter settings expose the threshold, remove the old knob, and explain both conditions and fixed recent chat');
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
assert.equal(letterPage.tagText(threshold), 'Cloudflare：LETTER_TOKEN_THRESHOLD');
console.log('PASS the letter threshold uses the normal save/clear API, refreshes letter state, and inherits Cloudflare or the default');
// Writing and delivery have independent outcomes. Missing fields never imply an empty successful handoff.
const statePage = vm.runInContext('testPage()', context);
statePage.notify = () => {};
for (const response of [null, {}, { write: null }, { delivery: {} }, { write: {}, delivery: { latest: {} } }]) {
  statePage.setLetter(response);
  assert.equal(statePage.letterCanRetry(), false);
  assert.equal(statePage.letterDeliveryCounts(), '待发送 0 · 待重试 0 · 已暂停 0');
  assert.doesNotMatch(statePage.letterWriteStatus(), /没有旧内容可收|信已写好/);
  assert.doesNotThrow(() => statePage.letterDeliveryDetail());
}
const at = Date.UTC(2026, 9, 25, 12);
for (const [state, label] of [
  ['writing', '正在写信'], ['recovering', '已有恢复任务，正在恢复写信'], ['written', '信已写好'],
  ['empty', '没有旧内容可收，本次未写信'], ['failed', '写信失败，旧聊天仍保留'], ['future', '写信状态未知']
]) {
  statePage.setLetter({ write: { state, at } });
  assert.equal(statePage.letterWriteStatus(), label);
  assert.equal(statePage.letterTime(statePage.letter.write.at), statePage.fmt(at));
  assert.equal(statePage.sectionNeeds('thinking'), state === 'failed');
}
assert.equal(statePage.letterTime(null), '暂无记录');
statePage.setLetter({ write: { state: 'written', at: NaN }, delivery: { pending: -1, failed: '1', blocked: Infinity, latest: { at: 1e100 } } });
assert.equal(statePage.letterTime(statePage.letter.write.at), '暂无记录');
assert.equal(statePage.letter.delivery.latest.at, null);
assert.equal(statePage.letterCanRetry(), false);
console.log('PASS letter write states distinguish failure, no content, and recovery; missing or invalid fields are safe');
const unsafeError = '发送失败：<img src=x onerror=unsafe()> & "请重试"';
const snapshot = (status, failed = 0, blocked = 0, canRetry = failed > 0 || blocked > 0) => ({
  canRetry,
  write: { state: 'written', at, error: unsafeError },
  delivery: { pending: 2, failed, blocked, latest: { id: 'letter_1', at, status, attempts: 6, lastError: unsafeError, sentAt: status === 'sent' ? at + 1000 : null } }
});
for (const [status, label] of [['pending', /待发送/], ['sent', /已确认送达/], ['failed', /发送失败/], ['blocked', /已暂停/]]) {
  statePage.setLetter(snapshot(status, status === 'failed' ? 1 : 0, status === 'blocked' ? 1 : 0));
  assert.match(statePage.letterDeliveryStatus(), label);
  assert.match(statePage.letterDeliveryDetail(), /已尝试 6 次/);
  assert.equal(statePage.letterCanRetry(), status === 'failed' || status === 'blocked');
  assert.equal(statePage.sectionNeeds('thinking'), statePage.letterCanRetry());
  assert.equal(statePage.letterDeliveryDetail().includes('确认送达：'), status === 'sent');
}
// Older failures must remain retryable even when the latest letter was sent successfully.
statePage.config = { fields: [{ key: 'THINKING_EFFORT', kind: 'choice', value: '', fromWorker: '' }] };
statePage.setLetter(snapshot('sent', 3, 4));
assert.equal(statePage.letterCanRetry(), true);
assert.equal(statePage.letterDeliveryCounts(), '待发送 2 · 待重试 3 · 已暂停 4');
assert.match(statePage.sectionSummary('thinking'), /信已写好.*待重试 3.*已暂停 4/);
// Failures left only for an earlier Aelios address or namespace: retrying cannot resend them, so no button.
statePage.setLetter(snapshot('failed', 2, 1, false));
assert.equal(statePage.letterCanRetry(), false);
assert.equal(statePage.letterDeliveryCounts(), '待发送 2 · 待重试 2 · 已暂停 1');
statePage.setLetter(snapshot('sent', 3, 4));
const letterPanel = html.slice(html.indexOf('<template x-if="configSection === \'thinking\'">'), html.indexOf('<template x-for="meta in plainFields(groupOf(configSection))"'));
assert.ok(letterPanel.length > 0 && !letterPanel.includes('x-html'));
for (const binding of ['letterWriteStatus()', "'最近写信时间：' + letterTime(letter.write && letter.write.at)", 'letter.write && letter.write.error', 'letterDeliveryStatus()', 'letterDeliveryCounts()', 'letterDeliveryDetail()', 'letter.delivery.latest && letter.delivery.latest.lastError', 'letterError']) {
  assert.ok(letterPanel.includes('x-text="' + binding + '"'), binding + ' uses text-only binding');
}
assert.equal(statePage.letter.write.error, unsafeError, 'raw error is kept as text, not interpolated into HTML');
assert.equal(statePage.letter.delivery.latest.lastError, unsafeError);
assert.ok(letterPanel.includes('x-show="letterCanRetry()"'));
assert.match(letterPanel, /只重发已写好的信，不调用模型、不重写信/);
assert.match(letterPanel, /最多自动尝试 6 次/);
assert.match(letterPanel, /确认送达不等同于 Aelios 后台记忆处理已完成/);
console.log('PASS delivery states and queue counts stay separate; retry visibility follows what retry can resend, including older failures; error bindings use x-text, never x-html');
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
assert.match(statePage.letterDeliveryStatus(), /已暂停/);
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
assert.match(statePage.letterError, /^重试同步失败：/);
await statePage.loadLetter();
assert.equal(statePage.letterBusy, '');
assert.match(statePage.letterError, /^读取交接信状态失败/);
assert.match(statePage.letterWriteStatus(), /信已写好/, 'a read failure does not invent an empty or failed write');
assert.equal(statePage.sectionNeeds('thinking'), true);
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
await configPage.openConfig();
assert.deepEqual(configCalls, ['/web/config', '/web/letter']);
assert.equal(configPage.view, 'config');
assert.equal(configPage.letter.write.state, 'written');
failRead = true;
await configPage.saveConfig('LETTER_TOKEN_THRESHOLD', '50000');
assert.deepEqual(configCalls.slice(2), ['/web/config', '/web/letter']);
assert.equal(configPage.field('LETTER_TOKEN_THRESHOLD').value, '50000');
assert.equal(configPage.configError.LETTER_TOKEN_THRESHOLD, '');
assert.match(configPage.letterError, /读取交接信状态失败/);
assert.equal(configPage.configBusy, '');
console.log('PASS opening and saving config read /web/letter; a failed status read does not misreport a successful settings save');
