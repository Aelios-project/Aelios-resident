// 长期记忆 in a browser at a phone's width, over the real routes and a fake Aelios: what is seen first, the keyboard over a
// long page, lists and residents changed faster than a slow line answers. Usage: CHROME=/path/to/chrome node test/memory-browser.mjs
import assert from "node:assert/strict";
import { openChrome, until } from "./support/chrome.mjs";
import { fakeMemory } from "./support/fake-memory.mjs";
import { memoryDoor, servePage, throughFetch } from "./support/memory-door.mjs";

const chrome = await openChrome();
if (!chrome) {
  console.log("SKIP no Chrome here: set CHROME to open 长期记忆 in a browser");
  process.exit(0);
}
const fake = fakeMemory({ keys: { main: "", im: "default" } });
throughFetch(fake);
for (let n = 1; n <= 34; n += 1) fake.add("memory", "home", { content: `小满的第 ${n} 件事` });
fake.add("precious", "home", { content: "小满的珍贵原话" });
const long = fake.add("notebook", "home", { name: "小满的进度", content: Array.from({ length: 60 }, (_, n) => `第 ${n + 1} 行`).join("\n") });
for (const kind of ["memory", "precious", "notebook"]) fake.add(kind, "two", { name: "阿九的页", content: `阿九的 ${kind}` });
const doors = { default: memoryDoor({ key: "main", namespace: "home" }), two: memoryDoor({ key: "main", namespace: "two" }) };
const site = await servePage(doors);

async function test(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); } catch (error) { console.log(`FAIL ${name}: ${error.stack}`); process.exitCode = 1; }
}
const page = await chrome.page(site.url, {
  width: 390, height: 844,
  script: `localStorage.setItem('resident.key', 'k');
    window.wrongs = [];
    addEventListener('error', (event) => wrongs.push(event.message));
    const warn = console.warn; console.warn = (...said) => { wrongs.push(said.join(' ')); warn(...said); };
    window.answers = []; window.confirm = (words) => { answers.push(words); return window.yes !== false; };
    const view = Object.assign(new EventTarget(), { over: 0, offsetTop: 0, scale: 1 });
    Object.defineProperty(view, 'height', { get: () => innerHeight - view.over });
    Object.defineProperty(window, 'visualViewport', { value: view });
    window.keyboard = (over) => { view.over = over; view.dispatchEvent(new Event('resize')); };`
});
const app = "Alpine.$data(document.querySelector('.shell'))";
const shown = `[...document.querySelectorAll('.shell > .page')].find((one) => one.offsetParent)`;
const text = () => page.eval(`${shown}.innerText`);
const press = (label) => page.eval(`[...document.querySelectorAll('.shell button')].find((one) => one.offsetParent && (one.innerText.trim() === ${JSON.stringify(label)} || one.ariaLabel === ${JSON.stringify(label)})).click()`);
/** SHOTS: a folder to keep pictures of what is new to look at in. */
const shot = async (name) => {
  if (!process.env.SHOTS) return;
  await until("the notice to go", () => page.eval(`!${app}.toast`));
  await new Promise((resolve) => setTimeout(resolve, 400));
  await page.shot(`${process.env.SHOTS}/${name}.png`);
};
await until("the chat", () => page.eval(`${app}.loaded`));
await page.eval(`${app}.openProfile()`);

await test("what is remembered comes first, the connection last; its settings only when asked for", async () => {
  await press("长期记忆");
  await until("the memories", async () => (await text()).includes("小满的第 34 件事"));
  assert.deepEqual(await page.eval(`[...${shown}.querySelectorAll('input, textarea')].filter((one) => one.offsetParent).map((one) => one.placeholder)`), ["搜索记忆"]);
  assert.match(await text(), /加载更多\s*连接\s*已连接\s*$/);
  assert.equal(await page.eval(`${shown}.scrollWidth <= ${shown}.clientWidth`), true, "nothing is wider than the screen");
  await press("加载更多");
  await until("the rest", async () => (await text()).includes("小满的第 1 件事"));
  assert.equal(await page.eval(`${shown}.querySelectorAll('.remembered').length`), 34);
});

await test("the last line of a long page and the tick are over the keyboard", async () => {
  await press("小本本");
  await until("the page", () => press("小满的进度\n2026-12-28").then(() => true));
  const box = "document.querySelector('.memory-edit')";
  await until("its words", () => page.eval(`${box}.value.endsWith('第 60 行')`));
  await page.eval(`${box}.focus(), ${box}.setSelectionRange(${box}.value.length, ${box}.value.length), ${box}.scrollTop = 1e6`);
  for (const over of [336, 280, 390]) {
    await page.eval(`keyboard(${over})`);
    await until(`the last line over ${over}px of keyboard`, () => page.eval(`${box}.getBoundingClientRect().bottom <= 844 - ${over} && ${box}.scrollTop + ${box}.clientHeight >= ${box}.scrollHeight - 1`));
  }
  await page.eval(`${box}.value += '，写完', ${box}.dispatchEvent(new Event('input'))`);
  const tick = await until("the tick", () => page.eval(`(() => { const at = [...document.querySelectorAll('[aria-label="保存"]')].find((one) => one.offsetParent)?.getBoundingClientRect(); return at && { top: at.top, bottom: at.bottom, right: at.right }; })()`));
  assert.ok(tick.top >= 0 && tick.bottom < 844 - 390 && tick.right <= 390, JSON.stringify(tick));

  // The resident writes the page meanwhile: nothing is written over, and the words stay.
  Object.assign(long, { content: "它写的", updated_at: fake.now() });
  await page.eval(`window.yes = false`);
  await press("保存");
  await until("the question", () => page.eval("answers.at(-1) === '此页在编辑期间已更新，是否覆盖？'"));
  await until("the end of it", () => page.eval(`!${app}.memory.entry.busy`));
  assert.equal(long.content, "它写的");
  assert.equal(await page.eval(`${box}.value.endsWith('，写完')`), true);
  await press("返回");
  assert.deepEqual(await page.eval("[answers.pop(), Boolean(document.querySelector('.memory-edit'))]"), ["有未保存的更改，是否放弃？", true]);
  await page.eval(`window.yes = true`);
  await press("保存");
  await until("written over", async () => long.content.endsWith("，写完"));
  await page.eval(`document.activeElement.blur(), keyboard(0)`);
  await until("the list again", async () => (await text()).includes("小满的进度"));
});

await test("仅校对: offered for a memory with sources alone, not ticked, and over the keyboard with the words and the tick", async () => {
  const sourced = fake.add("memory", "home", { content: `${Array.from({ length: 40 }, (_, n) => `第 ${n + 1} 句`).join("\n")}\n喜欢蓝色。。`, source_message_ids: ["msg_a"] });
  const box = "document.querySelector('.memory-edit')";
  const tickBox = "document.querySelector('.memory-foot input')";
  const type = (words) => page.eval(`${box}.value = ${JSON.stringify(words)}, ${box}.dispatchEvent(new Event('input'))`);
  const open = (id) => page.eval(`${app}.openEntry('memory', ${app}.memory.lists.memory.items.find((one) => one.id === ${JSON.stringify(id)}))`).then(() => until("its words", () => page.eval(`Boolean(${box})`)));
  const list = () => page.eval(`${app}.showMemoryTab('memory'), ${app}.loadMemory('memory')`);
  await list();
  await open("memory_34");
  assert.equal(await page.eval(`Boolean(${tickBox})`), false, "none without sources");
  await shot("无来源-不显示");
  await page.eval(`${app}.dropEntry()`);

  await open(sourced.id);
  assert.equal(await page.eval(`${tickBox}.checked`), false);
  await shot("有来源-未勾选");
  const words = sourced.content.replace("。。", "。");
  await page.eval(`${box}.focus(), ${box}.setSelectionRange(${box}.value.length, ${box}.value.length)`);
  for (const over of [280, 336, 390]) {
    await page.eval(`keyboard(${over})`);
    await until(`all of it over ${over}px of keyboard`, () => page.eval(`(() => {
      const foot = document.querySelector('.memory-foot').getBoundingClientRect(), words = ${box}.getBoundingClientRect();
      return foot.bottom <= 844 - ${over} && words.bottom <= foot.top && words.height >= 96 && ${box}.scrollTop + ${box}.clientHeight >= ${box}.scrollHeight - 1;
    })()`));
  }
  await type(words);
  // On the last of its words, and above and below them, not on the box.
  const label = await page.eval(`(() => { const at = document.querySelector('.memory-foot .check').getBoundingClientRect(); return { right: at.right, top: at.top, bottom: at.bottom }; })()`);
  assert.ok(label.bottom - label.top >= 44, JSON.stringify(label));
  for (const [y, on] of [[label.top + 2, true], [label.bottom - 2, false], [(label.top + label.bottom) / 2, true]]) {
    await page.click(label.right - 4, y);
    assert.equal(await page.eval(`${tickBox}.checked`), on);
  }
  const tick = await until("the tick", () => page.eval(`(() => { const at = [...document.querySelectorAll('[aria-label="保存"]')].find((one) => one.offsetParent)?.getBoundingClientRect(); return at && { top: at.top, bottom: at.bottom }; })()`));
  assert.ok(tick.top >= 0 && tick.bottom < 844 - 390, JSON.stringify(tick));
  await page.eval("keyboard(336)");
  await shot("已勾选-弹键盘");
  await until("the tick to press", () => press("保存").then(() => true));
  await until("saved", async () => sourced.content === words);
  assert.deepEqual(sourced.source_message_ids, ["msg_a"]);
  await page.eval("keyboard(0)");
  await until("the list", () => page.eval(`!${app}.memory.entry`));

  // Not ticked again by itself; changed elsewhere meanwhile, the words typed stay and the list gets the new ones.
  await open(sourced.id);
  assert.equal(await page.eval(`${tickBox}.checked`), false);
  Object.assign(sourced, { content: "别处改的", updated_at: fake.now() });
  await type("我改的");
  await until("the tick to press", () => press("保存").then(() => true));
  await until("said so", async () => (await text()).includes("此记忆已在别处更新，请复制修改内容后重新打开"));
  assert.deepEqual([sourced.content, await page.eval(`${box}.value`)], ["别处改的", "我改的"]);
  await shot("编辑期间已更新");
  await press("返回");
  await until("the new words", async () => (await text()).includes("别处改的"));
  await open(sourced.id);
  await type("我改的");
  await until("the tick to press", () => press("保存").then(() => true));
  await until("saved over it", async () => sourced.content === "我改的");
  assert.deepEqual(sourced.source_message_ids, [], "not ticked: as it always was");
  await until("the list", () => page.eval(`!${app}.memory.entry`));

  // An Aelios from before it.
  sourced.source_message_ids = ["msg_a"];
  fake.knowsProofread = false;
  await list();
  await open(sourced.id);
  assert.equal(await page.eval(`Boolean(${tickBox})`), false);
  await page.eval(`${app}.dropEntry()`);
  fake.knowsProofread = true;
});

await test("on a slow line, tabs and residents changed quickly never show another's", async () => {
  // The earlier asked, the later answered.
  let wait = 500;
  site.slow = () => (wait -= 40);
  const seen = `(() => { const page = ${shown}; const all = page ? page.innerText : ''; const id = ${app}.resident; return all.includes(id === 'two' ? '小满的' : '阿九的'); })()`;
  await page.eval(`window.mixed = 0, window.watching = setInterval(() => { if (${seen}) mixed += 1; }, 5)`);
  const at = (id) => page.eval(`${app}.switchResident(${JSON.stringify(id)}).then(() => { ${app}.openProfile(); ${app}.openRow('aelios'); })`);
  for (const id of ["two", "default", "two"]) {
    await at(id);
    await page.eval(`['notebook', 'memory', 'precious', 'memory', 'notebook', 'precious'].forEach((tab) => ${app}.showMemoryTab(tab))`);
  }
  await until("the last one asked for", async () => (await text()).includes("阿九的 precious"));
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.deepEqual([await page.eval(`${app}.memory.tab`), await page.eval("mixed")], ["precious", 0]);
  await press("记忆");
  await until("the memories", async () => /阿九的 memory/.test(await text()));
  await page.eval("clearInterval(watching)");
  site.slow = () => 0;
});

await test("a key bound to default shows nothing of it to a resident of another space", async () => {
  fake.add("memory", "default", { content: "default 的密" });
  doors.two.config = { ...doors.two.config, key: "im" };
  await page.eval(`${app}.resetMemory(), ${app}.openRow('aelios')`);
  await until("the connection alone", async () => /^\s*当前 API Key 无法使用此记忆空间\s*连接\s*$/.test(await text()));
  assert.equal(await page.eval(`${app}.memory.ready`), false);
});

await test("without Aelios its settings are there at once, and connecting shows what is remembered", async () => {
  doors.two.config = null;
  await page.eval(`${app}.switchResident('default').then(() => ${app}.switchResident('two')).then(() => ${app}.openHome('profile')).then(() => ${app}.openRow('aelios'))`);
  await until("its settings", async () => /^\s*Aelios 地址\s*API Key\s*更多\s*$/.test(await text()));
  for (const [label, value] of [["Aelios 地址", "https://aelios.test"], ["API Key", "main"]]) {
    await page.eval(`(() => { const box = [...${shown}.querySelectorAll('input')].find((one) => one.ariaLabel === ${JSON.stringify(label)}); box.value = ${JSON.stringify(value)}; box.dispatchEvent(new Event('input')); })()`);
    await until("its tick", () => press("保存").then(() => true));
    await until(`${label} saved`, () => page.eval(`!${app}.configBusy && !${app}.configDirty('AELIOS_URL') && !${app}.configDirty('AELIOS_API_KEY')`));
  }
  await until("the memories", async () => (await text()).includes("default 的密"));
  assert.match(await text(), /连接\s*已连接\s*$/);
});

await test("several assistants: they take the lists' place, one tap is all, and its own memories follow", async () => {
  const picked = [];
  doors.two.config = null;
  doors.two.waiting = "choose";
  doors.two.link = (pick) => {
    if (!doors.two.config) return { state: "ready" };
    if (pick === undefined) return picked.length ? { state: "ready" } : { state: "choose", choices: [{ slug: "home", name: "小满" }, { slug: "two", name: "阿九" }, { slug: "work", name: "work" }] };
    picked.push(pick);
    doors.two.waiting = null;
    doors.two.config = { ...doors.two.config, identity: pick, namespace: pick };
    return { state: "ready", moved: true };
  };
  await page.eval(`${app}.switchResident('default').then(() => ${app}.switchResident('two')).then(() => ${app}.openHome('profile')).then(() => ${app}.openRow('aelios'))`);
  await until("its settings", async () => /^\s*Aelios 地址\s*API Key\s*更多\s*$/.test(await text()));
  await page.eval(`window.seen = '', window.watching = setInterval(() => { seen += ${shown}?.innerText ?? ''; }, 5)`);
  for (const [label, value] of [["Aelios 地址", "https://aelios.test"], ["API Key", "main"]]) {
    await page.eval(`(() => { const box = [...${shown}.querySelectorAll('input')].find((one) => one.ariaLabel === ${JSON.stringify(label)}); box.value = ${JSON.stringify(value)}; box.dispatchEvent(new Event('input')); })()`);
    await until("its tick", () => press("保存").then(() => true));
    await until(`${label} saved`, () => page.eval(`!${app}.configBusy && !${app}.configDirty('AELIOS_URL') && !${app}.configDirty('AELIOS_API_KEY')`));
  }
  await until("the choice", async () => /^\s*选择助手\s*小满\s*home\s*阿九\s*two\s*work\s*新建\s*连接\s*$/.test(await text()));
  assert.equal(await page.eval(`${shown}.scrollWidth <= ${shown}.clientWidth`), true);
  assert.equal(await page.eval("seen.includes('default 的密')"), false, "another one's are not shown meanwhile");
  assert.equal(await page.eval(`${app}.toast`), "已保存", "not said to be connected yet");
  await shot("选择助手");
  await press("阿九\ntwo");
  await until("its memories", async () => (await text()).includes("阿九的 memory"));
  await until("connected", async () => /连接\s*已连接\s*$/.test(await text()));
  assert.deepEqual(picked, ["two"]);
  await page.eval("clearInterval(watching)");
  await shot("选好之后");
  await press("连接\n已连接");
  await until("more of it", () => press("更多").then(() => true));
  await until("what was found", () => page.eval(`[...${shown}.querySelectorAll('input')].filter((one) => one.offsetParent && one.value === 'two').length === 2`));
  await shot("连接-更多-自动填好");
  doors.two.link = () => ({ state: "pending" });
  await page.eval(`${app}.openMemory()`);
  await until("not finished", async () => /连接\s*未完成\s*$/.test(await text()));
  await shot("未完成");
  await page.eval(`${app}.openAddResident()`);
  await until("the sheet", () => page.eval("document.body.innerText.includes('代号用于网址和记忆空间，创建后不可修改')"));
  await new Promise((resolve) => setTimeout(resolve, 400));
  await shot("新住户");
});

await test("a resident just made while Aelios was away: not finished, why, and it goes on when the page is opened again", async () => {
  Object.assign(doors.two, { config: null, always: true, waiting: "pending", link: () => ({ state: "pending", reason: "无法连接 Aelios，请稍后重试" }) });
  await page.eval(`${app}.residents.add.open = false, ${app}.switchResident('default').then(() => ${app}.switchResident('two')).then(() => ${app}.openHome('profile')).then(() => ${app}.openRow('aelios'))`);
  await until("why", async () => /^\s*无法连接 Aelios，请稍后重试\s*连接\s*未完成\s*$/.test(await text()));
  await shot("新住户-未完成");
  await press("连接\n未完成");
  await until("its settings", async () => /未完成\s*Aelios 地址\s*API Key\s*(更多|身份\s*记忆空间\s*收起)\s*$/.test(await text()));
  await page.eval(`${app}.goBack()`);
  doors.two.link = () => {
    Object.assign(doors.two, { config: { url: "https://aelios.test", identity: "two", key: "main", namespace: "two" }, waiting: null });
    doors.two.link = undefined;
    return { state: "ready", moved: true };
  };
  await page.eval(`${app}.openRow('aelios')`);
  await until("its memories", async () => /阿九的 memory[\s\S]*连接\s*已连接\s*$/.test(await text()));
});

await test("nothing went wrong in the page", async () => assert.deepEqual(await page.eval("wrongs"), []));
site.close();
chrome.close();
