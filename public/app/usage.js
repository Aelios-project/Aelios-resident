function residentUsagePage() {
  var USAGE_SPANS = [{ key: 'today', label: '今天' }, { key: 'week', label: '7 天' }, { key: 'month', label: '30 天' }];

  return {
    USAGE_SPANS: USAGE_SPANS,
    usage: { loaded: false, busy: false, totals: null, rows: [], more: false, keepDays: 90 },
    // ---- the header ----
    statusText() {
      var pending = this.lines.find(function (line) { return line.pending; });
      if (this.replying()) return pending && pending.text ? '正在输入…' : '正在思考…';
      return this.shortName(this.currentModel()) + (this.aelios && this.model.memoryOff ? ' · 无记忆' : '');
    },

    // ---- usage timeline (用量) ----
    async openUsage() {
      this.view = 'usage';
      this.usage.busy = true;
      try {
        var data = await this.api('/web/usage');
        this.usage = { loaded: true, busy: false, totals: data.totals, rows: data.rows, more: data.more, keepDays: data.keepDays };
      } catch (error) {
        this.usage.busy = false;
        this.notify(error.message);
      }
    },
    async moreUsage() {
      var last = this.usage.rows[this.usage.rows.length - 1];
      if (!last || this.usage.busy) return;
      this.usage.busy = true;
      try {
        var data = await this.api('/web/usage?before=' + last.id);
        this.usage.rows = this.usage.rows.concat(data.rows);
        this.usage.more = data.more;
      } catch (error) {
        this.notify(error.message);
      } finally {
        this.usage.busy = false;
      }
    },
    money(cost) {
      if (!cost) return '$0';
      return '$' + (cost >= 1 ? cost.toFixed(2) : cost >= 0.01 ? cost.toFixed(3) : cost.toFixed(4));
    },
    compact(n) {
      if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 1 : 2) + 'M';
      if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k';
      return String(n);
    },
    // Share of the prompt read from the cache: cache reads over all input, cached or not.
    hitText(t) {
      var all = t ? t.input + t.cacheRead + t.cacheWrite : 0;
      return all ? Math.round(t.cacheRead / all * 100) + '%' : '—';
    },
    totalCost(t) {
      if (!t) return '…';
      if (t.calls && t.unpriced === t.calls) return '未定价';
      return this.money(t.cost);
    },
    totalCalls(t) {
      return t ? t.calls + ' 次' : '';
    },
    // Calls left out of the cost, when some of the span's calls are priced.
    unpricedText(t) {
      return t && t.unpriced && t.unpriced < t.calls ? t.unpriced + ' 次未定价' : '';
    },
    totalTokens(t) {
      if (!t) return '';
      return 'in ' + this.compact(t.input + t.cacheRead + t.cacheWrite) + ' · out ' + this.compact(t.output);
    },
    kindText(row) {
      var kind = { chat: '聊天', letter: '写交接信', checkin: '定时联系', heartbeat: '主动联系', alarm: '闹钟', task: '线程结果', worker: '线程',
        note: '系统提示', compress: '网页摘要', learn: '保存搜索结果', file: '读取文件', annotation: '文件批注', translation: '翻译语音', trial: '测试模型', play: '陪玩', group: '群聊' }[row.kind] || row.kind;
      var via = { web: '网页', telegram: 'Telegram', wecom: '企业微信' }[row.via];
      return kind + (via ? ' · ' + via : '') + (row.step ? ' · 工具调用后' : '');
    },
    modelText(row) {
      return (row.model || '（未知模型）') + (row.run ? ' · ' + row.run.replace(' ', ' · ') : '');
    },
    rowNums(row) {
      var n = function (v) { return v.toLocaleString('en-US'); };
      var showTtl = row.cacheWrite && /claude/i.test(row.model);
      var write = 'write ' + n(row.cacheWrite) + (!showTtl ? '' : row.cacheWrite1h === row.cacheWrite ? ' (1h)' : row.cacheWrite1h ? ' (1h ' + n(row.cacheWrite1h) + ')' : ' (5m)');
      return 'new ' + n(row.input) + ' · read ' + n(row.cacheRead) + ' · ' + write + ' · out ' + n(row.output) + (row.reasoning ? ' (think ' + n(row.reasoning) + ')' : '');
    },
    usageNote() {
      return '费用按 Anthropic、OpenAI、Kimi、Gemini 官方价格估算，Kiro 按 1000 credits = $20 计算，订阅和中转服务的实际费用可能不同。标注 flex 的按半价计算，未定价的模型只统计 token。\n\n'
        + 'new：未命中缓存的输入\nread：从缓存读取\nwrite：写入缓存，1h 和 5m 为缓存时长\nout：输出，think 为其中的思考\nhit：缓存命中比例\n\n记录保留 ' + this.usage.keepDays + ' 天。';
    },
  };
}
