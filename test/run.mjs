// Drives the local Worker (wrangler dev on :8787, wrangler.test.jsonc) with fake Telegram
// updates and checks what reached the mocked Telegram API and Aelios (mock-server.mjs on :9999).
// Usage: node test/run.mjs [phase]
//   main     (default) everything that needs one fresh Worker
//   checkin  needs a schedule (start wrangler with --var CHECKIN_SCHEDULE:"every 1 minute")
//   idle     threshold AND quiet time, fixed retention (start with --var LETTER_IDLE_MINUTES:0.05)
//   crash-1  sends a slow reply; kill workerd once the first bubble is out, restart, then run crash-2
//   crash-2  checks what she got after the restart
//   migrate  needs the old model variable (start wrangler with --var MODEL:fake)
//   no-model without Aelios or a box (start wrangler with --var AELIOS_URL:)
//   mcp      other MCP servers: open, with a key, with a sign-in, and connected from the chat
//   mcp-2    run after mcp and restart.sh: the connections come back
//   playground  play packages (MCP services with a manifest): install, switch the whitelisted tools on and off, keep
//               the progress and private namespace, and uninstall with a memento kept and the rest read back empty
//   works    the playground's works: kept, opened with their saves, played with, changed by the resident's own tool
//   stickers sticker packs: imported from a zip and from Telegram, sent, drawn, shown on the web page
//   voice    voice messages: heard, answered in a voice, send_voice, each provider's request, falling back to text
//   tasks    后台帮忙: a job sent to GitHub Actions, its reports, the cards, the limits; threads here,
//            what the web page shows of them, their files, and writing to one directly; the resident finding its
//            threads, their files and the chat again
//   tasks-roles  roles for threads: their templates and models, kept by what follows in the thread
//   tasks-quiet  a task that never reports (start wrangler with --var CLOUD_TASK_QUIET_MINUTES:0.05)
//   sites    keys for sites web_fetch reads, set on the settings page
//   heartbeat  going quiet while the chat is short (start wrangler with --var LETTER_IDLE_MINUTES:0.05
//              --var LETTER_TOKEN_THRESHOLD:100000 --var ALARM_MINUTE_SECONDS:0.05)
//   alarms   alarms the resident sets itself (start wrangler with --var ALARM_MINUTE_SECONDS:0.05)
//   wecom    the WeCom door: its address check, pushes opened and checked, replies, stickers and voice messages
//            through the fake relay, a relay without --media, a wrong relay key, out-of-turn messages, pictures
//            held for her words
//   wecom-hold-1  pictures held on WeCom (start wrangler with --var WECOM_HOLD_SECONDS:30); restart on the same
//                 state, then wecom-hold-2: the holds are still there and answered
//   web      the web page's own ways to talk: pictures, a quote, a voice message recorded there and replies said back,
//            a sticker, the command buttons, a model change in the chat, its name and avatar, notifications, moving an
//            alarm, answering a thread that needs her, searching the conversation, taking back its latest reply, messages
//            sent in a row answered as one turn, keeping a voice message (语音收藏)
//   stall    a model that goes quiet: the turn is cut and run again, and the messages after it are answered
//            (start wrangler with --var CHAT_STALL_SECONDS:2)
//   telegram the bot token saved on the settings page instead of Cloudflare (start wrangler with
//            --var TG_BOT_TOKEN: --var TG_WEBHOOK_SECRET:): connected, the resident started again, the Mini App
//            and commands with that token, connecting again, a token Telegram refuses, taking it off
//   menu     the bot's commands and menu button over https (start wrangler with --var TG_BOT_TOKEN:
//            --var TG_WEBHOOK_SECRET: --local-upstream resident.test --upstream-protocol https): not cut off by
//            starting again when Telegram is slow, set when the resident starts if it never was (once, another
//            resident's too, and the commands again when Telegram turned those down), and not for a bot whose
//            updates go somewhere else
//   residents  more than one resident (src/residents.ts): added and listed, its own addresses under /r/<id>, its
//            own settings, conversation, Aelios identity, Telegram bot, avatar and task reports, one push key for
//            all, deleted and added again empty
//   apply-all  one-time copying of the settings that opt in (shared web/search settings and keys, AI Gateway,
//            background-task settings, voice provider/model/key/base URL, WEB_FETCH_MODEL and the Xiaohongshu
//            cookie): preview names who is overwritten, the copy is independent afterwards, voice model/key only
//            copy to the same provider, and no key or cookie value is echoed
//   group    group chats (src/group.ts): made of some residents, who answers, @, what each member is handed and
//            keeps in its own chat, rounds, pictures and stickers, the settings and icon, stop, a member on Aelios,
//            a group removed
//   model-failure  Aelios' gateway failing a turn (503 with Cloudflare's 1102 page, plain text or JSON, a dropped
//            connection, a stream broken off): what the web page and Telegram say, what the chat keeps; Aelios'
//            memory down while its model answers
//   models   a model without memory picked with Aelios' main key: given memory and put on the model list, by several
//            residents at once too; its whole catalog searched
//   update   Aelios updated from the resident's page: one POST however many press it, on whichever resident's page
//            (start wrangler with --var RESIDENT_UPSTREAM_URL:http://127.0.0.1:9999/o/resident)
import { phase } from "./run/helpers.mjs";
import { main } from "./run/main.mjs";
import { checkin, heartbeat, alarms } from "./run/scheduled-checks.mjs";
import { idle } from "./run/idle.mjs";
import { migrate, noModel } from "./run/configuration.mjs";
import { mcp, mcp2, mcpCimd } from "./run/mcp.mjs";
import { playground } from "./run/playground.mjs";
import { works } from "./run/works.mjs";
import { stickers } from "./run/stickers.mjs";
import { voice } from "./run/voice.mjs";
import { voiceDesign, voiceDesignRecovery } from "./run/voice-design.mjs";
import { tasks } from "./run/tasks.mjs";
import { sites } from "./run/sites.mjs";
import { wecom, wecomHold } from "./run/wecom.mjs";
import { telegram, menu } from "./run/telegram.mjs";
import { stall, crash1, crash2 } from "./run/turn-recovery.mjs";
import { webSuite } from "./run/web.mjs";
import { residents } from "./run/residents.mjs";
import { applyAll } from "./run/apply-all.mjs";
import { group } from "./run/group.mjs";
import { modelFailure } from "./run/model-failure.mjs";
import { models } from "./run/models.mjs";
import { update } from "./run/update.mjs";

const stages = {
  main,
  checkin,
  idle,
  migrate,
  "no-model": noModel,
  mcp,
  "mcp-2": mcp2,
  playground,
  works,
  stickers,
  voice,
  "voice-design": voiceDesign,
  "voice-design-recovery-1": voiceDesignRecovery,
  "voice-design-recovery-2": voiceDesignRecovery,
  "mcp-cimd": mcpCimd,
  tasks,
  "tasks-quiet": tasks,
  "tasks-roles": tasks,
  sites,
  heartbeat,
  alarms,
  wecom,
  "wecom-hold-1": wecomHold,
  "wecom-hold-2": wecomHold,
  telegram,
  menu,
  stall,
  "crash-1": crash1,
  "crash-2": crash2,
  "web": webSuite,
  residents,
  "apply-all": applyAll,
  group,
  "model-failure": modelFailure,
  update,
  models,
};

if (Object.hasOwn(stages, phase)) await stages[phase](phase);
