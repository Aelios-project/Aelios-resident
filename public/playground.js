// The playground (游乐园) on the page: the works the resident and the user keep there (src/resident/works-service.ts),
// and the window one runs in beside the chat. The frame is made once per run and never moved in the document, which
// would load it again: split, filling the page and put away are only styles on the shell (playground.css). What a page
// asks comes through one port and is checked here; only this page holds the key and talks to /web/works.
/* eslint-disable no-var */
function playgroundPage(getEpoch) {
  var SPLIT = 'resident.game.split';
  var ACTIVITY = 'playground';
  // A page's own calls to the model without a touch from the user in between, before it has to ask to go on.
  var UNATTENDED = 3;
  var EVENTS_A_MINUTE = 30;
  var EVENTS_AN_HOUR = 300;
  // Every value saved is some rows written, and a free Cloudflare account has a day's worth of those for its residents
  // and their memory together; when they are gone nothing there starts. So a page may save this many values as it
  // likes, and gets one more every so often: a page that saves all the time saves what it has by then, a little less often.
  var SAVES = { most: 120, each: 3000 };
  // A page that keeps loading itself again is stopped instead of started once more.
  var RESTARTS = 4;
  var RESTART_MS = 15000;
  var LIMITS = { value: 256 * 1024, total: 512 * 1024, keys: 200 };
  // The running page: its frame, port and what it saved. Kept out of the page's state, nothing on screen reads it.
  var run = null;
  // The one closed last, while it still has something to save.
  var closed = null;
  var runs = 0;
  var measured = null;
  var seen = '';
  var sayTimer = 0;
  var restarts = [];
  var guide = '';

  // Not Alpine's $refs and $root: they look from the button that was clicked, which may be off the page once an answer is back.
  function onPage(name) { return document.querySelector(name); }
  function paceOf(mine) {
    var now = Date.now();
    mine.pace = { left: Math.min(SAVES.most, mine.pace.left + (now - mine.pace.at) / SAVES.each), at: now };
    return mine.pace;
  }
  var freshSheet = function () { return { open: false, busy: '', error: '', more: '', versions: [], notes: null, keep: {}, same: null, adding: false, idea: '', prompt: '', guided: Boolean(guide) }; };
  function split() { try { return JSON.parse(localStorage.getItem(SPLIT) || '{}') || {}; } catch (e) { return {}; } }
  function isPage(name) { return /\.x?html?$/i.test(name || ''); }
  // A fenced code block that holds a whole page, as a model without tools hands one over.
  var FENCE = /(^|\n)[ \t]*(`{3,}|~{3,})[ \t]*(?:html?|xhtml)?[ \t]*\n([\s\S]*?)(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/gi;
  function pagesIn(text) {
    var found = [];
    var rest = String(text || '').replace(FENCE, function (all, before, fence, code) {
      if (!/<!doctype\s+html|<html[\s>]/i.test(code.slice(0, 400))) return all;
      found.push({ source: code, whole: /<\/html>\s*$/i.test(code) || new RegExp('\\n[ \\t]*' + fence.charAt(0) + '{' + fence.length + ',}[ \\t]*$').test(all) });
      return before;
    });
    return { pages: found, rest: rest };
  }
  function titleIn(source) {
    var title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(source.slice(0, 20000));
    return title ? title[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim().slice(0, 40) : '';
  }

  // The page in what was copied from another AI: the code alone, or its whole reply. '' without one, null when its end is missing.
  function pageCopied(text) {
    var whole = pagesIn(text).pages.filter(function (page) { return /<\/html>\s*$/i.test(page.source); });
    if (whole.length) return whole[whole.length - 1].source;
    var from = text.search(/<!doctype\s+html|<html[\s>]/i);
    var to = text.toLowerCase().lastIndexOf('</html>');
    return from < 0 ? '' : to < from ? null : text.slice(from, to + 7);
  }
  // What another AI is given to write one. It knows nothing of the resident, and only the user can hand its page over.
  function outsidePrompt(idea) {
    return '请帮我写一个单文件 HTML 玩法。\n\n'
      + (idea.trim() ? '我想玩的：' + idea.trim() : '我还没说想玩什么。先问我两三句，弄清楚了再写。')
      + '\n\n跟我一起玩的是我家的住户，那是另一个 AI，不是你。轮到它、或值得它说一句的地方，照下面指南的第三节用 `resident.play` 请它来；我说了只想自己玩的除外。'
      + '\n\n写好给我完整的一份 HTML：能发文件就发一个 .html 文件，不能就整份放进一个代码块，从 `<!doctype html>` 到 `</html>`，不省略，不分段。以后我说要改，也给我改好的整份。'
      + '\n\n下面是作者指南，照它写。\n\n---\n\n' + guide;
  }

  return {
    works: [],
    worksLoaded: false,
    plays: { used: 0, limit: 0 },
    park: freshSheet(),
    game: null,

    // ---- the works ----
    async loadWorks() {
      var data = await this.api('/web/works');
      this.tookWorks(data);
    },
    tookWorks(data) {
      if (data.works) { this.works = data.works; this.worksLoaded = true; }
      if (data.plays) this.plays = data.plays;
      if (data.work) this.works = this.works.map(function (work) { return work.id === data.work.id ? data.work : work; });
      var game = this.game;
      // The list may not have been read yet: the answer about this very work counts by itself.
      var now = game && (data.work && data.work.id === game.id ? data.work : this.works.find(function (work) { return work.id === game.id; }));
      if (!game) return;
      if (!now) { if (this.worksLoaded) this.closeGame(); return; }
      game.newer = now.version !== game.version;
      Object.assign(game, { name: now.name, icon: now.icon, hosts: now.hosts, play: now.play, hears: now.hears });
    },
    // The chat's lines changed: when the resident did something in its playground, the list is read again.
    watchWorks(lines) {
      var now = '';
      var cards = false;
      for (var line of lines.slice(-30)) {
        for (var item of line.activity || []) if (item.type === 'tool' && item.name === ACTIVITY && item.state === 'output-available') now += item.id + ' ';
        if (!cards && line.role === 'assistant') cards = (line.files || []).some(function (file) { return isPage(file.name); }) || /<!doctype\s+html|<html[\s>]/i.test(line.text || '');
      }
      if (now === seen && (this.worksLoaded || !cards)) return;
      seen = now;
      if (now || cards) this.loadWorks().catch(function () {});
    },
    openPark() {
      this.panel = '';
      this.park = freshSheet();
      this.park.open = true;
      this.loadWorks().catch((error) => { this.park.error = error.message; });
    },
    workSub(work) {
      return [work.about, (work.maker === 'resident' ? this.identity.name + '做的' : '你放的') + ' · 第 ' + work.version + ' 版' + (work.saved ? ' · 有存档' : '')].filter(Boolean).join(' · ');
    },
    workIcon(work) { return work.icon || this.initialOf(work.name); },
    async parkCall(busy, call) {
      if (this.park.busy) return null;
      this.park.busy = busy;
      this.park.error = '';
      try {
        var data = await call();
        this.tookWorks(data);
        return data;
      } catch (error) {
        if (!error.moved) { this.park.error = error.message; if (!this.park.open) this.notify(error.message); }
        return null;
      } finally {
        this.park.busy = '';
      }
    },
    // Keeps a page: `send` puts it to /web/works/add with what the user decided about one of the same name.
    async keepPage(send) {
      var data = await this.parkCall('add', function () { return send({}); });
      if (!data) return;
      if (data.same) {
        this.park.same = { name: data.same.name, replace: data.same.id, send: send };
        this.park.open = true;
        return this.loadWorks().catch(function () {});
      }
      this.keptPage(data);
    },
    async keepSame(replace) {
      var same = this.park.same;
      var data = await this.parkCall('add', function () { return same.send(replace ? { replace: same.replace } : { fresh: true }); });
      if (!data) return;
      this.park.same = null;
      this.keptPage(data);
    },
    keptPage(data) {
      this.notify('放进游乐园了');
      this.park.open = false;
      // Its new version was just asked for: the open window does not ask again.
      var old = this.game && this.game.id === data.work.id && this.game.version !== data.work.version;
      this.openGame(data.work.id);
      if (old) this.runGame(data.work.id);
    },
    addPageFile(event) {
      var input = event.target;
      var file = input.files && input.files[0];
      input.value = '';
      if (!file) return;
      if (file.size > 1024 * 1024) { this.park.error = '一个玩法最多 1 MB'; return; }
      return this.keepPage((how) => this.sendPage(file, { name: file.name }, how));
    },
    // Another AI writes it: the user takes the prompt there, and brings back what it wrote.
    addToPark() {
      this.park.adding = !this.park.adding;
      this.park.error = '';
      if (!this.park.adding || guide) return;
      return this.api('/web/works/guide').then((data) => { guide = data.guide; this.park.guided = true; }).catch((error) => { this.park.error = error.message; });
    },
    async copyPrompt() {
      var prompt = outsidePrompt(this.park.idea);
      try { await navigator.clipboard.writeText(prompt); this.park.prompt = ''; this.notify('复制好了，拿去贴给外面的 AI'); } catch (e) { this.park.prompt = prompt; }
    },
    pastePage(event) {
      var text = event.target.value;
      // Too short for a page: somebody is typing.
      if (text.length < 60) return;
      event.target.value = '';
      var page = pageCopied(text);
      if (!page) { this.park.error = page === null ? '没贴全，结尾的 </html> 不见了。让它把整份再发一次。' : '这里面没看到网页代码，要从 <!doctype html> 一直复制到 </html>。'; return; }
      var raw = new Blob([page], { type: 'text/html' });
      if (raw.size > 1024 * 1024) { this.park.error = '一个玩法最多 1 MB'; return; }
      return this.keepPage((how) => this.sendPage(raw, {}, how));
    },
    sendPage(raw, about, how) {
      var query = new URLSearchParams(Object.assign({}, about, how.replace ? { replace: how.replace } : {}, how.fresh ? { fresh: '1' } : {}));
      return this.api('/web/works/add?' + query, { method: 'POST', raw: raw, type: 'text/html' });
    },
    // The file on the page (a reply's, or a thread's).
    keepFile(file) {
      var from = file.key ? { key: file.key, name: file.path } : { thread: this.thread.id, path: file.path };
      return this.keepPage((how) => this.api('/web/works/add', { method: 'POST', body: Object.assign({}, from, how) }));
    },
    keptFrom(origin) { return this.works.find(function (work) { return work.origins.indexOf(origin) >= 0; }); },

    // ---- pages in the chat ----
    /** A reply's words without the whole pages in it: those are cards. */
    wordsOf(line) { return line.role === 'assistant' && /```|~~~/.test(line.text || '') ? pagesIn(line.text).rest : line.text; },
    /** What a reply has for the playground: a work it made or changed, a page as a file, a page written into the chat. */
    playCards(line) {
      var self = this;
      if (line.role !== 'assistant') return [];
      var cards = [];
      (line.activity || []).forEach(function (item) {
        if (item.type !== 'tool' || item.name !== ACTIVITY || item.state !== 'output-available') return;
        var made = null;
        try { made = JSON.parse(item.output); } catch (e) {}
        if (!made || !made.id || !made.version || cards.some(function (card) { return card.work === made.id; })) return;
        var work = self.works.find(function (one) { return one.id === made.id; });
        if (self.worksLoaded && !work) return;
        cards.push({ key: 'w' + made.id, name: work ? work.name : made.name, icon: work ? self.workIcon(work) : '✦', sub: made.version > 1 ? '改到第 ' + made.version + ' 版了' : '新玩法', work: made.id });
      });
      (line.files || []).filter(function (file) { return isPage(file.name); }).forEach(function (file) {
        var work = self.keptFrom('file:' + file.key);
        cards.push({ key: 'f' + file.key, name: work ? work.name : file.name, icon: work ? self.workIcon(work) : '✦', sub: work ? '在游乐园里' : '可以放进游乐园', work: work && work.id, file: { key: file.key, path: file.name } });
      });
      if (/```|~~~/.test(line.text || '')) pagesIn(line.text).pages.forEach(function (page, index) {
        var origin = 'chat:' + line.id + ':' + index;
        var work = self.keptFrom(origin);
        var writing = Boolean(line.pending) && !page.whole;
        cards.push({ key: 'c' + index, name: work ? work.name : titleIn(page.source) || '一个页面', icon: work ? self.workIcon(work) : '✦', sub: writing ? '在写… ' + self.sizeText(page.source.length) : work ? '在游乐园里' : '可以放进游乐园',
          work: work && work.id, writing: writing, page: page.source, origin: origin });
      });
      return cards;
    },
    async copyPage(card) {
      try { await navigator.clipboard.writeText(card.page); this.notify('代码复制了'); } catch (e) { this.notify('没复制上'); }
    },
    hostOf(link) { try { return new URL(link).host; } catch (e) { return ''; } },
    playCard(card) {
      if (card.work) return this.openGame(card.work);
      if (card.file) return this.keepFile(card.file);
      return this.keepPage((how) => this.sendPage(new Blob([card.page], { type: 'text/html' }), { origin: card.origin }, how));
    },

    // ---- looking after them ----
    async moreOf(work) {
      if (this.park.more === work.id) { this.park.more = ''; return; }
      Object.assign(this.park, { more: work.id, versions: [], notes: null, keep: {}, error: '' });
      try {
        var data = await this.api('/web/works/versions?id=' + work.id);
        if (this.park.more === work.id) this.park.versions = data.versions;
      } catch (error) { this.park.error = error.message; }
    },
    renameWork(work, name) {
      if (!name.trim() || name.trim() === work.name) return;
      return this.parkCall('rename', () => this.api('/web/works/rename', { method: 'POST', body: { id: work.id, name: name } }));
    },
    async backTo(work, version) {
      var saves = version.saved && confirm('存档也一起回到那时候吗？\n「确定」连存档一起，「取消」只换页面，存档留着现在的。');
      var data = await this.parkCall('back', () => this.api('/web/works/restore', { method: 'POST', body: { id: work.id, version: version.n, saves: Boolean(saves) } }));
      if (!data) return;
      this.notify('回到第 ' + version.n + ' 版了');
      this.park.more = '';
      if (this.game && this.game.id === work.id) this.runGame(work.id);
    },
    allowWork(id, what) { return this.parkCall('allow', () => this.api('/web/works/allow', { method: 'POST', body: Object.assign({ id: id }, what) })); },
    async exportWork(work) {
      try {
        var bytes = await this.api('/web/works/source?id=' + work.id, { bytes: true });
        var url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
        var link = Object.assign(document.createElement('a'), { href: url, download: work.name.replace(/[\\/:*?"<>|]/g, ' ') + '.html' });
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
      } catch (error) { this.notify(error.message); }
    },
    async askRemove(work) {
      this.park.keep = {};
      try { this.park.notes = (await this.api('/web/works/notes?id=' + work.id)).notes; } catch (error) { this.park.error = error.message; }
    },
    async removeWork(work) {
      var keep = Object.keys(this.park.keep).filter((id) => this.park.keep[id]);
      var data = await this.parkCall('remove', () => this.api('/web/works/remove', { method: 'POST', body: { id: work.id, keep: keep } }));
      if (!data) return;
      this.park.more = '';
      this.park.notes = null;
      this.notify('删掉了' + (data.kept ? '，' + data.kept + ' 件事留进了长期记忆' : ''));
    },

    // ---- the window ----
    async openGame(id) {
      if (this.view === 'persona' && this.personaDirty && !confirm('改的还没保存，不要了吗？')) return;
      this.park.open = false;
      if (this.view !== 'chat') { this.closeFile(); this.view = 'chat'; }
      if (this.game && this.game.id === id) { this.gameMode(this.game.mode === 'mini' ? this.game.back : this.game.mode); return; }
      this.closeGame();
      this.game = { id: id, name: '', icon: '', version: 0, hosts: [], play: 'ask', hears: false, mode: 'split', back: 'split', chat: false, loading: true, error: '', newer: false, moved: false, blocked: [], broke: null, link: '',
        thinking: false, ask: '', bring: false, say: '', news: false, menu: false, zoom: 'auto', tell: true };
      await this.runGame(id);
    },
    /**
     * Starts the work, or starts it over: a new document in a new frame, from the saves as they are now. What the last
     * run of it could not save yet goes on into this one, and `again` (it loaded itself again) keeps its counts.
     */
    async runGame(id, again) {
      var game = this.game;
      var epoch = getEpoch();
      var before = run && run.id === id ? run : closed && closed.id === id ? closed : null;
      await this.flushSaves(false, before);
      if (this.game?.id !== id || before && run !== before && closed !== before) return;
      this.stopRun();
      // From here on what it could not save is the new run's to send.
      if (before) clearTimeout(before.timer);
      closed = null;
      var mine = run = { id: id, name: 'r' + (++runs), port: null, saves: {}, rev: 0, set: {}, drop: {}, waiting: [], timer: 0, busy: null, moved: false, plays: new Map(), last: before && before.last,
        events: again ? before.events : [], alone: again ? before.alone : 0, touched: !again, asked: new Set(), frame: null, kept: {}, since: 0, pace: before ? before.pace : { left: SAVES.most, at: Date.now() }, left: before ? this.unsaved(before) : null };
      measured = null;
      Object.assign(game, { loading: true, error: '', newer: false, moved: false, blocked: [], broke: null, link: '', thinking: false, ask: '', say: '', menu: false });
      try {
        var data = await this.api('/web/works/open?id=' + id);
        if (run !== mine || epoch !== getEpoch() || this.game?.id !== id) return;
        this.plays = data.plays;
        var fresh = !game.version;
        Object.assign(game, { name: data.work.name, icon: data.work.icon, version: data.work.version, hosts: data.work.hosts, play: data.work.play, hears: data.work.hears, window: data.work.window });
        Object.assign(mine, { saves: data.saves, kept: Object.assign({}, data.saves), rev: data.rev });
        if (mine.left && mine.left.rev !== data.rev) game.moved = mine.moved = true;
        else if (mine.left) {
          Object.assign(mine, { saves: mine.left.saves, set: mine.left.set, drop: mine.left.drop, left: null });
          mine.timer = setTimeout(() => this.flushSaves(false, mine), 1000);
        }
        if (fresh && data.work.window.open === 'fill') game.mode = 'fill';
        this.$nextTick(() => {
          if (run !== mine) return;
          this.sizeGame();
          this.startFrame(data.source);
        });
      } catch (error) {
        if (run === mine) Object.assign(game, { loading: false, error: error.message });
      }
    },
    /** What a run still has to save, with everything it goes with; null when all of it is away. */
    unsaved(one) {
      if (one.left) return one.left;
      return Object.keys(one.set).length || Object.keys(one.drop).length ? { rev: one.rev, saves: one.saves, set: one.set, drop: one.drop } : null;
    },
    startFrame(source) {
      var stage = onPage('.game-frame');
      var mine = run;
      var frame = document.createElement('iframe');
      // Scripts, and forms for their submit event (the policy sends none anywhere). Not its own origin, windows, dialogs, downloads or the top page.
      frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-pointer-lock');
      frame.setAttribute('allow', 'gamepad');
      frame.referrerPolicy = 'no-referrer';
      frame.title = this.game.name;
      frame.srcdoc = playgroundDocument(source, { run: mine.name, saves: mine.saves, theme: this.gameTheme(), limits: LIMITS }, this.game.hosts);
      mine.frame = frame;
      var loads = 0;
      frame.addEventListener('load', () => {
        if (run !== mine || !this.game) return;
        this.game.loading = false;
        this.fitGame();
        this.pauseGame();
        // Loaded again: a page that restarted itself says hello and is started over; one that went elsewhere was stopped by the browser.
        if (loads++) setTimeout(() => { if (run === mine && this.game) this.game.error = '它想跳到别的网页，拦住了'; }, 600);
      });
      stage.replaceChildren(frame);
      this.fitGame();
      mine.room = new ResizeObserver(() => this.fitGame());
      mine.room.observe(stage);
    },
    stopRun() {
      if (!run) return;
      if (run.port) run.port.close();
      // A question still open is answered for it: nobody waits on a page that is gone.
      if (run.answer) run.answer(false);
      if (run.room) run.room.disconnect();
      if (run.frame) run.frame.remove();
      if (run.plays.size) this.api('/web/works/stop', { method: 'POST', body: { id: run.id } }).catch(function () {});
      run = null;
      clearTimeout(sayTimer);
    },
    /** Resolves once its last saves are away; the window is gone at once. The resident takes a note of it into the chat. */
    closeGame() {
      var game = this.game;
      var saved = this.flushSaves();
      closed = run || closed;
      this.stopRun();
      this.game = null;
      if (!game || game.play !== 'on') return saved;
      var name = this.identity.name;
      return Promise.all([saved, this.api('/web/works/close', { method: 'POST', body: { id: game.id, tell: game.tell } }).then((data) => {
        if (data.writing) this.notify('收起来了，' + name + '在记这一局');
      }).catch(function () {})]);
    },
    /** When the two of them were at it: "20:10 – 20:33", or the minute when it was over within one. */
    playedWhen(line) {
      var from = this.clock(line.played.from);
      var to = this.clock(line.played.to);
      return '一起玩的 · ' + from + (from === to ? '' : ' – ' + to);
    },
    /** The page goes to another resident, or out: nothing of this one's playground stays. */
    closePark() {
      Object.assign(this, { works: [], worksLoaded: false, plays: { used: 0, limit: 0 }, park: freshSheet() });
      seen = '';
    },
    // The first word from a frame: its port. A second one from the same run is a page that loaded itself again
    // (location.reload()): it holds the saves it began with, so it is started over from the ones now.
    heardFrame(event) {
      var data = event.data;
      if (!run || !run.frame || event.source !== run.frame.contentWindow || event.origin !== 'null') return;
      if (!data || data.resident !== 1 || data.run !== run.name || !event.ports[0]) return;
      if (run.port) {
        var now = Date.now();
        restarts = restarts.filter(function (at) { return at > now - RESTART_MS; });
        if (restarts.push(now) <= RESTARTS) return void this.runGame(run.id, true);
        run.port.close();
        run.frame.remove();
        this.game.error = '它一直在重新打开自己，先停下了';
        return;
      }
      run.port = event.ports[0];
      var mine = run;
      run.port.onmessage = (message) => { if (run === mine && this.game) this.askedByGame(message.data || {}); };
      this.pauseGame();
    },
    async askedByGame(message) {
      var mine = run;
      var game = this.game;
      var data = message.data;
      if (message.kind === 'size') return this.measuredGame(data);
      if (message.kind === 'blocked') {
        // Each site once: one the user said no to is not asked about again.
        var host = String(data && data.host || '');
        if (mine.asked.size < 8 && /^[a-z0-9.-]{4,100}$/i.test(host) && !mine.asked.has(host)) { mine.asked.add(host); game.blocked.push(host); }
        return;
      }
      if (message.kind === 'link') { game.link = /^https:\/\/[^\s]{1,600}$/.test(String(data && data.url)) ? data.url : ''; return; }
      if (message.kind === 'error') { if (!game.broke) game.broke = { message: String(data && data.message || '').slice(0, 300), line: Number(data && data.line) || 0 }; return; }
      if (message.kind === 'cancel') { var going = mine.plays.get(message.call); if (going) going(); return; }
      if (typeof message.id !== 'number') return;
      var answer;
      try {
        var act = { save: this.gameSave, profile: this.gameProfile, event: this.gameEvent, play: this.gamePlay }[message.kind];
        answer = act ? await act.call(this, data, message.id) : { code: 'failed', error: '没有这个功能' };
      } catch (error) {
        answer = { code: error.code || 'failed', error: error.message };
      }
      if (run === mine) mine.port.postMessage(Object.assign({ id: message.id }, answer));
    },

    // ---- its saves: together, a moment after the last one, one request at a time ----
    gameSave(change) {
      var mine = run;
      var entries = change && typeof change === 'object' ? { set: Object.entries(change.set || {}), drop: Array.isArray(change.drop) ? change.drop : [] } : null;
      if (!entries || entries.set.some(function (pair) { return typeof pair[1] !== 'string'; })) return { code: 'failed', error: '这份存档存不了' };
      // What is there already is not saved again.
      if (!mine.busy && !mine.moved) entries = {
        set: entries.set.filter(function (pair) { return pair[0] in mine.set || pair[0] in mine.drop || !Object.hasOwn(mine.kept, pair[0]) || mine.kept[pair[0]] !== pair[1]; }),
        drop: entries.drop.filter(function (key) { return key in mine.set || Object.hasOwn(mine.kept, key); })
      };
      if (!entries.set.length && !entries.drop.length) return { value: true };
      entries.set.forEach(function (pair) { mine.saves[pair[0]] = mine.set[pair[0]] = pair[1]; delete mine.drop[pair[0]]; });
      entries.drop.forEach(function (key) { delete mine.saves[key]; delete mine.set[key]; mine.drop[key] = true; });
      return new Promise((resolve) => {
        mine.waiting.push(resolve);
        clearTimeout(mine.timer);
        var pace = paceOf(mine);
        mine.since = mine.since || pace.at;
        var short = Math.min(SAVES.most, Object.keys(mine.set).length + Object.keys(mine.drop).length) - pace.left;
        // A page that never rests is saved every two seconds while it may.
        mine.timer = setTimeout(() => this.flushSaves(false, mine), short > 0 ? short * SAVES.each : Math.max(0, Math.min(300, mine.since + 2000 - pace.at)));
      });
    },
    async flushSaves(leaving, mine = run) {
      if (!mine) return;
      clearTimeout(mine.timer);
      if (mine.busy) { await mine.busy; return this.flushSaves(leaving, mine); }
      var set = mine.set;
      var drop = Object.keys(mine.drop);
      var waiting = mine.waiting;
      var answer = function (given) { waiting.forEach(function (done) { done(given); }); };
      mine.waiting = [];
      if (!drop.length && !Object.keys(set).length) return answer({ value: true });
      // The user has not said yet which side goes on: what is saved here stays here until then.
      if (mine.moved) return answer({ code: 'failed', error: '别的设备上有新的进度' });
      var values = drop.length + Object.keys(set).length;
      paceOf(mine).left -= values;
      Object.assign(mine, { set: {}, drop: {}, since: 0 });
      var body = { id: mine.id, rev: mine.rev, set: set, drop: drop };
      var back = function () {
        // What was not saved again since goes back into the next one.
        mine.pace.left += values;
        mine.set = Object.assign({}, set, mine.set);
        drop.forEach(function (key) { if (!(key in mine.set)) mine.drop[key] = true; });
      };
      mine.busy = this.api('/web/works/save', { method: 'POST', body: body, keepalive: Boolean(leaving) && JSON.stringify(body).length < 60000 }).then((data) => {
        if (data.rev) mine.rev = data.rev;
        if (data.code === 'moved') {
          back();
          mine.moved = true;
          if (run === mine && this.game) { this.game.moved = true; if (this.game.mode === 'mini') this.game.news = true; }
        } else if (!data.code) {
          Object.assign(mine.kept, set);
          drop.forEach(function (key) { delete mine.kept[key]; });
        }
        answer(data.code ? { code: data.code === 'full' ? 'full' : 'failed', error: data.error } : { value: true });
      }).catch((error) => {
        answer({ code: 'failed', error: error.message });
        // Refused as it is, or its resident is not on the page any more: sending it again would not help.
        if (error.moved || error.status >= 400 && error.status < 500) return;
        back();
        mine.failed = (mine.failed || 0) + 1;
        // The window may be closed by now: what it had is still sent for a while.
        if (run !== mine && mine.failed > 5) return this.notify('刚才那局最后几步没存上');
        if (mine.failed === 1) this.notify('存档没存上，一会儿再试');
        mine.timer = setTimeout(() => this.flushSaves(false, mine), Math.min(60000, 4000 * mine.failed));
      }).finally(function () { mine.busy = null; });
      await mine.busy;
    },
    /** Another device went on with this game: play on from there, or with what is here (or was, in the run before). */
    async settleMoved(here) {
      var mine = run;
      if (here) try {
        var all = Object.assign({}, mine.left ? mine.left.saves : mine.saves);
        var data = await this.api('/web/works/save', { method: 'POST', body: { id: mine.id, all: true, set: all } });
        if (data.code) throw new Error(data.error);
        Object.assign(mine, { rev: data.rev, kept: all });
      } catch (error) { return this.notify(error.message); }
      var from = mine.left;
      Object.assign(mine, { set: {}, drop: {}, moved: false, left: null });
      this.game.moved = false;
      // What runs now is already the side that was chosen, or it has to be loaded.
      return Boolean(from) === here ? this.runGame(mine.id) : this.flushSaves(false, mine);
    },

    // ---- what it can ask ----
    async gameProfile() {
      var avatar = '';
      // Its picture as data: the page has no network to load one with.
      if (this.identity.avatar) try {
        var picture = await createImageBitmap(await (await fetch(this.identity.avatar)).blob());
        var canvas = Object.assign(document.createElement('canvas'), { width: 128, height: 128 });
        canvas.getContext('2d').drawImage(picture, 0, 0, 128, 128);
        avatar = canvas.toDataURL('image/webp', 0.85);
      } catch (e) {}
      return { value: { name: this.identity.name, avatar: avatar, theme: this.theme, canPlay: this.game.play !== 'off' && this.plays.limit !== 0 } };
    },
    async gameEvent(event) {
      // Of a page that tells every frame, only this many are passed on.
      var now = Date.now();
      run.events = run.events.filter(function (at) { return at > now - 3600000; });
      if (run.events.length >= EVENTS_AN_HOUR || run.events.filter(function (at) { return at > now - 60000; }).length >= EVENTS_A_MINUTE) return { value: false };
      run.events.push(now);
      var data = await this.api('/web/works/event', { method: 'POST', body: { id: run.id, event: event } });
      if (this.game.mode === 'mini') this.game.news = true;
      return { value: data.ok === true };
    },
    /**
     * It asks the resident to play. The user agrees once per work; a page that goes on asking with nobody touching
     * anything has to be waved on. The browser says whether there was a touch, in this page or in the frame: the page
     * inside cannot make one up.
     */
    async gamePlay(request, call) {
      var mine = run;
      var game = this.game;
      if (mine.plays.size) return { code: 'busy', error: '上一步还没想好' };
      clearTimeout(sayTimer);
      var cancelled = false;
      var settle = null;
      mine.plays.set(call, () => {
        cancelled = true;
        // The page can ask again at once; that waits below until this one has stopped.
        mine.plays.delete(call);
        if (run === mine) game.thinking = false;
        if (settle) settle(false);
        this.api('/web/works/stop', { method: 'POST', body: { id: mine.id, call: String(call) } }).catch(function () {});
      });
      var asked = (what) => new Promise(function (resolve) { settle = resolve; game.ask = what; game.bring = false; mine.answer = resolve; }).finally(function () { settle = null; game.ask = ''; });
      try {
        if (game.play !== 'on') {
          if (game.play === 'off') return { code: 'denied', error: '没让它陪玩' };
          var yes = await asked('play');
          if (run !== mine || cancelled) return { code: 'cancelled', error: '取消了' };
          this.tookWorks(await this.api('/web/works/allow', { method: 'POST', body: Object.assign({ id: mine.id, play: yes }, yes && game.bring ? { hears: true } : {}) }));
          if (!yes) return { code: 'denied', error: '没让它陪玩' };
        }
        mine.alone = mine.touched || !navigator.userActivation || navigator.userActivation.isActive ? 0 : mine.alone + 1;
        mine.touched = false;
        if (mine.alone > UNATTENDED) {
          if (!(await asked('go on'))) return { code: cancelled ? 'cancelled' : 'denied', error: '先停在这儿' };
          mine.alone = 0;
        }
        game.thinking = true;
        game.say = '';
        if (mine.last) await mine.last.catch(function () {});
        if (cancelled) return { code: 'cancelled', error: '取消了' };
        mine.last = this.api('/web/works/play', { method: 'POST', body: { id: mine.id, call: String(call), request: request, tell: game.tell } });
        var data = await mine.last;
        if (cancelled) return { code: 'cancelled', error: '取消了' };
        // Stopped, and not by the page: the user took back that it may ask.
        if (data.code === 'cancelled') return { code: 'denied', error: '不让它陪玩了' };
        if (data.code || data.error) return { code: data.code || 'failed', error: data.error };
        this.plays.used += 1;
        if (run === mine) this.gameSaid(String(data.answer.say || ''), request && request.quiet === true);
        return { value: data.answer };
      } finally {
        if (mine.plays.delete(call) && run === mine) game.thinking = false;
      }
    },
    answerGame(yes) { if (run && run.answer) run.answer(yes); },
    gameSaid(text, quiet) {
      var game = this.game;
      if (game.mode === 'mini') game.news = true;
      if (!text || quiet) return;
      // A moment later: an answer the page cannot use is asked for again at once, and its words are not said.
      clearTimeout(sayTimer);
      sayTimer = setTimeout(function () {
        game.say = text;
        sayTimer = setTimeout(function () { game.say = ''; }, Math.min(14000, 4000 + text.length * 140));
      }, 250);
    },
    async letThrough(host, on) {
      var data = await this.allowWork(run.id, { host: host, on: on });
      if (data) this.runGame(run.id);
    },
    fixGame() {
      var broke = this.game.broke;
      this.game.broke = null;
      this.prefill('「' + this.game.name + '」出错了，帮我修一下。它报的是' + (broke.line ? '第 ' + broke.line + ' 行' : '') + '：“' + broke.message.replace(/\s+/g, ' ').slice(0, 160) + '”');
      if (this.game.mode === 'fill') this.game.chat = true;
    },
    changeGame() {
      this.game.menu = false;
      this.prefill('帮我把「' + this.game.name + '」改一下：');
      if (this.game.mode === 'fill') this.game.chat = true;
    },
    makeGame() {
      this.park.open = false;
      this.prefill('我们来玩点什么吧。给我做一个');
    },

    // ---- where it is and how big ----
    gameShown() { return Boolean(this.game) && this.authed && this.view === 'chat' && this.game.mode !== 'mini'; },
    gameClass() {
      if (!this.gameShown()) return {};
      return { 'with-game': true, 'game-fill': this.game.mode === 'fill', 'game-chat': this.game.mode === 'fill' && this.game.chat, 'game-side': this.gameSide, 'game-over': !this.gameSide };
    },
    gameSide: false,
    gameMode(mode) {
      var game = this.game;
      game.menu = false;
      if (mode === 'mini' && game.mode !== 'mini') game.back = game.mode;
      if (mode !== 'mini') game.news = false;
      game.mode = mode;
      game.chat = false;
      this.$nextTick(() => { this.sizeGame(); this.pauseGame(); });
    },
    /** Beside the chat on a screen that is wide for its height (a computer, an open foldable, a phone on its side), else above it. */
    sizeGame(share) {
      var shell = onPage('.shell');
      if (!shell || !shell.style) return;
      if (!this.gameShown()) { this.fitGame(); return; }
      var rail = shell.classList.contains('has-rail') && !shell.classList.contains('rail-folded') && this.wideScreen() ? 268 : 0;
      var width = document.documentElement.clientWidth - rail;
      var height = shell.clientHeight || window.innerHeight;
      this.gameSide = width >= 600 && width >= height * 0.8;
      var side = this.gameSide;
      var ratio = this.game.window && this.game.window.ratio || 0;
      var kept = split()[side ? 'side' : 'over'];
      // What the work says it looks best at, until the user has moved the line.
      var best = side ? Math.min(0.66, Math.max(0.45, ratio ? (height - 44) * ratio / width : 0.56)) : Math.min(0.62, Math.max(0.4, ratio ? (width / ratio + 44) / height : 0.52));
      var part = share || kept || best;
      var room = side ? width : height;
      var least = side ? [260, 300] : [130, 170];
      var size = Math.round(Math.max(Math.min(least[0], room * 0.5), Math.min(room - Math.min(least[1], room * 0.5), room * part)));
      shell.style.setProperty('--game-size', size + 'px');
      // Once the styles of this change are on the page; the observer in startFrame sees every later one.
      requestAnimationFrame(() => this.fitGame());
    },
    /**
     * The frame is as big as the page needs and drawn as big as there is room for: below what the page asked for, or
     * what it turned out to be wide, all of it is drawn smaller. While the line is dragged or the keyboard is up it
     * keeps its size and only the drawing changes, so the page is not laid out again at every step.
     */
    fitGame() {
      var stage = onPage('.game-frame');
      if (!run || !run.frame || !stage || !this.game) return;
      var width = stage.clientWidth;
      var height = stage.clientHeight;
      if (!width || !height) return;
      var style = run.frame.style;
      if (run.held) {
        var small = Math.min(width / run.held[0], height / run.held[1]);
        style.transform = 'translate(' + Math.max(0, (width - run.held[0] * small) / 2) + 'px, 0) scale(' + small + ')';
        return;
      }
      var hints = this.game.window || {};
      var zoom = this.game.zoom;
      var needs = zoom === 'plain' ? [0, 0] : zoom === 'whole' && measured ? [measured.width, measured.height] : [Math.max(hints.minWidth || 0, measured && measured.over || 0), hints.minHeight || 0];
      var scale = Math.max(0.2, Math.min(1, needs[0] ? width / needs[0] : 1, needs[1] ? height / needs[1] : 1));
      style.width = Math.round(width / scale) + 'px';
      style.height = Math.round(height / scale) + 'px';
      style.transform = scale === 1 ? 'none' : 'scale(' + scale + ')';
    },
    // How big the page turned out. One wider than its window is given the width it takes, once for each run.
    measuredGame(size) {
      var number = function (value) { return typeof value === 'number' && value > 0 && value < 20000 ? Math.round(value) : 0; };
      var now = { width: number(size && size.width), height: number(size && size.height), over: measured ? measured.over : 0 };
      if (!now.width || !now.height) return;
      if (!now.over && now.width > number(size.inWidth) + 4) now.over = Math.min(now.width, 2400);
      var changed = !measured || measured.over !== now.over || this.game.zoom === 'whole' && now.height > measured.height;
      measured = now;
      if (changed) this.fitGame();
    },
    zoomGame(zoom) { this.game.zoom = zoom; this.game.menu = false; if (measured && zoom === 'auto') measured.over = 0; this.fitGame(); },
    holdGame(on) {
      if (!run || !run.frame) return;
      if (on === Boolean(run.held)) return;
      run.held = on ? [run.frame.offsetWidth, run.frame.offsetHeight] : null;
      this.fitGame();
    },
    dragGame(event) {
      var handle = event.currentTarget;
      var shell = onPage('.shell');
      var side = this.gameSide;
      var box = shell.getBoundingClientRect();
      var share = 0;
      handle.setPointerCapture(event.pointerId);
      shell.classList.add('game-dragging');
      this.holdGame(true);
      var move = (moved) => {
        share = side ? (box.right - moved.clientX) / box.width : (moved.clientY - box.top) / box.height;
        this.sizeGame(Math.min(0.95, Math.max(0.05, share)));
      };
      var end = () => {
        handle.removeEventListener('pointermove', move);
        shell.classList.remove('game-dragging');
        this.holdGame(false);
        // Dragged to an end: that is what it asks for.
        if (share > 0.9) return this.gameMode('fill');
        if (share && share < 0.12) return this.gameMode('mini');
        if (share) try { localStorage.setItem(SPLIT, JSON.stringify(Object.assign(split(), { [side ? 'side' : 'over']: Math.round(share * 1000) / 1000 }))); } catch (e) {}
        this.sizeGame();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('lostpointercapture', end, { once: true });
    },
    nudgeGame(event) {
      var step = { ArrowUp: -0.05, ArrowDown: 0.05, ArrowLeft: 0.05, ArrowRight: -0.05 }[event.key];
      if (!step || this.gameSide !== /Left|Right/.test(event.key)) return;
      event.preventDefault();
      var shell = onPage('.shell');
      var box = shell.getBoundingClientRect();
      var now = parseFloat(shell.style.getPropertyValue('--game-size')) / (this.gameSide ? box.width : box.height);
      var share = Math.min(0.85, Math.max(0.15, now + step));
      try { localStorage.setItem(SPLIT, JSON.stringify(Object.assign(split(), { [this.gameSide ? 'side' : 'over']: share }))); } catch (e) {}
      this.sizeGame();
    },
    pauseGame() {
      if (run && run.port) run.port.postMessage({ kind: 'pause', data: document.hidden || !this.gameShown() });
    },
    gameTheme() {
      var read = typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement) : null;
      var colour = function (name) { return read ? read.getPropertyValue(name).trim() : ''; };
      return { name: this.theme, colours: { bg: colour('--bg'), panel: colour('--sheet-bg'), line: colour('--line-dash'), text: colour('--text-1'), dim: colour('--text-3'), accent: colour('--accent'), 'on-accent': colour('--on-accent') } };
    },
    themeGame() { if (run && run.port) run.port.postMessage({ kind: 'theme', data: this.gameTheme() }); },
    // Once, when the page starts.
    watchGame() {
      setInterval(function () { if (run && navigator.userActivation && navigator.userActivation.isActive) run.touched = true; }, 1000);
      window.addEventListener('message', (event) => this.heardFrame(event));
      window.addEventListener('resize', () => { if (this.game) this.sizeGame(); });
      document.addEventListener('visibilitychange', () => { this.pauseGame(); if (document.hidden) this.flushSaves(true); });
      window.addEventListener('pagehide', () => { this.flushSaves(true); });
      // While typing under a game the keyboard takes half the screen: the game is drawn smaller, not laid out again.
      var typing = (event) => event.target && event.target.tagName === 'TEXTAREA' && this.gameShown() && !this.gameSide;
      document.addEventListener('focusin', (event) => { if (typing(event)) this.holdGame(true); });
      document.addEventListener('focusout', () => { setTimeout(() => { if (!/^(TEXTAREA|INPUT)$/.test(document.activeElement && document.activeElement.tagName)) this.holdGame(false); }, 250); });
      var view = window.visualViewport;
      // Safari lays its keyboard over the page instead of making the page shorter: do it here while a game is open.
      if (view) view.addEventListener('resize', () => {
        if (this.miniApp || view.scale > 1.05) return;
        var under = this.gameShown() && window.innerHeight - view.height > 120;
        var style = document.documentElement.style;
        if (under) style.setProperty('--app-height', view.height + 'px'); else if (this.keyboardOver) style.removeProperty('--app-height');
        this.keyboardOver = under;
        if (under) window.scrollTo(0, 0);
        this.$nextTick(() => this.sizeGame());
      });
    },
    keyboardOver: false,
    /** Filling the page: the chat comes up over the game, or goes again. */
    talkInGame() {
      this.game.chat = !this.game.chat;
      if (!this.game.chat) return;
      this.unseen = 0;
      this.scrollSoon(true);
    }
  };
}
