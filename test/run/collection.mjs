import assert from "node:assert/strict";
import { MOCK, log, web, step } from "./helpers.mjs";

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
    assert.deepEqual(listed.items.map(({ id, name, type, date, thumb, width }) => ({ id, name, type, date, thumb, width })), [
      { id: fileKept.data.item, name: "original.pdf", type: "application/pdf", date: "2026-12-24", thumb: null, width: null },
      { id: kept.data.item, name: "图片 2026-12-23.png", type: "image/png", date: "2026-12-23", thumb: small.thumb, width: 30 }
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

    assert.match((await json("/web/collection/keep", { key: "0".repeat(32), name: "x.txt" })).data.error, /已被清理/);
    for (const nothing of [{}, { message: withPictures.id }, { key: "../x" }]) assert.equal((await json("/web/collection/keep", nothing)).status, 400);
    assert.equal((await json("/web/collection/let-go", { item: "../memories/1" })).status, 400);
    assert.deepEqual((await json("/web/collection/let-go", { item: kept.data.item })).data, { ok: true });
    assert.deepEqual((await json("/web/collection/let-go", { item: kept.data.item })).data, { ok: true }, "let go already is what was asked for");
    assert.deepEqual(await stateOf(picture), { ready: true, item: "" });
    assert.equal((await web(`/web/picture?id=${encodeURIComponent(withPictures.id)}&n=1`, KEY)).status, 200, "still in the chat");
  });
}
