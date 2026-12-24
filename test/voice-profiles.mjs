// Exercise ConfigService with real SQLite rows, including ones written before voice profiles.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync("node_modules/.cache/voice-profiles-");
const out = resolve(dir, "test.mjs");
const { ConfigService, speaker } = await (async () => {
  try {
    await build({
      stdin: { contents: 'export { ConfigService } from "./src/resident/config-service"; export { speaker } from "./src/voice";', resolveDir: process.cwd() },
      bundle: true, packages: "external", platform: "node", format: "esm", outfile: out, logLevel: "error"
    });
    return await import(pathToFileURL(out).href);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

function fixture(t, env = {}) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const host = {
    env,
    residentId: () => "default",
    sql(strings, ...params) {
      const statement = db.prepare(strings.join("?"));
      if (statement.columns().length) return statement.all(...params);
      statement.run(...params);
      return [];
    },
    gptTakes: async () => ({ model: '', pro: false, flex: false, refused: false }),
    telegramState: async () => ({}), wecomState: async () => ({}), canOfferProactiveCall: () => true
  };
  const open = () => new ConfigService(host);
  return { open, config: open() };
}

const eleven = { VOICE_ID: "eleven-voice", VOICE_MODEL: "eleven_v3", VOICE_API_KEY: "fixture-eleven-key" };
const cartesia = { VOICE_ID: "cartesia-voice", VOICE_MODEL: "sonic-3.5", VOICE_API_KEY: "fixture-cartesia-key" };
const keys = Object.keys(eleven);
const voice = (config) => Object.fromEntries(keys.map(key => [key, config.cfg[key] ?? ""]));
const field = (view, key) => view.fields.find(item => item.key === key);
const set = (config, values) => {
  for (const [key, value] of Object.entries(values)) config.storeConfig(key, value);
};

function assertKeyState(view, saved, workerHas = false) {
  assert.deepEqual(field(view, "VOICE_API_KEY"), { key: "VOICE_API_KEY", kind: "secret", applyAll: true, value: "", fromWorker: "", saved, workerHas });
  for (const value of [eleven.VOICE_API_KEY, cartesia.VOICE_API_KEY]) assert.ok(!JSON.stringify(view).includes(value));
}

test("provider profiles restore all three fields across switching, turning off, and reopening the resident", async (t) => {
  const { open, config } = fixture(t);
  set(config, { VOICE_PROVIDER: "elevenlabs", ...eleven });
  assertKeyState(await config.webConfig(), true);
  config.storeConfig("VOICE_PROVIDER", "cartesia");
  assert.deepEqual(voice(config), { VOICE_ID: "", VOICE_MODEL: "", VOICE_API_KEY: "" });
  assert.equal(speaker(config.cfg), null);
  assertKeyState(await config.webConfig(), false);
  set(config, cartesia);
  config.storeConfig("VOICE_PROVIDER", "elevenlabs");
  assert.deepEqual(voice(config), eleven);
  config.storeConfig("VOICE_PROVIDER", "off");
  assertKeyState(await config.webConfig(), false);
  const reopened = open();
  reopened.storeConfig("VOICE_PROVIDER", "cartesia");
  assert.deepEqual(voice(reopened), cartesia);
  reopened.storeConfig("VOICE_API_KEY", "");
  reopened.storeConfig("VOICE_PROVIDER", "elevenlabs");
  assert.deepEqual(voice(reopened), eleven);
  reopened.storeConfig("VOICE_PROVIDER", "cartesia");
  assertKeyState(await reopened.webConfig(), false);
});

test("a switch as the first action after upgrading saves legacy rows under the previous provider", (t) => {
  const { open, config } = fixture(t);
  config.saveSetting("env:VOICE_PROVIDER", "elevenlabs");
  for (const key of keys) config.saveSetting(`env:${key}`, eleven[key]);
  config.storeConfig("VOICE_PROVIDER", "cartesia");
  assert.equal(speaker(config.cfg), null);
  for (const key of keys) assert.equal(config.settings(`env:${key}`), undefined);
  const reopened = open();
  reopened.storeConfig("VOICE_PROVIDER", "elevenlabs");
  assert.deepEqual(voice(reopened), eleven);
});

test("Worker voice defaults stay with the Worker provider and are masked on another provider", async (t) => {
  const { config } = fixture(t, { VOICE_PROVIDER: "cartesia", ...cartesia });
  assert.deepEqual(voice(config), cartesia);
  assertKeyState(await config.webConfig(), false, true);
  config.storeConfig("VOICE_PROVIDER", "elevenlabs");
  assert.equal(speaker(config.cfg), null);
  const changed = await config.webConfig();
  assert.equal(field(changed, "VOICE_ID").fromWorker, "");
  assert.equal(field(changed, "VOICE_MODEL").fromWorker, "");
  assertKeyState(changed, false);
  config.storeConfig("VOICE_PROVIDER", "");
  assert.deepEqual(voice(config), cartesia);
});

test("when the provider was picked on the web, its legacy Worker key follows that choice across restarts", async (t) => {
  const { config, open } = fixture(t, { VOICE_API_KEY: eleven.VOICE_API_KEY });
  config.saveSetting("env:VOICE_PROVIDER", "elevenlabs");
  config.storeConfig("VOICE_PROVIDER", "cartesia");
  assertKeyState(await open().webConfig(), false);
  const reopened = open();
  reopened.storeConfig("VOICE_PROVIDER", "elevenlabs");
  assert.equal(reopened.cfg.VOICE_API_KEY, eleven.VOICE_API_KEY);
  assertKeyState(await reopened.webConfig(), false, true);
});

test("a stale tab cannot save its voice key to another provider, while calls without a provider still work", async (t) => {
  const { config } = fixture(t);
  config.storeConfig("VOICE_PROVIDER", "elevenlabs");
  assertKeyState(await config.webSetConfig("VOICE_API_KEY", eleven.VOICE_API_KEY, "elevenlabs"), true);
  config.storeConfig("VOICE_PROVIDER", "cartesia");
  const rejected = await config.webSetConfig("VOICE_API_KEY", "stale-key", "elevenlabs");
  assert.match(rejected.error, /刷新设置页再保存/);
  assertKeyState(await config.webConfig(), false);
  assertKeyState(await config.webSetConfig("VOICE_API_KEY", cartesia.VOICE_API_KEY), true);
  config.storeConfig("VOICE_PROVIDER", "elevenlabs");
  assert.equal(config.cfg.VOICE_API_KEY, eleven.VOICE_API_KEY);
  config.storeConfig("VOICE_PROVIDER", "cartesia");
  assert.equal(config.cfg.VOICE_API_KEY, cartesia.VOICE_API_KEY);
});
