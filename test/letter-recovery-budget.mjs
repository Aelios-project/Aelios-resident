// Real agents/sessions + Node SQLite, actual Resident recovery/admission hooks.
// Node 22+: node test/letter-recovery-budget.mjs. No Worker/network/model.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Sessions } from "agents/sessions";

const root = fileURLToPath(new URL("../", import.meta.url));
const msg = (id, role = "user", text = `text:${id}`) => ({ id, role, parts: [{ type: "text", text }] });
const ids = (messages) => messages.map(({ id }) => id);
const errorCode = (code) => (error) => error.code === code;
const B = 128 * 1024;

async function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const kv = new Map();
  const state = { forbidPayloads: false, payloads: [], deletions: [], messageReads: [] };
  let transactionId = 0;
  const storage = {
    get: async (key) => kv.get(key),
    put: async (key, value) => { kv.set(key, value); },
    sql: {
      exec(query, ...params) {
        // Stats compute LENGTH(content) inside WITH RECURSIVE, not a payload
        // SELECT. Deletion's attachment hash/ref metadata is allowed, data not.
        if (/^\s*SELECT/.test(query) && /\b(content|data)\b/.test(query)) {
          state.payloads.push(query);
          if (state.forbidPayloads) throw new Error("Unexpected body/attachment hydration");
        }
        const statement = db.prepare(query);
        const bindings = params.map((value) => value instanceof ArrayBuffer ? new Uint8Array(value) : value);
        return statement.columns().length
          ? Object.assign(statement.all(...bindings), { rowsWritten: 0 })
          : Object.assign([], { rowsWritten: Number(statement.run(...bindings).changes) });
      },
    },
    transactionSync(fn) {
      const name = `test_${transactionId++}`;
      db.exec(`SAVEPOINT ${name}`);
      try { const result = fn(); db.exec(`RELEASE ${name}`); return result; }
      catch (error) { db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`); throw error; }
    },
  };
  const sql = (strings, ...values) => {
    const statement = db.prepare(strings.join("?"));
    return statement.columns().length ? statement.all(...values) : (statement.run(...values), []);
  };
  async function open(id = "default") {
    const sessions = new Sessions();
    Object.defineProperty(sessions, "lifecycle", {
      value: { storage, ready: async () => {}, events: { emit() {} } },
    });
    await sessions.onStart();
    const session = sessions.session(id);
    const getMessage = session.getMessage.bind(session);
    const deleteMessages = session.deleteMessages.bind(session);
    session.getMessage = async (id) => { state.messageReads.push(id); return getMessage(id); };
    session.deleteMessages = async (ids) => { state.deletions.push(ids); return deleteMessages(ids); };
    session.getLatestLeaf = async () => { throw new Error("Must select the leaf by metadata, not hydration"); };
    return session;
  }
  const session = await open();
  const resident = new ResidentHarness(session, sql, B, storage);
  return { db, storage, state, session, resident, open, sql,
    rawIds: (id = session.sessionId) => db.prepare("SELECT id FROM cf_agents_session_messages WHERE session_id = ? ORDER BY seq").all(id).map(({ id: rowId }) => rowId),
    forbid() { state.payloads.length = 0; state.messageReads.length = 0; state.forbidPayloads = true; },
  };
}

async function seed(session) {
  for (let i = 0; i < 4; i++) await session.appendMessage(msg(`m${i}`, i % 2 ? "assistant" : "user"));
}
function job(summary = null, createdAt = Date.now() - 11 * 60_000) {
  return { promptId: "letter_prompt", reason: "handoff", fromMessageId: "m0", toMessageId: "m1", summary, createdAt };
}
async function auxiliary(session, text = "saved answer") {
  await session.appendMessage(msg("letter_prompt", "user", LETTER_PREFIX));
  await session.appendMessage(msg("letter_answer", "assistant", text));
}
async function oversizedTail(session) {
  await session.appendMessage(msg("new_user", "user", "x".repeat(B * 2)));
  await session.appendMessage(msg("new_reply", "assistant", "original reply"));
}
const turn = (messages) => ({ messages, tools: {}, system: "synthetic" });

const compiled = await build({
  stdin: { contents: `
    import { CacheWindowService } from './src/resident/cache-window-service.ts';
    import { TurnLifecycleService } from './src/resident/turn-lifecycle-service.ts';
    import { LettersService } from './src/resident/letters-service.ts';
    export { readAuxiliaryAnswer, removeAuxiliaryTurn } from './src/letter-auxiliary.ts';
    export { LETTER_PREFIX } from './src/prompts.ts';
    export { PATH_CEILING } from './src/path-cache.ts';
    export class ResidentHarness {
      cfg = {}; tz = 'UTC'; liveUser = null;
      constructor(public session, public sql, public hydrationByteBudget, storage) {
        this.cache = new CacheWindowService({
          sql, storage, cfg: () => this.cfg, session: () => this.session,
          hydrationByteBudget: () => this.hydrationByteBudget,
          writingLetter: () => this.letters.writing(),
          hasLetterJob: () => Boolean(this.letters.letterJob()),
        });
        this.letters = new LettersService({
          sql, storage,
          cfg: () => this.cfg,
          timeZone: () => this.tz,
          activeTurn: () => Boolean(this.activeTurn),
          historyControl: (session) => this.cache.historyControl(session),
          session: () => this.session,
          hydrationByteBudget: () => this.hydrationByteBudget,
          markFolded: () => this.cache.setWindow("folded", 1),
          saveMessages: (messages) => this.saveMessages(messages),
          schedule: (...args) => this.schedule(...args),
        });
        this.turn = new TurnLifecycleService({
          sql, storage,
          cfg: () => this.cfg,
          messages: () => this.messages,
          letters: () => this.letters,
          // Only the cache policy's admission is relevant to these fixtures.
          cache: () => ({
            historyControl: () => this.cache.historyControl(),
            windowHistory: (messages) => messages,
            boot: async () => '', letterCache: () => null,
          }),
          getTools: () => ({}),
          models: () => ({ labelTurn() {}, offlineBoxModel: async () => ({}) }),
          mediaLifecycle: () => ({ markBeforeSwapped: async (messages) => messages }),
          stickers: () => ({ startTurn() {}, promptList: () => '' }),
          voiceDesign: () => ({ markDesignTurn() {}, async isRecoveredDesignTurn() { return false; } }),
          voice: () => ({ startTurn() {} }),
          webHistory: () => ({ resetTurn() {}, startDraft() {} }),
          webChat: () => ({ startTurn() {} }),
          tasks: () => ({ startTurn() {} }),
          proactiveCall: () => ({ startTurn() {} }),
        });
      }
      lettersService() { return this.letters; }
      historyControl() { return this.cache.historyControl(); }
      beforeTurn(ctx) { return this.turn.beforeTurn(ctx); }
      get messages() { return this.liveUser ? [this.liveUser] : []; } // Think's live UI messages
      async schedule() { throw new Error('Unexpected recovery poll'); }
      async saveMessages() { throw new Error('Model must not run'); }
    }
  `, loader: "ts", resolveDir: root },
  bundle: true, platform: "node", format: "esm", write: false, logLevel: "error",
});
const { ResidentHarness, LETTER_PREFIX, PATH_CEILING, readAuxiliaryAnswer, removeAuxiliaryTurn } = await import(
  `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].contents).toString("base64")}`
);

test("65536 reserve admits, persisted expired job cleans up after oversized append; bounded ordinary chat continues", async (t) => {
  const f = await fixture(t);
  const { session: s, resident: r } = f;
  await seed(s);
  const control = r.historyControl();
  assert.equal(await control.admission(65536), "fits");
  r.lettersService().saveLetterJob(job()); // actual SQLite-backed Resident job persistence
  await auxiliary(s);
  await oversizedTail(s);
  assert.equal(await control.admission(), "budget");
  f.forbid();
  await assert.rejects(s.getHistory(), errorCode("budget"));
  await r.lettersService().resumeLetter();
  assert.equal(r.lettersService().letterJob(), null, "expired failed job is durably retired");
  assert.equal(r.lettersService().letterState().readWrite().state, "failed");
  assert.deepEqual(f.rawIds(), ["m0", "m1", "m2", "m3", "new_user", "new_reply"]);
  assert.deepEqual(f.state.deletions, [["letter_prompt", "letter_answer"]]);
  assert.deepEqual(f.state.messageReads, []);
  assert.deepEqual(f.state.payloads, []);
  assert.deepEqual(await s.getCompactions(), [], "failed job must not fold original chat");
  f.state.forbidPayloads = false;
  const recent = await s.getRecentHistory(B);
  assert.equal(recent.truncated, true);
  assert.deepEqual(ids(recent.messages), ["new_reply"]);
  const ordinary = [{ role: "user", content: "continue ordinary chat" }];
  assert.deepEqual((await r.beforeTurn(turn(ordinary))).messages, ordinary);
});

test("actual letterTurn failure cleanup escapes guarded answerAfter trap and preserves concurrent originals", async (t) => {
  const f = await fixture(t);
  const { session: s, resident: r } = f;
  await seed(s);
  assert.equal(await r.historyControl().admission(65536), "fits");
  r.saveMessages = async ([prompt]) => {
    assert.equal(r.lettersService().letterJob().promptId, prompt.id, "job persisted BEFORE prompt/model boundary");
    await s.appendMessage(prompt);
    await s.appendMessage(msg("partial", "assistant", "x".repeat(B * 2)));
    await s.appendMessage(msg("concurrent_original"));
    await s.appendMessage(msg("concurrent_reply", "assistant"));
    f.forbid();
    throw new Error("synthetic model boundary failure");
  };
  await assert.rejects(r.lettersService().letterTurn({ fromMessageId: "m0", toMessageId: "m1" }), /letter generation failed/);
  assert.equal(r.lettersService().letterJob(), null);
  assert.equal(r.lettersService().letterState().readWrite().state, "failed");
  assert.deepEqual(f.rawIds(), ["m0", "m1", "m2", "m3", "concurrent_original", "concurrent_reply"]);
  assert.deepEqual(f.state.payloads, []);
});

test("beforeTurn guards actual model letter input, not latest live UI user, and permits ordinary turns with pending job", async (t) => {
  const f = await fixture(t);
  const { session: s, resident: r } = f;
  await seed(s);
  r.historyControl();
  r.lettersService().saveLetterJob(job(null, Date.now()));
  await auxiliary(s);
  await oversizedTail(s);
  f.forbid();
  r.liveUser = { id: "new_user", text: "ordinary live UI message" };
  for (const content of [LETTER_PREFIX, [{ type: "text", text: LETTER_PREFIX }]]) {
    await assert.rejects(r.beforeTurn(turn([{ role: "user", content }, { role: "assistant", content: "tool step" }])), /safe hydration budget/);
  }
  r.liveUser = { id: "letter_prompt", text: LETTER_PREFIX };
  const messages = [{ role: "user", content: "ordinary model turn despite pending UI prompt" }];
  assert.deepEqual((await r.beforeTurn(turn(messages))).messages, messages);
  assert.ok(r.lettersService().letterJob(), "ordinary turn does not discard the pending job");
  assert.deepEqual(f.state.payloads, []);
});

test("saved summary recovery folds metadata-only while concurrent tail remains oversized, then survives reopen/idempotent retry", async (t) => {
  const f = await fixture(t);
  const { session: s, resident: r } = f;
  await seed(s);
  await s.addCompaction("old letter", "m0", "m1");
  const control = r.historyControl();
  assert.equal(await control.admission(65536), "fits");
  const saved = { ...job("saved dated new letter"), fromMessageId: "m2", toMessageId: "m3" };
  r.lettersService().saveLetterJob(saved);
  await auxiliary(s);
  await oversizedTail(s);
  f.forbid();
  assert.equal(await control.admission(), "budget");
  await r.lettersService().resumeLetter();
  assert.equal(r.lettersService().letterJob(), null);
  assert.equal(r.lettersService().letterState().readWrite().state, "written");
  const records = await s.getCompactions();
  assert.equal(records.length, 2);
  assert.equal(records[1].fromMessageId, "m0", "existing letter folded into replacement prefix");
  assert.equal(records[1].toMessageId, "m3");
  assert.equal(records[1].summary, saved.summary);
  assert.equal(await control.admission(), "budget", "recovery did not enlarge the finite budget");
  assert.deepEqual(f.state.messageReads, []);
  assert.deepEqual(f.state.payloads, []);
  assert.deepEqual(f.rawIds(), ["m0", "m1", "m2", "m3", "new_user", "new_reply"]);
  const reopened = new ResidentHarness(await f.open(), f.sql, B, f.storage);
  reopened.lettersService().saveLetterJob(saved); // simulate interruption after add before job deletion
  await reopened.lettersService().resumeLetter();
  assert.equal(reopened.lettersService().letterJob(), null);
  assert.deepEqual(await reopened.session.getCompactions(), records);
  assert.deepEqual(f.state.payloads, []);
});

test("readAuxiliaryAnswer uses raw answer IDs behind an overlay and never reads oversized unrelated rows", async (t) => {
  const f = await fixture(t);
  const s = f.session;
  await s.appendMessage(msg("old_huge", "user", "x".repeat(B * 2)));
  await auxiliary(s);
  await s.appendMessage(msg("answer2", "assistant", "second answer"));
  await oversizedTail(s);
  await s.addCompaction("overlay hiding auxiliary answer", "letter_prompt", "answer2");
  f.resident.historyControl();
  assert.deepEqual(ids(await f.resident.lettersService().answerAfter("letter_prompt")), ["letter_answer", "answer2"]);
  assert.deepEqual(f.state.messageReads, ["letter_answer", "answer2"]);
  f.forbid();
  await f.resident.lettersService().takeOut("letter_prompt");
  assert.deepEqual(f.rawIds(), ["old_huge", "new_user", "new_reply"]);
  assert.deepEqual(f.state.payloads, []);
});

test("aggregate answer bytes are charged BEFORE any getMessage; cleanup needs no body or attachment reads", async (t) => {
  const f = await fixture(t);
  const s = f.session;
  await seed(s);
  await auxiliary(s, "x".repeat(700));
  await s.appendMessage(msg("answer2", "assistant", "y".repeat(700)));
  await s.appendMessage(msg("next_user"));
  await s.appendMessage(msg("next_reply", "assistant"));
  const stats = await s.getHistoryRowStats();
  const cost = stats.filter(({ id }) => ["letter_answer", "answer2"].includes(id)).reduce((n, { bytes }) => n + bytes, 0);
  f.forbid();
  await assert.rejects(readAuxiliaryAnswer(s, "letter_prompt", cost - 1), errorCode("budget"));
  assert.deepEqual(f.state.messageReads, [], "do not read even the first individually-small answer");
  await removeAuxiliaryTurn(s, "letter_prompt");
  assert.deepEqual(f.rawIds(), ["m0", "m1", "m2", "m3", "next_user", "next_reply"]);
  assert.deepEqual(f.state.payloads, []);
});

test("oversized attachment answer is refused by stats but metadata-only cleanup releases just its attachment", async (t) => {
  const f = await fixture(t);
  const s = f.session;
  await seed(s);
  await s.appendMessage(msg("letter_prompt"));
  const image = `data:image/png;base64,${Buffer.alloc(B * 2, 3).toString("base64")}`;
  await s.appendMessage({ id: "attachment_answer", role: "assistant", parts: [{ type: "file", mediaType: "image/png", url: image }] });
  await s.appendMessage(msg("next_user"));
  await s.appendMessage(msg("next_reply", "assistant"));
  assert.ok(f.db.prepare("SELECT count(*) AS n FROM cf_agents_session_attachment_meta").get().n > 0);
  f.forbid();
  await assert.rejects(readAuxiliaryAnswer(s, "letter_prompt", B), errorCode("budget"));
  await removeAuxiliaryTurn(s, "letter_prompt");
  assert.deepEqual(f.rawIds(), ["m0", "m1", "m2", "m3", "next_user", "next_reply"]);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM cf_agents_session_attachment_refs").get().n, 0);
  assert.deepEqual(f.state.messageReads, []);
  assert.deepEqual(f.state.payloads, []);
});

test("finite answer budgets and inclusive exact boundary", async (t) => {
  const f = await fixture(t);
  await auxiliary(f.session);
  const cost = (await f.session.getHistoryRowStats()).find(({ id }) => id === "letter_answer").bytes;
  for (const budget of [Infinity, NaN, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(readAuxiliaryAnswer(f.session, "letter_prompt", budget), errorCode("budget"));
  }
  assert.deepEqual(f.state.messageReads, []);
  assert.deepEqual(ids(await readAuxiliaryAnswer(f.session, "letter_prompt", cost)), ["letter_answer"]);
});

test("off-branch/absent prompt never deletes by id, and an assistant id is never accepted as a prompt", async (t) => {
  const f = await fixture(t);
  const s = f.session;
  await seed(s);
  await auxiliary(s);
  await s.appendMessage(msg("fork_user"), { parentId: "m3" });
  await s.appendMessage(msg("fork_reply", "assistant"));
  const before = f.rawIds();
  f.forbid();
  for (const id of ["letter_prompt", "absent"]) {
    assert.deepEqual(await readAuxiliaryAnswer(s, id, B), []);
    await removeAuxiliaryTurn(s, id);
  }
  await assert.rejects(readAuxiliaryAnswer(s, "fork_reply", B), errorCode("metadata"));
  await assert.rejects(removeAuxiliaryTurn(s, "fork_reply"), errorCode("metadata"));
  assert.deepEqual(f.state.deletions, []);
  assert.deepEqual(f.rawIds(), before);
  assert.deepEqual(f.state.payloads, []);
});

test("past the 10,000 messages Sessions walks, recovery still reaches the root and cleanup reads no bodies", async (t) => {
  const f = await fixture(t);
  const insert = f.db.prepare(`INSERT INTO cf_agents_session_messages
    (session_id, id, seq, parent_id, role, content, content_chunks, token_estimate, created_at)
    VALUES (?, ?, ?, ?, 'user', ?, 0, 1, 0)`);
  f.db.exec("BEGIN");
  for (let i = 0; i < 10002; i++) insert.run("deep", `d${i}`, i + 1, i ? `d${i - 1}` : null, JSON.stringify(msg(`d${i}`)));
  f.db.exec("COMMIT");
  const s = await f.open("deep");
  const r = new ResidentHarness(s, f.sql, B, f.storage);
  await auxiliary(s);
  await s.appendMessage(msg("next_user"));
  await s.appendMessage(msg("next_reply", "assistant"));
  f.forbid();
  const view = await r.historyControl().recovery();
  assert.equal(view.messages[0].id, "d0", "the walk reaches the first message");
  assert.equal(view.messages.length, 10_006);
  await removeAuxiliaryTurn(s, "letter_prompt");
  assert.deepEqual(f.state.deletions, [["letter_prompt", "letter_answer"]]);
  const rows = await s.getHistoryRowStats();
  assert.deepEqual(ids(rows).slice(-2), ["next_user", "next_reply"]);
  assert.deepEqual(f.state.payloads, []);
});

test("a saved letter on a branch past the 10,000 messages Sessions walks is folded, not retired", async (t) => {
  const f = await fixture(t);
  const insert = f.db.prepare(`INSERT INTO cf_agents_session_messages
    (session_id, id, seq, parent_id, role, content, content_chunks, token_estimate, created_at)
    VALUES (?, ?, ?, ?, 'user', ?, 0, 1, 0)`);
  f.db.exec("BEGIN");
  for (let i = 0; i < 10002; i++) insert.run("deep", `d${i}`, i + 1, i ? `d${i - 1}` : null, JSON.stringify(msg(`d${i}`)));
  f.db.exec("COMMIT");
  const s = await f.open("deep");
  const r = new ResidentHarness(s, f.sql, B, f.storage);
  await auxiliary(s);
  r.lettersService().saveLetterJob({ ...job("[Handoff letter]\nsaved"), fromMessageId: "d0", toMessageId: "d9990" });
  f.forbid();
  await r.lettersService().resumeLetter();
  assert.equal(r.lettersService().letterJob(), null);
  assert.equal(r.lettersService().letterState().readWrite().state, "written");
  assert.deepEqual((await s.getCompactions()).map(({ fromMessageId, toMessageId }) => [fromMessageId, toMessageId]), [["d0", "d9990"]]);
  assert.deepEqual(f.state.deletions, [["letter_prompt", "letter_answer"]]);
  assert.deepEqual(f.state.payloads, []);
  f.state.forbidPayloads = false;
  const recent = await s.getRecentHistory(B);
  assert.equal(recent.messages[0].id.startsWith("compaction_"), true, "the model gets the letter, not the first raw messages");
  assert.deepEqual(ids(recent.messages.slice(1)), ["d9991", "d9992", "d9993", "d9994", "d9995", "d9996", "d9997", "d9998", "d9999", "d10000", "d10001"]);
});

// A branch of `count` messages d0..d<count - 1> in session "deep", folded by one letter up to d<letterTo>.
async function deepBranch(f, count, letterTo) {
  const insert = f.db.prepare(`INSERT INTO cf_agents_session_messages
    (session_id, id, seq, parent_id, role, content, content_chunks, token_estimate, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, 1, 0)`);
  f.db.exec("BEGIN");
  for (let i = 0; i < count; i++) {
    const role = i % 2 ? "assistant" : "user";
    insert.run("deep", `d${i}`, i + 1, i ? `d${i - 1}` : null, role, JSON.stringify(msg(`d${i}`, role, `${i} ${"字".repeat(200)}`)));
  }
  f.db.exec("COMMIT");
  const s = await f.open("deep");
  await s.addCompaction("[Handoff letter]\nthe first", "d0", `d${letterTo}`);
  const r = new ResidentHarness(s, f.sql, 32 * 1024 * 1024, f.storage);
  r.cfg = { LETTER_TOKEN_THRESHOLD: "1000" };
  r.schedule = async () => ({ id: "poll" });
  const folded = [];
  const setWindow = r.cache.setWindow.bind(r.cache);
  r.cache.setWindow = (key, value) => { folded.push([key, value]); return setWindow(key, value); };
  // The letter turn: the model answers the prompt and the response hook keeps the letter, as Think runs it.
  r.saveMessages = async ([prompt]) => {
    await s.appendMessage(prompt);
    await s.appendMessage(msg(`${prompt.id}_reply`, "assistant", "the second letter"));
    await r.lettersService().finishLetter(r.lettersService().letterJob(), "completed");
    return { status: "completed" };
  };
  return { s, r, folded };
}

for (const [count, letterTo] of [[12_000, 10_999], [PATH_CEILING + 200, PATH_CEILING + 100]]) {
  test(`explicit writeLetter at ${count} messages writes end to end: admission, range from d0, cleanup, markFolded, untruncated recent`, async (t) => {
    const f = await fixture(t);
    const { s, r, folded } = await deepBranch(f, count, letterTo);
    assert.deepEqual(await r.lettersService().writeLetter("handoff"), { status: "written" });
    const [first, second] = await s.getCompactions();
    const to = Number(second.toMessageId.slice(1));
    assert.equal(second.fromMessageId, "d0", "the new letter starts where the first did, at the root");
    assert.ok(to > letterTo && to < count - 1, second.toMessageId);
    assert.equal(second.summary.includes("the second letter"), true);
    assert.notEqual(first.id, second.id);
    assert.ok(folded.some(([key, value]) => key === "folded" && value === 1), "markFolded");
    assert.equal(r.lettersService().letterJob(), null);
    assert.equal(r.lettersService().letterState().readWrite().state, "written");
    assert.ok(!f.rawIds(s.sessionId).some((id) => id.startsWith("letter_")), "the letter turn left the conversation");
    const recent = await s.getRecentHistory(32 * 1024 * 1024);
    assert.equal(recent.truncated, false);
    assert.deepEqual(ids(recent.messages)[0], `compaction_${second.id}`);
    assert.equal(recent.messages[1].id, `d${to + 1}`);
    assert.equal(recent.messages.at(-1).id, `d${count - 1}`);
  });

  test(`Think's overflow compaction at ${count} messages skips without hydrating or calling saveMessages`, async (t) => {
    const f = await fixture(t);
    const { s, r } = await deepBranch(f, count, letterTo);
    const logs = [];
    const log = console.log;
    console.log = (...args) => logs.push(args);
    t.after(() => { console.log = log; });
    s.onCompactionError = function () { return this; };
    let saved = 0;
    r.saveMessages = async () => { saved++; throw new Error("compact must not call saveMessages"); };
    r.lettersService().configureSession(s);
    f.forbid();
    assert.equal(await s.compact(`d${count - 1}`), null);
    assert.equal(await s.compact(), null);
    assert.equal(saved, 0);
    assert.deepEqual(f.state.payloads, []);
    assert.equal((await s.getCompactions()).length, 1);
    assert.equal(r.lettersService().letterJob(), null);
    assert.equal(logs.filter(([line]) => /skipping Think overflow compaction/.test(line)).length, 2);
  });
}

test("compact skips incomplete branches and unavailable PathCache without hydration, while short complete branches keep original compact", async (t) => {
  const f = await fixture(t);
  const s = f.session;
  let refuseWalk = false;
  const r = new ResidentHarness(s, (strings, ...values) => {
    if (refuseWalk && /SELECT id, parent_id AS parent, seq, depth FROM path/.test(strings.join("?"))) throw new Error("walk boom");
    return f.sql(strings, ...values);
  }, 32 * 1024 * 1024, f.storage);
  const logs = [];
  const log = console.log;
  console.log = (...args) => logs.push(args);
  t.after(() => { console.log = log; });
  for (let i = 0; i < 60; i++) {
    await s.appendMessage(msg(`m${i}`, i % 2 ? "assistant" : "user", `${i} ${"字".repeat(200)}`));
  }
  await s.importMessage(msg("orphan"), { parentId: "missing_root", createdAt: 0 });
  s.onCompactionError = function () { return this; };
  let saved = 0;
  r.saveMessages = async ([prompt]) => {
    saved++;
    await s.appendMessage(prompt);
    await s.appendMessage(msg(`${prompt.id}_reply`, "assistant", "short branch letter"));
    await r.lettersService().finishLetter(r.lettersService().letterJob(), "completed");
    return { status: "completed" };
  };
  r.lettersService().configureSession(s);
  f.forbid();
  assert.equal(await s.compact("orphan"), null);
  // Broken PathCache (SQLite walk fails): compact fails closed with no SDK hydration.
  const errors = [];
  const errLog = console.error;
  console.error = (...args) => errors.push(args);
  t.after(() => { console.error = errLog; });
  refuseWalk = true;
  assert.equal(await s.compact("m59"), null);
  refuseWalk = false;
  assert.ok(errors.some(([line]) => /the walk failed/.test(String(line))));
  assert.deepEqual(f.state.payloads, []);
  assert.equal(saved, 0);
  // Short complete branch (with PathCache healthy on a fresh session, plus cycle guard check): original compact runs as before.
  const s2 = await f.open("short");
  const r2 = new ResidentHarness(s2, f.sql, 32 * 1024 * 1024, f.storage);
  for (let i = 0; i < 60; i++) {
    await s2.appendMessage(msg(`s${i}`, i % 2 ? "assistant" : "user", `${i} ${"字".repeat(200)}`));
  }
  r2.saveMessages = async ([prompt]) => {
    saved++;
    await s2.appendMessage(prompt);
    await s2.appendMessage(msg(`${prompt.id}_reply`, "assistant", "short branch letter"));
    await r2.lettersService().finishLetter(r2.lettersService().letterJob(), "completed");
    return { status: "completed" };
  };
  s2.onCompactionError = function () { return this; };
  r2.lettersService().configureSession(s2);
  f.state.forbidPayloads = false;
  const compacted = await s2.compact("s59");
  assert.equal(saved, 1);
  assert.equal(compacted?.fromMessageId, "s0");
  assert.ok(compacted?.summary.includes("short branch letter"));
  assert.equal((await s2.getCompactions()).length, 1);
  // A cycle on a short branch is incomplete and skipped without hydration.
  f.db.prepare("UPDATE cf_agents_session_messages SET parent_id = 's5' WHERE session_id = 'short' AND id = 's0'").run();
  f.forbid();
  assert.equal(await s2.compact("s5"), null);
  assert.deepEqual(f.state.payloads, []);
  assert.equal(saved, 1);
  assert.ok(logs.some(([line]) => /skipping Think overflow compaction/.test(line)));
});

test("an idle check that finds too little to write does not check the saved walk against the branch", async (t) => {
  const f = await fixture(t);
  await seed(f.session);
  const r = f.resident;
  r.cfg = { LETTER_TOKEN_THRESHOLD: "100000" };
  let scoped = 0;
  const control = r.historyControl();
  const exact = control.exact;
  control.exact = async (work) => { scoped++; return exact(work); };
  assert.deepEqual(await r.lettersService().writeLetter("idle"), { status: "empty" });
  assert.equal(scoped, 0);
});

test("every read a letter makes runs in the exact scope, including a response hook replayed after a restart", async (t) => {
  const f = await fixture(t);
  await seed(f.session);
  const r = f.resident;
  const control = r.historyControl();
  let inside = 0;
  const seen = [];
  const exact = control.exact;
  control.exact = async (work) => { inside++; try { return await exact(work); } finally { inside--; } };
  for (const name of ["admission", "recovery"]) {
    const original = control[name];
    control[name] = async (...args) => { seen.push([name, inside > 0]); return original(...args); };
  }
  for (const name of ["getHistoryRowStats", "addCompaction"]) {
    const original = f.session[name].bind(f.session);
    f.session[name] = async (...args) => { seen.push([name, inside > 0]); return original(...args); };
  }
  // Admission, then the model turn, which the harness refuses.
  await r.lettersService().writeLetter("handoff");
  // The response hook, replayed after a restart with the letter answered.
  await auxiliary(f.session, "the letter");
  r.lettersService().saveLetterJob(job(null, Date.now()));
  await r.lettersService().finishLetter(r.lettersService().letterJob(), "completed");
  // The saved letter folded: the snapshot taken and checked again right before addCompaction.
  await r.lettersService().resumeLetter();
  const names = new Set(seen.map(([name]) => name));
  for (const name of ["admission", "recovery", "getHistoryRowStats", "addCompaction"]) assert.ok(names.has(name), `${name} was read`);
  assert.deepEqual(seen.filter(([, scoped]) => !scoped), [], "no read outside the exact scope");
  assert.equal(r.lettersService().letterState().readWrite().state, "written");
});

test("recovery snapshot exposes IDs only, raw ordered membership, and no fit prerequisite", async (t) => {
  const f = await fixture(t);
  const s = f.session;
  await seed(s);
  const record = await s.addCompaction("prior", "m0", "m1");
  await oversizedTail(s);
  const c = f.resident.historyControl();
  f.forbid();
  assert.equal(await c.admission(), "budget");
  const view = await c.recovery();
  assert.deepEqual(view.messages, [{ id: `compaction_${record.id}` }, { id: "m2" }, { id: "m3" }, { id: "new_user" }, { id: "new_reply" }]);
  assert.deepEqual(view.compactions, [record]);
  assert.equal(view.containsRange("m0", "m3"), true, "hidden raw endpoints remain usable");
  assert.equal(view.containsRange("m1", "m1"), true);
  for (const [from, to] of [["m3", "m0"], ["missing", "m3"], ["m0", `compaction_${record.id}`]]) {
    assert.equal(view.containsRange(from, to), false);
  }
  await view.assertCurrent();
  assert.deepEqual(f.state.payloads, []);
});

for (const change of ["leaf", "record", "stats"]) {
  test(`recovery assertCurrent rejects moving ${change} metadata before commit`, async (t) => {
    const f = await fixture(t);
    const s = f.session;
    await seed(s);
    await s.addCompaction("old", "m0", "m1");
    const view = await f.resident.historyControl().recovery();
    if (change === "leaf") await s.appendMessage(msg("fork"), { parentId: "m0" });
    if (change === "record") f.db.prepare("UPDATE cf_agents_session_compactions SET summary = 'new'").run();
    if (change === "stats") f.db.prepare("UPDATE cf_agents_session_messages SET token_estimate = token_estimate + 1 WHERE id = 'm0'").run();
    f.forbid();
    await assert.rejects(view.assertCurrent(), errorCode("changed"));
    assert.deepEqual(f.state.payloads, []);
  });
}

for (const operation of ["read", "remove"]) {
  test(`auxiliary ${operation} rejects a leaf move during metadata preflight`, async (t) => {
    const f = await fixture(t);
    const s = f.session;
    await seed(s);
    await auxiliary(s);
    const original = s.getHistoryRowStats.bind(s);
    let moved = false;
    s.getHistoryRowStats = async (...args) => {
      const rows = await original(...args);
      if (!moved) { moved = true; await s.appendMessage(msg("fork"), { parentId: "m3" }); }
      return rows;
    };
    f.forbid();
    await assert.rejects(operation === "read" ? readAuxiliaryAnswer(s, "letter_prompt", B) : removeAuxiliaryTurn(s, "letter_prompt"), errorCode("changed"));
    assert.deepEqual(f.state.deletions, []);
    assert.deepEqual(f.state.messageReads, []);
    assert.deepEqual(f.state.payloads, []);
  });
}

test("actual saved-summary callback refuses a missing/reversed/off-branch range without native add", async (t) => {
  const f = await fixture(t);
  const s = f.session;
  await seed(s);
  const r = f.resident;
  await s.appendMessage(msg("off_branch"), { parentId: "m1" });
  await s.appendMessage(msg("active_tail"), { parentId: "m3" });
  for (const endpoints of [
    { fromMessageId: "m3", toMessageId: "m0" },
    { fromMessageId: "missing", toMessageId: "m3" },
    { fromMessageId: "m0", toMessageId: "off_branch" },
  ]) {
    r.lettersService().saveLetterJob({ ...job("saved"), ...endpoints });
    f.forbid();
    await assert.rejects(r.lettersService().resumeLetter(), /selected branch/);
    assert.ok(r.lettersService().letterJob(), "invalid range remains retryable, never falsely written");
    assert.deepEqual(await s.getCompactions(), []);
  }
  assert.deepEqual(f.state.payloads, []);
});

test("actual saved-summary callback checks snapshot currency immediately before native add", async (t) => {
  const f = await fixture(t);
  const { session: s, resident: r } = f;
  await seed(s);
  r.lettersService().saveLetterJob(job("saved summary"));
  const c = r.historyControl();
  const recovery = c.recovery.bind(c);
  c.recovery = async () => {
    const view = await recovery();
    await s.appendMessage(msg("moved_after_snapshot"));
    return view;
  };
  f.forbid();
  await assert.rejects(r.lettersService().resumeLetter(), errorCode("changed"));
  assert.ok(r.lettersService().letterJob(), "failed commit guard leaves saved letter retryable");
  assert.deepEqual(await s.getCompactions(), []);
  assert.deepEqual(f.state.payloads, []);
});

test("auxiliary read rejects metadata that moves during bounded answer hydration", async (t) => {
  const f = await fixture(t);
  const s = f.session;
  await auxiliary(s);
  const getMessage = s.getMessage.bind(s);
  s.getMessage = async (id) => {
    const answer = await getMessage(id);
    await s.appendMessage(msg("new_user"));
    return answer;
  };
  await assert.rejects(readAuxiliaryAnswer(s, "letter_prompt", B), errorCode("changed"));
  assert.deepEqual(f.state.messageReads, ["letter_answer"]);
  assert.deepEqual(f.state.deletions, []);
});

test("recovery commit refuses a leaf that moved after its snapshot, without any body read", async (t) => {
  const f = await fixture(t);
  const s = f.session;
  await seed(s);
  const view = await f.resident.historyControl().recovery();
  await s.appendMessage(msg("moved"));
  f.forbid();
  await assert.rejects(view.assertCurrent(), errorCode("changed"));
  assert.deepEqual(f.state.payloads, []);
});

test("SDK compact bypasses public getHistory guard: recovery must never call it as a metadata substitute", async (t) => {
  const f = await fixture(t);
  const s = f.session;
  await seed(s);
  await oversizedTail(s);
  f.resident.historyControl();
  await assert.rejects(s.getHistory(), errorCode("budget"));
  s.onCompaction(async () => null);
  f.forbid();
  // Installed SDK uses core.getHistory before invoking onCompaction. This
  // control proves a public guard alone is NOT a compact() hydration barrier.
  await assert.rejects(s.compact(), /Unexpected body\/attachment hydration/);
  assert.ok(f.state.payloads.length > 0);
});
