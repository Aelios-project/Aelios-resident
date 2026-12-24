// Play packages (玩法包): a resident-side registry for other people's play packages, on the settings page with the
// other MCP servers. A package is not code here — it is a manifest pointing at an MCP service that runs somewhere else
// (a Mac mini, a server of its own, a separate Worker). The resident only registers it, mounts the whitelisted tools
// while it is switched on, keeps what happens in the package in that package's own namespace, and on uninstall lets a
// few moments be kept as mementos in Aelios' formal memory before deleting the rest. Manifest text is data: it never
// changes the resident's own rules or permissions. What the resident makes itself is in works.ts (游乐园).

import { z } from "zod";
import { checkServerUrl } from "./mcp-servers";

export const PLAYGROUND_FORMAT = "aelios-playground/1";
/** Where a repository keeps its manifest, unless the install names another path. */
export const MANIFEST_FILE = "aelios-playground.json";
export const MAX_MANIFEST_BYTES = 64 * 1024;
export const MAX_PACKAGES = 8;
export const MAX_PACKAGE_TOOLS = 24;
export const MAX_NOTES_PER_PACKAGE = 500;
export const NOTE_MAX_CHARS = 4000;
/** MCP server ids for playground packages, so the generic MCP settings never manage them. */
export const PARK_SERVER_PREFIX = "park_";
const TOOL_NAME_MAX = 64;

const idSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, "id 要是小写字母开头的短横线 slug");
const toolNameSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "工具名只留字母、数字、下划线和短横线");
const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\r\n\u0000-\u001f]*$/, "不能有换行或控制字符");

const authSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("none") }),
  z.object({ type: z.literal("bearer") }),
  z.object({
    type: z.literal("header"),
    name: z.string().regex(/^[A-Za-z][A-Za-z0-9-]{0,40}$/, "请求头名字不对")
  })
]);

const manifestSchema = z.object({
  format: z.literal(PLAYGROUND_FORMAT),
  id: idSchema,
  name: line(80),
  version: line(40),
  author: line(80),
  // null means the work has no license: it may be installed for local testing, never listed in commu.
  license: z.string().trim().max(60).nullable().default(null),
  source: z.object({
    repo: z.string().trim().url().max(300).refine((url) => url.startsWith("https://"), "来源仓库要是 https:// 地址"),
    commit: z.string().trim().regex(/^[0-9a-fA-F]{7,64}$/, "锁定版本要是 commit sha")
  }),
  mcp: z.object({
    url: z.string().trim().min(1).max(500),
    auth: authSchema.default({ type: "none" })
  }),
  tools: z.array(toolNameSchema).min(1).max(MAX_PACKAGE_TOOLS),
  summary: line(200).optional(),
  cleanup: z
    .object({
      tool: toolNameSchema,
      args: z.record(z.string(), z.unknown()).optional()
    })
    .optional()
});

export type PlaygroundAuth = z.infer<typeof authSchema>;
export type PlaygroundManifest = z.infer<typeof manifestSchema>;

/** A manifest as it is stored: validated, with its MCP address checked. */
export function parseManifest(raw: unknown): { manifest: PlaygroundManifest } | { error: string } {
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path?.join(".");
    return { error: `清单不对${where ? `（${where}）` : ""}：${issue?.message ?? "格式错误"}` };
  }
  const manifest = parsed.data;
  const checked = checkServerUrl(manifest.mcp.url);
  if ("error" in checked) return { error: `MCP 地址不对：${checked.error}` };
  if (new Set(manifest.tools).size !== manifest.tools.length) return { error: "工具白名单里有重复的" };
  if (manifest.cleanup && !manifest.tools.includes(manifest.cleanup.tool)) {
    return { error: "清理工具要也在工具白名单里" };
  }
  return { manifest: { ...manifest, mcp: { ...manifest.mcp, url: checked.url } } };
}

/** The id of the MCP server a package uses inside the resident's MCP client. */
export function parkServerId(packageId: string): string {
  return `${PARK_SERVER_PREFIX}${packageId.replace(/-/g, "_")}`;
}

/** Whether an MCP server id belongs to the playground, not to the generic MCP settings. */
export function isParkServerId(serverId: string): boolean {
  return serverId.startsWith(PARK_SERVER_PREFIX);
}

/** park_<package>_<tool>, in the characters every provider takes, unique among those already taken. */
export function parkToolKey(packageId: string, name: string, taken: Set<string>): string {
  const base = `park_${packageId.replace(/-/g, "_")}_${name.replace(/[^A-Za-z0-9_-]/g, "_")}`;
  let key = base.slice(0, TOOL_NAME_MAX);
  for (let n = 2; taken.has(key); n += 1) key = `${base.slice(0, TOOL_NAME_MAX - String(n).length - 1)}_${n}`;
  taken.add(key);
  return key;
}

/** The headers a package's MCP connection sends. The secret is stored apart from the manifest and never shown. */
export function authHeaders(auth: PlaygroundAuth, secret: string | undefined): Record<string, string> | undefined {
  const value = secret?.trim();
  if (auth.type === "none" || !value) return undefined;
  if (auth.type === "header") return { [auth.name]: value };
  return { Authorization: /^bearer\s/i.test(value) ? value : `Bearer ${value}` };
}

/** A GitHub repository address as owner/name, from https://github.com/owner/name(.git) or owner/name. */
export function parseGitHubRepo(raw: string): { owner: string; repo: string; url: string } | { error: string } {
  const text = raw.trim();
  const short = text.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/);
  if (short) return { owner: short[1], repo: short[2], url: `https://github.com/${short[1]}/${short[2]}` };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { error: "仓库地址不对，要 https://github.com/owner/name" };
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com") return { error: "目前只认 GitHub 仓库地址" };
  const parts = url.pathname.replace(/^\/+|\/+$/g, "").split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { error: "仓库地址要是 https://github.com/owner/name" };
  const repo = parts[1].replace(/\.git$/, "");
  return { owner: parts[0], repo, url: `https://github.com/${parts[0]}/${repo}` };
}

/** The raw address of a manifest at a locked commit. */
export function manifestRawUrl(repo: { owner: string; repo: string }, commit: string, path = MANIFEST_FILE): string {
  const clean = path.replace(/^\/+/, "").replace(/\.\./g, "");
  return `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${commit}/${clean}`;
}

/** One line of text for a system prompt or a listing: no newlines, no control characters, bounded. */
export function oneLine(text: string | undefined, max: number): string {
  const clean = (text ?? "").replace(/\s+/g, " ").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/** A note's text as it is stored: trimmed and bounded, never empty. */
export function noteText(text: string): string | null {
  const clean = text.replace(/\u0000/g, "").trim();
  if (!clean) return null;
  return clean.length > NOTE_MAX_CHARS ? `${clean.slice(0, NOTE_MAX_CHARS)}…` : clean;
}