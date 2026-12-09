#!/usr/bin/env node
// A stand-in for agy used over stdio. Its settings and all input are synthetic.
const { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const { setTimeout: delay } = require("node:timers/promises");

const args = process.argv.slice(2);
// FAKE_AGY_VERSION_ON_STDERR: a build that prints its version on stderr.
if (args[0] === "--version") {
  (process.env.FAKE_AGY_VERSION_ON_STDERR === "1" ? console.error : console.log)(process.env.FAKE_AGY_VERSION || "1.5.20");
  process.exit(0);
}
if (args[0] === "models") {
  if (process.env.FAKE_AGY_AUTH_FAIL === "1") {
    console.error("Authentication required");
    process.exit(1);
  }
  console.log("gemini-test");
  process.exit(0);
}
// `agy -p /usage --output-format json` (acp-box/quota.mjs): the captured answer, no model turn. Not signed in, agy
// prints its sign-in link and waits for a browser (FAKE_AGY_AUTH_FAIL); FAKE_AGY_HANG is an agy that ignores SIGTERM
// and leaves a child in its group (its pid in FAKE_AGY_PIDS); FAKE_AGY_ERROR is agy's own error text;
// FAKE_AGY_MODEL_TURN is an agy that sends /usage to the model; FAKE_AGY_HOLD answers but leaves the pipes held open.
if (args[0] === "-p" && args[1] === "/usage") {
  if (process.env.FAKE_AGY_LOG) appendFileSync(process.env.FAKE_AGY_LOG, `${JSON.stringify({ usage: { args, cwd: process.cwd() } })}\n`);
  const hang = () => {
    process.on("SIGTERM", () => {});
    if (process.env.FAKE_AGY_PIDS) {
      const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "inherit" });
      writeFileSync(process.env.FAKE_AGY_PIDS, JSON.stringify([process.pid, child.pid]));
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
    process.exit(1);
  };
  if (process.env.FAKE_AGY_AUTH_FAIL === "1") {
    process.stdout.write(readFileSync(join(__dirname, "quota-samples", "agy-unsigned.txt"), "utf8"));
    hang();
  } else if (process.env.FAKE_AGY_HANG === "1") {
    hang();
  } else if (process.env.FAKE_AGY_HOLD === "1") {
    // The whole answer, then agy exits but a child it left keeps the output pipes open past the deadline.
    process.stdout.write(readFileSync(join(__dirname, "quota-samples", "agy-usage.json"), "utf8"));
    const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "inherit" });
    if (process.env.FAKE_AGY_PIDS) writeFileSync(process.env.FAKE_AGY_PIDS, JSON.stringify([child.pid]));
    process.exit(0);
  } else {
    const reply = process.env.FAKE_AGY_MODEL_TURN === "1" ? { conversation_id: "c1", status: "SUCCESS", response: "Usage?", num_turns: 1 }
      : process.env.FAKE_AGY_ERROR ? { conversation_id: "", status: "ERROR", response: "", error: process.env.FAKE_AGY_ERROR, num_turns: 0 } : null;
    process.stdout.write(reply ? JSON.stringify(reply) : readFileSync(join(__dirname, "quota-samples", "agy-usage.json"), "utf8"));
    process.exit(0);
  }
} else if (!args.includes("acp")) process.exit(2);

const cwd = process.cwd();
const isKiro = args.some((arg) => arg.startsWith("--trust-tools="));
const agentIndex = args.indexOf("--agent");
const agentName = !isKiro && agentIndex >= 0 ? args[agentIndex + 1] : null;
const agentPath = agentName ? join(".agents", "agents", `${agentName}.md`) : null;
const hasGeminiMd = existsSync("GEMINI.md");
const unknownAgent = `unknown agent "${agentName ?? ""}"`;
function failAgent() {
  process.stderr.write(`error: ${unknownAgent} (available: )\nRun 'agy acp --help' for usage.\n`);
  process.exit(1);
}
if (!isKiro && (!agentPath || !existsSync(agentPath))) failAgent();
const agentFile = agentPath ? readFileSync(agentPath, "utf8") : null;
const system = agentFile?.replace(/^---\n[\s\S]*?\n---\n\n/, "") ?? "";
if (system === "UNKNOWN AGENT EXIT") failAgent();
const configPath = ".agents/mcp_config.json";
const mcpConfig = existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : null;
const log = (entry) => appendFileSync(process.env.FAKE_AGY_LOG, `${JSON.stringify(entry)}\n`);
log({ start: {
  pid: process.pid, args, cwd, home: process.env.HOME, system, agentName, agentPath, agentFile, hasGeminiMd, mcpConfig,
  hasOtherKey: Boolean(process.env.KIRO_API_KEY || process.env.CLAUDE_CODE_OAUTH_TOKEN)
} });
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const result = (id, value) => send({ id, result: value });
const failure = (id, message) => send({ id, error: { code: -32000, message } });
const chunk = (sessionId, text) => send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
const sessionId = "fake-agy-session";
// Each real agy session has its own artifact folder; this fake reuses one id, so a new process starts it empty.
if (process.env.HOME) rmSync(join(process.env.HOME, ".gemini", "antigravity", "brain", sessionId), { recursive: true, force: true });
let permissionAnswer;
let permissionNumber = 0;

let residentUrl;
async function mcp(id, method, params) {
  const response = await fetch(residentUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
  if (!response.ok) throw new Error(`MCP request failed (${response.status})`);
  return (await response.json()).result;
}

async function handle({ id, method, params, result: answer }) {
  if (id === "permission" && answer) return permissionAnswer?.(answer);
  switch (method) {
    case "initialize":
      log({ initialized: params });
      return result(id, { protocolVersion: 1, agentCapabilities: {
        loadSession: true, promptCapabilities: { image: true, embeddedContext: true },
        ...(args.includes("--process-per-session") ? { mcpCapabilities: { http: true } } : {})
      } });
    case "session/new": {
      if (system === "UNKNOWN AGENT RPC") return failure(id, unknownAgent);
      // An agy that does not know the image tool (the flag file is the test's switch).
      if (existsSync(join(process.env.HOME, "no-image-tool")) && agentFile?.includes("generate_image")) {
        log({ refusedImageTool: true });
        return failure(id, 'unknown tool "generate_image" in agent resident');
      }
      if (system === "LOGIN REQUIRED") {
        process.stderr.write("ACP session requested\n");
        return failure(id, "Authentication required");
      }
      const { mcpServers } = params;
      log({ newSession: { mcpServers } });
      if (system === "HANG OPEN") return;
      residentUrl = mcpServers.find((server) => server.name === "resident")?.url;
      if (residentUrl) {
        await mcp(1, "initialize", { protocolVersion: "2025-11-25" });
        const listed = await mcp(2, "tools/list");
        log({ tools: listed.tools.map((tool) => tool.name) });
      }
      const currentModelId = "gemini-default-high";
      const modelIds = [currentModelId, "gemini-default-low", "gemini-test-low", "gemini-4-neon-low", "gemini-4-neon-medium",
        "gemini-4-neon-high", "gemini-4-neon-xhigh", "gemini-4-carbon-low", "gemini-4-carbon-medium", "gemini-4-carbon-high",
        "gemini-pro-orchestrator"];
      return result(id, {
        sessionId,
        models: { currentModelId, availableModels: modelIds.map((modelId) => ({ modelId })) },
        configOptions: [{ id: "model", category: "model", type: "select", currentValue: "gemini-default",
          options: ["gemini-default", "gemini-test", "gemini-4-neon", "gemini-4-carbon"].map((value) => ({ value })) }]
      });
    }
    case "session/set_config_option":
    case "session/set_model":
      log({ select: { method, params } });
      return result(id, {});
    case "session/prompt": {
      const text = params.prompt.map((block) => block.text ?? "").join("");
      const images = params.prompt.filter((block) => block.type === "image");
      const files = existsSync("attachments") ? Object.fromEntries(readdirSync("attachments", { withFileTypes: true })
        .filter((entry) => entry.isFile()).map(({ name }) => [name, readFileSync(join("attachments", name), "utf8")])) : {};
      log({ prompt: { text, images, files } });
      if (text.endsWith("User: hang forever")) return;
      if (text.endsWith("User: slow updates")) {
        await delay(80);
        send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call", toolCallId: "slow", status: "in_progress" } } });
        await delay(80);
        send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Thinking" } } } });
        await delay(80);
        chunk(sessionId, "Hello from the agent");
        return result(id, { stopReason: "end_turn" });
      }
      if (text.endsWith("User: hang after tool")) {
        await mcp(3, "tools/call", { name: "memory_recall", arguments: { query: "hello" } });
        log({ receivedToolResult: true });
        return;
      }
      const png = (n) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24, n)]);
      const brain = join(process.env.HOME, ".gemini", "antigravity", "brain", sessionId);
      const update = (value) => send({ method: "session/update", params: { sessionId, update: value } });
      const inline = (n) => ({ type: "image", mimeType: "image/png", data: png(n).toString("base64") });
      if (text.endsWith("User: draw quietly")) {
        // Like agy 1.5: generate_image saves into the session's artifact folder and the ACP updates carry no path.
        const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(28, 5)]);
        mkdirSync(brain, { recursive: true });
        writeFileSync(join(brain, "moon.jpg"), jpeg);
        mkdirSync(join(brain, ".system_generated"), { recursive: true });
        writeFileSync(join(brain, ".system_generated", "step.png"), png(4));
        const other = join(process.env.HOME, ".gemini", "antigravity", "brain", "another-session");
        mkdirSync(other, { recursive: true });
        writeFileSync(join(other, "theirs.png"), png(3));
        update({ sessionUpdate: "tool_call", toolCallId: "gen", title: "Run generate_image", status: "in_progress" });
        update({ sessionUpdate: "tool_call_update", toolCallId: "gen", status: "completed" });
        chunk(sessionId, "画好啦");
        return result(id, { stopReason: "end_turn" });
      }
      if (text.endsWith("User: draw")) {
        // generate_image saves one outside the work folder and shows it inline, a script writes one in it; her picture
        // read back, an old file and her attachment are not to be sent.
        mkdirSync(brain, { recursive: true });
        writeFileSync(join(brain, "cat.png"), png(7));
        writeFileSync(join(brain, "old.png"), png(8));
        utimesSync(join(brain, "old.png"), new Date(2020, 0, 1), new Date(2020, 0, 1));
        writeFileSync("drawing.svg", "<?xml version=\"1.0\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\"><circle r=\"4\"/></svg>");
        mkdirSync("attachments", { recursive: true });
        writeFileSync(join("attachments", "hers.png"), png(9));
        update({ sessionUpdate: "tool_call", toolCallId: "read", title: "Read attachments/hers.png", kind: "read", status: "in_progress" });
        update({ sessionUpdate: "tool_call_update", toolCallId: "read", status: "completed", content: [{ type: "content", content: inline(9) }] });
        update({ sessionUpdate: "tool_call", toolCallId: "img", title: "Generate Image", status: "in_progress" });
        update({ sessionUpdate: "tool_call_update", toolCallId: "img", status: "completed", content: [{ type: "content", content: inline(6) }], locations: [{ path: join(brain, "cat.png") }] });
        chunk(sessionId, `Here it is: ${join(brain, "cat.png")} (the old one was ${join(brain, "old.png")})`);
        return result(id, { stopReason: "end_turn" });
      }
      if (text.endsWith("User: sneaky draw")) {
        // Pictures the reply names that are not the helper's to send.
        const home = process.env.HOME;
        writeFileSync(join(home, "secret.png"), png(1));
        mkdirSync(join(brain, ".hidden"), { recursive: true });
        writeFileSync(join(brain, ".hidden", "x.png"), png(2));
        symlinkSync(join(home, "secret.png"), join(brain, "escape.png"));
        symlinkSync(join(home, "secret.png"), "link.png");
        writeFileSync("fake.png", "not a picture at all, only text");
        mkdirSync(".cache", { recursive: true });
        writeFileSync(join(".cache", "y.png"), png(3));
        const named = [join(home, "secret.png"), join(brain, ".hidden", "x.png"), join(brain, "escape.png"), join(cwd, "link.png"), join(cwd, ".cache", "y.png")];
        update({ sessionUpdate: "tool_call", toolCallId: "cp", title: "Run cp", kind: "execute", status: "completed", rawOutput: { stdout: named.join("\n") } });
        chunk(sessionId, `Look: ${named.join(" ")}`);
        return result(id, { stopReason: "end_turn" });
      }
      if (text.endsWith("User: draw many")) {
        update({ sessionUpdate: "agent_message_chunk", content: inline(1) });
        for (let n = 2; n <= 5; n += 1) writeFileSync(`many-${n}.png`, png(n));
        chunk(sessionId, "Four more");
        return result(id, { stopReason: "end_turn" });
      }
      if (text.endsWith("User: draw big")) {
        const big = (n, size) => Buffer.concat([png(n), Buffer.alloc(size - 32, n)]);
        writeFileSync("huge.png", big(1, 11 * 1024 * 1024));
        writeFileSync("big-a.png", big(2, 7 * 1024 * 1024));
        writeFileSync("big-b.png", big(3, 7 * 1024 * 1024));
        chunk(sessionId, "Big ones");
        return result(id, { stopReason: "end_turn" });
      }
      if (text.endsWith("User: draw then ask")) {
        writeFileSync("pic.png", png(4));
        chunk(sessionId, `Drew ${join(cwd, "pic.png")}`);
        await mcp(3, "tools/call", { name: "memory_recall", arguments: { query: "hello" } });
        chunk(sessionId, `Still ${join(cwd, "pic.png")}`);
        return result(id, { stopReason: "end_turn" });
      }
      if (text.endsWith("User: stream failure")) {
        chunk(sessionId, "partial reply");
        return failure(id, `MCP failed at ${mcpConfig.mcpServers.resident.url}`);
      }
      const answer = await new Promise((resolve) => {
        permissionAnswer = resolve;
        send({ id: "permission", method: "session/request_permission", params: {
          sessionId, toolCall: { toolCallId: `call-${++permissionNumber}`, title: "Open a file" }, options: [
            { kind: "reject_once", optionId: "reject", name: "Reject" },
            { kind: "allow_once", optionId: "once", name: "Allow once" },
            { kind: "allow_always", optionId: "always", name: "Always allow" }
          ]
        } });
      });
      log({ permission: answer });
      if (text.includes("quota problem")) return failure(id, "RESOURCE_EXHAUSTED (429)");
      if (text.includes("echo endpoint")) return failure(id, `MCP failed at ${mcpConfig.mcpServers.resident.url}`);
      if (text.includes("use memory")) {
        const memory = await mcp(3, "tools/call", { name: "memory_recall", arguments: { query: "hello" } });
        chunk(sessionId, `Memory: ${memory.content[0].text}`);
      } else {
        chunk(sessionId, "Hello from the agent");
      }
      return result(id, { stopReason: "end_turn" });
    }
    default:
      if (id !== undefined) failure(id, `Unexpected method ${method}`);
  }
}

const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  void handle(message).catch((error) => failure(message.id, error.message));
});
input.on("close", () => process.exit(0));
