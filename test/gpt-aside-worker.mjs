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
  assert.ok(!JSON.stringify(sent[0].body).includes("想你"));
  return (await lines()).at(-1);
};
const aside = [{ type: "aside", text: "想你" }];
const thought = [{ type: "reasoning", text: "Designing pixel sticker" }];
if (process.argv[2] === "first") {
  await pick("openai/gpt-5.6-sol");
  assert.equal((await api("config")).gpt.aside, true);
  assert.equal((await say(false, "Responses")).activity, undefined);
  assert.equal((await requests()).at(-1).body.reasoning.summary, "auto");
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
  assert.ok((await requests()).filter(e => e.purpose).every(e => !JSON.stringify(e.body).includes("<aside>")));
  console.log("PASS real SSE, GPT off/on, trial, model switch, reasoning visibility and context isolation");
} else {
  assert.deepEqual((await lines()).map(l => l.activity), [undefined, undefined, aside, thought, aside]);
  assert.equal((await api("config")).fields.find(f => f.key === "GPT_ASIDE").value, "on");
  assert.equal((await say(true, "没有心声")).activity, undefined);
  await set("off");
  assert.equal((await say(false)).activity, undefined);
  assert.deepEqual((await lines())[2].activity, aside);
  console.log("PASS restart restores separate thoughts and asides; switching off keeps past asides");
}
