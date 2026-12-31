// Static application markup, mounted in place before the deferred Alpine script starts.
(function () {
  var marker = document.currentScript.previousElementSibling;
  var range = document.createRange();
  range.selectNode(marker);
  marker.replaceWith(range.createContextualFragment(String.raw`
  <!-- ===== the playground (playground.js): the window a work runs in. Its frame is never moved in the document. ===== -->
  <template x-if="game">
    <section class="game" :class="{ side: gameSide, fill: (game.mode === 'mini' ? game.back : game.mode) === 'fill', away: !gameShown() }" :aria-label="game.name || '玩法'" :aria-hidden="String(!gameShown())" x-effect="view; railFolded; residents.list.length; gameShown(); $nextTick(() => { sizeGame(); pauseGame(); })">
      <div class="game-bar" x-effect="theme; look.css; lookDraft; themeGame()">
        <span class="game-icon" aria-hidden="true" x-text="workIcon(game)"></span>
        <span class="game-name" x-text="game.name || '正在加载…'"></span>
        <span class="game-wait" x-show="game.thinking" role="status" x-text="(game.by || identity).name + '思考中…'"></span>
        <span class="spacer"></span>
        <button class="icon-btn sm game-talk" type="button" x-show="game.mode === 'fill'" @click="talkInGame()" :aria-expanded="String(game.chat)" :title="game.chat ? '收起聊天' : '聊天'" :aria-label="game.chat ? '收起聊天' : '聊天'"><i class="i i-chat" aria-hidden="true"></i><span class="badge-dot small" x-show="unseen && !game.chat" aria-hidden="true"></span></button>
        <button class="icon-btn sm" type="button" @click="gameMode('mini')" title="最小化" aria-label="最小化"><i class="i i-down" aria-hidden="true"></i></button>
        <button class="icon-btn sm" type="button" @click="gameMode(game.mode === 'fill' ? 'split' : 'fill')" :title="game.mode === 'fill' ? '分屏' : '全屏'" :aria-label="game.mode === 'fill' ? '分屏' : '全屏'"><i class="i" :class="game.mode === 'fill' ? 'i-halves' : 'i-full'" aria-hidden="true"></i></button>
        <button class="icon-btn sm" type="button" @click="game.menu = !game.menu" :aria-expanded="String(game.menu)" title="更多" aria-label="更多"><i class="i i-dots" aria-hidden="true"></i></button>
        <button class="icon-btn sm" type="button" @click="closeGame()" title="关闭" aria-label="关闭"><i class="i i-x" aria-hidden="true"></i></button>
      </div>
      <div class="game-stage">
        <div class="game-frame"></div>
        <p class="game-load" x-show="game.loading" role="status">正在加载…</p>
        <div class="game-load" x-show="game.error"><p x-text="game.error"></p><button class="btn small" type="button" @click="runGame(game.id)">重试</button></div>
        <button class="game-say" type="button" x-show="game.say" x-transition.opacity @click="game.say = ''" title="收起">
          <span class="avatar mini"><template x-if="(game.sayer || identity).avatar"><img :src="(game.sayer || identity).avatar" :alt="game.sayer ? game.sayer.name : ''"></template><template x-if="!(game.sayer || identity).avatar"><span class="initial" x-text="initialOf((game.sayer || identity).name)"></span></template></span>
          <span role="status" x-text="game.say"></span>
        </button>
        <div class="game-notes">
          <div class="game-note" x-show="game.ask" role="alertdialog" aria-label="是否继续">
            <p x-text="'此玩法在无操作时连续请求' + (game.by || identity).name + '行动，是否继续？'"></p>
            <div class="acts"><button class="btn small" type="button" @click="answerGame(false)">停止</button><button class="btn small primary" type="button" @click="answerGame(true)">继续</button></div>
          </div>
          <div class="game-note" x-show="game.moved" role="alertdialog" aria-label="其他设备上有更新的进度">
            <p>其他设备上有更新的进度</p>
            <div class="acts"><button class="btn small" type="button" @click="settleMoved(true)">使用本机进度</button><button class="btn small primary" type="button" @click="settleMoved(false)">使用最新进度</button></div>
          </div>
          <div class="game-note" x-show="game.newer && !game.moved">
            <p x-text="'「' + game.name + '」有新版本，存档会保留'"></p>
            <div class="acts"><button class="btn small" type="button" @click="game.newer = false">稍后</button><button class="btn small primary" type="button" @click="runGame(game.id)">更新</button></div>
          </div>
          <template x-for="host in game.blocked" :key="host">
            <div class="game-note">
              <p>此玩法请求访问 <b x-text="host"></b>。允许后，玩法中的数据可能会发送到该网站，陪玩时不再带上聊天内容。</p>
              <div class="acts"><button class="btn small" type="button" @click="game.blocked = game.blocked.filter((one) => one !== host)">拒绝</button><button class="btn small" type="button" @click="letThrough(host, true)">允许</button></div>
            </div>
          </template>
          <div class="game-note" x-show="game.link">
            <p>此玩法请求打开链接：<b x-text="hostOf(game.link)"></b> <span x-text="game.link"></span></p>
            <div class="acts"><button class="btn small" type="button" @click="game.link = ''">取消</button><a class="btn small" :href="game.link || '#'" target="_blank" rel="noopener noreferrer" @click="game.link = ''">打开</a></div>
          </div>
          <div class="game-note" x-show="game.broke">
            <p><span x-text="'运行出错：' + (game.broke ? game.broke.message : '')"></span></p>
            <div class="acts"><button class="btn small" type="button" @click="game.broke = null">忽略</button><button class="btn small primary" type="button" @click="fixGame()" x-text="'让' + identity.name + '修复'"></button></div>
          </div>
        </div>
        <div class="game-menu" x-show="game.menu" role="menu" aria-label="玩法选项" @keydown.escape.window="game && (game.menu = false)">
          <div class="seg" role="group" aria-label="大小">
            <button type="button" :aria-pressed="String(game.zoom === 'auto')" @click="zoomGame('auto')">自适应</button>
            <button type="button" :aria-pressed="String(game.zoom === 'whole')" @click="zoomGame('whole')">整页</button>
            <button type="button" :aria-pressed="String(game.zoom === 'plain')" @click="zoomGame('plain')">原始大小</button>
          </div>
          <button type="button" role="menuitem" @click="changeGame()" x-text="'让' + identity.name + '修改'"></button>
          <button type="button" role="menuitemcheckbox" :aria-checked="String(game.play === 'on')" @click="allowWork(game.id, { play: game.play !== 'on' })"><span x-text="'陪玩（今日 ' + plays.used + ' / ' + plays.limit + '）'"></span><i class="i i-check" x-show="game.play === 'on'" aria-hidden="true"></i></button>
          <template x-for="host in game.hosts" :key="host"><button type="button" role="menuitem" @click="letThrough(host, false)" x-text="'禁止访问 ' + host"></button></template>
          <button type="button" role="menuitem" @click="runGame(game.id)">重新加载</button>
        </div>
      </div>
      <div class="game-line" role="separator" tabindex="0" :aria-orientation="gameSide ? 'vertical' : 'horizontal'" aria-label="拖动调整大小" @pointerdown.prevent="dragGame($event)" @keydown="nudgeGame($event)"></div>
    </section>
  </template>
  <button class="game-pill" type="button" x-show="game && !gameShown() && authed && view !== 'group'" x-transition.opacity @click="openGame(game.id)" :aria-label="'返回' + (game ? game.name : '')">
    <span aria-hidden="true" x-text="game ? workIcon(game) : ''"></span><span class="game-name" x-text="game ? (game.thinking ? (game.by || identity).name + '思考中…' : game.say || game.name) : ''"></span><i class="unread" x-show="game && game.news" role="img" aria-label="有新消息"></i>
  </button>

  <!-- a page of the same name is there already: asked wherever it was added from -->
  <div class="scrim" x-show="park.same" x-transition.opacity @click.self="park.same = null" @keydown.escape.window="park.same = null">
    <template x-if="park.same">
      <section class="sheet" role="alertdialog" aria-label="玩法已存在" x-init="$nextTick(() => $el.querySelector('button').focus())">
        <div class="sheet-head"><h2 x-text="'「' + park.same.name + '」已存在'"></h2></div>
        <div class="sheet-body"><p class="hint">更新后存档会保留</p>
          <div class="acts"><button class="btn" type="button" @click="park.same = null">取消</button><button class="btn" type="button" :disabled="Boolean(park.busy)" @click="keepSame(false)">另存为新玩法</button><button class="btn primary" type="button" :disabled="Boolean(park.busy)" @click="keepSame(true)">更新</button></div></div>
      </section>
    </template>
  </div>
`));
})();
