function residentUsagePage() {
  var USAGE_SPANS = [{ key: 'today', label: '今天' }, { key: 'week', label: '7 天' }, { key: 'month', label: '30 天' }];

  return {
    USAGE_SPANS: USAGE_SPANS,
    usage: { loaded: false, busy: false, totals: null, rows: [], more: false, keepDays: 90 },
    // ---- the header ----
    statusText() {
      var pending = this.lines.find(function (line) { return line.pending; });
      if (this.replying()) return pending && pending.text ? '正在输入…' : '正在想…';
      var memory = !this.aelios ? '' : this.model.memoryOff ? '记不住' : '记得你';
      return this.shortName(this.currentModel()) + (memory ? ' · ' + memory : '');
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
      if (t.calls && t.unpriced === t.calls) return '没有价格';
      return this.money(t.cost);
    },
    totalCalls(t) {
      return t ? t.calls + ' 次' : '';
    },
    // Calls left out of the cost, when some of the span's calls are priced.
    unpricedText(t) {
      return t && t.unpriced && t.unpriced < t.calls ? t.unpriced + ' 次没价格' : '';
    },
    totalTokens(t) {
      if (!t) return '';
      return 'in ' + this.compact(t.input + t.cacheRead + t.cacheWrite) + ' · out ' + this.compact(t.output);
    },
    usageToday() {
      var t = this.usage.totals && this.usage.totals.today;
      if (!t) return '';
      return '今天约 ' + this.totalCost(t) + ' · cache hit ' + this.hitText(t);
    },
    kindText(row) {
      var kind = { chat: '聊天', letter: '写交接信', checkin: '定时找你', heartbeat: '心跳', alarm: '闹钟', task: '线程交回', worker: '线程干活',
        note: '系统提示', compress: '压缩网页', learn: '记下搜到的', file: '读文件', annotation: '文件批注', translation: '翻译语音', trial: '试模型', play: '陪玩', group: '群聊' }[row.kind] || row.kind;
      var via = { web: '网页', telegram: 'Telegram', wecom: '企业微信' }[row.via];
      return kind + (via ? ' · ' + via : '') + (row.step ? ' · 工具后' : '');
    },
    modelText(row) {
      return (row.model || '（没报模型名）') + (row.run ? ' · ' + row.run.replace(' ', ' · ') : '');
    },
    rowNums(row) {
      var n = function (v) { return v.toLocaleString('en-US'); };
      var showTtl = row.cacheWrite && /claude/i.test(row.model);
      var write = 'write ' + n(row.cacheWrite) + (!showTtl ? '' : row.cacheWrite1h === row.cacheWrite ? ' (1h)' : row.cacheWrite1h ? ' (1h ' + n(row.cacheWrite1h) + ')' : ' (5m)');
      return 'new ' + n(row.input) + ' · read ' + n(row.cacheRead) + ' · ' + write + ' · out ' + n(row.output) + (row.reasoning ? ' (think ' + n(row.reasoning) + ')' : '');
    },
    usageNote() {
      return '钱按 Anthropic、OpenAI、Kimi、Gemini 官方价估，Kiro 按 1000 credits = $20 算，订阅额度、中转和别家的实际花费会不一样；表里没有的模型只记 token。GPT Pro 的用量包含内部多次推理的合计，标着 flex 的按半价算。new 是没走缓存的输入，read、write 是从缓存读、往缓存写（Claude 会标出 1h 或 5m），out 是输出（think 是其中想的部分），in 是 new、read、write 加起来，hit 是 read 占 in 的比例。只留最近 ' + this.usage.keepDays + ' 天。';
    },
  };
}
