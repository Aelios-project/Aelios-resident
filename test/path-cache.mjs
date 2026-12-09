// The saved walk (src/path-cache.ts): real agents/sessions + Node SQLite, synthetic data only. No Worker/network/model.
// Node SQLite cannot report the rows a statement reads, as Cloudflare bills them; these tests count the rows each
// statement returns (a walk returns one row per message it walks) and check the query plans that scan.
// Node 22+: node test/path-cache.mjs
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Sessions } from "agents/sessions";

const compiled = await build({ stdin: {
  contents: `export { CacheWindowService } from './src/resident/cache-window-service.ts';
    export { historyPathComplete } from './src/history-path.ts';`,
  resolveDir: fileURLToPath(new URL("../", import.meta.url)), loader: "ts"
}, bundle: true, platform: "node", format: "esm", write: false, logLevel: "error" });
const { CacheWindowService, historyPathComplete } = await import(
  `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].contents).toString("base64")}`
);

const BUDGET = 32 * 1024 * 1024;
const msg = (id, text = `text:${id}`, role = "user") => ({ id, role, parts: [{ type: "text", text }] });

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const log = [];
  // A query matching this is refused, as a Durable Object's SQLite can refuse a statement.
  const refuse = { pattern: null };
  let transactionId = 0;
  const kv = new Map();
  const storage = {
    get: async (key) => kv.get(key),
    put: async (key, value) => { kv.set(key, value); },
    sql: {
      exec(query, ...params) {
        if (refuse.pattern?.test(query)) throw new Error("SQLITE_AUTH: not authorized");
        const statement = db.prepare(query);
        const bindings = params.map((value) => value instanceof ArrayBuffer ? new Uint8Array(value) : value);
        if (statement.columns().length) {
          const rows = statement.all(...bindings);
          log.push({ query, rows: rows.length });
          return Object.assign(rows, { rowsWritten: 0 });
        }
        log.push({ query, rows: 0 });
        return Object.assign([], { rowsWritten: Number(statement.run(...bindings).changes) });
      },
    },
    transactionSync(fn) {
      const name = `test_${transactionId++}`;
      db.exec(`SAVEPOINT ${name}`);
      try { const result = fn(); db.exec(`RELEASE ${name}`); return result; }
      catch (error) { db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`); throw error; }
    },
  };
  const sql = (strings, ...values) => storage.sql.exec(strings.join("?"), ...values);
  async function open(id) {
    const sessions = new Sessions();
    Object.defineProperty(sessions, "lifecycle", { value: { storage, ready: async () => {}, events: { emit() {} } } });
    await sessions.onStart();
    return sessions.session(id);
  }
  /** A woken resident: a new Sessions handle and service over the same storage, as after hibernation. */
  async function wake(settings = {}, id) {
    const session = await open(id);
    const service = new CacheWindowService({
      sql, session: () => session, hydrationByteBudget: () => BUDGET, configureLetters: (s) => s, cfg: () => settings
    });
    const control = service.historyControl(session);
    return { session, control, service };
  }
  function count(work) {
    return async () => {
      log.length = 0;
      await work();
      return { rows: log.reduce((n, entry) => n + entry.rows, 0), queries: log.map((entry) => entry.query) };
    };
  }
  const stale = (id = "") => f_stale(sql, id);
  return { db, sql, log, refuse, open, wake, count, stale };
}

const f_stale = (sql, id) => sql`SELECT 1 FROM res_path_stale WHERE session_id = ${id}`.length === 1;

// Overlay messages carry a fresh Date, in Sessions as here.
const same = (messages) => messages.map(({ createdAt, ...message }) => message.id.startsWith("compaction_") ? message : { ...message, createdAt });

async function assertSameAsSessions(f, session, label) {
  const sdk = await f.open(session.sessionId);
  assert.deepEqual(await session.getHistoryRowStats(), await sdk.getHistoryRowStats(), `${label}: row stats`);
  assert.deepEqual(same(await session.getHistory()), same(await sdk.getHistory()), `${label}: history`);
  assert.deepEqual(same(await session.getHistory({ newestFirst: true })), same(await sdk.getHistory({ newestFirst: true })), `${label}: newest first`);
  for (const budget of [1, 2000, BUDGET]) {
    const [ours, theirs] = [await session.getRecentHistory(budget), await sdk.getRecentHistory(budget)];
    assert.deepEqual({ ...ours, messages: same(ours.messages) }, { ...theirs, messages: same(theirs.messages) }, `${label}: recent ${budget}`);
  }
}

async function seed(session, from, count, size = 40) {
  for (let i = from; i < from + count; i++) {
    await session.appendMessage(msg(`m${i}`, `${i} ${"x".repeat(size + (i % 5) * 30)}`, i % 2 ? "assistant" : "user"));
  }
}

test("the saved walk answers exactly as Sessions does through appends, rewrites, deletions, branches and letters", async (t) => {
  const f = fixture(t);
  const { session } = await f.wake();
  await assertSameAsSessions(f, session, "empty");
  await seed(session, 0, 120);
  // A message stored in continuation rows, and one pointing at an attachment.
  await session.appendMessage(msg("big", "y".repeat(1_700_000)));
  await session.appendMessage({ id: "pic", role: "user", parts: [{ type: "file", mediaType: "image/png", url: `data:image/png;base64,${Buffer.alloc(3000, 1).toString("base64")}` }] });
  await seed(session, 120, 100);
  await assertSameAsSessions(f, session, "appended");
  assert.equal(f.sql`SELECT count(*) AS n FROM res_path_walk`[0].n, 1, "a walk is saved");
  assert.equal(f.stale(), false);
  await session.addCompaction("first letter", "m0", "m59");
  await session.addCompaction("second letter", "m0", "m119");
  await assertSameAsSessions(f, session, "letters");
  const walkBefore = f.sql`SELECT walked FROM res_path_walk`[0].walked;
  await session.updateMessage(msg("m10", "rewritten long ago"));
  assert.equal(f.stale(), true, "a rewrite inside the saved walk marks it stale");
  assert.equal(f.sql`SELECT walked FROM res_path_walk`[0].walked, walkBefore, "the trigger leaves the saved walk itself alone");
  await assertSameAsSessions(f, session, "old message rewritten");
  await seed(session, 220, 80);
  await session.deleteMessages(["m30", "m31"]);
  await assertSameAsSessions(f, session, "old messages deleted");
  await session.deleteMessages(["m299"]);
  await session.updateMessage(msg("m298", "the newest reply, rewritten", "assistant"));
  await assertSameAsSessions(f, session, "newest message taken back");
  await session.appendMessage(msg("fork", "a branch from long ago"), { parentId: "m50" });
  await assertSameAsSessions(f, session, "branch from an old message");
  assert.deepEqual((await session.getHistoryRowStats("m297")).map((row) => row.id), (await (await f.open()).getHistoryRowStats("m297")).map((row) => row.id));
  await session.appendMessage(msg("back", "and back on the long branch"), { parentId: "m297" });
  await seed(session, 300, 70);
  await assertSameAsSessions(f, session, "back on the long branch");
  const woken = await f.wake();
  await assertSameAsSessions(f, woken.session, "after a wake");
  await woken.session.clearMessages();
  await assertSameAsSessions(f, woken.session, "cleared");
});

test("hidden legacy overlay rows, the 10,000-row walk limit and completeness match Sessions", async (t) => {
  const f = fixture(t);
  let { session, control } = await f.wake();
  await session.appendMessage(msg("d0"));
  const insert = f.db.prepare(`INSERT INTO cf_agents_session_messages
    (session_id, id, seq, parent_id, role, content, content_chunks, token_estimate, created_at)
    VALUES ('', ?, ?, ?, 'user', ?, 0, 1, 0)`);
  f.db.exec("BEGIN");
  for (let i = 1; i < 9990; i++) insert.run(`d${i}`, i + 1, `d${i - 1}`, JSON.stringify(msg(`d${i}`)));
  f.db.exec("COMMIT");
  ({ session, control } = await f.wake());
  const record = await session.addCompaction("letter", "d0", "d9000");
  assert.equal((await control.plan()).complete, true);
  // A stored copy of the overlay, as sessions written before the SDK refused them can hold.
  insert.run(`compaction_${record.id}`, 9991, "d9989", JSON.stringify(msg("legacy")));
  insert.run("d9990", 9992, `compaction_${record.id}`, JSON.stringify(msg("d9990")));
  ({ session, control } = await f.wake());
  await assertSameAsSessions(f, session, "hidden overlay row");
  for (let i = 9991; i < 10_005; i++) {
    insert.run(`d${i}`, i + 2, `d${i - 1}`, JSON.stringify(msg(`d${i}`)));
    const plan = await control.plan();
    assert.equal(plan.complete, historyPathComplete(f.sql, "", `d${i}`), `complete at d${i}`);
    assert.deepEqual(await session.getHistoryRowStats(), await (await f.open()).getHistoryRowStats(), `row stats at d${i}`);
  }
  assert.equal((await control.plan()).complete, false, "past the walk limit");
  await assertSameAsSessions(f, session, "past the walk limit");
});

async function longConversation(f, count) {
  const { session } = await f.wake();
  await seed(session, 0, count);
  // Letters folded everything but the newest 100 messages.
  for (const end of [count / 4, count / 2, count - 101]) await session.addCompaction(`letter to m${end}`, "m0", `m${end}`);
  // The first wake after the update walks the branch once and saves it.
  await (await f.wake()).session.getRecentHistory(BUDGET);
}

async function costs(count) {
  const t = { after: () => {} };
  const f = fixture(t);
  await longConversation(f, count);
  // A quiet wake: Think hydrates the conversation; the woken callback then finds nothing to do.
  const quiet = await f.count(async () => {
    const { session } = await f.wake();
    await session.getRecentHistory(BUDGET);
  })();
  // One turn: her message and the reply, then the reads a turn and the web page make.
  const { session, control } = await f.wake();
  await session.getRecentHistory(BUDGET);
  const turn = await f.count(async () => {
    await session.appendMessage(msg("her", "hello"));
    await session.getRecentHistory(BUDGET);
    await session.appendMessage(msg("reply", "hi", "assistant"));
    await control.plan();
    await control.fullRecentHistory(BUDGET);
  })();
  // Sessions on its own, for comparison: one quiet wake with no saved walk.
  const before = await f.count(async () => { await (await f.open()).getRecentHistory(BUDGET); })();
  f.db.close();
  return { quiet, turn, before };
}

test("a quiet wake and a turn read a fixed number of rows, not one per message in the conversation", async () => {
  const BOUND = 600;
  const small = await costs(2000);
  const large = await costs(4000);
  for (const [label, cost] of Object.entries({ "quiet wake": small.quiet, turn: small.turn, "quiet wake, twice as long": large.quiet, "turn, twice as long": large.turn })) {
    assert.ok(cost.rows <= BOUND, `${label}: ${cost.rows} rows`);
    assert.ok(!cost.queries.some((query) => /depth < 10000/.test(query)), `${label}: no walk of the whole branch`);
  }
  assert.ok(Math.abs(large.quiet.rows - small.quiet.rows) <= 10, `quiet wake does not grow: ${small.quiet.rows} → ${large.quiet.rows}`);
  assert.ok(Math.abs(large.turn.rows - small.turn.rows) <= 10, `turn does not grow: ${small.turn.rows} → ${large.turn.rows}`);
  // The same wake without the saved walk returns a row per message, and doubles with the conversation.
  assert.ok(small.before.rows >= 2000 && large.before.rows >= 4000, `Sessions alone: ${small.before.rows}, ${large.before.rows}`);
});

test("finding the newest message on a wake uses the seq index instead of reading every message", async (t) => {
  const f = fixture(t);
  await longConversation(f, 200);
  const plan = f.db.prepare("EXPLAIN QUERY PLAN SELECT id, seq FROM cf_agents_session_messages WHERE session_id = ? ORDER BY seq DESC LIMIT 1")
    .all("").map((row) => row.detail).join("\n");
  assert.match(plan, /res_session_messages_seq/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
});

test("a cache that fails, a corrupt or older saved row, or PATH_CACHE=off all read what Sessions reads", async (t) => {
  const f = fixture(t);
  const { session } = await f.wake();
  await seed(session, 0, 150);
  await assertSameAsSessions(f, session, "saved");
  const errors = [];
  const error = console.error;
  console.error = (...args) => errors.push(args);
  t.after(() => { console.error = error; });
  // The trigger cannot be made: every read still answers, through Sessions, and says so once.
  f.db.exec("DROP TRIGGER res_path_walk_update");
  f.refuse.pattern = /CREATE TRIGGER/;
  const refused = await f.wake();
  await assertSameAsSessions(f, refused.session, "trigger refused");
  await seed(refused.session, 150, 5);
  await assertSameAsSessions(f, refused.session, "trigger refused, then more said");
  assert.equal(errors.length, 1);
  assert.match(String(errors[0][0]), /path cache/);
  assert.deepEqual(errors[0][1], { error: "Error" }, "only the error's kind is logged");
  f.refuse.pattern = null;
  // A saved row that does not read back, and one of an older shape, are replaced by a whole walk.
  const { session: again } = await f.wake();
  await assertSameAsSessions(f, again, "trigger made again");
  f.sql`UPDATE res_path_walk SET walked = ${"[[\"m0\", 1"}`;
  await assertSameAsSessions(f, (await f.wake()).session, "corrupt saved row");
  f.sql`UPDATE res_path_walk SET format = 0`;
  await assertSameAsSessions(f, (await f.wake()).session, "older saved row");
  assert.equal(f.sql`SELECT format FROM res_path_walk`[0].format, 1);
  assert.equal(errors.length, 1);
  // Off: no saved walk is read or written.
  const off = await f.wake({ PATH_CACHE: "off" });
  f.log.length = 0;
  await assertSameAsSessions(f, off.session, "off");
  assert.ok(!f.log.some((entry) => /res_path_/.test(entry.query)));
});

test("a trigger lost with a rebuilt message table drops the saved walk before it can be trusted again", async (t) => {
  const f = fixture(t);
  const { session } = await f.wake();
  await seed(session, 0, 150);
  await assertSameAsSessions(f, session, "saved");
  // As if an SDK upgrade rebuilt cf_agents_session_messages: its triggers are gone, the saved row is not.
  f.db.exec("DROP TRIGGER res_path_walk_update; DROP TRIGGER res_path_walk_delete");
  await session.updateMessage(msg("m3", "changed while nothing watched"));
  assert.equal(f.stale(), false);
  const woken = await f.wake();
  await assertSameAsSessions(f, woken.session, "after the rebuild");
  const triggers = f.sql`SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name`.map((row) => row.name);
  assert.deepEqual(triggers, ["res_path_walk_delete", "res_path_walk_update"]);
});

test("the trigger watches every saved message even when an older one carries a larger seq", async (t) => {
  const f = fixture(t);
  let { session } = await f.wake();
  await session.appendMessage(msg("d0"));
  const insert = f.db.prepare(`INSERT INTO cf_agents_session_messages
    (session_id, id, seq, parent_id, role, content, content_chunks, token_estimate, created_at)
    VALUES ('', ?, ?, ?, 'user', ?, 0, 1, 0)`);
  // d5 was imported with a seq above its descendants'.
  for (let i = 1; i < 100; i++) insert.run(`d${i}`, i === 5 ? 500 : i === 99 ? 501 : i + 1, `d${i - 1}`, JSON.stringify(msg(`d${i}`)));
  ({ session } = await f.wake());
  await assertSameAsSessions(f, session, "saved");
  assert.equal(f.sql`SELECT max_seq FROM res_path_walk`[0].max_seq, 500);
  await session.updateMessage(msg("d5", "rewritten"));
  assert.equal(f.stale(), true);
  await assertSameAsSessions(f, session, "rewritten");
});

test("two sessions keep their own walks; a picture turned into text and a rolled-back transaction read as Sessions", async (t) => {
  const f = fixture(t);
  const a = await f.wake({}, "a");
  const b = await f.wake({}, "b");
  await seed(a.session, 0, 120);
  await b.session.appendMessage({ id: "p", role: "user", parts: [{ type: "text", text: "look" }, { type: "file", mediaType: "image/png", url: `data:image/png;base64,${Buffer.alloc(4000, 2).toString("base64")}` }] });
  for (let i = 0; i < 100; i++) await b.session.appendMessage(msg(`b${i}`));
  await assertSameAsSessions(f, a.session, "a");
  await assertSameAsSessions(f, b.session, "b");
  // The picture is swapped for its description, as when a provider refuses it.
  await b.session.updateMessage({ id: "p", role: "user", parts: [{ type: "text", text: "look" }, { type: "text", text: "[图片：一只猫]" }] });
  assert.equal(f.stale("b"), true);
  assert.equal(f.stale("a"), false, "the other session's walk stays good");
  await assertSameAsSessions(f, b.session, "picture turned into text");
  await assertSameAsSessions(f, a.session, "a, untouched");
  // Messages said and a walk saved inside a transaction that is then rolled back.
  f.db.exec("SAVEPOINT outer_work");
  await seed(a.session, 120, 80);
  await a.session.getHistoryRowStats();
  f.db.exec("ROLLBACK TO outer_work; RELEASE outer_work");
  await assertSameAsSessions(f, a.session, "rolled back");
  await assertSameAsSessions(f, (await f.wake({}, "a")).session, "rolled back, after a wake");
});

test("a letter checks and folds the branch through Sessions itself, not the saved walk", async (t) => {
  const f = fixture(t);
  const { session, control } = await f.wake();
  await seed(session, 0, 150);
  await control.plan();
  f.log.length = 0;
  const admission = await control.exact(() => control.admission(0));
  assert.equal(admission, "fits");
  assert.ok(!f.log.some((entry) => /res_path_/.test(entry.query)), "no saved walk read");
  assert.ok(f.log.some((entry) => /depth < 10000/.test(entry.query)), "Sessions walked the branch");
  f.log.length = 0;
  await control.plan();
  assert.ok(f.log.some((entry) => /res_path_/.test(entry.query)), "ordinary reads use the saved walk again");
});
