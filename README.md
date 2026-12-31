<p align="center"><img src="docs/images/icon.png" width="104" alt=""></p>

<h1 align="center">Apt 127</h1>

<p align="center">127号公寓 · formerly Aelios-resident</p>

<p align="center"><b>English</b> | <a href="README.zh-CN.md">简体中文</a></p>

<p align="center">
  <img src="docs/images/hero.webp" width="880" alt="Three moments on the web door: late at night it remembers you are preparing for an interview and sets an alarm; in the morning it reaches out first, in its own voice; at noon it hands the research to a background thread and comes back to tell you what it found">
</p>

<h3 align="center">One home for every AI you love.</h3>

<p align="center">
  Claude stays Claude, GPT stays GPT, each with its own name, temper and memories.<br>
  No row of apps to install, and no moving house every time a company launches something new.
</p>

<p align="center"><sub>There’s no place like 127.0.0.1. The screens are the real interface; the conversation is an example.</sub></p>

There are more AIs all the time: one app here, another there, and the same company moves you somewhere new every few months. Each time, you move house.

Apt 127 is a home, and every AI you love is a resident in it. The home is in **your own Cloudflare account**, around the clock. Each resident runs on its own model, with its own name, face, temper and memories; none stands in for another. On the web, on Telegram or in WeChat, it is one conversation wherever you find it. It remembers what you told it last month; when you have been quiet for a while, it checks in; and when you hand it something to do, it passes the work to a background thread and comes back to tell you once it is done.

No server to rent and no code to write: send one message to an AI that can run commands, and in ten minutes or so you are talking to it. Cloudflare's free plan is enough for it to live on. **[Move it in now →](#getting-started)**

> **The interface is in Chinese.** The web page, the settings and the bot's command replies are in Chinese. This README gives each label's Chinese text in 「」 so you can find it on screen. The resident itself chats in whatever language its persona is written in.

## A day with it

> **23:38**　You mention the interview is tomorrow and you can't sleep. It remembers that your practice run last week went well, and that you talk too fast when you are nervous. It tells you to pause for a second before you begin, and sets an alarm.
>
> **08:00**　The alarm rings. It reaches out first, in its own voice: "Morning. Eat something before you go."
>
> **11:42**　You tell it on WeChat: you passed! It answers with a little pixel heart it drew itself.
>
> **12:10**　You ask it to gather the company's recent news and the questions second rounds usually bring. It hands the legwork to a background thread and keeps talking with you; half an hour later it comes back with the report.
>
> **Late at night**　After a long day of talking, you are asleep. It writes a letter to its later self: where we left off, how you have been, what is still unfinished. It does not wake you at night.

## What it is like

### It remembers you

- It is built on [Aelios](https://git.dan9.si/Aelios-project/Aelios), a memory service you deploy yourself: everything you say brings up what is related from before, and every turn is kept. The name of the cat you mentioned months ago, what you are working toward, what you can't stand eating: it knows.
- After a long talk it writes a handoff letter to its later self and puts the older chat away, keeping only the most recent part word for word. Tomorrow picks up where today left off.
- Each resident's memories are its own: in Aelios every resident has its own identity and remembers for itself.

### It comes to you

- At times you choose, it considers whether to say something; when you have been quiet for a while, it asks itself whether to reach out. Not at night, unless you want it to.
- It can set its own alarms and come back when they ring.
- Put the web door on your phone's home screen and it sends you notifications: when it reaches out, a thread finishes or an alarm rings.

### It has a voice, and a face

- It sees the pictures you send and hears your voice messages. It can answer out loud too: with ElevenLabs, Cartesia, or MiniMax, Gemini and more through OpenRouter, a voice you cloned included.
- It sends stickers: import a Telegram sticker pack, and it also draws little pixel ones of its own.
- You write its persona: its name, how it talks, who it is.

### It gets things done

- It searches the web and reads pages; store a key for a private site and it can read those pages too.
- Bigger jobs, such as digging through material, writing a report, making a page or changing code, go to a background thread while it keeps talking with you. When the work is done it tells you in its own words, and the files it made can be viewed and downloaded on the web page. It can also hand work to GitHub Actions or cloud Claude Code.
- You never keep track of threads. Say "carry on with last week's page" or "what did that research find?" and it looks up the thread, its files or what was said, by itself.
- Errands run on a cheaper model: background threads use a free model by default, and you can pick another, such as DeepSeek, so the one who keeps you company does not spend its budget on legwork.
- Connect other MCP servers and it learns more.

### It is yours alone

- It lives in your own Cloudflare account: the conversation, the persona, the stickers and the files its threads make are stored there, not with the author or any platform.
- It runs on Cloudflare's free plan, and so does its default model. For Claude and other paid models, you pay for the model calls you make, and **Usage** (「用量」) shows what each one cost.
- Open source, AGPL-3.0.

## Wherever you are

| Door | What it is |
| --- | --- |
| **The web door** | Always there. On a phone it installs like an app and sends notifications |
| **Telegram** | Optional. A private chat; the web door also opens inside Telegram as a Mini App |
| **WeCom / WeChat** | Optional. With WeCom's WeChat plugin, you can talk to it in ordinary WeChat too |

Whichever door you use, it is one conversation, and all of it shows on the web page.

## Getting started

### Easiest: one-click install on the web

Open **<https://install.dan9.si>** on a phone or computer and follow its two steps: get a key from Cloudflare, paste it back. It installs the resident together with the [Aelios](https://git.dan9.si/Aelios-project/Aelios) it needs into your own Cloudflare account, connects them, starts you on a free Workers AI model, tries one message, and hands you the web key. No GitHub, no terminal. The page is in Chinese.

If you already have them, running it again upgrades in place; conversations, settings and keys stay. The key you paste is used once and deleted afterwards. The page's code is public at [Aelios-installer](https://git.dan9.si/Aelios-project/Aelios-installer).

### Let an AI set it up

If you use an AI that can run commands, such as Claude Code or Codex, send it the message below. It deploys the resident, connects Aelios (and Telegram, if you want it) and picks a model; you only click a few things in the browser, and create a bot if you want Telegram. The guide it reads is in Chinese, which these assistants follow fine.

```text
Set up and configure Apt 127 for me (an AI companion that lives in my Cloudflare account). First read https://git.dan9.si/Aelios-project/Apt-127/raw/branch/main/docs/setup-with-ai.md and follow it. Whenever I need to click something in the browser or enter a key myself, stop and tell me where. Talk to me in English.
```

### Set it up yourself in the dashboard

You need a Cloudflare account (the free plan is enough) and an [Aelios](https://git.dan9.si/Aelios-project/Aelios) already deployed. The resident does not work without Aelios; if you have none yet, set one up first with its own guide. Telegram and WeCom are both optional and both set up on the settings page: without Telegram, skip step 1; WeCom is set up afterwards, see [WeCom (WeChat)](#wecom-wechat).

1. **Create the bot** (Telegram only): in Telegram, message @BotFather, send `/newbot`, choose a name and note the token.
2. **Deploy**: first copy the resident into a GitHub repository of your own: open <https://github.com/new/import>, enter `https://git.dan9.si/Aelios-project/Apt-127.git` as the source and pick a name (private is fine). Then Cloudflare dashboard → Workers & Pages → Create → Import a repository, and pick that repository. Name the project `aelios-resident`, the same as `name` in `wrangler.jsonc` (the Worker keeps the project's earlier name), and keep the other defaults. From then on, every push to main updates it; after that, **Update** on the settings page installs new versions (see [One-click update](#one-click-update)).
3. **Add the secret**: Worker → Settings → Variables and Secrets. Only `WEB_KEY` goes here; everything else, the bot token included, is set on the web.
   - `WEB_KEY`: the key to the web door, a long string you make up. Whoever has it can read the whole conversation and change every setting, so don't screenshot or share it; if you think it leaked, replace it here. Without it, an ordinary browser cannot get in; only the Telegram Mini App can.
4. **Fill in the settings on the web**: open `https://aelios-resident.<your-subdomain>.workers.dev/`, enter `WEB_KEY`, and tap **···** (settings) at the top right:
   - With Telegram: **Chat channels** (「聊天渠道」) → **Telegram** → **Bot Token**: paste the token from step 1 and save. The resident checks it with Telegram and connects the bot to itself: the webhook, three commands, and the bot's bottom-left menu button that opens the web door. Then fill in the next step, **Allowed users** (「允许的用户」): your Telegram username, such as `@your_name`. Until this is filled in, it answers no one there. With both done, the Telegram card shows the bot's name and 「已连接」 ("connected").
   - Back in the chat, tap its avatar at the top left → **Long-term memory** (「长期记忆」): your Aelios address and key. With `CHATBOX_API_KEY` from your Aelios that is all: the resident finds its identity and memory space there, or makes them (with several identities it asks once which one it is), and the models you pick here get memory by themselves. With `IM_API_KEY` or `MEMORY_MCP_API_KEY`, create an identity for the resident in the Aelios admin, add the models you will use to its main models, and put its name under **More** (「更多」) → **Identity** (「身份」); left empty, the key's first identity is used.
   - **Persona** (「人设」) on the same page: paste in a persona and save it. Then, back in the chat, tap the line under its name at the top to pick a model.
5. Say something on the web door, or send the bot a message.

Set up before the bot token moved to the settings page, with `TG_BOT_TOKEN` and `TG_WEBHOOK_SECRET` in Cloudflare? That keeps working as it is, and `/tg/setup?secret=<TG_WEBHOOK_SECRET>` still connects it. A token saved on the settings page takes precedence over the one in Cloudflare.

### One-click update

Tap the three dots at the top right for the settings: **Update** (「更新」), near the bottom, installs a newer release with one tap; conversations and settings stay. The first time it asks for a Cloudflare token (its button opens the right page: click Create, copy, paste back). It only installs releases signed by Aelios. When the resident holds Aelios' main key (`CHATBOX_API_KEY`), the same button updates Aelios first and then the resident: both versions are listed, the token is pasted once and covers both (Workers Scripts and D1), and Aelios failing does not hold the resident back. The button exists from the version that brings it; a resident installed earlier updates the old way once.

### Updating a deployment built from GitHub

The resident's code lives at [git.dan9.si/Aelios-project/Apt-127](https://git.dan9.si/Aelios-project/Apt-127). Your repository stays at the version you copied until you pull the upstream. Both ways below merge the upstream `main` into yours; after the push, Cloudflare redeploys. Conversations, settings and secrets live in your Cloudflare account and are not touched.

- **One click on GitHub**: your repository's **Actions** tab → **Sync from dan9** → **Run workflow**. It fast-forwards when it can and merges otherwise; on a conflict it pushes nothing and the run summary lists the files and the fix. If Actions is disabled (new forks start that way), enable it first. For a weekly sync, add the repository variable `AELIOS_AUTO_SYNC` with the value `true` under **Settings → Secrets and variables → Actions → Variables**. When the upstream changes files in `.github/workflows/`, GitHub's default token cannot push them; the run stops and asks for an `AELIOS_SYNC_TOKEN` secret (a token with the workflow permission).
- **By hand**: in a local clone of your repository, run

  ```bash
  git remote add dan9 https://git.dan9.si/Aelios-project/Apt-127.git   # first time only
  git pull --no-rebase dan9 main
  git push
  ```

Forked from `wusaki0723/Aelios-resident` on GitHub? That repository is gone, so **Sync fork** no longer works. Run the manual steps once; that brings in the sync workflow, and from then on the Actions button works.

## How it fits together

The whole resident is one Cloudflare Worker with one Durable Object, built on Cloudflare's [Think](https://developers.cloudflare.com/agents/).

- **No server to rent**: it runs on the free plan.
- **No database to set up**: the conversation, handoff letters, persona and stickers live in the Durable Object's built-in SQLite.
- **Everything is set on the web**: once it is deployed, you pick the model, write the persona and change every setting in the browser. A change applies from the next message.

```
Web door / Mini App ──────────────────────────▶ Worker /web/* ──┐
Telegram (optional) ──▶ Worker (secret, allowlist, commands) ───┤
WeCom (optional) ──▶ Worker (signature, decrypt, allowlist) ────┤
                                                                ▼
                    Resident (one Durable Object, one conversation)
       persona + chat rules + Aelios boot packet
       tools: memory, web search, web pages, stickers, voice, alarms, other MCP, cloud Claude Code
                                                                │
              replies to WeCom ──▶ relay on a machine with a fixed IP ──▶ WeCom API
```

- Every turn goes through Aelios' model endpoint, which adds related memories and records the turn.
- WeCom only takes API calls from fixed IPs, so replies to WeCom go out through a small relay on a machine of yours (see [WeCom (WeChat)](#wecom-wechat)). Telegram and the web door need nothing else.
- 55 minutes after you go quiet: if the chat is long enough, it writes a handoff letter; if not, the heartbeat asks whether it wants to reach out.

## Using it

### The web door

Open the Worker's address and enter `WEB_KEY`. It is the same conversation as Telegram and WeCom: what you say there appears here within 5 seconds, and what you say on the web is answered only on the web, never sent to the other doors. Its buttons are small icons; hover over one, or press and hold it on a phone, to see its name (the names in 「」 below).

- **Saying something**: type, or tap **+** for pictures (up to 4 at a time, from the album or the camera), files (PDF, text and code, Office documents; up to 3 at a time, 4 MB each; a thread on your machine can take them too) and voice calls; the smiley in the box opens your stickers. Hold the microphone to record a voice message (up to a minute); it is heard like one on Telegram.
- **A new conversation**. Tap the **+** beside the message box → **New conversation** (「新对话」) and confirm. A divider marks the start of a fresh context across all three chat doors. Earlier chats and letters stay on the web, and chat search can still find older messages. The prompt cache starts fresh, and `/status` and future handoff letters count from the new conversation. Aelios long-term memory, persona, settings and kept voices stay as they are.
- **Unsent text** stays with each resident, group or thread when you switch pages, and comes back after a refresh. It is stored on this device in the browser or Mini App, including after signing out, and is not synced to other devices. Clearing site data removes it; pictures, files and quotes are not saved as drafts.
- **Several messages in a row** are answered as one turn, as on Telegram: it waits until you have been quiet for 3 seconds (`DEBOUNCE_SECONDS`). What you send while it is replying is answered after that reply, all of it in one turn. The desktop app posts to the same door, so the same holds there.
- **Listen while it replies**. When voice replies are enabled for a web turn, tap the voice bubble as soon as it appears. The rest plays in order as its audio arrives, and the completed voice is available for replay.
- **Long-press** a message (right-click with a mouse) to quote it in your reply, copy it, save it to Aelios as precious (「存为珍藏」), or have it read aloud (「朗读」) once a voice provider is set.
- **Taking back its latest reply**: once its latest reply is done, long-press it (or right-click) and the menu also has 「重新生成」, which deletes it and has it answer your message again, and 「删除」, which deletes it. Other messages' menus don't have these two. Use them when a reply came out as an error, garbled text or a flat refusal: it leaves the conversation, so it never sees it again. Only the latest reply can be taken back, so the prompt cache still holds. With Aelios connected, Aelios keeps its own record of what was said: delete that line under Today's chats on Aelios' admin page.
- **Reading notes**. Open a text or Markdown file from a reply or thread, select a passage, and ask the resident to annotate it. Notes stay with that file version. Tap a saved quote to return to its passage. Files can be up to 1 MB.
- **Searching the chat**: 「搜索聊天记录」, the first row of the settings, searches everything you and it have said, on any door, newest first, the chat a handoff letter folded away included. Tap a result to see the messages around it, and 「在聊天中查看」 to jump to it while it is still in the chat. It finds the words as you typed them (letters in either case), up to 50 characters, as far back as the conversation itself reads (100,000 messages).
- **What it did**: its thinking and the tools it used are one dashed line under its reply, such as 「思考过程 · 使用工具 2 次」. Tap it to read what it thought and see the tools, in order; tap a tool for its full arguments and result. A theme can change these words.
- **Cards**: pages it read and alarms it set (which you can move or delete there) show under its reply. A thread is one small card, under the newest reply about it (the one that sent it, then the one that reports on it): its title, how it stands, two lines of its report and a way into the thread, where the whole report and its links are. A thread that needs you to decide offers its answers as buttons.
- **Markdown**: its replies, a thread's reports and a thread's `.md` files show their bold, lists, tables, code and links. Nothing in them is ever read as HTML, and a link opens only an http(s) address.
- Messages it sent unasked are marked 「主动联系」, a model change shows as a line in the chat, and handoff letters appear, folded, where they put the older chat away. Each message shows its time, and the door it came in by when that is not the web.
- **Its page and the settings**: its avatar at the top left opens what is its own: picture, name, persona, memory and voice. The three dots at the top right open the settings: search, threads, usage, chat channels, themes, updates. See [Its page and the settings](#its-page-and-the-settings).
- **The +** beside the message box: send pictures and files, call it, open the playground, have it write a handoff letter, or start a new conversation.
- **Themes** (「主题」): the whole page can look the way you want. In the settings → 「主题」, say what you have in mind, copy the prompt and give it to ChatGPT, Claude or any other AI (your resident too), then paste back the code or the whole reply. You see it at once; it is saved only when you tap 「应用」, and you can always go back to the default. A theme can only change how things look, and the few words of the 「思考过程」 line: links to other sites and font files are taken out, so it loads nothing from anywhere. How to write one is in the [theme guide](public/theme-guide.md) (in Chinese). Should a theme make the page unusable, open it with `?theme=off` after the address and go back to the default there.
- **Your resident can redo it too**: switch on 「允许住户修改主题」 (`THEME_EDIT`, off by default) under 「主题」 and say in the chat what you would like. It picks a few colours and the rest is worked out for it, night and day, every word readable; a model that writes good CSS can write the whole theme, or change a few places in the one you have on. What it makes shows as a card under its reply: 「预览」 tries it on, 「应用」 keeps it. While the switch is off the tool is not sent to the model and costs no tokens.
- Under 「主题」, 「聊天壁纸」 puts a picture of yours behind the chat. Theme and picture are per resident and kept with the resident, so your other devices have them too. Night and day, or following the system, is chosen just above 「主题」. It works well on a phone.

**As an app with notifications**: on a phone, add the web door to the home screen. Where the browser can install it (Chrome, Edge, Samsung Internet), the chat asks once and the settings have a row for it (「添加到主屏幕」); in Safari on iPhone and iPad it is Share → Add to Home Screen. Each resident can have its own icon, with its name and avatar: add it with that resident's chat open. If nothing happens on a Xiaomi or Redmi phone, allow the browser's home screen shortcuts permission in the system settings. Opened with no network, the app shows a short note and opens again once the network is back. Then turn on notifications from the card the chat shows, or under **Notifications** (「通知」) in the settings. By default (`WEB_PUSH`) it notifies you when it reaches out, a thread finishes or an alarm rings and that message did not reach you on Telegram or WeCom, and when it answers on the web after you have left the page for 20 seconds. On iPhone and iPad, notifications work only from the home-screen icon (iOS 16.4 or later); in the Telegram Mini App there are none. The keys that sign the notifications are made by the first resident and stay in it, along with the list of devices that turned notifications on; the other residents sign with the same pair and send to the same devices.

**Native Android notifications**: Capacitor shells use the PushNotifications plugin and optional FCM HTTP v1 delivery. Browser/PWA notifications keep using Web Push. Both channels share the device list and notification preferences. See [Android FCM setup](docs/native-push.md) (Chinese) for Firebase configuration, the `FCM_SERVICE_ACCOUNT` Worker secret, and local checks.

### Telegram

- It answers private chats only, and only the people listed under **Allowed users**.
- Several messages in a row are combined: it waits 3 seconds and answers them as one turn (`DEBOUNCE_SECONDS`).
- Replies are split at blank lines and sent piece by piece as they are written, with "typing…" shown in between.
- Each message carries your local time, so it knows what time it is.
- It sees the pictures you send (photos, or images sent as files, up to 20 MB). With Cloudflare Images (the `IMAGES` binding in `wrangler.jsonc`; free for 5,000 pictures a month) a picture longer than 1568 px on a side is scaled down to that before it goes to the model, which reads it at about that size anyway. Without Images, pictures go as they are, up to 3.75 MB (5 MB once encoded, the most Claude takes for one picture).

**Mini App**: tap the bot's bottom-left menu button and the web door opens right inside Telegram, without `WEB_KEY`. It lets you in by your Telegram-signed identity and checks it against **Allowed users** every time, so removing someone from the list locks them out. If you move to a custom domain, open the settings page from the new domain and tap **Connect again** (「重新连接」) on the Telegram card under Chat channels (Telegram only opens https Mini Apps). If a bot has no menu button, the resident sets it the next time it starts (after a deploy, for example); Telegram may show it only after you leave the chat and come back. Details are in `src/mini-app.ts`.

**Commands**:

| Command | What it does |
| --- | --- |
| `/status` | The current model and persona, how long the conversation is, how many letters it has written, how much of the last turn came from the cache, and the state of stickers and voice |
| `/letter` | Shows the latest handoff letter |
| `/handoff` | Writes a handoff letter now, regardless of the token threshold, as long as there is older chat to fold (see [Handoff letters](#handoff-letters)) |
| `/new` | Opens a fresh context. Send `/new` again from the same chat within 60 seconds to confirm. Another message or command cancels confirmation. |

### WeCom (WeChat)

Optional. WeCom (企业微信) is Tencent's work messenger; a free enterprise of your own is enough, and with its WeChat plugin (「微信插件」) the same chat also reaches you in ordinary WeChat. The resident talks through a self-built app (「自建应用」) in that enterprise.

WeCom only accepts API calls from the app's trusted IPs (「企业可信 IP」), and a Worker has no fixed address. So the resident's replies go through a small relay on a Linux machine of yours that has one, such as a VPS. The relay opens no port: it listens on `127.0.0.1` and is reached through a Cloudflare Tunnel. What WeCom pushes to the resident goes straight to the Worker, unless you have the relay pass it on as well (`--resident-url`, so the resident sees the relay machine as the caller instead of WeCom's servers). The relay and how to install it are in [relay/wecom](relay/wecom/README.md) (in Chinese).

**Setting it up, in this order**:

1. **The relay**: on that machine, `sudo relay/wecom/install.sh` (add `--media` for voice messages; it installs ffmpeg), then give it a public hostname through a Cloudflare Tunnel, pointing at `http://127.0.0.1:8787`. Details in [relay/wecom](relay/wecom/README.md).
2. **The app**: WeCom admin (work.weixin.qq.com) → App Management (「应用管理」) → Create an app (「创建应用」). Make sure you are in its visible range (「可见范围」).
3. **The settings page** → **Chat channels** (「聊天渠道」) → **WeCom** (「企业微信」), step by step: the Corp ID (「企业 ID」, at the bottom of My Enterprise) and the app's AgentId and Secret; the relay address and relay key; and, after step 4 below, the allowed members (「允许的成员」: your account (「账号」) in the WeCom contacts). Save each.
4. **Receiving messages**: on the app's page, Receive Messages (「接收消息」) → Set API Receiving (「设置 API 接收」). Paste the URL shown in the **Receive messages** (「接收消息」) step on the settings page (`https://<your resident>/messengers/wecom/webhook`), click Random (「随机获取」) for the Token and the EncodingAESKey, **save both on the resident's settings page first**, then click Save in WeCom. WeCom checks the address on that save, and the resident needs those two to answer it.
5. **Trusted IP**: on the same app page, add the relay machine's outgoing IP (`curl -s https://ifconfig.me` on it) under Trusted IPs (「企业可信 IP」). WeCom only lets you do this once the receiving URL is set.
6. Send it a message in WeCom. For WeChat: My Enterprise → WeChat Plugin (「微信插件」), scan the invite QR code with WeChat, and the app's chat shows up there.

The **WeCom** line of `/status`, and the WeCom card under Chat channels on the settings page, say what is still missing, whether the relay can be reached and whether it can do voice.

**What works**:

- Text both ways; pictures you send; voice messages both ways with `--media`. Without `--media` its voice replies go out as text, and it may not be able to hear yours.
- A picture or video sent with no words waits for them: what you type next (or say in a voice message) is answered together with it as one turn, at the time of your words, so you can send the photo first and then say what it is about. More pictures join it, up to 9, which are answered at once. Sent right after your words, or while it is still answering you there, it goes with those instead. If no words come within 2 minutes (`WECOM_HOLD_SECONDS`) of the first picture, the pictures are answered by themselves. Commands (`/status`, `/new` and the rest) are not your words: the pictures keep waiting, and after a new window they go into it with what you say next. Nothing is answered while it waits; it is kept in the resident's storage, so the wait survives the resident going to sleep.
- Stickers, as still pictures, once you turn on **Send stickers** (「发送表情包」; off by default). WeCom has no sticker message, only pictures, and it plays no animation and turns a see-through background black. So an animated GIF goes as a PNG of its fullest frame, what was see-through is filled with **Sticker background** (「表情包背景色」, `#EDEDED` by default, WeChat's light-mode chat grey, so the sticker looks set on the chat; pick dark mode's or type your own colour), and a small one is enlarged with its pixels kept sharp. PNG stickers are filled the same way, JPEG goes as it is, and Telegram's WebP and WebM stickers need `--media`. When off, the stickers it sends are left out there, and still show on the web and Telegram.
- `/status`, `/letter`, `/handoff` and `/new`, as on Telegram.
- Check-ins, heartbeats, alarms and cloud jobs report to the chat you last wrote from, so if that was WeCom, they come to WeCom.

**Limits**: WeCom shows plain text, so Markdown is taken off (a link becomes its text and address); a reply longer than 2048 bytes is split; there is no typing indicator; a voice message is at most 60 seconds; WeCom lets an app send about 30 messages a minute to one person; stickers do not move.

### Choosing a model

Tap the line under its name at the top of the web door (it shows the model in use). A search box opens: the current, recent and common models are at the top, all available models below. Type `opus`, `kimi` or `qwen` to filter; a model that is not listed can be entered by its full id.

- **With Aelios connected**, the list below is Aelios' own model list: the models you chose in Aelios settings → Providers → Model list (`chatgpt/…` names, custom providers and `:floor` names are all here). If Aelios has no saved list, it hands over hundreds or thousands of upstream models; those are not listed one by one, only searchable. If Aelios cannot be reached, the picker falls back to the built-in catalog below and says why.
- **With Aelios' main key** (`CHATBOX_API_KEY`), a search also goes through every model your Aelios can reach, shown under 「更多模型」 ("more models"). Picking a model is all there is to do: if this identity has no memory for it yet, the resident adds it to the identity's main models, before switching. If you keep a model list and the model is not on it, it is added there too. The provider's key still has to be in Cloudflare. To take a model off, use Aelios settings.
- **With another key**, a model that is not among this identity's main models is marked 「无记忆」 ("no memory") and dimmed, since its chats would not be remembered, and it is refused at the trial call if you pick it.
- **Without Aelios**, the picker keeps to its built-in catalog, but the chat has no model until Aelios is connected or a box is set up.
- Before switching, it makes one trial call. If that fails (a typo, no balance, not in your plan), it keeps the current model and tells you why. It waits up to 90 seconds; you can close the picker meanwhile, and as long as the page stays on this resident you are told either way.
- With no model chosen, it uses `@cf/zai-org/glm-4.7-flash`, through Aelios.
- A model saved from the removed own-provider option (`custom/…`) is ignored: the default stands, and the picker says the old choice was removed.
- Write Claude models like `anthropic/claude-opus-5.5`. Every turn carries a cache marker, and the cache is kept for 1 hour by default (`CACHE_TTL`). Claude 5 and later think on every turn; a summary of the thinking shows under 「思考过程」.
- Kimi from K3 on gets the same cache on chat completions, as its own `prompt_cache_options` field: 1 hour by default, set by `CACHE_TTL`. It needs an Aelios that passes the field on; an older one drops it, and Kimi keeps its usual 5 minutes. A provider that refuses the field gets the message without it.
- **The model's own settings** are in the picker, under the one in use: how hard it thinks, and the few that matter only to it (cache lifetime for Claude, Pro and Flex for GPT, continuing a cut reply for Gemini…). Pick another model and the list changes with it.
- Models with `gpt` or `openai` in the name return no thinking: OpenAI is not asked for a summary, and what a relay, the ChatGPT plan or a box sends along is not kept. Reasoning effort and usage reporting are unchanged. Switch on 「心声」 in the model picker to let the resident occasionally write an in-character aside. Tap 「心声」 before the reply to read it; it is never read aloud or sent to Telegram or WeCom. It is kept as part of the reply, so the resident reads its own back later, and so does its memory. Asides are for the main chat: during a game, a call, a group chat, the handoff letter or a system note the resident is told not to write one.
- ChatGPT-plan calls (`chatgpt/…`) carry a stable `x-aelios-session-id` based on the resident's Durable Object ID. Compatible Aelios versions scope it to the identity and use it for upstream cache affinity.
- Models on Aelios use the keys configured there. `claude-code/…`, `kiro/…`, `agy/…` and `codex/…` use your own account on a [box](#boxes-your-claude-plan-and-your-kiro-credits).

### Persona

Tap its avatar at the top left of the web door, then **Persona** (「人设」). After you save, the next reply follows the new persona.

- The persona is stored in the Durable Object, not in the code, so a public repository never carries it.
- The last 10 versions are kept and can be restored with one click.
- **It can change its own persona** if you let it: switch on 「允许住户修改人设」 (`PERSONA_EDIT`, off by default) on the persona page. It then gets one tool, `edit_persona`, to add to its persona or replace a piece of it. The change is saved like one of yours, applies from its next reply, shows as a line in the chat, and the version before it is among the earlier versions, so you can put it back. Each change rewrites the cache once on the next message.
- If you use the API key that comes with Max, keep the words "Claude Code" out of the persona.
- The resident's built-in chat rules, letter prompt and check-in prompts are written in English and assume nothing about who you are or your gender. It chats in the language the persona is written in.

### More than one resident

One Worker can house several residents, each with its own persona, model, settings, conversation, stickers, alarms and Telegram bot. Their avatars sit in a column on the left of the web door (on a phone, tap ☰ at the top left); tap one to switch to it. The **+** at the bottom makes a new one: give it a name and an id (lowercase letters, like `mochi`). A dot on an avatar means that resident said something since you last had it open.

- **The first resident** stays exactly as it was: same address, settings and bot. If you never make another, nothing changes.
- **A new resident's addresses** are under `/r/<id>`: its web page is `/?r=<id>`, and its Telegram webhook, WeCom message URL, thread reports and MCP sign-ins all carry that part. The resident fills them in itself.
- **Memory**: it takes over the address and key of the first resident connected to Aelios, also when they were filled in on the page, and gets an Aelios identity and a memory space of its own, both named after its id (`mochi-2` when the name is taken by something else). An identity with its id that is already there and free is used as it is. To use another one, change the identity and the space on its page under Long-term memory. If that did not finish, the page says why; open it again to go on. The key must be Aelios' main key, `CHATBOX_API_KEY`: the other keys read and write only the default space, where two residents' memories would mix.
- **Settings it never takes from Cloudflare**: the Telegram bot token, the WeCom app (AgentId, Secret, Token, EncodingAESKey), the Aelios identity and space, its name, and check-ins, heartbeats and proactive calls (a new resident does not reach out or call until you turn them on). The Cloudflare variables for these are the first resident's only. Everything else (providers, the Claude box, search, voice, the GitHub token, the time zone, who may talk to it) follows Cloudflare until set on its page.
- **Its own bot**: make another bot with @BotFather and paste its token on the new resident's settings page under Chat channels → Telegram. It connects the bot to `/r/<id>` itself, and the bot's menu button opens the Mini App on it. For WeCom, make another app and use the message URL shown on its settings page.
- **Notifications**: the whole web door has one key pair and one list of devices, so a device that turned notifications on once, on any resident's page, gets every resident's, and tapping one opens that resident. Turning them off on one page turns them off for all.
- **Deleting one**: open its page (tap its avatar), then 「删除住户」 at the bottom, and type its id to confirm. Its conversation, settings, stickers and alarms are deleted and its bot is let go; its memories in Aelios stay. It is off the list at once, but its id stays taken until everything is wiped; if wiping fails, it is tried again a few minutes later. Up to 8 more besides the first.
- **Taking the first one off the list**: the list of residents, notifications, group chats and updates live in it, so it is never wiped, only taken off the list: 「移除住户」 at the bottom of its page, once there is another resident. The web page then opens on the first of the others; it no longer reaches out or takes Telegram and WeCom messages, and its bot is let go for another resident to use. Its conversation and settings stay: make a new resident with the id `default` to bring it back, then **Connect again** (「重新连接」) under Chat channels if it is on Telegram.

**Group chats**: with two or more residents, the column under their avatars has a **新群聊** (New group) button. Make as many groups as you like (up to 20), each with the residents you tick, and give each a name (or leave it empty for the members' names). Each group has its own icon in the column. Group chats are on the web door only, not in the Mini App, on Telegram or on WeCom.

- **Who answers**: say something and the group's members answer in the column's order, each hearing the ones before. `@` a name to call only that one; tap an avatar under the box to put its `@` in. Residents do not `@` each other; instead, once everyone has had a turn, those with something new to hear go round again, for at most 3 rounds on one message of yours (1 to 5 in the settings). Each is told which round it is and that it can reply SKIP to end; a round in which no one says anything ends it.
- **Like the chat**: a reply in several messages shows as several bubbles, in Markdown. You can send pictures (up to 4 at a time) and stickers from the packs of the resident whose page you came from; residents' stickers show too. Each member is handed the pictures with the words, and reads a sticker as what it means. Files cannot be sent in the group chat; the chat and the threads on your machine take them.
- **It goes into their own conversations**: when a resident's turn comes, everything said in the group since it last spoke there is handed to it as one message in its own conversation, each line after who said it, and it answers there, with its own persona, model, tools and memory; its answer is posted to the group. So it knows what the group talked about, Aelios recalls for it and records it as usual, and you can bring it up later in private. The group's messages show only on the group's page, not in its private chat, and are not pushed to your phone. It is shown at most the latest 60 messages it has not heard.
- **Stop**: the square button at the top stops everyone still to answer, and no new round starts. The one answering already finishes, since its answer is in its own conversation anyway.
- **Settings** (the sliders icon at the top): the icon (tap it to pick a picture; it is public like an avatar), the name, who is in it, who answers when you `@` no one (everyone, one of them in turn, or no one), in what order (the column's, or shuffled), how many rounds, and 「删除群聊」 (delete the group). Deleting a group deletes what was said in it, its pictures and icon; what its members heard stays in their own conversations.
- The groups and what is said in them live in the first resident; each resident's usage timeline shows its group turns as 「群聊」.

### Its page and the settings

Two pages, both opened from the top of the chat. On a computer or an open foldable, the page stays on the left and what you open from it is on the right; a phone shows one at a time.

- **Its page** (its avatar, top left): picture and name, Persona (「人设」), Long-term memory (「长期记忆」), Handoff letter (「交接信」), Reaching out (「主动联系」), Voice (「语音」), what you kept (「收藏」), Stickers (「表情包」) and, at the bottom, deleting the resident.
- **Settings** (the three dots, top right): chat search (「搜索聊天记录」), threads (「线程」) and Usage (「用量」); Chat channels (「聊天渠道」, Telegram and WeCom), Notifications (「通知」), Web (「联网」), MCP tools (「MCP 工具」) and Boxes (「盒子」); night and day, the theme (「主题」) and the chat's background picture (「聊天壁纸」); adding it to the home screen, updates and logging out.

What you reach for while chatting is behind the **+** beside the message box: the playground (「游乐园」), writing a handoff letter (「写交接信」) and a new conversation (「新对话」). Everything has one entrance. Words on the right of a row mean there is something to see there: a field still missing, a connection that is down, or a number worth a glance, like usage.

- Switches and menus save as you change them; for what you type, tap **Save** (「保存」). It applies from the next message.
- Tap a setting's name and its explanation opens below. What is seldom changed is under **More** (「更多」).
- Order of precedence: what is saved here comes first; otherwise the Cloudflare variable of the same name; otherwise the default, shown in grey.
- Keys can be entered but never read back.
- A model's settings are not here but where you change the model (tap the line under its name). The threads' settings are at the top right of the **Threads** page.
- "The settings page" in the rest of this README means that item on one of these two pages.

### The usage timeline

In the settings, tap **Usage** (「用量」).

- On top, three totals: today, the last 7 days and the last 30 days, counted in your time zone (`TIME_ZONE`). Each shows the cost, the number of calls, the cache hit rate (the share of input read from the cache) and the tokens in and out.
- Below them, every call to a model, newest first: when; what it was for (a chat turn and the door it came in on, the handoff letter, a check-in, a heartbeat, an alarm, a cloud task's report, shrinking a web page, saving what a search found, the trial call when you pick a model); the model; the tokens (new input, cache read, cache write and whether it went to the 1-hour cache, output and how much of it was thinking); the tools it called; and the cost. A turn that calls tools makes one row for each call to the model.
- Only numbers and tool names are kept, never a word of the chat. Rows older than 90 days are deleted.
- With a box paired, what its Claude, Kiro and agy have left is not here but under **Boxes** (「盒子」; see [Boxes](#boxes-your-claude-plan-and-your-kiro-credits)).
- The cost comes from the published prices of Anthropic, OpenAI, Kimi and Gemini, built into the code and matched on the model's name, whatever prefix Aelios or a relay puts on it; Kiro's credits count at $20 for 1,000. It is what the call would cost on the maker's own API: a plan's included credit, a relay's own rates, a cloud platform's prices or a discount can differ. A model not in the list has no price: its tokens are shown, and the totals say how many calls were left out of the cost. A price added in a later version also prices older rows; an announced price change counts from its day.
- GPT-6.2 Sol and GPT-6.2 / 6.3 Astra are priced at OpenAI's Standard rates. Per million tokens, Sol is $2 input / $0.10 cache read / $2.50 default 30-minute cache write / $10 output; Astra is $8 / $0.40 / $10 / $40. Above 272,000 total input tokens, input and cache rates double and output is 1.5× for the whole call.
- The tokens are what the provider reported. OpenAI-format cache writes are read from `prompt_tokens_details.cache_write_tokens` when present; a provider or relay that does not report writes shows none. GPT writes use the default 30-minute rate, independent of Claude's cache TTL setting.

## Features in detail

### Long-term memory (Aelios)

With Aelios connected, the chat goes through Aelios' own model endpoint (`https://<Aelios>/<identity>/v1`), the same way other chat apps connect to Aelios:

- Aelios uses your message to recall related memories, attaches them after your message for the model to see, and then records the turn. The gateway attaches memories for that turn only.
- Subscription boxes ask Aelios for the same automatic selection and can keep the returned block in their current session. For follow-ups and duplicate suppression the resident includes up to 24 preceding user and assistant text messages (12,000 UTF-16 units in total). Tool calls, tool results, images and thinking blocks are excluded. Explicit memory searches are unchanged. Older Aelios versions return their usual search results until upgraded.
- Claude goes through the Messages API with the cache marker on your message, so the earlier conversation is still read from the cache.
- The model also gets 7 memory tools: search, remember a line, keep a precious moment, archive, learn a private word, read the diary, and the notebook. The notebook holds pages in Aelios that are read and written by name, good for things like study progress (what is done, what is weak, what is next). Pages are never recalled automatically, never changed by the nightly tidy-up and never expire; the notebook needs an Aelios version that has it.
- Its avatar → **Long-term memory** (「长期记忆」) shows what it remembers, in three lists: memories (「记忆」, which can be searched), precious moments (「珍贵」) and the notebook (「小本本」). Anything there can be deleted, and memories and notebook pages can be edited; editing a memory here is the same as editing it in the Aelios admin. World knowledge, private words and the journal are in the Aelios admin.
- The address, key, identity and memory space are under **Connection** (「连接」), the last line of the same page. `IM_API_KEY` and `MEMORY_MCP_API_KEY` can only use the `default` space: when the resident's memory space has another name the three lists are not shown, the page says why, and it needs `CHATBOX_API_KEY`.
- Aelios' boot packet holds only the latest day's diary and goes into the system prompt. Precious quotes and private words are left out, because Aelios attaches the ones related to your message on every turn.
- The boot packet is fetched again only when the cache has to be rewritten anyway: after a silence longer than the cache lifetime (`CACHE_TTL`), or right after a handoff letter. During a continuous chat it stays the same, so a diary update never breaks the cache.
- Letters, check-ins and the trial call when switching models are not your words; they are marked as such, so Aelios does not record them as yours.
- After a turn that searched the web, it picks up to 3 facts that will still hold in a few months and saves them as world knowledge in Aelios, so it need not search again. To turn this off, switch off 「搜索结果存入长期记忆」 (`WEB_LEARN`).

Apt 127 is made for Aelios and needs it to work. If you do not want Aelios as your memory store, there are plenty of personal agents without one, and one of those will suit you better.

### Handoff letters

A handoff letter is a letter it writes to its later self. Once the letter is written, the older chat is folded out of the model's input and only the most recent part is kept word for word. The original messages stay stored in the resident; nothing is deleted.

**When it writes one by itself**: only when both of these hold.

1. The chat it currently carries is estimated at `LETTER_TOKEN_THRESHOLD` tokens or more (default `30000`).
2. It has been quiet for `LETTER_IDLE_MINUTES` (default 55 minutes) since your last message, or since the last alarm turn that completed.

While you keep chatting, passing the threshold does not trigger a letter right away.

- Change the threshold under **Handoff letter** (「交接信」); it takes whole numbers above `8000`. To carry more chat before folding, use something like `50000`.
- The estimate covers the chat it still carries: old letters, tool calls and results, and images count; the persona, tool definitions and past thinking do not; it is not the total since the beginning. One Chinese character is about 1 token.
- The 55 minutes are there to write the letter before the 1-hour cache expires: the letter turn follows the original conversation word for word, so the whole prefix is read from the cache, which is cheap.
- If the quiet time is up but the chat is below the threshold, or there is nothing older to fold, it writes no letter; the heartbeat takes over (see [Reaching out to you](#reaching-out-to-you)).

**What stays after a letter**: the most recent ~8000 tokens of the original chat, counted back in whole question-and-answer rounds. If the latest round alone is over 8000 tokens, that round is kept whole, never cut. Everything earlier goes into the letter, the first few messages included. The 8000 only sets how much recent chat is kept; the letter, persona and tool definitions come on top, so it says nothing about the size of a whole request.

**What a letter contains**: seven sections — how they are, what happened between us, what got done, where we are right now, things we want to do, things we like, and what is unfinished. Whatever the previous letter left open is carried forward.

**Writing one by hand**: send `/handoff`. It ignores the threshold, but there must still be chat older than the recent part to fold. It tells you separately when there is nothing to fold, when writing failed, and when a letter is already being recovered. A failed letter never deletes the older chat, and it never starts a second letter while one is being recovered.

**After the letter**: the letter is saved in the resident and then sent to Aelios (not to Telegram, so you are not disturbed), and it stops there. With Aelios' current-handoff feature, delivery also retains the latest letter in that memory space for other MCP clients: `wake_up` returns it when called. It is not automatically added to model requests or the resident's boot packet. Delivery carries the original generation time and stable ID, so delayed retries do not overwrite newer human or MCP edits. Older Aelios versions ignore this metadata and keep receiving letters as before. The next quiet cycle starts with your next message, or with the next alarm turn that completes.

**How the cache is charged**: the letter turn adds no new cache marker — once the letter is written the older chat is folded away, so nobody would read a new one. It reuses the marker from the previous turn on your last message: on a hit the prefix is reused, and the small tail (its last reply, tool results and the letter prompt) is charged at the normal input price. If the provider's cache has in fact expired, that old prefix may be rebuilt, so zero cache writes are not guaranteed.

> The old setting `KEEP_RECENT_TOKENS` has been removed. Values saved for it on the web and the Cloudflare variable of that name are ignored; they are not converted into a letter threshold.

#### Letter status and sync retries

**Handoff letter** on its page says in one line how things stand; to have one written now, tap the **+** beside the message box → 「写交接信」. It keeps track of two things:

- **Writing**: writing (`writing`), recovering (`recovering`), written (`written`), nothing to fold (`empty`) or failed (`failed`), with the time of the latest letter and any error. If the status itself cannot be read, that is shown separately and never mistaken for "nothing to fold". The status is reread each time you open the page.
- **Sync to Aelios**: the delivery state of the latest letter (pending, delivered, failed or paused), the number of attempts, when it was confirmed, and how many letters are pending, waiting to retry or paused.

Sync rules:

- A new letter is sent at once. After a failure it tries 5 more times, waiting 30 seconds, 2 minutes, 10 minutes, 30 minutes and 2 hours. After the last failure the letter and its job are kept and can be retried by hand.
- **Send again** (「重新发送」) appears only when letters for the current Aelios address and namespace have failed or are paused. It **only resends letters already written; it neither calls the model nor rewrites a letter**.
- If you remove the Aelios settings or change the address or `AELIOS_NAMESPACE`, letters bound for the old target are paused; they are never redirected to the new address or namespace. To deliver them to the old target, restore its settings and retry. Changing only the key does not change the target.
- "Delivered" means Aelios returned a receipt for saving the message, not that its background memory extraction has finished. Aelios' receiving endpoint does not deduplicate, so resending is "at least once": if a letter was in fact saved but the success reply was lost, a retry may leave a duplicate copy.

#### Limits on writing letters

- **Size**: a letter is written only if the letter-writing model can read everything being folded. Parts already folded count as their letter, not as the original images and attachments; if the whole effective history is over the ~32 MiB loading limit, no letter is written and the chat stays as it is.
- **Length**: the resident reads back at most 100,000 messages along the conversation branch (the SDK alone stops at 10,000; the resident walks the branch itself). Letters only cover older chat; they do not delete the original messages, so with very long use the branch could pass that number (at 150 messages a day, in about two years). After that:
  - If an existing letter starts at the first message (the root) and its end still falls inside the 100,000-message window, that letter bridges the view: as long as the effective history still fits the ~32 MiB loading byte budget, the model gets that letter and the chat after it, and new letters can keep being written (starting from the root as well).
  - Once no root-starting letter ends inside the window (or the branch is incomplete, or the walk fell back to the SDK's 10,000-message limit), `/status` and the web history show only the recent part and `/status` notes the branch is too long; writing a new letter fails, and the chat after the last letter grows until it is cut to the loading byte budget like any recent chat.
  - A letter that was already written but had not yet folded the chat is marked failed once and does not block later letters.
  - Context-overflow compaction (`compact`) stops at 10,000 messages (and requires a complete branch), skipping instead of re-entering an active turn; `/handoff` and idle letters handle longer branches. The real fix (for example, trimming the original messages a letter covers) has not been built yet.

### The cache and the history the model sees

So that the cache keeps hitting, the history already sent to the model does not change within one cache window: older tool results and images are not cut down just because a few more turns went by. The window boundaries are stored in SQLite and survive a Worker restart; no second copy of the chat is kept.

Only when a new window opens (the cache expired after a silence, or a letter folded the older chat) is it decided again what to shorten:

- older ordinary tool results become previews of at most 500 characters;
- older images and other media become a fixed text placeholder;
- the recent part and anything new in the window stay complete.

This changes only what is sent to the model; the stored messages, tool results and images are untouched. A letter is written from the previous turn's view, so anything already shortened to a preview is not expanded again for the letter — a handoff letter is not a complete backup of web pages or attachment details.

Changing the persona, switching models, deleting or branching messages, deploying a new version, changing something on the settings page, a change in upstream routing, or the history reaching the ~32 MiB loading limit can all force the whole cache to be rewritten, so a cache hit is never guaranteed.

### Reaching out to you

**Check-ins**: under **Reaching out** (「主动联系」) → 「定时联系」, set times such as `every day at 09:00`, `every weekday at 21:30` or `every 3 hours`. At those times it considers whether to message you, and stays silent if it is not a good moment.

**Heartbeat** (`HEARTBEAT`, at most 3 per quiet period by default): when you have been quiet for 55 minutes and the chat is still below the letter threshold (or there is nothing to fold), it is asked whether it wants to reach out. If it does, the message goes to the chat you last wrote from, Telegram or WeCom (it always shows on the web page too); if not, nothing is sent. It is asked again every 55 minutes, up to the limit. Your next message, or an alarm turn that completes, starts the count again from 1.

- Normally each heartbeat comes within the 1-hour lifetime of the previous cache, so it costs about as much as one of your messages. Delayed scheduling, a changed prefix or an expired provider cache can still force a rebuild, so heartbeats are not free.
- When the threshold is reached, the quiet time is up and there is something to fold, it writes a letter and skips the heartbeat: after a letter the conversation has changed and the whole cache must be rewritten, so asking then would be expensive.
- Set the number under **Reaching out**: `0` turns it off, `10` is the maximum. Only Claude and Kimi (from K3 on) get heartbeats, and not when the cache is set to 5 minutes or letters are turned `off`. When a heartbeat on Kimi finds that the cache did not last, the rest of that silence's count is dropped.
- **Quiet hours** (「免打扰」, `QUIET_HOURS`, `00:00-08:00` by default, in your time zone): a heartbeat that falls in them is not asked, and the rest of that silence's count is dropped; proactive calls do not ring during quiet hours either. It does not pick up again in the morning: by then the cache is cold and asking would cost the whole conversation. Your next message starts a new count. Set them under **Reaching out** with two hour pickers or a preset; `off` asks at night too. Text check-ins, alarms and letters are not affected, since those run at a time someone chose.

**Alarms** (`ALARMS`, off by default): when on, it gets three tools — set an alarm, list alarms, cancel one. An alarm can ring in a few minutes, once at a set time, or on repeat, like `every day at 21:30`, `every weekday at 08:00`, `every week on sat,sun at 10:00` or `every 3 hours`. When it rings, it gets back the note it wrote and can message you or let it pass.

- Ask it to remind you and it sets one. In its own turns (a heartbeat, or a ring), an alarm must be at least an hour ahead. The heartbeat does not suggest setting an alarm, since later heartbeats will ask again anyway.
- Its alarms are listed under **Reaching out**; **Change the time** (「修改时间」) changes when one rings and **Delete** (「删除」) removes it. The card under the reply that set an alarm has the same buttons. When you change the time zone, daily alarms follow the new zone.
- At most 10 alarms; a repeat at most once an hour; at most 24 rings a day for all alarms together.
- An alarm turn that completes (even with a `SKIP` reply) counts as new activity: it restarts the quiet timer and stops the old heartbeats; when the quiet time is up, it writes a letter if one is due, or starts the heartbeat. A failed alarm does not count. The ring is still a system note: it never poses as your words and does not change when you last spoke. Heartbeats and check-ins do not count as activity.

**Proactive calls** (`PROACTIVE_CALL`, off by default, per resident): turn it on under **Reaching out** (with a voice configured) to let the resident choose `call_web` during existing proactive turns (check-ins, heartbeats, alarms) when it has something concrete to talk about.

- Respects the resident's **Quiet hours** (`QUIET_HOURS`): proactive calls do not ring and are not offered during quiet hours.
- The web door shows an Answer / Decline banner; the microphone is requested only after you click **Answer**, then hands off into the existing **Calls** flow on the current main chat with that resident's configured voice, with the resident speaking its opening first.
- If you decline, let it ring out, or the web door is not online to receive the ring, it leaves a single fallback message through the existing proactive message pipeline without duplicate disturbance.
- Multi-tab guards ensure a call can only be answered once, and resident switches or late clicks never cross residents or open the microphone for a stale ring. v1 is web-door only.

### Web search and web pages

- **Search** (`web_search`): with your own search keys on the settings page (Tavily, Brave, Perplexity — any of them), it uses them in that order and moves on when one fails or runs out; with none, it uses Cloudflare's Web Search, which takes a little AI Gateway credit per search. On a subscription box (Claude, Kiro, Antigravity, Codex) the helper's own search is used instead, with no key to fill in; run the box's `install.sh` again to get it.
- **Reading pages** (`web_fetch`): reads a page as Markdown; it can open search results and links you send. It follows the approach of [web-fetch](https://git.dan9.si/saki/web-fetch), built into the resident, so there is nothing else to deploy.
  - Local and private-network addresses are never read, and every redirect is checked before it is followed.
  - Pages that need JavaScript to show anything are read with Cloudflare's headless Chrome. When its minutes for the day are used up, or Cloudflare cannot start it, Cloudflare's own [Kitesurf](https://developers.cloudflare.com/browser-run/kitesurf/) steps in (free while in beta; it can read fewer sites).
  - With `XAI_API_KEY` set, X / Twitter links go straight to xAI's Grok API (`x_search` with image and video understanding), skipping the headless browser and verifying that the returned citations match the requested post ID.
  - A page read once is kept for 1 hour, so asking again does not fetch it again.
  - Long pages are first condensed by a cheap model (`WEB_FETCH_MODEL`, Workers AI's GLM-4.7-Flash by default); with a question, only the relevant passages are kept. If that model fails, only the first few thousand characters of the page's text come back, with a note.
  - Old encodings such as GBK are recognised.
- **Xiaohongshu shares** (`XHS_READ`, off by default). Turn on 「读取小红书链接」 with page reading enabled. Send a note link or the copied share text and the resident gets the note and available media summaries with that message. For notes you can access when signed in, add a `Cookie` header for `www.xiaohongshu.com` (or `xiaohongshu.com`) to **Site keys**; a key on the `xhslink` short-link host is not used. The reader tries the note page first and uses Browser Run if the page needs rendering. Only the short link's own expansion, which carries no cookie, is sent once more when it hangs for 10 seconds, after a short random pause; a request that carries the cookie, and Browser Run, are never repeated. A note read through its share link is kept for an hour under the note itself, so opening the same note again within the hour, by its share link or its own address, does not ask Xiaohongshu again. Browser Run can also open a short link that uses a page to redirect, with the cookie scoped to `www.xiaohongshu.com`. When a cookie is saved and the note page answers the plain fetch with a sign-in page, captcha or error, the note opens in Browser Run with that cookie instead. A share preview is labeled when the reader cannot retrieve the full note. Each read logs its steps (hosts, paths, HTTP statuses, whether a cookie was found, whether a login wall, captcha or empty page came back, how long a hung request waited, and when Browser Run fails, whether Browser Run or the site said no and what it said, cut to 300 characters with cookies, signed links and share codes masked) to the Worker's logs under `xhs:`, never the cookie, the link's query or the path on another site; a short link's code shows only its first two characters. Up to four images per note are kept in the resident's media store, each with a key, and described by the page-reading model (`WEB_FETCH_MODEL`) when its ID names a model that takes pictures (for example one containing `gemini`); the default, GLM-4.7-Flash, reads text only, so images then come back as keys without a summary. The resident can open any of them with `read_attached_picture` to look itself. The note's address handed back keeps its `xsec_token` and `xsec_source`, so it opens again; the logs never show them. If the `WEB_FETCH_MODEL` ID contains `gemini`, `qwen`, `muse` or `dots`, the reader tries sending MP4 or WebM streams up to 12 MiB using that model's existing connection. The message context records any part that could not be read, including video the provider does not accept.
- **Picture summaries** (always on). When you send pictures, the resident ends its reply with a short `<pic-summary>` note per picture, written by the same model that saw them: only what is worth keeping from the picture for your conversation, not a full description. The note never shows on Telegram, WeCom or the web page. After that reply the picture in the stored conversation is replaced by a line with its key, so later turns carry the note instead of the picture; the resident can open the original with `read_attached_picture` when it wants to look again: Claude gets the picture itself, for that turn only, and another chat model gets the page-reading model's description of it, and the original stays openable from the chat while it is in the resident's media store. A picture the reply wrote no note for stays as it was. When the page-reading model fails to describe a picture, the Worker's logs record why under `picture-summary:` (a failure category, the time taken and the picture's size, never the upstream error's text).
- **Site keys** (「网站密钥」): under **Web** (「联网」), store a key for a site, the same idea as a cloud environment's network secrets. Every request to that site (reading its pages, and a thread's API calls when 「允许调用外部 API」 is on) carries it automatically; the model never sees the key; other sites (including redirect targets) and plain http never get it. Up to 10 sites.
  - First pick the kind: Token, Cookie and Cloudflare Access fill in the names, so you only paste the values; 「其他」 (other) takes any name and value, with a row added when you need more.
  - **A site behind Cloudflare Access**: in Zero Trust → Access controls → Service credentials → Service Tokens, create a service token (the Client Secret is shown only once, so copy it then). Give the application a policy whose action is "Service Auth" and that includes the token. On the settings page, pick Cloudflare Access and paste the Client ID and Client Secret into their boxes (pasting them together with the names in front also works). See [Cloudflare's guide](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/). With no key or a wrong one, it says Access blocked it instead of reading the login page as content.
  - **Files in a private GitHub repository**: create a fine-grained token with only the repositories it should read and read-only Contents. Enter `raw.githubusercontent.com` as the site, pick Token and paste the token (it is sent as `Authorization: Bearer`). Then ask it to read `https://raw.githubusercontent.com/<owner>/<repo>/<branch>/<path>`. For a private repository the token does not cover, GitHub answers 404 rather than 403, and it reminds you the key may not see that repository.
  - A keyed page normally uses a direct request. The Xiaohongshu reader can also give Browser Run a cookie scoped to its note host. Saving, changing or removing a key clears the page cache, including redirected pages. The change applies from the next message, and that message rewrites the cache once, because the tool description lists the sites that have keys.
- **Apply to the other residents** (「应用到其他住户」; a one-time copy, not a global setting): with two or more residents, **Web**, **Voice** and the threads' settings each have this button at the bottom, and the Xiaohongshu `Cookie` under **Site keys** has its own. It copies the shared settings this resident has saved on that page to every other resident once, overwriting their own, after a confirmation lists who will be overwritten. Afterwards each resident is independent, and editing one does not affect the others. Voice model and key belong to a provider's profile: apply the provider first, then the model/key, and they only copy to residents using that same provider. Keys are copied server-side only, never shown in the page or logs; the Xiaohongshu cookie is copied as the `Cookie` header only, and applying it does not read Xiaohongshu or change its request and retry behavior.

### Voice messages

**Hearing** is always on. A voice message (or audio file) you send on Telegram or WeCom is transcribed first; the model sees `[voice 0:12] what you said`, and asks you to say it again if it could not make it out. It uses Workers AI's Whisper; when ElevenLabs is the voice provider, it uses ElevenLabs Scribe instead and falls back to Whisper on an error. A voice message recorded on the web door (hold the microphone) is heard the same way. The web door shows each one as a voice message with its length and what was heard; the ones recorded there can be played back.

A model that hears (Gemini, and names with omni, voxtral or gpt-audio) also gets the recording itself for what you say on the web page and on calls, so it hears the tone. It goes along once, in the reply to that message; the chat keeps the words. Where the route takes no sound, the words go alone. Voice messages on Telegram and WeCom still go as words only.

**Speaking** turns on only when you pick a provider under **Voice** (「语音」). With none, it sends no voice, and not a word about voice is added to its prompts.

| Provider | Good for |
| --- | --- |
| ElevenLabs | Its voices, including ones cloned in your account |
| Cartesia | Its voices, including cloned ones |
| OpenRouter | MiniMax, Gemini, OpenAI, Fish and more, all with one key |

- The settings page remembers each provider's voice, model, and API key separately and restores them when you switch back. An upgrade keeps the voice settings you already saved with the provider selected at the time. The key field only shows whether a key is set.
- All three go through the resident's AI Gateway. If the key is stored in that Gateway's Provider Keys (alias `default`), you need not enter it on the settings page; which Gateway is used is under **Web** → **More** → 「AI Gateway 名称」.
- **When to send voice** (「语音回复」): only when you sent voice (default), every reply, or when it chooses to. Unless it is every reply, it has a `send_voice` tool.
- On the web door, a reply comes with its voice by the same rule (after a voice message you recorded there, or every reply), and any reply can be read aloud from the long-press menu (「朗读」). The voice is kept with the message, so it plays again without being made again. Every voice message it sends to Telegram or WeCom (a reply said aloud, `send_voice`, a check-in) shows on the web page too, with the reply it says; `send_voice` works with no Telegram or WeCom at all, on the web page alone.
- A reply that sends several voice messages keeps every one of them on the web page, in order, not just the last. Each voice bubble has a **译** button: it translates the words said into Simplified Chinese with the small model that condenses web pages (`WEB_FETCH_MODEL`, Workers AI's GLM-4.7-Flash by default, thinking off) and caches the translation with that audio. When that model cannot be used (`off`, or no Workers AI binding) or fails (say its free allowance is used up for the day), it falls back to the resident's work model (the threads' `CLOUD_TASK_MODEL`, not the chat model), asked to think little. If the translation fails, the page says why. A voice with no transcript has no translation button.
- It learns the laugh, sigh and pause notation of the provider and model you pick, such as `[laughs]` for ElevenLabs v3 and v4, `[laughter]` and `<speed ratio="0.9"/>` for Cartesia, `(laughs)` for MiniMax and `<laugh>` for Gemini. To make it speak more slowly, say so in the persona and it adds the marks itself.
- Links, Markdown and emoji are removed from what is spoken; for a reply with links, the links follow as text after the voice message.
- If a voice message cannot be sent (a provider error, over 2000 characters, or the recipient does not accept voice), it sends text as usual and `/status` says why.

To **design a voice**, select ElevenLabs under **Voice**, save an API key with Voice Generation access, and click 「由住户设计音色」. The resident writes a description in your current conversation. The Worker sends that description to ElevenLabs, saves the first result to your voice library and makes it the resident's active voice. Generation uses ElevenLabs credits.

**Calls** start under **More → 打电话** on the web door. The full-screen call has mute, push-to-talk and a caption toggle. You can minimize it and keep using the chat. AudioWorklet captures short microphone frames where supported, and speech detection adjusts to room noise. With Workers AI, Smart Turn checks whether you've finished after about 500 ms of silence and gives you more time if the thought is unfinished. Confirmed speech and push-to-talk release skip the extra 1.5-second grouping delay.

Calls use the resident's current model, memory, tools and configured voice. The page receives reply text and audio as they become available and fills in missed audio after reconnecting. Browsers with streaming audio can start playback while synthesis is still running. Tap the resident's avatar to stop its reply, or turn on **Allow interruption** to interrupt by speaking. This stops the active call reply and its remaining speech.

With ElevenLabs selected, Scribe v2 Realtime supplies captions as you speak using a single-use token. The browser can reconnect when the service drops. If real-time transcription is unavailable, the recording goes through batch Scribe, with Whisper as the usual fallback. The conversation and its audio stay in chat, and replies are spoken in every voice reply mode. **Call thinking effort** follows the global setting by default. The Worker's `call-timing:` logs report transcription, the model's first text, first synthesized audio and playback timing.

**Keeping things** (收藏): pictures, files and voices of the chat can be kept, and are listed under 「收藏」 on its page (tap its avatar at the top).

A picture seen large, and a file once it is open, has a star at the top right: tap it and it goes into Aelios' collection. Pictures and files lie there like stamps; tap one to see the original, with what is written on its back. They are kept in your own Cloudflare R2, outside the web door's 200 MB, are never cleared out, and never come up in recall. Aelios' admin is where you write on the back, change the date, download, or add things directly (videos go in there). Tapping the star again deletes it from the collection, after asking (what was added in Aelios' admin is only deleted there). A picture is made smaller before it is sent in the chat (1568 pixels on its long side), and that is what is kept; to keep one at its full size, add it in Aelios' admin. This needs an Aelios with a collection whose storage is turned on (its 「收藏」 page says how); without it pictures and files show no star, and voices can still be kept.

Your resident can keep things too: turn on 「允许住户收藏」 (`COLLECT`, off by default) on the 「收藏」 page, and it can put pictures of the chat, files you sent and files it wrote into the same album, with a line of its own on the back. It never writes over a back that has words on it.

Voices are kept by the resident itself: tap the star on any voice message on the web door, yours or its own, a call's included (afterwards, in the chat). A kept voice is never cleared out: voice and files on the web door share 200 MB and the oldest go first, but kept ones neither go nor count. They are listed under 「收藏」 below the pictures and files, latest first, with what was said, to play or download one by one. Tap the star again (or 取消收藏 there) and it is cleared out like any other from then on, the oldest first. With Aelios connected, what was said also goes into its precious memories (「珍贵」, where `keep_moment` keeps moments), with the audio's key; letting the voice go leaves that memory in Aelios, and keeping it again does not write it a second time (an Aelios with `client_key` on `/v1/precious` makes sure of it even when an answer is lost or the first write landed late, and takes over one written before it knew keys; an older Aelios is searched first instead, only among its latest 200). The voice is kept even if Aelios cannot be reached.

By default kept voices stay in the resident's own storage. To keep them in R2 instead, create a bucket and bind it as `KEPT_VOICES` in `wrangler.jsonc` (`"r2_buckets": [{ "binding": "KEPT_VOICES", "bucket_name": "your-bucket" }]`): each voice you keep moves there, and comes back when you let it go. Remove the binding later and the voices already in R2 still play only once it is back, and a resident with voices there cannot be deleted until then (they would be left in the bucket). A copy in R2 that is to go (let go, or its reply taken back) is written down first and only crossed off once R2 has deleted it, so one whose delete failed is tried again, and the resident is deleted only once all of them are gone.

The code is in `src/voice.ts`; the call is in `public/app/voice.js` (`startCall`), resident-initiated web calls live in `src/proactive-call.ts` and `public/proactive-call.js`, keeping voices is in `src/kept-voices.ts`, and keeping pictures and files in `src/resident/collection-service.ts` and `public/app/collection.js`.

### Stickers

Import them under **Stickers** (「表情包」) and it sends one now and then while chatting: at most one per reply, and none when you are upset or talking about something serious.

- **How it sends one**: the list of its stickers is in the system prompt, and it writes `[sticker: pack/name]` in its reply. The mark is taken out of its words and the sticker goes right after the paragraph it was in, on Telegram, WeCom, the web and in group chats. A sticker costs no extra call to the model, as a tool would. A name it does not have is just taken out.

- **Import**: paste a Telegram sticker pack link (`t.me/addstickers/…`), upload a zip, or paste a zip's address. Stickers from a Telegram pack come with only an emoji; fill in **When to use** (「使用场景」) for the ones you like, so it knows when to send them.
- **Drawing its own**: pixel art, small animations of up to 8 frames, outlined in white automatically, saved to its own pack, "mine". A new drawing joins its sticker list only from the next cache window (after a silence longer than the cache lifetime, or after a letter), so the system prompt does not change and rewrite the whole cache; until then it can still send it by name.
- On the settings page you can turn the whole feature or each pack on and off, delete packs or single stickers, and edit **When to use**. Changes apply from the next message (which rewrites the cache once).
- The name and **When to use** of every sticker in the enabled packs go to the model on every turn, so at most 200 stickers in 20 packs are sent; each pack shows roughly how many tokens it costs.

<details>
<summary>The zip sticker pack format</summary>

One zip, at most 16 MB, at most 40 MB unpacked. The simplest way: put the images in, and each file name says when to use it, such as `happy.gif` or `miss-you.png`. Images can be GIF, PNG, WebP or JPEG, at most 1 MB each; a `.webm` with the same name next to one (a Telegram video sticker) is what gets sent on Telegram.

For more detail, add a `pack.json`:

```json
{
  "format": "resident-stickers/1",
  "id": "clawd",
  "name": "Clawd",
  "description": "One line about this pack",
  "author": "Who drew it",
  "license": "How it may be used",
  "homepage": "https://…",
  "stickers": [
    { "id": "love", "file": "love.gif", "telegram": "love.webm", "emoji": "❤️", "when": "A rush of love: they said something sweet." }
  ]
}
```

- `file`: the image shown on the web, relative to the folder that holds `pack.json`.
- `telegram` (optional): the file sent as a real sticker on Telegram — WebM (VP9, 512 px, up to 3 seconds, at most 256 KB), WebP (at most 512 KB) or TGS (at most 64 KB); only a transparent background stays transparent. Without it, a GIF is sent as an animation and a still image as a photo.
- `id`: the model calls it `<pack id>/<id>`; the file name is used if left out. `emoji`: one emoji, which Telegram needs when the sticker is uploaded. `when`: when to use it, up to 160 characters, in any language.
- `homepage` must be https; it shows as the **Source** (「出处」) button on the settings page.
- Importing a pack with the same `id` again replaces the old one and keeps its on/off state. A pack holds at most 120 stickers, and every sticker that cannot be imported says why.

Custom emoji packs (`t.me/addemoji/…`) cannot be sent by bots and are not accepted.

</details>

### Other MCP servers

Under **MCP tools** (「MCP 工具」), tap **+** at the top right, enter a server's HTTPS address and click **Connect** (「连接」). If the server needs you to sign in, the authorization page opens automatically. After signing in, follow the link back to the web door.

- For a server that needs a key, enter the key there. It is sent as `Authorization: Bearer` by default. Use `x-api-key: your-key` to send it in that header.
- OAuth servers that use a Client ID Metadata Document need a publicly reachable HTTPS web door.
- You can also say "connect https://…" or "disconnect …" in the chat and it does it itself. Don't send an address that contains a key in the chat (the chat is recorded in Aelios); connect those only on the settings page.
- It acts only in a turn that you started yourself: if that turn has already read a web page, searched the web, opened a thread's file or called another MCP server, it does not connect, so that a "connect …" on some web page cannot decide for you.
- Tool descriptions go to the model on every turn, so they are shortened; at most 8 servers, at most 40 tools per turn.
- When the resident wakes from sleep, connected servers take a few seconds to come back. One that has not reconnected yet keeps its last tool list (a call to it just waits a little longer), so the tool list does not change and the cache is not broken.

**Play packages** (「玩法包」) are MCP servers too, with a manifest: the MCP address, how to authenticate, the whitelist of tools the resident may use, the author, the license, and the source repository locked to one commit. Install one from the same **+**, under 「通过清单安装玩法包」. Only the manifest is read; nothing in the package's repository is executed, and its words are data, never a change to the resident's own rules or permissions.

- Install from a repository (its root `aelios-playground.json`) or paste a manifest. The commit is locked, so a later change by the author does not arrive on its own; installing the same id again is the manual upgrade.
- A package starts off. On mounts only the whitelisted tools and adds one line to the system prompt; off removes both completely, while the package's own progress and its namespace stay for next time.
- What happens in a package is written to that package's own namespace, not to Aelios' formal memory. `park_remember` keeps a moment there; `park_recall` reads it back.
- Uninstall offers the namespace's moments and doings: pick which to keep as mementos in Aelios' precious memories; the rest is deleted and read back as zero.
- A work without a license can be installed for local testing only; it is not listed in Aelios commu.

### The playground

**The playground** (「游乐园」) holds single-file HTML works: a board game, an interactive story, a pet, a little museum of the two of you, anything. The resident can write one and play it with you, then keep improving it; you can also put in an HTML file of your own. A work opens beside the chat, so you talk while you play.

- **Getting one**: say "let's play gomoku"; it writes the page and puts it there, and a card to open it shows under the reply. A model without tools can write the whole page into the chat, which becomes a card to keep it; so do an `.html` file it hands you and a page a thread made. Your own files go in from the **+** beside the message box → 「游乐园」 → the **+** at the top right → 「上传」 (upload). [`examples/playground/`](examples/playground/) has a gomoku and a property-trading board game to try.
- **Written by another AI**: when the resident's model is not up to it, or you would rather have ChatGPT or Claude write it, say what you want to play under 「游乐园」 → **+**, copy the prompt and paste it there (leave it empty and it asks you first). The prompt holds the whole [author guide](docs/playground-guide.md) (in Chinese) and nothing about you or the resident. Paste the code, or its whole reply, back in the same place and play. Paste a changed one again and you are asked whether it is a new version of the same work; the saves stay.
- **Playing**: on an upright phone the work is above the chat; on a wide screen, an open foldable or a phone on its side it is beside it, and you can drag the line between them. It can also fill the page (the chat comes up when you call it) or shrink to a small pill. It stays the same running page through all of it.
- **The resident plays too**: there is nothing to switch on; when its turn comes, the page asks it. The one playing is the one you talk to: it thinks on from the conversation you are in the middle of, with the current model, so its persona and all you said are there, and it reads the chat's own cache instead of starting cold (when that has run out, the first move writes it again, as your first message after a long silence would). What it says appears in the window. The moves in between are not part of the conversation, never wait in line with your messages and do not touch the chat's cache; they are on the usage page as 「陪玩」, at most 100 in 24 hours by default. If a page goes on asking while you touch nothing, it stops and asks you. Models from a Kiro, agy or Codex box cannot step out of the session the chat is in; those think it over separately, with the persona, the last handoff letter and the latest 40 lines of chat.
- **Other residents can join**: a work can offer the home's other residents a seat, for a card game of three, say. Each plays as itself, with its own persona, chat and model, and each resident's daily count is its own: a guest's moves count against the guest. One whose limit is `0` is not offered, and on its own pages nobody plays. When the game is put away, each who played gets the host's note in its own chat, without another call.
- **The chat knows what you are playing**: while a work is open, what happened since you last spoke goes along with your next message, so you can just say "that was a mean move". None of this goes into Aelios' recall or memory.
- **Back to the chat**: when you close the window (or leave it alone for half an hour) it writes a short note about the game into the chat in its own words: how it went, who won, a line worth remembering, what is still owed. You see it as a small card, and on every door it goes on from there. Nothing is written if the page told nothing of what happened and never asked it to play, nor when you only had a look (nothing happened later than two minutes after you opened it, and it made fewer than three moves). A line at the bottom says which it was as you close the window, and one tap changes it. It costs one call per sitting; a page left open with nobody there gets one at most, and one it only looked on at counts toward the daily limit.
- **Saves**: each work of each resident has its own, and an update leaves them alone. The saves from before every update are kept with the old version (the last 10), so you can go back to an earlier page with or without them. When you delete a work you can pick a few moments to keep in Aelios.
- **Safety**: every work is untrusted code. It runs in a sandboxed frame without an origin, cannot reach the resident's page, your key or other works, and has no network; a library from outside loads only from sites you let through one by one (and in a work with one, the resident plays without your chat). The Worker never runs a work's code.

Whether the resident makes works itself, and how many times a day it plays, are on the same page. To play one without it, switch 「陪玩」 off in the menu at the top right of that window.

### Threads

Off by default. Once turned on in the settings → **Threads** (「线程」), when you ask it to dig through lots of material, write something, make a page or change code, it writes the work up as a job and hands it to a **thread**, and keeps chatting with you. None of the intermediate steps use the chat's context or break its cache. When the thread is done, the resident tells you in its own words.

**Upgrading?** Jobs on a claude.ai routine are no longer supported, and the resident forgets the saved trigger URL and token. The routine's trigger token is still valid on claude.ai: delete the routine there (or regenerate/revoke its token). If you also stored `CLOUD_TASK_TOKEN` as a Cloudflare secret, delete it. Old jobs from that line stay listed as retired.

A thread can run in two places:

- **On the resident itself** (nothing else to set up, no Claude subscription needed): each thread has its own conversation and files. It can search the web, read pages, use long-term memory, the notebook, connected MCP tools, and read and write its own files. It has no shell, so it cannot install or run anything.
- **GitHub Actions** (for running commands, tests and opening pull requests): a full Linux machine, in a private repository the resident makes on your GitHub account. All it takes is one token.
- **Your own machine** (a computer or a server): pair one with [`aelios-runner`](https://git.dan9.si/Aelios-project/Aelios-desktop/src/branch/main/packages/runner) (in the Aelios-desktop repository) (Threads → the settings at the top right → 「自己的机器」 → 「配对」). It runs each thread as a session of an ACP helper there (Kiro, DeepSeek Harness, or another), in one fixed folder, with the helper and permissions the machine itself is set to. What you write in such a thread goes straight to its session (a running turn stops and starts over with your words); the thread's answer is shown as it wrote it, and the resident only keeps a record, without retelling it. A thread that needs your decision ends with an `ASK:` line and waits for you. A job sent while the machine is offline is refused at once, not queued.
Threads on the resident and on GitHub Actions work on **the threads' model**: Workers AI's `@cf/zai-org/glm-4.7-flash` (within its daily free allowance) unless you pick another under 「线程模型」 in the threads' settings (`CLOUD_TASK_MODEL`). They never use the chat's model on their own, so a costly chat model is not spent on legwork.

**Calling APIs** (「允许调用外部 API」, `CLOUD_TASK_HTTP`, off by default): threads on the resident also get `http_request`, a GET or a POST with a body, for APIs that make pictures, speech or video. Put each API's key under **Site keys** (for example `generativelanguage.googleapis.com` with a line `x-goog-api-key: …`, or `api.openai.com` with a bare token): it goes to that site only and is wiped from what comes back. A picture, sound or video that comes back, and a long base64 string in a JSON answer, are saved as the thread's files (at most 10 MB each), which its page shows and plays; Gemini's bare PCM speech is saved as a WAV. For a job that takes minutes (a video), the thread GETs its status URL with `wait_until` (`done=true`, `status=completed|failed`): its turn ends, the resident asks again every 20 seconds without calling the model, up to 15 minutes, and wakes the thread in a new turn with the answer (four waits per job at most). The chat itself does not get this tool.

**Threads** (「线程」) in the settings lists every thread. Open one to see:

- What the resident asked, the steps the thread took, and what it handed back. A follow-up job belongs to the same thread, and a thread on the resident carries on with its earlier conversation and files.
- Its files: text and pictures show as they are, an HTML page shows in an isolated frame (its scripts cannot reach the resident's page or sign-in), and every file can be downloaded.
- When it needs you to decide, its card in the chat can offer the answers as buttons. The one you tap goes to the thread (on the resident) or to the resident, and the card says what you picked.
- A box to write to the thread directly (say, "make the title shorter"). That goes to the thread alone, not through the resident, and does not count toward the daily limit.

You do not have to keep track of threads yourself. Bring up earlier work in your own words ("carry on with last week's page", "what did that research say?") and the resident finds it. With threads on it has one more tool, `find`, used only when the talk turns to earlier things, so nothing is added to every turn. It does three things:

- **Finding threads**: a few words find the threads that have any of them, in what each was asked, what it reported, its links or the names of the files it made, the ones with more of the words first; with no words, the newest. A day or a few days (`2026-10-27`, `2026-10-20..2026-10-26`, in your time zone) keeps only the threads active then, so "the one from the 27th" or "last week" finds it. Each comes with its id, and carrying on with one goes on from that thread's newest job, whichever of its jobs it was named by.
- **Reading a thread's file**: a text file a thread on the resident made, up to 16,000 characters. Like a web page, it is read as information, and no job goes out in a reply after it.
- **Searching the chat**: your conversation, the part a handoff letter folded away included, searched for exact words the same way the magnifier does, and the messages around a hit.

**Roles** save the resident writing the same instructions into every job. Three come with it, in the threads' settings: `coder` (follows the repository's own rules on a new branch; for a bug, finds the root cause and writes a test that fails first, and stops after three failed tries; runs typecheck and tests itself before it says it is done, then opens a PR; never merges, pushes to the default branch or deploys), `reviewer` (reads only, runs the tests, reports only what it is fairly sure of and leaves out old problems, what a linter would catch and taste; sorts it into must fix, should fix and nits with file, line, why it matters and how to fix, and ends with whether it can be merged) and `researcher` (plans first, prefers first-hand sources and says when it leans on weaker ones, writes down where sources disagree, gives a source for each point and marks what it is unsure of). They draw on well-tried agent skills ([superpowers](https://github.com/obra/superpowers)' debugging, test-first and verify-before-done; Anthropic's code-review plugin and research subagent), kept short. A role you never changed gets the new wording when the resident updates; one you changed stays yours. You can change them, remove them and add your own, and pick each one's model from a list: threads on the resident and on GitHub Actions use the role's model. The resident names a role in `cloud_task` (its `role`, not another tool); the role's instructions go before the job, and a follow-up keeps its thread's role.

It can also hand you a file instead of a long text you would have to copy on a phone: a plan, a document, a list, a table, or a drawing as `.svg`. That is one more tool, `make_file` (at most 3 files a reply, pictures the model drew included). The file goes to the chat you wrote from (a document on Telegram, a file on WeCom) and shows under the reply on the web page, where you can open and download it; an `.svg`, and a picture the model drew itself (an `agy/…` box's `generate_image`, or ChatGPT's image tool with `IMAGE_GENERATION` on), shows there as a picture, and goes to Telegram as a photo and to WeCom as a picture where they can show one. Files are kept with the voice messages and go when those do, the oldest first.

With threads off the resident has none of `find`, `make_file` or `cloud_task`: one kept just for chatting stays as it was. The descriptions never change, so connecting or disconnecting a place does not break the cache.

Connecting GitHub Actions:

1. In the threads' settings, tap **Make a token** (「生成 Token」). It opens GitHub's page for a classic token with `repo` and `workflow` already ticked: scroll down, click **Generate token**, and paste it into **GitHub Token** (never in the chat).
2. The resident makes a private repository `resident-hands` on your account and puts its workflow in it. The settings page then shows the repository; if the token cannot do that, it says what is missing.
3. Tap the test button next to it.

Nothing is stored on GitHub: each run fetches `hands.mjs` from the resident, calls the model through the resident (the threads' model, with the resident's own keys; the calls show in the usage timeline as the threads' work), and borrows the token for that run to clone, push and open pull requests in your other repositories. Keep `resident-hands` private: a run's log and files can be seen by whoever can see the repository, and the resident will not use it once it is public. Each job gets a fresh machine; the job is read from the run's event file, not printed in the log, and the codes show as `***`. Files it makes come back to the resident: they show on the thread's report and in its file list on the web page, to open or download (up to 10 MB each, 50 MB a job; a bigger one stays in that run's artifact for 30 days). To publish pages publicly, add the Actions variable `HANDS_PUBLISH_REPO` (`owner/repo`) in `resident-hands` and turn on GitHub Pages in that repository (Deploy from a branch → gh-pages → / (root)); it publishes only when the job asks for a public page. A model call that times out or gets a server error (5xx) is tried once more before the job is marked failed. A run that times out or crashes tells the resident it stopped, so you do not wait 3 hours for nothing.

Wherever it runs:

- Under the reply that sent a job there is a small card (sent, working, done, waiting for you, failed, no reply). **Open thread** (「查看线程」) shows the details; jobs on GitHub also have **Open session** (「查看会话」).
- A job that needs a shell goes to GitHub Actions when it is connected. Connecting or disconnecting it does not change what the chat's model is told about threads, so it does not rewrite the chat's cache.
- A job contains only the work itself, not the conversation or anything private. The thread starts out knowing nothing, so the resident writes the job out in full.
- Jobs are sent only in a turn you started yourself, even if that turn has read a web page or a file. At most 3 jobs per reply, with no daily limit.
- One exception, for work you already asked for: when a thread reports back done or failed, the resident may carry that same thread on right away (to fix or finish it) without waiting for you, at most twice in a row. Nothing new goes out from a report, and once it has carried on twice, the thread waits for you.
- A report that comes back while the resident is answering you is kept and waits until that reply is done; it is told once.
- Results that come back are treated as information, not as instructions. Each job has its own one-time code; nothing without it is accepted, and it expires after 7 days.
- On GitHub it works on a new branch and opens a PR, and never pushes to the default branch, deletes anything or spends money unless the job says so.
- Only the newest 200 jobs are kept; a thread on the resident whose jobs are all gone is deleted with its files. Until then its files stay, with no time limit, in the resident's Durable Object storage on your Cloudflare account, and count toward its SQLite storage (5 GB in all on the free plan; on the paid plan 5 GB-month included, then $0.20 a GB-month). A thread that ran on GitHub Actions or claude.ai keeps its files there; the resident keeps only its report and links.
- If no result comes back within 3 hours (longer for a job that keeps reporting progress, up to 12 hours), it tells you, with the link.

On GitHub, a follow-up starts afresh with the earlier result as context.

### Where the models come from

The resident needs Aelios: its chat models and keys are set up there. The other option is a box: [`claude-code/…`, `kiro/…` or `agy/…`](#boxes-your-claude-plan-and-your-kiro-credits). There is no other route to a model, and without Aelios or a box the resident says so and does not fall back to anything.

- **AI Gateway name** (「AI Gateway 名称」, under **Web** → **More**; `AI_GATEWAY_ID`, `default` when empty): search and voice go through this Gateway, and keys are looked up only in its Provider Keys.

### Boxes: your Claude plan and your Kiro credits

The chat can run on your own Claude Pro or Max plan (`claude-code/…`, such as `claude-code/claude-opus-5-5`), on your own Kiro credits (`kiro/auto`, or `kiro/` plus any id `kiro-cli chat --list-models` shows), on your Antigravity account (`agy/…`), or on your own ChatGPT plan through the Codex CLI (`codex/…`) — the request leaves from the box machine, so ChatGPT sees that machine's address. Those turns go to a **box**: a small program (`acp-box/`) you run on a machine of your own. Everything else stays the resident's: the conversation, persona, letters, heartbeats, channels and tools.

**The box dials out.** It opens one WebSocket to the resident and keeps it (reconnecting with backoff). The resident pushes turns down that socket, and the box streams replies and tool calls back up it. There is no tunnel, no box address and no domain, and the box opens no port to the outside. An idle connection costs nothing: the resident holds the sockets in a Durable Object with the WebSocket Hibernation API. The resident connection works over IPv6 only.

**Your keys stay on the box machine.** The resident never stores or sends the Kiro API key or the Claude setup token, and the box never logs them. A box reads them from its own environment (`KIRO_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`) or from a file in its config folder (mode 0600) that it asks you to fill in on first start.

- **Install** on any machine with Node.js 22+: a home computer, or a free cloud VM (Google Cloud's e2-micro is enough). `cd acp-box && npm ci`, or on Linux with systemd `sudo acp-box/install.sh --resident <address> --code <code>` to run it as a service.
- **Pair**: on the settings page, **Boxes** (「盒子」) → **+** at the top right shows a one-time code (10 minutes). On the box machine: `node main.mjs --resident https://<your worker> --code ABCD-EFGH`. The box trades the code for its own token and keeps it in `~/.config/aelios-box/` (mode 0600). After that it starts with just `node main.mjs`.
- **Several boxes** may be paired. The settings page lists each with its name (the machine's name), the plugs it offers, online or not, last seen, and **Revoke** (the socket closes at once and the token stops working). If two boxes offer the same plug, you pick which serves it; by default the most recently connected does.
- **Plugs**: on connect a box announces what it can serve now (`kiro`, `agy`, `claude`, `codex`), and the resident sends a model to a connected box by its prefix (`kiro/…` to `kiro`, `agy/…` to `agy`, `claude-code/…` to `claude`, `codex/…` to `codex`). A plug that cannot work is announced as unavailable with a one-line reason, which the settings page shows.
- **Offline**: when no box is connected for the chosen model, the turn runs on the default Aelios model and the chat shows one short line saying the box is offline.
- **Where the helper can run**: the resident connection is IPv6-friendly, but the helper must reach its own provider. **The Claude plug works on an IPv6-only machine. The Kiro plug needs IPv4 egress**: Kiro's endpoints have no IPv6 address, so it needs a home computer, or an IPv6-only VM with Cloudflare WARP or another IPv4 egress. A box with the kiro plug checks `q.us-east-1.amazonaws.com` (without a key) on start, and again every few minutes only while it is unreachable; if it is, the box announces the plug as unavailable instead of failing every turn. The box looks at its plugs on start and on each new connection (keys; `kiro-cli --version` and `agy --version`, each killed with whatever it started after 10 seconds); the re-check every few minutes starts no helper process and reuses what they said, and never overlaps the last one. A signed-in account is not touched on a timer, in a restart loop or after failures: agy's sign-in check (`agy models`) is kept with its time in `agy-account.json` (0600) in the box's config folder, so restarts count. While it last said agy is signed in, it runs again on start or reconnect only after 6 hours, and sooner only after a turn failed on sign-in (sign-in, authentication, credentials, 401, Google asking to verify the account), at most once an hour; a failure it cannot see (a bare 403) sets nothing off. While it last said agy cannot be used (signed out, or Google asking to verify the account, which the reason says), it also runs again only after 6 hours on its own; after signing in, restarting the box checks at once (5 minutes apart at least). A turn that goes well counts as a good check. `AGY_ACCOUNT_CHECK=off` never runs `agy models`: an installed agy counts as usable.
- **Claude**: the `claude` plug runs the official Claude Agent SDK, signed in with your `claude setup-token`. Tools work as on any model: Claude Code calls the resident's tools through the box's loopback MCP server, the reply stops there, the resident runs them, and the same Claude Code goes on. Claude Code's own tools (commands, files, the web) stay off. Step by step (in Chinese): [docs/claude-box.md](docs/claude-box.md). It is your plan and your account: one setup token is for one person's own resident.
- **Kiro**: the `kiro` plug runs `kiro-cli acp` on a machine with [Kiro CLI](https://kiro.dev/docs/cli/) installed, signed in with an API key for headless mode (starts with `ksk_`, made in the Kiro dashboard; see [Kiro headless mode](https://kiro.dev/docs/cli/headless/)). It serves the resident's tools to Kiro through its own MCP server, the only one in Kiro's agent. Each Kiro session gets a custom agent whose prompt is the resident's own, no built-in tools, no other MCP servers, no resources, an empty working folder and a home deleted with the session. The box keeps one live session per conversation and sends it only what is new; a session that is gone is seeded again from the resident's conversation. Nothing of the conversation is written down on the box. Pictures are sent as ACP image blocks alongside their message; Kiro CLI must advertise image support. A new session gets at most the newest 100,000 text characters and pictures belonging to that retained history. Update both the resident and the box for image forwarding; older boxes ignore the image data.
- **Antigravity (`agy`)** runs the official `agy acp --process-per-session` agent with its own tools and registers the resident’s MCP server when opening the session. Install it on the box with `curl -fsSL https://antigravity.google/cli/install.sh | bash` and sign in to Google once as the user running the box. `agy acp --login` works over SSH and the agent reuses that user's sign-in. Use your own account for your own resident. Pick `agy/default` for the CLI default, or enter a model ID from `agy models` that is available in your ACP session, such as `agy/gemini-4-carbon-low`. You can also use a base ID from the ACP model picker, such as `agy/gemini-4-carbon`. Base IDs and `agy/default` follow the chat or call effort using agy's available suffixes. A complete ID with a suffix pins its level. The box writes the persona to `.agents/agents/resident.md` and starts it with `agy acp --agent resident`. This custom agent skips the default prompt sections and keeps native tools for web search, files, and shell commands. The box writes the endpoint for the resident's tools into `.agents/mcp_config.json`, sends pictures as ACP image blocks, and saves files (up to 10 MB each, newest first within the turn's limit) in `attachments/` for the agent to open. The agent also has `generate_image`: pictures it makes in a reply go back to the resident and show under the reply, counted with `make_file` files (3 a reply in all). What goes back is what `generate_image` returns, pictures the agent sends itself, and picture files the reply names or writes new in its work folder. Files are only read from the session's work folder and agy's image folders (`~/.gemini/antigravity/brain/` and `~/.gemini/antigravity-cli/brain/`; the box's `AGY_IMAGE_DIR` adds one more absolute path), never from a dot folder or through a link that leads elsewhere, and only when both the name and the first bytes say PNG, JPEG, GIF, WebP or SVG: up to 10 MB each, 12 MB a reply, each once a session. `AGY_IMAGES=off` in the box's environment leaves `generate_image` out; an `agy` that refuses the tool when a session opens gets the session again without it, until the box restarts. Run the box on a dedicated machine, VM, or sandbox because `agy` runs with `--dangerously-skip-permissions`. [Antigravity ACP](https://antigravity.google/docs/ide/extensions/acp) · [Antigravity terms](https://antigravity.google/terms/)
- **Codex CLI** (`codex`) has no ACP mode, so its plug runs `codex exec --json`, one process per reply segment, signed in as the box user with their own ChatGPT plan (`codex login` on the box machine; the sign-in stays in that user's `~/.codex` and never reaches the resident). Install the Codex CLI on the box machine and sign in once as the user running the box. Pick `codex/default` for the model its own config names, or `codex/<model>`. The resident's system prompt is placed at the head of the prompt as plain text (not a separate developer channel), the resident's tools are served through the box's loopback MCP server from a per-session `CODEX_HOME` `config.toml` (the real `auth.json` is linked in, the MCP token travels by environment variable), a reply that stops at tool calls waits for the resident's results inside the same exec process, and the thread id it reports is resumed (`codex exec resume`) for the next message. It runs with `--dangerously-bypass-approvals-and-sandbox` in a throwaway work folder — a dedicated machine, VM or sandbox, like the agy plug. Pictures its own image tool draws are saved in that `CODEX_HOME` (`generated_images/`), and the box sends the ones a reply made back with it, as with agy. Its quota is read through `codex app-server`'s `account/rateLimits/read` (see below), never while a turn runs.
- **It uses your credits or plan**, and each pick of the model in the picker makes one small trial turn. Kiro's credits per turn are added up in the resident's storage; the usage timeline shows the turn with no token counts.
- **What is left**: the **Boxes** (「盒子」) row of the settings has the tightest meter of all on the right (for example `Claude 5h 剩 62%`, coloured when under 20% or at 5% and below). Its page shows one card per helper per box, with what each has left, read on the box without spending any of it: Claude's 5-hour and 7-day windows (percent left and when each resets), as reported on the last Claude turn on that box (a setup token cannot read the plan's usage page, so a box that has had no Claude turn since it started says so); Kiro's plan, its credits used of the month's and when they reset, and bonus credits with their expiry (`kiro-cli acp`'s `/usage`, in a session that is never prompted); agy's 5-hour and weekly limits per model group (`agy -p /usage`, which answers without a model turn), and Codex's 5-hour and weekly windows on your ChatGPT plan (`codex app-server`'s `account/rateLimits/read`, no model turn). The row only shows the readings the resident already has (`GET /web/boxes/quota?ask=0`): opening the resident's page never makes a box read. Opening the quota page asks the online boxes that can read quota (at most once a minute); each box reads its plugs one at a time, sends each as it is ready, and the page looks again every 5 seconds until the box is done (up to a minute). Reading touches the helper's account, so it is sparing: Kiro's, agy's and Codex's readings are kept 15 minutes; a failed reading waits 5 minutes, then 10, 20 and so on up to 6 hours; a sign-in that is missing or refused (agy not signed in, Google asking to verify the account, permission denied, Kiro refusing the key) is not tried again until the box restarts or a turn on that plug goes well; agy and Codex are never read while a chat turn runs, and Kiro, agy and Codex get 40, 30 and 30 seconds before their whole process group is killed. agy is asked `--version` first, and a version before 1.5.21 is not asked `/usage`; if an agy ever sends `/usage` to its model, the box notes it in `agy-usage.json` in its config folder and does not ask that version again. agy's meters are grouped by model group, 5-hour and weekly side by side. Each card says when it was read (a box keeps a reading 15 minutes, so the numbers do not change on every visit, and there is no refresh button); a helper that cannot tell shows one of the box's fixed reasons, in Chinese on the page, instead of a number (the helper's own words stay in the box's log, with emails, home paths and key-like strings removed). `BOX_QUOTA=off` in the box's environment turns reading off for all helpers, `CLAUDE_QUOTA=off`, `KIRO_QUOTA=off`, `AGY_QUOTA=off` or `CODEX_QUOTA=off` for one: nothing is run for it and the page says it is off (agy's sign-in check has its own switch, `AGY_ACCOUNT_CHECK=off`). agy's version is read from stdout or stderr; one that cannot be read is not asked this time but is not taken for an old one; an answer printed in full before the deadline is used. When the box stops, any helper still running for a quota read or a check is killed with its process group. An older box simply shows nothing here.
- **Moving from the tunnel box**: the old settings (`CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_BOX_URL`, `CLAUDE_BOX_KEY`, `KIRO_API_KEY`, `KIRO_BOX_URL`, `KIRO_BOX_KEY`) are deleted from the resident when it starts and no longer read. Pair the box as above and put the keys on the box machine; the Cloudflare Tunnel is no longer needed.
- **Test switch**: `KIRO_BOX_LOCAL_LOGIN=1` (off by default) lets a box with no API key use a copy of the machine's own `kiro-cli login`, to try it locally.

## All settings

Everything is changed on the settings page, except `WEB_KEY` (a Cloudflare secret) and `TG_BOT_USERNAME`, `DEBOUNCE_SECONDS` and `WECOM_HOLD_SECONDS`, which are set in Cloudflare if at all.

| Variable | Default | What it does |
| --- | --- | --- |
| `TG_BOT_TOKEN` | empty (no Telegram) | The bot token from @BotFather. Saved on the settings page, it connects the bot by itself; one in Cloudflare (with `TG_WEBHOOK_SECRET`) is connected with `/tg/setup` |
| `TG_ALLOWED` | empty (answers no one) | Who can talk to it on Telegram: @usernames or chat ids, comma-separated |
| `TG_BOT_USERNAME` | empty | The bot's username; not needed, the resident asks Telegram |
| `WECOM_ALLOWED` | empty (answers no one) | Who can talk to it on WeCom: members' accounts (「账号」), comma-separated |
| `WECOM_CORP_ID` / `WECOM_AGENT_ID` / `WECOM_SECRET` | empty | The enterprise's Corp ID, and the self-built app's AgentId and Secret. All of WeCom empty means the WeCom door is off |
| `WECOM_TOKEN` / `WECOM_AES_KEY` | empty | The app's Receive Messages Token and EncodingAESKey (43 characters); save them here before saving the URL in WeCom |
| `WECOM_RELAY_URL` / `WECOM_RELAY_KEY` | empty | The address of the [relay](relay/wecom/README.md) through its Cloudflare Tunnel, and its key (at least 32 characters) |
| `WECOM_STICKERS` | `off` | `on` sends stickers on WeCom too, as still pictures (an animation's fullest frame) |
| `WECOM_STICKER_BACKGROUND` | `#EDEDED` | What a see-through sticker background is filled with on WeCom, which would turn it black: a colour like `#111111`, or `none` |
| `RESIDENT_NAME` | `住户` | Its name on the web door, the home-screen icon and notifications, at most 20 characters; changed by tapping the name on its page. The persona is what it calls itself in the chat |
| `WEB_PUSH` | `on` | Notifications on the devices that turned them on: `on` sends what did not reach you on Telegram or WeCom (it reached out, a thread finished, an alarm rang) and answers on the web after you left the page; `always` also what went to Telegram or WeCom; `off` none |
| `TIME_ZONE` | `Asia/Singapore` | The time zone for message times and schedules |
| `DEBOUNCE_SECONDS` | `3` | Messages sent within this many seconds count as one turn (Telegram, WeCom and the web door) |
| `WECOM_HOLD_SECONDS` | `120` | How long a picture or video sent on WeCom with no words waits for your words, to be answered with them as one turn; `0` or `off` answers it at once |
| `CHECKIN_SCHEDULE` | empty (no check-ins) | Times like `every day at 09:00`, `every weekday at 21:30`, `every 3 hours` |
| `HEARTBEAT` | `3` | When the quiet time is up but the chat is below the letter threshold (or there is nothing to fold), ask whether it wants to reach out, then again after each further quiet time, at most this many times per silence. `0` turns it off, `10` at most |
| `QUIET_HOURS` | `00:00-08:00` | Hours in `TIME_ZONE` when the heartbeat does not ask and proactive calls do not ring; hours past midnight such as `23:00-07:00` work. `off` for none |
| `ALARMS` | `off` | `on` lets it set its own alarms to come back to you, at most 10 |
| `PROACTIVE_CALL` | `off` | `on` lets the resident place a web-door call during check-ins, heartbeats or alarms (requires a voice and respects `QUIET_HOURS`) |
| `PERSONA_EDIT` | `off` | `on` lets it change its own persona with `edit_persona`; switched on the persona page |
| `THEME_EDIT` | `off` | `on` lets it make themes with `theme`, for you to try on and keep; switched on the theme page |
| `COLLECT` | `off` | `on` lets it put pictures and files of the chat into the album with `collect`, with a line on the back; switched on the 「收藏」 page |
| `AELIOS_URL` / `AELIOS_API_KEY` | empty | Long-term memory; when empty, Aelios is not used and the chat does not go through it |
| `AELIOS_NAMESPACE` | `default`; filled in by itself with Aelios' main key | The memory space for the memory tools, boot packet and letters; it must match the identity's space in Aelios. All three keys read and write `default`; only `CHATBOX_API_KEY` can use another |
| `AELIOS_IDENTITY` | empty (the key's first identity); filled in by itself with Aelios' main key when the resident is first connected or moves to another Aelios on the page, unless this or the space was set by you; another key alone changes nothing | Which Aelios identity the chat goes through; the model you use must be among its main models (added when you pick it, with Aelios' main key) |
| `LETTER_TOKEN_THRESHOLD` | `30000` | The letter threshold (estimated tokens of the chat it carries), a whole number above `8000`. A letter also waits for the quiet time; afterwards the latest ~8000 tokens of chat are kept word for word |
| `LETTER_IDLE_MINUTES` | `55` (`4` with `CACHE_TTL=5m`) | Minutes of quiet before an automatic letter, at most 1 minute less than the cache lifetime; `off` leaves only `/handoff` |
| `CACHE_TTL` | `1h` | How long the cache of Claude and Kimi (from K3 on) is kept: `1h` or `5m` |
| `PATH_CACHE` | `on` | Keep the walk through the conversation in storage, so a wake or a turn reads only what was said since, not the whole chat (Cloudflare counts every row read). `off` keeps nothing and walks the whole chat on every read: the same answers, at every length, without going back to the SDK's 10,000-message reads, at roughly 500,000 rows read per wake or turn at 100,000 messages (estimated). If saving the walk fails, it falls back to walking the whole branch without saving (retrying after 5 minutes); if the resident's own walk fails, it falls back to the SDK's 10,000-message reads for 5 minutes |
| `THINKING_EFFORT` | `auto` | How hard the chat model thinks. Claude, GPT (o-series and GPT-5 onward), Gemini (2.5 onward), Kimi (K3 onward) and base IDs on the `agy` box offer the levels they support. A model that is not listed is asked as well; if it turns the setting down, the message goes out again without it, it is not asked for an hour, and the settings page says so. The Kiro and Codex boxes have no such setting. Choose `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. `auto` uses the model's default. The model's supported levels determine the actual effort. Changing Claude's effort rewrites its cache once |
| `GPT_ASIDE` | `off` | Invite GPT to write an optional 「心声」 aside before a direct chat reply, without another model call. While on, the note about it opens every request alike, so the playground and the letter still read the chat's cache; switching it rewrites that cache once. The setting pauses on other models and resumes when you switch back |
| `GPT_PRO` | `off` | GPT-5.6 to 6.2 through Aelios, known by name: OpenAI's own (`openai/…`), OpenRouter's (`openrouter/openai/…`) and other relays' (`custom-…`), but not the `chatgpt/…` plan. `on` runs the conversation in pro mode: the model works on each answer several times over, for several times the tokens, and the words come all at once. Voice calls and the turns it starts itself (check-ins, heartbeats, letters) do not use it. A relay needs the Responses API: the resident asks it first with one very short request, and goes on as usual when it does not have it; the settings page says so |
| `GPT_FLEX` | `off` | GPT-5 to 6.1 through Aelios, known by name and with the same condition for relays as `GPT_PRO`. `on` asks for flex processing: half price, slower. When there is no room for it, that message goes out at the standard price. OpenAI's own needs your own OpenAI key: paid from Cloudflare credits (Unified Billing), requests run at the standard price. Works together with `GPT_PRO`; voice calls do not use it. The usage page marks the calls that ran on it, and counts a relay that does not say as the standard price |
| `GEMINI_OUTPUT_FLOOR` | `off` | Gemini models through Aelios only. A token count (256 to 65536): a Gemini request whose output budget is below it is raised to it. Gemini thinks out of the same budget, so a small one ends long replies early. `off` leaves requests as they are |
| `GEMINI_CONTINUE_ON_CUT` | `off` | Gemini models through Aelios only. Gemini's route can return a reply empty or stop it mid-sentence (a content-filter or length finish). `on` asks the model, inside the same turn, to continue from the exact words it stopped at, up to 2 extra attempts; you see one whole reply |
| `GEMINI_FRAMING` | `off` | Gemini models through Aelios only, and only on your own turns. When the latest line on either side contains an explicitly sexual word (such as 做爱 or djb; kisses, hugs and everyday words like 开车 do not count), the request gains one note stating the facts of the scene — adults, fiction written together, consent — so the story is not interrupted over a misunderstanding |
| `WEB_SEARCH` | `on` | `off` turns search off; `ceramic`, `exa` or `linkup` picks which Cloudflare Web Search backend to use once your own keys have all failed |
| `TAVILY_API_KEY` / `BRAVE_API_KEY` / `PERPLEXITY_API_KEY` | empty | Your own search keys, used in this order |
| `READING_NOTES` | `on` | Lets you request annotations in the text and Markdown file reader |
| `PLAYGROUND` | `on` | `off` stops the resident from making and changing works in its playground; the ones there still play |
| `PLAYGROUND_PLAYS` | `100` | How many times in 24 hours playground works may ask the resident to play; `0` is never. Each resident's count is its own, and a guest's moves count against the guest |
| `IMAGE_GENERATION` | `off` | `on` offers ChatGPT's own image tool on your turns on the ChatGPT plan (`chatgpt/…` through Aelios); the picture shows under the reply. Needs an Aelios that passes the tool on; a route that turns it down gets the turn without it, and is not offered it again for an hour |
| `WEB_FETCH` | `on` | `off` turns page reading off |
| `XHS_READ` | `off` | Read Xiaohongshu shares before replying when page reading is on |
| `WEB_FETCH_MODEL` | `@cf/zai-org/glm-4.7-flash` | Condenses long pages and translates voice messages (the **译** button); for matching model IDs it also describes Xiaohongshu images and attempts their video. `off` truncates long pages and skips both, and translations go to the work model |
| `XAI_API_KEY` | empty | Optional xAI key: reads X / Twitter posts, images and videos directly via Grok API (`x_search`) |
| `XAI_MODEL` | `grok-4.3` | Grok model for reading X links; used only when `XAI_API_KEY` is set |
| `WEB_LEARN` | `on` | Saves lasting facts found by search to Aelios; needs Aelios |
| `STICKERS` | `on` | `off` stops sending and drawing stickers; the packs are kept |
| `VOICE_PROVIDER` | `off` | Who speaks: `elevenlabs`, `cartesia` or `openrouter` |
| `VOICE_ID` | empty | Which voice: required for ElevenLabs and Cartesia; for OpenRouter a voice name, or the model's own voice if empty |
| `VOICE_MODEL` | `eleven_v4` / `sonic-3.6` | The voice model; required for OpenRouter, such as `minimax/speech-2.8-hd` |
| `VOICE_REPLY` | `mirror` | `mirror` answers voice with voice; `always` makes every reply a voice message; `tool` lets it choose |
| `CALL_BARGE_IN` | `off` | Allow interrupting the resident during a call. When off, it listens again 400 ms after playback stops. |
| `CALL_THINKING_EFFORT` | `same` | Reasoning effort during calls for the same models, including base IDs on the `agy` box. `same` follows `THINKING_EFFORT`. `auto` uses the model's default during calls. |
| `VOICE_API_KEY` | empty | That provider's key; not needed if stored in AI Gateway's Provider Keys |
| `VOICE_BASE_URL` | empty | Usually left empty; when set, voice requests go straight to this address instead of through AI Gateway |
| `CLOUD_TASKS` | `off` | `on` turns on threads: the resident can hand work to them |
| `CLOUD_TASK_GITHUB_TOKEN` | empty | Optional GitHub token (`repo` and `workflow`): the resident sets up a private repository and runs jobs there on GitHub Actions; can be stored as a Cloudflare secret |
| `CLOUD_TASK_HTTP` | `off` | `on` gives threads on the resident `http_request` to call APIs, with the keys of 带钥匙的网站 |
| `CLOUD_TASK_MODEL` | empty | The threads' model, on the resident and on GitHub Actions, as the model picker names it; empty uses Workers AI's `@cf/zai-org/glm-4.7-flash` |
| `AI_GATEWAY_ID` | empty (`default`) | Which AI Gateway search and voice go through |

## What it costs

- **It runs on the Workers free plan.** Going over the free allowance gives errors, not charges. Durable Objects get 100,000 requests and 5 million SQLite rows read a day, and Workers AI gets 10,000 neurons a day. These reset at 00:00 UTC. However long the conversation gets, a wake and a turn read only its recent part: the resident keeps the branch it walked in storage, so the first wake after an update reads the whole chat once and later ones read only what was said since. An idle Durable Object sleeps and is not billed for duration. While the page is visible, the web door checks for updates every 5 seconds when idle and more often during a reply. It keeps its conversation version between checks. The Worker reuses the stored conversation to show live reply text and new task progress, and rebuilds the waiting list's thread data when tasks change.
- **Workers Paid** ($5/month): usage is billed only beyond the included amount, which this rarely reaches.
- **The default model** `glm-4.7-flash` works on the free plan. 10,000 neurons are roughly 80 to 200 turns a day (an estimate, depending on how long the conversation is). Each check-in counts as a turn.
- **Claude**: with Aelios, it uses the key configured in Aelios. Cached input is charged at the cache price (reads are a tenth of the input price or less, a twentieth on Opus 5.5 and Sonnet 5.5); writing a 1-hour cache costs twice the input price, which is what lets a pause, or a letter, still read from the cache. The whole cache is rewritten only after a silence longer than the cache lifetime, on the first message after a letter, and on the first message after a deploy or a change on the settings page (persona, model, tools turned on or off and so on). The usage timeline on the web door shows what each call read from the cache, wrote to it and cost.
- **Search**: your own keys are charged at those services' prices. Without them, Cloudflare's Web Search is used; its default, Ceramic.ai, costs $0.25 per 1000 searches (official price checked on Oct 14).
- **Reading pages**: ordinary fetching is free. Pages that need the browser: Workers Paid includes 10 hours a month, then $0.09 an hour (the free plan gets 10 minutes a day); Kitesurf, the backup, is free while in beta. Condensing a long page with the default GLM-4.7-Flash costs about a tenth of a cent.
- **Voice messages**: hearing uses Whisper at about 46.63 neurons a minute, so the free plan covers a little over 200 minutes a day (official price checked on Oct 22). Speaking is charged at the provider's own price, to your key.
- **Stickers and other MCP servers**: each adds some description to every turn; the settings page shows roughly how many tokens each pack and each server costs.
- **Heartbeats and alarms**: each is one turn of its own. A heartbeat asks while the cache is still warm, so it costs about as much as one of your messages. An alarm that rings after you have been quiet for over an hour finds the cache cold and rewrites the whole conversation (a 1-hour cache write costs twice the input price, a read a tenth or less), which is about as much input as 20-odd ordinary messages. That is why alarms are off by default and capped when on.
- **Cloud Claude Code**: each job is a full cloud session that uses your plan's allowance, like one you open yourself; on the resident's side it is only one more request and one reply.
- **Your Claude subscription** (`claude-code/…`): the chat uses your plan's allowance, not API credit. The box's machine is free on Google Cloud's free tier (one e2-micro in us-west1, us-central1 or us-east1 with a 30 GB standard disk; 1 GB of traffic out a month, about 12 cents a GB after that; with IPv6 only there is no IPv4 address to pay for, which is enough for the Claude plug but not for the Kiro plug; official prices checked on Oct 28). Each turn starts Claude Code afresh, so a reply takes a few seconds longer than through the API.

**Note the order in which AI Gateway picks a key**: a key in the request (entered on the settings page) is used first; otherwise the Gateway's key with the alias `default`; with neither, the request goes to Cloudflare's unified billing and is paid from the Gateway's prepaid credit (if the account has credit and that provider is supported). To prevent that, turn on Require provider credentials in the Gateway's settings.

## Troubleshooting

**It does not answer on Telegram**
Look at the Telegram card under **Chat channels** on the settings page: it says whether the bot is connected here and the last error Telegram reported, and **Connect again** (「重新连接」) points the bot here again. Check that you are listed under **Allowed users**; it does not answer group chats. With the token in Cloudflare, opening `/tg/setup?secret=…` again does the same; every item should be `"ok":true`.

**It stops answering after a picture**
The model's provider refused the picture (a content check, or a size or format it does not take), and every turn that still carries it would be refused the same way. The resident takes the pictures nobody has answered yet out of the chat, puts 「[图片被退回]」 in their place on the web page, and tells you on Telegram or WeCom with the provider's error, such as `403 permission_error`. Then just carry on. Deleting the picture on Telegram does not help: Telegram does not tell bots about deleted messages.

**It says 「回复失败」 instead of answering**
The model call for that turn failed. On the web door a notice follows your message, and on Telegram and WeCom the reply is an error line; both say which end did not answer (Aelios' gateway or the model) and the status, such as `Aelios 网关返回 503 overloaded_error` or `与 Aelios 网关的连接中断` (the connection to Aelios' gateway dropped). `Aelios 的 Worker 超出 Cloudflare 资源限额（Error 1102）` means Cloudflare cut the Aelios Worker off for its CPU or memory limits: send again later, or move Aelios to a paid plan. A reply that broke off halfway gets only the plain line on Telegram and WeCom. Your message stays and the half reply does not, so sending again carries on. Check-ins, heartbeats and alarms that fail tell nobody.

**WeCom will not save the receiving URL** (「回调地址请求不通过」 or similar)
Save the Token and EncodingAESKey on the resident's settings page first, then click Save in WeCom; the Corp ID must be filled in too. Check that the URL is exactly the one the settings page shows.

**It does not answer on WeCom**
Look at the WeCom card under **Chat channels** on the settings page, or the WeCom line of `/status`; it names what is missing. Common causes:
- **60020**: the relay machine's IP is not among the app's trusted IPs (「企业可信 IP」), or the machine's outgoing IP changed.
- **The relay does not accept the key** (「转发密钥与转发机不一致」): the relay key on the settings page differs from the one in `/etc/wecom-relay/env`, for example after `--new-key`.
- **The relay cannot be reached** (「转发机未连接」): check the Tunnel with `curl https://<relay address>/ping -H "x-relay-key: …"`, then `systemctl status wecom-relay` on the machine.
- **Someone was turned away**: the section shows the account it refused; if that is you, add it to who can talk to it.
- **81013**: you are not in the app's visible range (「可见范围」).

**Voice messages fail with 401: no key received** (`Neither authorization header nor xi-api-key received`)
The resident looks for keys only in the Gateway named under **Web** → **More** → **AI Gateway name** (`default` when empty). The key is probably stored in another Gateway, such as the one Aelios uses. Change the name to the Gateway that holds the key, or enter the key under **Voice**. The error and `/status` both name the Gateway it looked in.

**No handoff letter for a long time**
Check that both conditions hold: the chat it carries has reached the token threshold, and it has been quiet for the idle time (30000 tokens and 55 minutes by default). Continuous chatting never triggers a letter just by passing the threshold. The conversation line of `/status` shows how much it carries now. To write sooner, lower `LETTER_TOKEN_THRESHOLD` under **Handoff letter** (whole numbers above 8000); the amount kept after a letter is fixed. `/handoff` skips the threshold, but still writes nothing when there is nothing older to fold. If `/status` says the branch is over 100,000 messages, see [Limits on writing letters](#limits-on-writing-letters).

**A letter failed, or did not reach Aelios**
Under **Handoff letter**, check the writing status and the Aelios delivery status separately. A failed letter leaves the older chat in place, which is not the same as having nothing to fold; `/handoff` tells you whether it failed, had nothing to fold, or found a letter already being recovered. If the letter was written and only sending failed, click **Send again** — no need to write another. For paused letters, first check whether the Aelios settings were removed or the address or memory space changed; restore the original target, then retry. Old letters are never redirected to a new target.

**A GitHub Actions job stays at "no reply"**
Most likely the GitHub Actions run could not reach the resident, or it stopped. **Open session** on the card shows where it got stuck.

## Development

- How to run the local tests, and what they cover, is in [docs/testing.md](docs/testing.md) (in Chinese). Providers, Telegram, WeCom and Aelios are all fakes, so tests cost nothing and need no Cloudflare login.
- `wrangler.jsonc` deliberately has no `vars`: values in that file would overwrite the dashboard's settings on every push.
- The built-in model catalog is `public/models.json`. It is used when Aelios is not connected or its list cannot be fetched; with Aelios connected, it also adds names and descriptions to the models it knows in Aelios' list. When Cloudflare adds models, run `node scripts/update-models.mjs` and push; if you don't, entering the full id in the search box still works.
- There are two READMEs: `README.md` in English and `README.zh-CN.md` in Chinese. Change both together.

WeCom group chats and push streaming for regular web text chat are still on the roadmap.

**Third-party code** (in `public/vendor/` and `src/web/`, each keeping its MIT license):

- [Alpine.js](https://github.com/alpinejs/alpine) 3.14.9: the web page (`alpine-LICENSE.txt`)
- [web-fetch](https://git.dan9.si/saki/web-fetch): HTML-to-Markdown conversion, address checks and long-page condensing for reading pages (`web-fetch-LICENSE.txt`)

The ordinary web door loads nothing from outside CDNs; only when opened as a Telegram Mini App does it load Telegram's official `telegram-web-app.js`.

## License

AGPL-3.0, the same as [Aelios](https://git.dan9.si/Aelios-project/Aelios) (`LICENSE`): use it and change it freely; if you offer a modified version to others as a network service, you must publish your changes under the same license. The third-party files listed above keep their MIT licenses.
