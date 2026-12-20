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
    const voice = lines.find((line) => line.startsWith("- In chat, talk the way a person talks:"));
    assert.ok(variety && voice, "both lines are there");
    assert.match(variety, /are no script: don't quote them/);
    assert.match(variety, /don't reuse an action, gesture or pet phrase from your last few replies/);
    // A fixed ending is sometimes the point (SKIP, a pic-summary block, a voice tag): openings and endings are not named.
    assert.doesNotMatch(variety, /opening|ending/);
    assert.match(voice, /stop when you are done/);
    assert.match(voice, /Your persona wins where it differs\.$/, "the persona has the last word");
    // The lines do not use the turn of phrase they ask the model to drop.
    assert.doesNotMatch(`${variety}${voice}`.replace(/"not A but B" \(不是A而是B\)/, ""), /\bnot (a|an) \w+|, not /);
    assert.ok(lines.indexOf(variety) < lines.indexOf(voice), "variety first");
    assert.ok(variety.length + voice.length <= 600, `the two lines are ${variety.length + voice.length} characters; keep them short`);
  }
});
