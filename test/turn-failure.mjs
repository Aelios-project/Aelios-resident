// A turn whose model call failed (src/turn-failure.ts, TurnLifecycleService's failure record and answerAtDoor):
// node test/turn-failure.mjs. Synthetic errors and a fake host: no Worker, network or model.
import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { TextSegmentJoiner } from "agents/chat";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const built = await build({
  stdin: {
    resolveDir: root, loader: "ts", sourcefile: "turn-failure-harness.ts",
    contents: `
      export { brokenOff, doorFailureText, failureReason, webFailureNotice } from "./src/turn-failure.ts";
      export { TurnLifecycleService, failureReply } from "./src/resident/turn-lifecycle-service.ts";
    `
  },
  bundle: true, platform: "node", target: "node22", format: "esm", write: false, logLevel: "error"
});
const { TurnLifecycleService, brokenOff, doorFailureText, failureReason, failureReply, webFailureNotice } =
  await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`);

let now = Date.parse("2026-12-19T12:00:00Z");
mock.method(Date, "now", () => now);
after(() => mock.restoreAll());

const apiError = (statusCode, responseBody, extra = {}) => Object.assign(new Error("API error"), { statusCode, responseBody, ...extra });
const retried = (last) => Object.assign(new Error(`Failed after 3 attempts. Last error: ${last.message}`), { name: "AI_RetryError", lastError: last });
const CF_PAGE = "<!DOCTYPE html><html><head><title>Worker exceeded resource limits | https://aelios.example/secret?key=K</title></head><body><h1>Error 1102</h1></body></html>";
const LIMIT = "Aelios 网关回了 503，Aelios 那个 Worker 超了 Cloudflare 的资源限额（Error 1102）";

test("failureReason: status, the provider's error type, Cloudflare's 1102, connections, and nothing it cannot tell", () => {
  const cases = [
    [apiError(401, JSON.stringify({ error: { type: "authentication_error", message: "bad key sk-PRIVATE" } })), true, "Aelios 网关回了 401 authentication_error"],
    [apiError(429, JSON.stringify({ error: { code: "rate_limit_exceeded" } })), true, "Aelios 网关回了 429 rate_limit_exceeded"],
    [apiError(503, "Service Unavailable"), true, "Aelios 网关回了 503"],
    [apiError(503, CF_PAGE), true, LIMIT],
    [apiError(503, "error code: 1102"), true, LIMIT],
    [apiError(503, "Worker exceeded CPU time limit."), true, LIMIT],
    // Not through Aelios, 1102 is somebody else's Worker: the status only.
    [apiError(503, "error code: 1102"), false, "模型回了 503"],
    [retried(retried(apiError(503, "error code: 1102"))), true, LIMIT],
    [retried(apiError(500, JSON.stringify({ error: { type: "api_error" } }))), false, "模型回了 500 api_error"],
    // A type outside the allowed characters or too long is left out.
    [apiError(503, JSON.stringify({ error: { type: "<script>alert(1)</script>" } })), true, "Aelios 网关回了 503"],
    [apiError(503, JSON.stringify({ error: { type: "x".repeat(41) } })), true, "Aelios 网关回了 503"],
    // 2xx: only a connection lost while the answer was read is a reply broken off.
    [apiError(200, undefined, { message: "Failed to process successful response", cause: new Error("Network connection lost.") }), true, "Aelios 网关的回复传到一半断了"],
    [apiError(200, "not json", { message: "Invalid JSON response", cause: new Error("Unexpected token") }), true, null],
    [apiError(200, undefined, { message: "Failed to process successful response", cause: new Error("Type validation failed") }), true, null],
    [new Error("Network connection lost."), true, "和 Aelios 网关的连接断了"],
    [new TypeError("fetch failed", { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) }), false, "和模型的连接断了"],
    ["Network connection lost.", true, "和 Aelios 网关的连接断了"],
    // The AI SDK's own wrapping of a failed fetch (handleFetchError): no status, the cause's words in the message.
    [Object.assign(new Error("Cannot connect to API: other side closed"), { name: "AI_APICallError", isRetryable: true }), true, "和 Aelios 网关的连接断了"],
    [Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }), true, "Aelios 网关等太久没回"],
    // Words a timeout or an abort can use are not taken for a dropped connection.
    [new Error("terminated"), true, null],
    [Object.assign(new Error("This operation was aborted"), { name: "AbortError" }), true, null],
    [new Error("socket hang up after abort"), true, null],
    ["something else went wrong", true, null],
    [undefined, true, null]
  ];
  for (const [error, aelios, want] of cases) assert.equal(failureReason(error, aelios), want, String(error?.message ?? error));
  for (const [error, aelios] of cases) {
    const said = `${doorFailureText(failureReason(error, aelios))}${webFailureNotice(failureReason(error, aelios))}`;
    assert.ok(!/PRIVATE|https?:|<|secret|key=/i.test(said), said);
  }
});

test("brokenOff: a failed reply of only words, not one in which a tool ran or one that finished", () => {
  const words = { parts: [{ type: "step-start" }, { type: "reasoning", text: "想" }, { type: "text", text: "说到一半" }] };
  const tool = { parts: [{ type: "step-start" }, { type: "tool-make_file", state: "output-available" }, { type: "text", text: "做好了" }] };
  assert.equal(brokenOff({ status: "error", message: words }), true);
  assert.equal(brokenOff({ status: "error", message: { parts: [] } }), true);
  assert.equal(brokenOff({ status: "error", message: tool }), false);
  assert.equal(brokenOff({ status: "completed", message: words }), false);
  assert.equal(brokenOff({ status: "aborted", message: words }), false);
});

/** The production service with a fake host; records what reaches the page, the stickers, the voice and the files. */
function harness() {
  const seen = { notices: [], deleted: [], discarded: [], dropped: [], cleared: 0, withReply: [], changed: 0 };
  const state = { activeTurn: undefined, aelios: true };
  const turn = new TurnLifecycleService({
    sql: () => [],
    cfg: () => ({}),
    storage: { put: async () => {} },
    activeTurn: () => state.activeTurn,
    messages: () => [{ id: "her", role: "user", parts: [{ type: "text", text: "[12-19 周六 20:00] 你好" }] }],
    letters: () => ({ letterJob: () => null, stopHeartbeats: async () => {}, planIdleLetter: async () => {} }),
    models: () => ({ clearTurn() {}, throughAelios: () => state.aelios }),
    mediaLifecycle: () => ({}),
    madeFiles: () => ({ withReply: (...args) => seen.withReply.push(args) }),
    webHistory: () => ({ clearDraft() {}, webTurn: () => undefined, clearWebTurn() {}, addNotice: (text) => seen.notices.push(text) }),
    webChat: () => ({
      finishTurn: async () => false,
      dropBrokenReply: async (result) => {
        if (!brokenOff(result)) return false;
        seen.deleted.push(result.message.id);
        return true;
      }
    }),
    stickers: () => ({ discardRequest: (id) => seen.discarded.push(id) }),
    tasks: () => ({ clearTurn() {} }),
    proactiveCall: () => ({ clearTurn() {} }),
    voice: () => ({ clearTurnVoice: () => { seen.cleared += 1; }, dropWebVoice: (id) => seen.dropped.push(id) }),
    webChanged: () => { seen.changed += 1; },
    clearTurnStickers() {},
    waitUntil() {}
  });
  return { turn, seen, state };
}

/** A door's callback as Think's TextStreamCallback reads it: text-delta joined into the reply, onError a failure. */
function door() {
  const joiner = new TextSegmentJoiner();
  const got = { text: "", chunks: [], done: false, error: null };
  return {
    got,
    callback: {
      onStart() {},
      onEvent(json) {
        got.chunks.push(JSON.parse(json).type);
        for (const event of joiner.pushChunk(JSON.parse(json))) if (event.type === "text") got.text += event.text;
      },
      onDone() { got.done = true; },
      onError(error) { got.error = error; }
    }
  };
}

const gateway503 = retried(apiError(503, "error code: 1102"));

test("answerAtDoor: a failure before any words becomes the door's error line, streamed as Think streams text", async () => {
  const { turn, seen } = harness();
  const { callback, got } = door();
  await turn.answerAtDoor(callback, async (wrapped) => {
    await wrapped.onStart({ requestId: "r1" });
    turn.noteFailure(gateway503, "r1");
    await wrapped.onError("Failed after 3 attempts");
  });
  // The door's TextSegmentJoiner reads text-delta's `delta`; text-start and text-end only mark the bounds.
  assert.deepEqual(got.chunks, ["text-start", "text-delta", "text-end"]);
  assert.deepEqual(failureReply("x").map((json) => JSON.parse(json).type), ["text-start", "text-delta", "text-end"]);
  assert.equal(got.text, `我这边出错了，没能回你：${LIMIT}。再发一次试试？`);
  assert.equal(got.done, true);
  assert.equal(got.error, null);
  assert.deepEqual(seen.notices, [`这一轮没回出来：${LIMIT}。再发一次试试`]);
});

test("answerAtDoor: after words, the door's own error goes as before; the page still gets the reason", async () => {
  const { turn, seen } = harness();
  const { callback, got } = door();
  await turn.answerAtDoor(callback, async (wrapped) => {
    await wrapped.onStart({ requestId: "r2" });
    await wrapped.onEvent(JSON.stringify({ type: "text-delta", id: "t", delta: "说到一半" }));
    turn.noteFailure(apiError(200, undefined, { message: "Failed to process successful response", cause: new Error("Network connection lost.") }), "r2");
    await wrapped.onError("Network connection lost.");
  });
  assert.equal(got.text, "说到一半");
  assert.equal(got.error, "Network connection lost.");
  assert.equal(got.done, false);
  assert.deepEqual(seen.notices, ["这一轮没回出来：Aelios 网关的回复传到一半断了。再发一次试试"]);
});

test("a failure Think reports without a request id is the active turn's (chat()'s turn stage); with none, the plain line", async () => {
  const { turn, state } = harness();
  let { callback, got } = door();
  await turn.answerAtDoor(callback, async (wrapped) => {
    await wrapped.onStart({ requestId: "r3" });
    state.activeTurn = { requestId: "r3" };
    turn.noteFailure(new Error("Network connection lost."));
    state.activeTurn = undefined;
    await wrapped.onError("Network connection lost.");
  });
  assert.equal(got.text, "我这边出错了，没能回你：和 Aelios 网关的连接断了。再发一次试试？");
  // Outside any turn nothing is kept, so a later failure cannot pick it up.
  turn.noteFailure(new Error("Network connection lost."));
  ({ callback, got } = door());
  await turn.answerAtDoor(callback, async (wrapped) => {
    await wrapped.onStart({ requestId: "r4" });
    await wrapped.onError("boom");
  });
  assert.equal(got.text, "我这边出错了，没能回你。再发一次试试？");
});

test("a reason kept past two minutes, or of a turn that ended with nobody to take it, is not used", async () => {
  const { turn, seen } = harness();
  turn.noteFailure(gateway503, "old");
  now += 121_000;
  await turn.noticeIfFailed(Promise.resolve({ requestId: "old", status: "error" }));
  assert.deepEqual(seen.notices, ["这一轮没回出来，再发一次试试"]);
  // A check-in that failed with words: onChatResponse drops its record, as no door will take it.
  turn.noteFailure(gateway503, "checkin");
  await turn.onChatResponse({ requestId: "checkin", status: "error", message: { id: "a1", role: "assistant", parts: [{ type: "text", text: "半" }] } });
  await turn.noticeIfFailed(Promise.resolve({ requestId: "checkin", status: "error" }));
  assert.equal(seen.notices.at(-1), "这一轮没回出来，再发一次试试");
  // A refused picture is told about on its own: the door and the page say nothing more.
  turn.noteFailure(apiError(403, JSON.stringify({ error: { type: "permission_error" } })), "pic");
  const before = seen.notices.length;
  await turn.noticeIfFailed(Promise.resolve({ requestId: "pic", status: "error" }));
  assert.equal(seen.notices.length, before);
});

test("answerAtDoor: if chat() throws, the error goes on to the door as before and the record is cleared", async () => {
  const { turn, seen } = harness();
  const { callback, got } = door();
  await assert.rejects(turn.answerAtDoor(callback, async (wrapped) => {
    await wrapped.onStart({ requestId: "r5" });
    turn.noteFailure(gateway503, "r5");
    throw new Error("could not admit the turn");
  }), /could not admit the turn/);
  assert.deepEqual(got.chunks, [], "nothing made up: the door posts its plain error line itself");
  await turn.noticeIfFailed(Promise.resolve({ requestId: "r5", status: "error" }));
  assert.deepEqual(seen.notices, ["这一轮没回出来，再发一次试试"], "the reason was cleared with the throw");
});

test("onChatResponse: a failed reply of only words is deleted and cleaned up like a stopped one; one with a tool is kept", async () => {
  const { turn, seen } = harness();
  await turn.onChatResponse({ requestId: "w", status: "error", message: { id: "words", role: "assistant", parts: [{ type: "text", text: "说到一半" }] } });
  assert.deepEqual(seen.deleted, ["words"]);
  assert.deepEqual(seen.discarded.slice(0, 1), ["w"]);
  assert.equal(seen.cleared, 1);
  assert.deepEqual(seen.dropped, ["words"]);
  assert.deepEqual(seen.withReply, [], "no files are hung on a deleted reply");
  await turn.onChatResponse({ requestId: "t", status: "error", message: { id: "tool", role: "assistant", parts: [{ type: "tool-make_file", state: "output-available" }] } });
  assert.deepEqual(seen.deleted, ["words"]);
  assert.deepEqual(seen.withReply, [["t", "tool"]], "a reply in which a tool ran keeps its files");
  assert.deepEqual(seen.dropped, ["words"]);
});
