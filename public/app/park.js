// The playground (游乐园) on the page: the works the resident and the user keep there (src/resident/works-service.ts), the
// pages in the chat that can go into it, and what another AI is given to write one. A work runs in playground.js.
function residentParkPage() {
  var ACTIVITY = 'playground';
  var seen = '';
  var guide = '';

  var freshSheet = function () { return { busy: '', error: '', more: '', versions: [], notes: null, keep: {}, same: null, idea: '', prompt: '', guided: Boolean(guide) }; };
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
      Object.assign(game, { name: now.name, icon: now.icon, hosts: now.hosts, play: now.play });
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
    /** Its page (views/settings.js): what is in it, and what can be set. */
    loadPark() {
      this.park = freshSheet();
      return this.loadWorks().catch((error) => { this.park.error = error.message; });
    },
    onPark() { return this.view === 'config' && this.configSection === 'playground'; },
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
        if (!error.moved) { this.park.error = error.message; if (!this.onPark()) this.notify(error.message); }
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
      this.notify('已添加到游乐园');
      this.sectionAdd = false;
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
      if (file.size > 1024 * 1024) { this.park.error = '文件超过 1 MB'; return; }
      return this.keepPage((how) => this.sendPage(file, { name: file.name }, how));
    },
    // Another AI writes it: the user takes the prompt there, and brings back what it wrote.
    loadGuide() {
      this.park.error = '';
      if (guide) return;
      return this.api('/web/works/guide').then((data) => { guide = data.guide; this.park.guided = true; }).catch((error) => { this.park.error = error.message; });
    },
    async copyPrompt() {
      var prompt = outsidePrompt(this.park.idea);
      try { await navigator.clipboard.writeText(prompt); this.park.prompt = ''; this.notify('已复制'); } catch (e) { this.park.prompt = prompt; }
    },
    pastePage(event) {
      var text = event.target.value;
      // Too short for a page: somebody is typing.
      if (text.length < 60) return;
      event.target.value = '';
      var page = pageCopied(text);
      if (!page) { this.park.error = page === null ? '内容不完整，缺少结尾的 </html>，请复制完整的代码' : '未识别到网页代码，请从 <!doctype html> 复制到 </html>'; return; }
      var raw = new Blob([page], { type: 'text/html' });
      if (raw.size > 1024 * 1024) { this.park.error = '文件超过 1 MB'; return; }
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
        cards.push({ key: 'w' + made.id, name: work ? work.name : made.name, icon: work ? self.workIcon(work) : '✦', sub: made.version > 1 ? '已更新到第 ' + made.version + ' 版' : '新玩法', work: made.id });
      });
      (line.files || []).filter(function (file) { return isPage(file.name); }).forEach(function (file) {
        var work = self.keptFrom('file:' + file.key);
        cards.push({ key: 'f' + file.key, name: work ? work.name : file.name, icon: work ? self.workIcon(work) : '✦', sub: work ? '已在游乐园' : '可添加到游乐园', work: work && work.id, file: { key: file.key, path: file.name } });
      });
      if (/```|~~~/.test(line.text || '')) pagesIn(line.text).pages.forEach(function (page, index) {
        var origin = 'chat:' + line.id + ':' + index;
        var work = self.keptFrom(origin);
        var writing = Boolean(line.pending) && !page.whole;
        cards.push({ key: 'c' + index, name: work ? work.name : titleIn(page.source) || '网页', icon: work ? self.workIcon(work) : '✦', sub: writing ? '生成中… ' + self.sizeText(page.source.length) : work ? '已在游乐园' : '可添加到游乐园',
          work: work && work.id, writing: writing, page: page.source, origin: origin });
      });
      return cards;
    },
    async copyPage(card) {
      try { await navigator.clipboard.writeText(card.page); this.notify('已复制'); } catch (e) { this.notify('复制失败'); }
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
      var saves = version.saved && confirm('是否同时恢复当时的存档？\n「确定」恢复页面和存档，「取消」仅恢复页面。');
      var data = await this.parkCall('back', () => this.api('/web/works/restore', { method: 'POST', body: { id: work.id, version: version.n, saves: Boolean(saves) } }));
      if (!data) return;
      this.notify('已恢复到第 ' + version.n + ' 版');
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
      this.notify('已删除' + (data.kept ? '，' + data.kept + ' 条记录已存入长期记忆' : ''));
    },

    /** The page goes to another resident, or out: nothing of this one's playground stays. */
    closePark() {
      Object.assign(this, { works: [], worksLoaded: false, plays: { used: 0, limit: 0 }, park: freshSheet() });
      seen = '';
    },
  };
}
