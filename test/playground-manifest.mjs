// Unit tests for the amusement park's manifest and naming rules (src/playground.ts). Usage: node test/playground-manifest.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "resident-playground-"));
const out = join(dir, "playground.mjs");
await build({ entryPoints: ["src/playground.ts"], bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "error", external: ["ai"] });
const m = await import(pathToFileURL(join(process.cwd(), out)).href);
rmSync(dir, { recursive: true, force: true });

let failures = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${name}: ${error.message}`);
  }
}

const COMMIT = "5574c34f1ab32323d8e2057613deb7bfa1767e06";
const valid = () => ({
  format: "aelios-playground/1",
  id: "rainholm",
  name: "世界尽头线",
  version: "1.0.0",
  author: "wuxuyun0606-collab",
  license: null,
  source: { repo: "https://github.com/wuxuyun0606-collab/rainholm-travel", commit: COMMIT },
  mcp: { url: "https://play.example.com/mcp", auth: { type: "none" } },
  tools: ["opening", "next_stop"],
  summary: "九站"
});

await test("a valid manifest parses and keeps its lock", () => {
  const { manifest, error } = m.parseManifest(valid());
  assert.equal(error, undefined);
  assert.equal(manifest.id, "rainholm");
  assert.equal(manifest.source.commit, COMMIT);
  assert.equal(manifest.license, null);
  assert.deepEqual(manifest.tools, ["opening", "next_stop"]);
});

await test("the format tag, id, urls and tool names are checked", () => {
  assert.match(m.parseManifest({ ...valid(), format: "something/else" }).error, /format/);
  assert.match(m.parseManifest({ ...valid(), id: "Bad ID" }).error, /id/);
  assert.match(m.parseManifest({ ...valid(), mcp: { url: "http://example.com/mcp" } }).error, /https/);
  assert.match(m.parseManifest({ ...valid(), tools: ["ok", "bad name!"] }).error, /工具名/);
  assert.match(m.parseManifest({ ...valid(), tools: ["same", "same"] }).error, /重复/);
  assert.match(m.parseManifest({ ...valid(), source: { repo: "http://github.com/a/b", commit: COMMIT } }).error, /https/);
  assert.match(m.parseManifest({ ...valid(), source: { repo: "https://github.com/a/b", commit: "zzz" } }).error, /commit/);
  assert.match(m.parseManifest({ ...valid(), name: "two\nlines" }).error, /换行/);
});

await test("cleanup must be a tool the manifest also whitelists", () => {
  assert.match(m.parseManifest({ ...valid(), cleanup: { tool: "cleanup" } }).error, /白名单/);
  const { manifest, error } = m.parseManifest({ ...valid(), tools: ["opening", "cleanup"], cleanup: { tool: "cleanup" } });
  assert.equal(error, undefined);
  assert.equal(manifest.cleanup.tool, "cleanup");
});

await test("a local http MCP address is allowed for local testing", () => {
  const { manifest, error } = m.parseManifest({ ...valid(), mcp: { url: "http://127.0.0.1:8788/mcp" } });
  assert.equal(error, undefined);
  assert.equal(manifest.mcp.url, "http://127.0.0.1:8788/mcp");
});

await test("repository addresses parse and lock to raw manifest urls", () => {
  assert.deepEqual(m.parseGitHubRepo("https://github.com/meowmana/coread"), {
    owner: "meowmana",
    repo: "coread",
    url: "https://github.com/meowmana/coread"
  });
  assert.deepEqual(m.parseGitHubRepo("meowmana/coread"), {
    owner: "meowmana",
    repo: "coread",
    url: "https://github.com/meowmana/coread"
  });
  assert.equal(m.parseGitHubRepo("https://github.com/meowmana/coread.git").repo, "coread");
  assert.match(m.parseGitHubRepo("https://gitlab.com/a/b").error, /GitHub/);
  assert.match(m.parseGitHubRepo("not a repo").error, /仓库地址/);
  assert.equal(
    m.manifestRawUrl({ owner: "meowmana", repo: "coread" }, COMMIT),
    `https://raw.githubusercontent.com/meowmana/coread/${COMMIT}/aelios-playground.json`
  );
  assert.equal(
    m.manifestRawUrl({ owner: "a", repo: "b" }, COMMIT, "/manifests/resident.json"),
    `https://raw.githubusercontent.com/a/b/${COMMIT}/manifests/resident.json`
  );
});

await test("package server ids and tool names are namespaced and unique", () => {
  assert.equal(m.parkServerId("rainholm"), "park_rainholm");
  assert.equal(m.parkServerId("my-pack"), "park_my_pack");
  assert.equal(m.isParkServerId("park_rainholm"), true);
  assert.equal(m.isParkServerId("notion"), false);
  const taken = new Set();
  assert.equal(m.parkToolKey("rainholm", "next_stop", taken), "park_rainholm_next_stop");
  assert.equal(m.parkToolKey("rainholm", "next_stop", taken), "park_rainholm_next_stop_2");
  assert.equal(m.parkToolKey("rainholm", "next stop!", new Set()), "park_rainholm_next_stop_");
  const long = m.parkToolKey("a-very-long-package-name-that-keeps-going", "a_very_long_tool_name_that_also_keeps_going_forever", new Set());
  assert.ok(long.length <= 64, `${long.length}`);
});

await test("auth headers follow the manifest and never invent one", () => {
  assert.equal(m.authHeaders({ type: "none" }, "secret"), undefined);
  assert.equal(m.authHeaders({ type: "bearer" }, undefined), undefined);
  assert.deepEqual(m.authHeaders({ type: "bearer" }, "k1"), { Authorization: "Bearer k1" });
  assert.deepEqual(m.authHeaders({ type: "bearer" }, "Bearer k1"), { Authorization: "Bearer k1" });
  assert.deepEqual(m.authHeaders({ type: "header", name: "x-api-key" }, "k1"), { "x-api-key": "k1" });
});

await test("text is kept to one line and bounded", () => {
  assert.equal(m.oneLine("  hello\n world  ", 20), "hello world");
  assert.equal(m.oneLine("a".repeat(30), 10), `${"a".repeat(10)}…`);
  assert.equal(m.oneLine("x\u0000y", 10), "xy");
  assert.equal(m.noteText("  keep me  "), "keep me");
  assert.equal(m.noteText("   "), null);
  assert.equal(m.noteText("n".repeat(5000)).length, 4001);
});

if (failures) process.exitCode = 1;