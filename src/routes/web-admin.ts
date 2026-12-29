import { getAgentByName } from "agents";
import { DEFAULT_RESIDENT, RESIDENTS_MAX } from "../residents";
import { runningOf } from "../self-update";
import { AGENT_NAME, AVATAR_UPLOAD_MAX, JSON_MAX_BYTES, NO_STORE, SAY_MAX_BYTES, privateFile, readBoundedBytes, tooLargeByHeader, type At, type WebCaller } from "./http";

/** Every resident for the sidebar, the default one first while it is on the list: its id, name, avatar and when it last said something. */
export async function residentList(env: Env): Promise<{ residents: { id: string; name: string; avatar: string | null; saidAt: number }[]; max: number }> {
  const ids = await (await getAgentByName(env.RESIDENT, AGENT_NAME)).residentIds();
  const residents = await Promise.all(
    ids.map(async (id) => {
      const agent = await getAgentByName(env.RESIDENT, id);
      const [identity, saidAt] = await Promise.all([agent.webIdentity(), agent.saidAt()]);
      return { ...identity, saidAt };
    })
  );
  return { residents, max: RESIDENTS_MAX };
}

/**
 * The residents (residents.ts): listed, added (with a name to start with) and deleted, with the web door key only.
 * The list is the default resident's, whichever resident's page asks.
 */
export async function handleResidents(request: Request, env: Env, url: URL, who: WebCaller): Promise<Response> {
  if (who.via !== "web") return Response.json({ error: "请使用网页密钥登录后管理住户" }, { status: 403 });
  if (request.method === "POST") {
    if (tooLargeByHeader(request, JSON_MAX_BYTES)) return Response.json({ error: "请求内容过大" }, { status: 413 });
    const body = (await request.json().catch(() => ({}))) as { id?: unknown; name?: unknown };
    const id = String(body.id ?? "").trim();
    const first = await getAgentByName(env.RESIDENT, AGENT_NAME);
    if (url.pathname === "/web/residents/remove") {
      const removed = await first.residentRemove(id);
      if ("error" in removed) return Response.json({ error: removed.error }, { status: removed.status });
    } else if (url.pathname === "/web/residents") {
      const name = String(body.name ?? "").trim();
      if (name.length > 20) return Response.json({ error: "名称最多 20 个字" }, { status: 400 });
      const added = await first.residentAdd(id);
      if ("error" in added) return Response.json(added, { status: 400 });
      const made = await getAgentByName(env.RESIDENT, id);
      if (name) await made.webSetConfig("RESIDENT_NAME", name);
      // The first one, back on the list, is as it was. For a new one: the house's Aelios, and an assistant of its own there.
      if (id !== DEFAULT_RESIDENT) await made.aeliosJoin().catch((error) => console.error("aelios: new resident not connected", { error: String(error) }));
    } else return new Response("not found", { status: 404 });
  } else if (request.method !== "GET" || url.pathname !== "/web/residents") {
    return new Response("method not allowed", { status: 405 });
  }
  return Response.json(await residentList(env), { headers: NO_STORE });
}

/** Group chats (group.ts): the same whichever resident's page asks, since they live in the default resident. */
export async function handleGroup(request: Request, env: Env, url: URL): Promise<Response> {
  const room = await getAgentByName(env.RESIDENT, AGENT_NAME);
  const answer = (data: object) => Response.json(data, { status: "error" in data ? 400 : 200, headers: NO_STORE });
  if (request.method === "GET" && url.pathname === "/web/groups") return answer(await room.webGroups());
  const id = url.searchParams.get("g") ?? "";
  if (request.method === "GET" && url.pathname === "/web/group") {
    const at = (key: string) => (url.searchParams.has(key) && Number.isSafeInteger(Number(url.searchParams.get(key))) ? Number(url.searchParams.get(key)) : null);
    return answer(await room.webGroup(id, at("after"), at("before")));
  }
  if (request.method === "GET" && url.pathname === "/web/group/picture") {
    const file = await room.groupPicture(id, Number(url.searchParams.get("seq")), Number(url.searchParams.get("n") ?? 0));
    if (!file) return new Response("not found", { status: 404 });
    return new Response(file.bytes, { headers: privateFile(file.type) });
  }
  if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
  // The icon comes as it is, like the avatar: a square the page has made small.
  if (url.pathname === "/web/group/icon") {
    const bytes = await readBoundedBytes(request, AVATAR_UPLOAD_MAX);
    if (!bytes) return Response.json({ error: "图标文件过大" }, { status: 413 });
    return answer(await room.webGroupIcon(id, bytes));
  }
  // A message can carry pictures, as in the chat.
  if (tooLargeByHeader(request, url.pathname === "/web/group/say" ? SAY_MAX_BYTES : JSON_MAX_BYTES)) {
    return Response.json({ error: "请求内容过大" }, { status: 413 });
  }
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  if (url.pathname === "/web/groups") return answer(await room.webGroupCreate(body));
  if (url.pathname === "/web/group/say") return answer(await room.webGroupSay(id, body));
  if (url.pathname === "/web/group/icon/remove") return answer(await room.webGroupIconRemove(id));
  if (url.pathname === "/web/group/stop") return answer(await room.webGroupStop(id));
  if (url.pathname === "/web/group/config") return answer(await room.webGroupConfig(id, body));
  if (url.pathname === "/web/group/remove") return answer(await room.webGroupRemove(id));
  return new Response("not found", { status: 404 });
}

/**
 * Updating the Worker itself from a signed release (self-update.ts), with the web door key only: the token kept for it
 * can replace the Worker. The same for every resident's page, since it lives in the first resident.
 *   GET  /web/update          the update card (?fresh=1 checks the newest release again); `aelios` is how Aelios' own
 *                             update stands, null when it cannot be updated from here (aelios-admin.ts), and
 *                             `asking` that a slow Aelios is still being asked: what is there is from before
 *   POST /web/update/connect  { token }: keep a Cloudflare token once it finds this Worker, and give it to
 *                             Aelios if it has none that works
 *   POST /web/update/start    install the newest release in the background, Aelios' first
 *   POST /web/update/forget   drop the token kept here
 */
export async function handleUpdate(request: Request, env: Env, url: URL, who: WebCaller): Promise<Response> {
  if (who.via !== "web") return Response.json({ error: "请使用网页密钥登录后更新" }, { status: 403 });
  const first = await getAgentByName(env.RESIDENT, AGENT_NAME);
  const running = runningOf(env);
  if (request.method === "GET" && url.pathname === "/web/update") {
    return Response.json(await first.updateInfo(running, url.searchParams.get("fresh") === "1"), { headers: NO_STORE });
  }
  if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
  if (tooLargeByHeader(request, JSON_MAX_BYTES)) return Response.json({ error: "请求内容过大" }, { status: 413 });
  const body = (await request.json().catch(() => ({}))) as { token?: unknown };
  let done: { error?: string; aelios?: string } = {};
  if (url.pathname === "/web/update/connect") done = await first.updateConnect(running, String(body.token ?? ""));
  else if (url.pathname === "/web/update/start") done = await first.updateStart(running);
  else if (url.pathname === "/web/update/forget") done = await first.updateForget(running);
  else return new Response("not found", { status: 404 });
  if (done.error) return Response.json({ error: done.error }, { status: 400 });
  const info = await first.updateInfo(running, false, Boolean(done.aelios));
  if (done.aelios && info.aelios) info.aelios.error = done.aelios;
  return Response.json(info, { headers: NO_STORE });
}
