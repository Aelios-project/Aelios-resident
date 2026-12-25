// What each box's helpers have left (markup in views/quota.js), on the page of the boxes and in their row on the resident's page. Each paired
// box reports what its helpers (Claude, Kiro, agy, Codex) have left (src/box-hub.ts quotas()); app.js mixes this into the
// page's state. Only the quota page asks the boxes to read: the profile row shows the readings the resident already
// has (`?ask=0`), because reading a helper touches its account upstream.
function quotaPage() {
  // Each resident switch or newer load counts up, so an answer for an earlier one is dropped.
  var quotaTurn = 0;
  var TITLES = { claude: 'Claude', kiro: 'Kiro', agy: 'Antigravity', codex: 'Codex' };
  // The order of a box's cards, as the box reads them.
  var PLUGS = ['claude', 'kiro', 'agy', 'codex'];
  // The box's fixed sentences (SAY in acp-box/quota.mjs), keyed by the exact English. One not listed is shown as is.
  var SAID = {
    'No Claude turn on this box since it started: the limits show after the next one': '盒子启动后尚未使用 Claude，使用一次后显示额度',
    'From the last Claude turn on this box': '数据来自最近一次 Claude 回复',
    'A chat turn is running on this box: ask again when it is done': '盒子正在处理对话，请稍后查看',
    'The helper did not answer in time': '读取超时',
    "The box could not read this helper's quota": '额度读取失败',
    'Kiro could not report its usage': 'Kiro 未返回用量',
    'Kiro did not answer /usage in time': 'Kiro 读取超时',
    'Kiro refused the sign-in: check KIRO_API_KEY on the box machine': 'Kiro 登录无效，请检查盒子机器上的 KIRO_API_KEY',
    'agy is not installed on this machine': '盒子机器上未安装 agy',
    'This agy may spend a model turn on /usage: update agy to 1.5.21 or later': '当前 agy 版本查询额度可能消耗用量，请升级到 1.5.21 或更高版本',
    "The box could not tell this agy's version, so it does not ask /usage": '无法识别 agy 版本，未查询额度',
    'This agy sent /usage to the model: it is not asked again until agy is updated': '当前 agy 版本不支持查询额度，请升级',
    'Not signed in to agy: run agy acp --login on the box machine': 'agy 未登录，请在盒子机器上运行 agy acp --login',
    'Google asks to verify this agy account: sign in to agy again in a browser': 'Google 要求验证 agy 账号，请在浏览器中重新登录',
    'agy was refused its quota summary (permission denied)': 'agy 额度读取被拒绝（permission denied）',
    'agy did not answer /usage in time': 'agy 读取超时',
    'agy could not report its usage': 'agy 未返回用量',
    'codex is not installed on this machine': '盒子机器上未安装 codex',
    'Not signed in to Codex: run codex login on the box machine': 'Codex 未登录，请在盒子机器上运行 codex login',
    'Codex did not answer its quota read in time': 'Codex 读取超时',
    'Codex could not report its usage': 'Codex 未返回用量',
    'Quota reading is turned off for this helper on the box': '盒子已关闭额度读取'
  };
  // The windows a group's meters are sorted by (agy sends the weekly one first).
  var WINDOWS = ['5h', '7d'];
  var reset = function (meter, now) { return Boolean(meter.resetsAt && meter.resetsAt <= now); };
  var known = function (meter, now) { return meter.left !== null && meter.left !== undefined && !reset(meter, now); };
  var percent = function (left) { return (left >= 10 || left === 0 ? Math.round(left) : Math.round(left * 10) / 10) + '%'; };

  return {
    boxQuota: { loaded: false, list: [], asking: false, online: 0 },
    quotaSaid: SAID,
    resetQuota() {
      quotaTurn += 1;
      this.boxQuota = { loaded: false, list: [], asking: false, online: 0 };
    },
    // The profile row: the readings the resident has, without asking any box.
    async peekQuota() {
      var turn = ++quotaTurn;
      try {
        var data = await this.api('/web/boxes/quota?ask=0');
        if (turn !== quotaTurn) return;
        this.boxQuota = { loaded: true, list: Array.isArray(data.quotas) ? data.quotas : [], asking: Boolean(data.asking), online: Number(data.online) || 0 };
      } catch (error) { if (turn === quotaTurn) this.boxQuota = Object.assign({}, this.boxQuota, { loaded: true }); }
    },
    // The quota page asks the boxes; their readings land over the next seconds: look again until they are done (a few
    // times), and stop when the page is left.
    async loadQuota(tries) {
      var left = tries === undefined ? 12 : tries;
      var turn = ++quotaTurn;
      try {
        var data = await this.api('/web/boxes/quota');
        if (turn !== quotaTurn) return;
        // Out of looks: the page stops saying it is asking.
        this.boxQuota = { loaded: true, list: Array.isArray(data.quotas) ? data.quotas : [], asking: Boolean(data.asking) && left > 0, online: Number(data.online) || 0 };
        var self = this;
        if (data.asking && left > 0) setTimeout(function () { return self.view === 'config' && self.configSection === 'boxes' && turn === quotaTurn ? self.loadQuota(left - 1) : null; }, 5000);
      } catch (error) { if (turn === quotaTurn) this.boxQuota = Object.assign({}, this.boxQuota, { loaded: true, asking: false }); }
    },
    plugTitle(plug) {
      return TITLES[plug] || plug;
    },
    // A box's English sentence in Chinese, or as it came when it is not one of the box's fixed ones.
    quotaSay(text) {
      return text && Object.prototype.hasOwnProperty.call(SAID, text) ? SAID[text] : text || '';
    },
    // The profile row: the tightest meter across all helpers, or what is going on when there is none.
    quotaSummary() {
      var now = Date.now();
      var low = null;
      this.boxQuota.list.forEach(function (item) {
        (item.report.meters || []).forEach(function (meter) {
          if (known(meter, now) && (!low || meter.left < low.meter.left)) low = { item: item, meter: meter };
        });
      });
      // An agy window is named "<group> · 5h": the row says only the window, the page says which group.
      if (low) return { text: this.plugTitle(low.item.plug) + ' ' + low.meter.name.replace(/^.+ · (?=\S)/, '') + ' 剩余 ' + percent(low.meter.left), level: this.meterLevel(low.meter) };
      if (this.boxQuota.asking) return { text: '正在读取…', level: '' };
      return { text: '', level: '' };
    },
    // The cards: by box (oldest paired first, as the resident lists them), then Claude, Kiro, agy, Codex.
    quotaCards() {
      var boxes = [];
      this.boxQuota.list.forEach(function (item) { if (boxes.indexOf(item.boxId) < 0) boxes.push(item.boxId); });
      var rank = function (plug) { var at = PLUGS.indexOf(plug); return at < 0 ? PLUGS.length : at; };
      return this.boxQuota.list.slice().sort(function (a, b) {
        return boxes.indexOf(a.boxId) - boxes.indexOf(b.boxId) || rank(a.plug) - rank(b.plug) || (a.plug < b.plug ? -1 : a.plug > b.plug ? 1 : 0);
      });
    },
    // A report's meters in groups: "<group> · <window>" names (agy) by group, 5h before 7d; any other name in one
    // untitled group, in the order sent.
    meterGroups(report) {
      var groups = [];
      var by = Object.create(null); // a group may be named "constructor"
      (report.meters || []).forEach(function (meter) {
        var match = /^(.+?) · (\S.*)$/.exec(meter.name);
        var title = match ? match[1] : '';
        if (!by[title]) groups.push(by[title] = { title: title, meters: [] });
        by[title].meters.push({ label: match ? match[2] : meter.name, meter: meter });
      });
      groups.forEach(function (group) {
        if (!group.title) return;
        var rank = function (one) { var at = WINDOWS.indexOf(one.label); return at < 0 ? WINDOWS.length : at; };
        group.meters.sort(function (a, b) { return rank(a) - rank(b); });
      });
      return groups;
    },
    // The big number on a meter ('剩' is drawn smaller in front of it), or the words when there is none.
    meterNumber(meter) {
      var now = Date.now();
      if (reset(meter, now)) return '已重置';
      return known(meter, now) ? percent(meter.left) : '未知';
    },
    meterKnown(meter) {
      return known(meter, Date.now());
    },
    meterLeft(meter) {
      var now = Date.now();
      if (reset(meter, now)) return '已重置';
      if (!known(meter, now)) return '未知';
      return '剩余 ' + percent(meter.left);
    },
    // '' plenty, 'low' under 20% left, 'out' 5% or less; nothing for a meter with no number.
    meterLevel(meter) {
      if (!known(meter, Date.now())) return '';
      return meter.left <= 5 ? 'out' : meter.left < 20 ? 'low' : '';
    },
    meterWidth(meter) {
      return known(meter, Date.now()) ? Math.max(meter.left, meter.left > 0 ? 1.5 : 0) + '%' : '0%';
    },
    // The quiet line under a meter, in parts the page keeps whole when it wraps.
    meterDetails(meter) {
      var n = function (v) { return Math.round(v * 100) / 100; };
      var parts = [];
      if (meter.used !== undefined && meter.limit !== undefined) parts.push('已用 ' + n(meter.used) + ' / ' + n(meter.limit) + (meter.unit ? ' ' + meter.unit : ''));
      else if (meter.used !== undefined) parts.push('已用 ' + n(meter.used) + (meter.unit ? ' ' + meter.unit : ''));
      if (meter.resetsAt && meter.resetsAt > Date.now()) parts.push(this.fmt(meter.resetsAt) + ' 重置');
      else if (meter.resetsAt) parts.push('已重置');
      // Kiro gives whole days left: the expiry is a date, roughly.
      if (meter.expiresAt) { var day = new Date(meter.expiresAt); parts.push('约 ' + (day.getMonth() + 1) + '-' + day.getDate() + ' 过期'); }
      return parts;
    },
    meterDetail(meter) {
      return this.meterDetails(meter).join(' · ');
    },
    // What a card says besides its meters: turned off, an error, a note, or nothing read yet.
    quotaState(item) {
      var report = item.report;
      if (report.off) return { text: '盒子已关闭额度读取', cls: 'off' };
      if (report.error) return { text: this.quotaSay(report.error), cls: 'error' };
      if (!(report.meters || []).length) {
        if (report.note) return { text: this.quotaSay(report.note), cls: 'note' };
        return { text: this.boxQuota.asking ? '正在读取…' : '暂无数据', cls: 'note' };
      }
      return report.note ? { text: this.quotaSay(report.note), cls: 'note' } : null;
    },
    quotaChecked(item) {
      return '更新于 ' + this.fmt(item.report.at);
    }
  };
}
