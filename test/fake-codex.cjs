#!/usr/bin/env node
// A stand-in for codex-cli used over stdio. Its settings and all input are synthetic.
// Behavior is switched by the mode file named in FAKE_CODEX_MODE_FILE (baked into the test's wrapper):
//   ok (default)  exec streams a reasoning item and an agent message, then turn.completed
//   hang          exec streams a partial message, then hangs until killed
//   signedout     `login status` fails; exec exits 1 with a not-logged-in line on stderr
//   quota-empty   the app server answers the rate-limit read with no windows
//   quota-fail    the app server answers the rate-limit read with an error
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { createInterface } = require("node:readline");

const args = process.argv.slice(2);
const mode = () => {
  try {
    return readFileSync(process.env.FAKE_CODEX_MODE_FILE || "", "utf8").trim();
  } catch {
    return "";
  }
};
const log = (entry) => {
  if (process.env.FAKE_CODEX_LOG) appendFileSync(process.env.FAKE_CODEX_LOG, `${JSON.stringify(entry)}\n`);
};
const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

// --- app-server (quota): JSON-RPC over stdio, one request per line ---
if (args[0] === "app-server") {
  const input = createInterface({ input: process.stdin });
  input.on("line", (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    log({ appServer: { method: message.method } });
    if (message.method === "initialize") {
      send({ jsonrpc: "2.0", id: message.id, result: { userAgent: "fake-codex" } });
    } else if (message.method === "account/rateLimits/read") {
      if (mode() === "quota-fail") {
        send({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "not logged in" } });
      } else if (mode() === "quota-empty") {
        send({ jsonrpc: "2.0", id: message.id, result: {} });
      } else {
        // Assumed sample of the app-server v2 shape (see acp-box/quota.mjs codexReport).
        const resetsAt = Math.floor(Date.now() / 1000) + 3600;
        send({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            rateLimits: {
              planType: "plus",
              primary: { usedPercent: 30, windowDurationMins: 300, resetsAt },
              secondary: { usedPercent: 70, windowDurationMins: 10080, resetsAt: resetsAt + 86400 }
            }
          }
        });
      }
    } else if (message.id !== undefined) {
      send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `no method ${message.method}` } });
    }
  });
  input.on("close", () => process.exit(0));
} else if (args[0] === "--version") {
  console.log("codex-cli 0.171.0-fake");
} else if (args[0] === "login" && args[1] === "status") {
  if (mode() === "signedout") {
    console.error("Not logged in. Run codex login.");
    process.exit(1);
  }
  console.log("Logged in using ChatGPT");
} else if (args[0] === "exec") {
  const chunks = [];
  process.stdin.on("data", (chunk) => chunks.push(chunk));
  process.stdin.on("end", async () => {
    const prompt = Buffer.concat(chunks).toString("utf8");
    const resumeAt = args.indexOf("resume");
    const threadId = resumeAt >= 0 ? args[resumeAt + 1] : "fake-thread-1";
    const codexHome = process.env.CODEX_HOME || "";
    let config = "";
    try {
      config = readFileSync(join(codexHome, "config.toml"), "utf8");
    } catch {}
    log({
      exec: {
        pid: process.pid,
        args,
        prompt,
        cwd: process.cwd(),
        codexHome,
        config,
        authLinked: codexHome ? existsSync(join(codexHome, "auth.json")) : false,
        hasMcpToken: Boolean(process.env.AELIOS_RESIDENT_MCP_TOKEN)
      }
    });
    if (mode() === "signedout" || prompt.includes("login required")) {
      console.error("Not logged in (401 Unauthorized)");
      process.exit(1);
    }
    send({ type: "thread.started", thread_id: threadId });
    send({ type: "turn.started" });
    send({
      type: "item.completed",
      item: { id: "reason-1", type: "reasoning", text: "thinking out loud" }
    });
    if (prompt.includes("use memory")) {
      // Call the resident's MCP server from the config this run was given; the box parks it until the
      // resident's results come back, which is exactly the pause under test.
      const url = config.match(/url\s*=\s*"([^"]+)"/)?.[1];
      const token = process.env.AELIOS_RESIDENT_MCP_TOKEN || "";
      const mcp = async (id, method, params) => {
        const response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify({ jsonrpc: "2.0", id, method, params })
        });
        return (await response.json()).result;
      };
      await mcp(1, "initialize", { protocolVersion: "2025-06-18" });
      const listed = await mcp(2, "tools/list", {});
      log({ tools: (listed?.tools ?? []).map((tool) => tool.name) });
      const called = await mcp(3, "tools/call", { name: "memory_recall", arguments: { query: "hello" } });
      log({ toolResult: called?.content?.[0]?.text ?? "" });
      send({
        type: "item.completed",
        item: { id: "msg-1", type: "agent_message", text: `Memory: ${called?.content?.[0]?.text ?? ""}` }
      });
    } else if (prompt.trimEnd().endsWith("hang forever")) {
      send({
        type: "item.completed",
        item: { id: "msg-1", type: "agent_message", text: "partial reply" }
      });
      setInterval(() => {}, 60000); // until the box kills the group
      return;
    } else {
      send({
        type: "item.updated",
        item: { id: "msg-1", type: "agent_message", text: "Hello " }
      });
      send({
        type: "item.completed",
        item: { id: "msg-1", type: "agent_message", text: "Hello from codex" }
      });
    }
    send({
      type: "turn.completed",
      usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5, reasoning_output_tokens: 2 }
    });
    process.exit(0);
  });
} else {
  console.error(`fake codex: unexpected args ${args.join(" ")}`);
  process.exit(2);
}
