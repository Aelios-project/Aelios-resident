#!/usr/bin/env node
// A stand-in for codex-cli used over stdio. Its settings and all input are synthetic.
// Behavior is switched by the mode file named in FAKE_CODEX_MODE_FILE (baked into the test's wrapper):
//   ok (default)  exec streams a reasoning item and an agent message, then turn.completed
//   hang          exec streams a partial message, then hangs until killed
//   signedout     `login status` fails; exec exits 1 with a not-logged-in line on stderr
//   quota-empty   the app server answers the rate-limit read with no windows
//   quota-fail    the app server answers the rate-limit read with an error
//   resume-fail   a resumed exec exits 1 before any event; a fresh exec works
//   tool-die      the MCP tool call is fired, then the turn completes and the process exits while parked
//   linger        the normal reply is streamed, leaving a sleeper child in the process group
//   turnfailed    a turn.failed event, then exit 1
//   turnfail-events a non-fatal error event ("Reconnecting… 1/5"), then the normal reply
//   garbled       a non-JSON line and a thread.started line split across two writes
//   login-hang    `login status` hangs until killed
//   login-killed  `login status` is stopped by a signal (no exit code)
//   linger-stdout like linger, but the sleeper inherits stdout (so the exec's stdout stays open)
//   resume-turnfailed a resumed exec reports turn.failed, then hangs until killed; a fresh exec works
//   resume-turnfailed-exit0 a resumed exec reports turn.failed, then exits 0; a fresh exec works
//   error-exit    a non-fatal-looking error event, then exit 1 with a generic stderr line
//   refresh-rename exec refreshes the sign-in by writing auth.json.tmp and renaming it over auth.json
//   draw          exec saves a picture under $CODEX_HOME/generated_images/<thread id>/ the way codex 0.171.0's image
//                 tool does (its events do not name it), and touches a png under $CODEX_HOME/skills/ that is no drawing
const { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } = require("node:fs");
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
  if (mode() === "login-killed") {
    process.kill(process.pid, "SIGTERM");
    setInterval(() => {}, 60000);
    return;
  }
  if (mode() === "login-hang") {
    setInterval(() => {}, 60000);
    return;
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
    if (mode() === "resume-fail" && resumeAt >= 0) {
      console.error("thread not found");
      process.exit(1);
    }
    if (mode() === "resume-turnfailed" && resumeAt >= 0) {
      send({ type: "turn.started" });
      send({ type: "turn.failed", error: { message: "no rollout found for thread" } });
      setInterval(() => {}, 60000); // until the box kills the group
      return;
    }
    if (mode() === "resume-turnfailed-exit0" && resumeAt >= 0) {
      send({ type: "turn.started" });
      send({ type: "turn.failed", error: { message: "no rollout found for thread" } });
      process.exit(0);
    }
    if (mode() === "refresh-rename" && codexHome) {
      // A refresh the way an atomic writer does it: the link is replaced by a file of its own.
      writeFileSync(join(codexHome, "auth.json.tmp"), JSON.stringify({ synthetic: true, refreshed: process.pid }), { mode: 0o600 });
      renameSync(join(codexHome, "auth.json.tmp"), join(codexHome, "auth.json"));
    }
    if (mode() === "draw" && codexHome) {
      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`drawn by ${process.pid}`)]);
      const drawn = join(codexHome, "generated_images", threadId);
      mkdirSync(drawn, { recursive: true });
      writeFileSync(join(drawn, `exec-${process.pid}.png`), png);
      const skill = join(codexHome, "skills", "imagegen", "assets");
      mkdirSync(skill, { recursive: true });
      writeFileSync(join(skill, "icon.png"), Buffer.concat([png.subarray(0, 8), Buffer.from("a skill's own asset")]));
      log({ drew: join(drawn, `exec-${process.pid}.png`) });
    }
    if (mode() === "signedout" || prompt.includes("login required")) {
      console.error("Not logged in (401 Unauthorized)");
      process.exit(1);
    }
    if (mode() === "garbled") {
      process.stdout.write("this is not json at all\n");
      process.stdout.write('{"type":"thread.started","thread_id":"fake-thr');
      await new Promise((resolve) => setTimeout(resolve, 80));
      process.stdout.write('ead-1"}\n');
    } else {
      send({ type: "thread.started", thread_id: threadId });
    }
    send({ type: "turn.started" });
    send({
      type: "item.completed",
      item: { id: "reason-1", type: "reasoning", text: "thinking out loud" }
    });
    if (mode() === "turnfailed") {
      send({ type: "turn.failed", error: { message: "boom turn failed" } });
      process.exit(1);
    }
    if (mode() === "error-exit") {
      send({ type: "error", message: "stream disconnected: usage limit reached" });
      console.error("Error: exec failed");
      process.exit(1);
    }
    if (mode() === "turnfail-events") {
      send({ type: "error", message: "Reconnecting… 1/5 (stream disconnected)" });
    }
    if (prompt.includes("use memory") && mode() === "tool-die") {
      const url = config.match(/url\s*=\s*"([^"]+)"/)?.[1];
      const token = process.env.AELIOS_RESIDENT_MCP_TOKEN || "";
      // Fire the tool call and do not wait for it: the box parks it, ends the reply at the call, and this
      // process goes on to finish the turn anyway (a tool timeout upstream), then exits.
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "memory_recall", arguments: { query: "hello" } } })
      }).catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 700));
      send({
        type: "item.completed",
        item: { id: "msg-1", type: "agent_message", text: "gave up waiting" }
      });
    } else if (prompt.includes("use memory")) {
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
      if (mode() === "linger" || mode() === "linger-stdout") {
        const stdio = mode() === "linger" ? "ignore" : ["ignore", "inherit", "ignore"];
        const sleeper = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio });
        log({ lingerPid: sleeper.pid });
      }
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
