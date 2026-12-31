// A headless Chrome driven over its own protocol, for the few things only a browser can show (a sandbox, a policy).
// CHROME names the browser; without one the usual places are looked in, then the newest headless shell T3 Code keeps,
// then the snap, and null is given when there is none.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const PLACES = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];

/** The newest of the headless shells under ~/.t3/tools, each in a folder named after its version. */
function newestShell() {
  const root = join(homedir(), ".t3/tools/chrome-headless-shell");
  if (!existsSync(root)) return undefined;
  const version = (path) => path.slice(root.length).match(/\d+(?:\.\d+){3}/g)?.at(-1) ?? "0";
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name === "chrome-headless-shell")
    .map((entry) => join(entry.parentPath, entry.name))
    .sort((a, b) => version(b).localeCompare(version(a), "en", { numeric: true }))[0];
}

export async function openChrome() {
  const path = process.env.CHROME || PLACES.find((place) => existsSync(place)) || newestShell() || ["/snap/bin/chromium"].find((place) => existsSync(place));
  if (!path) return null;
  const profile = mkdtempSync(join(tmpdir(), "resident-chrome-"));
  const child = spawn(path, ["--headless", "--no-sandbox", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const address = await new Promise((resolve, reject) => {
    let said = "";
    child.stderr.on("data", (data) => { const found = /ws:\/\/\S+/.exec(said += data); if (found) resolve(found[0]); });
    child.on("exit", () => reject(new Error(`Chrome did not start: ${said.slice(0, 300)}`)));
  });
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const waiting = new Map();
  // Where scripts run, in every frame, whether or not the browser gave it a process of its own.
  let contexts = [];
  let calls = 0;
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    waiting.set(++calls, { resolve, reject, sessionId });
    socket.send(JSON.stringify({ id: calls, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const attach = (session) => Promise.all([
    send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, session),
    send("Runtime.enable", {}, session)
  ]);
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      if (!waiting.has(message.id)) return; // Given up on: its frame had gone.
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      return message.error ? reject(new Error(message.error.message)) : resolve(message.result);
    }
    const { method, params, sessionId: session } = message;
    if (method === "Target.attachedToTarget" && params.targetInfo.type === "iframe") attach(params.sessionId).catch(() => {});
    if (method === "Runtime.executionContextCreated" && params.context.auxData?.isDefault) contexts.push({ session, id: params.context.id, frame: params.context.auxData.frameId });
    if (method === "Runtime.executionContextDestroyed") contexts = contexts.filter((one) => one.session !== session || one.id !== params.executionContextId);
    if (method === "Runtime.executionContextsCleared") contexts = contexts.filter((one) => one.session !== session);
    if (method === "Target.detachedFromTarget") {
      contexts = contexts.filter((one) => one.session !== params.sessionId);
      // A frame that went while it was asked something never answers.
      for (const [id, one] of waiting) if (one.sessionId === params.sessionId) { waiting.delete(id); one.reject(new Error("the frame is gone")); }
    }
  };
  const evaluate = async (session, expression, more = { returnByValue: true }) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, ...more }, session);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return more.returnByValue ? result.value : result;
  };
  return {
    async page(url, { width = 1200, height = 800, script = "" } = {}) {
      const { targetId } = await send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      await attach(sessionId);
      await send("Page.enable", {}, sessionId);
      if (script) await send("Page.addScriptToEvaluateOnNewDocument", { source: script }, sessionId);
      const size = (w, h) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false }, sessionId);
      await size(width, height);
      await send("Page.bringToFront", {}, sessionId);
      await send("Page.navigate", { url }, sessionId);
      return {
        size,
        close: () => send("Target.closeTarget", { targetId }),
        touch: (enabled) => send("Emulation.setTouchEmulationEnabled", { enabled, maxTouchPoints: enabled ? 5 : 1 }, sessionId),
        eval: (expression) => evaluate(sessionId, expression),
        async shot(path) {
          writeFileSync(path, Buffer.from((await send("Page.captureScreenshot", {}, sessionId)).data, "base64"));
        },
        /** In the frame an element of the page shows. */
        async frame(selector, expression) {
          const { objectId } = await evaluate(sessionId, `document.querySelector(${JSON.stringify(selector)})`, {});
          const { node } = await send("DOM.describeNode", { objectId }, sessionId);
          const at = contexts.findLast((one) => one.frame === node.frameId);
          if (!at) throw new Error(`nothing runs in ${selector}`);
          return evaluate(at.session, expression, { returnByValue: true, contextId: at.id });
        },
        /** A real press of the mouse: what the browser counts as a touch of the user's. */
        async click(x, y) {
          for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }, sessionId);
        },
        /** A finger on the screen and off again, with touch(true). */
        async tap(x, y) {
          await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }, sessionId);
          await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, sessionId);
        }
      };
    },
    close() {
      socket.close();
      child.removeAllListeners("exit");
      child.on("exit", () => rmSync(profile, { recursive: true, force: true, maxRetries: 3 }));
      child.kill();
    }
  };
}

/** Waits until a check gives something, or says what it was waiting for. */
export async function until(what, check, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const found = await check().catch(() => null);
    if (found) return found;
    if (Date.now() > end) throw new Error(`waited for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}
