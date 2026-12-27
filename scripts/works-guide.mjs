// What a resident reads of how to write a playground page or a theme is the text any other AI gets, written once: in
// docs/playground-guide.md, and in public/theme-guide.md with the page's own colours after it. A Worker has no files,
// so this puts them into src/works-guide.ts and src/theme-guide.ts.
//   node scripts/works-guide.mjs          write them
//   node scripts/works-guide.mjs --check  fail when one is out of date (npm run arch:check runs this)
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const read = async (path) => (await readFile(at(path), "utf8")).trimEnd();
const quoted = (text) => text.replace(/[\\`]/g, "\\$&").replace(/\$\{/g, "\\${");

const page = await read("public/app.css");
// The same piece of it as the page puts after the guide (public/app/theme.js loadLookGuide).
const colours = page.slice(page.indexOf(":root {"), page.indexOf("[x-cloak]")).trim();
const guides = [
  { from: "docs/playground-guide.md", to: "src/works-guide.ts", name: "WORKS_GUIDE", text: await read("docs/playground-guide.md") },
  { from: "public/theme-guide.md", to: "src/theme-guide.ts", name: "THEME_GUIDE", text: `${await read("public/theme-guide.md")}\n\n\`\`\`css\n${colours}\n\`\`\`` }
];

for (const { from, to, name, text } of guides) {
  const made = `// Made from ${from} by scripts/works-guide.mjs. Change it there.\nexport const ${name} = \`${quoted(text)}\n\`;\n`;
  if (!process.argv.includes("--check")) await writeFile(at(to), made);
  else if ((await readFile(at(to), "utf8").catch(() => "")) !== made) {
    console.error(`${to} is not what ${from} says: run node scripts/works-guide.mjs`);
    process.exitCode = 1;
  }
}
