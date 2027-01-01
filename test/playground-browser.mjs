// What only a browser can show of the playground: the real page in Chrome, with a small stand-in for /web. A work
// cannot reach the page around it, the key or the network; its saves last; its frame lives through every layout; and it
// cannot go on asking the resident by itself. Usage: CHROME=/path/to/chrome node test/playground-browser.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { openChrome, until } from "./support/chrome.mjs";
import { sendPublic } from "./support/public-files.mjs";
import { service } from "./support/works.mjs";
import { worksRoute } from "./support/works-route.mjs";

const chrome = await openChrome();
if (!chrome) {
  console.log("SKIP no Chrome here: set CHROME to run the playground in a browser");
  process.exit(0);
}

const PAGE = `<!doctype html>
<html><head><title>探针</title></head><body style="margin:0">
<button id="go" style="width:100%;height:100vh" onclick="window.clicked = (window.clicked || 0) + 1">go</button>
<script>
localStorage.setItem('n', String(Number(localStorage.getItem('n') || 0) + 1));
window.first = { n: localStorage.n, mode: document.compatMode };
setInterval(() => { if (localStorage.getItem('loop')) location.reload(); }, 50);
</script></body></html>`;
const work = { id: "w_000000000001", name: "探针", about: "", icon: "", window: {}, version: 1, size: 1, maker: "user", hosts: [], play: "on", origins: [], saved: 0, createdAt: 1, updatedAt: 1, openedAt: 0 };
let saves = {};
let rev = 0;
const plays = [];
// The service itself instead of the answers above, for /web/works/….
let real = null;
// As when a phone lets go of a page: no stop of it gets here.
let deaf = false;
const stops = [];
// The number the service gave the page as it opened the work last.
let opened = 0;
// What the service says to the next request to play, instead of a move.
let refusal = null;
// While this is set, whoever is asked to play goes on thinking until it is done.
let held = null;
const strays = [];
// How often the other residents were looked up.
let looked = 0;
// The server cannot be reached for saving, and how often that was tried.
let down = false;
let refused = 0;
const answers = {
  "GET /web/check": () => ({ ok: true, aelios: true, name: "小满", avatar: null }),
  "GET /web/messages": () => ({ rev: "1", data: [] }),
  "GET /web/residents": () => ({ residents: [{ id: "default", name: "小满", avatar: null, saidAt: 1 }, { id: "mochi", name: "麻薯", avatar: null, saidAt: 1 }, { id: "kiki", name: "Kiki", avatar: null, saidAt: 1 }], max: 8 }),
  "GET /web/works/guests": () => (looked += 1, { guests: [{ id: "mochi", name: "麻薯", avatar: "/icon-192.png", model: "secret" }] }),
  "GET /web/config": () => ({ fields: [], sources: {} }),
  "GET /web/works": () => ({ works: [work], plays: { used: plays.length, limit: 100 } }),
  "GET /web/works/open": () => ({ work, source: PAGE, saves, rev, profile: {}, plays: { used: plays.length, limit: 100 } }),
  "POST /web/works/save": (body) => {
    if (body.all) saves = {};
    else if (body.rev !== rev) return { code: "moved", error: "别的设备" };
    Object.assign(saves, body.set);
    for (const key of body.drop ?? []) delete saves[key];
    return { rev: ++rev };
  },
  "POST /web/works/allow": (body) => ({ work: Object.assign(work, body.play === undefined ? {} : { play: body.play ? "on" : "off" }) }),
  "POST /web/works/event": () => ({ ok: true }),
  "GET /web/works/versions": () => ({ versions: [{ n: work.version, maker: "user", at: 1, saved: false }, { n: 1, maker: "user", at: 1, saved: false }] }),
  "POST /web/works/restore": () => ({ work: Object.assign(work, { version: work.version + 1 }) }),
  "GET /web/works/guide": () => ({ guide: "x" }),
  "POST /web/works/add": (body, query) => (query.get("replace") ? { work: Object.assign(work, { version: work.version + 1 }) } : { same: { id: work.id, name: work.name } })
};
const server = createServer(async (request, response) => {
  const { pathname: path, searchParams } = new URL(request.url, "http://x");
  if (path.startsWith("/stray")) strays.push(path);
  const answer = answers[`${request.method} ${path}`];
  if (path.startsWith("/web/")) {
    let text = "";
    for await (const part of request) text += part;
    if (request.headers["x-web-key"] !== "k") strays.push(`no key: ${path}`);
    if (down && path === "/web/works/save") { refused += 1; response.writeHead(503).end(); return; }
    if (real && path.startsWith("/web/works/")) {
      if (path === "/web/works/stop") {
        if (deaf) { response.writeHead(503).end(); return; }
        stops.push(JSON.parse(text));
      }
      const { status, text: said } = await worksRoute(real, request.method, `http://x${request.url}`, text);
      if (path === "/web/works/open") opened = JSON.parse(said).run;
      response.writeHead(status, { "content-type": "application/json" }).end(said);
      return;
    }
    if (path === "/web/works/play") {
      const works = { play: async (id, call, asked) => (plays.push(asked), await held, refusal ?? { answer: { move: "I8", say: "轮到我了" } }) };
      const real = await worksRoute(works, request.method, `http://x${request.url}`, text);
      response.writeHead(real.status, { "content-type": "application/json" }).end(real.text);
      return;
    }
    response.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" }).end(JSON.stringify(answer ? answer(/^text\/html/.test(request.headers["content-type"]) ? text : text ? JSON.parse(text) : null, searchParams) : {}));
    return;
  }
  await sendPublic(path, response);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

async function test(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); } catch (error) { console.log(`FAIL ${name}: ${error.stack}`); process.exitCode = 1; }
}
const app = "Alpine.$data(document.querySelector('.shell'))";
const page = await chrome.page(origin, { script: "try { localStorage.setItem('resident.key', 'k'); } catch (e) {}" });
const inside = (expression) => page.frame(".game-frame iframe", expression);
const open = () => until("the work to run", async () => (await page.eval(`!!${app}.game && !${app}.game.loading`)) && inside("!!window.first"));
await until("the page", () => page.eval(`${app}.authed`));
await page.eval(`void ${app}.openGame('${work.id}')`);
await open();

await test("a work runs with an origin of its own, and cannot reach the page, its key or its cookies", async () => {
  assert.deepEqual(await inside("window.first"), { n: "1", mode: "CSS1Compat" });
  assert.equal(await inside("self.origin"), "null");
  for (const reach of ["parent.document.title", "parent.localStorage.getItem('resident.key')", "parent.Alpine", "top.location.href"]) {
    assert.equal(await inside(`(() => { try { return String(${reach}); } catch (e) { return e.name; } })()`), "SecurityError", reach);
  }
  assert.equal(await inside("document.cookie"), "");
  assert.equal(await inside("String(window.open('/stray/popup'))"), "null");
});

await test("it has no network, by any of the ways a page has, nor from a worker or a frame of its own", async () => {
  const to = (name) => `'${origin}/stray/${name}'`;
  await inside(`(async () => {
    const quiet = (run) => { try { return run(); } catch (e) {} };
    await fetch(${to("fetch")}).catch(() => {});
    quiet(() => navigator.sendBeacon(${to("beacon")}, 'x'));
    quiet(() => { new Image().src = ${to("image")}; });
    quiet(() => new WebSocket(${to("socket")}.replace('http', 'ws')));
    quiet(() => new EventSource(${to("events")}));
    quiet(() => { const x = new XMLHttpRequest(); x.open('GET', ${to("xhr")}); x.send(); });
    const add = (tag, given) => document.body.appendChild(Object.assign(document.createElement(tag), given));
    add('script', { src: ${to("script")} });
    add('link', { rel: 'stylesheet', href: ${to("style")} });
    add('link', { rel: 'prefetch', href: ${to("prefetch")} });
    add('iframe', { src: ${to("frame")} });
    add('iframe', { srcdoc: '<script>fetch("${origin}/stray/child")<\\/script>' });
    new Worker(URL.createObjectURL(new Blob(['fetch("${origin}/stray/worker")'])));
    const form = add('form', { action: ${to("form")}, method: 'post' });
    form.submit();
    form.requestSubmit();
    add('a', { href: ${to("link")} }).click();
    await new Promise((resolve) => setTimeout(resolve, 700));
  })()`);
  assert.deepEqual(strays, []);
  assert.equal(await inside("window.first.n"), "1", "none of it took the page away");
});

await test("what it asks the window for is checked, and a page that is not in the frame is not heard", async () => {
  await page.eval(`window.postMessage({ resident: 1, run: 'r1' }, '*', [new MessageChannel().port2])`);
  assert.equal(await inside("resident.profile().then((p) => p.name)"), "小满");
  assert.equal(await inside("resident.play({ get instruction() { return () => {}; } }).catch((e) => e.code)"), "failed");
  assert.equal(await inside("resident.storage.set('big', 'x'.repeat(600 * 1024)).catch((e) => e.code)"), "full");
});

await test("the resident plays along without anyone being asked first", async () => {
  const ask = "resident.play({ instruction: 'x', reply: { move: 'I8' } }).then((a) => a.move, (e) => e.code)";
  assert.equal(await inside(ask), "I8");
  assert.equal(plays.length, 1);
  assert.equal(await page.eval(`${app}.game.ask`), false);
});

await test("a page can ask another resident by its id, and the bubble is that one's", async () => {
  const guests = await inside("resident.guests()");
  assert.deepEqual(guests.map(({ id, name }) => [id, name, Object.keys(guests[0]).length]), [["mochi", "麻薯", 3]]);
  assert.match(guests[0].avatar, /^data:image\//);
  const used = await page.eval(`${app}.plays.used`);
  const bubble = () => page.eval("document.querySelector('.game-say .avatar').textContent.trim()");
  assert.equal(await inside("resident.play({ who: 'mochi', instruction: 'x', reply: { move: 'I8' } }).then((a) => a.move)"), "I8");
  assert.equal(plays.at(-1).who, "mochi");
  await until("the bubble", () => page.eval(`${app}.game.say`));
  assert.equal(await page.eval("document.querySelector('.game-say .avatar img')?.getAttribute('src')"), guests[0].avatar, "the picture guests() gave");
  assert.equal(await page.eval("document.querySelector('.game-say .avatar img').alt"), "麻薯");
  assert.equal(await page.eval(`${app}.plays.used`), used);
  // One that has no picture, and was not asked for by guests() either: from the list of residents.
  await inside("resident.play({ who: 'kiki', instruction: 'x', reply: { move: 'I8' } })");
  await until("the other bubble", async () => (await bubble()) === "K");
  await inside("resident.play({ instruction: 'x', reply: { move: 'I8' } })");
  await until("its own bubble", async () => (await bubble()) === "小");
  await inside("resident.play({ who: 'mochi', quiet: true, instruction: 'x', reply: { move: 'I8' } })");
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(await page.eval(`${app}.game.say`), "");
  await inside("(async () => { for (let i = 0; i < 30; i++) await resident.guests(); })()");
  assert.equal(looked, 1, "a page that asks again and again wakes nobody");
});

await test("the three sizes in its menu are each on one line and inside it, on a narrow window and in big letters", async () => {
  await page.eval("document.head.insertAdjacentHTML('beforeend', '<style id=\"probe\"></style>')");
  await page.eval(`void (${app}.game.menu = true)`);
  await until("the menu", () => page.eval("document.querySelector('.game-menu').offsetWidth > 0"));
  for (const [width, height] of [[320, 640], [390, 844], [610, 700], [1200, 800]]) {
    for (const look of ["", ".seg button { font-size: 16px }", ".seg button { font-size: 20px }", ".seg button { font-size: 28px }", "button { letter-spacing: .12em }"]) {
      await page.size(width, height);
      await page.eval(`void (document.getElementById('probe').textContent = ${JSON.stringify(look)})`);
      // As far as the line between the two can be dragged.
      await page.eval(`void ${app}.sizeGame(0.01)`);
      const bad = await page.eval(`(() => { const menu = document.querySelector('.game-menu'), seg = menu.querySelector('.seg').getBoundingClientRect(); return [...menu.querySelectorAll('.seg button')].filter((one) => {
        const words = document.createRange(); words.selectNodeContents(one);
        const text = words.getBoundingClientRect(), box = one.getBoundingClientRect();
        return !text.width || new Set([...words.getClientRects()].map((line) => Math.round(line.top))).size !== 1 || text.left < box.left || text.right > box.right || box.right > seg.right + 0.5 || menu.scrollWidth > menu.clientWidth;
      }).map((one) => one.textContent); })()`);
      assert.deepEqual(bad, [], `${width} wide, ${look || "as it comes"}`);
    }
  }
  await page.eval("document.getElementById('probe').remove()");
  await page.eval(`void (${app}.game.menu = false)`);
  await page.size(1200, 800);
});

await test("in the settings a long note of a version is cut off: the row stays in its card, and what is at its end is whole and at the right", async () => {
  const given = answers["GET /web/works/versions"];
  const note = "这一版改了很多地方，".repeat(12);
  answers["GET /web/works/versions"] = () => ({ versions: [{ n: work.version, maker: "user", at: 1, note, saved: false }, { n: work.version + 1, maker: "user", at: 1, saved: false }] });
  const list = await chrome.page(origin, { width: 390, script: "try { localStorage.setItem('resident.key', 'k'); } catch (e) {}" });
  try {
    await until("the page", () => list.eval(`${app}.authed`));
    await list.eval(`void ${app}.openSection('playground')`);
    await until("the list", () => list.eval(`${app}.works.length > 0`));
    await list.eval(`void ${app}.moreOf(${app}.works[0])`);
    await until("the versions", () => list.eval("document.querySelectorAll('.park-more .version').length === 2"));
    // What is asked before a work is removed is in the same card.
    await list.eval(`void (${app}.park.notes = [{ id: 1, content: '${"一条很长的记录".repeat(12)}' }])`);
    await until("the question", () => list.eval("!!document.querySelector('.park-more .game-note .check')"));
    for (const width of [320, 390, 1200]) {
      await list.size(width, 800);
      const seen = await list.eval(`(() => {
        const more = document.querySelector('.park-more');
        const right = more.getBoundingClientRect().right - parseFloat(getComputedStyle(more).paddingRight);
        // Where the words end, not the button around them.
        const end = (el) => { const range = document.createRange(); range.selectNodeContents(el); return range.getBoundingClientRect().right; };
        const [now, old] = more.querySelectorAll('.version');
        const text = now.querySelector('span.text');
        const ends = [now.querySelector('.hint'), old.querySelector('.btn')];
        return {
          over: [...more.children].filter((el) => el.tagName !== 'TEMPLATE' && el.getBoundingClientRect().right > right + 0.5).map((el) => el.className),
          scrolls: more.scrollWidth > more.clientWidth,
          cut: text.scrollWidth > text.clientWidth,
          ends: ends.map((el) => Math.abs(end(el) - right) < 1.5 && el.scrollWidth <= el.clientWidth && el.getClientRects().length === 1)
        };
      })()`);
      assert.deepEqual(seen, { over: [], scrolls: false, cut: true, ends: [true, true] }, `${width} wide`);
    }
  } finally {
    answers["GET /web/works/versions"] = given;
    await list.close();
    await page.size(1200, 800);
  }
});

await test("its saves are kept, and a page that loads itself again goes on from them", async () => {
  await inside("resident.storage.set('board', { moves: ['H8'] })");
  assert.deepEqual(saves, { "local:n": "1", board: '{"moves":["H8"]}' });
  await inside("void setTimeout(() => location.reload())");
  await until("the second run", async () => (await inside("window.first.n")) === "2");
  assert.deepEqual(await inside("resident.storage.get('board')"), { moves: ["H8"] });
  await until("its save", async () => saves["local:n"] === "2");
});

await test("saves that did not get through are sent again, also after the window is closed, and into the next run", async () => {
  down = true;
  await inside("void resident.storage.set('late', 1).catch(() => {})");
  await until("a failed save", async () => refused > 0);
  await page.eval(`void ${app}.runGame('${work.id}')`);
  down = false;
  await until("it to be saved", async () => saves.late === "1", 12000);
  await open();
  down = true;
  refused = 0;
  await inside("void resident.storage.set('last', 2).catch(() => {})");
  await until("a failed save", async () => refused > 0);
  await page.eval(`void ${app}.closeGame()`);
  down = false;
  await until("it to be saved after all", async () => saves.last === "2", 12000);
  await page.eval(`void ${app}.openGame('${work.id}')`);
  await open();
});

await test("when another device played on meanwhile, the user says which side goes on, and the other is not lost before", async () => {
  down = true;
  refused = 0;
  await inside("void resident.storage.set('here', 1).catch(() => {})");
  await until("a failed save", async () => refused > 0);
  saves.there = "1";
  rev += 1;
  await page.eval(`void ${app}.closeGame()`);
  await page.eval(`void ${app}.openGame('${work.id}')`);
  down = false;
  await until("the question", () => page.eval(`${app}.game?.moved`));
  assert.equal(saves.here, undefined);
  await page.eval(`void ${app}.settleMoved(true)`);
  await until("this side", async () => saves.here === "1" && saves.there === undefined);
  await open();
  assert.equal(await inside("resident.storage.get('here')"), 1);
  // And the other way round.
  saves.there = "2";
  rev += 1;
  await inside("void resident.storage.set('here', 3).catch(() => {})");
  await until("the question again", () => page.eval(`${app}.game.moved`));
  await page.eval(`void ${app}.settleMoved(false)`);
  await until("that side", async () => (await inside("resident.storage.get('there')")) === 2);
  assert.equal(saves.here, "1");
});

await test("a page that keeps starting itself again is stopped, and its counts are not forgotten", async () => {
  await inside("void localStorage.setItem('loop', '1')");
  await until("it to be stopped", () => page.eval(`${app}.game.error`), 20000);
  await page.eval("new Promise((resolve) => setTimeout(resolve, 500))");
  assert.equal(await page.eval("document.querySelectorAll('.game-frame iframe').length"), 0);
  delete saves["local:loop"];
  rev += 1;
  await page.eval(`void ${app}.runGame('${work.id}')`);
  await open();
});

await test("the window starts over from a button that is gone by then", async () => {
  const press = async (selector, words = "") => {
    const at = `[...document.querySelectorAll(${JSON.stringify(selector)})].find((one) => one.offsetWidth && one.textContent.includes('${words}'))`;
    await until(`${selector} ${words}`, () => page.eval(`!!${at}`));
    await page.eval(`${at}.click()`);
  };
  const restarted = async (how) => {
    await until(`a new run after ${how}`, async () => (await page.eval(`${app}.game && !${app}.game.loading && !${app}.game.error`)) && (await inside("!!window.first && !window.old")));
    await page.size(1200, 800);
    await page.size(390, 844);
    await until(`the window to follow the screen after ${how}`, () => page.eval("Math.abs(document.querySelector('.game-frame iframe').getBoundingClientRect().width - document.querySelector('.game-stage').clientWidth) < 4 && !document.querySelector('.shell').classList.contains('game-side')"));
  };
  // Its next version, brought from another AI.
  await inside("void (window.old = 1)");
  await page.eval(`${app}.openSection('playground')`);
  await press(".icon-btn[aria-label='添加']");
  await until("a place to put it", () => page.eval("[...document.querySelectorAll('.park-new textarea')].at(-1)?.offsetWidth > 0"));
  await page.eval(`(() => { const box = [...document.querySelectorAll('.park-new textarea')].at(-1); box.value = ${JSON.stringify(PAGE)}; box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await press("[aria-label='玩法已存在'] .btn.primary", "更新");
  await page.eval(`void (${app}.view = 'chat')`);
  await restarted("bringing a new version");
  // An earlier version.
  await inside("void (window.old = 1)");
  await page.eval(`void ${app}.openSection('playground')`);
  await press(".park-item .icon-btn");
  await press(".park-more .version button", "恢复");
  await page.eval(`void (${app}.view = 'chat')`);
  await restarted("going back to a version");
  // A site let through.
  await inside("void (window.old = 1)");
  await page.eval(`void (${app}.game.blocked = ['cdn.example.com'])`);
  await press(".game-notes button", "允许");
  await restarted("letting a site through");
});

await test("the frame is the same one through every layout, and rests while it is put away", async () => {
  await inside("void (window.same = 'yes')");
  for (const [width, height] of [[390, 844], [844, 390], [717, 822], [1200, 800]]) {
    await page.size(width, height);
    for (const mode of ["fill", "mini", "split"]) await page.eval(`void ${app}.gameMode('${mode}')`);
    await until("the frame to fit", async () => page.eval(`(() => { const f = document.querySelector('.game-frame iframe').getBoundingClientRect(), s = document.querySelector('.game-stage').getBoundingClientRect();
      const c = document.querySelector('.compose').getBoundingClientRect(); return Math.abs(f.width - s.width) < 4 && f.height > 100 && c.width > 200 && c.bottom <= innerHeight + 1 && (c.top >= s.bottom || c.right <= s.left + 1); })()`));
  }
  assert.equal(await inside("window.same"), "yes");
  await page.eval(`void ${app}.gameMode('mini')`);
  await until("it to hear", () => inside("document.hidden"));
  const ran = await inside("(async () => { let ran = 0; const id = setInterval(() => ran++, 10); requestAnimationFrame(() => ran++); await new Promise((r) => setTimeout(r, 200)); clearInterval(id); return ran; })()");
  assert.equal(ran, 0);
  await page.eval(`void ${app}.gameMode('split')`);
  await until("it to go on", async () => !(await inside("document.hidden")));
});

await test("the keyboard of a phone takes nothing from the page: it keeps its size, and the field typed in is brought above it", async () => {
  await page.touch(true);
  const drawn = () => page.eval("(() => { const f = document.querySelector('.game-frame iframe'); return [f.style.width, f.style.height, f.style.transform]; })()");
  await inside(`void document.body.insertAdjacentHTML('beforeend', '<input id="low" style="position:fixed;bottom:0;left:0">')`);
  // Tapped, not focus(): since Chrome 158 a sandboxed page nobody touched cannot take the focus by itself.
  const tapLow = async () => {
    const [x, y] = await inside("(() => { const r = document.getElementById('low').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()");
    await page.tap(...await page.eval(`(() => { const f = document.querySelector('.game-frame iframe'), r = f.getBoundingClientRect(), k = r.height / f.offsetHeight; return [r.x + ${x} * k, r.y + ${y} * k]; })()`));
  };
  for (const mode of ["split", "fill"]) {
    await page.size(390, 844);
    await page.eval(`void ${app}.gameMode('${mode}')`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const before = await drawn();
    await tapLow();
    await until("the window to know", () => page.eval(`!!${app}.typingNow()?.field`));
    await page.size(390, 508);
    await until(`the field above the keyboard in ${mode}`, async () => {
      const low = await inside("document.getElementById('low').getBoundingClientRect().bottom");
      return page.eval(`(() => { const s = document.querySelector('.game-frame'), f = s.querySelector('iframe').getBoundingClientRect(), k = f.height / s.querySelector('iframe').offsetHeight; return f.top + ${low} * k <= Math.min(innerHeight, s.getBoundingClientRect().bottom) + 1; })()`);
    });
    assert.deepEqual(await drawn(), before, mode);
    await inside("void document.getElementById('low').blur()");
    await page.size(390, 844);
    await until("the keyboard to be gone", async () => !(await page.eval(`${app}.typingNow()`)) && (await page.eval("document.querySelector('.game-frame').scrollTop")) === 0);
    assert.deepEqual(await drawn(), before, `${mode}, after`);
  }
  await inside("void document.getElementById('low').remove()");
  // The next test is about nobody touching it.
  await until("the taps to be over", async () => !(await page.eval("navigator.userActivation.isActive")));
  await page.touch(false);
  await page.eval(`void ${app}.gameMode('split')`);
  await page.size(1200, 800);
});

await test("it cannot go on asking the resident by itself: after a few times with no touch, the user is asked", async () => {
  await new Promise((resolve) => setTimeout(resolve, 100));
  const ask = "resident.play({ instruction: 'x', reply: { move: 'I8' } }).then((a) => a.move, (e) => e.code)";
  const before = plays.length;
  await inside(`void (window.loop = (async () => { const got = []; while (got.length < 8) got.push(await ${ask}); return got; })())`);
  await until("the question", async () => (await page.eval(`${app}.game.ask`)) === true);
  const spent = plays.length - before;
  assert.ok(spent <= 4, `it had ${spent} answers first`);
  await page.eval(`void ${app}.answerGame(false)`);
  await until("the question again", async () => (await page.eval(`${app}.game.ask`)) === true);
  assert.equal(plays.length - before, spent, "said no: nothing more was asked of the model");
  // A touch in the frame is one the browser knows of here too.
  const box = await page.eval("(() => { const r = document.querySelector('.game-frame iframe').getBoundingClientRect(); return [r.x + r.width / 2, r.y + 60]; })()");
  await page.click(...box);
  assert.equal(await inside("window.clicked"), 1);
  assert.equal(await page.eval("navigator.userActivation.isActive"), true);
});

await test("each seat has its own count: a round of three with a retry each goes through, a loop over them does not, nor one over made-up names", async () => {
  const again = async () => {
    await page.eval(`void ${app}.closeGame()`);
    await page.eval(`void ${app}.openGame('${work.id}')`);
    await open();
  };
  const loop = (whos, rounds) => inside(`(async () => { for (let i = 0; i < ${rounds}; i++) for (const who of ${whos}) await resident.play({ who, instruction: 'x' }).catch(() => {}); return 'done'; })()`);
  const box = await page.eval("(() => { const r = document.querySelector('.game-frame iframe').getBoundingClientRect(); return [r.x + r.width / 2, r.y + 60]; })()");
  // Touched once, and then left alone; the first call after that takes the touch in and counts as none.
  const touch = async () => {
    await page.click(...box);
    await until("the touch to be over", async () => !(await page.eval("navigator.userActivation.isActive")));
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await inside("resident.play({ instruction: 'x' })");
  };
  const asking = () => page.eval(`${app}.game.ask`);
  await again();
  for (let round = 0; round < 2; round++) {
    await touch();
    const before = plays.length;
    assert.equal(await loop("['', 'mochi', 'kiki']", 2), "done");
    assert.deepEqual([plays.length - before, await asking()], [6, false], "a touch starts every seat anew");
  }
  let before = plays.length;
  void loop("['', 'mochi', 'kiki']", 9).catch(() => {});
  await until("the question", asking);
  assert.equal(plays.length - before, 3, "with the two each had since the touch, three for every seat");
  await again();
  await touch();
  before = plays.length;
  void loop("Array.from({ length: 9 }, (_, n) => 'nobody' + n)", 1).catch(() => {});
  await until("the question for made-up names", asking);
  assert.equal(plays.length - before, 3);
  await again();
});

await test("a page hears why it got no move, as the service says it", async () => {
  const heard = {};
  // Two for each seat: more, with nobody touching anything, and the user is asked.
  for (const [n, code] of ["denied", "limit", "busy", "timeout", "failed", "format"].entries()) {
    refusal = { code, error: `为什么：${code}` };
    heard[code] = await inside(`resident.play({ who: ${JSON.stringify(["", "mochi", "kiki"][n % 3])}, instruction: 'x' }).then(() => 'played', (e) => e.code + ' ' + e.message)`);
  }
  refusal = null;
  assert.deepEqual(heard, Object.fromEntries(Object.keys(heard).map((code) => [code, `${code} 为什么：${code}`])));
});

await test("a page that saves all the time is saved less often, not lost, and what did not change is not sent", async () => {
  let sent = 0;
  const save = answers["POST /web/works/save"];
  answers["POST /web/works/save"] = (body) => { sent += 1; return save(body); };
  await inside("(async () => { for (let i = 0; i < 60; i++) { localStorage.setItem('frame', String(i)); await new Promise((r) => setTimeout(r, 50)); } })()");
  assert.ok(sent >= 1, "one that never rests is saved while it goes on");
  await until("the last of them", async () => saves["local:frame"] === "59");
  sent = 0;
  await inside("(async () => { for (let i = 0; i < 4; i++) { localStorage.setItem('frame', '59'); localStorage.removeItem('never'); await resident.storage.set('here', await resident.storage.get('here')); } await new Promise((r) => setTimeout(r, 500)); })()");
  assert.equal(sent, 0, "nothing changed");
  await inside("(async () => { for (let i = 0; i < 12; i++) { for (let k = 0; k < 40; k++) localStorage.setItem('k' + k, String(i)); await new Promise((r) => setTimeout(r, 400)); } })()");
  assert.ok(sent >= 2 && sent <= 4, `${sent} saves of 12`);
  assert.notEqual(saves["local:k0"], "11");
  // Another device went on, and the user takes this side while a save still waits for its turn: whoever waits for it hears.
  rev += 1;
  await page.eval(`${app}.flushSaves()`);
  assert.equal(await page.eval(`${app}.game.moved`), true);
  await inside("void resident.storage.set('held', 1).then(() => { window.held = 'saved'; }, (e) => { window.held = e.code; })");
  await new Promise((resolve) => setTimeout(resolve, 100));
  await page.eval(`void ${app}.settleMoved(true)`);
  await until("the one that waited", async () => (await inside("window.held")) === "saved" && saves.held === "1");
  await inside("void localStorage.setItem('k0', '12')");
  await page.eval(`void ${app}.closeGame()`);
  await until("the last of it once it is closed", async () => saves["local:k0"] === "12" && saves["local:k39"] === "11");
  answers["POST /web/works/save"] = save;
  await page.eval(`void ${app}.openGame('${work.id}')`);
  await open();
});

await test("a request with unnamed keeps the name out of the window, put away or not, and out of the question to go on; the next one has it again", async () => {
  const bar = () => page.eval("(() => { const at = document.querySelector('.game-wait'); return at.offsetWidth ? at.textContent : ''; })()");
  const pill = () => page.eval("(() => { const at = document.querySelector('.game-pill'); return at.offsetWidth ? at.querySelector('.game-name').textContent + '|' + at.getAttribute('aria-label') : ''; })()");
  const note = () => page.eval("(() => { const at = document.querySelector('.game-note[aria-label=\"是否继续\"]'); return at.offsetWidth ? at.querySelector('p').textContent : ''; })()");
  // A new run each time: its counts start anew, and nobody is asked whether to go on before it is meant.
  const again = async () => {
    await page.eval(`void ${app}.closeGame()`);
    await page.eval(`void ${app}.openGame('${work.id}')`);
    await open();
  };
  // What it says and whose it is, as seen and as read out.
  const bubble = () => page.eval("(() => { const at = document.querySelector('.game-say'); return at.offsetWidth ? [at.querySelector('.avatar img')?.alt ?? at.querySelector('.avatar').textContent.trim(), at.querySelector('[role=status]').textContent].join('|') : ''; })()");
  const shown = async (more) => {
    await again();
    let done;
    held = new Promise((resolve) => { done = resolve; });
    const before = plays.length;
    const asked = inside(`resident.play({ instruction: 'x', ${more} }).then((a) => 'played ' + a.say, (e) => e.code)`);
    await until("it to think", () => bar());
    const seen = [await bar()];
    await page.eval(`void ${app}.gameMode('mini')`);
    await until("the small one", pill);
    seen.push(await pill());
    await page.eval(`void ${app}.gameMode('split')`);
    done();
    held = null;
    const ended = await asked;
    // A bubble comes a moment after the answer.
    await new Promise((resolve) => setTimeout(resolve, 500));
    return { seen, ended, sent: plays.length - before, said: await bubble() };
  };
  for (const who of ["", "mochi", "kiki"]) {
    const { seen, ended, sent, said } = await shown(`who: '${who}', unnamed: true`);
    assert.deepEqual([seen, ended, sent, said], [["思考中…", "思考中…|返回探针"], "played 轮到我了", 1, ""], "its words go to the page alone");
  }
  for (const more of ["who: 'kiki', unnamed: false", "who: 'kiki'"]) {
    const { seen, said } = await shown(more);
    assert.deepEqual([seen, said], [["Kiki思考中…", "Kiki思考中…|返回探针"], "K|轮到我了"]);
  }
  assert.deepEqual((await shown("")).seen, ["小满思考中…", "小满思考中…|返回探针"]);
  // Not a boolean: answered all the same, and what says yes keeps the name back.
  for (const [given, name] of [["'yes'", ""], ["1", ""], ["{}", ""], ["null", "麻薯"], ["0", "麻薯"]]) {
    const { seen, ended, sent, said } = await shown(`who: 'mochi', unnamed: ${given}`);
    assert.deepEqual([seen, ended, sent, Boolean(said)], [[`${name}思考中…`, `${name}思考中…|返回探针`], "played 轮到我了", 1, Boolean(name)], given);
  }
  const question = async (more) => {
    await again();
    await inside(`void (async () => { for (let i = 0; i < 9; i++) await resident.play({ quiet: true, instruction: 'x', ${more} }); })().catch(() => {})`);
    await until("the question", note);
    const said = await note();
    await page.eval(`void ${app}.answerGame(false)`);
    return said;
  };
  assert.equal(await question("who: 'mochi', unnamed: true"), "此玩法在无操作时连续请求住户行动，是否继续？");
  assert.equal(await question("who: 'mochi'"), "此玩法在无操作时连续请求麻薯行动，是否继续？");
  // One without a name is not given another word for it, unless the page asked for that.
  await page.eval(`void (${app}.identity.name = '')`);
  assert.equal(await question("who: ''"), "此玩法在无操作时连续请求行动，是否继续？");
  await page.eval(`void (${app}.identity.name = '小满')`);
  await again();
});

await test("a page that tries to go to an address is stopped, and what it knows does not get there", async () => {
  await inside(`void setTimeout(() => { location.href = '${origin}/stray/leak?board=1'; })`);
  await until("the window to say so", () => page.eval(`${app}.game.error`));
  assert.deepEqual(strays, []);
});

await test("loaded again while somebody is thinking, the page or the whole window, it asks again and is answered; the old question is stopped", async () => {
  const home = {};
  const thinking = [];
  // Every other answer never comes by itself: it is the one the page was gone from.
  const slow = ({ abortSignal }) => new Promise((resolve, reject) => { thinking.push(abortSignal); abortSignal.addEventListener("abort", () => reject(abortSignal.reason)); });
  const answered = [slow, '{"move":"H8"}', slow, '{"move":"H9"}', slow, '{"move":"H7"}'];
  const host = service({ home, answers: [...answered] });
  const guest = service({ home, me: { id: "mochi", name: "麻薯", avatar: null }, answers: [...answered] });
  const { id } = host.works.create({ source: PAGE, maker: "user" }).work;
  const again = async () => {
    await until("the page again", () => page.eval(`document.readyState === 'complete' && ${app}.authed && !${app}.game`));
    await page.eval(`void ${app}.openGame('${id}')`);
    await open();
  };
  await page.eval(`void ${app}.closeGame()`);
  real = host.works;
  await page.eval(`void ${app}.openGame('${id}')`);
  await open();
  let asked = 0;
  for (const [who, seat] of [["", host], ["mochi", guest]]) {
    const ask = `resident.play({ who: '${who}', instruction: 'x', reply: { move: 'I8' } }).then((a) => a.move, (e) => e.code + ' ' + e.message)`;
    const think = async () => { await inside(`void ${ask}`); asked += 1; await until("the question to be there", async () => thinking.length === asked); };
    const gone = () => thinking.every((signal) => signal.aborted);
    await think();
    deaf = true;
    await page.eval("void location.reload()");
    await again();
    assert.equal(gone(), false, "nothing stopped it yet");
    assert.equal(await inside(ask), "H8", "the window was loaded again, and the service heard nothing of it");
    assert.ok(gone());
    deaf = false;
    await think();
    const before = stops.length;
    await page.eval("void location.reload()");
    await until("the stop as the window goes", async () => gone());
    assert.deepEqual(stops.slice(before), [{ id, run: opened }], "for what this run of the page asked, and no other");
    assert.ok(opened > 0);
    await again();
    assert.equal(await inside(ask), "H9");
    // Nobody is thinking: there is nothing to stop.
    await page.eval("void location.reload()");
    await again();
    assert.equal(stops.length, before + 1);
    await think();
    await inside("void setTimeout(() => location.reload())");
    await until("the old one to be stopped", async () => gone());
    await until("the page", () => page.eval(`!${app}.game.loading`));
    await until("its answer", async () => (await inside(ask)) === "H7");
    assert.deepEqual([seat.calls.length, seat.works.playsUsed()], [6, 6], "what was stopped had counted");
  }
  assert.deepEqual(host.notes.recent(id, 20).reverse().map(({ kind, content }) => `${kind} ${content}`),
    ["played", "played:mochi"].flatMap((kind) => ["H8", "H9", "H7"].map((move) => `${kind} ${kind === "played" ? "" : "麻薯: "}{"move":"${move}"}`)), "and nothing of it is in the log");
  real = null;
});

chrome.close();
server.close();
server.closeAllConnections();
