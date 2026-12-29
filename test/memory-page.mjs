// 长期记忆 on the web door (src/resident/memory-service.ts, src/routes/memory.ts) over a fake Aelios, without a Worker.
// Usage: node test/memory-page.mjs
import assert from "node:assert/strict";
import { fakeMemory } from "./support/fake-memory.mjs";
import { memoryDoor, throughFetch } from "./support/memory-door.mjs";

const KEYS = { main: "", im: "default" };
function set(config = { key: "main", namespace: "home" }) {
  const fake = fakeMemory({ keys: KEYS });
  throughFetch(fake);
  return { fake, door: memoryDoor(config) };
}
const ids = (answer) => answer.data.items.map((item) => item.id);
const LISTS = ["/web/memory", "/web/memory?q=%E5%AF%86", "/web/memory/precious", "/web/memory/notebook"];

// The page gets an id, the words and a day, and nothing else; what was learned from the web is not a memory of theirs.
{
  const { fake, door } = set();
  for (let n = 1; n <= 40; n += 1) fake.add("memory", "home", { content: `第 ${n} 件事` });
  fake.add("memory", "home", { type: "world_fact", content: "第 1 种企鹅" });
  fake.add("memory", "default", { content: "第 1 件别人的事" });
  const first = await door.ask("/web/memory");
  assert.deepEqual([first.status, first.data.ready, first.data.items.length], [200, true, 30]);
  assert.deepEqual(first.data.items[0], { id: "memory_40", text: "第 40 件事", date: fake.memory[39].created_at, seen: fake.memory[39].updated_at, sourced: false });
  const second = await door.ask(`/web/memory?cursor=${encodeURIComponent(first.data.next)}`);
  assert.deepEqual([second.data.items.length, second.data.next], [10, null]);
  assert.equal(fake.log.length, 2, "the list says itself which space it is from: nothing more is asked");
  fake.knowsExclude = false;
  assert.ok(!ids(await door.ask("/web/memory")).includes("memory_41"), "an Aelios from before exclude_type");
  assert.deepEqual(ids(await door.ask(`/web/memory?q=${encodeURIComponent("第 1 件")}`)), ["memory_1"], "searched in its own space, without what came from the web");
  assert.equal(fake.log.at(-1).body.types.length, 8);
  fake.add("memory", "home", { content: "第 1 件没有记录的", backed: false, created_at: "1970-01-01T00:00:00.000Z" });
  assert.deepEqual(ids(await door.ask(`/web/memory?q=${encodeURIComponent("第 1 件")}`)), ["memory_1"], "nor one with no memory behind it");
}

// A key bound to default, for a resident whose space is another: nothing of default is shown, changed or taken out.
{
  const { fake, door } = set({ key: "im", namespace: "home" });
  const theirs = Object.fromEntries(["memory", "precious", "notebook"].map((kind) => [kind, fake.add(kind, "default", { name: "密", content: "default 的密" })]));
  for (const path of LISTS) {
    const { status, data } = await door.ask(path);
    assert.deepEqual([status, data], [200, { ready: false, items: [], next: null }], path);
  }
  const tries = [door.ask(`/web/memory/page?id=${theirs.notebook.id}`)];
  for (const [kind, row] of Object.entries(theirs)) {
    tries.push(door.ask("/web/memory/delete", { kind, id: row.id }), door.ask("/web/memory/save", { kind, id: row.id, text: "改", seen: row.updated_at }));
  }
  for (const { status, data } of await Promise.all(tries)) assert.deepEqual([status, Object.keys(data)], [400, ["error"]]);
  assert.ok(!fake.log.some((call) => call.kind !== "memory"), "precious and the notebook are not even asked: they would answer from default");
  assert.deepEqual(["memory", "precious", "notebook"].map((kind) => fake[kind][0].content), Array(3).fill("default 的密"));
  // The connection changed to one that fits, and back: what was found out about the one says nothing about the other.
  door.config = { ...door.config, namespace: "default" };
  for (const path of LISTS) assert.equal((await door.ask(path)).data.items.length, 1, `${path} on its own space`);
  door.config = { ...door.config, namespace: "home" };
  for (const path of LISTS.slice(1)) assert.equal((await door.ask(path)).data.ready, false);
}

// The key changed within the ten minutes a space is remembered for: found out anew for this one.
{
  const { fake, door } = set();
  for (const space of ["home", "default"]) for (const kind of ["memory", "precious", "notebook"]) fake.add(kind, space, { name: "密", content: `${space} 的密` });
  for (const path of LISTS) assert.equal((await door.ask(path)).data.items.length, 1);
  door.config = { ...door.config, key: "im" };
  for (const path of LISTS.toReversed()) assert.deepEqual([(await door.ask(path)).data.ready, (await door.ask(path)).data.items], [false, []], path);
  assert.equal((await door.ask("/web/memory/delete", { kind: "notebook", id: fake.notebook[1].id })).status, 400);
  assert.equal(fake.notebook.length, 2);
  door.config = { ...door.config, key: "main" };
  assert.equal((await door.ask("/web/memory/notebook")).data.items.length, 1);
}

// Correcting a memory, as in Aelios' admin page: the words change, and its kind, weight and tags stay as they are.
{
  const { fake, door } = set();
  const made = fake.add("memory", "home", { content: "她住在三楼", type: "preference" });
  const saved = await door.ask("/web/memory/save", { kind: "memory", id: made.id, text: "她住在四楼\n" });
  assert.deepEqual(saved, { status: 200, data: { id: made.id, text: "她住在四楼", date: made.created_at, seen: made.updated_at, sourced: false } });
  assert.deepEqual(fake.log.at(-1).body, { namespace: "home", content: "她住在四楼" });
  assert.deepEqual([made.type, made.importance, made.tags], ["preference", 0.5, ["private-tag"]]);
  const decided = fake.add("memory", "home", { content: "决定", decision: true });
  assert.deepEqual((await door.ask("/web/memory/save", { kind: "memory", id: decided.id, text: "另一个" })).data, { error: "此记忆不支持修改" });
  assert.equal((await door.ask("/web/memory/save", { kind: "memory", id: made.id, text: "  " })).status, 400);
  const precious = fake.add("precious", "home", { content: "原话" });
  assert.equal((await door.ask("/web/memory/save", { kind: "precious", id: precious.id, text: "改" })).status, 400);
}

// Only proofread: the sources stay, and the page is told no more than that there are some.
{
  const { fake, door } = set();
  const made = fake.add("memory", "home", { content: "喜欢蓝色。。", source_message_ids: ["msg_a", "msg_b"] });
  const save = (text, more) => door.ask("/web/memory/save", { kind: "memory", id: made.id, text, ...more });
  const item = (await door.ask("/web/memory")).data.items[0];
  assert.deepEqual(item, { id: made.id, text: "喜欢蓝色。。", date: made.created_at, seen: made.updated_at, sourced: true });
  assert.equal((await door.ask(`/web/memory?q=${encodeURIComponent("蓝色")}`)).data.items[0].sourced, true, "found by searching too");
  const proofread = await save("喜欢蓝色。", { seen: item.seen, proofread: true });
  assert.deepEqual([proofread.status, proofread.data.sourced, proofread.data.seen, made.source_message_ids], [200, true, made.updated_at, ["msg_a", "msg_b"]]);
  assert.deepEqual(fake.log.at(-1).body, { namespace: "home", content: "喜欢蓝色。", expected_updated_at: item.seen, proofread: true });

  // Changed since it was opened: not written over. The same words there already are an earlier save whose answer was lost.
  assert.deepEqual(await save("喜欢绿色。", { seen: item.seen, proofread: true }), { status: 409, data: { error: "此记忆已在别处更新，请复制修改内容后重新打开" } });
  assert.equal(made.content, "喜欢蓝色。");
  assert.deepEqual((await save("喜欢蓝色。", { seen: item.seen, proofread: true })).data, proofread.data);

  const edited = await save("喜欢绿色。", { seen: made.updated_at, proofread: false });
  assert.deepEqual([edited.data.sourced, made.source_message_ids, "proofread" in fake.log.at(-1).body], [false, [], false]);

  // An Aelios from before it: not offered, and a correction goes as it always did.
  fake.knowsProofread = false;
  const old = fake.add("memory", "home", { content: "旧的。。", source_message_ids: ["msg_c"] });
  assert.equal((await door.ask("/web/memory")).data.items[0].sourced, false);
  assert.equal((await door.ask("/web/memory/save", { kind: "memory", id: old.id, text: "旧的。", seen: "earlier" })).status, 200);
  assert.deepEqual([old.content, old.source_message_ids], ["旧的。", []]);
}

// The notebook, which the resident writes too: a page changed since it was opened is not written over.
{
  const { fake, door } = set();
  const made = fake.add("notebook", "home", { name: "进度", content: "第一章" });
  assert.deepEqual((await door.ask("/web/memory/notebook")).data.items, [{ id: made.id, name: "进度", date: made.updated_at }]);
  const { data: page } = await door.ask(`/web/memory/page?id=${made.id}`);
  assert.deepEqual(page, { id: made.id, name: "进度", date: made.updated_at, text: "第一章" });
  Object.assign(made, { content: "第二章", updated_at: fake.now() });
  const save = (text, seen) => door.ask("/web/memory/save", { kind: "notebook", id: made.id, text, seen });
  assert.deepEqual(await save("我写的", page.date), { status: 409, data: { error: "此页在编辑期间已更新" } });
  assert.equal(made.content, "第二章");
  assert.equal((await save("我写的")).status, 409);
  const kept = await save("我写的", made.updated_at);
  assert.deepEqual([kept.status, made.content, kept.data.date], [200, "我写的", made.updated_at]);
  assert.equal((await save("我写的", page.date)).status, 200, "sent again after its answer was lost: it is there already");
  assert.equal((await save("再写", kept.data.date)).status, 200);
}

// Taking out: what was made from a memory goes too, and one gone already is as asked for.
{
  const { fake, door } = set();
  const made = fake.add("memory", "home", { content: "原事" });
  const from = fake.add("memory", "home", { content: "整理出的", from: made.id });
  assert.deepEqual((await door.ask("/web/memory/delete", { kind: "memory", id: made.id })).data, { gone: [made.id, from.id] });
  assert.deepEqual(await door.ask("/web/memory/delete", { kind: "memory", id: made.id }), { status: 200, data: { gone: [made.id] } });
  for (const kind of ["precious", "notebook"]) {
    const one = fake.add(kind, "home", { name: "页", content: "话" });
    assert.equal((await door.ask("/web/memory/delete", { kind, id: one.id })).status, 200);
    assert.equal(fake[kind].length, 0);
  }
  const calls = fake.log.length;
  // An id that would make another address of it, or none: DELETE /v1/notebook is for all of its pages.
  for (const id of ["", ".", "..", null, "x".repeat(300)]) assert.equal((await door.ask("/web/memory/delete", { kind: "notebook", id })).status, 400);
  assert.equal((await door.ask("/web/memory/delete", { kind: "journal", id: "a" })).status, 400);
  assert.equal(fake.log.length, calls);
  await door.ask("/web/memory/delete", { kind: "notebook", id: "a/../b?confirm=all" });
  assert.equal(fake.log.at(-1).id, "a/../b?confirm=all");
}

// Without Aelios, out of reach, and with a wrong key. A 401 would sign the page out of the web door.
{
  const { fake, door } = set(null);
  assert.equal((await door.ask("/web/memory")).data.ready, false);
  assert.equal(fake.log.length, 0);
  const other = memoryDoor({ key: "main", namespace: "home" });
  fake.down = true;
  for (const path of LISTS) assert.deepEqual(await other.ask(path), { status: 400, data: { error: "无法连接 Aelios，请重试" } }, path);
  fake.down = false;
  other.config = { ...other.config, key: "wrong" };
  for (const path of LISTS) assert.deepEqual(await other.ask(path), { status: 400, data: { error: "API Key 不正确" } }, path);
}
console.log("PASS 长期记忆: its own space only, corrected, a notebook page not written over, taking out");
