#!/usr/bin/env node
// Builds a signed release for the settings page's one-click update (src/self-update.ts) and, with --publish, puts it
// on the upstream's releases.
//
//   node scripts/release.mjs --tag v1.2.0 [--publish] [--key <private key .pem>]
//
// Rather than copying how wrangler builds an upload, it runs `wrangler deploy` against a stand-in for the Cloudflare
// API on 127.0.0.1 and keeps what wrangler sends: the script's metadata, its modules and the static files with their
// hashes. Nothing reaches Cloudflare. The Durable Object migrations come from wrangler.jsonc with their tags, so a
// resident can work out which ones it still needs.
//
// Out: dist/release/resident-release.json (the manifest), .json.sig (Ed25519 over its exact bytes, base64) and
// .bin.gz (modules and static files, one after another). The key defaults to ~/.config/aelios-release/ed25519-private.pem
// (or AELIOS_RELEASE_KEY); its public half must be in RELEASE_KEYS in src/self-update.ts.
// --publish needs FORGEJO_TOKEN (repository read/write); FORGEJO_URL and FORGEJO_REPO pick another place.

import { spawn, execFileSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const FILES = { manifest: "resident-release.json", signature: "resident-release.json.sig", payload: "resident-release.bin.gz" };
const OUT = "dist/release";
const ACCOUNT = "0".repeat(32);

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const tag = option("--tag");
if (!tag || !/^v\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(tag)) {
  console.error("usage: node scripts/release.mjs --tag v1.2.0 [--publish] [--key <private key .pem>]");
  process.exit(2);
}
const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
if (git("status", "--porcelain")) {
  console.error("the working tree has changes: commit them first, so the release is exactly a commit");
  process.exit(1);
}
const commit = git("rev-parse", "HEAD");

// ---- 1. what wrangler would upload ----

const seen = { manifest: null, files: new Map(), put: null };
const reply = (res, result, status = 200) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ success: status < 400, errors: status < 400 ? [] : [{ code: 10007, message: "not found" }], messages: [], result }));
};
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", async () => {
    const body = Buffer.concat(chunks);
    const path = new URL(req.url, "http://x").pathname.replace(/^\/client\/v4/, "");
    const form = () => new Response(body, { headers: { "content-type": req.headers["content-type"] } }).formData();
    try {
      // A Worker that does not exist yet: wrangler sends every migration and every file.
      if (/\/workers\/services\/[^/]+$/.test(path)) return reply(res, null, 404);
      if (path.endsWith("/assets-upload-session")) {
        seen.manifest = JSON.parse(body.toString()).manifest;
        return reply(res, { jwt: "session", buckets: [Object.values(seen.manifest).map((m) => m.hash)] });
      }
      if (path.endsWith("/workers/assets/upload")) {
        for (const [hash, file] of await form()) seen.files.set(hash, { type: file.type, bytes: Buffer.from(await file.text(), "base64") });
        return reply(res, { jwt: "done" });
      }
      if (req.method === "PUT" && /\/workers\/scripts\/[^/]+$/.test(path)) {
        seen.put = await form();
        return reply(res, { id: "release", has_assets: true, has_modules: true });
      }
      if (path.endsWith("/deployments")) return reply(res, { deployments: [] });
      if (path.endsWith("/subdomain")) return reply(res, { subdomain: "release", enabled: true, previews_enabled: false });
      return reply(res, req.method === "GET" ? [] : {});
    } catch (error) {
      console.error("stand-in API:", error);
      return reply(res, null, 500);
    }
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const log = await new Promise((resolve) => {
  const child = spawn("npx", ["wrangler", "deploy"], {
    env: {
      ...process.env,
      CLOUDFLARE_API_BASE_URL: `http://127.0.0.1:${port}/client/v4`,
      CLOUDFLARE_API_TOKEN: "release",
      CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
      WRANGLER_SEND_METRICS: "false",
      CI: "1"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let text = "";
  child.stdout.on("data", (d) => (text += d));
  child.stderr.on("data", (d) => (text += d));
  child.on("close", () => resolve(text));
});
server.close();
// wrangler goes on to routes and triggers after the upload and may stumble there; only the upload matters.
if (!seen.put || !seen.manifest) {
  console.error(log);
  console.error("wrangler did not upload anything: see above");
  process.exit(1);
}

const metadataPart = seen.put.get("metadata");
const metadata = JSON.parse(typeof metadataPart === "string" ? metadataPart : await metadataPart.text());
const modules = [];
for (const [name, value] of seen.put) {
  if (name === "metadata" || typeof value === "string") continue;
  // Source maps are twice the code and only help reading stack traces; a release leaves them out.
  if (value.type === "application/source-map") continue;
  modules.push({ name, type: value.type, bytes: Buffer.from(await value.arrayBuffer()) });
}
const assets = Object.entries(seen.manifest).map(([path, { hash, size }]) => {
  const file = seen.files.get(hash);
  if (!file || file.bytes.length !== size) throw new Error(`wrangler did not send ${path}`);
  return { path, hash, size, type: file.type, bytes: file.bytes };
});
for (const key of ["migrations", "annotations"]) delete metadata[key];
if (metadata.assets) delete metadata.assets.jwt;
// What keeps a playground work from going to an address comes from public/_headers: no release without it.
if (!metadata.assets?.config?._headers?.includes("frame-src blob:")) {
  console.error("wrangler did not send public/_headers: the page would open without its policy");
  process.exit(1);
}
// Without it a busy resident stays on the old code for minutes after an update (wrangler.jsonc).
if (metadata.code_update_strategy?.mode !== "immediate") {
  console.error("wrangler did not send durable_objects.code_update_strategy: residents would not take the new code at once");
  process.exit(1);
}

const { unstable_readConfig } = await import("wrangler");
const config = unstable_readConfig({ config: "wrangler.jsonc" }, { hideWarnings: true });
const migrations = (config.migrations ?? []).map((m) => ({ ...m }));

// ---- 2. the payload and the manifest ----

let offset = 0;
const parts = [];
const place = (item) => {
  parts.push(item.bytes);
  const at = { offset, length: item.bytes.length };
  offset += item.bytes.length;
  return at;
};
const manifest = {
  format: 1,
  project: "aelios-resident",
  version: tag,
  commit,
  metadata,
  migrations,
  modules: modules.map((m) => ({ name: m.name, type: m.type, ...place(m) })),
  assets: assets.map((a) => ({ path: a.path, hash: a.hash, size: a.size, type: a.type, ...place(a) })),
  payload: null
};
const raw = Buffer.concat(parts);
const packed = gzipSync(raw, { level: 9 });
manifest.payload = { sha256: createHash("sha256").update(packed).digest("hex"), size: packed.length, raw: raw.length };
const manifestBytes = Buffer.from(JSON.stringify(manifest));

const keyPath = option("--key") ?? process.env.AELIOS_RELEASE_KEY ?? join(homedir(), ".config/aelios-release/ed25519-private.pem");
const privateKey = createPrivateKey(readFileSync(keyPath));
const signature = sign(null, manifestBytes, privateKey).toString("base64");
const publicKey = createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
if (!readFileSync("src/self-update.ts", "utf8").includes(`"${publicKey}"`)) {
  console.error(`this key's public half (${publicKey}) is not in RELEASE_KEYS in src/self-update.ts: residents would refuse the release`);
  process.exit(1);
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, FILES.manifest), manifestBytes);
writeFileSync(join(OUT, FILES.signature), signature);
writeFileSync(join(OUT, FILES.payload), packed);
const mb = (n) => (n / 1024 / 1024).toFixed(1) + " MB";
console.log(`${tag} at ${commit.slice(0, 8)}: ${modules.length} module(s), ${assets.length} static files, ${migrations.length} migrations; payload ${mb(packed.length)} (${mb(raw.length)} unpacked)`);

// ---- 3. publish ----

if (!flag("--publish")) {
  console.log(`written to ${OUT}/; add --publish to put it on the releases page`);
  process.exit(0);
}
const token = process.env.FORGEJO_TOKEN;
if (!token) {
  console.error("--publish needs FORGEJO_TOKEN");
  process.exit(1);
}
const forge = (process.env.FORGEJO_URL ?? "https://git.dan9.si").replace(/\/$/, "");
const repo = process.env.FORGEJO_REPO ?? "Aelios-project/Apt-127";
const api = async (path, init = {}) => {
  const response = await fetch(`${forge}/api/v1/repos/${repo}${path}`, { ...init, headers: { authorization: `token ${token}`, ...init.headers } });
  const text = await response.text();
  if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${response.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
};
const remoteMain = git("ls-remote", "origin", "refs/heads/main").split(/\s+/)[0];
if (remoteMain !== commit) console.warn(`note: origin main is ${remoteMain.slice(0, 8)}, this release is ${commit.slice(0, 8)}`);
const release = await api("/releases", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ tag_name: tag, target_commitish: commit, name: tag, body: `一键更新：住户设置页 → 更新。\n\ncommit ${commit}`, draft: false, prerelease: false })
});
for (const name of Object.values(FILES)) {
  const form = new FormData();
  form.set("attachment", new Blob([readFileSync(join(OUT, name))]), name);
  await api(`/releases/${release.id}/assets?name=${encodeURIComponent(name)}`, { method: "POST", body: form });
}
console.log(`published ${forge}/${repo}/releases/tag/${tag}`);
