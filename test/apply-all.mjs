// One-time "apply to all residents" copies: the source value is written as each target's own setting,
// later edits stay independent, and a copied Xiaohongshu cookie never appears in a page-facing list.
// Usage: node test/apply-all.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync("node_modules/.cache/apply-all-");
const out = resolve(dir, "test.mjs");
const { ConfigService, fieldOf } = await (async () => {
  try {
    await build({
      stdin: { contents: 'export { ConfigService } from "./src/resident/config-service"; export { fieldOf } from "./src/config";', resolveDir: process.cwd() },
      bundle: true, packages: "external", platform: "node", format: "esm", outfile: out, logLevel: "error"
    });
    return await import(pathToFileURL(out).href);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

function fixture(t, env = {}) {
  const dbs = [];
  t.after(() => {
    for (const db of dbs) db.close();
  });
  const open = (calls = { canCall: true, cancelled: 0 }) => {
    const db = new DatabaseSync(":memory:");
    dbs.push(db);
    const sql = (strings, ...params) => {
      const statement = db.prepare(strings.join("?"));
      if (statement.columns().length) return statement.all(...params);
      statement.run(...params);
      return [];
    };
    const host = {
      env,
      residentId: () => "default",
      sql,
      storeSql: sql,
      writingLetter: () => false,
      addNotice() {},
      webHistoryChanged() {},
      media: () => ({ get: () => null, put: () => ({ error: "no media" }), remove() {}, typeOf: () => null }),
      avatarMaxBytes: 1024,
      groupIcon: () => false,
      lastUsage: async () => null,
      memoryOff: async () => false,
      tryModel: async () => true,
      telegramState: async () => ({}),
      wecomState: async () => ({}),
      gptTakes: async () => ({ model: '', pro: false, flex: false, refused: false }),
      telegramToken: () => "",
      telegramTokenChanged: async () => {},
      reconcileSchedules: async () => {},
      rearmAlarms: async () => {},
      canOfferProactiveCall: () => calls.canCall,
      cancelProactiveCalls: async () => {
        calls.cancelled += 1;
      },
      resetWecom: async () => {},
      forgetAeliosBoot: async () => {},
      retryLetterDelivery: () => {}
    };
    return new ConfigService(host);
  };
  return { open };
}

const MODEL = "WEB_FETCH_MODEL";

test("a model is copied once and then each resident keeps its own value", async (t) => {
  const { open } = fixture(t);
  const source = open();
  const target = open();
  source.storeConfig(MODEL, "openai/gpt-4.1-mini");
  target.storeConfig(MODEL, "old-model");

  assert.deepEqual(source.webConfigForApplyAll(MODEL), { value: "openai/gpt-4.1-mini" });
  assert.deepEqual(await target.webApplyConfigFrom(MODEL, "openai/gpt-4.1-mini", true), { overwritten: true });
  assert.equal(target.cfg[MODEL], "old-model", "a dry run writes nothing");

  assert.deepEqual(await target.webApplyConfigFrom(MODEL, "openai/gpt-4.1-mini"), { overwritten: true });
  assert.equal(target.cfg[MODEL], "openai/gpt-4.1-mini");
  source.storeConfig(MODEL, "new-source-model");
  assert.equal(target.cfg[MODEL], "openai/gpt-4.1-mini", "no inheritance after the copy");

  const empty = open();
  assert.match(empty.webConfigForApplyAll(MODEL).error, /还没有保存/);
  assert.match(source.webConfigForApplyAll("TG_BOT_TOKEN").error, /不能应用/);
  assert.match((await source.webApplyConfigFrom("TG_BOT_TOKEN", "x")).error, /不能应用/);
});

test("the Xiaohongshu cookie is copied as this resident's own site key, without other headers", (t) => {
  const { open } = fixture(t);
  const source = open();
  const target = open();
  const cookie = "session=source; token=abc";
  assert.deepEqual(source.webAddSite("www.xiaohongshu.com", `Cookie: ${cookie}\nAuthorization: Bearer source-other`), {
    sites: [{ host: "www.xiaohongshu.com", names: ["Cookie", "Authorization"] }]
  });
  target.webAddSite("xiaohongshu.com", "Cookie: old-cookie\nX-Keep: yes");

  const picked = source.webXhsCookieForApplyAll("www.xiaohongshu.com");
  assert.deepEqual(picked, { host: "www.xiaohongshu.com", cookie });
  assert.deepEqual(target.webApplyXhsCookieFrom(picked.host, picked.cookie, true), { overwritten: true });
  assert.deepEqual(target.siteKeys(), [{ host: "xiaohongshu.com", headers: { Cookie: "old-cookie", "X-Keep": "yes" } }], "dry run writes nothing");

  assert.deepEqual(target.webApplyXhsCookieFrom(picked.host, picked.cookie), { overwritten: true });
  assert.deepEqual(target.siteKeys(), [{ host: "xiaohongshu.com", headers: { "X-Keep": "yes", Cookie: cookie } }]);
  assert.deepEqual(source.siteKeys(), [{ host: "www.xiaohongshu.com", headers: { Cookie: cookie, Authorization: "Bearer source-other" } }], "the source is untouched");
  const listed = JSON.stringify(target.webSites());
  assert.ok(!listed.includes("session=source") && !listed.includes("source-other") && !listed.includes("old-cookie"), listed);
});

test("a target without a Xiaohongshu key gets one, and aliases without a cookie keep their other headers", (t) => {
  const { open } = fixture(t);
  const fresh = open();
  assert.deepEqual(fresh.webApplyXhsCookieFrom("www.xiaohongshu.com", "a=1"), { overwritten: false });
  assert.deepEqual(fresh.siteKeys(), [{ host: "www.xiaohongshu.com", headers: { Cookie: "a=1" } }]);

  const alias = open();
  alias.webAddSite("rednote.com", "Authorization: keep-me");
  assert.deepEqual(alias.webApplyXhsCookieFrom("www.xiaohongshu.com", "a=1"), { overwritten: false });
  assert.deepEqual(alias.siteKeys(), [{ host: "rednote.com", headers: { Authorization: "keep-me", Cookie: "a=1" } }]);

  const both = open();
  both.webAddSite("xiaohongshu.com", "Cookie: old-bare");
  both.webAddSite("www.rednote.com", "Cookie: old-rednote\nX-Keep: yes");
  assert.deepEqual(both.webApplyXhsCookieFrom("www.xiaohongshu.com", "new=1"), { overwritten: true });
  assert.deepEqual(both.siteKeys(), [
    { host: "xiaohongshu.com", headers: { Cookie: "new=1" } },
    { host: "www.rednote.com", headers: { "X-Keep": "yes", Cookie: "new=1" } }
  ], "every alias that had a cookie now has the copied one");

  assert.match(fresh.webApplyXhsCookieFrom("example.com", "a=1").error, /只能应用小红书/);
});
test("every recommended setting is opted in, and identity/channel settings are not", () => {
  const recommended = [
    "AI_GATEWAY_ID", "WEB_SEARCH", "TAVILY_API_KEY", "BRAVE_API_KEY", "PERPLEXITY_API_KEY", "WEB_LEARN",
    "WEB_FETCH", "XHS_READ", "READING_NOTES", "WEB_FETCH_MODEL", "XAI_API_KEY", "XAI_MODEL",
    "CLOUD_TASKS", "CLOUD_TASK_MODEL", "CLOUD_TASK_HTTP", "VOICE_PROVIDER", "VOICE_API_KEY", "VOICE_MODEL",
    "VOICE_BASE_URL"
  ];
  for (const key of recommended) assert.equal(fieldOf(key)?.applyAll, true, key);
  for (const key of ["RESIDENT_NAME", "AELIOS_IDENTITY", "AELIOS_NAMESPACE", "TG_BOT_TOKEN", "WECOM_SECRET", "VOICE_ID", "CLOUD_TASK_GITHUB_TOKEN"]) {
    assert.notEqual(fieldOf(key)?.applyAll, true, key);
  }
});

test("a secret setting is copied server-side and never appears in the settings view", async (t) => {
  const { open } = fixture(t);
  const source = open();
  const target = open();
  source.storeConfig("XAI_API_KEY", "xai-secret");
  target.storeConfig("XAI_API_KEY", "old-secret");
  assert.deepEqual(source.webConfigForApplyAll("XAI_API_KEY"), { value: "xai-secret" });
  assert.deepEqual(await target.webApplyConfigFrom("XAI_API_KEY", "xai-secret", true), { overwritten: true });
  assert.deepEqual(await target.webApplyConfigFrom("XAI_API_KEY", "xai-secret"), { overwritten: true });
  assert.equal(target.cfg.XAI_API_KEY, "xai-secret");
  const view = await target.webConfig();
  const field = view.fields.find((item) => item.key === "XAI_API_KEY");
  assert.equal(field.saved, true);
  assert.equal(field.value, "");
  assert.equal(field.applyAll, true);
  assert.ok(!JSON.stringify(view).includes("xai-secret"), "the copied secret is not echoed");
});

test("voice model and key copy only to a resident on the same provider", async (t) => {
  const { open } = fixture(t);
  const source = open();
  const target = open();
  const other = open();
  source.storeConfig("VOICE_PROVIDER", "elevenlabs");
  source.storeConfig("VOICE_MODEL", "eleven_v3");
  source.storeConfig("VOICE_API_KEY", "eleven-secret");
  target.storeConfig("VOICE_PROVIDER", "elevenlabs");
  target.storeConfig("VOICE_MODEL", "old-model");
  other.storeConfig("VOICE_PROVIDER", "cartesia");

  const model = source.webConfigForApplyAll("VOICE_MODEL");
  assert.deepEqual(model, { value: "eleven_v3", provider: "elevenlabs" });
  assert.deepEqual(await target.webApplyConfigFrom("VOICE_MODEL", model.value, false, model.provider), { overwritten: true });
  assert.equal(target.cfg.VOICE_MODEL, "eleven_v3");
  assert.match((await other.webApplyConfigFrom("VOICE_MODEL", model.value, false, model.provider)).error, /语音供应商/);

  const key = source.webConfigForApplyAll("VOICE_API_KEY");
  assert.deepEqual(key, { value: "eleven-secret", provider: "elevenlabs" });
  assert.deepEqual(await target.webApplyConfigFrom("VOICE_API_KEY", key.value, false, key.provider), { overwritten: false });
  assert.equal(target.cfg.VOICE_API_KEY, "eleven-secret");

  const view = await target.webConfig();
  const field = view.fields.find((item) => item.key === "VOICE_API_KEY");
  assert.equal(field.saved, true);
  assert.equal(field.value, "");
  assert.equal(field.applyAll, true);
  assert.ok(!JSON.stringify(view).includes("eleven-secret"), "the copied voice key is not echoed");
});

test("a copied voice setting that leaves no way to call cancels the target's planned calls, as saving it does", async (t) => {
  const { open } = fixture(t);
  const source = open();
  const calls = { canCall: false, cancelled: 0 };
  const target = open(calls);
  source.storeConfig("VOICE_PROVIDER", "elevenlabs");
  target.storeConfig("VOICE_PROVIDER", "cartesia");
  const provider = source.webConfigForApplyAll("VOICE_PROVIDER");
  assert.deepEqual(await target.webApplyConfigFrom("VOICE_PROVIDER", provider.value, true), { overwritten: true });
  assert.equal(calls.cancelled, 0, "a preview changes nothing");
  assert.deepEqual(await target.webApplyConfigFrom("VOICE_PROVIDER", provider.value), { overwritten: true });
  assert.equal(calls.cancelled, 1);
  calls.canCall = true;
  await target.webApplyConfigFrom("VOICE_PROVIDER", provider.value);
  assert.equal(calls.cancelled, 1, "a voice that can still call keeps the calls");
});
