// What the resident means when it keeps something of the chat (src/collect-tool.ts), without a Worker. Usage: node test/collect-tool.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "resident-collect-"));
const out = join(dir, "collect-tool.mjs");
await build({ entryPoints: ["src/collect-tool.ts"], bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "error" });
const { COLLECT_DESCRIPTION, findThing } = await import(pathToFileURL(join(process.cwd(), out)).href);
rmSync(dir, { recursive: true, force: true });

const key = (letter) => letter.repeat(32);
const picture = { type: "file", mediaType: "image/png", url: "data:image/png;base64,AA==" };
const summed = (id) => ({ type: "text", text: `[attached picture key=${id}]\nPicture 1: …` });
const attached = (id, name) => ({ type: "text", text: `[attached file "${name}" (application/pdf, 12 KB) key=${id}]\nwhat is in it` });
const said = (id, at, parts, role = "user") => ({ id, role, metadata: { at }, parts });
const messages = [
  said("m1", 100, [{ type: "text", text: "船票" }, summed(key("a")), summed(key("b"))]),
  said("m2", 200, [{ type: "text", text: "看看" }, attached(key("c"), "论文.pdf")]),
  said("m3", 300, [{ type: "text", text: "今天的雪" }, picture]),
  said("m4", 350, [{ type: "text", text: "好看" }], "assistant")
];
const kinds = { [key("a")]: "picture", [key("b")]: "picture", [key("c")]: "file", [key("d")]: "file", [key("e")]: "picture", [key("f")]: "file" };
const made = (id, name, at) => ({ key: id, name, size: 1, message: "m4", at });
const things = (files = [], more = messages) => ({ messages: more, made: files, kindOf: (one) => kinds[one] ?? null });

// Nothing said: the latest picture, theirs or its own; which one, when there are several.
assert.deepEqual(findThing(things(), {}), { ref: { message: "m3", n: 0 }, at: 300 }, "still in the message, with no key yet");
assert.deepEqual(findThing(things([made(key("d"), "月亮.svg", 320), made(key("f"), "信.md", 330)]), {}), { ref: { key: key("d") }, name: "月亮.svg", at: 320 });
assert.deepEqual(findThing(things([made(key("d"), "月亮.svg", 250)]), {}).ref, { message: "m3", n: 0 }, "an older one of its own is not the latest");
assert.match(findThing(things([], messages.slice(0, 2)), {}).error, /has 2: say which/);
assert.deepEqual(findThing(things([], messages.slice(0, 2)), { which: 2 }), { ref: { message: "m1", n: 1 }, at: 100 });
assert.match(findThing(things([], messages.slice(0, 2)), { which: 3 }).error, /has 2\./);
assert.match(findThing(things([], []), {}).error, /no picture here/);

// By key: a picture is its place in the message, the same as the star on the page means.
assert.deepEqual(findThing(things(), { what: key("b") }), { ref: { message: "m1", n: 1 }, at: 100 });
assert.deepEqual(findThing(things(), { what: key("e") }), { ref: { key: key("e") } }, "one kept without its message (a shared note's)");
assert.deepEqual(findThing(things(), { what: key("c") }), { ref: { key: key("c") }, name: "论文.pdf", at: 200 });
assert.match(findThing(things(), { what: key("0") }).error, /no longer here/);

// By name: its own files first, then theirs. A name is only looked up, never a place to read.
assert.deepEqual(findThing(things([made(key("f"), "信.md", 330)]), { what: "信.md" }), { ref: { key: key("f") }, name: "信.md", at: 330 });
assert.deepEqual(findThing(things([made(key("f"), "信.md", 330)]), { what: "信" }).ref, { key: key("f") });
assert.deepEqual(findThing(things(), { what: "论文.pdf" }).ref, { key: key("c") });
assert.match(findThing(things(), { what: "../../secret" }).error, /No file called/);

assert.ok(COLLECT_DESCRIPTION.length < 600, "it is in every request while it is on");
console.log("PASS collect: the latest picture, one by its key, a file by its name");
