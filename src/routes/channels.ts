import { commandOf, isAllowed, type TelegramUpdate } from "../telegram";
import { WECOM_WEBHOOK_PATH } from "../wecom";
import { AGENT_NAME, NO_STORE, readBoundedText, residentOf, type At } from "./http";

export const WECOM_PATH = WECOM_WEBHOOK_PATH;
// A WeCom push is a few kilobytes of XML.
const WECOM_MAX_BYTES = 64 * 1024;

/** What makes the web page an app to put on the home screen: its name and icon follow the resident's, and another
 *  resident's is an app of its own that opens on it. The avatar is the only icon when there is one: its type is
 *  written out (Chrome will not install with an icon it cannot tell the type of), and it is maskable too, so
 *  Android fills its round icon with the picture rather than with the stock one. */
export async function manifest(env: Env, at: At): Promise<Response> {
  // The bare address is the first resident on the list: the default one, unless it was taken off.
  const first = at.id === AGENT_NAME ? ((await (await residentOf(env, at)).residentIds())[0] ?? at.id) : at.id;
  const agent = await residentOf(env, { ...at, id: first });
  const [{ name, avatar }, type] = await Promise.all([agent.webIdentity(), agent.avatarType()]);
  // The first resident's app keeps the id it was installed with, but opens on it too: a bare "/" would open on
  // whichever resident this browser had last.
  const start = `/?r=${first}`;
  const icons = avatar && type ? [{ src: avatar, sizes: "512x512", type, purpose: "any maskable" }] : [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" }
  ];
  return Response.json(
    { id: at.id === AGENT_NAME ? "/" : start, name, short_name: name, start_url: start, scope: "/", display: "standalone", background_color: "#070a16", theme_color: "#070a16", icons },
    { headers: { "content-type": "application/manifest+json", "cache-control": "no-cache" } }
  );
}

export async function handleWebhook(request: Request, env: Env, ctx: ExecutionContext, url: URL, at: At): Promise<Response> {
  if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
  const got = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!got) return new Response("unauthorized", { status: 401 });
  // The token and the webhook secret can be on the settings page, so the resident checks them.
  const agent = await residentOf(env, at);
  if (!(await agent.telegramGate(got))) return new Response("unauthorized", { status: 401 });

  const body = await request.text();
  let update: TelegramUpdate;
  try {
    update = JSON.parse(body);
  } catch {
    return new Response("bad request", { status: 400 });
  }
  const message = update.message;
  const chatId = message?.chat?.id;
  // Anything that is not a private message from a person is acknowledged and dropped.
  if (!message || chatId == null || message.from?.is_bot || message.chat?.type !== "private") {
    return new Response("ok");
  }
  // TG_ALLOWED can be set on the settings page, so the resident says what is in effect.
  if (!isAllowed(await agent.telegramAllowed(), String(chatId), message.from?.username)) {
    // No reply, so strangers cannot probe the bot. The log line shows what to put in TG_ALLOWED.
    console.log("tg: dropped message from a chat not in TG_ALLOWED", { chatId, username: message.from?.username });
    return new Response("ok");
  }

  const command = commandOf(message.text);
  if (command) {
    // The Think messenger ignores slash commands; the Worker answers them without a model turn.
    const messageId = message.message_id != null ? String(message.message_id) : update.update_id != null ? `u:${update.update_id}` : undefined;
    ctx.waitUntil(agent.telegramCommand(command, String(chatId), messageId).catch((error) => console.error("tg: command failed", { command, error: String(error) })));
    return new Response("ok");
  }
  await agent.clearNewWindowConfirm();
  return agent.fetch(new Request(url.href, { method: "POST", headers: request.headers, body }));
}

/** WeCom: its address check (GET) answered by the resident, a message (POST) handed to it as it came. */
export async function handleWecom(request: Request, env: Env, url: URL, at: At): Promise<Response> {
  const agent = await residentOf(env, at);
  if (request.method === "GET") {
    const answer = await agent.wecomVerify(url.search);
    return new Response(answer.body, { status: answer.status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }
  if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
  const body = await readBoundedText(request, WECOM_MAX_BYTES);
  if (body === null) return new Response("too large", { status: 413 });
  // Only the address and the body go in, never the caller's other headers.
  return agent.fetch(new Request(url.href, { method: "POST", headers: { "content-type": "text/xml" }, body }));
}

export async function handleSetup(request: Request, env: Env, url: URL, at: At): Promise<Response> {
  const headers = NO_STORE;
  if (request.method !== "GET" && request.method !== "POST") {
    return new Response("method not allowed", { status: 405, headers: { ...headers, allow: "GET, POST" } });
  }
  // Opened in a browser the secret is in the address; a script can send it as a header instead.
  const given = request.headers.get("x-tg-setup-secret") ?? url.searchParams.get("secret") ?? "";
  const answer = await (await residentOf(env, at)).telegramSetup(given, at.base);
  return new Response(answer.text, { status: answer.status, headers: { ...headers, "content-type": answer.json ? "application/json" : "text/plain; charset=utf-8" } });
}
