import type { WorksInput } from "../resident/works-web";
import { SAVE_TOTAL_BYTES, WORK_MAX_BYTES } from "../works";
import { NO_STORE, readBoundedBytes, type residentOf, tooLargeByHeader } from "./http";
import { slowAnswer } from "./slow-answer";

// Saves come as JSON inside JSON, where every quote takes two more characters.
const BODY_MAX_BYTES = 4 * SAVE_TOTAL_BYTES;

/** The playground's works (resident/works-web.ts). A page to keep comes as it is, with its name in the address. */
export async function handleWorks(request: Request, url: URL, agent: Awaited<ReturnType<typeof residentOf>>): Promise<Response> {
  const action = `${request.method} ${url.pathname.slice("/web/works/".length) || "list"}`;
  let input: WorksInput = Object.fromEntries(url.searchParams);
  if (request.method === "POST") {
    if (/^text\/html\b/i.test(request.headers.get("content-type") ?? "")) {
      const bytes = await readBoundedBytes(request, WORK_MAX_BYTES);
      if (!bytes) return Response.json({ error: `玩法文件最多 ${WORK_MAX_BYTES / 1024 / 1024} MB` }, { status: 413 });
      try {
        input = { ...input, fresh: input.fresh === "1", html: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes) };
      } catch {
        return Response.json({ error: "文件不是 UTF-8 文本" }, { status: 400 });
      }
    } else {
      if (tooLargeByHeader(request, BODY_MAX_BYTES)) return Response.json({ error: "请求内容过大" }, { status: 413 });
      input = await request.json<WorksInput>().catch(() => ({}));
    }
  }
  // The model may think for a minute. A refusal goes with the status it was given: the page reads its code only when that is 200.
  if (action === "POST play") {
    let given = 200;
    const answer = agent.webWorks(action, input).then(({ status, text }) => { given = status; return JSON.parse(text) as object; });
    return slowAnswer(answer, { statusOf: () => given });
  }
  const { status, text } = await agent.webWorks(action, input);
  // A page's source is only ever downloaded from here: it is somebody's code and must not run on this address.
  if (action === "GET source" && status === 200) {
    return new Response(text, { headers: { "content-type": "application/octet-stream", "content-disposition": "attachment", "content-security-policy": "sandbox", "x-content-type-options": "nosniff", ...NO_STORE } });
  }
  return new Response(text, { status, headers: { "content-type": "application/json", ...NO_STORE } });
}
