// Static application markup, mounted in place before the deferred Alpine script starts.
(function () {
  var marker = document.currentScript.previousElementSibling;
  var range = document.createRange();
  range.selectNode(marker);
  marker.replaceWith(range.createContextualFragment(String.raw`
  <!-- ===== settings ===== -->
  <header class="top plain" x-show="authed && view === 'config'">
    <button class="icon-btn" type="button" @click="goBack()" :aria-label="backText()" :title="backText()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></button>
    <h1 class="title" x-text="configSection ? sectionTitle() : '设置'"></h1>
  </header>
  <section class="page" x-ref="config" x-show="authed && view === 'config'">

    <!-- the list -->
    <template x-if="!configSection">
      <div class="section">
        <template x-for="group in SETTINGS_HOME" :key="group.title">
          <div class="section" style="gap: 6px">
            <p class="group-title" x-text="group.title"></p>
            <div class="list">
              <template x-for="id in group.rows" :key="id">
                <button class="li" type="button" @click="openSection(id)">
                  <span class="ico" :class="{ v: ['aelios', 'voice', 'tasks'].includes(id), c: ['im', 'stickers'].includes(id), g: ['push', 'mcp', 'playground', 'heartbeat', 'thinking'].includes(id), t: ['web', 'custom'].includes(id) }" aria-hidden="true">
                    <svg x-show="id === 'aelios'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4.5h11a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11"/></svg>
                    <svg x-show="id === 'im'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 4v-4A2.5 2.5 0 0 1 4 13.5z"/></svg>
                    <svg x-show="id === 'push'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg>
                    <svg x-show="id === 'voice'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>
                    <svg x-show="id === 'stickers'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-8-8h8z"/><path d="M8.5 14c1.8 2 5.2 2 7 0"/><path d="M9 9.5h.01M15 9.5h.01"/></svg>
                    <svg x-show="id === 'web'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.8 2.4 14.2 0 17M12 3.5c-2.4 2.8-2.4 14.2 0 17"/></svg>
                    <svg x-show="id === 'tasks'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h10"/><path d="M4 12h16"/><path d="M4 17h12"/><circle cx="19" cy="7" r="2"/></svg>
                    <svg x-show="id === 'mcp'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4v5M15 4v5"/><path d="M6 9h12v3a6 6 0 0 1-12 0z"/><path d="M12 18v3"/></svg>
                    <svg x-show="id === 'playground'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M18.5 16.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/></svg>
                    <svg x-show="id === 'heartbeat'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M12 3.5l2 5.5 5.5 2-5.5 2-2 5.5-2-5.5-5.5-2 5.5-2z"/></svg>
                    <svg x-show="id === 'thinking'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M3.5 7l8.5 6 8.5-6"/></svg>
                    <svg x-show="id === 'custom'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 18a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 9.5z"/></svg>
                  </span>
                  <span class="name" x-text="CONFIG_MENU.find(function (m) { return m.id === id; }).title"></span>
                  <span class="val" :class="sectionNeeds(id) && 'needs'" x-text="sectionSummary(id)"></span>
                  <svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
                </button>
              </template>
            </div>
          </div>
        </template>
        <div class="list">
          <div class="li">
            <span class="name">外观</span>
            <div class="seg" role="group" aria-label="外观">
              <button type="button" :aria-pressed="themePref === 'dark'" @click="setTheme('dark')" title="夜" aria-label="夜"><i class="i i-moon" aria-hidden="true"></i></button>
              <button type="button" :aria-pressed="themePref === 'light'" @click="setTheme('light')" title="昼" aria-label="昼"><i class="i i-sun" aria-hidden="true"></i></button>
              <button type="button" :aria-pressed="themePref === 'auto'" @click="setTheme('auto')" title="跟系统" aria-label="跟系统"><i class="i i-auto" aria-hidden="true"></i></button>
            </div>
          </div>
          <div class="li" x-show="home.can">
            <span class="name">主屏幕</span>
            <span class="val" x-show="home.can === 'ios'">分享 →「添加到主屏幕」</span>
            <button class="icon-btn sm" type="button" x-show="home.can === 'prompt'" @click="addToHome()" title="放到主屏幕" aria-label="放到主屏幕"><i class="i i-add-home" aria-hidden="true"></i></button>
          </div>
          <button class="li" type="button" x-show="!miniApp" @click="toggleUpdate()" :aria-expanded="update.open">
            <span class="name">更新</span>
            <span class="val" :class="updateNeeds() && 'needs'" x-text="updateSummary()"></span>
            <svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
          </button>
        </div>
        <!-- one-click update from the signed releases (src/self-update.ts) -->
        <div class="card section" x-show="!miniApp && update.open" aria-live="polite">
          <p class="status-line" x-text="updateLine()"></p>
          <template x-if="update.info && !update.info.connected">
            <div class="section">
              <p class="hint">第一次要一把 Cloudflare 钥匙：点下面的按钮，选你的账号，一路点「继续」和「创建」，复制那串字粘回来。</p>
              <a class="btn small" :href="update.info.tokenPage" target="_blank" rel="noopener noreferrer">去 Cloudflare 拿钥匙</a>
              <div class="inline">
                <input x-model="update.token" type="password" placeholder="粘贴钥匙" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Cloudflare 钥匙">
                <button class="icon-btn sm primary" type="button" x-show="update.token.trim()" :disabled="Boolean(update.busy)" @click="connectUpdate()" title="保存" aria-label="保存"><i class="i i-check" aria-hidden="true"></i></button>
              </div>
            </div>
          </template>
          <button class="btn" type="button" x-show="update.info && update.info.canUpdate" :disabled="Boolean(update.busy)" @click="startUpdate()" x-text="'更新到 ' + (update.info && update.info.latest)"></button>
          <button class="btn small" type="button" x-show="update.info && update.info.state === 'done' && update.info.goal && update.info.goal !== update.info.current" @click="location.reload()">刷新页面</button>
          <p class="error" role="alert" x-show="update.error" x-text="update.error"></p>
          <button class="more" type="button" x-show="update.info && update.info.connected && update.info.state !== 'running'" :disabled="Boolean(update.busy)" @click="forgetUpdate()">换一把钥匙</button>
        </div>
        <p class="hint">这里存的优先；空着的用 Cloudflare 里同名的变量，再没有就用默认。key 和 bot token 只能填不能看。带「应用到全部住户」的项，可一次性复制到其他住户，之后各自独立。</p>
        <button class="icon-btn sm danger" type="button" @click="logout()" title="锁上网页门" aria-label="锁上网页门"><i class="i i-lock" aria-hidden="true"></i></button>
      </div>
    </template>

    <!-- a section of plain settings (and the extras some of them have) -->
    <template x-if="configSection && groupOf(configSection) && configSection !== 'im'">
      <div class="card section">
        <p class="hint lead" x-show="groupHint(groupOf(configSection))" x-text="groupHint(groupOf(configSection))"></p>
        <p class="status-line" x-show="configSection === 'voice'" :class="sectionNeeds('voice') && 'needs'" x-text="voiceStatus()"></p>
        <template x-if="configSection === 'voice'">
          <div class="set">
            <div class="inline">
              <button class="btn small" type="button" :disabled="voiceDesignBusy || voiceDesignActive() || Boolean(configBusy)" @click="startVoiceDesign()">让住户给自己捏声音</button>
            </div>
            <p class="hint">选 ElevenLabs 并存好有声音生成权限的 API Key。住户会在聊天里写音色描述，生成会使用 ElevenLabs 额度。</p>
            <p class="hint" role="status" x-show="voiceDesignActive()" x-text="voiceDesignStatus()"></p>
            <p class="error" role="alert" x-show="voiceDesignError" x-text="voiceDesignError"></p>
          </div>
        </template>

        <template x-if="configSection === 'push'">
          <div class="section">
            <p class="hint">它主动找你、线程做完、闹钟响了，推到这台设备上。</p>
            <p class="status-line" x-show="miniApp">在 Telegram 里打开时用不了；用浏览器打开这个网页再来开。</p>
            <p class="status-line needs" x-show="!miniApp && !push.native && !push.supported && push.ios && !push.standalone">iPhone 和 iPad：先在 Safari 里点「分享 → 添加到主屏幕」，从主屏幕打开，再来这里开通知。</p>
            <p class="status-line" x-show="!miniApp && !push.native && !push.supported && !(push.ios && !push.standalone)">这个浏览器收不了网页通知（要 https，或者换个浏览器）。</p>
            <template x-if="!miniApp && push.supported">
              <div class="inline">
                <span x-text="push.on ? '这台设备：开着' : '这台设备：没开'"></span><span class="spacer"></span>
                <button class="icon-btn sm primary" type="button" x-show="!push.on" :disabled="push.busy" @click="enablePush()" title="打开通知" aria-label="打开通知"><i class="i i-bell" aria-hidden="true"></i></button>
                <button class="icon-btn sm" type="button" x-show="push.on" @click="testPush()" title="试一下" aria-label="试一下"><i class="i i-send" aria-hidden="true"></i></button>
                <button class="icon-btn sm" type="button" x-show="push.on" :disabled="push.busy" @click="disablePush()" title="关掉通知" aria-label="关掉通知"><i class="i i-bell-off" aria-hidden="true"></i></button>
              </div>
            </template>
            <p class="status-line" x-show="push.native && push.pending">正在等待系统登记通知…</p>
            <p class="hint" x-show="push.devices" x-text="'一共 ' + push.devices + ' 台设备开着通知。'"></p>
            <p class="error" x-show="push.error" x-text="push.error"></p>
          </div>
        </template>

        <template x-if="configSection === 'thinking'">
          <div class="mini-row" aria-live="polite">
            <div class="top-line"><span class="t">写信和 Aelios 送达</span><button class="icon-btn sm" type="button" :disabled="Boolean(letterBusy) || Boolean(configBusy)" @click="loadLetter()" :title="letterBusy === 'load' ? '读取中…' : '刷新'" :aria-label="letterBusy === 'load' ? '读取中…' : '刷新'" :aria-busy="String(letterBusy === 'load')"><i class="i i-refresh" aria-hidden="true"></i></button></div>
            <p class="status-line" x-text="letterWriteStatus()"></p>
            <p class="hint" x-text="'最近写信时间：' + letterTime(letter.write && letter.write.at)"></p>
            <p class="error" x-show="letter.write && letter.write.error" x-text="letter.write && letter.write.error"></p>
            <p class="status-line" x-text="letterDeliveryStatus()"></p>
            <p class="hint" x-text="letterDeliveryCounts()"></p>
            <p class="hint" x-show="letter.delivery.latest" x-text="letterDeliveryDetail()"></p>
            <p class="error" x-show="letter.delivery.latest && letter.delivery.latest.lastError" x-text="letter.delivery.latest && letter.delivery.latest.lastError"></p>
            <details>
              <summary>送达是怎么重试的</summary>
              <p class="help">待发送的信首次立即同步，最多自动尝试 6 次，后续间隔为 30 秒、2 分钟、10 分钟、30 分钟、2 小时；失败保留，可手动重试。移除 Aelios 配置、更换地址或记忆空间时先暂停，不把旧信发给新目标；只换 key 可用新 key 重试。

重试同步只重发已写好的信，不调用模型、不重写信。确认送达不等同于 Aelios 后台记忆处理已完成。当前接收接口不去重；若已保存但成功响应丢失，重试可能产生重复原文。</p>
            </details>
            <div class="inline" x-show="letterCanRetry()"><span class="spacer"></span><button class="icon-btn sm primary" type="button" :disabled="Boolean(letterBusy) || Boolean(configBusy)" @click="retryLetter()" :title="letterBusy === 'retry' ? '同步中…' : '重试同步'" :aria-label="letterBusy === 'retry' ? '同步中…' : '重试同步'" :aria-busy="String(letterBusy === 'retry')"><i class="i i-refresh" aria-hidden="true"></i></button></div>
            <p class="error" x-show="letterError" x-text="letterError"></p>
          </div>
        </template>

        <template x-for="meta in plainFields(groupOf(configSection))" :key="meta.key">
          <div class="set">
            <div class="label">
              <span x-text="meta.label"></span>
              <button class="qmark" type="button" x-show="helpFor(meta)" @click="toggleHelp(meta.key)" :aria-expanded="Boolean(helpOpen[meta.key])" :aria-label="'说明：' + meta.label">?</button>
              <span class="spacer"></span>
              <button class="btn small" type="button" x-show="!miniApp && field(meta.key) && field(meta.key).applyAll" :disabled="Boolean(configBusy) || Boolean(applyAllBusy) || !savedHere(meta.key) || configDirty(meta.key)" @click="applyConfigToAll(meta)" :title="configDirty(meta.key) || !savedHere(meta.key) ? '先保存这一项' : '一次性复制给所有其他住户'" x-text="applyAllBusy === 'config:' + meta.key ? '应用中…' : '应用到全部住户'"></button>
              <span class="pill" x-show="tagText(meta)" :class="tagClass(meta)" x-text="tagText(meta)"></span>
            </div>
            <p class="help" x-show="helpOpen[meta.key]" x-text="helpFor(meta)"></p>
            <p class="help" x-show="idleNote(meta)" x-text="idleNote(meta)"></p>
            <template x-if="field(meta.key) && field(meta.key).kind === 'choice'">
              <div class="choices">
                <template x-for="choice in field(meta.key).choices" :key="choice">
                  <button class="choice" type="button" :class="inEffect(meta) === choice && 'on'" :disabled="Boolean(configBusy)" @click="pickChoice(meta, choice)" x-text="choiceLabel(meta, choice)"></button>
                </template>
              </div>
            </template>
            <template x-if="field(meta.key) && meta.hours">
              <div class="inline">
                <span>从</span>
                <select :value="hoursPart(meta, 'start')" @change="setHours(meta, 'start', $event.target.value)" :disabled="Boolean(configBusy)" aria-label="从几点">
                  <template x-for="h in 24" :key="h"><option :value="h - 1" :selected="h - 1 === hoursPart(meta, 'start')" x-text="(h - 1) + ' 点'"></option></template>
                </select>
                <span>到</span>
                <select :value="hoursPart(meta, 'end')" @change="setHours(meta, 'end', $event.target.value)" :disabled="Boolean(configBusy)" aria-label="到几点">
                  <template x-for="h in 24" :key="h"><option :value="h - 1" :selected="h - 1 === hoursPart(meta, 'end')" x-text="(h - 1) + ' 点'"></option></template>
                </select>
                <span class="spacer"></span>
                <button class="icon-btn sm primary" type="button" x-show="configDirty(meta.key)" :disabled="Boolean(configBusy)" @click="saveHours(meta)" title="保存" aria-label="保存"><i class="i i-check" aria-hidden="true"></i></button>
              </div>
            </template>
            <template x-if="field(meta.key) && field(meta.key).kind !== 'choice' && !meta.hours">
              <div class="inline">
                <input x-model="configDraft[meta.key]" :type="field(meta.key).kind === 'secret' ? 'password' : 'text'" :placeholder="placeholderFor(meta)" autocomplete="off" autocapitalize="off" spellcheck="false" :aria-label="meta.label" @keydown.enter.prevent="saveConfig(meta.key, configDraft[meta.key])">
                <button class="icon-btn sm primary" type="button" x-show="configDirty(meta.key)" :disabled="Boolean(configBusy)" @click="saveConfig(meta.key, configDraft[meta.key])" title="保存" aria-label="保存"><i class="i i-check" aria-hidden="true"></i></button>
                <button class="icon-btn sm" type="button" x-show="!configDirty(meta.key) && savedHere(meta.key)" :disabled="Boolean(configBusy)" @click="saveConfig(meta.key, '')" title="清掉" aria-label="清掉"><i class="i i-clear" aria-hidden="true"></i></button>
              </div>
            </template>
            <div class="choices" x-show="picksFor(meta).length">
              <template x-for="pick in picksFor(meta)" :key="pick">
                <button class="choice small" type="button" :class="textInEffect(meta) === pick && 'on'" :disabled="Boolean(configBusy)" @click="pickText(meta, pick)" x-text="pickLabel(meta, pick)"></button>
              </template>
            </div>
            <p class="error" x-show="configError[meta.key]" x-text="configError[meta.key]"></p>
          </div>
        </template>
        <button class="more" type="button" x-show="hasMore(groupOf(configSection))" @click="configMore = !configMore" :aria-expanded="configMore">
          <span x-text="configMore ? '收起' : '更多设置'"></span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
        </button>

        <template x-if="configSection === 'heartbeat' && alarms.alarms.length">
          <div class="section">
            <div class="label set" style="border: 0; padding: 0"><span>它定的闹钟</span><span class="spacer"></span><span class="pill" x-text="alarms.alarms.length + ' / ' + alarms.limit"></span></div>
            <p class="hint" x-show="!alarms.on">闹钟关着，这些到点不响；一次的过了时间就没了。</p>
            <template x-for="alarm in alarms.alarms" :key="alarm.id">
              <div class="mini-row">
                <div class="top-line"><span class="t" x-text="alarm.note"></span><span class="pill" x-text="alarm.when"></span></div>
                <div class="inline"><span class="hint" x-text="'下次 ' + alarm.next"></span><span class="spacer"></span>
                  <button class="icon-btn sm" type="button" x-show="alarm.edit" @click="editAlarm(alarm)" title="改时间" aria-label="改时间"><i class="i i-clock" aria-hidden="true"></i></button>
                  <button class="icon-btn sm" type="button" :disabled="Boolean(alarmBusy)" @click="removeAlarm(alarm)" title="删掉" aria-label="删掉"><i class="i i-trash" aria-hidden="true"></i></button></div>
              </div>
            </template>
            <p class="error" x-show="alarmError" x-text="alarmError"></p>
          </div>
        </template>

        <template x-if="configSection === 'web' && (inEffect(metaOf('WEB_FETCH')) !== 'off' || threadApis())">
          <div class="section">
            <div class="label"><span>带钥匙的网站</span><button class="qmark" type="button" @click="toggleHelp('sites')" :aria-expanded="Boolean(helpOpen.sites)" aria-label="说明：带钥匙的网站">?</button></div>
            <p class="help" x-show="helpOpen.sites">跟云端环境的网络密钥一样：钥匙挂在一个网站上，读那个网站、线程调它的 API 时自动带上，模型看不到，别的网站也拿不到。只认 https。

左边名字、右边值，不够就点 ＋ 加一行。Cloudflare 门禁：点「Cloudflare 门禁」，服务令牌的 Client ID 和 Client Secret 各粘一格，还要在那个应用里加一条动作是 Service Auth 的策略。GitHub 私库：网站填 raw.githubusercontent.com，点「一串 token」，粘一个 Contents 只读的 fine-grained token。别在聊天里发钥匙。

小红书 Cookie 那一行可以点「应用到全部住户」：确认后把当前住户的 Cookie 一次性复制给其他住户，不复制别的请求头；之后各住户各自独立。</p>
            <template x-for="site in sites" :key="site.host">
              <div class="inline"><span style="font-size: 14px; overflow-wrap: anywhere" x-text="site.host"></span><span class="pill" x-text="site.names.join('、')"></span><span class="spacer"></span>
                <button class="btn small" type="button" x-show="!miniApp && isXhsCookie(site)" :disabled="Boolean(siteBusy) || Boolean(applyAllBusy)" @click="applySiteToAll(site)" x-text="applyAllBusy === 'site:' + site.host ? '应用中…' : '应用到全部住户'"></button>
                <button class="icon-btn sm" type="button" :disabled="Boolean(siteBusy)" @click="editSite(site)" title="换钥匙" aria-label="换钥匙"><i class="i i-pencil" aria-hidden="true"></i></button>
                <button class="icon-btn sm" type="button" :disabled="Boolean(siteBusy)" @click="removeSite(site)" title="拿掉" aria-label="拿掉"><i class="i i-trash" aria-hidden="true"></i></button></div>
            </template>
            <div class="inline"><input x-model="siteDraft.site" type="text" :placeholder="sitePlaceholder()" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="网站"></div>
            <div class="choices"><button type="button" class="choice small" @click="sitePreset('access')">Cloudflare 门禁</button><button type="button" class="choice small" @click="sitePreset('token')">一串 token</button></div>
            <template x-for="(line, index) in siteDraft.lines" :key="index">
              <div class="inline header-line">
                <input x-model="line.name" type="text" placeholder="名字" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="名字">
                <input class="secret" x-model="line.value" type="text" :placeholder="line.name.trim().toLowerCase() === 'authorization' ? '粘 token 就行' : '值'" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="值">
                <button class="line-btn" type="button" x-show="siteDraft.lines.length > 1" @click="siteDraft.lines.splice(index, 1)" aria-label="删掉这一行">×</button>
              </div>
            </template>
            <div class="inline"><button class="line-btn" type="button" x-show="siteDraft.lines.length < 6" @click="siteDraft.lines.push({ name: '', value: '' })" aria-label="加一行">＋</button><span class="spacer"></span>
              <button class="icon-btn sm primary" type="button" :disabled="Boolean(siteBusy) || !siteDraft.site.trim() || !siteKeyText()" @click="addSite()" :title="siteBusy === 'add' ? '存…' : siteReplacing() ? '换上' : '存上'" :aria-label="siteBusy === 'add' ? '存…' : siteReplacing() ? '换上' : '存上'" :aria-busy="String(siteBusy === 'add')"><i class="i i-check" aria-hidden="true"></i></button></div>
            <p class="error" x-show="siteError" x-text="siteError"></p>
          </div>
        </template>

        <template x-if="configSection === 'custom'">
          <div class="section" x-init="loadBoxes()">
            <p class="hint" x-show="!boxes.noteSeen">Kiro 的 API key 和 Claude 的 setup token 不再填在这里：它们只放在盒子那台机器上，不经过住户。以前填过的已经清掉了。<a href="https://github.com/wusaki0723/Aelios-resident/blob/main/docs/claude-box.md" target="_blank" rel="noopener noreferrer">怎么装盒子</a> <button class="btn small" type="button" @click="boxNoteDone()">知道了</button></p>
            <div class="inline"><span style="white-space: nowrap">盒子</span><span class="spacer"></span>
              <button class="icon-btn sm" type="button" :disabled="boxes.busy" @click="boxesCode()" title="配一台盒子" aria-label="配一台盒子"><i class="i i-link" aria-hidden="true"></i></button></div>
            <p class="hint" x-show="boxes.code">在盒子那台机器上的 acp-box 文件夹里运行（10 分钟内有效，用一次作废）：</p>
            <code class="copy" x-show="boxes.code" x-text="boxCommand()"></code>
            <template x-for="box in boxes.list" :key="box.id">
              <div class="set">
                <div class="inline"><span x-text="box.name"></span><span class="pill" x-show="typeof box.version === 'string' && box.version.length > 0 && box.version.length <= 32 && !/[^0-9A-Za-z._+-]/.test(box.version)" x-text="typeof box.version === 'string' && box.version.length > 0 && box.version.length <= 32 && !/[^0-9A-Za-z._+-]/.test(box.version) ? box.version : ''"></span><span class="spacer"></span><span class="pill" :class="box.online ? 'ok' : ''" x-text="boxState(box)"></span>
                  <button class="icon-btn sm danger" type="button" :disabled="boxes.busy" @click="boxRevoke(box)" title="撤销这台盒子" aria-label="撤销这台盒子"><i class="i i-trash" aria-hidden="true"></i></button></div>
                <p class="hint" x-text="'插头：' + (box.plugs.length ? box.plugs.join('、') : '还没连上过')"></p>
              </div>
            </template>
            <template x-for="choice in boxChoices()" :key="choice.plug">
              <label class="inline"><span x-text="choice.plug + ' 用哪台'"></span><span class="spacer"></span>
                <select :value="choice.serving" @change="boxServe(choice.plug, $event.target.value)">
                  <option value="">最近连上的</option>
                  <template x-for="box in choice.boxes" :key="box.id"><option :value="box.id" x-text="box.name"></option></template>
                </select></label>
            </template>
            <p class="hint" x-show="boxes.loaded && !boxes.list.length">还没有盒子。模型填 kiro/…、agy/…、codex/… 或 claude-code/… 要先配一台；盒子不在线时，这一轮用默认模型，聊天里会留一行。</p>
            <p class="error" x-show="boxes.error" x-text="boxes.error"></p>
          </div>
        </template>

        <template x-if="configSection === 'tasks' && shown(metaOf('CLOUD_TASK_GITHUB_TOKEN'))">
          <div class="section">
            <template x-if="cloud.on && cloud.github.on">
              <div class="inline">
                <span style="white-space: nowrap">GitHub Actions</span><span class="spacer"></span>
                <a class="pill ok" x-show="cloud.github.repo" :href="cloud.github.url" target="_blank" rel="noopener noreferrer" x-text="cloud.github.repo"></a>
                <button class="icon-btn sm" type="button" x-show="cloud.github.repo" :disabled="Boolean(cloudBusy)" @click="testTask('linux')" :title="cloudBusy === 'linux' ? '派出去…' : '试一下'" :aria-label="cloudBusy === 'linux' ? '派出去…' : '试一下'" :aria-busy="String(cloudBusy === 'linux')"><i class="i i-send" aria-hidden="true"></i></button>
                <button class="icon-btn sm" type="button" x-show="!cloud.github.repo" :disabled="Boolean(cloudBusy)" @click="setUpGitHub()" :title="cloudBusy === 'github' ? '接…' : '接上'" :aria-label="cloudBusy === 'github' ? '接…' : '接上'" :aria-busy="String(cloudBusy === 'github')"><i class="i i-link" aria-hidden="true"></i></button>
              </div>
            </template>
            <p class="error" x-show="cloud.on && cloud.github.problem" x-text="cloud.github.problem"></p>
            <div class="choices" x-show="cloud.on && !cloud.github.on"><a class="btn small" :href="cloud.github.tokenPage" target="_blank" rel="noopener noreferrer">去 GitHub 生成 token</a></div>
            <div class="set machine" x-show="cloud.on" x-init="loadMachine()">
              <div class="inline"><span style="white-space: nowrap">机器</span><span class="spacer"></span><span class="pill" :class="machine.machine && machine.machine.online ? 'ok' : ''" x-text="machineState()"></span>
                <button class="icon-btn sm" type="button" x-show="!machine.machine" :disabled="machine.busy" @click="machineCode()" title="生成配对码" aria-label="生成配对码"><i class="i i-link" aria-hidden="true"></i></button>
                <button class="icon-btn sm danger" type="button" x-show="machine.machine" :disabled="machine.busy" @click="machineRevoke()" title="撤销这台机器" aria-label="撤销这台机器"><i class="i i-trash" aria-hidden="true"></i></button></div>
              <p class="hint" x-show="machine.code && !machine.machine">在那台机器上运行（10 分钟内有效，用一次作废）：</p>
              <code class="copy" x-show="machine.code && !machine.machine" x-text="machineCommand()"></code>
              <p class="error" x-show="machine.error" x-text="machine.error"></p>
            </div>
            <details x-show="cloud.on">
              <summary>怎么接</summary>
              <ol class="help" style="padding-left: 28px; white-space: normal">
                <li><strong>GitHub Actions</strong>：点「去 GitHub 生成 token」，repo 和 workflow 已经勾好，拉到底点 Generate token，复制粘到上面。住户会建一个私有仓库 <code>resident-hands</code> 在里面干活。</li>
              </ol>
            </details>
            <div class="inline"><span class="spacer"></span><button class="icon-btn sm primary" type="button" :disabled="!cloud.on || Boolean(cloudBusy)" @click="testTask()" :title="cloudBusy === true ? '派出去…' : '试一下'" :aria-label="cloudBusy === true ? '派出去…' : '试一下'" :aria-busy="String(cloudBusy === true)"><i class="i i-send" aria-hidden="true"></i></button></div>
            <p class="error" x-show="cloudError" x-text="cloudError"></p>
            <template x-if="cloud.on">
              <div class="set roles">
                <div class="label"><span>角色</span><span class="spacer"></span>
                  <button class="icon-btn sm" type="button" x-show="!roleEdit && cloud.roles.length < 12" @click="editRole(null)" aria-label="加一个角色" title="加一个角色"><i class="i i-plus" aria-hidden="true"></i></button></div>
                <p class="hint">派活时带上角色，要求就不用每次从头写。选的模型管住户这里和 GitHub Actions 上的线程。</p>
                <p class="hint" x-show="machine.machine">派到机器上的活另填「机器上的模型」：写帮手自己认的 id（比如 Claude Code 的 claude-sonnet-4-6），不是上面那种 anthropic/… 的写法；不填就用帮手默认的。Kiro 一直用 auto，不用填。</p>
                <template x-for="row in roleRows()" :key="row.key">
                  <div class="mini-row">
                    <template x-if="!editingRole(row)">
                      <div class="role-view">
                        <div class="top-line"><span class="t" x-text="row.role.name"></span><span class="pill" x-text="roleModelText(row.role)"></span><span class="spacer"></span>
                          <button class="icon-btn sm" type="button" :disabled="roleBusy || Boolean(roleEdit)" @click="editRole(row.role)" aria-label="改" title="改"><i class="i i-pencil" aria-hidden="true"></i></button>
                          <button class="icon-btn sm danger" type="button" :disabled="roleBusy || Boolean(roleEdit)" @click="removeRole(row.role)" aria-label="删掉" title="删掉"><i class="i i-trash" aria-hidden="true"></i></button></div>
                        <p class="hint clip" x-text="row.role.template"></p>
                      </div>
                    </template>
                    <template x-if="editingRole(row)">
                      <div class="role-edit">
                        <input x-show="roleEdit.fresh" x-model="roleEdit.name" type="text" placeholder="名字，比如 tester" maxlength="24" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="角色的名字">
                        <b x-show="!roleEdit.fresh" x-text="roleEdit.name"></b>
                        <textarea x-model="roleEdit.template" rows="5" maxlength="1500" placeholder="这个角色怎么干活、交回来写什么" aria-label="怎么干活"></textarea>
                        <select x-model="roleEdit.pick" aria-label="用哪个模型">
                          <option value="">线程的模型</option>
                          <template x-for="id in roleModels()" :key="id"><option :value="id" :selected="id === roleEdit.pick" x-text="id"></option></template>
                          <option value="…">自己填…</option>
                        </select>
                        <input x-show="roleEdit.pick === '…'" x-model="roleEdit.own" type="text" placeholder="模型 id，比如 anthropic/claude-haiku-5.5" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="模型 id">
                        <input x-show="machine.machine || roleEdit.machineModel" x-model="roleEdit.machineModel" type="text" placeholder="机器上的模型，比如 claude-sonnet-4-6" maxlength="120" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="机器上的模型">
                        <input x-show="machine.machine || roleEdit.machineModel || roleEdit.family" x-model="roleEdit.family" type="text" placeholder="它是哪家的，比如 anthropic、openai" maxlength="40" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="机器上的模型是哪家的">
                        <div class="inline"><span class="spacer"></span>
                          <button class="icon-btn sm" type="button" @click="roleEdit = null" aria-label="不改了" title="不改了"><i class="i i-x" aria-hidden="true"></i></button>
                          <button class="icon-btn sm primary" type="button" :disabled="roleBusy || !roleEdit.name.trim() || !roleEdit.template.trim()" @click="saveRole()" aria-label="存" title="存"><i class="i i-check" aria-hidden="true"></i></button></div>
                      </div>
                    </template>
                  </div>
                </template>
                <details x-show="(cloud.recommendedRoles || []).length">
                  <summary>推荐角色包</summary>
                  <p class="hint">按需逐个安装，不会自动加入；安装后可以编辑或删除。最多 <span x-text="cloud.rolesMax || 12"></span> 个角色。</p>
                  <template x-for="pack in (cloud.recommendedRoles || [])" :key="pack.name">
                    <div class="mini-row">
                      <div class="top-line"><span class="t" x-text="pack.name"></span><span class="spacer"></span>
                        <span class="pill" x-show="recommendedRoleInstalled(pack)">已安装</span>
                        <button class="icon-btn sm" type="button" :disabled="roleBusy || Boolean(roleEdit) || recommendedRoleFull() || recommendedRoleInstalled(pack)" @click="installRecommendedRole(pack)" :aria-label="'安装 ' + pack.name" :title="'安装 ' + pack.name"><i class="i i-plus" aria-hidden="true"></i></button>
                      </div>
                      <p class="hint" style="white-space: pre-wrap" x-text="pack.template"></p>
                    </div>
                  </template>
                  <p class="hint" x-show="recommendedRoleFull()">角色已满，先删掉一个再安装。</p>
                </details>
                <p class="error" x-show="roleError" x-text="roleError"></p>
              </div>
            </template>
            <template x-if="cloud.tasks.length">
              <div class="section">
                <div class="label"><span>最近的活</span><span class="spacer"></span><span class="pill" x-text="'24 小时内 ' + cloud.today + ' 单'"></span></div>
                <template x-for="task in cloud.tasks" :key="task.id">
                  <div class="mini-row">
                    <div class="top-line"><span class="t" x-text="taskTitle(task)"></span><span class="pill" :class="taskPill(stateOf(task))" x-text="taskStatusText(stateOf(task), task.runs)"></span></div>
                    <p class="hint" x-show="task.summary || task.progress" x-text="task.summary || task.progress"></p>
                    <div class="choices">
                      <button class="icon-btn sm" type="button" x-show="!task.test" @click="openThread(task.thread)" title="打开线程" aria-label="打开线程"><i class="i i-open" aria-hidden="true"></i></button>
                      <template x-for="link in taskLinks(task)" :key="link.url"><a class="btn small" :href="link.url" target="_blank" rel="noopener noreferrer" x-text="link.text"></a></template>
                    </div>
                  </div>
                </template>
              </div>
            </template>
          </div>
        </template>
      </div>
    </template>

    <!-- the chat doors, as steps -->
    <template x-if="configSection === 'im'">
      <div class="section">
        <p class="hint" x-text="groupHint(groupOf('im'))"></p>
        <div class="list"><div class="li"><span class="ico g" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.8 2.4 14.2 0 17M12 3.5c-2.4 2.8-2.4 14.2 0 17"/></svg></span><span class="name">网页</span><span class="val">一直在</span></div></div>
        <template x-for="door in ['telegram', 'wecom']" :key="door">
          <section class="door" :class="doorNeeds(door) && 'needs'">
            <div class="door-head">
              <span class="ico" :class="door === 'telegram' ? 't' : 'v'" aria-hidden="true">
                <svg x-show="door === 'telegram'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M21 4L3 11l6 2.5L11 20l3-4.5 4.5 3.5z"/><path d="M9 13.5L18 7"/></svg>
                <svg x-show="door === 'wecom'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 10.5c0-3.6 3.3-6.5 7.5-6.5s7.5 2.9 7.5 6.5S15.2 17 11 17c-.9 0-1.7-.1-2.5-.4L5 18l.9-3A6 6 0 0 1 3.5 10.5z"/><path d="M14.5 19.5c.7.3 1.5.5 2.5.5l2.5 1-.5-2.2c1-.8 1.5-1.9 1.5-3.1"/></svg>
              </span>
              <div class="txt"><h2 x-text="door === 'telegram' ? 'Telegram' : '企业微信'"></h2><span x-text="doorHint(door)"></span></div>
              <span class="pill" :class="doorPill(door).cls" x-text="doorPill(door).text"></span>
            </div>
            <div class="door-body" x-show="doorNeeds(door)"><p class="status-line needs" x-text="door === 'telegram' ? telegramStatus() : wecomStatus()"></p></div>
            <div class="door-body" x-show="doorIdle(door)">
              <button class="btn small" type="button" style="align-self: flex-start" @click="toggleStep(door, 'start')" x-text="door === 'telegram' ? '接 Telegram' : '接企业微信'"></button>
            </div>
            <ol class="steps" x-show="!doorIdle(door)">
              <template x-for="step in doorSteps(door)" :key="step.id">
                <li class="step" :class="step.state">
                  <div class="rail">
                    <span class="num"><svg x-show="step.state === 'done'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg><span x-show="step.state !== 'done'" x-text="step.state === 'extra' ? '+' : step.index + 1"></span></span>
                    <i></i>
                  </div>
                  <div class="body">
                    <div class="t"><b x-text="step.title"></b><span class="spacer"></span>
                      <button class="icon-btn sm" type="button" x-show="step.state !== 'now'" @click="toggleStep(door, step.id)" :title="step.open ? '收起' : step.state === 'done' ? '改' : step.state === 'extra' ? '看看' : '先填'" :aria-label="step.open ? '收起' : step.state === 'done' ? '改' : step.state === 'extra' ? '看看' : '先填'"><i class="i" :class="step.open ? 'i-up' : step.state === 'done' ? 'i-pencil' : 'i-down'" aria-hidden="true"></i></button></div>
                    <div class="s" x-show="step.state === 'done' && !step.open" x-text="stepSummary(step)"></div>
                    <template x-if="step.open">
                      <div class="section" style="gap: 0">
                        <template x-if="step.url">
                          <div class="set" style="border: 0; padding-top: 0">
                            <span class="hint">企业微信「接收消息」里的 URL 填：</span>
                            <div class="copy-url"><span x-text="wecomUrl()"></span><button class="icon-btn sm" type="button" @click="copyText(wecomUrl())" title="复制" aria-label="复制"><i class="i i-copy" aria-hidden="true"></i></button></div>
                          </div>
                        </template>
                        <template x-for="meta in step.fields" :key="meta.key">
                          <div class="set">
                            <div class="label">
                              <span x-text="meta.label"></span>
                              <button class="qmark" type="button" x-show="helpFor(meta)" @click="toggleHelp(meta.key)" :aria-expanded="Boolean(helpOpen[meta.key])" :aria-label="'说明：' + meta.label">?</button>
                              <span class="spacer"></span>
                              <span class="pill" x-show="tagText(meta)" :class="tagClass(meta)" x-text="tagText(meta)"></span>
                            </div>
                            <p class="help" x-show="helpOpen[meta.key]" x-text="helpFor(meta)"></p>
                            <template x-if="field(meta.key).kind === 'choice'">
                              <div class="choices">
                                <template x-for="choice in field(meta.key).choices" :key="choice">
                                  <button class="choice" type="button" :class="inEffect(meta) === choice && 'on'" :disabled="Boolean(configBusy)" @click="pickChoice(meta, choice)" x-text="choiceLabel(meta, choice)"></button>
                                </template>
                              </div>
                            </template>
                            <template x-if="field(meta.key).kind !== 'choice'">
                              <div class="inline">
                                <input x-model="configDraft[meta.key]" :type="field(meta.key).kind === 'secret' ? 'password' : 'text'" :placeholder="placeholderFor(meta)" autocomplete="off" autocapitalize="off" spellcheck="false" :aria-label="meta.label" @keydown.enter.prevent="saveConfig(meta.key, configDraft[meta.key])">
                                <button class="icon-btn sm primary" type="button" x-show="configDirty(meta.key)" :disabled="Boolean(configBusy)" @click="saveConfig(meta.key, configDraft[meta.key])" title="保存" aria-label="保存"><i class="i i-check" aria-hidden="true"></i></button>
                                <button class="icon-btn sm" type="button" x-show="!configDirty(meta.key) && savedHere(meta.key)" :disabled="Boolean(configBusy)" @click="saveConfig(meta.key, '')" title="清掉" aria-label="清掉"><i class="i i-clear" aria-hidden="true"></i></button>
                              </div>
                            </template>
                            <div class="choices" x-show="picksFor(meta).length">
                              <template x-for="pick in picksFor(meta)" :key="pick">
                                <button class="choice small" type="button" :class="textInEffect(meta) === pick && 'on'" :disabled="Boolean(configBusy)" @click="pickText(meta, pick)" x-text="pickLabel(meta, pick)"></button>
                              </template>
                            </div>
                            <p class="error" x-show="configError[meta.key]" x-text="configError[meta.key]"></p>
                          </div>
                        </template>
                      </div>
                    </template>
                  </div>
                </li>
              </template>
            </ol>
            <div class="door-body" x-show="door === 'telegram' && config.telegram && config.telegram.from">
              <div class="inline"><span class="hint">换了域名，或者 bot 不回了</span><span class="spacer"></span>
                <button class="icon-btn sm" type="button" :disabled="Boolean(configBusy)" @click="reconnectTelegram()" :title="configBusy === 'telegram' ? '接着呢…' : '重新接一次'" :aria-label="configBusy === 'telegram' ? '接着呢…' : '重新接一次'" :aria-busy="String(configBusy === 'telegram')"><i class="i i-refresh" aria-hidden="true"></i></button></div>
            </div>
          </section>
        </template>
      </div>
    </template>

    <!-- other MCP servers -->
    <template x-if="configSection === 'mcp'">
      <div class="card section">
        <p class="hint">填入 MCP 地址后点「连接」。服务需要登录时会自动打开授权页。</p>
        <template x-for="server in mcp.servers" :key="server.id">
          <div class="mini-row">
            <div class="top-line"><span class="t" x-text="server.name"></span></div>
            <span class="hint" x-text="mcpText(server)"></span>
            <span class="hint" style="font-size: 12px; overflow-wrap: anywhere" x-text="server.url"></span>
            <p class="error" x-show="server.error && server.state !== 'ready'" x-text="server.error"></p>
            <div class="inline">
              <a class="btn small primary" x-show="server.authUrl" :href="server.authUrl || '#'" target="_blank" rel="noopener noreferrer" @click="openAuth(server.authUrl, $event)">去授权</a>
              <button class="icon-btn sm" type="button" x-show="server.state !== 'ready'" :disabled="Boolean(mcpBusy)" @click="retryMcp(server)" :title="mcpBusy === server.id ? '连接中…' : (server.state === 'not-connected' || server.state === 'failed' ? '重连' : '刷新')" :aria-label="mcpBusy === server.id ? '连接中…' : (server.state === 'not-connected' || server.state === 'failed' ? '重连' : '刷新')" :aria-busy="String(mcpBusy === server.id)"><i class="i i-refresh" aria-hidden="true"></i></button>
              <span class="spacer"></span>
              <button class="icon-btn sm" type="button" :disabled="Boolean(mcpBusy)" @click="removeMcp(server)" title="断开" aria-label="断开"><i class="i i-unlink" aria-hidden="true"></i></button>
            </div>
          </div>
        </template>
        <div class="set">
          <div class="label"><span>接一个</span></div>
          <div class="inline"><input x-model="mcpDraft.url" type="url" placeholder="https://…/mcp" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="MCP 地址"></div>
          <div class="inline">
            <input x-model="mcpDraft.name" type="text" placeholder="名字，可不填" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="名字">
            <input x-model="mcpDraft.key" type="password" placeholder="key，可不填" autocomplete="off" aria-label="key">
          </div>
          <p class="hint">key 默认当 Bearer 发；写成「x-api-key: 你的key」就放进那个头。别在聊天里发 key。</p>
          <div class="inline"><span class="spacer"></span><button class="icon-btn sm primary" type="button" :disabled="Boolean(mcpBusy) || !mcpDraft.url.trim()" @click="addMcp()" :title="mcpBusy === 'add' ? '连接中…' : '连接'" :aria-label="mcpBusy === 'add' ? '连接中…' : '连接'" :aria-busy="String(mcpBusy === 'add')"><i class="i i-link" aria-hidden="true"></i></button></div>
          <p class="error" x-show="mcpError" x-text="mcpError"></p>
        </div>
        <template x-for="pkg in playground.packages" :key="pkg.id">
          <div class="mini-row">
            <div class="top-line"><span class="t" x-text="pkg.name"></span><span class="hint" x-text="pkg.version"></span></div>
            <span class="hint" x-text="playgroundText(pkg)"></span>
            <span class="hint" style="font-size: 12px; overflow-wrap: anywhere" x-text="pkg.source.repo + ' @ ' + pkg.source.commit.slice(0, 7)"></span>
            <span class="hint" style="font-size: 12px" x-text="pkg.author + ' · ' + (pkg.licensed ? pkg.license : '无许可证 · 仅本地测试')"></span>
            <p class="error" x-show="pkg.enabled && pkg.state !== 'ready'" x-text="'服务现在连不上：' + pkg.state"></p>
            <div class="inline">
              <button class="btn small" :class="pkg.enabled && 'primary'" type="button" :disabled="Boolean(playgroundBusy)" @click="togglePlayground(pkg)" x-text="pkg.enabled ? '关掉' : '打开'"></button>
              <span class="spacer"></span>
              <button class="icon-btn sm" type="button" :disabled="Boolean(playgroundBusy)" @click="openUninstall(pkg)" :title="playgroundOpen === pkg.id ? '收起' : '卸载'" :aria-label="playgroundOpen === pkg.id ? '收起' : '卸载'"><i class="i i-trash" aria-hidden="true"></i></button>
            </div>
            <div class="set" x-show="playgroundOpen === pkg.id">
              <p class="hint">挑几条作为纪念写进 Aelios 正式记忆，其余连同这一包的命名空间一起删掉，删完读回确认。</p>
              <p class="hint" x-show="!playgroundMementos.notes.length">这一包还没有记下什么。</p>
              <template x-for="note in playgroundMementos.notes" :key="note.id">
                <label style="display: flex; gap: 8px; align-items: flex-start">
                  <input type="checkbox" x-model="playgroundMementos.keep[note.id]">
                  <span style="font-size: 13px; overflow-wrap: anywhere" x-text="(note.kind === 'moment' ? '瞬间 · ' : '经过 · ') + note.content"></span>
                </label>
              </template>
              <div class="inline">
                <button class="btn small" type="button" :disabled="Boolean(playgroundBusy)" @click="uninstallPlayground(pkg, false)">不留，直接卸</button>
                <span class="spacer"></span>
                <button class="btn small primary" type="button" :disabled="Boolean(playgroundBusy)" @click="uninstallPlayground(pkg, true)">留下勾选的，卸载</button>
              </div>
            </div>
          </div>
        </template>
        <details>
          <summary>按清单接一个玩法包</summary>
          <div class="set">
          <div class="inline"><input x-model="playgroundDraft.repo" type="url" placeholder="https://github.com/owner/name" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="仓库地址"></div>
          <div class="inline">
            <input x-model="playgroundDraft.commit" type="text" placeholder="锁定 commit，可不填" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="锁定 commit">
            <input x-model="playgroundDraft.key" type="password" placeholder="key，可不填" autocomplete="off" aria-label="key">
          </div>
          <div class="inline"><textarea x-model="playgroundDraft.manifest" rows="3" placeholder="或直接贴清单 JSON（贴了就以它为准）" aria-label="清单 JSON" style="width: 100%; font: inherit; resize: vertical"></textarea></div>
          <p class="hint">有的 MCP 服务带一份清单（仓库根目录的 aelios-playground.json）：写明用哪些工具，发生的事记在它自己那里，不进长期记忆。给了 commit 就锁它，不给就锁默认分支最新的。只读清单，不执行仓库里的代码。</p>
          <div class="inline"><span class="spacer"></span><button class="icon-btn sm primary" type="button" :disabled="Boolean(playgroundBusy) || (!playgroundDraft.repo.trim() && !playgroundDraft.manifest.trim())" @click="installPlayground()" :title="playgroundBusy === 'install' ? '装着…' : '装上'" :aria-label="playgroundBusy === 'install' ? '装着…' : '装上'" :aria-busy="String(playgroundBusy === 'install')"><i class="i i-plus" aria-hidden="true"></i></button></div>
          </div>
        </details>
        <p class="error" x-show="playgroundError" x-text="playgroundError"></p>
        <p class="status-line" x-show="playgroundResult" x-text="playgroundResult"></p>
      </div>
    </template>

    <!-- the playground: what is in it opens over the chat (views/playground.js) -->
    <template x-if="configSection === 'playground'">
      <div class="card section">
        <div class="inline"><span class="grow-label" x-text="works.length ? '里面有 ' + works.length + ' 个玩法' : '里面还空着'"></span><button class="btn small primary" type="button" @click="openPark()">打开游乐园</button></div>
      </div>
    </template>

    <!-- stickers -->
    <template x-if="configSection === 'stickers'">
      <div class="card section">
        <p class="hint">它偶尔发一张，一次最多一张，你难过或说正事时不发；它也会自己画。开着的包每轮都要带给模型，包越多越费。</p>
        <div class="choices" x-show="field('STICKERS')">
          <template x-for="choice in ['on', 'off']" :key="choice">
            <button class="choice" type="button" :class="inEffect(STICKER_META) === choice && 'on'" :disabled="Boolean(configBusy)" @click="pickChoice(STICKER_META, choice)" x-text="choice === 'on' ? '发表情包' : '不发也不画'"></button>
          </template>
        </div>
        <p class="status-line needs" x-show="stickers.left" x-text="'开着的包加起来太多了，后面 ' + stickers.left + ' 张没带给模型（每轮最多带约 6000 token、200 张）。把不常用的包关掉就好。'"></p>
        <template x-for="pack in stickers.packs" :key="pack.id">
          <div class="mini-row">
            <div class="top-line"><span class="t" x-text="pack.name"></span>
              <button class="choice small" type="button" :class="pack.enabled && 'on'" :disabled="Boolean(stickerBusy)" @click="togglePack(pack)" x-text="pack.enabled ? '开着' : '关着'"></button></div>
            <span class="hint" style="font-size: 12px" x-text="packText(pack)"></span>
            <p class="hint" x-show="pack.description || pack.license" x-text="[pack.description, pack.license].filter(Boolean).join(' ')"></p>
            <div class="inline">
              <a class="icon-btn sm" x-show="pack.homepage" :href="pack.homepage || '#'" target="_blank" rel="noopener noreferrer" title="出处" aria-label="出处"><i class="i i-open" aria-hidden="true"></i></a>
              <span class="spacer"></span>
              <button class="icon-btn sm" type="button" :disabled="Boolean(stickerBusy)" @click="removePack(pack)" title="删掉" aria-label="删掉"><i class="i i-trash" aria-hidden="true"></i></button>
            </div>
            <details @toggle="openPack = $event.target.open ? pack.id : (openPack === pack.id ? '' : openPack)">
              <summary x-text="'看看这 ' + pack.stickers.length + ' 张，改「什么时候用」'"></summary>
              <template x-if="openPack === pack.id">
                <div class="sticker-grid" style="margin-top: 8px">
                  <template x-for="sticker in pack.stickers" :key="sticker.key">
                    <div class="sticker-cell">
                      <div class="pic" x-data="{ bad: false }">
                        <template x-if="sticker.video"><video :src="stickerUrl(sticker.key)" autoplay loop muted playsinline x-show="!bad" @error="bad = true"></video></template>
                        <template x-if="!sticker.video"><img :src="stickerUrl(sticker.key)" alt="" loading="lazy" x-show="!bad" @error="bad = true"></template>
                        <span class="hint" style="font-size: 12px" x-show="bad" x-text="(sticker.emoji ? sticker.emoji + ' ' : '') + '图取不到'"></span>
                      </div>
                      <div class="handle"><span x-text="(sticker.emoji ? sticker.emoji + ' ' : '') + pack.id + '/' + sticker.name"></span>
                        <button type="button" aria-label="删掉这张" :disabled="Boolean(stickerBusy)" @click="removeSticker(pack, sticker)">×</button></div>
                      <input type="text" :value="sticker.when" placeholder="什么时候用" aria-label="什么时候用" @change="editSticker(sticker, $event.target.value)">
                    </div>
                  </template>
                </div>
              </template>
            </details>
          </div>
        </template>
        <div class="set">
          <div class="label"><span>导入一个包</span><button class="qmark" type="button" @click="toggleHelp('packs')" :aria-expanded="Boolean(helpOpen.packs)" aria-label="说明：怎么导入">?</button></div>
          <p class="help" x-show="helpOpen.packs">Telegram 的贴纸包：在聊天里点一下那张贴纸，弹出整包后点右上角「复制链接」，贴到下面。自己做的：把 GIF（PNG、WebP 也行）打成一个 zip，文件名就是什么时候用，比如「开心.gif」；要写细一点放一个 pack.json，格式见 README。同名的包再导一次会替换旧的。</p>
          <div class="inline">
            <input x-model="stickerLink" type="url" placeholder="t.me/addstickers/… 或 zip 的网址" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="贴纸包链接" @keydown.enter.prevent="importStickerLink()">
            <button class="icon-btn sm primary" type="button" :disabled="Boolean(stickerBusy) || !stickerLink.trim()" @click="importStickerLink()" :title="stickerBusy === 'link' ? '导入中…' : '导入'" :aria-label="stickerBusy === 'link' ? '导入中…' : '导入'" :aria-busy="String(stickerBusy === 'link')"><i class="i i-import" aria-hidden="true"></i></button>
          </div>
          <label class="btn small" style="align-self: flex-start; cursor: pointer; position: relative">
            <input class="sr" type="file" accept=".zip,application/zip" @change="importStickerFile($event)" :disabled="Boolean(stickerBusy)">
            <span x-text="stickerBusy === 'file' ? '导入中…' : '选一个 zip'"></span>
          </label>
          <p class="error" x-show="stickerError" x-text="stickerError"></p>
          <p class="hint" x-show="stickerSkipped.length" x-text="'没导进来的：' + stickerSkipped.join('；')"></p>
        </div>
      </div>
    </template>
  </section>
  `));
})();
