import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { convertToModelMessages } from "ai";
import { MockLanguageModelV4 } from "ai/test";

const cacheDir = resolve("node_modules/.cache");
mkdirSync(cacheDir, { recursive: true });
const dir = mkdtempSync(join(cacheDir, "resident-share-"));
const modules = ["web/fetch", "web/share-context", "picture-summary", "media-describe", "media-store", "web/xhs"];
let fetcher, share, pictures, describe, storage, xhs;
try {
  await build({ entryPoints: modules.map((name) => `src/${name}.ts`), outdir: dir, platform: "node", format: "esm", bundle: true, packages: "external", logLevel: "error" });
  [fetcher, share, pictures, describe, storage, xhs] = await Promise.all(modules.map((name) => import(pathToFileURL(join(dir, `${name}.js`)).href)));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const ID = "60f000000000000000000001";
const OTHER = "60f000000000000000000002";
const SHORT = "https://xhslink.com/o/sample";
const NOTE = `https://www.xiaohongshu.com/discovery/item/${ID}`;
const LINK = `${NOTE}?xsec_token=sample%3D`;
const IMG = "https://sns-webpic.example.xhscdn.com/one.png";
const IMG2 = "https://sns-webpic.example.xhscdn.com/two.png";
const VIDEO = "https://sns-video.example.xhscdn.com/clip.mp4";
const memory = { url: "https://aelios.example", identity: "test-reviewer", key: "dummy-aelios-key", namespace: "test" };
const CHAT = `${memory.url}/${memory.identity}/v1/chat/completions`;
const COOKIE = "session=sample==; preference=example";
const keys = [
  { host: "www.xiaohongshu.com", headers: { Cookie: COOKIE, Authorization: "dummy-other-header" } },
  { host: "xhslink.com", headers: { Cookie: "wrong=short" } }
];
const png = (last) => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, last]);
const mp4 = Uint8Array.from([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const html = (body) => new Response(body, { headers: { "content-type": "text/html" } });
const fixture = (note, id = ID) => `<script nonce="example">window.__INITIAL_STATE__=${JSON.stringify({
  note: { noteDetailMap: { [OTHER]: { note: { title: "其它笔记，不应读取" } }, [id]: { note } } }
}).slice(0, -1)},"unused":undefined};window.after=1;</script>`;
const redirect = (location) => new Response(null, { status: 302, headers: { location } });
const signal = () => new AbortController().signal;
const originalFetch = globalThis.fetch;
const compressor = (name) => ({ name, model: {} }); // The fixture's short page does not invoke text compression.

function videoCall({ headers, options }, name) {
  assert.equal(headers.get("authorization"), `Bearer ${memory.key}`);
  assert.equal(headers.get("x-aelios-purpose"), "auxiliary");
  assert.equal(headers.get("cookie"), null);
  assert.equal(options.redirect, "manual");
  const input = JSON.parse(options.body);
  assert.equal(input.model, name);
  const file = input.messages.find((part) => part.role === "user").content.find((part) => part.type === "video_url");
  assert.equal(file.video_url.url, `data:video/mp4;base64,${Buffer.from(mp4).toString("base64")}`);
}

function modelAnswer(model, content) {
  return Response.json({ id: "sample", model, created: 1, choices: [
    { index: 0, finish_reason: "stop", message: { role: "assistant", content } }
  ] });
}

function network(routes) {
  const seen = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    if (url.startsWith("https://cloudflare-dns.com/dns-query")) {
      return Response.json({ Answer: [{ type: 1, data: "93.184.216.34" }] });
    }
    const call = { url, headers: new Headers(options.headers), options };
    seen.push(call);
    assert.ok(routes[url], `unexpected request to ${url}`);
    return routes[url](call);
  };
  return seen;
}

function mediaStore() {
  const db = new DatabaseSync(":memory:");
  return new storage.MediaStore((strings, ...values) => {
    const query = db.prepare(strings.join("?"));
    const params = values.map((v) => v instanceof ArrayBuffer ? new Uint8Array(v) : v);
    return /^\s*(?:SELECT|PRAGMA)\b/i.test(strings[0]) ? query.all(...params) : (query.run(...params), []);
  });
}

const message = (text) => ({ id: "test-message", role: "user", parts: [{ type: "text", text }] });
const read = (reader, url) => fetcher.webFetchTool(reader).execute({ url }, { toolCallId: "test", messages: [], abortSignal: signal() });

await test("a short share supplies the actual note and ordered media to the model before it answers", async () => {
  const selected = compressor("openrouter/google/gemini-3.8-flash");
  const seen = network({
    [SHORT]: () => redirect(LINK),
    [LINK]: () => html(fixture({ title: "小院", desc: '正文里的 "undefined" 和一个 } 字符。', type: "video",
      imageList: [{ urlDefault: IMG }, { infoList: [{ url: IMG2 }] }], video: { media: { stream: { h264: [{ masterUrl: VIDEO }] } } }
    })),
    [IMG]: () => new Response(png(1)),
    [IMG2]: () => new Response(png(2)),
    [VIDEO]: () => new Response(mp4),
    [CHAT]: (call) => {
      videoCall(call, selected.name);
      return modelAnswer(selected.name, "00:04 推开小院门，听到「回来了」。");
    }
  });
  const saved = new Map();
  const media = mediaStore();
  const browser = { quickAction: async () => { throw new Error("the rendered page has no note data"); } };
  const looker = { model: selected.name, read: async (image) => `图里有第 ${image.bytes.at(-1)} 扇蓝门。` };
  const reader = { compressor: selected, browser, keys, xhs: {
    picture: (image, stop) => pictures.capturePicture(media, looker, image, stop), pictureModel: looker.model, video: describe.videoDescriber(selected, { memory })
  }, cache: { get: (key) => saved.get(key), put: (key, page) => saved.set(key, page) } };
  const text = "这条好可爱 http://xhslink.com/o/sample！";
  const prepared = await share.withXhsShare(message(text), text, () => reader, signal());
  const prompt = JSON.stringify(await convertToModelMessages([prepared]));
  assert.match(prompt, /正文里的/);
  assert.match(prompt, /undefined/);
  assert.match(prompt, /第 1 扇蓝门.*第 2 扇蓝门/);
  assert.match(prompt, /00:04 推开小院门/);
  const shared = JSON.parse(prepared.parts.at(-1).text.split("\n").slice(1).join("\n"));
  assert.match(shared.content, /第 1 张图\n\[attached picture key=([a-f0-9]{32})\]\n图片内容摘要：图里有第 1 扇蓝门/, "each picture keeps its key, so the resident can open it itself");
  assert.deepEqual(pictures.keptPicture(media, /key=([a-f0-9]{32})/.exec(shared.content)[1]).bytes, png(1));
  assert.equal(shared.url, LINK, "the note's address opens again: its xsec_token is kept");
  assert.doesNotMatch(prompt, /其它笔记|dummy-aelios-key|session=|base64/);
  assert.equal(seen.find((call) => call.url === LINK).headers.get("cookie"), COOKIE);
  for (const call of seen.filter((item) => item.url !== LINK)) assert.equal(call.headers.get("cookie"), null);
  assert.ok(seen.filter((call) => call.url !== CHAT).every((call) => !call.headers.get("authorization")));
  const count = seen.length;
  assert.match(await read(reader, SHORT), /推开小院门/);
  assert.equal(seen.length, count, "the tool reuses the share's cached read");
});

await test("only matching web model IDs receive video, and a different choice refreshes the cached read", async () => {
  let chosen = "custom-test/Dots3-note";
  let answer = () => modelAnswer(chosen, "视频里是一只追着纸船的大鹅。");
  const seen = network({
    [NOTE]: () => html(fixture({ desc: "河边散步", type: "video", video: { media: { stream: { h264: [{ masterUrl: VIDEO }] } } } })),
    [VIDEO]: () => new Response(mp4),
    [CHAT]: (call) => { videoCall(call, chosen); return answer(); }
  });
  const saved = new Map();
  const cache = { get: (key) => saved.get(key), put: (key, page) => saved.set(key, page) };
  const reader = (name) => {
    const selected = name ? compressor(name) : null;
    return { compressor: selected, xhs: { video: describe.videoDescriber(selected, { memory }) }, cache };
  };
  assert.match(await read(reader("@cf/zai-org/glm-4.7-flash"), NOTE), /河边散步.*未读到视频/s);
  assert.match(await read(reader(null), NOTE), /未读到视频/);
  assert.deepEqual(seen.map((call) => call.url), [NOTE]);

  assert.match(await read(reader(chosen), NOTE), /追着纸船的大鹅/);
  chosen = "custom-test/MuSe-vl";
  answer = () => Response.json({ error: { message: "video input unsupported" } }, { status: 400 });
  assert.match(await read(reader(chosen), NOTE), /河边散步.*未读到视频/s);
  answer = () => modelAnswer(chosen, "VIDEO_UNAVAILABLE");
  assert.match(await read(reader(chosen), NOTE), /河边散步.*未读到视频/s);
  assert.equal(seen.filter((call) => call.url === CHAT).length, 3);
  assert.equal(saved.size, 2, "unsupported video leaves the text readable without caching a complete read");
});

await test("a matching Workers AI model receives the same video part through its binding", async () => {
  const selected = compressor("@cf/qwen/qwen3.8-27b");
  const stop = signal();
  const ai = { run: async (model, input, options) => {
    assert.equal(model, selected.name);
    assert.equal(options.signal, stop);
    assert.deepEqual(options.gateway, { id: "configured-gateway" });
    assert.equal(input.messages[1].content[1].video_url.url, `data:video/mp4;base64,${Buffer.from(mp4).toString("base64")}`);
    return { response: "画面出现了一座木桥。" };
  } };
  const video = describe.videoDescriber(selected, { ai, gateway: () => ({ id: "configured-gateway" }) });
  assert.equal(await video.read({ bytes: mp4, type: "video/mp4" }, stop), "画面出现了一座木桥。");
});

await test("Browser Run uses host-scoped cookies for a signed-in read, and a restriction stays a failure", async () => {
  const calls = [];
  const browser = { quickAction: async (_action, options) => {
    calls.push(options);
    return Response.json({ success: true, result: fixture({ desc: "渲染后有正文。" }), meta: { finalUrl: LINK } });
  } };
  const reader = { compressor: null, browser, keys, xhs: {} };
  const preview = `<meta property="og:url" content="${NOTE}"><meta property="og:description" content="分享预览片段">`;
  const shell = network({ [SHORT]: () => redirect(LINK), [LINK]: () => html(preview) });
  const rendered = await read(reader, SHORT);
  assert.deepEqual(shell.map((call) => call.url), [SHORT, LINK]);
  assert.equal(shell[0].headers.get("cookie"), null);
  assert.equal(shell[1].headers.get("cookie"), COOKIE);
  assert.equal(calls.length, 1);
  assert.match(rendered, /渲染后有正文/);
  assert.doesNotMatch(rendered, /分享预览片段/);
  assert.deepEqual(calls[0].cookies.map(({ name, value, url }) => [name, value, url]), [
    ["session", "sample==", "https://www.xiaohongshu.com/"], ["preference", "example", "https://www.xiaohongshu.com/"]
  ]);
  network({ [LINK]: () => new Response(null, { status: 403 }) });
  assert.match(await read({ ...reader, keys: [] }, LINK), /小红书没有返回/);
  assert.equal(calls.length, 1, "blocked HTTP responses do not retry through the browser");
  const seen = network({ [SHORT]: () => redirect("https://unrelated.example/note") });
  assert.match(await read(reader, SHORT), /小红书没有返回/);
  assert.deepEqual(seen.map((call) => call.url), [SHORT]);
  assert.equal(calls.length, 1, "a share link sent elsewhere is not opened in the browser");
});

await test("a share link the plain fetch cannot resolve opens in the browser, with a cookie saved for either note host", async () => {
  const calls = [];
  const browser = { quickAction: async (_action, options) => {
    calls.push(options);
    return Response.json({ success: true, result: fixture({ desc: "短链在浏览器里跳到了笔记。" }), meta: { finalUrl: LINK } });
  } };
  const bare = [{ host: "xiaohongshu.com", headers: { Cookie: COOKIE } }, { host: "xhslink.com", headers: { Cookie: "wrong=short" } }];
  const shell = network({ [SHORT]: () => html("<html><script>location.href='/next'</script></html>") });
  const rendered = await read({ compressor: null, browser, keys: bare, xhs: {} }, SHORT);
  assert.match(rendered, /短链在浏览器里跳到了笔记/);
  assert.equal(shell[0].headers.get("cookie"), null, "the share host never gets a cookie");
  assert.equal(calls[0].url, SHORT);
  assert.deepEqual(calls[0].cookies.map(({ name, url }) => [name, url]), [
    ["session", "https://www.xiaohongshu.com/"], ["preference", "https://www.xiaohongshu.com/"]
  ]);
  // An explicitly blocked request ends here.
  network({ [SHORT]: () => new Response(null, { status: 403 }) });
  assert.match(await read({ compressor: null, browser, keys: [], xhs: {} }, SHORT), /小红书没有返回/);
  assert.equal(calls.length, 1);
});

await test("a note behind a captcha, sign-in or error opens in the browser with the saved cookie, and the logs keep no secrets", async () => {
  const calls = [];
  const browser = { quickAction: async (_action, options) => {
    calls.push(options);
    return Response.json({ success: true, result: fixture({ desc: "浏览器带着 Cookie 读到了。" }), meta: { finalUrl: LINK } });
  } };
  const captcha = "https://www.xiaohongshu.com/website-login/captcha?redirectPath=sample";
  const walls = {
    "a captcha redirect": () => redirect(captcha),
    "an anti-bot status": () => new Response("", { status: 461, headers: { "content-type": "text/html" } }),
    "a sign-in page": () => html("<html><head><title>登录小红书</title></head></html>")
  };
  const logged = [];
  const log = console.log;
  console.log = (...args) => logged.push(args.map(String).join(" "));
  try {
    for (const [name, wall] of Object.entries(walls)) {
      calls.length = 0;
      const shell = network({ [SHORT]: () => redirect(LINK), [LINK]: wall });
      assert.match(await read({ compressor: null, browser, keys, xhs: {} }, SHORT), /浏览器带着 Cookie 读到了/, name);
      assert.deepEqual(shell.map((call) => call.url), [SHORT, LINK], name);
      assert.equal(calls.length, 1, name);
      assert.equal(calls[0].url, LINK, `${name}: the browser opens the note, not the wall`);
      assert.deepEqual(calls[0].cookies.map(({ name: cookie, url }) => [cookie, url]), [
        ["session", "https://www.xiaohongshu.com/"], ["preference", "https://www.xiaohongshu.com/"]
      ], name);
      // Without a saved cookie the browser would meet the same wall, so the read ends.
      network({ [SHORT]: () => redirect(LINK), [LINK]: wall });
      assert.match(await read({ compressor: null, browser, keys: [], xhs: {} }, SHORT), /小红书没有返回/, name);
      assert.equal(calls.length, 1, `${name}: no cookie, no browser`);
    }
    network({ [SHORT]: () => redirect("https://unrelated.example/elsewhere/secret-path") });
    assert.match(await read({ compressor: null, browser, keys, xhs: {} }, SHORT), /小红书没有返回/);
  } finally {
    console.log = log;
  }
  const lines = logged.filter((line) => line.startsWith("xhs:"));
  assert.ok(lines.some((line) => line.includes("xhslink.com/o/sa…")), "the share code is shortened, not dropped");
  for (const secret of ["sample==", "preference=example", "session=", "xsec_token", "/o/sample", "redirectPath", "secret-path"]) {
    assert.ok(!lines.some((line) => line.includes(secret)), `the logs leave out ${secret}`);
  }
});

await test("a note page's state can contain JavaScript values outside the note, with meta tags as a fallback", async () => {
  // A synthetic page shaped like a signed-in note page after the share link's redirect; no real note's content.
  const ref = (value) => `{"__v_isRef":true,"__v_isShallow":false,"_rawValue":${value},"_value":${value},"dep":undefined}`;
  const note = `{"noteId":"${ID}","title":"样例\\x20标题","desc":"第一行\\n它\\'s 第二行","type":"normal",`
    + `"imageList":[{"urlDefault":"https:\\u002F\\u002Fsns-webpic.example.xhscdn.com\\u002Fone.png"}],"user":undefined}`;
  const detailMap = `{"${ID}":{"comments":{"list":[]},"note":${note}}}`;
  // This constructor would throw if the reader ran the page's script.
  const state = `{"global":{"serverTime":NaN,"offset":-Infinity,"metadata":new ExecutingPageCodeIsForbidden()},`
    + `"note":{"currentNoteId":${ref(`"${ID}"`)},"noteDetailMap":${ref(detailMap)}}}`;
  const page = `<html><head><meta name="og:title" content="样例标题 - 小红书"></head><body><script>window.__INITIAL_STATE__=${state}</script></body></html>`;
  network({ [LINK]: () => html(page) });
  const rendered = await read({ compressor: null, keys, xhs: {} }, LINK);
  assert.match(rendered, /样例 标题/);
  assert.match(rendered, /第一行\n它's 第二行/);

  const metaOnly = `<meta property="og:url" content="${NOTE}"><meta name="og:title" content="只有 meta - 小红书">`
    + `<meta name="description" content="meta 里的正文 &amp; 符号"><script>window.__INITIAL_STATE__={"note":{"broken":function(){}}}</script>`;
  network({ [LINK]: () => html(metaOnly) });
  const cached = new Map();
  const preview = await read({ compressor: null, keys, xhs: {}, cache: { get: (key) => cached.get(key), put: (key, page) => cached.set(key, page) } }, LINK);
  assert.match(preview, /只读到分享预览/);
  assert.match(preview, /meta 里的正文 & 符号/);
  assert.equal(cached.size, 0, "a later read should still try to get the full note");

  const signIn = `<meta name="og:title" content="小红书 - 你的生活兴趣社区"><meta name="description" content="站点介绍"><script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{}}}</script>`;
  network({ [LINK]: () => html(signIn) });
  assert.match(await read({ compressor: null, keys: [], xhs: {} }, LINK), /小红书没有返回/);
});

await test("unread media is reported accurately, and an incomplete read is retried", async () => {
  let imageReady = false;
  network({
    [NOTE]: () => html(fixture({ desc: "只读到文案", type: "video", imageList: [{ urlDefault: IMG }] })),
    [IMG]: () => imageReady ? new Response(png(1)) : new Response(null, { status: 404 })
  });
  const saved = new Map();
  const reader = { compressor: null, xhs: { picture: async () => ({ text: "蓝门", summarized: true }), pictureModel: "reader" }, cache: { get: (key) => saved.get(key), put: (key, page) => saved.set(key, page) } };
  assert.match(await read(reader, NOTE), /第 1 张图\n图片下载失败.*已取得 0 张的内容摘要，留下 0 张原图.*本次未读到视频画面/s);
  assert.equal(saved.size, 0);
  imageReady = true;
  assert.match(await read(reader, NOTE), /第 1 张图\n蓝门/);
  network({ [NOTE]: () => html(fixture({ desc: "来自另一条笔记" }, OTHER)) });
  assert.doesNotMatch(await read({ ...reader, cache: undefined }, NOTE), /来自另一条笔记/);
});

await test("a summed-up picture is swapped for its key once, and can be read again by key", async () => {
  const media = mediaStore();
  const bytes = png(4);
  const url = `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
  const sent = message("看这张图");
  sent.parts.push({ type: "file", mediaType: "image/png", url });
  const reply = "路牌写着慢行，开慢点。\n\n<pic-summary n=\"1\">她在问路口那块牌子：黄伞路牌，写着「慢行」。</pic-summary>";
  const swap = pictures.swapSummarizedPictures([sent], reply, media);
  assert.equal(swap.swapped, 1);
  const [prepared] = swap.changed;
  const prompt = JSON.stringify(await convertToModelMessages([prepared]));
  assert.doesNotMatch(prompt, /base64|"type":"file"/);
  assert.match(prompt, /pic-summary n=\\"1\\"/);
  const key = pictures.pictureKey(prepared.parts[1]);
  assert.equal(prepared.parts[1].text, pictures.picturePlaceholder(key, 1), "fixed words and the key, nothing that changes");
  assert.deepEqual(pictures.keptPicture(media, key).bytes, bytes);
  assert.equal(pictures.swapSummarizedPictures([prepared], reply, media).changed.length, 0, "a swapped message is not touched again");
});

await test("read_attached_picture shows Claude the original; another model gets the web reader's look, retried once", async () => {
  const media = mediaStore();
  const bytes = png(5);
  const saved = media.put("picture", "image/png", bytes);
  const key = saved.key;
  const options = { abortSignal: signal(), toolCallId: "open-1", messages: [] };

  const seeing = pictures.pictureTools(() => media, { sees: () => true }).read_attached_picture;
  const shown = await seeing.execute({ key }, options);
  assert.deepEqual(shown, { key, shown: true }, "what stays in the conversation is the key, not the picture");
  const output = await seeing.toModelOutput({ toolCallId: "open-1", input: { key }, output: shown });
  assert.equal(output.type, "content");
  assert.equal(output.value[0].text, `[opened picture key=${key}]`);
  assert.deepEqual([output.value[1].type, output.value[1].mediaType, output.value[1].data.data], ["file", "image/png", bytes]);
  assert.match((await seeing.execute({ key: "0".repeat(32) }, options)).text, /no longer available/);

  const asked = [];
  let tries = 0;
  const flaky = { model: "openrouter/google/gemini-3.8-flash", read: async (picture, _stop, question) => {
    asked.push([picture.bytes, question]);
    if (tries++ === 0) throw new Error("secret upstream detail");
    return "路牌上写着「慢行」。";
  } };
  const logged = [];
  const log = console.log;
  console.log = (...args) => logged.push(args.map(String).join(" "));
  try {
    const other = pictures.pictureTools(() => media, { sees: () => false, reader: () => flaky }).read_attached_picture;
    const looked = await other.execute({ key, question: "路牌写着什么？" }, options);
    assert.match(looked.text, /慢行/);
    assert.deepEqual(asked.map(([b, q]) => [b, q]), [[bytes, "路牌写着什么？"], [bytes, "路牌写着什么？"]]);
    assert.deepEqual(await other.toModelOutput({ toolCallId: "x", input: { key }, output: looked }), { type: "text", value: looked.text });
    const broken = { model: flaky.model, read: async () => {
      throw Object.assign(new Error("model not found: dots key sk-abcdefghijklmnopqrstuvwxyz0123 at https://up.example/v1 data:image/png;base64,AAAA"), { statusCode: 404 });
    } };
    assert.match((await pictures.pictureTools(() => media, { sees: () => false, reader: () => broken }).read_attached_picture.execute({ key }, options)).text, /send it again/);
    assert.match((await pictures.pictureTools(() => media, { sees: () => false }).read_attached_picture.execute({ key }, options)).text, /WEB_FETCH_MODEL/);
  } finally {
    console.log = log;
  }
  const summaryLogs = logged.filter((line) => line.startsWith("picture-summary:"));
  assert.equal(summaryLogs.length, 3);
  assert.ok(summaryLogs.every((line) => line.includes('"failure":"error"') && line.includes(flaky.model)));
  const said = summaryLogs.filter((line) => line.includes('"status":404'));
  assert.equal(said.length, 2, "the upstream's status is logged");
  assert.ok(said.every((line) => line.includes("model not found") && !/sk-abcdef|up\.example|AAAA/.test(line)), "its words, with keys, links and data masked");
});

await test("another model that sees pictures gets the original in a message right after the result, in that turn only", async () => {
  const media = mediaStore();
  const bytes = png(7);
  const { key } = media.put("picture", "image/png", bytes);
  const tools = pictures.pictureTools(() => media, { sees: () => false, follows: () => true, reader: () => { throw new Error("no reader needed"); } });
  const options = { abortSignal: signal(), toolCallId: "open-3", messages: [] };
  const follows = await tools.read_attached_picture.execute({ key }, options);
  assert.deepEqual(follows, { key, follows: true });
  const output = await tools.read_attached_picture.toModelOutput({ toolCallId: "open-3", input: { key }, output: follows });
  assert.equal(output.type, "text");
  assert.match(output.value, new RegExp(`^\\[picture follows key=${key}\\]`));
  assert.equal(describe.seesPictures("chatgpt/gpt-6.2-astra"), true);
  assert.equal(describe.seesPictures("@cf/zai-org/glm-4.7-flash"), false);

  const opened = { type: "tool-read_attached_picture", toolCallId: "open-3", state: "output-available", input: { key }, output: follows };
  const turn = [
    message("那张图上写了什么？"),
    { id: "reply", role: "assistant", parts: [{ type: "step-start" }, opened, { type: "text", text: "写着「慢行」。" }] }
  ];
  const during = await convertToModelMessages(turn, { tools });
  const step = pictures.withFollowingPictures(during, media);
  assert.ok(step, "the picture is added in the turn that opened it");
  const at = step.findIndex((m) => m.role === "tool");
  assert.equal(step[at + 1].role, "user", "right after the tool's result");
  assert.equal(step[at + 1].content[0].text, `[opened picture key=${key}] (from read_attached_picture)`);
  assert.deepEqual([step[at + 1].content[1].type, step[at + 1].content[1].mediaType, step[at + 1].content[1].data], ["file", "image/png", bytes]);
  assert.equal(step.length, during.length + 1);
  assert.equal(pictures.withFollowingPictures(step.slice(0, at + 1).concat(step.slice(at + 2)), media)?.length, step.length, "the same on every step");

  const later = await convertToModelMessages([...turn, { ...message("好的"), id: "next" }], { tools });
  assert.equal(pictures.withFollowingPictures(later, media), null, "a later turn does not carry the picture");
  const first = pictures.withoutOpenedPictures(later);
  assert.deepEqual(first.rewritten, ["open-3"]);
  assert.ok(JSON.stringify(first.messages).includes(JSON.stringify(pictures.openedPlaceholder(key))));
  assert.equal(pictures.withFollowingPictures([message("hi")].map((m) => ({ role: "user", content: m.parts[0].text })), media), null);
});

await test("an opened picture is carried in its own turn only; later requests carry a fixed line with its key", async () => {
  const media = mediaStore();
  const { key } = media.put("picture", "image/png", png(6));
  const tools = pictures.pictureTools(() => media, { sees: () => true });
  const opened = { type: "tool-read_attached_picture", toolCallId: "open-2", state: "output-available", input: { key }, output: { key, shown: true } };
  const turn = [
    message("那张图上写了什么？"),
    { id: "reply", role: "assistant", parts: [{ type: "step-start" }, opened, { type: "text", text: "写着「慢行」。" }] }
  ];
  const during = await convertToModelMessages(turn, { tools });
  assert.equal(pictures.withoutOpenedPictures(during).rewritten.length, 0, "in the turn that opened it, the picture stays");
  const later = await convertToModelMessages([...turn, { ...message("好的"), id: "next" }], { tools });
  assert.match(JSON.stringify(later), /"type":"file"/);
  const first = pictures.withoutOpenedPictures(later);
  assert.deepEqual(first.rewritten, ["open-2"]);
  const text = JSON.stringify(first.messages);
  assert.doesNotMatch(text, /"type":"file"|"data"/);
  assert.ok(text.includes(JSON.stringify(pictures.openedPlaceholder(key))));
  assert.equal(JSON.stringify(pictures.withoutOpenedPictures(later).messages), text, "the same line on every request");
  assert.equal(first.messages[0], later[0], "other messages are left as they are");
});

await test("the web reader looks at pictures only when its model takes them", async () => {
  const seen = [];
  const model = new MockLanguageModelV4({ doGenerate: async (call) => {
    seen.push(call.prompt);
    return { content: [{ type: "text", text: "  一张蓝色的门。 " }], finishReason: { unified: "stop", raw: "stop" }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } }, warnings: [] };
  } });
  for (const name of ["@cf/zai-org/glm-4.7-flash", "off-the-shelf-text"]) assert.equal(describe.pictureReader({ name, model }), undefined, name);
  assert.equal(describe.pictureReader(null), undefined);
  const reader = describe.pictureReader({ name: "openrouter/google/gemini-3.8-flash", model });
  assert.equal(await reader.read({ type: "image/png", bytes: png(7) }, signal(), "门是什么颜色？"), "一张蓝色的门。");
  const user = seen[0].find((entry) => entry.role === "user");
  assert.match(user.content[0].text, /门是什么颜色/);
  assert.equal(user.content[1].type, "file");
  assert.equal(user.content[1].mediaType, "image/png");
});

await test("the note's address keeps what reopens it and nothing else; the logs keep neither", async () => {
  const url = new URL(`${NOTE}?xsec_token=sample%3D&xsec_source=app_share&type=normal&apptime=1`);
  assert.equal(xhs.reopenable(url), `${NOTE}?xsec_token=sample%3D&xsec_source=app_share`);
  assert.equal(xhs.reopenable(new URL(NOTE)), NOTE);
  network({ [url.href]: () => html(fixture({ desc: "能再打开" })) });
  const logged = [];
  const log = console.log;
  console.log = (...args) => logged.push(args.map(String).join(" "));
  try {
    const page = await read({ compressor: null, xhs: {} }, url.href);
    assert.ok(page.includes("xsec_token=sample%3D&xsec_source=app_share"), "the address handed back opens the note again");
    assert.ok(!page.includes("apptime"));
  } finally {
    console.log = log;
  }
  assert.ok(logged.every((line) => !line.includes("sample") && !line.includes("app_share")), "no query in the logs");
});

await test("a short link that leaves its first request hanging is asked once more, and the note is read", async () => {
  let asked = 0;
  network({
    [SHORT]: ({ options }) => {
      if (asked++ > 0) return redirect(LINK);
      return new Promise((_, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true }));
    },
    [LINK]: () => html(fixture({ desc: "第二次就读到了" }))
  });
  const logged = [];
  const log = console.log;
  console.log = (...args) => logged.push(args.map(String).join(" "));
  const started = Date.now();
  const awake = setInterval(() => {}, 1000); // Node's timeout signals do not keep the test running by themselves.
  try {
    assert.match(await read({ compressor: null, xhs: {} }, SHORT), /第二次就读到了/);
  } finally {
    clearInterval(awake);
    console.log = log;
  }
  assert.equal(asked, 2);
  assert.ok(Date.now() - started < 20_000, "well inside the read's time");
  const timeout = logged.find((line) => line.startsWith("xhs: hop") && line.includes('"timeout"'));
  assert.ok(timeout && timeout.includes('"retry":true') && timeout.includes('"host":"xhslink.com"') && /"ms":\d+/.test(timeout), timeout);
});

await test("a note request that carries the cookie and hangs is not asked again", async () => {
  const shell = network({
    [SHORT]: () => redirect(LINK),
    [LINK]: ({ options }) => new Promise((_, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true }))
  });
  const logged = [];
  const log = console.log;
  console.log = (...args) => logged.push(args.map(String).join(" "));
  const awake = setInterval(() => {}, 1000);
  try {
    assert.match(await read({ compressor: null, keys, xhs: {} }, SHORT), /小红书没有返回/);
  } finally {
    clearInterval(awake);
    console.log = log;
  }
  assert.deepEqual(shell.map((call) => call.url), [SHORT, LINK], "the signed-in request goes out once");
  assert.equal(shell[1].headers.get("cookie"), COOKIE);
  assert.ok(logged.some((line) => line.startsWith("xhs: hop") && line.includes('"retry":false')));
});

await test("when Browser Run refuses, the log says which side and what it said, with no cookie or signed link", async () => {
  const browser = { quickAction: async () => Response.json({ success: false, errors: [{
    message: `Invalid cookie session=sample== for ${LINK}&xsec_source=pc_share, share ${SHORT}`
  }] }, { status: 422 }) };
  network({ [SHORT]: () => html("<html><script>location.href='/next'</script></html>") });
  const logged = [];
  const log = console.log;
  console.log = (...args) => logged.push(args.map(String).join(" "));
  try {
    assert.match(await read({ compressor: null, browser, keys, xhs: {} }, SHORT), /小红书没有返回/);
  } finally {
    console.log = log;
  }
  const failed = logged.find((line) => line.startsWith("xhs: browser-failed"));
  assert.ok(failed, logged.join("\n"));
  const details = JSON.parse(failed.slice("xhs: browser-failed ".length));
  assert.equal(details.side, "browser-run");
  assert.equal(details.status, 422);
  assert.match(details.detail, /Invalid cookie/);
  assert.match(details.detail, new RegExp(`www\\.xiaohongshu\\.com/discovery/item/${ID}`));
  for (const secret of ["sample", "xsec_token=", "pc_share"]) assert.ok(!failed.includes(secret), `${secret} stays out of the log`);

  // The site's own error is told apart from Browser Run's.
  const site = { quickAction: async () => Response.json({ success: true, result: "", meta: { status: 461, title: "安全验证" } }) };
  network({ [SHORT]: () => html("<html></html>") });
  logged.length = 0;
  console.log = (...args) => logged.push(args.map(String).join(" "));
  try {
    await read({ compressor: null, browser: site, keys, xhs: {} }, SHORT);
  } finally {
    console.log = log;
  }
  const fromSite = JSON.parse(logged.find((line) => line.startsWith("xhs: browser-failed")).slice("xhs: browser-failed ".length));
  assert.deepEqual([fromSite.side, fromSite.status, fromSite.detail], ["site", 461, "安全验证"]);
});

await test("a note read through its share link is reused when the note's own address is opened within the hour", async () => {
  const saved = new Map();
  const cache = { get: (key) => saved.get(key) ?? null, put: (key, page) => saved.set(key, page) };
  const shell = network({ [SHORT]: () => redirect(LINK), [LINK]: () => html(fixture({ desc: "只读一次" })) });
  const reader = { compressor: null, keys, cache, xhs: {} };
  assert.match(await read(reader, SHORT), /只读一次/);
  assert.equal(shell.length, 2);
  const after = network({});
  assert.match(await read(reader, `${NOTE}?xsec_token=another%3D&xsec_source=pc_share`), /只读一次/);
  assert.match(await read(reader, SHORT), /只读一次/);
  assert.equal(after.length, 0, "Xiaohongshu is not asked again");
});

await test("pictures are numbered across her messages; one without a well-formed summary stays as it was", async () => {
  const media = mediaStore();
  const picture = (last) => ({ type: "file", mediaType: "image/png", url: `data:image/png;base64,${Buffer.from(png(last)).toString("base64")}` });
  const first = { ...message("两张"), id: "first" };
  first.parts.push(picture(1), picture(2));
  const second = { ...message("还有一张"), id: "second" };
  second.parts.push(picture(3));
  const reply = "好。<pic-summary n=\"1\">一</pic-summary><pic-summary n=\"2\">  </pic-summary><pic-summary n=\"3\">三</pic-summary>";
  const swap = pictures.swapSummarizedPictures([first, second], reply, media);
  assert.deepEqual([swap.pictures, swap.swapped, swap.missing], [3, 2, 1]);
  assert.deepEqual(swap.changed.map((m) => m.id), ["first", "second"]);
  assert.match(swap.changed[0].parts[1].text, /^\[attached picture key=[a-f0-9]{32}\]\nPicture 1:/);
  assert.equal(swap.changed[0].parts[2].type, "file", "an empty summary is no summary");
  assert.match(swap.changed[1].parts[1].text, /Picture 3:/);

  for (const broken of ["好的", "<pic-summary n=\"1\">没写完", "<pic-summary n=1>一</pic-summary>", "<pic-summary>一</pic-summary>"]) {
    const kept = pictures.swapSummarizedPictures([first], broken, mediaStore());
    assert.equal(kept.changed.length, 0, broken);
    assert.equal(kept.missing, 2, broken);
  }
});

await test("nine note images are numbered in order and every original opens by key", async () => {
  const media = mediaStore();
  const links = Array.from({ length: 9 }, (_, i) => `https://sns-webpic.example.xhscdn.com/photo-${i}.png`);
  const imageList = links.map((urlDefault) => ({ urlDefault }));
  network({ [NOTE]: () => html(fixture({ desc: "九张图", imageList })),
    ...Object.fromEntries(links.map((link, i) => [link, () => new Response(png(i + 1))])) });
  let active = 0;
  let peak = 0;
  const looker = { model: "vision", read: async (image) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, image.bytes.at(-1) % 3 ? 1 : 9));
    active--;
    return `相册中的第 ${image.bytes.at(-1)} 张图。`;
  } };
  const reader = { compressor: null, xhs: { pictureModel: looker.model, picture: (image, stop) => pictures.capturePicture(media, looker, image, stop) } };
  const content = await read(reader, NOTE);
  assert.equal(peak, 3);
  const entries = [...content.matchAll(/第 (\d+) 张图\n\[attached picture key=([a-f0-9]{32})\]\n图片内容摘要：相册中的第 \1 张图。/g)];
  assert.deepEqual(entries.map(([, n]) => Number(n)), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const open = pictures.pictureTools(() => media, { sees: () => true }).read_attached_picture;
  for (const [, n, key] of entries) {
    const input = { key };
    const result = await open.execute(input, { toolCallId: "read", messages: [] });
    const response = await open.toModelOutput({ output: result, input, toolCallId: "read" });
    assert.equal(response.type, "content");
    assert.deepEqual(response.value[1].data.data, png(Number(n)));
  }
});

await test("notes above the image budget state exactly where reading stopped", async () => {
  const total = xhs.XHS_MAX_IMAGES + 1;
  const imageList = Array.from({ length: total }, (_, i) => ({ urlDefault: `${IMG}?n=${i + 1}` }));
  const routes = Object.fromEntries(imageList.slice(0, -1).map(({ urlDefault }) => [urlDefault, () => new Response(png(1))]));
  const requests = network({ [NOTE]: () => html(fixture({ desc: "相册", imageList })), ...routes });
  const reader = { compressor: null, xhs: { pictureModel: "vision", picture: async () => ({ key: "a".repeat(32), text: "描述", summarized: true }) } };
  const content = await read(reader, NOTE);
  assert.match(content, new RegExp(`附图共 ${total} 张，只看了前 ${total - 1} 张`));
  assert.equal(requests.length, total, "one request for the note and one per selected image");
});

await test("vision failures explain the cause and preserve original keys without echoing credentials", async () => {
  const media = mediaStore();
  const image = { bytes: png(1), type: "image/png" };
  for (const [readImage, expected] of [
    [async () => { throw Object.assign(new Error("invalid token: secret-fixture at https://example.test/key"), { statusCode: 401 }); }, /未通过认证.*401/],
    [async () => { throw Object.assign(new Error("credits exhausted"), { status: 402 }); }, /余额不足.*402/],
    [async () => { throw new DOMException("timed out", "TimeoutError"); }, /看图超时/],
    [async () => " ", /看图模型返回为空/],
  ]) {
    const captured = await pictures.capturePicture(media, { model: "vision", read: readImage }, image, signal());
    assert.equal(captured.summarized, false);
    assert.match(captured.text.split("\n")[1], expected);
    assert.doesNotMatch(captured.text, /secret-fixture|example\.test/);
    assert.deepEqual(pictures.keptPicture(media, captured.key).bytes, image.bytes);
  }
});

await test("the share and web_fetch both keep the last words of a long video description", async () => {
  const selected = compressor("openrouter/google/gemini-vision");
  const full = "描述里的连续中文。".repeat(1_600) + "（视频末尾）";
  assert.ok(full.length > 12_000);
  network({
    [NOTE]: () => html(fixture({ type: "video", video: { media: { stream: { h264: [{ masterUrl: VIDEO }] } } } })),
    [VIDEO]: () => new Response(mp4),
    [CHAT]: () => modelAnswer(selected.name, full)
  });
  const reader = { compressor: selected, xhs: { video: describe.videoDescriber(selected, { memory }) } };
  const prepared = await share.withXhsShare(message(NOTE), NOTE, () => reader, signal());
  const shared = JSON.parse(prepared.parts.at(-1).text.split("\n").slice(1).join("\n"));
  assert.ok(shared.content.endsWith(full));
  assert.ok((await read(reader, NOTE)).endsWith(full));
});

await test("a note sent on to rednote.com, as visits from outside China are, still gets the cookie saved for xiaohongshu.com", async () => {
  const REDNOTE = `https://www.rednote.com/discovery/item/${ID}?xsec_token=sample%3D`;
  const shell = network({
    [SHORT]: () => redirect(LINK),
    [LINK]: () => redirect(REDNOTE),
    [REDNOTE]: ({ headers }) => headers.get("cookie") === COOKIE ? html(fixture({ title: "国际站", desc: "换了域名也读得到" })) : redirect("https://www.rednote.com/login")
  });
  const content = await read({ compressor: null, keys, xhs: {} }, SHORT);
  assert.match(content, /换了域名也读得到/);
  assert.deepEqual(shell.map((call) => call.url), [SHORT, LINK, REDNOTE]);
  assert.equal(shell[0].headers.get("cookie"), null, "the share host never gets a cookie");
  assert.equal(shell[2].headers.get("cookie"), COOKIE);
});

await test("note media is fetched as a browser on the site would, and the original upload is the last resort for a video", async () => {
  // 2026-11-30: the CDN refused the resident's own user agent with no referer, and videos only ever showed their cover.
  const chosen = "custom-test/MuSe-vl";
  const BACKUP = "https://sns-video-hw.example.xhscdn.com/backup.mp4";
  const ORIGIN = "https://sns-video-bd.xhscdn.com/spectrum/origin-key";
  const seen = network({
    [NOTE]: () => html(fixture({ desc: "看海", type: "video", imageList: [{ urlDefault: IMG }],
      video: { consumer: { originVideoKey: "spectrum/origin-key" }, media: { stream: { h264: [{ masterUrl: VIDEO, backupUrls: [BACKUP] }] } } } })),
    [IMG]: () => new Response(png(1)),
    [BACKUP]: () => new Response("no", { status: 403 }),
    [VIDEO]: () => new Response("no", { status: 403 }),
    [ORIGIN]: () => new Response(mp4),
    [CHAT]: (call) => { videoCall(call, chosen); return modelAnswer(chosen, "海浪拍在礁石上。"); }
  });
  const selected = compressor(chosen);
  const looker = { model: chosen, read: async () => "一片海。" };
  const media = mediaStore();
  const reader = { compressor: selected, xhs: { picture: (image, stop) => pictures.capturePicture(media, looker, image, stop), pictureModel: chosen,
    video: describe.videoDescriber(selected, { memory }) } };
  assert.match(await read(reader, NOTE), /海浪拍在礁石上/);
  const tried = seen.filter((call) => call.url.includes("xhscdn.com")).map((call) => call.url);
  assert.deepEqual(tried.filter((url) => url !== IMG), [BACKUP, VIDEO, ORIGIN], "backups first, then the stream, then the original upload");
  for (const call of seen.filter((item) => item.url.includes("xhscdn.com"))) {
    assert.equal(call.headers.get("referer"), "https://www.xiaohongshu.com/");
    assert.match(call.headers.get("user-agent") ?? "", /Mozilla/);
    assert.equal(call.headers.get("cookie"), null, "the CDN never gets the cookie");
  }
});

await test("Gemini on Google's own route gets the video as an image_url part; OpenRouter keeps video_url", async () => {
  // 2026-11-30: AI Studio answered 400 "Invalid content part type: video_url"; it reads a video sent as image_url.
  const parts = {};
  for (const chosen of ["google-ai-studio/gemini-3.1-flash-lite", "openrouter/google/gemini-3.8-flash"]) {
    network({ [CHAT]: (call) => {
      const input = JSON.parse(call.options.body);
      parts[chosen] = input.messages.find((part) => part.role === "user").content.find((part) => part.type !== "text");
      return modelAnswer(chosen, "画面里有一座桥。");
    } });
    const video = describe.videoDescriber(compressor(chosen), { memory });
    assert.equal(await video.read({ bytes: mp4, type: "video/mp4" }, signal()), "画面里有一座桥。");
  }
  const url = `data:video/mp4;base64,${Buffer.from(mp4).toString("base64")}`;
  assert.deepEqual(parts["google-ai-studio/gemini-3.1-flash-lite"], { type: "image_url", image_url: { url } });
  assert.equal(parts["openrouter/google/gemini-3.8-flash"].type, "video_url");
});

await test("a share link that hangs before any signed-in request is read again after a short pause", async () => {
  // 2026-11-30: xhslink left both of the first read's requests unanswered; a read a minute later got everything.
  let asked = 0;
  const shell = network({
    [SHORT]: ({ options }) => ++asked <= 2
      ? new Promise((_, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true }))
      : redirect(LINK),
    [LINK]: () => html(fixture({ title: "重试", desc: "第二次读到的正文" }))
  });
  const logged = [];
  const log = console.log;
  console.log = (...args) => logged.push(args.map(String).join(" "));
  const awake = setInterval(() => {}, 1000);
  try {
    assert.match(await read({ compressor: null, keys, xhs: {} }, SHORT), /第二次读到的正文/);
  } finally {
    clearInterval(awake);
    console.log = log;
  }
  assert.ok(logged.some((line) => line.startsWith("xhs: retry")));
  assert.equal(shell.filter((call) => call.url === LINK).length, 1, "the signed-in request still goes out once");
});

globalThis.fetch = originalFetch;
