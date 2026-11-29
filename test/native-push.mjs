// Real notification service with a SQLite device list and fake transports.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { build } from 'esbuild';

const compiled = await build({ entryPoints: ['src/resident/push-service.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' });
const { PushService } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);

const sent = [];
let webResult;
let nativeResult;
function result(channel, value) {
  if (channel === 'web') webResult = value;
  else nativeResult = value;
}

function fixture(t, home) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const cfg = {};
  const env = { FCM_SERVICE_ACCOUNT: 'synthetic' };
  const storage = new Map([['origin', 'https://resident.test']]);
  if (!home) {
    sent.length = 0;
    webResult = { ok: true };
    nativeResult = { ok: true };
  }
  const service = new PushService({
    sql(strings, ...values) {
      assert.ok(!home, 'only the default resident uses SQLite for push devices');
      const statement = db.prepare(strings.join('?'));
      if (statement.columns().length) return statement.all(...values);
      statement.run(...values);
      return [];
    },
    residentId: home ? 'second' : 'default',
    cfg: () => cfg,
    env,
    storage: { get: async key => storage.get(key), put: async (key, value) => storage.set(key, value) },
    pushHome: async () => home,
    webIdentity: () => ({ name: 'Synthetic resident', avatar: null }),
    makeKeys: async () => ({ publicKey: 'synthetic', privateKey: 'synthetic' }),
    async sendWebPush(target, payload) {
      sent.push({ channel: 'web', target, payload: JSON.parse(payload) });
      return webResult;
    },
    fcmClient: {
      async send(secret, token, payload) {
        sent.push({ channel: 'native', token, payload: JSON.parse(payload) });
        return secret ? nativeResult : { skipped: true };
      }
    }
  });
  return { service, db, cfg, env };
}

const webTarget = {endpoint:'https://push.example.test/device', keys:{p256dh:'synthetic', auth:'synthetic'}};
test('native registration shares SQLite list, rotates without a phantom device, validates and unregisters from any resident', async t => {
  const { service: home, db } = fixture(t), other = fixture(t, home).service;
  home.pushDeviceAdd(webTarget);
  assert.equal((await other.nativePushSubscribe('old:token')).devices, 2);
  assert.equal((await other.nativePushSubscribe('old:token')).devices, 2);
  assert.equal((await other.nativePushSubscribe('new:token', 'old:token')).devices, 2);
  assert.deepEqual(db.prepare('SELECT endpoint FROM res_push_targets ORDER BY endpoint').all().map(row => row.endpoint), ['fcm:new:token',webTarget.endpoint].sort());
  assert.ok('error' in await home.nativePushSubscribe('bad\ntoken'));
  assert.ok('error' in await home.nativePushSubscribe('valid', {}));
  assert.ok('error' in await home.nativePushUnsubscribe('https://not-a-token'));
  assert.equal((await other.nativePushUnsubscribe('new:token')).devices, 1);
  assert.equal(home.pushDevices(), 1);
  assert.throws(() => other.nativePushDeviceAdd('token'));
});
test('native and browser devices obey the existing shared device cap', async t => {
  const { service: home, cfg, env } = fixture(t); home.pushDeviceAdd(webTarget);
  for (let i=0;i<15;i++) await home.nativePushSubscribe(`token-${i}`);
  assert.equal(home.pushDevices(), 10);
});
test('every central push fans out with identical content and resident URL; missing secret leaves web delivery working', async t => {
  const { service: home, env } = fixture(t), other = fixture(t, home).service;
  home.pushDeviceAdd(webTarget); await home.nativePushSubscribe('native:token');
  assert.deepEqual(await other.push({title:'Title',body:'Body',tag:'chat'}), {sent:2,failed:[]});
  assert.equal(sent.length, 2); assert.deepEqual(sent[0].payload,sent[1].payload);
  assert.equal(sent[0].payload.url,'/?r=second');
  sent.length = 0; env.FCM_SERVICE_ACCOUNT = undefined;
  assert.deepEqual(await home.push({title:'Title',body:'Body',tag:'test'}), {sent:1,failed:[]});
  assert.equal(home.pushDevices(),2);
});
test('off/on/always delivery policy applies before either transport', async t => {
  const { service: home, cfg, env } = fixture(t); home.pushDeviceAdd(webTarget); await home.nativePushSubscribe('native:token');
  cfg.WEB_PUSH='off'; await home.pushOut('alarm','proactive'); assert.equal(sent.length,0);
  cfg.WEB_PUSH='on'; await home.pushOut('task','delivered'); assert.equal(sent.length,0);
  await home.pushOut('checkin','proactive'); assert.equal(sent.length,2);
  cfg.WEB_PUSH='always'; await home.pushOut('task','delivered'); assert.equal(sent.length,4);
  await home.pushOut('reply','reply'); assert.equal(sent.length,6);
});
test('expired native devices are deleted while transient errors retain devices and web delivery continues', async t => {
  const { service: home, cfg, env } = fixture(t); home.pushDeviceAdd(webTarget); await home.nativePushSubscribe('native:token');
  result('native',{gone:true}); assert.equal((await home.pushToDevices('{}',{urgency:'high',topic:'chat'})).sent,1);
  assert.equal(home.pushDevices(),1);
  await home.nativePushSubscribe('native:token'); result('native',{error:'FCM unavailable'});
  const response=await home.pushToDevices('{}',{urgency:'high',topic:'chat'});
  assert.equal(response.sent,1); assert.deepEqual(response.failed,['FCM unavailable']); assert.equal(home.pushDevices(),2);
});
test('without the FCM secret a native device cannot sign up, and the page is told', async t => {
  const { service: home, cfg, env } = fixture(t); env.FCM_SERVICE_ACCOUNT = '';
  assert.match((await home.nativePushSubscribe('native:token')).error, /FCM_SERVICE_ACCOUNT/);
  assert.equal(home.pushDevices(), 0);
  assert.equal((await home.webPush()).native, false);
  env.FCM_SERVICE_ACCOUNT = 'synthetic';
  assert.equal((await home.webPush()).native, true);
});
