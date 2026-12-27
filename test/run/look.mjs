// How a resident's page looks, as its user made it (part of `web`).
import assert from "node:assert/strict";
import { PNG } from "../zip.mjs";
import { WORKER, step, web } from "./helpers.mjs";

export async function lookSteps({ KEY, json, set }) {
  await step("its name and avatar: set on its page, shown to the page, the home-screen app and its icon", async () => {
    let check = (await json("/web/check")).data;
    assert.deepEqual([check.name, check.avatar], ["住户", null]);
    assert.equal((await web("/web/config", KEY, { key: "RESIDENT_NAME", text: "名".repeat(21) })).status, 400, "at most 20 characters");
    await set({ RESIDENT_NAME: "小助手" });
    const upload = await fetch(`${WORKER}/web/avatar`, { method: "POST", headers: { "x-web-key": KEY, "content-type": "image/png" }, body: PNG });
    assert.equal(upload.status, 200, await upload.clone().text());
    const { avatar } = await upload.json();
    assert.match(avatar, /^\/avatar\/[0-9a-f]{32}$/);
    check = (await json("/web/check")).data;
    assert.deepEqual([check.name, check.avatar], ["小助手", avatar]);
    const shown = await fetch(`${WORKER}${avatar}`);
    assert.equal(shown.status, 200, "public, like a sticker");
    assert.equal(shown.headers.get("content-type"), "image/png");
    const app = await fetch(`${WORKER}/manifest.webmanifest`);
    assert.match(app.headers.get("content-type"), /manifest\+json/);
    const manifest = await app.json();
    assert.deepEqual([manifest.id, manifest.name, manifest.display, manifest.start_url], ["/", "小助手", "standalone", "/?r=default"]);
    assert.equal(manifest.icons[0].src, avatar);
    const notPicture = await fetch(`${WORKER}/web/avatar`, { method: "POST", headers: { "x-web-key": KEY, "content-type": "image/png" }, body: "hello" });
    assert.equal(notPicture.status, 400);
    const tooBig = await fetch(`${WORKER}/web/avatar`, { method: "POST", headers: { "x-web-key": KEY, "content-type": "image/png" }, body: new Uint8Array(600 * 1024) });
    assert.equal(tooBig.status, 413);
    assert.equal((await fetch(`${WORKER}/web/avatar`, { method: "POST", body: PNG })).status, 401, "only with the web key");
    assert.deepEqual((await json("/web/avatar/remove", {})).data, { id: "default", name: "小助手", avatar: null });
    assert.equal((await fetch(`${WORKER}${avatar}`)).status, 404, "a removed avatar is gone");
    assert.equal((await (await fetch(`${WORKER}/manifest.webmanifest`)).json()).icons[0].src, "/icon-192.png");
  });

  await step("the wallpaper: put up, asked for again without its bytes, never without the web key, taken away", async () => {
    const wallpaper = (more = {}) => fetch(`${WORKER}/web/wallpaper`, { ...more, headers: { "x-web-key": KEY, ...more.headers } });
    assert.equal((await wallpaper()).status, 204, "none yet");
    const put = (body) => wallpaper({ method: "POST", headers: { "content-type": "image/png" }, body });
    assert.equal((await put(PNG)).status, 200);
    const shown = await wallpaper();
    assert.deepEqual([shown.status, shown.headers.get("content-type"), shown.headers.get("cache-control")], [200, "image/png", "private, no-cache"]);
    assert.deepEqual(new Uint8Array(await shown.arrayBuffer()), new Uint8Array(PNG));
    const etag = shown.headers.get("etag");
    assert.equal((await wallpaper({ headers: { "if-none-match": etag } })).status, 304);
    assert.equal((await fetch(`${WORKER}/web/wallpaper`)).status, 401);
    assert.equal((await fetch(`${WORKER}/avatar/${etag.replaceAll('"', "")}`)).status, 404, "not public like the avatar");
    assert.equal((await put("hello")).status, 400);
    assert.equal((await put(new Uint8Array(2 * 1024 * 1024 + 1))).status, 413);
    assert.equal((await wallpaper()).headers.get("etag"), etag, "a refused one leaves it");
    assert.equal((await put(PNG)).status, 200);
    assert.notEqual((await wallpaper({ headers: { "if-none-match": etag } })).headers.get("etag"), etag);
    assert.equal((await web("/web/wallpaper/remove", KEY, {})).status, 200);
    assert.equal((await wallpaper()).status, 204);
  });

  await step("a theme: kept as it came, up to 128 KB, only with the web key, and cleared", async () => {
    assert.deepEqual((await json("/web/theme")).data, { css: "" });
    const css = "/* 名称：雨夜 */\n:root { --bg: #101418; }";
    assert.deepEqual(await json("/web/theme", { css }), { status: 200, data: { css } });
    assert.equal((await json("/web/theme", {})).status, 400);
    assert.equal((await json("/web/theme", { css: "字".repeat(50 * 1024) })).status, 400, "bytes, not letters");
    assert.equal((await fetch(`${WORKER}/web/theme`)).status, 401);
    assert.deepEqual((await json("/web/theme")).data, { css });
    assert.deepEqual((await json("/web/theme", { css: "" })).data, { css: "" });
  });

  await step("with THEME_EDIT on the resident makes a theme, which is only worn once the user puts it on", async () => {
    const say = async (text) => {
      assert.equal((await json("/web/say", { text })).data.status, "completed");
      return (await json("/web/messages")).data.data.at(-1);
    };
    assert.equal((await say("主题工具")).text, "没有", "off unless turned on, and then nothing of it is in a request");
    await json("/web/config", { key: "THEME_EDIT", text: "on" });
    assert.equal((await say("主题工具")).text, "有");
    const mine = "/* 名称：旧信纸 */\n:root { --bg: #d9be8c; }";
    await json("/web/theme", { css: mine });
    const line = await say(`主题 ${JSON.stringify({ action: "paint", name: "雨夜", dark: { bg: "#0f1a26", accent: "#7fb6d9" } })}`);
    const made = JSON.parse(line.activity.find((item) => item.name === "theme").output);
    assert.equal(made.name, "雨夜");
    assert.equal((await json("/web/theme")).data.css, mine, "nothing changes by itself");
    const offer = await json(`/web/theme?look=${made.look}`);
    assert.match(offer.data.css, /^\/\* 名称：雨夜 \*\/\n\n:root \{/);
    assert.deepEqual(await json("/web/theme", { css: offer.data.css }), { status: 200, data: { css: offer.data.css, look: made.look } });
    assert.equal((await json("/web/theme")).data.look, made.look);
    assert.equal((await json("/web/theme?look=t_none")).status, 404);
    const kept = JSON.parse((await say(`主题 ${JSON.stringify({ action: "now" })}`)).activity.find((item) => item.name === "theme").output);
    assert.deepEqual([kept.worn, kept.kept.map((look) => look.name)], ["雨夜", ["雨夜", "旧信纸"]], "the one taken off can be put up again");
    await json("/web/theme", { css: "" });
    await json("/web/config", { key: "THEME_EDIT", text: "" });
  });
}
