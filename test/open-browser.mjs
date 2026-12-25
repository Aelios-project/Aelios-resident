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
const waiting = [];
const server = createServer(async (request, response) => {
  const { pathname: path } = new URL(request.url, "http://x");
  asked.push(path);
  if (path.endsWith(".js")) {
    most = Math.max(most, ++coming);
    await new Promise((resolve) => setTimeout(resolve, 40));
    if (path === "/app.js" && hold) await new Promise((resolve) => (release = resolve));
    coming -= 1;
  }
  if (!path.includes("/web/")) return sendPublic(path, response);
  if (api === "gone") return request.socket.destroy();
  if (api === "waits") await new Promise((resolve) => waiting.push(resolve));
  if (request.headers["x-web-key"] !== "k") return response.writeHead(401).end("{}");
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answers[path.replace(/^\/r\/two/, "")] ?? {}));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const app = "Alpine.$data(document.querySelector('.shell'))";
const count = (path) => asked.filter((one) => one === path).length;
const open = (kept = {}, at = "/") => chrome.page(origin + at, { width: 420, height: 800, script: `try { localStorage.clear(); Object.assign(localStorage, ${JSON.stringify(kept)}); } catch (e) {}` });
const shown = (page, selector) => page.eval(`!!document.querySelector(${JSON.stringify(selector)})?.offsetParent`);
const words = (page) => page.eval("document.querySelector('.login > p')?.textContent");

async function test(name, fn) {
  asked = [];
  try { await fn(); console.log(`PASS ${name}`); } catch (error) { console.log(`FAIL ${name}: ${error.stack}`); process.exitCode = 1; }
}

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
  asked = [];
  page = await open({ "resident.key": "k", "resident.current": "two" }, "/?r=default");
  await until("the chat", () => page.eval(`!!window.Alpine && ${app}.authed`));
  assert.deepEqual([count("/r/two/web/check"), count("/web/check"), count("/web/messages")], [0, 1, 1]);
});

await test("a kept key is not asked for again while it is tried, or when the resident cannot be reached; a refused one is", async () => {
  api = "waits";
  let page = await open({ "resident.key": "k" });
  await until("it says it is connecting", async () => (await words(page)) === "正在连接…");
  assert.deepEqual([await shown(page, "#web-key"), await shown(page, ".login > .icon-btn")], [false, false]);
  api = "answers";
  for (const go of waiting) go();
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

await test("with no key here nothing is asked for", async () => {
  const page = await open();
  await until("it asks for the key", () => shown(page, "#web-key"));
  assert.equal(asked.some((path) => path.includes("/web/")), false);
});

chrome.close();
server.close();
server.closeAllConnections();
