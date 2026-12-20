// The chat rules every resident runs on (chatRules in src/prompts.ts): node test/chat-rules.mjs.
// Two short lines ask for variety and a person's voice. They stay short: a persona says the rest in its own words.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const built = await build({
  stdin: { resolveDir: root, loader: "ts", sourcefile: "chat-rules-harness.ts", contents: `export { chatRules } from "./src/prompts.ts";` },
  bundle: true, platform: "node", target: "node22", format: "esm", write: false, logLevel: "error"
});
const { chatRules } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`);

test("with a box or without, the rules ask for variety and a person's voice, in few words", () => {
  for (const rules of [chatRules(true), chatRules(false)]) {
    const lines = rules.split("\n");
    const variety = lines.find((line) => line.startsWith("- Don't repeat yourself."));
    const voice = lines.find((line) => line.startsWith("- Talk like a person, not an assistant:"));
    assert.ok(variety && voice, "both lines are there");
    assert.match(variety, /a feel, not a script/);
    assert.match(variety, /don't reuse an action, gesture, pet phrase, opening or ending from your last few replies/);
    assert.match(voice, /stop when you are done/);
    assert.ok(lines.indexOf(variety) < lines.indexOf(voice), "variety first");
    assert.ok(variety.length + voice.length <= 600, `the two lines are ${variety.length + voice.length} characters; keep them short`);
    assert.ok(rules.length <= 3000, `the rules are ${rules.length} characters`);
    assert.ok(lines.every((line, i) => i === 0 || line.startsWith("- ")), "one rule a line");
  }
});
