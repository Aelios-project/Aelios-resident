// Pages that only fill in with JavaScript are opened in one of Cloudflare's browsers through the BROWSER
// binding's `content` quick action (Browser Run). It is the browser path web-fetch prefers too, and needs no
// puppeteer. Pictures, fonts and media are not loaded, since reading needs only the text.
//
//   chrome    Headless Chrome. Workers Paid includes 10 browser hours a month, Workers Free 10 minutes a day.
//   kitesurf  Cloudflare's own light browser for agents. Free while in beta, but many pages stay blank in it.
//
// The browser runs on Cloudflare's machines, not the Worker's, and a quick action cannot check each request
// the way web-fetch's puppeteer interceptor does. So requests to local and private IP addresses written out
// in the URL are refused up front (rejectRequestPattern), and where the browser ended up is checked after
// the fact; a public name that resolves to a private address is only caught in that last check.

import { validateUrlWithDns } from "./validate-url";

type Rendered = { html: string; url: string; title?: string };
export type BrowserCookies = NonNullable<BrowserRunBaseOptions["cookies"]>;
export type Engine = "chrome" | "kitesurf";
/** `settle`: for a page nobody knows, wait on after the network goes quiet and take what is there at the timeout. */
export type RenderOptions = { timeoutMs: number; engine?: Engine; cookies?: BrowserCookies; settle?: boolean };
export const WEB_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

// A page is often still blank at the first quiet moment, between its scripts arriving and what they ask for next.
const SETTLE_MS = 2_000;
// On top of loading and settling, for handing the HTML back: with it one browser cannot use up web_fetch's time.
const ACTION_MS = 5_000;

// Local and private addresses as they appear in a URL: localhost, 127/8, 10/8, 0/8, 169.254/16, 192.168/16,
// 172.16/12, 100.64/10 and IPv6 loopback, unique-local and link-local.
const PRIVATE_URLS = [
  String.raw`^[a-z]+://([^/@]*@)?(localhost|[^/@:]*\.localhost)([:/]|$)`,
  String.raw`^[a-z]+://([^/@]*@)?(127|10|0)\.\d+\.\d+\.\d+`,
  String.raw`^[a-z]+://([^/@]*@)?(169\.254|192\.168)\.`,
  String.raw`^[a-z]+://([^/@]*@)?172\.(1[6-9]|2\d|3[01])\.`,
  String.raw`^[a-z]+://([^/@]*@)?100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.`,
  String.raw`^[a-z]+://([^/@]*@)?\[(::1?|f[cd][0-9a-f]*:|fe80:)`
];

/** Why the browser did not bring a page back: Browser Run itself refused or failed, or the site answered it with an error. */
export class BrowserFailure extends Error {
  constructor(
    readonly side: "browser-run" | "site" | "redirect",
    readonly status: number | undefined,
    /** What Browser Run or the page said, unscrubbed: it can carry cookies or signed links. */
    readonly detail: string | undefined,
    message: string
  ) {
    super(message);
  }
}

/** The page's HTML after its scripts have run, its title, and where the browser ended up. */
export async function renderInBrowser(binding: BrowserRun, url: string, userAgent: string, options: RenderOptions): Promise<Rendered> {
  const { timeoutMs, engine = "chrome", cookies, settle } = options;
  const response = await binding.quickAction("content", {
    url,
    userAgent,
    gotoOptions: { waitUntil: "networkidle2", timeout: timeoutMs },
    rejectResourceTypes: ["image", "media", "font"],
    rejectRequestPattern: PRIVATE_URLS,
    ...(engine === "kitesurf" ? { browser: engine } : {}),
    ...(settle ? { waitForTimeout: SETTLE_MS, bestAttempt: true, actionTimeout: timeoutMs + SETTLE_MS + ACTION_MS } : {}),
    ...(cookies?.length ? { cookies } : {})
  });
  const raw = await response.text().catch(() => "");
  const body = (() => {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  })() as
    | { success: true; result: string; meta?: { status?: number; title?: string; finalUrl?: string } }
    | { success: false; errors?: { message?: string }[] }
    | null;
  if (!body?.success) {
    const said = body && !body.success ? body.errors?.map((error) => error.message).filter(Boolean).join("; ") : undefined;
    const reason = !cookies?.length ? said : undefined;
    throw new BrowserFailure("browser-run", response.status, said || raw.slice(0, 2_000) || undefined,
      `the browser answered HTTP ${response.status}${reason ? `: ${reason}` : ""}`);
  }
  const status = body.meta?.status ?? 200;
  if (status >= 400) {
    throw new BrowserFailure("site", status, body.meta?.title, `the site answered the browser with HTTP ${status}`);
  }
  const finalUrl = body.meta?.finalUrl || url;
  if (finalUrl !== url) {
    const check = await validateUrlWithDns(finalUrl);
    if (!check.valid) {
      throw new BrowserFailure("redirect", undefined, check.error, `the browser was sent somewhere it may not go: ${check.error}`);
    }
  }
  return { html: body.result, url: finalUrl, ...(body.meta?.title ? { title: body.meta.title } : {}) };
}
