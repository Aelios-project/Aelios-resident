// Unit tests for answers that take a while (src/routes/slow-answer.ts). Usage: node test/slow-answer.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "resident-slow-"));
const out = join(dir, "slow.mjs");
await build({ entryPoints: ["src/routes/slow-answer.ts"], bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "error" });
const { slowAnswer } = await import(pathToFileURL(join(process.cwd(), out)).href);
rmSync(dir, { recursive: true, force: true });

const after = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));
const timing = { quiet: 40, beat: 20 };

let response = await slowAnswer(after(1, { model: "a" }), timing);
assert.equal(response.status, 200);
assert.equal(await response.text(), '{"model":"a"}');
response = await slowAnswer(after(1, { error: "no" }), timing);
assert.equal(response.status, 400);
assert.deepEqual(await response.json(), { error: "no" });
response = await slowAnswer(after(1, { error: "no", code: "limit" }), { ...timing, statusOf: () => 200 });
assert.deepEqual([response.status, await response.json()], [200, { error: "no", code: "limit" }]);
await assert.rejects(slowAnswer(Promise.reject(new Error("boom")), timing), /boom/);
console.log("PASS a quick answer is an ordinary one, with its own status");

for (const slow of [{ model: "a" }, { error: "no" }]) {
  response = await slowAnswer(after(150, slow), timing);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-transform/);
  const chunks = [];
  const decoder = new TextDecoder();
  for await (const chunk of response.body) chunks.push(decoder.decode(chunk));
  assert.ok(chunks.length >= 4, "something is sent all along");
  assert.ok(chunks.slice(0, -1).every((chunk) => chunk === " "));
  assert.deepEqual(JSON.parse(chunks.join("")), slow);
}
response = await slowAnswer(after(60).then(() => { throw new Error("boom"); }), timing);
assert.match((await response.json()).error, /boom/);
console.log("PASS a slow answer starts with spaces, and the page still reads it as JSON");

const [set, clear] = [globalThis.setInterval, globalThis.clearInterval];
const beating = new Set();
globalThis.setInterval = (...args) => { const beat = set(...args); beating.add(beat); return beat; };
globalThis.clearInterval = (beat) => { beating.delete(beat); clear(beat); };
response = await slowAnswer(after(80, { model: "a" }), timing);
assert.equal(beating.size, 1);
await response.body.cancel();
assert.equal(beating.size, 0, "no more spaces");
await after(100); // The answer coming in later writes to nothing.
Object.assign(globalThis, { setInterval: set, clearInterval: clear });
console.log("PASS a page that has gone is left alone");
