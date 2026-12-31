// The playground's works through a running Worker (src/routes/works.ts): kept from bytes, a reply's file and the chat's
// own tool; opened with their saves; the scripted model plays its part beside the conversation, never in it.
import assert from "node:assert/strict";
import { log, web, step, sleep } from "./helpers.mjs";

const KEY = "test-web-key";
const page = (body = "") => `<!doctype html><html><head><title>五子棋</title><meta name="resident-window" content="ratio=1/1; icon=⚫"></head><body>${body}</body></html>`;

export async function works() {
  const get = async (path) => (await web(path, KEY)).json();
  const act = async (path, body) => {
    const response = await web(`/web/works/${path}`, KEY, body);
    const answer = await response.json();
    // The page reads the code of an answer that is ok, and only the words of any other.
    if (answer.code) assert.equal(response.status, 200, `${path}: ${JSON.stringify(answer)}`);
    return answer;
  };
  const base = process.env.TEST_WORKER || process.env.WORKER_URL || `http://127.0.0.1:${process.env.WORKER_PORT || 8787}`;
  const addPage = (html, query = "") => fetch(`${base}/web/works/add${query}`, { method: "POST", headers: { "x-web-key": KEY, "content-type": "text/html" }, body: html });
  /** Says something on the web page and gives its reply back. */
  const say = async (text, more = {}) => {
    assert.equal((await (await web("/web/say", KEY, { text, ...more })).json()).status, "completed");
    return (await get("/web/messages")).data.at(-1);
  };
  let id;

  await step("the page can have the author guide, to hand to another AI", async () => {
    assert.match((await get("/web/works/guide")).guide, /^# .+作者指南/);
    assert.equal((await fetch(`${base}/web/works/guide`)).status, 401);
  });

  await step("a page is kept as it is, without a key nothing is, and one too big or not text is refused", async () => {
    assert.equal((await fetch(`${base}/web/works`)).status, 401);
    const added = await (await addPage(page("一"))).json();
    id = added.work.id;
    assert.deepEqual([added.work.name, added.work.icon, added.work.version, added.work.play, added.works.length], ["五子棋", "⚫", 1, "on", 1]);
    assert.equal((await addPage("x".repeat(1024 * 1024 + 1))).status, 413);
    assert.equal((await addPage(new Uint8Array([0xff, 0xfe, 0x3c]))).status, 400);
    assert.equal((await (await addPage(page("二"))).json()).same.id, id);
    const source = await web(`/web/works/source?id=${id}`, KEY);
    assert.equal(await source.text(), page("一"));
    assert.equal(source.headers.get("content-type"), "application/octet-stream", "never as a page of this address");
    assert.match(source.headers.get("content-disposition"), /attachment/);
  });

  await step("its saves are its own and come back when it opens; another device's are not written over", async () => {
    assert.deepEqual(await act("save", { id, rev: 0, set: { board: '["H8"]' } }), { rev: 1 });
    const open = await get(`/web/works/open?id=${id}`);
    assert.deepEqual([open.saves, open.rev, open.source], [{ board: '["H8"]' }, 1, page("一")]);
    assert.equal((await act("save", { id, rev: 0, set: { board: "[]" } })).code, "moved");
    const other = await web("/r/nobody/web/works", KEY);
    assert.equal(other.status, 404, "a work is its resident's");
  });

  await step("the resident plays right after the chat, read from its cache: nothing of it is added or changed, and no tool runs", async () => {
    await say("在吗");
    const before = await get("/web/messages");
    const request = { instruction: "选一步", state: { as: "look" }, reply: { move: "I8" }, choices: ["J10", "I8"] };
    assert.equal((await act("allow", { id, play: false })).work.play, "off");
    assert.equal((await act("play", { id, call: "1", request })).code, "denied");
    assert.equal((await act("allow", { id, play: true })).work.play, "on");
    await act("event", { id, event: { text: "第 1 局开始", state: { round: 1 } } });
    const played = await act("play", { id, call: "2", request });
    assert.equal(played.answer.move, "J10");
    // The scripted model compares it with the chat's last request: tools, instructions and messages, to the letter.
    assert.match(played.answer.say, /^接着聊天，标在上一句#.*第 1 局开始/, "all but the question is what the cache holds, and it hears what happened in the game");
    assert.deepEqual((await get("/web/messages")).data, before.data);
    const usage = await get("/web/usage");
    assert.equal(usage.rows.filter((row) => row.kind === "play").length, 1);
    assert.equal((await get("/web/works")).plays.used, 1);
    // The chat goes on as if nothing had been asked: its next turn, then the next move, still match what is cached.
    await say("那继续");
    assert.match((await act("play", { id, call: "2b", request })).answer.say, /^接着聊天/);
    // A call to one of the chat's tools runs nothing.
    assert.equal((await act("play", { id, call: "2c", request: { instruction: "x", state: { as: "tool" }, reply: { move: "I8" } } })).answer.move, "I8");
    assert.ok(!JSON.stringify(await log()).includes("陪玩时不该存"));
  });

  await step("one at a time, a stop stops it, and an unreadable answer is asked for once more", async () => {
    const slow = { instruction: "慢慢想", state: { as: "slow" }, reply: { move: "I8" } };
    const going = act("play", { id, call: "3", request: slow });
    await sleep(500);
    assert.equal((await act("play", { id, call: "4", request: slow })).code, "busy");
    // The chat is not held up by it.
    const started = Date.now();
    await say("还在吗");
    assert.ok(Date.now() - started < 3000);
    await act("stop", { id, call: "3" });
    assert.equal((await going).code, "cancelled");
    assert.equal((await act("play", { id, call: "5", request: { instruction: "x", state: { as: "once" }, reply: { move: "I8" } } })).answer.say, "这回说清楚");
    assert.equal((await act("play", { id, call: "6", request: { instruction: "x", state: { as: "words" }, reply: { move: "I8" } } })).code, "format");
  });

  await step("what went on goes with the next message once: the model reads it, the page and the search do not show it", async () => {
    const said = "你这步好阴险";
    const reply = await say(said, { game: id });
    assert.match(reply.text, /五子棋/, "the scripted model says back what it was given");
    const lines = (await get("/web/messages")).data;
    assert.equal(lines.at(-2).text, said);
    assert.ok(!/game-reminder/.test(JSON.stringify((await get(`/web/search?q=${encodeURIComponent("好阴险")}`)).results?.filter((hit) => hit.role === "user") ?? [])));
    assert.ok(!/五子棋/.test((await say("那算了", { game: id })).text), "nothing new, nothing to tell");
  });

  await step("the resident makes, reads and changes works with one tool; the page gets the new version with the old saves", async () => {
    assert.match((await say("玩法工具")).text, /有/);
    const line = await say(`玩法 ${JSON.stringify({ action: "write", html: page("它写的"), name: "它的棋" })}`);
    const made = JSON.parse(line.activity.find((item) => item.name === "playground").output);
    assert.equal(made.version, 1);
    const heard = await act("play", { id: made.id, call: "7", request: { instruction: "x", state: { as: "look" }, reply: { move: "I8" } } });
    assert.match(heard.answer.say, /^接着聊天/, "also right after a turn with a tool in it");
    // Let through to a site, it is told nothing of the chat.
    await act("allow", { id: made.id, host: "cdn.example.com", on: true });
    assert.match((await act("play", { id: made.id, call: "7b", request: { instruction: "x", state: { as: "look" }, reply: { move: "I8" } } })).answer.say, /^另起一份/);
    await act("allow", { id: made.id, host: "cdn.example.com", on: false });
    await say(`玩法 ${JSON.stringify({ action: "edit", id, edits: [{ old: "一", new: "一和半" }], note: "改了字" })}`);
    const open = await get(`/web/works/open?id=${id}`);
    assert.deepEqual([open.source, open.work.version, open.saves], [page("一和半"), 2, { board: '["H8"]' }]);
    const { versions } = await get(`/web/works/versions?id=${id}`);
    assert.deepEqual(versions.map(({ n, maker, note, saved }) => [n, maker, note, saved]), [[2, "resident", "改了字", false], [1, "user", "", true]]);
    assert.equal((await act("restore", { id, version: 1, saves: true })).work.version, 3);
    await web("/web/config", KEY, { key: "PLAYGROUND", text: "off" });
    assert.match((await say("玩法工具")).text, /没有/);
    await web("/web/config", KEY, { key: "PLAYGROUND", text: "" });
  });

  await step("put away, the game becomes one note in the chat: a card on the page, words of its own to the model, and it can be deleted", async () => {
    const lines = async () => (await get("/web/messages")).data;
    const written = async () => { for (let i = 0; i < 40; i++) { const last = (await lines()).at(-1); if (last.kind === "played") return last; await sleep(250); } assert.fail("no note"); };
    await say("再来一局");
    await get(`/web/works/open?id=${id}`);
    await act("event", { id, event: { text: "第 2 局开始", state: { round: 2 } } });
    await act("play", { id, call: "8", request: { instruction: "x", reply: { move: "I8" } } });
    await act("event", { id, event: { text: "白棋赢了" } });
    const before = await lines();
    // The resident had its part in it more than once: a game, however soon it was over. Asked for, the note comes at once.
    assert.deepEqual(await act("close", { id }), { writing: true });
    assert.deepEqual(await act("close", { id, note: true }), { writing: true });
    const note = await written();
    assert.match(note.text, /^记下了：.*第 1 局开始.*第 2 局开始.*you: .*轮到我了.*白棋赢了/);
    assert.deepEqual([note.played.name, note.played.icon, note.role], ["五子棋", "⚫", "assistant"]);
    assert.deepEqual((await lines()).slice(0, -1), before, "one line more, everything before it as it was");
    assert.deepEqual(await act("close", { id }), { writing: false });
    const { answer } = await act("play", { id: (await get("/web/works")).works.find((work) => work.maker === "resident" && work.name === "它的棋").id, call: "9", request: { instruction: "x", state: { as: "look" }, reply: { move: "I8" } } });
    assert.match(answer.say, /^接着聊天/, "the next game begins with the note the last one left, as the chat has it");
    assert.deepEqual(await (await web("/web/take-back", KEY, { id: note.id })).json(), { status: "removed" });
    assert.deepEqual(await lines(), before);
  });

  await step("a page handed over as a file is kept by its key, and a removed work leaves nothing", async () => {
    const line = await say(`玩法 ${JSON.stringify({ action: "write", html: page("x"), name: "临时" })}`);
    const other = JSON.parse(line.activity.find((item) => item.name === "playground").output).id;
    assert.equal((await act("remove", { id: other, keep: [] })).removed, true);
    assert.equal((await web(`/web/works/open?id=${other}`, KEY)).status, 404);
    assert.equal((await act("add", { key: "0".repeat(32) })).error, "文件不存在");
  });

  // ---- another resident at the table: two Durable Objects, each with its own chat, limits and usage ----
  const mochi = async (path, body) => (await web(`/r/mochi/web/${path}`, KEY, body)).json();
  const table = async (who, state = {}) => act("play", { id, call: String(++calls), request: { who, instruction: "出牌", state: { as: "look", ...state }, reply: { cards: "3" } } });
  let calls = 100;

  await step("another resident is offered to a page once there is one, and not while it does not play", async () => {
    const guests = async () => (await get(`/web/works/guests?id=${id}`)).guests;
    assert.deepEqual(await guests(), []);
    assert.equal((await table("mochi")).code, "denied");
    assert.equal((await web("/web/residents", KEY, { id: "mochi", name: "麻薯" })).status, 200);
    assert.deepEqual(await guests(), [{ id: "mochi", name: "麻薯", avatar: null }]);
    await mochi("config", { key: "PLAYGROUND_PLAYS", text: "0" });
    assert.deepEqual([await guests(), (await table("mochi")).code], [[], "denied"]);
    await mochi("config", { key: "PLAYGROUND_PLAYS", text: "3" });
    assert.equal((await guests()).length, 1);
    const theirs = await fetch(`${base}/r/mochi/web/works/add`, { method: "POST", headers: { "x-web-key": KEY, "content-type": "text/html" }, body: page("麻薯的") });
    const { work } = await theirs.json();
    assert.deepEqual((await mochi(`works/guests?id=${work.id}`)).guests.map((one) => one.id), ["default"], "from its own page the first resident is the guest");
  });

  await step("a guest plays after its own chat, on its own count; a stop from the page aborts its model", async () => {
    await mochi("say", { text: "麻薯在吗" });
    const before = await mochi("messages");
    const mine = (await get("/web/works")).plays.used;
    await get(`/web/works/open?id=${id}`);
    // The scripted model remembers one chat request, by now mochi's.
    assert.equal((await table("")).answer.cards, "3");
    const { answer } = await table("mochi");
    assert.match(answer.say, /^接着聊天.*住户: \{/, "read from its own chat's cache, with the host's move by name");
    assert.deepEqual((await mochi("messages")).data, before.data);
    assert.equal((await mochi("works")).plays.used, 1);
    assert.equal((await get("/web/works")).plays.used, mine + 1);
    assert.equal((await mochi("usage")).rows.filter((row) => row.kind === "play").length, 1);
    const started = Date.now();
    const going = act("play", { id, call: "slow", request: { who: "mochi", instruction: "慢慢想", state: { as: "slow" }, reply: { cards: "3" } } });
    await sleep(700);
    assert.equal((await mochi("works")).plays.used, 2, "its model is at it");
    await act("stop", { id, call: "slow" });
    assert.equal((await going).code, "cancelled");
    assert.ok(Date.now() - started < 3000, "the guest answers a stop only once its model has stopped, which takes 4 seconds otherwise");
    assert.match((await table("mochi")).answer.say, /you: \{/);
    assert.equal((await table("mochi")).code, "limit");
  });

  await step("the host's note names the guest, and the guest has it in its own chat without a call", async () => {
    const used = (await mochi("usage")).rows.length;
    await act("event", { id, event: { text: "麻薯赢了" } });
    await act("close", { id });
    await act("close", { id, note: true });
    let last;
    for (let i = 0; i < 40; i++) { last = (await mochi("messages")).data.at(-1); if (last.kind === "played") break; await sleep(250); }
    assert.match(last.text, /^住户 写的：记下了：.*you: .*麻薯: .*麻薯赢了/);
    assert.equal(last.played.name, "五子棋");
    assert.equal((await mochi("usage")).rows.length, used);
    assert.equal((await mochi("say", { text: "刚才好玩吗" })).status, "completed");
  });

  await step("a page loaded again while somebody was thinking is answered at once, by the first resident and by a guest", async () => {
    await mochi("config", { key: "PLAYGROUND_PLAYS", text: "20" });
    const opened = async () => (await get(`/web/works/open?id=${id}`)).run;
    const ask = (run, who, as, more = {}) => act("play", { id, run, call: "1", request: { who, instruction: "出牌", state: { as }, reply: { cards: as === "slow" ? "OLD" : "3" }, ...more } });
    for (const who of ["", "mochi"]) {
      const old = await opened();
      const started = Date.now();
      // Gone with its page: nobody hears the answer.
      const gone = new AbortController();
      const lost = fetch(`${base}/web/works/play`, { method: "POST", signal: gone.signal, headers: { "x-web-key": KEY, "content-type": "application/json" },
        body: JSON.stringify({ id, run: old, call: "1", request: { who, instruction: "慢慢想", state: { as: "slow" }, reply: { cards: "OLD" } } }) }).catch(() => {});
      await sleep(700);
      assert.equal((await ask(old, who, "look")).code, "busy", "the page itself still has one at a time");
      gone.abort();
      await lost;
      const fresh = await opened();
      const answer = await ask(fresh, who, "look");
      assert.equal(answer.answer?.cards, "3", JSON.stringify(answer));
      assert.ok(Date.now() - started < 3500, "before the old question would have been answered");
      // The late word of the page that went is not about this one's question, though both count from 1.
      const going = ask(fresh, who, "slow", { reply: { cards: "NEW" } });
      await sleep(500);
      await act("stop", { id, run: old });
      assert.equal((await ask(old, who, "look")).code, "busy", "nor does an earlier page take over");
      assert.equal((await going).answer.cards, "NEW");
      const { say: told } = (await ask(fresh, who, "look")).answer;
      assert.ok(told.includes("NEW") && !told.includes("OLD"), told);
    }
  });
}
