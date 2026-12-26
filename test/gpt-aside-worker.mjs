// Real Think, fake Aelios. The two phases share only the mock log and persisted Worker state.
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";

const worker = process.env.WORKER_URL ?? "http://127.0.0.1:8787";
const mock = process.env.MOCK_URL ?? "http://127.0.0.1:9999";
async function api(path, body) {
  const response = await fetch(worker + "/web/" + path, {
    headers: { "x-web-key": "test-web-key", "content-type": "application/json" },
    ...(body && { method: "POST", body: JSON.stringify(body) })
  });
  const value = await response.json();
  assert.equal(response.status, 200, JSON.stringify(value));
  return value;
}
const pick = (text) => api("model", { text });
const set = (text) => api("config", { key: "GPT_ASIDE", text });
const lines = async () => (await api("messages")).data.filter(l => l.role === "assistant" && l.kind === "chat");
const requests = async () => (await (await fetch(mock + "/__log")).json()).filter(e => /^aelios\.(chat|responses)$/.test(e.kind));
const say = async (on, text = "aside-fixture") => {
  const before = (await requests()).length;
  assert.equal((await api("say", { text })).status, "completed");
  const sent = (await requests()).slice(before);
  assert.equal(sent.length, 1);
  assert.equal(JSON.stringify(sent[0].body).includes("<aside>"), on);
  return (await lines()).at(-1);
};
const aside = [{ type: "aside", text: "想你" }];
const thought = [{ type: "reasoning", text: "Designing pixel sticker" }];
if (process.argv[2] === "first") {
  await pick("openai/gpt-5.6-sol");
  assert.equal((await api("config")).gpt.aside, true);
  assert.equal((await say(false, "Responses")).activity, undefined);
  assert.equal((await requests()).at(-1).body.reasoning?.summary, undefined);
  await pick("chatgpt/gpt-5");
  assert.equal((await say(false)).activity, undefined);
  await set("on");
  const reply = say(true);
  let live;
  for (let i = 0; i < 80; i++) {
    await wait(50);
    const line = (await lines()).at(-1);
    assert.doesNotMatch(JSON.stringify(line), /Designing|<as|<\/a/);
    if (line?.pending && line.activity?.[0]?.text === "想你") { live = line; break; }
  }
  const done = await reply;
  assert.equal(live?.text, "");
  assert.deepEqual(live.activity, aside);
  assert.equal(done.text, "回来了。");
  assert.deepEqual(done.activity, aside);
  await pick("custom-x/deepseek-chat");
  assert.equal((await api("config")).gpt.aside, false);
  assert.deepEqual((await say(false)).activity, thought);
  await pick("custom-x/[pool]GPT5.6-sol");
  assert.equal((await api("config")).gpt.aside, true);
  assert.deepEqual((await say(true)).activity, aside);
  // Kept as part of what it said: a GPT asked for asides reads them back.
  assert.match(JSON.stringify((await requests()).at(-1).body.messages), /<aside>想你<\/aside>回来了。/);
  // Words, a tool, then the reply: its aside is split off too, and the next step is not told of it.
  await pick("chatgpt/gpt-5");
  assert.equal((await api("say", { text: "aside-after-tool" })).status, "completed");
  const after = (await lines()).at(-1);
  assert.equal(after.text.replace(/\s/g, ""), "我看看。查到了，明天下雨。");
  assert.deepEqual(after.activity.filter(a => a.type === "aside"), [{ type: "aside", text: "早就想查了。" }]);
  // A page's question to it, and a message written with the page open, begin as the chat does: both read its cache.
  const system = (body) => JSON.stringify(body.messages.filter(m => m.role === "system"));
  const chat = (await requests()).at(-1).body;
  assert.match(system(chat), /<aside>/);
  const added = await (await fetch(worker + "/web/works/add", { method: "POST", headers: { "x-web-key": "test-web-key", "content-type": "text/html" }, body: "<!doctype html><title>棋</title>" })).json();
  await api("works/play", { id: added.work.id, call: "1", request: { instruction: "选一步" } });
  const played = (await requests()).findLast(e => JSON.stringify(e.body).includes("选一步"));
  assert.equal(system(played.body), system(chat));
  const now = (body) => JSON.stringify(body.messages.findLast(m => m.role === "user"));
  assert.doesNotMatch(now(chat), /aside-reminder/);
  assert.match(now(played.body), /You are playing a game now\. Don't write an aside/);
  await api("works/event", { id: added.work.id, event: { text: "第 1 局开始", state: { round: 1 } } });
  await api("say", { text: "该你了", game: added.work.id });
  const beside = (await requests()).at(-1).body;
  assert.match(JSON.stringify(beside), /game-reminder/);
  assert.equal(system(beside), system(chat));
  assert.match(now(beside), /You are playing a game now\. Don't write an aside/);
  assert.ok((await requests()).filter(e => e.purpose && !JSON.stringify(e.body).includes("选一步")).every(e => !JSON.stringify(e.body).includes("<aside>")));
  console.log("PASS real SSE, GPT off/on, trial, model switch, reasoning visibility and context isolation");
} else {
  assert.deepEqual((await lines()).slice(0, 5).map(l => l.activity), [undefined, undefined, aside, thought, aside]);
  assert.deepEqual((await lines())[5].activity.filter(a => a.type === "aside"), [{ type: "aside", text: "早就想查了。" }]);
  assert.equal((await api("config")).fields.find(f => f.key === "GPT_ASIDE").value, "on");
  assert.equal((await say(true, "没有心声")).activity, undefined);
  await set("off");
  assert.equal((await say(false)).activity, undefined);
  assert.deepEqual((await lines())[2].activity, aside);
  console.log("PASS restart restores separate thoughts and asides; switching off keeps past asides");
}
