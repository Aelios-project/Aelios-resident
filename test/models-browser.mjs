// The model picker (public/app/models-profile.js, public/views/sheets.js) as a phone shows it, with Aelios' main key and
// with another. Usage: CHROME=/path/to/chrome [SHOTS=<folder for pictures>] node test/models-browser.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { openChrome, until } from "./support/chrome.mjs";
import { sendPublic } from "./support/public-files.mjs";

const chrome = await openChrome();
if (!chrome) {
  console.log("SKIP no Chrome here: set CHROME to open the page in a browser");
  process.exit(0);
}
const LATE = "模型可用，但未能启用长期记忆，请重试";
let model;
let manage;
let listed;
let answer;
let posts;
let searches;
let search;
const catalog = ["moonshot/kimi-k3.2", "moonshot/kimi-k3.2-flash", "openrouter/moonshotai/kimi-k3.2-thinking-a-rather-long-name:floor", "openrouter/moonshotai/kimi-k3.2-thinking-a-rather-long-name:nitro"];
const server = createServer(async (request, response) => {
  const { pathname: path, searchParams } = new URL(request.url, "http://x");
  if (!path.includes("/web/")) return sendPublic(path, response);
  const reply = (body, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  let text = "";
  for await (const chunk of request) text += chunk;
  // A slow line: 200 ms there and back.
  await new Promise((resolve) => setTimeout(resolve, 200));
  switch (path) {
    case "/web/check": return reply({ ok: true, aelios: true, name: "小满", avatar: null });
    case "/web/messages": return reply({ rev: "1", data: [{ id: "a", role: "assistant", text: "你好呀", at: 1 }] });
    case "/web/residents": return reply({ residents: [{ id: "default", name: "小满", avatar: null, saidAt: 1 }], max: 8 });
    case "/web/persona": return reply({ text: "x", at: 1, fallback: "", versions: [] });
    case "/web/memory": return reply({ ready: true, items: [{ id: "m", text: "喜欢雨天", date: "2026-12-01" }], next: null });
    case "/web/config": return reply({ fields: [], sources: {} });
    case "/web/models": return reply({ aelios: true, curated: true, manage, models: listed });
    case "/web/models/search": {
      const q = searchParams.get("q");
      searches.push(q);
      // The first words typed are the slowest to be answered.
      await new Promise((resolve) => setTimeout(resolve, q.length < 4 ? 900 : 0));
      return search === "fail" ? reply({ error: "更多模型加载失败，可直接输入完整 ID" }, 502) : reply({ models: catalog.filter((id) => id.includes(q)).map((id) => ({ id, owner: id.split("/")[0] })) });
    }
    case "/web/model":
    case "/web/model/memory": {
      if (request.method === "GET") return reply(model);
      posts.push(path);
      const said = await new Promise((resolve) => { answer = resolve; });
      if (said) return reply({ error: said }, 400);
      model = { ...model, memoryOff: false, manage: false, ...(path === "/web/model" ? { model: JSON.parse(text).text } : {}) };
      return reply(model);
    }
    default: return reply({});
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const app = "Alpine.$data(document.querySelector('.shell'))";
const sheet = `document.querySelector('[role=dialog][aria-label="模型"]')`;
let page;
async function open(main, off = false) {
  [manage, posts, searches, search] = [main, [], [], ""];
  listed = [{ id: "anthropic/claude-opus-5-5", owner: "anthropic", main: true }, { id: "openai/gpt-5", owner: "openai", main: false }, { id: "custom-relay/kimi-k3.2-turbo", owner: "custom-relay", main: false }];
  model = { model: "anthropic/claude-opus-5-5", removed: "", at: 1, fallback: "@cf/zai-org/glm-4.7-flash", recent: [], lastUsage: null, memoryOff: off, manage: off && main };
  await page?.close();
  page = await chrome.page(`http://127.0.0.1:${server.address().port}/`, { width: 390, height: 844, script: "localStorage.setItem('resident.key', 'k')" });
  await until("the chat", () => page.eval(`!!window.Alpine && ${app}.authed && ${app}.model.model !== ''`));
}
async function picker() {
  await page.eval(`${app}.openPicker()`);
  await until("the list", () => page.eval(`${app}.aeliosModels.loaded`));
}
const type = (text) => page.eval(`(() => { const el = ${sheet}.querySelector('input'); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const words = () => page.eval(`${sheet}.innerText`);
const press = (text) => page.eval(`[...document.querySelectorAll('button')].find((el) => el.offsetParent && el.innerText.includes(${JSON.stringify(text)})).click()`);
async function look(name) {
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(await page.eval("document.documentElement.scrollWidth <= innerWidth"), true, `${name}: nothing sticks out`);
  if (process.env.SHOTS) await page.shot(`${process.env.SHOTS}/${name}.png`);
}
async function test(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); } catch (error) { console.log(`FAIL ${name}: ${error.stack}`); process.exitCode = 1; }
}

await test("the main key: nothing is marked, the rest of the catalog is found while typing on a slow line, and one tap picks it", async () => {
  await open(true);
  await picker();
  assert.ok(!(await words()).includes("无记忆"));
  await look("01-主钥匙-没有无记忆标记");
  for (const text of ["k", "ki", "kim"]) await type(text);
  await new Promise((resolve) => setTimeout(resolve, 400));
  await look("02-正在搜索更多模型");
  await type("kimi");
  await until("more models", async () => (await words()).includes("更多模型"));
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.deepEqual([searches, await page.eval(`${app}.picker.more.q`)], [["kim", "kimi"], "kimi"]);
  assert.equal(await page.eval(`[...${sheet}.querySelectorAll('.option b')].every((el) => el.scrollWidth <= el.clientWidth && getComputedStyle(el).textOverflow !== 'ellipsis')`), true, "names are whole: only their ends tell some apart");
  await look("03-搜索结果和更多模型");
  await press("kimi-k3.2-flash");
  await until("the trial", async () => posts.length === 1);
  await press("kimi-k3.2-flash");
  await look("04-测试中");
  answer("");
  await until("the switch", () => page.eval(`!${app}.picker.open && ${app}.model.model === 'moonshot/kimi-k3.2-flash'`));
  assert.equal(posts.length, 1);
  await look("05-已切换");
});

await test("nothing found: a whole id is used as it is; a catalog that does not come is said", async () => {
  await open(true);
  await picker();
  await type("nothing-like-it");
  await until("the end of the search", async () => (await words()).includes("未找到"));
  await look("06-未找到");
  await type("vendor/my-own-model");
  await until("the id", async () => (await words()).includes("使用此 ID"));
  await look("07-使用此ID");
  search = "fail";
  await type("kimi");
  await until("the failure", async () => (await words()).includes("更多模型加载失败"));
  await look("08-更多模型加载失败");
  search = "";
  await page.size(390, 508);
  await type("kimi-k3");
  await until("more models", async () => (await words()).includes("更多模型"));
  await look("09-键盘弹出时");
  await press("kimi-k3.2-flash");
  await until("the trial", async () => posts.length === 1);
  answer(LATE);
  await until("why not", async () => (await words()).includes(LATE));
  await look("10-未能启用长期记忆");
  assert.equal(await page.eval(`${app}.model.model`), "anthropic/claude-opus-5-5");
});

await test("the model in use has no memory: the line on the chat page turns it on", async () => {
  await open(true, true);
  await until("the line", () => page.eval("document.querySelector('.nudge.warn').innerText === '当前模型未启用长期记忆，点击启用'"));
  await look("11-聊天页-点击启用");
  await press("点击启用");
  await until("the trial", async () => posts.length === 1);
  await look("12-聊天页-正在启用");
  answer("");
  await until("the end", () => page.eval("!document.querySelector('.nudge.warn').offsetParent"));
  assert.deepEqual([posts, await page.eval(`${app}.picker.open`)], [["/web/model/memory"], false]);
  await look("13-已启用长期记忆");
  await open(true, true);
  await page.eval(`${app}.openMemory()`);
  assert.ok(await page.eval("[...document.querySelectorAll('button.status-line')].some((el) => el.offsetParent && el.innerText.includes('点击启用'))"));
  await look("14-长期记忆页-点击启用");
});

await test("another key: marked, refused and said as before, and nothing more is searched", async () => {
  await open(false, true);
  await until("the line", () => page.eval("document.querySelector('.nudge.warn').innerText === '当前模型未启用长期记忆，点击更换'"));
  await press("点击更换");
  await until("the list", () => page.eval(`${app}.picker.open && ${app}.aeliosModels.loaded`));
  assert.ok((await words()).includes("无记忆"));
  await type("kimi");
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.deepEqual([searches, (await words()).includes("更多模型")], [[], false]);
  await look("15-不是主钥匙-无记忆标记");
});

chrome.close();
server.close();
server.closeAllConnections();
