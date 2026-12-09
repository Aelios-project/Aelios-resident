// Static application markup, mounted in place before the deferred Alpine script starts.
(function () {
  var marker = document.currentScript.previousElementSibling;
  var range = document.createRange();
  range.selectNode(marker);
  marker.replaceWith(range.createContextualFragment(String.raw`
  <!-- ===== usage ===== -->
  <header class="top plain" x-show="authed && view === 'usage'">
    <button class="icon-btn" type="button" @click="goBack()" aria-label="回去" title="回去"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></button>
    <h1 class="title">用量</h1>
  </header>
  <section class="page" x-show="authed && view === 'usage'">
    <div class="totals">
      <template x-for="span in USAGE_SPANS" :key="span.key">
        <div class="total">
          <span class="span" x-text="span.label"></span>
          <span class="cost" x-text="totalCost(usage.totals && usage.totals[span.key])"></span>
          <span class="line" x-text="totalCalls(usage.totals && usage.totals[span.key])"></span>
          <span class="line" x-show="unpricedText(usage.totals && usage.totals[span.key])" x-text="unpricedText(usage.totals && usage.totals[span.key])"></span>
          <span class="line cache-hit" x-text="'cache hit ' + hitText(usage.totals && usage.totals[span.key])"></span>
          <span class="line" x-text="totalTokens(usage.totals && usage.totals[span.key])"></span>
        </div>
      </template>
    </div>
    <details><summary>这些数怎么算</summary><p class="help" x-text="usageNote()"></p></details>
    <div class="quota" x-show="boxQuota.list.length || boxQuota.asking">
      <div class="quota-title">帮手额度<span class="small" x-show="boxQuota.asking && !boxQuota.list.length">正在问盒子…</span></div>
      <template x-for="item in boxQuota.list" :key="item.boxId + item.plug">
        <div class="urow">
          <div class="top-line"><span class="kind" x-text="quotaHead(item)"></span><span class="when" style="margin-left: auto" x-text="quotaChecked(item)"></span></div>
          <template x-for="(meter, i) in item.report.meters" :key="i">
            <div class="meter">
              <div class="top-line"><span class="small" x-text="meter.name"></span><span class="cost" x-text="meterLeft(meter)"></span></div>
              <span class="bar" x-show="meter.left !== null"><i :style="{ width: (meter.left || 0) + '%' }"></i></span>
              <div class="small" x-show="meterDetail(meter)" x-text="meterDetail(meter)"></div>
            </div>
          </template>
          <div class="small" x-show="item.report.off">关闭（盒子上关掉了读额度）</div>
          <div class="small" x-show="!item.report.off && !item.report.meters.length && !item.report.error">还不知道</div>
          <div class="small" x-show="!item.report.off && item.report.note" x-text="item.report.note"></div>
          <div class="small error" x-show="item.report.error" x-text="item.report.error"></div>
        </div>
      </template>
    </div>
    <template x-for="row in usage.rows" :key="row.id">
      <div class="urow">
        <div class="top-line">
          <span class="when" x-text="fmt(row.at)"></span>
          <span class="kind" x-text="kindText(row)"></span>
          <span class="cost" x-text="row.cost === null ? '没有价格' : '约 ' + money(row.cost)"></span>
        </div>
        <div class="small" x-text="row.model || '（没报模型名）'"></div>
        <div class="small" x-show="!row.credits"><span x-text="rowNums(row)"></span><span style="color: var(--accent-text)" x-show="row.input + row.cacheRead + row.cacheWrite > 0" x-text="' · hit ' + hitText(row)"></span></div>
        <div class="small" x-show="row.tools.length" x-text="'调了 ' + row.tools.join('、')"></div>
      </div>
    </template>
    <div class="empty" x-show="usage.loaded && !usage.rows.length">还没有记录。每次调模型都会记一条。</div>
    <button class="icon-btn sm" type="button" style="align-self: center" x-show="usage.more" :disabled="usage.busy" @click="moreUsage()" title="再往前看" aria-label="再往前看" :aria-busy="String(usage.busy)"><i class="i i-more-down" aria-hidden="true"></i></button>
  </section>

  <!-- ===== kept voices (语音收藏) ===== -->
  <header class="top plain" x-show="authed && view === 'kept'">
    <button class="icon-btn" type="button" @click="goBack()" aria-label="回去" title="回去"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></button>
    <h1 class="title">语音收藏</h1>
  </header>
  <section class="page" x-show="authed && view === 'kept'">
    <template x-for="item in keptVoices.items" :key="item.id">
      <div class="urow kept-voice">
        <div class="top-line">
          <span class="when" x-text="fmt(item.at || item.keptAt)"></span>
          <span class="kind" x-text="item.role === 'assistant' ? identity.name : '你'"></span>
          <span class="spacer"></span>
          <button class="icon-btn sm" type="button" @click="downloadVoice(item)" title="下载" aria-label="下载这段语音"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/></svg></button>
          <button class="icon-btn sm" type="button" @click="unkeepVoice(item)" :disabled="keeping === item.id" title="取消收藏" aria-label="取消收藏"><svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg></button>
        </div>
        <div class="voice">
          <button class="play" type="button" @click="play(item.voice.key, null, item.voice)" :aria-label="playing === item.voice.key ? '停下' : '听这段语音'">
            <svg x-show="playing !== item.voice.key" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg>
            <svg x-show="playing === item.voice.key" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>
          </button>
          <span class="wave" :class="playing === item.voice.key && 'playing'" aria-hidden="true"><template x-for="(h, i) in waveOf(item.voice)" :key="i"><i :style="{ height: h + 'px' }"></i></template></span>
          <span class="len" x-text="voiceLen(item.voice)"></span>
        </div>
        <div class="said" x-text="item.text || '（没听清）'"></div>
      </div>
    </template>
    <div class="empty" x-show="keptVoices.loaded && !keptVoices.items.length">还没有收藏的语音。点聊天里语音条上的星星就能收藏，通话里的也行。收藏的语音不会因为存满被清掉。</div>
  </section>
`));
})();
