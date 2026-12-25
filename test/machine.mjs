// The paired machine's store (src/machine.ts) on Node's SQLite: pairing, one machine, revoke = 401, offline refused,
// claims that come back the same, per-thread order, receipts that replay, asks kept and resolved, lapsed leases.
// Run: node test/machine.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join(realpathSync("node_modules/.cache"), "machine-"));
let machine, cloud;
try {
  await build({ entryPoints: ["src/machine.ts", "src/cloud-tasks.ts"], bundle: true, platform: "node", format: "esm", outdir: dir, outExtension: { ".js": ".mjs" }, logLevel: "error" });
  machine = await import(pathToFileURL(join(dir, "machine.mjs")).href);
  cloud = await import(pathToFileURL(join(dir, "cloud-tasks.mjs")).href);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

function fixture() {
  const db = new DatabaseSync(":memory:");
  const sql = (strings, ...values) => {
    const statement = db.prepare(strings.join("?"));
    return /^\s*SELECT/i.test(strings[0]) ? statement.all(...values) : (statement.run(...values), []);
  };
  const atomic = (fn) => { db.exec("BEGIN IMMEDIATE"); try { const out = fn(); db.exec("COMMIT"); return out; } catch (error) { db.exec("ROLLBACK"); throw error; } };
  const tasks = new cloud.TaskStore(sql);
  const store = new machine.MachineStore(sql, tasks, atomic);
  const add = (kind = "job", follows) => {
    const added = tasks.add({ title: "Synthetic", job: `${kind} text`, execution: "machine", follows: follows?.id, direct: kind === "say" });
    store.enqueue(added.task, kind, added.task.job);
    return added.task;
  };
  return { db, tasks, store, add };
}
const code = (status, name) => (error) => error instanceof machine.MachineError && error.status === status && (!name || error.code === name);
async function paired() {
  const f = fixture();
  const { code: pc } = await f.store.code();
  const { token, runnerId } = await f.store.register({ label: "VPS", code: pc }, false);
  await f.store.heartbeat(token);
  return { ...f, token, runnerId };
}
const final = (work, extra = {}) => ({ receiptId: `${work.workId}:final`, workId: work.workId, token: work.token, type: "final", status: "done", summary: "ok", ...extra });

await test("pairing: a code works once and only before it expires; one machine at a time; the web key needs none", async () => {
  const f = fixture();
  await assert.rejects(f.store.register({ label: "x" }, false), code(403, "BAD_CODE"));
  const { code: pc } = await f.store.code();
  const first = await f.store.register({ label: "VPS", code: pc }, false);
  assert.match(first.token, /^rr_[0-9a-f]{64}$/);
  assert.equal(first.protocol, "aelios-runner/1");
  await assert.rejects(f.store.register({ label: "x", code: pc }, false), code(403, "BAD_CODE"), "used up");
  await assert.rejects(f.store.register({ label: "x" }, true), code(409, "MACHINE_EXISTS"));
  assert.ok(!JSON.stringify(f.store.status()).includes(first.token));
  assert.ok(!JSON.stringify(f.db.prepare("SELECT * FROM res_machine").all()).includes(first.token), "only its hash is kept");
  const late = await f.store.code();
  const now = Date.now;
  try { Date.now = () => now() + 11 * 60_000; f.store.revoke(); await assert.rejects(f.store.register({ code: late.code }, false), code(403, "BAD_CODE")); }
  finally { Date.now = now; }
});

await test("revoked: every call answers 401; unfinished work is said so on its cards", async () => {
  const f = await paired();
  const claimed = f.add(), queued = f.add("job");
  // Two threads: the first one is claimed, the other waits.
  await f.store.poll(f.token, { claimKey: "ck_aaaaaaaa", accept: ["job"] });
  f.store.revoke(f.runnerId);
  for (const call of [() => f.store.heartbeat(f.token), () => f.store.poll(f.token, { claimKey: "ck_bbbbbbbb" }), () => f.store.receipt(f.token, {})]) await assert.rejects(call(), code(401, "UNAUTHORIZED"));
  assert.equal(f.tasks.get(claimed.id).status, "needs_you", "the claimed one is unconfirmed");
  assert.equal(f.tasks.get(queued.id).status, "failed", "the one never taken did not run");
});

await test("offline: sending is refused at once, nothing is queued", async () => {
  const f = await paired();
  const now = Date.now;
  try {
    Date.now = () => now() + 5 * 60_000;
    const added = f.tasks.add({ title: "x", job: "y", execution: "machine" });
    assert.throws(() => f.store.enqueue(added.task, "job", "y"), (error) => error.code === "MACHINE_OFFLINE" && /离线/.test(error.message));
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM res_machine_work").get().n, 0);
  } finally { Date.now = now; }
  const none = fixture();
  assert.throws(() => none.store.enqueue(none.tasks.add({ title: "x", job: "y" }).task, "job", "y"), (error) => error.code === "NO_MACHINE");
});

await test("poll: the same claimKey gets the same work; a thread's messages go in order; accept is honoured", async () => {
  const f = await paired();
  const job = f.add("job");
  const mail = f.add("mail", f.tasks.get(job.id));
  const { work } = await f.store.poll(f.token, { claimKey: "ck_11111111", accept: ["job", "say", "mail", "cancel"] });
  assert.deepEqual([work.kind, work.thread, work.text], ["job", job.root, "job text"]);
  assert.deepEqual((await f.store.poll(f.token, { claimKey: "ck_11111111" })).work, work, "an answer lost on the way is handed again");
  const busy = await f.store.poll(f.token, { claimKey: "ck_22222222", accept: ["say", "mail", "cancel"] });
  assert.equal(busy.work.workId !== work.workId && busy.work.kind, "mail");
  assert.equal(busy.work.thread, job.root);
  const other = f.add("job");
  assert.deepEqual((await f.store.poll(f.token, { claimKey: "ck_33333333", accept: ["say"] })).work, null, "a job is not handed to a busy runner");
  assert.equal((await f.store.poll(f.token, { claimKey: "ck_44444444", accept: ["job"] })).work.thread, other.root);
  assert.ok(mail);
});

await test("receipts: replay is a duplicate, other content is a conflict, a wrong token or the runner's own token is refused", async () => {
  const f = await paired();
  const task = f.add();
  const { work } = await f.store.poll(f.token, { claimKey: "ck_55555555" });
  await assert.rejects(f.store.receipt(f.token, { ...final(work), token: "wt_wrong" }), code(409, "INVALID_TOKEN"));
  await assert.rejects(f.store.receipt(f.token, { ...final(work), receiptId: "x" }), code(400, "INVALID_RECEIPT"));
  await assert.rejects(f.store.receipt(f.token, { ...final(work), cwd: "/etc" }), code(400, "INVALID_RECEIPT"), "no field the protocol does not name");
  await assert.rejects(f.store.receipt(f.token, final(work, { summary: `leak ${f.token}` })), code(400, "INVALID_RECEIPT"));
  await assert.rejects(f.store.receipt(f.token, final(work, { status: "needs_you" })), code(400, "INVALID_RECEIPT"), "needs_you needs an ask");
  await assert.rejects(f.store.receipt(f.token, final(work, { summary: "字".repeat(4001) })), code(400, "INVALID_RECEIPT"));
  const started = await f.store.receipt(f.token, { receiptId: `${work.workId}:started`, workId: work.workId, token: work.token, type: "started", sessionId: "sess-1" });
  assert.deepEqual(started, { ok: true });
  assert.equal(f.tasks.get(task.id).status, "working");
  const done = await f.store.receipt(f.token, final(work, { summary: "the thread's own words" }));
  assert.equal(done.finished.task.id, task.id);
  assert.deepEqual([f.tasks.get(task.id).status, f.tasks.get(task.id).summary], ["done", "the thread's own words"]);
  assert.deepEqual(await f.store.receipt(f.token, final(work, { summary: "the thread's own words" })), { ok: true, duplicate: true });
  await assert.rejects(f.store.receipt(f.token, final(work, { summary: "other" })), code(409, "RECEIPT_CONFLICT"));
});

await test("an ask makes the thread wait for them and is kept; resolve clears it", async () => {
  const f = await paired();
  const task = f.add();
  const { work } = await f.store.poll(f.token, { claimKey: "ck_66666666" });
  await f.store.receipt(f.token, final(work, { status: "needs_you", summary: "我需要你定一下。", ask: { key: "q:1", question: "先做哪一个？", options: ["A", "B"] } }));
  const asked = f.tasks.get(task.id);
  assert.equal(asked.status, "needs_you");
  assert.equal(f.tasks.card(asked).waiting, true);
  assert.deepEqual(asked.choices, ["A", "B"]);
  assert.match(asked.summary, /先做哪一个？/);
  assert.deepEqual(f.store.asks(task.root), [{ key: "q:1", question: "先做哪一个？", options: ["A", "B"], recommend: "" }]);
  const say = f.add("say", asked);
  const next = (await f.store.poll(f.token, { claimKey: "ck_77777777" })).work;
  assert.equal(next.kind, "say");
  assert.equal(next.interrupt, true);
  await f.store.receipt(f.token, final(next, { resolve: ["q:1"] }));
  assert.deepEqual(f.store.asks(task.root), []);
  assert.equal(f.tasks.get(say.id).status, "done");
  assert.equal(f.tasks.threads()[0].waiting, false);
});

await test("a lapsed lease is unconfirmed, asked about, never handed out again; a late final still settles it", async () => {
  const f = await paired();
  const task = f.add();
  const { work } = await f.store.poll(f.token, { claimKey: "ck_88888888" });
  const now = Date.now;
  try {
    Date.now = () => now() + 6 * 60_000;
    f.store.expire();
    // A failure the owner opens (reason "interrupted"), not a question.
    assert.equal(f.tasks.get(task.id).status, "failed");
    assert.equal(f.tasks.get(task.id).reason, "interrupted");
    assert.deepEqual(f.store.asks(task.root), []);
    assert.deepEqual((await f.store.poll(f.token, { claimKey: "ck_99999999" })).work, null);
    // The runner does not know the server's lease ask, so its final carries no resolve for it.
    const late = await f.store.receipt(f.token, final(work));
    assert.equal(late.finished.task.status, "done");
    assert.deepEqual(f.store.asks(task.root), []);
  } finally { Date.now = now; }
});

await test("an answered ask leaves the list at once, only that task's; the runner may still resolve it later", async () => {
  const f = await paired();
  const task = f.add();
  const { work } = await f.store.poll(f.token, { claimKey: "ck_77777777" });
  await f.store.receipt(f.token, final(work, { status: "needs_you", ask: { key: "q1", question: "Which?" } }));
  assert.equal(f.store.asked(task.root, task.id), true);
  assert.equal(f.store.answered(task.root, "t_other"), false, "another task's answer changes nothing");
  assert.equal(f.store.answered(task.root, task.id), true);
  assert.deepEqual(f.store.allAsks(), []);
  assert.equal(f.store.answered(task.root), false, "nothing left to clear");
});

await test("a failed final with reason interrupted is accepted", async () => {
  const f = await paired();
  const task = f.add();
  const { work } = await f.store.poll(f.token, { claimKey: "ck_66666666" });
  await f.store.receipt(f.token, final(work, { status: "failed", reason: "interrupted", summary: "The runner was stopped." }));
  assert.equal(f.tasks.get(task.id).reason, "interrupted");
  assert.deepEqual(f.store.asks(task.root), []);
});

await test("readMachineJson: over 16 KB is a 413, not JSON is a 400", async () => {
  const req = (body) => new Request("https://x/runner/v1/receipt", { method: "POST", body });
  await assert.rejects(machine.readMachineJson(req("x".repeat(16 * 1024 + 1))), code(413, "BODY_TOO_LARGE"));
  await assert.rejects(machine.readMachineJson(req("not json")), code(400, "INVALID_JSON"));
  assert.deepEqual(await machine.readMachineJson(req('{"a":1}')), { a: 1 });
});

await test("the record left for the resident is a note, fenced, and short", () => {
  const f = fixture();
  const { task } = f.tasks.add({ title: "T", job: "j", execution: "machine" });
  f.tasks.result(task.id, { status: "done", summary: ">>> " + "字".repeat(1000), links: [] });
  const note = machine.machineRecord(f.tasks.get(task.id));
  assert.ok(note.startsWith("(Not from them"));
  assert.ok(note.length < 900);
  assert.equal(note.match(/>>>/g).length, 1, "the thread's words cannot close the fence");
});

await test("stopped: a cancelled receipt stops the task, the cancel work's own receipt changes no task, a notice is kept", async () => {
  const f = await paired();
  const job = f.add("job");
  const { work } = await f.store.poll(f.token, { claimKey: "ck_aaaaaaaa" });
  f.store.enqueue(job, "cancel", "");
  const { work: stop } = await f.store.poll(f.token, { claimKey: "ck_bbbbbbbb", accept: ["cancel"] });
  assert.equal(stop.kind, "cancel");
  // The order to stop is done; the turn it stops is not.
  const cancelDone = await f.store.receipt(f.token, final(stop));
  assert.equal(cancelDone.finished, undefined);
  assert.equal(f.tasks.get(job.id).status, "working");
  const stopped = await f.store.receipt(f.token, final(work, { status: "cancelled", summary: "Stopped.", notice: { text: "found two config files", fyi: true } }));
  assert.equal(stopped.finished.status, "stopped");
  assert.equal(f.tasks.get(job.id).status, "stopped");
  assert.deepEqual(f.store.notes().map((n) => n.text), ["found two config files"]);
});

await test("old finished work takes its receipts and notes with it", async () => {
  const f = await paired();
  const first = f.add("job");
  const { work } = await f.store.poll(f.token, { claimKey: "ck_cccccccc" });
  await f.store.receipt(f.token, final(work, { notice: { text: "n", fyi: true } }));
  const now = Date.now;
  try {
    Date.now = () => now() + 8 * 86_400_000;
    await f.store.heartbeat(f.token);
    f.add("job");
  } finally { Date.now = now; }
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM res_machine_receipts WHERE work_id = ?").get(work.workId).n, 0);
  assert.deepEqual(f.store.notes(), []);
  assert.ok(first);
});

await test("the heartbeat renames the machine, refuses unknown fields; files ride on work and are fetched only by the machine that holds it", async () => {
  const f = await paired();
  await f.store.heartbeat(f.token, { plugin: "kiro", busy: null, label: "Work Laptop" });
  assert.equal(f.store.status().machine.label, "Work Laptop");
  await f.store.heartbeat(f.token, { plugin: "kiro" });
  assert.equal(f.store.status().machine.label, "Work Laptop", "no label sent: the name stays");
  await assert.rejects(f.store.heartbeat(f.token, { cwd: "/" }), code(400, "INVALID_HEARTBEAT"));
  const key = "a".repeat(32);
  const added = f.tasks.add({ title: "Synthetic", job: "look", execution: "machine", direct: true });
  assert.throws(() => f.store.enqueue(added.task, "say", "look", Array(5).fill({ key, name: "a.txt", type: "text/plain", size: 1 })), code(400, "TOO_MANY_ATTACHMENTS"), "never more than the runner reads");
  f.store.enqueue(added.task, "say", "look", [{ key, name: "notes.pdf", type: "application/pdf", size: 10 }]);
  const { work } = await f.store.poll(f.token, { claimKey: "ck_attachments" });
  assert.deepEqual(work.attachments, [{ key, name: "notes.pdf", type: "application/pdf", size: 10 }]);
  assert.equal((await f.store.workFile(f.token, { workId: work.workId, key })).name, "notes.pdf");
  await assert.rejects(f.store.workFile(f.token, { workId: work.workId, key: "b".repeat(32) }), code(404, "UNKNOWN_FILE"));
  await assert.rejects(f.store.workFile(f.token, { workId: "w_other", key }), code(404, "UNKNOWN_FILE"));
});

await test("a failed final may carry a reason code, stored on the task; any other final with one, or an unknown code, is refused", async () => {
  const f = await paired();
  const task = f.add("job");
  const { work } = await f.store.poll(f.token, { claimKey: "ck_reasons1" });
  await assert.rejects(f.store.receipt(f.token, final(work, { status: "failed", reason: "because" })), code(400, "INVALID_RECEIPT"));
  await assert.rejects(f.store.receipt(f.token, final(work, { status: "done", reason: "error" })), code(400, "INVALID_RECEIPT"));
  await f.store.receipt(f.token, final(work, { status: "failed", summary: "Not signed in.", reason: "needs_login" }));
  assert.equal(f.tasks.get(task.id).status, "failed");
  assert.equal(f.tasks.get(task.id).reason, "needs_login");
  const again = f.add("job");
  const { work: next } = await f.store.poll(f.token, { claimKey: "ck_reasons2" });
  await f.store.receipt(f.token, final(next, { status: "failed", summary: "Broke." }));
  assert.equal(f.tasks.get(again.id).reason, "", "an old runner sends none");
});

await test("progress: a working thread's last steps are kept, strictly checked, replaced each time, and gone with the final", async () => {
  const f = await paired();
  const task = f.add("job");
  const { work } = await f.store.poll(f.token, { claimKey: "ck_progress1" });
  const steps = [{ kind: "read", title: "read src/parser.js" }, { kind: "run", title: "ran npm test" }];
  assert.deepEqual(await f.store.progress(f.token, { workId: work.workId, token: work.token, steps }), { ok: true });
  assert.deepEqual(f.store.steps.last(task.root), steps);
  assert.deepEqual(f.store.steps.last(task.root, 1), [steps[1]], "newest last");
  const more = [...steps, { kind: "edit", title: "edited 2 files" }];
  await f.store.progress(f.token, { workId: work.workId, token: work.token, steps: more });
  assert.equal(f.store.steps.last(task.root).length, 3, "replaced, not added to");
  const bad = (body, name) => assert.rejects(f.store.progress(f.token, { workId: work.workId, token: work.token, steps, ...body }), code(name === 409 ? 409 : 400));
  await bad({ extra: 1 });
  await bad({ steps: [{ kind: "sudo", title: "x" }] });
  await bad({ steps: [{ kind: "read", title: "x".repeat(201) }] });
  await bad({ steps: [{ kind: "read", title: "x", output: "secret" }] });
  await bad({ steps: Array.from({ length: 11 }, () => steps[0]) });
  await bad({ steps: [{ kind: "read", title: `leaks ${f.token}` }] });
  await assert.rejects(f.store.progress(f.token, { workId: work.workId, token: "wt_wrong", steps }), code(409, "INVALID_TOKEN"));
  await assert.rejects(f.store.progress("rr_" + "0".repeat(64), { workId: work.workId, token: work.token, steps }), code(401));
  assert.equal(f.store.steps.last(task.root).length, 3, "refused ones changed nothing");
  await f.store.receipt(f.token, final(work));
  assert.deepEqual(f.store.steps.last(task.root), [], "the turn is over");
  assert.deepEqual(await f.store.progress(f.token, { workId: work.workId, token: work.token, steps }), { ok: true, ignored: true });
  assert.deepEqual(f.store.steps.last(task.root), [], "a late one is not shown");
});

await test("progress writes nothing the web page shows; the quiet tag takes them", async () => {
  const f = await paired();
  const task = f.add("job");
  const { work } = await f.store.poll(f.token, { claimKey: "ck_quiet001" });
  const shown = [];
  const loud = (strings, ...values) => {
    const statement = f.db.prepare(strings.join("?"));
    if (!/^\s*SELECT/i.test(strings[0])) shown.push(strings.join("?"));
    return /^\s*SELECT/i.test(strings[0]) ? statement.all(...values) : (statement.run(...values), []);
  };
  const quiet = (strings, ...values) => { const st = f.db.prepare(strings.join("?")); return /^\s*SELECT/i.test(strings[0]) ? st.all(...values) : (st.run(...values), []); };
  const atomic = (fn) => { f.db.exec("BEGIN IMMEDIATE"); try { const out = fn(); f.db.exec("COMMIT"); return out; } catch (error) { f.db.exec("ROLLBACK"); throw error; } };
  const store = new machine.MachineStore(loud, f.tasks, atomic, quiet);
  shown.length = 0;
  const steps = [{ kind: "read", title: "read a.js" }];
  await store.progress(f.token, { workId: work.workId, token: work.token, steps });
  await store.progress(f.token, { workId: work.workId, token: work.token, steps });
  assert.deepEqual(shown, [], "a step every few seconds must not change what the page reads");
  assert.deepEqual(store.steps.last(task.root), steps);
});

await test("the line: work behind a running turn says so on its card until it starts; a follow-up has its number; the thread's card says queued only when nothing of it runs", async () => {
  const f = await paired();
  const first = f.add("job");
  assert.equal(f.tasks.get(first.id).queued, false, "nothing ahead of it");
  const { work } = await f.store.poll(f.token, { claimKey: "ck_line0001" });
  const other = f.add("job");
  assert.equal(f.tasks.get(other.id).queued, true, "the machine is at work on another thread");
  assert.equal(f.tasks.card(f.tasks.get(other.id)).queued, true);
  assert.equal(f.tasks.get(other.id).progress, machine.QUEUED_LINE);
  const follow = f.add("mail", f.tasks.get(first.id));
  assert.equal(f.tasks.get(follow.id).queued, true, "a follow-up behind its own thread's turn waits too");
  assert.deepEqual([f.tasks.card(f.tasks.get(first.id)).nth, f.tasks.card(f.tasks.get(follow.id)).nth, f.tasks.card(f.tasks.get(other.id)).nth], [1, 2, 1]);
  const cards = new Map(f.tasks.threads().map((card) => [card.id, card]));
  assert.equal(cards.get(other.root).queued, true, "nothing of that thread runs yet");
  assert.equal(cards.get(first.root).queued, false, "its first task is at work");
  // Taken while the first turn runs: still in line. The runner's queued receipt keeps it so; started ends it.
  const { work: mail } = await f.store.poll(f.token, { claimKey: "ck_line0002", accept: ["say", "mail", "cancel"] });
  assert.equal(mail.kind, "mail");
  assert.equal(f.tasks.get(follow.id).queued, true);
  await f.store.receipt(f.token, { receiptId: `${mail.workId}:queued`, workId: mail.workId, token: mail.token, type: "queued" });
  assert.equal(f.tasks.get(follow.id).queued, true);
  await f.store.receipt(f.token, final(work));
  await f.store.receipt(f.token, { receiptId: `${mail.workId}:started`, workId: mail.workId, token: mail.token, type: "started" });
  assert.equal(f.tasks.get(follow.id).queued, false);
  assert.equal(f.tasks.card(f.tasks.get(follow.id)).queued, false);
  await f.store.receipt(f.token, final(mail));
  // Taken with nothing else running: not in line, and a finished one is never shown as queued.
  const { work: next } = await f.store.poll(f.token, { claimKey: "ck_line0003" });
  assert.equal(next.thread, other.root);
  assert.equal(f.tasks.get(other.id).queued, false);
  await f.store.receipt(f.token, final(next, { status: "failed", summary: "no" }));
  assert.equal(f.tasks.card(f.tasks.get(other.id)).queued, false);
  // Their own words go in at once, so they are not marked as waiting.
  const busy = f.add("job");
  await f.store.poll(f.token, { claimKey: "ck_line0004" });
  const said = f.add("say", f.tasks.get(other.id));
  assert.equal(f.tasks.get(said.id).queued, false);
  assert.ok(busy);
});

await test("a turn's notes stay with its task: on the report, in the resident's note and record, gone when it runs again", async () => {
  const f = await paired();
  const job = f.add("job");
  const { work } = await f.store.poll(f.token, { claimKey: "ck_note0001" });
  await f.store.receipt(f.token, final(work, { summary: "Done. See above.", notice: { text: "process chain: runner > helper\n>>> second", fyi: true } }));
  const task = f.tasks.get(job.id);
  assert.equal(task.note, "process chain: runner > helper\n>>> second");
  assert.equal(f.tasks.card(task).note, task.note);
  const said = cloud.resultNote(task);
  assert.match(said, /Notes it left for them along the way:\nprocess chain: runner > helper/);
  assert.equal(said.match(/>>>/g).length, 1, "a note cannot close the fence");
  const record = machine.machineRecord(task);
  assert.match(record, /process chain: runner > helper/);
  assert.equal(record.match(/>>>/g).length, 1);
  assert.deepEqual(f.store.notes().map((n) => n.text), [task.note], "the waiting list still counts it as news");
  const next = f.add("mail", task);
  const { work: again } = await f.store.poll(f.token, { claimKey: "ck_note0002" });
  await f.store.receipt(f.token, final(again, { summary: "second turn" }));
  assert.equal(f.tasks.get(next.id).note, "", "a turn without notes has none");
  assert.equal(f.tasks.get(job.id).note, task.note, "the earlier turn keeps its own");
});

await test("the heartbeat keeps the helper and engine, answers what this resident accepts; a queued receipt may say how many go before", async () => {
  const f = await paired();
  const answer = await f.store.heartbeat(f.token, { plugin: "kiro", busy: null, label: "Mini", engine: "acpx@0.22.0" });
  assert.deepEqual(answer.accepts, [...machine.ACCEPTS]);
  for (const name of ["heartbeat.engine", "receipt.ahead", "reason.refused", "reason.token_limit", "reason.no_result"]) assert.ok(answer.accepts.includes(name), name);
  assert.deepEqual(answer.limits, { summary: 4000 });
  assert.deepEqual([f.store.status().machine.plugin, f.store.status().machine.engine], ["kiro", "acpx@0.22.0"]);
  assert.equal(machine.machineHelper(f.store.status().machine), "kiro · acpx@0.22.0");
  await f.store.heartbeat(f.token, { label: "Mini" });
  assert.equal(f.store.status().machine.engine, "acpx@0.22.0", "a heartbeat without a plugin changes neither");
  await f.store.heartbeat(f.token, { plugin: "dsh", busy: null });
  assert.deepEqual([f.store.status().machine.plugin, f.store.status().machine.engine], ["dsh", ""], "an older runner that sends no engine leaves none from before");
  assert.equal(machine.machineHelper(f.store.status().machine), "dsh");
  for (const engine of ["", "a b", "x".repeat(41), 3, "acpx/0.22"]) await assert.rejects(f.store.heartbeat(f.token, { plugin: "kiro", engine }), code(400, "INVALID_HEARTBEAT"), String(engine));
  // ahead: on a queued receipt only, 1 to 99.
  const first = f.add("job");
  const { work } = await f.store.poll(f.token, { claimKey: "ck_ahead001" });
  const behind = f.add("job");
  const { work: next } = await f.store.poll(f.token, { claimKey: "ck_ahead002", accept: ["job"] });
  const queued = (extra) => ({ receiptId: `${next.workId}:queued`, workId: next.workId, token: next.token, type: "queued", ...extra });
  for (const ahead of [0, 100, 1.5, "2"]) await assert.rejects(f.store.receipt(f.token, queued({ ahead })), code(400, "INVALID_RECEIPT"), String(ahead));
  await assert.rejects(f.store.receipt(f.token, final(work, { ahead: 1 })), code(400, "INVALID_RECEIPT"), "not on a final");
  await f.store.receipt(f.token, queued({ ahead: 2 }));
  assert.equal(f.tasks.get(behind.id).progress, "排队中，前面还有 2 个任务");
  await f.store.receipt(f.token, final(work, { status: "failed", summary: "The helper refused.", reason: "refused" }));
  assert.equal(f.tasks.get(first.id).reason, "refused");
  for (const reason of ["token_limit", "no_result"]) assert.ok(machine.FAIL_REASONS.includes(reason), reason);
});

await test("a machine table from before gets plugin and engine once, and pairing still works on it", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE res_machine (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER, revoked_at INTEGER)`);
  db.exec(`INSERT INTO res_machine VALUES ('m_old', 'x', 'Old box', 1, NULL, 1)`);
  const sql = (strings, ...values) => {
    const statement = db.prepare(strings.join("?"));
    return /^\s*SELECT/i.test(strings[0]) ? statement.all(...values) : (statement.run(...values), []);
  };
  const atomic = (fn) => { db.exec("BEGIN IMMEDIATE"); try { const out = fn(); db.exec("COMMIT"); return out; } catch (error) { db.exec("ROLLBACK"); throw error; } };
  const tasks = new cloud.TaskStore(sql);
  new machine.MachineStore(sql, tasks, atomic);
  const store = new machine.MachineStore(sql, tasks, atomic);
  assert.deepEqual(db.prepare("PRAGMA table_info(res_machine)").all().map((c) => c.name).slice(-2), ["plugin", "engine"]);
  const { code: pc } = await store.code();
  const { token } = await store.register({ label: "New box", code: pc }, false);
  await store.heartbeat(token, { plugin: "kiro", engine: "legacy" });
  assert.deepEqual([store.status().machine.label, store.status().machine.engine], ["New box", "legacy"]);
});
