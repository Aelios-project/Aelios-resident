// Static application markup, mounted in place before the deferred Alpine script starts.
(function () {
  var marker = document.currentScript.previousElementSibling;
  var range = document.createRange();
  range.selectNode(marker);
  marker.replaceWith(range.createContextualFragment(String.raw`
  <!-- ===== a section of settings (app/settings-fields.js), opened from its row (HOME): what is there
       first, then what can be set ===== -->
  <header class="top plain" x-show="authed && view === 'config'">
    <button class="icon-btn" type="button" x-show="backHere()" @click="goBack()" aria-label="返回" title="返回">${VIEW_ICONS.back}</button>
    <h1 class="title" x-text="sectionTitle()"></h1>
    <button class="icon-btn" type="button" x-show="canAdd()" @click="addHere()" :aria-expanded="String(sectionAdd)" title="添加" aria-label="添加"><i class="i i-plus" aria-hidden="true"></i></button>
  </header>
  <section class="page" x-ref="config" x-show="authed && view === 'config'">

    <!-- what is in the way, said on top -->
    <p class="status-line needs" x-show="configSection === 'aelios' && aelios && model.memoryOff && !model.manage">当前模型不在此身份的主模型列表中，长期记忆不可用。</p>
    <button class="status-line needs" type="button" x-show="configSection === 'aelios' && aelios && model.memoryOff && model.manage" :disabled="enabling" @click="enableMemory()" x-text="memoryNudge()"></button>
    <p class="status-line needs" x-show="configSection === 'voice' && voiceStatus()" x-text="voiceStatus()"></p>

    <template x-if="configSection === 'letter'">
      <div class="card section" aria-live="polite">
        <p class="lead" x-text="letterLine()"></p>
        <p class="error" x-show="letter.write && letter.write.error" x-text="letter.write && letter.write.error"></p>
        <p class="error" x-show="letter.delivery.latest && letter.delivery.latest.lastError" x-text="letter.delivery.latest && letter.delivery.latest.lastError"></p>
        <p class="error" x-show="letterError" x-text="letterError"></p>
        <button class="btn small" type="button" x-show="letterCanRetry()" :disabled="Boolean(letterBusy) || Boolean(configBusy)" @click="retryLetter()" x-text="letterBusy === 'retry' ? '正在发送…' : '重新发送'"></button>
      </div>
    </template>

    <template x-if="configSection === 'push'">
      <div class="card sets">
        <div class="set"><div class="line"><span class="set-name"><span>在此设备上接收</span><small x-show="pushGap()" x-text="pushGap()"></small></span>
          <button class="icon-btn sm" type="button" x-show="push.on" @click="testPush()" title="发送测试通知" aria-label="发送测试通知"><i class="i i-send" aria-hidden="true"></i></button>
          <button class="switch" type="button" role="switch" x-show="!miniApp && push.supported" :aria-checked="String(push.on)" aria-label="在此设备上接收通知" :disabled="push.busy" @click="push.on ? disablePush() : enablePush()"></button></div>
          <p class="error" x-show="push.error" x-text="push.error"></p></div>
      </div>
    </template>

    <!-- the look: another AI writes it, and it is brought back here -->
    <template x-if="configSection === 'theme'">
      <div class="section">
        <p class="error" x-show="lookError" x-text="lookError"></p>
        <div class="card sets" x-show="look.css">
          <div class="set"><div class="line"><span class="set-name"><span x-text="look.name"></span><small class="needs" x-show="lookStopped">会遮挡页面，已停用</small></span>
            <button class="icon-btn sm" type="button" @click="exportLook()" title="导出 CSS" aria-label="导出 CSS"><i class="i i-download" aria-hidden="true"></i></button>
            <button class="btn small" type="button" :disabled="lookBusy" @click="resetLook()">恢复默认</button></div></div>
        </div>
        <div class="card park-new">
          <div class="line"><b>由 AI 设计</b><button class="btn small" type="button" :disabled="!lookGuided" @click="copyLookPrompt()"><i class="i i-copy" aria-hidden="true"></i>复制提示词</button></div>
          <textarea rows="2" maxlength="1000" x-model="lookIdea" aria-label="想要的样式" placeholder="想要的样式（可留空）"></textarea>
          <template x-if="lookPrompt"><textarea rows="3" readonly aria-label="提示词" :value="lookPrompt" @focus="$event.target.select()"></textarea></template>
          <div class="line"><b>导入主题</b><label class="btn small"><i class="i i-upload" aria-hidden="true"></i>上传<input class="sr" type="file" accept=".css,.txt,.md,text/css,text/plain" @change="pickLook($event)" aria-label="上传 CSS 文件"></label></div>
          <textarea rows="2" aria-label="主题代码" placeholder="或粘贴主题代码" @input="pasteLook($event)"></textarea>
        </div>
      </div>
    </template>

    <!-- the playground: what is in it, opened by a tap -->
    <template x-if="configSection === 'playground'">
      <div class="section park">
        <p class="error" x-show="park.error" x-text="park.error"></p>
        <div class="card park-new" x-show="sectionAdd">
          <div class="line"><b>由其他 AI 编写</b><button class="btn small" type="button" :disabled="!park.guided" @click="copyPrompt()"><i class="i i-copy" aria-hidden="true"></i>复制提示词</button></div>
          <textarea rows="2" maxlength="1000" x-model="park.idea" aria-label="想玩什么" placeholder="想玩什么（可留空）"></textarea>
          <template x-if="park.prompt"><textarea rows="3" readonly aria-label="提示词" :value="park.prompt" @focus="$event.target.select()"></textarea></template>
          <div class="line"><b>导入玩法</b><label class="btn small"><i class="i i-upload" aria-hidden="true"></i>上传<input class="sr" type="file" accept=".html,.htm,text/html" @change="addPageFile($event)" aria-label="上传 HTML 文件"></label></div>
          <textarea rows="2" aria-label="网页代码" placeholder="或粘贴网页代码" :disabled="Boolean(park.busy)" @input="pastePage($event)"></textarea>
        </div>
        <div class="empty" x-show="worksLoaded && !works.length && !sectionAdd"><p>暂无玩法</p></div>
        <template x-for="work in works" :key="work.id">
          <div class="park-item" :class="park.more === work.id && 'open'">
            <div class="park-row">
              <button class="park-open" type="button" @click="openGame(work.id)" :title="'打开' + work.name">
                <span class="game-icon" aria-hidden="true" x-text="workIcon(work)"></span>
                <span class="txt"><b x-text="work.name"></b><span x-text="work.about || (work.maker === 'resident' ? identity.name + '创建' : '你添加的')"></span></span>
              </button>
              <button class="icon-btn sm" type="button" @click="moreOf(work)" :aria-expanded="String(park.more === work.id)" title="更多" aria-label="更多"><i class="i i-dots" aria-hidden="true"></i></button>
            </div>
            <template x-if="park.more === work.id">
              <div class="park-more">
                <div class="inline"><input type="text" :value="work.name" maxlength="40" aria-label="名称" @change="renameWork(work, $event.target.value)" @keydown.enter.prevent="$event.target.blur()">
                  <button class="icon-btn sm" type="button" @click="exportWork(work)" title="导出 HTML" aria-label="导出 HTML"><i class="i i-download" aria-hidden="true"></i></button>
                  <button class="icon-btn sm danger" type="button" @click="askRemove(work)" title="删除" aria-label="删除"><i class="i i-trash" aria-hidden="true"></i></button></div>
                <template x-if="park.notes">
                  <div class="game-note">
                    <p x-text="park.notes.length ? '存档和历史版本将一并删除且无法恢复。勾选的记录会存入长期记忆。' : '存档和历史版本将一并删除且无法恢复。'"></p>
                    <template x-for="note in park.notes.slice(0, 30)" :key="note.id"><label class="check"><input type="checkbox" x-model="park.keep[note.id]"><span x-text="note.content"></span></label></template>
                    <div class="acts"><button class="btn small" type="button" @click="park.notes = null">取消</button><button class="btn small danger" type="button" :disabled="Boolean(park.busy)" @click="removeWork(work)">确认删除</button></div>
                  </div>
                </template>
                <template x-for="version in park.versions" :key="version.n">
                  <div class="version"><span class="when" x-text="'第 ' + version.n + ' 版 · ' + fmt(version.at)"></span><span class="text" x-text="version.note || (version.maker === 'resident' ? identity.name + '修改' : '你添加的')"></span>
                    <button class="btn small text" type="button" x-show="version.n !== work.version" :disabled="Boolean(park.busy)" @click="backTo(work, version)">恢复</button><span class="hint" x-show="version.n === work.version">当前版本</span></div>
                </template>
              </div>
            </template>
          </div>
        </template>
        <button class="btn" type="button" x-show="worksLoaded" @click="makeGame()" x-text="'让' + identity.name + '创建玩法'"></button>
      </div>
    </template>

    <template x-if="configSection === 'mcp'">
      <div class="section">
        <form class="card section" x-show="sectionAdd || !mcp.servers.length" @submit.prevent="addMcp()">
          <div class="inline"><input x-model="mcpDraft.url" type="url" placeholder="服务地址，https://…/mcp" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="MCP 地址"></div>
          <div class="inline" x-show="mcpDraft.url.trim()">
            <input x-model="mcpDraft.name" type="text" placeholder="名称（可选）" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="名称">
            <input x-model="mcpDraft.key" type="password" placeholder="Key（可选）" title="默认以 Bearer 发送，也可填写「x-api-key: Key」指定请求头" autocomplete="off" aria-label="key">
          </div>
          <div class="acts" x-show="mcpDraft.url.trim()"><button class="btn small primary" type="submit" :disabled="Boolean(mcpBusy)" x-text="mcpBusy === 'add' ? '正在连接…' : '连接'"></button></div>
          <p class="error" x-show="mcpError" x-text="mcpError"></p>
        </form>
        <div class="list" x-show="mcp.servers.length">
          <template x-for="server in mcp.servers" :key="server.id">
            <div>
              <div class="li"><span class="name" x-text="server.name" :title="server.url"></span><span class="val" :class="server.state !== 'ready' && 'needs'" x-text="mcpText(server)"></span>
                <button class="icon-btn sm" type="button" x-show="server.state !== 'ready'" :disabled="Boolean(mcpBusy)" @click="retryMcp(server)" title="重新连接" aria-label="重新连接" :aria-busy="String(mcpBusy === server.id)"><i class="i i-refresh" aria-hidden="true"></i></button>
                <button class="icon-btn sm" type="button" :disabled="Boolean(mcpBusy)" @click="removeMcp(server)" title="断开" aria-label="断开"><i class="i i-trash" aria-hidden="true"></i></button></div>
              <div class="li-more" x-show="server.authUrl || (server.error && server.state !== 'ready')">
                <p class="error" x-show="server.error && server.state !== 'ready'" x-text="server.error"></p>
                <a class="btn small primary" x-show="server.authUrl" :href="server.authUrl || '#'" target="_blank" rel="noopener noreferrer" @click="openAuth(server.authUrl, $event)">去授权</a>
              </div>
            </div>
          </template>
        </div>
        <!-- packages: MCP services with a manifest that says which tools it uses (src/resident/playground-service.ts) -->
        <template x-for="pkg in playground.packages" :key="pkg.id">
          <div class="card section">
            <div class="line"><span class="set-name"><span x-text="pkg.name" :title="pkg.source.repo + ' @ ' + pkg.source.commit.slice(0, 7)"></span><small x-text="playgroundText(pkg)"></small></span>
              <button class="icon-btn sm" type="button" :disabled="Boolean(playgroundBusy)" @click="openUninstall(pkg)" :aria-expanded="String(playgroundOpen === pkg.id)" title="卸载" aria-label="卸载"><i class="i i-trash" aria-hidden="true"></i></button>
              <button class="switch" type="button" role="switch" :aria-checked="String(Boolean(pkg.enabled))" :aria-label="pkg.name" :disabled="Boolean(playgroundBusy)" @click="togglePlayground(pkg)"></button></div>
            <p class="error" x-show="pkg.enabled && pkg.state !== 'ready'" x-text="'连接失败：' + pkg.state"></p>
            <div class="section" x-show="playgroundOpen === pkg.id">
              <p class="hint" x-text="playgroundMementos.notes.length ? '勾选的记录会存入长期记忆，其余将删除' : '暂无记录'"></p>
              <template x-for="note in playgroundMementos.notes" :key="note.id"><label class="check"><input type="checkbox" x-model="playgroundMementos.keep[note.id]"><span x-text="note.content"></span></label></template>
              <div class="acts">
                <button class="btn small" type="button" :disabled="Boolean(playgroundBusy)" @click="uninstallPlayground(pkg, false)">全部删除并卸载</button>
                <button class="btn small primary" type="button" x-show="playgroundMementos.notes.length" :disabled="Boolean(playgroundBusy)" @click="uninstallPlayground(pkg, true)">保留勾选项并卸载</button>
              </div>
            </div>
          </div>
        </template>
        <details class="card" x-show="sectionAdd">
          <summary>通过清单安装玩法包</summary>
          <div class="section">
            <p class="hint">适用于仓库中包含 aelios-playground.json 的 MCP 服务，仅读取清单，不运行仓库代码。</p>
            <div class="inline"><input x-model="playgroundDraft.repo" type="url" placeholder="https://github.com/owner/name" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="仓库地址"></div>
            <div class="inline">
              <input x-model="playgroundDraft.commit" type="text" placeholder="Commit（可选）" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="锁定 commit">
              <input x-model="playgroundDraft.key" type="password" placeholder="Key（可选）" autocomplete="off" aria-label="key">
            </div>
            <textarea x-model="playgroundDraft.manifest" rows="3" placeholder="或粘贴清单 JSON" aria-label="清单 JSON"></textarea>
            <div class="acts"><button class="btn small primary" type="button" :disabled="Boolean(playgroundBusy) || (!playgroundDraft.repo.trim() && !playgroundDraft.manifest.trim())" @click="installPlayground()" x-text="playgroundBusy === 'install' ? '正在安装…' : '安装'"></button></div>
          </div>
        </details>
        <p class="error" x-show="playgroundError" x-text="playgroundError"></p>
        <p class="status-line" x-show="playgroundResult" x-text="playgroundResult"></p>
      </div>
    </template>

    <template x-if="configSection === 'stickers'">
      <div class="section">
        <div class="card section" x-show="sectionAdd || !stickers.packs.length">
          <div class="line"><b>添加表情包</b><label class="btn small"><i class="i i-upload" aria-hidden="true"></i><span x-text="stickerBusy === 'file' ? '正在上传…' : '上传 ZIP'"></span><input class="sr" type="file" accept=".zip,application/zip" @change="importStickerFile($event)" :disabled="Boolean(stickerBusy)" aria-label="上传 ZIP"></label></div>
          <div class="inline">
            <input x-model="stickerLink" type="url" placeholder="或粘贴 Telegram 贴纸包链接" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="贴纸包链接" @keydown.enter.prevent="importStickerLink()">
            <button class="btn small primary" type="button" x-show="stickerLink.trim()" :disabled="Boolean(stickerBusy)" @click="importStickerLink()" x-text="stickerBusy === 'link' ? '正在添加…' : '添加'"></button>
          </div>
          <p class="hint">支持 GIF、PNG、WebP，以文件名标注使用场景，如「开心.gif」</p>
          <p class="error" x-show="stickerError" x-text="stickerError"></p>
          <p class="hint" x-show="stickerSkipped.length" x-text="'未添加：' + stickerSkipped.join('；')"></p>
        </div>
        <p class="status-line needs" x-show="stickers.left" x-text="'已超出上限，后 ' + stickers.left + ' 张不可用，请关闭部分表情包。'"></p>
        <template x-for="pack in stickers.packs" :key="pack.id">
          <div class="card section">
            <div class="line">
              <button class="set-name open-pack" type="button" @click="openPack = openPack === pack.id ? '' : pack.id" :aria-expanded="String(openPack === pack.id)"><span x-text="pack.name"></span><small x-text="packText(pack)"></small></button>
              <button class="switch" type="button" role="switch" :aria-checked="String(Boolean(pack.enabled))" :aria-label="pack.name" :disabled="Boolean(stickerBusy)" @click="togglePack(pack)"></button>
            </div>
            <template x-if="openPack === pack.id">
              <div class="section">
                <div class="sticker-grid">
                  <template x-for="sticker in pack.stickers" :key="sticker.key">
                    <div class="sticker-cell">
                      <div class="pic" x-data="{ bad: false }">
                        <template x-if="sticker.video"><video :src="stickerUrl(sticker.key)" autoplay loop muted playsinline x-show="!bad" @error="bad = true"></video></template>
                        <template x-if="!sticker.video"><img :src="stickerUrl(sticker.key)" alt="" loading="lazy" x-show="!bad" @error="bad = true"></template>
                        <span class="hint" x-show="bad" x-text="(sticker.emoji ? sticker.emoji + ' ' : '') + '加载失败'"></span>
                        <button type="button" aria-label="删除此表情" title="删除此表情" :disabled="Boolean(stickerBusy)" @click="removeSticker(pack, sticker)">×</button>
                      </div>
                      <input type="text" :value="sticker.when" placeholder="使用场景" aria-label="使用场景" @change="editSticker(sticker, $event.target.value)">
                    </div>
                  </template>
                </div>
                <p class="hint" x-show="pack.description || pack.license" x-text="[pack.description, pack.license].filter(Boolean).join(' ')"></p>
                <div class="acts">
                  <a class="btn small" x-show="pack.homepage" :href="pack.homepage || '#'" target="_blank" rel="noopener noreferrer">来源</a>
                  <button class="btn small danger" type="button" :disabled="Boolean(stickerBusy)" @click="removePack(pack)">删除表情包</button>
                </div>
              </div>
            </template>
          </div>
        </template>
      </div>
    </template>

    <!-- the boxes, and what each one's helpers have left -->
    <template x-if="configSection === 'boxes'">
      <div class="section">
        <div class="empty" x-show="boxes.loaded && !boxes.list.length && !boxes.code"><p>在自己的机器上安装盒子后，可使用 Claude、Kiro、agy、Codex 订阅对话</p>
          <a class="btn small" href="https://git.dan9.si/Aelios-project/Apt-127/src/branch/main/docs/claude-box.md" target="_blank" rel="noopener noreferrer">安装说明</a></div>
        <div class="card section" x-show="boxes.code"><p class="hint">在目标机器的 acp-box 目录中运行，10 分钟内有效</p><code class="copy" x-text="boxCommand()"></code></div>
        <div class="list" x-show="boxes.list.length">
          <template x-for="box in boxes.list" :key="box.id">
            <div class="li"><span class="set-name"><span x-text="box.name"></span><small x-text="boxSub(box)"></small></span><span class="spacer"></span><span class="pill" :class="box.online ? 'ok' : ''" x-text="boxState(box)"></span>
              <button class="icon-btn sm" type="button" :disabled="boxes.busy" @click="boxRevoke(box)" title="撤销配对" aria-label="撤销配对"><i class="i i-trash" aria-hidden="true"></i></button></div>
          </template>
          <template x-for="choice in boxChoices()" :key="choice.plug">
            <label class="li"><span class="name" x-text="plugTitle(choice.plug) + ' 使用的盒子'"></span><span class="spacer"></span>
              <span class="pick"><select :value="choice.serving" @change="boxServe(choice.plug, $event.target.value)">
                <option value="">最近连接的</option>
                <template x-for="box in choice.boxes" :key="box.id"><option :value="box.id" x-text="box.name"></option></template>
              </select></span></label>
          </template>
        </div>
        <p class="error" x-show="boxes.error" x-text="boxes.error"></p>
        ${QUOTA_CARDS}
      </div>
    </template>

    <!-- the chat doors, as steps -->
    <template x-if="configSection === 'im'">
      <div class="section">
        <template x-for="door in ['telegram', 'wecom']" :key="door">
          <section class="card door" :class="doorNeeds(door) && 'needs'">
            <div class="line"><span class="set-name"><span x-text="door === 'telegram' ? 'Telegram' : '企业微信'"></span><small x-show="doorHint(door)" x-text="doorHint(door)"></small></span>
              <button class="icon-btn sm" type="button" x-show="door === 'telegram' && config.telegram && config.telegram.from" :disabled="Boolean(configBusy)" @click="reconnectTelegram()" title="重新连接" aria-label="重新连接" :aria-busy="String(configBusy === 'telegram')"><i class="i i-refresh" aria-hidden="true"></i></button>
              <span class="pill" x-show="!doorIdle(door)" :class="doorPill(door).cls" x-text="doorPill(door).text"></span>
              <button class="btn small" type="button" x-show="doorIdle(door)" @click="toggleStep(door, 'start')">连接</button></div>
            <p class="status-line needs" x-show="doorNeeds(door)" x-text="door === 'telegram' ? telegramStatus() : wecomStatus()"></p>
            <ol class="steps" x-show="!doorIdle(door)">
              <template x-for="step in doorSteps(door)" :key="step.id">
                <li class="step" :class="step.state">
                  <button class="step-head" type="button" @click="toggleStep(door, step.id)" :disabled="step.state === 'now'" :aria-expanded="String(step.open)">
                    <span class="num"><svg x-show="step.state === 'done'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg><span x-show="step.state !== 'done'" x-text="step.state === 'extra' ? '+' : step.index + 1"></span></span>
                    <b x-text="step.title"></b><span class="val" x-show="step.state === 'done' && !step.open" x-text="stepSummary(step)"></span>
                  </button>
                  <template x-if="step.open">
                    <div class="sets">
                      <template x-if="step.url"><div class="copy-url"><span x-text="wecomUrl()"></span><button class="icon-btn sm" type="button" @click="copyText(wecomUrl())" title="复制回调地址，填写到企业微信「接收消息」的 URL" aria-label="复制回调地址"><i class="i i-copy" aria-hidden="true"></i></button></div></template>
                      ${settingRows('step.fields')}
                    </div>
                  </template>
                </li>
              </template>
            </ol>
          </section>
        </template>
      </div>
    </template>

    <!-- what can be set -->
    <div class="card sets" x-show="plainFields(groupOf(configSection)).length">
      ${settingRows('plainFields(groupOf(configSection))')}
      <button class="more" type="button" x-show="hasMore(groupOf(configSection))" @click="configMore = !configMore" :aria-expanded="String(configMore)"><span x-text="configMore ? '收起' : '更多'"></span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>
    </div>

    <template x-if="configSection === 'voice' && inEffect(metaOf('VOICE_PROVIDER')) === 'elevenlabs'">
      <div class="section">
        <button class="btn" type="button" :disabled="voiceDesignBusy || voiceDesignActive() || Boolean(configBusy)" @click="startVoiceDesign()" title="由住户编写描述，通过 ElevenLabs 生成，消耗 ElevenLabs 额度" x-text="voiceDesignActive() ? voiceDesignStatus() : '由住户设计音色'"></button>
        <p class="error" role="alert" x-show="voiceDesignError" x-text="voiceDesignError"></p>
      </div>
    </template>

    <template x-if="configSection === 'heartbeat' && alarms.alarms.length">
      <div class="section">
        <p class="group-title">闹钟</p>
        <div class="list">
          <template x-for="alarm in alarms.alarms" :key="alarm.id">
            <div class="li"><span class="set-name"><span x-text="alarm.note"></span><small x-text="alarm.when + ' · ' + (alarms.on ? '下次 ' + alarm.next : '已关闭')"></small></span><span class="spacer"></span>
              <button class="icon-btn sm" type="button" x-show="alarm.edit" @click="editAlarm(alarm)" title="修改时间" aria-label="修改时间"><i class="i i-clock" aria-hidden="true"></i></button>
              <button class="icon-btn sm" type="button" :disabled="Boolean(alarmBusy)" @click="removeAlarm(alarm)" title="删除" aria-label="删除"><i class="i i-trash" aria-hidden="true"></i></button></div>
          </template>
        </div>
        <p class="error" x-show="alarmError" x-text="alarmError"></p>
      </div>
    </template>

    <!-- keys that go to one site only -->
    <template x-if="configSection === 'web' && (inEffect(metaOf('WEB_FETCH')) !== 'off' || threadApis())">
      <div class="card sets">
        <div class="set"><div class="line"><span class="set-name"><button type="button" @click="toggleHelp('sites')" :aria-expanded="String(Boolean(helpOpen.sites))">网站密钥</button></span>
          <button class="icon-btn sm" type="button" @click="toggleSite()" :aria-expanded="String(sectionAdd)" title="添加网站" aria-label="添加网站"><i class="i i-plus" aria-hidden="true"></i></button></div>
          <p class="help" x-show="helpOpen.sites">用于需要登录的网站，或线程调用的 API。仅在访问该网站时使用，模型无法读取。
使用 Cloudflare Access 时，需在对应应用中添加 Service Auth 策略。访问 GitHub 私有仓库时，网站填写 raw.githubusercontent.com，Token 需有 Contents 只读权限。</p></div>
        <template x-for="site in sites" :key="site.host">
          <div class="set"><div class="line"><span class="set-name"><span x-text="site.host"></span><small x-text="site.names.join('、')"></small></span>
            <button class="btn small text" type="button" x-show="!miniApp && isXhsCookie(site) && residents.list.length > 1" :disabled="Boolean(siteBusy) || Boolean(applyAllBusy)" @click="applySiteToAll(site)">应用到其他住户</button>
            <button class="icon-btn sm" type="button" :disabled="Boolean(siteBusy)" @click="editSite(site); sectionAdd = true" title="更换密钥" aria-label="更换密钥"><i class="i i-pencil" aria-hidden="true"></i></button>
            <button class="icon-btn sm" type="button" :disabled="Boolean(siteBusy)" @click="removeSite(site)" title="删除" aria-label="删除"><i class="i i-trash" aria-hidden="true"></i></button></div></div>
        </template>
        <div class="set" x-show="sectionAdd">
          <div class="inline"><input x-model="siteDraft.site" type="text" placeholder="网站，如 example.com" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="网站"></div>
          <div class="seg" role="group" aria-label="密钥类型">
            <button type="button" :aria-pressed="String(siteKind() === 'token')" @click="sitePreset('token')">Token</button>
            <button type="button" :aria-pressed="String(siteKind() === 'cookie')" @click="sitePreset('cookie')">Cookie</button>
            <button type="button" :aria-pressed="String(siteKind() === 'access')" @click="sitePreset('access')">Cloudflare Access</button>
            <button type="button" :aria-pressed="String(siteKind() === 'other')" @click="sitePreset('other')">其他</button>
          </div>
          <template x-for="(line, index) in siteDraft.lines" :key="index">
            <div class="inline header-line">
              <input x-show="siteKind() !== 'token' && siteKind() !== 'cookie'" x-model="line.name" type="text" placeholder="名称" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="名称">
              <input class="secret" x-model="line.value" type="text" :placeholder="siteKind() === 'token' ? 'Token' : siteKind() === 'cookie' ? '完整的 Cookie' : '值'" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="值">
              <button class="line-btn" type="button" x-show="siteKind() === 'other' && siteDraft.lines.length > 1" @click="siteDraft.lines.splice(index, 1)" aria-label="删除此行">×</button>
            </div>
          </template>
          <div class="acts"><button class="btn small text" type="button" x-show="siteKind() === 'other' && siteDraft.lines.length < 6" @click="siteDraft.lines.push({ name: '', value: '' })">添加一行</button>
            <button class="btn small primary" type="button" :disabled="Boolean(siteBusy) || !siteDraft.site.trim() || !siteKeyText()" @click="addSite()" x-text="siteBusy === 'add' ? '正在保存…' : '保存'"></button></div>
          <p class="error" x-show="siteError" x-text="siteError"></p>
        </div>
      </div>
    </template>

    <!-- threads: where they run, and the roles they are given -->
    <template x-if="configSection === 'tasks' && cloud.on">
      <div class="section">
        <p class="group-title">运行环境</p>
        <div class="list">
          <div class="li"><span class="set-name"><span>GitHub Actions</span><small x-show="cloud.github.repo" x-text="cloud.github.repo"></small></span><span class="spacer"></span>
            <a class="btn small" x-show="!cloud.github.on" :href="cloud.github.tokenPage" target="_blank" rel="noopener noreferrer">生成 Token</a>
            <button class="btn small" type="button" x-show="cloud.github.on && !cloud.github.repo" :disabled="Boolean(cloudBusy)" @click="setUpGitHub()" x-text="cloudBusy === 'github' ? '正在连接…' : '连接'"></button>
            <button class="icon-btn sm" type="button" x-show="cloud.github.repo" :disabled="Boolean(cloudBusy)" @click="testTask('linux')" title="测试" aria-label="测试 GitHub Actions" :aria-busy="String(cloudBusy === 'linux')"><i class="i i-send" aria-hidden="true"></i></button></div>
          <div class="li"><span class="set-name"><span>自己的机器</span><small x-show="machine.machine" x-text="machineState()"></small></span><span class="spacer"></span>
            <button class="btn small" type="button" x-show="!machine.machine" :disabled="machine.busy" @click="machineCode()">配对</button>
            <button class="icon-btn sm" type="button" x-show="machine.machine" :disabled="machine.busy" @click="machineRevoke()" title="撤销配对" aria-label="撤销配对"><i class="i i-trash" aria-hidden="true"></i></button></div>
          <div class="li-more" x-show="machine.code && !machine.machine"><p class="hint">在目标机器上运行，10 分钟内有效</p><code class="copy" x-text="machineCommand()"></code></div>
        </div>
        <p class="error" x-show="cloud.github.problem" x-text="cloud.github.problem"></p>
        <p class="error" x-show="machine.error" x-text="machine.error"></p>
        <p class="error" x-show="cloudError" x-text="cloudError"></p>
        <template x-for="task in cloud.tasks.filter(function (one) { return one.test; }).slice(0, 1)" :key="task.id">
          <p class="status-line" x-text="'测试任务：' + taskStatusText(stateOf(task), task.runs) + (task.summary || task.progress ? ' · ' + (task.summary || task.progress) : '')"></p>
        </template>
        <div class="line"><p class="group-title">角色</p><span class="spacer"></span>
          <button class="icon-btn sm" type="button" x-show="!roleEdit && cloud.roles.length < 12" @click="editRole(null)" aria-label="添加角色" title="添加角色"><i class="i i-plus" aria-hidden="true"></i></button></div>
        <div class="empty" x-show="!roleRows().length">为不同类型的任务预设要求和模型</div>
        <div class="list roles" x-show="roleRows().length">
          <template x-for="row in roleRows()" :key="row.key">
            <div>
              <div class="li" x-show="!editingRole(row)"><span class="set-name"><span x-text="row.role.name"></span><small x-text="roleModelText(row.role)"></small></span><span class="spacer"></span>
                <button class="icon-btn sm" type="button" :disabled="roleBusy || Boolean(roleEdit)" @click="editRole(row.role)" aria-label="编辑" title="编辑"><i class="i i-pencil" aria-hidden="true"></i></button>
                <button class="icon-btn sm" type="button" :disabled="roleBusy || Boolean(roleEdit)" @click="removeRole(row.role)" aria-label="删除" title="删除"><i class="i i-trash" aria-hidden="true"></i></button></div>
              <template x-if="editingRole(row)">
                <div class="role-edit">
                  <input x-show="roleEdit.fresh" x-model="roleEdit.name" type="text" placeholder="名称，如 tester" maxlength="24" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="角色名称">
                  <b x-show="!roleEdit.fresh" x-text="roleEdit.name"></b>
                  <textarea x-model="roleEdit.template" rows="5" maxlength="1500" placeholder="工作要求和交付内容" aria-label="工作要求"></textarea>
                  <select x-model="roleEdit.pick" aria-label="模型">
                    <option value="">线程模型</option>
                    <template x-for="id in roleModels()" :key="id"><option :value="id" :selected="id === roleEdit.pick" x-text="id"></option></template>
                    <option value="…">自定义…</option>
                  </select>
                  <input x-show="roleEdit.pick === '…'" x-model="roleEdit.own" type="text" placeholder="模型 ID，如 anthropic/claude-haiku-5.5" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="模型 ID">
                  <input x-show="machine.machine || roleEdit.machineModel" x-model="roleEdit.machineModel" type="text" placeholder="机器上的模型（可选），如 claude-sonnet-4-6" maxlength="120" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="机器上的模型">
                  <input x-show="machine.machine || roleEdit.machineModel || roleEdit.family" x-model="roleEdit.family" type="text" placeholder="模型厂商，如 anthropic" maxlength="40" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="模型厂商">
                  <div class="acts">
                    <button class="btn small" type="button" @click="roleEdit = null">取消</button>
                    <button class="btn small primary" type="button" :disabled="roleBusy || !roleEdit.name.trim() || !roleEdit.template.trim()" @click="saveRole()">保存</button></div>
                </div>
              </template>
            </div>
          </template>
        </div>
        <details x-show="(cloud.recommendedRoles || []).length">
          <summary>推荐角色</summary>
          <div class="list">
            <template x-for="pack in (cloud.recommendedRoles || [])" :key="pack.name">
              <div>
                <div class="li"><button class="set-name open-pack" type="button" @click="toggleHelp('role-' + pack.name)" :aria-expanded="String(Boolean(helpOpen['role-' + pack.name]))"><span x-text="pack.name"></span></button><span class="spacer"></span>
                  <span class="val" x-show="recommendedRoleInstalled(pack)">已安装</span>
                  <button class="icon-btn sm" type="button" x-show="!recommendedRoleInstalled(pack)" :disabled="roleBusy || Boolean(roleEdit) || recommendedRoleFull()" @click="installRecommendedRole(pack)" :aria-label="'安装 ' + pack.name" :title="'安装 ' + pack.name"><i class="i i-plus" aria-hidden="true"></i></button></div>
                <p class="help" x-show="helpOpen['role-' + pack.name]" x-text="pack.template"></p>
              </div>
            </template>
          </div>
          <p class="hint" x-show="recommendedRoleFull()">角色数量已达上限</p>
        </details>
        <p class="error" x-show="roleError" x-text="roleError"></p>
      </div>
    </template>

    <button class="quiet" type="button" x-show="sharedHere().length" :disabled="Boolean(configBusy) || applyAllBusy" @click="applySection()">应用到其他住户</button>
  </section>
  `));
})();
