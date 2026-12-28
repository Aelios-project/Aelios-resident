import { collectRef } from "../resident/collection-service";
import { JSON_MAX_BYTES, NO_STORE, type residentOf, tooLargeByHeader } from "./http";

type Agent = Awaited<ReturnType<typeof residentOf>>;

/** 收藏 (resident/collection-service.ts): what is kept, whether this one is, keeping it, letting it go, its file. */
export async function handleCollection(request: Request, url: URL, agent: Agent): Promise<Response> {
  if (tooLargeByHeader(request, JSON_MAX_BYTES)) return Response.json({ error: "请求内容过大" }, { status: 413 });
  const query = Object.fromEntries(url.searchParams);
  const body = (request.method === "POST" ? await request.json().catch(() => ({})) : {}) as Record<string, unknown>;
  const answer = (said: object) => Response.json(said, { status: "error" in said ? 400 : 200, headers: NO_STORE });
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
      const ref = collectRef(body);
      return answer(ref ? await agent.webCollect(ref, { date: body.date, small: body.small, name: body.name }) : { error: "缺少要收藏的内容" });
    }
    case "POST /web/collection/small":
      return answer(await agent.webCollectSmall(String(body.item ?? ""), { thumb: body.thumb, width: body.width, height: body.height }));
    case "POST /web/collection/let-go":
      return answer(await agent.webLetGo(String(body.item ?? "")));
    case "GET /web/collection/ticket":
      return answer(await agent.webCollectedTicket(query.item ?? ""));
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

/** Shown in the page as they are; anything else is only downloaded, so nothing in it runs under this address. */
const SHOWN = /^(?:image|video|audio)\/[a-z0-9.+-]+$/;
const PASSED = ["content-length", "content-range", "accept-ranges", "etag", "content-disposition"];

/**
 * GET /web/collection/open?item=&ticket=: a kept file as an <img>, a <video> or a download reads it, piece by piece.
 * They cannot send the web key: the ticket, which Aelios gave for this one file and checks itself, is what lets them in.
 */
export async function openCollected(request: Request, url: URL, agentOf: () => Promise<Agent>): Promise<Response> {
  const item = url.searchParams.get("item") ?? "";
  const ticket = url.searchParams.get("ticket") ?? "";
  // Anyone can call this address: the resident is not woken for what cannot be a ticket.
  const looksRight = request.method === "GET" && /^col_[0-9a-f]{32}$/.test(item) && /^[0-9a-f]{64}$/.test(ticket);
  const aelios = looksRight ? await (await agentOf()).aeliosUrl() : null;
  if (!aelios) return new Response("not found", { status: 404 });
  const download = url.searchParams.get("download") === "1" ? "&download=1" : "";
  const asked = new Headers();
  for (const name of ["range", "if-none-match"]) if (request.headers.has(name)) asked.set(name, request.headers.get(name)!);
  const file = await fetch(`${aelios}/v1/collection/${item}/file?ticket=${ticket}${download}`, { headers: asked, redirect: "manual" }).catch(() => null);
  if (!file || ![200, 206, 304, 416].includes(file.status)) {
    await file?.body?.cancel();
    return new Response("not found", { status: file?.status === 403 ? 403 : 404 });
  }
  const type = file.headers.get("content-type") ?? "";
  const headers = new Headers({ "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'", "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer", "cache-control": "private, max-age=3600" });
  for (const name of PASSED) if (file.headers.has(name)) headers.set(name, file.headers.get(name)!);
  if (SHOWN.test(type)) headers.set("content-type", type);
  else {
    headers.set("content-type", "application/octet-stream");
    if (!headers.get("content-disposition")?.startsWith("attachment")) headers.set("content-disposition", "attachment");
  }
  return new Response(file.body, { status: file.status, headers });
}
