// The playground's works for the unit tests (works.mjs, play-guests.mjs): src/works.ts and the service that keeps them
// (src/resident/works-service.ts) on node:sqlite with a scripted model.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "resident-works-"));
const entry = join(dir, "entry.ts");
const { writeFileSync } = await import("node:fs");
const root = process.cwd();
writeFileSync(entry, `export * as w from ${JSON.stringify(join(root, "src/works.ts"))};
export { WorksService } from ${JSON.stringify(join(root, "src/resident/works-service.ts"))};
export { chatSoFar } from ${JSON.stringify(join(root, "src/resident/sittings.ts"))};
export { worksTools } from ${JSON.stringify(join(root, "src/works-tool.ts"))};
export { worksWeb } from ${JSON.stringify(join(root, "src/resident/works-web.ts"))};
export { PlaygroundNotes } from ${JSON.stringify(join(root, "src/playground-notes.ts"))};
export { tool } from "ai"; export { z } from "zod";`);
const out = join(dir, "works.mjs");
await build({ entryPoints: [entry], bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "error", external: ["cloudflare:*", "node:*"],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
export const { w, WorksService, worksTools, worksWeb, chatSoFar, PlaygroundNotes, tool, z } = await import(pathToFileURL(join(root, out)).href);
rmSync(dir, { recursive: true, force: true });

export async function test(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); } catch (error) { console.log(`FAIL ${name}: ${error.stack}`); process.exitCode = 1; }
}

export const say = (role, text, metadata, id = `m${Math.random()}`) => ({ id, role, metadata, parts: [{ type: "text", text }] });
export const page = (body = "", head = "") => `<!doctype html>\n<html><head><title>五子棋</title>${head}</head>\n<body>${body}</body></html>`;

/**
 * A service on a database of its own. `answers`: what the model says to each call, in order. `home`: the residents of
 * one Worker by id, which this one joins; what they say to each other goes as it would between two objects, copied.
 */
export function service({ answers = [], cfg = {}, chat = [], beside = null, me = { id: "default", name: "小满", avatar: null }, persona = "PERSONA", home = {} } = {}) {
  const db = new DatabaseSync(":memory:");
  const sql = (strings, ...values) => {
    const statement = db.prepare(strings.join("?"));
    return /^\s*(select|with)/i.test(strings[0]) ? statement.all(...values.map((v) => (v === true ? 1 : v === false ? 0 : v))) : (statement.run(...values), []);
  };
  const calls = [];
  const usage = [];
  const state = { turn: undefined, cacheUsed: 0, warm: [] };
  const notes = new PlaygroundNotes(sql, () => Date.now());
  const model = {
    specificationVersion: "v4", provider: "test", modelId: "test", supportedUrls: {},
    async doStream(options) {
      calls.push(options);
      const answer = answers[calls.length - 1] ?? "{}";
      const text = typeof answer === "function" ? await answer(options) : answer;
      const parts = answer.tool ? [{ type: "tool-call", toolCallId: "t", toolName: answer.tool, input: "{}" }]
        : [{ type: "text-start", id: "a" }, { type: "text-delta", id: "a", delta: text }, { type: "text-end", id: "a" }];
      return { stream: ReadableStream.from([{ type: "stream-start", warnings: [] }, ...parts,
        { type: "finish", finishReason: { unified: answer.tool ? "tool-calls" : "stop" }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } }]) };
    }
  };
  const files = { key: new Map(), thread: new Map() };
  const told = [];
  const wakes = [];
  const later = [];
  const works = new WorksService({
    sql, cfg: () => cfg, timeZone: () => "Asia/Shanghai", notes: () => notes, aelios: () => null,
    chatFile: (key) => files.key.get(key) ?? null, threadFile: async (id, path) => files.thread.get(`${id}/${path}`) ?? null,
    persona: () => persona, messages: () => chat, cacheUsed: () => { state.cacheUsed += 1; },
    // The chat's own request with one message more (turn-lifecycle-service.ts), or null: a box with a session of its own.
    beside: async (said, warm) => state.warm.push(warm) && beside && { model, instructions: "THE CHAT", messages: [...chat.map(({ role, parts }) => ({ role, content: parts[0].text })), { role: "user", content: said }], tools: beside },
    tell: async (messages) => { await state.telling?.(); told.push(...messages); chat.push(...messages); }, wake: async (seconds) => { wakes.push(seconds); await state.waking?.(); },
    model: () => model, recordUsage: (step, label) => usage.push(label), turn: () => state.turn,
    house: {
      me: () => me, residentIds: async () => Object.keys(home),
      peer: async (id) => ({
        playGuest: async () => home[id].asGuest(), playFor: async (question) => JSON.stringify(await home[id].playFor(structuredClone(question))),
        playForStop: async (call) => home[id].stopFor(call), playForNote: async (note) => home[id].noteAsGuest(structuredClone(note))
      }),
      later: (work) => { later.push(work); }
    }
  });
  home[me.id] = works;
  return { db, works, notes, told, wakes, later, calls, usage, state, files, tool: (input) => worksTools(works).playground.execute(input, { toolCallId: "c", messages: [] }) };
}
