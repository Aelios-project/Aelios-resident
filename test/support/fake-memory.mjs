// Aelios' memories, precious moments and notebook, as much of them as 长期记忆 uses (Aelios src/api/memories/, src/api/notebook.ts).
// A key bound to one space is quietly answered from it; only /v1/memory* can be told to refuse (X-Aelios-Require-Namespace).
const reply = (status, body) => ({ status, body });
const wrong = (status, type) => reply(status, { error: { message: type, type } });

/** `keys`: which space a key is bound to, or "" when it may name one. */
export function fakeMemory({ keys = {} } = {}) {
  const store = { memory: [], precious: [], notebook: [], log: [], keys, knowsExclude: true, knowsProofread: true, down: false };
  let clock = Date.parse("2026-12-28T10:00:00Z");
  store.now = () => new Date(clock += 1000).toISOString();
  store.add = (kind, namespace, row) => {
    const at = store.now();
    const made = { id: `${kind}_${store[kind].length + 1}`, namespace, created_at: at, updated_at: at, ...(kind === "memory" ? { type: "fact", tags: ["private-tag"], importance: 0.5 } : {}), ...row };
    store[kind].push(made);
    return made;
  };
  /** The answer to a request, or null when it is for something else. */
  store.answer = ({ method, url, body = {}, headers = {} }) => {
    const at = url.pathname.match(/^\/v1\/(memory|precious|notebook)(?:\/([^/]+))?$/);
    if (!at || (at[1] === "memory" && ["recall", "ingest"].includes(at[2]))) return null;
    const [, kind, rawId] = at;
    const id = rawId && decodeURIComponent(rawId);
    store.log.push({ method, kind, id, body, query: Object.fromEntries(url.searchParams) });
    if (store.down) return reply(503, {});
    const key = (headers.authorization ?? "").replace(/^Bearer /, "");
    if (!(key in store.keys)) return wrong(401, "authentication_error");
    const asked = body.namespace ?? url.searchParams.get("namespace");
    const namespace = store.keys[key] || asked || "default";
    if (kind === "memory" && headers["x-aelios-require-namespace"] && namespace !== asked) return wrong(409, "namespace_mismatch");
    const all = store[kind].filter((row) => row.namespace === namespace);
    // One left in the vector index alone is found by the search and nowhere else (Aelios src/memory/search.ts).
    const rows = all.filter((row) => row.backed !== false);
    if (kind === "memory" && id === "search") return reply(200, { data: all.map((row) => ({ backed: true, ...row })).filter((row) => row.content.includes(body.query) && body.types.includes(row.type)).slice(0, body.top_k), meta: { namespace } });
    if (!id && method === "GET") {
      const newest = rows.toSorted((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
      if (kind === "notebook") return reply(200, { data: newest.map(({ content, namespace: _space, ...row }) => ({ ...row, size: content.length })) });
      if (kind === "precious") return reply(200, { data: newest });
      const from = url.searchParams.get("cursor") ?? "~";
      const limit = Number(url.searchParams.get("limit"));
      const left = newest.filter((row) => row.updated_at < from && !(store.knowsExclude && row.type === url.searchParams.get("exclude_type")));
      const page = left.slice(0, limit);
      return reply(200, { data: page, namespace, ...(store.knowsProofread ? { supports_proofread: true } : {}), paging: { limit, cursor: left.length > limit ? page.at(-1).updated_at : null, has_more: left.length > limit } });
    }
    const row = rows.find((one) => one.id === id);
    if (!row) return wrong(404, "invalid_request_error");
    if (method === "GET") return reply(200, { data: row });
    if (method === "PATCH") {
      if (row.decision) return wrong(409, "scoped_decision_immutable");
      if (kind === "memory" && store.knowsProofread) {
        if (body.proofread && body.source_message_ids !== undefined) return wrong(400, "invalid_request_error");
        if (body.expected_updated_at !== undefined && body.expected_updated_at !== row.updated_at) return wrong(409, "memory_changed");
      }
      // Other words let go of the sources, unless they are only proofread (Aelios src/db/memories.ts).
      if (kind === "memory" && body.content.trim() !== row.content && !(store.knowsProofread && body.proofread)) row.source_message_ids = [];
      Object.assign(row, { content: body.content.trim(), updated_at: store.now() });
      return reply(200, { data: row });
    }
    const gone = store[kind].filter((one) => one === row || one.from === id);
    store[kind] = store[kind].filter((one) => !gone.includes(one));
    return reply(200, { data: { id, deleted: true, ...(kind === "memory" ? { withdrawn_memories: gone.filter((one) => one !== row).map((one) => one.id) } : {}) } });
  };
  return store;
}
