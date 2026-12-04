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
const { ConfigService } = await (async () => {
  try {
    await build({
      stdin: { contents: 'export { ConfigService } from "./src/resident/config-service";', resolveDir: process.cwd() },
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
  const open = () => {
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
      telegramToken: () => "",
      telegramTokenChanged: async () => {},
      reconcileSchedules: async () => {},
      rearmAlarms: async () => {},
      canOfferProactiveCall: () => true,
      cancelProactiveCalls: async () => {},
      resetWecom: async () => {},
      forgetAeliosBoot: async () => {},
      retryLetterDelivery: () => {}
    };
    return new ConfigService(host);
  };
  return { open };
}

const MODEL = "WEB_FETCH_MODEL";

test("a model is copied once and then each resident keeps its own value", (t) => {
  const { open } = fixture(t);
  const source = open();
  const target = open();
  source.storeConfig(MODEL, "openai/gpt-4.1-mini");
  target.storeConfig(MODEL, "old-model");

  assert.deepEqual(source.webConfigForApplyAll(MODEL), { value: "openai/gpt-4.1-mini" });
  assert.deepEqual(target.webApplyConfigFrom(MODEL, "openai/gpt-4.1-mini", true), { overwritten: true });
  assert.equal(target.cfg[MODEL], "old-model", "a dry run writes nothing");

  assert.deepEqual(target.webApplyConfigFrom(MODEL, "openai/gpt-4.1-mini"), { overwritten: true });
  assert.equal(target.cfg[MODEL], "openai/gpt-4.1-mini");
  source.storeConfig(MODEL, "new-source-model");
  assert.equal(target.cfg[MODEL], "openai/gpt-4.1-mini", "no inheritance after the copy");

  const empty = open();
  assert.match(empty.webConfigForApplyAll(MODEL).error, /还没有保存/);
  assert.match(source.webConfigForApplyAll("TG_BOT_TOKEN").error, /不能应用/);
  assert.match(source.webApplyConfigFrom("TG_BOT_TOKEN", "x").error, /不能应用/);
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