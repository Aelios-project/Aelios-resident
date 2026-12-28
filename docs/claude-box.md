# 盒子：在自己的机器上用 Claude 订阅和 Kiro 额度（`claude-code/…`、`kiro/…`）

**English summary**: A box is a small program (`acp-box/`) you run on a machine of your own. It dials out to the resident over one WebSocket (no tunnel, no box address, no domain, no open port) and serves `claude` (the official Claude Agent SDK on your own Claude Pro or Max plan, for `claude-code/…` models) `kiro` (`kiro-cli acp` on your own Kiro credits, for `kiro/…` models), `agy` (Google Antigravity CLI, for `agy/…` models), and `codex` (the Codex CLI signed in with your own ChatGPT plan, for `codex/…` models). You pair it once with a one-time code from the settings page. The helper quota page (「盒子」, a row under 「用量」 on the resident's page) shows what each helper has left, read on the box without spending any. The helpers' keys (`CLAUDE_CODE_OAUTH_TOKEN`, `KIRO_API_KEY`) live only on the box machine. The resident connection works over IPv6 only, and so does the Claude plug; the Kiro plug needs IPv4 egress, because Kiro's endpoints have no IPv6 address.

---

模型填 `claude-code/` 加 Claude 的模型 id（比如 `claude-code/claude-opus-5-5`），或者 `kiro/auto`，住户就用你自己的 Claude 订阅或 Kiro 额度聊，不花 API 的钱。也可以填 `agy/default` 用你的 Antigravity 账号，或者填 `codex/default`（用 Codex 自己的默认模型）或 `codex/` 加模型 id，用你自己 ChatGPT 套餐登录的 Codex CLI 聊天——请求从盒子这台机器出去，ChatGPT 看到的是这台机器的地址。这几种模型的每一轮都交给「盒子」：你在自己机器上跑的一个小程序。

- **盒子主动连出去**：它向住户开一条 WebSocket 一直连着，断了自己重连。不用 Tunnel，不用域名，不用盒子的网址，机器也不用开任何端口。
- **钥匙只在盒子那台机器上**：Claude 的 setup token 和 Kiro 的 API key 不经过住户，也不存在 Cloudflare 上。盒子从自己的环境变量读，或者读配置文件夹里权限 0600 的文件，不写日志。
- **一台盒子多个插头**：连上时盒子报它现在能做的插头（`claude`、`kiro`、`agy`、`codex`），住户按 `claude-code/…`、`kiro/…`、`agy/…`、`codex/…` 的前缀送到相应的插头。
- **自动召回** 接了 Aelios 时，Claude、Kiro、Antigravity 和 Codex 的新对话回合共用 `POST /v1/memory/recall` 的 `mode: "auto"`。身份和空间须对应。住户把非空 `patch` 放在用户的话后面，当前会话可继续参考。换窗、压缩或重建会话后不保证还在。记录聊天时只提交原话和回复。空结果、超时或报错都不会补发搜索请求。旧版 Aelios 忽略模式标记时，住户沿用同一响应里的 `data`。主动搜索依旧由模型调用 `memory_recall`。
- **工具照常用**：小本本、记忆、闹钟、表情包、派活这些住户的工具，帮手都能调。它调的时候那条回复停住，住户跑完工具把结果送回去，同一个帮手接着说。Claude Code 自己的工具只开搜网，跑命令、读写文件一律关着。
- **搜网用帮手自带的**：四种帮手都会自己搜，走的是订阅额度，不用填搜索 key。住户的 `web_search` 这时不再给它，免得重复；在设置里关掉搜网（`WEB_SEARCH=off`），帮手自带的也一起关。搜到的内容，帮手肯报出来的照样进「搜索结果存入长期记忆」；Codex 只报搜了什么，学不到。
- **对话保存在住户那边**，盒子重启后会用住户保存的记录重新开会话。

## 帮手能不能连上它的服务商

住户到盒子这一段只要 IPv6 就行。但帮手自己要连它的服务商：

| 插头 | 要什么 |
| --- | --- |
| `claude` | 连得上 `api.anthropic.com`（大陆和香港的机器不行）。**只有 IPv6 的机器也能用。** |
| `kiro` | 连得上 Kiro 的服务。**Kiro 的服务地址没有 IPv6，机器要能出 IPv4**：家里的电脑，或者只有 IPv6 的云主机加 Cloudflare WARP（或别的 IPv4 出口）。 |

带 codex 插头的盒子启动和每次重连时用 `codex --version` 和 `codex login status`（只读本机已有的登录，不起一轮、不问账号）看装没装、登没登录；没登上就报「不可用」，原因写在设置页，登录好后几分钟内自己恢复，急的话重启盒子。能用时复查不重跑这两个命令。

带 kiro 插头的盒子启动时会试连 Kiro 的地址（不带钥匙）。连不上，它就把这个插头报成「不可用」，附一句原因；设置页上看得到，不会每一轮都失败。之后只在插头还是「不可用」时每隔几分钟再试；机器后来能出 IPv4 了，几分钟内盒子自己重连，插头就变回可用。

盒子启动和每次重连时看一次各插头还能不能用：钥匙在不在，`kiro-cli --version` 和 `agy --version` 能不能跑（每个最多等 30 秒，到点连同它起的进程一起杀掉；agy 有两百多 MB，刚更新或刚开机时小机器从硬盘读进来要十几秒）。重连时不等这一步，照上次看到的先连上，再在后面看，住户更新不会让盒子掉线。之后每隔几分钟复查一次：能用的帮手不起进程，用上次看到的结果；用不了的再看一次，好了就自己恢复（有回合正在跑就等它说完再重连）。上一次复查没跑完就不开下一次。

已经登录的账号不会被按钟点、在反复重启里、或者失败后一遍遍地碰。`agy models`（用盒子用户的 Google 账号列模型，用来看登没登录）的上一次结果和时间记在配置文件夹的 `agy-account.json`（0600）里，重启也算数：

- 上次说能用（已登录）：启动或重连时离上次满 6 小时才再查；平时只有一轮因为登录出了问题（登录、认证、凭据、401、Google 要验证账号这类报错）失败了，才再查一次，而且离上次至少 1 小时。光一个 403 这种它查不出来的失败不会引来检查。
- 上次说用不了（没登录，或者 Google 要验证这个账号）：它自己也是满 6 小时才再查一次，复查和重连都算在里面，所以不重启盒子最迟 6 小时恢复。登录好以后重启盒子，马上再查（离上次至少 5 分钟，反复重启也最多 5 分钟一次）。
- Google 要验证账号时，插头报「不可用」，原因写的就是这个，不会当成没登录。
- 一轮顺利跑完就记成能用，什么都不去问。
- 不想让盒子查 agy 的账号，写 `AGY_ACCOUNT_CHECK=off`：从不跑 `agy models`，装了 agy 就算能用（没登录时要等聊天失败才看得出来）。

Kiro 的试连不带钥匙，启动和重连时试，复查里只在连不上时再试。

## 要准备的

- 一台有 Node.js 22 以上的机器：家里的电脑，或者一台云主机。Google Cloud 的免费 e2-micro 够用（us-west1、us-central1、us-east1 里一台加 30 GB 标准盘；只用 IPv6 就没有 IPv4 地址的钱，这对 `claude` 够，`kiro` 不够）。
- 要 `claude`：Claude Pro 或 Max 订阅，和一台装了 Claude Code 的电脑，跑 `claude setup-token` 拿 setup token（`sk-ant-oat…`）。
- 要 `kiro`：机器上装好 [Kiro CLI](https://kiro.dev/docs/cli/)，在 Kiro 后台生成一个无头模式的 API key（`ksk_` 开头，见 [Kiro headless mode](https://kiro.dev/docs/cli/headless/)）。

- 要 `agy`，在盒子机器上运行 `curl -fsSL https://antigravity.google/cli/install.sh | bash` 安装 Antigravity CLI。以运行盒子的系统用户执行 `agy acp --login` 登录一次 Google，之后复用该用户的登录。`agy` 用自己的工具和 agent 循环。盒子用 `agy acp --process-per-session`，开会话时就把住户的记忆、闹钟等 MCP 工具接上。它画的图在那条回复结束前传回住户，挂在回复下面（和 `make_file` 的文件一起，一条最多 3 个）。图片文件只从会话的工作目录和 agy 存图的目录（`~/.gemini/antigravity/brain/`，以及 `~/.gemini/antigravity-cli/brain/`）里拿，`/etc/aelios-box/env` 里的 `AGY_IMAGE_DIR` 可以再加一个绝对路径；点开头的目录、链到这些目录外面的、文件头对不上的都不拿，每张最多 10 MB、一条合计最多 12 MB，同一个会话里同一张只传一次。不想让它画图，在 `/etc/aelios-box/env` 里写 `AGY_IMAGES=off`。`agy` 开会话时不认 `generate_image` 的话，盒子会去掉它再开一次，直到盒子重启都不再带（日志里有一行）。Kiro 插头只从它自己的工作目录拿图。`agy` 开着 `--dangerously-skip-permissions`，建议在独立的机器、虚拟机或沙箱里跑盒子。 [Antigravity ACP 文档](https://antigravity.google/docs/ide/extensions/acp) · [Antigravity 条款](https://antigravity.google/terms/)

- 要 `codex`，在盒子机器上装好 [Codex CLI](https://developers.openai.com/codex/cli/)，以运行盒子的系统用户执行 `codex login`，用自己的 ChatGPT 套餐登录一次。登录只留在那台机器的 `~/.codex` 里，不写进任何文件、不经过住户。盒子用 `codex exec --json` 一轮一个进程地跑，system 提示词作为开发者指令放在 prompt 最前，住户的工具通过盒子本机的 MCP 服务接上（盒子在会话自己的临时 `CODEX_HOME` 里写 `config.toml` 指它、把真实 `auth.json` 链进来，token 只走环境变量）；它报的 thread id 由盒子记着，下一轮用 `codex exec resume` 续上，回复停在工具调用时同一进程等结果。`codex` 开着 `--dangerously-bypass-approvals-and-sandbox`，和 agy 一样，建议在独立的机器、虚拟机或沙箱里跑盒子。模型填 `codex/default` 用 Codex 配置里默认的模型，或 `codex/` 加模型 id。

## 1. 在设置页拿配对码

点右上角的三个点进设置 →「盒子」→ 右上角的「＋」。它给一个一次性的配对码（10 分钟，用一次作废）和要在盒子上运行的命令。

## 2. 装盒子，配对

### 在自己的电脑或任何机器上直接跑

```sh
git clone --depth 1 https://git.dan9.si/Aelios-project/Apt-127.git
cd Apt-127/acp-box
npm ci                         # 只用 kiro 的话 npm ci --omit=optional，不下载 Claude 的 SDK
node main.mjs --resident https://<你的 Worker 地址> --code ABCD-EFGH
```

第一次起，盒子用配对码换到自己的 token，存在 `~/.config/aelios-box/box.json`（权限 0600，只在这台机器上）。接着它会问你要不要填 Kiro 的 API key 和 Claude 的 setup token（输入不显示，直接回车就是跳过），填的存在同一个文件夹的 `creds.json`（权限 0600）。也可以不填，改用环境变量：

```sh
KIRO_API_KEY=ksk_… CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat… node main.mjs
```

以后直接 `node main.mjs` 就行。不是第一个住户的话，地址写成 `https://<Worker 地址>/r/<住户代号>`。

### Linux 加 systemd，装成服务

```sh
cd Apt-127/acp-box
KIRO_API_KEY=ksk_… CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat… sudo -E ./install.sh --resident https://<你的 Worker 地址> --code ABCD-EFGH
```

它建一个 `aelios-box` 用户，把盒子放进 `/opt/aelios-box`，钥匙写进 `/etc/aelios-box/env`（权限 0600），配对一次，再起服务 `aelios-box`。想改钥匙就编辑那个文件，然后 `sudo systemctl restart aelios-box`。再跑一次 `install.sh` 就是更新，配对和钥匙都留着（以前克隆的，文件夹还叫 `Aelios-resident`，照旧用）。看日志：`journalctl -u aelios-box -f`。卸载：`sudo ./install.sh --uninstall`（再去设置页撤销这台盒子）。

用 systemd 跑 `agy` 时，确保 `aelios-box` 用户能执行这个二进制文件。可以在 `/etc/aelios-box/env` 里用 `AGY_BIN` 指定绝对路径。运行 `sudo -H -u aelios-box agy acp --login`，如果设置了 `AGY_BIN`，把命令里的 `agy` 换成那个路径。登录后重启服务。

### 只有 IPv6 的云主机

连住户没问题，`claude` 插头直接能用。要用 `kiro` 的话，先让机器能出 IPv4（比如装 Cloudflare WARP），否则盒子会把 `kiro` 报成「不可用」。

## 3. 在设置页看

配好后几秒内，「盒子」那一页出现这台盒子：名字（机器的名字）、它有的插头、在不在线、上次见到的时间。做不了的插头会写原因。可以配好几台；两台有同一个插头时，设置页让你选哪台来管，不选就是最近连上的那台。「撤销」会让这台马上断开，它的 token 作废。

模型可以填 `claude-code/claude-opus-5-5`、`kiro/auto`、`agy/default` 或 `codex/default`。要指定模型，就查 `agy models`，填 ACP 会话可用的模型 ID，比如 `agy/gemini-4-carbon-low`。`agy/default` 和 `agy/gemini-4-neon` 这类基础模型名会按聊天或通话的思考强度选档，带后缀的完整 ID（如 `agy/gemini-4-neon-high`）固定在指定档位。选的模型没有盒子连着时，这一轮用默认模型回，聊天里留一行说盒子不在线。

## 4. 在「盒子」页看还剩多少

设置里「盒子」那一行，右边写所有帮手里最紧的一项（比如 `Claude 5h 剩 62%`）。点进去，每台盒子上每个插头一张卡片：套餐名、每一项还剩百分之几（不到 20% 换警示色，5% 以下换红色）、用了多少 / 一共多少、什么时候重置或过期、什么时候读的。agy 按模型分组，5 小时和每周并排。盒子的原因句子是英文的固定句子，页面上翻成中文；不认识的照原样显示。都在盒子那台机器上读，不花额度，钥匙不离开盒子：

| 插头 | 从哪读 | 有什么 |
| --- | --- | --- |
| `claude` | Claude Code 每一轮都发的 `rate_limit_event`（从回复自己的响应头来），盒子记住最近一个 | 5 小时和 7 天窗口还剩多少、什么时候重置。setup token 只有 `user:inference` 权限，读不了 claude.ai 的用量接口（它要 `user:profile`），所以盒子重启后、跑第一轮 Claude 之前写「还不知道」 |
| `kiro` | 照一轮那样开 `kiro-cli acp`（自己的临时 home、这台机器的 key），开一个会话但不发话，调它的 `/usage` 命令（ACP 扩展 `_kiro.dev/commands/execute`） | 套餐、这个月的 credits 和重置日、赠送的 / 加购的 credits 和过期时间 |
| `agy` | 以盒子的系统用户跑 `agy -p /usage --output-format json`，它不走模型（`num_turns` 是 0） | 每组模型（Gemini、Claude 和 GPT）的 5 小时和每周额度还剩多少、什么时候重置 |
| `codex` | 以盒子用户的登录起 `codex app-server --stdio`，问 `account/rateLimits/read`，不发一轮话 | 套餐、5 小时和每周窗口还剩多少、什么时候重置（窗口长度在回答里，盒子按时长标 `5h` / `7d`） |

打开「盒子」页时，住户给每台在线的盒子发 `{ t: "quota" }` 问一下（同一台一分钟最多问一次）。打开设置时那一行只取住户已经存着的读数（`GET /web/boxes/quota?ask=0`），不问盒子：读 agy 会碰到 Google 账号，只在你点进去的时候才读。盒子连上时用请求头 `x-aelios-box-features: quota` 说自己会读；这个头只用来决定等多久，中间的代理（比如 CloudFront）把它丢了也照问，不认识这一帧的旧盒子会直接忽略，页面只等它十几秒。盒子一个插头一个插头地读，读好一个就用 `{ t: "quota", plugs }` 送回一个，最后送一个空的 `plugs` 表示读完了。住户只留每台盒子每个插头最新的一份；页面每 5 秒再取一次，直到盒子说读完了（最多一分钟），离开页面就停。盒子读一次留 15 分钟，所以页面上不放刷新按钮。盒子从不主动发这个帧，所以旧版住户收不到；旧版盒子不带那个请求头，住户不问它，页面上就没有它这一块。

读一次帮手的额度也会碰到它在服务商那边的账号，所以盒子读得很省：

- Kiro、agy 和 codex 读到了就留 15 分钟，这期间再问都给这份。读失败了先等 5 分钟才再试，再失败等 10 分钟、20 分钟……最长 6 小时。
- 有几种情况不会自己好，盒子就不再试，直到盒子重启、或者这个插头顺利跑完一轮：agy 没登录（`agy acp --login`）、Google 要你验证账号、agy 被拒（PERMISSION_DENIED）、Kiro 不认钥匙、Codex 没登录（`codex login`）。
- 正在跑一轮聊天时不读 agy 和 codex（读 codex 要再起一个 app-server 进程），给上一份（没有就写一句正在聊）。Kiro 一次最多等 40 秒，agy、codex 各 30 秒；到点就把整组进程杀掉。
- agy 先只问 `agy --version`（不连网，stdout 和 stderr 都看）：1.5.21 以前的版本不问 `/usage`，怕它把 `/usage` 当一句话去问模型、花掉一轮；看不出版本的这次也不问，但不当成旧版本，下次还会看。到点时它已经把整份回答打出来了，就照样用这份。万一哪个版本真这么做了（`num_turns` 不是 0），盒子在配置文件夹里记一个 `agy-usage.json`，之后不再问这个版本，换了版本才再试。

查不到时写原因，不猜数字。原因都是盒子里写好的固定句子，帮手自己说的话（可能带邮箱、路径、钥匙）只进盒子自己的日志，而且先抹掉邮箱、家目录和像钥匙的长串。

不想让盒子读额度，在盒子的环境变量里（systemd 装的写在 `/etc/aelios-box/env`）写 `BOX_QUOTA=off` 全关，或者 `CLAUDE_QUOTA=off`、`KIRO_QUOTA=off`、`AGY_QUOTA=off`、`CODEX_QUOTA=off` 只关一个，然后重启盒子。关掉的插头什么都不跑，「盒子」页上写盒子上关掉了读额度。这几个只管读额度；要连 agy 的账号检查（`agy models`）也关掉，再写 `AGY_ACCOUNT_CHECK=off`（见上面「帮手能不能连上它的服务商」一节）。盒子停下（SIGTERM、Ctrl-C）时，还在读额度或做检查的帮手进程连同它起的进程一起杀掉。

## 还没验证的和现状（`codex`）

真登录、真跑一轮还没在真 Codex 上试过（写这份文档时只用假的 codex 测过盒子）。已用真二进制的 `--help` 核对过的：`codex exec --json`、`codex exec resume <id> -` 从 stdin 读 prompt、`codex app-server --stdio` 这个开关存在、`codex login status` 这个子命令；配置项名 `tool_timeout_sec` 是照 Codex 官方配置参考和源码核对的。

还没验证、写错了会影响实际使用的：

- app-server 的 `initialize` 参数形状和 `account/rateLimits/read` 回答的外层形状（解析都集中在 `acp-box/quota.mjs` 的 `codexReport` 一处；解析不出窗口时，回答的前 600 字会进盒子自己的日志，照着改解析处即可）。
- `codex login status` 的退出码语义：现在只有「干净地非 0 退出」才报没登录；超时或起不来报原始原因，不误报没登录。
- 会话 home 里链接的 `auth.json`：如果 Codex 刷新 token 是「写临时文件再 rename」，链接会被换成普通文件、真实登录变成旧 token 被登出。如果实测发现被登出，把会话 home 里的链接换成拷贝即可（`acp-box/plugs/codex.mjs` 的 `linkAuth` 一处）。

现状如实写明：

- system 提示词只是放在 prompt 最前的一段文字，不是 Codex 的独立开发者通道，Codex 自己的代理提示仍是底座（和 kiro/agy 的自定义 agent 不同）。
- `THINKING_EFFORT` 和通话的思考强度对 `codex/…` 不生效，盒子不传。
- 用户发的图片存进会话工作目录的 `attachments/`，prompt 里只给路径；不会被当成帮手画的图回传。
- Codex 自己画的图存在会话的 `CODEX_HOME` 里：`<会话 home>/generated_images/<thread id>/exec-<uuid>.png`，不在工作目录，`exec --json` 的事件里也不写路径（2026-12-09 在 codex-cli 0.171.0、ChatGPT Plus 登录上实测）。盒子每条回复结束时只扫这个 `generated_images` 目录（和工作目录）里这条回复新写的图，同一张一个会话只传一次；`CODEX_HOME` 里别的目录（`skills/`、`plugins/`、`cache/` 里有它自带的 png/jpg）不扫也不读。别的版本存图位置可能不同、改图是否另存别处都没验证；对不上就改 `acp-box/plugs/codex.mjs` 的 `generatedImages` 一处。

## 从旧的 Tunnel 盒子搬过来

旧版的盒子是住户经 Cloudflare Tunnel 去连的 HTTP 服务，钥匙填在设置页。新版反过来：

1. 住户启动时会把旧的设置（`CLAUDE_CODE_OAUTH_TOKEN`、`CLAUDE_BOX_URL`、`CLAUDE_BOX_KEY`、`KIRO_API_KEY`、`KIRO_BOX_URL`、`KIRO_BOX_KEY`）删掉，不再读。设置页会提示一次。
2. 在原来的机器上（Google Cloud 那台、这台 Mac）：停掉旧服务（用旧版代码里的 `sudo claude-box/install.sh --uninstall` 卸；Mac 上停掉 `node server.mjs`），按上面装新盒子并配对，把 setup token 和 API key 放到这台机器上。
3. Tunnel 不用了，可以在 Cloudflare 后台删。`claude-box/` 文件夹和 `gcp.sh` 不在了；要新开一台云主机就用云平台自己的控制台。

## 常见问题

- **配对码不对或过期了**：在设置页重新拿一个。试错太多次（10 分钟内 10 次）会被拦一阵。
- **盒子显示不在线**：看盒子的输出或日志；机器断网、盒子没起、或者被撤销了都会这样。被撤销的盒子会打印出来并停下，重新拿配对码配一次。
- **盒子反复重连**：在盒子上运行 `journalctl -u aelios-box -f` 即可观察空闲连接。每条 `disconnected` 记录含关闭码、原因及当时进行中的回合数。`localClose` 是盒子主动请求关闭的理由，`lastPingAgoMs` 和 `lastPongAgoMs` 是距最近一次发送心跳、收到心跳回复的毫秒数，尚无记录时为 `null`。关闭码 1006 表示未收到关闭帧；盒子主动关闭后 5 秒内没等到回应，也按 1006 记下并重连。`openMs` 为 `null` 表示这次没连上（断网、被拒或升级失败），盒子会按退避一直重试。排查原因时，一起看同一时刻的 `WebSocket error` 和进程级 `WebSocket transport error`。
- **插头写着「不可用」**：照写的原因处理（没放钥匙、没装 `kiro-cli`、连不上 Kiro 要 IPv4、没装 Claude 的 SDK 要在 `acp-box` 里 `npm ci`、没装 `codex` 或没在盒子机器上 `codex login`）。日志里写着 `did not answer in time` 是机器太忙或硬盘太慢，几分钟后会自己再看。
- **更新以后盒子在线，却少了 Antigravity**：在盒子上看 `journalctl -u aelios-box -n 20`，写着 `agy is not installed`、但明明装了，就是 v1.0.45 和更早的盒子的毛病：头一次起得慢就当成没装，直到下次断线才重新看。`sudo systemctl restart aelios-box` 一般就回来了；把盒子代码更新到之后的版本就不会了。
- **聊天里提示 Kiro 的「记忆等工具不可用」**：聊天照常，但住户不能自己记东西、查记忆、读网页、派线程。Kiro 用 API key 或公司账号登录时，会先查账号的 MCP 设置，关了或查不到就不加载任何工具（见 [MCP governance](https://kiro.dev/docs/enterprise/governance/mcp/)）。同一个原因只提示一次，工具恢复后再出问题、或者原因变了才会再提示；盒子日志里这几轮的 `end` 带着 `toolsOff`。
  - 「账号已关闭 MCP」：由账号管理员在 Kiro 控制台的 Settings → Shared settings 里开启。
  - 「无法读取账号设置」：盒子已经自动重开过一次会话，还是查不到。检查 API key 是否有效、机器能不能连上 Kiro。
  - 「未加载工具」：在盒子机器上运行 `kiro-cli update`。
- **「盒子」页上 Claude 写「盒子启动后还没跑过 Claude」**：盒子重启后还没跑过 Claude。用 `claude-code/…` 说一句，再打开这一页。
- **Claude 订阅没登录上**：setup token 不对或过期了，重新 `claude setup-token`，放到盒子那台机器上，重启盒子。
