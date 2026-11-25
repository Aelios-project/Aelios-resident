// Voice messages she keeps (src/kept-voices.ts, src/media-store.ts): kept ones are never pruned and do not count
// towards the 200 MB; with no R2 bucket they stay in SQLite, with one they move there and come back when let go.
// node:sqlite stands in for the agent's SQLite, a Map for the bucket. Run: node test/kept-voices.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join(realpathSync("node_modules/.cache"), "kept-voices-"));
let media, kept;
try {
  await build({ entryPoints: ["src/kept-voices.ts", "src/media-store.ts"], bundle: true, platform: "node", format: "esm", outdir: dir, outExtension: { ".js": ".mjs" }, logLevel: "error" });
  const load = (name) => import(pathToFileURL(join(dir, `${name}.mjs`)).href);
  [kept, media] = await Promise.all([load("kept-voices"), load("media-store")]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const MB = 1024 * 1024;
const store = (onAwayRemoved) => {
  const db = new DatabaseSync(":memory:");
  const sql = (strings, ...values) => {
    const statement = db.prepare(strings.join("?"));
    const bound = values.map((value) => (value instanceof ArrayBuffer ? new Uint8Array(value) : value)); // Node's SQLite takes views, Workers' takes buffers
    return statement.columns().length ? statement.all(...bound) : (statement.run(...bound), []);
  };
  return new media.MediaStore(sql, undefined, onAwayRemoved);
};
/** An R2 bucket in memory, with what was done to it. */
const bucket = ({ failPut = false } = {}) => {
  const objects = new Map();
  const deleted = [];
  return {
    objects,
    deleted,
    async put(key, bytes, options) {
      if (failPut) throw new Error("R2 is down");
      objects.set(key, { bytes: new Uint8Array(bytes), type: options?.httpMetadata?.contentType });
    },
    async get(key) {
      const object = objects.get(key);
      return object ? { arrayBuffer: async () => object.bytes.buffer.slice(object.bytes.byteOffset, object.bytes.byteOffset + object.bytes.byteLength) } : null;
    },
    async delete(keys) {
      for (const key of [keys].flat()) {
        deleted.push(key);
        objects.delete(key);
      }
    },
    async list({ prefix }) {
      return { objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })), truncated: false };
    }
  };
};
const audio = (size, fill = 1) => new Uint8Array(size).fill(fill);
const putVoice = (m, size = 5 * MB, fill = 1) => m.put("voice", "audio/wav", audio(size, fill), 3).key;
const voiceOf = (message, keys) => ({ message, role: "user", text: "今天好累呀", keys, seconds: 3, at: 1000 });

await test("without a bucket: a kept voice stays in SQLite, is never pruned and does not count towards the 200 MB", async () => {
  const m = store();
  const voices = new kept.KeptVoices(m, null, "default");
  const first = putVoice(m);
  assert.equal(await voices.keep(voiceOf("msg-1", [first])), true);
  assert.equal(m.isAway(first), false);
  // 41 more of 5 MB: 205 MB besides the kept one, so the oldest unkept go, never the kept one.
  const later = Array.from({ length: 41 }, () => putVoice(m));
  assert.ok(m.get(first), "the kept voice is still there");
  assert.equal(m.kindOf(later[0]), null, "the oldest unkept one went");
  assert.ok(m.get(later[1]), "200 MB of the others stay: the kept one is not counted");
  assert.deepEqual((await voices.file(first)).bytes.length, 5 * MB);
  assert.deepEqual(m.keptVoices().map((voice) => [voice.message, voice.keys, voice.text, voice.memory]), [["msg-1", [first], "今天好累呀", null]]);
  assert.deepEqual([...m.keptAmong(["msg-1", "msg-2"])], ["msg-1"]);

  // Let go, it is the oldest again: pruned at once now the store is full.
  assert.deepEqual(await voices.unkeep("msg-1"), { ok: true });
  assert.equal(m.kept("msg-1"), null);
  assert.equal(m.kindOf(first), null);
});

await test("a voice whose audio is already gone cannot be kept; one said in parts is kept whole", async () => {
  const m = store();
  const voices = new kept.KeptVoices(m, null, "default");
  const a = m.put("spoken", "audio/mpeg", audio(100)).key;
  const b = m.put("spoken", "audio/mpeg", audio(100)).key;
  assert.equal(await voices.keep({ ...voiceOf("gone", [a, "f".repeat(32)]), role: "assistant" }), false);
  assert.equal(m.isKeptFile(a), false, "nothing is half kept");
  assert.equal(await voices.keep({ ...voiceOf("reply", [a, b]), role: "assistant" }), true);
  assert.equal(m.isKeptFile(a) && m.isKeptFile(b), true);
  m.keptInMemory("reply", "p1");
  assert.equal(m.kept("reply").memory, "p1");
  // Keeping it again keeps when it was first kept and its memory.
  const before = m.kept("reply").keptAt;
  await voices.keep({ ...voiceOf("reply", [a, b]), role: "assistant" });
  assert.deepEqual([m.kept("reply").keptAt, m.kept("reply").memory], [before, "p1"]);
  // A file of it removed (its reply taken back) takes the keeping with it.
  m.remove(b);
  assert.equal(m.kept("reply"), null);
});

await test("with a bucket: a kept voice moves there, plays from there, and comes back into SQLite when let go", async () => {
  const removed = [];
  const m = store((key) => removed.push(key));
  const r2 = bucket();
  const voices = new kept.KeptVoices(m, r2, "second");
  const key = putVoice(m, 3 * MB, 7);
  await voices.keep(voiceOf("msg-1", [key]));
  assert.equal(m.isAway(key), true);
  assert.equal(m.get(key), null, "its bytes left SQLite");
  assert.equal(r2.objects.get(`voices/second/${key}`).type, "audio/wav");
  const file = await voices.file(key);
  assert.deepEqual([file.type, file.seconds, file.bytes.length, file.bytes[0]], ["audio/wav", 3, 3 * MB, 7]);

  await voices.unkeep("msg-1");
  assert.equal(m.isAway(key), false);
  assert.equal(m.get(key).bytes[3 * MB - 1], 7, "back in SQLite, whole");
  assert.equal(r2.objects.size, 0, "and gone from the bucket");
  assert.deepEqual(removed, []);

  // Removed while kept (a deleted reply): the bucket is told.
  const other = putVoice(m, 100);
  await voices.keep(voiceOf("msg-2", [other]));
  m.remove(other);
  assert.deepEqual(removed, [other]);
});

await test("with a bucket that fails, the voice stays kept in SQLite; without the bucket any more, letting go waits for it", async () => {
  const m = store();
  const key = putVoice(m, 100);
  assert.equal(await new kept.KeptVoices(m, bucket({ failPut: true }), "default").keep(voiceOf("msg-1", [key])), true);
  assert.deepEqual([m.isAway(key), m.isKeptFile(key), m.get(key).bytes.length], [false, true, 100]);

  const moved = putVoice(m, 100);
  await new kept.KeptVoices(m, bucket(), "default").keep(voiceOf("msg-2", [moved]));
  const unbound = await new kept.KeptVoices(m, null, "default").unkeep("msg-2");
  assert.match(unbound.error, /KEPT_VOICES/);
  assert.ok(m.kept("msg-2"), "still kept");
});

await test("a deleted resident's kept voices leave the bucket, and only its own", async () => {
  const r2 = bucket();
  for (const resident of ["second", "third"]) {
    const m = store();
    await new kept.KeptVoices(m, r2, resident).keep(voiceOf("msg", [putVoice(m, 10)]));
  }
  await new kept.KeptVoices(store(), r2, "second").forgetAll();
  assert.deepEqual([...r2.objects.keys()].map((key) => key.split("/")[1]), ["third"]);
});
