function residentSettingsPage(getEpoch, invalidateDoor) {
  var VOICE_PROFILE_FIELDS = ['VOICE_ID', 'VOICE_MODEL', 'VOICE_API_KEY'];
  // The settings: a list of sections, each opened on its own. A field marked `more` waits behind 更多设置. `labels`
  // names a choice in words; `helps`, `defs` and `picks` depend on the voice provider picked. The long `help` sits
  // behind a question mark next to each setting. Defaults are the code's (README, 设置).
  var ON_OFF = { on: '开', off: '关' };
  var CONFIG_GROUPS = [
    { id: 'aelios', title: '长期记忆', hint: '接上 Aelios，它就记得旧事。', fields: [
      { key: 'AELIOS_URL', label: '地址', placeholder: 'https://….workers.dev',
        help: '填了地址和 key，聊天就从 Aelios 过：它记得旧事，模型和 key 也用 Aelios 那边配好的。不填就没有长期记忆。' },
      { key: 'AELIOS_API_KEY', label: 'key', help: 'Aelios 的 CHATBOX_API_KEY（IM_API_KEY、MEMORY_MCP_API_KEY 也行）。' },
      { key: 'AELIOS_IDENTITY', label: '身份', help: 'Aelios 里给住户建的身份，用的模型要在它的主模型里。', def: '这把 key 的第一个身份', more: true },
      { key: 'AELIOS_NAMESPACE', label: '记忆空间', help: '记忆工具、开机包、交接信用哪个空间，跟身份在 Aelios 里的设置对上。', def: 'default', more: true }
    ] },
    { id: 'im', title: '聊天渠道', hint: '网页一直在。接上的渠道，在哪儿说的这里都看得到。', fields: [
      { key: 'TG_BOT_TOKEN', door: 'telegram', label: 'bot token', placeholder: '123456789:AA…',
        help: '在 Telegram 里找 @BotFather，发 /newbot 建一个 bot，把它给的 token 填在这里。保存后住户自己接好，bot 左下角的菜单按钮也会打开这个网页。' },
      { key: 'TG_ALLOWED', label: '谁能在 Telegram 上跟它说话', help: '@用户名或 chat id，逗号隔开。空着谁都不回。', placeholder: '@your_name' },
      { key: 'WECOM_ALLOWED', door: 'wecom', label: '谁能在企业微信上跟它说话', help: '成员的账号（通讯录里点开成员看「账号」），逗号隔开。空着谁都不回；有人被挡下，上面会显示那个账号。', placeholder: 'ZhangSan' },
      { key: 'WECOM_CORP_ID', label: '企业 ID', help: '管理后台「我的企业」页面最下面。', placeholder: 'ww…' },
      { key: 'WECOM_AGENT_ID', label: 'AgentId', help: '应用管理里点开这个自建应用就能看到。' },
      { key: 'WECOM_SECRET', label: 'Secret', help: '同一页，点「查看」，它会发到企业微信里。' },
      { key: 'WECOM_RELAY_URL', label: '转发地址', help: '装了 relay/wecom 的那台机器经 Cloudflare Tunnel 出来的网址。企业微信只认固定 IP 发来的请求，所以回消息要经过它。', placeholder: 'https://wecom-relay.…' },
      { key: 'WECOM_RELAY_KEY', label: '转发钥匙', help: '在转发机上运行 sudo sed -n \'s/^WECOM_RELAY_KEY=//p\' /etc/wecom-relay/env 看到的那串。别发在聊天里。' },
      { key: 'WECOM_TOKEN', label: 'Token', help: '应用页「接收消息」→「设置 API 接收」，点「随机获取」，复制过来。先在这里存好，再回企业微信点保存。' },
      { key: 'WECOM_AES_KEY', label: 'EncodingAESKey', help: '同一处，也点「随机获取」。' },
      { key: 'WECOM_STICKERS', label: '在企业微信上发表情包', def: 'off', labels: ON_OFF,
        help: '企业微信没有表情包这一类消息，也不放动图，打开后表情包在这里发成一张静图：动图挑最完整的那一帧，小图放大一倍。Telegram 包里的 WebP、WebM 贴纸要转发机装了 --media。关着时它在企业微信上不发表情，网页和 Telegram 照发。' },
      { key: 'WECOM_STICKER_BACKGROUND', label: '表情包垫的底色', def: '#EDEDED',
        picks: ['#EDEDED', '#FFFFFF', '#111111', 'none'],
        pickLabels: { '#EDEDED': '微信浅色', '#FFFFFF': '白', '#111111': '深色模式', none: '不垫' },
        help: '企业微信会把透明底变成黑底，所以发出去之前先把透明的地方垫成聊天背景的颜色，表情看着就像贴在聊天里。默认是微信浅色模式的聊天背景；在企业微信 App 里看、或者用深色模式的，换成对得上的颜色，也可以自己填，比如 #F5F5F5。' }
    ] },
    { id: 'heartbeat', title: '主动找你和闹钟', fields: [
      { key: 'CHECKIN_SCHEDULE', label: '主动找你', help: '比如 every day at 09:00、every weekday at 21:30、every 3 hours。空着就不主动找。', def: '不主动找' },
      { key: 'HEARTBEAT', label: '没动静时问它几次要不要找你', def: '3', picks: ['0', '1', '3', '5', '10'],
        help: '默认 55 分钟没人说话，当前携带的聊天还没达到写信门槛，或没有旧内容可收，就问它一句要不要找你，它不想就不发；之后每 55 分钟再问一次，问满这么多次或者你说话为止。每次都读热着的缓存，花的跟你发一条差不多，还把缓存续一小时。0 不问，最多 10。缓存选 5 分钟时不问。' },
      { key: 'QUIET_HOURS', label: '夜里别问', def: '00:00-08:00', hours: true,
        picks: ['00:00-08:00', '23:00-07:00', '01:00-09:00', 'off'],
        pickLabels: { '00:00-08:00': '0 点到 8 点', '23:00-07:00': '23 点到 7 点', '01:00-09:00': '1 点到 9 点', off: '关，夜里也问' },
        help: '这段时间里没动静也不问它要不要找你，这段沉默剩下的次数作废，你下次说话再从头数。按下面的时区算。你定的「主动找你」、它的闹钟和交接信照常。' },
      { key: 'ALARMS', label: '让它自己定闹钟', def: 'off', labels: ON_OFF,
        help: '它能自己定什么时候来找你：几分钟后、某个时间，或者每天几点，最多 10 个，重复的最密一小时一次。你一小时以上没说话时响，要把整段对话重新读一遍，大约顶 20 多条消息的钱。' },
      { key: 'PROACTIVE_CALL', label: '有事想聊时给你打网页电话', def: 'off', labels: ON_OFF,
        help: '打开后，住户在定时找你、没动静时、闹钟响了这些主动联系机会里，有具体事情想聊时可以选择给你打网页电话；需要先在「语音」里配好声音。夜里免打扰时段不会来电；拒接、超时或网页没接到时，会按普通主动消息留一句。' },
      { key: 'TIME_ZONE', label: '时区', def: 'Asia/Singapore' }
    ] },
    { id: 'voice', title: '语音', fields: [
      { key: 'VOICE_PROVIDER', label: '发语音用哪家', def: 'off',
        labels: { off: '不发', elevenlabs: 'ElevenLabs', cartesia: 'Cartesia', openrouter: 'OpenRouter' },
        helps: { '': 'MiniMax、Gemini、OpenAI 这些选 OpenRouter。', off: 'MiniMax、Gemini、OpenAI 这些选 OpenRouter。' } },
      { key: 'VOICE_ID', label: '声音', needs: 'VOICE_PROVIDER',
        defs: { openrouter: '模型自己的' },
        helps: { elevenlabs: '从 ElevenLabs 的声音库复制 voice id，自己克隆的也行。', cartesia: '从 Cartesia 的声音库复制 voice id。', openrouter: '声音的名字，比如 Gemini 的 Kore。可以不填。' } },
      { key: 'VOICE_MODEL', label: '模型', needs: 'VOICE_PROVIDER',
        defs: { elevenlabs: 'eleven_v4', cartesia: 'sonic-3.6' },
        helps: { elevenlabs: 'v3、v4 会用 [laughs] 这类语气标记。', openrouter: '点一个，或填 OpenRouter 上的模型 id。笑、叹气的写法跟着模型走。' },
        picks: {
          openrouter: ['minimax/speech-2.8-hd', 'google/gemini-3.8-flash-tts', 'elevenlabs/eleven-v4', 'openai/gpt-4o-mini-tts-2025-12-15', 'fish-audio/s2.1-pro-free:free'],
          elevenlabs: ['eleven_v4', 'eleven_v3', 'eleven_multilingual_v2', 'eleven_flash_v2_5'],
          cartesia: ['sonic-3.6', 'sonic-3.5']
        } },
      { key: 'VOICE_REPLY', label: '什么时候发语音', def: 'mirror', needs: 'VOICE_PROVIDER',
        labels: { mirror: '你发语音才回语音', always: '每条都发语音', tool: '它想发才发' } },
      { key: 'CALL_BARGE_IN', label: '通话允许打断', def: 'off', labels: ON_OFF,
        help: '默认等它说完再收音。打开后，说话明显盖过扬声器声音时可以打断。' },
      { key: 'CALL_THINKING_EFFORT', label: '通话时的思考强度', def: 'same',
        labels: { same: '跟随全局', auto: '模型默认', none: '尽量关闭 (none)', minimal: '极少 (minimal)' },
        help: '支持 Claude、GPT、Gemini API 和 agy。agy 基础模型名跟随通话档位，带档位后缀的模型名使用指定档位。文字聊天沿用全局设置。' },
      { key: 'VOICE_API_KEY', label: 'key', needs: 'VOICE_PROVIDER',
        help: 'AI Gateway 的 Provider Keys 里存了这一家的 key（别名 default）就不用填。两边都没有时，Cloudflare 可能从 Gateway 的预付额度里扣。' },
      { key: 'VOICE_BASE_URL', label: '直连地址', help: '一般不填。填了就不走 AI Gateway，key 要填在上面。', needs: 'VOICE_PROVIDER', more: true }
    ] },
    { id: 'web', title: '搜网和读网页', fields: [
      { key: 'WEB_SEARCH', label: '搜网', def: 'on', help: '先用你自己的搜索 key（在「更多设置」里填），都没有就用 Cloudflare 的，按次扣 Gateway 额度。',
        labels: { on: '开', off: '关', ceramic: 'Ceramic', exa: 'Exa', linkup: 'Linkup' } },
      { key: 'WEB_FETCH', label: '读网页', def: 'on', labels: ON_OFF },
      { key: 'XHS_READ', label: '发链接时读小红书', def: 'off', labels: ON_OFF,
        help: '发小红书笔记链接时先读内容再回复。需要登录的笔记，在带钥匙的网站给 www.xiaohongshu.com 添加 Cookie（xiaohongshu.com 也认）。xhslink 短链上的钥匙用不到。' },
      { key: 'READING_NOTES', label: '文件选段批注', def: 'on', labels: ON_OFF,
        help: '选中文本或 Markdown 文件中的一段，点写批注才会调用当前聊天模型。' },
      { key: 'WEB_LEARN', label: '搜到的知识存进 Aelios', help: '挑几条长期都对的存起来，下次聊到不用再搜。要接着 Aelios。', def: 'on', labels: ON_OFF },
      { key: 'TAVILY_API_KEY', label: 'Tavily key', help: '自己的搜索 key，有几个填几个，按 Tavily、Brave、Perplexity 的顺序用。', more: true },
      { key: 'BRAVE_API_KEY', label: 'Brave key', more: true },
      { key: 'PERPLEXITY_API_KEY', label: 'Perplexity key', more: true },
      { key: 'WEB_FETCH_MODEL', label: '读网页用的模型', help: '用于压长网页。模型 ID 含 gemini、qwen、muse 或 dots 时，也用同一个模型尝试读小红书视频。填 off 时，长网页只截断，视频跳过。保存后可点「应用到全部住户」，一次性复制给其他住户；之后各自独立。', def: '@cf/zai-org/glm-4.7-flash', more: true },
      { key: 'XAI_API_KEY', label: 'xAI key（读 X）', help: '填了以后，遇到 X / Twitter 链接直接用 Grok API（x_search，支持看图和视频）来读，不走无头浏览器。不填就走普通读网页。', more: true },
      { key: 'XAI_MODEL', label: '读 X 用的 Grok 模型', help: '填了上面的 xAI key 才会用。留空默认 grok-4.3。', def: 'grok-4.3', more: true }
    ] },
    { id: 'thinking', title: '思考和交接信', hint: '聊够了门槛、又安静了一阵，它把旧聊天收进一封交接信。', fields: [
      { key: 'THINKING_EFFORT', label: '思考强度', def: 'auto',
        labels: { auto: '模型默认', none: '尽量关闭 (none)', minimal: '极少 (minimal)' },
        help: '适用于支持调档的 Claude、GPT、Gemini API 和 agy。agy 可填 agy/gemini-4-neon 跟随设置，也可填 agy/gemini-4-neon-high 固定档位。Claude 换档后第一句会重写缓存。' },
      { key: 'GPT_PRO', label: 'GPT 的 pro 模式', def: 'off', labels: ON_OFF,
        help: '名字里是 GPT-5.6 到 6.2 就有效，官方的（openai/）、OpenRouter 的、别的中转的都算；6.3 Astra 没有这个模式，chatgpt/ 订阅也不走这个。它会把同一句反复想几遍再答，token 是平时的好几倍，字要等全想完才一次出来。思考强度照常管用。通话时不用，它自己醒来的时候（签到、心跳、写交接信）也不用。走中转时会先花一句很短的话问它支不支持，不支持就照平常发。有的中转会收下却不照做，这边看不出来。' },
      { key: 'GPT_FLEX', label: 'GPT 走 flex（半价）', def: 'off', labels: ON_OFF,
        help: '名字里是 GPT-5 到 6.1 就有效，官方的（openai/）、OpenRouter 的、别的中转的都算，可以和 pro 一起开。价钱是一半，会慢一些。没位子的时候，这一句自动改按原价发，免得没人回你；用量里带 flex 的才是半价那几条。官方的要用自己的 OpenAI key；让 Cloudflare 代付时会按原价跑，开了没用。通话时不用。' },
      { key: 'CACHE_TTL', label: 'Claude 的缓存留多久', help: '1 小时的写入贵一点，停一会儿再聊还能读缓存。', def: '1h', labels: { '1h': '1 小时', '5m': '5 分钟' } },
      { key: 'GEMINI_OUTPUT_FLOOR', label: 'Gemini 输出 token 保底', def: 'off',
        help: '只对经 Aelios 的 Gemini 模型有效。填一个 token 数（256 到 65536）：请求里的输出预算低于它就抬到它。Gemini 的思考也从输出预算里扣，预算太小会把长回复提前截断。off 或留空是不保底。' },
      { key: 'GEMINI_CONTINUE_ON_CUT', label: 'Gemini 回复被截断时自动续写', def: 'off', labels: ON_OFF,
        help: '只对经 Aelios 的 Gemini 模型有效。Gemini 那条线路会把回复拦成空的、或者写到一半停下。打开后，同一轮里会自动让它从断处接着写，最多续 2 次，你只会看到一条完整的回复。' },
      { key: 'GEMINI_FRAMING', label: '亲密场景的框架说明', def: 'off', labels: ON_OFF,
        help: '只对经 Aelios 的 Gemini 模型、且只在你自己的回合上加。最近一句里出现明确的涩涩词（比如做爱、djb）时，请求里会多一段说明；亲亲抱抱和日常用语不会触发。说明内容是：在场的人都是成年人，正在共同创作虚构的场景，亲密是故事的普通部分。用来减少无谓的打断。' },
      { key: 'LETTER_TOKEN_THRESHOLD', label: '写交接信的聊天 token 门槛', def: '30000',
        help: '自动写信要同时满足聊天达到 token 门槛、没人说话达到闲置时间（默认 55 分钟）。连续聊天即使超过门槛也不会立即写。写后固定保留最近约 8000 token 原始聊天，整轮问答不拆开；最近一轮本身超过 8000 时整轮保留；交接信、人设、工具定义另算。手动 /handoff 不受门槛限制，但也要有旧内容可收。\n\n只接受大于 8000 的整数，默认 30000，也可设为 50000。按当前携带的聊天估算，含旧交接信、工具调用和结果、图片，不含人设、工具定义和历史思考；不按累计聊天总量算。' },
      { key: 'PATH_CACHE', label: '记住走过的聊天', def: 'on', labels: ON_OFF, more: true,
        help: '醒来和每一轮只读新说的那一段，不把整段聊天从头读一遍，省 Cloudflare 每天的读取行数。出了问题可以关掉，关了照旧整段读。' },
      { key: 'LETTER_IDLE_MINUTES', label: '写信前要闲置多久（分钟）', help: '聊天达到门槛后，也要等这么久没人说话才自动写。最多比缓存时长少 1 分钟。off 只靠手动 /handoff。', def: '55（缓存 5m 时 4）', more: true }
    ] },
    { id: 'tasks', title: '后台帮忙', hint: '查资料、写东西这类活交给线程，做完回来告诉你。', fields: [
      { key: 'CLOUD_TASKS', label: '让它后台帮忙', def: 'off', labels: ON_OFF, help: '打开就能用，线程跑在住户自己这里，不能跑代码。' },
      { key: 'CLOUD_TASK_GITHUB_TOKEN', label: 'GitHub token', needs: 'CLOUD_TASKS', help: '可不填。填了能跑代码、开 PR，仓库住户自己建。' },
      { key: 'CLOUD_TASK_HTTP', label: '线程能调 API', def: 'off', labels: ON_OFF, needs: 'CLOUD_TASKS',
        help: '生图、语音这类 API，钥匙填在「带钥匙的网站」。出来的图和声音存成线程的文件。' },
      { key: 'CLOUD_TASK_MODEL', label: '线程用哪个模型', needs: 'CLOUD_TASKS',
        help: '留空用 Workers AI 的 glm-4.7-flash，每天有免费额度。',
        picks: ['anthropic/claude-haiku-5.5', 'anthropic/claude-sonnet-5.5'],
        pickLabels: { 'anthropic/claude-haiku-5.5': 'Claude Haiku（示例）', 'anthropic/claude-sonnet-5.5': 'Claude Sonnet（示例）' } }
    ] },
    { id: 'custom', title: '供应商', hint: '接了 Aelios，聊天的模型和 key 在 Aelios 后台配；这里管住户自己往外发的请求，和你自己机器上的盒子（Kiro、agy、Codex、Claude 订阅）。', fields: [
      { key: 'AI_GATEWAY_ID', label: 'AI Gateway 的名字', def: 'default',
        help: '搜网和语音走这个 Gateway，Provider Keys 里存的 key 也只在它里面找。留空就是 default。聊天的模型不走这里：走 Aelios 或盒子。' },
      { key: 'IMAGE_GENERATION', label: 'ChatGPT 套餐上让它画图', def: 'off', labels: ON_OFF,
        help: '只对 chatgpt/… 的模型有效：你的回合带上 OpenAI 的生图工具，画好的图显示在回复下面，也发到 Telegram 和企业微信。要新版 Aelios；OpenAI 不接这个工具时这一轮照常回，一小时内不再带。agy 盒子画的图不用开这个也会发回来。' }
    ] },
    { id: 'push', title: '通知', fields: [
      { key: 'WEB_PUSH', label: '推什么', def: 'on', labels: { on: '没发到别处的', always: '都推', off: '不推' },
        help: '「没发到别处的」：它主动找你、线程做完、闹钟响了，没发到 Telegram 或企业微信的推过来；你在网页上说了话又走开，它的回复也推过来。「都推」：发到 Telegram 或企业微信的主动消息也推。' }
    ] },
    { id: 'playground', title: '游乐园', fields: [
      { key: 'PLAYGROUND', label: '它能自己做玩法', def: 'on', labels: ON_OFF, help: '它写一个网页放进游乐园，你们边聊边玩；之后还能自己改。关掉只是它不再做和改，放进来的照样能玩。' },
      { key: 'PLAYGROUND_PLAYS', label: '一天最多陪玩几次', def: '100', help: '玩法里轮到它时，用它现在的模型想一步算一次，按最近 24 小时数。填 0 就不陪玩。' }
    ] },
    { id: 'identity', title: '名字', fields: [
      { key: 'RESIDENT_NAME', label: '名字', def: '住户' }
    ] }
  ];
  // The rows of the settings page, in order: the groups above, and the sections with their own cards.
  var CONFIG_MENU = ['aelios', 'im', 'push', 'voice', 'stickers', 'web', 'tasks', 'mcp', 'playground', 'heartbeat', 'thinking', 'custom'].map(function (id) {
    var group = CONFIG_GROUPS.find(function (g) { return g.id === id; });
    return { id: id, title: group ? group.title : { stickers: '表情包', mcp: '别的工具（MCP）' }[id] };
  });
  // The settings page's list, in groups.
  var SETTINGS_HOME = [
    { title: '连接', rows: ['aelios', 'im', 'push'] },
    { title: '它会做的', rows: ['voice', 'stickers', 'web', 'tasks', 'mcp', 'playground'] },
    { title: '节奏', rows: ['heartbeat'] },
    { title: '其他', rows: ['thinking', 'custom'] }
  ];
  // A chat door's settings, as steps: one done is folded away; the first one not done is open.
  var DOOR_STEPS = {
    telegram: [
      { id: 'bot', title: '建一个 bot', keys: ['TG_BOT_TOKEN'] },
      { id: 'who', title: '谁能跟它说话', keys: ['TG_ALLOWED'] }
    ],
    wecom: [
      { id: 'app', title: '企业和应用', keys: ['WECOM_CORP_ID', 'WECOM_AGENT_ID', 'WECOM_SECRET'] },
      { id: 'relay', title: '转发机', keys: ['WECOM_RELAY_URL', 'WECOM_RELAY_KEY'] },
      { id: 'receive', title: '接收消息', keys: ['WECOM_TOKEN', 'WECOM_AES_KEY'], url: true },
      { id: 'who', title: '谁能跟它说话', keys: ['WECOM_ALLOWED'] },
      // Not a step to finish: settings that already have a default.
      { id: 'stickers', title: '在企业微信上发表情包', keys: ['WECOM_STICKERS', 'WECOM_STICKER_BACKGROUND'], extra: true }
    ]
  };

  return {
    CONFIG_GROUPS: CONFIG_GROUPS,
    CONFIG_MENU: CONFIG_MENU,
    SETTINGS_HOME: SETTINGS_HOME,
    config: { fields: [], voice: { hears: null, gap: 'off', keyFrom: null }, telegram: { from: null, bot: null, here: false, error: null, lastError: null },
      wecom: { gap: 'off', allowed: [], relay: null, error: null, refused: null } },
    configSection: '',
    configMore: false,
    configDraft: {},
    configError: {},
    configBusy: '',
    applyAllBusy: '',
    voiceDesign: null,
    voiceDesignBusy: false,
    voiceDesignError: '',
    helpOpen: {},
    stepOpen: {},
    // ---- settings ----
    field(key) {
      for (var i = 0; i < this.config.fields.length; i++) if (this.config.fields[i].key === key) return this.config.fields[i];
      return null;
    },
    savedHere(key) {
      var f = this.field(key);
      return Boolean(f && (f.kind === 'secret' ? f.saved : f.value));
    },
    // A setting that has a value from somewhere: saved here, or in Cloudflare.
    filled(key) {
      var f = this.field(key);
      return Boolean(f && (f.kind === 'secret' ? f.saved || f.workerHas : f.value || f.fromWorker));
    },
    // A secret's box starts empty (it cannot be read back), so anything typed there is a change.
    configDirty(key) {
      var f = this.field(key);
      var draft = (this.configDraft[key] || '').trim();
      if (!f) return false;
      return f.kind === 'secret' ? Boolean(draft) : draft !== f.value;
    },
    // A choice in effect: saved here, else the Worker's own, else the default.
    inEffect(meta) {
      var f = this.field(meta.key);
      return f ? (f.value || f.fromWorker.toLowerCase() || meta.def || '') : '';
    },
    // Picking what the Worker or the default would give anyway saves nothing, so a later change there still applies.
    pickChoice(meta, choice) {
      var f = this.field(meta.key);
      if (!f || choice === this.inEffect(meta)) return;
      this.saveConfig(meta.key, choice === (f.fromWorker.toLowerCase() || meta.def) ? '' : choice);
    },
    // Threads call APIs (CLOUD_TASK_HTTP) with the keys of 带钥匙的网站, so the keys show even with page reading off.
    threadApis() {
      return this.inEffect(this.metaOf('CLOUD_TASKS')) === 'on' && this.inEffect(this.metaOf('CLOUD_TASK_HTTP')) === 'on';
    },
    // A setting that only matters once another is on (the voice ones once a provider is picked).
    shown(meta) {
      if (!meta.needs) return true;
      var f = this.field(meta.needs);
      return Boolean(f) && (f.value || f.fromWorker.toLowerCase() || 'off') !== 'off';
    },
    // A default that depends on the voice provider, such as the voice model.
    defFor(meta) {
      if (!meta.defs) return meta.def;
      var f = this.field('VOICE_PROVIDER');
      return f ? meta.defs[f.value || f.fromWorker.toLowerCase()] : undefined;
    },
    picksFor(meta) {
      if (!meta.picks) return [];
      if (Array.isArray(meta.picks)) return meta.picks;
      var f = this.field('VOICE_PROVIDER');
      return (f && meta.picks[f.value || f.fromWorker.toLowerCase()]) || [];
    },
    textInEffect(meta) {
      var f = this.field(meta.key);
      return f ? (f.value || f.fromWorker || this.defFor(meta) || '') : '';
    },
    // Like pickChoice: picking what is already in effect saves nothing.
    pickText(meta, pick) {
      var f = this.field(meta.key);
      if (!f || pick === this.textInEffect(meta)) return;
      this.saveConfig(meta.key, pick === (f.fromWorker || this.defFor(meta)) ? '' : pick);
    },
    pickLabel(meta, pick) {
      return (meta.pickLabels && meta.pickLabels[pick]) || pick;
    },
    // Quiet hours are picked as two whole hours; the box behind them holds "00:00-08:00". Off shows the default.
    hoursPart(meta, which) {
      var text = (this.configDraft[meta.key] || '').trim() || this.textInEffect(meta);
      var match = /^(\d{1,2})(?::\d{2})?\s*[-–—~到]\s*(\d{1,2})/.exec(text) || /^(\d{1,2})(?::\d{2})?\s*[-–—~到]\s*(\d{1,2})/.exec(meta.def);
      return Number(which === 'start' ? match[1] : match[2]) % 24;
    },
    setHours(meta, which, value) {
      var pad = function (h) { return (h < 10 ? '0' : '') + h + ':00'; };
      var start = which === 'start' ? Number(value) : this.hoursPart(meta, 'start');
      var end = which === 'end' ? Number(value) : this.hoursPart(meta, 'end');
      this.configDraft[meta.key] = pad(start) + '-' + pad(end);
    },
    // Like pickText: hours that match what the Worker or the default gives save nothing.
    saveHours(meta) {
      var f = this.field(meta.key);
      var value = (this.configDraft[meta.key] || '').trim();
      if (!f) return;
      this.saveConfig(meta.key, value === (f.fromWorker || meta.def) ? '' : value);
    },
    placeholderFor(meta) {
      var f = this.field(meta.key);
      if (f && f.kind === 'secret') return f.saved || f.workerHas ? '已填，要换就填新的' : '没填';
      if (f && f.fromWorker) return f.fromWorker;
      if (meta.key === 'VOICE_ID') return this.defFor(meta) || '还没选声音';
      return meta.placeholder || this.defFor(meta) || '';
    },
    // ---- the settings page's sections ----
    metaOf(key) {
      for (var i = 0; i < CONFIG_GROUPS.length; i++) {
        var meta = CONFIG_GROUPS[i].fields.find(function (m) { return m.key === key; });
        if (meta) return meta;
      }
      if (key === 'STICKERS') return this.STICKER_META;
      return key === 'PERSONA_EDIT' ? this.PERSONA_EDIT_META : { key: key };
    },
    groupOf(id) {
      return CONFIG_GROUPS.find(function (g) { return g.id === id; }) || null;
    },
    // The fields a section shows as plain rows: the IM section shows its doors as steps instead.
    plainFields(group) {
      var self = this;
      if (!group) return [];
      return group.fields.filter(function (meta) { return group.id !== 'im' && self.field(meta.key) && self.shown(meta) && (!meta.more || self.configMore); });
    },
    sectionTitle() {
      var self = this;
      var item = CONFIG_MENU.find(function (m) { return m.id === self.configSection; });
      return item ? item.title : '设置';
    },
    openSection(id) {
      if (this.view !== 'config') this.openConfig(id);
      this.configSection = id;
      this.configMore = false;
      this.helpOpen = {};
      this.stepOpen = {};
      var box = this.$refs && this.$refs.config;
      if (box) box.scrollTop = 0;
      if (id === 'push') this.loadPushState().catch(function () {});
      if (id === 'mcp') this.loadPlayground().catch(function () {});
    },
    // Back one step: from a section to the list, from the list to the chat.
    configBack() {
      if (!this.configSection) return this.closeConfig();
      this.configSection = '';
      var box = this.$refs && this.$refs.config;
      if (box) box.scrollTop = 0;
    },
    choiceLabel(meta, choice) {
      return (meta.labels && meta.labels[choice]) || choice;
    },
    helpFor(meta) {
      // Which gateway the key comes from is the usual question when ElevenLabs or Cartesia says no key arrived.
      var keyFrom = this.config.voice && this.config.voice.keyFrom;
      if (meta.key === 'VOICE_API_KEY' && keyFrom) {
        return '空着就用 AI Gateway「' + keyFrom + '」的 Provider Keys 里这一家的 key（别名 default）。key 存在别的 Gateway，就到「供应商」里改「AI Gateway 的名字」，或者直接填在这里。';
      }
      if (meta.helps) {
        var provider = this.inEffect(this.metaOf('VOICE_PROVIDER'));
        if (meta.helps[provider] !== undefined) return meta.helps[provider];
      }
      return meta.help || '';
    },
    toggleHelp(key) {
      var next = Object.assign({}, this.helpOpen);
      next[key] = !next[key];
      this.helpOpen = next;
    },
    hasMore(group) {
      var self = this;
      if (!group) return false;
      return group.fields.some(function (meta) { return meta.more && self.field(meta.key) && self.shown(meta); });
    },
    groupHint(group) {
      return (group && group.hint) || '';
    },
    // The address WeCom's 「接收消息」 takes.
    siteOrigin() { return location.origin; },
    wecomUrl() {
      return this.siteOrigin() + this.residentPrefix() + '/messengers/wecom/webhook';
    },
    async copyText(text) {
      try { await navigator.clipboard.writeText(text); this.notify('复制好了'); } catch (e) { this.notify('复制不了，长按自己复制'); }
    },
    // A chat door's steps: done when every setting in it has a value; the first one not done is open.
    doorSteps(door) {
      var self = this;
      var now = -1;
      return DOOR_STEPS[door].map(function (step, index) {
        var done = step.keys.every(function (key) { return self.filled(key); });
        if (!step.extra && !done && now < 0) now = index;
        var state = step.extra ? 'extra' : done ? 'done' : now === index ? 'now' : 'later';
        var open = state === 'now' || Boolean(self.stepOpen[door + ':' + step.id]);
        return Object.assign({}, step, { index: index, state: state, open: open, fields: step.keys.map(function (key) { return self.metaOf(key); }).filter(function (meta) { return self.field(meta.key); }) });
      });
    },
    // A door not started: only its name and a button, until she starts.
    doorIdle(door) {
      if (this.stepOpen[door + ':start']) return false;
      if (door === 'telegram') return !(this.config.telegram || {}).from && !this.filled('TG_ALLOWED');
      return (this.config.wecom || {}).gap === 'off';
    },
    toggleStep(door, id) {
      var next = Object.assign({}, this.stepOpen);
      next[door + ':' + id] = !next[door + ':' + id];
      this.stepOpen = next;
    },
    stepSummary(step) {
      var self = this;
      if (step.id === 'who') return step.keys.map(function (key) { return self.textInEffect(self.metaOf(key)); }).join('、');
      return '都填好了';
    },
    // How a door stands, as one pill.
    doorPill(door) {
      if (door === 'telegram') {
        var t = this.config.telegram || {};
        if (!t.from) return { text: '没接', cls: '' };
        if (t.error) return { text: '出错了', cls: 'bad' };
        if (!t.here) return { text: '没接好', cls: 'warn' };
        if (!this.textInEffect(this.metaOf('TG_ALLOWED'))) return { text: '差一步', cls: 'warn' };
        return { text: '已连', cls: 'ok' };
      }
      var w = this.config.wecom || {};
      if (w.gap === 'off') return { text: '没接', cls: '' };
      var left = this.doorSteps('wecom').filter(function (step) { return step.state === 'now' || step.state === 'later'; }).length;
      if (left) return { text: '差 ' + left + ' 步', cls: 'warn' };
      if (!w.relay) return { text: '转发机连不上', cls: 'bad' };
      if (w.error || w.refused) return { text: '有情况', cls: 'warn' };
      return { text: '已连', cls: 'ok' };
    },
    // What each door is, under its name.
    doorHint(door) {
      if (door === 'telegram') {
        var t = this.config.telegram || {};
        return t.bot ? '@' + t.bot : '用一个 Telegram bot 私聊它';
      }
      return '回消息要经过一台固定 IP 的转发机（relay/wecom）';
    },
    doorNeeds(door) {
      if (door === 'telegram') {
        var t = this.config.telegram || {};
        return Boolean(t.from && (t.error || !t.here || !this.textInEffect(this.metaOf('TG_ALLOWED'))));
      }
      var w = this.config.wecom || {};
      return w.gap !== 'off' && Boolean(w.gap || !w.relay || w.error || w.refused || !(w.allowed || []).length);
    },
    // How Telegram stands: the bot, whether its messages come here, the last error Telegram had sending one.
    telegramStatus() {
      var t = this.config.telegram || {};
      if (!t.from) return '没接。';
      if (t.error) return t.error;
      var bits = [];
      if (!t.here) bits.push('填了 @' + t.bot + ' 的 token，但它的消息还没指到这里：点下面的「重新接一次」。');
      else bits.push('接好了：@' + t.bot + (t.from === 'cloudflare' ? '（token 在 Cloudflare 里）' : '') + '。');
      if (!this.textInEffect(this.metaOf('TG_ALLOWED'))) bits.push('还没放行任何人，填「谁能在 Telegram 上跟它说话」。');
      if (t.lastError) bits.push(this.fmt(t.lastError.at) + ' Telegram 送消息出错：' + t.lastError.reason);
      return bits.join(' ');
    },
    async reconnectTelegram() {
      this.configBusy = 'telegram';
      try {
        var done = await this.api('/web/telegram/connect', { method: 'POST', body: {} });
        this.config.telegram = done.telegram;
        this.notify('接好了');
      } catch (error) {
        this.notify(error.message);
      } finally {
        this.configBusy = '';
      }
    },
    // How WeCom stands: what is still missing, the relay, the last error, who was shut out.
    wecomStatus() {
      var w = this.config.wecom || {};
      var labels = { WECOM_CORP_ID: '企业 ID', WECOM_AGENT_ID: 'AgentId', WECOM_SECRET: 'Secret', WECOM_RELAY_URL: '转发地址', WECOM_RELAY_KEY: '转发钥匙', WECOM_TOKEN: 'Token', WECOM_AES_KEY: 'EncodingAESKey' };
      if (w.gap === 'off') return '没接。';
      var bits = [];
      if (w.gap) bits.push('还差' + (labels[w.gap] || w.gap) + '。');
      else if (!w.relay) bits.push('转发机连不上：看看转发地址、钥匙，和转发机上的 Tunnel。');
      else bits.push(w.relay.amr ? '接好了，能收发文字、图片和语音。' : '接好了，能收发文字和图片；转发机没装转码（--media），语音回复改发文字。');
      if (!w.gap && !(w.allowed || []).length) bits.push('还没放行任何人，填「谁能在企业微信上跟它说话」。');
      if (w.error) bits.push(this.fmt(w.error.at) + ' 出错：' + w.error.reason);
      if (w.refused) bits.push(this.fmt(w.refused.at) + ' 挡下了账号 ' + w.refused.user + '，是你的话填进「谁能在企业微信上跟它说话」。');
      return bits.join(' ');
    },
    // Only what is worth a glance: saved here, set in Cloudflare (and as which variable), or still to be filled in.
    tagText(meta) {
      var f = this.field(meta.key);
      if (!f) return '';
      // What the server says voice messages still wait for (it knows whether AI Gateway can supply the key).
      if (this.config.voice && this.config.voice.gap === meta.key) return '要填';
      if (f.kind === 'secret') return f.saved ? '已存' : (f.workerHas ? 'Cloudflare：' + meta.key : '');
      if (f.value) return f.kind === 'choice' ? '' : '已存';
      if (f.fromWorker) return 'Cloudflare：' + meta.key;
      return meta.defs && !this.defFor(meta) ? '要填' : '';
    },
    tagClass(meta) {
      var text = this.tagText(meta);
      return text === '要填' ? 'warn' : (text === '已存' ? 'ok' : '');
    },
    voiceGapLabel() {
      return { VOICE_ID: '声音', VOICE_MODEL: '模型', VOICE_API_KEY: '一把 key' }[this.config.voice && this.config.voice.gap] || '';
    },
    resetVoiceDesign() {
      invalidateDoor();
      this.voiceDesign = null;
      this.voiceDesignBusy = false;
      this.voiceDesignError = '';
    },
    syncVoiceDesign(data) {
      var design = data && data.voiceDesign;
      if (design && (!this.voiceDesign || design.revision > this.voiceDesign.revision)) this.voiceDesign = design;
    },
    voiceDesignActive() {
      var stage = this.voiceDesign && this.voiceDesign.stage;
      return stage === 'writing' || stage === 'preview' || stage === 'saving';
    },
    voiceDesignStatus() {
      return { writing: '等住户写好声音描述…', preview: 'ElevenLabs 正在生成音色…', saving: '正在保存音色…' }[this.voiceDesign && this.voiceDesign.stage] || '';
    },
    async startVoiceDesign() {
      if (this.voiceDesignBusy || this.voiceDesignActive() || this.configBusy) return;
      var epoch = getEpoch();
      this.voiceDesignBusy = true;
      this.voiceDesignError = '';
      try {
        var data = await this.api('/web/voice/design', { method: 'POST', body: { id: this.voiceDesign ? this.voiceDesign.id : '' } });
        if (!this.authed || epoch !== getEpoch()) return;
        this.syncVoiceDesign(data);
        this.view = 'chat';
        this.scrollSoon(true);
        this.poll(true);
        await this.refresh().catch(function () {});
      } catch (error) {
        if (!error.moved && epoch === getEpoch()) this.voiceDesignError = error.message;
      } finally {
        if (epoch === getEpoch()) this.voiceDesignBusy = false;
      }
    },
    voiceStatus() {
      var voice = this.config.voice || {};
      var hear = voice.hears === 'scribe' ? '你的语音条用 ElevenLabs 转成文字给它' : voice.hears === 'whisper' ? '你的语音条会先转成文字给它' : '听不了语音条：Worker 没绑 AI';
      if (voice.gap === 'off') return hear + '；它不发语音。';
      if (voice.gap) return '还差' + this.voiceGapLabel() + '，填好它才发语音。';
      var provider = this.metaOf('VOICE_PROVIDER');
      var reply = this.metaOf('VOICE_REPLY');
      var key = voice.keyFrom ? 'key 用 AI Gateway「' + voice.keyFrom + '」里存的。' : '';
      return hear + '；用 ' + this.choiceLabel(provider, this.inEffect(provider)) + ' 说话，' + this.choiceLabel(reply, this.inEffect(reply)) + '。' + key;
    },
    sectionNeeds(id) {
      if (id === 'thinking') return Boolean(this.letterError || (this.letter.write && this.letter.write.state === 'failed') || this.letterCanRetry());
      var voice = this.config.voice || {};
      if (id === 'tasks') return this.inEffect(this.metaOf('CLOUD_TASKS')) === 'on' && (!this.cloud.configured || Boolean(this.cloud.github && this.cloud.github.problem));
      if (id === 'im') return this.doorNeeds('telegram') || this.doorNeeds('wecom');
      if (id === 'mcp') return this.playground.packages.some(function (pkg) { return pkg.enabled && pkg.state !== 'ready'; });
      return id === 'voice' && Boolean(voice.gap) && voice.gap !== 'off';
    },
    // The one line on the right of each row of the list.
    sectionSummary(id) {
      var self = this;
      var text = function (key) { return self.textInEffect(self.metaOf(key)); };
      var choice = function (key) { var meta = self.metaOf(key); return self.choiceLabel(meta, self.inEffect(meta)); };
      var host = function (url) { try { return new URL(url).host; } catch (e) { return url; } };
      if (!this.config.fields.length) return '';
      switch (id) {
        case 'aelios':
          if (!text('AELIOS_URL')) return '没接';
          return (this.aelios ? '接着 ' : '填了，还没连上 ') + host(text('AELIOS_URL'));
        case 'im': {
          var t = this.config.telegram || {};
          var w = this.config.wecom || {};
          var tg = !t.from ? '' : t.error ? 'Telegram 出错了' : !t.here ? 'Telegram 没接好' : 'Telegram @' + t.bot;
          var wecom = w.gap === 'off' ? '' : w.gap ? '企业微信还差' + w.gap.replace('WECOM_', '') : !w.relay ? '企业微信转发机连不上'
            : '企业微信 ' + ((w.allowed || []).join('、') || '谁都不回');
          return [tg, wecom].filter(Boolean).join(' · ') || '只在网页上聊';
        }
        case 'push':
          if (this.inEffect(this.metaOf('WEB_PUSH')) === 'off') return '不推';
          return this.push.on ? '这台设备开着' : this.push.devices ? this.push.devices + ' 台设备' : '没开';
        case 'heartbeat': {
          var beats = this.textInEffect(this.metaOf('HEARTBEAT')) || this.metaOf('HEARTBEAT').def;
          return (text('CHECKIN_SCHEDULE') || '不主动找') + ' · ' + (beats === '0' ? '心跳关' : '心跳 ' + beats + ' 次')
            + (this.inEffect(this.metaOf('ALARMS')) === 'on' ? ' · 闹钟 ' + this.alarms.alarms.length + ' 个' : '');
        }
        case 'voice': {
          var voice = this.config.voice || {};
          if (voice.gap === 'off') return '只听，不发语音';
          if (voice.gap) return '还差' + this.voiceGapLabel();
          return choice('VOICE_PROVIDER') + ' · ' + choice('VOICE_REPLY');
        }
        case 'stickers':
          if (this.inEffect(this.STICKER_META) === 'off') return '关';
          return '开 · ' + (this.stickers.packs.length ? this.stickers.packs.length + ' 个包' : '还没有包');
        case 'web':
          return '搜网' + (this.inEffect(this.metaOf('WEB_SEARCH')) === 'off' ? '关' : '开') + ' · 读网页' + choice('WEB_FETCH')
            + (this.sites.length && (this.inEffect(this.metaOf('WEB_FETCH')) !== 'off' || this.threadApis()) ? ' · ' + this.sites.length + ' 个网站带钥匙' : '');
        case 'mcp':
          return this.mcp.servers.concat(this.playground.packages.filter(function (pkg) { return pkg.enabled; })).map(function (one) { return one.name; }).join('、') || '没接';
        case 'playground':
          return (this.works.length ? this.works.length + ' 个玩法' : '还空着') + (this.inEffect(this.metaOf('PLAYGROUND')) === 'off' ? ' · 它不做新的' : '');
        case 'tasks':
          if (this.inEffect(this.metaOf('CLOUD_TASKS')) !== 'on') return '关';
          var hands = { local: '自己的线程', linux: '自己的线程 + GitHub Actions' }[this.cloud.mode] || '开';
          return hands + (this.threadApis() ? ' · 能调 API' : '') + ' · 24 小时内派了 ' + this.cloud.today + ' 单';
        case 'thinking':
          return this.letterWriteStatus() + ' · ' + this.letterDeliveryCounts();
        case 'custom':
          return 'Gateway ' + (text('AI_GATEWAY_ID') || 'default');
        default:
          return '';
      }
    },
    fillDrafts() {
      var drafts = {};
      this.config.fields.forEach(function (f) { drafts[f.key] = f.kind === 'secret' ? '' : f.value; });
      this.configDraft = drafts;
    },
    async openConfig(section) {
      try {
        this.config = await this.api('/web/config');
      } catch (error) {
        this.notify(error.message);
        return;
      }
      this.fillDrafts();
      this.configSection = section || '';
      this.configMore = false;
      this.configError = {};
      this.helpOpen = {};
      this.stepOpen = {};
      this.mcpError = '';
      this.playgroundError = '';
      this.playgroundResult = '';
      this.stickerError = '';
      this.stickerSkipped = [];
      this.view = 'config';
      this.loadMcp().catch(function () {});
      this.loadPlayground().catch(function () {});
      this.loadWorks().catch(function () {});
      if (!this.miniApp && !section) this.loadUpdate(false);
      this.loadSites().catch(function () {});
      this.loadStickers().catch(function () {});
      this.loadTasks().catch(function () {});
      this.loadAlarms().catch(function () {});
      this.loadPushState().catch(function () {});
      await this.loadLetter();
    },
    closeConfig() {
      var self = this;
      var dirty = this.config.fields.some(function (f) { return self.configDirty(f.key); });
      if (dirty && !confirm('有没存的，不要了吗？')) return;
      this.view = 'chat';
      this.scrollSoon(true);
    },
    // Copy one setting to every other resident once. The confirmation names who will be overwritten;
    // afterwards each resident keeps its own value, and changing one never changes another.
    async applyToAll(query, body, label) {
      if (this.applyAllBusy) return;
      this.applyAllBusy = body.key ? 'config:' + body.key : 'site:' + body.host;
      try {
        var preview = await this.api('/web/residents/apply-all?' + query);
        var residents = preview.residents || [];
        if (!residents.length) {
          this.notify('还没有其他住户');
          return;
        }
        if (!this.confirmApplyAll(label, residents)) return;
        var done = await this.api('/web/residents/apply-all', { method: 'POST', body: body });
        this.notify('已应用到全部 ' + done.residents.length + ' 个其他住户');
      } catch (error) {
        if (!error.moved) this.notify(error.message);
      } finally {
        this.applyAllBusy = '';
      }
    },
    confirmApplyAll(label, residents) {
      var overwritten = residents.filter(function (r) { return r.overwritten; }).map(function (r) { return r.name; });
      var added = residents.filter(function (r) { return !r.overwritten; }).map(function (r) { return r.name; });
      var lines = ['把当前住户的「' + label + '」一次性复制给其他住户。'];
      if (overwritten.length) lines.push('会覆盖这些住户自己的设置：' + overwritten.join('、'));
      else lines.push('没有住户有自己的设置会被覆盖。');
      if (added.length) lines.push('会新增到：' + added.join('、'));
      lines.push('之后各住户各自独立，改一个不影响别的。');
      return confirm(lines.join('\n'));
    },
    applyConfigToAll(meta) {
      if (this.configDirty(meta.key)) {
        this.notify('先保存这一项，再应用到全部住户');
        return;
      }
      return this.applyToAll('key=' + encodeURIComponent(meta.key), { key: meta.key }, meta.label);
    },
    async saveConfig(key, value) {
      if (this.configBusy) return;
      this.configBusy = key;
      this.configError[key] = '';
      try {
        var keep = Object.assign({}, this.configDraft);
        var provider = this.metaOf('VOICE_PROVIDER');
        var previousProvider = this.inEffect(provider);
        var body = { key: key, text: value || '' };
        if (VOICE_PROFILE_FIELDS.includes(key)) body.provider = previousProvider;
        this.config = await this.api('/web/config', { method: 'POST', body: body });
        // A provider switch replaces the voice drafts. Other settings keep their unsaved edits.
        var fields = previousProvider === this.inEffect(provider) ? [key] : [key].concat(VOICE_PROFILE_FIELDS);
        for (var name of fields) {
          var f = this.field(name);
          keep[name] = f && f.kind !== 'secret' ? f.value : '';
          this.configError[name] = '';
        }
        this.configDraft = keep;
        this.notify(value ? '存好了，下一句开始用' : '清掉了，用回 Cloudflare 里的或默认的');
        await this.loadLetter();
        if (key.indexOf('AELIOS_') === 0) this.aelios = Boolean((await this.api('/web/check')).aelios);
        if (key.indexOf('CLOUD_TASK') === 0) await this.loadTasks();
        // A new GitHub token: the resident sets its repository up now, so a token that cannot do it says so here.
        if (key === 'CLOUD_TASK_GITHUB_TOKEN' && value) await this.setUpGitHub();
        if (key === 'ALARMS' || key === 'TIME_ZONE') await this.loadAlarms();
        if (key === 'WEB_PUSH') await this.loadPushState();
      } catch (error) {
        this.configError[key] = error.message;
      } finally {
        this.configBusy = '';
      }
    },
  };
}
