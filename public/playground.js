// A work of the playground (游乐园) running on the page (app/park.js keeps the list): the window beside the chat. The frame is made once per run and never moved in the document, which
// would load it again: split, filling the page and put away are only styles on the shell (playground.css). What a page
// asks comes through one port and is checked here; only this page holds the key and talks to /web/works.
/* eslint-disable no-var */
function playgroundPage(getEpoch) {
  var SPLIT = 'resident.game.split';
  // A page's own calls to the model without a touch from the user in between, before it has to ask to go on.
  // Counted for each it asks: at a table of several, one round is a call or two to every seat.
  var UNATTENDED = 3;
  // A page may ask who is there as often as it likes; the others are looked up once in this long.
  var GUESTS_MS = 30000;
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
  var sayTimer = 0;
  var restarts = [];

  // Not Alpine's $refs and $root: they look from the button that was clicked, which may be off the page once an answer is back.
  function onPage(name) { return document.querySelector(name); }
  function paceOf(mine) {
    var now = Date.now();
    mine.pace = { left: Math.min(SAVES.most, mine.pace.left + (now - mine.pace.at) / SAVES.each), at: now };
    return mine.pace;
  }
  // A picture as data: the page has no network to load one with.
  async function picture(address) {
    if (!address) return '';
    try {
      var image = await createImageBitmap(await (await fetch(address)).blob());
      var canvas = Object.assign(document.createElement('canvas'), { width: 128, height: 128 });
      canvas.getContext('2d').drawImage(image, 0, 0, 128, 128);
      return canvas.toDataURL('image/webp', 0.85);
    } catch (e) { return ''; }
  }
  function split() { try { return JSON.parse(localStorage.getItem(SPLIT) || '{}') || {}; } catch (e) { return {}; } }
  return {
    game: null,

    // ---- the window ----
    async openGame(id) {
      if (!this.leaveView()) return;
      if (this.view !== 'chat') this.view = 'chat';
      if (this.game && this.game.id === id) { this.gameMode(this.game.mode === 'mini' ? this.game.back : this.game.mode); return; }
      this.closeGame();
      // What was offered as a window closed: if it was this one, it goes on, and there is no note to call off.
      this.toast = '';
      this.game = { id: id, name: '', icon: '', version: 0, hosts: [], play: 'on', mode: 'split', back: 'split', chat: false, loading: true, error: '', newer: false, moved: false, blocked: [], broke: null, link: '',
        thinking: false, ask: false, by: null, unnamed: false, say: '', sayer: null, news: false, menu: false, zoom: 'auto' };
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
      var mine = run = { id: id, name: 'r' + (++runs), port: null, saves: {}, rev: 0, run: undefined, set: {}, drop: {}, waiting: [], timer: 0, busy: null, moved: false, plays: new Map(), last: before && before.last,
        events: again ? before.events : [], alone: again ? before.alone : Object.create(null), guests: again ? before.guests : null, touched: !again, asked: new Set(), frame: null, kept: {}, since: 0, pace: before ? before.pace : { left: SAVES.most, at: Date.now() }, left: before ? this.unsaved(before) : null };
      measured = null;
      Object.assign(game, { loading: true, error: '', newer: false, moved: false, blocked: [], broke: null, link: '', thinking: false, ask: false, say: '', menu: false });
      try {
        var data = await this.api('/web/works/open?id=' + id);
        if (run !== mine || epoch !== getEpoch() || this.game?.id !== id) return;
        this.plays = data.plays;
        var fresh = !game.version;
        Object.assign(game, { name: data.work.name, icon: data.work.icon, version: data.work.version, hosts: data.work.hosts, play: data.work.play, window: data.work.window });
        Object.assign(mine, { saves: data.saves, kept: Object.assign({}, data.saves), rev: data.rev, run: data.run });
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
        if (loads++) setTimeout(() => { if (run === mine && this.game) this.game.error = '已阻止此玩法跳转到其他网页'; }, 600);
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
      this.stopPlay();
      run = null;
      clearTimeout(sayTimer);
    },
    /** Nobody waits for what this run asked any more: the model need not go on. `leaving`: the whole page goes, and this still gets there. */
    stopPlay(leaving) {
      if (run && run.plays.size) this.api('/web/works/stop', { method: 'POST', body: { id: run.id, run: run.run }, keepalive: Boolean(leaving) }).catch(function () {});
    },
    /** Resolves once its last saves are away; the window is gone at once. The resident takes a note of it into the chat. */
    closeGame() {
      var game = this.game;
      var saved = this.flushSaves();
      closed = run || closed;
      this.stopRun();
      this.game = null;
      return !game || game.play !== 'on' ? saved : Promise.all([saved, this.putAwayGame(game.id)]);
    },
    /** The window was closed, or they said right after that whether they want the note: whichever the server took it for, the other is one tap away. */
    async putAwayGame(id, note) {
      var asked = note !== undefined;
      try {
        var data = await this.api('/web/works/close', { method: 'POST', body: asked ? { id: id, note: note } : { id: id } });
        if (this.game?.id === id) return;
        if (data.writing) this.notify(this.identity.name + '正在写这一局的小结', asked ? null : { label: '取消', run: () => this.putAwayGame(id, false) });
        else if (data.short) this.notify('时间较短，未写小结', { label: '写小结', run: () => this.putAwayGame(id, true) });
        else if (asked) this.notify(note ? '无法写小结' : data.dropped ? '已取消' : '已无法取消');
      } catch (error) {
        if (asked && !error.moved) this.notify(error.message);
      }
    },
    /** When the two of them were at it: "20:10 – 20:33", or the minute when it was over within one. */
    playedWhen(line) {
      var from = this.clock(line.played.from);
      var to = this.clock(line.played.to);
      return from + (from === to ? '' : ' – ' + to);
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
        this.game.error = '此玩法反复重新加载，已停止运行';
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
      if (message.kind === 'typing') return this.typeInGame(Boolean(data), data && { top: Number(data.top) || 0, bottom: Number(data.bottom) || 0 });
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
        var act = { save: this.gameSave, profile: this.gameProfile, guests: this.gameGuests, event: this.gameEvent, play: this.gamePlay }[message.kind];
        answer = act ? await act.call(this, data, message.id) : { code: 'failed', error: '不支持此功能' };
      } catch (error) {
        answer = { code: error.code || 'failed', error: error.message };
      }
      if (run === mine) mine.port.postMessage(Object.assign({ id: message.id }, answer));
    },

    // ---- its saves: together, a moment after the last one, one request at a time ----
    gameSave(change) {
      var mine = run;
      var entries = change && typeof change === 'object' ? { set: Object.entries(change.set || {}), drop: Array.isArray(change.drop) ? change.drop : [] } : null;
      if (!entries || entries.set.some(function (pair) { return typeof pair[1] !== 'string'; })) return { code: 'failed', error: '无法保存此存档' };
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
      if (mine.moved) return answer({ code: 'failed', error: '其他设备上有更新的进度' });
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
        if (run !== mine && mine.failed > 5) return this.notify('上一局的最后几步未能保存');
        if (mine.failed === 1) this.notify('存档保存失败，稍后自动重试');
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
      var avatar = await picture(this.identity.avatar);
      return { value: { name: this.identity.name, avatar: avatar, theme: this.theme, canPlay: this.game.play !== 'off' && this.plays.limit !== 0 } };
    },
    /** The other residents it can ask, and of them only this much. */
    async gameGuests() {
      if (this.game.play === 'off' || this.plays.limit === 0) return { value: [] };
      var now = Date.now();
      var asked = run.guests;
      if (!asked || asked.at < now - GUESTS_MS) {
        asked = run.guests = { at: now, known: asked ? asked.known : [] };
        asked.list = this.api('/web/works/guests?id=' + run.id).then(function (data) {
          return Promise.all((data.guests || []).map(async function (one) { return { id: one.id, name: one.name, avatar: await picture(one.avatar) }; }));
        }).then(function (list) { return asked.known = list; }, function () { asked.at -= GUESTS_MS - 3000; return asked.known; });
      }
      return { value: await asked.list };
    },
    /** The other resident a request is for; null when it is for the one whose page this is. */
    gameGuest(request) {
      var who = request && request.who;
      if (!who || who === this.resident) return null;
      var known = run.guests ? run.guests.known : [];
      return known.concat(this.residents.list).find(function (one) { return one.id === who; }) || { id: '?', name: '住户', avatar: null };
    },
    /** Who is being asked, as the window says it; "" for a request with `unnamed`, where that alone gives the game away. */
    gameWho() { return this.game.unnamed ? '' : (this.game.by || this.identity).name; },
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
     * It asks the resident to play. A page that goes on asking with nobody touching anything has to be waved on. The
     * browser says whether there was a touch, in this page or in the frame: the page inside cannot make one up.
     */
    async gamePlay(request, call) {
      var mine = run;
      var game = this.game;
      if (game.play === 'off') return { code: 'denied', error: '陪玩已关闭' };
      if (mine.plays.size) return { code: 'busy', error: '上一步尚未完成' };
      clearTimeout(sayTimer);
      var guest = game.by = this.gameGuest(request);
      // Meant as a boolean, but a page that wrote 1 or 'yes' wanted the name kept back too.
      game.unnamed = Boolean(request && request.unnamed);
      // All that are nobody here are one seat: a page cannot go on by making up another name each time.
      var seat = guest ? guest.id : '';
      var cancelled = false;
      var settle = null;
      mine.plays.set(call, () => {
        cancelled = true;
        // The page can ask again at once; that waits below until this one has stopped.
        mine.plays.delete(call);
        if (run === mine) game.thinking = false;
        if (settle) settle(false);
        this.api('/web/works/stop', { method: 'POST', body: { id: mine.id, run: mine.run, call: String(call) } }).catch(function () {});
      });
      try {
        if (mine.touched || !navigator.userActivation || navigator.userActivation.isActive) mine.alone = Object.create(null);
        else mine.alone[seat] = (mine.alone[seat] || 0) + 1;
        mine.touched = false;
        if (mine.alone[seat] > UNATTENDED) {
          game.ask = true;
          var on = await new Promise(function (resolve) { settle = mine.answer = resolve; });
          settle = null;
          game.ask = false;
          if (!on) return { code: cancelled ? 'cancelled' : 'denied', error: '已停止' };
          mine.alone = Object.create(null);
        }
        game.thinking = true;
        game.say = '';
        if (mine.last) await mine.last.catch(function () {});
        if (cancelled) return { code: 'cancelled', error: '已取消' };
        mine.last = this.api('/web/works/play', { method: 'POST', body: { id: mine.id, run: mine.run, call: String(call), request: request } });
        var data = await mine.last;
        if (cancelled) return { code: 'cancelled', error: '已取消' };
        // Stopped, and not by the page: the user took back that it may ask.
        if (data.code === 'cancelled') return { code: 'denied', error: '陪玩已关闭' };
        if (data.code || data.error) return { code: data.code || 'failed', error: data.error };
        // A guest's part counts among that one's own.
        if (!guest) this.plays.used += 1;
        // The bubble has a face on it, so a request that keeps the name back gets none.
        if (run === mine) this.gameSaid(String(data.answer.say || ''), guest, Boolean(request && (request.quiet === true || request.unnamed)));
        return { value: data.answer };
      } finally {
        if (mine.plays.delete(call) && run === mine) game.thinking = false;
      }
    },
    answerGame(yes) { if (run && run.answer) run.answer(yes); },
    gameSaid(text, guest, quiet) {
      var game = this.game;
      if (game.mode === 'mini') game.news = true;
      if (!text || quiet) return;
      // A moment later: an answer the page cannot use is asked for again at once, and its words are not said.
      clearTimeout(sayTimer);
      sayTimer = setTimeout(function () {
        game.sayer = guest;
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
      if (!this.leaveView()) return;
      this.view = 'chat';
      this.scrollSoon(true);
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
      // Another size was asked for: the keyboard goes, and the page is laid out for it.
      if (this.typingNow()) { run.typing = null; document.activeElement.blur(); }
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
      var typing = this.typingNow();
      if (typing) {
        // Only the part of the page above the keyboard can shrink: the chat gives way first, down to its last line.
        if (!this.gameSide && this.game.mode !== 'fill') {
          var talk = onPage('.compose');
          var below = (talk ? talk.offsetHeight : 0) + (typing.field ? 0 : 72);
          var up = shell.clientHeight < typing.height - 100;
          shell.style.setProperty('--game-size', (up ? Math.max(130, Math.min(typing.size, shell.clientHeight - below)) : typing.size) + 'px');
        }
        requestAnimationFrame(() => this.fitGame());
        return;
      }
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
     * what it turned out to be wide, all of it is drawn smaller. While the line is dragged it keeps its size and only
     * the drawing changes, so the page is not laid out again at every step; while a keyboard is up both stay.
     */
    fitGame() {
      var stage = onPage('.game-frame');
      if (!run || !run.frame || !stage || !this.game) return;
      var width = stage.clientWidth;
      var height = stage.clientHeight;
      if (!width || !height) return;
      var style = run.frame.style;
      if (this.typingNow()) {
        // The field being typed in is brought above the keyboard; the page itself stays as it was.
        var field = run.typing.field;
        stage.scrollTop = field ? Math.min(field.top * run.scale - 8, field.bottom * run.scale + 16 - height) : 0;
        return;
      }
      stage.scrollTop = 0;
      if (run.held) {
        var small = Math.min(width / run.held[0], height / run.held[1]);
        style.transform = 'translate(' + Math.max(0, (width - run.held[0] * small) / 2) + 'px, 0) scale(' + small + ')';
        return;
      }
      var hints = this.game.window || {};
      var zoom = this.game.zoom;
      var needs = zoom === 'plain' ? [0, 0] : zoom === 'whole' && measured ? [measured.width, measured.height] : [Math.max(hints.minWidth || 0, measured && measured.over || 0), hints.minHeight || 0];
      var scale = Math.max(0.2, Math.min(1, needs[0] ? width / needs[0] : 1, needs[1] ? height / needs[1] : 1));
      run.scale = scale;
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
    /**
     * Typing on a touch screen: its keyboard takes half the window. `field` is where the field is when it is one of the
     * page's own, null for the chat. The page keeps its size and scale until the keyboard is gone again.
     */
    typeInGame(on, field) {
      var mine = run;
      if (!mine || !mine.frame) return;
      clearTimeout(mine.rest);
      if (!on) {
        // The next field may get the word at once, and the keyboard takes a moment to go.
        mine.rest = setTimeout(() => { if (run === mine && mine.typing) { mine.typing = null; this.sizeGame(); } }, 400);
        return;
      }
      if (!mine.typing) {
        var shell = onPage('.shell');
        if (!this.gameShown() || !matchMedia('(any-pointer: coarse)').matches) return;
        mine.typing = { width: document.documentElement.clientWidth, height: shell.clientHeight, size: parseFloat(shell.style.getPropertyValue('--game-size')), field: null };
      }
      mine.typing.field = field || null;
      this.sizeGame();
    },
    // A window that got wider or narrower was turned or resized: that is no keyboard.
    typingNow() {
      if (run && run.typing && Math.abs(run.typing.width - document.documentElement.clientWidth) > 1) run.typing = null;
      return run && run.typing;
    },
    dragGame(event) {
      if (run) run.typing = null;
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
      window.addEventListener('pagehide', () => { this.flushSaves(true); this.stopPlay(true); });
      document.addEventListener('focusin', (event) => { if (/^(TEXTAREA|INPUT)$/.test(event.target.tagName)) this.typeInGame(true, null); });
      document.addEventListener('focusout', () => this.typeInGame(false));
    },
    /** Filling the page: the chat comes up over the game, or goes again. */
    talkInGame() {
      this.game.chat = !this.game.chat;
      if (!this.game.chat) return;
      this.unseen = 0;
      this.scrollSoon(true);
    }
  };
}
