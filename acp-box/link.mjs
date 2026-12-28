// The box's side of the socket (protocol: src/box-protocol.ts, `aelios-box/1`). The box dials out to the resident and
// keeps the connection, with a ping every 25 seconds the resident's runtime answers without waking its object. On
// every connection it says hello (name, the plugs it can serve now, and the ones it cannot with a one-line reason).
// The resident sends turns down; the box streams each reply back a line at a time. No port is opened for this.
// When the resident asks (`{ t: "quota" }`, its usage page) the box answers with what each plug it serves has left
// (quota.mjs); it never sends one unasked, so a resident that does not know the frame never gets one, and it says on
// the upgrade (FEATURES_HEADER) that it can, so the resident knows to wait for its answer (a proxy may drop the
// header: the resident asks every box all the same).
//
// It reconnects with backoff after any loss: a close event, an error before the socket opened, or a close the box asked
// for that is not answered within a few seconds. Node 22's WebSocket fires no close event for the last two (a dial with
// no network, refused or answered 502; a peer that is gone), so waiting for one would leave the box offline for good.
// A close with code 4401 means the token was revoked: it stops for good.
// Frames the protocol does not name are dropped, and `secrets` (the helpers' keys) are blanked out of anything sent,
// as a last guard: nothing of them is meant to be there (but for a picture's own bytes, which are left whole).
import { offReport, quotaOff, SAY } from "./quota.mjs";
import { boxVersion, validVersion } from "./version.mjs";

const PROTOCOL = "aelios-box/1";
const PING_MS = 25_000;
const SILENT_MS = 75_000;
const RECHECK_MS = 5 * 60_000;
export const CLOSE_GRACE_MS = 5_000;
/** What a close event says when the connection ended without a close frame. */
const ABNORMAL_CLOSE = { code: 1006, reason: "", wasClean: false };
const TURN_FIELDS = ["t", "id", "plug", "body"];
const CANCEL_FIELDS = ["t", "id"];
const QUOTA_FIELDS = ["t"];
// The order plugs are read in: the one that costs nothing first.
const QUOTA_ORDER = ["claude", "kiro", "agy", "codex"];
/** Tells the resident, on the upgrade, that this box answers quota asks. An older resident ignores the header. */
export const FEATURES_HEADER = "x-aelios-box-features";
/** Tells the resident, on the upgrade, which version this box is running. */
export const VERSION_HEADER = "x-aelios-box-version";
const DROP_LOG_COOLDOWN_MS = 10_000;
const MCP_SECRET = /\/mcp\/[0-9a-f-]{36}\/[0-9a-f]{64}/gi;
export const REVOKED = 4401;

/** Whether an object has exactly these fields and no others. */
const only = (frame, fields) => Object.keys(frame).every((key) => fields.includes(key)) && fields.every((key) => key in frame);

export function runLink({ url, token, name, engines, version, secrets = () => [], WebSocketImpl = WebSocket, log = () => {}, backoff = { min: 1000, max: 60_000 } }) {
  const boxVer = version === undefined ? boxVersion() : validVersion(version);
  const dropLogs = new Map();
  const logDrop = (reason) => {
    const now = Date.now();
    const entry = dropLogs.get(reason);
    if (entry === undefined || now - entry.at >= DROP_LOG_COOLDOWN_MS) {
      const extra = entry?.suppressed ? ` (+${entry.suppressed} suppressed)` : "";
      dropLogs.set(reason, { at: now, suppressed: 0 });
      log(`dropped frame; ${reason}${extra}`);
      return;
    }
    entry.suppressed += 1;
  };
  let stopped = false;
  let socket = null;
  let closeSocket = null;
  let wait = backoff.min;
  let ended;
  const finished = new Promise((resolve) => (ended = resolve));
  const running = new Map();
  // What the last hello said: a plug that is down is never run, whatever a turn asks.
  let offered = { up: [], down: {} };
  let measuring = false;
  let connectedOnce = false;
  let rechecking = false;
  // The connection whose hello no longer says what this box can serve, kept only until its running turns end.
  let outdated = null;

  const blank = (text) => secrets().reduce((out, secret) => (secret ? out.split(secret).join("[key]") : out), text);
  const tokenSecret = typeof token === "string" && token.length >= 4 ? token : "";
  const redact = (text) => blank(tokenSecret ? text.replaceAll(tokenSecret, "[key]") : text).replace(MCP_SECRET, "/mcp/[key]");
  const logText = (value) => value ? redact(String(value)).slice(0, 240) : null;
  // A picture's base64 is left as it is: blanking a short key out of it would only break the picture.
  const scrubFrame = (frame) => {
    const image = frame.line?.image;
    if (typeof image?.data !== "string") return blank(JSON.stringify(frame));
    const rest = blank(JSON.stringify({ ...frame, line: { ...frame.line, image: { ...image, data: "" } } }));
    return rest.replace('"data":""', () => `"data":${JSON.stringify(image.data)}`);
  };
  const sendOn = (ws, frame) => {
    if (socket !== ws || ws.readyState !== 1) return;
    const data = scrubFrame(frame);
    try {
      ws.send(data);
    } catch {
      // A broken socket must not interrupt a turn's cleanup.
    }
  };

  /** Whether a turn that came on this connection still runs (one stopped with an older connection does not count). */
  const busy = (ws) => [...running.values()].some((turn) => turn.ws === ws);

  /** What can be served now, and what cannot with why. `when`: "start", "connect" or "timer" (engines.mjs). */
  async function plugs(when) {
    const up = [];
    const down = {};
    // Side by side: one slow helper does not make the others wait their turn.
    const said = await Promise.all(Object.entries(engines).map(async ([plug, engine]) => {
      try {
        return [plug, await engine.check(when)];
      } catch (error) {
        return [plug, String(error?.message ?? error)];
      }
    }));
    for (const [plug, why] of said) {
      if (why) down[plug] = String(why).slice(0, 140);
      else up.push(plug);
    }
    return { up, down };
  }

  async function turn(frame, ws) {
    const { id, plug, body } = frame;
    const engine = engines[plug];
    const stop = new AbortController();
    const tag = redact(id).slice(0, 8);
    const plugName = logText(plug)?.slice(0, 20) ?? "";
    const messages = Array.isArray(body?.messages) ? body.messages.length : 0;
    const results = Array.isArray(body?.results) ? body.results.length : 0;
    const started = Date.now();
    let outcome;
    const write = (line) => {
      const block = line.e?.type === "content_block_start" && line.e.content_block;
      const name = line.tool?.name ?? (block?.type === "tool_use" ? block.name : null);
      if (typeof name === "string" && name) {
        log(`turn ${tag} tool ${JSON.stringify({ plug: plugName, tool: logText(name).slice(0, 80) })}`);
      }
      if (typeof line.error === "string") {
        const error = redact(line.error).slice(0, 400);
        outcome = { status: "error", error: logText(error) };
        line = { ...line, error };
      } else if (line.done && !outcome) {
        outcome = { status: "done", ...(typeof line.done.toolsOff === "string" ? { toolsOff: line.done.toolsOff } : {}) };
      }
      sendOn(ws, { t: "line", id, line });
    };
    running.set(id, { stop, ws });
    log(`turn ${tag} start ${JSON.stringify({ plug: plugName, messages, results })}`);
    try {
      if (!engine || !offered.up.includes(plug) || !body || typeof body !== "object") {
        const why = offered.down[plug] ? `: ${offered.down[plug]}` : "";
        write({ error: `this box cannot serve ${plugName} now${why}` });
      } else {
        await engine.turn(body, write, stop.signal);
      }
    } catch (error) {
      write({ error: String(error?.message ?? error) });
    } finally {
      running.delete(id);
      sendOn(ws, { t: "end", id });
      const end = outcome ?? { status: "error", error: stop.signal.aborted ? "aborted" : "the helper ended without a result" };
      // How it ended tells the plug's checks whether to ask the provider again; a turn that went well also lets a
      // quota reading that failed be tried again.
      engine?.turned?.(end);
      if (end.status === "done") engine?.quota?.recovered?.();
      log(`turn ${tag} end ${JSON.stringify({ plug: plugName, ...end, ms: Date.now() - started })}`);
      if (outdated && outdated === socket && !busy(ws)) closeSocket(1000, "plugs changed");
    }
  }

  /**
   * What each plug that is up has left, one plug at a time (a helper may be started for it), each sent on the socket
   * that asked as soon as it is read, then an empty answer for "done". Only fixed sentences leave on failure.
   */
  async function quota(ws) {
    if (measuring) {
      log("quota skip; already measuring");
      return;
    }
    measuring = true;
    const order = QUOTA_ORDER.filter((name) => offered.up.includes(name)).concat(offered.up.filter((name) => !QUOTA_ORDER.includes(name)));
    log(`quota start; ${JSON.stringify({ plugs: order, busy: running.size > 0 })}`);
    try {
      const said = {};
      for (const plug of order) {
        const read = engines[plug]?.quota;
        if (!read) continue;
        let report;
        try {
          // Turned off on this machine: nothing is run for the helper, the page shows it as off.
          report = quotaOff(plug) ? offReport() : await read({ busy: running.size > 0 });
        } catch (error) {
          log(`quota ${plug}: ${logText(error?.message ?? error)}`);
          report = { at: Date.now(), meters: [], error: SAY.failed };
        }
        said[plug] = report.off ? "off" : report.error ? "error" : report.meters.length;
        sendOn(ws, { t: "quota", plugs: { [plug]: report } });
      }
      sendOn(ws, { t: "quota", plugs: {} });
      log(`quota ${JSON.stringify(said)}`);
    } finally {
      measuring = false;
    }
  }

  async function connect() {
    if (stopped) return;
    const now = await plugs(connectedOnce ? "connect" : "start");
    connectedOnce = true;
    if (stopped) return;
    offered = now;
    const headers = { authorization: `Bearer ${token}`, [FEATURES_HEADER]: "quota" };
    if (boxVer) headers[VERSION_HEADER] = boxVer;
    const ws = new WebSocketImpl(url, { headers });
    socket = ws;
    let heard = Date.now();
    let openedAt = null;
    let lastPing = null;
    let lastPong = null;
    let localClose = null;
    let gone = false;
    let grace = null;
    const close = (code, reason) => {
      if (ws.readyState < 2 && !localClose) {
        localClose = reason;
        log(`closing WebSocket; ${reason}`);
      }
      ws.close(code, reason);
      grace ??= setTimeout(() => lost(ABNORMAL_CLOSE), CLOSE_GRACE_MS);
    };
    closeSocket = close;
    let timers = [];
    ws.onopen = () => {
      openedAt = Date.now();
      wait = backoff.min;
      sendOn(ws, { t: "hello", proto: PROTOCOL, name, plugs: now.up, down: now.down });
      log(`connected; plugs: ${now.up.join(", ") || "none"}${Object.keys(now.down).length ? `; unavailable: ${Object.entries(now.down).map(([p, w]) => `${p} (${w})`).join("; ")}` : ""}${boxVer ? `; version: ${boxVer}` : ""}`);
      timers = [
        setInterval(() => {
          if (Date.now() - heard > SILENT_MS) return close(4000, "silent");
          lastPing = Date.now();
          ws.send("ping");
        }, PING_MS),
        // A plug that came up (IPv4 egress, a key) or went down is announced by a fresh hello on a fresh connection.
        // This starts no helper and asks no account on its own (engines.mjs), and never overlaps the last one.
        setInterval(async () => {
          if (rechecking) return;
          rechecking = true;
          try {
            const changed = JSON.stringify(await plugs("timer")) !== JSON.stringify(now);
            // A new hello takes a new connection, and a lost connection ends its turns: a running one is let finish.
            if (!changed) outdated = null;
            else if (busy(ws)) outdated = ws;
            else close(1000, "plugs changed");
          } finally {
            rechecking = false;
          }
        }, RECHECK_MS)
      ];
    };
    ws.onmessage = (event) => {
      // A socket given up on may still deliver: a turn that came on it could answer only on the next connection.
      if (gone) return logDrop("stale socket");
      heard = Date.now();
      if (event.data === "pong") {
        lastPong = heard;
        return;
      }
      if (typeof event.data !== "string") return logDrop("non-string message");
      let frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        return logDrop("invalid json");
      }
      if (!frame || typeof frame !== "object" || Array.isArray(frame)) return logDrop("invalid frame");
      if (frame.t === "turn") {
        if (!only(frame, TURN_FIELDS) || typeof frame.id !== "string") return logDrop("invalid turn frame");
        if (running.has(frame.id)) return logDrop("duplicate turn");
        void turn(frame, ws);
      } else if (frame.t === "cancel") {
        if (!only(frame, CANCEL_FIELDS) || typeof frame.id !== "string") return logDrop("invalid cancel frame");
        running.get(frame.id)?.stop.abort();
      } else if (frame.t === "quota") {
        if (!only(frame, QUOTA_FIELDS)) return logDrop("invalid quota frame");
        void quota(ws);
      } else {
        logDrop("unknown frame");
      }
    };
    /** The socket is gone, however that was reported: the first report counts, the rest change nothing. */
    function lost(event) {
      if (gone) return;
      gone = true;
      clearTimeout(grace);
      timers.forEach(clearInterval);
      if (socket === ws) {
        socket = null;
        closeSocket = null;
      }
      const at = Date.now();
      const age = (stamp) => stamp === null ? null : at - stamp;
      log(`disconnected; ${JSON.stringify({
        code: event.code, reason: logText(event.reason), wasClean: event.wasClean, localClose,
        openMs: age(openedAt), lastPingAgoMs: age(lastPing), lastPongAgoMs: age(lastPong), activeTurns: running.size
      })}`);
      // What was running on the lost connection has nowhere to answer: it stops.
      for (const { stop } of running.values()) stop.abort();
      if (stopped) return;
      if (event.code === REVOKED) {
        stopped = true;
        log("this box was revoked on the settings page: pair it again with a new code");
        return ended({ revoked: true });
      }
      log(`trying again in ${Math.round(wait / 1000)}s`);
      setTimeout(connect, wait * (1 + Math.random() / 4));
      wait = Math.min(wait * 2, backoff.max);
    }
    ws.onclose = lost;
    ws.onerror = (event) => {
      const error = event.error;
      log(`WebSocket error; ${JSON.stringify({
        message: logText(event.message || error?.message), code: logText(error?.code),
        cause: logText(error?.cause?.message), causeCode: logText(error?.cause?.code)
      })}`);
      // Before the socket opened, Node 22 fires no close after this. Where a close does follow, it comes in the same
      // task, ahead of this microtask, and is the one counted.
      if (openedAt === null) queueMicrotask(() => lost(ABNORMAL_CLOSE));
    };
  }

  void connect();
  return {
    finished,
    stop() {
      stopped = true;
      for (const { stop } of running.values()) stop.abort();
      closeSocket?.(1000, "stopping");
      ended({ revoked: false });
    }
  };
}
