import type { ToolSet } from "ai";
import { aeliosConfig, type AeliosConfig } from "../aelios";
import { findModels, holdsMain, NOT_KEPT, NOT_MANAGED } from "../aelios-admin";
import { plugOfModel } from "../box-protocol";
import { boxPlugs } from "../box-use";
import { cleaned, describe, fieldOf, withSaved, type ConfigField } from "../config";
import type { GptTakes } from "../gpt-run";
import { isAgy, isCodex } from "../kiro-box";
import { LOOK_MAX, LookStore } from "../looks";
import { hideUrls } from "../mcp-servers";
import type { MediaFile, MediaStore } from "../media-store";
import { isRemovedModel } from "../no-model";
import { PERSONA_MAX_CHARS, personaTools } from "../persona-edit";
import { DEFAULT_PERSONA } from "../prompts";
import { AWAY, DEFAULT_RESIDENT, residentEnv, residentPrefix } from "../residents";
import type { Sql } from "../sticker-store";
import { sniff } from "../stickers";
import { themeTools } from "../theme-tool";
import { effortLevels, effortOf, effortTaken, reasoningEffortFor, type Effort } from "../thinking";
import { aeliosName, listModels, type AeliosModel } from "../via-aelios";
import { hearsBy, keyFromGateway, speakingGap } from "../voice";
import { isVoiceProfileKey, migrateLegacyVoice, parseVoiceOwner, parseVoiceProfiles, voiceProfileEnv, voiceProfileSettingKey,
  VOICE_PROFILE_PREFIX, VOICE_WORKER_OWNER_KEY, withVoiceProfile } from "../voice-profiles";
import type { Page, PageCache } from "../web/fetch";
import { SiteKeyStore, type SiteKey } from "../web/site-keys";
import { cookieOf, isXhsCookieHost } from "../web/xhs-cookie";
import { AeliosLinkService } from "./aelios-link-service";
import type { AeliosConfigService } from "./aelios-config-service";
import type { TelegramState, WecomState } from "./channels-service";
import type { LastUsage, SqlTag, WebIdentity } from "./types";

const DEFAULT_MODEL = "@cf/zai-org/glm-4.7-flash";
const PERSONA_VERSIONS = 10;
const RECENT_MODELS = 8;
const DEFAULT_NAME = "住户";
const PAGE_KEEP_MS = 60 * 60 * 1000;

/**
 * The model as the web page edits it. An empty model means the default is in use. memoryOff: on her latest turn
 * Aelios said this model is not one it keeps memory for, so nothing was recalled or recorded.
 */
export type WebModel = {
  model: string;
  at: number | null;
  fallback: string;
  recent: string[];
  lastUsage: LastUsage | null;
  memoryOff: boolean;
  /** Memory is off and can be turned on from here: Aelios' main key is held. */
  manage: boolean;
  /** An old saved choice that is no longer available (a custom provider's model): the default stands, the page says so. */
  removed: string;
};

/** The models the picker offers when Aelios is connected: its own list (via-aelios.ts listModels). */
export type WebModels = {
  /** Aelios is connected. When it is not, the picker keeps to the catalog the page ships with. */
  aelios: boolean;
  models: AeliosModel[];
  curated: boolean;
  /** Aelios' main key is held: a model picked is given memory, and its whole catalog can be searched (webFindModels). */
  manage: boolean;
  /** Why Aelios' list could not be had: the picker falls back to the shipped catalog and says so. */
  error?: string;
};

/** The persona as the web page edits it. An empty text means the default line is in use. */
export type WebPersona = {
  text: string;
  at: number | null;
  fallback: string;
  versions: { at: number; text: string }[];
};

type ConfigHost = {
  env: Env;
  residentId(): string;
  sql: SqlTag;
  storeSql: Sql;
  writingLetter(): boolean;
  addNotice(text: string): void;
  webHistoryChanged(): void;
  media(): Pick<MediaStore, "get" | "put" | "remove" | "typeOf">;
  avatarMaxBytes: number;
  groupIcon(key: string): boolean;
  lastUsage(): Promise<LastUsage | null>;
  memoryOff(): Promise<boolean>;
  gptTakes(): Promise<GptTakes>;
  tryModel(id: string): Promise<boolean>;
  /** The first resident's, which makes every change to Aelios' configuration (aelios-config-service.ts). */
  aeliosWriter(): Promise<Pick<AeliosConfigService, "keepModel" | "listModel" | "linkAssistant" | "aeliosSource">>;
  waitUntil(work: Promise<unknown>): void;
  forgetMemoryOff(): Promise<unknown>;
  telegramState(): Promise<TelegramState>;
  wecomState(): Promise<WecomState>;
  telegramToken(): string;
  telegramTokenChanged(before: string): Promise<void>;
  reconcileSchedules(): Promise<unknown>;
  rearmAlarms(): Promise<void>;
  canOfferProactiveCall(): boolean;
  cancelProactiveCalls(): Promise<void>;
  resetWecom(): Promise<void>;
  forgetAeliosBoot(): Promise<unknown>;
  retryLetterDelivery(memory: AeliosConfig | null): void;
};

/** Owns persisted settings and their effective values, with callbacks for changes that reach other capabilities. */
export class ConfigService {
  /** Its identity and space in Aelios, found instead of typed. */
  readonly link: AeliosLinkService;

  constructor(private readonly host: ConfigHost) {
    this.link = new AeliosLinkService({
      env: host.env, residentId: () => host.residentId(), cfg: () => this.cfg,
      setting: (key) => this.settings(key)?.value, saveSetting: (key, value) => this.saveSetting(key, value),
      removeSetting: (key) => this.removeSetting(key), storeConfig: (key, value) => this.storeConfig(key, value),
      model: () => {
        const model = this.savedModel() || this.defaultModel;
        const box = Boolean(plugOfModel(model));
        return { model: aeliosName(box ? this.defaultModel : model), box };
      },
      writer: () => host.aeliosWriter(), settled: async (found) => {
        if (found) await host.forgetMemoryOff();
        await this.aeliosChanged();
      }, waitUntil: (work) => host.waitUntil(work)
    });
  }

  name(): string { return this.cfg.RESIDENT_NAME?.trim() || DEFAULT_NAME; }

  hasSavedBotToken(): boolean { return Boolean(this.settings("env:TG_BOT_TOKEN")?.value); }

  siteKeys(): SiteKey[] { return this.siteStore().all(); }

  private ensureSettings(): void {
    this.host.sql`CREATE TABLE IF NOT EXISTS res_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL)`;
  }

  removeSetting(key: string): void {
    this.ensureSettings();
    this.host.sql`DELETE FROM res_settings WHERE key = ${key}`;
  }

  /** The settings in effect: those saved on the web page's settings page over the Worker's own (config.ts). */
  get cfg(): Env {
    if (!this.#cfg) {
      const { env, saved } = this.resolvedConfig();
      this.#cfg = withSaved(env, this.away() ? { ...saved, ...AWAY } : saved);
    }
    return this.#cfg;
  }

  /** The default resident taken off the list (registry-service.ts). Everything it had saved is still there. */
  away(): boolean { return Boolean(this.settings("away")?.value); }

  async setAway(on: boolean): Promise<void> {
    if (on) this.saveSetting("away", "on");
    else this.removeSetting("away");
    this.#cfg = null;
    await this.host.reconcileSchedules();
    if (on) await this.host.cancelProactiveCalls();
  }

  #cfg: Env | null = null;

  /** Resolve the saved settings and Worker defaults for the provider selected on this resident. */
  private resolvedConfig() {
    this.ensureSettings();
    // The retired claude.ai trigger: its settings have no field any more, so they are not kept.
    this.host.sql`DELETE FROM res_settings WHERE key IN ('env:CLOUD_TASK_URL', 'env:CLOUD_TASK_TOKEN')`;
    // The helper keys and box addresses of the tunnel days: the box holds its own credentials now (box-hub.ts), so what was saved is deleted, not read.
    this.host.sql`DELETE FROM res_settings WHERE key IN ('env:CLAUDE_CODE_OAUTH_TOKEN', 'env:CLAUDE_BOX_URL', 'env:CLAUDE_BOX_KEY', 'env:KIRO_API_KEY', 'env:KIRO_BOX_URL', 'env:KIRO_BOX_KEY')`;
    const rows = this.host.sql<{ key: string; value: string }>`SELECT key, value FROM res_settings
      WHERE key LIKE 'env:%' OR key LIKE ${`${VOICE_PROFILE_PREFIX}%`} OR key = ${VOICE_WORKER_OWNER_KEY}`;
    const saved = Object.fromEntries(rows.filter(row => row.key.startsWith("env:")).map(row => [row.key.slice(4), row.value]));
    const profiles = parseVoiceProfiles(rows);
    const workerEnv = residentEnv(this.host.env, this.host.residentId(), saved);
    const { active, workerOwner } = migrateLegacyVoice({
      workerEnv, saved, profiles, workerOwner: rows.find(row => row.key === VOICE_WORKER_OWNER_KEY)?.value,
      save: (key, value) => this.saveSetting(key, value), remove: key => this.removeSetting(key)
    });
    return { env: voiceProfileEnv(workerEnv, active, workerOwner), saved: withVoiceProfile(saved, profiles, active), active };
  }

  /** The model picked on the web page, or "" for the default. */
  savedModel(): string {
    const saved = this.settings("model");
    // A removed provider's model (custom/…) stays stored but is not used: the default stands.
    if (saved) return isRemovedModel(saved.value) ? "" : saved.value;
    // The model used to be the MODEL variable: carry it over once, so the switch does not drop back to the default.
    const old = this.host.env.MODEL?.trim();
    if (old) this.saveSetting("model", old);
    return old ?? "";
  }

  /** Local tests run on a scripted model, which also becomes a valid choice there. */
  get defaultModel(): string {
    return this.host.env.FAKE_MODEL === "true" ? "fake" : DEFAULT_MODEL;
  }

  /** Small settings written on the web page (the model, the recently used ones), one row per key. */
  settings(key: string): { value: string; at: number } | undefined {
    this.ensureSettings();
    return this.host.sql<{ value: string; at: number }>`SELECT value, at FROM res_settings WHERE key = ${key}`[0];
  }

  saveSetting(key: string, value: string): void {
    this.ensureSettings();
    this.host.sql`INSERT INTO res_settings (key, value, at) VALUES (${key}, ${value}, ${Date.now()})
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, at = excluded.at`;
  }

  /** Personas saved on the web page, newest first. */
  personas(limit: number): { at: number; text: string }[] {
    this.host.sql`CREATE TABLE IF NOT EXISTS res_persona (at INTEGER NOT NULL, text TEXT NOT NULL)`;
    return this.host.sql<{ at: number; text: string }>`SELECT at, text FROM res_persona ORDER BY rowid DESC LIMIT ${limit}`;
  }

  /** edit_persona, when PERSONA_EDIT is on: the persona the web page edits, saved the same way. */
  ownPersonaTools(): ToolSet {
    if (this.cfg.PERSONA_EDIT?.trim().toLowerCase() !== "on") return {};
    return personaTools({
      current: () => this.personas(1)[0]?.text || DEFAULT_PERSONA,
      save: (text) => {
        // The default line is not a saved persona: on the first change away from it, keep it as an earlier version,
        // so the page's "bring it back" has something to bring back (the panel promises it).
        if (!(this.personas(1)[0]?.text ?? "").trim()) this.savePersona(DEFAULT_PERSONA);
        this.savePersona(text);
        this.host.addNotice("住户修改了人设");
      },
      blocked: () => (this.host.writingLetter() ? "Not changed: not while writing a letter." : null)
    });
  }

  #siteKeys: SiteKeyStore | null = null;

  /** Keys for sites web_fetch reads (site-keys.ts): set on the settings page only, never in the chat. */
  private siteStore(): SiteKeyStore {
    this.#siteKeys ??= new SiteKeyStore(this.host.storeSql);
    return this.#siteKeys;
  }

  /** The settings page's 带钥匙的网站: hosts and header names, never a key. */
  webSites(): { sites: { host: string; names: string[] }[] } {
    return { sites: this.siteStore().list() };
  }

  webAddSite(site: string, key: string): { sites: { host: string; names: string[] }[] } | { error: string } {
    const saved = this.siteStore().put(site, key);
    if ("error" in saved) return saved;
    this.forgetPages();
    return this.webSites();
  }

  webRemoveSite(host: string): { sites: { host: string; names: string[] }[] } {
    this.siteStore().remove(host);
    this.forgetPages();
    return this.webSites();
  }

  // ---- one-time "apply to all residents" copies (the route calls these on the source and each target) ----

  /** The source resident's own saved value. Worker/default values are not copied as if they were its own. */
  webConfigForApplyAll(key: string): { value: string; provider?: string } | { error: string } {
    const field = fieldOf(key);
    if (!field?.applyAll) return { error: "此设置不能应用到其他住户" };
    const { saved, active } = this.resolvedConfig();
    const value = saved[key];
    if (!value) return { error: "当前住户未保存此设置" };
    if (isVoiceProfileKey(key)) {
      if (!active) return { error: "当前住户未选择语音服务" };
      return { value, provider: active };
    }
    return { value };
  }

  /**
   * Write the source value as this resident's own. The source's value is never returned to the page.
   * Voice model/key belong to a provider's profile, so they only copy to a resident using that same provider.
   */
  async webApplyConfigFrom(key: string, value: string, dryRun = false, provider?: string): Promise<{ overwritten: boolean } | { error: string }> {
    const field = fieldOf(key);
    if (!field?.applyAll) return { error: "此设置不能应用到其他住户" };
    const result = cleaned(field, value);
    if ("error" in result) return result;
    if (!result.value) return { error: "当前住户的此设置为空" };
    let overwritten: boolean;
    if (isVoiceProfileKey(key)) {
      const { active } = this.resolvedConfig();
      if (!provider) return { error: "来源住户未选择语音服务" };
      if (!active) return { error: "目标住户未选择语音服务" };
      if (active !== provider) return { error: `目标住户的语音服务是 ${active}，请先应用语音服务` };
      overwritten = this.settings(voiceProfileSettingKey(active, key)) !== undefined;
    } else {
      overwritten = this.settings(`env:${key}`) !== undefined;
    }
    if (!dryRun) {
      this.storeConfig(key, result.value);
      // The same follow-up as saving it on this resident's own page: a voice that can no longer call cancels calls.
      if (key.startsWith("VOICE_") && !this.host.canOfferProactiveCall()) await this.host.cancelProactiveCalls();
    }
    return { overwritten };
  }

  /** The source resident's Xiaohongshu cookie. Only the route sees it, to hand to the target residents. */
  webXhsCookieForApplyAll(host: string): { host: string; cookie: string } | { error: string } {
    if (!isXhsCookieHost(host)) return { error: "仅支持应用小红书 Cookie" };
    const key = this.siteStore().get(host);
    const cookie = key ? cookieOf(key.headers) : undefined;
    if (!key || cookie === undefined) return { error: "当前住户未保存此网站的 Cookie" };
    return { host: key.host, cookie };
  }

  /** Replace this resident's Xiaohongshu cookie, keeping its other headers. No read or retry is triggered. */
  webApplyXhsCookieFrom(host: string, cookie: string, dryRun = false): { overwritten: boolean } | { error: string } {
    return this.siteStore().applyXhsCookie(host, cookie, dryRun);
  }

  /**
   * Pages read before a key changed are not served from the cache after. The cache is kept by the address that was
   * asked for, which may have redirected to the site, so it is emptied whole: it only holds the last hour.
   */
  private forgetPages(): void {
    this.pageCache();
    this.host.sql`DELETE FROM res_pages`;
  }

  /** Pages web_fetch read in the last hour, in this agent's SQLite. */
  pageCache(): PageCache {
    this.host.sql`CREATE TABLE IF NOT EXISTS res_pages (url TEXT PRIMARY KEY, at INTEGER NOT NULL, page TEXT NOT NULL)`;
    return {
      get: (url) => {
        const [row] = this.host.sql<{ at: number; page: string }>`SELECT at, page FROM res_pages WHERE url = ${url}`;
        return row && Date.now() - row.at < PAGE_KEEP_MS ? (JSON.parse(row.page) as Page) : null;
      },
      put: (url, page) => {
        const now = Date.now();
        this.host.sql`DELETE FROM res_pages WHERE at < ${now - PAGE_KEEP_MS}`;
        this.host.sql`INSERT OR REPLACE INTO res_pages (url, at, page) VALUES (${url}, ${now}, ${JSON.stringify(page)})`;
      }
    };
  }

  /** The name the web page shows (RESIDENT_NAME), and its avatar's address, if one was put up. */
  webIdentity(): WebIdentity {
    const key = this.settings("avatar")?.value;
    return { id: this.host.residentId(), name: this.name(), avatar: key ? `${residentPrefix(this.host.residentId())}/avatar/${key}` : null };
  }

  /** The avatar's media type, for the home-screen app's icon: its address has no extension for a browser to go by. */
  avatarType(): string | null {
    const key = this.settings("avatar")?.value;
    return key ? this.host.media().typeOf(key) : null;
  }

  /** A new avatar from the web page: a square picture, made small there first. */
  webSetAvatar(bytes: Uint8Array): { name: string; avatar: string | null } | { error: string } {
    const type = sniff(bytes);
    if (type !== "image/png" && type !== "image/jpeg" && type !== "image/webp") return { error: "头像仅支持 PNG、JPEG 或 WebP" };
    if (bytes.length > this.host.avatarMaxBytes) return { error: `头像最多 ${this.host.avatarMaxBytes / 1024} KB` };
    const saved = this.host.media().put("avatar", type, bytes);
    if ("error" in saved) return saved;
    const before = this.settings("avatar")?.value;
    this.saveSetting("avatar", saved.key);
    if (before) this.host.media().remove(before);
    return this.webIdentity();
  }

  webRemoveAvatar(): { name: string; avatar: string | null } {
    const before = this.settings("avatar")?.value;
    if (before) {
      this.host.media().remove(before);
      this.saveSetting("avatar", "");
    }
    return this.webIdentity();
  }

  /** The avatar's picture, or a group chat's icon, public (the key changes with every new one). */
  avatarFile(key: string): MediaFile | null {
    const ours = this.settings("avatar")?.value === key || (this.host.residentId() === DEFAULT_RESIDENT && this.host.groupIcon(key));
    return ours ? this.host.media().get(key) : null;
  }

  /** What is behind the chat on the web page: a picture of theirs, made small there first. Only with the web key, unlike the avatar. Without its bytes when it is one the page `has`. */
  webWallpaper(has: string): { key: string; file: MediaFile | null } | null {
    const key = this.settings("wallpaper")?.value;
    if (!key) return null;
    if (has.includes(key)) return { key, file: null };
    const file = this.host.media().get(key);
    return file && { key, file };
  }

  /** null takes it away. */
  webSetWallpaper(bytes: Uint8Array | null): { ok: true } | { error: string } {
    const before = this.settings("wallpaper")?.value;
    let key = "";
    if (bytes) {
      const type = sniff(bytes);
      if (type !== "image/png" && type !== "image/jpeg" && type !== "image/webp") return { error: "壁纸仅支持 PNG、JPEG 或 WebP" };
      const saved = this.host.media().put("wallpaper", type, bytes);
      if ("error" in saved) return saved;
      key = saved.key;
    }
    this.saveSetting("wallpaper", key);
    if (before) this.host.media().remove(before);
    return { ok: true };
  }

  /** The user's own look for the page, as CSS. Kept as it came: the page takes out of it what a look has no use for, each time it wears it. */
  webTheme(id = ""): { css: string; look?: string } | { error: string } {
    if (id) return this.#looks().one(id) ?? { error: "此主题已不再保存" };
    const css = this.settings("theme")?.value ?? "";
    const look = this.#makesThemes() ? this.#looks().idOf(css) : "";
    return { css, ...(look ? { look } : {}) };
  }

  /** "" goes back to the page's own. */
  webSetTheme(css: string): { css: string } | { error: string } {
    if (new TextEncoder().encode(css).length > LOOK_MAX) return { error: `主题最多 ${LOOK_MAX / 1024} KB` };
    const before = this.settings("theme")?.value ?? "";
    this.saveSetting("theme", css);
    // While the resident may redo it, the one taken off is kept too: it can be asked to put it up again.
    if (this.#makesThemes()) for (const look of [before, css]) if (look) this.#looks().keep(look, css);
    return this.webTheme() as { css: string };
  }

  #lookStore: LookStore | null = null;
  #looks(): LookStore {
    return this.#lookStore ??= new LookStore(this.host.storeSql);
  }
  #makesThemes(): boolean {
    return this.cfg.THEME_EDIT?.trim().toLowerCase() === "on";
  }
  /** theme, when THEME_EDIT is on: what it makes is only offered; the user puts it on. */
  themeTools(): ToolSet {
    return this.#makesThemes() ? themeTools({ looks: () => this.#looks(), worn: () => this.settings("theme")?.value ?? "" }) : {};
  }

  async webModel(): Promise<WebModel> {
    this.savedModel();
    const saved = this.settings("model");
    const removed = saved && isRemovedModel(saved.value) ? saved.value : "";
    const plugs = await boxPlugs(this.host.env, this.host.residentId());
    const recent = this.recentModels();
    if (plugs.includes("kiro") && !recent.includes("kiro/auto")) recent.push("kiro/auto");
    if (plugs.includes("agy") && !recent.some(isAgy)) recent.push("agy/default");
    if (plugs.includes("codex") && !recent.some(isCodex)) recent.push("codex/default");
    const memoryOff = await this.host.memoryOff();
    // A box's model has its memory from the resident itself: there is nothing to turn on in Aelios.
    const memory = memoryOff && !plugOfModel(this.savedModel() || this.defaultModel) ? aeliosConfig(this.cfg) : null;
    return {
      model: removed ? "" : (saved?.value ?? ""),
      removed,
      at: saved?.at ?? null,
      fallback: this.defaultModel,
      recent,
      lastUsage: await this.host.lastUsage(),
      memoryOff,
      manage: Boolean(memory && (await holdsMain(memory)))
    };
  }

  /**
   * What the model picker lists. With Aelios connected, every model goes out through Aelios, so what it lists is
   * what can be picked: the owner's model list, or the upstream's whole catalog when none is saved. It can be down
   * or refuse the key; the picker then falls back to the catalog it ships with, and is told why.
   */
  async webModels(): Promise<WebModels> {
    const memory = aeliosConfig(this.cfg);
    if (!memory) return { aelios: false, models: [], curated: false, manage: false };
    const main = holdsMain(memory);
    try {
      const list = await listModels(memory, AbortSignal.timeout(8_000));
      return { aelios: true, ...list, manage: Boolean(await main) };
    } catch (error) {
      return { aelios: true, models: [], curated: false, manage: Boolean(await main), error: hideUrls(error instanceof Error ? error.message : String(error)).slice(0, 200) };
    }
  }

  /** The picker's search over Aelios' whole catalog, beyond the owner's list. Nothing without Aelios' main key. */
  async webFindModels(query: string): Promise<{ models: AeliosModel[] } | { error: string }> {
    const memory = aeliosConfig(this.cfg);
    if (!memory || !(await holdsMain(memory))) return { models: [] };
    try {
      return { models: await findModels(memory, query.slice(0, 200)) };
    } catch (error) {
      console.error("aelios: catalog not searched", { error: String(error) });
      return { error: "更多模型加载失败，可直接输入完整 ID" };
    }
  }

  /** Models that passed their trial call here, newest first. */
  private recentModels(): string[] {
    try {
      const list: unknown = JSON.parse(this.settings("recent_models")?.value ?? "[]");
      return Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : [];
    } catch {
      return [];
    }
  }

  /**
   * Pick the model from the web page. It is tried with one tiny call first, so a typo,
   * a model the plan does not include, or a missing key is reported here instead of in the chat.
   * Empty goes back to the default. One Aelios has no memory for is given it, when its main key is held.
   */
  async webSetModel(id: string): Promise<WebModel | { error: string }> {
    const model = id.trim();
    if (isRemovedModel(model)) return { error: "自定义供应商（custom/…）已不受支持，请选择 Aelios 或盒子中的模型。" };
    const tried = model ? await this.tryWithMemory(model) : {};
    if (tried.error) return { error: tried.error };
    const before = this.savedModel();
    // What was said of it before it had memory.
    if (tried.given) await this.host.forgetMemoryOff();
    this.saveSetting("model", model);
    if (model) {
      const recent = [model, ...this.recentModels().filter((id) => id !== model)].slice(0, RECENT_MODELS);
      this.saveSetting("recent_models", JSON.stringify(recent));
    }
    if (tried.had) this.host.waitUntil(this.keepListed(tried.had, model));
    if (model !== before) this.host.addNotice(model ? `已切换到 ${model}` : `已切换到默认模型 ${this.defaultModel}`);
    return this.webModel();
  }

  /** Memory for the model in use, the default one too, without picking it again. */
  async webKeepMemory(): Promise<WebModel | { error: string }> {
    const model = this.savedModel() || this.defaultModel;
    if (plugOfModel(model)) return this.webModel();
    const { error } = await this.tryWithMemory(model);
    if (error) return { error };
    await this.host.forgetMemoryOff();
    return this.webModel();
  }

  /** One tiny call to a model. One that answers without memory is given it, if that can be done from here (`given`);
   * `had`: the Aelios that has memory for it already. */
  private async tryWithMemory(model: string): Promise<{ error?: string; given?: boolean; had?: AeliosConfig }> {
    const memory = aeliosConfig(this.cfg);
    try {
      if (await this.host.tryModel(model)) return memory && !plugOfModel(model) && model !== "fake" ? { had: memory } : {};
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { error: `模型测试失败：${reason.slice(0, 300)}` };
    }
    if (!memory || !(await holdsMain(memory))) return { error: NOT_MANAGED };
    const error = await this.host.aeliosWriter().then((writer) => writer.keepModel(memory, aeliosName(model))).catch(() => NOT_KEPT);
    return error ? { error } : { given: true };
  }

  /** The switch does not wait for this, and stands however it goes. */
  private async keepListed(memory: AeliosConfig, model: string): Promise<void> {
    try {
      if (await holdsMain(memory)) await (await this.host.aeliosWriter()).listModel(memory, aeliosName(model));
    } catch (error) {
      console.error("aelios: model not listed", { error: String(error) });
    }
  }

  /** The persona panel on the web page: the current persona and the ones before it. */
  async webPersona(): Promise<WebPersona> {
    const [current, ...older] = this.personas(PERSONA_VERSIONS + 1);
    const text = current?.text ?? "";
    // Each earlier persona once, skipping empties and the one in use (bringing one back saves it again).
    const seen = new Set([text, ""]);
    const versions = older.filter((version) => !seen.has(version.text) && Boolean(seen.add(version.text)));
    return { text, at: current?.at ?? null, fallback: DEFAULT_PERSONA, versions };
  }

  /** Save a persona from the web page. Empty goes back to the default line. */
  async webSetPersona(text: string): Promise<WebPersona | { error: string }> {
    const persona = text.trim();
    if (persona.length > PERSONA_MAX_CHARS) return { error: `人设最多 ${PERSONA_MAX_CHARS} 字` };
    if (persona !== (this.personas(1)[0]?.text ?? "")) this.savePersona(persona);
    return this.webPersona();
  }

  /** A new persona, from the web page or edit_persona; the ones before it stay as earlier versions. */
  private savePersona(text: string): void {
    this.host.sql`INSERT INTO res_persona (at, text) VALUES (${Date.now()}, ${text})`;
    this.host.sql`DELETE FROM res_persona WHERE rowid NOT IN (SELECT rowid FROM res_persona ORDER BY rowid DESC LIMIT ${PERSONA_VERSIONS + 1})`;
  }

  /** The settings page: each setting, what is saved there and what the Worker has. Secrets only say whether they are set. */
  async webConfig(): Promise<{
    fields: ConfigField[];
    voice: { hears: "scribe" | "whisper" | null; gap: string | null; keyFrom: string | null; callBargeIn: boolean; realtimeStt: boolean; smartTurn: boolean };
    gpt: GptTakes;
    efforts: readonly Effort[];
    /** The model in use turned the chosen one down, so it goes without. */
    effortRefused: boolean;
    telegram: TelegramState;
    wecom: WecomState;
  }> {
    // What the voice settings still need, which the page cannot tell by itself (whether there is an AI binding), and
    // the AI Gateway whose stored key voice relies on; what the model in use takes of the GPT settings and
    // of how hard to think; how Telegram
    // and WeCom stand.
    const [telegram, wecom, gpt] = await Promise.all([this.host.telegramState(), this.host.wecomState(), this.host.gptTakes()]);
    const { env, saved } = this.resolvedConfig();
    const cfg = withSaved(env, saved);
    const hears = hearsBy(cfg);
    const model = this.savedModel() || this.defaultModel;
    const effort = effortOf(cfg.THINKING_EFFORT);
    const level = effort && reasoningEffortFor(model, effort);
    return {
      fields: describe(env, saved),
      voice: { hears, gap: speakingGap(cfg), keyFrom: keyFromGateway(cfg),
        callBargeIn: cfg.CALL_BARGE_IN?.trim().toLowerCase() === "on", realtimeStt: hears === "scribe", smartTurn: Boolean(cfg.AI) },
      gpt,
      efforts: effortLevels(model),
      effortRefused: level !== null && effortTaken(aeliosName(model), level) === null,
      telegram,
      wecom
    };
  }

  /**
   * Save one setting from the settings page; empty goes back to the Worker's own value. It applies from the
   * next message. A check-in schedule or time zone is armed right away, and one that cannot be armed is not kept.
   */
  async webSetConfig(key: string, raw: string, expectedProvider?: string): Promise<Awaited<ReturnType<ConfigService["webConfig"]>> | { error: string }> {
    const field = fieldOf(key);
    if (!field) return { error: "设置不存在" };
    const result = cleaned(field, raw);
    if ("error" in result) return result;
    if (isVoiceProfileKey(key) && expectedProvider !== undefined) {
      const { active } = this.resolvedConfig();
      if (!active || active !== parseVoiceOwner(expectedProvider)) {
        return { error: "语音服务已在其他位置修改，请刷新后保存" };
      }
    }
    const before = key === "CHECKIN_SCHEDULE" || key === "TIME_ZONE" ? this.settings(`env:${key}`)?.value : undefined;
    const tokenBefore = key === "TG_BOT_TOKEN" ? this.host.telegramToken() : "";
    const aeliosBefore = aeliosConfig(this.cfg);
    this.storeConfig(key, result.value);
    if (key === "TG_BOT_TOKEN") await this.host.telegramTokenChanged(tokenBefore);
    if (key === "CHECKIN_SCHEDULE" || key === "TIME_ZONE") {
      try {
        await this.host.reconcileSchedules();
      } catch (error) {
        this.storeConfig(key, before ?? "");
        await this.host.reconcileSchedules().catch(() => undefined);
        const why = error instanceof Error ? error.message : String(error);
        return { error: key === "CHECKIN_SCHEDULE" ? "设置失败，请检查时间格式，如 every day at 09:00" : `设置失败：${why}` };
      }
    }
    if (key === "TIME_ZONE") await this.host.rearmAlarms();
    if ((key === "PROACTIVE_CALL" || key === "QUIET_HOURS" || key === "TIME_ZONE" || key.startsWith("VOICE_")) && !this.host.canOfferProactiveCall()) {
      await this.host.cancelProactiveCalls();
    }
    // Another relay or app: ask the relay again what it does, and forget the last error.
    if (key.startsWith("WECOM_")) {
      await this.host.resetWecom();
    }
    if (key.startsWith("AELIOS_")) {
      await this.link.saved(key, aeliosBefore);
      await this.aeliosChanged();
    }
    return this.webConfig();
  }

  /** Another Aelios, or another space of it: its boot packet is another one, and letters held back may go. */
  private async aeliosChanged(): Promise<void> {
    await this.host.forgetAeliosBoot();
    if (this.link.waiting()) return; // Not to a space it is about to leave.
    this.host.retryLetterDelivery(aeliosConfig(this.cfg));
  }

  storeConfig(key: string, value: string): void {
    let row = `env:${key}`;
    if (key === "VOICE_PROVIDER") this.resolvedConfig();
    else if (isVoiceProfileKey(key)) {
      const { active } = this.resolvedConfig();
      if (active) row = voiceProfileSettingKey(active, key);
    }
    if (value) this.saveSetting(row, value);
    else this.removeSetting(row);
    this.#cfg = null;
    if (key === "STICKERS") this.host.webHistoryChanged();
  }
}
