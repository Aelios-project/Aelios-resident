// A voice message sent as it was said to a model that hears (src/hears.ts), without a Worker. Usage: node test/hears.mjs
import assert from "node:assert/strict";
import { build } from "esbuild";

const made = await build({ entryPoints: ["src/hears.ts"], bundle: true, platform: "node", format: "esm", write: false, logLevel: "error" });
const { dropRefusedSound, hearsSound, withSound } = await import(`data:text/javascript;base64,${Buffer.from(made.outputFiles[0].contents).toString("base64")}`);

for (const name of ["google-ai-studio/gemini-4-hydrogen", "google-vertex-ai/google/gemini-3.8-flash", "openrouter/google/gemini-3.1-pro-preview", "custom-x/gemini-3-flash", "custom-q/qwen3.5-omni-plus", "openai/gpt-audio", "openrouter/openai/gpt-4o-audio-preview", "mistral/voxtral-small-latest"]) assert.ok(hearsSound(name), name);
for (const name of ["anthropic/claude-opus-5-6", "custom-kc/k3.2-flash", "openai/gpt-6.3-astra", "agy/gemini-4-hydrogen", "kiro/auto", "codex/gpt-6", "claude-code/claude-fable-5-2", "google-ai-studio/gemini-3.1-flash-image", "google-ai-studio/gemini-3.8-flash-tts", "google-ai-studio/gemini-embedding-001", "@cf/google/gemma-4", "deepseek/deepseek-v4"]) assert.ok(!hearsSound(name), name);

const wav = { type: "audio/wav", bytes: new Uint8Array([1, 2, 3]) };
const messages = [{ role: "user", content: "早" }, { role: "assistant", content: "早" }, { role: "user", content: [{ type: "text", text: "[voice 0:02] 在吗" }] }];
const heard = withSound(messages, wav);
assert.deepEqual(heard[2].content.map((part) => part.type), ["text", "file"], "no words but theirs, which is what Aelios looks up and records");
assert.deepEqual([heard[2].content[1].mediaType, heard[2].content[1].data], ["audio/wav", wav.bytes]);
assert.equal(withSound(messages, { ...wav, type: "audio/x-wav" })[2].content[1].mediaType, "audio/wav", "by the name the AI SDK knows");
assert.equal(messages[2].content.length, 1, "what is kept has the words only");
assert.equal(withSound(messages, null), messages);
assert.equal(withSound(messages, { ...wav, type: "audio/amr" }), messages, "nothing the chat API has no name for");
assert.equal(withSound(messages, { type: "audio/wav", bytes: new Uint8Array(9 * 1024 * 1024) }), messages);
assert.equal(withSound(messages.slice(0, 2), wav)[0].content.at(-1).type, "file");

// A route that takes no sound: the words again, and the words alone from then on.
const body = (model) => JSON.stringify({ model, messages: [{ role: "user", content: [{ type: "text", text: "在吗" }, { type: "input_audio", input_audio: { data: "AQID", format: "wav" } }] }] });
const sent = [];
const route = (deaf) => async (_url, init) => { sent.push(JSON.parse(init.body)); return new Response("{}", { status: deaf(init.body) ? 400 : 200 }); };
const model = "custom-x/gemini-deaf";
assert.equal((await dropRefusedSound(route((text) => text.includes("input_audio")))("u", { body: body(model) })).status, 200);
assert.deepEqual(sent.map((one) => one.messages[0].content.length), [2, 1]);
assert.equal(hearsSound(model), false);
sent.length = 0;
assert.equal((await dropRefusedSound(route((text) => text.includes("input_audio")))("u", { body: body(model) })).status, 200);
assert.deepEqual(sent.map((one) => one.messages[0].content.length), [1], "the next step of the same turn does not try again");
sent.length = 0;
assert.equal((await dropRefusedSound(route(() => true))("u", { body: body("custom-x/gemini-other") })).status, 400);
assert.ok(hearsSound("custom-x/gemini-other"), "refused without it too: the sound was not what was wrong");
sent.length = 0;
assert.equal((await dropRefusedSound(route(() => true))("u", { body: JSON.stringify({ model, messages: [] }) })).status, 400);
assert.equal(sent.length, 1, "nothing to leave out, nothing sent twice");

console.log("hears: ok");
