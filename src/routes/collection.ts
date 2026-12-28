import { collectRef } from "../resident/collection-service";
import { JSON_MAX_BYTES, NO_STORE, type residentOf, tooLargeByHeader } from "./http";

/** 收藏 (resident/collection-service.ts): what is kept, whether this one is, keeping it, letting it go, its file. */
export async function handleCollection(request: Request, url: URL, agent: Awaited<ReturnType<typeof residentOf>>): Promise<Response> {
  if (tooLargeByHeader(request, JSON_MAX_BYTES)) return Response.json({ error: "请求内容过大" }, { status: 413 });
  const query = Object.fromEntries(url.searchParams);
  const answer = (body: object) => Response.json(body, { status: "error" in body ? 400 : 200, headers: NO_STORE });
  switch (`${request.method} ${url.pathname}`) {
    case "GET /web/collection": {
      const offset = Number(query.offset);
      return answer(await agent.webCollection(Number.isSafeInteger(offset) && offset > 0 ? offset : 0));
    }
    case "GET /web/collection/state": {
      const ref = collectRef(query);
      return answer(ref ? await agent.webCollectState(ref) : { error: "缺少要收藏的内容" });
    }
    case "POST /web/collection/keep": {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const ref = collectRef(body);
      return answer(ref ? await agent.webCollect(ref, { date: body.date, small: body.small, name: body.name }) : { error: "缺少要收藏的内容" });
    }
    case "POST /web/collection/let-go": {
      const body = (await request.json().catch(() => ({}))) as { item?: unknown };
      return answer(await agent.webLetGo(String(body.item ?? "")));
    }
    case "GET /web/collection/file": {
      const file = await agent.webCollectedFile(query.item ?? "");
      if (!file) return new Response("not found", { status: 404 });
      return new Response(file, { headers: { "content-type": "application/octet-stream", "content-disposition": "attachment",
        "content-security-policy": "sandbox", "x-content-type-options": "nosniff", ...NO_STORE } });
    }
    default:
      return new Response("not found", { status: 404 });
  }
}
