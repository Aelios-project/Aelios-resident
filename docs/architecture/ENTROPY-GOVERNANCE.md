# 架构治理台账

## 基线与运行边界

基线提交为 `5284594`。`src/resident.ts` 有 6,490 行、81 条指向其他源码模块的导入、378 个普通方法，另有四个访问器和一个构造方法。`src/index.ts` 有 804 行，`public/app.js` 有 3,744 行。九个 Node 测试直接截取 `Resident` 的源码方法。`Resident` 与 `TaskWorker` 之间有一处运行时依赖环。类型检查通过，默认沙盒下首轮单文件测试通过 74/79 个，五个失败项需复核原始错误和运行条件。

```mermaid
flowchart LR
    Web["浏览器与 Telegram Mini App"] -->|网页 API| Entry["Worker 入口 src/index.ts"]
    Chat["Telegram 与企业微信转发机"] -->|消息回调| Entry
    Runner["桌面 runner 与 GitHub Actions"] <-->|领取与回报| Entry
    Entry -->|校验身份并选择对象| Resident["Resident · 每个住户的 Think 对象"]
    Entry -->|配对与 WebSocket| Hub["BoxHub · 每个住户的连接"]
    Resident -->|委派线程回合| Thread["TaskWorker · 每条线程的 Think 子对象"]
    Thread -->|RPC 获取模型与工具、报告结果| Resident
    Resident -->|本机模型调用| Hub
    Hub <-->|模型请求与回复| Box["acp-box · Claude Code 或 Kiro"]
    Resident -->|聊天与长期记忆| Aelios["Aelios"]
    Resident -->|发送通知或调用服务| External["Web Push、FCM、MCP 与 Cloudflare 绑定"]
    Resident -->|读写| State["住户 SQLite、KV 与择用的 R2"]
    Thread -->|读写| ThreadState["线程历史与工作区文件"]
```

| 区域 | 当前入口与技术 | 边界 |
| --- | --- | --- |
| 网页门 | `public/index.html`、Alpine 3、`public/app/` 与 `public/views/` | 网页钥匙或 Mini App 会话。主屏幕清单、头像与公开贴纸有各自的访问规则。 |
| Worker 路由 | `src/index.ts`、`src/routes/`、`src/residents.ts`、`src/box-routes.ts` | `/` 和 `/r/<id>` 共用路由语义。网页、Telegram、企业微信、runner、box 和任务回报使用各自的凭据。 |
| 聊天和任务 | `src/resident.ts`、`src/task-worker.ts`、`src/cloud-tasks.ts` | Think 管回合、恢复、调度和会话。任务可在 Worker 子线程、桌面 runner 或 GitHub Actions 执行，各有调用方。 |
| 上游与媒体 | `src/via-aelios.ts`、`src/web/`、`src/media-store.ts`、`src/kept-voices.ts` | 长期记忆由 Aelios 保存。会话、媒体和关联索引在住户对象内，收藏音频可放进 R2。 |
| 配置 | `src/config.ts`、`src/residents.ts`、`env.d.ts`、`env.extra.d.ts` | Worker 环境、住户设置和按住户隔离的默认值共同形成有效配置。发布保留 Dashboard 设置。 |
| 辅助进程 | `acp-box/` 的 Node 进程、`relay/wecom/` 的 Python 转发机 | 通过既有协议与 Worker 连接，各自保管本机凭据。 |
| 验证与发布 | Node 22、TypeScript、Wrangler、`test/all.sh`、`scripts/release.mjs` | Node 与本地 Worker 测试走假服务。线上更新认签名发布包，GitHub 工作流负责同步。 |

## 状态所有权

SQLite 表由下列模块拥有。`default` 对象保管住户目录、群聊和全站推送设备。其他业务表属于各自的住户，box 表属于对应的 `BoxHub`。Think 与 Agents SDK 继续拥有其会话、调度和子对象内部存储。

| 所有者 | SQLite 表 |
| --- | --- |
| `Resident` 的回合 | `res_turn_flags` |
| `resident/config-service.ts` | `res_settings`、`res_persona`、`res_pages` |
| `resident/model-service.ts` | `res_claude_code`，用量通过 `usage.ts` 存取 |
| `Resident` 的会话缓存 | `res_cache_history`、`res_cache_window` |
| `resident/letters-service.ts` | `res_letter_job`、`res_letters` |
| `resident/web-history-service.ts` | `res_web_notices` |
| `resident/push-service.ts` | `res_push_targets` |
| `resident/registry-service.ts` | `res_residents` |
| `resident/mcp-service.ts` | `res_mcp_tools` |
| `alarms.ts` | `res_alarms`、`res_alarm_rings`、`res_alarm_ring_jobs` |
| `letter-state.ts` | `res_letter_write_state`、`res_letter_deliveries` |
| `group.ts` | `grp_groups`、`grp_said` |
| `box-registry.ts` | `res_box`、`res_box_code`、`res_box_serve`、`res_box_tries` |
| `cloud-tasks.ts`、`thread-steps.ts`、`task-roles.ts` | `res_tasks`、`res_thread_files`、`res_thread_steps`、`res_task_roles` |
| `machine.ts`、`machine-perms.ts`、`machine-job-model.ts` | `res_machine`、`res_machine_code`、`res_machine_work`、`res_machine_receipts`、`res_machine_asks`、`res_machine_notes`、`res_machine_perms`、`res_machine_models` |
| `waiting-store.ts`、`usage.ts`、`proactive-call.ts` | `res_waiting_seen`、`res_usage`、`res_proactive_calls` |
| `media-store.ts`、`made-files.ts` | `res_media`、`res_media_kept`、`res_media_gone`、`res_media_pieces`、`res_media_text`、`res_media_spoken`、`res_media_voice_text`、`res_made_files` |
| `sticker-store.ts` | `res_sticker_packs`、`res_stickers`、`res_sticker_menu` |
| `web/site-keys.ts`、`web/reading.ts` | `res_site_keys`、`res_reading_notes` |

`role-model.ts`、`machine-ask-kind.ts` 和 `machine-grant.ts` 补建所属业务表的旧版缺列。KV 中的 `origin`、`said_at` 和 `their_last_at` 由住户生命周期维护。回合恢复、推送密钥、收信日程、线程暂挂和网页在线状态随各自能力管理。`GroupStore` 的游标决定成员已听到哪一行，各成员自己的 Think 会话保有实际提交。网页投影、设备发送结果和缓存各有生命周期。

## 决策记录

### ADR-001 把接口和能力分开

`Resident` 持有 Cloudflare RPC、Think 生命周期和持久调度入口。将同一能力的规则、状态与副作用收进模块，模块公开调用方已经需要的操作。保留有真实调用方的入口。每次提取同时迁移旧调用方、删除原实现，并由行为测试覆盖。

### ADR-002 依赖指向能力合同

`src/resident/` 和 `src/routes/` 依赖最小输入、存储操作和跨对象 RPC 能力。通过组合注入依赖，以便用同一份实现跑 SQLite 和假传输测试。避免暴露整个 `Resident` 或通过转发模块传递内部状态。先验证删除中间抽象会重新分散哪部分复杂度。

### ADR-003 持久和外部契约保持兼容

维持已发布的 Durable Object 类名、绑定、命名和迁移标签，保留 SQLite 表、存储键、调度方法名和负载，以及客户端可观察到的路由、权限、数据格式和错误语义。支持真实旧记录的分支随其业务所有者维护。涉及数据变更的方案先记在待确认项。

### ADR-004 自动验证依赖方向

`npm run arch:check` 用 TypeScript 语法树检查 `src` 的相对依赖，包括重导出、类型引用和字面量动态导入。`test/all.sh` 调用该检查。源码依赖环为零，运行时依赖环也为零。新增依赖环或从能力模块反向导入 `Resident` 会让检查失败。仓库维护的文本文件一律低于 1,500 行，热点文件有更紧的上限，新拆出的能力和网页模块最多 700 行。生成的依赖锁文件、第三方供应文件和二进制资源不计入行数。页面模块须按页面声明顺序加载。体积变化用于监控，能力的职责和接口决定拆分位置。

### ADR-005 子线程以持久类名定位父对象

`TaskWorker` 沿用 Think 和 Agents SDK 的父对象查找，只传现有 Durable Object 注册类名 `Resident`。已安装的 `agents@0.30.1` 读取 `parentAgent` 入参的 `name`，`@cloudflare/think@0.21.0` 的内部父对象查找也用同一形式。调用方保留原有 RPC 合同，架构检查禁止重新引入源码环。

## 发现与任务池

| 优先级 | 已观察到的现象 | 拟治理与验收 |
| --- | --- | --- |
| 第一批 | 推送、贴纸、群聊、住户目录和 MCP 的生命周期逻辑在 `Resident` 内，已有存储和协议模块散在其周围。 | 将各能力揽住自己的规则和状态。对外入口维持兼容，分别验证跨住户推送、贴纸走各渠道、群聊顺序、目录删除流程和 MCP 授权恢复。 |
| 第二批 | 主动通话、语音、闹钟、交接信和消息通道同时参与回合启动、恢复与发出消息。 | 顺着现有调度和持久恢复路径拆分。把源码截取测试在相应迁移中改为直接调用能力或明确的 Worker 测试。 |
| 第三批 | 原有 `Resident` 与 `TaskWorker` 的源码环已清除，`res_settings` 建表已统一。`res_turn_flags`、`res_cache_window` 与 `res_claude_code` 各只有一个建表入口。`Sql` 类型被多个业务从 `sticker-store.ts` 引入。线程和聊天都有附件、记录与页面投影。 | 选定 schema 和 SQL 类型所有者。共享输入机制前比较线程和主聊的真实约束，保留有业务原因的差异。 |
| 第四批 | Worker 的网页路由共用跨业务请求类型，大量分支存于同一函数；网页层依赖脚本加载次序和一个 Alpine 对象。回传文件和下载的头、请求体大小检查有重复。 | 逐个迁移路由与页面能力，验证已有状态码、认证、媒体缓存策略和脚本加载。以协议和页面行为测试防回归，接入仓库适用的 CI。 |
| 持续 | 配置定义、浏览器取值和环境默认值在多层出现；重试、缓存和日志来自不同场景。 | 按配置项或场景核对真实使用方。只有行为相同的校验、转换和重试规则才归并。 |

### 待确认

- **远端 CI 接入。** 本地回归入口 `test/all.sh` 已执行类型、架构和行为检查。下游 GitHub fork 使用默认 `GITHUB_TOKEN` 同步上游，`.github/workflows/` 的变更需要额外配置具有 `workflows` 权限的 `AELIOS_SYNC_TOKEN`。启用远端 PR 检查前，先确认 Forgejo runner 和 `.forgejo/workflows/` 的适用方式。参见 `.github/workflows/sync-from-dan9.yml`。
- **产品和数据迁移。** 若后续需要废弃渠道、修改外部协议或迁移持久数据，先确认现有调用方、迁移方案和回滚方式。

## 进度

| 批次 | 改进 | 验证 |
| --- | --- | --- |
| 1.1 | 建立隔离分支、记录架构基线，加入依赖和文件边界检查。 | `npm run typecheck`、`npm run arch:check` |
| 1.2 | 推送策略、全站设备表和发送归入 `PushService`。原生推送测试直接执行生产模块，主文件减到 6,358 行。 | 类型、架构、原生推送、Web Push、FCM |
| 1.3 | 贴纸目录、队列和投递归入 `StickerService`，群聊与主聊复用输入标记。主文件减到 5,963 行。 | 类型、架构、贴纸与 WeCom、回合与恢复用例 |
| 1.4 | 住户目录、群聊调度和 MCP 归各自模块。主文件减到 5,450 行，直接相对导入有 85 条。 | 类型、架构与离线回归 |
| 2.1 | 用 TypeScript 语法树取代正则，覆盖紧凑导入、带括号的注释、类型引用和动态导入。 | 类型、架构、6 个规则用例 |
| 2.2 | 来电、语音及音色分别拥有状态和恢复路径。主文件减到 4,727 行。 | 类型、架构、来电、语音、收藏、回合和启动恢复 |
| 2.3 | Telegram 和 WeCom 的连接、命令归渠道模块，设置和页面缓存归配置模块。统一设置建表与读写入口，主文件减到 4,006 行。 | 类型、架构、配置、渠道、回合和恢复 |
| 2.4 | 任务编排、GitHub Actions 与机器审批各有入口。线程列表、会话和文件读取共用一个读视图。审批测试直接调用生产模块，主文件减到 3,170 行。 | 类型、架构、75 个离线测试套件 |
| 2.5 | 子线程沿用 SDK 的持久类名查找父对象，删除最后一处源码环和检查例外。 | 类型、架构、6 个规则用例 |
| 3.1 | 闹钟恢复、网页历史投影和网页发送各有模块。主文件减到 2,270 行。 | 类型、架构、75 个离线测试套件 |
| 3.2 | 模型选择、媒体收尾和交接信各有所有者。恢复与调度测试直接执行交接信模块，主文件减到 1,447 行。 | 类型、架构、98 个恢复与生命周期断言及全量离线回归 |
| 4.1 | Worker 入口减到 97 行。网页认证与传输辅助、管理 API、消息渠道和任务回报各自有入口，复用既有请求大小规则。 | 类型、架构与全量离线回归 |
| 4.2 | 页面入口减到 579 行，交互按职责分开。设置视图由静态脚本同步挂载，HTML 减到 1,186 行。测试按页面声明的脚本顺序加载，并验证属性不冲突、人设 getter 会更新。 | 类型、架构、7 个网页套件与全量离线回归 |
| 4.3 | 按 Worker 阶段和浏览器场景拆测试。入口分别为 95 行和 22 行。新增仓库文件行数和静态脚本加载门禁，本地脚本可在没有 GNU timeout 的 macOS 上运行。 | 类型、架构、224 个 Worker 测试步骤逐项对比、网页套件输出逐字对比、全量离线回归 |

## 交付基线

| 指标 | 基线 `5284594` | 重构 `b4c3466` |
| --- | ---: | ---: |
| `src/resident.ts` 行数 | 6,490 | 1,447 |
| `Resident` 的直接相对导入 | 81 | 54 |
| `Resident` 普通方法数 | 378 | 214 |
| `src/index.ts` 行数 | 804 | 97 |
| `public/app.js` 行数 | 3,744 | 579 |
| `public/index.html` 行数 | 1,705 | 1,186 |
| `test/run.mjs` 行数 | 4,035 | 95 |
| `test/web-ui.mjs` 行数 | 2,274 | 22 |
| TypeScript 源码依赖环（含类型引用） | 1 | 0 |
| 运行时依赖环 | 1 | 0 |
| 仍从 `Resident` 源码读取方法的测试文件 | 9 | 6 |

- 共核对 353 个受版本控制的自有文本文件，最长 1,447 行，其中 321 个在 500 行以内。两份 npm 生成的锁文件、两份第三方供应文件和三份二进制资源单独计数。
- `npm run typecheck`、`npm run arch:check`、8 项架构规则测试与差异空白检查通过。离线 Node 套件 75 组通过，另外 5 组使用本地回环地址的套件通过。7 组网页测试验证静态资源加载、属性组合、网页会话和通知等行为。重构前后的浏览器场景输出一致，224 个 Worker 测试步骤均保留。
- 第一批本地 Worker 集成通过 9 个阶段、156 个步骤。覆盖 `main`、`stickers`、`voice`、`voice-design`、`tasks`、`web`、`residents`、`group` 和 `wecom`。
- 第二批本地 Worker 集成通过 10 个阶段。覆盖 `alarms`、`mcp-1`、`mcp-2`、`history-worker`、`chat-stop-worker`、`chat-permissions-worker`、`native-push-worker`、`proactive-call-worker`、`native-tasks-1` 和 `native-tasks-2`。MCP 与子线程均在相同存储上重启后运行第二阶段。
- 独立复审覆盖后端能力提取、路由、网页和测试重组。静态核对保留 12 个调度回调的参数类型、13 个原由 `Resident` 定义的建表语句、77 个命名网页路由分支及默认分支、11 个记录来源的调用点和 4 个 Durable Object 导出。复审未发现新增的行为或持久化回归。

本地集成使用假 Telegram、WeCom、Aelios 和脚本模型。网页模块以生产脚本和模拟浏览器环境执行。线上部署、真实外部服务及远端 CI 仍未执行。
