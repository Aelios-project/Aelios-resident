// The block Think appends to every system prompt ("You are running inside a Think agent", file tools, tool advice)
// is taken off before the prompt goes out (withoutThinkBlock in src/prompts.ts): node test/think-block.mjs.
// The lines here are the installed Think's own, checked against its file, so a reworded block in a newer Think
// fails this test; test/run/main.mjs checks the prompt a real turn sends.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const built = await build({
  stdin: { resolveDir: root, loader: "ts", sourcefile: "think-block-harness.ts", contents: `export { chatRules, withoutThinkBlock } from "./src/prompts.ts";` },
  bundle: true, platform: "node", target: "node22", format: "esm", write: false, logLevel: "error"
});
const { chatRules, withoutThinkBlock } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`);

const HEAD = ["You are running inside a Think agent.", "", "Capabilities available in this turn:"];
const LINES = [
  "- You can inspect and edit the agent workspace using the available file tools.",
  "- Use the tools exposed in this turn when they materially improve accuracy or let you act on the user's request. Treat tool descriptions and schemas as the source of truth.",
  "- Some tools may call server code, browser/client code, MCP servers, extensions, or delegated agents. Use them according to their descriptions.",
  "- If extension tools are available, use them only when loading or inspecting extensions directly helps with the task.",
  "- If sandboxed execution is available, prefer it for safe, bounded checks or coordinated multi-step operations.",
  "- If fetch tools are available, use them to read allowlisted HTTP resources (documentation, APIs). They are read-only and bounded; respect their allowlist and do not assume access to other URLs.",
  "- Do not claim access to capabilities that are not exposed as tools in this turn."
];
const persona = "你是旦九。\n\nrules";
const withBlock = (base, lines) => `${base}\n\n${[...HEAD, ...lines].join("\n")}`;

test("these are the installed Think's lines, joined the way it joins them", () => {
  const think = readFileSync(new URL("../node_modules/@cloudflare/think/dist/think.js", import.meta.url), "utf8");
  for (const line of [HEAD[0], HEAD[2], ...LINES]) assert.ok(think.includes(JSON.stringify(line)), `Think no longer has: ${line}`);
  assert.ok(think.includes("return `${baseSystem.trimEnd()}\\n\\n${this._buildThinkCapabilityBlock(tools)}`;"), "Think puts its block after a blank line");
  assert.ok(think.includes('return lines.join("\\n");'), "one line each");
});

test("Think's block comes off, whichever of its lines a turn has", () => {
  for (const lines of [LINES, [LINES.at(-1)], LINES.slice(1, 3).concat(LINES.at(-1)), [LINES[0], LINES.at(-1)]]) {
    assert.equal(withoutThinkBlock(withBlock(persona, lines)), persona);
  }
  assert.equal(withoutThinkBlock(`${withBlock(persona, LINES)}\n \n`), persona, "with space after it");
  assert.equal(withoutThinkBlock(withBlock("", LINES)), "", "with nothing before it");
  for (const rules of [chatRules(true), chatRules(false)]) {
    assert.equal(withoutThinkBlock(withBlock(`${persona}\n\n${rules}`, LINES)), `${persona}\n\n${rules}`, "the chat rules stay whole");
  }
});

test("a prompt that only mentions Think is left alone", () => {
  for (const text of [
    persona,
    `${persona}\n\nYou are running inside a Think agent.`,
    `${withBlock("first", LINES)}\n\n${persona}`,
    `${persona}\n\n${chatRules(true)}`,
    `${persona}\n\n${chatRules(false)}`,
    ""
  ]) assert.equal(withoutThinkBlock(text), text);
});
