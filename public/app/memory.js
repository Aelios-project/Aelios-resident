// 长期记忆: what Aelios remembers (src/resident/memory-service.ts), in three lists, and one of them opened as a page of
// its own. The connection to Aelios is the last line here; without one its settings are all there is.
function residentMemoryPage() {
  // Each ask for a list, and each entry opened, so only the latest one's answer is shown.
  var asks = 0;
  var opens = 0;
  // How far down the list was when an entry was opened from it.
  var listTop = 0;

  // `q`: the words it was searched for; '' for all of them.
  function noList() { return { ask: 0, loaded: false, busy: false, error: '', items: [], next: null, q: '' }; }
  // ready: null until Aelios has answered; false when this key cannot reach this resident's space.
  function noMemory() {
    return { tab: 'memory', q: '', ready: null, linkOpen: false, link: '', why: '', choices: [], linking: false, entry: null, lists: { memory: noList(), precious: noList(), notebook: noList() } };
  }

  return {
    MEMORY_TABS: [
      { id: 'memory', label: '记忆', empty: '暂无记忆' },
      { id: 'precious', label: '珍贵', empty: '暂无珍贵记忆' },
      { id: 'notebook', label: '小本本', empty: '暂无笔记' }
    ],
    memory: noMemory(),
    resetMemory() {
      opens += 1;
      this.memory = noMemory();
    },

    // ---- the lists ----
    openMemory() {
      opens += 1;
      Object.assign(this.memory, { entry: null, linkOpen: false });
      this.configMore = false;
      this.configError = {};
      this.helpOpen = {};
      this.view = 'memory';
      if (!this.field('AELIOS_URL')) this.loadConfig();
      // What was there is shown until the new answer comes; the other two ask again once they are looked at.
      for (var tab in this.memory.lists) this.memory.lists[tab].loaded = false;
      this.$nextTick(() => { if (this.$refs.memory) this.$refs.memory.scrollTop = 0; });
      this.linkMemory();
      return this.loadMemory(this.memory.tab);
    },
    // Which of Aelios' assistants this resident is. Settled for nearly everyone, and answered at once then; left
    // half way, this goes on with it. With `slug`: the one chosen, '' for a new one.
    async linkMemory(slug) {
      var memory = this.memory;
      if (memory.linking) return;
      memory.linking = true;
      try {
        var said = await this.api('/web/memory/link', slug === undefined ? {} : { method: 'POST', body: { slug: slug } });
        if (this.memory !== memory) return;
        // Finished since the page was told it was not.
        var moved = said.moved || (memory.link === 'pending' && said.state === 'ready');
        Object.assign(memory, { link: said.state, why: said.reason || '', choices: said.choices || [] });
        if (moved) await this.memoryLinked();
        else if (slug !== undefined && said.state === 'pending') this.notify('未完成，请重试');
      } catch (error) {
        if (error.moved || this.memory !== memory) return;
        memory.link = memory.link || 'ready';
        if (slug !== undefined) this.notify(error.message);
      } finally {
        memory.linking = false;
      }
    },
    async memoryLinked() {
      var typed = this.config.fields.some((f) => this.configDirty(f.key));
      var [check, config] = await Promise.all([this.api('/web/check'), this.api('/web/config')]);
      this.aelios = Boolean(check.aelios);
      this.config = config;
      if (!typed) this.fillDrafts();
      this.loadModel().catch(function () {});
      this.memoryMoved(check.link);
    },
    // The lists wait for that answer: until one is chosen they would be another assistant's.
    memoryShown() { return this.aelios && Boolean(this.memory.link) && this.memory.link !== 'choose'; },
    linkSaid() {
      if (this.memory.link === 'pending') return '未完成';
      return !this.memoryShown() || this.memoryList().error || this.memory.ready === false ? '' : '已连接';
    },
    memoryList() { return this.memory.lists[this.memory.tab]; },
    memoryEmpty() {
      if (this.memoryList().q) return '未找到相关记忆';
      return this.MEMORY_TABS.find((tab) => tab.id === this.memory.tab).empty;
    },
    showMemoryTab(tab) {
      this.memory.tab = tab;
      var list = this.memoryList();
      if (!list.busy && (!list.loaded || list.error)) return this.loadMemory(tab);
    },
    async loadMemory(tab, more) {
      var list = this.memory.lists[tab];
      if (!this.aelios || more && (list.busy || !list.next)) return;
      var ask = list.ask = ++asks;
      var latest = () => this.memory.lists[tab] === list && list.ask === ask;
      list.busy = true;
      list.error = '';
      try {
        var query = list.q ? '?q=' + encodeURIComponent(list.q) : more ? '?cursor=' + encodeURIComponent(list.next) : '';
        var data = await this.api('/web/memory' + (tab === 'memory' ? query : '/' + tab));
        if (!latest()) return;
        // One changed meanwhile moves in the order and can come again on the next page.
        var before = more ? list.items : [];
        var had = before.map(function (item) { return item.id; });
        list.items = before.concat(data.items.filter(function (item) { return had.indexOf(item.id) < 0; }));
        list.next = data.next;
        list.loaded = true;
        this.memory.ready = data.ready;
      } catch (error) {
        if (latest() && !error.moved) list.error = error.message;
      } finally {
        if (latest()) list.busy = false;
      }
    },
    // On Enter, or once the box is emptied.
    searchMemory(words) {
      var list = this.memory.lists.memory;
      if (words.trim() === list.q) return;
      Object.assign(list, { q: words.trim(), items: [], next: null, loaded: false });
      return this.loadMemory('memory');
    },
    memoryDay(date) {
      var day = new Date(date);
      if (!date || isNaN(day)) return '';
      var pad = function (n) { return String(n).padStart(2, '0'); };
      return day.getFullYear() + '-' + pad(day.getMonth() + 1) + '-' + pad(day.getDate());
    },
    // The connection was changed: what is here was the last one's.
    memoryMoved(link) {
      var typed = this.config.fields.some((f) => this.configDirty(f.key));
      var linkOpen = this.memory.linkOpen || typed;
      this.resetMemory();
      Object.assign(this.memory, { linkOpen: linkOpen, link: link || '' });
      if (this.view !== 'memory') return;
      this.linkMemory();
      return this.loadMemory('memory');
    },

    // ---- one of them ----
    async openEntry(kind, item) {
      var open = ++opens;
      listTop = this.$refs.memory ? this.$refs.memory.scrollTop : 0;
      var paged = kind === 'notebook';
      this.memory.entry = { kind: kind, id: item.id, name: item.name || '', date: item.date, text: item.text || '', draft: item.text || '',
        seen: item.seen, sourced: Boolean(item.sourced), proofread: false, edit: kind === 'memory', loading: paged, busy: false, error: '' };
      if (!paged) return;
      var entry = this.memory.entry;
      try {
        var page = await this.api('/web/memory/page?id=' + encodeURIComponent(item.id));
        if (open === opens) Object.assign(entry, { name: page.name, date: page.date, text: page.text, draft: page.text, edit: true });
      } catch (error) {
        if (!error.moved) entry.error = error.message;
      } finally {
        entry.loading = false;
      }
    },
    entryTitle() {
      var entry = this.memory.entry;
      return !entry ? '' : entry.kind === 'notebook' ? entry.name : entry.kind === 'precious' ? '珍贵' : '记忆';
    },
    // Its words are on the page: one that could not be read is not deleted unseen.
    entryRead() {
      var entry = this.memory.entry;
      return Boolean(entry && (entry.kind !== 'notebook' || entry.edit));
    },
    entryDirty() {
      var entry = this.memory.entry;
      return Boolean(entry && entry.edit && entry.draft !== entry.text);
    },
    closeEntry() {
      if (this.entryDirty() && !confirm('有未保存的更改，是否放弃？')) return;
      this.dropEntry();
    },
    dropEntry() {
      opens += 1;
      this.memory.entry = null;
      this.$nextTick(() => { if (this.$refs.memory) this.$refs.memory.scrollTop = listTop; });
    },
    async saveEntry() {
      var entry = this.memory.entry;
      if (!this.entryDirty() || entry.busy || !entry.draft.trim()) return;
      var open = opens;
      var sent = entry.draft;
      var memory = entry.kind === 'memory';
      entry.busy = true;
      entry.error = '';
      try {
        var saved = null;
        for (var seen = memory ? entry.seen : entry.date; !saved;) {
          try {
            saved = await this.api('/web/memory/save', { method: 'POST', body: Object.assign({ kind: entry.kind, id: entry.id, text: sent, seen: seen }, entry.sourced && entry.proofread ? { proofread: true } : {}) });
          } catch (error) {
            if (error.status !== 409 || memory) throw error;
            // Written by the resident since: over that one only, so one written while this is asked is asked about again.
            seen = (await this.api('/web/memory/page?id=' + encodeURIComponent(entry.id))).date;
            if (open !== opens || !confirm('此页在编辑期间已更新，是否覆盖？')) return;
          }
        }
        var row = this.memory.lists[entry.kind].items.find(function (item) { return item.id === entry.id; });
        if (row) Object.assign(row, memory ? { text: saved.text, seen: saved.seen, sourced: saved.sourced } : { date: saved.date });
        this.notify('已保存');
        if (open !== opens) return;
        Object.assign(entry, { text: saved.text, date: saved.date, seen: saved.seen, sourced: Boolean(saved.sourced) });
        // Typed on while it was being saved: that is still to be saved.
        if (entry.draft === sent) this.dropEntry();
      } catch (error) {
        if (!error.moved) entry.error = error.message;
        // Changed elsewhere since: the list gets it as it is now, for when this is opened again.
        if (memory && error.status === 409 && open === opens) this.loadMemory('memory');
      } finally {
        entry.busy = false;
      }
    },
    async deleteEntry() {
      var entry = this.memory.entry;
      if (!this.entryRead() || entry.busy) return;
      var asked = { memory: '删除这条记忆？由它整理出的记忆会一并删除。', precious: '删除这条珍贵记忆？', notebook: '删除「' + entry.name + '」？删除后无法恢复。' }[entry.kind];
      if (!confirm(asked)) return;
      var open = opens;
      entry.busy = true;
      entry.error = '';
      try {
        var gone = (await this.api('/web/memory/delete', { method: 'POST', body: { kind: entry.kind, id: entry.id } })).gone;
        var list = this.memory.lists[entry.kind];
        list.items = list.items.filter(function (item) { return gone.indexOf(item.id) < 0; });
        this.notify('已删除');
        if (open === opens) this.dropEntry();
      } catch (error) {
        if (!error.moved) entry.error = error.message;
      } finally {
        entry.busy = false;
      }
    },
    // The keyboard makes the box shorter from below: the line being typed on stays in sight. Only a copy of the box's
    // text can say where that line is.
    keepCaret(el) {
      new ResizeObserver(function () {
        if (document.activeElement !== el) return;
        var style = getComputedStyle(el);
        var copy = document.createElement('div');
        ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'padding'].forEach(function (name) { copy.style[name] = style[name]; });
        Object.assign(copy.style, { position: 'fixed', visibility: 'hidden', boxSizing: 'border-box', width: el.clientWidth + 'px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word' });
        copy.textContent = el.value.slice(0, el.selectionEnd) + '\u200b';
        document.body.appendChild(copy);
        el.scrollTop = Math.max(el.scrollTop, copy.offsetHeight - el.clientHeight);
        copy.remove();
      }).observe(el);
    }
  };
}
