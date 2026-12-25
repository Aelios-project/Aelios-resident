// What the helpers of the boxes have left, for the boxes' page (views/settings.js): a card for each helper of each box.
var QUOTA_CARDS = String.raw`
        <div class="quota-asking" role="status" x-show="boxQuota.asking"><span class="track" aria-hidden="true"><span></span></span><span>正在读取额度…</span></div>
        <template x-for="item in quotaCards()" :key="item.boxId + item.plug">
          <article class="card qcard" :class="item.report.off && 'off'" :aria-label="plugTitle(item.plug) + '，' + item.boxName">
            <div class="qhead">
              <div class="qtitle"><h2 x-text="plugTitle(item.plug)"></h2><span class="qplan" x-show="item.report.plan" :title="item.report.plan" x-text="item.report.plan"></span></div>
              <div class="qsub"><span class="qbox" x-show="boxes.list.length > 1" :title="item.boxName" x-text="item.boxName"></span><span class="qwhen" x-text="quotaChecked(item)"></span></div>
            </div>
            <template x-for="group in meterGroups(item.report)" :key="group.title">
              <div class="qgroup" :class="group.title && 'paired'">
                <h3 x-show="group.title" x-text="group.title"></h3>
                <div class="qmeters">
                  <template x-for="one in group.meters" :key="one.label">
                    <div class="qm" :class="meterKnown(one.meter) ? meterLevel(one.meter) : 'none'">
                      <div class="qm-top">
                        <span class="qm-name" x-text="one.label"></span>
                        <span class="qm-left"><small x-show="meterKnown(one.meter)">剩余</small><span x-text="meterNumber(one.meter)"></span></span>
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
        </template>`;
