// The web door's page (Alpine.js, vendored). The conversation is drawn here from /web/messages, as plain text bound
// with x-text: nothing the model or anyone else wrote is ever put into the page as HTML.
/* eslint-disable no-var */

function base64Of(bytes) {
  var binary = '';
  for (var at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/** A picture made small enough to send: its longer side at most `edge`, JPEG (PNG for the avatar). */
async function shrinkPicture(file, edge, square) {
  var bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (error) {
    bitmap = await new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = reject;
      img.src = URL.createObjectURL(file);
    });
  }
  var w = bitmap.width;
  var h = bitmap.height;
  var sx = 0;
  var sy = 0;
  if (square) {
    var side = Math.min(w, h);
    sx = (w - side) / 2;
    sy = (h - side) / 2;
    w = side;
    h = side;
  }
  var scale = Math.min(1, edge / Math.max(w, h));
  var canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(bitmap, sx, sy, w, h, 0, 0, canvas.width, canvas.height);
  var type = square ? 'image/png' : 'image/jpeg';
  var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, type, 0.86); });
  if (square && blob.size > 480 * 1024) blob = await new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', 0.9); });
  return blob;
}

function composeResidentPage(parts) {
  var page = {};
  for (var part of parts) Object.defineProperties(page, Object.getOwnPropertyDescriptors(part));
  return page;
}

function resident() {
  var POLL_MS = 5000;
  // How often the sidebar looks whether another resident said something.
  var RESIDENTS_MS = 60 * 1000;
  // Shown first in the picker, under the ones used recently.
  var FAVORITES = ['anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.5', 'anthropic/claude-fable-5.2', 'anthropic/claude-haiku-5.5', '@cf/zai-org/glm-4.7-flash'];
  // Where the page turns into the computer layout (the same width as in app.css).
  var WIDE_SCREEN = '(min-width: 920px)';
  // The resident's page and what is opened from it, side by side: beside the sidebar, or on an open foldable without one.
  var TWO_PANES = '(min-width: 1040px), (min-width: 760px) and (max-width: 919px)';

  function readKey() { try { return localStorage.getItem('resident.key') || ''; } catch (e) { return ''; } }
  function writeKey(value) { try { value ? localStorage.setItem('resident.key', value) : localStorage.removeItem('resident.key'); } catch (e) {} }
  function remember(name, value) { try { localStorage.setItem(name, value); } catch (e) {} }
  function recall(name) { try { return localStorage.getItem(name) || ''; } catch (e) { return ''; } }
  // Fall back to memory when the browser blocks storage.
  var textDrafts = Object.create(null);
  function textDraftKey(kind, owner, id) {
    return 'resident.text-draft.' + kind + '.' + encodeURIComponent(owner) + '.' + encodeURIComponent(id);
  }
  // Which resident the page is on (src/residents.ts): ?r=<id> (a notification, another bot's Mini App), else the one
  // last opened on this device. "default" is the first one.
  var RESIDENT_ID = /^[a-z][a-z0-9-]{0,23}$/;
  function residentFromUrl() { try { var id = new URLSearchParams(location.search).get('r') || ''; return RESIDENT_ID.test(id) ? id : ''; } catch (e) { return ''; } }
  function seenOf() { try { return JSON.parse(recall('resident.seen') || '{}') || {}; } catch (e) { return {}; } }
  var telegram = null;
  var residentsTimer = 0;
  var doorEpoch = 0;
  var getEpoch = () => doorEpoch;

  return composeResidentPage([{
    key: readKey(),
    miniApp: false,
    miniToken: '',
    miniExpires: 0,
    keyInput: '',
    showKey: false,
    authed: false,
    // On the way in with the key kept on this device: nothing to type unless it is refused.
    opening: Boolean(readKey()),
    loginError: '',
    aelios: false,
    identity: { name: '住户', avatar: null },
    // the residents in the sidebar, and which one this page is on
    resident: residentFromUrl() || 'default',
    residents: { list: [], max: 8, open: false, seen: seenOf(), add: { open: false, id: '', name: '', busy: false, error: '' }, busy: false },
    // The wide screen's sidebar, folded away to give the conversation the whole width.
    railFolded: recall('resident.rail') === 'folded',
    themePref: recall('resident.theme') || 'auto',
    ground: '',
    theme: (typeof document !== 'undefined' && document.documentElement.dataset.theme) || 'dark',
    view: 'chat',
    // Wide enough for its page (or settings) and what is opened from it side by side.
    paned: false,
    // Which of them what is open was opened from ('' when it was the chat), and the row last open on each.
    homeNow: '',
    lastRow: { profile: 'persona', settings: 'search' },
    toast: '',
    toastAct: null,
    async start() {
      var self = this;
      this.applyTheme();
      this.$nextTick(function () { self.watchStream(); });
      if (this.watchGame) this.watchGame();
      this.watchKeyboard();
      try {
        matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () { if (self.themePref === 'auto') self.applyTheme(); });
      } catch (e) {}
      try {
        var wide = matchMedia(TWO_PANES);
        this.paned = wide.matches;
        wide.addEventListener('change', function () { self.paned = wide.matches; if (self.paned && self.HOME[self.view]) self.openHome(self.view); });
      } catch (e) {}
      document.addEventListener('visibilitychange', function () {
        if (document.hidden || !self.authed) return;
        self.refresh().catch(function () {});
        if (!self.miniApp) self.loadResidents().catch(function () {});
        // Back from an MCP sign-in in another tab: show how it went.
        if (self.view === 'config' && self.configSection === 'mcp') self.loadMcp().catch(function () {});
      });
      // A notification tapped while this page is open: the page goes to the resident it is from.
      if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', function (event) {
        var open = event.data && event.data.open;
        if (!open || self.miniApp) return;
        var id = '';
        try { id = new URL(open, location.origin).searchParams.get('r') || ''; } catch (e) {}
        id = RESIDENT_ID.test(id) ? id : 'default';
        // Not in yet: it opens on that resident once the key is entered.
        if (self.authed) return void self.switchResident(id);
        var again = self.opening && (id !== self.resident || self.loginError);
        self.resident = id;
        if (again) self.check(self.key);
      });
      fetch('/models.json').then(function (r) { return r.ok ? r.json() : null; }).then(function (data) {
        if (!data) return;
        self.catalog = data.models || [];
        self.catalogUpdated = data.updated || '';
      }).catch(function () {});
      var miniLaunch = /(?:^#|[&#])tgWebAppData=/.test(location.hash);
      this.miniApp = miniLaunch;
      // A Mini App is its own bot's resident; a page opened without ?r= goes back to the one last opened here.
      if (!miniLaunch && !residentFromUrl()) this.resident = RESIDENT_ID.test(recall('resident.current')) ? recall('resident.current') : 'default';
      var readyBridge = await Promise.race([window.telegramReady, new Promise(function (resolve) { setTimeout(resolve, 10000, false); })]);
      if (miniLaunch && !readyBridge) { this.loginError = 'Telegram 组件加载失败，请关闭小窗后重新打开'; return; }
      var tg = window.Telegram && window.Telegram.WebApp;
      if (miniLaunch && (!tg || !tg.initData)) { this.loginError = '未获取到 Telegram 身份信息，请关闭小窗后重新打开'; return; }
      if (tg && tg.initData) {
        this.miniApp = true;
        telegram = tg;
        this.key = '';
        tg.ready();
        tg.expand();
        var viewport = function () {
          var style = document.documentElement.style;
          if (tg.viewportHeight) style.setProperty('--app-height', tg.viewportHeight + 'px');
          style.setProperty('--tg-top', Math.max(tg.safeAreaInset && tg.safeAreaInset.top || 0, tg.contentSafeAreaInset && tg.contentSafeAreaInset.top || 0) + 'px');
          style.setProperty('--tg-bottom', Math.max(tg.safeAreaInset && tg.safeAreaInset.bottom || 0, tg.contentSafeAreaInset && tg.contentSafeAreaInset.bottom || 0) + 'px');
        };
        viewport();
        ['viewportChanged', 'safeAreaChanged', 'contentSafeAreaChanged'].forEach(function (event) { tg.onEvent(event, viewport); });
        tg.onEvent('activated', function () { if (self.authed) self.refresh().catch(function () {}); });
        this.syncTelegramTheme();
        if (tg.BackButton) tg.BackButton.onClick(function () { self.goBack(); });
        this.$watch('view', function () { self.syncTelegramBack(); });
        this.$watch('picker.open', function () { self.syncTelegramBack(); });
        await this.check('');
      } else {
        this.preparePush();
        if (this.prepareHome) this.prepareHome();
        if (this.key) await this.check(this.key);
      }
    },
    syncTelegramBack() {
      if (!telegram || !telegram.BackButton) return;
      if (this.view !== 'chat' || this.picker.open) telegram.BackButton.show(); else telegram.BackButton.hide();
    },
    syncTelegramTheme() {
      if (!telegram) return;
      var color = /^#[0-9a-f]{6}$/i.test(this.ground) ? this.ground : this.theme === 'dark' ? '#070a16' : '#F8F5EF';
      try { telegram.setHeaderColor(color); telegram.setBackgroundColor(color); if (telegram.isVersionAtLeast('7.10')) telegram.setBottomBarColor(color); } catch (error) {}
    },
    async miniSession(renew) {
      var headers = renew && this.miniToken ? { authorization: 'Bearer ' + this.miniToken } : { 'x-telegram-init-data': telegram.initData };
      var response = await fetch(this.residentPath('/web/session'), { method: 'POST', headers: headers });
      if (!response.ok) throw new Error('Telegram 身份已失效或不在允许的用户中，请关闭小窗后重新打开');
      var data = await response.json();
      this.miniToken = data.token;
      this.miniExpires = data.expiresAt;
    },
    async api(path, options) {
      var opts = options || {};
      // An answer for the resident the page was on before a switch is not shown on the new one.
      var on = this.resident;
      var epoch = doorEpoch;
      var stillHere = () => {
        if (epoch !== doorEpoch || on !== this.resident) {
          var error = new Error('网页门已切换');
          error.moved = true;
          throw error;
        }
      };
      path = this.residentPath(path);
      if (this.miniApp && (!this.miniToken || this.miniExpires - Date.now() < 3600000)) {
        try { await this.miniSession(Boolean(this.miniToken)); } catch (error) {
          try { await this.miniSession(false); } catch (failed) { this.authed = false; this.loginError = failed.message; throw failed; }
        }
      }
      var headers = this.miniApp ? { authorization: 'Bearer ' + this.miniToken } : { 'x-web-key': this.key };
      if (opts.body) headers['content-type'] = 'application/json';
      if (opts.raw) headers['content-type'] = opts.type || 'application/octet-stream';
      var payload = opts.raw || (opts.body ? JSON.stringify(opts.body) : undefined);
      var request = { method: opts.method || 'GET', headers: headers, body: payload, signal: opts.signal, keepalive: Boolean(opts.keepalive) };
      // The first two were asked for by index.html, before this script was here.
      var asked = window.asked && request.method === 'GET' && window.asked.key === this.key && window.asked[path];
      if (asked) delete window.asked[path];
      var response = (asked && await asked) || await fetch(path, request);
      stillHere();
      if (response.status === 401 && this.miniApp) {
        try {
          await this.miniSession(false);
          headers.authorization = 'Bearer ' + this.miniToken;
          response = await fetch(path, request);
        } catch (error) { this.authed = false; this.loginError = error.message; throw error; }
      }
      stillHere();
      if (response.status === 401) { this.authed = this.opening = false; this.loginError = this.miniApp ? '请关闭小窗后重新打开，或检查允许的用户' : '密钥不正确'; throw new Error(this.loginError); }
      if (!response.ok) {
        var problem = await response.json().catch(function () { return {}; });
        stillHere();
        var failed = new Error(problem.error || '请求失败（' + response.status + '）');
        failed.status = response.status;
        failed.open = problem.open;
        throw failed;
      }
      if (opts.stream) return response;
      var result = opts.blob ? await response.blob() : opts.bytes ? new Uint8Array(await response.arrayBuffer()) : await response.json();
      stillHere();
      return result;
    },
    async check(key) {
      var epoch = doorEpoch;
      var on = this.resident;
      this.key = key;
      this.opening = Boolean(key) && key === readKey();
      this.loginError = '';
      this.wearKept();
      try {
        if (this.miniApp && !this.miniToken) await this.miniSession(false);
        // Together: one after the other is twice the wait on a slow line.
        var [data, messages] = await Promise.all([this.api('/web/check'), this.api('/web/messages')]);
        if (epoch !== doorEpoch) return;
        this.aelios = Boolean(data.aelios); this.memory.link = data.link || '';
        this.identity = { name: data.name || '住户', avatar: data.avatar || null };
        this.lines = this.took(messages) || [];
        this.draft = this.loadTextDraft('chat', this.resident, '');
        this.authed = true;
        this.opening = false;
        this.loaded = true;
        this.fit();
        if (!this.miniApp) writeKey(key);
        this.loadPersona().catch(function () {});
        this.loadModel().catch(function () {});
        this.loadLook().catch(function () {});
        this.loadWallpaper().catch(function () {});
        this.loadTasks().catch(function () {});
        this.loadAlarms().catch(function () {});
        this.loadPushState().catch(function () {});
        if (!this.miniApp) { remember('resident.current', this.resident); this.loadResidents().catch(function () {}); }
        this.scrollSoon(true);
        this.poll();
      } catch (error) {
        // Nor when one the page has left since is only now given up on.
        if (error.moved || epoch !== doorEpoch || on !== this.resident) return;
        // A resident deleted since this device last opened it: back to the first one, or to the one that is first now.
        if (error.status === 404 && (error.open || this.resident !== 'default') && !this.miniApp) {
          this.resident = error.open || 'default';
          remember('resident.current', this.resident);
          history.replaceState(null, '', '/');
          return this.check(key);
        }
        this.authed = false;
        this.wearLook('');
        this.loginError = !data && error instanceof TypeError ? '网络连接失败，请重试' : error.message;
      }
    },
    login() {
      if (this.keyInput.trim()) this.check(this.keyInput.trim());
    },
    // ---- the residents (src/residents.ts): one avatar each in the sidebar ----
    loadTextDraft(kind, owner, id) {
      var key = textDraftKey(kind, owner, id);
      if (Object.prototype.hasOwnProperty.call(textDrafts, key)) return textDrafts[key];
      try { return localStorage.getItem(key) || ''; } catch (e) { return ''; }
    },
    saveTextDraft(kind, owner, id, text) {
      var key = textDraftKey(kind, owner, id);
      try {
        if (text) localStorage.setItem(key, text); else localStorage.removeItem(key);
        delete textDrafts[key];
      } catch (e) { textDrafts[key] = text; }
    },
    clearSentTextDraft(kind, owner, id, sent) {
      if (this.loadTextDraft(kind, owner, id) === sent) this.saveTextDraft(kind, owner, id, '');
    },
    residentPrefix() {
      return this.resident === 'default' ? '' : '/r/' + this.resident;
    },
    // Another resident's API is under /r/<id>; the list of residents is the same for all of them.
    residentPath(path) {
      return this.resident !== 'default' && path.indexOf('/web/') === 0 && path.indexOf('/web/residents') !== 0 ? '/r/' + this.resident + path : path;
    },
    stickerUrl(key) {
      return this.residentPrefix() + '/stickers/' + key;
    },
    initialOf(name) {
      return Array.from(String(name || '').trim())[0] || '住';
    },
    async loadResidents() {
      var self = this;
      clearTimeout(residentsTimer);
      var data = await this.api('/web/residents');
      var list = data.residents || [];
      this.residents.list = list;
      this.residents.max = data.max || 8;
      // One first seen here starts without a dot; the one on the page is seen.
      list.forEach(function (r) { if (!(r.id in self.residents.seen) || r.id === self.resident) self.residents.seen[r.id] = r.saidAt; });
      remember('resident.seen', JSON.stringify(this.residents.seen));
      if (!list.some(function (r) { return r.id === self.resident; })) return this.switchResident(this.firstResident());
      this.loadGroups().catch(function () {});
      if (list.length < 2) return;
      residentsTimer = setTimeout(function tick() {
        if (!self.authed) return;
        if (document.hidden) { residentsTimer = setTimeout(tick, RESIDENTS_MS); return; }
        self.loadResidents().catch(function () { residentsTimer = setTimeout(tick, RESIDENTS_MS); });
      }, RESIDENTS_MS);
    },
    firstResident() {
      return (this.residents.list[0] || { id: 'default' }).id;
    },
    // Another resident said something since this device last had it open.
    residentDot(r) {
      return r.id !== this.resident && r.saidAt > (this.residents.seen[r.id] || 0);
    },
    anyResidentDot() {
      var self = this;
      return this.residents.list.some(function (r) { return self.residentDot(r); });
    },
    // The line under a name in the wide screen's sidebar.
    residentSub(r) {
      if (this.residentDot(r)) return '有新消息';
      return r.saidAt ? '最近消息 ' + this.fmt(r.saidAt) : '暂无消息';
    },
    groupSub(g) {
      var n = (g.members || []).length;
      return n ? n + ' 个住户的群聊' : '群聊';
    },
    // The sidebar is beside the page from WIDE_SCREEN up (app.css); below that it is a drawer.
    wideScreen() {
      return typeof matchMedia === 'function' && matchMedia(WIDE_SCREEN).matches;
    },
    foldRail() {
      this.railFolded = true;
      remember('resident.rail', 'folded');
    },
    openRail() {
      if (!this.wideScreen()) { this.residents.open = true; return; }
      this.railFolded = false;
      remember('resident.rail', '');
    },
    // The resident's own card in the sidebar: back to its chat, or who it is when the chat is already open.
    showChat() {
      if (this.view === 'chat') return this.openProfile();
      if (this.view === 'group') return this.switchResident(this.resident);
      if (!this.leaveView()) return;
      this.view = 'chat';
      this.scrollSoon(true);
    },
    async switchResident(id) {
      this.residents.open = false;
      if (id === this.resident && this.view === 'group') { this.view = 'chat'; this.scrollSoon(true); }
      if (id === this.resident || !this.authed || !this.leaveView()) return;
      if (this.game) await this.closeGame();
      this.closePark();
      this.resetVoiceDesign();
      if (this.resetIncomingCall) this.resetIncomingCall();
      this.stopChatPolling();
      this.clearVoicePlayback();
      this.resident = id;
      remember('resident.current', id);
      try { history.replaceState(null, '', id === 'default' ? '/' : '/?r=' + id); } catch (e) {}
      var known = this.residents.list.find(function (r) { return r.id === id; });
      if (known) this.residents.seen[id] = known.saidAt;
      remember('resident.seen', JSON.stringify(this.residents.seen));
      // Everything on the page was the last resident's.
      this.toast = '';
      this.resetChatProjection();
      this.identity = known ? { name: known.name, avatar: known.avatar } : { name: '住户', avatar: null };
      this.lines = [];
      if (this.syncChatTurn) this.syncChatTurn(null);
      if (this.syncChatPermissions) this.syncChatPermissions(null);
      this.outbox = [];
      this.loaded = false;
      this.unseen = 0;
      this.view = 'chat';
      this.closeFile();
      this.draft = this.loadTextDraft('chat', id, '');
      this.fit();
      this.pics = [];
      this.quote = null;
      this.panel = '';
      this.menu.open = false;
      Object.assign(this.picker, { open: false, busy: '', error: '' });
      this.enabling = false;
      this.picUrls = {};
      this.stickerList = [];
      this.personaLoaded = false;
      this.wearLook('');
      this.hangWallpaper(null);
      this.persona = { text: '', at: null, fallback: '', versions: [] };
      this.model = { model: '', removed: '', at: null, fallback: '', recent: [], lastUsage: null, memoryOff: false, manage: false };
      this.aeliosModels = { loaded: false, items: [], curated: false, manage: false, error: '' };
      this.usage = { loaded: false, busy: false, totals: null, rows: [], more: false, keepDays: 90 };
      this.resetKeptVoices();
      this.resetCollected(); this.resetMemory();
      if (this.resetQuota) this.resetQuota();
      this.config = { fields: [], voice: { hears: null, gap: 'off', keyFrom: null }, telegram: { from: null, bot: null, here: false, error: null, lastError: null },
        wecom: { gap: 'off', allowed: [], relay: null, error: null, refused: null } };
      this.configSection = '';
      this.configDraft = {};
      this.configError = {};
      this.mcp = { servers: [] };
      this.freshDrafts();
      this.sites = [];
      this.search = freshSearch();
      this.stickers = { on: true, packs: [], left: 0 };
      this.cloud = { on: false, configured: false, mode: 'off', origin: '', github: { on: false, repo: '', url: '', problem: '', tokenPage: '' }, today: 0, limit: 10, tasks: [], roles: [] };
      this.roleEdit = null;
      this.threads = { loaded: false, on: false, threads: [] };
      this.thread = emptyThread();
      this.alarms = { on: false, limit: 10, alarms: [] };
      this.setLetter(null);
      await this.check(this.key);
    },
    openAddResident() {
      this.residents.open = false;
      this.residents.add = { open: true, id: '', name: '', busy: false, error: '' };
    },
    async addResident() {
      var add = this.residents.add;
      if (add.busy) return;
      var id = add.id.trim().toLowerCase();
      if (!RESIDENT_ID.test(id)) { add.error = '代号需以小写字母开头，仅可包含小写字母、数字和 -，最多 24 个字符'; return; }
      add.busy = true;
      add.error = '';
      try {
        var data = await this.api('/web/residents', { method: 'POST', body: { id: id, name: add.name.trim() } });
        this.residents.list = data.residents || [];
        this.residents.seen[id] = 0;
        add.open = false;
        await this.switchResident(id);
        this.loadResidents().catch(function () {});
      } catch (error) {
        add.error = error.message;
      } finally {
        add.busy = false;
      }
    },
    async removeResident() {
      var id = this.resident;
      var first = id === 'default';
      if (this.residents.busy) return;
      // The first one keeps the list, the notifications and the groups, so it only goes off the list.
      if (first && !confirm('移除「' + this.identity.name + '」？\n移除后不再显示，也不会主动联系或接收 Telegram、企业微信消息。\n聊天和设置会保留，新建住户时代号填 default 即可恢复。')) return;
      var typed = first ? id : prompt('删除「' + this.identity.name + '」？\n聊天、人设、设置、表情包和闹钟将一并删除且无法恢复，Aelios 中的记忆不受影响。\n请输入代号确认：' + id);
      if (typed === null) return;
      if (typed.trim() !== id) { this.notify('代号不匹配，未删除'); return; }
      this.residents.busy = true;
      try {
        var data = await this.api('/web/residents/remove', { method: 'POST', body: { id: id } });
        this.residents.list = data.residents || [];
        delete this.residents.seen[id];
        await this.switchResident(this.firstResident());
        this.notify(first ? '已移除' : '已删除');
      } catch (error) {
        this.notify(error.message);
        // Off the list already; what it kept is wiped a little later.
        if (error.status === 502) {
          delete this.residents.seen[id];
          await this.loadResidents().catch(function () {});
          await this.switchResident(this.firstResident());
        }
      } finally {
        this.residents.busy = false;
      }
    },
    logout() {
      if (this.game) this.closeGame();
      this.closePark();
      this.resetVoiceDesign();
      if (this.resetIncomingCall) this.resetIncomingCall();
      this.clearVoicePlayback();
      writeKey('');
      this.resetChatRevision();
      this.key = '';
      this.miniToken = '';
      this.miniExpires = 0;
      if (this.miniApp && telegram) telegram.close();
      this.keyInput = '';
      this.authed = false;
      this.loaded = false;
      this.lines = [];
      if (this.syncChatTurn) this.syncChatTurn(null);
      if (this.syncChatPermissions) this.syncChatPermissions(null);
      this.outbox = [];
      this.view = 'chat';
      this.personaLoaded = false;
      this.wearLook('');
      this.forgetLooks(); this.resetMemory();
      this.hangWallpaper(null);
      this.config = { fields: [] };
      this.configDraft = {};
      this.freshDrafts();
      this.setLetter(null);
      this.letterError = '';
      this.picker.open = false;
      this.residents.list = [];
      this.groups = [];
      this.closeFile();
      this.search = freshSearch();
      this.stopChatPolling();
      clearTimeout(residentsTimer);
    },

    // ---- moving between pages ----
    goBack() {
      if (this.picker.open) return this.closePicker();
      if (this.view === 'file' && this.fileView.item) return this.leaveView() && this.openCollection();
      if (this.view === 'memory' && this.memory.entry) return this.closeEntry();
      if (this.homeNow && this.underThreads()) return this.leaveView() && this.openThreads();
      if (this.rowOf() && !this.paned) { if (this.leaveView()) this.openHome(this.homeNow); return; }
      if (this.leaveView()) { this.view = 'chat'; this.scrollSoon(true); }
    },
    // In the chat again: what is opened next is opened from it, and goes back to it.
    atChat() { if (this.view === 'chat' || this.view === 'group') this.homeNow = ''; },
    underThreads() { return this.view === 'thread' || this.view === 'config' && this.configSection === 'tasks'; },
    // Which row what is on the screen was opened from; '' for the chat and what was opened from it.
    rowOf() {
      if (!this.homeNow) return '';
      if (this.view === 'config') return this.configSection === 'tasks' ? 'threads' : this.configSection;
      return { search: 'search', threads: 'threads', thread: 'threads', kept: 'kept', memory: 'aelios', persona: 'persona', usage: 'usage', file: this.fileView.item ? 'kept' : '' }[this.view] || '';
    },
    onHome(home) { return this.view === home || this.paned && this.homeNow === home && Boolean(this.rowOf()); },
    // Whether a page shows its own way back: beside its page or settings only one opened from another does.
    backHere() { return !this.paned || !this.rowOf() || this.underThreads(); },
    // Leaving a page: what was typed and not saved is asked about once.
    leaveView() {
      if (this.view === 'persona' && this.personaDirty) {
        if (!confirm('内容未保存，是否放弃更改？')) return false;
        this.personaDraft = this.persona.text;
      }
      if (!this.leaveSection()) return false;
      if (this.view === 'file' || this.view === 'thread') this.closeFile();
      return true;
    },
    // Inside Telegram a sign-in opens in the browser, which can come back here.
    openAuth(url, event) {
      if (!url) return;
      if (telegram) {
        try {
          telegram.openLink(url);
          if (event) event.preventDefault();
          return;
        } catch (error) {}
      }
      if (!event) window.location.assign(url);
    },
    // ---- small things ----
    viaLabel(via) {
      return { telegram: 'Telegram', wecom: '企业微信', web: '网页', checkin: '主动联系', task: '线程结果' }[via] || '';
    },
    fmt(at) {
      var date = new Date(at);
      var now = new Date();
      var time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
      if (date.toDateString() === now.toDateString()) return time;
      return (date.getMonth() + 1) + '-' + date.getDate() + ' ' + time;
    },
    // Night, day, or as the system says.
    setTheme(pref) {
      this.themePref = pref;
      remember('resident.theme', pref);
      this.applyTheme();
    },
    applyTheme() {
      var dark = this.themePref === 'dark' || (this.themePref !== 'light' && (typeof matchMedia === 'undefined' || matchMedia('(prefers-color-scheme: dark)').matches));
      this.theme = dark ? 'dark' : 'light';
      document.documentElement.dataset.theme = this.theme;
      var meta = document.querySelector && document.querySelector('meta[name="theme-color"]');
      this.ground = (typeof getComputedStyle === 'undefined' ? '' : getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()) || (dark ? '#070a16' : '#F8F5EF');
      if (meta) meta.setAttribute('content', this.ground);
      this.syncTelegramTheme();
    },
    // `act`: the one thing to do about it, { label, run }, for as long as it is shown.
    notify(message, act) {
      this.toast = message;
      this.toastAct = act || null;
      clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => { this.toast = ''; }, act ? 6000 : 2400);
    }
  },
    residentChatPage(getEpoch, POLL_MS),
    residentParkPage(),
    residentThemePage(),
    residentVoicePage(),
    residentCallPage(getEpoch),
    residentModelsPage(FAVORITES),
    residentThreadsPage(FAVORITES, POLL_MS),
    residentUsagePage(),
    residentCollectionPage(), residentMemoryPage(),
    residentSettingsPage(getEpoch, () => { doorEpoch += 1; }),
    residentPushPage(recall, remember),
    residentMaintenancePage(),
    residentIntegrationsPage(getEpoch),
    typeof groupPage === 'function' ? groupPage() : {},
    typeof machinePage === 'function' ? machinePage() : {},
    typeof boxesPage === 'function' ? boxesPage() : {},
    typeof quotaPage === 'function' ? quotaPage() : {},
    typeof attachPage === 'function' ? attachPage() : {},
    typeof waitingPage === 'function' ? waitingPage() : {},
    typeof chatPermissionsPage === 'function' ? chatPermissionsPage() : {},
    typeof progressPage === 'function' ? progressPage() : {},
    typeof recommendedRolesPage === 'function' ? recommendedRolesPage() : {},
    typeof chatStopPage === 'function' ? chatStopPage() : {},
    typeof homeScreenPage === 'function' ? homeScreenPage() : {},
    typeof readingNotesPage === 'function' ? readingNotesPage() : {},
    typeof proactiveCallPage === 'function' ? proactiveCallPage() : {},
    typeof playgroundPage === 'function' ? playgroundPage(getEpoch) : {},
  ]);
}
