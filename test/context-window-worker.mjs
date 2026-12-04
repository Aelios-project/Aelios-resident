// Fresh local Resident and mock Telegram/Aelios. Run with bash test/all.sh context-window-worker.
import assert from "node:assert/strict";
import { log, post, resend, sent, sleep, waitForSends, web } from "./run/helpers.mjs";

const key = "test-web-key";
const model = "chatgpt/gpt-5";
const original = "window-one-secret-phrase";
const after = "window-two-fresh";
const file = "window one attachment";

async function api(path, body, status = 200) {
  const response = await web(path, key, body);
  const result = await response.json();
  assert.equal(response.status, status, `${path}: ${JSON.stringify(result)}`);
  return result;
}

async function command(name) {
  return (await api("/web/command", { name })).text;
}

async function fromTelegram(text, messageId, answer) {
  const before = (await sent()).length;
  const delivery = await post(text, { messageId });
  assert.equal(delivery.status, 200);
  const [reply] = await waitForSends(before, 1);
  assert.match(reply, answer);
  return delivery.update;
}

async function assertSilentRetry(update) {
  const before = await sent();
  assert.equal((await resend(update)).status, 200);
  await sleep(500);
  assert.deepEqual(await sent(), before);
}

async function modelCalls() {
  return (await log()).filter((entry) => entry.kind === "aelios.chat" && entry.body.model === model && !entry.purpose);
}

await api("/web/model", { text: model });
assert.equal((await api("/web/say", {
  text: original,
  files: [{ name: "before.txt", data: Buffer.from(file).toString("base64") }],
})).status, "completed");
assert.match(await command("status"), /对话：[1-9]\d* 条，约 [1-9]\d* token/);
const first = (await api("/web/messages")).data.find((line) => line.text === original);
assert.equal(first.attached[0].name, "before.txt");

const prompted = await fromTelegram("/new", 5001, /再发一次/);
await assertSilentRetry(prompted);
assert.equal((await api("/web/messages")).data.some((line) => line.kind === "window"), false);
await fromTelegram("cancel confirm", 5002, /cancel confirm/);
await fromTelegram("/new", 5003, /再发一次/);
const before = await api("/web/messages");
const previousReply = before.data.findLast((line) => line.kind === "chat" && line.role === "assistant");
const previousCalls = await modelCalls();
const confirmed = await fromTelegram("/new", 5004, /已开新窗口/);
await assertSilentRetry(confirmed);
assert.equal((await modelCalls()).length, previousCalls.length, "opening a window does not write a handoff letter");
console.log("PASS distinct Telegram commands confirm; normal messages cancel and duplicate updates stay silent");

const opened = await api(`/web/messages?since=${encodeURIComponent(before.rev)}`);
assert.notEqual(opened.rev, before.rev);
const divider = opened.data.at(-1);
assert.deepEqual([divider.kind, divider.text], ["window", "已开新窗口 · 以上内容不再带入上下文"]);
assert.ok(opened.data.some((line) => line.id === previousReply.id));
assert.match(await command("status"), /对话：0 条，约 0 token/);
assert.match(await command("status"), /已写交接信：0 封/);
await api("/web/take-back", { id: previousReply.id, again: true }, 400);
const search = await api(`/web/search?q=${encodeURIComponent(original)}`);
assert.ok(search.results.some((hit) => hit.id === first.id));
const download = await web(`/web/file?key=${first.attached[0].key}`, key);
assert.equal(download.status, 200);
assert.equal(await download.text(), file);
console.log("PASS the divider updates the web revision and preserves history, search and downloads");

assert.equal((await api("/web/say", { text: after })).status, "completed");
const [firstCall] = previousCalls;
const next = (await modelCalls()).at(-1);
assert.match(firstCall.sessionId, /^[a-f0-9]{64}$/);
assert.equal(next.sessionId, `${firstCall.sessionId}:w1`);
const conversation = next.body.messages.filter(({ role }) => role !== "system" && role !== "developer");
assert.deepEqual(conversation.map(({ role }) => role), ["user"]);
const serialized = JSON.stringify(next.body.messages);
assert.ok(serialized.includes(after));
assert.ok(!serialized.includes(original) && !serialized.includes("cancel confirm"));
console.log("PASS the next model request carries only the new message and a new session ID");

assert.match(await command("new"), /已开新窗口/);
const markerIds = async () => (await api("/web/messages")).data.filter((line) => line.kind === "window").map((line) => line.id);
const markers = await markerIds();
assert.equal(markers.length, 2);
assert.equal(markers[0], divider.id);
assert.equal(await command("new"), "现在已经在新窗口里了，前面没有上下文。");
assert.deepEqual(await markerIds(), markers);
console.log("PASS the web action opens directly and repeated empty resets add no divider");
