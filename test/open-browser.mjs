// How the page opens on a slow line, which only a browser can show: the scripts come together and not one after another,
// the conversation is asked for before they are here, and someone whose key is kept is not asked for it again.
// Usage: CHROME=/path/to/chrome node test/open-browser.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { openChrome, until } from "./support/chrome.mjs";
import { sendPublic } from "./support/public-files.mjs";

const chrome = await openChrome();
if (!chrome) {
  console.log("SKIP no Chrome here: set CHROME to open the page in a browser");
  process.exit(0);
}

const line = { id: "a", role: "assistant", text: "你好呀", at: 1 };
const answers = {
  "/web/check": { ok: true, aelios: true, name: "小满", avatar: null },
  "/web/messages": { rev: "1", data: [line] },
  "/web/residents": { residents: [{ id: "default", name: "小满", avatar: null, saidAt: 1 }, { id: "two", name: "阿九", avatar: null, saidAt: 1 }], max: 8 },
  "/web/config": { fields: [], sources: {} }
};
let asked = [];
// How many scripts were on their way at the same time, and app.js itself, kept back until it is let go.
let coming = 0;
let most = 0;
let hold = false;
let release = () => {};
// The API answers, waits until it is let go, or cannot be reached.
let api = "answers";
let lost = [];
const waiting = [];
const server = createServer(async (request, response) => {
  const { pathname: path, searchParams } = new URL(request.url, "http://x");
  // Looking for something new, once it is open, is not part of opening it.
  if (!searchParams.has("since")) asked.push(path);
  if (path.endsWith(".js")) {
    most = Math.max(most, ++coming);
    await new Promise((resolve) => setTimeout(resolve, 40));
    if (path === "/app.js" && hold) await new Promise((resolve) => (release = resolve));
    coming -= 1;
  }
  if (!path.includes("/web/")) return sendPublic(path, response);
  if (api === "gone" || lost.includes(path)) return request.socket.destroy();
  if (api === "waits") await new Promise((resolve) => waiting.push((cut) => (cut ? request.socket.destroy() : resolve())));
  if (request.headers["x-web-key"] !== "k") return response.writeHead(401).end("{}");
  if (path.startsWith("/r/gone/")) return response.writeHead(404).end("{}");
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answers[path.replace(/^\/r\/two/, "")] ?? {}));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const app = "Alpine.$data(document.querySelector('.shell'))";
const count = (path) => asked.filter((one) => one === path).length;
// One page at a time: one left open goes on asking for what is new.
let last = null;
async function open(kept = {}, at = "/") {
  await last?.close();
  asked = [];
  waiting.length = 0;
  last = await chrome.page(origin + at, { width: 420, height: 800, script: `try { localStorage.clear(); Object.assign(localStorage, ${JSON.stringify(kept)}); } catch (e) {}` });
  return last;
}
const shown = (page, selector) => page.eval(`!!document.querySelector(${JSON.stringify(selector)})?.offsetParent`);
const words = (page) => page.eval("document.querySelector('.login > p')?.textContent");

async function test(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); } catch (error) { console.log(`FAIL ${name}: ${error.stack}`); process.exitCode = 1; }
}

await test("with no key here nothing is asked for", async () => {
  const page = await open();
  await until("it asks for the key", () => shown(page, "#web-key"));
  assert.equal(asked.some((path) => path.includes("/web/")), false);
});

await test("the scripts are asked for together, and the conversation before app.js is here, once", async () => {
  hold = true;
  const page = await open({ "resident.key": "k" });
  await until("the conversation is asked for", async () => count("/web/check") && count("/web/messages") && count("/app.js"));
  assert.equal(await page.eval("typeof window.resident"), "undefined", "app.js has not run");
  hold = false;
  release();
  await until("the chat", () => page.eval(`!!window.Alpine && ${app}.authed && document.body.textContent.includes('你好呀')`));
  // Six is all a browser opens to one address over HTTP/1.1, and other files are among them.
  assert.ok(most >= 3, `at most ${most} at a time`);
  assert.deepEqual([count("/web/check"), count("/web/messages")], [1, 1], "asked for once, and what came back is what is shown");
});

await test("the resident last open here is the one asked for, and ?r= goes before it", async () => {
  let page = await open({ "resident.key": "k", "resident.current": "two" });
  await until("the chat", () => page.eval(`!!window.Alpine && ${app}.authed`));
  assert.deepEqual([count("/r/two/web/check"), count("/web/check")], [1, 0]);
  page = await open({ "resident.key": "k", "resident.current": "two" }, "/?r=default");
  await until("the chat", () => page.eval(`!!window.Alpine && ${app}.authed`));
  assert.deepEqual([count("/r/two/web/check"), count("/web/check"), count("/web/messages")], [0, 1, 1]);
});

await test("a kept key is not asked for again while it is tried, or when the resident cannot be reached; a refused one is", async () => {
  api = "waits";
  let page = await open({ "resident.key": "k" });
  await until("it says it is connecting", async () => (await words(page)) === "正在连接…");
  assert.equal(await shown(page, "#web-key"), false);
  api = "answers";
  for (const go of waiting.splice(0)) go();
  await until("the chat", () => page.eval(`${app}.authed`));

  api = "gone";
  page = await open({ "resident.key": "k" });
  await until("it says it cannot connect", async () => (await words(page)) === "无法连接");
  assert.equal(await page.eval("document.querySelector('.login .error').textContent"), "网络连接失败，请重试");
  assert.deepEqual([await shown(page, "#web-key"), await shown(page, ".login > .icon-btn")], [false, true]);

  api = "answers";
  page = await open({ "resident.key": "old" });
  await until("it asks for the key", () => shown(page, "#web-key"));
  assert.deepEqual([await words(page), await page.eval("document.querySelector('.login .error').textContent")], ["输入网页密钥登录", "密钥不正确"]);
  await page.eval(`(${app}.keyInput = 'k', ${app}.login())`);
  await until("the chat", () => page.eval(`${app}.authed`));
});

await test("signing out after coming in with a kept key leaves a place to type one", async () => {
  const page = await open({ "resident.key": "k" });
  await until("the chat", () => page.eval(`!!window.Alpine && ${app}.authed`));
  await page.eval(`void ${app}.logout()`);
  await until("it asks for the key", () => shown(page, "#web-key"));
  assert.equal(await words(page), "输入网页密钥登录");
});

await test("a notification tapped while it is still connecting opens the resident it is from; one deleted since goes to the first", async () => {
  api = "waits";
  let page = await open({ "resident.key": "k" });
  await until("it is connecting", async () => (await words(page)) === "正在连接…");
  assert.equal(await page.eval("getComputedStyle(document.querySelector('.login > .icon-btn')).visibility"), "hidden", "opening it again is offered only later");
  await page.eval("void navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: location.origin + '/?r=two' } }))");
  await until("the other one is asked for", async () => count("/r/two/web/check") === 1);
  api = "answers";
  const first = waiting.splice(0, 2);
  for (const go of waiting.splice(0)) go();
  await until("the chat", () => page.eval(`${app}.authed`));
  lost = ["/web/check", "/web/messages"];
  asked = [];
  for (const cut of first) cut(true);
  await until("they are tried again, in vain", async () => count("/web/check") && count("/web/messages"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  lost = [];
  assert.deepEqual(await page.eval(`[${app}.resident, ${app}.authed, ${app}.loginError]`), ["two", true, ""], "the first one failing late does not take the chat away");

  page = await open({ "resident.key": "k", "resident.current": "gone" });
  await until("the chat", () => page.eval(`!!window.Alpine && ${app}.authed`));
  assert.deepEqual([await page.eval(`${app}.resident`), count("/r/gone/web/check"), count("/web/check")], ["default", 1, 1]);
});

chrome.close();
server.close();
server.closeAllConnections();
