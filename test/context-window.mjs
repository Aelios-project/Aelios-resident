// Use the real Sessions SQLite schema. Model replies and the DO storage boundary are fixtures.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Sessions } from "agents/sessions";
import { build } from "esbuild";

const compiled = await build({
  stdin: {
    contents: `export { ContextWindowStore, NewWindowConfirmStore, rowSeq } from './src/context-window.ts';
      export { installEffectiveHistory } from './src/effective-history.ts';
      export { historyPathComplete } from './src/history-path.ts';
      export { LettersService } from './src/resident/letters-service.ts';
      export { ChannelsService } from './src/resident/channels-service.ts';
      export { boxMessages } from './src/kiro-messages.ts';`,
    resolveDir: fileURLToPath(new URL("../", import.meta.url)),
  },
  bundle: true, platform: "node", format: "esm", write: false, logLevel: "error",
  plugins: [{
    name: "mock-messenger-adapters",
    setup(build) {
      // The command tests call ChannelsService directly. Keep its Worker-only adapters out of the Node bundle.
      build.onResolve({ filter: /^@cloudflare\/think\/messengers(\/telegram)?$/ }, ({ path }) => ({ path, namespace: "worker-adapter" }));
      build.onLoad({ filter: /.*/, namespace: "worker-adapter" }, () => ({ contents: `
        const unused = () => { throw new Error('Mock-only command test called a Worker adapter'); };
        export const chatSdkMessenger = unused, defaultChatSdkEvent = unused;
        export default unused;
      ` }));
    },
  }],
});
const {
  ContextWindowStore, NewWindowConfirmStore, rowSeq, installEffectiveHistory,
  historyPathComplete, LettersService, ChannelsService, boxMessages,
} = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].contents).toString("base64")}`);

const budget = 512 * 1024;
const ids = (messages) => messages.map(({ id }) => id);
const message = (id, role = "user", text = id) => ({ id, role, parts: [{ type: "text", text }] });

async function fixture(t, persistent = false) {
  const directory = persistent ? mkdtempSync(join(tmpdir(), "resident-context-window-")) : null;
  const path = directory ? join(directory, "resident.sqlite") : ":memory:";
  let db = new DatabaseSync(path);
  let tx = 0;
  const kv = new Map();
  const state = { forbidPayloads: false };
  const storage = {
    get: async (key) => kv.get(key),
    put: async (key, value) => kv.set(key, value),
    delete: async (key) => kv.delete(key),
    sql: {
      exec(query, ...parameters) {
        if (state.forbidPayloads && /^\s*SELECT/.test(query) && /\b(content|data)\b/.test(query)) {
          throw new Error("Unexpected history payload read");
        }
        const statement = db.prepare(query);
        const args = parameters.map((value) => value instanceof ArrayBuffer ? new Uint8Array(value) : value);
        if (statement.columns().length) return Object.assign(statement.all(...args), { rowsWritten: 0 });
        return Object.assign([], { rowsWritten: Number(statement.run(...args).changes) });
      },
    },
    transactionSync(work) {
      const name = `test_${tx++}`;
      db.exec(`SAVEPOINT ${name}`);
      try {
        const result = work();
        db.exec(`RELEASE ${name}`);
        return result;
      } catch (error) {
        db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
        throw error;
      }
    },
  };
  const sql = (strings, ...args) => storage.sql.exec(strings.join("?"), ...args);
  async function open() {
    const sessions = new Sessions();
    Object.defineProperty(sessions, "lifecycle", { value: { storage, ready: async () => {}, events: { emit() {} } } });
    await sessions.onStart();
    return sessions.session();
  }
  t.after(() => {
    db.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
  const session = await open();
  const windows = new ContextWindowStore(sql);
  function install(handle = session, withSequence = true) {
    return installEffectiveHistory(handle, {
      budget: () => budget,
      startAfter: () => windows.latest(),
      ...(withSequence ? { rowSeq: (id) => rowSeq(sql, handle.sessionId, id) } : {}),
      pathComplete: (id) => id === null
        ? !sql`SELECT 1 FROM cf_agents_session_messages WHERE session_id = ${handle.sessionId} LIMIT 1`.length
        : historyPathComplete(sql, handle.sessionId, id),
    });
  }
  return {
    state, sql, storage, session, windows, install,
    cut: (id) => windows.open(id, rowSeq(sql, session.sessionId, id)),
    async restart() {
      assert.ok(persistent);
      db.close();
      db = new DatabaseSync(path);
      return open();
    },
  };
}

test("a restart preserves ordered window boundaries and each new context excludes older overlays", async (t) => {
  const f = await fixture(t, true);
  const s = f.session;
  const history = f.install();
  assert.equal(f.windows.latest(), null);
  await s.appendMessage(message("old"));
  await s.appendMessage(message("tail", "assistant"));
  const oldLetter = await s.addCompaction("old letter", "old", "old");
  const first = f.cut("tail");

  f.state.forbidPayloads = true;
  assert.deepEqual(await s.getHistory(), []);
  assert.deepEqual(await s.getRecentHistory(budget), { messages: [], truncated: false, totalContentBytes: 0 });
  assert.deepEqual((await history.recovery()).compactions, []);
  f.state.forbidPayloads = false;

  await s.appendMessage(message("next"));
  await s.appendMessage(message("reply", "assistant"));
  assert.deepEqual(ids(await s.getHistory()), ["next", "reply"]);
  assert.deepEqual(ids(await s.getHistory({ newestFirst: true })), ["reply", "next"]);
  assert.deepEqual(await s.getHistory({ leafId: "old" }), []);
  assert.deepEqual(ids((await s.getRecentHistory(1)).messages), ["reply"]);
  assert.deepEqual(ids((await history.fullRecentHistory(budget)).messages), [`compaction_${oldLetter.id}`, "tail", "next", "reply"]);
  assert.equal((await s.getMessage("old")).parts[0].text, "old");
  const second = f.cut("reply");
  const reopened = await f.restart();
  f.install(reopened);
  const durable = new ContextWindowStore(f.sql);
  assert.deepEqual([...durable.list()], [first, second]);
  assert.deepEqual(durable.latest(), second);
  assert.deepEqual(await reopened.getHistory(), []);
  await reopened.appendMessage(message("third"));
  assert.deepEqual(ids(await reopened.getHistory()), ["third"]);
});

test("a missing boundary requires verifiable sequence metadata", async (t) => {
  const f = await fixture(t);
  await f.session.appendMessage(message("old"));
  await f.session.appendMessage(message("deleted"));
  f.cut("deleted");
  await f.session.appendMessage(message("next"));
  await f.session.deleteMessages(["deleted"]);
  const controller = f.install(f.session, false);
  f.state.forbidPayloads = true;
  await assert.rejects(f.session.getHistory(), { code: "metadata" });
  controller.restore();
  f.install();
  f.state.forbidPayloads = false;
  assert.deepEqual(ids(await f.session.getHistory()), ["next"]);
});

test("messenger confirmations are scoped, expiring, and separate from delivery deduplication", async (t) => {
  const f = await fixture(t);
  const confirms = new NewWindowConfirmStore(f.sql);
  const alice = "tg:42";
  const bob = "wecom:bob";
  const at = 123_000;
  const token = confirms.arm(alice, "1", at);
  assert.deepEqual(confirms.inspectMessengerNew(alice, "1", at), { action: "duplicate" });
  assert.deepEqual(confirms.inspectMessengerNew(bob, "1", at), { action: "arm" });
  assert.deepEqual(confirms.inspectMessengerNew(alice, "2", at + 60_000), { action: "confirm", token });
  assert.deepEqual(confirms.inspectMessengerNew(alice, "2", at + 60_001), { action: "arm" });
  confirms.cancel();
  assert.equal(confirms.consumeIfValid(alice, token, "2", at), false);
  assert.deepEqual(confirms.inspectMessengerNew(alice, "1", at), { action: "duplicate" });
  const other = confirms.arm(bob, "1", at);
  assert.deepEqual(confirms.inspectMessengerNew(alice, "1", at), { action: "duplicate" });
  assert.equal(confirms.consumeIfValid(bob, other, "2", at), true);
  assert.equal(confirms.consumeIfValid(bob, other, "2", at), false);
  assert.deepEqual(confirms.inspectMessengerNew(bob, "2", at), { action: "duplicate" });
});

test("commands require distinct messenger messages while the web action opens directly", async (t) => {
  const f = await fixture(t);
  const confirm = new NewWindowConfirmStore(f.sql);
  const key = "wecom:tester";
  let opened = 0;
  let ready = false;
  const channels = new ChannelsService({
    confirmStore: () => confirm,
    canOpenNewWindow: () => ({ status: ready ? "ready" : "empty" }),
    openNewWindow: async (step) => {
      if (step && !confirm.consumeIfValid(step.callerKey, step.token, step.messageId)) return { status: "cancelled" };
      opened++;
      return { status: "opened" };
    },
  });
  const send = (messageId) => channels.command("new", { key, messageId });
  assert.match(await send(), /请求无效/);
  assert.match(await send("empty"), /已是新对话/);
  ready = true;
  assert.match(await send("1"), /再次发送/);
  assert.equal(await send("1"), "");
  await channels.command("start", { key, messageId: "start" });
  assert.equal(await send("1"), "");
  assert.match(await send("2"), /再次发送/);
  assert.match(await send("3"), /已开始新对话/);
  assert.equal(await send("3"), "");
  assert.equal(opened, 1);
  assert.match((await channels.webCommand("new")).text, /已开始新对话/);
  assert.equal(opened, 2);
});

test("new handoff letters and saved-letter recovery fold solely inside the active window", async (t) => {
  const f = await fixture(t, true);
  let session = f.session;
  let history = f.install();
  let writes = 0;
  let folds = 0;
  let idle = "5";
  const makeLetters = () => new LettersService({
    sql: f.sql, storage: f.storage, cfg: () => ({ LETTER_IDLE_MINUTES: idle, LETTER_TOKEN_THRESHOLD: "8001" }),
    timeZone: () => "UTC", currentModel: () => "fake", cacheTtl: () => "5m", activeTurn: () => false,
    hasContextWindow: () => true, session: () => session, historyControl: () => history,
    hydrationByteBudget: () => budget, markFolded: () => { folds++; },
    async saveMessages([prompt]) {
      writes++;
      assert.ok((await session.getHistory()).every(({ id }) => !id.startsWith("old")));
      await session.appendMessage(prompt);
      await session.appendMessage(message(`letter_reply_${writes}`, "assistant", `Saved letter ${writes}`));
      await letters.finishLetter(letters.letterJob(), "completed");
      return { status: "completed" };
    },
  });
  let letters = makeLetters();
  await session.appendMessage(message("old0"));
  await session.appendMessage(message("old1", "assistant"));
  const old = await session.addCompaction("previous window", "old0", "old0");
  f.cut("old1");
  assert.deepEqual(await letters.writeLetter("handoff"), { status: "empty" });
  await f.storage.put("wrote_since_letter", true);
  await letters.idleLetter();
  assert.equal(writes, 0);

  async function exchange(n) {
    await session.appendMessage(message(`q${n}`, "user", `Question ${n}: ${"文".repeat(3900)}`));
    await session.appendMessage(message(`a${n}`, "assistant", `Answer ${n}`));
  }
  for (const n of [1, 2, 3]) await exchange(n);
  assert.deepEqual(await letters.writeLetter("handoff"), { status: "written" });
  for (const n of [4, 5, 6]) await exchange(n);
  // Turned off after the check was planned: it passes without a letter.
  idle = "off";
  await f.storage.put("wrote_since_letter", true);
  await letters.idleLetter();
  assert.equal(writes, 1);
  idle = "5";
  assert.deepEqual(await letters.writeLetter("handoff"), { status: "written" });
  const [original, first, second] = await session.getCompactions();
  assert.equal(original.id, old.id);
  assert.deepEqual([first.fromMessageId, second.fromMessageId], ["q1", "q1"]);
  assert.notEqual(first.toMessageId, second.toMessageId);
  assert.deepEqual(ids(await session.getHistory()).filter((id) => id.startsWith("compaction_")), [`compaction_${second.id}`]);
  assert.deepEqual(ids((await history.fullRecentHistory(budget)).messages).slice(0, 3), [`compaction_${old.id}`, "old1", `compaction_${second.id}`]);

  const [from, to] = (await session.getHistory()).slice(1, 3);
  const interrupted = "letter_interrupted";
  letters.saveLetterJob({ promptId: interrupted, reason: "handoff", fromMessageId: from.id,
    toMessageId: to.id, summary: "Saved before eviction", createdAt: Date.now() });
  await session.appendMessage(message(interrupted));
  await session.appendMessage(message("interrupted_reply", "assistant"));
  session = await f.restart();
  history = f.install(session);
  letters = makeLetters();
  await letters.resumeLetter();
  assert.equal(letters.letterJob(), null);
  assert.equal(await session.getMessage(interrupted), null);
  assert.equal(folds, 3);
  const recovered = (await session.getCompactions()).at(-1);
  assert.equal(recovered.fromMessageId, "q1");
  assert.equal(recovered.toMessageId, to.id);
  assert.deepEqual(ids((await history.fullRecentHistory(budget)).messages).slice(0, 3), [`compaction_${old.id}`, "old1", `compaction_${recovered.id}`]);
});

test("ACP rolls a different mark at the same words in a new window", async () => {
  const messages = [message("user"), message("answer", "assistant")].map(({ role, parts }) => ({ role, content: parts }));
  const legacy = await boxMessages(messages);
  const fresh = await boxMessages(messages, undefined, { markSalt: ":w1" });
  assert.deepEqual(await boxMessages(messages, undefined, { markSalt: "" }), legacy);
  assert.deepEqual(fresh.map(({ mark: _mark, ...message }) => message), legacy.map(({ mark: _mark, ...message }) => message));
  assert.notEqual(fresh[0].mark, legacy[0].mark);
  assert.notEqual(fresh[1].mark, legacy[1].mark);
});
