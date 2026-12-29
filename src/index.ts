// The Worker in front of the resident:
//   POST /messengers/telegram/webhook   Telegram → secret check, allowlist, slash commands → the resident
//   GET|POST /messengers/wecom/webhook  WeCom: GET checks the address once; POST is a message, opened and checked by
//                                       the resident (wecom.ts) with the settings in effect
//   GET  /tg/setup?secret=…             points the bot's webhook here, for a TG_WEBHOOK_SECRET set in Cloudflare
//                                       (POST with the x-tg-setup-secret header works too, for scripts); over
//                                       https also makes the bot's menu button open the web page as a Mini App.
//                                       A bot token saved on the settings page is connected from there instead
//   /web/*                              the web page's API (same conversation as Telegram, the model, the persona,
//                                       the settings and the usage timeline), behind WEB_KEY, or inside Telegram behind signed
//                                       initData / a Mini App session and TG_ALLOWED (mini-app.ts); /web/search finds
//                                       words in the whole conversation (chat-search.ts); /web/groups and /web/group
//                                       are the group chats, the same on every resident's page (group.ts)
//   GET  /mcp/callback?code=…&state=…   where an MCP server's OAuth sign-in comes back to (mcp-servers.ts)
//   GET  /stickers/<key>                a sticker's picture for the web page (stickers.ts); the key is long and random
//   GET  /avatar/<key>                  the resident's avatar, put up on the web page (public, like a sticker)
//   GET  /manifest.webmanifest          the web page as an app for the home screen, with the resident's name and avatar
//                                       (/r/<id>/manifest.webmanifest: another resident's; each opens on /?r=<id>)
//   POST /runner/v1/pair|heartbeat|poll|receipt|progress|permission   the paired machine's runner (machine.ts, Aelios-desktop packages/runner/PROTOCOL.md):
//                                       pairing with a code from the settings page, then its own token as Bearer
//   POST /box/v1/pair, GET /box/v1/link   a box (acp-box/) pairing with a code, then dialing in on a WebSocket with its
//                                       own token (box-routes.ts, box-hub.ts); /web/boxes is its settings page
//   POST /tasks/<id>/progress|result    a GitHub Actions run or a cloud Claude Code session reporting on its task
//                                       (cloud-tasks.ts), with the task's one-time code in x-task-code
//   POST /tasks/<id>/hands              a GitHub Actions run asking for the GitHub token (code in x-task-code)
//   POST /tasks/<id>/model/chat/completions   its model calls, OpenAI format, the code as Bearer (hands-repo.ts)
//   POST /tasks/<id>/files?path=<path>  a file the run made for them, the bytes as the body (code in x-task-code)
//   everything else                     the web page itself (public/)
//
// More than one resident (residents.ts): every address above under /r/<id> is that resident's, the same as the
// default one's without it, and /r/<id> itself opens the web page on it (/?r=<id>). /web/residents lists, adds and
// deletes them.

import { getAgentByName } from "agents";
import { boxPublic } from "./box-routes";
import { MCP_CALLBACK_PATH, MCP_CLIENT_METADATA_PATH, mcpClientMetadata } from "./mcp-servers";
import { residentOfPath, residentPrefix } from "./residents";
import { TELEGRAM_WEBHOOK_PATH } from "./telegram";
import { handleSetup, handleWebhook, handleWecom, manifest, WECOM_PATH } from "./routes/channels";
import { AGENT_NAME, NO_STORE, residentOf, type At } from "./routes/http";
import { handleWeb } from "./routes/web";
import { switchingAnswer } from "./routes/switching";
import { handleHands, handleHandsFile, handlePublicAsset, handleRunner, handleTaskReport } from "./routes/workers";

export { ThinkMessengerStateAgent } from "@cloudflare/think/messengers";
export { Resident } from "./resident";
export { BoxHub } from "./box-hub";
export { TaskWorker } from "./task-worker";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    try {
      // Another resident's address: answered only for one on the list, as that resident's own address without /r/<id>.
      const { id, path } = residentOfPath(url.pathname);
      const at: At = { id, base: url.origin + residentPrefix(id) };
      if (id !== AGENT_NAME) {
        if (!(await (await getAgentByName(env.RESIDENT, AGENT_NAME)).residentKnown(id))) return new Response("not found", { status: 404 });
        // Its web page is the one page, opened on it; the hands' script is the one script.
        if (path === "/" && request.method === "GET") return Response.redirect(`${url.origin}/?r=${id}`, 302);
        if (path === "/hands.mjs" && request.method === "GET") return Response.redirect(`${url.origin}/hands.mjs`, 302);
        url.pathname = path;
      }
      if (url.pathname === TELEGRAM_WEBHOOK_PATH) return await handleWebhook(request, env, ctx, url, at);
      if (url.pathname === WECOM_PATH) return await handleWecom(request, env, url, at);
      if (url.pathname === "/tg/setup") return await handleSetup(request, env, url, at);
      if (url.pathname.startsWith("/web/")) return await handleWeb(request, env, url, at);
      if (url.pathname === MCP_CLIENT_METADATA_PATH && request.method === "GET" && url.protocol === "https:") {
        return Response.json(mcpClientMetadata(at.base));
      }
      if (url.pathname === "/manifest.webmanifest" && request.method === "GET") return await manifest(env, at);
      const avatar = url.pathname.match(/^\/avatar\/([0-9a-f]{32})$/);
      if (avatar && request.method === "GET") return await handlePublicAsset(env, at, "avatar", avatar[1]);
      const sticker = url.pathname.match(/^\/stickers\/([0-9a-f]{24})$/);
      if (sticker && request.method === "GET") return await handlePublicAsset(env, at, "sticker", sticker[1]);
      const runner = url.pathname.match(/^\/runner\/v1\/(pair|heartbeat|poll|receipt|progress|permission|file)$/);
      if (runner) return await handleRunner(request, env, at, runner[1] as "pair" | "heartbeat" | "poll" | "receipt" | "progress" | "permission" | "file");
      if (/^\/box\/v1\/(pair|link)$/.test(url.pathname)) return await boxPublic(request, env, at.id, url.pathname);
      const hands = url.pathname.match(/^\/tasks\/(t_[0-9a-f]{10})\/(hands|model\/chat\/completions)$/);
      if (hands && request.method === "POST") return await handleHands(request, env, at, hands[1], hands[2] === "hands");
      const handed = url.pathname.match(/^\/tasks\/(t_[0-9a-f]{10})\/files$/);
      if (handed && request.method === "POST") return await handleHandsFile(request, env, url, at, handed[1]);
      const report = url.pathname.match(/^\/tasks\/(t_[0-9a-f]{10})\/(progress|result)$/);
      if (report && request.method === "POST") return await handleTaskReport(request, env, at, report[1], report[2] as "progress" | "result");
      // The resident checks the state against the sign-in it started; anything else is not for it. Only the
      // address goes in, never the caller's headers: a WebSocket upgrade here would otherwise open a connection
      // to the resident, which streams the conversation to every connection it has.
      if (url.pathname === MCP_CALLBACK_PATH && request.method === "GET" && url.searchParams.has("state")) {
        return await (await residentOf(env, at)).fetch(new Request(request.url));
      }
      return new Response("not found", { status: 404 });
    } catch (error) {
      // Non-2xx makes Telegram redeliver; the messenger dedupes by message id.
      console.error("aelios-resident request failed", { path: url.pathname, error: String(error) });
      const switching = url.pathname.startsWith("/web/") ? switchingAnswer(error) : null;
      if (switching) return switching;
      return new Response("error", { status: 500, headers: url.pathname === "/tg/setup" ? NO_STORE : undefined });
    }
  }
} satisfies ExportedHandler<Env>;
