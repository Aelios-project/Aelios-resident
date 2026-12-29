// Aelios' /api/admin/update and /api/admin/update/cloudflare as src/api/admin/updateRelease.ts answers them.
const TOKEN_PATH = "/api/admin/update/cloudflare";

/**
 * main: the key is the main one. current, latest: versions. token: it keeps one. fail: why an install fails.
 * takes: ms an install takes. cut: the answer to the install is lost, though it goes on. refuse: why a token is refused.
 * secret: its token is a Worker secret. lost: the first install never reaches it. at.down: it cannot be reached; at.old: it
 * has no such endpoints. at.says: another status than its own, with a page for a body. at.asked: every request it got.
 * github: the state of a deployment built from GitHub, which answers in another shape.
 */
export function fakeAeliosUpdate({ main = true, current = "v1.0.0", latest = "v1.1.0", token = true, fail = "", says = 0, takes = 0, cut = false, refuse = "", github = "", secret = false, lost = false } = {}) {
  const at = { main, current, latest, token, fail, github, refuse, last: "", running: false, posts: 0, tokens: [], asked: [], down: false, old: false, says };
  const base = () => ({ mode: "release", currentVersion: at.current });
  const status = () => {
    if (at.running) return { ...base(), state: "deploying" };
    if (at.current === at.latest) return { ...base(), state: "current", latestVersion: at.latest };
    if (at.last) return { ...base(), state: "failed", latestVersion: at.latest, reason: at.last };
    return { ...base(), state: at.token ? "available" : "setup", latestVersion: at.latest };
  };
  async function answer(method, path, body) {
    at.asked.push(`${method} ${path}`);
    if (at.down) throw new Error("down");
    if (at.says) return { status: at.says, body: "<h1>Not Aelios</h1>" };
    if (at.old) return { status: 404, body: { error: "Not found" } };
    if (!at.main) return { status: 401, body: { error: "Main key required" } };
    if (path === TOKEN_PATH) {
      if (method === "DELETE") at.token = false;
      if (method === "POST") {
        at.tokens.push(body.token);
        if (at.refuse) return { status: 400, body: { error: at.refuse } };
        at.token = true;
        at.last = "";
      }
      return { status: 200, body: { hasToken: at.token, tokenFromSecret: secret } };
    }
    if (at.github) {
      if (method === "POST") { at.posts += 1; at.github = "starting"; }
      return { status: 200, body: { state: at.github, current: "a".repeat(40) } };
    }
    if (method !== "POST") return { status: 200, body: status() };
    if (lost) { lost = false; throw new Error("lost"); }
    at.posts += 1;
    if (!at.token || at.running) return { status: 200, body: status() };
    at.running = true;
    const install = new Promise((resolve) => setTimeout(resolve, takes)).then(() => {
      at.running = false;
      at.last = at.fail;
      if (!at.fail) at.current = at.latest;
    });
    if (cut) throw new Error("cut off");
    await install;
    if (at.fail) return { status: 200, body: { ...base(), state: "failed", latestVersion: at.latest, reason: at.fail } };
    return { status: 200, body: { ...base(), state: "deploying", reason: "awaiting_live_release", latestVersion: at.latest } };
  }
  return { at, answer };
}
