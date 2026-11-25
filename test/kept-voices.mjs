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
  // Deletes held back until let go: R2 requests can land in any order.
  const held = [];
  return {
    objects,
    deleted,
    held,
    holdDeletes: false,
    async put(key, bytes, options) {
      if (failPut) throw new Error("R2 is down");
      objects.set(key, { bytes: new Uint8Array(bytes), type: options?.httpMetadata?.contentType });
    },
    async get(key) {
      const object = objects.get(key);
      return object ? { arrayBuffer: async () => object.bytes.buffer.slice(object.bytes.byteOffset, object.bytes.byteOffset + object.bytes.byteLength) } : null;
    },
    async delete(keys) {
      if (this.holdDeletes) await new Promise((resolve) => held.push(resolve));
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
  const m = store((key, object) => removed.push([key, object]));
  const r2 = bucket();
  const voices = new kept.KeptVoices(m, r2, "second");
  const key = putVoice(m, 3 * MB, 7);
  await voices.keep(voiceOf("msg-1", [key]));
  assert.equal(m.isAway(key), true);
  assert.equal(m.get(key), null, "its bytes left SQLite");
  const [object] = r2.objects.keys();
  assert.match(object, new RegExp(`^voices/second/${key}-[0-9a-f]{8}$`));
  assert.equal(r2.objects.get(object).type, "audio/wav");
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
  assert.deepEqual(removed.map(([key]) => key), [other]);
  assert.match(removed[0][1], new RegExp(`^voices/second/${other}-`), "told where it went");
});

await test("with a bucket that fails, the voice stays kept in SQLite; without the bucket any more, letting go waits for it", async () => {
  const m = store();
  const key = putVoice(m, 100);
  assert.equal(await new kept.KeptVoices(m, bucket({ failPut: true }), "default").keep(voiceOf("msg-1", [key])), true);
  assert.deepEqual([m.isAway(key), m.isKeptFile(key), m.get(key).bytes.length], [false, true, 100]);

  const moved = putVoice(m, 100);
  await new kept.KeptVoices(m, bucket(), "default").keep(voiceOf("msg-2", [moved]));
  const unbound = new kept.KeptVoices(m, null, "default");
  assert.match((await unbound.unkeep("msg-2")).error, /KEPT_VOICES/);
  assert.ok(m.kept("msg-2"), "still kept");

  // Nor can the resident be deleted: its voice would be left in the bucket with nothing to find it by.
  assert.match(unbound.forgetProblem(), /KEPT_VOICES/);
  await assert.rejects(unbound.forgetAll(), /KEPT_VOICES/);
  assert.equal(new kept.KeptVoices(m, bucket(), "default").forgetProblem(), null, "bound again, it can");
  assert.equal(new kept.KeptVoices(store(), null, "default").forgetProblem(), null, "nothing in R2, nothing to leave");
});

await test("let go on one device and kept again on another: a late delete of the old copy never takes the new one", async () => {
  const m = store();
  const r2 = bucket();
  // Two at once, each on its own: the order the bucket finishes in decides, as when two requests race.
  const [one, other] = [new kept.KeptVoices(m, r2, "default"), new kept.KeptVoices(m, r2, "default")];
  const key = putVoice(m, 100, 9);
  await one.keep(voiceOf("msg-1", [key]));
  const first = m.awayTo(key);

  r2.holdDeletes = true;
  const letGo = one.unkeep("msg-1");
  while (!r2.held.length) await new Promise((resolve) => setTimeout(resolve, 1));
  // Let go here (back in SQLite, its old copy's delete still on its way), and kept again there meanwhile.
  r2.holdDeletes = false;
  assert.equal(await other.keep(voiceOf("msg-1", [key])), true);
  const second = m.awayTo(key);
  assert.notEqual(second, first);
  for (const resolve of r2.held) resolve();
  await letGo;

  assert.deepEqual([...r2.objects.keys()], [second], "only the old copy went");
  assert.ok(m.kept("msg-1"), "kept");
  assert.equal((await other.file(key)).bytes[99], 9, "and it still plays");
});

await test("letting go and keeping again on one isolate take turns: the last asked wins and the audio stays", async () => {
  const m = store();
  const r2 = bucket();
  const voices = new kept.KeptVoices(m, r2, "default");
  const key = putVoice(m, 100, 4);
  await voices.keep(voiceOf("msg-1", [key]));
  const [gone, back] = await Promise.all([voices.unkeep("msg-1"), voices.keep(voiceOf("msg-1", [key]))]);
  assert.deepEqual([gone, back], [{ ok: true }, true]);
  assert.ok(m.kept("msg-1"));
  assert.equal(r2.objects.size, 1);
  assert.equal((await voices.file(key)).bytes[0], 4);
});

await test("let go and kept again, a voice keeps the precious memory it went into, and is kept anew", async () => {
  const m = store();
  const voices = new kept.KeptVoices(m, null, "default");
  const key = putVoice(m, 100);
  await voices.keep(voiceOf("msg-1", [key]));
  m.keptInMemory("msg-1", "p1");
  const keptAt = m.kept("msg-1").keptAt;
  await voices.unkeep("msg-1");
  assert.equal(m.kept("msg-1"), null);
  assert.deepEqual(m.keptVoices(), []);
  assert.deepEqual([...m.keptAmong(["msg-1"])], []);
  await new Promise((resolve) => setTimeout(resolve, 2));
  await voices.keep(voiceOf("msg-1", [key]));
  assert.equal(m.kept("msg-1").memory, "p1", "so it is not written into Aelios again");
  assert.ok(m.kept("msg-1").keptAt > keptAt);
  // Pruned once let go, its row goes with its audio.
  await voices.unkeep("msg-1");
  m.remove(key);
  await voices.keep(voiceOf("msg-1", [key]));
  assert.equal(m.kept("msg-1"), null);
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
