function residentChatPage(getEpoch, pollMs) {
  var FAST_MS = 900;
  var CALL_FAST_MS = 250;
  // A tool call in a few words (its name when it is none of these).
  var TOOL_WORDS = {
    memory_recall: '检索记忆', memory_remember: '保存记忆', memory_notebook: '查看小本本', memory_forget: '删除记忆', memory_keep_moment: '保存珍藏',
    web_search: '联网搜索', web_fetch: '读取网页', make_sticker: '绘制表情包', theme: '设计主题', send_sticker: '发送表情包', send_voice: '发送语音', cloud_task: '交给线程',
    call_web: '发起来电', playground: '使用游乐园', set_alarm: '设置闹钟', list_alarms: '查看闹钟', cancel_alarm: '取消闹钟', mcp_connect: '连接工具', edit_persona: '修改人设', collect: '收藏'
  };
  // The same rule as Telegram: a blank line starts a new bubble, except inside a fenced code block.
  function bubbleTexts(text) {
    var parts = [];
    var now = [];
    var fence = null;
    String(text || '').split('\n').forEach(function (line) {
      var mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (mark && (!fence || mark[1].charAt(0) === fence.charAt(0) && mark[1].length >= fence.length)) fence = fence ? null : mark[1];
      if (!fence && !line.trim()) {
        if (now.join('').trim()) parts.push(now.join('\n').trim());
        now = [];
      } else now.push(line);
    });
    if (now.join('').trim()) parts.push(now.join('\n').trim());
    return parts;
  }
  function parsed(text) { try { return JSON.parse(text); } catch (e) { return null; } }
  function dayKey(at) { var d = new Date(at); return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); }
  var pollTimer = 0;
  var holdTimer = 0;
  // The version of the conversation the page has (GET /web/messages?since=).
  var seenRev = '';
  var refreshSequence = 0;
  var lastCallPoll = 0;
  var picLoading = {};
  // Files a reply handed over that the page shows as pictures, by extension. An SVG only ever goes into an <img>, where
  // its scripts never run: never put one inline in the page or open its blob in a tab of its own.
  var PICTURE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
  function pictureTypeOf(name) { var ext = /\.([A-Za-z0-9]+)$/.exec(name || ''); return ext ? PICTURE_TYPES[ext[1].toLowerCase()] || '' : ''; }
  // Her lines from the server that already took the place of one sent from here.
  var settled = {};
  var seq = 0;

  return {
    stopChatPolling() { clearTimeout(pollTimer); },
    resetChatRevision() { seenRev = ''; },
    resetChatProjection() {
      this.resetChatRevision();
      settled = {};
      picLoading = {};
      // The pictures replies handed over are let go of with the conversation they belong to (another resident's).
      var kept = {};
      Object.keys(this.picUrls).forEach(function (key) {
        if (key.indexOf('file:') === 0) { if (this.picUrls[key]) URL.revokeObjectURL(this.picUrls[key]); } else kept[key] = this.picUrls[key];
      }, this);
      this.picUrls = kept;
    },
    // the conversation
    lines: [],
    outbox: [],
    loaded: false,
    sending: 0,
    takingBack: false,
    pinned: {},
    openBusy: {},
    openTool: {},
    openLetter: {},
    picUrls: {},
    nearBottom: true,
    unseen: 0,
    // the composer
    draft: '',
    pics: [],
    quote: null,
    panel: '',
    panelTab: 'tools',
    stickerList: [],
    // sheets and menus
    menu: { open: false, id: '', role: '', text: '', x: 0, y: 0, voice: false, local: '', backdropPressed: false },
    lightbox: '',
    // ---- the conversation, as rows ----
    rows() {
      var self = this;
      var out = [];
      var lastDay = '';
      var lastVia = null;
      // A thread's card shows once, under the newest line about it: sent under one reply, reported under a later one.
      var newest = {};
      this.lines.forEach(function (line) { (line.tasks || []).forEach(function (task) { newest[task.id] = line.id; }); });
      this.lines.forEach(function (line) {
        if (line.at) {
          var day = dayKey(line.at);
          if (day !== lastDay) {
            out.push({ key: 'day_' + line.id, type: 'day', text: self.dayText(line.at) });
            lastDay = day;
          }
        }
        if (line.kind === 'notice') { out.push({ key: line.id, type: 'notice', text: line.text }); return; }
        if (line.kind === 'window') { out.push({ key: line.id, type: 'window', text: line.text }); lastVia = null; return; }
        if (line.kind === 'played') { out.push({ key: line.id, type: 'played', line: line }); lastVia = null; return; }
        if (line.kind === 'letter') { out.push({ key: line.id, type: 'letter', line: line }); lastVia = null; return; }
        // A message it wrote without being asked says so once, above it.
        if (line.role === 'assistant' && (line.via === 'checkin' || line.via === 'task') && lastVia !== line.via) {
          out.push({ key: 'why_' + line.id, type: 'why', text: (line.via === 'task' ? '线程结果' : '主动联系') + (line.at ? ' · ' + self.clock(line.at) : '') });
        }
        lastVia = line.role === 'user' ? null : line.via;
        var cards = (line.tasks || []).filter(function (task) { return newest[task.id] === line.id; });
        out.push({ key: line.id, type: 'line', line: line, cards: cards });
      });
      this.outbox.forEach(function (item) { out.push({ key: item.tid, type: 'local', item: item }); });
      if (this.chatPermissionRows) out = out.concat(this.chatPermissionRows());
      if (this.waiting()) out.push({ key: 'typing', type: 'typing' });
      return out;
    },
    // Waiting for a reply that has not started to show.
    waiting() {
      if (!this.sending && !this.chatTurn) return false;
      if (this.outbox.some(function (item) { return item.state === 'sending'; })) return true;
      var lastUser = -1;
      for (var i = this.lines.length - 1; i >= 0; i--) if (this.lines[i].role === 'user') { lastUser = i; break; }
      return !this.lines.slice(lastUser + 1).some(function (line) { return line.role === 'assistant' && line.kind === 'chat'; });
    },
    replying() {
      return Boolean(this.chatTurn) || this.sending > 0 || this.lines.some(function (line) { return line.pending; });
    },
    // Its latest reply, once it is done, can be taken back from its menu: deleted, or answered again.
    takeBackable(line) {
      if (line.role !== 'assistant' || line.kind !== 'chat' && line.kind !== 'played' || line.pending || this.takingBack || this.replying()) return false;
      var last = this.lines.filter(function (l) { return l.kind !== 'notice'; }).pop();
      return Boolean(last && last.id === line.id);
    },
    // A check-in or a thread's report answers no message of hers, so it can only be deleted.
    answersHer(line) {
      return line.via !== 'checkin' && line.via !== 'task';
    },
    async takeBack(line, again) {
      if (!again && !confirm('删除此消息？')) return;
      this.takingBack = true;
      if (again) {
        // The reply goes at once, and the dots show until the new one starts.
        var lastUser = this.lines.map(function (l) { return l.role; }).lastIndexOf('user');
        this.lines = this.lines.filter(function (l, i) { return i <= lastUser || l.kind !== 'chat'; });
        this.sending += 1;
        this.poll(true);
      }
      try {
        var result = await this.api('/web/take-back', { method: 'POST', body: { id: line.id, again: again } });
        if (again && result.status !== 'completed' && result.status !== 'aborted') throw new Error('生成失败（' + result.status + '），请重试');
      } catch (error) {
        this.notify(error.message);
      } finally {
        if (again) this.sending -= 1;
        this.takingBack = false;
        await this.refresh(true).catch(function () {});
        this.poll(this.replying());
      }
    },
    bubblesOf(line) {
      var texts = line.role === 'assistant' ? bubbleTexts(this.wordsOf ? this.wordsOf(line) : line.text) : (String(line.text || '').trim() ? [line.text] : []);
      return texts.map(function (text, index) { return { text: text, first: index === 0, last: index === texts.length - 1 }; });
    },
    // What it was busy with in a reply: one dashed line, and what is behind it.
    busyOf(line) {
      var activity = line.activity || [];
      var thoughts = activity.filter(function (item) { return (item.type === 'reasoning' || item.type === 'aside') && item.text && item.text.trim(); });
      var tools = activity.filter(function (item) { return item.type === 'tool'; });
      if (!thoughts.length && !tools.length) return null;
      // The line in words, a kind each: the stylesheet writes them, so a theme can say them its own way (--word-…).
      var words = [];
      if (thoughts.length) words.push(thoughts[0].type === 'aside' ? { kind: 'aside', say: '心声' } : line.pending && !tools.length ? { kind: 'thinking', say: '正在思考…' } : { kind: 'thought', say: '思考过程' });
      if (tools.length) words.push({ kind: 'tools', say: '使用工具 ' + tools.length + ' 次', n: tools.length });
      if (tools.length && line.pending) words.push({ kind: 'live', say: '进行中' });
      // In the order it went. What it thought is there in full as soon as the line is opened; what a tool was given and
      // gave back is one more tap away.
      var items = activity.filter(function (item) { return thoughts.indexOf(item) >= 0 || tools.indexOf(item) >= 0; }).map(function (item, index) {
        if (item.type !== 'tool') return { key: 'r' + index, kind: item.type === 'aside' ? 'aside' : 'thought', text: item.text.trim(), body: [] };
        var input = parsed(item.input);
        var detail = input && typeof input === 'object' ? String(input.query || input.url || input.note || input.title || (item.name === 'playground' && input.action) || input.sticker || input.name || input.text || '') : String(item.input || '');
        var state = { 'output-available': '', 'output-error': '失败', 'output-denied': '未执行', 'input-streaming': '准备中' }[item.state];
        var what = TOOL_WORDS[item.name] || (item.name.indexOf('mcp_') === 0 ? '使用工具 ' + item.name.slice(4) : item.name);
        return { key: 't' + item.id, kind: 'tool', what: what, detail: detail.replace(/\s+/g, ' ').slice(0, 80), state: state === undefined ? '进行中' : state,
          body: [{ label: '参数', text: item.input || '（无）' }].concat(item.output !== undefined ? [{ label: '结果', text: item.output }] : []) };
      });
      return { words: words, live: Boolean(line.pending), items: items };
    },
    // Pages it read in a reply, as cards to open.
    pagesOf(line) {
      var seen = {};
      return (line.activity || []).filter(function (item) { return item.type === 'tool' && item.name === 'web_fetch' && item.state === 'output-available'; }).map(function (item) {
        var input = parsed(item.input);
        var url = input && typeof input.url === 'string' ? input.url : '';
        var host = '';
        try { var parsedUrl = new URL(url); if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') return null; host = parsedUrl.host; } catch (e) { return null; }
        if (seen[url]) return null;
        seen[url] = true;
        var heading = String(item.output || '').split('\n').map(function (s) { return s.replace(/^#+\s*/, '').trim(); }).find(function (s) { return s && s.length < 120 && s.charAt(0) !== '{'; });
        return { url: url, host: host, title: heading || host };
      }).filter(Boolean).slice(0, 3);
    },
    // Alarms it set in a reply, as cards: still there, moved, or gone.
    alarmCardsOf(line) {
      var self = this;
      return (line.activity || []).filter(function (item) { return item.type === 'tool' && item.name === 'set_alarm' && item.state === 'output-available'; }).map(function (item) {
        var out = parsed(item.output);
        if (!out || !out.id) return null;
        var now = self.alarms.alarms.find(function (alarm) { return alarm.id === out.id; });
        return { id: out.id, note: out.note || '', rings: now ? now.next : out.rings, when: now ? now.when : (out.repeat ? '重复' : '一次'), alive: Boolean(now), alarm: now || null };
      }).filter(Boolean);
    },
    toggleBusy(id) {
      var next = Object.assign({}, this.openBusy);
      next[id] = !next[id];
      this.openBusy = next;
      this.resettle();
    },
    toggleTool(key) {
      var next = Object.assign({}, this.openTool);
      next[key] = !next[key];
      this.openTool = next;
      this.resettle();
    },
    toggleLetter(id) {
      var next = Object.assign({}, this.openLetter);
      next[id] = !next[id];
      this.openLetter = next;
      this.resettle();
    },
    // Only this resident's own sticker addresses (another resident's start with /r/<id>).
    stickersOf(line) {
      var prefix = this.residentPrefix();
      return (line.stickers || []).filter(function (sticker) {
        var url = String(sticker.url || '');
        return url.slice(0, prefix.length) === prefix && /^\/stickers\/[0-9a-f]{24}$/.test(url.slice(prefix.length));
      });
    },
    picsOf(line) {
      var list = [];
      for (var n = 0; n < Math.min(line.pictures || 0, 8); n++) list.push(n);
      return list;
    },
    // A picture of hers, read with the web key and shown from memory.
    picUrl(id, n) {
      var key = id + ':' + n;
      var url = this.picUrls[key];
      if (url !== undefined || picLoading[key]) return url || '';
      picLoading[key] = true;
      var self = this;
      this.api('/web/picture?id=' + encodeURIComponent(id) + '&n=' + n, { blob: true }).then(function (blob) {
        var next = Object.assign({}, self.picUrls);
        next[key] = URL.createObjectURL(blob);
        self.picUrls = next;
      }).catch(function () {
        var next = Object.assign({}, self.picUrls);
        next[key] = '';
        self.picUrls = next;
      });
      return '';
    },
    // The files a reply handed over: pictures show as pictures, the rest as cards.
    madePicsOf(line) { return (line.files || []).filter(function (file) { return pictureTypeOf(file.name); }); },
    madeDocsOf(line) { return (line.files || []).filter(function (file) { return !pictureTypeOf(file.name); }); },
    // Read once, when the reply first shows, like her pictures (picUrl); kept until the conversation is let go of.
    madePicUrl(file) {
      var key = 'file:' + file.key;
      var url = this.picUrls[key];
      if (url !== undefined || picLoading[key]) return url || '';
      picLoading[key] = true;
      var self = this;
      this.api('/web/file?key=' + encodeURIComponent(file.key), { bytes: true }).then(function (bytes) {
        var next = Object.assign({}, self.picUrls);
        next[key] = URL.createObjectURL(new Blob([bytes], { type: pictureTypeOf(file.name) }));
        self.picUrls = next;
      }).catch(function () {
        var next = Object.assign({}, self.picUrls);
        next[key] = '';
        self.picUrls = next;
      });
      return '';
    },
    viaBadge(line) {
      return line.via === 'telegram' || line.via === 'wecom' ? this.viaLabel(line.via) : '';
    },
    voiceLen(voice) {
      if (!voice || !voice.seconds) return '';
      var s = Math.max(1, Math.round(voice.seconds));
      return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    },
    // A reply can carry several independent voice messages; `voice` is the first one for older pages.
    voicesOf(line) {
      if (line && Array.isArray(line.voices) && line.voices.length) return line.voices;
      return line && line.voice ? [line.voice] : [];
    },
    waveOf(voice) {
      var count = Math.max(10, Math.min(26, Math.round(((voice && voice.seconds) || 6) * 1.6)));
      var bars = [];
      for (var i = 0; i < count; i++) bars.push(6 + Math.round(16 * Math.abs(Math.sin(i * 1.7 + count))));
      return bars;
    },
    letterExcerpt(line) {
      return String(line.text || '').replace(/\s+/g, ' ').slice(0, 120);
    },
    dayText(at) {
      var date = new Date(at);
      var now = new Date();
      var yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      if (date.toDateString() === now.toDateString()) return '今天';
      if (date.toDateString() === yesterday.toDateString()) return '昨天';
      return (date.getFullYear() === now.getFullYear() ? '' : date.getFullYear() + '年') + (date.getMonth() + 1) + '月' + date.getDate() + '日';
    },
    clock(at) {
      return new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
    },

    // ---- keeping up with the server ----
    poll(fast) {
      var self = this;
      clearTimeout(pollTimer);
      pollTimer = setTimeout(async function () {
        if (self.authed && (!document.hidden || self.hasLiveVoice())) await self.refresh().catch(function () {});
        if (self.authed) self.poll(self.replying());
      }, self.calling ? (self.callSseConnected?.() ? 2000 : CALL_FAST_MS) : fast || self.hasLiveVoice() || self.voiceDesignActive() || self.incomingCall ? FAST_MS : pollMs);
    },
    // What /web/messages gave: the lines, or null when nothing has changed since the version the page has.
    took(data, sequence) {
      this.syncVoiceDesign(data);
      if (this.syncChatPermissions) this.syncChatPermissions(data);
      if (data && this.syncIncomingCall && Object.prototype.hasOwnProperty.call(data, 'incomingCall') && (sequence === undefined || sequence > lastCallPoll)) {
        if (sequence !== undefined) lastCallPoll = sequence;
        this.syncIncomingCall(data);
      }
      if (data && data.rev) seenRev = data.rev;
      if (data && this.syncChatTurn && Object.prototype.hasOwnProperty.call(data, 'turn')) this.syncChatTurn(data.turn);
      if (data && data.same) return null;
      var lines = (data && data.data) || [];
      for (var line of lines) if (line.liveVoice) { line.voice = line.liveVoice; line.voices = [line.liveVoice]; }
      return lines;
    },
    async refresh(full) {
      if (!this.authed) return;
      var epoch = getEpoch();
      var sequence = ++refreshSequence;
      var since = full ? '' : seenRev;
      var data = await this.api('/web/messages' + (since ? '?since=' + encodeURIComponent(since) : ''));
      if (!this.authed || epoch !== getEpoch()) return;
      var lines = this.took(data, sequence);
      if (!lines) return;
      var before = this.lines.length;
      var stick = this.isNearBottom();
      this.lines = lines;
      this.syncVoicePlayback();
      this.settleOutbox();
      if (lines.length > before && !stick) this.unseen += lines.length - before;
      // Something new was said, as when it comes back with what a thread did: the threads' count follows.
      if (lines.length !== before && this.cloud.on) this.loadTasks().catch(function () {});
      // At the bottom before the new lines came: follow them, however tall they are.
      if (stick) this.scrollSoon(true);
    },
    // A line typed here leaves the outbox once the server has its copy.
    // Each line of hers settles one item, oldest first, so two sent together do not both go with the first.
    settleOutbox() {
      var self = this;
      this.outbox = this.outbox.filter(function (item) {
        if (item.state !== 'sending') return true;
        var match = self.lines.find(function (line) {
          var turnId = item.payload?.callTiming?.turnId;
          return line.role === 'user' && line.via === 'web' && item.known.indexOf(line.id) < 0 && !settled[line.id] && (!turnId || line.callTurnId === turnId);
        });
        if (!match) return true;
        settled[match.id] = true;
        return false;
      });
    },
    isNearBottom() {
      var el = this.$refs && this.$refs.stream;
      return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    },
    onScroll() {
      this.nearBottom = this.isNearBottom();
      if (this.nearBottom) this.unseen = 0;
    },
    scrollSoon(force) {
      var self = this;
      if (force) this.nearBottom = true;
      this.$nextTick(function () {
        var el = self.$refs && self.$refs.stream;
        if (!el || !(force || self.isNearBottom())) return;
        el.scrollTop = el.scrollHeight;
        self.unseen = 0;
      });
    },
    // The conversation keeps to its bottom while she is there: when the keyboard, the + panel or a quote makes it
    // shorter, when it comes into view (Alpine shows it a frame later), and when a picture or sticker in it loads.
    watchStream() {
      var self = this;
      var el = this.$refs && this.$refs.stream;
      if (!el) return;
      var pin = function () { if (self.nearBottom && el.clientHeight) el.scrollTop = el.scrollHeight; };
      if (typeof ResizeObserver !== 'undefined') new ResizeObserver(pin).observe(el);
      el.addEventListener('load', pin, true);
      el.addEventListener('loadeddata', pin, true);
    },
    /**
     * A phone's keyboard. Most browsers make the page shorter for it (interactive-widget, in index.html). Safari, and a
     * page shown inside another app, lay it over the page: only what is left to see gets smaller, and the box typed in
     * can be under the keyboard. Then the page is kept to what is left to see, until the keyboard is gone.
     */
    watchKeyboard() {
      var view = window.visualViewport;
      if (view) view.addEventListener('resize', () => {
        if (this.miniApp) return;
        // Zoomed in, less of the page is seen for that alone; the browser follows the field there, so nothing starts then.
        var zoomed = view.scale > 1.05;
        var seen = Math.round(view.height * view.scale);
        var root = document.documentElement;
        var hidden = root.clientHeight - seen;
        var field = document.activeElement;
        if (!field || !/^(TEXTAREA|INPUT)$/.test(field.tagName)) field = null;
        var covered = Boolean(field) && hidden > 40 && (this.keyboardOver > 0 || !zoomed && field.getBoundingClientRect().bottom > view.offsetTop + view.height);
        // A game keeps to it whatever is typed in: its fields are in a frame of its own.
        var over = covered || this.gameShown() && hidden > 120 && (this.keyboardOver > 0 || !zoomed) ? hidden : 0;
        if (!over && !this.keyboardOver) return;
        this.keyboardOver = over;
        if (over) {
          // Before a scroll still on its way finds the page shorter, and takes her for someone reading further up.
          if (this.nearBottom) this.scrollSoon(true);
          root.style.setProperty('--app-height', seen + 'px');
          root.style.setProperty('--keyboard', over + 'px');
          if (!zoomed) window.scrollTo(0, 0);
        } else ['--app-height', '--keyboard'].forEach(function (name) { root.style.removeProperty(name); });
        this.$nextTick(() => {
          if (this.game) this.sizeGame();
          // One taller than what is left would only jump to an end of it.
          if (covered && !zoomed && field.offsetHeight < seen) field.scrollIntoView({ block: 'nearest' });
        });
      });
    },
    // How much of the page is kept clear for it, in px.
    keyboardOver: 0,
    // Opening or closing something in the conversation moves its bottom without a scroll: say where she is now.
    resettle() {
      var self = this;
      this.$nextTick(function () { self.nearBottom = self.isNearBottom(); });
    },

    // ---- saying something ----
    canSend() {
      return Boolean(this.draft.trim() || this.pics.length || this.docs.length);
    },
    sendDraft() {
      if (!this.canSend()) return;
      var payload = { text: this.draft.trim() };
      if (this.pics.length) payload.pictures = this.pics.map(function (pic) { return { data: pic.data }; });
      if (this.docs.length) payload.files = this.docs.map(function (doc) { return { name: doc.name, data: doc.data }; });
      if (this.quote) payload.quote = this.quote.id;
      var shown = { text: this.draft.trim(), pics: this.pics.map(function (pic) { return pic.url; }), files: this.docs.map(function (doc) { return { name: doc.name, size: doc.size }; }), quote: this.quote };
      this.draft = '';
      this.saveTextDraft('chat', this.resident, '', '');
      this.pics = [];
      this.docs = [];
      this.quote = null;
      this.panel = '';
      this.fit();
      return this.send(payload, shown);
    },
    async send(payload, shown) {
      // A game is open beside the chat: what went on in it goes along (works.ts).
      if (this.game && this.gameShown()) payload.game = this.game.id;
      var item = Object.assign({ tid: 'local_' + (++seq), at: Date.now(), state: 'sending', error: '', text: '', pics: [], files: [], quote: null, voice: null, sticker: null }, shown,
        { payload: payload, known: this.lines.map(function (line) { return line.id; }) });
      this.outbox.push(item);
      this.sending += 1;
      this.scrollSoon(true);
      this.poll(true);
      try {
        var result = await this.api('/web/say', { method: 'POST', body: payload });
        if (result.status === 'empty' || result.status === 'aborted' || result.status === 'echo_dropped') this.dropLocal(item.tid);
        else if (result.status !== 'completed') throw new Error('回复失败（' + result.status + '），请重新发送');
        if (result.status === 'echo_dropped' && item.voice?.url) URL.revokeObjectURL(item.voice.url);
        return result;
      } catch (error) {
        var still = this.outbox.find(function (o) { return o.tid === item.tid; });
        if (still) { still.state = 'failed'; still.error = error.message; }
        else this.notify(error.message);
      } finally {
        this.sending -= 1;
        await this.refresh().catch(function () {});
        this.loadModel().catch(function () {});
        if (payload.voice || this.alarms.on) this.loadAlarms().catch(function () {});
        this.loadTasks().catch(function () {});
        this.poll(this.replying());
      }
    },
    dropLocal(tid) {
      this.outbox = this.outbox.filter(function (item) { return item.tid !== tid; });
    },
    retry(item) {
      this.dropLocal(item.tid);
      var shown = { text: item.text, pics: item.pics, files: item.files, quote: item.quote, voice: item.voice, sticker: item.sticker };
      return this.send(item.payload, shown);
    },
    keydown(event) {
      // Enter sends with a keyboard; on a phone it starts a new line and the button sends.
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
      if (!matchMedia('(pointer: fine)').matches) return;
      event.preventDefault();
      this.sendDraft();
    },
    fit() {
      var el = this.$refs && this.$refs.input;
      if (!el) return;
      this.$nextTick(function () {
        el.style.height = 'auto';
        // Not on screen yet: it has no height to fit.
        if (el.scrollHeight) el.style.height = Math.min(el.scrollHeight, window.innerHeight * 0.38) + 'px';
      });
    },
    // + opens what it can do, the smiley the stickers; the same button again closes it.
    togglePanel(tab) {
      tab = tab || 'tools';
      if (this.panel && this.panelTab === tab) { this.panel = ''; return; }
      this.panel = 'open';
      this.panelTab = tab || 'tools';
      if (this.panelTab === 'stickers') this.loadStickerList();
    },
    async loadStickerList() {
      try {
        var data = await this.api('/web/stickers');
        this.stickers = data;
        var list = [];
        (data.packs || []).forEach(function (pack) {
          if (!pack.enabled) return;
          pack.stickers.forEach(function (sticker) { list.push({ key: sticker.key, emoji: sticker.emoji, when: sticker.when, video: sticker.video }); });
        });
        this.stickerList = list;
      } catch (error) {
        this.notify(error.message);
      }
    },
    sendSticker(sticker) {
      this.panel = '';
      var payload = { sticker: sticker.key };
      if (this.quote) payload.quote = this.quote.id;
      var shown = { sticker: { url: this.stickerUrl(sticker.key), video: sticker.video }, quote: this.quote };
      this.quote = null;
      return this.send(payload, shown);
    },
    async addPhotos(event) {
      var files = Array.prototype.slice.call(event.target.files || []);
      event.target.value = '';
      this.panel = '';
      for (var i = 0; i < files.length && this.pics.length < 4; i++) {
        try {
          var file = files[i];
          var blob = file.type === 'image/gif' && file.size < 3.5 * 1024 * 1024 ? file : await shrinkPicture(file, 1568, false);
          var bytes = new Uint8Array(await blob.arrayBuffer());
          this.pics.push({ url: URL.createObjectURL(blob), data: base64Of(bytes) });
        } catch (error) {
          this.notify('无法读取此图片');
        }
      }
      if (files.length > 4) this.notify('一次最多发送 4 张图片');
    },
    removePic(index) {
      this.pics.splice(index, 1);
    },
    // Words to start a message with, from the panel.
    prefill(text) {
      this.panel = '';
      this.draft = text;
      this.saveTextDraft('chat', this.resident, '', text);
      var el = this.$refs && this.$refs.input;
      this.$nextTick(function () { if (el) { el.focus(); el.setSelectionRange(text.length, text.length); } });
      this.fit();
    },

    // ---- a voice message ----
    // ---- holding a message: a small menu ----
    pressStart(event, line) {
      var self = this;
      var target = event.currentTarget;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(function () { self.openMenu({ currentTarget: target, preventDefault: function () {} }, line); }, 450);
    },
    pressEnd() {
      clearTimeout(holdTimer);
    },
    openMenu(event, line) {
      if (event.preventDefault) event.preventDefault();
      clearTimeout(holdTimer);
      var rect = event.currentTarget.getBoundingClientRect();
      var width = this.takeBackable(line) ? 340 : 280;
      var x = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      var y = rect.top - 64 < 70 ? rect.bottom + 8 : rect.top - 64;
      this.menu = { open: true, id: line.id, role: line.role, text: line.text || '', x: x, y: y, voice: Boolean(line.voice && line.voice.key), local: '', backdropPressed: false };
      try { if (navigator.vibrate) navigator.vibrate(10); } catch (e) {}
    },
    closeMenu() {
      this.menu = { open: false, id: '', role: '', text: '', x: 0, y: 0, voice: false, local: '', backdropPressed: false };
    },
    dismissMenuFromBackdrop() {
      // The opening hold can send a contextmenu or click after the backdrop has appeared.
      if (this.menu.backdropPressed) this.closeMenu();
    },
    menuLine() {
      return this.lines.find(function (l) { return l.id === this.menu.id; }, this);
    },
    // Only its latest reply's menu has 重新生成 and 删掉.
    menuTakesBack() {
      var line = this.menuLine();
      return Boolean(this.menu.open && line && this.takeBackable(line));
    },
    takeBackFromMenu(again) {
      var line = this.menuLine();
      this.closeMenu();
      if (line && this.takeBackable(line)) return this.takeBack(line, again);
    },
    quoteFromMenu() {
      var line = this.menuLine();
      if (line) this.quote = { id: line.id, who: line.role, text: String(line.text || (line.voice ? '[语音]' : line.pictures ? '[图片]' : '')).replace(/\s+/g, ' ').slice(0, 80) };
      this.closeMenu();
      var el = this.$refs && this.$refs.input;
      if (el && matchMedia('(pointer: fine)').matches) el.focus();
    },
    async copyFromMenu() {
      var text = this.menu.text;
      this.closeMenu();
      try { await navigator.clipboard.writeText(text); this.notify('已复制'); } catch (e) { this.notify('复制失败'); }
    },
    async pinFromMenu() {
      var id = this.menu.id;
      var text = this.menu.text;
      this.closeMenu();
      if (!id || this.pinned[id]) return;
      try {
        var result = await this.api('/web/pin', { method: 'POST', body: { text: text } });
        if (!result.ok) throw new Error('保存失败');
        var next = Object.assign({}, this.pinned);
        next[id] = true;
        this.pinned = next;
        this.notify('已珍藏');
      } catch (error) {
        this.notify(error.message);
      }
    },
    quoteName(who) {
      return who === 'assistant' ? this.identity.name : '你';
    },
  };
}
