// The author guide for playground pages is written once, in docs/playground-guide.md; the resident reads the same text
// through its playground tool. A Worker has no files, so this puts it into src/works-guide.ts.
//   node scripts/works-guide.mjs          write it
//   node scripts/works-guide.mjs --check  fail when it is out of date (npm run arch:check runs this)
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const from = fileURLToPath(new URL("../docs/playground-guide.md", import.meta.url));
const to = fileURLToPath(new URL("../src/works-guide.ts", import.meta.url));

const text = (await readFile(from, "utf8")).trimEnd();
const quoted = text.replace(/[\\`]/g, "\\$&").replace(/\$\{/g, "\\${");
const made = `// Made from docs/playground-guide.md by scripts/works-guide.mjs. Change it there.\nexport const WORKS_GUIDE = \`${quoted}\n\`;\n`;

if (process.argv.includes("--check")) {
  if ((await readFile(to, "utf8").catch(() => "")) !== made) {
    console.error("src/works-guide.ts is not what docs/playground-guide.md says: run node scripts/works-guide.mjs");
    process.exit(1);
  }
} else await writeFile(to, made);
