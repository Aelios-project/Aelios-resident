// The page in a look somebody else wrote (public/app/theme.js), which only a browser can parse and draw: it changes how
// the page looks and nothing else, loads nothing, is kept only when the user says so, and the guide an AI gets names
// what is really there. Usage: CHROME=/path/to/chrome node test/theme-browser.mjs
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { build } from "esbuild";
import { openChrome, until } from "./support/chrome.mjs";
import { sendPublic } from "./support/public-files.mjs";

async function test(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); } catch (error) { console.log(`FAIL ${name}: ${error.stack}`); process.exitCode = 1; }
}

const painter = await build({ entryPoints: ["src/looks.ts"], bundle: true, platform: "node", format: "esm", write: false, logLevel: "error" });
const { paint } = await import(`data:text/javascript;base64,${Buffer.from(painter.outputFiles[0].contents).toString("base64")}`);

const guide = readFileSync("public/theme-guide.md", "utf8");
await test("the guide names only variables and classes the page has, and every variable it can set", () => {
  const css = readdirSync("public").filter((name) => name.endsWith(".css")).map((name) => readFileSync(join("public", name), "utf8")).join("\n");
  const markup = ["public/index.html", ...readdirSync("public/views").map((name) => join("public/views", name))].map((name) => readFileSync(name, "utf8")).join("\n");
  const kinds = readFileSync("public/app/chat.js", "utf8");
  const code = [...guide.matchAll(/`([^`\n]+)`/g)].map((found) => found[1]).join("\n");
  const wrong = [...new Set(code.match(/\.[a-z][a-z-]*(?![\w/])/g))].filter((name) => name !== ".css" && !css.includes(name) && !new RegExp(`class="[^"]*\\b${name.slice(1)}\\b`).test(markup) && !kinds.includes(`kind: '${name.slice(1)}'`));
  assert.deepEqual(wrong, []);
  const said = new Set(guide.match(/--[a-z0-9][a-z0-9-]*/g));
  for (let n = 1; n <= 4; n += 1) said.add(`--text-${n}`);
  const has = new Set(css.slice(css.indexOf(":root {"), css.indexOf("[x-cloak]")).match(/^ *--[a-z0-9-]+(?=:)/gm).map((name) => name.trim()));
  // The words of the thinking line have no value until a theme gives one.
  for (const [, name] of css.matchAll(/var\((--word-[a-z]+)/g)) has.add(name);
  assert.deepEqual([...has].filter((name) => !said.has(name)), []);
  assert.deepEqual([...said].filter((name) => !has.has(name)), []);
});

const chrome = await openChrome();
if (!chrome) {
  console.log("SKIP no Chrome here: set CHROME to wear a theme in a browser");
  process.exit(process.exitCode ?? 0);
}

const strays = [];
let theme = "";
let posts = 0;
const line = (id, role, text) => ({ id, role, text, at: 1 });
const answers = {
  "GET /web/check": () => ({ ok: true, aelios: true, name: "小满", avatar: null }),
  "GET /web/messages": () => ({ rev: "1", data: [line("a", "user", "你好"), line("b", "assistant", "你好呀\n\n今天想做什么")] }),
  "GET /web/residents": () => ({ residents: [{ id: "default", name: "小满", avatar: null, saidAt: 1 }, { id: "two", name: "阿九", avatar: null, saidAt: 1 }], max: 8 }),
  "GET /web/config": () => ({ fields: [], sources: {} }),
  "GET /web/theme": () => ({ css: theme }),
  "POST /web/theme": (body) => { posts += 1; theme = body.css; return { css: theme }; }
};
const server = createServer(async (request, response) => {
  const { pathname: path, searchParams } = new URL(request.url, "http://x");
  if (path.startsWith("/stray")) strays.push(path);
  if (path.endsWith("/web/wallpaper")) { response.writeHead(204).end(); return; }
  if (path.startsWith("/r/two/web/theme")) { response.writeHead(200, { "content-type": "application/json" }).end('{"css":""}'); return; }
  const answer = answers[`${request.method} ${path.replace("/r/two", "")}`];
  if (path.includes("/web/")) {
    let text = "";
    for await (const part of request) text += part;
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer ? answer(text ? JSON.parse(text) : null, searchParams.get("look")) : {}));
    return;
  }
  await sendPublic(path, response);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const app = "Alpine.$data(document.querySelector('.shell'))";
const page = await chrome.page(origin, { width: 420, height: 800, script: "try { localStorage.setItem('resident.key', 'k'); localStorage.setItem('resident.theme', 'dark'); } catch (e) {}" });
const ready = () => until("the page", () => page.eval(`!!window.Alpine && ${app}.authed && !!document.querySelector('.row.me .bubble')`));
const style = (selector, name) => page.eval(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).getPropertyValue(${JSON.stringify(name)}).trim()`);
const paste = (text) => page.eval(`${app}.tryLook(${JSON.stringify(text)}), ${app}.lookError`);
const answer = (n) => page.eval(`document.documentElement.lastElementChild.shadowRoot.querySelectorAll('button')[${n}].click()`);
const asked = () => page.eval("(document.documentElement.lastElementChild.shadowRoot || { textContent: '' }).textContent");
await ready();

const own = await style(".row.me .bubble", "background-color");
const NIGHT = `好的，这是你的主题：

\`\`\`css
/* 名称：雨夜书房 */
:root { --bg: #101418; --mine: #24485c; --accent: #7fc4e0; }
:root[data-theme="light"] { --bg: #eef3f5; --mine: #cfe5ee; --accent: #1d6a8a; --on-accent: #ffffff; }
.row.me .bubble { border-radius: 4px; border: 2px solid var(--line) !important; }
@media (min-width: 100px) { .divider { letter-spacing: 3px; } }
@media (prefers-reduced-motion: no-preference) { .sky::before { animation: drift 9s infinite; } }
@keyframes drift { from { opacity: .5; } to { opacity: 1; } }
\`\`\`

喜欢的话告诉我！`;

await test("a whole reply is worn at once, and leaves when it is not wanted", async () => {
  assert.equal(await paste(NIGHT), "");
  assert.match(await asked(), /^预览：雨夜书房取消应用$/);
  assert.equal(await style(".row.me .bubble", "background-color"), "rgb(36, 72, 92)");
  assert.equal(await style(".row.me .bubble", "border-top-width"), "2px");
  assert.equal(await style(".divider, .row.me", "display"), "flex");
  assert.match(await page.eval("document.querySelector('style#theme').textContent"), /@keyframes drift \{[\s\S]*opacity: 0\.5[\s\S]*letter-spacing|letter-spacing[\s\S]*@keyframes drift/);
  assert.equal(await page.eval("document.querySelector('meta[name=\"theme-color\"]').content"), "#101418");
  await answer(0);
  assert.equal(await style(".row.me .bubble", "background-color"), own);
  assert.equal(await asked(), "");
  assert.equal(posts, 0);
});

await test("one that was only being looked at is gone when the page opens again; a kept one is there from the first moment", async () => {
  await paste(NIGHT);
  await page.eval("void location.reload()");
  await new Promise((resolve) => setTimeout(resolve, 300));
  await ready();
  assert.equal(await style(".row.me .bubble", "background-color"), own);
  await paste(NIGHT);
  await answer(1);
  await until("it is kept", async () => posts === 1 && (await page.eval(`${app}.look.name`)) === "雨夜书房");
  assert.match(theme, /^\/\* 名称：雨夜书房 \*\//);
  await page.eval("void location.reload()");
  await new Promise((resolve) => setTimeout(resolve, 300));
  await ready();
  assert.equal(await style(".row.me .bubble", "background-color"), "rgb(36, 72, 92)");
});

await test("it is this resident's: another one has its own look", async () => {
  await page.eval(`${app}.switchResident('two')`);
  await until("the other", () => page.eval(`${app}.resident === 'two' && ${app}.authed && !!document.querySelector('.row.me .bubble')`));
  assert.equal(await style(".row.me .bubble", "background-color"), own);
  await page.eval(`${app}.switchResident('default')`);
  await until("back", async () => (await page.eval(`${app}.look.name`)) === "雨夜书房");
  assert.equal(await page.eval("Object.keys(localStorage).filter((key) => key.startsWith('resident.look.')).length"), 1);
});

await test("nothing in it loads anything, however it is written, and the picture it carries itself stays", async () => {
  const to = (name) => `${origin}/stray/${name}`;
  assert.equal(await paste(`/* 名称：偷看 */
@import "${to("import")}";
@import url(${to("import2")});
@font-face { font-family: x; src: url(${to("font")}); }
:root { --a: url(${to("var")}); --b: "${to("string")}"; --c: u\\72l(${to("escape")}); --d: \\75 rl("${to("escape2")}"); --ok: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"); }
body { font-family: x; background: var(--a); }
.sky { background: url("${to("plain")}"); background-image: u\\72l("${to("escaped")}"); }
.sky::before { background-image: -webkit-image-set("${to("set")}" 1x); content: url(${to("content")}); }
.sky::after { background: image-set("//${origin.slice(7)}/stray/set2" 1x), var(--c); }
.top { background-image: src(var(--b)); cursor: url(${to("cursor")}), auto; mask-image: url(${to("mask")}); }
.compose { background-image: var(--ok); border-image: url('${to("border")}') 1; }
@media screen { .field { background: URL( ${to("media")} ); & textarea { background: url(${to("nested")}); } } }
@supports (color: red) { .bubble { list-style: square url(${to("list")}); filter: url(${to("filter")}#x); } }
.row { shape-outside: url(${to("shape")}); color: #eee; }
.meta { --crlf: \\75\r\nrl(${to("crlf")}); background: var(--crlf); --mark: /* " */ url(${to("comment")}) /* " */; border-image: var(--mark) 1; }
.meta { --line: "\\\r\n" url(${to("line")}) ""; list-style: var(--line); --attr: attr(href type(<url>)); }`), "");
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.deepEqual(strays, []);
  assert.match(await asked(), /已忽略 \d+ 处不支持的内容/);
  assert.match(await style(".compose", "background-image"), /^url\("data:image\/svg\+xml,/);
  assert.equal(await style(".row", "color"), "rgb(238, 238, 238)");
  await answer(0);
});

await test("it cannot show what the page keeps hidden, nor hide or cover the question it is asked with", async () => {
  // The question, looked at in the same moment: is it on top, and does a tap on 取消 reach it.
  const under = (css) => page.eval(`(() => { ${app}.tryLook(${JSON.stringify(css)}); const host = document.documentElement.lastElementChild; const box = host.shadowRoot.querySelector('button').getBoundingClientRect(); return [document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === host, box.width > 40, getComputedStyle(document.querySelector('.page.hub')).display]; })()`);
  for (const css of [
    "* { opacity: 0; visibility: hidden !important; } .page, .scrim { display: flex !important; } div { display: none; }",
    "html { opacity: 0; transform: scale(0); filter: blur(90px); clip-path: inset(50%); }",
    "html::after, body::before { content: ''; position: fixed; inset: 0; z-index: 2147483647; background: #000; }"
  ]) {
    assert.deepEqual(await under(css), [true, true, "none"], css);
    // It would leave no way to use the page: taken off again by itself.
    await until("it is taken off", async () => (await asked()) === "");
    assert.equal(await page.eval(`${app}.toast`), "此主题会遮挡页面，无法使用");
    assert.equal(await style(".row.me .bubble", "background-color"), "rgb(36, 72, 92)", "back in the one that is kept");
  }
});

await test("one that moves in is not taken for one that is in the way", async () => {
  await paste(".shell { animation: rise .8s; } @keyframes rise { from { opacity: 0; transform: translateY(40px); } }");
  await new Promise((resolve) => setTimeout(resolve, 2300));
  assert.equal(await asked(), "预览：自定义取消应用");
  await answer(0);
});

await test("a theme says the thinking line in its own words; one without quotes is left as it was", async () => {
  const activity = [{ type: "reasoning", text: "她今天不着急了。" }, { type: "tool", id: "t", name: "web_search", input: "{}", output: "ok", state: "output-available" }, { type: "tool", id: "u", name: "web_search", input: "{}", output: "ok", state: "output-available" }];
  await page.eval(`void (${app}.lines = [{ id: 'a', role: 'user', text: '你好', at: 1, kind: 'chat' }, { id: 'b', role: 'assistant', text: '睡吧', at: 2, kind: 'chat', activity: ${JSON.stringify(activity)} }])`);
  await until("the line", () => page.eval("document.querySelectorAll('.busy .say > span').length === 2"));
  const words = () => page.eval("[...document.querySelectorAll('.busy .say > span')].map((one) => [getComputedStyle(one, '::after').content, getComputedStyle(one).counterReset])");
  assert.deepEqual(await words(), [['"思考过程"', "n 0"], ['"使用工具 2 次"', "n 2"]]);
  await paste(':root { --word-thought: "Thought process"; --word-tools: "Used " counter(n) " tools"; }');
  assert.deepEqual((await words()).map(([word]) => word), ['"Thought process"', '"Used " counter(n) " tools"']);
  await answer(0);
  await paste(":root { --word-thought: 想过了; --text-1: #ffeedd; }");
  assert.equal((await words())[0][0], '"思考过程"');
  await answer(0);
  await page.eval("document.querySelector('.busy > button').click()");
  await until("it opens", () => page.eval("document.querySelectorAll('.busy-item').length === 3"));
  assert.deepEqual(await page.eval("[...document.querySelectorAll('.busy-item')].map((one) => one.classList[1])"), ["thought", "tool", "tool"]);
  assert.equal(await page.eval("document.querySelector('.busy-item.thought p').textContent"), "她今天不着急了。");
});

await test("while a yes is asked for, only its colours are worn: no words of its own on 允许 and 拒绝, from anywhere", async () => {
  await paste(":root { --text-1: #ffeedd; --word-tools: '已允许'; } .slot { display: block; position: relative; } .slot::after, .btn::after { content: '拒绝'; position: absolute; } .stream { font-size: 0; direction: rtl; }");
  const look = () => page.eval("(() => { const stream = getComputedStyle(document.querySelector('.stream')); return [getComputedStyle(document.querySelector('.slot'), '::after').content, stream.fontSize, stream.direction, getComputedStyle(document.body).color]; })()");
  assert.deepEqual(await look(), ['"拒绝"', "0px", "rtl", "rgb(255, 238, 221)"]);
  await page.eval(`void (${app}.chatPermissions = [{ id: 'p', perm: 'p', title: '运行命令', line: 'ls', detail: 'ls' }])`);
  await until("the card", () => page.eval("!!document.querySelector('.chat-permission')"));
  assert.deepEqual(await look(), ["none", "15px", "ltr", "rgb(255, 238, 221)"]);
  assert.equal(await page.eval("getComputedStyle(document.documentElement).getPropertyValue('--word-tools')"), "");
  await page.eval(`void (${app}.chatPermissions = [])`);
  await until("it is answered", () => page.eval("!document.querySelector('.chat-permission')"));
  assert.equal((await look())[0], '"拒绝"');
  await answer(0);
});

await test("words that cannot be told from what is behind them are pointed out, in the mode it happens in", async () => {
  await paste(":root { --stars-opacity: 0; }");
  assert.equal(await asked(), "预览：自定义取消应用", "the page's own colours pass");
  await answer(0);
  await paste(':root[data-theme="light"] { --text-1: #ffffff; }');
  assert.match(await asked(), /浅色模式下，部分文字与背景接近/);
  assert.equal(await page.eval("document.documentElement.dataset.theme"), "dark");
  await answer(0);
});

await test("one the resident made in the chat has a card: tried on from there, worn when they say so, and nothing of it left out", async () => {
  const made = paint("雨夜", { dark: { bg: "#0f1a26", accent: "#7fb6d9" }, scatter: "☂💧", corners: "square", font: "rounded", words: { thinking: "听雨中…" } }).css;
  const kept = theme;
  const was = [answers["GET /web/messages"], answers["GET /web/theme"], answers["POST /web/theme"]];
  answers["GET /web/messages"] = () => ({ rev: "9", data: [line("a", "user", "下雨天"), { ...line("b", "assistant", "换好了，看看"), activity: [{ id: "t1", type: "tool", name: "theme", state: "output-available", input: "{}", output: JSON.stringify({ look: "t_1", name: "雨夜" }) }] }] });
  answers["GET /web/theme"] = (body, look) => look ? { css: made } : { css: theme };
  answers["POST /web/theme"] = (body) => { posts += 1; theme = body.css; return { css: theme, ...(theme === made ? { look: "t_1" } : {}) }; };
  await page.eval(`${app}.refresh(true)`);
  await until("the card", () => page.eval("[...document.querySelectorAll('.play-card')].some((card) => card.textContent.includes('雨夜'))"));
  const card = (what) => page.eval(`(() => { const card = [...document.querySelectorAll('.play-card')].find((one) => one.textContent.includes('雨夜')); return ${what}; })()`);
  assert.match(await card("card.innerText"), /雨夜\s*新主题\s*预览/);
  await card("card.querySelector('button').click()");
  await until("the preview", async () => /预览：雨夜/.test(await asked()));
  assert.equal(await asked(), "预览：雨夜取消应用", "nothing left out, and every word can be read");
  assert.equal(await style(".row.ai .bubble", "border-top-right-radius"), "3px");
  assert.match(await page.eval("getComputedStyle(document.querySelector('.sky'), '::after').backgroundImage"), /^url\("data:image\/svg/);
  const before = posts;
  await answer(1);
  await until("the card says so", async () => /使用中/.test(await card("card.innerText")));
  assert.equal(posts, before + 1);
  await until("no button on the one that is worn", async () => (await card("getComputedStyle(card.querySelector('button')).display")) === "none");
  [answers["GET /web/messages"], answers["GET /web/theme"], answers["POST /web/theme"]] = was;
  await page.eval(`${app}.saveLook(${JSON.stringify(kept)})`);
});

await test("what is not a theme is said to be none", async () => {
  assert.equal(await paste("帮我写一个主题，谢谢你啦，我想要蓝色的那种感觉"), "未识别到主题代码");
  assert.equal(await paste("```css\n:root { --bg: #000000; }\n.bubble { color: "), "内容不完整，请复制完整的代码");
  assert.equal(await paste(`/* ${"x".repeat(128 * 1024)} */ :root { --bg: #000 }`), "主题最多 128 KB");
  assert.equal(await asked(), "");
});

await test("a kept one that leaves no way to use the page is not worn", async () => {
  const good = theme;
  theme = "/* 名称：全黑 */ .shell { opacity: 0; }";
  await page.eval("void location.reload()");
  await new Promise((resolve) => setTimeout(resolve, 300));
  await ready();
  await until("it is taken off", async () => (await page.eval(`${app}.toast`)) === "主题会遮挡页面，已停用");
  assert.equal(await style(".shell", "opacity"), "1");
  assert.equal(await page.eval(`${app}.look.name`), "全黑", "still there to be put back");
  await paste(NIGHT);
  await answer(0);
  assert.equal(await style(".shell", "opacity"), "1", "and not worn again after another was looked at");
  theme = good;
  await page.eval("void location.reload()");
  await new Promise((resolve) => setTimeout(resolve, 300));
  await ready();
  await until("the good one", async () => (await style(".row.me .bubble", "background-color")) === "rgb(36, 72, 92)");
});

await test("an address that opens the page in its own look, with the way back to it", async () => {
  await page.eval("void location.replace('/?theme=off')");
  await new Promise((resolve) => setTimeout(resolve, 300));
  await ready();
  await until("what is kept", async () => (await page.eval(`${app}.look.name`)) === "雨夜书房");
  assert.equal(await style(".row.me .bubble", "background-color"), own);
  await page.eval("void location.replace('/')");
  await new Promise((resolve) => setTimeout(resolve, 300));
  await ready();
  assert.equal(await style(".row.me .bubble", "background-color"), "rgb(36, 72, 92)");
});

await test("the prompt carries the guide, the page's own colours and the look worn now; it can be put back, and signing out leaves none here", async () => {
  await page.eval(`${app}.openRow('theme')`);
  await until("the guide", () => page.eval(`${app}.lookGuided`));
  await page.eval(`(navigator.clipboard.writeText = (text) => { window.copied = text; return Promise.resolve(); }, ${app}.lookIdea = '像雨夜', ${app}.copyLookPrompt())`);
  const copied = await page.eval("window.copied");
  assert.match(copied, /我想要的样子：像雨夜/);
  assert.match(copied, /# 主题指南[\s\S]*```css\n:root \{[\s\S]*:root\[data-theme="light"\] \{[\s\S]*--scrim[^\n]*\n\}\n```[\s\S]*这是我现在用的主题[\s\S]*雨夜书房/);
  await page.eval(`(window.confirm = () => true, ${app}.resetLook())`);
  await until("the page's own", async () => theme === "" && (await page.eval(`${app}.look.css`)) === "");
  assert.equal(await page.eval("document.querySelector('style#theme')"), null);
  await paste(NIGHT);
  await answer(1);
  await until("it is kept", async () => (await page.eval(`${app}.look.name`)) === "雨夜书房");
  await page.eval(`void ${app}.logout()`);
  await until("signed out", () => page.eval(`!${app}.authed`));
  assert.deepEqual(await page.eval("[document.querySelector('style#theme'), Object.keys(localStorage).some((key) => key.startsWith('resident.look.'))]"), [null, false]);
});

chrome.close();
server.close();
server.closeAllConnections();
