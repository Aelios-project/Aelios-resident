// What the resident does in Aelios on the owner's behalf, through the endpoints Aelios' own /admin page uses. They
// answer to Aelios' main key only (CHATBOX_API_KEY). With any other key, or without Aelios, nothing of this shows.
//   GET, POST          /api/admin/update              how its update stands; install the newest release
//   GET, POST, DELETE  /api/admin/update/cloudflare   the Cloudflare token it updates itself with

import { aelios, type AeliosConfig } from "./aelios";

const UPDATE = "/api/admin/update";
const TOKEN = "/api/admin/update/cloudflare";
const ASK_MS = 5_000;
const MAIN_FRESH_MS = 10 * 60_000;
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
  /** What went wrong, said the way it follows "Aelios" on the settings page. */
  error: string | null;
  /** Aelios' own page, when the next step (connecting GitHub) can only be taken there. */
  admin: string | null;
};

type Answer = { mode?: unknown; state?: unknown; current?: unknown; currentVersion?: unknown; latestVersion?: unknown; reason?: unknown };

const REASONS: Record<string, string> = {
  cloudflare_permission: "Token 缺少权限",
  worker_not_found: "Token 无法访问 Aelios 所在的账号",
  bindings_missing: "新版本需要手动部署一次",
  migration_failed: "数据库升级失败，请重试",
  downgrade: "数据库版本高于新版本，无法安装"
};

function because(what: string, reason: unknown): string {
  const code = typeof reason === "string" && /^[a-z_]{1,40}$/.test(reason) ? reason : "unknown";
  return REASONS[code] ? `${what}：${REASONS[code]}` : `${what}（${code}）`;
}

const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/** One request to /admin's endpoints. Throws when Aelios cannot be reached or does not answer with JSON. */
async function ask<T>(config: AeliosConfig, path: string, init: RequestInit = {}, timeout = ASK_MS): Promise<{ status: number; body: T }> {
  const response = await aelios(config, path, { ...init, signal: AbortSignal.timeout(timeout) });
  return { status: response.status, body: (await response.json()) as T };
}

const tokenKept = async (config: AeliosConfig) => (await ask<{ hasToken?: unknown }>(config, TOKEN)).body?.hasToken === true;

const mains = new Map<string, { main: boolean; until: number }>();

/** Whether the key is Aelios' main one; null when Aelios cannot say right now, which is not remembered. */
export async function isMain(config: AeliosConfig): Promise<boolean | null> {
  const id = `${config.url}\n${config.key}`;
  const known = mains.get(id);
  if (known && known.until > Date.now()) return known.main;
  let status: number;
  try {
    status = (await ask(config, TOKEN)).status;
  } catch {
    return null;
  }
  if (status !== 200 && status !== 401) return null;
  mains.set(id, { main: status === 200, until: Date.now() + MAIN_FRESH_MS });
  return status === 200;
}

/** How Aelios' update stands, for the settings page; null when it cannot be updated from here at all. */
export async function aeliosUpdate(config: AeliosConfig): Promise<AeliosUpdate | null> {
  const view: AeliosUpdate = { current: null, latest: null, state: "unreachable", error: null, admin: null };
  let answer: Answer;
  let state: unknown;
  try {
    const { status, body } = await ask<Answer>(config, UPDATE);
    if (status !== 200) return view;
    answer = body;
    state = body.state;
    // Aelios keeps the last failure after its token is dropped; what it needs then is a token.
    if (state === "failed" && body.mode === "release" && !(await tokenKept(config))) state = "setup";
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
      return { ...view, state, error: because("更新失败", answer.reason) };
    case "connect":
      return { ...view, state, admin: `${config.url}/admin` };
    default:
      // It answers, but cannot tell whether there is a newer one.
      return { ...view, state: "current", error: because("检查更新失败", answer.reason) };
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
    if (body.mode !== "release" || body.state !== "deploying") return;
    goal = text(body.latestVersion) ?? goal;
  } catch {
    // Cut off, which does not say it failed: what Aelios says next does.
  }
  for (const until = Date.now() + live; Date.now() < until; ) {
    await new Promise((resolve) => setTimeout(resolve, every));
    const now = await aeliosUpdate(config);
    if (now?.state === "failed" || (goal && now?.current === goal)) return;
  }
}

/** Give Aelios the token if it updates from releases and has none; what it said against it, if it did. */
export async function aeliosToken(config: AeliosConfig, token: string): Promise<{ kept: boolean; error?: string }> {
  try {
    if ((await tokenKept(config)) || (await ask<Answer>(config, UPDATE)).body.mode !== "release") return { kept: false };
    const { status, body } = await ask<{ error?: unknown }>(config, TOKEN, { method: "POST", body: JSON.stringify({ token }) }, 60_000);
    return status === 200 ? { kept: true } : { kept: false, error: because("未保存 Token", body.error) };
  } catch {
    return { kept: false, error: "未保存 Token：无法连接" };
  }
}

/** Drop the token Aelios keeps. One it cannot be asked to drop stays there. */
export async function aeliosTokenForget(config: AeliosConfig): Promise<void> {
  await ask(config, TOKEN, { method: "DELETE" }).catch(() => {});
}
