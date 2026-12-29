function residentMaintenancePage() {
  return {
    answer: { open: false, title: '', text: '', busy: false },
    alarmEdit: { open: false, id: '', kind: '', date: '', time: '', note: '', busy: false, error: '' },
    letter: { canRetry: false, write: null, delivery: { pending: 0, failed: 0, blocked: 0, latest: null } },
    letterBusy: '',
    update: { open: false, info: null, was: '', token: '', busy: '', error: '' },
    letterError: '',
    alarms: { on: false, limit: 10, alarms: [] },
    alarmBusy: '',
    alarmError: '',
    // ---- slash commands, as buttons ----
    async handoff() {
      this.panel = '';
      if (!confirm('将较早的聊天整理成一封交接信？')) return;
      this.answer = { open: true, title: '交接信', text: '', busy: true };
      try {
        var result = await this.api('/web/command', { method: 'POST', body: { name: 'handoff' } });
        this.answer = { open: true, title: '交接信', text: result.text, busy: false };
        await this.refresh().catch(function () {});
        this.loadLetter().catch(function () {});
      } catch (error) {
        this.answer = { open: true, title: '交接信', text: error.message, busy: false };
      }
    },

    async newWindow() {
      this.panel = '';
      if (this.replying()) { this.notify('正在回复，请稍后再试'); return; }
      if (!confirm('开始新对话？\n\n聊天记录会保留，可以查看和搜索。接下来的对话不再带上之前的内容，长期记忆仍然可用。')) return;
      try {
        var result = await this.api('/web/command', { method: 'POST', body: { name: 'new' } });
        await this.refresh(true).catch(function () {});
        this.nearBottom = true;
        this.scrollSoon(true);
        this.notify('已开始新对话');
      } catch (error) {
        this.notify(error.message);
      }
    },

    // ---- alarms: cards in the chat, and moving one ----
    editAlarm(alarm) {
      if (!alarm || !alarm.edit) return;
      this.alarmEdit = { open: true, id: alarm.id, kind: alarm.edit, date: alarm.date, time: alarm.time, note: alarm.note, busy: false, error: '' };
    },
    async saveAlarm() {
      var edit = this.alarmEdit;
      if (edit.busy) return;
      edit.busy = true;
      edit.error = '';
      try {
        this.alarms = await this.api('/web/alarms/edit', { method: 'POST', body: { id: edit.id, when: edit.kind === 'date' ? edit.date + ' ' + edit.time : edit.time } });
        this.alarmEdit.open = false;
        this.notify('已保存');
      } catch (error) {
        edit.error = error.message;
      } finally {
        edit.busy = false;
      }
    },

    // ---- writing a letter and delivering the already-written letter are separate states ----
    setLetter(data) {
      data = data || {};
      var count = function (n) { return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; };
      var time = function (n) { return Number.isFinite(n) && n >= 0 && n <= 8640000000000000 ? n : null; };
      var text = function (s) { return typeof s === 'string' ? s : ''; };
      var write = data.write;
      var delivery = data.delivery || {};
      var latest = delivery.latest;
      this.letter = {
        canRetry: data.canRetry === true,
        write: write ? { state: text(write.state), at: time(write.at), error: text(write.error) } : null,
        delivery: {
          pending: count(delivery.pending), failed: count(delivery.failed), blocked: count(delivery.blocked),
          latest: latest ? { id: text(latest.id), at: time(latest.at), status: text(latest.status), attempts: count(latest.attempts), lastError: text(latest.lastError), sentAt: time(latest.sentAt) } : null
        }
      };
    },
    // How the last letter went, in one line: written or not, and whether Aelios has it.
    letterLine() {
      var write = this.letter.write;
      var sending = this.letter.delivery;
      var latest = sending.latest;
      if (write && (write.state === 'writing' || write.state === 'recovering')) return '正在写…';
      if (write && write.state === 'failed') return '上一封未完成，聊天内容已保留';
      var at = write && write.state === 'written' && write.at !== null ? write.at : latest && latest.at;
      if (!at) return write && write.state === 'empty' ? '暂无可整理的内容' : '尚未写过交接信';
      var went = latest ? { sent: '，已保存到 Aelios', pending: '，正在保存到 Aelios', failed: '，未能保存到 Aelios', blocked: '，Aelios 设置已变更，暂停保存' }[latest.status] || '' : '';
      var left = sending.failed + sending.blocked - (latest && (latest.status === 'failed' || latest.status === 'blocked') ? 1 : 0);
      return this.fmt(at) + ' 已写好' + went + (left > 0 ? '，另有 ' + left + ' 封未保存' : '');
    },
    letterCanRetry() {
      return this.letter.canRetry;
    },
    async loadLetter() {
      if (this.letterBusy) return;
      this.letterBusy = 'load';
      this.letterError = '';
      try {
        this.setLetter(await this.api('/web/letter'));
      } catch (error) {
        this.letterError = '交接信状态加载失败：' + error.message;
      } finally {
        this.letterBusy = '';
      }
    },
    async retryLetter() {
      if (this.letterBusy || this.configBusy || !this.letterCanRetry()) return;
      this.letterBusy = 'retry';
      this.letterError = '';
      try {
        // The server retries all failed/blocked deliveries, checking their original target again. No model call.
        this.setLetter(await this.api('/web/letter/retry', { method: 'POST' }));
        this.notify(this.letterCanRetry() ? '仍有未送达的交接信' : '已重新发送');
      } catch (error) {
        this.letterError = '重新发送失败：' + error.message;
      } finally {
        this.letterBusy = '';
      }
    },

    // ---- one-click update from the signed releases (src/self-update.ts) ----
    async loadUpdate(fresh) {
      try {
        this.update.info = await this.api('/web/update' + (fresh ? '?fresh=1' : ''));
        if (!this.update.was) this.update.was = this.update.info.current;
        this.update.error = '';
      } catch (error) {
        // Being replaced is what an update does: the line above says so already.
        var switching = error.status === 503 && this.update.info && this.update.info.state === 'running';
        if (!error.moved && !switching) this.update.error = error.message;
      }
      // While it runs, look again every few seconds.
      clearTimeout(this.updateTimer);
      var info = this.update.info;
      var theirs = Boolean(info && info.aelios && info.aelios.state === 'running');
      // A slow Aelios answers after the rest: ask again for it.
      var late = Boolean(info && info.asking && (this.update.open || !info.aelios));
      if (late || (this.update.open && info && (info.state === 'running' || theirs))) {
        this.updateTimer = setTimeout(() => this.loadUpdate(false), late ? 1500 : info.state === 'running' ? 3000 : 10000);
      }
    },
    toggleUpdate() {
      this.update.open = !this.update.open;
      if (this.update.open) this.loadUpdate(true);
    },
    updateSummary() {
      var info = this.update.info;
      if (!info) return '';
      if (info.state === 'running') return '正在更新';
      if (info.aelios) {
        if (this.updateCan()) return '可更新';
        if (this.updateNeeds()) return '需要设置';
        return info.aelios.state === 'running' ? '正在更新' : info.current || '';
      }
      if (info.newer) return info.latest + ' 可更新';
      return info.current || '';
    },
    updateNeeds() {
      var info = this.update.info;
      if (info && info.aelios) return this.updateCan() || (info.state !== 'running' && (info.newer || info.aelios.badToken || ['setup', 'connect'].includes(info.aelios.state)));
      return Boolean(info && (info.newer || info.state === 'failed'));
    },
    // Aelios is updated along with it: two rows, and one button for both.
    updateRows() {
      var info = this.update.info;
      if (!info || !info.aelios) return [];
      var theirs = info.aelios;
      var line = (now, next) => (now || '未知版本') + (next ? ' → ' + next : '');
      return [
        { name: '127号公寓', text: info.current || info.newer ? line(info.current, info.newer && info.latest) : '手动部署' },
        { name: 'Aelios', link: theirs.state === 'connect' ? theirs.admin : '',
          text: theirs.state === 'unreachable' ? '无法连接' : theirs.state === 'running' ? '正在更新'
            : line(theirs.current, theirs.state === 'current' ? '' : theirs.latest || (theirs.state === 'available' && '新版本')) }
      ];
    },
    updateCan() {
      var info = this.update.info;
      // With a token Aelios cannot use it would only fail again: another one is pasted first.
      return Boolean(info && info.state !== 'running' && (info.canUpdate || (info.aelios && !info.aelios.badToken && ['available', 'failed'].includes(info.aelios.state))));
    },
    // A token is missing on one side or the other; it is pasted once for both.
    updateAsks() {
      var info = this.update.info;
      return Boolean(info && (info.aelios ? info.state !== 'running' && (!info.connected || info.aelios.state === 'setup' || info.aelios.badToken) : !info.connected));
    },
    // The page is older than what it is talking to.
    updateReload() {
      var info = this.update.info;
      if (!info || info.state !== 'done') return false;
      return Boolean((info.goal && info.goal !== info.current) || (this.update.was && this.update.was !== info.current));
    },
    updateTheirError() {
      var info = this.update.info;
      return info && info.aelios && info.aelios.error && info.state !== 'running' ? info.aelios.error : '';
    },
    // What is wrong with Aelios' token is said where the next one goes, and nowhere else.
    updateTokenHint() {
      var theirs = this.update.info && this.update.info.aelios;
      return theirs && (theirs.badToken || theirs.state === 'setup') && theirs.error || '首次更新需要 Cloudflare Token：选择账号并创建后，粘贴到此处';
    },
    updateLine() {
      var info = this.update.info;
      if (!info) return this.update.error ? '' : '正在检查更新…';
      if (info.aelios) {
        if (info.state === 'running') return '正在更新 ' + (info.step === 'Aelios' ? 'Aelios' : '127号公寓') + '…';
        // Cut off while Aelios was at it: nothing was begun here.
        if (info.state === 'failed' && info.step === 'Aelios') { if (this.updateCan()) return '上次更新未完成，请重试'; }
        else if (info.state === 'failed') return '127号公寓更新失败：' + info.error;
        if (this.updateReload()) return '127号公寓已更新，请刷新页面';
        if (info.checkError) return info.checkError;
        return !info.newer && info.aelios.state === 'current' && !info.aelios.error ? '已是最新版本' : '';
      }
      if (info.state === 'running') return '正在更新：' + (info.step || '') + '…';
      if (info.state === 'failed') return '更新失败：' + info.error;
      if (this.updateReload()) return '已更新到 ' + (this.update.was && this.update.was !== info.current ? info.current : info.goal) + '，请刷新页面';
      var now = info.current ? '当前版本 ' + info.current : '当前版本由手动部署';
      if (info.checkError) return now + '。' + info.checkError;
      if (info.newer) return now + '，可更新到 ' + info.latest;
      return now + '，已是最新版本';
    },
    async connectUpdate() {
      if (this.update.busy) return;
      this.update.busy = 'connect';
      this.update.error = '';
      try {
        this.update.info = await this.api('/web/update/connect', { method: 'POST', body: { token: this.update.token.trim() } });
        this.update.token = '';
        if (!this.updateTheirError()) this.notify('已保存');
      } catch (error) {
        this.update.error = error.message;
      } finally {
        this.update.busy = '';
      }
    },
    async startUpdate() {
      if (this.update.busy) return;
      this.update.busy = 'start';
      this.update.error = '';
      try {
        this.update.info = await this.api('/web/update/start', { method: 'POST', body: {} });
        this.loadUpdate(false);
      } catch (error) {
        this.update.error = error.message;
      } finally {
        this.update.busy = '';
      }
    },
    async forgetUpdate() {
      if (this.update.busy || !confirm('删除已保存的 Cloudflare Token？下次更新时需要重新填写。')) return;
      this.update.busy = 'forget';
      try {
        this.update.info = await this.api('/web/update/forget', { method: 'POST', body: {} });
      } catch (error) {
        this.update.error = error.message;
      } finally {
        this.update.busy = '';
      }
    },

    // ---- alarms it set itself ----
    async loadAlarms() {
      this.alarms = await this.api('/web/alarms');
    },
    async removeAlarm(alarm) {
      if (this.alarmBusy) return;
      this.alarmBusy = alarm.id;
      this.alarmError = '';
      try {
        this.alarms = await this.api('/web/alarms/remove', { method: 'POST', body: { id: alarm.id } });
        this.notify('已删除');
      } catch (error) {
        this.alarmError = error.message;
      } finally {
        this.alarmBusy = '';
      }
    },
  };
}
