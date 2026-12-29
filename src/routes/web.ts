import { boxWeb } from "../box-routes";
import { stopRequestId } from "../chat-stop";
import { THREAD_ID } from "../cloud-tasks";
import { issueSession } from "../mini-app";
import { MAX_ZIP_BYTES } from "../stickers";
import { detectTurnComplete, SMART_TURN_MAX_BYTES } from "../voice";
import { AUDIO_EXTENSIONS, AVATAR_UPLOAD_MAX, JSON_MAX_BYTES, NO_STORE, SAY_MAX_BYTES, WALLPAPER_MAX, privateFile, readBoundedBytes, residentOf, tooLargeByHeader, webCaller, type At } from "./http";
import { handleGroup, handleResidents, handleUpdate } from "./web-admin";
import { handleApplyAll } from "./apply-all";
import { slowAnswer } from "./slow-answer";
import { handleCollection, openCollected } from "./collection";
import { handleMemory } from "./memory";
import { handleWorks } from "./works";

export async function handleWeb(request: Request, env: Env, url: URL, at: At): Promise<Response> {
  // Its ticket lets it in (routes/collection.ts): an <img>, a <video> or a download cannot send the web key.
  if (url.pathname === "/web/collection/open") return openCollected(request, url, () => residentOf(env, at));
  const who = await webCaller(env, request, at);
  if (!who) return new Response("unauthorized", { status: 401 });
  if (url.pathname === "/web/residents/apply-all") return handleApplyAll(request, env, url, who, at);
  if (url.pathname === "/web/residents" || url.pathname === "/web/residents/remove") return handleResidents(request, env, url, who);
  if (url.pathname === "/web/groups" || url.pathname === "/web/group" || url.pathname.startsWith("/web/group/")) return handleGroup(request, env, url);
  if (url.pathname === "/web/update" || url.pathname.startsWith("/web/update/")) return handleUpdate(request, env, url, who);
  if (url.pathname === "/web/session") {
    // Only the Mini App gets sessions; WEB_KEY is used as it is.
    if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
    if (who.via !== "telegram") return new Response("the Mini App way in only", { status: 400 });
    const { user, auth } = who.caller;
    const agent = await residentOf(env, at);
    const session = await issueSession(await agent.telegramToken(), user, auth);
    return Response.json(
      { ...session, user: { id: user.id, username: user.username ?? null, first_name: user.first_name ?? null } },
      { headers: NO_STORE }
    );
  }
  if (request.method === "POST" && url.pathname === "/web/call/turn") {
    const fallback = () => Response.json({ fallback: true }, { headers: NO_STORE });
    if (!env.AI || tooLargeByHeader(request, Math.ceil(SMART_TURN_MAX_BYTES / 3) * 4 + 64)) return fallback();
    const input = await request.json<{ data?: unknown }>().catch(() => null);
    const data = input?.data;
    if (typeof data !== "string" || data.length > Math.ceil(SMART_TURN_MAX_BYTES / 3) * 4) return fallback();
    let wav: Uint8Array;
    try {
      wav = Uint8Array.from(atob(data), char => char.charCodeAt(0));
    } catch {
      return fallback();
    }
    const result = await detectTurnComplete(env.AI, wav);
    return result ? Response.json(result, { headers: NO_STORE }) : fallback();
  }
  const agent = await residentOf(env, at);
  if (url.pathname === "/web/collection" || url.pathname.startsWith("/web/collection/")) return handleCollection(request, url, agent);
  if (url.pathname === "/web/memory" || url.pathname.startsWith("/web/memory/")) return handleMemory(request, url, agent);
  if (url.pathname === "/web/works" || url.pathname.startsWith("/web/works/")) return handleWorks(request, url, agent);
  // A sticker pack's zip comes as it is, its file name in ?name=.
  if (url.pathname === "/web/stickers/import" && request.method === "POST" && !/json/.test(request.headers.get("content-type") ?? "")) {
    if (tooLargeByHeader(request, MAX_ZIP_BYTES)) return Response.json({ error: `ZIP 文件最多 ${MAX_ZIP_BYTES / 1024 / 1024} MB` }, { status: 413 });
    const bytes = new Uint8Array(await request.arrayBuffer());
    const saved = await agent.webImportStickerZip(bytes, (url.searchParams.get("name") ?? "").replace(/\.zip$/i, ""));
    return Response.json(saved, { status: "error" in saved ? 400 : 200 });
  }
  // The avatar comes as it is: a square the page has made small.
  if (url.pathname === "/web/avatar" && request.method === "POST") {
    const bytes = await readBoundedBytes(request, AVATAR_UPLOAD_MAX);
    if (!bytes) return Response.json({ error: "头像文件过大" }, { status: 413 });
    const saved = await agent.webSetAvatar(bytes);
    return Response.json(saved, { status: "error" in saved ? 400 : 200 });
  }
  // So does the wallpaper: a picture the page has made small.
  if (url.pathname === "/web/wallpaper" && request.method === "POST") {
    const bytes = await readBoundedBytes(request, WALLPAPER_MAX);
    if (!bytes) return Response.json({ error: `壁纸最多 ${WALLPAPER_MAX / 1024 / 1024} MB` }, { status: 413 });
    const saved = await agent.webSetWallpaper(bytes);
    return Response.json(saved, { status: "error" in saved ? 400 : 200 });
  }
  // A message can carry pictures and a voice message, in base64: larger than the other calls, but not without end.
  if (tooLargeByHeader(request, url.pathname === "/web/say" || url.pathname === "/web/thread/say" ? SAY_MAX_BYTES : JSON_MAX_BYTES)) {
    return Response.json({ error: "请求内容过大" }, { status: 413 });
  }
  const body =
    request.method === "POST"
      ? ((await request.json().catch(() =>
          url.pathname === "/web/stop" || url.pathname === "/web/call/answer" || url.pathname === "/web/call/decline" ? null : {}
        )) as {
          text?: string;
          key?: string;
          provider?: string;
          name?: string;
          url?: string;
          id?: string;
          residentId?: unknown;
          clientId?: unknown;
          on?: boolean;
          when?: string;
          emoji?: string;
          site?: string;
          host?: string;
          pictures?: { data?: string }[];
          files?: { name?: string; data?: string }[];
          voice?: { data?: string; transcript?: unknown; sttMode?: unknown };
          callTiming?: unknown;
          call?: boolean;
          sticker?: string;
          quote?: string;
          game?: string;
          again?: boolean;
          requestId?: unknown;
          subscription?: unknown;
          token?: unknown;
          previousToken?: unknown;
          document?: unknown;
          revision?: unknown;
          selection?: unknown;
          endpoint?: string;
          execution?: string;
          template?: string;
          model?: string;
          machineModel?: unknown;
          family?: unknown;
          label?: string;
          runnerId?: string;
          plug?: string;
          all?: boolean;
          item?: string;
          allow?: boolean;
          manifest?: unknown;
          repo?: string;
          commit?: string;
          path?: string;
          keep?: string[];
          css?: string;
        })
      : {};
  switch (`${request.method} ${url.pathname}`) {
    case "GET /web/check": {
      const found = await agent.webCheck(at.base);
      if ("open" in found) return Response.json({ error: "住户不存在", open: found.open }, { status: 404 });
      return Response.json({ ok: true, via: who.via, ...found });
    }
    case "GET /web/messages":
      // ?since=<version>: { same } while nothing has changed, without reading the conversation.
      return Response.json(await agent.webLook(url.searchParams.get("since")), { headers: NO_STORE });
    case "GET /web/search": {
      // ?q=<words>, and ?before=<where the last page stopped> for the next page (chat-search.ts).
      const before = Number(url.searchParams.get("before"));
      const found = await agent.webChatSearch(url.searchParams.get("q") ?? "", Number.isSafeInteger(before) && before > 0 ? before : undefined);
      return Response.json(found, { status: "error" in found ? 400 : 200, headers: NO_STORE });
    }
    case "GET /web/search/around": {
      const around = await agent.webChatAround(url.searchParams.get("id") ?? "");
      return Response.json(around, { status: "error" in around ? 404 : 200, headers: NO_STORE });
    }
    case "POST /web/say": {
      await agent.noteOrigin(at.base);
      const said = await agent.webSay({
        text: String(body.text ?? ""),
        ...(Array.isArray(body.pictures) ? { pictures: body.pictures.map((picture) => ({ data: String(picture?.data ?? "") })) } : {}),
        ...(Array.isArray(body.files) ? { files: body.files.map((file) => ({ name: String(file?.name ?? ""), data: String(file?.data ?? "") })) } : {}),
        ...(body.voice ? { voice: { data: String(body.voice.data ?? ""), transcript: body.voice.transcript, sttMode: body.voice.sttMode } } : {}),
        ...(body.voice && body.call === true ? { call: true, callTiming: body.callTiming } : {}),
        ...(body.sticker ? { sticker: String(body.sticker) } : {}),
        ...(body.quote ? { quote: String(body.quote) } : {}),
        ...(body.game ? { game: String(body.game) } : {})
      });
      return Response.json(said, { status: "error" in said ? 400 : 200 });
    }
    case "POST /web/stop": {
      const input = stopRequestId(body);
      if ("error" in input) return Response.json(input, { status: 400 });
      const stopped = await agent.webStop(input.requestId);
      return Response.json(stopped, { status: "error" in stopped ? 409 : 200, headers: NO_STORE });
    }
    case "POST /web/voice/realtime-token": {
      const token = await agent.webRealtimeSttToken();
      return Response.json(token, { status: "error" in token ? 503 : 200, headers: NO_STORE });
    }
    case "GET /web/call/events": {
      const stream = await agent.webCallEvents(url.searchParams.get("callId") ?? "");
      if (!stream) return Response.json({ error: "通话编号无效" }, { status: 400, headers: NO_STORE });
      const disconnect = () => { void stream.cancel().catch(() => {}); };
      if (request.signal.aborted) disconnect();
      else request.signal.addEventListener("abort", disconnect, { once: true });
      return new Response(stream, { headers: { ...NO_STORE, "content-type": "text/event-stream; charset=utf-8", "x-accel-buffering": "no" } });
    }
    case "POST /web/call/timing": {
      const timing = await agent.webCallTiming(body);
      return Response.json(timing, { status: "error" in timing ? 400 : 200, headers: NO_STORE });
    }
    case "POST /web/call/answer": {
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return Response.json({ error: "请求格式错误" }, { status: 400, headers: NO_STORE });
      }
      await agent.noteOrigin(at.base);
      const answered = await agent.webAnswerProactiveCall({ id: body.id, residentId: body.residentId, clientId: body.clientId });
      const status = "status" in answered ? (answered.status === "stale" ? 409 : 200) : 400;
      return Response.json(answered, { status, headers: NO_STORE });
    }
    case "POST /web/call/decline": {
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return Response.json({ error: "请求格式错误" }, { status: 400, headers: NO_STORE });
      }
      await agent.noteOrigin(at.base);
      const declined = await agent.webDeclineProactiveCall({ id: body.id, residentId: body.residentId, clientId: body.clientId });
      const status = "status" in declined ? (declined.status === "stale" ? 409 : 200) : 400;
      return Response.json(declined, { status, headers: NO_STORE });
    }
    case "POST /web/take-back": {
      // Its latest reply deleted, or with again: true answered anew (take-back.ts).
      await agent.noteOrigin(at.base);
      const taken = await agent.webTakeBack(String(body.id ?? ""), body.again === true);
      return Response.json(taken, { status: "error" in taken ? 400 : 200 });
    }
    case "GET /web/picture": {
      // Her picture, as bytes the page shows itself: never a page of this origin.
      const n = Number(url.searchParams.get("n"));
      const picture = Number.isSafeInteger(n) && n >= 0 ? await agent.webPicture(url.searchParams.get("id") ?? "", n) : null;
      if (!picture) return new Response("not found", { status: 404 });
      return new Response(picture.bytes, { headers: privateFile(picture.type) });
    }
    case "GET /web/media": {
      const key = url.searchParams.get("key") ?? "";
      if (!/^[0-9a-f]{32}$/.test(key)) return new Response("not found", { status: 404 });
      const part = url.searchParams.get("part") === "1";
      const stream = part ? await agent.webMediaStream(key) : null;
      if (stream) return new Response(stream, { headers: { ...privateFile("audio/mpeg"), ...NO_STORE } });
      const file = await agent.webMedia(key, part);
      if (!file) return new Response("not found", { status: 404 });
      // ?download=1: saved as a file (语音收藏's download), named by its key.
      const download: Record<string, string> = url.searchParams.get("download") === "1"
        ? { "content-disposition": `attachment; filename="voice-${key}.${AUDIO_EXTENSIONS[file.type] ?? "bin"}"` }
        : {};
      return new Response(file.bytes, { headers: { ...privateFile(file.type), ...download } });
    }
    case "POST /web/voice/keep": {
      // 语音收藏: keep a message's voice, or with on: false let it go (kept-voices.ts).
      const kept = await agent.webKeepVoice(String(body.id ?? ""), body.on !== false, typeof body.key === "string" ? body.key : undefined);
      return Response.json(kept, { status: "error" in kept ? 400 : 200, headers: NO_STORE });
    }
    case "POST /web/voice/translate": {
      // The 译 button on a voice message: translate its words and cache the result by audio key.
      const translated = await agent.webTranslateVoice(String(body.id ?? ""), String(body.key ?? ""));
      return Response.json(translated, { status: "error" in translated ? 400 : 200, headers: NO_STORE });
    }
    case "GET /web/voice/kept":
      return Response.json(await agent.webKeptVoices(), { headers: NO_STORE });
    case "GET /web/file": {
      // The authenticated page receives only bytes. It chooses how to display a saved chat file.
      const key = url.searchParams.get("key") ?? "";
      const bytes = /^[0-9a-f]{32}$/.test(key) ? await agent.webFile(key) : null;
      if (!bytes) return new Response("not found", { status: 404 });
      return new Response(bytes, {
        headers: { ...privateFile("application/octet-stream"), ...NO_STORE, "content-disposition": "attachment" }
      });
    }
    case "GET /web/reading-notes": {
      const file = Object.fromEntries(url.searchParams);
      const notes = await agent.webReadingNotes(file, file.revision);
      return Response.json(notes, { status: "error" in notes ? notes.status : 200, headers: NO_STORE });
    }
    case "POST /web/reading-notes": {
      const note = await agent.webReadingNote(body?.document, body?.revision, body?.selection);
      return Response.json(note, { status: "error" in note ? note.status : 200, headers: NO_STORE });
    }
    case "POST /web/speak": {
      const spoken = await agent.webSpeak(String(body.id ?? ""));
      return Response.json(spoken, { status: "error" in spoken ? 400 : 200 });
    }
    case "POST /web/command": {
      const answer = await agent.webCommand(String(body.name ?? ""));
      return Response.json(answer, { status: "error" in answer ? 400 : 200 });
    }
    case "POST /web/avatar/remove":
      return Response.json(await agent.webRemoveAvatar());
    case "GET /web/wallpaper": {
      const wallpaper = await agent.webWallpaper(request.headers.get("if-none-match") ?? "");
      if (!wallpaper) return new Response(null, { status: 204, headers: NO_STORE });
      // The page asks each time it opens; while it is the same picture, only that is answered.
      const kept = { "cache-control": "private, no-cache", etag: `"${wallpaper.key}"` };
      return wallpaper.file ? new Response(wallpaper.file.bytes, { headers: { ...privateFile(wallpaper.file.type), ...kept } }) : new Response(null, { status: 304, headers: kept });
    }
    case "POST /web/wallpaper/remove":
      return Response.json(await agent.webSetWallpaper(null));
    case "GET /web/theme": {
      const theme = await agent.webTheme(new URL(request.url).searchParams.get("look") ?? "");
      return Response.json(theme, { status: "error" in theme ? 404 : 200, headers: NO_STORE });
    }
    case "POST /web/theme": {
      if (typeof body.css !== "string") return Response.json({ error: "缺少主题代码" }, { status: 400 });
      const saved = await agent.webSetTheme(body.css);
      return Response.json(saved, { status: "error" in saved ? 400 : 200 });
    }
    case "POST /web/task/choose": {
      await agent.noteOrigin(at.base);
      const chosen = await agent.webChoose(String(body.id ?? ""), String(body.text ?? ""));
      return Response.json(chosen, { status: "error" in chosen ? 400 : 200 });
    }
    case "POST /web/task/settle": {
      const settled = await agent.webSettle(String(body.id ?? ""));
      return Response.json(settled, { status: "error" in settled ? 400 : 200 });
    }
    case "GET /web/push":
      return Response.json(await agent.webPush());
    case "POST /web/push/subscribe": {
      await agent.noteOrigin(at.base);
      const saved = await agent.webPushSubscribe(body.subscription);
      return Response.json(saved, { status: "error" in saved ? 400 : 200 });
    }
    case "POST /web/push/unsubscribe":
      return Response.json(await agent.webPushUnsubscribe(String(body.endpoint ?? "")));
    case "POST /web/push/native/subscribe": {
      await agent.noteOrigin(at.base);
      const saved = await agent.nativePushSubscribe(body.token, body.previousToken);
      return Response.json(saved, { status: "error" in saved ? 400 : 200 });
    }
    case "POST /web/push/native/unsubscribe": {
      const saved = await agent.nativePushUnsubscribe(body.token);
      return Response.json(saved, { status: "error" in saved ? 400 : 200 });
    }
    case "POST /web/push/test":
      return Response.json(await agent.webPushTest());
    case "POST /web/pin":
      return Response.json({ ok: await agent.webPin(String(body.text ?? "")) });
    case "GET /web/model":
      return Response.json(await agent.webModel());
    case "GET /web/models":
      return Response.json(await agent.webModels());
    case "GET /web/models/search": {
      const found = await agent.webFindModels(url.searchParams.get("q") ?? "");
      return Response.json(found, { status: "error" in found ? 502 : 200 });
    }
    case "POST /web/model/memory":
      return slowAnswer(agent.webKeepMemory());
    case "POST /web/model":
      return slowAnswer(agent.webSetModel(String(body.text ?? "")));
    case "GET /web/usage": {
      const before = Number(url.searchParams.get("before"));
      return Response.json(await agent.webUsage(Number.isSafeInteger(before) && before > 0 ? before : null));
    }
    case "GET /web/letter":
      return Response.json(await agent.webLetter());
    case "POST /web/letter/retry":
      return Response.json(await agent.webRetryLetters());
    case "GET /web/persona":
      return Response.json(await agent.webPersona());
    case "POST /web/persona": {
      const saved = await agent.webSetPersona(String(body.text ?? ""));
      return Response.json(saved, { status: "error" in saved ? 400 : 200 });
    }
    case "GET /web/config":
      return Response.json(await agent.webConfig());
    case "POST /web/voice/design": {
      const design = await agent.webStartVoiceDesign(String(body.id ?? ""));
      return Response.json(design, { status: "error" in design ? 400 : 200, headers: NO_STORE });
    }
    case "POST /web/config": {
      // A bot token saved here is connected to this address.
      await agent.noteOrigin(at.base);
      const provider = typeof body.provider === "string" ? body.provider : undefined;
      const saved = await agent.webSetConfig(String(body.key ?? ""), String(body.text ?? ""), provider);
      return Response.json(saved, { status: "error" in saved ? 400 : 200 });
    }
    case "POST /web/telegram/connect": {
      await agent.noteOrigin(at.base);
      const connected = await agent.webTelegramConnect();
      return Response.json(connected, { status: "error" in connected ? 400 : 200 });
    }
    case "GET /web/mcp":
      return Response.json(await agent.webMcp());
    case "POST /web/mcp": {
      const saved = await agent.webAddMcp(String(body.name ?? ""), String(body.url ?? ""), String(body.key ?? ""), at.base);
      return Response.json(saved, { status: "error" in saved ? 400 : 200 });
    }
    case "POST /web/mcp/retry": {
      const tried = await agent.webRetryMcp(String(body.id ?? ""));
      return Response.json(tried, { status: "error" in tried ? 400 : 200 });
    }
    case "GET /web/sites":
      return Response.json(await agent.webSites());
    case "POST /web/sites": {
      const saved = await agent.webAddSite(String(body.site ?? ""), String(body.key ?? ""));
      return Response.json(saved, { status: "error" in saved ? 400 : 200 });
    }
    case "POST /web/sites/remove":
      return Response.json(await agent.webRemoveSite(String(body.host ?? "")));
    case "POST /web/mcp/remove":
      return Response.json(await agent.webRemoveMcp(String(body.id ?? "")));
    case "GET /web/playground":
      return Response.json(await agent.webPlayground());
    case "POST /web/playground/install": {
      const installed = await agent.webInstallPlayground({
        manifest: body.manifest,
        repo: body.repo,
        commit: body.commit,
        path: body.path,
        key: body.key
      });
      return Response.json(installed, { status: "error" in installed ? 400 : 200 });
    }
    case "POST /web/playground/toggle": {
      const toggled = await agent.webTogglePlayground(String(body.id ?? ""), body.on === true);
      return Response.json(toggled, { status: "error" in toggled ? 400 : 200 });
    }
    case "GET /web/playground/mementos": {
      const found = await agent.webPlaygroundMementos(url.searchParams.get("id") ?? "");
      return Response.json(found, { status: "error" in found ? 404 : 200 });
    }
    case "POST /web/playground/uninstall": {
      const removed = await agent.webUninstallPlayground(
        String(body.id ?? ""),
        Array.isArray(body.keep) ? body.keep.map(String) : []
      );
      return Response.json(removed, { status: "error" in removed ? 400 : 200 });
    }
    case "GET /web/stickers":
      return Response.json(await agent.webStickers());
    case "POST /web/stickers/import": {
      const saved = await agent.webImportStickerLink(String(body.url ?? ""));
      return Response.json(saved, { status: "error" in saved ? 400 : 200 });
    }
    case "POST /web/stickers/pack":
      return Response.json(await agent.webStickerPack(String(body.id ?? ""), body.on !== false));
    case "POST /web/stickers/remove":
      return Response.json(await agent.webRemoveStickerPack(String(body.id ?? "")));
    case "POST /web/stickers/edit": {
      const saved = await agent.webEditSticker(String(body.key ?? ""), String(body.when ?? ""), body.emoji === undefined ? undefined : String(body.emoji));
      return Response.json(saved, { status: "error" in saved ? 400 : 200 });
    }
    case "POST /web/stickers/delete":
      return Response.json(await agent.webRemoveSticker(String(body.key ?? "")));
    case "GET /web/alarms":
      return Response.json(await agent.webAlarms());
    case "POST /web/alarms/remove":
      return Response.json(await agent.webRemoveAlarm(String(body.id ?? "")));
    case "POST /web/alarms/edit": {
      const moved = await agent.webEditAlarm(String(body.id ?? ""), String(body.when ?? ""));
      return Response.json(moved, { status: "error" in moved ? 400 : 200 });
    }
    case "GET /web/tasks":
      return Response.json(await agent.webTasks(at.base));
    case "POST /web/tasks/test": {
      const place = body.execution === "linux" || body.execution === "local" ? body.execution : undefined;
      const tried = await agent.webTestTask(at.base, place);
      return Response.json(tried, { status: "error" in tried ? 400 : 200 });
    }
    case "POST /web/tasks/roles": {
      const saved = await agent.webSaveRole({ name: body.name, template: body.template, model: body.model, machineModel: body.machineModel, family: body.family });
      return Response.json(saved, { status: "error" in saved ? 400 : 200 });
    }
    case "POST /web/tasks/roles/remove":
      return Response.json(await agent.webRemoveRole(String(body.name ?? "")));
    case "POST /web/tasks/github": {
      const set = await agent.webGitHubSetup(at.base);
      return Response.json(set, { status: "error" in set ? 400 : 200 });
    }
    case "GET /web/boxes":
    case "GET /web/boxes/quota":
    case "POST /web/boxes/code":
    case "POST /web/boxes/revoke":
    case "POST /web/boxes/serve":
      return (await boxWeb(env, at.id, request.method, url.pathname, body, url.search)) ?? new Response("not found", { status: 404 });
    case "GET /web/runner":
      return Response.json(await agent.webMachine());
    case "POST /web/runner/code":
    case "POST /web/runner/register":
    case "POST /web/runner/revoke": {
      const done: { status: number; body: unknown } = url.pathname.endsWith("/code")
        ? await agent.webMachineCode()
        : url.pathname.endsWith("/register")
          ? await agent.machineRegister(body, true)
          : await agent.webMachineRevoke(typeof body.runnerId === "string" ? body.runnerId : undefined);
      return Response.json(done.body, { status: done.status, headers: NO_STORE });
    }
    case "GET /web/threads":
      return Response.json(await agent.webThreads());
    case "GET /web/thread": {
      const id = url.searchParams.get("id") ?? "";
      if (!THREAD_ID.test(id)) return Response.json({ error: "线程不存在" }, { status: 404 });
      const thread = await agent.webThread(id);
      return Response.json(thread, { status: "error" in thread ? 404 : 200 });
    }
    case "GET /web/thread/file": {
      // A thread's file goes out as bytes to save, never as a page of this origin: the web page decides how to show it.
      const id = url.searchParams.get("id") ?? "";
      const path = url.searchParams.get("path") ?? "";
      const bytes = THREAD_ID.test(id) && path ? await agent.webThreadFile(id, path) : null;
      if (!bytes) return new Response("not found", { status: 404 });
      return new Response(bytes, {
        headers: {
          "content-type": "application/octet-stream",
          "content-disposition": "attachment",
          "content-security-policy": "sandbox",
          "x-content-type-options": "nosniff",
          "cache-control": "no-store"
        }
      });
    }
    case "GET /web/waiting":
      return Response.json(await agent.webWaiting(), { headers: NO_STORE });
    case "POST /web/waiting/seen":
      // {item}: a stuck item put aside; {id}: a thread opened, its news read; {all: true}: all news read.
      if (typeof body.item === "string") return Response.json(await agent.webWaitingDismiss(body.item.slice(0, 200)));
      return Response.json(await agent.webWaitingRead(body.all === true ? null : String(body.id ?? "")));
    case "POST /web/waiting/permission": {
      // The owner's Allow / Deny on a permission the machine holds. Nothing else can answer it.
      if (typeof body.id !== "string" || typeof body.allow !== "boolean") return Response.json({ error: "id and allow are needed" }, { status: 400 });
      const decided = await agent.webWaitingPermission(body.id.slice(0, 40), body.allow);
      return Response.json(decided, { status: "error" in decided ? 409 : 200 });
    }
    case "POST /web/thread/stop": {
      const id = String(body.id ?? "");
      if (!THREAD_ID.test(id)) return Response.json({ error: "线程不存在" }, { status: 404 });
      const stopped = await agent.webThreadStop(id);
      return Response.json(stopped, { status: "error" in stopped ? 400 : 200 });
    }
    case "POST /web/thread/say": {
      const id = String(body.id ?? "");
      if (!THREAD_ID.test(id)) return Response.json({ error: "线程不存在" }, { status: 404 });
      await agent.noteOrigin(at.base);
      const said = await agent.webThreadSay(id, String(body.text ?? ""), { pictures: body.pictures, files: body.files });
      return Response.json(said, { status: "error" in said ? 400 : 200 });
    }
    default:
      return new Response("not found", { status: 404 });
  }
}
