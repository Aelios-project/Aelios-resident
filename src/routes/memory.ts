import { JSON_MAX_BYTES, NO_STORE, type residentOf, tooLargeByHeader } from "./http";

type Agent = Awaited<ReturnType<typeof residentOf>>;

/** 长期记忆 (resident/memory-service.ts): the memories, precious moments and notebook in Aelios, correcting and deleting them. */
export async function handleMemory(request: Request, url: URL, agent: Agent): Promise<Response> {
  if (tooLargeByHeader(request, JSON_MAX_BYTES)) return Response.json({ error: "请求内容过大" }, { status: 413 });
  const query = url.searchParams;
  const body = (request.method === "POST" ? ((await request.json().catch(() => null)) ?? {}) : {}) as Record<string, unknown>;
  const answer = (said: object) => {
    if (!("error" in said)) return Response.json(said, { headers: NO_STORE });
    return Response.json({ error: said.error }, { status: "status" in said ? Number(said.status) : 400, headers: NO_STORE });
  };
  switch (`${request.method} ${url.pathname}`) {
    case "GET /web/memory": {
      const words = (query.get("q") ?? "").trim().slice(0, 200);
      return answer(words ? await agent.webMemorySearch(words) : await agent.webMemories(query.get("cursor") ?? ""));
    }
    case "GET /web/memory/precious":
      return answer(await agent.webMemoryAll("precious"));
    case "GET /web/memory/notebook":
      return answer(await agent.webMemoryAll("notebook"));
    case "GET /web/memory/page":
      return answer(await agent.webNotebookPage(query.get("id") ?? ""));
    // Which assistant of Aelios it is, when that is found instead of typed (resident/aelios-link-service.ts).
    case "GET /web/memory/link":
      return answer(await agent.webMemoryLink());
    case "POST /web/memory/link":
      return answer(await agent.webMemoryLink(String(body.slug ?? "")));
    case "POST /web/memory/save":
      return answer(await agent.webMemorySave({ kind: body.kind, id: body.id, text: body.text, seen: body.seen, proofread: body.proofread }));
    case "POST /web/memory/delete":
      return answer(await agent.webMemoryDelete(body.kind, body.id));
    default:
      return new Response("not found", { status: 404 });
  }
}
