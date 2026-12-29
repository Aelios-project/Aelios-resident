// What can be set, as the settings pages list it. `sub` is the line under a name, only for what must be known before
// touching it; `help` opens when the name is tapped. A field marked `more` waits behind 更多. `labels` names a choice in
// words; `helps`, `defs` and `picks` depend on the voice provider picked. `needs` hides a field until another one is on,
// `only`, `gpt` and `steps` until the model in use is one it is for. `steps` is a slider with the model's own levels. Defaults are the code's (README, 设置).
function residentSettingsFields() {
  var ON_OFF = { on: '开', off: '关' };
  var EFFORT = { auto: '模型默认', none: '关闭', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高' };
  var CONFIG_GROUPS = [
    // Beside the model they belong to: in the picker, under the one in use.
    { id: 'model', title: '模型', fields: [
      { key: 'THINKING_EFFORT', label: '思考强度', steps: true, def: 'auto', labels: EFFORT,
        help: '名称带档位的 agy 模型（如 agy/gemini-4-neon-high）以名称为准。Claude 和 Kimi 切换强度后，下一条消息会重新写入缓存。' },
      { key: 'CACHE_TTL', label: '缓存时长', only: /claude|^(?!(?:@cf|workers-ai|agy|kiro|codex)\/)(?:.*\/)?(?:kimi-)?k[3-9](?:[.:-]|$)/i, def: '1h', labels: { '1h': '1 小时', '5m': '5 分钟' },
        help: '1 小时的写入单价较高，适合间隔较长的对话。' },
      { key: 'GPT_ASIDE', label: '心声', gpt: 'aside', def: 'off', labels: ON_OFF },
      { key: 'GPT_PRO', label: 'Pro 模式', gpt: 'pro', sub: '思考更充分，用量增加数倍', def: 'off', labels: ON_OFF,
        help: '回复在思考完成后一次性显示。通话、定时联系和写交接信时不使用。使用中转服务时会先发送一条测试请求，不支持则按普通模式发送。' },
      { key: 'GPT_FLEX', label: 'Flex 模式', gpt: 'flex', sub: '价格减半，响应较慢', def: 'off', labels: ON_OFF,
        help: '资源不足时按标准价格重新发送。需要使用自己的 OpenAI Key，通过 Cloudflare 代付时按标准价格计费。通话时不使用。' },
      { key: 'IMAGE_GENERATION', label: '图片生成', only: /^chatgpt\//i, def: 'off', labels: ON_OFF,
        help: '使用 ChatGPT 套餐内的图片生成，结果同时发送到 Telegram 和企业微信。需要较新版本的 Aelios。' },
      { key: 'GEMINI_CONTINUE_ON_CUT', label: '回复中断时自动续写', only: /^(?!agy\/).*gemini/i, def: 'off', labels: ON_OFF,
        help: '每轮最多续写 2 次，合并为一条完整的回复。' },
      { key: 'GEMINI_FRAMING', label: '亲密场景说明', only: /^(?!agy\/).*gemini/i, def: 'off', labels: ON_OFF,
        help: '消息包含明确的亲密内容时，在请求中附加一段说明：参与者均为成年人，内容为虚构创作。日常用语不会触发。' },
      { key: 'GEMINI_OUTPUT_FLOOR', label: '最低输出 token', only: /^(?!agy\/).*gemini/i, def: 'off',
        help: '可填 256 到 65536。Gemini 的思考计入输出，数值过小会截断较长的回复。' }
    ] },
    { id: 'aelios', title: '长期记忆', fields: [
      { key: 'AELIOS_URL', label: 'Aelios 地址', placeholder: 'https://….workers.dev', help: '连接后，长期记忆、模型和模型的 Key 均由 Aelios 提供。' },
      { key: 'AELIOS_API_KEY', label: 'API Key', help: 'Aelios 的 CHATBOX_API_KEY，也可以使用 IM_API_KEY 或 MEMORY_MCP_API_KEY。' },
      { key: 'AELIOS_IDENTITY', label: '身份', help: '使用 CHATBOX_API_KEY 时自动填写。使用其他 Key 时，聊天模型需在该身份的主模型列表中。', def: '该 Key 的第一个身份', more: true },
      { key: 'AELIOS_NAMESPACE', label: '记忆空间', help: '使用 CHATBOX_API_KEY 时自动填写。修改后需与该身份在 Aelios 中的设置一致。', def: 'default', more: true }
    ] },
    { id: 'letter', title: '交接信', fields: [
      { key: 'LETTER_TOKEN_THRESHOLD', label: '触发长度（token）', def: '30000',
        help: '对话达到该长度并空闲一段时间后，较早的内容会整理成一封交接信，最近约 8000 token 的原文保留。需填大于 8000 的整数。' },
      { key: 'LETTER_IDLE_MINUTES', label: '空闲时间（分钟）', def: '55（缓存 5 分钟时为 4）', more: true, help: '需短于缓存时长。填 off 关闭自动整理。' },
      { key: 'PATH_CACHE', label: '缓存对话路径', def: 'on', labels: ON_OFF, more: true, help: '只读取新增的消息，减少 Cloudflare 的每日读取行数。' }
    ] },
    { id: 'heartbeat', title: '主动联系', fields: [
      { key: 'CHECKIN_SCHEDULE', label: '定时联系', def: '关闭', picks: ['every day at 09:00', 'every weekday at 21:30', 'every 3 hours'], help: '按示例格式填写，留空为关闭。' },
      { key: 'HEARTBEAT', label: '空闲时联系次数', def: '3', choose: true, picks: ['0', '1', '3', '5', '10'],
        help: '最后一条消息 55 分钟后，由住户决定是否主动联系，之后每 55 分钟一次，直到达到该次数或收到新消息。每次的用量与发送一条消息相近，并延长缓存。缓存时长为 5 分钟时不生效。' },
      { key: 'QUIET_HOURS', label: '免打扰', def: '00:00-08:00', hours: true, help: '该时段内不主动联系，也不来电。定时联系、闹钟和交接信不受影响。' },
      { key: 'ALARMS', label: '自主设置闹钟', def: 'off', labels: ON_OFF,
        help: '最多 10 个，重复闹钟间隔不少于 1 小时。缓存过期后响起时会重新读取整段对话，用量约为 20 条消息。' },
      { key: 'PROACTIVE_CALL', label: '主动来电', def: 'off', labels: ON_OFF, help: '需先在「语音」中设置音色。未接听时改为发送消息。' },
      { key: 'TIME_ZONE', label: '时区', def: 'Asia/Singapore', more: true }
    ] },
    { id: 'voice', title: '语音', fields: [
      { key: 'VOICE_PROVIDER', label: '语音服务', def: 'off', labels: { off: '关闭', elevenlabs: 'ElevenLabs', cartesia: 'Cartesia', openrouter: 'OpenRouter' },
        help: 'MiniMax、Gemini、OpenAI 等语音模型可通过 OpenRouter 使用。' },
      { key: 'VOICE_ID', label: '音色', needs: 'VOICE_PROVIDER', defs: { openrouter: '模型默认' },
        helps: { elevenlabs: '填写 ElevenLabs 音色库中的 Voice ID，支持自己克隆的音色。', cartesia: '填写 Cartesia 音色库中的 Voice ID。', openrouter: '音色名称，如 Gemini 的 Kore。可留空。' } },
      { key: 'VOICE_MODEL', label: '语音模型', needs: 'VOICE_PROVIDER', defs: { elevenlabs: 'eleven_v4', cartesia: 'sonic-3.6' },
        helps: { elevenlabs: 'v3 和 v4 支持 [laughs] 等语气标记。', openrouter: '语气标记的写法由模型决定。' },
        picks: {
          openrouter: ['minimax/speech-2.8-hd', 'google/gemini-3.8-flash-tts', 'elevenlabs/eleven-v4', 'openai/gpt-4o-mini-tts-2025-12-15', 'fish-audio/s2.1-pro-free:free'],
          elevenlabs: ['eleven_v4', 'eleven_v3', 'eleven_multilingual_v2', 'eleven_flash_v2_5'],
          cartesia: ['sonic-3.6', 'sonic-3.5']
        } },
      { key: 'VOICE_API_KEY', label: 'API Key', needs: 'VOICE_PROVIDER',
        help: '如已在 AI Gateway 的 Provider Keys 中保存（别名 default），可留空。两处都未设置时，Cloudflare 可能从 Gateway 的预付额度扣费。' },
      { key: 'VOICE_REPLY', label: '语音回复', def: 'mirror', needs: 'VOICE_PROVIDER', labels: { mirror: '收到语音时', always: '始终', tool: '由住户决定' } },
      { key: 'CALL_BARGE_IN', label: '通话时可打断', def: 'off', labels: ON_OFF, more: true, help: '说话声明显高于扬声器音量时生效。' },
      { key: 'CALL_THINKING_EFFORT', label: '通话思考强度', def: 'same', more: true, labels: Object.assign({ same: '与聊天相同' }, EFFORT) },
      { key: 'VOICE_BASE_URL', label: '自定义接口地址', help: '填写后不经过 AI Gateway，需在上方填写 API Key。', needs: 'VOICE_PROVIDER', more: true }
    ] },
    { id: 'web', title: '联网', fields: [
      { key: 'WEB_SEARCH', label: '联网搜索', def: 'on', help: '优先使用「更多」中填写的搜索 Key，未填写时使用 Cloudflare 的搜索服务，按次从 AI Gateway 额度扣费。',
        labels: { on: '自动', off: '关闭', ceramic: 'Ceramic', exa: 'Exa', linkup: 'Linkup' } },
      { key: 'WEB_FETCH', label: '读取网页', def: 'on', labels: ON_OFF },
      { key: 'XHS_READ', label: '读取小红书链接', def: 'off', labels: ON_OFF, help: '需要登录的笔记，请在下方为 www.xiaohongshu.com 添加 Cookie。' },
      { key: 'WEB_LEARN', label: '搜索结果存入长期记忆', def: 'on', labels: ON_OFF, help: '仅保存长期有效且可能再次用到的信息，减少重复搜索。' },
      { key: 'READING_NOTES', label: '文件批注', def: 'on', labels: ON_OFF, more: true, help: '查看文件时选中文字，由住户写批注。' },
      { key: 'TAVILY_API_KEY', label: 'Tavily Key', help: '填写多个时，按 Tavily、Brave、Perplexity 的顺序使用。', more: true },
      { key: 'BRAVE_API_KEY', label: 'Brave Key', more: true },
      { key: 'PERPLEXITY_API_KEY', label: 'Perplexity Key', more: true },
      { key: 'WEB_FETCH_MODEL', label: '网页摘要模型', def: '@cf/zai-org/glm-4.7-flash', more: true,
        help: '用于压缩较长的网页。名称包含 gemini、qwen、muse 或 dots 的模型也用于读取小红书视频。填 off 则只截取开头。' },
      { key: 'XAI_API_KEY', label: 'xAI Key', help: '填写后使用 Grok 读取 X 的链接，支持图片和视频。', more: true },
      { key: 'XAI_MODEL', label: 'X 链接读取模型', def: 'grok-4.3', more: true },
      { key: 'AI_GATEWAY_ID', label: 'AI Gateway 名称', def: 'default', more: true, help: '用于联网搜索和语音，聊天模型不使用。' }
    ] },
    { id: 'tasks', title: '线程设置', fields: [
      { key: 'CLOUD_TASKS', label: '启用线程', def: 'off', labels: ON_OFF, help: '在后台查资料、写内容，完成后在聊天中回复。运行代码需要连接 GitHub 或自己的机器。' },
      { key: 'CLOUD_TASK_MODEL', label: '线程模型', needs: 'CLOUD_TASKS', def: 'Workers AI 的 glm-4.7-flash', picks: ['anthropic/claude-haiku-5.5', 'anthropic/claude-sonnet-5.5'], help: '默认模型每天有免费额度。' },
      { key: 'CLOUD_TASK_HTTP', label: '允许调用外部 API', def: 'off', labels: ON_OFF, needs: 'CLOUD_TASKS', help: '例如图片或语音生成，Key 在「联网」的网站密钥中设置，生成的文件保存在线程中。' },
      { key: 'CLOUD_TASK_GITHUB_TOKEN', label: 'GitHub Token', needs: 'CLOUD_TASKS', help: '用于运行代码和创建 PR，会自动创建私有仓库 resident-hands。' }
    ] },
    { id: 'playground', title: '游乐园', fields: [
      { key: 'PLAYGROUND', label: '允许住户创建玩法', def: 'on', labels: ON_OFF, help: '关闭后仍可打开已有的玩法。' },
      { key: 'PLAYGROUND_PLAYS', label: '每日陪玩次数上限', def: '100', help: '住户在游戏中每行动一次计为一次，按最近 24 小时统计。填 0 关闭陪玩。' }
    ] },
    { id: 'im', title: '聊天渠道', fields: [
      { key: 'TG_BOT_TOKEN', door: 'telegram', label: 'Bot Token', placeholder: '123456789:AA…', help: '在 Telegram 中向 @BotFather 发送 /newbot 获取。' },
      { key: 'TG_ALLOWED', label: '允许的用户', help: '@用户名或 Chat ID，用逗号分隔。留空则不回复任何人。', placeholder: '@your_name' },
      { key: 'WECOM_ALLOWED', door: 'wecom', label: '允许的成员', help: '成员账号可在通讯录的成员详情中查看，用逗号分隔。留空则不回复任何人。', placeholder: 'ZhangSan' },
      { key: 'WECOM_CORP_ID', label: '企业 ID', help: '管理后台「我的企业」页面底部。', placeholder: 'ww…' },
      { key: 'WECOM_AGENT_ID', label: 'AgentId', help: '「应用管理」中自建应用的详情页。' },
      { key: 'WECOM_SECRET', label: 'Secret', help: '应用详情页点击「查看」，会发送到企业微信。' },
      { key: 'WECOM_RELAY_URL', label: '转发地址', help: '运行 relay/wecom 的机器通过 Cloudflare Tunnel 提供的网址。企业微信只接受固定 IP 发送的消息，因此需要转发。', placeholder: 'https://wecom-relay.…' },
      { key: 'WECOM_RELAY_KEY', label: '转发密钥', help: '在转发机上运行 sudo sed -n \'s/^WECOM_RELAY_KEY=//p\' /etc/wecom-relay/env 查看。请勿发送到聊天中。' },
      { key: 'WECOM_TOKEN', label: 'Token', help: '应用页「接收消息」→「设置 API 接收」中随机获取。请先在此保存，再到企业微信保存。' },
      { key: 'WECOM_AES_KEY', label: 'EncodingAESKey', help: '与 Token 在同一页面，随机获取。' },
      { key: 'WECOM_STICKERS', label: '发送表情包', def: 'off', labels: ON_OFF, help: '企业微信不支持动图，以静态图片发送。Telegram 贴纸包中的 WebP 和 WebM 需要转发机安装时使用 --media。' },
      { key: 'WECOM_STICKER_BACKGROUND', label: '表情包背景色', def: '#EDEDED', choose: true, picks: ['#EDEDED', '#FFFFFF', '#111111', 'none'],
        pickLabels: { '#EDEDED': '浅灰', '#FFFFFF': '白色', '#111111': '深色', none: '无' }, help: '企业微信会将透明背景显示为黑色，可选择与聊天背景相近的颜色。' }
    ] },
    { id: 'push', title: '通知', fields: [
      { key: 'WEB_PUSH', label: '推送范围', def: 'on', labels: { on: '仅网页消息', always: '全部消息', off: '关闭' }, help: '「仅网页消息」不推送已发送到 Telegram 或企业微信的内容。' }
    ] },
    { id: 'stickers', title: '表情包', fields: [
      { key: 'STICKERS', label: '使用表情包', def: 'on', labels: ON_OFF, help: '住户会在合适的时候发送表情包，也可以自己绘制。启用的表情包会计入每轮用量。' }
    ] },
    { id: 'mcp', title: 'MCP 工具', fields: [] },
    { id: 'boxes', title: '盒子', fields: [] },
    { id: 'theme', title: '主题', fields: [
      { key: 'THEME_EDIT', label: '允许住户修改主题', def: 'off', labels: ON_OFF, help: '在聊天中告诉住户想要的样式，预览后可应用。开启后每轮会多占用少量 token。' }
    ] },
    { id: 'kept', title: '收藏', fields: [
      { key: 'COLLECT', label: '允许住户收藏', def: 'off', labels: ON_OFF, help: '住户可以将聊天中的图片和文件放入收藏，并在背面留言。开启后每轮会多占用少量 token。' }
    ] },
    { id: 'persona', title: '人设', fields: [
      { key: 'PERSONA_EDIT', label: '允许住户修改人设', def: 'off', labels: ON_OFF, help: '修改前的内容保存在历史版本中。' }
    ] },
    { id: 'identity', title: '名称', fields: [
      { key: 'RESIDENT_NAME', label: '名称', def: '住户' }
    ] }
  ];
  // A chat door's settings, as steps: one done is folded away; the first one not done is open.
  var DOOR_STEPS = {
    telegram: [
      { id: 'bot', title: '创建 Bot', keys: ['TG_BOT_TOKEN'] },
      { id: 'who', title: '允许的用户', keys: ['TG_ALLOWED'] }
    ],
    wecom: [
      { id: 'app', title: '企业和应用', keys: ['WECOM_CORP_ID', 'WECOM_AGENT_ID', 'WECOM_SECRET'] },
      { id: 'relay', title: '转发机', keys: ['WECOM_RELAY_URL', 'WECOM_RELAY_KEY'] },
      { id: 'receive', title: '接收消息', keys: ['WECOM_TOKEN', 'WECOM_AES_KEY'], url: true },
      { id: 'who', title: '允许的成员', keys: ['WECOM_ALLOWED'] },
      // Not a step to finish: settings that already have a default.
      { id: 'stickers', title: '表情包', keys: ['WECOM_STICKERS', 'WECOM_STICKER_BACKGROUND'], extra: true }
    ]
  };
  // Two pages, each thing on one of them: who it is (its picture opens it), and settings (the dots). What is used while
  // talking — the playground, a letter, a new window — is behind the + instead.
  var titled = function (rows) {
    return rows.map(function (id) { return { id: id, title: { search: '搜索聊天记录', threads: '线程', usage: '用量' }[id] || CONFIG_GROUPS.find(function (group) { return group.id === id; }).title }; });
  };
  var HOME = {
    profile: [['persona', 'aelios', 'letter', 'heartbeat'], ['voice', 'kept', 'stickers']].map(titled),
    settings: [['search', 'threads', 'usage'], ['im', 'push', 'web', 'mcp', 'boxes']].map(titled)
  };
  return { CONFIG_GROUPS: CONFIG_GROUPS, DOOR_STEPS: DOOR_STEPS, HOME: HOME };
}
