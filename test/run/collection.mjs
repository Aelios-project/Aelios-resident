import assert from "node:assert/strict";
import { MOCK, WORKER, log, web, step } from "./helpers.mjs";

/** Part of the `web` stage, after pictures and files have been sent: they are what is kept here. */
export async function collectionSteps({ KEY, json, lines }) {
  await step("收藏: a picture and a file of the chat go into Aelios' collection once, are listed and read back, and let go", async () => {
    const all = await lines();
    const withPictures = all.findLast((line) => line.pictures === 2);
    const file = all.findLast((line) => line.attached?.length === 2).attached[1];
    const picture = { message: withPictures.id, n: 1 };
    const seen = async (kind) => (await log()).filter((entry) => entry.kind === "aelios.collection" && entry.method === kind);
    const fault = (collection) => fetch(`${MOCK}/__faults`, { method: "POST", body: JSON.stringify({ collection }), headers: { "content-type": "application/json" } });
    const stateOf = async (ref) => (await json(`/web/collection/state?${new URLSearchParams(ref)}`)).data;

    // An Aelios without a bucket for it, or from before it: nothing to keep into, so the page shows no star.
    for (const without of ["off", "old"]) {
      await fault(without);
      assert.deepEqual(await stateOf(picture), { ready: false, item: "" }, without);
      assert.deepEqual((await json("/web/collection")).data, { ready: false, items: [], next: null }, without);
      assert.equal((await json("/web/collection/keep", picture)).status, 400, without);
    }
    // Away for a moment is not "nothing there": the page keeps what it has.
    await fault("down");
    assert.match((await json("/web/collection")).data.error, /无法连接 Aelios/);
    assert.deepEqual(await stateOf(picture), { ready: false, item: "" });
    await fault("on");

    assert.deepEqual(await stateOf(picture), { ready: true, item: "" });
    const small = { thumb: "data:image/webp;base64,AAAA", width: 30, height: 20 };
    const kept = await json("/web/collection/keep", { ...picture, date: "2026-12-23", small });
    assert.match(kept.data.item, /^col_[0-9a-f]{32}$/, JSON.stringify(kept.data));
    assert.deepEqual((await json("/web/collection/keep", { ...picture, date: "2026-12-23", small })).data, kept.data, "kept twice, it is there once");
    assert.deepEqual(await stateOf(picture), { ready: true, item: kept.data.item });
    assert.deepEqual(await stateOf({ ...picture, n: 0 }), { ready: true, item: "" }, "the other picture of that message is another one");
    // The name of a file of hers is only on the page: it says it.
    const fileKept = await json("/web/collection/keep", { key: file.key, name: file.name, date: "2026-12-24" });
    const listed = (await json("/web/collection")).data;
    assert.deepEqual(listed.items.map(({ id, name, type, date, thumb, width, here }) => ({ id, name, type, date, thumb, width, here })), [
      { id: fileKept.data.item, name: "original.pdf", type: "application/pdf", date: "2026-12-24", thumb: null, width: null, here: true },
      { id: kept.data.item, name: "图片 2026-12-23.png", type: "image/png", date: "2026-12-23", thumb: small.thumb, width: 30, here: true }
    ]);
    const [sentPicture] = (await seen("POST")).filter((entry) => entry.query.client_key?.includes("/picture/")).slice(-2);
    assert.equal(sentPicture.query.client_key, `aelios-resident/default/picture/${withPictures.id}/1`);
    assert.ok(Number(sentPicture.length) > 0, "sent with its length: Aelios streams it into the bucket");

    const original = await web(`/web/collection/file?item=${fileKept.data.item}`, KEY);
    assert.equal(original.status, 200);
    assert.deepEqual([original.headers.get("content-type"), original.headers.get("content-disposition"), original.headers.get("content-security-policy")],
      ["application/octet-stream", "attachment", "sandbox"], "never a page here");
    assert.equal(await original.text(), "%PDF-1.7 synthetic fixture");
    assert.equal((await web(`/web/collection/file?item=${fileKept.data.item}`, "wrong-key")).status, 401);

    // A ticket stands in for the key, for this one file: what an <img>, a <video> or a download can send.
    const ticketOf = async (item) => (await json(`/web/collection/ticket?item=${item}`)).data.ticket;
    const open = (item, ticket, more = "", headers = {}) => fetch(`${WORKER}/web/collection/open?item=${item}&ticket=${ticket}${more}`, { headers });
    const ticket = await ticketOf(kept.data.item);
    const piece = await open(kept.data.item, ticket, "", { range: "bytes=1-3" });
    assert.deepEqual([piece.status, piece.headers.get("content-type"), piece.headers.get("content-disposition"), await piece.text()], [206, "image/png", "inline", "PNG"]);
    assert.match(piece.headers.get("content-range"), /^bytes 1-3\/\d+$/);
    assert.match(piece.headers.get("content-security-policy"), /^sandbox; default-src 'none'/);
    assert.equal(piece.headers.get("x-inner"), null);
    assert.equal((await open(kept.data.item, ticket, "&download=1")).headers.get("content-disposition"), "attachment");
    const pdf = await open(fileKept.data.item, await ticketOf(fileKept.data.item));
    assert.deepEqual([pdf.headers.get("content-type"), pdf.headers.get("content-disposition")], ["application/octet-stream", "attachment"]);
    assert.equal((await open(kept.data.item, "0".repeat(64))).status, 403);
    for (const [item, without] of [[kept.data.item, ""], ["../memories", ticket], [kept.data.item, "x"]]) assert.equal((await open(item, without)).status, 404);
    assert.equal((await web(`/web/collection/ticket?item=${kept.data.item}`, "wrong-key")).status, 401);

    assert.deepEqual((await json("/web/collection/small", { item: fileKept.data.item, thumb: "data:image/webp;base64,BBBB", width: 1, height: 1 })).data, { ok: true });
    assert.deepEqual((await json("/web/collection/small", { item: "../x", thumb: "" })).data, { ok: false });

    assert.match((await json("/web/collection/keep", { key: "0".repeat(32), name: "x.txt" })).data.error, /已被清理/);
    for (const nothing of [{}, { message: withPictures.id }, { key: "../x" }]) assert.equal((await json("/web/collection/keep", nothing)).status, 400);
    assert.equal((await json("/web/collection/let-go", { item: "../memories/1" })).status, 400);
    assert.deepEqual((await json("/web/collection/let-go", { item: kept.data.item })).data, { ok: true });
    assert.deepEqual((await json("/web/collection/let-go", { item: kept.data.item })).data, { ok: true }, "let go already is what was asked for");
    assert.deepEqual(await stateOf(picture), { ready: true, item: "" });
    assert.equal((await web(`/web/picture?id=${encodeURIComponent(withPictures.id)}&n=1`, KEY)).status, 200, "still in the chat");
  });

  await step("with COLLECT on the resident keeps things itself, in the same place as the star, and does not write over a back", async () => {
    const say = async (text, more = {}) => {
      assert.equal((await json("/web/say", { text, ...more })).data.status, "completed");
      return (await lines()).at(-1);
    };
    const collect = async (asked) => JSON.parse((await say(`收藏 ${JSON.stringify(asked)}`)).activity.find((item) => item.name === "collect").output);
    assert.equal((await say("收藏工具")).text, "没有", "off unless turned on, and then nothing of it is in a request");
    await json("/web/config", { key: "COLLECT", text: "on" });
    assert.equal((await say("收藏工具")).text, "有");

    const all = await lines();
    const pair = all.findLast((line) => line.pictures === 2);
    const latest = all.findLast((line) => line.pictures);
    if (latest.pictures === 2) assert.match((await collect({})).error, /has 2: say which/);
    const before = (await json("/web/collection")).data.items.length;
    const made = await collect({ which: latest.pictures, note: "那天的雪" });
    assert.match(made.kept, /^图片 \d{4}-\d\d-\d\d\.png$/, JSON.stringify(made));
    const state = (await json(`/web/collection/state?message=${latest.id}&n=${latest.pictures - 1}`)).data;
    assert.deepEqual([state.ready, state.note], [true, "那天的雪"], "her star on it is lit, with the line on its back");
    assert.match((await collect({ which: latest.pictures, note: "另一句" })).note, /in the album already, with these words on its back .*"那天的雪"/);

    const file = all.findLast((line) => line.attached?.length === 2).attached[0];
    const byName = await collect({ what: file.name });
    assert.equal(byName.kept, file.name);
    assert.match((await collect({ what: file.key, note: "她给的" })).note, /your line is on its back now/, "nothing was on it yet");
    assert.equal((await json("/web/collection")).data.items.length, before + 2);
    assert.match((await collect({ what: "没有这个.md" })).error, /No file called/);
    assert.match((await collect({ what: "0".repeat(32) })).error, /no longer here/);
    assert.ok(pair, "the pictures were there to keep");
    await json("/web/config", { key: "COLLECT", text: "" });
  });
}
