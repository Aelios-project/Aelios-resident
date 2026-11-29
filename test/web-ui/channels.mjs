import assert from 'node:assert/strict';
import vm from 'node:vm';
import { html, context, copy } from "./harness.mjs";

// The chat doors as steps: a door not started is just a button; the first step not done is open, the rest fold.
const doors = vm.runInContext('testPage()', context);
const imFields = (values) => ['TG_BOT_TOKEN', 'TG_ALLOWED', 'WECOM_ALLOWED', 'WECOM_CORP_ID', 'WECOM_AGENT_ID', 'WECOM_SECRET', 'WECOM_RELAY_URL', 'WECOM_RELAY_KEY', 'WECOM_TOKEN', 'WECOM_AES_KEY', 'WECOM_STICKERS', 'WECOM_STICKER_BACKGROUND']
  .map((key) => ({ key, kind: /TOKEN$|SECRET|KEY$/.test(key) && key !== 'TG_ALLOWED' ? 'secret' : key === 'WECOM_STICKERS' ? 'choice' : 'text', value: values[key] || '', fromWorker: '', saved: Boolean(values[key]), choices: ['on', 'off'] }));
doors.config = { fields: imFields({}), telegram: { from: null }, wecom: { gap: 'off' } };
assert.equal(doors.doorIdle('telegram'), true);
assert.equal(doors.doorIdle('wecom'), true);
assert.deepEqual(copy(doors.doorPill('telegram')), { text: '没接', cls: '' });
doors.toggleStep('wecom', 'start');
assert.equal(doors.doorIdle('wecom'), false, 'the button opens its steps');
assert.deepEqual(copy(doors.doorSteps('wecom').map((step) => [step.id, step.state, step.open])), [['app', 'now', true], ['relay', 'later', false], ['receive', 'later', false], ['who', 'later', false], ['stickers', 'extra', false]]);
doors.config = { fields: imFields({ WECOM_CORP_ID: 'ww1', WECOM_AGENT_ID: '1000002', WECOM_SECRET: 's' }), telegram: { from: null }, wecom: { gap: 'WECOM_RELAY_URL' } };
assert.deepEqual(copy(doors.doorSteps('wecom').map((step) => step.state)), ['done', 'now', 'later', 'later', 'extra']);
assert.deepEqual(copy(doors.doorPill('wecom')), { text: '差 3 步', cls: 'warn' });
assert.equal(doors.doorSteps('wecom')[0].open, false, 'a step done folds away');
doors.toggleStep('wecom', 'app');
assert.equal(doors.doorSteps('wecom')[0].open, true, 'and opens again when tapped');
assert.equal(doors.stepSummary(doors.doorSteps('wecom')[0]), '都填好了');
assert.ok(doors.doorSteps('wecom')[2].url, 'the receive step shows the address to paste into WeCom');
doors.config = { fields: imFields({ TG_BOT_TOKEN: 'x', TG_ALLOWED: '@her' }), telegram: { from: 'page', bot: 'my_bot', here: true }, wecom: { gap: 'off' } };
assert.deepEqual(copy(doors.doorPill('telegram')), { text: '已连', cls: 'ok' });
assert.equal(doors.stepSummary(doors.doorSteps('telegram')[1]), '@her');
doors.config.telegram.here = false;
assert.deepEqual(copy(doors.doorPill('telegram')), { text: '没接好', cls: 'warn' });
assert.ok(html.includes('x-show="!doorIdle(door)"'));
console.log('PASS the chat doors are steps: not started is one button, the step to do is open, the done ones fold with a summary');

// Pills say how a setting stands in colour: to fill in, or saved here.
doors.config = { fields: [{ key: 'VOICE_ID', kind: 'text', value: '', fromWorker: '' }, { key: 'AELIOS_URL', kind: 'text', value: 'https://a.example', fromWorker: '' }], voice: { gap: 'VOICE_ID' } };
assert.equal(doors.tagClass(doors.metaOf('VOICE_ID')), 'warn');
assert.equal(doors.tagClass(doors.metaOf('AELIOS_URL')), 'ok');
console.log('PASS setting pills: 要填 warns, 已存 is calm');
