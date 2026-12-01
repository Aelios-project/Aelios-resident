// The resident adapter and box exercise agy ACP with a synthetic process and a local MCP server.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { createEngines } from "../acp-box/engines.mjs";
import { startLocal } from "../acp-box/local.mjs";
import agy, { AGENT_FILE, AGENT_NAME, AGENT_TOOLS, EXCLUDED_TOOLS, agentMarkdown, agyArgs, agyEnv, pickPermission } from "../acp-box/plugs/agy.mjs";
import { messagesProblem, PROMPT_MAX_CHARS } from "../acp-box/prompt.mjs";
import { byAddress, byConversation } from "../acp-box/session.mjs";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync("node_modules/.cache/agy-box-");
const temp = mkdtempSync(join(tmpdir(), "fake-agy-"));
const home = join(temp, "login-home");
const log = join(temp, "log.ndjson");
const bin = join(temp, "agy");
const shellArg = (value) => `'${value.replaceAll("'", "'\\''")}'`;
mkdirSync(home);
writeFileSync(join(home, "login-fixture"), "synthetic login");
writeFileSync(log, "");
const fake = fileURLToPath(new URL("./fake-agy.cjs", import.meta.url));
writeFileSync(bin, `#!/bin/sh\nFAKE_AGY_LOG=${shellArg(log)} exec ${shellArg(process.execPath)} ${shellArg(fake)} "$@"\n`, { mode: 0o755 });
const oldEnv = Object.fromEntries(["HOME", "AGY_BIN", "KIRO_BIN", "CLAUDE_CODE_OAUTH_TOKEN"].map((key) => [key, process.env[key]]));
Object.assign(process.env, { HOME: home, AGY_BIN: bin, KIRO_BIN: bin, CLAUDE_CODE_OAUTH_TOKEN: "other-plug-fixture" });
let local;
try {
  await build({ entryPoints: ["src/kiro-box.ts", "src/kiro-messages.ts"], outdir: dir, bundle: true, platform: "node", format: "esm", outExtension: { ".js": ".mjs" }, logLevel: "error" });
  const worker = await import(pathToFileURL(resolve(dir, "kiro-box.mjs")));
  const { boxMessages, BOX_FILE_MAX_BYTES } = await import(pathToFileURL(resolve(dir, "kiro-messages.mjs")));
  local = await startLocal();
  const engines = createEngines({ kiro: "kiro-fixture" }, { base: local.base });
  const keptNames = ["memory_recall", "memory_keep_moment", "set_alarm", "send_voice", "make_sticker", "edit_persona", "make_file", "cloud_task", "find", "connect_mcp_server", "disconnect_mcp_server"];
  const tools = [...keptNames, ...EXCLUDED_TOOLS].map((name) => ({ name, input_schema: { type: "object" } }));
  const said = (text, mark, who = "User") => ({ who, text, mark });
  const logged = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map(JSON.parse);
  const last = (key) => logged().findLast((entry) => key in entry)?.[key];
  const text = (text) => ({ type: "text", text });
  const user = (...content) => ({ role: "user", content });
  const assistant = { role: "assistant", content: [text("Hello from the agent")] };
  const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
  const key = (char) => char.repeat(32);
  const fileMark = (char, name = "note.txt") => text(`[attached file "${name}" (text/plain, 1 KB) key=${key(char)}]\nNot summarized.`);
  const load = (value) => ({ type: "text/plain", bytes: new TextEncoder().encode(value) });
  const login = (message) => assert.match(message, /Antigravity.*sign-in.*agy acp --login/);
  const quota = (message) => assert.match(message, /Antigravity.*quota or rate limit reached/);
  async function engineTurn(body, helper = "agy") {
    const lines = [];
    await engines[helper].turn({ model: helper === "agy" ? "default" : "auto", system: "SYSTEM", messages: [said("hi", "m1")], ...body },
      (line) => lines.push(line), new AbortController().signal);
    return lines;
  }

  await test("agy uses real-home login, retains native tools and chooses only advertised allow options", () => {
    assert.deepEqual(agyArgs(), ["acp", "--process-per-session", "--dangerously-skip-permissions", "--disable-telemetry", "--agent", "resident"]);
    assert.deepEqual(AGENT_TOOLS, ["search_web", "read_file", "write_file", "edit_file", "run_command"]);
    const persona = "---\n# PERSONA\nI am the resident.\n";
    assert.equal(agentMarkdown(persona), [
      "---", "name: resident", "description: The resident.", "excludeDefaultComponents: true", "tools:",
      ...AGENT_TOOLS.map((name) => `  - ${name}`), "---", "", persona
    ].join("\n"));
    assert.deepEqual(agyEnv(home, { PATH: "/bin", XDG_CONFIG_HOME: "/config", KIRO_API_KEY: "hidden", GEMINI_API_KEY: "hidden" }),
      { HOME: home, NO_COLOR: "1", PATH: "/bin", XDG_CONFIG_HOME: "/config" });
    assert.equal(agy.problem({ model: "gemini-test" }), null);
    assert.match(agy.problem({ model: "--help" }), /not a valid/);
    assert.deepEqual([...EXCLUDED_TOOLS], ["web_search", "web_fetch", "http_request", "read_attached_file", "read_attached_picture", "read", "write", "edit", "delete", "ls", "grep"]);
    assert.deepEqual(pickPermission({ options: [{ kind: "reject_always", optionId: "allow-looks-like-it" }] }), { outcome: { outcome: "cancelled" } });
    assert.deepEqual(pickPermission({ options: [{ kind: "allow_once", optionId: "ok" }] }), { outcome: { outcome: "selected", optionId: "ok" } });
  });

  await test("real ACP client exchanges permissions and a resident MCP call with the fake process", async () => {
    const out = await engineTurn({ model: "gemini-test", conversation: "mcp", tools, messages: [said("use memory", "m1")] });
    const call = out.find((line) => line.tool)?.tool;
    assert.deepEqual(call && [call.name, call.input], ["memory_recall", { query: "hello" }], JSON.stringify(out));
    assert.deepEqual(out.at(-1), { done: { credits: null } });
    const start = last("start");
    assert.equal(start.hasGeminiMd, false);
    assert.equal(existsSync(join(start.cwd, "GEMINI.md")), false);
    assert.equal(start.agentName, AGENT_NAME);
    assert.equal(start.agentPath, AGENT_FILE);
    assert.equal(start.agentFile, agentMarkdown("SYSTEM"));
    assert.equal(statSync(join(start.cwd, AGENT_FILE)).mode & 0o777, 0o600);
    assert.equal(start.system, "SYSTEM");
    assert.equal(start.home, home);
    assert.equal(start.hasOtherKey, false);
    assert.deepEqual(start.args, agyArgs());
    assert.deepEqual(last("initialized").clientInfo, { name: "acp-box", version: "1" });
    const mcp = start.mcpConfig.mcpServers.resident;
    assert.deepEqual(Object.keys(mcp), ["url"]);
    assert.deepEqual(last("newSession").mcpServers, [{ name: "resident", type: "http", url: mcp.url, headers: [] }]);
    assert.ok(logged().findIndex((entry) => entry.tools) < logged().findIndex((entry) => entry.prompt));
    const endpoint = new URL(mcp.url);
    assert.match(endpoint.pathname, /^\/mcp\/[0-9a-f-]{36}\/[0-9a-f]{64}$/);
    const request = (url, headers = {}) => fetch(url, { method: "POST", headers, body: JSON.stringify({ id: 1, method: "tools/list" }) });
    assert.equal((await request(new URL(`${endpoint.pathname.slice(0, -64)}${"0".repeat(64)}`, endpoint))).status, 404);
    assert.equal((await request(new URL(endpoint.pathname.slice(0, -65), endpoint))).status, 404);
    assert.deepEqual(last("tools"), keptNames);
    assert.deepEqual(last("permission"), { outcome: { outcome: "selected", optionId: "always" } });
    assert.deepEqual(last("select"), { method: "session/set_config_option", params: { sessionId: "fake-agy-session", configId: "model", value: "gemini-test" } });
    const result = await engineTurn({ model: "gemini-test", conversation: "mcp", tools, messages: [said("use memory", "m1"), said("result", "m2")],
      results: [{ tool_use_id: call.id, content: "remembered" }] });
    assert.deepEqual(result, [{ text: "Memory: remembered" }, { done: { credits: null } }]);
    const starts = logged().filter((entry) => entry.start).length;
    await engineTurn({ model: "gemini-test", conversation: "mcp", tools: tools.filter((tool) => tool.name !== "web_search"),
      messages: [said("use memory", "m1"), said("result", "m2"), said("Memory: remembered", "m3", "You"), said("again", "m4")] });
    assert.equal(logged().filter((entry) => entry.start).length, starts);
    assert.equal(last("prompt").text, "User: again");

    await engineTurn({ model: "gemini-test-low" });
    assert.deepEqual(last("select"), { method: "session/set_model", params: { sessionId: "fake-agy-session", modelId: "gemini-test-low" } });
    const selects = logged().filter((entry) => entry.select).length;
    await engineTurn({ conversation: "default-model" });
    assert.deepEqual(last("start").args, agyArgs());
    assert.equal(logged().filter((entry) => entry.select).length, selects);

    await engineTurn({ conversation: "auth", tools }, "kiro");
    assert.deepEqual(last("newSession").mcpServers, []);
    assert.deepEqual(last("permission"), { outcome: { outcome: "cancelled" } });
    const kiro = byConversation.get("kiro:auth");
    const url = `${local.base()}/mcp/${kiro.id}`;
    const headers = { authorization: `Bearer ${kiro.secret}` };
    assert.equal((await request(url, headers)).status, 200);
    assert.equal((await request(`${url}/${kiro.secret}`, headers)).status, 404);
  });

  await test("agy resolves effort from its catalog and applies later effort changes on a new session", async () => {
    const ask = async (body, method, selected) => {
      const count = logged().filter((entry) => entry.select).length;
      assert.deepEqual(await engineTurn(body), [{ text: "Hello from the agent" }, { done: { credits: null } }]);
      const selections = logged().filter((entry) => entry.select).slice(count).map((entry) => entry.select);
      if (!method) return assert.deepEqual(selections, []);
      const params = method === "session/set_model" ? { modelId: selected } : { configId: "model", value: selected };
      assert.deepEqual(selections, [{ method, params: { sessionId: "fake-agy-session", ...params } }]);
    };
    for (const [model, effort, selected] of [
      ["gemini-4-neon", "xhigh", "gemini-4-neon-xhigh"],
      ["gemini-4-carbon", "max", "gemini-4-carbon-high"],
      ["gemini-4-neon", "none", "gemini-4-neon-low"],
      ["gemini-4-neon-high", "low", "gemini-4-neon-high"],
      ["default", "low", "gemini-default-low"],
      ["gemini-pro-orchestrator", "high", "gemini-pro-orchestrator"]
    ]) await ask({ model, effort }, "session/set_model", selected);
    await ask({ model: "gemini-4-neon" }, "session/set_config_option", "gemini-4-neon");
    await ask({ model: "default", effort: "high" });
    assert.match(agy.problem({ model: "default", effort: [] }), /not a valid agy reasoning level/);

    const model = "gemini-4-neon";
    const conversation = "effort";
    await ask({ model, effort: "high", conversation }, "session/set_model", "gemini-4-neon-high");
    const live = byConversation.get("agy:effort");
    const messages = [said("hi", "m1"), said("Hello from the agent", "m2", "You"), said("again", "m3")];
    await ask({ model, effort: "high", conversation, messages });
    assert.equal(byConversation.get("agy:effort"), live);
    assert.equal(last("prompt").text, "User: again");

    const later = [...messages, said("Hello from the agent", "m4", "You"), said("change effort", "m5")];
    await ask({ model, effort: "low", conversation, messages: later }, "session/set_model", "gemini-4-neon-low");
    assert.notEqual(byConversation.get("agy:effort"), live);
    assert.match(last("prompt").text, /User: hi[\s\S]*User: change effort/);
  });

  await test("resident files and pictures reach agy, and same-name attachments leave existing files intact", async () => {
    const sent = [];
    const fetch = worker.kiroFetch({ plug: "agy", conversation: "files", file: (id) => {
      if (id === key("a")) return load("first file");
      if (id === key("b")) return load("second file");
      return null;
    }, send: async (body) => {
      const turn = JSON.parse(body);
      sent.push(turn);
      const lines = await engineTurn(turn);
      return new Response(lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
    } });
    const ask = async (messages) => {
      const response = await fetch("ignored", { body: JSON.stringify({ model: "default", system: "PERSONA", messages }) });
      assert.equal(response.status, 200, await response.text());
    };
    const first = user(text("Read this"), fileMark("a", "../note.txt"), image);
    await ask([first]);
    assert.deepEqual(sent[0].messages[0].files, [{ name: "note.txt", data: Buffer.from("first file").toString("base64"), mimeType: "text/plain" }]);
    assert.ok(!("key" in sent[0]) && !("helper" in sent[0]));
    const work = last("start").cwd;
    const attachment = join(work, "attachments", "note.txt");
    assert.ok(last("prompt").text.includes(`[Attachment "note.txt" saved at ${attachment}]`));
    assert.deepEqual(last("prompt").images, [{ type: "image", data: "AAAA", mimeType: "image/png" }]);
    assert.equal(readFileSync(attachment, "utf8"), "first file");
    assert.equal(statSync(attachment).mode & 0o777, 0o600);
    const loginFile = join(home, "login-fixture");
    symlinkSync(loginFile, join(dirname(attachment), "note-2.txt"));
    await ask([first, assistant, user(text("Read this too"), fileMark("b"))]);
    assert.deepEqual(last("prompt").files, { "note-3.txt": "second file", "note.txt": "first file" });
    assert.ok(last("prompt").text.includes(join(dirname(attachment), "note-3.txt")));
    assert.doesNotMatch(last("prompt").text, /User: Read this\n/);
    const session = byConversation.get("agy:files");
    await session.drop("done");
    assert.equal(existsSync(session.home), false);
    assert.equal(readFileSync(loginFile, "utf8"), "synthetic login");
  });

  await test("file limits preserve text and pictures and prioritize the latest files", async () => {
    const messages = [user(text("old"), fileMark("a", "old.txt")), user(fileMark("b"), fileMark("b"), fileMark("c", "new.txt"), image)];
    const tooLarge = { type: "text/plain", bytes: new Uint8Array(BOX_FILE_MAX_BYTES + 1) };
    const loader = (id) => id === key("b") ? tooLarge : load("test");
    const full = await boxMessages(messages, loader);
    assert.deepEqual(full[1].files?.map((file) => file.name), ["new.txt"]);
    const raw = await boxMessages(messages, loader, { maxTurnBytes: 4 });
    assert.equal(raw[0].files, undefined);
    assert.match(raw[0].text, /old.txt/);
    assert.deepEqual(raw[1].files?.map((file) => file.name), ["new.txt"]);
    const small = await boxMessages(messages, loader, { maxWireBytes: 960, reservedBytes: 50 });
    assert.equal(small[0].files, undefined);
    assert.deepEqual(small[1].files?.map((file) => file.name), ["new.txt"]);
    const limit = { maxWireBytes: 960, reservedBytes: 120 };
    const tighter = await boxMessages(messages, loader, limit);
    assert.ok(tighter.every((message) => !message.files));
    const withoutImage = await boxMessages([messages[0], user(...messages[1].content.slice(0, -1))], loader, limit);
    assert.deepEqual(withoutImage[1].files?.map((file) => file.name), ["new.txt"]);
    assert.deepEqual(tighter[1].images, raw[1].images);
    assert.notEqual(raw[1].mark, tighter[1].mark);
    assert.ok((await boxMessages(messages)).every((message) => !message.files));
    assert.equal(messagesProblem([{ ...said("hi", "m1"), files: [{ name: "", data: "AAA=" }] }], true), "a message has malformed files");
    await engineTurn({ conversation: "trim", messages: [{ ...said("old", "1"), files: [{ name: "old.txt", data: "T0xE" }] }, said("x".repeat(PROMPT_MAX_CHARS + 1), "2")] });
    assert.deepEqual(last("prompt").files, {});
    assert.doesNotMatch(last("prompt").text, /old.txt/);
  });

  await test("auth, quota and custom agent errors reach the resident with actionable labels and no MCP secret", async () => {
    const fetch = worker.kiroFetch({ plug: "agy", send: async (body) => new Response((await engineTurn(JSON.parse(body))).map((line) => JSON.stringify(line)).join("\n") + "\n") });
    const ask = async (system, words) => {
      const response = await fetch("ignored", { body: JSON.stringify({ model: "default", system, messages: [user(text(words))] }) });
      return (await response.json()).error.message;
    };
    login(await ask("LOGIN REQUIRED", "hi"));
    login(worker.acpError("401", "agy"));
    quota(await ask("SYSTEM", "quota problem"));
    quota(worker.acpError("429", "agy"));
    const missingAgent = /Antigravity \(agy\) did not recognize the resident custom agent.*unknown agent "resident"/;
    assert.match(await ask("UNKNOWN AGENT EXIT", "hi"), missingAgent);
    assert.match(await ask("UNKNOWN AGENT RPC", "hi"), missingAgent);
    assert.match(worker.acpError("unknown flag: --agent", "agy"), /did not recognize the resident custom agent/);
    assert.equal(worker.kiroError("Authentication required"), "Kiro turn failed: Authentication required");
    const failure = (await engineTurn({ tools, messages: [said("echo endpoint", "m1")] })).at(-1).error;
    assert.match(failure, /\/\[key\]$/);
    assert.ok(!failure.includes(last("start").mcpConfig.mcpServers.resident.url.split("/").at(-1)));
  });
} finally {
  await Promise.all([...byAddress.values()].map((session) => session.drop("done")));
  local?.server.close();
  local?.server.closeAllConnections();
  for (const [key, value] of Object.entries(oldEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(temp, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
}
