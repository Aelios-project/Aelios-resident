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

  // With Aelios updated from here too: a row each, one button, one token.
  const two = vm.runInContext('testPage()', context);
  const their = { current: 'v1.0.0', latest: 'v1.2.0', state: 'available', error: null, badToken: false, admin: null };
  const show = (own, aelios) => { two.update.info = { ...base, connected: true, ...own, aelios: { ...their, ...aelios } }; };
  const upToDate = { newer: false, latest: 'v1.0.0' };
  page.update.info = { ...base, aelios: null };
  assert.equal(page.updateRows().length, 0);
  show({ canUpdate: true });
  assert.deepEqual(Array.from(two.updateRows(), (row) => row.text), ['v1.0.0 → v1.1.0', 'v1.0.0 → v1.2.0']);
  assert.deepEqual([two.updateSummary(), two.updateCan(), two.updateAsks()], ['可更新', true, false]);
  show(upToDate);
  assert.deepEqual([two.updateSummary(), two.updateCan()], ['可更新', true], 'only Aelios has a newer one');
  show(upToDate, { state: 'current', latest: 'v1.0.0' });
  assert.deepEqual([two.updateSummary(), two.updateLine(), two.updateCan()], ['v1.0.0', '已是最新版本', false]);
  show(upToDate, { state: 'setup' });
  assert.deepEqual([two.updateCan(), two.updateAsks(), two.updateSummary()], [false, true, '需要设置']);
  show({ state: 'running', step: 'Aelios' }, { state: 'running' });
  assert.deepEqual([two.updateSummary(), two.updateLine(), two.updateCan()], ['正在更新', '正在更新 Aelios…', false]);
  show({ state: 'running', step: '下载新版本' });
  assert.equal(two.updateLine(), '正在更新 127号公寓…');
  show(upToDate, { state: 'failed', error: 'Aelios 更新失败（upload_failed）' });
  assert.deepEqual([two.updateTheirError(), two.updateCan(), two.updateAsks(), two.updateLine()], ['Aelios 更新失败（upload_failed）', true, false, '']);
  show(upToDate, { state: 'failed', badToken: true, error: 'Aelios 更新失败：Token 权限不足，请重新获取' });
  assert.deepEqual([two.updateAsks(), two.updateTokenHint()], [true, 'Aelios 更新失败：Token 权限不足，请重新获取']);
  assert.deepEqual([two.updateSummary(), two.updateCan(), two.updateNeeds()], ['需要设置', false, true], 'trying again would only fail again');
  show({ canUpdate: true }, { state: 'failed', badToken: true, error: 'x' });
  assert.deepEqual([two.updateSummary(), two.updateCan(), two.updateAsks()], ['可更新', true, true], 'the resident itself can still be updated');
  show({ canUpdate: true, state: 'failed', step: 'Aelios', error: 'x' });
  assert.equal(two.updateLine(), '上次更新未完成，请重试', 'cut off before anything was begun here');
  show({ canUpdate: true }, { state: 'unreachable', current: null, latest: null });
  assert.deepEqual([two.updateRows()[1].text, two.updateCan()], ['无法连接', true]);
  show(upToDate, { state: 'connect', admin: 'https://aelios.test/admin' });
  assert.deepEqual([two.updateRows()[1].link, two.updateCan()], ['https://aelios.test/admin', false]);
  // The resident is being replaced: the line says it is updating, and no error is put under it.
  two.api = async () => { throw Object.assign(new Error('正在更新，请稍后重试'), { status: 503 }); };
  show({ state: 'running', step: '切换到新版本' });
  await two.loadUpdate(false);
  assert.deepEqual([two.update.error, two.updateLine()], ['', '正在更新 127号公寓…']);
  show({});
  await two.loadUpdate(false);
  assert.equal(two.update.error, '正在更新，请稍后重试');
  two.update.error = '';
  // The new version answers before the page saw the update end: it still offers to load again.
  two.update.was = 'v1.0.0';
  show({ ...upToDate, state: 'done', goal: 'v1.1.0', current: 'v1.1.0' }, { state: 'current' });
  assert.equal(two.updateReload(), true);
  console.log('PASS update: with Aelios, a row each, one button and one token for both');
}
