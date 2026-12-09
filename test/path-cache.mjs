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
  let transactionId = 0;
  const kv = new Map();
  const storage = {
    get: async (key) => kv.get(key),
    put: async (key, value) => { kv.set(key, value); },
    sql: {
      exec(query, ...params) {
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
  async function open() {
    const sessions = new Sessions();
    Object.defineProperty(sessions, "lifecycle", { value: { storage, ready: async () => {}, events: { emit() {} } } });
    await sessions.onStart();
    return sessions.session();
  }
  /** A woken resident: a new Sessions handle and service over the same storage, as after hibernation. */
  async function wake() {
    const session = await open();
    const service = new CacheWindowService({ sql, session: () => session, hydrationByteBudget: () => BUDGET, configureLetters: (s) => s });
    const control = service.historyControl(session);
    return { session, control };
  }
  function count(work) {
    return async () => {
      log.length = 0;
      await work();
      return { rows: log.reduce((n, entry) => n + entry.rows, 0), queries: log.map((entry) => entry.query) };
    };
  }
  return { db, sql, log, open, wake, count };
}

// Overlay messages carry a fresh Date, in Sessions as here.
const same = (messages) => messages.map(({ createdAt, ...message }) => message.id.startsWith("compaction_") ? message : { ...message, createdAt });

async function assertSameAsSessions(f, session, label) {
  const sdk = await f.open();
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
  assert.equal(f.sql`SELECT stale FROM res_path_cache`[0].stale, 0, "a walk is saved");
  await session.addCompaction("first letter", "m0", "m59");
  await session.addCompaction("second letter", "m0", "m119");
  await assertSameAsSessions(f, session, "letters");
  await session.updateMessage(msg("m10", "rewritten long ago"));
  assert.equal(f.sql`SELECT stale FROM res_path_cache`[0].stale, 1, "a rewrite inside the saved walk marks it stale");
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
