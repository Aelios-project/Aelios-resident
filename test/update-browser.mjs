// The update card (public/app/maintenance.js, public/views/hub.js) as a phone shows it, with Aelios updated along.
// Usage: CHROME=/path/to/chrome [SHOTS=<folder for pictures>] node test/update-browser.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { openChrome, until } from "./support/chrome.mjs";
import { sendPublic } from "./support/public-files.mjs";

const chrome = await openChrome();
if (!chrome) {
  console.log("SKIP no Chrome here: set CHROME to open the page in a browser");
  process.exit(0);
}
const own = { current: "v1.0.58", latest: "v1.0.59", newer: true, connected: true, script: "x", state: "idle", step: null, goal: null, error: null, checkError: null, tokenPage: "https://dash.cloudflare.com/x", canUpdate: true };
const their = { current: "v1.1.22", latest: "v1.1.23", state: "available", error: null, badToken: false, admin: null };
const still = { latest: "v1.0.58", newer: false, canUpdate: false };
const answers = {
  "/web/check": { ok: true, aelios: true, name: "小满", avatar: null },
  "/web/messages": { rev: "1", data: [{ id: "a", role: "assistant", text: "你好呀", at: 1 }] },
  "/web/residents": { residents: [{ id: "default", name: "小满", avatar: null, saidAt: 1 }], max: 8 },
  "/web/config": { fields: [], sources: {} }
};
let info = null;
let started = 0;
const server = createServer((request, response) => {
  const { pathname: path } = new URL(request.url, "http://x");
  if (!path.includes("/web/")) return sendPublic(path, response);
  if (path === "/web/update/start") started += 1;
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(path.startsWith("/web/update") ? info : answers[path] ?? {}));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const app = "Alpine.$data(document.querySelector('.shell'))";
const card = `[...document.querySelectorAll('.li-more')].find((el) => el.getAttribute('x-show')?.includes('update.open'))`;
let page;
async function open(next) {
  info = next;
  await page?.close();
  page = await chrome.page(`http://127.0.0.1:${server.address().port}/`, { width: 390, height: 844, script: "localStorage.setItem('resident.key', 'k')" });
  await until("the chat", () => page.eval(`!!window.Alpine && ${app}.authed`));
  await page.eval(`${app}.openSettingsHome()`);
  await until("the summary", () => page.eval(`!!${app}.update.info`));
  await page.eval(`${app}.toggleUpdate()`);
  await until("the card", () => page.eval(`!!${card}?.offsetParent`));
}
const words = () => page.eval(`${card}.innerText`);
const buttons = () => page.eval(`[...${card}.querySelectorAll('.btn')].filter((el) => el.offsetParent).map((el) => el.innerText)`);
async function look(name) {
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(await page.eval(`document.documentElement.scrollWidth <= 390 && [...${card}.querySelectorAll('*')].every((el) => !el.offsetParent || el.getBoundingClientRect().right <= 390)`), true, `${name}: nothing sticks out`);
  if (process.env.SHOTS) {
    await page.eval(`${card}.scrollIntoView({ block: 'center' })`);
    await page.shot(`${process.env.SHOTS}/${name}.png`);
  }
}
async function test(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); } catch (error) { console.log(`FAIL ${name}: ${error.stack}`); process.exitCode = 1; }
}

await test("both have a newer version: two rows, one button, Aelios, then the resident, then load again", async () => {
  await open({ ...own, aelios: their });
  assert.match(await words(), /127号公寓\s+v1\.0\.58 → v1\.0\.59\s+Aelios\s+v1\.1\.22 → v1\.1\.23/);
  assert.deepEqual(await buttons(), ["更新"]);
  await look("1-两边可更新");
  info = { ...own, canUpdate: false, state: "running", step: "Aelios", aelios: { ...their, state: "running", latest: null } };
  await page.eval(`[...${card}.querySelectorAll('.btn')].find((el) => el.offsetParent).click()`);
  await until("Aelios", async () => (await words()).includes("正在更新 Aelios…"));
  assert.deepEqual([started, await buttons()], [1, []]);
  await look("2-正在更新Aelios");
  const done = { ...their, current: "v1.1.23", state: "current" };
  info = { ...info, step: "下载新版本", aelios: done };
  await until("the resident", async () => (await words()).includes("正在更新 127号公寓…"));
  await look("3-正在更新127");
  info = { ...own, ...still, current: "v1.0.59", latest: "v1.0.59", state: "done", goal: "v1.0.59", aelios: done };
  await until("the end", async () => (await buttons()).includes("刷新页面"));
  await look("4-完成");
});

for (const [name, next, said, pressed] of [
  ["5-已是最新", { ...own, ...still, aelios: { ...their, latest: "v1.1.22", state: "current" } }, /已是最新版本/, []],
  ["6-只有Aelios可更新", { ...own, ...still, aelios: their }, /v1\.1\.22 → v1\.1\.23/, ["更新"]],
  ["7-Aelios失败", { ...own, ...still, state: "done", goal: "v1.0.58", aelios: { ...their, state: "failed", error: "Aelios 更新失败：数据库升级失败，请重试" } }, /Aelios 更新失败：数据库升级失败/, ["更新"]],
  ["8-需要Token", { ...own, ...still, aelios: { ...their, state: "setup" } }, /Cloudflare Token/, ["获取"]],
  ["9-Aelios未保存Token", { ...own, ...still, aelios: { ...their, state: "setup", error: "此 Token 不属于 Aelios 所在账号，请重新获取" } }, /不属于 Aelios 所在账号/, ["获取"]],
  ["10-前往连接", { ...own, ...still, aelios: { ...their, current: "a1b2c3d", latest: null, state: "connect", admin: "https://aelios.test/admin" } }, /前往连接/, []],
  ["11-无法连接", { ...own, aelios: { ...their, current: null, latest: null, state: "unreachable" } }, /无法连接/, ["更新"]],
  ["13-Aelios的Token权限不足", { ...own, ...still, aelios: { ...their, state: "failed", badToken: true, error: "Aelios 更新失败：Token 权限不足，请重新获取" } }, /Token 权限不足，请重新获取/, ["获取", "更新"]],
  ["14-更新被中断", { ...own, state: "failed", step: "Aelios", error: "上次更新未完成，请重试", aelios: their }, /\n上次更新未完成，请重试/, ["更新"]],
  ["12-不是主钥匙", { ...own, aelios: null }, /^当前版本 v1\.0\.58，可更新到 v1\.0\.59/, ["更新到 v1.0.59"]]
]) await test(name, async () => {
  await open(next);
  assert.match(await words(), said);
  assert.deepEqual(await buttons(), pressed);
  await look(name);
});

chrome.close();
server.close();
server.closeAllConnections();
