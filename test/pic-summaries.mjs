// The picture summaries a reply ends with (src/pic-summaries.ts): found, and never shown, also while the reply streams
// to Telegram or WeCom in chunks that cut a block anywhere. Usage: node test/pic-summaries.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "resident-pic-summaries-"));
const names = ["pic-summaries", "sticker-marks", "telegram", "chat-search"];
await build({ entryPoints: names.map((name) => `src/${name}.ts`), outdir: dir, bundle: true, platform: "node", format: "esm", outExtension: { ".js": ".mjs" }, logLevel: "error" });
const [marks, stickers, telegram, chatSearch] = await Promise.all(names.map((name) => import(pathToFileURL(join(process.cwd(), dir, `${name}.mjs`)).href)));
rmSync(dir, { recursive: true, force: true });
const { PIC_SUMMARY, UNCLOSED_PIC_SUMMARY, hidePicSummaries, picSummaries, withoutPicSummaries } = marks;

const REPLY = "看到啦，这个价格不错。\n\n要不要今晚下单？\n\n<pic-summary n=\"1\">她发的购物车截图：咖啡机 1299 元，满 1000 减 100。</pic-summary>\n<pic-summary n=\"2\">第二张是收货地址页，选的是公司。</pic-summary>";
const WORDS = "看到啦，这个价格不错。\n\n要不要今晚下单？";

assert.equal(withoutPicSummaries(REPLY), WORDS);
assert.deepEqual([...picSummaries(REPLY)], [[1, "她发的购物车截图：咖啡机 1299 元，满 1000 减 100。"], [2, "第二张是收货地址页，选的是公司。"]]);
assert.equal(withoutPicSummaries("好的 <pic-summary n=\"1\">没写完"), "好的", "a block not closed is taken out to the end");
assert.equal(withoutPicSummaries("好的 <pic-sum", true), "好的", "while it comes in, the start of a tag is held back");
assert.equal(withoutPicSummaries("我 <3 你 <"), "我 <3 你 <", "a finished reply keeps a lone <");
const plain = "  不动的话 \n\n\n\n```\nif (a < b) {}  \n```  ";
assert.equal(withoutPicSummaries(plain), plain, "words without a block are left exactly as they are");
assert.equal(REPLY.replace(PIC_SUMMARY, "").trim(), WORDS);
assert.equal(chatSearch.searchable(["好的\n<pic-summary n=\"1\">没写完"], [PIC_SUMMARY, UNCLOSED_PIC_SUMMARY]).trim(), "好的");
console.log("PASS blocks: found by number, taken out wherever they are, half-written ones too, other words untouched");

assert.deepEqual([...picSummaries("<pic-summary n=\"1\">一</pic-summary><pic-summary n=\"1\">又一</pic-summary>")], [[1, "一"]], "the first wins");
assert.equal(picSummaries("<pic-summary n=\"0\">零</pic-summary><pic-summary>无号</pic-summary><pic-summary n=\"2\"> </pic-summary>").size, 0, "malformed or empty ones do not count");
console.log("PASS numbering: one summary per picture number, malformed or empty blocks are no summary");

async function* chunks(text, size) {
  for (let at = 0; at < text.length; at += size) yield text.slice(at, at + size);
}
async function streamed(text, size) {
  let out = "";
  const seen = [];
  for await (const part of hidePicSummaries(chunks(text, size))) {
    out += part;
    seen.push(out);
  }
  return { out, seen };
}
for (const size of [1, 2, 3, 5, 7, 13, 1000]) {
  const { out, seen } = await streamed(REPLY, size);
  assert.equal(out.trim(), WORDS, `chunks of ${size}`);
  for (const shown of seen) assert.doesNotMatch(shown, /<|pic-|summary/, `nothing of a block shows while chunks of ${size} come in`);
}
assert.equal((await streamed("a < b, 还有 <p>", 1)).out, "a < b, 还有 <p>", "a < that opens nothing comes out once it is clearly not a block");
assert.equal((await streamed("好 <pic-summary n=\"1\">写到一半就断了", 4)).out, "好 ", "an unclosed block at the end is dropped");
assert.equal((await streamed("结尾是 <", 2)).out, "结尾是 <", "a held-back < at the very end goes out");
console.log("PASS streaming: a block cut across chunks never shows, any chunk size; other < pass through");

assert.deepEqual(stickers.stickerMarks(`${WORDS} [sticker: test/wave]\n\n<pic-summary n="1">图</pic-summary>`), { text: WORDS, stickers: ["test/wave"] });
assert.equal(stickers.withoutStickerMarks(`${WORDS}\n\n<pic-summary n="1">图`), WORDS);
assert.equal(stickers.withoutStickerMarks(`${WORDS}\n\n<pic`, true), WORDS);
console.log("PASS with sticker marks: every door that drops a mark drops a summary too");

// Telegram and WeCom: bubbles posted as the reply streams, never a piece of a block, also one with a blank line inside.
const posted = [];
const adapter = { postMessage: async (_thread, message) => (posted.push(message.markdown), { id: String(posted.length) }), startTyping: async () => {} };
telegram.useBubbles(adapter);
const inner = `${WORDS}\n\n<pic-summary n="1">第一段\n\n第二段，空行也在块里。</pic-summary>`;
for (const size of [1, 4, 9]) {
  posted.length = 0;
  await adapter.stream("telegram:1", chunks(inner, size));
  assert.deepEqual(posted, ["看到啦，这个价格不错。", "要不要今晚下单？"], `bubbles with chunks of ${size}`);
}
posted.length = 0;
await adapter.stream("telegram:1", (async function* () { yield { type: "markdown_text", text: "嗯。<pic-summ" }; yield { type: "markdown_text", text: "ary n=\"1\">x</pic-summary>" }; })());
assert.deepEqual(posted, ["嗯。"]);
console.log("PASS doors: bubbles carry only the words, a block with blank lines in it included");
