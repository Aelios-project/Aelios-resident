// What the resident does in Aelios on the owner's behalf, through the endpoints Aelios' own /admin page uses. They
// answer to Aelios' main key only (CHATBOX_API_KEY). With any other key, or without Aelios, nothing of this shows.
//   GET, POST          /api/admin/update              how its update stands; install the newest release
//   GET, POST          /api/admin/update/cloudflare   the Cloudflare token it updates itself with

import { aelios, type AeliosConfig } from "./aelios";

const UPDATE = "/api/admin/update";
const TOKEN = "/api/admin/update/cloudflare";
const ASK_MS = 5_000;
// Aelios answers the update only once it is installed, and stops half way if the request is dropped, so it gets as
// long as Aelios' own lock on an update.
const INSTALL_MS = 5 * 60_000;
// How long the installed version may take to be the one that answers.
const LIVE_MS = 60_000;
const LIVE_EVERY_MS = 5_000;

export type AeliosUpdate = {
  current: string | null;
  latest: string | null;
  state: "current" | "available" | "setup" | "running" | "failed" | "connect" | "unreachable";
  /** What went wrong, as the settings page says it. */
  error: string | null;
  /** The token Aelios has is what its last update failed on. */
  badToken: boolean;
  /** Aelios' own page, when the next step (connecting GitHub) can only be taken there. */
  admin: string | null;
};

type Answer = { mode?: unknown; state?: unknown; current?: unknown; currentVersion?: unknown; latestVersion?: unknown; reason?: unknown };

const REASONS: Record<string, string> = {
  cloudflare_permission: "Token 权限不足，请重新获取",
  worker_not_found: "Token 不属于 Aelios 所在账号，请重新获取",
  bindings_missing: "新版本需要手动部署一次",
  migration_failed: "数据库升级失败，请重试",
  downgrade: "数据库版本高于新版本，无法安装"
};
const TOKEN_REASONS = ["cloudflare_permission", "worker_not_found"];

function because(what: string, reason: unknown): string {
  const code = typeof reason === "string" && /^[a-z_]{1,40}$/.test(reason) ? reason : "unknown";
  return REASONS[code] ? `${what}：${REASONS[code]}` : `${what}（${code}）`;
}

const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/** One request to /admin's endpoints; no body when it was not JSON. Throws when Aelios cannot be reached. */
async function ask<T>(config: AeliosConfig, path: string, init: RequestInit = {}, timeout = ASK_MS): Promise<{ status: number; body: T | null }> {
  const response = await aelios(config, path, { ...init, signal: AbortSignal.timeout(timeout) });
  return { status: response.status, body: (await response.json().catch(() => null)) as T | null };
}

type Kept = { hasToken?: unknown; tokenFromSecret?: unknown };
/** An answer that will not change by asking again: another key, or an Aelios without these endpoints. */
const refused = (status: number) => status >= 400 && status < 500 && status !== 408 && status !== 429;

/** Whether the key is Aelios' main one; null when Aelios cannot say right now. */
export async function isMain(config: AeliosConfig): Promise<boolean | null> {
  try {
    const { status, body } = await ask<Kept>(config, TOKEN);
    if (refused(status)) return false;
    return status === 200 && body ? true : null;
  } catch {
    return null;
  }
}

/** How Aelios' update stands, for the settings page; null when it cannot be updated from here at all. */
export async function aeliosUpdate(config: AeliosConfig): Promise<AeliosUpdate | null> {
  const view: AeliosUpdate = { current: null, latest: null, state: "unreachable", error: null, badToken: false, admin: null };
  let answer: Answer;
  let state: unknown;
  try {
    const { status, body } = await ask<Answer>(config, UPDATE);
    if (refused(status)) return null;
    if (status !== 200 || !body) return view;
    answer = body;
    state = body.state;
    // Aelios keeps the last failure after its token is dropped; what it needs then is a token.
    if (state === "failed" && body.mode === "release" && (await ask<Kept>(config, TOKEN)).body?.hasToken === false) state = "setup";
  } catch {
    return view;
  }
  if (state === "off") return null;
  // A deployment built from GitHub says the commit it runs, not a version.
  view.current = answer.mode === "release" ? text(answer.currentVersion) : text(answer.current)?.slice(0, 7) ?? null;
  view.latest = text(answer.latestVersion);
  switch (state) {
    case "current": case "available": case "setup":
      return { ...view, state };
    case "starting": case "deploying":
      return { ...view, state: "running" };
    case "failed":
      return { ...view, state, error: because("Aelios 更新失败", answer.reason), badToken: answer.mode === "release" && TOKEN_REASONS.includes(String(answer.reason)) };
    case "connect":
      return { ...view, state, admin: `${config.url}/admin` };
    default:
      // It answers, but cannot tell whether there is a newer one.
      return { ...view, state: "current", error: because("Aelios 检查更新失败", answer.reason) };
  }
}

/**
 * Update Aelios if it can be, and wait until the new version is the one answering. Returns however it went: Aelios
 * keeps why an update failed itself. One built from GitHub takes many minutes and is only started.
 */
export async function aeliosInstall(config: AeliosConfig, every = LIVE_EVERY_MS, live = LIVE_MS): Promise<void> {
  const before = await aeliosUpdate(config);
  if (!before || (before.state !== "available" && before.state !== "failed")) return;
  let goal = before.latest;
  try {
    const { body } = await ask<Answer>(config, UPDATE, { method: "POST" }, INSTALL_MS);
    if (body && (body.mode !== "release" || body.state !== "deploying")) return;
    goal = text(body?.latestVersion) ?? goal;
  } catch {
    // Cut off, which does not say it failed: what Aelios says next does.
  }
  // A failure from before still stands when the request never got there: only one that came after counts.
  let stale = before.state === "failed";
  for (const until = Date.now() + live; Date.now() < until; ) {
    await new Promise((resolve) => setTimeout(resolve, every));
    const now = await aeliosUpdate(config);
    if (now?.state === "running") stale = false;
    if ((now?.state === "failed" && !stale) || (goal && now?.current === goal)) return;
  }
}

/** Whether a token may be sent there: over https, or on this very machine. */
function safe(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  } catch {
    return false;
  }
}

/**
 * Give Aelios the token if it updates from releases and has none, or failed on the one it has. One it works with is
 * its own and stays. What went wrong, if it did.
 */
export async function aeliosToken(config: AeliosConfig, token: string): Promise<string | undefined> {
  try {
    const [{ body: kept }, { body: now }] = await Promise.all([ask<Kept>(config, TOKEN), ask<Answer>(config, UPDATE)]);
    if (!kept || !now) return "无法连接 Aelios，Token 未同步";
    if (now.mode !== "release") return;
    if (kept.hasToken && !(now.state === "failed" && TOKEN_REASONS.includes(String(now.reason)))) return;
    // Aelios goes on using the one in its secret whatever it is given.
    if (kept.tokenFromSecret) return "Aelios 的 Token 保存在 Cloudflare Secret 中，请在 Cloudflare 更换";
    if (!safe(config.url)) return "Aelios 地址不是 https，Token 未同步";
    const { status, body } = await ask<{ error?: unknown }>(config, TOKEN, { method: "POST", body: JSON.stringify({ token }) }, 60_000);
    if (status === 200) return;
    return TOKEN_REASONS.includes(String(body?.error)) ? `此 ${REASONS[String(body?.error)]}` : because("Aelios 无法使用此 Token", body?.error);
  } catch {
    return "无法连接 Aelios，Token 未同步";
  }
}
