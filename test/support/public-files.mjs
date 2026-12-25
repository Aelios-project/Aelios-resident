// The page's own files as Cloudflare gives them: public/, with what public/_headers adds.
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png" };

/** What public/_headers adds to an address. The rules there are plain addresses, no patterns. */
export function headersOf(path) {
  const rules = {};
  let rule;
  for (const line of readFileSync("public/_headers", "utf8").split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    if (/^\S/.test(line)) rule = rules[line.trim()] ??= {};
    else rule[line.slice(0, line.indexOf(":")).trim().toLowerCase()] = line.slice(line.indexOf(":") + 1).trim();
  }
  return rules[path] ?? {};
}

export async function sendPublic(path, response) {
  const bytes = await readFile(join("public", path === "/" ? "index.html" : path)).catch(() => null);
  response.writeHead(bytes ? 200 : 404, { "content-type": TYPES[extname(path)] ?? "text/html", ...headersOf(path) }).end(bytes ?? "");
}
