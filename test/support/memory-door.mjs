// /web/memory* as the Worker answers it: the real routes and service, over a fake Aelios (fake-memory.mjs).
import { createServer } from "node:http";
import { build } from "esbuild";
import { sendPublic } from "./public-files.mjs";

const built = await build({
  stdin: { contents: 'export { handleMemory } from "./src/routes/memory"; export { MemoryService } from "./src/resident/memory-service";', resolveDir: process.cwd(), loader: "ts" },
  bundle: true, platform: "node", format: "esm", write: false, logLevel: "error",
  // What the route takes from ./http needs none of the Worker's own runtime.
  plugins: [{ name: "http", setup: (it) => it.onLoad({ filter: /src\/routes\/http\.ts$/ }, () => ({ loader: "ts",
    contents: 'export const JSON_MAX_BYTES = 1048576, NO_STORE = { "cache-control": "no-store" }, tooLargeByHeader = () => false, residentOf = null;' })) },
  { name: "mcp", setup: (it) => it.onLoad({ filter: /src\/mcp\.ts$/ }, () => ({ loader: "ts", contents: "export const callMcpTool = null;" })) }]
});
const { handleMemory, MemoryService } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString("base64")}`);

const HOST = "https://aelios.test";
/** Calls to the fake Aelios go to `fake`; the rest where they always went. */
export function throughFetch(fake) {
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.origin !== HOST) return real(input, init);
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
    const found = fake.answer({ method: init.method ?? "GET", url, headers, body: init.body ? JSON.parse(init.body) : {} });
    return Response.json(found.body, { status: found.status });
  };
}

/** One resident's: `config` can be changed while it runs, or be null for a resident without Aelios. `link`: answers which assistant it is, when that is not settled; `waiting`: how it stands, as the page is told when it opens. */
export function memoryDoor(config) {
  const door = { config: config && { url: HOST, identity: "", ...config } };
  const service = new MemoryService(() => door.config);
  const agent = {
    webMemoryLink: async (pick) => door.link?.(pick) ?? { state: "ready" },
    webMemories: (cursor) => service.list(cursor), webMemorySearch: (words) => service.search(words), webMemoryAll: (kind) => service.all(kind),
    webNotebookPage: (id) => service.page(id), webMemorySave: (input) => service.save(input), webMemoryDelete: (kind, id) => service.delete(kind, id)
  };
  door.ask = async (path, body) => {
    const url = new URL(path, "https://resident.test");
    const request = new Request(url, body ? { method: "POST", body: JSON.stringify(body) } : {});
    const response = await handleMemory(request, url, agent);
    return { status: response.status, data: await response.json().catch(() => null) };
  };
  return door;
}

/** The page itself over `doors` (a resident's id to its memoryDoor), on 127.0.0.1. `slow`: how long each answer about memories takes. */
export async function servePage(doors) {
  const names = { default: "小满", two: "阿九" };
  const residents = Object.keys(doors).map((id) => ({ id, name: names[id], avatar: null, saidAt: 1 }));
  const settings = (config) => [
    { key: "AELIOS_URL", kind: "text", value: config?.url ?? "", fromWorker: "" },
    { key: "AELIOS_API_KEY", kind: "secret", saved: Boolean(config), workerHas: false, value: "", fromWorker: "" },
    { key: "AELIOS_IDENTITY", kind: "text", value: config?.identity ?? "", fromWorker: "" },
    { key: "AELIOS_NAMESPACE", kind: "text", value: config?.namespace ?? "", fromWorker: "" }
  ];
  const state = { slow: () => 0, asked: [], close: () => server.close() };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const [, id = "default", path] = url.pathname.match(/^(?:\/r\/([a-z0-9-]+))?(\/.*)$/);
    if (!path.startsWith("/web/")) return void (await sendPublic(url.pathname, response));
    const door = doors[id];
    let raw = "";
    for await (const part of request) raw += part;
    let said = { status: 200, data: {} };
    const known = ["/web/check", "/web/messages", "/web/residents", "/web/config"];
    if (path.startsWith("/web/memory")) {
      state.asked.push(`${request.method} ${url.pathname}${url.search}`);
      await new Promise((resolve) => setTimeout(resolve, state.slow(path, id)));
      said = await door.ask(path + url.search, raw ? JSON.parse(raw) : undefined);
    } else if (path === "/web/check") said.data = { ok: true, aelios: Boolean(door.config), link: (door.config || door.always) && door.waiting || null, name: names[id], avatar: null };
    else if (path === "/web/messages") said.data = { rev: "1", data: [] };
    else if (path === "/web/residents") said.data = { residents, max: 8 };
    else if (path === "/web/config") {
      if (raw) {
        const { key, text } = JSON.parse(raw);
        const typed = { ...door.typed, [key]: text };
        door.typed = typed;
        if (typed.AELIOS_URL && typed.AELIOS_API_KEY) door.config = { url: HOST, identity: "", key: typed.AELIOS_API_KEY, namespace: "default" };
        if (door.config) door.typed = undefined;
      }
      said.data = { fields: settings(door.typed ? { url: door.typed.AELIOS_URL } : door.config), sources: {} };
      if (!door.config) said.data.fields[1].saved = false;
    }
    // The rest of the page does without what is not here.
    if (!path.startsWith("/web/memory") && !known.includes(path)) said = { status: 404, data: { error: "not here" } };
    response.writeHead(said.status, { "content-type": "application/json" }).end(JSON.stringify(said.data));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  state.url = `http://127.0.0.1:${server.address().port}`;
  return state;
}
