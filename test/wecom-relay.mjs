// The WeCom relay (relay/wecom/wecom-relay.py) against a fake WeCom: the key, what is passed on and what is not,
// WeCom's callbacks passed on to a fake resident when that is turned on, and the media conversions when ffmpeg is here. Needs python3; the conversions are checked only where this
// machine's ffmpeg can do them.
//   node test/wecom-relay.mjs

import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const RELAY = fileURLToPath(new URL("../relay/wecom/wecom-relay.py", import.meta.url));
const KEY = "k".repeat(40);

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures++;
    console.log(`FAIL ${name}\n     ${error?.stack ?? error}`);
  }
}

if (spawnSync("python3", ["--version"]).status !== 0) {
  console.log("skip: no python3 here");
  process.exit(0);
}

// The fake WeCom: says back what reached it.
const seen = [];
const upstream = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  seen.push({ method: req.method, url: req.url, headers: req.headers, body });
  if (req.url.startsWith("/cgi-bin/media/get")) {
    res.writeHead(200, { "content-type": "audio/amr", "content-disposition": 'attachment; filename="v.amr"' });
    res.end(Buffer.from("#!AMR\n"));
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ errcode: 0, errmsg: "ok", method: req.method, url: req.url, length: body.length }));
});
upstream.listen(0, "127.0.0.1");
await once(upstream, "listening");
const upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;

async function start(port, media, extra = {}) {
  const child = spawn("python3", ["-I", RELAY], {
    env: { ...process.env, WECOM_RELAY_KEY: KEY, WECOM_RELAY_PORT: String(port), WECOM_RELAY_MEDIA: media ? "1" : "0", WECOM_RELAY_UPSTREAM: upstreamUrl, ...extra },
    stdio: ["ignore", "ignore", "pipe"]
  });
  let log = "";
  child.stderr.on("data", (data) => (log += data));
  for (let i = 0; i < 50; i++) {
    if (log.includes("wecom-relay on")) return { child, log: () => log };
    if (child.exitCode !== null) throw new Error(`relay exited: ${log}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`relay did not start: ${log}`);
}

const base = 18700 + Math.floor(Math.random() * 500);
const plain = await start(base, false);
const at = (path) => `http://127.0.0.1:${base}${path}`;
const keyed = { "x-relay-key": KEY };

await check("refuses without the key, and with a wrong one", async () => {
  assert.equal((await fetch(at("/ping"))).status, 403);
  assert.equal((await fetch(at("/cgi-bin/gettoken"), { headers: { "x-relay-key": "nope" } })).status, 403);
  assert.equal(seen.length, 0);
});

await check("refuses a key that is only the start of the real one", async () => {
  assert.equal((await fetch(at("/ping"), { headers: { "x-relay-key": KEY.slice(0, 32) } })).status, 403);
});

await check("ping says what it can do", async () => {
  const res = await fetch(at("/ping"), { headers: keyed });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.media, { amr: false, mp3: false, gif: false, png: false });
});

await check("passes a GET on, query and all, without the key", async () => {
  const res = await fetch(at("/cgi-bin/gettoken?corpid=c&corpsecret=s"), { headers: keyed });
  const body = await res.json();
  assert.equal(body.url, "/cgi-bin/gettoken?corpid=c&corpsecret=s");
  const last = seen.at(-1);
  assert.equal(last.headers["x-relay-key"], undefined);
  assert.equal(last.headers["cf-connecting-ip"], undefined);
});

await check("passes a POST body on byte for byte, with its type", async () => {
  const bytes = new Uint8Array(70_000).map((_, i) => i % 251);
  const res = await fetch(at("/cgi-bin/media/upload?access_token=t&type=voice"), {
    method: "POST",
    headers: { ...keyed, "content-type": "multipart/form-data; boundary=xyz", "cf-connecting-ip": "1.2.3.4" },
    body: bytes
  });
  assert.equal((await res.json()).length, bytes.length);
  const last = seen.at(-1);
  assert.equal(last.headers["content-type"], "multipart/form-data; boundary=xyz");
  assert.equal(last.headers["cf-connecting-ip"], undefined);
  assert.deepEqual(new Uint8Array(last.body), bytes);
});

await check("passes a file back with its type and name", async () => {
  const res = await fetch(at("/cgi-bin/media/get?access_token=t&media_id=m"), { headers: keyed });
  assert.equal(res.headers.get("content-type"), "audio/amr");
  assert.match(res.headers.get("content-disposition") ?? "", /v\.amr/);
  assert.equal(Buffer.from(await res.arrayBuffer()).toString(), "#!AMR\n");
});

await check("nothing outside /cgi-bin goes on", async () => {
  const before = seen.length;
  assert.equal((await fetch(at("/other"), { headers: keyed })).status, 404);
  assert.equal((await fetch(at("/cgi-bin/../x"), { headers: keyed })).status, 404);
  assert.equal(seen.length, before);
});

await check("media is off unless it is turned on", async () => {
  const res = await fetch(at("/media/mp3"), { method: "POST", headers: keyed, body: new Uint8Array([1, 2, 3]) });
  assert.equal(res.status, 501);
});

await check("the access token stays out of the log", async () => {
  assert.doesNotMatch(plain.log(), /access_token|corpsecret/);
  assert.match(plain.log(), /GET \/cgi-bin\/gettoken/);
});

// WeCom's callbacks with the forwarding off: answered as any other address, as before it existed.
const CALLBACK = "/messengers/wecom/webhook";
const SIGNED = "?msg_signature=abc123&timestamp=1700000000&nonce=n0nce";
const CALLBACK_QUERY = SIGNED + "&echostr=ZWNobw%3D%3D";
const POSTED = CALLBACK + SIGNED;
async function forwardingOff(at, name) {
  await check(`forwarding off (${name}): the callback address is like any other (403, 404 with the key)`, async () => {
    const before = seen.length;
    assert.equal((await fetch(at(CALLBACK + CALLBACK_QUERY))).status, 403);
    assert.equal((await fetch(at(POSTED), { method: "POST", body: "<xml/>" })).status, 403);
    assert.equal((await fetch(at("/r/second" + CALLBACK + CALLBACK_QUERY))).status, 403);
    assert.equal((await fetch(at(CALLBACK), { method: "PUT" })).status, 403);
    assert.equal((await fetch(at(CALLBACK + CALLBACK_QUERY), { headers: keyed })).status, 404);
    assert.equal((await fetch(at(POSTED), { method: "POST", headers: keyed, body: "<xml/>" })).status, 404);
    assert.equal(seen.length, before);
  });
}
await forwardingOff(at, "unset");

plain.child.kill();

{
  // What install.sh writes when it is off: the variable there, empty.
  const port = base + 4;
  const empty = await start(port, false, { WECOM_RELAY_RESIDENT_URL: "" });
  await forwardingOff((path) => `http://127.0.0.1:${port}${path}`, "set to nothing");
  assert.doesNotMatch(empty.log(), /callbacks/);
  empty.child.kill();
}

/** A request written by hand; what came back (until the relay closes, or after ms) and how long it took. */
async function raw(port, parts, { gap = 0, ms = 8000 } = {}) {
  const { connect } = await import("node:net");
  const started = Date.now();
  const socket = connect(port, "127.0.0.1");
  await once(socket, "connect");
  let text = "";
  socket.on("data", (data) => (text += data.toString("latin1")));
  socket.on("error", () => {});
  const closed = once(socket, "close");
  for (const part of parts) {
    if (socket.destroyed || socket.writableEnded) break;
    socket.write(typeof part === "string" ? Buffer.from(part, "latin1") : part);
    if (gap) await new Promise((resolve) => setTimeout(resolve, gap));
    if (text) break;
  }
  await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, ms))]);
  socket.destroy();
  return { text, took: Date.now() - started };
}

// The fake resident: records what reached it, answers like the resident does, or never answers (slow=1).
const residentSeen = [];
const resident = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  residentSeen.push({ method: req.method, url: req.url, headers: req.headers, names: req.rawHeaders.filter((_, i) => i % 2 === 0).map((name) => name.toLowerCase()).sort(), body });
  if (req.url.includes("slow=1")) return; // never answers
  if (req.url.includes("redirect=1")) {
    res.writeHead(302, { location: "https://elsewhere.example.com/", "content-type": "text/plain" });
    res.end("moved");
    return;
  }
  const extra = { "set-cookie": "s=1", "x-resident-only": "1", "access-control-allow-origin": "*" };
  if (req.method === "GET") {
    const echo = new URL(req.url, "http://x").searchParams.get("echostr");
    const good = echo !== "bad";
    res.writeHead(good ? 200 : 403, { "content-type": "text/plain; charset=utf-8", ...extra });
    res.end(good ? `echo:${echo}` : "forbidden");
    return;
  }
  res.writeHead(200, { "content-type": "application/xml", ...extra });
  res.end(`<got>${body.length}</got>`);
});
resident.listen(0, "127.0.0.1");
await once(resident, "listening");
const residentUrl = `http://127.0.0.1:${resident.address().port}`;
const TEST_HTTP = { WECOM_RELAY_TEST_ALLOW_PLAIN_HTTP: "1" };

await check("a resident address that is not just an https origin stops it at the start", async () => {
  const bad = ["http://resident.example.com", "https://resident.example.com/path", "https://resident.example.com/?a=1", "https://user:pw@resident.example.com", "https://", "resident.example.com", "https://resident.example.com:x", "https://resident.example.com:0", "https://resident.example.com:99999", "https://resident.example.com/#f", "https://resident.example.com\nX=1"];
  for (const value of bad) {
    const run = spawnSync("python3", ["-I", RELAY], { env: { ...process.env, WECOM_RELAY_KEY: KEY, WECOM_RELAY_PORT: String(base + 9), WECOM_RELAY_RESIDENT_URL: value }, timeout: 10_000 });
    assert.notEqual(run.status, 0, value);
    assert.match(run.stderr.toString(), /WECOM_RELAY_RESIDENT_URL/, value);
  }
  // Plain http to this machine only with the test switch, never otherwise.
  const run = spawnSync("python3", ["-I", RELAY], { env: { ...process.env, WECOM_RELAY_KEY: KEY, WECOM_RELAY_PORT: String(base + 9), WECOM_RELAY_RESIDENT_URL: residentUrl }, timeout: 10_000 });
  assert.notEqual(run.status, 0);
});

const inPort = base + 2;
const inbound = await start(inPort, false, { WECOM_RELAY_RESIDENT_URL: residentUrl + "/", ...TEST_HTTP });
const iat = (path) => `http://127.0.0.1:${inPort}${path}`;

await check("forwarding on: the address check (GET) goes on with its path and query as they were", async () => {
  const res = await fetch(iat(CALLBACK + CALLBACK_QUERY));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await res.text(), "echo:ZWNobw==");
  const last = residentSeen.at(-1);
  assert.equal(last.method, "GET");
  assert.equal(last.url, CALLBACK + CALLBACK_QUERY);
});

await check("forwarding on: the resident's status comes back as it is", async () => {
  const res = await fetch(iat(CALLBACK + SIGNED + "&echostr=bad"));
  assert.equal(res.status, 403);
  assert.equal(await res.text(), "forbidden");
});

await check("forwarding on: a message (POST) goes on byte for byte, always as text/xml", async () => {
  const xml = "<xml><ToUserName><![CDATA[corp]]></ToUserName><Encrypt><![CDATA[" + "A".repeat(3000) + "]]></Encrypt></xml>";
  const res = await fetch(iat(POSTED), { method: "POST", headers: { "content-type": "application/x-anything; charset=utf-8" }, body: xml });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/xml");
  assert.equal(await res.text(), `<got>${Buffer.byteLength(xml)}</got>`);
  const last = residentSeen.at(-1);
  assert.equal(last.url, POSTED);
  assert.equal(last.body.toString(), xml);
  assert.equal(last.headers["content-type"], "text/xml");
});

await check("forwarding on: a type folded over two lines does not carry anything on", async () => {
  const body = "<xml/>";
  const { text } = await raw(inPort, [`POST ${POSTED} HTTP/1.1\r\nHost: x\r\nContent-Type: text/plain\r\n x-injected: 1\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`]);
  assert.match(text, /^HTTP\/1\.1 200 /);
  const last = residentSeen.at(-1);
  assert.equal(last.headers["content-type"], "text/xml");
  assert.equal(last.headers["x-injected"], undefined);
  assert.deepEqual(last.names, ["content-length", "content-type", "host", "user-agent"]);
});

await check("forwarding on: another resident's address (/r/<id>) too", async () => {
  const res = await fetch(iat("/r/second-1" + CALLBACK + CALLBACK_QUERY));
  assert.equal(res.status, 200);
  assert.equal(residentSeen.at(-1).url, "/r/second-1" + CALLBACK + CALLBACK_QUERY);
});

await check("forwarding on: none of the caller's headers go on, nor the resident's come back", async () => {
  const sneaky = {
    "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "203.0.113.9", "x-real-ip": "203.0.113.9", forwarded: "for=203.0.113.9",
    "true-client-ip": "203.0.113.9", "cf-ipcountry": "CN", "cf-ray": "abc-HKG", "cf-visitor": '{"scheme":"https"}', "cf-ew-via": "15",
    cookie: "a=b", authorization: "Bearer t", "x-relay-key": KEY, "user-agent": "Mozilla/5.0", "accept-language": "zh-CN", referer: "https://x.example.com/"
  };
  const get = await fetch(iat(CALLBACK + CALLBACK_QUERY), { headers: sneaky });
  assert.equal(get.status, 200);
  assert.deepEqual(residentSeen.at(-1).names, ["host", "user-agent"]);
  assert.equal(residentSeen.at(-1).headers["user-agent"], "aelios-resident-wecom-relay");
  assert.equal(residentSeen.at(-1).headers.host, new URL(residentUrl).host);
  for (const name of ["set-cookie", "x-resident-only", "access-control-allow-origin"]) assert.equal(get.headers.get(name), null, name);
  const post = await fetch(iat(POSTED), { method: "POST", headers: { ...sneaky, "content-type": "text/xml" }, body: "<xml/>" });
  assert.equal(post.status, 200);
  assert.deepEqual(residentSeen.at(-1).names, ["content-length", "content-type", "host", "user-agent"]);
});

await check("forwarding on: a redirect is not followed, and where it points stays behind", async () => {
  const before = residentSeen.length;
  const res = await fetch(iat(CALLBACK + CALLBACK_QUERY + "&redirect=1"), { redirect: "manual" });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), null);
  assert.equal(await res.text(), "moved");
  assert.equal(residentSeen.length, before + 1);
});

await check("forwarding on: a query without what WeCom always sends is refused (400) and not passed on", async () => {
  const before = residentSeen.length;
  for (const query of ["", "?timestamp=1&nonce=n&echostr=e", "?msg_signature=s&nonce=n&echostr=e", "?msg_signature=s&timestamp=1&echostr=e", "?msg_signature=s&timestamp=1&nonce=n", "?msg_signature=&timestamp=1&nonce=n&echostr=e"]) {
    assert.equal((await fetch(iat(CALLBACK + query))).status, 400, `GET ${query}`);
  }
  for (const query of ["", "?timestamp=1&nonce=n", "?msg_signature=s&nonce=n", "?msg_signature=s&timestamp=1"]) {
    assert.equal((await fetch(iat(CALLBACK + query), { method: "POST", body: "<xml/>" })).status, 400, `POST ${query}`);
  }
  assert.equal(residentSeen.length, before);
});

await check("forwarding on: a query with bytes outside ASCII is refused (400), with no traceback", async () => {
  const before = residentSeen.length;
  const { text } = await raw(inPort, [Buffer.concat([Buffer.from(`GET ${CALLBACK + CALLBACK_QUERY}&a=`), Buffer.from([0xe9]), Buffer.from(" HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")])]);
  assert.match(text, /^HTTP\/1\.1 400 /);
  assert.equal(residentSeen.length, before);
});

await check("forwarding on: a GET with a body is refused (400)", async () => {
  const before = residentSeen.length;
  const sized = await raw(inPort, [`GET ${CALLBACK + CALLBACK_QUERY} HTTP/1.1\r\nHost: x\r\nContent-Length: 5\r\n\r\nhello`]);
  assert.match(sized.text, /^HTTP\/1\.1 400 /);
  const chunked = await raw(inPort, [`GET ${CALLBACK + CALLBACK_QUERY} HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n`]);
  assert.match(chunked.text, /^HTTP\/1\.1 400 /);
  assert.equal(residentSeen.length, before);
});

await check("forwarding on: chunked bodies are read with care (a chunk of -1 or too big is refused at once)", async () => {
  const before = residentSeen.length;
  const head = `POST ${POSTED} HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n`;
  const minus = await raw(inPort, [head + "-1\r\n"], { ms: 3000 });
  assert.match(minus.text, /^HTTP\/1\.1 400 /);
  assert.ok(minus.took < 2000, `took ${minus.took} ms`);
  const big = await raw(inPort, [head + "FFFFFF\r\n"], { ms: 3000 });
  assert.match(big.text, /^HTTP\/1\.1 413 /);
  assert.ok(big.took < 2000, `took ${big.took} ms`);
  assert.equal(residentSeen.length, before);
  const good = await raw(inPort, [head + "6\r\n<xml/>\r\n0\r\n\r\n"]);
  assert.match(good.text, /^HTTP\/1\.1 200 /);
  assert.equal(residentSeen.at(-1).body.toString(), "<xml/>");
});

await check("with the key: a malformed body gets 400, not a dropped connection", async () => {
  const head = (extra) => `POST /cgi-bin/message/send?access_token=t HTTP/1.1\r\nHost: x\r\nx-relay-key: ${KEY}\r\n${extra}\r\n\r\n`;
  for (const request of [
    head("Transfer-Encoding: chunked") + "-1\r\n",
    head("Transfer-Encoding: chunked") + "zz\r\n",
    head("Content-Length: -5") + "hello"
  ]) {
    const { text, took } = await raw(inPort, [request], { ms: 3000 });
    assert.match(text, /^HTTP\/1\.1 400 /, JSON.stringify(request.slice(-40)));
    assert.ok(took < 2000, `took ${took} ms`);
  }
});

await check("forwarding on: a body sent a byte at a time is cut off within the time WeCom gives", async () => {
  const before = residentSeen.length;
  const bytes = Array.from({ length: 100 }, () => "x");
  const { text, took } = await raw(inPort, [`POST ${POSTED} HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n`, ...bytes], { gap: 200 });
  assert.match(text, /^HTTP\/1\.1 408 /);
  assert.ok(took < 4500, `took ${took} ms`);
  assert.equal(residentSeen.length, before);
  assert.equal((await fetch(iat(CALLBACK + CALLBACK_QUERY))).status, 200);
});

await check("forwarding on: a body length that is not a number is refused (400)", async () => {
  for (const length of ["-5", "abc"]) {
    const { text } = await raw(inPort, [`POST ${POSTED} HTTP/1.1\r\nHost: x\r\nContent-Length: ${length}\r\n\r\n`]);
    assert.match(text, /^HTTP\/1\.1 400 /, length);
  }
});

await check("forwarding on: any other address is as before (403 without the key, 404 with it)", async () => {
  const before = residentSeen.length;
  const upstreamBefore = seen.length;
  for (const path of [CALLBACK + "/", CALLBACK + "x", "/messengers/wecom", "/r/Upper" + CALLBACK, "/r/" + "a".repeat(25) + CALLBACK, "/x" + CALLBACK, "/messengers/telegram/webhook"]) {
    assert.equal((await fetch(iat(path + CALLBACK_QUERY))).status, 403, path);
    assert.equal((await fetch(iat(path + CALLBACK_QUERY), { headers: keyed })).status, 404, path);
  }
  // Written by hand, so nothing tidies them up on the way.
  for (const target of [CALLBACK + "/../../cgi-bin/gettoken", "/messengers/wecom/webhook/%2e%2e/%2e%2e/cgi-bin/gettoken", "/messengers/%2e%2e/messengers/wecom/webhook", "http://x" + CALLBACK]) {
    const { text } = await raw(inPort, [`GET ${target + CALLBACK_QUERY} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`]);
    assert.match(text, /^HTTP\/1\.1 403 /, target);
    const withKey = await raw(inPort, [`GET ${target + CALLBACK_QUERY} HTTP/1.1\r\nHost: x\r\nX-Relay-Key: ${KEY}\r\nConnection: close\r\n\r\n`]);
    assert.match(withKey.text, /^HTTP\/1\.1 404 /, target);
  }
  assert.equal(residentSeen.length, before);
  assert.equal(seen.length, upstreamBefore);
});

await check("forwarding on: /cgi-bin still needs the key", async () => {
  const before = seen.length;
  assert.equal((await fetch(iat("/cgi-bin/gettoken?corpid=c&corpsecret=s"))).status, 403);
  assert.equal(seen.length, before);
  assert.equal((await fetch(iat("/cgi-bin/gettoken?corpid=c&corpsecret=s"), { headers: keyed })).status, 200);
  assert.equal((await fetch(iat("/ping"))).status, 403);
});

await check("forwarding on: only GET and POST (405)", async () => {
  const before = residentSeen.length;
  for (const method of ["PUT", "DELETE", "PATCH", "HEAD"]) {
    const res = await fetch(iat(CALLBACK + CALLBACK_QUERY), { method });
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get("allow"), "GET, POST");
  }
  assert.equal(residentSeen.length, before);
});

await check("forwarding on: a body over 64 KB is refused (413), a long query too (414)", async () => {
  const before = residentSeen.length;
  assert.equal((await fetch(iat(POSTED), { method: "POST", body: "x".repeat(64 * 1024 + 1) })).status, 413);
  assert.equal((await fetch(iat(CALLBACK + CALLBACK_QUERY + "&x=" + "e".repeat(3000)))).status, 414);
  assert.equal(residentSeen.length, before);
  assert.equal((await fetch(iat(POSTED), { method: "POST", body: "x".repeat(64 * 1024) })).status, 200);
});

await check("forwarding on: a resident that does not answer is a 504 within WeCom's 5 seconds", async () => {
  const started = Date.now();
  const res = await fetch(iat(CALLBACK + CALLBACK_QUERY + "&slow=1"));
  const took = Date.now() - started;
  assert.equal(res.status, 504);
  // The relay gives up at 4.5 s; whatever a slow machine adds on top still has to stay under WeCom's 5.
  assert.ok(took >= 3500 && took < 5000, `took ${took} ms`);
  assert.equal((await fetch(iat(CALLBACK + CALLBACK_QUERY))).status, 200);
});

await check("forwarding on: a caller that hangs up before the answer leaves one line in the log, no traceback", async () => {
  // WeCom does this when its address check takes too long. The relay still waits for the resident, then finds nobody.
  await raw(inPort, [`GET ${CALLBACK + CALLBACK_QUERY}&slow=1 HTTP/1.1\r\nHost: x\r\n\r\n`], { ms: 300 });
  await new Promise((resolve) => setTimeout(resolve, 4700));
  assert.match(inbound.log(), /the caller hung up before the answer/);
  assert.equal((await fetch(iat(CALLBACK + CALLBACK_QUERY))).status, 200);
});

await check("forwarding on: no signatures, tokens or bodies in the log, and no traceback", async () => {
  assert.match(inbound.log(), /GET \/messengers\/wecom\/webhook/);
  assert.match(inbound.log(), /GET \/r\/second-1\/messengers\/wecom\/webhook/);
  assert.doesNotMatch(inbound.log(), /msg_signature|abc123|echostr|ZWNobw|corpsecret|<xml|Encrypt/);
  assert.doesNotMatch(inbound.log(), /Traceback/);
});

inbound.child.kill();

await check("forwarding on, resident down: 502 straight away", async () => {
  const closed = createServer();
  closed.listen(0, "127.0.0.1");
  await once(closed, "listening");
  const deadUrl = `http://127.0.0.1:${closed.address().port}`;
  closed.close();
  await once(closed, "close");
  const downPort = base + 3;
  const down = await start(downPort, false, { WECOM_RELAY_RESIDENT_URL: deadUrl, ...TEST_HTTP });
  try {
    const started = Date.now();
    const res = await fetch(`http://127.0.0.1:${downPort}${CALLBACK}${CALLBACK_QUERY}`);
    assert.equal(res.status, 502);
    assert.ok(Date.now() - started < 4500);
    assert.doesNotMatch(await res.text(), /127\.0\.0\.1/);
    assert.doesNotMatch(down.log(), /Traceback/);
  } finally {
    down.child.kill();
  }
});

resident.closeAllConnections?.();
resident.close();

// One second of AMR-NB at 12.2 kbit/s: 50 frames of a header byte and 31 bytes of sound.
function amrSecond() {
  const frames = [Buffer.from("#!AMR\n")];
  for (let i = 0; i < 50; i++) frames.push(Buffer.from([0x3c, ...Array.from({ length: 31 }, (_, j) => (i * 31 + j) % 256)]));
  return Buffer.concat(frames);
}

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
if (!hasFfmpeg) {
  console.log("skip: no ffmpeg here, media conversions not checked");
} else {
  const port = base + 1;
  const media = await start(port, true);
  const mat = (path) => `http://127.0.0.1:${port}${path}`;
  const abilities = (await (await fetch(mat("/ping"), { headers: keyed })).json()).media;
  console.log(`     this ffmpeg converts to: ${Object.keys(abilities).filter((name) => abilities[name]).join(", ") || "nothing"}`);

  if (abilities.mp3) {
    await check("a voice message she sent (AMR) comes back as MP3", async () => {
      const res = await fetch(mat("/media/mp3"), { method: "POST", headers: keyed, body: amrSecond() });
      assert.equal(res.status, 200, await res.clone().text());
      assert.equal(res.headers.get("content-type"), "audio/mpeg");
      const out = Buffer.from(await res.arrayBuffer());
      assert.ok(out.length > 1000);
    });
  }

  if (abilities.amr) {
    await check("a voice message to send comes back as AMR", async () => {
      const mp3 = await (await fetch(mat("/media/mp3"), { method: "POST", headers: keyed, body: amrSecond() })).arrayBuffer();
      const res = await fetch(mat("/media/amr"), { method: "POST", headers: keyed, body: mp3 });
      assert.equal(res.status, 200, await res.clone().text());
      assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 6).toString(), "#!AMR\n");
    });
  } else {
    await check("no AMR encoder: says so instead of failing quietly", async () => {
      const res = await fetch(mat("/media/amr"), { method: "POST", headers: keyed, body: amrSecond() });
      assert.equal(res.status, 501);
    });
  }

  const webm = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=128x128:rate=10:duration=1", "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-f", "webm", "pipe:1"], { maxBuffer: 10 * 1024 * 1024 });
  if (abilities.gif && webm.status === 0 && webm.stdout.length) {
    await check("a video sticker (WebM) comes back as a GIF", async () => {
      const res = await fetch(mat("/media/gif"), { method: "POST", headers: keyed, body: webm.stdout });
      assert.equal(res.status, 200, await res.clone().text());
      assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 3).toString(), "GIF");
    });
  }

  const webp = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=64x64:rate=1:duration=1", "-frames:v", "1", "-c:v", "libwebp", "-f", "webp", "pipe:1"], { maxBuffer: 10 * 1024 * 1024 });
  if (abilities.png && webp.status === 0 && webp.stdout.length) {
    await check("a still sticker (WebP) comes back as a PNG", async () => {
      const res = await fetch(mat("/media/png"), { method: "POST", headers: keyed, body: webp.stdout });
      assert.equal(res.status, 200, await res.clone().text());
      assert.deepEqual([...Buffer.from(await res.arrayBuffer()).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    });
  }

  await check("something ffmpeg cannot read is an error, not a crash", async () => {
    const res = await fetch(mat("/media/mp3"), { method: "POST", headers: keyed, body: Buffer.from("not audio at all") });
    assert.equal(res.status, 422);
    assert.equal((await fetch(mat("/ping"), { headers: keyed })).status, 200);
  });

  media.child.kill();
}

upstream.close();
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
