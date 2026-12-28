// Static application markup, mounted in place before the deferred Alpine script starts.
(function () {
  var marker = document.currentScript.previousElementSibling;
  var range = document.createRange();
  range.selectNode(marker);
  marker.replaceWith(range.createContextualFragment(String.raw`
  <!-- ===== usage ===== -->
  <header class="top plain" x-show="authed && view === 'usage'">
    <button class="icon-btn" type="button" x-show="backHere()" @click="goBack()" aria-label="返回" title="返回">${VIEW_ICONS.back}</button>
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
    <details><summary>计算方式</summary><p class="help" x-text="usageNote()"></p></details>
    <template x-for="row in usage.rows" :key="row.id">
      <div class="urow">
        <div class="top-line">
          <span class="when" x-text="fmt(row.at)"></span>
          <span class="kind" x-text="kindText(row)"></span>
          <span class="cost" x-text="row.cost === null ? '未定价' : '约 ' + money(row.cost)"></span>
        </div>
        <div class="small" x-text="modelText(row)"></div>
        <div class="small" x-show="!row.credits"><span x-text="rowNums(row)"></span><span style="color: var(--accent-text)" x-show="row.input + row.cacheRead + row.cacheWrite > 0" x-text="' · hit ' + hitText(row)"></span></div>
        <div class="small" x-show="row.tools.length" x-text="'使用工具：' + row.tools.join('、')"></div>
      </div>
    </template>
    <div class="empty" x-show="usage.loaded && !usage.rows.length">暂无记录</div>
    <button class="icon-btn sm" type="button" style="align-self: center" x-show="usage.more" :disabled="usage.busy" @click="moreUsage()" title="加载更多" aria-label="加载更多" :aria-busy="String(usage.busy)"><i class="i i-more-down" aria-hidden="true"></i></button>
  </section>

  <!-- ===== 收藏: pictures and files as stamps (app/collection.js), then the voices (app/voice.js) ===== -->
  <header class="top plain" x-show="authed && view === 'kept'">
    <button class="icon-btn" type="button" x-show="backHere()" @click="goBack()" aria-label="返回" title="返回">${VIEW_ICONS.back}</button>
    <h1 class="title">收藏</h1>
  </header>
  <section class="page" x-show="authed && view === 'kept'">
    <div class="stamps" x-show="collected.items.length">
      <template x-for="item in collected.items" :key="item.id">
        <button class="stamp" type="button" @click="openCollected(item)" :style="stampStyle(item)" :aria-busy="String(collected.opening === item.id)" :title="item.note || item.name" :aria-label="(item.note || item.name) + '，' + item.date">
          <span class="stamp-pic">
            <template x-if="item.thumb"><img :src="item.thumb" alt=""></template>
            <template x-if="!item.thumb"><span class="stamp-face" :class="stampKind(item)"><span x-text="stampName(item)"></span><b x-text="stampExt(item)"></b></span></template>
            <template x-if="stampKind(item) === 'video'"><span class="stamp-play"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg></span></template>
          </span>
          <span class="stamp-day" x-text="item.date.replaceAll('-', '.')"></span>
        </button>
      </template>
    </div>
    <button class="icon-btn sm" type="button" style="align-self: center" x-show="collected.next" :disabled="collected.busy" @click="loadCollected(true)" title="加载更多" aria-label="加载更多" :aria-busy="String(collected.busy)"><i class="i i-more-down" aria-hidden="true"></i></button>
    <h2 class="group-title" x-show="collected.items.length && keptVoices.items.length">语音</h2>
    <template x-for="item in keptVoices.items" :key="item.id">
      <div class="urow kept-voice">
        <div class="top-line">
          <span class="when" x-text="fmt(item.at || item.keptAt)"></span>
          <span class="kind" x-text="item.role === 'assistant' ? identity.name : '你'"></span>
          <span class="spacer"></span>
          <button class="icon-btn sm" type="button" @click="downloadVoice(item)" title="下载" aria-label="下载语音"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/></svg></button>
          <button class="icon-btn sm" type="button" @click="unkeepVoice(item)" :disabled="keeping === item.id" title="取消收藏" aria-label="取消收藏"><svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg></button>
        </div>
        <div class="voice">
          <button class="play" type="button" @click="play(item.voice.key, null, item.voice)" :aria-label="playing === item.voice.key ? '停止' : '播放语音'">
            <svg x-show="playing !== item.voice.key" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg>
            <svg x-show="playing === item.voice.key" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>
          </button>
          <span class="wave" :class="playing === item.voice.key && 'playing'" aria-hidden="true"><template x-for="(h, i) in waveOf(item.voice)" :key="i"><i :style="{ height: h + 'px' }"></i></template></span>
          <span class="len" x-text="voiceLen(item.voice)"></span>
        </div>
        <div class="said" x-text="item.text || '（未识别）'"></div>
      </div>
    </template>
    <div class="empty" x-show="keptVoices.loaded && !keptVoices.items.length && collected.loaded && !collected.items.length" x-text="collected.ready ? '暂无收藏。点击图片、文件或语音的星标即可收藏。' : '暂无收藏。点击语音旁的星标即可收藏。'"></div>
    <div class="card sets" x-show="collected.ready">${settingRows("plainFields(groupOf('kept'))")}</div>
    <p class="hint" x-show="aelios && collected.loaded && !collected.ready">在 Aelios 后台的「收藏」页开通后，也可以收藏图片和文件。</p>
  </section>
`));
})();
