import assert from "node:assert/strict";

const WORKER = process.env.TEST_WORKER || process.env.WORKER_URL || `http://127.0.0.1:${process.env.WORKER_PORT || 8787}`;
const MOCK = process.env.MOCK_URL || `http://127.0.0.1:${process.env.MOCK_PORT || 9999}`;
const SECRET = "test-secret";
export const phase = process.argv[2] ?? "main";

let nextId = { group: 2600, residents: 2500, "apply-all": 2550, main: 100, checkin: 200, idle: 300, "crash-1": 500, "crash-2": 600, migrate: 700, mcp: 800, "mcp-2": 1000, stickers: 1100, voice: 1300, tasks: 1400, "tasks-quiet": 1600, sites: 1700, heartbeat: 1800, alarms: 1900, wecom: 2000, telegram: 2100, web: 2200, stall: 2300 }[phase] ?? 900;
function nextMessageId() { return nextId++; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = async () => (await fetch(`${MOCK}/__log`)).json();
// MarkdownV2 escapes punctuation with a backslash; tests compare the plain text.
const plain = (text) => text.replace(/\\([_*\[\]()~`>#+\-=|{}.!\\])/g, "$1");
const sent = async () =>
  (await log()).filter((e) => e.kind === "tg.sendMessage").map((e) => plain(e.body.text ?? ""));

async function post(text, { username = "her_test", messageId = nextMessageId(), secret = SECRET, chatType = "private", chatId = 42, photo, voice } = {}) {
  // A photo comes in two sizes, its text as the caption.
  const picture = photo && {
    photo: ["s", ""].map((size, i) => ({ file_id: `${photo}${size}`, file_unique_id: `u-${photo}${size}`, width: 90 * (i * 8 + 1), height: 90 * (i * 8 + 1), file_size: 12 + i })),
    caption: text
  };
  const update = {
    update_id: messageId,
    message: {
      message_id: messageId,
      date: Math.floor(Date.now() / 1000),
      ...(picture ?? (voice ? { voice: { file_id: voice, file_unique_id: `u-${voice}`, duration: 3, mime_type: "audio/ogg", file_size: 32 } } : { text })),
      from: { id: chatId, is_bot: false, username, first_name: "Her" },
      chat: { id: chatId, type: chatType, username, first_name: "Her" }
    }
  };
  const response = await fetch(`${WORKER}/messengers/telegram/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
    body: JSON.stringify(update)
  });
  return { status: response.status, update };
}

async function resend(update) {
  return fetch(`${WORKER}/messengers/telegram/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": SECRET },
    body: JSON.stringify(update)
  });
}

const web = (path, key, body) =>
  fetch(`${WORKER}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "x-web-key": key, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });

/** Wait until the bot has sent `count` more messages than `before`. */
async function waitForSends(before, count, timeoutMs = 20000) {
  const start = Date.now();
  for (;;) {
    const all = await sent();
    if (all.length >= before + count) return all.slice(before);
    if (Date.now() - start > timeoutMs) {
      throw new Error(`timed out: wanted ${count} new sends, have ${all.length - before}: ${JSON.stringify(all.slice(before))}`);
    }
    await sleep(200);
  }
}

let fillerId = 0;
/** Use production-sized chat windows, not a test-only override of the fixed 8000-token retention. */
async function fillChat(count = 3) {
  for (let i = 0; i < count; i += 1) {
    const response = await web("/web/say", "test-web-key", { text: `交接信测试材料 ${++fillerId}：${"文".repeat(3850)}` });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "completed" });
  }
}

async function step(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.log(`FAIL ${name}: ${error.message}`);
    process.exitCode = 1;
  }
}

export { WORKER, MOCK, SECRET, sleep, log, plain, sent, post, resend, web, waitForSends, fillChat, step, nextMessageId };
