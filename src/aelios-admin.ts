// What the resident does in Aelios on the owner's behalf, through the endpoints Aelios' own /admin page uses. They
// answer to Aelios' main key only (CHATBOX_API_KEY). With any other key, or without Aelios, nothing of this shows.
//   GET, POST          /api/admin/update              how its update stands; install the newest release
//   GET, POST          /api/admin/update/cloudflare   the Cloudflare token it updates itself with
//   GET, PATCH         /api/gateway/config            its assistants (identities) and model list
//   GET                /api/gateway/models            every model its upstream has

import { aelios, type AeliosConfig } from "./aelios";
import { findAssistant, MAIN_KEY, remembers, slugOf, spaceOf, type Assistant, type Found, type Taken } from "./aelios-match";

const UPDATE = "/api/admin/update";
const TOKEN = "/api/admin/update/cloudflare";
const CONFIG = "/api/gateway/config";
const CATALOG = "/api/gateway/models";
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
/**
 * Aelios says so itself when the key is not its main one. No other answer settles it: a 403 can be a page of
 * Cloudflare's own, and a 404 comes while a deployment is on its way (every Aelios since 1.0.0 has these endpoints).
 */
const NOT_MAIN = 401;

/** Whether the key is Aelios' main one; null when Aelios cannot say right now. */
export async function isMain(config: AeliosConfig): Promise<boolean | null> {
  try {
    const { status, body } = await ask<Kept>(config, TOKEN);
    if (status === NOT_MAIN) return false;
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
  let secret = false;
  try {
    const { status, body } = await ask<Answer>(config, UPDATE);
    if (status === NOT_MAIN) return null;
    if (status !== 200 || !body) return view;
    answer = body;
    state = body.state;
    // Aelios keeps the last failure after its token is dropped; what it needs then is a token.
    if (state === "failed" && body.mode === "release") {
      const kept = (await ask<Kept>(config, TOKEN)).body;
      if (kept?.hasToken === false) state = "setup";
      secret = Boolean(kept?.tokenFromSecret);
    }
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
    case "failed": {
      const badToken = answer.mode === "release" && TOKEN_REASONS.includes(String(answer.reason));
      // Its secret goes before any token pasted here: it is changed in Cloudflare, and then the update tried again.
      if (badToken && secret) return { ...view, state, error: "Aelios 更新失败：Token 无法使用，请在 Cloudflare 更换 Secret" };
      return { ...view, state, error: because("Aelios 更新失败", answer.reason), badToken };
    }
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

// ---- its models ----

const KEPT_MS = 10 * 60_000;
const CATALOG_MS = 15_000;
const WRITE_MS = 20_000;
/** Aelios' own limits (src/gateway/config.ts there). */
const MODELS_MAX = 64;
const LIST_MAX = 300;
const FOUND_MAX = 60;
export const NOT_KEPT = "模型可用，但未能启用长期记忆，请重试";
/** It cannot be given memory from here: with another key, or while it is not known whether the key is the main one. */
export const NOT_MANAGED = "此模型可以使用，但不在 Aelios 身份的主模型列表中，长期记忆不可用。请先在 Aelios 中添加到主模型。";
/** Asking again would end the same; the message says what to change. */
class Refused extends Error {}
class NotMain extends Refused {}

const keyOf = (config: AeliosConfig) => `${config.url}\n${config.key}`;
const mains = new Map<string, { main: boolean; at: number }>();

/** isMain, remembered for a while once Aelios has said. */
export async function holdsMain(config: AeliosConfig): Promise<boolean | null> {
  const known = mains.get(keyOf(config));
  if (known && Date.now() - known.at < KEPT_MS) return known.main;
  const main = await isMain(config);
  if (main !== null) mains.set(keyOf(config), { main, at: Date.now() });
  return main;
}

/** Aelios' configuration as it gives it: what is not known here is sent back as it came. */
export type GatewayConfig = Record<string, unknown> & { identities: Assistant[]; modelList?: unknown };

async function gatewayConfig(config: AeliosConfig): Promise<GatewayConfig> {
  const { status, body } = await ask<GatewayConfig>(config, CONFIG);
  if (status === NOT_MAIN) {
    // The key was changed in Aelios since it was found to be the main one.
    mains.delete(keyOf(config));
    throw new NotMain(NOT_MANAGED);
  }
  if (status !== 200 || !Array.isArray(body?.identities)) throw new Error(`Aelios answered ${status}`);
  return body;
}

/**
 * Change Aelios' configuration. A part that is sent replaces that whole part there, so it is read right before, and
 * read again after: `change` gives what to send, or null when the configuration is as it should be. Throws when it did
 * not come to that. Only through resident/aelios-config-service.ts, which does one change at a time.
 */
export async function changeConfig(config: AeliosConfig, change: (now: GatewayConfig) => Partial<GatewayConfig> | null): Promise<void> {
  const patch = change(await gatewayConfig(config));
  if (!patch) return;
  // Cut off does not say it failed: what is there now does.
  const answer = await ask<{ error?: unknown }>(config, CONFIG, { method: "PATCH", body: JSON.stringify(patch) }, WRITE_MS).catch(() => null);
  if (answer?.status === 400) throw new Refused(`Aelios 未接受此设置，请在 Aelios 后台检查助手和模型清单${text(answer.body?.error) ? `（${String(answer.body?.error).slice(0, 160)}）` : ""}`);
  if (change(await gatewayConfig(config))) throw new Error("Aelios did not keep the change");
}

/** The owner's model list with a model on it. An empty list shows the whole catalog, so it is never begun here. */
const listing = (list: unknown, model: string): Partial<GatewayConfig> =>
  Array.isArray(list) && list.length && list.length < LIST_MAX && !list.includes(model) ? { modelList: [...list, model] } : {};
const orNull = (patch: Partial<GatewayConfig>) => (Object.keys(patch).length ? patch : null);

/**
 * Give a model memory: its name among the models of the assistant this resident talks as, and on the owner's model
 * list if there is one. What went wrong, if it did.
 */
export async function keepModel(config: AeliosConfig, model: string): Promise<string | undefined> {
  try {
    await changeConfig(config, ({ identities, modelList }) => {
      // As Aelios finds it: by its name, or else the key's first one.
      const open = identities.filter((one) => Array.isArray(one.keys) && one.keys.includes(MAIN_KEY));
      const mine = config.identity ? open.find((one) => one.slug === config.identity) : open[0];
      if (!mine) throw new Refused(config.identity ? `Aelios 中没有此 API Key 可用的身份「${config.identity}」，请检查「长期记忆」中的身份设置` : "Aelios 中没有此 API Key 可用的身份，请先在 Aelios 后台添加");
      const models: unknown[] = Array.isArray(mine.models) ? mine.models : [];
      const patch = listing(modelList, model);
      if (!models.includes(model)) {
        if (models.length >= MODELS_MAX) throw new Refused(`此助手的模型已达 ${MODELS_MAX} 个，请先在 Aelios 后台删减`);
        patch.identities = identities.map((one) => (one === mine ? { ...one, models: [...models, model] } : one));
      }
      return orNull(patch);
    });
  } catch (error) {
    console.error("aelios: model not kept", { error: String(error) });
    return error instanceof Refused ? error.message : NOT_KEPT;
  }
}

/** The resident an assistant is looked for. `keep`: the one it talks as, when that is to stay, `back`: the space, when it is to come back to it (aelios-match.ts). `model`: see `box`, for a resident on a box, which needs none here. */
export type Asking = { id: string; keep?: string; back?: string; name: string; model: string; box: boolean };
export type Link =
  | { state: "ready"; slug: string; namespace: string }
  | { state: "choose"; choices: { slug: string; name: string }[] }
  /** The one it talks as is there: nothing changes. */
  | { state: "kept" }
  /** Not with this key. */
  | { state: "manual" }
  /** Aelios could not be asked, or did not keep it: to be tried again. */
  | { state: "pending"; reason: string };

/** Aelios does not know the key at all, unlike one that is not the main one. */
async function unknownKey(config: AeliosConfig): Promise<boolean> {
  return ask(config, "/v1/models").then(({ status }) => status === 401, () => false);
}

/** The assistant a resident talks as (aelios-match.ts): found, with memory for the model it uses, or made. */
export async function linkAssistant(config: AeliosConfig, me: Asking, others: Taken[], pick?: string | null): Promise<Link> {
  let found: Found | undefined;
  let link: Link = { state: "pending", reason: "" };
  try {
    await changeConfig(config, ({ identities, modelList }) => {
      // Decided once: the second look is only for whether it was kept.
      found ??= findAssistant(identities, others, me.id, me.keep, pick, me.back);
      if ("keep" in found) {
        link = { state: "kept" };
        return null;
      }
      if ("choose" in found) {
        link = { state: "choose", choices: found.choose.map((one) => ({ slug: slugOf(one), name: text(one.assistantName) ?? slugOf(one) })) };
        return null;
      }
      const { slug, namespace } = "create" in found ? found.create : { slug: slugOf(found.claim), namespace: spaceOf(found.claim) };
      link = { state: "ready", slug, namespace };
      const mine = identities.find((one) => one.slug === slug);
      if (!mine) {
        if ("claim" in found) throw new Error("the assistant is gone");
        // A model at least, or Aelios does not tidy its memories at night.
        return { identities: [...identities, { slug, namespace, keys: [MAIN_KEY], models: [me.model], ...(me.name ? { assistantName: me.name } : {}) }] };
      }
      const models: unknown[] = Array.isArray(mine.models) ? mine.models : [];
      if (remembers(models, me.model) || (me.box && models.length) || models.length >= MODELS_MAX) return null;
      return { ...listing(modelList, me.model), identities: identities.map((one) => (one === mine ? { ...one, models: [...models, me.model] } : one)) };
    });
    return link;
  } catch (error) {
    if (error instanceof NotMain) return (await unknownKey(config)) ? { state: "pending", reason: "API Key 不正确" } : { state: "manual" };
    console.error("aelios: no assistant linked", { error: String(error) });
    return { state: "pending", reason: error instanceof Refused ? error.message : "无法连接 Aelios，请稍后重试" };
  }
}

/** A model that has memory already, picked from outside the owner's list, goes on it too. Nothing depends on it. */
export async function listModel(config: AeliosConfig, model: string): Promise<void> {
  await changeConfig(config, ({ modelList }) => orNull(listing(modelList, model))).catch((error) => console.error("aelios: model not listed", { error: String(error) }));
}

const catalogs = new Map<string, { at: number; ids: Promise<string[]> }>();

/** Every model Aelios' upstream has that is not on the owner's list. Hundreds of KB: it stays here. */
function catalog(config: AeliosConfig): Promise<string[]> {
  const kept = catalogs.get(keyOf(config));
  if (kept && Date.now() - kept.at < KEPT_MS) return kept.ids;
  const forget = () => { if (catalogs.get(keyOf(config))?.ids === ids) catalogs.delete(keyOf(config)); };
  const ids = ask<{ list?: unknown; models?: unknown; chatgpt?: unknown; reason?: unknown }>(config, CATALOG, {}, CATALOG_MS).then(({ status, body }) => {
    if (status !== 200 || !body) throw new Error(`Aelios answered ${status}`);
    const names = (value: unknown) => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && id !== "") : []);
    const listed = new Set(names(body.list));
    const all = [...new Set([...names(body.chatgpt), ...names(body.models)])].filter((id) => !listed.has(id));
    if (body.reason) {
      // The upstream did not answer: ask again next time.
      if (!all.length) throw new Error(`no catalog: ${String(body.reason).slice(0, 60)}`);
      forget();
    }
    return all;
  });
  catalogs.set(keyOf(config), { at: Date.now(), ids });
  ids.catch(forget);
  return ids;
}

/** The catalog's models with every word in their name, a version written with dots or dashes alike; the nearest first. */
export async function findModels(config: AeliosConfig, query: string): Promise<{ id: string; owner: string }[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/);
  const found: { id: string; order: number }[] = [];
  for (const id of await catalog(config)) {
    const low = id.toLowerCase();
    const loose = low.replace(/\./g, "-");
    if (!words.every((word) => loose.includes(word.replace(/\./g, "-")))) continue;
    const name = low.slice(low.lastIndexOf("/") + 1);
    const near = low === q || name === q ? 0 : name.startsWith(q) || low.startsWith(q) ? 2 : 4;
    found.push({ id, order: near + (words.every((word) => low.includes(word)) ? 0 : 1) });
  }
  found.sort((a, b) => a.order - b.order || a.id.length - b.id.length);
  return found.slice(0, FOUND_MAX).map(({ id }) => ({ id, owner: id.includes("/") ? id.slice(0, id.indexOf("/")) : "" }));
}
