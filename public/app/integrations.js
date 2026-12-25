function residentIntegrationsPage(getEpoch) {
function emptySiteDraft() {
  return { site: '', lines: [{ name: 'Authorization', value: '' }] };
}

  return {
    mcp: { servers: [] },
    mcpDraft: { name: '', url: '', key: '' },
    // What was typed here and not added goes with the resident it was for.
    freshDrafts() {
      this.mcpDraft = { name: '', url: '', key: '' };
      this.playgroundDraft = { repo: '', commit: '', key: '', manifest: '' };
      this.siteDraft = emptySiteDraft();
      this.stickerLink = '';
      this.sectionAdd = false;
      this.sliding = null;
    },
    mcpBusy: '',
    mcpError: '',
    playground: { packages: [], max: 8 },
    playgroundDraft: { repo: '', commit: '', key: '', manifest: '' },
    playgroundBusy: '',
    playgroundError: '',
    playgroundOpen: '',
    playgroundMementos: { id: '', name: '', notes: [], keep: {} },
    playgroundResult: '',
    sites: [],
    siteDraft: emptySiteDraft(),
    siteBusy: '',
    siteError: '',
    stickers: { on: true, packs: [], left: 0 },
    stickerBusy: '',
    stickerError: '',
    stickerSkipped: [],
    stickerLink: '',
    openPack: '',
    // ---- other MCP servers ----
    async loadMcp() {
      this.mcp = await this.api('/web/mcp');
    },
    mcpText(server) {
      if (server.state === 'ready') return server.tools + ' 个工具，每轮约 ' + server.tokens + ' token';
      if (server.state === 'authenticating') return '等待授权';
      if (server.state === 'connecting' || server.state === 'connected' || server.state === 'discovering') return '正在连接…';
      return '未连接';
    },
    async addMcp() {
      var draft = this.mcpDraft;
      var url = draft.url.trim();
      if (this.mcpBusy || !url) return;
      var epoch = getEpoch();
      this.mcpBusy = 'add';
      this.mcpError = '';
      try {
        var result = await this.api('/web/mcp', { method: 'POST', body: { name: draft.name.trim(), url: url, key: draft.key.trim() } });
        if (epoch !== getEpoch()) return;
        this.mcp = result;
        this.mcpDraft = { name: '', url: '', key: '' };
        this.sectionAdd = false;
        if (result.authUrl) {
          if (this.view === 'config' && this.configSection === 'mcp') this.openAuth(result.authUrl);
        } else {
          this.notify('已连接，下一条消息起生效');
        }
      } catch (error) {
        if (!error.moved && epoch === getEpoch()) this.mcpError = error.message;
      } finally {
        this.mcpBusy = '';
      }
    },
    // A server that dropped is tried again where it is; one waiting for a sign-in just shows how it is now.
    async retryMcp(server) {
      if (this.mcpBusy) return;
      this.mcpBusy = server.id;
      this.mcpError = '';
      try {
        this.mcp = server.state === 'not-connected' || server.state === 'failed' || server.state === 'authenticating'
          ? await this.api('/web/mcp/retry', { method: 'POST', body: { id: server.id } })
          : await this.api('/web/mcp');
      } catch (error) {
        this.mcpError = error.message;
      } finally {
        this.mcpBusy = '';
      }
    },
    async removeMcp(server) {
      if (this.mcpBusy || !confirm('断开与 ' + server.name + ' 的连接？')) return;
      this.mcpBusy = server.id;
      try {
        this.mcp = await this.api('/web/mcp/remove', { method: 'POST', body: { id: server.id } });
        this.notify('已断开');
      } catch (error) {
        this.mcpError = error.message;
      } finally {
        this.mcpBusy = '';
      }
    },

    // ---- the amusement park: play packages that are MCP services elsewhere ----
    async loadPlayground() {
      this.playground = await this.api('/web/playground');
    },
    playgroundText(pkg) {
      var state = !pkg.enabled ? '已关闭' : pkg.state === 'ready' ? pkg.tools.length + ' 个工具' : '连接失败';
      return state + ' · ' + pkg.notes + ' 条记录';
    },
    async installPlayground() {
      if (this.playgroundBusy) return;
      var draft = this.playgroundDraft;
      var body = { key: draft.key.trim() };
      if (draft.manifest.trim()) {
        try {
          body.manifest = JSON.parse(draft.manifest);
        } catch (error) {
          this.playgroundError = '清单不是有效的 JSON';
          return;
        }
      } else {
        if (!draft.repo.trim()) return;
        body.repo = draft.repo.trim();
        if (draft.commit.trim()) body.commit = draft.commit.trim();
      }
      this.playgroundBusy = 'install';
      this.playgroundError = '';
      this.playgroundResult = '';
      try {
        var result = await this.api('/web/playground/install', { method: 'POST', body: body });
        this.playground = { packages: result.packages, max: this.playground.max };
        this.playgroundDraft = { repo: '', commit: '', key: '', manifest: '' };
        this.sectionAdd = false;
        this.notify('已安装，启用后生效');
      } catch (error) {
        this.playgroundError = error.message;
      } finally {
        this.playgroundBusy = '';
      }
    },
    async togglePlayground(pkg) {
      if (this.playgroundBusy) return;
      this.playgroundBusy = pkg.id;
      this.playgroundError = '';
      try {
        var result = await this.api('/web/playground/toggle', { method: 'POST', body: { id: pkg.id, on: !pkg.enabled } });
        this.playground.packages = this.playground.packages.map(function (item) { return item.id === result.package.id ? result.package : item; });
        this.notify(result.package.enabled ? '已启用，下一条消息起生效' : '已关闭，进度保留');
      } catch (error) {
        this.playgroundError = error.message;
      } finally {
        this.playgroundBusy = '';
      }
    },
    async openUninstall(pkg) {
      if (this.playgroundOpen === pkg.id) { this.playgroundOpen = ''; return; }
      this.playgroundError = '';
      this.playgroundResult = '';
      try {
        var data = await this.api('/web/playground/mementos?id=' + encodeURIComponent(pkg.id));
        this.playgroundMementos = { id: pkg.id, name: data.package.name, notes: data.notes, keep: {} };
        this.playgroundOpen = pkg.id;
      } catch (error) {
        this.playgroundError = error.message;
      }
    },
    async uninstallPlayground(pkg, keepChosen) {
      if (this.playgroundBusy) return;
      var mementos = this.playgroundMementos;
      var keep = keepChosen && mementos.id === pkg.id
        ? mementos.notes.filter(function (note) { return mementos.keep[note.id]; }).map(function (note) { return note.id; })
        : [];
      if (!keepChosen && !confirm('卸载「' + pkg.name + '」？此玩法包的记录将全部删除。')) return;
      this.playgroundBusy = pkg.id;
      this.playgroundError = '';
      try {
        var result = await this.api('/web/playground/uninstall', { method: 'POST', body: { id: pkg.id, keep: keep } });
        this.playgroundOpen = '';
        // What the server still finds of it when it looks again: nothing, when all went well.
        var left = result.remaining.notes + result.remaining.tools + result.remaining.packages;
        this.playgroundResult = '已卸载' + (result.kept ? '，' + result.kept + ' 条记录已存入长期记忆' : '') + (left ? '，仍有 ' + left + ' 项未清除' : '');
        await this.loadPlayground();
        this.notify('已卸载');
      } catch (error) {
        this.playgroundError = error.message;
      } finally {
        this.playgroundBusy = '';
      }
    },

    // ---- keys for sites web_fetch reads ----
    /** What kind of key the rows are for, told by their names. */
    siteKind() {
      var names = this.siteDraft.lines.map(function (line) { return line.name.trim().toLowerCase(); }).join(' ');
      return { authorization: 'token', cookie: 'cookie', 'cf-access-client-id cf-access-client-secret': 'access' }[names] || 'other';
    },
    /** Fills in the names a common kind of key needs; values already typed stay. */
    sitePreset(kind) {
      if (kind === this.siteKind()) return;
      var names = { access: ['CF-Access-Client-Id', 'CF-Access-Client-Secret'], token: ['Authorization'], cookie: ['Cookie'], other: [''] }[kind];
      var typed = this.siteDraft.lines.filter(function (line) { return line.value.trim(); }).map(function (line) { return line.value; });
      this.siteDraft.lines = names.map(function (name, index) { return { name: name, value: typed[index] || '' }; });
    },
    /** The key as the resident reads it, one "Name: value" per line, or '' while a row is half filled. */
    siteKeyText() {
      var lines = this.siteDraft.lines
        .map(function (line) {
          var name = String(line.name || '').trim().replace(/\s*[:：]+$/, '');
          // A value may be pasted with its name in front, as Cloudflare's copy button gives it.
          var value = String(line.value || '').trim();
          if (name && value.toLowerCase().indexOf(name.toLowerCase()) === 0) value = value.slice(name.length).replace(/^\s*[:：]\s*/, '');
          // A bare token for Authorization goes as a bearer token.
          if (name.toLowerCase() === 'authorization' && value && !/\s/.test(value)) value = 'Bearer ' + value;
          return { name: name, value: value };
        })
        .filter(function (line) { return line.name || line.value; });
      if (!lines.length || lines.some(function (line) { return !line.name || !line.value; })) return '';
      return lines.map(function (line) { return line.name + ': ' + line.value; }).join('\n');
    },
    async loadSites() {
      this.sites = (await this.api('/web/sites')).sites;
    },
    // A saved key cannot be read back, only replaced: the form gets its site and header names, and the new values go in.
    editSite(site) {
      if (this.siteBusy) return;
      this.siteError = '';
      var names = site.names && site.names.length ? site.names : [''];
      this.siteDraft = { site: site.host, lines: names.map(function (name) { return { name: name, value: '' }; }) };
    },
    siteReplacing() {
      var host = this.siteDraft.site.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      return Boolean(host) && this.sites.some(function (site) { return site.host === host; });
    },
    // Only the Xiaohongshu/rednote Cookie row gets the one-time copy button; other site keys stay as they are.
    isXhsCookie(site) {
      var hosts = ['www.xiaohongshu.com', 'xiaohongshu.com', 'www.rednote.com', 'rednote.com'];
      return hosts.includes(String(site.host).toLowerCase()) && (site.names || []).some(function (name) { return name.toLowerCase() === 'cookie'; });
    },
    applySiteToAll(site) {
      return this.applyToAll([{ host: site.host }], '小红书 Cookie');
    },
    // The form for a new one, or shut again.
    toggleSite() {
      this.sectionAdd = !this.sectionAdd;
      this.siteError = '';
      this.siteDraft = emptySiteDraft();
    },
    async addSite() {
      if (this.siteBusy) return;
      var replacing = this.siteReplacing();
      this.siteBusy = 'add';
      this.siteError = '';
      try {
        this.sites = (await this.api('/web/sites', { method: 'POST', body: { site: this.siteDraft.site.trim(), key: this.siteKeyText() } })).sites;
        this.siteDraft = emptySiteDraft();
        this.sectionAdd = false;
        this.notify(replacing ? '已更新，下一条消息起生效' : '已保存，下一条消息起生效');
      } catch (error) {
        this.siteError = error.message;
      } finally {
        this.siteBusy = '';
      }
    },
    async removeSite(site) {
      if (this.siteBusy || !confirm('删除 ' + site.host + ' 的密钥？')) return;
      this.siteBusy = site.host;
      try {
        this.sites = (await this.api('/web/sites/remove', { method: 'POST', body: { host: site.host } })).sites;
        this.notify('已删除');
      } catch (error) {
        this.siteError = error.message;
      } finally {
        this.siteBusy = '';
      }
    },

    // ---- stickers ----
    async loadStickers() {
      this.stickers = await this.api('/web/stickers');
    },
    packText(pack) {
      var from = { zip: 'ZIP', telegram: 'Telegram 贴纸包', own: '住户绘制' }[pack.source] || '';
      return pack.stickers.length + ' 张，' + from + (pack.enabled ? '，每轮约 ' + pack.tokens + ' token' : '');
    },
    async stickerCall(busy, path, body, done) {
      if (this.stickerBusy) return;
      this.stickerBusy = busy;
      this.stickerError = '';
      try {
        var result = await this.api(path, body);
        this.stickers = result;
        this.stickerSkipped = result.skipped || [];
        if (done) this.notify(done);
        return true;
      } catch (error) {
        this.stickerError = error.message;
        return false;
      } finally {
        this.stickerBusy = '';
      }
    },
    async importStickerLink() {
      var link = this.stickerLink.trim();
      if (!link) return;
      if (await this.stickerCall('link', '/web/stickers/import', { method: 'POST', body: { url: link } }, '已添加，下一条消息起生效')) { this.stickerLink = ''; this.sectionAdd = false; }
    },
    async importStickerFile(event) {
      var input = event.target;
      var file = input.files && input.files[0];
      input.value = '';
      if (!file) return;
      if (file.size > 16 * 1024 * 1024) { this.stickerError = 'ZIP 文件不能超过 16 MB'; return; }
      await this.stickerCall('file', '/web/stickers/import?name=' + encodeURIComponent(file.name), { method: 'POST', raw: file, type: 'application/zip' }, '已添加，下一条消息起生效');
    },
    togglePack(pack) {
      this.stickerCall(pack.id, '/web/stickers/pack', { method: 'POST', body: { id: pack.id, on: !pack.enabled } }, pack.enabled ? '已关闭' : '已启用');
    },
    removePack(pack) {
      if (!confirm('删除「' + pack.name + '」？')) return;
      this.stickerCall(pack.id, '/web/stickers/remove', { method: 'POST', body: { id: pack.id } }, '已删除');
    },
    removeSticker(pack, sticker) {
      if (!confirm('删除 ' + pack.id + '/' + sticker.name + '？')) return;
      this.stickerCall(sticker.key, '/web/stickers/delete', { method: 'POST', body: { key: sticker.key } }, '已删除');
    },
    editSticker(sticker, when) {
      if (when.trim() === sticker.when) return;
      this.stickerCall(sticker.key, '/web/stickers/edit', { method: 'POST', body: { key: sticker.key, when: when } }, '已保存');
    },
  };
}
