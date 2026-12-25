function residentMaintenancePage() {
  return {
    answer: { open: false, title: '', text: '', busy: false },
    alarmEdit: { open: false, id: '', kind: '', date: '', time: '', note: '', busy: false, error: '' },
    letter: { canRetry: false, write: null, delivery: { pending: 0, failed: 0, blocked: 0, latest: null } },
    letterBusy: '',
    update: { open: false, info: null, token: '', busy: '', error: '' },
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
        this.update.error = '';
      } catch (error) {
        if (!error.moved) this.update.error = error.message;
      }
      // While it runs, look again every few seconds.
      clearTimeout(this.updateTimer);
      if (this.update.open && this.update.info && this.update.info.state === 'running') {
        this.updateTimer = setTimeout(() => this.loadUpdate(false), 3000);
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
      if (info.newer) return info.latest + ' 可更新';
      return info.current || '';
    },
    updateNeeds() {
      return Boolean(this.update.info && (this.update.info.newer || this.update.info.state === 'failed'));
    },
    updateLine() {
      var info = this.update.info;
      if (!info) return this.update.error ? '' : '正在检查更新…';
      if (info.state === 'running') return '正在更新：' + (info.step || '') + '…';
      if (info.state === 'failed') return '更新失败：' + info.error;
      if (info.state === 'done' && info.goal && info.goal !== info.current) return '已更新到 ' + info.goal + '，请刷新页面';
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
        this.notify('已保存');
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
