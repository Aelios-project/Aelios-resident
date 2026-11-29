import assert from "node:assert/strict";
import crypto from "node:crypto";
import { WORKER, MOCK, sleep, log, sent, post, web, waitForSends, step } from "./helpers.mjs";

export async function telegram() {
  await fetch(`${MOCK}/__reset`);
  const KEY = "test-web-key";
  const TOKEN = `654321:${"A".repeat(35)}`;
  const HOOK = `${WORKER}/messengers/telegram/webhook`;
  const config = async () => (await web("/web/config", KEY)).json();
  const save = (key, text) => web("/web/config", KEY, { key, text });
  const ofKind = async (kind) => (await log()).filter((e) => e.kind === kind);
  // The resident starts again about a second after a new token or webhook secret; wait until it answers again.
  const restarted = async () => {
    await sleep(2500);
    for (let i = 0; i < 50; i += 1) {
      if ((await web("/web/check", KEY).catch(() => null))?.status === 200) return;
      await sleep(200);
    }
    throw new Error("the resident did not come back");
  };
  const initData = (token) => {
    const fields = { auth_date: String(Math.floor(Date.now() / 1000)), query_id: "AAH-test", user: JSON.stringify({ id: 42, first_name: "Her", username: "her_test" }) };
    const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
    const key = crypto.createHmac("sha256", "WebAppData").update(token).digest();
    return new URLSearchParams({ ...fields, hash: crypto.createHmac("sha256", key).update(check).digest("hex") }).toString();
  };
  let secret;

  await step("no bot token: the webhook and /tg/setup turn everyone away, and the page says Telegram is not connected", async () => {
    assert.equal((await post("在吗", { secret: "anything" })).status, 401);
    const setup = await fetch(`${WORKER}/tg/setup?secret=anything`);
    assert.equal(setup.status, 400);
    assert.match(await setup.text(), /settings page \(聊天渠道 → Telegram\)/);
    assert.deepEqual((await config()).telegram, { from: null, bot: null, here: false, error: null, lastError: null });
    assert.equal((await ofKind("tg.getMe")).length, 0, "nothing asked of Telegram without a token");
  });

  await step("something that is not a bot token is refused with what one looks like", async () => {
    const response = await save("TG_BOT_TOKEN", "not-a-token");
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /bot token 长这样/);
  });

  await step("a token saved on the settings page connects the bot here, with a webhook secret the resident made itself", async () => {
    const response = await save("TG_BOT_TOKEN", TOKEN);
    assert.equal(response.status, 200, await response.clone().text());
    const page = await response.json();
    const hook = (await ofKind("tg.setWebhook")).at(-1);
    assert.equal(hook.token, TOKEN);
    assert.equal(hook.body.url, HOOK);
    assert.match(hook.body.secret_token, /^[0-9a-f]{48}$/);
    secret = hook.body.secret_token;
    assert.equal((await ofKind("tg.getMe")).at(0).token, TOKEN);
    assert.equal((await ofKind("tg.setMyCommands")).at(-1).token, TOKEN);
    assert.equal((await ofKind("tg.setChatMenuButton")).length, 0, "no Mini App button over http");
    assert.deepEqual(page.telegram, { from: "page", bot: "resident_test_bot", here: true, error: null, lastError: null });
    const field = page.fields.find((f) => f.key === "TG_BOT_TOKEN");
    assert.deepEqual([field.saved, field.value], [true, ""], "the token itself is never sent back");
    assert.ok(!page.fields.some((f) => f.key === "TG_WEBHOOK_SECRET"), "the made secret is not a setting");
    const text = JSON.stringify(page);
    assert.ok(!text.includes(TOKEN) && !text.includes(secret), "neither the token nor the secret is on the page");
  });

  await step("after starting again it answers on Telegram with the new token, and only with the secret it made", async () => {
    await restarted();
    const before = (await sent()).length;
    assert.equal((await post("你好", { secret: "test-secret" })).status, 401, "the old secret");
    assert.equal((await post("你好", { secret })).status, 200);
    await waitForSends(before, 1);
    assert.equal((await ofKind("tg.sendMessage")).at(-1).token, TOKEN);
  });

  await step("commands and the Mini App go by the token on the page", async () => {
    const before = (await sent()).length;
    assert.equal((await post("/status", { secret })).status, 200);
    assert.match((await waitForSends(before, 1)).join("\n"), /模型/);
    assert.equal((await ofKind("tg.sendMessage")).at(-1).token, TOKEN);
    const viaNew = await fetch(`${WORKER}/web/check`, { headers: { "x-telegram-init-data": initData(TOKEN) } });
    assert.equal(viaNew.status, 200);
    assert.equal((await viaNew.json()).via, "telegram");
    const viaOld = await fetch(`${WORKER}/web/check`, { headers: { "x-telegram-init-data": initData("123456:test-token") } });
    assert.equal(viaOld.status, 401, "signed with the Cloudflare token, which is not in effect");
  });

  await step("「重新接一次」 points the bot here again with the same secret, and does not start the resident again", async () => {
    const hooks = (await ofKind("tg.setWebhook")).length;
    const response = await web("/web/telegram/connect", KEY, {});
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json()).telegram.here, true);
    const hook = (await ofKind("tg.setWebhook")).slice(hooks);
    assert.equal(hook.length, 1);
    assert.equal(hook[0].body.secret_token, secret);
    await sleep(2000);
    const before = (await sent()).length;
    assert.equal((await post("还在吗", { secret })).status, 200);
    await waitForSends(before, 1);
  });

  await step("a token Telegram refuses shows up on the page, and the old bot is let go", async () => {
    const bad = `654321:bad${"B".repeat(32)}`;
    const response = await save("TG_BOT_TOKEN", bad);
    assert.equal(response.status, 200);
    const page = await response.json();
    assert.equal(page.telegram.from, "page");
    assert.match(page.telegram.error, /Telegram 不认这个 token/);
    assert.equal((await ofKind("tg.deleteWebhook")).at(-1).token, TOKEN, "the bot before it stops sending here");
    const connect = await web("/web/telegram/connect", KEY, {});
    assert.equal(connect.status, 400);
    assert.match((await connect.json()).error, /Telegram 不认这个 token/);
    await restarted();
  });

  await step("taking the token off closes the Telegram door again", async () => {
    const response = await save("TG_BOT_TOKEN", "");
    assert.equal(response.status, 200);
    assert.equal((await response.json()).telegram.from, null);
    await restarted();
    assert.equal((await post("在吗", { secret })).status, 401);
    assert.equal((await fetch(`${WORKER}/web/check`, { headers: { "x-telegram-init-data": initData(TOKEN) } })).status, 401);
    assert.equal((await web("/web/telegram/connect", KEY, {})).status, 400);
  });
}

export async function menu() {
  await fetch(`${MOCK}/__reset`);
  const KEY = "test-web-key";
  // The address the Worker sees (--local-upstream): Telegram only opens a Mini App from https.
  const SITE = "https://resident.test";
  const bot = (n) => `65432${n}:${String(n).repeat(35)}`;
  const fault = (faults) => fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify(faults) });
  const menus = async (token) => (await log()).filter((e) => e.kind === "tg.setChatMenuButton" && e.token === token).map((e) => e.body.menu_button.web_app.url);
  const commands = async (token) => (await log()).filter((e) => e.kind === "tg.setMyCommands" && e.token === token).length;
  const restarted = async (path) => {
    await sleep(2500);
    for (let i = 0; i < 50; i += 1) {
      if ((await web(path, KEY).catch(() => null))?.status === 200) return;
      await sleep(200);
    }
    throw new Error("the resident did not come back");
  };
  // What the resident sets when it starts is not waited for; give it a moment.
  const soon = async (check) => {
    for (let i = 0; i < 30 && !(await check()); i += 1) await sleep(200);
  };

  await step("a slow Telegram does not cut a new bot's commands and menu button off", async () => {
    await fault({ slowSetWebhook: 1500 });
    const response = await web("/web/config", KEY, { key: "TG_BOT_TOKEN", text: bot(1) });
    await fault({ slowSetWebhook: 0 });
    assert.equal(response.status, 200, "answered, not cut off by starting again");
    assert.equal((await response.json()).telegram.here, true);
    assert.equal(await commands(bot(1)), 1);
    assert.deepEqual(await menus(bot(1)), [`${SITE}/`]);
    await restarted("/web/check");
    await sleep(1500);
    assert.deepEqual(await menus(bot(1)), [`${SITE}/`], "not set again when it starts");
  });

  await step("a bot whose menu button never got set gets it, and the commands, when the resident starts again", async () => {
    await fault({ menuButton: false });
    assert.equal((await web("/web/config", KEY, { key: "TG_BOT_TOKEN", text: bot(2) })).status, 200);
    assert.equal((await menus(bot(2))).length, 1, "turned down while connecting");
    const before = await commands(bot(2));
    await restarted("/web/check");
    await soon(async () => (await menus(bot(2))).length === 2);
    assert.deepEqual(await menus(bot(2)), [`${SITE}/`, `${SITE}/`]);
    assert.equal(await commands(bot(2)), before + 1);
  });

  await step("once set, it is not set again each time the resident starts", async () => {
    assert.equal((await web("/web/config", KEY, { key: "TG_BOT_TOKEN", text: bot(1) })).status, 200);
    assert.equal((await menus(bot(1))).length, 2, "connecting again sets it");
    await restarted("/web/check");
    await sleep(1500);
    assert.equal((await menus(bot(1))).length, 2);
  });

  await step("another resident's bot gets its own page when it starts", async () => {
    assert.equal((await web("/web/residents", KEY, { id: "mochi", name: "麻薯" })).status, 200);
    await fault({ menuButton: false });
    assert.equal((await web("/r/mochi/web/config", KEY, { key: "TG_BOT_TOKEN", text: bot(3) })).status, 200);
    await restarted("/r/mochi/web/check");
    await soon(async () => (await menus(bot(3))).length === 2);
    assert.deepEqual(await menus(bot(3)), [`${SITE}/?r=mochi`, `${SITE}/?r=mochi`]);
  });

  await step("a bot whose updates have gone somewhere else is left alone when the resident starts", async () => {
    await fault({ menuButton: false });
    assert.equal((await web("/r/mochi/web/config", KEY, { key: "TG_BOT_TOKEN", text: bot(4) })).status, 200);
    // Before it starts again, the bot is pointed somewhere else, as when it moved to another resident.
    await fetch(`${MOCK}/bot${bot(4)}/setWebhook`, { method: "POST", body: JSON.stringify({ url: "https://elsewhere.test/messengers/telegram/webhook" }) });
    await restarted("/r/mochi/web/check");
    await sleep(1500);
    assert.equal((await menus(bot(4))).length, 1, "only the one turned down while connecting");
  });

  await step("commands turned down while connecting are set when the resident starts again", async () => {
    await fault({ commands: false });
    assert.equal((await web("/web/config", KEY, { key: "TG_BOT_TOKEN", text: bot(5) })).status, 200);
    assert.equal(await commands(bot(5)), 1, "asked for while connecting, and turned down");
    assert.deepEqual(await menus(bot(5)), [`${SITE}/`], "the menu button itself went through");
    await restarted("/web/check");
    await soon(async () => (await commands(bot(5))) === 2);
    assert.equal(await commands(bot(5)), 2, "both set again when it starts, since the commands never went through");
    assert.deepEqual(await menus(bot(5)), [`${SITE}/`, `${SITE}/`]);
    await restarted("/web/check");
    await sleep(1500);
    assert.equal(await commands(bot(5)), 2, "both went through then: not asked again");
    assert.equal((await menus(bot(5))).length, 2);
  });
}
