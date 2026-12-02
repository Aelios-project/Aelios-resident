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
      if (!confirm('现在把更早的聊天收进一封交接信？')) return;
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
      if (this.replying()) { this.notify('它还在说，等它说完'); return; }
      if (!confirm('开一个新窗口？\n\n旧聊天会留在网页上，可以翻看和搜索。接下来的聊天从新的上下文开始，仍可使用 Aelios 的长期记忆。')) return;
      try {
        var result = await this.api('/web/command', { method: 'POST', body: { name: 'new' } });
        await this.refresh(true).catch(function () {});
        this.nearBottom = true;
        this.scrollSoon(true);
        this.notify(result.text || '已开新窗口');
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
        this.notify('改好了');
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
    letterTime(at) {
      return at === null || at === undefined ? '暂无记录' : this.fmt(at);
    },
    letterWriteStatus() {
      var write = this.letter.write;
      if (!write) return '暂无写信状态';
      return { writing: '正在写信', recovering: '已有恢复任务，正在恢复写信', written: '信已写好', empty: '没有旧内容可收，本次未写信', failed: '写信失败，旧聊天仍保留' }[write.state] || '写信状态未知';
    },
    letterDeliveryStatus() {
      var latest = this.letter.delivery.latest;
      if (!latest) return 'Aelios：暂无送达记录';
      return 'Aelios 最近一封：' + ({ pending: '待发送（自动尝试中）', sent: '已确认送达', failed: '发送失败，可手动重试', blocked: '已暂停，请检查原目标配置' }[latest.status] || '送达状态未知');
    },
    letterDeliveryCounts() {
      var delivery = this.letter.delivery;
      return '待发送 ' + delivery.pending + ' · 待重试 ' + delivery.failed + ' · 已暂停 ' + delivery.blocked;
    },
    letterDeliveryDetail() {
      var latest = this.letter.delivery.latest;
      if (!latest) return '';
      return '最近发送记录：' + this.letterTime(latest.at) + ' · 已尝试 ' + latest.attempts + ' 次'
        + (latest.sentAt !== null ? ' · 确认送达：' + this.letterTime(latest.sentAt) : '');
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
        this.letterError = '读取交接信状态失败，当前显示可能不是最新的：' + error.message;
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
        this.notify(this.letterCanRetry() ? '仍有未送达的信，请查看状态和原因' : '重试请求已处理，请查看送达状态');
      } catch (error) {
        this.letterError = '重试同步失败：' + error.message;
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
      if (!info) return this.update.error ? '' : '看看有没有新版本…';
      if (info.state === 'running') return '正在更新：' + (info.step || '') + '…';
      if (info.state === 'failed') return '没更新成：' + info.error;
      if (info.state === 'done' && info.goal && info.goal !== info.current) return '已经换成 ' + info.goal + '，刷新页面就是新版。';
      var now = info.current ? '现在是 ' + info.current : '现在的版本不是一键更新装的';
      if (info.checkError) return now + '。' + info.checkError;
      if (info.newer) return now + '，有新版本 ' + info.latest + '。';
      return now + '，已经是最新的。';
    },
    async connectUpdate() {
      if (this.update.busy) return;
      this.update.busy = 'connect';
      this.update.error = '';
      try {
        this.update.info = await this.api('/web/update/connect', { method: 'POST', body: { token: this.update.token.trim() } });
        this.update.token = '';
        this.notify('钥匙放好了');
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
      if (this.update.busy || !confirm('拿掉存着的 Cloudflare 钥匙？以后更新要重新放一把。')) return;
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
        this.notify('删掉了');
      } catch (error) {
        this.alarmError = error.message;
      } finally {
        this.alarmBusy = '';
      }
    },
    nextAlarm() {
      var first = this.alarms.alarms[0];
      return this.alarms.alarms.length ? this.alarms.alarms.length + ' 个 · 下次 ' + first.next : '没有';
    },
  };
}
