// Static application markup, mounted in place before the deferred Alpine script starts.
(function () {
  var marker = document.currentScript.previousElementSibling;
  var range = document.createRange();
  range.selectNode(marker);
  marker.replaceWith(range.createContextualFragment(String.raw`
  <!-- ===== helper quota (帮手额度) ===== -->
  <header class="top plain" x-show="authed && view === 'quota'">
    <button class="icon-btn" type="button" @click="goBack()" aria-label="回去" title="回去"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></button>
    <h1 class="title">帮手额度</h1>
  </header>
  <section class="page quota-page" x-show="authed && view === 'quota'">
    <p class="hint">盒子读一次帮手的额度会留 15 分钟，所以这里的数不会每次打开都变。</p>
    <div class="quota-asking" role="status" x-show="boxQuota.asking"><span class="track" aria-hidden="true"><span></span></span><span>正在问盒子…</span></div>
    <template x-for="item in quotaCards()" :key="item.boxId + item.plug">
      <article class="card qcard" :class="item.report.off && 'off'" :aria-label="plugTitle(item.plug) + '，' + item.boxName">
        <div class="qhead">
          <div class="qtitle"><h2 x-text="plugTitle(item.plug)"></h2><span class="qplan" x-show="item.report.plan" :title="item.report.plan" x-text="item.report.plan"></span></div>
          <div class="qsub"><span class="qbox" :title="item.boxName" x-text="item.boxName"></span><span class="qwhen" x-text="quotaChecked(item)"></span></div>
        </div>
        <template x-for="group in meterGroups(item.report)" :key="group.title">
          <div class="qgroup" :class="group.title && 'paired'">
            <h3 x-show="group.title" x-text="group.title"></h3>
            <div class="qmeters">
              <template x-for="one in group.meters" :key="one.label">
                <div class="qm" :class="meterKnown(one.meter) ? meterLevel(one.meter) : 'none'">
                  <div class="qm-top">
                    <span class="qm-name" x-text="one.label"></span>
                    <span class="qm-left"><small x-show="meterKnown(one.meter)">剩</small><span x-text="meterNumber(one.meter)"></span></span>
                  </div>
                  <span class="qbar" aria-hidden="true"><i :style="{ width: meterWidth(one.meter) }"></i></span>
                  <span class="qm-detail" x-show="meterDetail(one.meter)"><template x-for="(part, i) in meterDetails(one.meter)" :key="i"><span><span x-show="i" aria-hidden="true"> · </span><span class="part" x-text="part"></span></span></template></span>
                </div>
              </template>
            </div>
          </div>
        </template>
        <p class="qstate" x-show="quotaState(item)" :class="quotaState(item) && quotaState(item).cls" x-text="quotaState(item) ? quotaState(item).text : ''"></p>
      </article>
    </template>
    <div class="empty" x-show="boxQuota.loaded && !boxQuota.list.length && !boxQuota.asking">还没有盒子报过额度。盒子连上以后，打开这页会问它一下。</div>
  </section>
`));
})();
