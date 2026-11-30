// Execute actual lazy schema methods against SQLite, without importing the Worker.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
const compiled = await build({ stdin: { contents: `
  export { TurnLifecycleService } from "./src/resident/turn-lifecycle-service.ts";
  export { LettersService } from "./src/resident/letters-service.ts";
`, loader: "ts", resolveDir: fileURLToPath(new URL("../", import.meta.url)) }, bundle: true, platform: "node", format: "esm", write: false, logLevel: "error" });
const { TurnLifecycleService, LettersService } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString("base64")}`);
function fixture(t) {
  const db = new DatabaseSync(":memory:"); t.after(() => db.close());
  const ddl = []; let failNext = false;
  const sql = (strings, ...values) => {
    const query = strings.join("?");
    if (query.includes("CREATE TABLE")) {
      ddl.push(query);
      if (failNext) { failNext = false; throw new Error("synthetic schema failure"); }
    }
    const statement = db.prepare(query);
    if (statement.columns().length) return statement.all(...values);
    statement.run(...values); return [];
  };
  return { subject: new TurnLifecycleService({ sql }), letters: new LettersService({ sql }), sql, ddl, fail() { failNext = true; } };
}
test("turn schema is created once across mark/restore, and recreated on a fresh object lifetime", t => {
  const f = fixture(t);
  f.subject.markTurn("r", "their"); f.subject.restoreTurn("r"); f.subject.markTurn("r", "outside");
  assert.equal(f.ddl.length, 1);
  new TurnLifecycleService({ sql: f.sql }).restoreTurn("r");
  assert.equal(f.ddl.length, 2);
});
test("letter schema is created once across getters, save and delete", t => {
  const f = fixture(t);
  assert.equal(f.letters.letterJob(), null);
  f.letters.saveLetterJob({ promptId: "p", reason: "idle", fromMessageId: "a", toMessageId: "b", summary: null, createdAt: 1 });
  assert.equal(f.letters.letterJob().promptId, "p");
  f.letters.deleteLetterJob("p"); assert.equal(f.letters.letterJob(), null);
  assert.equal(f.ddl.length, 1);
});
test("DDL failure is not memoized as success; next call retries", t => {
  const f = fixture(t);
  f.fail(); assert.throws(() => f.subject.restoreTurn("r"), /synthetic schema failure/);
  f.subject.markTurn("r", "their");
  f.fail(); assert.throws(() => f.letters.letterJob(), /synthetic schema failure/);
  assert.equal(f.letters.letterJob(), null);
  assert.equal(f.ddl.length, 4);
});
