// The Worker's own route for the playground's works (src/routes/works.ts), for a stand-in server in node: what the
// service says comes back with the status and body the real one sends.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "resident-works-route-"));
const root = process.cwd();
const entry = join(dir, "entry.ts");
writeFileSync(entry, `export { handleWorks } from ${JSON.stringify(join(root, "src/routes/works.ts"))};
export { worksWeb } from ${JSON.stringify(join(root, "src/resident/works-web.ts"))};`);
const out = join(dir, "route.mjs");
// Finding a resident takes a Worker; the route is handed one here.
const agents = { name: "agents", setup: (it) => {
  it.onResolve({ filter: /^agents$/ }, () => ({ path: "agents", namespace: "none" }));
  it.onLoad({ filter: /.*/, namespace: "none" }, () => ({ contents: "export const getAgentByName = () => { throw new Error('no residents here'); };" }));
} };
await build({ entryPoints: [entry], bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "error", plugins: [agents] });
const { handleWorks, worksWeb } = await import(pathToFileURL(join(root, out)).href);
rmSync(dir, { recursive: true, force: true });

/** One call of the page to /web/works/…, answered by `works`, which needs only the methods that call uses. */
export async function worksRoute(works, method, url, body) {
  const request = new Request(url, { method, headers: { "content-type": "application/json" }, ...(body ? { body } : {}) });
  const response = await handleWorks(request, new URL(url), { webWorks: (action, input) => worksWeb(works, action, input) });
  return { status: response.status, text: await response.text() };
}
