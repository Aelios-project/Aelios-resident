// A keyboard laid over the page, as Safari and pages inside another app have it (public/app/chat.js watchKeyboard):
// what is typed in stays above it. Headless Chrome has no keyboard, so what it leaves to see is a stand-in here.
// Usage: CHROME=/path/to/chrome node test/keyboard-browser.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { openChrome, until } from "./support/chrome.mjs";
import { sendPublic } from "./support/public-files.mjs";

const chrome = await openChrome();
if (!chrome) {
  console.log("SKIP no Chrome here: set CHROME to open a keyboard over the page");
  process.exit(0);
}

const lines = Array.from({ length: 20 }, (_, n) => ({ id: `l${n}`, role: n % 2 ? "assistant" : "user", kind: "chat", via: "web", text: `第 ${n} 句`, at: n + 1 }));
const answers = {
  "/web/check": { ok: true, aelios: true, name: "小满", avatar: null },
  "/web/messages": { rev: "1", data: lines },
  "/web/residents": { residents: [{ id: "default", name: "小满", avatar: null, saidAt: 1 }], max: 8 },
  "/web/config": { fields: [], sources: {} }
};
const server = createServer(async (request, response) => {
  const { pathname: path } = new URL(request.url, "http://x");
  if (path.startsWith("/web/")) response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answers[path] ?? {}));
  else await sendPublic(path, response);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

async function test(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); } catch (error) { console.log(`FAIL ${name}: ${error.stack}`); process.exitCode = 1; }
}
const page = await chrome.page(`http://127.0.0.1:${server.address().port}`, {
  width: 390,
  height: 844,
  script: `localStorage.setItem('resident.key', 'k');
    const view = Object.assign(new EventTarget(), { over: 0, offsetTop: 0, scale: 1 });
    Object.defineProperty(view, 'height', { get: () => (innerHeight - view.over) / view.scale });
    Object.defineProperty(window, 'visualViewport', { value: view });
    window.keyboard = (over, offsetTop = 0, scale = 1) => { Object.assign(view, { over, offsetTop, scale }); view.dispatchEvent(new Event('resize')); };`
});
const app = "Alpine.$data(document.querySelector('.shell'))";
const bottom = (selector) => page.eval(`Math.round([...document.querySelectorAll(${JSON.stringify(selector)})].filter((one) => one.offsetParent).pop().getBoundingClientRect().bottom)`);
const shell = () => page.eval("document.querySelector('.shell').offsetHeight");
const box = "document.querySelector('.compose textarea')";
await until("the conversation", () => page.eval("document.querySelectorAll('.bubble').length === 20"));

await test("the message box and the last line come up over the keyboard, follow its height, and go back with it", async () => {
  await until("the box", () => page.eval(`${box}.focus(), document.activeElement === ${box}`));
  for (const over of [336, 280, 390]) {
    await page.eval(`keyboard(${over})`);
    await until(`the box over ${over}px of keyboard`, async () => (await bottom(".compose")) === 844 - over && (await bottom(".bubble")) < 844 - over - 40);
  }
  await page.size(720, 800);
  await page.eval("keyboard(390)");
  assert.equal(await shell(), 410, "a phone unfolded with the keyboard up");
  await page.size(390, 844);
  await page.eval("keyboard(0)");
  assert.deepEqual([await shell(), await bottom(".compose")], [844, 844], "put away with its own key, the box still in use");
  await page.eval("keyboard(336)");
  await page.eval(`${box}.blur()`);
  assert.equal(await shell(), 508, "nothing moves until the keyboard does: a press on the send button lands");
  await page.eval("keyboard(300)");
  assert.equal(await shell(), 844, "nothing is typed in any more");
  await page.eval("keyboard(0)");
});

await test("zooming in changes nothing by itself, and the keyboard put away while zoomed in gives the page back", async () => {
  await page.eval(`${box}.focus()`);
  await page.eval("keyboard(336)");
  await page.eval("keyboard(336, 200, 1.5)");
  assert.equal(await shell(), 508);
  await page.eval("keyboard(0, 200, 1.5)");
  assert.equal(await shell(), 844);
  await page.eval("keyboard(336, 200, 1.5)");
  assert.equal(await shell(), 844, "zoomed in already: the browser follows the field");
  await page.eval("keyboard(0)");
});

await test("a field low in a sheet comes up with the sheet", async () => {
  await page.eval(`void ${app}.openAddResident()`);
  const field = ".sheet input[aria-label='代号']";
  await until("the sheet", () => page.eval(`!!document.querySelector("${field}").offsetParent`));
  await page.eval(`document.querySelector("${field}").focus()`);
  await until("the field at rest", async () => (await bottom(field)) > 508);
  await page.eval("keyboard(336)");
  await until("the field over the keyboard", async () => (await bottom(field)) < 508);
  await page.eval(`document.activeElement.blur(); keyboard(0); ${app}.residents.add.open = false`);
});

await test("where the browser does it, the page is left alone", async () => {
  await page.eval(`${box}.focus()`);
  await page.eval("keyboard(336, 336)");
  assert.equal(await shell(), 844, "moved up to the box by the browser");
  await page.eval("keyboard(0)");
  await page.size(390, 508);
  await page.eval("keyboard(0)");
  assert.deepEqual([await shell(), await page.eval("document.documentElement.style.length")], [508, 0], "made shorter by the browser");
});

server.close();
chrome.close();
