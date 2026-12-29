function residentSettingsPage(getEpoch, invalidateDoor) {
  var VOICE_PROFILE_FIELDS = ['VOICE_ID', 'VOICE_MODEL', 'VOICE_API_KEY'];
  var parts = residentSettingsFields();
  var CONFIG_GROUPS = parts.CONFIG_GROUPS;
  var DOOR_STEPS = parts.DOOR_STEPS;
  // The rows (HOME) that are pages of their own; the others are sections here.
  var PAGES = { search: 'openSearch', threads: 'openThreads', kept: 'openCollection', aelios: 'openMemory', persona: 'openSettings', usage: 'openUsage' };
  var slideTimer = 0;

  return {
    CONFIG_GROUPS: CONFIG_GROUPS,
    HOME: parts.HOME,
    config: { fields: [], voice: { hears: null, gap: 'off', keyFrom: null }, telegram: { from: null, bot: null, here: false, error: null, lastError: null },
      wecom: { gap: 'off', allowed: [], relay: null, error: null, refused: null } },
    configSection: '',
    configMore: false,
    // The form that adds one: a server, a pack, a page for the playground.
    sectionAdd: false,
    configDraft: {},
    configError: {},
    configBusy: '',
    applyAllBusy: false,
    voiceDesign: null,
    voiceDesignBusy: false,
    voiceDesignError: '',
    helpOpen: {},
    stepOpen: {},
    sliding: null,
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
      return this.saveConfig(meta.key, choice === (f.fromWorker.toLowerCase() || meta.def) ? '' : choice);
    },
    // Threads call APIs (CLOUD_TASK_HTTP) with the keys of 带钥匙的网站, so the keys show even with page reading off.
    threadApis() {
      return this.inEffect(this.metaOf('CLOUD_TASKS')) === 'on' && this.inEffect(this.metaOf('CLOUD_TASK_HTTP')) === 'on';
    },
    // A setting that only matters once another is on (the voice ones once a provider is picked), or for some models.
    shown(meta) {
      if (meta.only && !meta.only.test(this.currentModel())) return false;
      if (meta.gpt && !(this.config.gpt && this.config.gpt[meta.gpt])) return false;
      // While the new model's config is loading, don't offer the previous model's switch.
      if (meta.gpt === 'aside' && this.config.gpt.model !== this.currentModel()) return false;
      if (meta.steps && !this.stepsOf(meta).length) return false;
      if (!meta.needs) return true;
      var f = this.field(meta.needs);
      return Boolean(f) && (f.value || f.fromWorker.toLowerCase() || 'off') !== 'off';
    },
    // A default that depends on the voice provider, such as the voice model.
    // How a setting is shown: a switch, a list to choose from, two hours, or a box to type in.
    controlOf(meta) {
      var f = this.field(meta.key);
      if (!f) return '';
      if (meta.hours) return 'hours';
      if (meta.steps) return 'steps';
      if (f.kind === 'choice') return f.choices.length === 2 && f.choices.indexOf('on') >= 0 && f.choices.indexOf('off') >= 0 ? 'switch' : 'choice';
      return meta.choose ? 'choice' : 'text';
    },
    // What a list offers, with a value that is in effect though it is not one of them.
    optionsOf(meta) {
      var f = this.field(meta.key);
      if (f && f.kind === 'choice') return f.choices;
      var picks = this.picksFor(meta);
      var now = this.textInEffect(meta);
      return picks.indexOf(now) < 0 && now ? picks.concat(now) : picks;
    },
    pickOption(meta, value) { return this.field(meta.key).kind === 'choice' ? this.pickChoice(meta, value) : this.pickText(meta, value); },
    chosen(meta) { return this.field(meta.key).kind === 'choice' ? this.inEffect(meta) : this.textInEffect(meta); },
    flip(meta) { return this.pickChoice(meta, this.inEffect(meta) === 'on' ? 'off' : 'on'); },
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
    // ---- a slider: the levels the model takes, least first; what is set is the nearest of them ----
    stepsOf() { return this.config.efforts || []; },
    stepSet(meta) { return this.sliding !== null || this.inEffect(meta) !== meta.def; },
    stepAt(meta) {
      if (this.sliding !== null) return this.sliding;
      var steps = this.stepsOf(meta);
      var all = Object.keys(meta.labels);
      var rank = all.indexOf(this.inEffect(meta));
      // On the default nothing is picked: the knob waits in the middle.
      if (this.inEffect(meta) === meta.def) return Math.floor((steps.length - 1) / 2);
      return Math.max(0, steps.findLastIndex(function (step) { return all.indexOf(step) <= rank; }));
    },
    stepLabel(meta) { return meta.labels[this.stepSet(meta) ? this.stepsOf(meta)[this.stepAt(meta)] : meta.def]; },
    // Saved once the knob rests; the arrow keys pass over the ones between.
    stepTo(meta, at) {
      at = this.sliding = Number(at);
      var epoch = getEpoch();
      var on = this.resident;
      clearTimeout(slideTimer);
      slideTimer = setTimeout(async () => {
        if (epoch !== getEpoch() || on !== this.resident) return;
        // One save at a time: this one waits for the one under way.
        if (this.configBusy) return this.stepTo(meta, at);
        var pick = this.stepsOf(meta)[at];
        if (pick) await this.pickChoice(meta, pick);
        // Moved again meanwhile: that one is still to be saved.
        if (this.sliding === at) this.sliding = null;
      }, 300);
    },
    stepReset(meta) { clearTimeout(slideTimer); this.sliding = null; return this.pickChoice(meta, meta.def); },
    // Quiet hours: two whole hours, or off. The draft behind them holds "00:00-08:00"; off shows the default.
    hoursOn(meta) { return this.textInEffect(meta) !== 'off'; },
    flipHours(meta) { return this.pickText(meta, this.hoursOn(meta) ? 'off' : meta.def); },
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
      return this.saveHours(meta);
    },
    // Like pickText: hours that match what the Worker or the default gives save nothing.
    saveHours(meta) {
      var f = this.field(meta.key);
      var value = (this.configDraft[meta.key] || '').trim();
      if (!f) return;
      return this.saveConfig(meta.key, value === (f.fromWorker || meta.def) ? '' : value);
    },
    placeholderFor(meta) {
      var f = this.field(meta.key);
      if (f && f.kind === 'secret') return f.saved || f.workerHas ? '已设置' : '未设置';
      if (f && f.fromWorker) return f.fromWorker;
      if (meta.key === 'VOICE_ID') return this.defFor(meta) || '未选择';
      return meta.placeholder || this.defFor(meta) || '';
    },
    // ---- the settings page's sections ----
    metaOf(key) {
      for (var i = 0; i < CONFIG_GROUPS.length; i++) {
        var meta = CONFIG_GROUPS[i].fields.find(function (m) { return m.key === key; });
        if (meta) return meta;
      }
      return { key: key };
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
      var group = this.groupOf(this.configSection);
      return group ? group.title : '';
    },
    // A row of its page or of settings: a page of its own, or a section here.
    openRow(id) {
      if (!this.leaveView()) return;
      if (this.homeNow) this.lastRow[this.homeNow] = id;
      return PAGES[id] ? this[PAGES[id]]() : this.openSection(id);
    },
    async openSection(id) {
      this.panel = '';
      this.sectionAdd = false;
      this.configSection = id;
      this.configMore = false;
      this.configError = {};
      this.helpOpen = {};
      this.stepOpen = {};
      this.mcpError = this.playgroundError = this.playgroundResult = this.stickerError = '';
      this.stickerSkipped = [];
      this.view = 'config';
      var box = this.$refs && this.$refs.config;
      if (box) box.scrollTop = 0;
      var load = { push: ['loadPushState'], mcp: ['loadMcp', 'loadPlayground'], playground: ['loadPark'], stickers: ['loadStickers'], web: ['loadSites'], tasks: ['loadTasks', 'loadMachine'],
        theme: ['loadLookGuide'], heartbeat: ['loadAlarms'], letter: ['loadLetter'], boxes: ['loadBoxes', 'loadQuota'] }[id] || [];
      load.forEach((name) => { if (this[name]) Promise.resolve(this[name]()).catch(function () {}); });
      await this.loadConfig();
    },
    // Leaving a section: what was typed and not saved is asked about once.
    leaveSection() {
      var typed = this.view === 'memory' && this.entryDirty();
      var dirty = (this.view === 'config' || this.view === 'memory') && this.config.fields.some((f) => this.configDirty(f.key));
      if ((dirty || typed) && !confirm('有未保存的更改，是否放弃？')) return false;
      if (dirty) this.fillDrafts();
      if (typed) this.memory.entry.draft = this.memory.entry.text;
      return true;
    },
    // The + of a section that keeps a list.
    canAdd() { return ['playground', 'mcp', 'stickers', 'boxes'].indexOf(this.configSection) >= 0; },
    addHere() {
      if (this.configSection === 'boxes') return this.boxesCode();
      this.sectionAdd = !this.sectionAdd;
      if (this.sectionAdd && this.configSection === 'playground') return this.loadGuide();
    },
    // The line under a name: what it says in the list, or how much of a limit is used.
    subFor(meta) {
      return meta.key === 'PLAYGROUND_PLAYS' && this.plays.used ? '今日已用 ' + this.plays.used + ' 次' : meta.sub || '';
    },
    // Why this device cannot be told anything, or how many can.
    pushGap() {
      var push = this.push;
      if (this.miniApp) return '请在浏览器中打开后设置';
      if (push.native && push.pending) return '正在登记…';
      if (push.supported) return push.devices ? push.devices + ' 台设备已开启' : '';
      return push.ios && !push.standalone ? '请先添加到主屏幕，再从主屏幕打开' : '此浏览器不支持通知';
    },
    choiceLabel(meta, choice) {
      return (meta.labels && meta.labels[choice]) || choice;
    },
    helpFor(meta) {
      // Which gateway the key comes from is the usual question when ElevenLabs or Cartesia says no key arrived.
      var keyFrom = this.config.voice && this.config.voice.keyFrom;
      if (meta.key === 'VOICE_API_KEY' && keyFrom) {
        return '留空时使用 AI Gateway「' + keyFrom + '」的 Provider Keys 中保存的 Key（别名 default）。如 Key 保存在其他 Gateway，请在「联网」中修改 AI Gateway 名称，或直接在此填写。';
      }
      var help = (meta.helps ? meta.helps[this.inEffect(this.metaOf('VOICE_PROVIDER'))] : meta.help) || '';
      // Where a value that is not saved here comes from, for whoever wonders.
      var f = this.field(meta.key);
      var there = f && (f.kind === 'secret' ? !f.saved && f.workerHas : !f.value && f.fromWorker);
      return there ? (help + '\n\n当前使用 Cloudflare 中的 ' + meta.key + '。').trim() : help;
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
    // The address WeCom's 「接收消息」 takes.
    siteOrigin() { return location.origin; },
    wecomUrl() {
      return this.siteOrigin() + this.residentPrefix() + '/messengers/wecom/webhook';
    },
    async copyText(text) {
      try { await navigator.clipboard.writeText(text); this.notify('已复制'); } catch (e) { this.notify('复制失败，请长按复制'); }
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
      return '已完成';
    },
    // How a door stands, as one pill.
    doorPill(door) {
      if (door === 'telegram') {
        var t = this.config.telegram || {};
        if (!t.from) return { text: '未连接', cls: '' };
        if (t.error) return { text: '异常', cls: 'bad' };
        if (!t.here) return { text: '未完成', cls: 'warn' };
        if (!this.textInEffect(this.metaOf('TG_ALLOWED'))) return { text: '未完成', cls: 'warn' };
        return { text: '已连接', cls: 'ok' };
      }
      var w = this.config.wecom || {};
      if (w.gap === 'off') return { text: '未连接', cls: '' };
      var left = this.doorSteps('wecom').filter(function (step) { return step.state === 'now' || step.state === 'later'; }).length;
      if (left) return { text: '剩余 ' + left + ' 步', cls: 'warn' };
      if (!w.relay) return { text: '转发机未连接', cls: 'bad' };
      if (w.error || w.refused) return { text: '需要处理', cls: 'warn' };
      return { text: '已连接', cls: 'ok' };
    },
    // What each door is, under its name.
    doorHint(door) {
      if (door === 'telegram') {
        var t = this.config.telegram || {};
        return t.bot ? '@' + t.bot : '';
      }
      return '需要一台固定 IP 的转发机';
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
      if (!t.from) return '';
      if (t.error) return t.error;
      var bits = [];
      if (!t.here) bits.push('@' + t.bot + ' 的消息尚未指向此处，请重新连接。');
      if (!this.textInEffect(this.metaOf('TG_ALLOWED'))) bits.push('请填写允许的用户。');
      if (t.lastError) bits.push(this.fmt(t.lastError.at) + ' Telegram 发送失败：' + t.lastError.reason);
      return bits.join(' ');
    },
    async reconnectTelegram() {
      this.configBusy = 'telegram';
      try {
        var done = await this.api('/web/telegram/connect', { method: 'POST', body: {} });
        this.config.telegram = done.telegram;
        this.notify('已连接');
      } catch (error) {
        this.notify(error.message);
      } finally {
        this.configBusy = '';
      }
    },
    // How WeCom stands: what is still missing, the relay, the last error, who was shut out.
    wecomStatus() {
      var w = this.config.wecom || {};
      var labels = { WECOM_CORP_ID: '企业 ID', WECOM_AGENT_ID: 'AgentId', WECOM_SECRET: 'Secret', WECOM_RELAY_URL: '转发地址', WECOM_RELAY_KEY: '转发密钥', WECOM_TOKEN: 'Token', WECOM_AES_KEY: 'EncodingAESKey' };
      if (w.gap === 'off') return '';
      var bits = [];
      if (w.gap) bits.push('缺少' + (labels[w.gap] || w.gap) + '。');
      else if (!w.relay) bits.push('转发机未连接，请检查转发地址、密钥和 Tunnel。');
      else if (!w.relay.amr) bits.push('转发机未安装语音转码（--media），语音回复以文字发送。');
      if (!w.gap && !(w.allowed || []).length) bits.push('请填写允许的成员。');
      if (w.error) bits.push(this.fmt(w.error.at) + ' 发送失败：' + w.error.reason);
      if (w.refused) bits.push(this.fmt(w.refused.at) + ' 收到成员 ' + w.refused.user + ' 的消息，未在允许的成员中。');
      return bits.join(' ');
    },
    // A setting that still has to be filled in for its section to work.
    missing(meta) {
      // What the server says voice messages still wait for (it knows whether AI Gateway can supply the key).
      if (this.config.voice && this.config.voice.gap === meta.key) return true;
      var f = this.field(meta.key);
      return Boolean(f && f.kind !== 'secret' && !f.value && !f.fromWorker && meta.defs && !this.defFor(meta));
    },
    voiceGapLabel() {
      return { VOICE_ID: '音色', VOICE_MODEL: '语音模型', VOICE_API_KEY: ' API Key' }[this.config.voice && this.config.voice.gap] || '';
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
      return { writing: '正在生成音色描述…', preview: '正在生成音色…', saving: '正在保存音色…' }[this.voiceDesign && this.voiceDesign.stage] || '';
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
    // What a section says on top: only what is in the way.
    voiceStatus() {
      var voice = this.config.voice || {};
      if (voice.gap && voice.gap !== 'off') return '请填写' + this.voiceGapLabel() + '后使用语音。';
      return voice.hears ? '' : '无法识别语音消息：Worker 未绑定 AI。';
    },
    sectionNeeds(id) {
      if (id === 'aelios') return !this.aelios || this.model.memoryOff;
      if (id === 'letter') return Boolean(this.letterError || (this.letter.write && this.letter.write.state === 'failed') || this.letterCanRetry());
      var voice = this.config.voice || {};
      if (id === 'im') return this.doorNeeds('telegram') || this.doorNeeds('wecom');
      if (id === 'mcp') return this.playground.packages.some(function (pkg) { return pkg.enabled && pkg.state !== 'ready'; });
      if (id === 'boxes') return Boolean(this.quotaSummary) && Boolean(this.quotaSummary().level);
      if (id === 'threads') return this.workingTasks() > 0 || Boolean(this.cloud.on && this.cloud.github.problem);
      return id === 'voice' && Boolean(voice.gap) && voice.gap !== 'off';
    },
    // The few words on the right of a row: what is in the way, or the one thing worth a glance.
    rowText(id) {
      var needs = this.sectionNeeds(id);
      switch (id) {
        case 'threads': return this.workingTasks() ? this.workingTasks() + ' 个进行中' : needs ? '需要处理' : '';
        case 'persona': return this.personaLoaded && !this.persona.text ? '未设置' : '';
        case 'aelios': return !this.aelios ? '未连接' : needs ? '当前模型不可用' : '';
        case 'letter': return needs ? '需要处理' : '';
        case 'voice': {
          var gap = this.config.voice && this.config.voice.gap;
          return needs ? '未完成' : gap === null ? this.choiceLabel(this.metaOf('VOICE_PROVIDER'), this.inEffect(this.metaOf('VOICE_PROVIDER'))) : '';
        }
        case 'mcp': return needs ? '连接失败' : '';
        case 'im': return needs ? '未完成' : ['telegram', 'wecom'].filter((door) => this.doorPill(door).cls === 'ok').map(function (door) { return door === 'telegram' ? 'Telegram' : '企业微信'; }).join(' · ');
        case 'push': return this.push.on ? '已开启' : '';
        case 'boxes': return needs ? this.quotaSummary().text : '';
        case 'usage': return this.usage.totals && this.usage.totals.today ? '今天 ' + this.totalCost(this.usage.totals.today) : '';
        default: return '';
      }
    },
    fillDrafts() {
      var drafts = {};
      this.config.fields.forEach(function (f) { drafts[f.key] = f.kind === 'secret' ? '' : f.value; });
      this.configDraft = drafts;
    },
    async loadConfig() {
      try {
        this.config = await this.api('/web/config');
        this.fillDrafts();
      } catch (error) {
        if (!error.moved) this.notify(error.message);
      }
    },
    // Copy settings to every other resident once: all that is set here in this section, or one site's cookie. The
    // confirmation names who will be overwritten; afterwards each resident keeps its own value.
    async applyToAll(items, label) {
      if (this.applyAllBusy || !items.length) return;
      this.applyAllBusy = true;
      try {
        var residents = {};
        for (var item of items) {
          var preview = await this.api('/web/residents/apply-all?' + (item.host ? 'host=' + encodeURIComponent(item.host) : 'key=' + encodeURIComponent(item.key)));
          (preview.residents || []).forEach(function (r) { residents[r.id] = { name: r.name, overwritten: r.overwritten || Boolean(residents[r.id] && residents[r.id].overwritten) }; });
        }
        residents = Object.values(residents);
        if (!residents.length) return this.notify('没有其他住户');
        if (!this.confirmApplyAll(label, residents)) return;
        for (var one of items) await this.api('/web/residents/apply-all', { method: 'POST', body: one });
        this.notify('已应用到其他 ' + residents.length + ' 个住户');
      } catch (error) {
        if (!error.moved) this.notify(error.message);
      } finally {
        this.applyAllBusy = false;
      }
    },
    confirmApplyAll(label, residents) {
      var overwritten = residents.filter(function (r) { return r.overwritten; }).map(function (r) { return r.name; });
      var added = residents.filter(function (r) { return !r.overwritten; }).map(function (r) { return r.name; });
      var lines = ['将「' + label + '」应用到其他住户？'];
      if (overwritten.length) lines.push('以下住户的现有设置将被覆盖：' + overwritten.join('、'));
      if (added.length) lines.push('新增到：' + added.join('、'));
      return confirm(lines.join('\n'));
    },
    // What of this section can go to the others: saved here, and of a kind that is not one resident's own.
    sharedHere() {
      var group = this.groupOf(this.configSection);
      if (this.miniApp || !group || this.residents.list.length < 2) return [];
      return group.fields.filter((meta) => this.field(meta.key) && this.field(meta.key).applyAll && this.savedHere(meta.key));
    },
    applySection() {
      if (this.config.fields.some((f) => this.configDirty(f.key))) return this.notify('请先保存更改');
      var metas = this.sharedHere();
      return this.applyToAll(metas.map(function (meta) { return { key: meta.key }; }), metas.map(function (meta) { return meta.label; }).join('、'));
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
        // These two may be filled in by the address or the key being saved.
        var found = key.indexOf('AELIOS_') === 0 ? ['AELIOS_IDENTITY', 'AELIOS_NAMESPACE'].filter((name) => name !== key && !this.configDirty(name)) : [];
        this.config = await this.api('/web/config', { method: 'POST', body: body });
        // A provider switch replaces the voice drafts. Other settings keep their unsaved edits.
        var fields = previousProvider === this.inEffect(provider) ? [key].concat(found) : [key].concat(VOICE_PROFILE_FIELDS);
        for (var name of fields) {
          var f = this.field(name);
          keep[name] = f && f.kind !== 'secret' ? f.value : '';
          this.configError[name] = '';
        }
        this.configDraft = keep;
        // A switch or a list shows by itself that it took.
        if (this.controlOf(this.metaOf(key)) === 'text') this.notify(value ? '已保存' : '已清除');
        if (/^(?:AELIOS|LETTER)_/.test(key)) await this.loadLetter();
        if (key.indexOf('AELIOS_') === 0) {
          var connected = this.aelios;
          var check = await this.api('/web/check');
          this.aelios = Boolean(check.aelios);
          if (this.aelios && !connected && !check.link) this.notify('已连接');
          this.memoryMoved(check.link);
        }
        if (key.indexOf('CLOUD_TASK') === 0) await this.loadTasks();
        // A new GitHub token: the resident sets its repository up now, so a token that cannot do it says so here.
        if (key === 'CLOUD_TASK_GITHUB_TOKEN' && value) await this.setUpGitHub();
        if (key === 'ALARMS' || key === 'TIME_ZONE') await this.loadAlarms();
        if (key === 'WEB_PUSH') await this.loadPushState();
      } catch (error) {
        this.configError[key] = error.message;
        // A list goes back to what is set.
        this.config = Object.assign({}, this.config);
      } finally {
        this.configBusy = '';
      }
    },
  };
}
