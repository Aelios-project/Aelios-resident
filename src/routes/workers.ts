import { REPORT_MAX_BYTES, THREAD_FILE_MAX } from "../cloud-tasks";
import { machineReply, readMachineJson } from "../machine";
import { NO_STORE, readBoundedBytes, readBoundedText, residentOf, type At } from "./http";

// A model call from the hands carries the whole run so far: 30 steps of bounded tool output fit well under this.
const HANDS_MODEL_MAX_BYTES = 4 * 1024 * 1024;

/** The paired machine's runner: JSON bodies of at most 16 KB, its own token as Bearer (pairing: a code instead). */
export async function handleRunner(request: Request, env: Env, at: At, action: "pair" | "heartbeat" | "poll" | "receipt" | "progress" | "permission" | "file"): Promise<Response> {
  if (request.method !== "POST") return Response.json({ error: "method not allowed" }, { status: 405 });
  const parsed = await machineReply(() => readMachineJson(request));
  const answer = (result: { status: number; body: unknown }) => Response.json(result.body, { status: result.status, headers: NO_STORE });
  if (parsed.status !== 200) return answer(parsed);
  const agent = await residentOf(env, at);
  if (action === "pair") return answer(await agent.machineRegister(parsed.body, false));
  const bearer = (request.headers.get("authorization") ?? "").match(/^Bearer (\S+)$/)?.[1] ?? "";
  return answer(await agent.machineRequest(bearer, action, parsed.body));
}

/** A task run's token request or model call. The latter uses an OpenAI-shaped error body. */
export async function handleHands(request: Request, env: Env, at: At, id: string, tokenRequest: boolean): Promise<Response> {
  const agent = await residentOf(env, at);
  if (tokenRequest) {
    const answer = await agent.handsToken(id, request.headers.get("x-task-code") ?? "");
    return Response.json(answer.body, { status: answer.status, headers: NO_STORE });
  }
  const text = await readBoundedText(request, HANDS_MODEL_MAX_BYTES);
  if (text === null) return Response.json({ error: { message: "too large" } }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: { message: "the body must be JSON" } }, { status: 400 });
  }
  const code = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const answer = await agent.handsModel(id, code, body);
  return new Response(answer.json, { status: answer.status, headers: { "content-type": "application/json" } });
}

/** A file the run made for them, kept with the thread's files on the web page. */
export async function handleHandsFile(request: Request, env: Env, url: URL, at: At, id: string): Promise<Response> {
  const bytes = await readBoundedBytes(request, THREAD_FILE_MAX);
  if (!bytes) return Response.json({ error: "too large" }, { status: 413 });
  const agent = await residentOf(env, at);
  const answer = await agent.handsFile(id, request.headers.get("x-task-code") ?? "", url.searchParams.get("path") ?? "", bytes);
  return Response.json(answer.body, { status: answer.status });
}

export async function handleTaskReport(request: Request, env: Env, at: At, id: string, kind: "progress" | "result"): Promise<Response> {
  const text = await readBoundedText(request, REPORT_MAX_BYTES);
  if (text === null) return Response.json({ error: "too large" }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "the body must be JSON" }, { status: 400 });
  }
  const agent = await residentOf(env, at);
  const answer = await agent.taskReport(id, request.headers.get("x-task-code") ?? "", kind, body);
  return Response.json(answer.body, { status: answer.status });
}

export async function handlePublicAsset(env: Env, at: At, kind: "avatar" | "sticker", key: string): Promise<Response> {
  const agent = await residentOf(env, at);
  const file = kind === "avatar" ? await agent.avatarFile(key) : await agent.stickerFile(key);
  if (!file) return new Response("not found", { status: 404 });
  return new Response(file.bytes, {
    headers: { "content-type": file.type, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" }
  });
}
