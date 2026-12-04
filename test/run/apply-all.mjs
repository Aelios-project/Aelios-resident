import assert from "node:assert/strict";
import { MOCK, web, step } from "./helpers.mjs";

export async function applyAll() {
  await fetch(`${MOCK}/__reset`);
  const KEY = "test-web-key";
  const json = async (path, body, key = KEY) => {
    const response = await web(path, key, body);
    const text = await response.text();
    return { status: response.status, text, data: text ? JSON.parse(text) : null };
  };
  const field = async (prefix, key) => (await json(`${prefix}/web/config`)).data.fields.find((f) => f.key === key);
  const add = async (id, name) => {
    const made = await json("/web/residents", { id, name });
    assert.equal(made.status, 200, made.text);
  };

  await add("mochi", "麻薯");
  await add("momo", "默默");

  await step("a saved model is copied once, and later edits stay with the resident that made them", async () => {
    assert.equal((await json("/web/config", { key: "WEB_FETCH_MODEL", text: "openai/gpt-4.1-mini" })).status, 200);
    assert.equal((await json("/r/mochi/web/config", { key: "WEB_FETCH_MODEL", text: "old-model" })).status, 200);
    const preview = await json("/web/residents/apply-all?key=WEB_FETCH_MODEL");
    assert.equal(preview.status, 200, preview.text);
    assert.deepEqual(preview.data.residents, [
      { id: "mochi", name: "麻薯", overwritten: true },
      { id: "momo", name: "默默", overwritten: false }
    ]);
    const applied = await json("/web/residents/apply-all", { key: "WEB_FETCH_MODEL" });
    assert.equal(applied.status, 200, applied.text);
    assert.deepEqual(applied.data.residents, preview.data.residents);
    assert.equal((await field("/r/mochi", "WEB_FETCH_MODEL")).value, "openai/gpt-4.1-mini");
    assert.equal((await field("/r/momo", "WEB_FETCH_MODEL")).value, "openai/gpt-4.1-mini");

    // No inheritance: the source's later change is its own.
    await json("/web/config", { key: "WEB_FETCH_MODEL", text: "new-source-model" });
    assert.equal((await field("/r/mochi", "WEB_FETCH_MODEL")).value, "openai/gpt-4.1-mini");
    assert.equal((await field("/r/momo", "WEB_FETCH_MODEL")).value, "openai/gpt-4.1-mini");

    // A non-default resident can be the source too.
    const fromMochi = await json("/r/mochi/web/residents/apply-all?key=WEB_FETCH_MODEL");
    assert.deepEqual(fromMochi.data.residents, [
      { id: "default", name: "住户", overwritten: true },
      { id: "momo", name: "默默", overwritten: true }
    ]);
    assert.equal((await json("/r/mochi/web/residents/apply-all", { key: "WEB_FETCH_MODEL" })).status, 200);
    assert.equal((await field("", "WEB_FETCH_MODEL")).value, "openai/gpt-4.1-mini");
    assert.equal((await field("/r/momo", "WEB_FETCH_MODEL")).value, "openai/gpt-4.1-mini");
  });

  await step("every recommended setting can be applied to all, and secrets never appear in responses", async () => {
    const config = await json("/web/config");
    const marked = config.data.fields.filter((item) => item.applyAll).map((item) => item.key).sort();
    const expected = [
      "AI_GATEWAY_ID", "WEB_SEARCH", "TAVILY_API_KEY", "BRAVE_API_KEY", "PERPLEXITY_API_KEY", "WEB_LEARN",
      "WEB_FETCH", "XHS_READ", "READING_NOTES", "WEB_FETCH_MODEL", "XAI_API_KEY", "XAI_MODEL",
      "CLOUD_TASKS", "CLOUD_TASK_MODEL", "CLOUD_TASK_HTTP", "VOICE_PROVIDER", "VOICE_API_KEY", "VOICE_MODEL",
      "VOICE_BASE_URL"
    ].sort();
    assert.deepEqual(marked, expected);

    const values = {
      AI_GATEWAY_ID: "gateway",
      WEB_SEARCH: "exa",
      WEB_FETCH: "off",
      XHS_READ: "on",
      READING_NOTES: "off",
      WEB_LEARN: "off",
      XAI_MODEL: "grok-test",
      CLOUD_TASKS: "on",
      CLOUD_TASK_MODEL: "task-model",
      CLOUD_TASK_HTTP: "on",
      VOICE_PROVIDER: "elevenlabs",
      VOICE_MODEL: "eleven_v3",
      VOICE_BASE_URL: "https://voice.example.com"
    };
    for (const [key, text] of Object.entries(values)) {
      assert.equal((await json("/web/config", { key, text })).status, 200, key);
      const preview = await json(`/web/residents/apply-all?key=${encodeURIComponent(key)}`);
      assert.equal(preview.status, 200, `${key}: ${preview.text}`);
      const applied = await json("/web/residents/apply-all", { key });
      assert.equal(applied.status, 200, `${key}: ${applied.text}`);
      for (const prefix of ["/r/mochi", "/r/momo"]) assert.equal((await field(prefix, key)).value, text, `${prefix} ${key}`);
    }

    for (const key of ["TAVILY_API_KEY", "BRAVE_API_KEY", "PERPLEXITY_API_KEY", "XAI_API_KEY", "VOICE_API_KEY"]) {
      const secret = `${key}-secret`;
      assert.equal((await json("/web/config", { key, text: secret })).status, 200, key);
      const applied = await json("/web/residents/apply-all", { key });
      assert.equal(applied.status, 200, `${key}: ${applied.text}`);
      assert.ok(!applied.text.includes(secret), `${key} response must not echo the secret`);
      for (const prefix of ["/r/mochi", "/r/momo"]) {
        const target = await json(`${prefix}/web/config`);
        assert.ok(!target.text.includes(secret), `${prefix} ${key} must not echo the secret`);
        const saved = target.data.fields.find((item) => item.key === key);
        assert.equal(saved.saved, true, `${prefix} ${key}`);
        assert.equal(saved.value, "", `${prefix} ${key}`);
        assert.equal(saved.applyAll, true, `${prefix} ${key}`);
      }
    }
  });

  await step("the Xiaohongshu cookie is copied without its value appearing in any response", async () => {
    const secret = "session=secret-cookie-value; token=abc";
    const saved = await json("/web/sites", { site: "www.xiaohongshu.com", key: `Cookie: ${secret}\nAuthorization: Bearer source-other-header` });
    assert.equal(saved.status, 200, saved.text);
    assert.equal((await json("/r/mochi/web/sites", { site: "xiaohongshu.com", key: "Cookie: old-cookie\nX-Keep: yes" })).status, 200);

    const preview = await json("/web/residents/apply-all?host=www.xiaohongshu.com");
    assert.equal(preview.status, 200, preview.text);
    assert.deepEqual(preview.data.residents, [
      { id: "mochi", name: "麻薯", overwritten: true },
      { id: "momo", name: "默默", overwritten: false }
    ]);
    assert.ok(!preview.text.includes(secret));

    const applied = await json("/web/residents/apply-all", { host: "www.xiaohongshu.com" });
    assert.equal(applied.status, 200, applied.text);
    assert.ok(!applied.text.includes(secret), applied.text);
    assert.ok(!applied.text.includes("source-other-header"), "only Cookie is copied, not the source's other headers");
    assert.ok(!applied.text.includes("old-cookie"), "the old value is not echoed either");

    const mochiSites = await json("/r/mochi/web/sites");
    assert.ok(!mochiSites.text.includes(secret));
    const mochiXhs = mochiSites.data.sites.find((site) => site.host === "xiaohongshu.com");
    assert.deepEqual(mochiXhs.names.slice().sort(), ["Cookie", "X-Keep"], "the target's other header is kept");
    const momoSites = await json("/r/momo/web/sites");
    assert.ok(!momoSites.text.includes(secret));
    assert.deepEqual(momoSites.data.sites, [{ host: "www.xiaohongshu.com", names: ["Cookie"] }]);
  });

  await step("only the two opted-in settings can be applied, and only with the web key", async () => {
    assert.equal((await json("/web/residents/apply-all?key=TG_BOT_TOKEN")).status, 400);
    assert.equal((await json("/web/residents/apply-all?host=example.com")).status, 400);
    assert.equal((await json("/web/residents/apply-all")).status, 400);
    const unauthorized = await web("/web/residents/apply-all?key=WEB_FETCH_MODEL", "wrong");
    assert.equal(unauthorized.status, 401);
  });
}