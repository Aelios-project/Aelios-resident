import assert from "node:assert/strict";
import { MOCK, sleep, log, sent, post, web, waitForSends, fillChat, step } from "./helpers.mjs";

/** Aelios' records of the resident's own turns (check-ins, heartbeats, alarms), waiting up to `ms` for `count`. */
async function checkinsInAelios(count, ms = 5000) {
  const start = Date.now();
  for (;;) {
    const found = (await log()).filter((e) => e.kind === "aelios.ingest" && e.body.source === "aelios-resident:checkin");
    if (found.length >= count || Date.now() - start > ms) return found;
    await sleep(100);
  }
}

/** The alarms on the settings page, polled until `ok` says yes or `ms` passes. */
async function alarmsUntil(ok, ms = 10000) {
  const start = Date.now();
  for (;;) {
    const list = await (await web("/web/alarms", "test-web-key")).json();
    if (ok(list) || Date.now() - start > ms) return list;
    await sleep(150);
  }
}

export async function checkin() {
  await fetch(`${MOCK}/__reset`);
  await step("a message first, so the resident knows her chat", async () => {
    await post("你好");
    await waitForSends(0, 2);
  });
  await step("the check-in schedule starts a conversation on its own", async () => {
    const before = (await sent()).length;
    const out = await waitForSends(before, 2, 75000);
    assert.deepEqual(out, ["主动来找你啦。", "记得喝水。"]);
    // Recording in Aelios runs after the bubbles are out.
    let ingest = [];
    for (let i = 0; i < 50 && !ingest.length; i += 1) {
      await sleep(100);
      ingest = (await log()).filter((e) => e.kind === "aelios.ingest" && e.body.source === "aelios-resident:checkin");
    }
    assert.equal(ingest.length, 1);
    assert.deepEqual(ingest[0].body.messages.map((m) => m.role), ["assistant"]);
  });
  await step("a check-in that answers SKIP sends nothing", async () => {
    const before = (await sent()).length;
    await sleep(70000);
    assert.deepEqual((await sent()).slice(before), []);
    const runs = (await log()).filter((e) => e.kind === "aelios.ingest" && e.body.source === "aelios-resident:checkin");
    assert.equal(runs.length, 1);
  });
  await step("a check-in whose model call fails (Aelios' gateway 503) tells nobody", async () => {
    const KEY = "test-web-key";
    const faults = (body) => fetch(`${MOCK}/__faults`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await web("/web/model", KEY, { text: "anthropic/claude-test" })).status, 200);
    try {
      await faults({ gateway: "html503" });
      const before = (await sent()).length;
      const checkins = async () => (await log()).filter((e) => e.kind === "aelios.messages" && JSON.stringify(e.body.messages.at(-1)).includes("a scheduled check-in"));
      // The AI SDK tries the call three times; the turn has failed once all three are refused and it is over.
      let start = Date.now();
      while ((await checkins()).length < 3) {
        assert.ok(Date.now() - start < 90000, `the next check-in went out to Aelios three times: ${(await checkins()).length}`);
        await sleep(300);
      }
      start = Date.now();
      while ((await (await web("/web/messages", KEY)).json()).turn !== null) {
        assert.ok(Date.now() - start < 20000, "the check-in turn ended");
        await sleep(200);
      }
      await faults({ gateway: null });
      assert.equal((await checkins()).length, 3, "it failed: no fourth try got through");
      assert.deepEqual((await sent()).slice(before), [], "nothing sent");
      const { data } = await (await web("/web/messages", KEY)).json();
      assert.ok(!data.some((line) => line.kind === "notice" && /回复失败/.test(line.text)), "no notice on the page");
    } finally {
      await faults({ gateway: null });
      assert.equal((await web("/web/model", KEY, { text: "fake" })).status, 200);
    }
  });
}

export async function heartbeat() {
  const KEY = "test-web-key";
  const letters = async () => (await log()).filter((e) => e.kind === "aelios.ingest" && e.body.source === "aelios-resident:letter");
  await fetch(`${MOCK}/__reset`);
  await step("below the letter threshold, even with foldable older chat: a heartbeat asks and reaches out", async () => {
    await fillChat();
    const mark = (await sent()).length;
    await post("今天好累。");
    await waitForSends(mark, 2);
    assert.deepEqual(await waitForSends(mark + 2, 2), ["在忙吗？", "想你了。"]);
    const ingest = await checkinsInAelios(1);
    assert.equal(ingest.length, 1);
    assert.deepEqual(ingest[0].body.messages, [{ role: "assistant", content: "在忙吗？\n\n想你了。" }]);
    assert.equal((await letters()).length, 0, "below the configured threshold, so no letter");
  });
  await step("she writes back: the quiet time is over, and the next one counts from 1 again", async () => {
    const mark = (await sent()).length;
    await post("刚洗完澡");
    const out = await waitForSends(mark, 4);
    assert.match(out[0], /刚洗完澡/);
    assert.deepEqual(out.slice(2), ["在忙吗？", "想你了。"], "the first heartbeat again, not the third of the old count");
  });
  await step("up to three heartbeats in one quiet time (the second passed with SKIP), then nothing more", async () => {
    const mark = (await sent()).length;
    assert.deepEqual(await waitForSends(mark, 1), ["还在忙吗？"]);
    const before = (await sent()).length;
    await sleep(9000);
    assert.deepEqual((await sent()).slice(before), []);
    assert.deepEqual((await checkinsInAelios(3)).map((e) => e.body.messages[0].content), ["在忙吗？\n\n想你了。", "在忙吗？\n\n想你了。", "还在忙吗？"]);
    assert.equal((await letters()).length, 0);
  });
  await step("the web page shows what it said, not the notes that asked it", async () => {
    const { data } = await (await web("/web/messages", KEY)).json();
    const said = data.find((line) => line.text === "还在忙吗？");
    assert.equal(said?.via, "checkin", JSON.stringify(data));
    assert.ok(!data.some((line) => /heartbeat|Not from them|SKIP/.test(line.text)), JSON.stringify(data));
  });
  await step("/status says how often it asks", async () => {
    const before = (await sent()).length;
    await post("/status");
    const [out] = await waitForSends(before, 1);
    assert.match(out, /空闲时联系：开，空闲 1 分钟后由住户决定，最多 3 次/);
    assert.match(out, /闹钟：关/);
  });
  await step("quiet hours on the settings page: unreadable ones are refused, and in them no heartbeat is asked", async () => {
    let response = await web("/web/config", KEY, { key: "QUIET_HOURS", text: "晚上" });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /00:00-08:00/);
    // From this hour (TIME_ZONE in wrangler.test.jsonc) to two hours on, so the whole step runs inside them.
    const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Shanghai", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
    const clock = (h) => `${String(h % 24).padStart(2, "0")}:00`;
    response = await web("/web/config", KEY, { key: "QUIET_HOURS", text: `${clock(hour)}-${clock(hour + 2)}` });
    assert.equal(response.status, 200);
    const mark = (await sent()).length;
    await post("我睡了，晚安");
    await waitForSends(mark, 2);
    const before = (await sent()).length;
    await sleep(9000);
    assert.deepEqual((await sent()).slice(before), [], "quiet hours: not asked");
    assert.equal((await checkinsInAelios(4, 0)).length, 3);
    const statusMark = (await sent()).length;
    await post("/status");
    const [out] = await waitForSends(statusMark, 1);
    assert.match(out, new RegExp(`最多 3 次；${hour % 24}:00 到 ${(hour + 2) % 24}:00（Asia/Shanghai）免打扰`));
    assert.equal((await web("/web/config", KEY, { key: "QUIET_HOURS", text: "" })).status, 200);
  });
  await step("the count is set on the settings page: 0 never asks, more than 10 is refused", async () => {
    let response = await web("/web/config", KEY, { key: "HEARTBEAT", text: "11" });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /0 到 10/);
    response = await web("/web/config", KEY, { key: "HEARTBEAT", text: "0" });
    assert.equal(response.status, 200);
    const mark = (await sent()).length;
    await post("我去睡了");
    await waitForSends(mark, 2);
    const before = (await sent()).length;
    await sleep(9000);
    assert.deepEqual((await sent()).slice(before), []);
    assert.equal((await checkinsInAelios(4, 0)).length, 3);
  });
  await step("with alarms on, a heartbeat may come back later: too soon is refused, an hour ahead is set, and rings", async () => {
    // One heartbeat, so the one alarm it sets is the only one.
    assert.equal((await web("/web/config", KEY, { key: "HEARTBEAT", text: "1" })).status, 200);
    assert.equal((await web("/web/config", KEY, { key: "ALARMS", text: "on" })).status, 200);
    const mark = (await sent()).length;
    await post("我先忙会儿");
    await waitForSends(mark, 2);
    const list = await alarmsUntil((l) => l.alarms.length > 0);
    assert.deepEqual(list.alarms.map((a) => [a.note, a.when]), [["晚点再问问她", "一次"]], "only the one an hour ahead");
    // The heartbeat itself answered SKIP: the next thing she gets is the alarm.
    assert.deepEqual(await waitForSends(mark + 2, 1), ["闹钟响了：晚点再问问她"]);
    assert.equal((await alarmsUntil((l) => l.alarms.length === 0)).alarms.length, 0, "a one-time alarm is gone after it rings");
  });
  await step("Kimi is asked too, on its own one-hour cache; one whose cache did not last is not asked again", async () => {
    const choose = (text) => web("/web/model", KEY, { text });
    await web("/web/config", KEY, { key: "ALARMS", text: "off" });
    assert.equal((await web("/web/config", KEY, { key: "HEARTBEAT", text: "2" })).status, 200);
    try {
      for (const [model, times] of [["custom-warm/k3.2-flash", 2], ["custom-cold/k3.2-flash", 1]]) {
        assert.equal((await choose(model)).status, 200);
        const mark = (await sent()).length;
        const from = (await log()).length;
        await post("我出门啦");
        await waitForSends(mark, 1 + times);
        await sleep(9000);
        const calls = (await log()).slice(from).filter((e) => e.kind === "aelios.chat");
        assert.deepEqual(calls.map((e) => [e.purpose, e.body.prompt_cache_options]),
          [null, ...Array(times).fill("auxiliary")].map((purpose) => [purpose, { mode: "implicit", ttl: "1h" }]), model);
      }
      // With five minutes it would be gone by then: not asked at all.
      assert.equal((await web("/web/config", KEY, { key: "CACHE_TTL", text: "5m" })).status, 200);
      await choose("custom-warm/k3.2-flash");
      const mark = (await sent()).length;
      const from = (await log()).length;
      await post("我又出门啦");
      await waitForSends(mark, 1);
      await sleep(9000);
      assert.deepEqual((await log()).slice(from).filter((e) => e.kind === "aelios.chat").map((e) => e.body.prompt_cache_options.ttl), ["5m"]);
    } finally {
      await web("/web/config", KEY, { key: "CACHE_TTL", text: "" });
      assert.equal((await choose("fake")).status, 200);
    }
  });
}

export async function alarms() {
  const KEY = "test-web-key";
  await fetch(`${MOCK}/__reset`);
  const say = async (text, count = 1) => {
    const before = (await sent()).length;
    await post(text);
    return waitForSends(before, count);
  };
  await step("off by default: no alarm tools", async () => {
    assert.deepEqual(await say("闹钟工具有哪些"), ["没有闹钟工具。"]);
    const list = await (await web("/web/alarms", KEY)).json();
    assert.deepEqual(list, { on: false, limit: 10, alarms: [] });
  });
  await step("turned on on the settings page, it gets set_alarm, list_alarms and cancel_alarm", async () => {
    assert.equal((await web("/web/config", KEY, { key: "ALARMS", text: "on" })).status, 200);
    assert.deepEqual(await say("闹钟工具有哪些"), ["set_alarm|list_alarms|cancel_alarm"]);
  });
  await step("an alarm she asks for rings once, as its own turn, and is gone", async () => {
    const before = (await sent()).length;
    const [set] = await say("等会儿提醒我喝水");
    assert.match(set, /^我查到了：.*"note":"提醒她喝水".*"status":"Set\./);
    assert.deepEqual(await waitForSends(before + 1, 1), ["闹钟响了：提醒她喝水"]);
    const ingest = await checkinsInAelios(1);
    assert.deepEqual(ingest.map((e) => e.body.messages[0].content), ["闹钟响了：提醒她喝水"]);
    assert.equal((await alarmsUntil((l) => l.alarms.length === 0)).alarms.length, 0);
    const { data } = await (await web("/web/messages", KEY)).json();
    assert.ok(!data.some((line) => /an alarm you set/.test(line.text)), "the ring's note is not shown as hers");
  });
  await step("a repeating one is listed in words, and keeps its wall-clock time when the time zone changes", async () => {
    await say("每天早上叫我");
    let list = await (await web("/web/alarms", KEY)).json();
    assert.equal(list.alarms.length, 1);
    assert.equal(list.alarms[0].note, "叫她起床");
    assert.equal(list.alarms[0].when, "每天 09:00");
    assert.match(list.alarms[0].next, / 09:00$/);
    assert.equal((await web("/web/config", KEY, { key: "TIME_ZONE", text: "America/New_York" })).status, 200);
    list = await (await web("/web/alarms", KEY)).json();
    assert.match(list.alarms[0].next, / 09:00$/, "moved to 09:00 in the new time zone");
    await web("/web/config", KEY, { key: "TIME_ZONE", text: "" });
  });
  await step("at most 10 alarms", async () => {
    await say("定六个闹钟");
    const [out] = await say("定六个闹钟");
    assert.match(out, /already have 10 alarms/);
    assert.equal((await (await web("/web/alarms", KEY)).json()).alarms.length, 10);
  });
  await step("listed and cancelled from the chat", async () => {
    const [list] = await say("看看闹钟");
    assert.match(list, /叫她起床/);
    assert.equal((list.match(/"id":"a_[0-9a-f]{8}"/g) ?? []).length, 10);
    const [out] = await say("取消那个闹钟");
    assert.match(out, /"cancelled":"a_[0-9a-f]{8}"/);
    assert.equal((await (await web("/web/alarms", KEY)).json()).alarms.length, 9);
  });
  await step("/status counts them; the settings page takes them away", async () => {
    let [status] = await say("/status");
    assert.match(status, /闹钟：开，9 个/);
    for (const alarm of (await (await web("/web/alarms", KEY)).json()).alarms) {
      const after = await (await web("/web/alarms/remove", KEY, { id: alarm.id })).json();
      assert.ok(!after.alarms.some((a) => a.id === alarm.id));
    }
    [status] = await say("/status");
    assert.match(status, /闹钟：开，0 个/);
  });
  await step("turned off, the tools go and a ring passes without a word", async () => {
    await say("等会儿提醒我喝水");
    assert.equal((await (await web("/web/alarms", KEY)).json()).alarms.length, 1);
    await web("/web/config", KEY, { key: "ALARMS", text: "off" });
    const before = (await sent()).length;
    assert.equal((await alarmsUntil((l) => l.alarms.length === 0)).alarms.length, 0);
    await sleep(1500);
    assert.deepEqual((await sent()).slice(before), []);
    assert.deepEqual(await say("闹钟工具有哪些"), ["没有闹钟工具。"]);
  });
}
