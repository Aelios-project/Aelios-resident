import assert from "node:assert/strict";
import crypto from "node:crypto";
import { PNG } from "../zip.mjs";
import { WORKER, MOCK, SECRET, sleep, log, plain, sent, web, step, nextMessageId } from "./helpers.mjs";

export async function residents() {
  await fetch(`${MOCK}/__reset`);
  const KEY = "test-web-key";
  const json = async (path, body) => {
    const response = await web(path, KEY, body);
    return { status: response.status, data: await response.json().catch(() => null) };
  };
  const ids = async () => (await json("/web/residents")).data.residents.map((r) => r.id);
  const messages = async (prefix = "") => (await json(`${prefix}/web/messages`)).data.data;
  const field = async (prefix, key) => (await json(`${prefix}/web/config`)).data.fields.find((f) => f.key === key);
  const update = (text, messageId) => ({
    update_id: messageId,
    message: { message_id: messageId, date: Math.floor(Date.now() / 1000), text, from: { id: 42, is_bot: false, username: "her_test", first_name: "Her" },
      chat: { id: 42, type: "private", username: "her_test", first_name: "Her" } }
  });
  const toBot = (prefix, secret, text) =>
    fetch(`${WORKER}${prefix}/messengers/telegram/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
      body: JSON.stringify(update(text, nextMessageId()))
    });

  await step("at first there is only the default resident, and no address under /r/ answers", async () => {
    assert.deepEqual(await ids(), ["default"]);
    assert.equal((await json("/web/residents")).data.max, 8);
    assert.equal((await web("/r/mochi/web/check", KEY)).status, 404);
    assert.equal((await fetch(`${WORKER}/r/mochi/avatar/${"0".repeat(32)}`)).status, 404);
    assert.equal((await web("/web/residents", "wrong")).status, 401);
    const only = await json("/web/residents/remove", { id: "default" });
    assert.equal(only.status, 400);
    assert.match(only.data.error, /至少保留一个/);
  });

  await step("a new resident needs a proper id, not default, and is listed with its name", async () => {
    assert.match((await json("/web/residents", { id: "Zhi Lai" })).data.error, /小写字母/);
    assert.match((await json("/web/residents", { id: "default" })).data.error, /第一个住户/);
    assert.match((await json("/web/residents", { id: "mochi", name: "名".repeat(21) })).data.error, /20/);
    const added = await json("/web/residents", { id: "mochi", name: "麻薯" });
    assert.equal(added.status, 200);
    assert.deepEqual(added.data.residents.map((r) => [r.id, r.name]), [["default", "住户"], ["mochi", "麻薯"]]);
    assert.match((await json("/web/residents", { id: "mochi" })).data.error, /已存在|已被/);
    const check = await json("/r/mochi/web/check");
    assert.equal(check.status, 200);
    assert.equal(check.data.id, "mochi");
    assert.equal(check.data.name, "麻薯");
    assert.equal((await json("/web/check")).data.name, "住户", "the default one keeps its name");
  });

  await step("长期记忆 of each is its own space in Aelios", async () => {
    const add = async (kind, namespace, row) => (await fetch(`${MOCK}/__memories`, { method: "POST", body: JSON.stringify({ kind, namespace, row }) })).json();
    for (const namespace of ["test-space", "mochi"]) for (const kind of ["memory", "notebook"]) await add(kind, namespace, { name: namespace, content: `${namespace} ${kind}` });
    for (const [prefix, space] of [["", "test-space"], ["/r/mochi", "mochi"]]) {
      const { items } = (await json(`${prefix}/web/memory`)).data;
      assert.deepEqual(items.map((item) => [Object.keys(item).sort().join(), item.text]), [["date,id,seen,sourced,text", `${space} memory`]]);
      const [page] = (await json(`${prefix}/web/memory/notebook`)).data.items;
      assert.equal((await json(`${prefix}/web/memory/page?id=${page.id}`)).data.text, `${space} notebook`);
      const saved = await json(`${prefix}/web/memory/save`, { kind: "memory", id: items[0].id, text: "改过" });
      assert.deepEqual([saved.status, saved.data.text], [200, "改过"]);
      assert.equal((await json(`${prefix}/web/memory/delete`, { kind: "memory", id: items[0].id })).status, 200);
      assert.deepEqual((await json(`${prefix}/web/memory`)).data.items, []);
    }
    assert.equal((await web("/web/memory", "wrong")).status, 401);
  });

  await step("/r/<id> opens the one web page on it, and the hands' script is the one script", async () => {
    const page = await fetch(`${WORKER}/r/mochi`, { redirect: "manual" });
    assert.equal(page.status, 302);
    assert.equal(page.headers.get("location"), `${WORKER}/?r=mochi`);
    const hands = await fetch(`${WORKER}/r/mochi/hands.mjs`, { redirect: "manual" });
    assert.equal(hands.headers.get("location"), `${WORKER}/hands.mjs`);
  });

  await step("its own settings: no bot, WeCom app or check-ins of the default one's, its id as its Aelios identity and space", async () => {
    assert.equal((await field("/r/mochi", "TG_BOT_TOKEN")).workerHas, false);
    assert.equal((await field("", "TG_BOT_TOKEN")).workerHas, true, "the default one still has the Worker's bot");
    assert.equal((await field("/r/mochi", "AELIOS_IDENTITY")).fromWorker, "mochi");
    assert.equal((await field("/r/mochi", "AELIOS_NAMESPACE")).fromWorker, "mochi");
    assert.equal((await field("", "AELIOS_NAMESPACE")).fromWorker, "test-space");
    assert.equal((await field("/r/mochi", "HEARTBEAT")).fromWorker, "0", "it does not check in until told to");
    assert.equal((await field("/r/mochi", "TG_ALLOWED")).fromWorker, "@her_test", "who she is stays shared");
    assert.equal((await field("/r/mochi", "TIME_ZONE")).fromWorker, "Asia/Shanghai");
    assert.equal((await json("/r/mochi/web/config")).data.telegram.from, null);
    await json("/r/mochi/web/models");
    assert.equal((await log()).filter((e) => e.kind === "aelios.models").at(-1).identity, "mochi");
    assert.equal((await json("/r/mochi/web/config", { key: "AELIOS_IDENTITY", text: "mochi2" })).status, 200);
    assert.equal((await field("/r/mochi", "AELIOS_NAMESPACE")).fromWorker, "mochi2", "the space follows a saved identity");
    assert.equal((await json("/r/mochi/web/config", { key: "AELIOS_IDENTITY", text: "" })).status, 200);
  });

  await step("its conversation is its own, and the sidebar learns when it last said something", async () => {
    const said = await json("/r/mochi/web/say", { text: "你好麻薯" });
    assert.deepEqual(said.data, { status: "completed" });
    const own = await messages("/r/mochi");
    assert.deepEqual(own.map((line) => line.role), ["user", "assistant"]);
    assert.match(own[0].text, /你好麻薯/);
    assert.equal((await messages()).length, 0, "nothing on the default one");
    const found = (await json(`/r/mochi/web/search?q=${encodeURIComponent("麻薯")}`)).data;
    assert.ok(found.results.some((hit) => hit.role === "user"), JSON.stringify(found));
    assert.deepEqual((await json(`/web/search?q=${encodeURIComponent("麻薯")}`)).data, { results: [], next: null }, "searched on its own conversation only");
    const list = (await json("/web/residents")).data.residents;
    assert.ok(list.find((r) => r.id === "mochi").saidAt > Date.now() - 60000);
    assert.equal(list.find((r) => r.id === "default").saidAt, 0);
  });

  await step("its own Telegram bot, pointed at its own address; the default bot's secret does not open it", async () => {
    const token = "7654321:mochi-token-abcdefghijklmnopqrstuvwxyz0123";
    const saved = await json("/r/mochi/web/config", { key: "TG_BOT_TOKEN", text: token });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.telegram.here, true);
    const hook = (await log()).filter((e) => e.kind === "tg.setWebhook" && e.token === token).at(-1);
    assert.equal(hook.body.url, `${WORKER}/r/mochi/messengers/telegram/webhook`);
    await sleep(2500);
    assert.equal((await toBot("/r/mochi", SECRET, "冒充")).status, 401);
    const before = (await log()).filter((e) => e.kind === "tg.sendMessage").length;
    assert.equal((await toBot("/r/mochi", hook.body.secret_token, "在吗麻薯")).status, 200);
    const start = Date.now();
    let replies = [];
    while (Date.now() - start < 20000) {
      replies = (await log()).filter((e) => e.kind === "tg.sendMessage").slice(before);
      if (replies.length >= 2) break;
      await sleep(300);
    }
    assert.ok(replies.length >= 2, JSON.stringify(replies));
    assert.ok(replies.every((e) => e.token === token), "answered on its own bot");
    assert.match(plain(replies[0].body.text), /在吗麻薯/);
    assert.equal((await messages()).length, 0, "the default one heard nothing");
  });

  await step("its avatar and stickers are under its own address", async () => {
    const upload = await fetch(`${WORKER}/r/mochi/web/avatar`, { method: "POST", headers: { "x-web-key": KEY, "content-type": "image/png" }, body: PNG });
    const avatar = (await upload.json()).avatar;
    assert.match(avatar, /^\/r\/mochi\/avatar\/[0-9a-f]{32}$/);
    assert.equal((await fetch(`${WORKER}${avatar}`)).status, 200);
    assert.equal((await fetch(`${WORKER}${avatar.replace("/r/mochi", "")}`)).status, 404, "not the default one's");
    assert.equal((await json("/web/residents")).data.residents.find((r) => r.id === "mochi").avatar, avatar);
  });

  await step("one push key and one device list for the whole site: a device that turned it on once gets every resident's", async () => {
    const first = (await json("/web/push")).data.publicKey;
    assert.ok(first);
    assert.equal((await json("/r/mochi/web/push")).data.publicKey, first);
    const point = crypto.createECDH("prime256v1");
    point.generateKeys();
    const subscription = { endpoint: "https://push.invalid/device-1", keys: { p256dh: point.getPublicKey().toString("base64url"), auth: crypto.randomBytes(16).toString("base64url") } };
    assert.equal((await json("/web/push/subscribe", { subscription })).data.devices, 1, "turned on while the default one was open");
    assert.equal((await json("/r/mochi/web/push")).data.devices, 1, "the other resident sees the same device");
    const tried = (await json("/r/mochi/web/push/test", {})).data;
    const left = (await json("/web/push")).data.devices;
    assert.equal(tried.sent + tried.failed.length + (1 - left), 1, `the other resident pushed to it: ${JSON.stringify(tried)}`);
    if (left) assert.equal((await json("/r/mochi/web/push/unsubscribe", { endpoint: subscription.endpoint })).data.devices, 0);
    assert.equal((await json("/web/push")).data.devices, 0, "turned off from either page, it is off for the site");
  });

  await step("its task reports and MCP sign-ins come back to its own address", async () => {
    const tasks = (await json("/r/mochi/web/tasks")).data;
    assert.equal(tasks.origin, `${WORKER}/r/mochi`);
    assert.equal((await json("/web/tasks")).data.origin, WORKER);
  });

  await step("at most 8 besides the default one", async () => {
    for (let i = 2; i <= 8; i += 1) assert.equal((await json("/web/residents", { id: `r${i}` })).status, 200);
    assert.match((await json("/web/residents", { id: "r9" })).data.error, /最多/);
    for (let i = 2; i <= 8; i += 1) assert.equal((await json("/web/residents/remove", { id: `r${i}` })).status, 200);
  });

  await step("deleted: off the list, its addresses gone, its bot let go; added again it starts empty", async () => {
    assert.equal((await json("/web/residents/remove", { id: "nobody" })).status, 404);
    const removed = await json("/web/residents/remove", { id: "mochi" });
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.data.residents.map((r) => r.id), ["default"]);
    assert.equal((await web("/r/mochi/web/check", KEY)).status, 404);
    assert.ok((await log()).some((e) => e.kind === "tg.deleteWebhook" && e.token === "7654321:mochi-token-abcdefghijklmnopqrstuvwxyz0123"));
    assert.equal((await json("/web/residents", { id: "mochi" })).status, 200);
    assert.equal((await messages("/r/mochi")).length, 0);
    assert.equal((await json("/r/mochi/web/config")).data.telegram.from, null);
    assert.equal((await json("/r/mochi/web/check")).data.avatar, null);
    assert.equal((await json("/web/check")).data.id, "default");
  });

  await step("while it is being deleted its id stays taken and its addresses are gone; free again once it is wiped", async () => {
    assert.equal((await json("/r/mochi/web/config", { key: "RESIDENT_NAME", text: "旧的" })).status, 200);
    assert.equal((await json("/r/mochi/web/config", { key: "TG_BOT_TOKEN", text: "7654321:mochi-token-abcdefghijklmnopqrstuvwxyz0123" })).status, 200);
    await sleep(1500); // a new bot token starts the resident again a second later
    await fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ slowDeleteWebhook: 1500 }) });
    try {
      const removing = json("/web/residents/remove", { id: "mochi" });
      await sleep(400);
      assert.match((await json("/web/residents", { id: "mochi", name: "新的" })).data.error, /正在删除/);
      assert.deepEqual(await ids(), ["default"], "off the list at once");
      assert.equal((await web("/r/mochi/web/check", KEY)).status, 404);
      assert.equal((await removing).status, 200);
    } finally {
      await fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ slowDeleteWebhook: 0 }) });
    }
    assert.equal((await json("/web/residents", { id: "mochi", name: "新的" })).status, 200);
    const check = await json("/r/mochi/web/check");
    assert.equal(check.data.name, "新的", "nothing of the old one");
    assert.equal((await json("/r/mochi/web/config")).data.telegram.from, null);
  });

  await step("the default one off the list: the next is first, it hears and starts nothing, what the house shares stays", async () => {
    const command = async (name) => (await json("/web/command", { name })).data.text;
    const hooks = async (kind) => (await log()).filter((e) => e.kind === kind).length;
    assert.equal((await fetch(`${WORKER}/tg/setup?secret=${SECRET}`)).status, 200);
    assert.equal((await json("/web/say", { text: "留着这句" })).data.status, "completed");
    assert.equal((await json("/web/config", { key: "CHECKIN_SCHEDULE", text: "every day at 09:00" })).status, 200);
    assert.match(await command("status"), /定时联系：every day at 09:00/);
    const lines = await messages();
    const push = (await json("/web/push")).data.publicKey;
    const letGo = await hooks("tg.deleteWebhook");

    const removed = await json("/web/residents/remove", { id: "default" });
    assert.equal(removed.status, 200, JSON.stringify(removed.data));
    assert.deepEqual(removed.data.residents.map((r) => r.id), ["mochi"]);
    assert.equal(await hooks("tg.deleteWebhook"), letGo + 1, "its bot stops sending here");
    const check = await json("/web/check");
    assert.deepEqual([check.status, check.data.open], [404, "mochi"], "the page is told where to go");
    assert.equal((await json("/r/mochi/web/check")).status, 200);
    const app = await (await fetch(`${WORKER}/manifest.webmanifest`)).json();
    assert.deepEqual([app.id, app.name, app.start_url], ["/", "新的", "/?r=mochi"]);
    assert.equal((await toBot("", SECRET, "还在吗")).status, 401);
    assert.match(await command("status"), /定时联系：关/);
    assert.equal((await json("/r/mochi/web/push")).data.publicKey, push, "the same notifications for the house");
    assert.equal((await json("/web/residents/remove", { id: "default" })).status, 404);
    assert.match((await json("/web/residents/remove", { id: "mochi" })).data.error, /至少保留一个/);
    assert.equal((await json("/web/residents", { id: "kiki" })).status, 200);
    assert.deepEqual(await ids(), ["mochi", "kiki"]);
    assert.match((await json("/web/groups", { name: "旧的", members: ["default", "kiki"] })).data.error ?? "", /./, "not in a group either");
    assert.ok((await json("/web/groups", { name: "两个", members: ["mochi", "kiki"] })).data.group.id);

    assert.deepEqual((await json("/web/residents", { id: "default" })).data.residents.map((r) => r.id), ["default", "mochi", "kiki"]);
    assert.equal((await json("/web/check")).data.id, "default");
    assert.deepEqual((await messages()).map((line) => line.text), lines.map((line) => line.text), "back as it was");
    assert.match(await command("status"), /定时联系：every day at 09:00/);
    assert.match((await json("/web/residents", { id: "default" })).data.error, /第一个住户/);
    assert.equal((await json("/web/config", { key: "CHECKIN_SCHEDULE", text: "" })).status, 200);
  });

  await step("a bot already given to another resident stays with it when the default one goes off the list", async () => {
    const token = "7654321:kiki-token-abcdefghijklmnopqrstuvwxyz01234";
    assert.equal((await json("/web/config", { key: "TG_BOT_TOKEN", text: token })).status, 200);
    await sleep(2500);
    assert.equal((await json("/r/kiki/web/config", { key: "TG_BOT_TOKEN", text: token })).status, 200);
    await sleep(2500);
    const before = (await log()).filter((e) => e.kind === "tg.deleteWebhook" && e.token === token).length;
    assert.equal((await json("/web/residents/remove", { id: "default" })).status, 200);
    assert.equal((await log()).filter((e) => e.kind === "tg.deleteWebhook" && e.token === token).length, before);
    assert.equal((await json("/r/kiki/web/config")).data.telegram.here, true);
    assert.equal((await json("/web/residents", { id: "default" })).status, 200);
    assert.equal((await json("/web/config", { key: "TG_BOT_TOKEN", text: "" })).status, 200);
  });

  await step("with Aelios' main key, a new resident has an assistant and a space of its own there; one set up by hand is left alone", async () => {
    const saved = async () => (await (await fetch(`${MOCK}/__aelios-config`)).json()).identities;
    const asked = async () => (await log()).filter((e) => e.kind === "aelios.gateway").length;
    const home = { slug: "home", namespace: "test-space", keys: ["CHATBOX_API_KEY"], models: ["*"], later: 1 };
    await fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ aeliosConfig: { identities: [home, { slug: "cat", namespace: "lili", keys: ["CHATBOX_API_KEY"], models: ["*"] }], wait: 20 } }) });
    // The first one's space is a variable in Cloudflare; mochi's identity is typed.
    assert.equal((await json("/r/mochi/web/config", { key: "AELIOS_IDENTITY", text: "typed" })).status, 200);
    const before = await asked();
    for (const prefix of ["", "/r/mochi"]) {
      assert.equal((await json(`${prefix}/web/config`, { key: "AELIOS_API_KEY", text: "test-key" })).status, 200);
      assert.deepEqual((await json(`${prefix}/web/memory/link`)).data, { state: "ready" });
    }
    assert.deepEqual([(await field("", "AELIOS_IDENTITY")).value, (await field("", "AELIOS_NAMESPACE")).value, (await field("/r/mochi", "AELIOS_NAMESPACE")).value, await asked()], ["", "", "", before]);

    const made = await Promise.all([json("/web/residents", { id: "lili", name: "莉莉" }), json("/web/residents", { id: "admin" })]);
    assert.deepEqual(made.map((one) => one.status), [200, 200]);
    const mine = async (id) => [(await field(`/r/${id}`, "AELIOS_IDENTITY")).value, (await field(`/r/${id}`, "AELIOS_NAMESPACE")).value];
    assert.deepEqual([await mine("lili"), await mine("admin")], [["lili-2", "lili-2"], ["admin-2", "admin-2"]]);
    const now = await saved();
    assert.deepEqual([now.length, now[0], now.find((one) => one.slug === "lili-2")], [4, home, { slug: "lili-2", namespace: "lili-2", keys: ["CHATBOX_API_KEY"], models: ["fake"], assistantName: "莉莉" }]);
    // Each reads its own space only.
    await fetch(`${MOCK}/__memories`, { method: "POST", body: JSON.stringify({ kind: "memory", namespace: "lili-2", row: { content: "莉莉的事" } }) });
    assert.deepEqual([(await json("/r/lili/web/memory")).data.items.length, (await json("/r/admin/web/memory")).data.items.length], [1, 0]);
    await json("/r/lili/web/models");
    assert.equal((await log()).filter((e) => e.kind === "aelios.models").at(-1).identity, "lili-2");
    // Aelios away: the resident is made all the same, and its page goes on with it.
    await fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ aeliosConfig: { identities: [home], refuse: "no" } }) });
    assert.equal((await json("/web/residents", { id: "late" })).status, 200);
    assert.deepEqual([await mine("late"), (await json("/r/late/web/memory/link")).data], [["", ""], { state: "pending", reason: "Aelios 未接受此设置，请在 Aelios 后台检查助手和模型清单（no）" }]);
    await fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ aeliosConfig: { identities: [home] } }) });
    assert.deepEqual((await json("/r/late/web/memory/link")).data, { state: "ready", moved: true });
    assert.deepEqual([await mine("late"), (await saved()).length], [["late", "late"], 2]);
  });

  await step("in use on its defaults, another key changes nothing; another Aelios is looked at, and a slow one does not hold up the page", async () => {
    // Its assistant was given another space in Aelios than the one it has always used.
    const moon = { slug: "kiki", namespace: "moon", keys: ["CHATBOX_API_KEY"], models: ["other"] };
    const setUp = (more) => fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ aeliosConfig: { identities: [moon], ...more } }) });
    const now = async () => (await json("/r/kiki/web/config")).data.fields.filter((f) => /^AELIOS_(IDENTITY|NAMESPACE)$/.test(f.key)).map((f) => f.value || f.fromWorker);
    const save = async (key, text) => assert.equal((await json("/r/kiki/web/config", { key, text })).status, 200);
    await setUp();
    const wrote = async () => (await log()).filter((e) => e.kind === "aelios.gateway").length;
    const before = await wrote();
    assert.deepEqual((await now()).sort(), ["kiki", "kiki"]);
    await save("AELIOS_API_KEY", "another-key");
    assert.deepEqual([(await now()).sort(), await wrote(), (await json("/r/kiki/web/check")).data.link], [["kiki", "kiki"], before, null]);
    // Off to another Aelios, away at first, which has none of its name.
    await save("AELIOS_URL", "http://127.0.0.1:9");
    assert.deepEqual([(await now()).sort(), (await json("/r/kiki/web/check")).data.link], [["kiki", "kiki"], "pending"]);
    await save("AELIOS_API_KEY", "third-key");
    const there = { ...moon, slug: "luna" };
    await setUp({ identities: [there], wait: 8000 });
    const started = Date.now();
    await save("AELIOS_URL", MOCK.replace("127.0.0.1", "localhost"));
    assert.ok(Date.now() - started < 4500, `saved in ${Date.now() - started} ms`);
    assert.equal((await json("/r/kiki/web/check")).data.link, "pending");
    await setUp({ identities: [there] });
    let link = (await json("/r/kiki/web/memory/link")).data;
    if (link.state === "pending") link = (await json("/r/kiki/web/memory/link")).data;
    assert.deepEqual([link, (await now()).sort()], [{ state: "ready", moved: true }, ["kiki", "kiki"]]);
    assert.deepEqual((await (await fetch(`${MOCK}/__aelios-config`)).json()).identities.map((one) => one.slug), ["luna", "kiki"]);
    // The first resident talks as the key's first one there.
    await setUp({ identities: [{ ...moon, slug: "home", namespace: "test-space" }, moon] });
    // Back where it was: as it was there.
    await save("AELIOS_URL", "");
    await save("AELIOS_API_KEY", "");
    assert.deepEqual([(await now()).sort(), (await json("/r/kiki/web/check")).data.link], [["kiki", "kiki"], null]);
  });
}
