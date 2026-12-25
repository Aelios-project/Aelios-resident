import assert from 'node:assert/strict';
import vm from 'node:vm';
import { html, context, page } from "./harness.mjs";

// The update row and card (src/self-update.ts): what they say in each state, and the token page link comes from the server.
{
  const page = vm.runInContext('testPage()', context);
  const calls = [];
  page.notify = () => {};
  const base = { current: 'v1.0.0', latest: 'v1.1.0', newer: true, connected: false, state: 'idle', step: null, goal: null, error: null, checkError: null, canUpdate: false, tokenPage: 'https://dash.cloudflare.com/x' };
  page.update.info = { ...base };
  assert.equal(page.updateSummary(), 'v1.1.0 可更新');
  assert.equal(page.updateNeeds(), true);
  assert.match(page.updateLine(), /当前版本 v1\.0\.0，可更新到 v1\.1\.0/);
  page.update.info = { ...base, current: null };
  assert.match(page.updateLine(), /由手动部署/);
  page.update.info = { ...base, state: 'running', step: '上传网页文件' };
  assert.equal(page.updateLine(), '正在更新：上传网页文件…');
  page.update.info = { ...base, state: 'failed', error: '签名校验失败' };
  assert.equal(page.updateLine(), '更新失败：签名校验失败');
  page.update.info = { ...base, state: 'done', goal: 'v1.1.0' };
  assert.match(page.updateLine(), /已更新到 v1\.1\.0/);
  page.update.info = { ...base, newer: false, latest: 'v1.0.0' };
  assert.equal(page.updateNeeds(), false);
  assert.match(page.updateLine(), /已是最新版本/);
  page.api = async (path, options) => {
    calls.push([path, options && options.body]);
    return { ...base, connected: true, canUpdate: true };
  };
  page.update.token = '  tok  ';
  await page.connectUpdate();
  assert.equal(JSON.stringify(calls), JSON.stringify([['/web/update/connect', { token: 'tok' }]]));
  assert.equal(page.update.token, '');
  assert.equal(page.update.info.connected, true);
  page.api = async () => { throw new Error('Token 无法访问此住户'); };
  page.update.token = 'x';
  await page.connectUpdate();
  assert.equal(page.update.error, 'Token 无法访问此住户');
  assert.ok(html.includes('x-show="!miniApp && update.open"'), 'the update card is for the web door key only');
  assert.ok(!/update\.[a-z]+"[^>]*x-html/.test(html), 'update text is bound with x-text');
  console.log('PASS update: the row and card say where it stands, connect sends the trimmed token and shows refusals');
}
