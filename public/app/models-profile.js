  // The search page's state: what was asked, the hits so far, where the next page starts and the hit opened.
  function freshSearch() { return { q: '', asked: '', busy: false, done: false, error: '', results: [], next: null, open: '', around: {} }; }

function residentModelsPage(FAVORITES) {
  var PERSONA_MAX = 30000;
  var RESULTS_MAX = 60;
  // A model list longer than this is not browsed, only searched: it is the upstream's whole catalog, not a chosen list.
  var BROWSE_MAX = 150;

  // Text as the search compares it (chat-search.ts): each letter lowercased on its own, the same length as the text.
  function foldText(text) {
    var out = '';
    for (var c of text) { var low = c.toLowerCase(); out += c.charCodeAt(0) > 0x7f && low.charCodeAt(0) <= 0x7f ? c : low; }
    return out;
  }

  // The search over Aelios' whole catalog: what was asked and what came.
  function freshMore() { return { q: '', busy: false, items: [], error: '' }; }

  return {
    PERSONA_MAX: PERSONA_MAX,
    nameEdit: { open: false, text: '', busy: false },
    avatarBusy: false,
    wallpaper: '',
    wallpaperBusy: false,
    search: freshSearch(),
    persona: { text: '', at: null, fallback: '', versions: [] },
    model: { model: '', removed: '', at: null, fallback: '', recent: [], lastUsage: null, memoryOff: false, manage: false },
    enabling: false,
    catalog: [],
    catalogUpdated: '',
    // Aelios' own model list (GET /web/models), the one the picker browses while Aelios is connected.
    aeliosModels: { loaded: false, items: [], curated: false, manage: false, error: '' },
    picker: { open: false, q: '', active: 0, busy: '', error: '', more: freshMore() },
    personaLoaded: false,
    personaDraft: '',
    savingPersona: false,

    get personaDirty() { return this.personaDraft.trim() !== this.persona.text; },
    // ---- model picker ----
    async loadModel() {
      this.model = await this.api('/web/model');
    },
    currentModel() { return this.model.model || this.model.fallback || ''; },
    markFor(item) {
      var id = item.id || '';
      if (id.charAt(0) === '@') return 'CF';
      return (item.provider || id.split('/')[0] || '?').charAt(0).toUpperCase();
    },
    shortName(id) {
      if (!id) return '模型';
      var parts = id.split('/');
      return parts[parts.length - 1];
    },
    // Two ids are one model only when they are the same string (a Workers AI id with or without workers-ai/ aside, the
    // way aeliosName in src/via-aelios.ts sends it). The picker never swaps what was picked or typed for another spelling:
    // the id goes to Aelios exactly as Aelios listed it or as it was typed.
    canon(id) {
      return id.indexOf('@cf/') === 0 ? 'workers-ai/' + id : id;
    },
    same(a, b) { return Boolean(a) && Boolean(b) && this.canon(a) === this.canon(b); },
    // Only for showing things: a version written with dots or dashes (anthropic/claude-opus-5.5, …-5-5) is looked up as one,
    // so the shipped catalog can describe a listed model and a favourite finds the entry Aelios lists for it.
    looseKey(id) { return this.canon(id).toLowerCase().replace(/\./g, '-'); },
    // The entry Aelios lists under this exact id, else under the same id spelled with dots or dashes.
    aeliosEntry(id) {
      var items = this.aeliosModels.items;
      for (var i = 0; i < items.length; i++) if (this.same(items[i].id, id)) return items[i];
      for (var j = 0; j < items.length; j++) if (id && this.looseKey(items[j].id) === this.looseKey(id)) return items[j];
      return null;
    },
    // A name and a line of description from the shipped catalog, when it knows the model.
    describe(item) {
      for (var i = 0; i < this.catalog.length; i++) {
        if (this.looseKey(this.catalog[i].id) === this.looseKey(item.id)) return Object.assign({}, item, { name: this.catalog[i].name, desc: this.catalog[i].desc });
      }
      return item;
    },
    listed(model) {
      var item = { id: model.id, name: this.shortName(model.id), provider: model.owner || '', desc: '' };
      // One picked gets memory (manage), so there is nothing to mark.
      if (model.main !== undefined && !this.aeliosModels.manage) item.main = model.main;
      return item;
    },
    entry(id) {
      var listed = this.aeliosEntry(id);
      var item = this.describe(listed ? this.listed(listed) : { id: id, name: this.shortName(id), provider: '', desc: '' });
      // The catalog may spell it another way; the picker keeps the spelling it was given.
      item.id = id;
      return item;
    },
    // Where the picker's browse list comes from: Aelios' own list once it is connected and has answered, else the catalog.
    pickerMode() {
      if (!this.aelios) return 'catalog';
      if (!this.aeliosModels.loaded) return 'loading';
      return this.aeliosModels.items.length ? 'aelios' : 'catalog';
    },
    pickerNote() {
      // Said out loud: half the Aelios settings filled in looks connected, but the chat has nowhere to go.
      if (!this.aelios) return '未连接 Aelios。请在「长期记忆」中填写地址和 API Key，或使用盒子中的模型。';
      if (this.model.removed) return '之前选择的 ' + this.model.removed + ' 已不受支持，当前使用默认模型。';
      var list = this.aeliosModels;
      if (!list.loaded) return '正在加载模型列表…';
      if (list.error) return '模型列表加载失败（' + list.error + '），当前显示内置列表。';
      if (!list.items.length) return '';
      if (!list.curated && list.items.length > BROWSE_MAX) return '共 ' + list.items.length + ' 个模型，请输入名称搜索。';
      return '';
    },
    async loadAeliosModels() {
      if (!this.aelios) return;
      try {
        var data = await this.api('/web/models');
        this.aeliosModels = { loaded: true, items: data.models || [], curated: Boolean(data.curated), manage: Boolean(data.manage), error: data.error || '' };
      } catch (error) {
        if (error.moved) return;
        this.aeliosModels = { loaded: true, items: [], curated: false, manage: false, error: error.message };
      }
      this.searchMore();
    },
    // Beyond the owner's list: asked for once the typing stops. Without a list the page has the whole catalog already.
    searchMore() {
      var q = this.picker.q.trim();
      if (q && this.picker.more.q === q) return;
      clearTimeout(this.moreTimer);
      this.picker.more = freshMore();
      var list = this.aeliosModels;
      if (!q || !list.manage || (list.items.length && !list.curated)) return;
      Object.assign(this.picker.more, { q: q, busy: true });
      this.moreTimer = setTimeout(async () => {
        var more = { q: q, busy: false, items: [], error: '' };
        try { more.items = (await this.api('/web/models/search?q=' + encodeURIComponent(q))).models || []; } catch (error) {
          if (error.moved) return;
          more.error = error.message;
        }
        // Something else was typed meanwhile.
        if (this.picker.more.q === q) this.picker.more = more;
      }, 300);
    },
    pickerGroups() {
      var self = this;
      var groups = [];
      var used = {};
      var index = 0;
      function group(title, items) {
        var fresh = items.filter(function (item) { return item && !used[self.canon(item.id)] && (used[self.canon(item.id)] = true); });
        if (!fresh.length) return;
        groups.push({ title: title, items: fresh.map(function (item) { return Object.assign({}, item, { index: index++ }); }) });
      }
      function byProvider(items, label) {
        var names = [];
        var by = {};
        items.forEach(function (item) {
          var name = label(item);
          if (!by[name]) { by[name] = []; names.push(name); }
          by[name].push(item);
        });
        names.forEach(function (name) { group(name, by[name]); });
      }
      var mode = this.pickerMode();
      var q = this.picker.q.trim().toLowerCase();
      if (!q) {
        group('当前使用', [this.entry(this.currentModel())]);
        group('最近使用', (this.model.recent || []).map(function (id) { return self.entry(id); }));
        if (mode === 'aelios') {
          // A favourite Aelios lists, under the id Aelios lists it by: that is the one sent.
          group('常用', FAVORITES.map(function (id) { return self.aeliosEntry(id); }).filter(Boolean).map(function (listed) { return self.entry(listed.id); }));
          var list = this.aeliosModels;
          if (list.curated || list.items.length <= BROWSE_MAX) {
            byProvider(list.items.map(function (model) { return self.describe(self.listed(model)); }), function (item) { return item.provider || '其他'; });
          }
        } else if (mode === 'catalog') {
          group('常用', FAVORITES.map(function (id) { return self.entry(id); }));
          byProvider(this.catalog, function (item) { return item.hosted ? 'Workers AI · ' + item.provider : item.provider; });
        }
        return groups;
      }
      var words = q.split(/\s+/);
      // The same model is written with dots or dashes in its version; a search written either way finds it.
      var haystack = function (item) { return (item.id + ' ' + item.id.replace(/-/g, '.') + ' ' + item.name + ' ' + item.provider).toLowerCase(); };
      var recent = (this.model.recent || []).map(function (id) { return self.entry(id); });
      var pool = mode === 'aelios'
        ? this.aeliosModels.items.map(function (model) { return self.listed(model); }).concat(recent)
        : this.catalog.concat(recent);
      var hits = pool.filter(function (item) {
        var hay = haystack(item);
        return words.every(function (word) { return hay.indexOf(word) >= 0 || hay.indexOf(word.replace(/\./g, '-')) >= 0; });
      });
      function rank(item) {
        var id = item.id.toLowerCase();
        var name = item.name.toLowerCase();
        if (id === q || name === q) return 0;
        if (name.indexOf(q) === 0 || id.indexOf(q) === 0) return 1;
        return 2;
      }
      // Among equals: one that has the words as typed (not only with dots and dashes swapped), then the shortest id,
      // so anthropic/claude-opus-5.5 comes before anthropic/anthropic/claude-opus-5.5, …-fast and …:batch.
      function literal(item) {
        var hay = (item.id + ' ' + item.name + ' ' + item.provider).toLowerCase();
        return words.every(function (word) { return hay.indexOf(word) >= 0; }) ? 0 : 1;
      }
      hits.sort(function (a, b) { return rank(a) - rank(b) || literal(a) - literal(b) || a.id.length - b.id.length; });
      var raw = this.picker.q.trim();
      var exact = hits.some(function (item) { return self.same(item.id, raw); });
      if (!exact && /^\S+\/\S+$/.test(raw)) group('自定义', [{ id: raw, name: raw, provider: '', desc: '', custom: true }]);
      group('搜索结果', hits.slice(0, RESULTS_MAX).map(function (item) { return mode === 'aelios' ? self.describe(item) : item; }));
      if (this.picker.more.q === raw) group('更多模型', this.picker.more.items.map(function (model) { return self.describe(self.listed(model)); }));
      return groups;
    },
    flatPicker() {
      return this.pickerGroups().reduce(function (all, group) { return all.concat(group.items); }, []);
    },
    move(step) {
      var count = this.flatPicker().length;
      if (count) this.picker.active = (this.picker.active + step + count) % count;
      this.$nextTick(function () {
        var el = document.querySelector('.option.active');
        if (el) el.scrollIntoView({ block: 'nearest' });
      });
    },
    chooseActive() {
      var items = this.flatPicker();
      var item = items[this.picker.active] || items[0];
      if (item) this.chooseModel(item.id);
    },
    async openPicker() {
      this.panel = '';
      this.picker.q = '';
      this.picker.more = freshMore();
      this.picker.active = 0;
      this.picker.error = '';
      this.picker.open = true;
      this.helpOpen = {};
      this.$nextTick(function () { if (matchMedia('(pointer: fine)').matches) { var el = document.querySelector('.search input'); if (el) el.focus(); } });
      // What goes with the model in use is set beside it (settingRows in views/sheets.js).
      if (!this.config.fields.length) this.loadConfig();
      this.loadModel().catch(function () {});
      this.loadAeliosModels();
    },
    closePicker() {
      this.picker.open = false;
    },
    async chooseModel(id) {
      if (this.picker.busy) return;
      if (this.same(id, this.currentModel())) {
        this.picker.open = false;
        if (this.model.memoryOff && this.model.manage) await this.enableMemory();
        return;
      }
      var on = this.resident;
      this.picker.busy = id;
      this.picker.error = '';
      try {
        var saved = await this.api('/web/model', { method: 'POST', body: { text: id } });
        // A slow trial has its status sent before it ends.
        if (saved.error) throw new Error(saved.error);
        this.model = saved;
        this.picker.open = false;
        this.notify('已切换到 ' + this.shortName(this.currentModel()));
        this.loadConfig();
        this.refresh().catch(function () {});
      } catch (error) {
        // The page is on another resident by now: its picker is not this trial's.
        if (on !== this.resident) return;
        this.picker.error = error.message;
        if (!this.picker.open) this.notify(error.message);
      } finally {
        if (on === this.resident && this.picker.busy === id) this.picker.busy = '';
      }
    },
    // The line on the chat page: memory for the model in use, where it can be given from here; else another model.
    memoryNudge() {
      if (!this.model.manage) return '当前模型未启用长期记忆，点击更换';
      return this.enabling ? '正在启用长期记忆…' : '当前模型未启用长期记忆，点击启用';
    },
    async enableMemory() {
      if (!this.model.manage) return this.openPicker();
      if (this.enabling || this.picker.busy) return;
      var on = this.resident;
      this.enabling = true;
      try {
        var saved = await this.api('/web/model/memory', { method: 'POST', body: {} });
        if (saved.error) throw new Error(saved.error);
        this.model = saved;
        this.notify('已启用长期记忆');
      } catch (error) {
        if (on === this.resident) this.notify(error.message);
      } finally {
        if (on === this.resident) this.enabling = false;
      }
    },
    optionSub(item) {
      var bits = [];
      if (item.provider) bits.push(item.provider);
      if (item.desc) bits.push(item.desc);
      if (!bits.length) bits.push(item.id);
      return bits.join(' · ');
    },

    // ---- searching the conversation (src/chat-search.ts) ----
    openSearch() {
      this.view = 'search';
      var self = this;
      this.$nextTick(function () { if (self.$refs.searchInput) self.$refs.searchInput.focus(); });
    },
    async runSearch(more) {
      var search = this.search;
      var q = more ? search.asked : search.q.trim().replace(/\s+/g, ' ');
      if (!q || search.busy) return;
      search.busy = true;
      search.error = '';
      try {
        var data = await this.api('/web/search?q=' + encodeURIComponent(q) + (more && search.next ? '&before=' + search.next : ''));
        if (!more) { search.results = []; search.open = ''; search.around = {}; search.asked = q; }
        var seen = {};
        search.results.forEach(function (hit) { seen[hit.id] = true; });
        search.results = search.results.concat((data.results || []).filter(function (hit) { return !seen[hit.id]; }));
        search.next = data.next || null;
        search.done = true;
      } catch (error) {
        if (error.moved) return;
        search.error = error.message;
      } finally {
        search.busy = false;
      }
    },
    searchSummary() {
      var n = this.search.results.length;
      if (!n) return this.search.next ? '最近的记录中未找到「' + this.search.asked + '」，可加载更早内容' : '未找到「' + this.search.asked + '」';
      return '找到 ' + n + (this.search.next ? '+' : '') + ' 条结果';
    },
    async toggleHit(hit) {
      var search = this.search;
      if (search.open === hit.id) { search.open = ''; return; }
      search.open = hit.id;
      if (search.around[hit.id]) return;
      try {
        var data = await this.api('/web/search/around?id=' + encodeURIComponent(hit.id));
        search.around[hit.id] = { lines: data.lines || [] };
      } catch (error) {
        if (error.moved) return;
        search.around[hit.id] = { error: error.message, lines: [] };
      }
    },
    // The words of a line, with what was searched for marked: as the search finds it, spaces and line breaks
    // between the words count as one, and letters match in either case (foldText, as in chat-search.ts).
    markedParts(text) {
      var q = this.search.asked;
      text = String(text || '');
      if (!q) return [{ text: text }];
      var pattern = new RegExp(foldText(q).split(' ').map(function (piece) { return piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('\\s+'), 'g');
      var folded = foldText(text);
      var parts = [];
      var from = 0;
      var found;
      while ((found = pattern.exec(folded))) {
        if (found.index > from) parts.push({ text: text.slice(from, found.index) });
        parts.push({ text: text.slice(found.index, found.index + found[0].length), hit: true });
        from = found.index + found[0].length;
      }
      if (from < text.length) parts.push({ text: text.slice(from) });
      return parts;
    },
    searchWhen(at) {
      if (!at) return '';
      var year = new Date(at).getFullYear();
      return (year === new Date().getFullYear() ? '' : year + '-') + this.fmt(at);
    },
    // Whether a message is in the chat as it is on the page now (older ones are folded into a letter there).
    inChat(id) {
      return this.lines.some(function (line) { return line.id === id; });
    },
    showInChat(id) {
      var self = this;
      // Off the bottom first: the conversation keeps to its bottom when it comes back into view (a frame later).
      this.nearBottom = false;
      this.view = 'chat';
      setTimeout(function () {
        var slot = document.querySelector('[data-line="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');
        var el = slot && (slot.querySelector('.row') || slot.firstElementChild);
        if (!el) return;
        self.nearBottom = false;
        el.scrollIntoView({ block: 'center' });
        el.classList.add('found');
        setTimeout(function () { el.classList.remove('found'); }, 1800);
      }, 60);
    },

    // Who it is, and settings. Beside what is opened from them on a wide screen (`paned`), which then starts with something.
    openProfile() { return this.openHome('profile'); },
    openSettingsHome() { return this.openHome('settings'); },
    async openHome(home) {
      this.view = this.homeNow = home;
      this.panel = '';
      this.nameEdit.open = false;
      if (this.paned) this.openRow(this.lastRow[home]);
      var quietly = (load) => { if (this[load]) Promise.resolve(this[load](false)).catch(function () {}); };
      ['loadPersona', 'loadModel', 'loadTasks', 'loadLetter', 'loadPlayground', 'loadPushState', 'peekQuota'].forEach(quietly);
      if (!this.miniApp) quietly('loadUpdate');
      await this.loadConfig();
      try { var usage = await this.api('/web/usage'); this.usage = { loaded: true, busy: false, totals: usage.totals, rows: usage.rows, more: usage.more, keepDays: usage.keepDays }; } catch (e) {}
    },
    // A setting that is on while the model in use cannot take it: said without having to open the help.
    idleNote(meta) {
      if (meta.key === 'THINKING_EFFORT') return this.config.effortRefused && this.inEffect(meta) !== 'auto' ? '当前模型不支持，按默认强度发送' : '';
      var gpt = this.config.gpt;
      var needs = { GPT_PRO: 'pro', GPT_FLEX: 'flex' }[meta.key];
      if (!gpt || !needs || this.inEffect(meta) !== 'on') return '';
      if (needs === 'pro' && /gpt.*-pro(?![a-z])/i.test(gpt.model)) return '当前模型已是 Pro 版本，无需开启';
      if (!gpt[needs]) return '当前模型不支持，按普通模式发送';
      if (gpt.refused) return '当前中转服务未响应，暂按普通模式发送';
      return '';
    },
    // The avatar: a square from the picture she picks, made 512 pixels.
    async pickAvatar(event) {
      var file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file || this.avatarBusy) return;
      this.avatarBusy = true;
      var on = this.resident;
      try {
        var blob = await shrinkPicture(file, 512, true);
        // Made small for the resident it was picked for: not for one switched to meanwhile.
        if (on !== this.resident || !this.authed) return;
        this.identity = await this.api('/web/avatar', { method: 'POST', raw: blob, type: blob.type });
        this.notify('头像已更新');
      } catch (error) {
        if (!error.moved) this.notify(error.message);
      } finally {
        this.avatarBusy = false;
      }
    },
    async removeAvatar() {
      if (!confirm('移除头像？')) return;
      try { this.identity = await this.api('/web/avatar/remove', { method: 'POST', body: {} }); } catch (error) { if (!error.moved) this.notify(error.message); }
    },
    // ---- the wallpaper: a picture of theirs behind this resident's chat ----
    async loadWallpaper() { this.hangWallpaper(await this.api('/web/wallpaper', { blob: true })); },
    // Behind the chat only: a page of text and switches stays readable.
    hung() { return this.authed && Boolean(this.wallpaper) && (this.view === 'chat' || this.view === 'group'); },
    // An empty answer: there is none.
    hangWallpaper(blob) {
      if (this.wallpaper) URL.revokeObjectURL(this.wallpaper);
      this.wallpaper = blob && blob.size ? URL.createObjectURL(blob) : '';
    },
    async pickWallpaper(event) {
      var file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file || this.wallpaperBusy) return;
      this.wallpaperBusy = true;
      var on = this.resident;
      try {
        var blob = await shrinkPicture(file, 2048, false);
        if (blob.size > 2 * 1024 * 1024) blob = await shrinkPicture(blob, 1440, false);
        if (on !== this.resident || !this.authed) return;
        await this.api('/web/wallpaper', { method: 'POST', raw: blob, type: blob.type });
        this.hangWallpaper(blob);
      } catch (error) {
        if (!error.moved) this.notify(error.message || '图片无法读取');
      } finally {
        this.wallpaperBusy = false;
      }
    },
    async removeWallpaper() {
      try {
        await this.api('/web/wallpaper/remove', { method: 'POST', body: {} });
        this.hangWallpaper(null);
      } catch (error) { if (!error.moved) this.notify(error.message); }
    },
    startName() {
      this.nameEdit = { open: true, text: this.identity.name, busy: false };
      this.$nextTick(function () { var el = document.querySelector('.name-edit input'); if (el) el.focus(); });
    },
    async saveName() {
      if (this.nameEdit.busy) return;
      var text = this.nameEdit.text.trim();
      this.nameEdit.busy = true;
      try {
        await this.api('/web/config', { method: 'POST', body: { key: 'RESIDENT_NAME', text: text === '住户' ? '' : text } });
        var data = await this.api('/web/check');
        this.identity = { name: data.name || '住户', avatar: data.avatar || null };
        this.nameEdit.open = false;
      } catch (error) {
        this.notify(error.message);
        this.nameEdit.busy = false;
      }
    },

    // ---- persona ----
    async loadPersona() {
      this.persona = await this.api('/web/persona');
      this.personaLoaded = true;
    },
    async openSettings() {
      try {
        await this.loadPersona();
      } catch (error) {
        this.notify(error.message);
        return;
      }
      // Its switch (PERSONA_EDIT) is a setting: opened from the chat, the settings may not be read yet.
      if (!this.field('PERSONA_EDIT')) await this.loadConfig();
      this.personaDraft = this.persona.text;
      this.view = 'persona';
      this.$nextTick(function () {
        var el = document.querySelector('.persona-edit');
        if (el && matchMedia('(pointer: fine)').matches) el.focus();
      });
    },
    async savePersona() {
      if (this.savingPersona) return;
      this.savingPersona = true;
      try {
        this.persona = await this.api('/web/persona', { method: 'POST', body: { text: this.personaDraft } });
        this.personaDraft = this.persona.text;
        this.notify(this.persona.text ? '已保存，下一条消息起生效' : '已清空，使用默认人设');
        if (this.view === 'persona' && (!this.paned || !this.rowOf())) this.goBack();
      } catch (error) {
        this.notify(error.message);
      } finally {
        this.savingPersona = false;
      }
    },
  };
}
