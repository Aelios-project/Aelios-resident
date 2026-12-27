// The resident making themes for the page (src/looks.ts, src/theme-tool.ts), without a Worker. Usage: node test/looks.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "resident-looks-"));
async function load(entry) {
  const out = join(dir, `${entry}.mjs`);
  await build({ entryPoints: [`src/${entry}.ts`], bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "error" });
  return import(pathToFileURL(join(process.cwd(), out)).href);
}
const { KEEP_LOOKS, LOOK_MAX, LookStore, checkCss, contrast, lookName, named, paint } = await load("looks");
const { themeTools, THEME_DESCRIPTION } = await load("theme-tool");
rmSync(dir, { recursive: true, force: true });

// ---- a few colours ----
const rgb = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
const halves = (css) => [css.slice(css.indexOf(":root {"), css.indexOf(":root[data-theme")), css.slice(css.indexOf(":root[data-theme"), css.indexOf(".row.ai"))];
const value = (half, name) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(half)?.[1];
/** Every word of the page and of both bubbles, on what is behind it, in both halves. */
function reads(css, said) {
  for (const half of halves(css)) {
    const on = (word, ground, least) => {
      const got = contrast(rgb(value(half, word)), rgb(value(half, ground)));
      assert.ok(got >= least, `${said}: --${word} on --${ground} is ${got.toFixed(2)}`);
    };
    for (const ground of ["bg", "panel", "panel-strong"]) for (const [word, least] of [["text-1", 7], ["text-3", 4.5], ["text-4", 3.7], ["accent-text", 4.5]]) on(word, ground, Math.min(least, 4.5));
    for (const [side, ground] of [["you", "you"], ["them", "mine"]]) for (const [n, least] of [[1, 4.5], [2, 4.5], [3, 4.5], [4, 3.7], [5, 4.5]]) on(`${side}-${n}`, ground, least);
    on("on-accent", "accent", 4.5);
    for (const word of ["ok-text", "err-text", "violet-text"]) for (const ground of ["bg", "panel"]) on(word, ground, 4.5);
  }
}
const rain = paint("雨夜", { dark: { bg: "#0f1a26", accent: "#7fb6d9" }, scatter: "☂💧", corners: "round", font: "rounded", words: { thinking: "听雨中…", thought: "想了想", tools: "翻了 {n} 样东西" } }).css;
reads(rain, "rain");
assert.equal(lookName(rain), "雨夜");
assert.match(rain, /--word-thinking: "听雨中…";\n {2}--word-thought: "想了想";\n {2}--word-tools: "翻了 " counter\(n\) " 样东西";/);
assert.match(halves(rain)[0], /color-scheme: dark/);
assert.match(halves(rain)[1], /color-scheme: light/, "the half that was not given is made from the other");
assert.ok(!/url\("[^"]*#/.test(rain), "a # in the picture would have it left out");
assert.equal(decodeURIComponent(/url\("data:image\/svg\+xml,([^"]+)"/.exec(rain)[1]).match(/<text/g).length, 7);
// Colours nobody can read on each other, all from one model that does not see them.
const picked = ["#000000", "#ffffff", "#ff0000", "#ffff00", "#0000ff", "#808080", "#7a7a7a", "#ffc0cb", "#123", "00ff00"];
for (const bg of picked) for (const accent of picked) for (const other of ["#ffffff", "#777777", bg]) reads(paint("x", { light: { bg, accent, text: other, you: accent, them: other } }).css, `${bg} ${accent} ${other}`);
assert.match(paint("x", { dark: { bg: "navy", accent: "#fff" } }).error, /dark\.bg is not a colour/);
assert.match(paint("x", { light: { bg: "#fff" } }).error, /needs at least bg and accent/);
assert.match(paint("x", {}).error, /dark or light/);
assert.ok(!paint("x", { dark: { bg: "#111", accent: "#fff" }, scatter: "rain <b>, " }).css.includes("url("), "a word is not a pattern");
assert.ok(!paint('a*/ body{} "', { dark: { bg: "#111", accent: "#fff" }, words: { thinking: '";} * { display: none } "' } }).css.match(/^body|^\* \{/m));

// ---- a whole one ----
assert.deepEqual(checkCss(`:root { --bg: #fff } :root[data-theme="light"] { --bg: #fff }`), { notes: [] });
assert.match(checkCss(":root { --bg: #fff }").notes[0], /light half/);
assert.match(checkCss(`@import url(https://x.y/a.css); :root[data-theme="light"] { --bg: #fff }`).notes[0], /outside/);
assert.deepEqual(checkCss(`:root[data-theme="light"] { background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E") }`), { notes: [] });
assert.match(checkCss(".a { color: red").error, /not whole/);
assert.match(checkCss("深蓝色").error, /no CSS rule/);
assert.match(checkCss(`.a { --x: "${"字".repeat(LOOK_MAX / 3)}" }`).error, /at most 128 KB/);
assert.equal(named(":root {}", "雨夜"), "/* 名称：雨夜 */\n:root {}");
assert.equal(named("/* 名称：旧的 */\n:root {}", "雨夜"), "/* 名称：雨夜 */\n:root {}");
assert.equal(named("/* 名称：旧的 */\n:root {}", ""), "/* 名称：旧的 */\n:root {}");

// ---- the tool ----
const db = new DatabaseSync(":memory:");
const sql = (strings, ...values) => {
  const statement = db.prepare(strings.join("?"));
  return /^\s*SELECT/i.test(strings[0]) ? statement.all(...values) : (statement.run(...values), []);
};
const store = new LookStore(sql);
let worn = "";
const { theme } = themeTools({ looks: () => store, worn: () => worn });
assert.equal(theme.description, THEME_DESCRIPTION);
assert.ok(THEME_DESCRIPTION.length < 1000);
const run = (input) => theme.execute(input, { toolCallId: "t", messages: [] });

assert.match((await run({ action: "edit", edits: [{ old: "a", new: "b" }] })).error, /no theme to change/);
assert.equal((await run({ action: "now" })).worn, "the page's own");
const first = await run({ action: "paint", name: "雨夜", dark: { bg: "#0f1a26", accent: "#7fb6d9" } });
assert.deepEqual(Object.keys(first), ["look", "name"]);
assert.equal(first.name, "雨夜");
const edited = await run({ action: "edit", name: "雨夜二", edits: [{ old: "--stars-opacity: 0;\n  --panel: #20", new: "--stars-opacity: 1;\n  --panel: #20" }] });
assert.notEqual(edited.look, first.look);
assert.match(store.one(edited.look).css, /^\/\* 名称：雨夜二 \*\/[\s\S]*--stars-opacity: 1/);
assert.match(store.one(first.look).css, /--stars-opacity: 0/, "the one before stays");
assert.match((await run({ action: "edit", edits: [{ old: "--bg", new: "x" }] })).error, /more than once/);
assert.deepEqual((await run({ action: "write", name: "纸", css: ":root { --bg: #fff }" })).notes.length, 1);
assert.match((await run({ action: "write", css: ".a {" })).error, /not whole/);
assert.match(await run({ action: "guide" }), /^# 主题指南[\s\S]*--scrim/);

// The one they brought themselves is what "change it" means, and the ones kept can be put up again.
worn = "/* 名称：旧信纸 */\n:root { --bg: #d9be8c }";
const now = await run({ action: "now" });
assert.deepEqual([now.worn, now.kept.length, now.css.name], ["旧信纸", 3, "旧信纸"]);
assert.match(now.css.text, /1\| \/\* 名称：旧信纸/);
assert.match(store.one((await run({ action: "edit", edits: [{ old: "#d9be8c", new: "#ffffff" }] })).look).css, /旧信纸[\s\S]*#ffffff/);
assert.deepEqual(await run({ action: "offer", id: first.look }), { look: first.look, name: "雨夜" });
assert.equal(store.all()[0].id, first.look);
assert.equal(store.idOf(`\n${store.one(first.look).css}\n`), first.look, "blanks around it do not make it another one");
assert.match((await run({ action: "offer", id: "t_none" })).error, /No such theme/);
assert.match((await run({ action: "offer" })).error, /Which one/);
worn = store.one(first.look).css;
for (let n = 0; n < 20; n += 1) await run({ action: "write", css: `:root { --n: ${n} } :root[data-theme="light"] {}` });
assert.ok(store.one(first.look), "the worn one is never let go");
assert.equal(store.all().length, KEEP_LOOKS + 1);

console.log("looks: ok");
