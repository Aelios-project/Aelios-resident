// Unit tests for other residents at a playground work (src/resident/play-guests.ts): whom a page can ask, what each is
// told and answers with, whose limits count, stops, waits, pages loaded again and the note. Usage: node test/play-guests.mjs
import assert from "node:assert/strict";
import { mock } from "node:test";
import { page, say, service, test, w, worksWeb } from "./support/works.mjs";

const soon = () => new Promise((resolve) => setTimeout(resolve, 2));

/** Three of one home, each with its own model, chat and limit. */
function household({ host = {}, mochi = {}, kiki = {} } = {}) {
  const home = {};
  return {
    home,
    host: service({ home, ...host }),
    mochi: service({ home, me: { id: "mochi", name: "麻薯", avatar: "/r/mochi/avatar/1" }, persona: "MOCHI PERSONA", ...mochi }),
    kiki: service({ home, me: { id: "kiki", name: "Kiki", avatar: null }, persona: "KIKI PERSONA", ...kiki })
  };
}
const move = (more = {}) => ({ instruction: "出牌", reply: { cards: "3" }, ...more });

await test("a page hears of the other residents that play, by id, name and picture and nothing else", async () => {
  const { host, mochi, home } = household({ kiki: { cfg: { PLAYGROUND_PLAYS: "0" } } });
  const { id } = host.works.create({ source: page(), maker: "user" }).work;
  assert.deepEqual(JSON.parse((await worksWeb(host.works, "GET guests", { id })).text), { guests: [{ id: "mochi", name: "麻薯", avatar: "/r/mochi/avatar/1" }] });
  const theirs = mochi.works.create({ source: page(), maker: "user" }).work.id;
  assert.deepEqual((await mochi.works.guests(theirs)).map((one) => one.id), ["default"], "from another one's page the first resident is a guest");
  // One that cannot be reached is left out, and the rest are there.
  home.broken = { asGuest() { throw new Error("gone"); } };
  assert.deepEqual((await host.works.guests(id)).map((one) => one.id), ["mochi"]);
  host.works.allow(id, { play: false });
  assert.deepEqual(await host.works.guests(id), []);
  assert.deepEqual(await service().works.guests("w_000000000000"), []);
});

await test("a guest answers as itself, with its own model, chat, limit and usage; the work and its log stay where the page is", async () => {
  const chat = [say("user", "麻薯今天乖吗"), say("assistant", "很乖")];
  const { host, mochi, kiki } = household({
    host: { answers: ['{"cards":"3","say":"我先"}', '{"cards":"9"}'], chat: [say("user", "HOST CHAT"), say("assistant", "嗯")] },
    mochi: { answers: ['{"cards":"4","say":"压你"}', '{"cards":"6"}', '{"cards":"K"}'], chat, beside: {} }, kiki: { answers: ['{"cards":"5"}'] }
  });
  const { id } = host.works.create({ source: page("SECRET SOURCE"), maker: "user" }).work;
  await host.works.event(id, { text: "发牌了" });
  // Its own id is the same as none.
  assert.equal((await host.works.play(id, "1", move({ who: "default", state: { hand: "HOST HAND" } }))).answer.cards, "3");
  assert.deepEqual((await host.works.play(id, "2", move({ who: "mochi", unnamed: true, state: { hand: "MOCHI HAND" } }))).answer, { cards: "4", say: "压你" });
  assert.equal((await host.works.play(id, "3", move({ who: "kiki" }))).answer.cards, "5");
  assert.deepEqual([host, mochi, kiki].map((one) => [one.calls.length, one.works.playsUsed(), one.usage.length]), [[1, 1, 1], [1, 1, 1], [1, 1, 1]]);
  // Mochi: after its own chat; the host's move is by name, and nothing of the host's chat, hand or the source is there.
  const prompt = mochi.calls[0].prompt;
  assert.deepEqual([prompt[0].content, prompt[1].content[0].text, prompt.length], ["THE CHAT", "麻薯今天乖吗", 4]);
  const asked = prompt.at(-1).content[0].text;
  assert.match(asked, /^\(Not from them: 「五子棋」, a page they have open from the playground of 小满[\s\S]*"小满" is another resident of this home\)[\s\S]*发牌了[\s\S]*小满: \{"cards":"3"\} 「我先」/);
  assert.ok(asked.includes("MOCHI HAND") && !asked.includes('"who"') && !asked.includes("unnamed") && !/you: /.test(asked));
  assert.ok(!/HOST CHAT|HOST HAND|SECRET SOURCE/.test(JSON.stringify(prompt)));
  // Kiki's model cannot be sent the chat: its own persona, under a guest's rules.
  assert.match(kiki.calls[0].prompt[0].content, /^KIKI PERSONA\n\n[\s\S]*playground of another resident/);
  // Each tells its own earlier moves from the others'.
  await host.works.play(id, "4", move({ who: "mochi" }));
  const again = mochi.calls[1].prompt.at(-1).content[0].text;
  assert.match(again, /小满: \{"cards":"3"\}[\s\S]*you: \{"cards":"4"\} 「压你」[\s\S]*Kiki: \{"cards":"5"\}/);
  await host.works.play(id, "5", move());
  assert.match(host.calls[1].prompt.at(-1).content[0].text, /"麻薯", "Kiki" are other residents[\s\S]*you: \{"cards":"3"\}[\s\S]*麻薯: \{"cards":"4"\}/);
  // What only that seat was told is not how the work stands: the host reads that in its chat.
  assert.equal(host.works.look(id).state, '{"hand":"HOST HAND"}');
  assert.match(host.works.noteFor(id), /"麻薯", "Kiki" are other residents of this home, playing too\.[\s\S]*- [^\n]* 麻薯: /);
  assert.ok(!host.works.mementos(id).some(({ kind }) => kind.startsWith("played")));
  assert.deepEqual([mochi.works.list(), mochi.told, mochi.notes.count(id)], [[], [], 0]);
  // Let through to a site, a guest plays with its persona alone too.
  host.works.allow(id, { host: "cdn.example.com", on: true });
  assert.equal((await host.works.play(id, "6", move({ who: "mochi" }))).answer.cards, "K");
  assert.match(mochi.calls[2].prompt[0].content, /^MOCHI PERSONA/);
  assert.ok(!JSON.stringify(mochi.calls[2].prompt).includes("乖吗") && mochi.calls[2].tools === undefined);
});

await test("a guest that is not there or does not play is denied; its limits are its own, and the page learns no more than the code", async () => {
  const { host, mochi, kiki } = household({ host: { cfg: { PLAYGROUND_PLAYS: "1" }, answers: ['{"cards":"3"}'] }, mochi: { cfg: { PLAYGROUND_PLAYS: "2" }, answers: ['{"cards":"4"}', '{"cards":"5"}'] },
    kiki: { answers: [() => { throw new Error("KIKI PROVIDER fell over"); }, ...Array(30).fill('{"cards":"6"}')] } });
  const { id } = host.works.create({ source: page(), maker: "user" }).work;
  for (const who of ["nobody", "../mochi", "7"]) assert.equal((await host.works.play(id, "1", move({ who }))).code, "denied", who);
  for (const who of [7, 0, null, ["mochi"], { id: "mochi" }, true]) {
    const refused = await host.works.play(id, "1", move({ who }));
    assert.deepEqual([refused.code, /who .*字符串/.test(refused.error)], ["failed", true], JSON.stringify(who));
  }
  assert.equal(mochi.calls.length + host.calls.length, 0);
  assert.equal((await host.works.play(id, "2", move())).answer.cards, "3");
  assert.equal((await host.works.play(id, "3", move())).code, "limit");
  // The host has none left, and its guests have theirs.
  for (const cards of ["4", "5"]) assert.equal((await host.works.play(id, "4", move({ who: "mochi" }))).answer.cards, cards);
  assert.deepEqual(await host.works.play(id, "5", move({ who: "mochi" })), { code: "limit", error: "今日陪玩次数已达上限" });
  assert.deepEqual([host.works.playsUsed(), mochi.works.playsUsed()], [1, 2]);
  const error = console.error;
  console.error = () => {};
  assert.deepEqual(await host.works.play(id, "6", move({ who: "kiki" })), { code: "failed", error: "请求失败" });
  console.error = error;
  const codes = [];
  for (let i = 0; i < 20; i++) codes.push((await host.works.play(id, `k${i}`, move({ who: "kiki" }))).code);
  assert.deepEqual(codes.slice(18), [undefined, "busy"], "twenty a minute, the failed one among them");
  host.works.allow(id, { play: false });
  assert.equal((await host.works.play(id, "7", move({ who: "kiki" }))).code, "denied");
  const off = household({ mochi: { cfg: { PLAYGROUND_PLAYS: "0" } } });
  const other = off.host.works.create({ source: page(), maker: "user" }).work.id;
  assert.equal((await off.host.works.play(other, "1", move({ who: "mochi" }))).code, "denied");
  assert.equal(off.mochi.calls.length, 0);
});

await test("with the host's own plays at 0 nobody plays on its pages, and there is no sitting", async () => {
  const { host, mochi } = household({ host: { cfg: { PLAYGROUND_PLAYS: "0" } } });
  const { id } = host.works.create({ source: page(), maker: "user" }).work;
  assert.deepEqual(await host.works.guests(id), []);
  assert.equal((await host.works.play(id, "1", move({ who: "mochi" }))).code, "denied");
  assert.equal((await host.works.play(id, "2", move())).code, "limit", "as it was without who");
  assert.deepEqual([mochi.calls.length, host.wakes.length, await host.works.putAway(id)], [0, 0, { writing: false }]);
});

await test("a guest has one part at a time: two hosts, or a page of its own, find it busy", async () => {
  let go;
  const held = () => new Promise((resolve) => { go = () => resolve('{"cards":"4"}'); });
  const { host, mochi, kiki } = household({ mochi: { answers: [held, held] } });
  const [here, there, own] = [host, kiki, mochi].map((one) => one.works.create({ source: page(), maker: "user" }).work.id);
  const asked = async (n) => { while (mochi.calls.length < n) await soon(); };
  const first = host.works.play(here, "1", move({ who: "mochi" }));
  await asked(1);
  assert.equal((await kiki.works.play(there, "1", move({ who: "mochi" }))).code, "busy");
  assert.equal((await mochi.works.play(own, "1", move())).code, "busy");
  go();
  assert.equal((await first).answer.cards, "4");
  const mine = mochi.works.play(own, "2", move());
  await asked(2);
  assert.equal((await host.works.play(here, "2", move({ who: "mochi" }))).code, "busy");
  go();
  assert.equal((await mine).answer.cards, "4");
  assert.equal(mochi.works.playsUsed(), 2);
});

await test("a stop on its way before the question: the guest's model is never asked", async () => {
  const { host, mochi, home } = household({ host: { answers: ['{"cards":"3"}'] }, mochi: { answers: ['{"cards":"4"}'] } });
  const { id } = host.works.create({ source: page(), maker: "user" }).work;
  // While it is still looked up.
  const early = host.works.play(id, "1", move({ who: "mochi" }));
  host.works.stop(id, "1");
  assert.equal((await early).code, "cancelled");
  // Sent, but slower than the stop that follows it.
  let arrived;
  const real = home.mochi;
  home.mochi = { asGuest: () => real.asGuest(), stopFor: (call) => real.stopFor(call), playFor: (question) => new Promise((resolve) => { arrived = () => resolve(real.playFor(question)); }) };
  const late = host.works.play(id, "2", move({ who: "mochi" }));
  while (!arrived) await soon();
  host.works.stop(id, "2");
  await soon();
  arrived();
  assert.equal((await late).code, "cancelled");
  assert.equal(mochi.calls.length, 0);
  assert.equal((await host.works.play(id, "3", move())).answer.cards, "3");
});

await test("a guest that never answers does not keep the page: a stop or the longest wait lets it go on", async () => {
  const { host, home } = household({ host: { answers: ['{"cards":"3"}', '{"cards":"5"}'] } });
  const { id } = host.works.create({ source: page(), maker: "user" }).work;
  const stopped = [];
  let asked = 0;
  const never = new Promise(() => {});
  const real = home.mochi;
  home.mochi = { asGuest: () => real.asGuest(), stopFor: (call) => { stopped.push(call); }, playFor: () => { asked += 1; return never; } };
  const settle = async (done) => { for (let i = 0; i < 20 && !done(); i++) await new Promise((resolve) => setImmediate(resolve)); };
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const going = host.works.play(id, "1", move({ who: "mochi" }));
    await settle(() => asked === 1);
    host.works.stop(id, "1");
    mock.timers.tick(1_500);
    assert.equal((await going).code, "cancelled");
    assert.equal(stopped.length, 1);
    let ended;
    void host.works.play(id, "2", move({ who: "mochi" })).then((result) => { ended = result; });
    await settle(() => asked === 2);
    mock.timers.tick(240_000);
    await settle(() => ended);
    assert.equal(ended, undefined, "it may take as long as two calls to its model do");
    mock.timers.tick(15_000);
    await settle(() => ended);
    assert.deepEqual([ended.code, stopped.length], ["timeout", 2], "given up on, it is told to stop too");
    // Not even saying whether it is there.
    home.mochi = { asGuest: () => never };
    let listed;
    void host.works.guests(id).then((all) => { listed = all; });
    await settle(() => false);
    mock.timers.tick(5_000);
    await settle(() => listed);
    assert.deepEqual(listed.map((one) => one.id), ["kiki"]);
    ended = undefined;
    void host.works.play(id, "3", move({ who: "mochi" })).then((result) => { ended = result; });
    await settle(() => false);
    mock.timers.tick(5_000);
    await settle(() => ended);
    assert.equal(ended.code, "timeout");
  } finally {
    mock.timers.reset();
  }
  assert.equal((await host.works.play(id, "4", move())).answer.cards, "3");
});

await test("a guest that is slow to take the note, or fails to, holds nothing up at the host", async (now = Date.now) => {
  let at = now();
  Date.now = () => at;
  const error = console.error;
  const logged = [];
  console.error = (...said) => { logged.push(said); };
  try {
    const { host, mochi, kiki, home } = household({ host: { answers: ['{"note":"SECRET 小结"}', '{"note":"第二张"}'] }, mochi: { answers: ['{"cards":"4"}'] }, kiki: { answers: ['{"cards":"5"}'] } });
    const works = [1, 2].map((n) => host.works.create({ source: page(String(n)), maker: "user", name: `牌${n}` }).work.id);
    for (const [n, who] of ["mochi", "kiki"].entries()) {
      host.works.open(works[n]);
      await host.works.play(works[n], "1", move({ who }));
      await host.works.event(works[n], { text: "完" });
      await host.works.putAway(works[n]);
      await host.works.putAway(works[n], true);
    }
    // Mochi is in the middle of a turn; Kiki cannot be written to.
    let turnOver;
    mochi.state.telling = () => new Promise((resolve) => { turnOver = resolve; });
    home.kiki = { noteAsGuest() { throw new Error("SECRET reason"); } };
    at += 10_000;
    await host.works.wrapUp();
    assert.equal(host.told.length, 4, "both notes are written");
    await Promise.all(host.later);
    assert.equal(mochi.told.length, 0);
    assert.deepEqual(logged, [["playground: a guest got no note", { id: "kiki" }]]);
    turnOver();
    await Promise.all(mochi.later);
    assert.equal(mochi.told.length, 2, "it has it once its turn is over");
  } finally {
    Date.now = now;
    console.error = error;
  }
});

await test("a stop reaches the guest's model, also before the question does, and the next question can go at once", async () => {
  let aborted = 0;
  const wait = ({ abortSignal }) => new Promise((resolve, reject) => abortSignal.addEventListener("abort", () => { aborted += 1; reject(abortSignal.reason); }));
  const { host, mochi } = household({ mochi: { answers: [wait, '{"cards":"4"}'] } });
  const { id } = host.works.create({ source: page(), maker: "user" }).work;
  const going = host.works.play(id, "1", move({ who: "mochi" }));
  while (!mochi.calls.length) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await host.works.play(id, "2", move())).code, "busy", "one at a time at the page, whoever it is");
  host.works.stop(id, "2");
  assert.equal(aborted, 0);
  host.works.stop(id, "1");
  assert.equal((await going).code, "cancelled");
  assert.equal(aborted, 1);
  assert.equal(host.notes.count(id), 0);
  assert.equal((await host.works.play(id, "3", move({ who: "mochi" }))).answer.cards, "4");
  mochi.works.stopFor("late");
  assert.equal((await mochi.works.playFor({ call: "late" })).code, "cancelled");
  assert.equal(mochi.calls.length, 2);
});

await test("the host's note says whose moves were whose, and goes to each guest that played without a call", async (now = Date.now) => {
  let at = now();
  Date.now = () => at;
  try {
    const { host, mochi, kiki, home } = household({ host: { answers: ['{"cards":"3"}', '{"note":"我输给了麻薯。"}'] }, mochi: { answers: ['{"cards":"4"}'] }, kiki: { answers: ['{"cards":"5"}'] } });
    const { id } = host.works.create({ source: page("", '<meta name="resident-window" content="icon=🃏">'), maker: "user" }).work;
    host.works.open(id);
    for (const who of [undefined, "mochi", "kiki"]) await host.works.play(id, "1", move({ who }));
    await host.works.event(id, { text: "麻薯赢了" });
    delete home.kiki;
    assert.deepEqual(await host.works.putAway(id), { writing: true }, "three parts, whoever had them, are a game");
    at += 10_000;
    await host.works.wrapUp();
    assert.match(host.calls[1].prompt.at(-1).content[0].text, /what they did is not yours[\s\S]*you: \{"cards":"3"\}[\s\S]*麻薯: \{"cards":"4"\}/);
    assert.equal(host.told[1].parts[0].text, "我输给了麻薯。");
    await Promise.all([...host.later, ...mochi.later]);
    const [line, note] = mochi.told;
    assert.ok(w.isWrapLine(line.parts[0].text));
    assert.match(line.parts[0].text, /^\(Not from them: you had a seat in 「五子棋」 from 小满's playground/);
    assert.deepEqual([note.role, note.parts[0].text, note.metadata.played.name, note.metadata.played.icon], ["assistant", "小满 写的：我输给了麻薯。", "五子棋", "🃏"]);
    assert.deepEqual([mochi.calls.length, mochi.told.length], [1, 2]);
    assert.equal(kiki.told.length, 0, "one that was deleted meanwhile is not brought back");
  } finally {
    Date.now = now;
  }
});

await test("a later run of the page takes over from an earlier one, here and at a guest; never the other way round", async () => {
  for (const who of [undefined, "mochi"]) {
    const signals = [];
    const wait = ({ abortSignal }) => new Promise((resolve, reject) => { signals.push(abortSignal); abortSignal.addEventListener("abort", () => reject(abortSignal.reason)); });
    const answers = [wait, wait, '{"cards":"3"}', '{"cards":"4"}'];
    const { host, mochi } = household({ host: { answers }, mochi: { answers } });
    const seat = who ? mochi : host;
    const { id } = host.works.create({ source: page(), maker: "user" }).work;
    const other = host.works.create({ source: page("other"), maker: "user", name: "别的" }).work.id;
    const [first, second, third] = [1, 2, 3].map(() => host.works.open(id).run);
    assert.ok(first < second && second < third, "also when opened within the same moment");
    const ask = (run, call = "1", work = id) => host.works.play(work, call, move({ who }), run);
    const thinking = async (n) => { while (signals.length < n) await soon(); };
    const old = ask(first);
    await thinking(1);
    assert.equal((await ask(first, "2")).code, "busy", "the same run asks twice");
    assert.equal((await ask(undefined)).code, "busy", "a page from before runs had numbers waits, as it did");
    assert.equal((await ask(host.works.open(other).run, "1", other)).code, "busy", "another work is no later run of this one");
    const next = ask(second);
    assert.deepEqual(await old, { code: "busy", error: "已在其他窗口继续" });
    assert.ok(signals[0].aborted);
    await thinking(2);
    // Both pages are open and go on asking: the earlier one does not get it back.
    for (let i = 0; i < 3; i++) assert.equal((await ask(first)).code, "busy");
    host.works.stop(id, "1", first);
    assert.equal(signals[1].aborted, false, "the first call of an earlier run is another call");
    // Two at once: the last one stays, and the one between never gets to a model.
    const fourth = host.works.open(id).run;
    const [between, last] = [ask(third), ask(fourth)];
    assert.equal((await next).code, "busy");
    assert.equal((await between).code, "busy");
    assert.equal((await last).answer.cards, "3");
    assert.deepEqual([seat.calls.length, seat.works.playsUsed()], [3, 3], "the two that were stopped had counted");
    assert.equal(host.notes.count(id), 1, "only what was answered is in the log");
    assert.equal((await ask(first)).answer.cards, "4", "with nobody else asking, an earlier page plays on");
  }
});

await test("a question taken over before its model was asked counts nothing", async () => {
  const { host } = household({ host: { answers: ['{"cards":"3"}'] } });
  const { id } = host.works.create({ source: page(), maker: "user" }).work;
  const [first, second] = [host.works.open(id).run, host.works.open(id).run];
  const old = host.works.play(id, "1", move(), first);
  const next = host.works.play(id, "1", move(), second);
  assert.equal((await old).code, "busy");
  assert.equal((await next).answer.cards, "3");
  assert.deepEqual([host.calls.length, host.works.playsUsed()], [1, 1]);
});

await test("a stop that names no run stops whatever is asked: an older page's, and 陪玩 switched off", async () => {
  for (const who of [undefined, "mochi"]) for (const stop of [(works, id) => works.stop(id, "1"), (works, id) => works.stop(id), (works, id) => works.allow(id, { play: false })]) {
    let aborted = 0;
    const wait = ({ abortSignal }) => new Promise((resolve, reject) => abortSignal.addEventListener("abort", () => { aborted += 1; reject(abortSignal.reason); }));
    const { host, mochi } = household({ host: { answers: [wait] }, mochi: { answers: [wait] } });
    const { id } = host.works.create({ source: page(), maker: "user" }).work;
    const going = host.works.play(id, "1", move({ who }), host.works.open(id).run);
    while (!(who ? mochi : host).calls.length) await soon();
    stop(host.works, id);
    assert.equal((await going).code, "cancelled");
    assert.equal(aborted, 1);
  }
});
