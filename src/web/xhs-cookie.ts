// Xiaohongshu's note cookie is one logical setting even though it may be saved on any of the site's aliases.
// These helpers only move the Cookie header between residents' existing site keys; the reader's request and
// retry behavior (xhs.ts) is untouched.

export const XHS_COOKIE_HOSTS = ["www.xiaohongshu.com", "xiaohongshu.com", "www.rednote.com", "rednote.com"] as const;

export function isXhsCookieHost(host: string): boolean {
  return (XHS_COOKIE_HOSTS as readonly string[]).includes(host.trim().toLowerCase());
}

/** The Cookie header's value, whatever its case, or undefined when the key has none. */
export function cookieOf(headers: Record<string, string>): string | undefined {
  const name = Object.keys(headers).find((key) => key.toLowerCase() === "cookie");
  return name ? headers[name] : undefined;
}

/** The same headers with Cookie replaced, leaving every other header as it was. */
export function withCookie(headers: Record<string, string>, cookie: string): Record<string, string> {
  const kept = Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== "cookie"));
  return { ...kept, Cookie: cookie };
}