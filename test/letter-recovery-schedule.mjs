// Real agents@0.30.1 Scheduler + Lifecycle job queue on in-memory node:sqlite.
// Usage (Node 22+): node test/letter-recovery-schedule.mjs
// No Resident import, Worker, network, generated files, or real five-second wait.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const sdkPackage = JSON.parse(await readFile(new URL("../package.json", import.meta.resolve("agents")), "utf8"));
assert.equal(sdkPackage.version, "0.30.1", "re-review the real SDK fixture before changing its version");

// Bundle the installed SDK unchanged. Lifecycle's cloudflare:workers import is
// side-effect-only in 0.30.1; Node has no such module. Remove only that runtime
// import, not Scheduler, Lifecycle, JobQueue, callback dispatch, or alarm policy.
const compiled = await build({
  stdin: {
    contents: `
      export { Lifecycle } from "agents/lifecycle";
      export { Scheduler } from "agents/schedules";
      export { LettersService } from "./src/resident/letters-service.ts";
    `,
    resolveDir: root,
    sourcefile: "letter-recovery-schedule-sdk.mjs",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
  logLevel: "error",
  plugins: [{
    name: "node-durable-object-boundary",
    setup(build) {
      build.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: "cloudflare:workers", namespace: "node-boundary" }));
      build.onLoad({ filter: /.*/, namespace: "node-boundary" }, () => ({ contents: "export {};", loader: "js" }));
    },
  }],
});
const { Lifecycle, Scheduler, LettersService } = await import(
  `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].contents).toString("base64")}`
);

const START = Date.UTC(2026, 0, 1);

/** Adapt only DO storage/context; the SDK creates and drives its own job table. */
async function fixture(t, legacy = false) {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const kv = new Map(); // SDK schema-version metadata, not the job queue.
  let alarm = null;
  const storage = {
    get: async (key) => kv.get(key),
    put: async (key, value) => { kv.set(key, value); },
    delete: async (key) => kv.delete(key),
    getAlarm: async () => alarm,
    setAlarm: async (time) => { alarm = Number(time); },
    deleteAlarm: async () => { alarm = null; },
    sql: {
      exec(query, ...params) {
        const statement = db.prepare(query);
        const rows = statement.columns().length ? statement.all(...params) : [];
        const rowsWritten = statement.columns().length ? 0 : Number(statement.run(...params).changes);
        return Object.assign(rows, { toArray: () => [...rows], rowsWritten });
      },
    },
  };
  const rows = () => db.prepare("SELECT * FROM cf_agents_jobs ORDER BY time, id").all();
  const job = {
    promptId: "unfinished-letter-prompt", reason: "handoff", fromMessageId: "before", toMessageId: "after",
    summary: null, createdAt: START - 30_000,
  };
  const calls = [];
  const requests = [];
  const host = {
    ctx: {
      id: { name: "letter-recovery-schedule-test" },
      storage,
      blockConcurrencyWhile: (fn) => fn(),
    },
    // Agent.schedule in agents@0.30.1 delegates directly to scheduler.set with
    // these four arguments. Record inputs/results, but do not fake scheduling.
    async schedule(...args) {
      const result = await scheduler.set(...args);
      requests.push({ args, result });
      return result;
    },
  };
  const letters = new LettersService({
    sql: (strings, ...values) => storage.sql.exec(strings.join("?"), ...values),
    schedule: (...args) => host.schedule(...args),
  });
  letters.saveLetterJob(job);
  const scheduler = new Scheduler({
    callbacks: {
      async resumeLetter(payload, schedule) {
        const call = { at: Date.now(), payload, schedule, before: rows() };
        calls.push(call);
        // The job has no saved summary and is still within the ten-minute recovery window.
        if (legacy) await host.schedule(5, "resumeLetter", {}, { idempotent: true });
        else await letters.resumeLetter();
        call.after = rows();
      },
    },
  });
  const lifecycle = new Lifecycle(host);
  lifecycle.use(scheduler);
  t.after(() => lifecycle.dispose());
  await lifecycle.start(); // Real capability binding, schema migration, startup.
  // Same one-second empty-payload wake as Resident.onStart. It is NOT the
  // expression under test; retry executes only while this job is running.
  const initial = await host.schedule(1, "resumeLetter", {}, { idempotent: true });
  return { calls, requests, rows, job, initial, scheduler, lifecycle, storage };
}

test("legacy {} retry deduplicates onto the running one-shot and recovery stops after one call", async (t) => {
  const f = await fixture(t, true);
  assert.equal(await f.storage.getAlarm(), START + 1_000);
  t.mock.timers.tick(1_000);
  await f.lifecycle.alarm();

  assert.equal(f.calls.length, 1);
  const [call] = f.calls;
  assert.equal(call.before.length, 1);
  assert.equal(call.before[0].id, f.initial.id);
  assert.equal(call.before[0].running, 1, "Lifecycle marks the job running before the real callback");
  assert.equal(f.requests.length, 2, "one startup schedule plus the callback's attempted retry");
  assert.deepEqual(f.requests[1].args, [5, "resumeLetter", {}, { idempotent: true }]);
  assert.equal(f.requests[1].result.id, f.initial.id, "SDK dedup ignores the changed delay and returns the running job");
  assert.equal(call.after.length, 1, "no successor was inserted during the callback");
  assert.equal(call.after[0].running, 1, "dedup did not clear the original dispatch marker");
  assert.deepEqual(f.rows(), [], "real Lifecycle completion deleted the sole one-shot");
  assert.deepEqual(await f.scheduler.list(), []);
  assert.equal(await f.storage.getAlarm(), null, "there is no durable next wake");

  t.mock.timers.tick(60_000);
  await f.lifecycle.alarm();
  assert.equal(f.calls.length, 1, "even another alarm cannot resume a job that was lost");
  assert.equal(await f.storage.getAlarm(), null);
});

test("the actual no-summary recovery callback resumes repeatedly and preserves the next job AND alarm", async (t) => {
  const f = await fixture(t);
  let previous = f.initial;
  const seenIds = new Set([previous.id]);

  // Three consecutive real callback executions, not duplicate direct calls to
  // retry. Each next wake must come from the preceding running callback.
  for (let cycle = 0; cycle < 3; cycle++) {
    const wake = await f.storage.getAlarm();
    assert.equal(wake, previous.time * 1_000);
    assert.ok(wake > Date.now());
    t.mock.timers.tick(wake - Date.now());
    assert.equal(f.job.summary, null);
    assert.ok(Date.now() - f.job.createdAt < 10 * 60_000);
    await f.lifecycle.alarm();

    assert.equal(f.calls.length, cycle + 1, "exactly one real resumeLetter invocation per wake");
    const call = f.calls[cycle];
    assert.equal(call.schedule.id, previous.id);
    assert.deepEqual(call.payload, previous.payload, "Scheduler delivers the preceding wake's persisted payload");
    assert.equal(call.before.length, 1);
    assert.equal(call.before[0].id, previous.id);
    assert.equal(call.before[0].running, 1);
    assert.equal(f.requests.length, cycle + 2);
    const request = f.requests.at(-1);
    const payload = { promptId: f.job.promptId, after: call.at };
    assert.deepEqual(request.args, [5, "resumeLetter", payload, { idempotent: true }]);
    assert.ok(!seenIds.has(request.result.id), "retry must not deduplicate onto any earlier job");
    seenIds.add(request.result.id);
    assert.equal(call.after.length, 2, "running parent and pending successor coexist before completion");
    assert.equal(call.after.find((row) => row.id === previous.id)?.running, 1);
    assert.equal(call.after.find((row) => row.id === request.result.id)?.running, 0);

    const pending = f.rows();
    assert.equal(pending.length, 1, "completion removes the parent, not the successor");
    assert.equal(pending[0].id, request.result.id);
    assert.equal(pending[0].capability, "scheduler");
    assert.equal(pending[0].fn, "resumeLetter");
    assert.equal(pending[0].running, 0);
    assert.equal(pending[0].singleflight, 0, "this is a one-shot, not an interval replacement");
    assert.deepEqual(JSON.parse(pending[0].payload).payload, payload);
    assert.equal(pending[0].time, call.at + 5_000);
    assert.deepEqual(await f.scheduler.list(), [request.result]);
    assert.equal(await f.storage.getAlarm(), pending[0].time, "Lifecycle leaves the physical alarm armed for the successor");
    previous = request.result;
  }
  assert.equal(f.calls.length, 3);
  assert.equal(seenIds.size, 4, "initial wake plus three independently persisted successors");
  assert.equal(f.rows().length, 1, "a fourth recovery wake remains after the third callback");
});
