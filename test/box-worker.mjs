// A fake box dialing a real local Worker (the box hub Durable Object with hibernation): pairing with a code, the
// settings page's list, a turn through the socket into the chat, two boxes for one plug, revoking closing the socket at
// once, the helpers' quota the quota page asks the boxes for (and the profile page reads without asking any), and the
// offline fallback to the default model with one line in the chat.
// Needs the mock server and `wrangler dev --config wrangler.test.jsonc` on a fresh state, like test/run.mjs.
// Usage: node test/box-worker.mjs
import assert from "node:assert/strict";
import { runLink } from "../acp-box/link.mjs";

const WORKER = process.env.WORKER_URL || "http://127.0.0.1:8787";
const KEY = "test-web-key";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const web = (path, body) =>
  fetch(`${WORKER}${path}`, { method: body ? "POST" : "GET", headers: { "x-web-key": KEY, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
const json = async (path, body) => (await web(path, body)).json();

let failed = 0;
async function step(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}: ${error.message}`);
  }
}
async function until(check, ms = 10000) {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - start > ms) throw new Error("timed out");
    await sleep(100);
  }
}

const turns = [];
// What the box says of the tools as a reply ends ({ toolsOff }), nothing until a step sets it.
let toolsOff = {};
let quotaReads = 0;
const engines = (label) => ({
  kiro: { check: async () => null, turn: async (body, write) => (turns.push({ label, body }), write({ text: `来自盒子${label}` }), write({ done: { credits: 0.1, ...toolsOff } })),
    quota: async () => (quotaReads += 1, { at: Date.now(), plan: "PRO", meters: [{ name: "Credits", left: 40, used: 600, limit: 1000, unit: "credits", hidden: "dropped" }] }) },
  claude: { check: async () => "No Claude setup token on this machine", turn: async () => {} }
});
async function pairAndConnect(label, offered = engines(label), WebSocketImpl = undefined) {
  const { code } = await json("/web/boxes/code", {});
  const response = await fetch(`${WORKER}/box/v1/pair`, { method: "POST", body: JSON.stringify({ code, name: label }) });
  assert.equal(response.status, 200);
  const { token } = await response.json();
  const link = runLink({ url: `${WORKER.replace("http", "ws")}/box/v1/link`, token, name: label, version: "v1.2.3-test", engines: offered, backoff: { min: 200, max: 1000 }, ...(WebSocketImpl ? { WebSocketImpl } : {}) });
  return { code, token, link };
}
const lastReply = async () => {
  const messages = (await json("/web/messages")).data ?? [];
  return messages.filter((message) => message.role === "assistant").at(-1)?.text ?? "";
};

let a, b;
await step("pairing needs the web key for the code; the code works once; a wrong one is refused", async () => {
  assert.equal((await fetch(`${WORKER}/web/boxes/code`, { method: "POST", body: "{}" })).status, 401);
  assert.equal((await fetch(`${WORKER}/box/v1/pair`, { method: "POST", body: JSON.stringify({ code: "AAAA-BBBB", name: "x" }) })).status, 403);
  a = await pairAndConnect("甲");
  const again = await fetch(`${WORKER}/box/v1/pair`, { method: "POST", body: JSON.stringify({ code: a.code, name: "x" }) });
  assert.equal(again.status, 403);
});

await step("the list shows the box online with its plugs, and the plug that is down with why", async () => {
  const box = await until(async () => (await json("/web/boxes")).boxes.find((one) => one.online));
  assert.equal(box.name, "甲");
  assert.equal(box.version, "v1.2.3-test");
  assert.deepEqual(box.plugs, ["kiro"]);
  assert.match(box.unavailable.claude, /No Claude setup token/);
  assert.deepEqual(box.serves, ["kiro"]);
});

await step("the profile page's read (?ask=0) asks no box: nothing stored yet, nothing asked", async () => {
  assert.equal((await fetch(`${WORKER}/web/boxes/quota?ask=0`)).status, 401);
  const [box] = (await json("/web/boxes")).boxes;
  assert.deepEqual(await json("/web/boxes/quota?ask=0"), {
    quotas: [], asking: false, online: 1,
    boxes: [{ id: box.id, name: "甲", version: "v1.2.3-test", askedAt: null, answeredAt: null, quotaCapable: true }]
  }, "one box connected, never asked");
  await sleep(1000);
  assert.equal(quotaReads, 0, "the box was not asked to read");
});

await step("the quota page's read: the hub asks the online box, keeps its answer, and asks again only after a minute", async () => {
  assert.equal((await fetch(`${WORKER}/web/boxes/quota`)).status, 401);
  const first = await json("/web/boxes/quota");
  assert.equal(first.asking, true);
  assert.equal(first.boxes.length, 1);
  const [asked] = first.boxes;
  assert.equal(asked.name, "甲");
  assert.equal(asked.version, "v1.2.3-test");
  assert.equal(asked.quotaCapable, true);
  assert.ok(Number.isSafeInteger(asked.askedAt) && asked.askedAt > 0);
  assert.equal(asked.answeredAt, null);
  // The page asks again while `asking`: it stays true until the box says it is done.
  const answered = await until(async () => {
    const data = await json("/web/boxes/quota");
    return data.quotas.length && !data.asking ? data : null;
  });
  assert.deepEqual(answered.boxes, [{ ...asked, answeredAt: answered.boxes[0].answeredAt }]);
  assert.ok(answered.boxes[0].answeredAt >= asked.askedAt);
  const polled = await json("/web/boxes/quota");
  assert.equal(polled.asking, false, "asked a moment ago: not asked again");
  assert.deepEqual(polled.boxes, answered.boxes);
  assert.deepEqual(answered.quotas.map(({ boxName, plug, report }) => [boxName, plug, report.plan, report.meters]),
    [["甲", "kiro", "PRO", [{ name: "Credits", left: 40, used: 600, limit: 1000, unit: "credits" }]]]);
  assert.equal(quotaReads, 1);
});

await step("the profile page's read gives the stored readings and still asks no box", async () => {
  const stored = await json("/web/boxes/quota?ask=0");
  assert.equal(stored.asking, false);
  assert.deepEqual(stored.quotas.map(({ boxName, plug }) => [boxName, plug]), [["甲", "kiro"]]);
  await sleep(1000);
  assert.equal(quotaReads, 1, "no new read");
});

await step("a kiro/ model's turn goes down the socket and the reply comes back into the chat", async () => {
  const set = await json("/web/model", { text: "kiro/auto" });
  assert.ok(!set.error, JSON.stringify(set));
  const said = await web("/web/say", { text: "你好" });
  assert.equal(said.status, 200);
  assert.match(await lastReply(), /来自盒子甲/);
  const turn = turns.at(-1);
  assert.equal(turn.body.model, "auto");
  assert.ok(!["key", "token", "apiKey", "helper"].some((name) => name in turn.body) && !JSON.stringify(turn.body).includes("ksk_"), "no credential or helper choice in the turn");
});

await step("Kiro without the resident's tools: the chat says so once, and again only after they were back", async () => {
  const notices = async () => (await json("/web/messages")).data.filter((line) => /工具不可用/.test(line.text ?? "")).map((line) => [line.role, line.text]);
  // The notice is written as the reply ends, beside it: waited for when one is due, given a moment when none is.
  const say = async (off, due = 0) => {
    toolsOff = off;
    assert.equal((await web("/web/say", { text: "在吗" })).status, 200);
    if (due) await until(async () => (await notices()).length >= due);
    else await sleep(500);
    return notices();
  };
  const [first] = await say({ toolsOff: "account" }, 1);
  assert.match(first[1], /^Kiro 账号已关闭 MCP/);
  assert.equal((await say({ toolsOff: "account" })).length, 1, "not after every reply");
  assert.equal((await say({})).length, 1, "a box that does not know changes nothing");
  assert.equal((await say({ toolsOff: "unread" }, 2)).length, 2, "another reason is news");
  assert.equal((await say({ toolsOff: null })).length, 2);
  assert.equal((await say({ toolsOff: "account" }, 3)).length, 3);
  await say({ toolsOff: null });
  toolsOff = {};
});

await step("two boxes offer kiro: the newest serves, and the owner can pick the other", async () => {
  b = await pairAndConnect("乙");
  const boxes = await until(async () => {
    const list = (await json("/web/boxes")).boxes;
    return list.length === 2 && list.every((one) => one.online) ? list : null;
  });
  const [first, second] = boxes;
  assert.deepEqual(second.serves, ["kiro"], "the most recently connected");
  await web("/web/say", { text: "再试" });
  assert.match(await lastReply(), /来自盒子乙/);
  assert.equal((await json("/web/boxes/serve", { plug: "kiro", id: first.id })).ok, true);
  await web("/web/say", { text: "再来一次" });
  assert.match(await lastReply(), /来自盒子甲/);
  assert.equal((await web("/web/boxes/serve", { plug: "kiro", id: "nope" })).status, 400);
});

await step("revoking closes the socket at once, and the old token is turned away for good", async () => {
  const boxes = (await json("/web/boxes")).boxes;
  const mine = boxes.find((one) => one.name === "甲");
  assert.equal((await json("/web/boxes/revoke", { id: mine.id })).ok, true);
  assert.deepEqual(await Promise.race([a.link.finished, sleep(5000).then(() => "still open")]), { revoked: true });
  assert.equal((await json("/web/boxes")).boxes.length, 1);
  assert.ok(!(await json("/web/boxes/quota")).quotas.some((row) => row.boxName === "甲"), "its quota goes with it");
});

await step("with no box online the turn runs on the default model and the chat says the box is offline", async () => {
  b.link.stop();
  await until(async () => !(await json("/web/boxes")).boxes.some((one) => one.online), 15000);
  const before = (await json("/web/messages")).data.length;
  const said = await web("/web/say", { text: "还在吗" });
  assert.equal(said.status, 200);
  const after = await json("/web/messages");
  assert.ok(after.data.length > before);
  assert.doesNotMatch(await lastReply(), /来自盒子/);
  assert.match(JSON.stringify(after), /盒子离线/);
});

await step("an agy/ model routes attachments and chat or call effort to the agy plug", async () => {
  const turns = [];
  const { link } = await pairAndConnect("Antigravity box", {
    agy: { check: async () => null, turn: async (body, write) => {
      turns.push(body);
      write({ text: "来自 Antigravity" });
      write({ done: { credits: null } });
    } }
  });
  try {
    await until(async () => (await json("/web/boxes")).boxes.find((box) => box.online && box.serves.includes("agy")));
    assert.ok((await json("/web/model")).recent.includes("agy/default"));
    const set = await json("/web/model", { text: "agy/default" });
    assert.equal(set.model, "agy/default", JSON.stringify(set));
    assert.equal(set.recent.filter((id) => id === "agy/default").length, 1);
    const setting = async (key, text) => {
      const response = await web("/web/config", { key, text });
      assert.equal(response.status, 200, await response.text());
    };
    await setting("THINKING_EFFORT", "xhigh");
    const files = [{ name: "notes.txt", data: Buffer.from("attachment fixture").toString("base64") }];
    const response = await web("/web/say", { text: "请读附件", files });
    assert.equal(response.status, 200, await response.text());
    assert.match(await lastReply(), /来自 Antigravity/);
    const turn = turns.at(-1);
    assert.equal(turn.model, "default");
    assert.equal(turn.effort, "xhigh");
    assert.deepEqual(turn.messages.at(-1).files, [{ ...files[0], mimeType: "text/plain" }]);
    assert.ok(!["key", "token", "apiKey", "helper"].some((name) => name in turn));

    const wav = Buffer.alloc(64);
    wav.write("RIFF", 0);
    wav.write("WAVE", 8);
    await setting("CALL_THINKING_EFFORT", "low");
    const call = await web("/web/say", { call: true, text: "通话用低档", voice: { data: wav.toString("base64") } });
    assert.equal(call.status, 200, await call.text());
    assert.equal(turns.at(-1).effort, "low");
    await setting("THINKING_EFFORT", "auto");
    const next = await web("/web/say", { text: "聊天用默认档" });
    assert.equal(next.status, 200, await next.text());
    assert.ok(!("effort" in turns.at(-1)));
  } finally {
    link.stop();
  }
});

await step("a playground page's move goes to the Claude box after the chat as the box wrote it, and is not in the chat's next turn", async () => {
  const turns = [];
  const reply = (text) => [
    { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: "message_stop" }
  ];
  const { link } = await pairAndConnect("Claude box", {
    claude: { check: async () => null, turn: async (body, write) => {
      const n = turns.push(body);
      for (const e of reply(JSON.stringify(body.prompt).includes("五子棋") ? '{"move":"I8","say":"承让"}' : `第 ${n} 句`)) write({ e });
      write({ done: { prompt: [{ type: "user", uuid: `p${n}` }], reply: [{ type: "assistant", uuid: `r${n}` }] } });
    } }
  });
  const say = async (text) => assert.equal((await json("/web/say", { text })).status, "completed");
  const wrote = (body) => body.history.slice(-4).map((item) => item.entries?.[0].uuid ?? item.role);
  try {
    await until(async () => (await json("/web/boxes")).boxes.find((box) => box.online && box.serves.includes("claude")));
    assert.equal((await json("/web/model", { text: "claude-code/claude-opus-5-5" })).model, "claude-code/claude-opus-5-5");
    turns.length = 0;
    await say("一");
    await say("二");
    const added = await fetch(`${WORKER}/web/works/add`, { method: "POST", headers: { "x-web-key": KEY, "content-type": "text/html" }, body: "<!doctype html><title>五子棋</title><body></body>" });
    const { work } = await added.json();
    const play = (call) => json("/web/works/play", { id: work.id, call, request: { instruction: "选一步", reply: { move: "I8" } } });
    assert.deepEqual((await play("1")).answer, { move: "I8", say: "承让" });
    assert.equal((await play("2")).answer.move, "I8");
    const [, chat, move, next] = turns;
    assert.deepEqual([wrote(move), wrote(next)], [["p1", "r1", "p2", "r2"], ["p1", "r1", "p2", "r2"]], "every message as the box has it, and no move among them");
    assert.deepEqual([move.system, move.tools, move.effort, move.thinking, move.model], [chat.system, chat.tools, chat.effort, chat.thinking, chat.model], "the rest is what the cache was made with");
    await say("三");
    assert.deepEqual(wrote(turns[4]), ["p1", "r1", "p2", "r2"]);
    assert.ok(!JSON.stringify(turns[4]).includes("I8"));
  } finally {
    link.stop();
  }
});

await step("a box whose features header did not arrive (a proxy dropped it) is asked all the same, and its quota shows", async () => {
  class NoHeader extends WebSocket {
    constructor(url, options) {
      super(url, { ...options, headers: { authorization: options.headers.authorization } });
    }
  }
  let read = 0;
  const offered = { kiro: { check: async () => null, turn: async () => {}, quota: async () => (read++, { at: Date.now(), meters: [] }) } };
  const box = await pairAndConnect("走代理的盒子", offered, NoHeader);
  try {
    const online = await until(async () => (await json("/web/boxes")).boxes.find((one) => one.online && one.name === "走代理的盒子"));
    assert.equal(online.version, null, "a proxy can also drop the version header");
    const asked = await json("/web/boxes/quota");
    assert.equal(asked.asking, true);
    assert.equal(asked.boxes.find((one) => one.id === online.id).quotaCapable, false);
    const data = await until(async () => {
      const now = await json("/web/boxes/quota");
      return !now.asking && now.quotas.some((row) => row.boxName === "走代理的盒子") ? now : null;
    });
    assert.equal(read, 1);
    assert.equal(data.boxes.find((one) => one.id === online.id).quotaCapable, true, "a valid reply establishes quota support");
  } finally {
    box.link.stop();
  }
});

await step("a box from before quota drops the ask: the page waits for it a short while only", async () => {
  const { code } = await json("/web/boxes/code", {});
  const { token } = await (await fetch(`${WORKER}/box/v1/pair`, { method: "POST", body: JSON.stringify({ code, name: "旧盒子" }) })).json();
  const ws = new WebSocket(`${WORKER.replace("http", "ws")}/box/v1/link`, { headers: { authorization: `Bearer ${token}` } });
  const got = [];
  ws.onmessage = (event) => got.push(String(event.data));
  try {
    await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
    ws.send(JSON.stringify({ t: "hello", proto: "aelios-box/1", name: "旧盒子", plugs: ["kiro"], down: {} }));
    await until(async () => (await json("/web/boxes")).boxes.find((one) => one.online && one.name === "旧盒子"));
    assert.equal((await json("/web/boxes/quota")).asking, true, "asked: it may answer");
    await until(() => got.some((frame) => frame.includes('"quota"')));
    const start = Date.now();
    await until(async () => !(await json("/web/boxes/quota")).asking, 25_000);
    assert.ok(Date.now() - start < 20_000, "not waited for as long as a box that answers");
    assert.ok(!(await json("/web/boxes/quota")).quotas.some((row) => row.boxName === "旧盒子"));
  } finally {
    ws.close();
  }
});

console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
