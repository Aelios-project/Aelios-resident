// The saved walk (src/path-cache.ts): real agents/sessions + Node SQLite, synthetic data only. No Worker/network/model.
// Node SQLite cannot report the rows a statement reads, as Cloudflare bills them; these tests count the rows each
// statement returns (a walk returns one row per message it walks) and check the query plans that scan.
// Node 22+: node test/path-cache.mjs
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import v8 from "node:v8";
import vm from "node:vm";
import { build } from "esbuild";
import { Sessions } from "agents/sessions";

const compiled = await build({ stdin: {
  contents: `export { CacheWindowService } from './src/resident/cache-window-service.ts';
    export { historyPathComplete } from './src/history-path.ts';
    export { PATH_CEILING } from './src/path-cache.ts';
    export { WebHistoryService } from './src/resident/web-history-service.ts';`,
  resolveDir: fileURLToPath(new URL("../", import.meta.url)), loader: "ts"
}, bundle: true, platform: "node", format: "esm", write: false, logLevel: "error" });
const { CacheWindowService, historyPathComplete, PATH_CEILING, WebHistoryService } = await import(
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
          log.push({ query, params, rows: rows.length });
          return Object.assign(rows, { rowsWritten: 0 });
        }
        log.push({ query, params, rows: 0 });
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
      return { rows: log.reduce((n, entry) => n + entry.rows, 0), queries: log.map((entry) => entry.query), whole: log.filter(wholeWalk).length, log: [...log] };
    };
  }
  const stale = (id = "") => f_stale(sql, id);
  return { db, sql, log, refuse, open, wake, count, stale };
}

const f_stale = (sql, id) => sql`SELECT 1 FROM res_path_stale WHERE session_id = ${id}`.length === 1;
// A walk of the whole branch: Sessions' own, or ours to the ceiling.
// Ours asks for at most 10,000 rows at a time; a walk back to the saved walk asks for 512.
const wholeWalk = (entry) => /depth < 10000/.test(entry.query) || (/CROSS JOIN/.test(entry.query) && !entry.params?.includes(512));
const sdkWalk = (entry) => /depth < 10000/.test(entry.query);
const savedParts = (f) => f.sql`SELECT walked FROM res_path_part ORDER BY part`.map((row) => row.walked);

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
  assert.equal(f.sql`SELECT count(*) AS n FROM res_path_saved`[0].n, 1, "a walk is saved");
  assert.equal(f.stale(), false);
  await session.addCompaction("first letter", "m0", "m59");
  await session.addCompaction("second letter", "m0", "m119");
  await assertSameAsSessions(f, session, "letters");
  const walkBefore = savedParts(f);
  await session.updateMessage(msg("m10", "rewritten long ago"));
  assert.equal(f.stale(), true, "a rewrite inside the saved walk marks it stale");
  assert.deepEqual(savedParts(f), walkBefore, "the trigger leaves the saved walk itself alone");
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

// d<from>..d<to - 1>, each the child of the one before; d0 is the root.
function bulk(f, from, to, id = "") {
  const insert = f.db.prepare(`INSERT INTO cf_agents_session_messages
    (session_id, id, seq, parent_id, role, content, content_chunks, token_estimate, created_at)
    VALUES (?, ?, ?, ?, 'user', ?, 0, 1, 0)`);
  f.db.exec("BEGIN");
  for (let i = from; i < to; i++) insert.run(id, `d${i}`, i + 1, i ? `d${i - 1}` : null, JSON.stringify(msg(`d${i}`)));
  f.db.exec("COMMIT");
}

// The branch ending at a leaf, root first, from the parent links alone.
function branch(f, leaf, id = "") {
  const parent = new Map(f.db.prepare("SELECT id, parent_id FROM cf_agents_session_messages WHERE session_id = ?").all(id).map((row) => [row.id, row.parent_id]));
  const ids = [];
  for (let at = leaf; at != null; at = parent.get(at)) ids.push(at);
  return ids.reverse();
}

const ids = (rows) => rows.map((row) => row.id);
const range = (from, to) => Array.from({ length: to - from }, (_, i) => `d${from + i}`);

test("hidden legacy overlay rows read as Sessions; past Sessions' 10,000 messages the walk reaches the root", async (t) => {
  const f = fixture(t);
  let { session, control } = await f.wake();
  bulk(f, 0, 9990);
  ({ session, control } = await f.wake());
  const record = await session.addCompaction("letter", "d0", "d9000");
  assert.equal((await control.plan()).complete, true);
  // A stored copy of the overlay, as sessions written before the SDK refused them can hold.
  const insert = f.db.prepare(`INSERT INTO cf_agents_session_messages
    (session_id, id, seq, parent_id, role, content, content_chunks, token_estimate, created_at)
    VALUES ('', ?, ?, ?, 'user', ?, 0, 1, 0)`);
  insert.run(`compaction_${record.id}`, 9991, "d9989", JSON.stringify(msg("legacy")));
  insert.run("d9990", 9992, `compaction_${record.id}`, JSON.stringify(msg("d9990")));
  ({ session, control } = await f.wake());
  await assertSameAsSessions(f, session, "hidden overlay row");
  for (let i = 9991; i < 10_005; i++) {
    insert.run(`d${i}`, i + 2, `d${i - 1}`, JSON.stringify(msg(`d${i}`)));
    assert.equal((await control.plan()).complete, true, `complete at d${i}`);
    const visible = branch(f, `d${i}`).filter((id) => !id.startsWith("compaction_"));
    assert.deepEqual(ids(await session.getHistoryRowStats()), visible, `row stats at d${i}`);
  }
  // Sessions alone stops 10,000 messages back: the root, and with it the letter, is gone.
  assert.equal(historyPathComplete(f.sql, "", "d10004"), false);
  const sdk = await (await f.open()).getRecentHistory(BUDGET);
  assert.equal(sdk.messages.length, 10_000);
  assert.ok(!sdk.messages.some((message) => message.id.startsWith("compaction_")));
  // Here the model gets the letter and what came after it.
  const recent = await session.getRecentHistory(BUDGET);
  assert.deepEqual(ids(recent.messages), [`compaction_${record.id}`, ...range(9001, 10_005)]);
  assert.equal(recent.truncated, false);
  assert.equal(await control.admission(64 * 1024), "fits");
  const woken = await f.wake();
  assert.deepEqual(ids((await woken.session.getRecentHistory(BUDGET)).messages), ids(recent.messages), "the same after a wake");
});

test("a 50,000-message branch is saved across rows; a wake, a turn and a letter read only what is new", async (t) => {
  const f = fixture(t);
  const N = 50_000;
  await f.wake();
  bulk(f, 0, N);
  const { session: first } = await f.wake();
  const record = await first.addCompaction("letter", "d0", `d${N - 101}`);
  const update = await f.count(async () => { await (await f.wake()).session.getRecentHistory(BUDGET); })();
  assert.equal(update.log.filter(wholeWalk).reduce((n, entry) => n + entry.rows, 0), N, "the first wake walks the branch once");
  const parts = savedParts(f);
  assert.ok(parts.length > 1, `${parts.length} rows`);
  for (const part of parts) assert.ok(Buffer.byteLength(part) < 400 * 1024, "each row far below SQLite's 2 MB value limit");
  assert.equal(f.sql`SELECT rows FROM res_path_saved`[0].rows, N - 32);
  const quiet = await f.count(async () => { await (await f.wake()).session.getRecentHistory(BUDGET); })();
  const { session, control } = await f.wake();
  const recent = await session.getRecentHistory(BUDGET);
  assert.deepEqual(ids(recent.messages), [`compaction_${record.id}`, ...range(N - 100, N)]);
  assert.equal(recent.truncated, false);
  const turn = await f.count(async () => {
    await session.appendMessage(msg("her", "hello"));
    await session.getRecentHistory(BUDGET);
    await session.appendMessage(msg("reply", "hi", "assistant"));
    await control.plan();
    await control.fullRecentHistory(BUDGET);
  })();
  for (const [label, cost] of Object.entries({ quiet, turn })) {
    assert.equal(cost.whole, 0, `${label}: no walk of the whole branch`);
    assert.ok(cost.rows <= 600, `${label}: ${cost.rows} rows`);
  }
  // A letter checks the saved walk once against the ids of the branch, then reads the saved walk.
  let admissions;
  const letter = await f.count(async () => {
    admissions = await control.exact(async () => [await control.admission(64 * 1024), await control.admission(0), (await control.recovery()).messages.length]);
  })();
  assert.deepEqual(admissions, ["fits", "fits", 103]);
  const checked = letter.log.filter((entry) => /SELECT id, parent_id AS parent, seq, depth FROM path/.test(entry.query));
  assert.equal(checked.reduce((n, entry) => n + entry.rows, 0), N + 2, "the ids of the branch walked once");
  assert.equal(letter.whole, 0);
});

test("past PATH_CEILING the newest letter stands in for everything before its end, and the next letter can be written", async (t) => {
  const f = fixture(t);
  const N = PATH_CEILING + 200;
  await f.wake();
  bulk(f, 0, N);
  const { session: first } = await f.wake();
  await first.addCompaction("old letter", "d0", "d60000");
  const record = await first.addCompaction("letter", "d0", `d${N - 101}`);
  for (const settings of [{}, { PATH_CACHE: "off" }]) {
    for (let wake = 0; wake < 2; wake++) {
      const { session, control } = await f.wake(settings);
      const recent = await session.getRecentHistory(BUDGET);
      assert.deepEqual(ids(recent.messages), [`compaction_${record.id}`, ...range(N - 100, N)], `${JSON.stringify(settings)}, wake ${wake}`);
      assert.equal(recent.truncated, false);
      assert.deepEqual(ids(await session.getHistoryRowStats()).slice(0, 2), ["d0", `d${N - 101}`], "the letter's first message stands in");
      // The letter starts at the root and covers everything before its end: the view is whole.
      assert.equal((await control.plan()).complete, true);
      assert.equal(await control.admission(0), "fits");
      assert.equal(control.longest(), PATH_CEILING);
    }
  }
  // The next letter starts at the root too (resumeLetterCompaction keeps the first letter's start): it stands in next.
  bulk(f, N, N + 300);
  const { session } = await f.wake();
  const next = await session.addCompaction("next letter", "d0", `d${N + 199}`);
  assert.deepEqual(ids((await session.getRecentHistory(BUDGET)).messages), [`compaction_${next.id}`, ...range(N + 200, N + 300)]);
  // A letter that does not start at the root leaves the messages before it unread: no new letter then.
  const partial = fixture(t);
  await partial.wake();
  bulk(partial, 0, N);
  const late = await (await partial.wake()).session.addCompaction("late letter", "d50", `d${N - 101}`);
  const lateWake = await partial.wake();
  const lateRecent = await lateWake.session.getRecentHistory(BUDGET);
  assert.deepEqual(ids(lateRecent.messages), [`compaction_${late.id}`, ...range(N - 100, N)]);
  assert.equal(lateRecent.truncated, true);
  assert.equal(await lateWake.control.admission(0), "incomplete");
  // With no letter to stand in, the newest messages up to the byte budget, as Sessions does past its limit.
  const bare = fixture(t);
  await bare.wake();
  bulk(bare, 0, N);
  const { session: bareSession, control } = await bare.wake();
  const recent = await bareSession.getRecentHistory(2000);
  assert.equal(recent.truncated, true);
  assert.ok(recent.messages.length > 0 && recent.messages.length < 100);
  assert.equal(recent.messages.at(-1).id, `d${N - 1}`);
  assert.equal((await control.plan()).complete, false);
  assert.equal(await control.admission(0), "incomplete");
});

test("at PATH_CEILING messages, one more and two more: the root is walked while it fits, and saved and fresh walks agree", async (t) => {
  for (const extra of [0, 1, 2]) {
    const f = fixture(t);
    await f.wake();
    bulk(f, 0, PATH_CEILING + extra);
    const { session, control } = await f.wake();
    const rows = ids(await session.getHistoryRowStats());
    assert.equal(rows[0], extra < 2 ? "d0" : "d1", `+${extra}`);
    assert.equal(rows.length, Math.min(PATH_CEILING + extra, PATH_CEILING + 1));
    assert.equal((await control.plan()).complete, extra < 2, `+${extra}`);
    assert.equal((await session.getRecentHistory(BUDGET)).truncated, extra >= 2);
  }
  // Grown one message at a time across the ceiling from a saved walk: the same as a fresh walk each time.
  const f = fixture(t);
  await f.wake();
  bulk(f, 0, PATH_CEILING - 40);
  let { session, control } = await f.wake();
  await session.getHistoryRowStats();
  for (let n = PATH_CEILING - 40; n < PATH_CEILING + 40; n++) {
    bulk(f, n, n + 1);
    const grown = ids(await session.getHistoryRowStats());
    const complete = (await control.plan()).complete;
    if (n % 8 && n !== PATH_CEILING && n !== PATH_CEILING + 1) continue;
    const fresh = await f.wake({ PATH_CACHE: "off" });
    assert.deepEqual(grown, ids(await fresh.session.getHistoryRowStats()), `${n + 1} messages`);
    assert.equal(complete, n + 1 <= PATH_CEILING + 1, `${n + 1} messages`);
  }
});

test("taking back the newest message on a branch cut at PATH_CEILING still lets the letter stand in", async (t) => {
  const f = fixture(t);
  const N = PATH_CEILING + 200;
  await f.wake();
  bulk(f, 0, N);
  const record = await (await f.wake()).session.addCompaction("letter", "d0", `d${N - 101}`);
  const { session, control } = await f.wake();
  await session.getRecentHistory(BUDGET);
  // Fewer than PATH_CEILING + 1 rows are walked now, and the walk was still cut.
  await session.deleteMessages([`d${N - 1}`]);
  const recent = await session.getRecentHistory(BUDGET);
  assert.deepEqual(ids(recent.messages), [`compaction_${record.id}`, ...range(N - 100, N - 1)]);
  assert.equal(recent.truncated, false);
  assert.equal(await control.admission(0), "fits");
  await session.appendMessage(msg("again", "regenerated", "assistant"));
  assert.deepEqual(ids((await session.getRecentHistory(BUDGET)).messages).slice(-2), [`d${N - 2}`, "again"]);
});

test("past 10,000 messages: a fork, a deletion, an orphan and a cycle are walked once, then read from what was saved", async (t) => {
  const N = 12_000;
  const f = fixture(t);
  await f.wake();
  bulk(f, 0, N);
  let { session, control } = await f.wake();
  assert.deepEqual(ids(await session.getHistoryRowStats()), branch(f, `d${N - 1}`));
  // A fork from an old message, then back on the long branch.
  await session.appendMessage(msg("fork"), { parentId: "d500" });
  assert.deepEqual(ids(await session.getHistoryRowStats()), branch(f, "fork"));
  assert.equal((await control.plan()).complete, true);
  await session.appendMessage(msg("back"), { parentId: `d${N - 1}` });
  assert.deepEqual(ids(await session.getHistoryRowStats()), branch(f, "back"));
  // A deletion far back.
  await session.deleteMessages(["d3000"]);
  assert.deepEqual(ids(await session.getHistoryRowStats()), branch(f, "back"));
  assert.equal((await control.plan()).complete, true);
  const cost = (work) => f.count(work)();
  const settled = await cost(async () => { await (await f.wake()).session.getHistoryRowStats(); });
  assert.equal(settled.whole, 0);

  // An orphan: its oldest stored message points at one that is gone. Saved as such, and not walked again.
  const orphan = fixture(t);
  await orphan.wake();
  bulk(orphan, 0, N);
  orphan.sql`UPDATE cf_agents_session_messages SET parent_id = 'gone' WHERE id = 'd0'`;
  ({ session, control } = await orphan.wake());
  assert.deepEqual(ids(await session.getHistoryRowStats()), range(0, N));
  assert.equal((await control.plan()).complete, false);
  for (let i = 0; i < 2; i++) {
    const again = await orphan.count(async () => {
      const woken = await orphan.wake();
      await woken.session.getHistoryRowStats();
      assert.equal((await woken.control.plan()).complete, false);
    })();
    assert.equal(again.whole, 0, "a branch known to miss its root is not walked on every read");
  }
  // The missing message is stored after all: the saved walk is dropped and the branch reaches its root.
  orphan.db.prepare(`INSERT INTO cf_agents_session_messages (session_id, id, seq, parent_id, role, content, content_chunks, token_estimate, created_at)
    VALUES ('', 'gone', 0, NULL, 'user', ?, 0, 1, 0)`).run(JSON.stringify(msg("gone")));
  ({ session, control } = await orphan.wake());
  assert.equal(ids(await session.getHistoryRowStats())[0], "gone");
  assert.equal((await control.plan()).complete, true);

  // A cycle: the walk stops at the first message it reaches again, and is not walked again on the next read.
  const cycle = fixture(t);
  await cycle.wake();
  bulk(cycle, 0, N);
  cycle.sql`UPDATE cf_agents_session_messages SET parent_id = ${`d${N - 1}`} WHERE id = 'd0'`;
  const walked = await cycle.count(async () => {
    ({ session, control } = await cycle.wake());
    assert.deepEqual(ids(await session.getHistoryRowStats()), range(0, N));
    assert.equal((await control.plan()).complete, false);
  })();
  const walkedRows = walked.log.filter(wholeWalk).reduce((n, entry) => n + entry.rows, 0);
  assert.ok(walkedRows <= N + 10_000, `the walk stopped early: ${walkedRows} rows, not ${PATH_CEILING}`);
  const again = await cycle.count(async () => { await (await cycle.wake()).session.getHistoryRowStats(); })();
  assert.equal(again.whole, 0);
});

test("a failed save, and a failed walk, are tried again after five minutes, not on every read nor never", async (t) => {
  const f = fixture(t);
  const { session } = await f.wake();
  await seed(session, 0, 150);
  let now = 1_000_000;
  t.mock.method(Date, "now", () => now);
  const errors = [];
  const error = console.error;
  console.error = (...args) => errors.push(args);
  t.after(() => { console.error = error; });
  // Saving fails: every read walks the whole branch until the retry.
  f.refuse.pattern = /INSERT OR REPLACE INTO res_path_part/;
  const failing = await f.wake();
  await failing.session.getHistoryRowStats();
  f.sql`DELETE FROM res_path_saved`;
  await failing.session.getHistoryRowStats();
  assert.equal(errors.length, 1, "said once");
  f.refuse.pattern = null;
  f.log.length = 0;
  await failing.session.getHistoryRowStats();
  assert.ok(f.log.some(wholeWalk) && !f.log.some((entry) => /INSERT OR REPLACE INTO res_path_part/.test(entry.query)), "not saved yet");
  now += 5 * 60_000;
  await failing.session.getHistoryRowStats();
  assert.equal(f.sql`SELECT count(*) AS n FROM res_path_saved`[0].n, 1, "saved after five minutes");
  // The walk fails: Sessions answers and the reads say 10,000; after five minutes the resident walks again.
  f.refuse.pattern = /CROSS JOIN cf_agents_session_messages am/;
  const broken = await f.wake();
  await broken.session.getHistoryRowStats();
  assert.equal(broken.control.longest(), 10_000);
  f.refuse.pattern = null;
  f.log.length = 0;
  await broken.session.getHistoryRowStats();
  assert.ok(f.log.some(sdkWalk), "Sessions still answers");
  now += 5 * 60_000;
  f.log.length = 0;
  await broken.session.getHistoryRowStats();
  assert.ok(!f.log.some(sdkWalk), "the resident walks again");
  assert.equal(broken.control.longest(), PATH_CEILING);
});

test("a resident past 10,000 messages when it updates recovers on its next wake, with PATH_CACHE on or off", async (t) => {
  const f = fixture(t);
  await f.open();
  // The previous version's single-row walk and its triggers.
  f.db.exec(`CREATE TABLE res_path_walk (session_id TEXT PRIMARY KEY, format INTEGER NOT NULL, leaf_id TEXT NOT NULL,
      max_seq INTEGER NOT NULL, oldest_parent TEXT, walked TEXT NOT NULL);
    CREATE TABLE res_path_stale (session_id TEXT PRIMARY KEY);
    CREATE TRIGGER res_path_walk_update AFTER UPDATE ON cf_agents_session_messages
      WHEN OLD.seq <= (SELECT max_seq FROM res_path_walk WHERE session_id = OLD.session_id)
      BEGIN INSERT OR IGNORE INTO res_path_stale (session_id) VALUES (OLD.session_id); END;
    CREATE TRIGGER res_path_walk_delete AFTER DELETE ON cf_agents_session_messages
      WHEN OLD.seq <= (SELECT max_seq FROM res_path_walk WHERE session_id = OLD.session_id)
      BEGIN INSERT OR IGNORE INTO res_path_stale (session_id) VALUES (OLD.session_id); END;`);
  bulk(f, 0, 12_000);
  f.sql`INSERT INTO res_path_walk VALUES ('', 1, 'd10000', 10001, 'd1999', '[]')`;
  const record = await (await f.open()).addCompaction("letter", "d0", "d11899");
  // Before: Sessions hands the model 10,000 raw messages and no letter.
  const before = await (await f.open()).getRecentHistory(BUDGET);
  assert.equal(before.messages.length, 10_001);
  const expected = [`compaction_${record.id}`, ...range(11_900, 12_000)];
  const off = await f.wake({ PATH_CACHE: "off" });
  f.log.length = 0;
  assert.deepEqual(ids((await off.session.getRecentHistory(BUDGET)).messages), expected, "off");
  assert.equal(await off.control.admission(64 * 1024), "fits");
  assert.ok(!f.log.some((entry) => /res_path_/.test(entry.query)), "off keeps nothing");
  const on = await f.wake();
  assert.deepEqual(ids((await on.session.getRecentHistory(BUDGET)).messages), expected, "on");
  assert.equal(await on.control.admission(64 * 1024), "fits");
  const names = f.sql`SELECT name FROM sqlite_master WHERE name LIKE 'res_path_%' ORDER BY name`.map((row) => row.name);
  assert.deepEqual(names, ["res_path_part", "res_path_saved", "res_path_saved_delete", "res_path_saved_update", "res_path_stale"]);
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
    assert.equal(cost.whole, 0, `${label}: no walk of the whole branch`);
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

test("a cache that fails, a corrupt or older saved row, PATH_CACHE=off, or a walk that fails all read what Sessions reads", async (t) => {
  const f = fixture(t);
  const { session } = await f.wake();
  await seed(session, 0, 150);
  await assertSameAsSessions(f, session, "saved");
  const errors = [];
  const error = console.error;
  console.error = (...args) => errors.push(args);
  t.after(() => { console.error = error; });
  // The trigger cannot be made: every read still answers, walking the whole branch, and says so once.
  f.db.exec("DROP TRIGGER res_path_saved_update");
  f.refuse.pattern = /CREATE TRIGGER/;
  const refused = await f.wake();
  await assertSameAsSessions(f, refused.session, "trigger refused");
  await seed(refused.session, 150, 5);
  await assertSameAsSessions(f, refused.session, "trigger refused, then more said");
  f.log.length = 0;
  await refused.session.getHistoryRowStats();
  assert.ok(f.log.some(wholeWalk) && !f.log.some(sdkWalk), "the resident's own walk, not Sessions'");
  assert.equal(errors.length, 1);
  assert.match(String(errors[0][0]), /path cache/);
  assert.deepEqual(errors[0][1], { error: "Error" }, "only the error's kind is logged");
  f.refuse.pattern = null;
  // A saved row that does not read back, and one of an older shape, are replaced by a whole walk.
  const { session: again } = await f.wake();
  await assertSameAsSessions(f, again, "trigger made again");
  f.sql`UPDATE res_path_part SET walked = ${"[[\"m0\", 1"}`;
  await assertSameAsSessions(f, (await f.wake()).session, "corrupt saved row");
  f.sql`UPDATE res_path_saved SET format = 0`;
  await assertSameAsSessions(f, (await f.wake()).session, "older saved row");
  assert.equal(f.sql`SELECT format FROM res_path_saved`[0].format, 2);
  assert.equal(errors.length, 1);
  // Off: no saved walk is read or written; each read walks the whole branch.
  const off = await f.wake({ PATH_CACHE: "off" });
  f.log.length = 0;
  await assertSameAsSessions(f, off.session, "off");
  assert.ok(!f.log.some((entry) => /res_path_/.test(entry.query)));
  f.log.length = 0;
  await off.session.getHistoryRowStats();
  assert.ok(f.log.some(wholeWalk) && !f.log.some(sdkWalk));
  // The resident's own walk is refused: Sessions answers, and both steps down are said once.
  f.refuse.pattern = /CROSS JOIN cf_agents_session_messages am|SELECT id, parent_id AS parent, seq, depth FROM path/;
  const broken = await f.wake();
  await assertSameAsSessions(f, broken.session, "walk refused");
  f.log.length = 0;
  await broken.session.getHistoryRowStats();
  assert.ok(f.log.some(sdkWalk), "Sessions walked");
  assert.ok(!f.log.some((entry) => /res_path_|SELECT id, summary, from_message_id/.test(entry.query)), "nor the letters read first");
  assert.equal(errors.length, 3);
  f.refuse.pattern = null;
});

test("a trigger lost with a rebuilt message table drops the saved walk before it can be trusted again", async (t) => {
  const f = fixture(t);
  const { session } = await f.wake();
  await seed(session, 0, 150);
  await assertSameAsSessions(f, session, "saved");
  // As if an SDK upgrade rebuilt cf_agents_session_messages: its triggers are gone, the saved row is not.
  f.db.exec("DROP TRIGGER res_path_saved_update; DROP TRIGGER res_path_saved_delete");
  await session.updateMessage(msg("m3", "changed while nothing watched"));
  assert.equal(f.stale(), false);
  const woken = await f.wake();
  await assertSameAsSessions(f, woken.session, "after the rebuild");
  const triggers = f.sql`SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name`.map((row) => row.name);
  assert.deepEqual(triggers, ["res_path_saved_delete", "res_path_saved_update"]);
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
  assert.equal(f.sql`SELECT max_seq FROM res_path_saved`[0].max_seq, 500);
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

test("a letter checks the saved walk against the branch once, and walks it again when they differ", async (t) => {
  const f = fixture(t);
  const { session, control } = await f.wake();
  await seed(session, 0, 150);
  await control.plan();
  const idsWalk = (entry) => /SELECT id, parent_id AS parent, seq, depth FROM path/.test(entry.query);
  f.log.length = 0;
  const admission = await control.exact(async () => [await control.admission(0), await control.admission(0)]);
  assert.deepEqual(admission, ["fits", "fits"]);
  assert.equal(f.log.filter(idsWalk).length, 1, "checked once");
  assert.equal(f.log.filter(wholeWalk).length, 0, "then the saved walk is read");
  f.log.length = 0;
  await control.plan();
  assert.ok(!f.log.some(idsWalk), "ordinary reads do not check");
  // A change no trigger saw: m99 dropped out of the branch while the triggers were gone.
  const errors = [];
  const error = console.error;
  console.error = (...args) => errors.push(args);
  t.after(() => { console.error = error; });
  f.db.exec("DROP TRIGGER res_path_saved_update");
  f.sql`UPDATE cf_agents_session_messages SET parent_id = 'm98' WHERE id = 'm100'`;
  assert.ok((await session.getHistoryRowStats()).some((row) => row.id === "m99"), "the saved walk does not know");
  const stats = await control.exact(() => session.getHistoryRowStats());
  assert.deepEqual(stats, await (await f.open()).getHistoryRowStats());
  assert.ok(!stats.some((row) => row.id === "m99"));
  assert.equal(errors.length, 1);
  assert.match(String(errors[0][0]), /did not match/);
});

test("at 100,000 messages, cold and warm path cache, plan and admission stay well below 80 MiB heap delta", async (t) => {
  v8.setFlagsFromString("--expose_gc");
  const gc = vm.runInNewContext("gc");
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();
    gc();
    return process.memoryUsage().heapUsed;
  };
  const f = fixture(t);
  await f.wake();
  bulk(f, 0, PATH_CEILING);
  await (await f.wake()).session.addCompaction("letter", "d0", `d${PATH_CEILING - 101}`);
  const LIMIT = 80 * 1024 * 1024;
  const mb = (n) => `${(n / (1024 * 1024)).toFixed(2)} MiB`;
  const measure = async (label, work) => {
    const before = await settle();
    const out = await work();
    const rawDelta = process.memoryUsage().heapUsed - before;
    const retainedDelta = (await settle()) - before;
    t.diagnostic(`${label}: rawDelta=${mb(rawDelta)}, retainedDelta=${mb(retainedDelta)}, heap=${mb(process.memoryUsage().heapUsed)}`);
    assert.ok(rawDelta <= LIMIT, `${label} transient heapUsed delta ${mb(rawDelta)} exceeds 80 MiB`);
    assert.ok(retainedDelta <= LIMIT, `${label} retained heapUsed delta ${mb(retainedDelta)} exceeds 80 MiB`);
    return out;
  };
  let cold = await measure("cold path cache", async () => {
    const woken = await f.wake();
    const rows = await woken.session.getHistoryRowStats();
    assert.equal(rows.length, PATH_CEILING);
    return woken;
  });
  await measure("cold plan", async () => {
    assert.equal((await cold.control.plan()).complete, true);
  });
  await measure("cold admission", async () => {
    assert.equal(await cold.control.admission(0), "fits");
  });
  cold = null;
  let warm = await measure("warm path cache", async () => {
    const woken = await f.wake();
    const rows = await woken.session.getHistoryRowStats();
    assert.equal(rows.length, PATH_CEILING);
    return woken;
  });
  await measure("warm plan", async () => {
    assert.equal((await warm.control.plan()).complete, true);
  });
  await measure("warm admission", async () => {
    assert.equal(await warm.control.admission(0), "fits");
  });
  warm = null;
});

test("search past 10,000 messages pages with next across SEARCH_SCAN on the saved branch without re-walking", async (t) => {
  const f = fixture(t);
  const { session: setup } = await f.wake();
  bulk(f, 0, 11_999);
  await setup.updateMessage(msg("d500", "lantern in old archive"));
  await setup.updateMessage(msg("d11500", "lantern in recent turn"));
  await setup.appendMessage(msg("fork", "lantern off-branch"), { parentId: "d500" });
  await setup.appendMessage(msg("d11999", "latest"), { parentId: "d11998" });
  // Save the 12,000-message branch once before waking the search service.
  await (await f.wake()).session.getHistoryRowStats();
  const { session } = await f.wake();
  const web = new WebHistoryService({ sql: f.sql, session: () => session });
  let page1, page2, around;
  const cost = await f.count(async () => {
    page1 = await web.webChatSearch("lantern");
    assert.deepEqual(page1.results.map((r) => r.id), ["d11500"]);
    assert.equal(page1.next, 2001);
    page2 = await web.webChatSearch("lantern", page1.next);
    assert.deepEqual(page2.results.map((r) => r.id), ["d500"]);
    assert.equal(page2.next, null);
    around = await web.webChatAround("d500");
  })();
  assert.equal(around.lines.find((line) => line.hit)?.id, "d500");
  assert.equal(cost.whole, 0, "uses the saved branch walk instead of re-walking all 12,000 messages");
  // Node SQLite logs rows returned per statement (1 match/page from LIKE; PK probes up to SEARCH_SCAN are not billed here).
  const likeQueries = cost.log.filter((entry) => /content LIKE /.test(entry.query));
  assert.deepEqual(likeQueries.map((entry) => entry.rows), [1, 1]);
  const plan = f.db.prepare(
    "EXPLAIN QUERY PLAN SELECT id, seq FROM cf_agents_session_messages WHERE session_id = ? AND id IN (SELECT value FROM json_each(?)) AND (content_chunks > 0 OR content LIKE ? ESCAPE '\\')"
  ).all("", JSON.stringify(["d500"]), "%lantern%").map((row) => row.detail).join("\n");
  assert.match(plan, /SEARCH cf_agents_session_messages USING PRIMARY KEY/);
  assert.doesNotMatch(plan, /SCAN cf_agents_session_messages|TEMP B-TREE/);
});
