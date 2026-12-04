import { getAgentByName } from "agents";
import { JSON_MAX_BYTES, NO_STORE, tooLargeByHeader, type At, type WebCaller } from "./http";
import { residentList } from "./web-admin";

type ApplyTarget = { id: string; name: string; overwritten: boolean };

const bad = (error: string, status = 400) => Response.json({ error }, { status });

/**
 * One-time "apply to all residents" for the settings that opt in (WEB_FETCH_MODEL, and the Xiaohongshu
 * cookie). GET previews who would be overwritten; POST copies the source resident's saved value once.
 * The value itself never appears in a response. The cookie travels only between the Worker and the
 * residents' Durable Objects.
 */
export async function handleApplyAll(request: Request, env: Env, url: URL, who: WebCaller, at: At): Promise<Response> {
  if (who.via !== "web") return bad("用网页钥匙进门才能应用到全部住户", 403);
  if (request.method !== "GET" && request.method !== "POST") return new Response("method not allowed", { status: 405 });

  let key = "";
  let host = "";
  if (request.method === "GET") {
    key = (url.searchParams.get("key") ?? "").trim();
    host = (url.searchParams.get("host") ?? "").trim();
  } else {
    if (tooLargeByHeader(request, JSON_MAX_BYTES)) return bad("发的东西太大了", 413);
    const body = (await request.json().catch(() => ({}))) as { key?: unknown; host?: unknown };
    key = String(body.key ?? "").trim();
    host = String(body.host ?? "").trim();
  }
  if (Boolean(key) === Boolean(host)) return bad("要选一项设置");

  const source = await getAgentByName(env.RESIDENT, at.id);
  let copy: (residentId: string, dryRun: boolean) => Promise<{ overwritten: boolean } | { error: string }>;
  let what: { key: string } | { host: string };
  if (key) {
    const value = await source.webConfigForApplyAll(key);
    if ("error" in value) return bad(value.error);
    copy = async (id, dryRun) => (await getAgentByName(env.RESIDENT, id)).webApplyConfigFrom(key, value.value, dryRun, value.provider);
    what = { key };
  } else {
    const cookie = await source.webXhsCookieForApplyAll(host);
    if ("error" in cookie) return bad(cookie.error);
    copy = async (id, dryRun) => (await getAgentByName(env.RESIDENT, id)).webApplyXhsCookieFrom(cookie.host, cookie.cookie, dryRun);
    what = { host: cookie.host };
  }

  // Every target is checked first, so one that would refuse stops the copy before anything is written.
  const targets = (await residentList(env)).residents.filter((resident) => resident.id !== at.id);
  const residents: ApplyTarget[] = [];
  for (const target of targets) {
    const state = await copy(target.id, true);
    if ("error" in state) return bad(`${target.name}：${state.error}`);
    residents.push({ id: target.id, name: target.name, overwritten: state.overwritten });
  }
  if (request.method === "POST") {
    for (const target of targets) {
      const applied = await copy(target.id, false);
      if ("error" in applied) return bad(`${target.name}：${applied.error}`);
    }
  }
  return Response.json({ ...what, residents }, { headers: NO_STORE });
}
