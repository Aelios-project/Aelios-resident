// The resident updating itself from the signed releases on git.dan9.si: no git, no GitHub, no computer.
//
// A release (scripts/release.mjs) is three files on the upstream's latest release:
//   resident-release.json      what `wrangler deploy` would upload, captured from wrangler itself: the script's
//                              metadata, the modules and the static files (each a slice of the payload), and the
//                              Durable Object migrations with their tags
//   resident-release.json.sig  an Ed25519 signature of that file's exact bytes, base64
//   resident-release.bin.gz    the modules and the static files one after another, gzipped
// Only a manifest signed by one of RELEASE_KEYS is used, and the payload has to match the SHA-256 in it, so whoever
// could change git.dan9.si still could not put code into anyone's resident. A release older than the running one is
// never installed.
//
// Installing does what wrangler does: start an upload session for the static files and send the ones Cloudflare does
// not have yet, add the Durable Object migrations the running script has not had, then PUT the script with
// keep_bindings, so the variables and secrets set in Cloudflare stay. It runs in the first resident's Durable Object
// (a Durable Object gets 30 s of CPU per request; a Worker on the free plan gets 10 ms).
//
// Which Worker to replace is found, not typed: the Cloudflare token's accounts are searched for the script whose live
// deployment is the version running this code (the CF_VERSION binding). A token that cannot see that never updates
// some other Worker.

// The repository was Aelios-resident until v1.0.46; homes that have not updated since still ask there, and Forgejo
// redirects them as long as nothing new takes that name.
export const UPSTREAM = "https://git.dan9.si/Aelios-project/Apt-127";
/** Public keys whose signatures a release may carry, base64 of the raw 32 bytes. The private key stays with saki. */
export const RELEASE_KEYS = ["4/zGMQBS1afDbn0tKwesjs5LRcJYQdqMntqpUYkscEY="];
export const RELEASE_FILES = {
  manifest: "resident-release.json",
  signature: "resident-release.json.sig",
  payload: "resident-release.bin.gz"
} as const;
export const DEFAULT_SCRIPT = "aelios-resident";
const tokenPage = (...keys: string[]) =>
  "https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=" +
  encodeURIComponent(JSON.stringify(keys.map((key) => ({ key, type: "edit" })))) +
  "&name=" +
  encodeURIComponent("Apt 127 update");
/** Cloudflare's token page with only Workers Scripts: Edit ticked; the user picks the account and clicks Create. */
export const TOKEN_PAGE = tokenPage("workers_scripts");
/** The same for a token that updates Aelios too, which also changes its database. */
export const TOKEN_PAGE_BOTH = tokenPage("workers_scripts", "d1");

const API = "https://api.cloudflare.com/client/v4";
const MANIFEST_MAX = 2 * 1024 * 1024;
const PAYLOAD_MAX = 64 * 1024 * 1024;
// How long a check for the latest release is trusted, and after how long a run that never finished counts as stopped.
const LATEST_FRESH_MS = 10 * 60_000;
const RUN_STALE_MS = 10 * 60_000;
// Scripts looked at per account when searching for this one.
const SEARCH_MAX = 20;

export type Slice = { offset: number; length: number };
export type Manifest = {
  format: 1;
  project: "aelios-resident";
  version: string;
  commit: string;
  metadata: Record<string, unknown>;
  migrations: ({ tag: string } & Record<string, unknown>)[];
  modules: ({ name: string; type: string } & Slice)[];
  assets: ({ path: string; hash: string; size: number; type: string } & Slice)[];
  payload: { sha256: string; size: number; raw: number };
};
export type Release = { manifest: Manifest; payloadUrl: string };
export type Target = { account: string; script: string };
/** Where releases come from and who may sign them; tests swap these. */
/** `token`: a Cloudflare token set as the RESIDENT_UPDATE_CLOUDFLARE_TOKEN secret (the installer at install.dan9.si
 * puts one there), used when none was pasted on the settings page. */
export type Source = { fetcher?: typeof fetch; upstream?: string; keys?: readonly string[]; token?: string };

/** A reason to stop, said the way the settings page shows it. */
export class UpdateError extends Error {}

class CloudflareError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

// ---- versions ----

export function versionParts(version: string): number[] | null {
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(version.trim());
  return m ? m.slice(1).map(Number) : null;
}

/** Whether `latest` is newer than `current`. A resident that does not know its version (deployed from source) is older. */
export function isNewer(latest: string, current: string | null | undefined): boolean {
  const a = versionParts(latest);
  if (!a) return false;
  const b = current ? versionParts(current) : null;
  if (!b) return true;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

// ---- bytes ----

function fromBase64(text: string): Uint8Array {
  const binary = atob(text.trim());
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Whether `signature` (base64) is one of RELEASE_KEYS signing exactly these bytes. */
export async function signedByRelease(bytes: Uint8Array, signature: string, keys: readonly string[] = RELEASE_KEYS): Promise<boolean> {
  let sig: Uint8Array;
  try {
    sig = fromBase64(signature);
  } catch {
    return false;
  }
  if (sig.length !== 64) return false;
  for (const key of keys) {
    const publicKey = await crypto.subtle.importKey("raw", fromBase64(key), { name: "Ed25519" }, false, ["verify"]);
    if (await crypto.subtle.verify({ name: "Ed25519" }, publicKey, sig, bytes)) return true;
  }
  return false;
}

async function download(fetcher: typeof fetch, url: string, max: number, what: string): Promise<Uint8Array> {
  let response: Response;
  try {
    response = await fetcher(url, { signal: AbortSignal.timeout(90_000) });
  } catch {
    throw new UpdateError(`下载${what}失败，请稍后重试`);
  }
  if (!response.ok) throw new UpdateError(`下载${what}失败（${response.status}），请稍后重试`);
  if (Number(response.headers.get("content-length") ?? 0) > max) throw new UpdateError(`${what}过大，未安装`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > max) throw new UpdateError(`${what}过大，未安装`);
  return bytes;
}

// ---- the release ----

function checkManifest(value: unknown, tag: unknown): Manifest {
  const m = value as Manifest;
  const slice = (s: unknown) => {
    const { offset, length } = (s ?? {}) as Partial<Slice>;
    return Number.isSafeInteger(offset) && Number.isSafeInteger(length) && offset! >= 0 && length! >= 0 && offset! + length! <= m.payload.raw;
  };
  const ok =
    m && m.format === 1 && m.project === "aelios-resident" && typeof m.version === "string" && versionParts(m.version) &&
    m.version === tag && m.metadata && typeof m.metadata === "object" && typeof m.metadata.main_module === "string" &&
    Array.isArray(m.migrations) && m.migrations.every((step) => step && typeof step.tag === "string") &&
    Array.isArray(m.modules) && m.modules.length > 0 && Array.isArray(m.assets) &&
    m.payload && /^[0-9a-f]{64}$/.test(m.payload.sha256) && Number.isSafeInteger(m.payload.size) && Number.isSafeInteger(m.payload.raw) &&
    m.modules.every((mod) => typeof mod.name === "string" && typeof mod.type === "string" && slice(mod)) &&
    m.modules.some((mod) => mod.name === m.metadata.main_module) &&
    m.assets.every((a) => typeof a.path === "string" && /^[0-9a-f]{32}$/.test(a.hash) && typeof a.type === "string" && slice(a) && a.size === a.length);
  if (!ok) throw new UpdateError("新版本的发布文件格式无效，未安装");
  return m;
}

/** The newest published release: its signed manifest, checked, and where its payload is. */
export async function latestRelease(source: Source = {}): Promise<Release> {
  const fetcher = source.fetcher ?? fetch;
  const base = new URL(source.upstream ?? UPSTREAM);
  const [owner, repo] = base.pathname.split("/").filter(Boolean);
  let response: Response;
  try {
    response = await fetcher(`${base.origin}/api/v1/repos/${owner}/${repo}/releases/latest`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(20_000)
    });
  } catch {
    throw new UpdateError(`无法连接 ${base.host}，稍后再试`);
  }
  if (response.status === 404) throw new UpdateError("暂无可更新的版本");
  if (!response.ok) throw new UpdateError(`无法连接 ${base.host}（${response.status}），请稍后重试`);
  const release = (await response.json().catch(() => ({}))) as { tag_name?: unknown; assets?: unknown };
  const assets = Array.isArray(release.assets) ? (release.assets as { name?: unknown; browser_download_url?: unknown }[]) : [];
  const urlOf = (name: string) => {
    const href = assets.find((a) => a?.name === name)?.browser_download_url;
    if (typeof href !== "string" || !href.startsWith(`${base.origin}/`)) throw new UpdateError("最新版本文件不完整，请稍后重试");
    return href;
  };
  const [manifestBytes, signature] = await Promise.all([
    download(fetcher, urlOf(RELEASE_FILES.manifest), MANIFEST_MAX, "版本说明"),
    download(fetcher, urlOf(RELEASE_FILES.signature), 1024, "签名")
  ]);
  if (!(await signedByRelease(manifestBytes, new TextDecoder().decode(signature), source.keys))) {
    throw new UpdateError("签名校验失败，此版本并非 Aelios 发布，未安装");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(manifestBytes));
  } catch {
    throw new UpdateError("新版本的发布文件格式无效，未安装");
  }
  return { manifest: checkManifest(parsed, release.tag_name), payloadUrl: urlOf(RELEASE_FILES.payload) };
}

/** The payload, checked against the signed manifest and unpacked. */
export async function payloadOf(release: Release, fetcher: typeof fetch = fetch): Promise<Uint8Array> {
  const { payload } = release.manifest;
  const packed = await download(fetcher, release.payloadUrl, PAYLOAD_MAX, "新版本");
  if (packed.length !== payload.size || (await sha256Hex(packed)) !== payload.sha256) {
    throw new UpdateError("文件与签名不符，未安装");
  }
  const raw = new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  if (raw.length !== payload.raw) throw new UpdateError("新版本解压失败，未安装");
  return raw;
}

// ---- Cloudflare ----

export type Cloudflare = { token: string; fetcher?: typeof fetch };

async function cf<T>(c: Cloudflare, path: string, init: RequestInit = {}, bearer = c.token): Promise<T> {
  let response: Response;
  try {
    response = await (c.fetcher ?? fetch)(API + path, {
      ...init,
      headers: { authorization: `Bearer ${bearer}`, ...(init.headers as Record<string, string> | undefined) },
      signal: AbortSignal.timeout(120_000)
    });
  } catch {
    throw new CloudflareError(0, "无法连接 Cloudflare");
  }
  const data = (await response.json().catch(() => null)) as { success?: boolean; result?: T; errors?: { message?: string }[] } | null;
  if (!response.ok || !data?.success) {
    const message = data?.errors?.map((e) => e.message).filter(Boolean).join("；") || `HTTP ${response.status}`;
    throw new CloudflareError(response.status, message);
  }
  return data.result as T;
}

/** A Cloudflare failure the way the settings page says it. */
export function said(error: unknown): string {
  if (error instanceof UpdateError) return error.message;
  if (error instanceof CloudflareError) {
    if (error.status === 401 || error.status === 403) return "Cloudflare Token 没有修改 Worker 的权限，请重新获取";
    if (error.status === 0) return "无法连接 Cloudflare，请稍后重试";
    return `Cloudflare 拒绝了请求：${error.message}`;
  }
  return "更新失败，请稍后重试";
}

async function runsVersion(c: Cloudflare, account: string, script: string, versionId: string): Promise<boolean> {
  try {
    const result = await cf<{ deployments?: { versions?: { version_id?: string }[] }[] }>(
      c,
      `/accounts/${account}/workers/scripts/${encodeURIComponent(script)}/deployments`
    );
    return Boolean(result.deployments?.[0]?.versions?.some((v) => v.version_id === versionId));
  } catch (error) {
    if (error instanceof CloudflareError && error.status === 404) return false;
    throw error;
  }
}

/** The account and script name whose live deployment is `versionId`: this Worker. Null when the token cannot see it. */
export async function findSelf(c: Cloudflare, versionId: string, preferred = DEFAULT_SCRIPT): Promise<Target | null> {
  const accounts = await cf<{ id: string }[]>(c, "/accounts?per_page=50");
  for (const { id } of accounts) {
    if (await runsVersion(c, id, preferred, versionId)) return { account: id, script: preferred };
    const scripts = await cf<{ id: string }[]>(c, `/accounts/${id}/workers/scripts`).catch(() => [] as { id: string }[]);
    for (const { id: name } of scripts.filter((s) => s.id !== preferred).slice(0, SEARCH_MAX)) {
      if (await runsVersion(c, id, name, versionId)) return { account: id, script: name };
    }
  }
  return null;
}

/** The migrations a script at `current` still needs, as the upload wants them; undefined when it has them all. */
export function migrationsFor(all: Manifest["migrations"], current: string | null | undefined) {
  if (!all.length) return undefined;
  const steps = (list: Manifest["migrations"]) => list.map(({ tag: _tag, ...step }) => step);
  const last = all[all.length - 1].tag;
  if (!current) return { new_tag: last, steps: steps(all) };
  const at = all.findIndex((step) => step.tag === current);
  if (at === -1) throw new UpdateError(`新版本不包含当前的存储版本 ${current}，未安装`);
  if (at === all.length - 1) return undefined;
  return { old_tag: current, new_tag: last, steps: steps(all.slice(at + 1)) };
}

/** Upload the release over `target`: static files, then the script with its new migrations. */
export async function install(c: Cloudflare, target: Target, release: Release, payload: Uint8Array, step: (what: string) => void | Promise<void> = () => {}) {
  const { manifest } = release;
  const bytes = (s: Slice) => payload.subarray(s.offset, s.offset + s.length);
  const script = `/accounts/${target.account}/workers/scripts/${encodeURIComponent(target.script)}`;

  await step("上传网页文件");
  const session = await cf<{ jwt?: string; buckets?: string[][] }>(c, `${script}/assets-upload-session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ manifest: Object.fromEntries(manifest.assets.map((a) => [a.path, { hash: a.hash, size: a.size }])) })
  });
  let assetsJwt = session.jwt;
  for (const bucket of session.buckets ?? []) {
    if (!bucket.length) continue;
    const form = new FormData();
    for (const hash of bucket) {
      const file = manifest.assets.find((a) => a.hash === hash);
      if (!file) throw new UpdateError("新版本缺少 Cloudflare 所需的文件，未安装");
      form.append(hash, new File([toBase64(bytes(file))], hash, { type: file.type }));
    }
    const uploaded = await cf<{ jwt?: string }>(c, `/accounts/${target.account}/workers/assets/upload?base64=true`, { method: "POST", body: form }, session.jwt);
    if (uploaded.jwt) assetsJwt = uploaded.jwt;
  }
  if (!assetsJwt) throw new UpdateError("Cloudflare 未返回上传凭据，请稍后重试");

  await step("检查存储");
  const service = await cf<{ default_environment?: { script?: { migration_tag?: string } } }>(
    c,
    `/accounts/${target.account}/workers/services/${encodeURIComponent(target.script)}`
  );
  const migrations = migrationsFor(manifest.migrations, service.default_environment?.script?.migration_tag);

  await step(SWITCH_STEP);
  const assets = (manifest.metadata.assets ?? {}) as Record<string, unknown>;
  const metadata = {
    ...manifest.metadata,
    assets: { ...assets, jwt: assetsJwt },
    ...(migrations ? { migrations } : {}),
    annotations: { "workers/tag": manifest.version, "workers/message": `127号公寓 ${manifest.version}（一键更新）` }
  };
  const form = new FormData();
  form.set("metadata", JSON.stringify(metadata));
  for (const mod of manifest.modules) form.set(mod.name, new File([bytes(mod)], mod.name, { type: mod.type }));
  await cf(c, `${script}?bindings_inherit=strict`, { method: "PUT", body: form });
}

// ---- what the settings page sees, kept in the first resident's storage ----

type Store = Pick<DurableObjectStorage, "get" | "put" | "delete">;
type Saved = {
  token?: string;
  target?: Target;
  state?: "running" | "done" | "failed";
  step?: string;
  goal?: string;
  error?: string;
  at?: number;
};
type Latest = { version?: string; error?: string; at: number };
const KEY = "self_update";
const LATEST_KEY = "self_update_latest";
/** The step while Aelios is the one being updated. */
export const AELIOS_STEP = "Aelios";
const SWITCH_STEP = "切换到新版本";

export type UpdateView = {
  current: string | null;
  latest: string | null;
  newer: boolean;
  connected: boolean;
  script: string | null;
  state: "idle" | "running" | "done" | "failed";
  step: string | null;
  goal: string | null;
  error: string | null;
  checkError: string | null;
  tokenPage: string;
  canUpdate: boolean;
};

/** What the code in `env` is: the release tag and version id on CF_VERSION; no tag when it was deployed from source. */
export type Running = {
  tag: string | null;
  id: string | null;
  /** Whether an update runs in this very object: one that says it is running and does not was cut off. */
  working?: boolean;
};

export function runningOf(env: { CF_VERSION?: { id?: string; tag?: string } }): Running {
  return { tag: env.CF_VERSION?.tag || null, id: env.CF_VERSION?.id || null };
}

async function latest(store: Store, source: Source, fresh: boolean): Promise<Latest> {
  const saved = await store.get<Latest>(LATEST_KEY);
  if (!fresh && saved && Date.now() - saved.at < LATEST_FRESH_MS) return saved;
  let found: Latest;
  try {
    found = { version: (await latestRelease(source)).manifest.version, at: Date.now() };
  } catch (error) {
    found = { error: said(error), at: Date.now() };
  }
  await store.put(LATEST_KEY, found);
  return found;
}

/**
 * Whether an update is on its way. One whose Durable Object was replaced before it could say how it ended is not; while
 * it switches to the new version that is what should happen, so only time tells there.
 */
const underWay = (saved: Saved | undefined, running: Running) =>
  saved?.state === "running" && Date.now() - (saved.at ?? 0) < RUN_STALE_MS && !arrived(saved, running) &&
  (running.working !== false || saved.step === SWITCH_STEP);
/** The version it was installing, or a later one, is the one running: only then is an update done. */
const arrived = (saved: Saved | undefined, running: Running) => Boolean(saved?.goal && running.tag && !isNewer(saved.goal, running.tag));
/** The same, from what is kept. */
export const updating = async (store: Store, running: Running) => underWay(await store.get<Saved>(KEY), running);
const BUSY = "正在更新，请稍候";

export async function updateView(store: Store, running: Running, fresh = false, source: Source = {}): Promise<UpdateView> {
  let saved = await store.get<Saved>(KEY);
  // Also when it says it failed: the switch can cut the old object off in a way that looks like that. Written down, so
  // that it stays done when a version without a tag is deployed over it later.
  if ((saved?.state === "running" || saved?.state === "failed") && arrived(saved, running)) {
    await store.put(KEY, (saved = { ...saved, state: "done", step: undefined, error: undefined }));
  }
  const newest = await latest(store, source, fresh);
  let state: UpdateView["state"] = saved?.state ?? "idle";
  // A run whose Durable Object was replaced before it could say how it ended.
  if (state === "running" && !underWay(saved, running)) state = "failed";
  const newer = Boolean(newest.version && isNewer(newest.version, running.tag));
  return {
    current: running.tag,
    latest: newest.version ?? null,
    newer,
    connected: Boolean((saved?.token && saved.target) || source.token),
    script: saved?.target?.script ?? null,
    state,
    step: state === "running" || state === "failed" ? saved?.step ?? null : null,
    goal: saved?.goal ?? null,
    error: state === "failed" ? saved?.error ?? "上次更新未完成，请重试" : null,
    checkError: newest.error ?? null,
    tokenPage: TOKEN_PAGE,
    canUpdate: Boolean(running.id) && newer && state !== "running" && Boolean((saved?.token && saved.target) || source.token)
  };
}

/** Keep a Cloudflare token after making sure it can see and replace this very Worker. */
export async function updateConnect(store: Store, running: Running, token: string, fetcher: typeof fetch = fetch): Promise<{ error?: string; script?: string }> {
  const clean = token.trim();
  if (!/^[\w-]{30,200}$/.test(clean)) return { error: "Token 格式无效，请复制完整的 Token" };
  if (!running.id) return { error: "当前版本不支持一键更新，请先手动更新一次" };
  let target: Target | null;
  try {
    target = await findSelf({ token: clean, fetcher }, running.id);
  } catch (error) {
    return { error: said(error) };
  }
  if (!target) return { error: "Token 无法访问此住户，请在住户所在的账号中创建" };
  const saved = (await store.get<Saved>(KEY)) ?? {};
  if (underWay(saved, running)) return { error: BUSY };
  await store.put(KEY, { ...saved, token: clean, target, state: undefined, error: undefined });
  return { script: target.script };
}

export async function updateForget(store: Store, running: Running): Promise<{ error?: string }> {
  if (underWay(await store.get<Saved>(KEY), running)) return { error: BUSY };
  await store.delete(KEY);
  return {};
}

/**
 * Start an update in the background (`waitUntil`) and say whether it started. It checks again that the token still
 * finds this Worker, so a token moved to another account cannot point it elsewhere.
 *
 * `aelios` updates Aelios and is waited for first: installing here replaces the code that would go on with it. However
 * it goes, this Worker's own update follows, unless there is no token for that.
 */
export async function updateStart(
  store: Store,
  running: Running,
  waitUntil: (work: Promise<unknown>) => void,
  source: Source = {},
  aelios?: () => Promise<void>
): Promise<{ error?: string }> {
  const fetcher = source.fetcher ?? fetch;
  // What is kept in storage stays as it is: a token from the secret is used, never written there.
  const saved = (await store.get<Saved>(KEY)) ?? {};
  const pasted = Boolean(saved.token && saved.target);
  const token = pasted ? saved.token : source.token;
  if (!token && !aelios) return { error: "请先填写 Cloudflare Token" };
  const preferred = pasted ? saved.target!.script : DEFAULT_SCRIPT;
  if (!running.id && !aelios) return { error: "当前版本不支持一键更新，请先手动更新一次" };
  if (underWay(saved, running)) return { error: BUSY };
  const mark = (patch: Partial<Saved>) => store.put(KEY, { ...saved, ...patch, at: Date.now() });
  await mark({ state: "running", step: aelios ? AELIOS_STEP : "检查最新版本", error: undefined, goal: undefined });
  const work = (async () => {
    // What this run installs, kept with a failure too: not the one before's, which is running already.
    let goal: string | undefined;
    try {
      if (aelios) {
        await aelios().catch((error) => console.log("self-update: aelios failed", { error: String(error) }));
        if (!token || !running.id) {
          await mark({ state: "done", step: undefined, goal: undefined });
          return;
        }
        await mark({ state: "running", step: "检查最新版本", goal: undefined });
      }
      const c: Cloudflare = { token: token!, fetcher };
      const release = await latestRelease(source);
      goal = release.manifest.version;
      if (!isNewer(goal, running.tag)) {
        await mark({ state: "done", step: undefined, goal });
        return;
      }
      await mark({ state: "running", step: "下载新版本", goal });
      const payload = await payloadOf(release, fetcher);
      await mark({ state: "running", step: "验证权限", goal });
      const target = await findSelf(c, running.id!, preferred);
      if (!target) throw new UpdateError("Token 已无法访问此住户，请重新填写");
      await install(c, target, release, payload, (step) => mark({ state: "running", step, goal, target }));
      // Not done yet: this object is still the old code. The new one says so (updateView) when it answers.
      await store.put(LATEST_KEY, { version: goal, at: Date.now() });
    } catch (error) {
      console.log("self-update: failed", { error: String(error) });
      await mark({ state: "failed", step: undefined, goal, error: said(error) });
    }
  })();
  waitUntil(work);
  return {};
}
