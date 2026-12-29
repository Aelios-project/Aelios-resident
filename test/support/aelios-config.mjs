// Aelios' /api/gateway/config and /api/gateway/models as src/gateway/admin.ts and src/api/models.ts answer them, for its
// main key, and which models it has memory for (src/gateway/config.ts, isMainModel).

/** at.config: what is saved. at.asked: every request. at.wait: ms before a request is answered. at.lose: the next change is taken in but its answer is lost; at.drop: changes are not kept. at.refuse: why changes are turned down. at.reason: why there is no catalog. */
export function fakeAeliosConfig({ identities = [], modelList, catalog = [], chatgpt = [], wait = 0, reason = "", refuse = "" } = {}) {
  const at = { config: { version: 3, identities, settings: { DREAM_TIME_ZONE: "Asia/Shanghai" }, ...(modelList ? { modelList } : {}) }, asked: [], wait, lose: false, drop: false, refuse, down: false, reason };
  const matches = (pattern, value) => new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i").test(value);
  async function answer(method, path, body) {
    at.asked.push(`${method} ${path}`);
    const saved = structuredClone(at.config);
    if (at.wait) await new Promise((resolve) => setTimeout(resolve, at.wait));
    if (at.down) throw new Error("down");
    if (path === "/api/gateway/models") return { status: 200, body: { list: saved.modelList ?? [], models: at.reason ? [] : [...catalog].sort(), chatgpt, source: at.reason ? "unavailable" : "upstream", reason: at.reason } };
    if (method === "GET") return { status: 200, body: saved };
    // PATCH: a part that is sent replaces the whole part; an empty list is the same as none.
    const next = { ...saved, ...body };
    if (!next.modelList?.length) delete next.modelList;
    if (at.refuse) return { status: 400, body: { error: at.refuse } };
    if (next.identities.some((one) => one.models.length > 64)) return { status: 400, body: { error: "models must be an array of at most 64 model names" } };
    if ((next.modelList?.length ?? 0) > 300) return { status: 400, body: { error: "modelList: at most 300 models" } };
    if (!at.drop) at.config = next;
    if (at.lose) { at.lose = false; throw new Error("lost"); }
    return { status: 200, body: { ok: true, settings: next.settings, modelList: next.modelList ?? [] } };
  }
  const identity = (slug) => at.config.identities.find((one) => one.keys.includes("CHATBOX_API_KEY") && (!slug || one.slug === slug));
  /** Whether a chat on this model has memory for the assistant in the address. */
  const remembers = (slug, model) => Boolean(identity(slug)?.models.some((one) => matches(one, model) || matches(one, model.slice(model.lastIndexOf("/") + 1))));
  /** GET /v1/models: the saved list, or the whole catalog. */
  const listed = (slug) => (at.config.modelList ?? [...catalog, ...chatgpt]).map((id) => ({ id, object: "model", created: 0, owned_by: id.split("/")[0], ...(at.config.modelList ? { aelios: { main: remembers(slug, id) } } : {}) }));
  return { at, answer, remembers, listed };
}
