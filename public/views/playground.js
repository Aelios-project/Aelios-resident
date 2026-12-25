// Static application markup, mounted in place before the deferred Alpine script starts.
(function () {
  var marker = document.currentScript.previousElementSibling;
  var range = document.createRange();
  range.selectNode(marker);
  marker.replaceWith(range.createContextualFragment(String.raw`
  <!-- ===== the playground (playground.js): the window a work runs in. Its frame is never moved in the document. ===== -->
  <template x-if="game">
    <section class="game" :class="{ side: gameSide, fill: (game.mode === 'mini' ? game.back : game.mode) === 'fill', away: !gameShown() }" :aria-label="game.name || '玩法'" :aria-hidden="String(!gameShown())" x-effect="view; railFolded; residents.list.length; gameShown(); $nextTick(() => { sizeGame(); pauseGame(); })">
      <div class="game-bar" x-effect="theme; themeGame()">
        <span class="game-icon" aria-hidden="true" x-text="workIcon(game)"></span>
        <span class="game-name" x-text="game.name || '打开中…'"></span>
        <span class="game-wait" x-show="game.thinking" role="status" x-text="identity.name + '在想…'"></span>
        <span class="spacer"></span>
        <button class="icon-btn sm game-talk" type="button" x-show="game.mode === 'fill'" @click="talkInGame()" :aria-expanded="String(game.chat)" :title="game.chat ? '收起聊天' : '和' + identity.name + '说话'" :aria-label="game.chat ? '收起聊天' : '和' + identity.name + '说话'"><i class="i i-chat" aria-hidden="true"></i><span class="badge-dot small" x-show="unseen && !game.chat" aria-hidden="true"></span></button>
        <button class="icon-btn sm" type="button" @click="gameMode('mini')" title="收起来" aria-label="收起来"><i class="i i-down" aria-hidden="true"></i></button>
        <button class="icon-btn sm" type="button" @click="gameMode(game.mode === 'fill' ? 'split' : 'fill')" :title="game.mode === 'fill' ? '和聊天并排' : '铺满'" :aria-label="game.mode === 'fill' ? '和聊天并排' : '铺满'"><i class="i" :class="game.mode === 'fill' ? 'i-halves' : 'i-full'" aria-hidden="true"></i></button>
        <button class="icon-btn sm" type="button" @click="game.menu = !game.menu" :aria-expanded="String(game.menu)" title="更多" aria-label="更多"><i class="i i-dots" aria-hidden="true"></i></button>
        <button class="icon-btn sm" type="button" @click="closeGame()" title="关掉" aria-label="关掉"><i class="i i-x" aria-hidden="true"></i></button>
      </div>
      <div class="game-stage">
        <div class="game-frame" x-ref="gameStage"></div>
        <p class="game-load" x-show="game.loading" role="status">打开中…</p>
        <div class="game-load" x-show="game.error"><p x-text="game.error"></p><button class="btn small" type="button" @click="runGame(game.id)">再试一次</button></div>
        <button class="game-say" type="button" x-show="game.say" x-transition.opacity @click="game.say = ''" title="收起">
          <span class="avatar mini"><template x-if="identity.avatar"><img :src="identity.avatar" alt=""></template><template x-if="!identity.avatar"><span class="initial" x-text="initialOf(identity.name)"></span></template></span>
          <span role="status" x-text="game.say"></span>
        </button>
        <div class="game-notes">
          <div class="game-note" x-show="game.ask === 'play'" role="alertdialog" aria-label="让它陪玩">
            <p><b x-text="'让' + identity.name + '一起玩？'"></b><span x-text="'轮到' + identity.name + '时会用它的模型想一步，算在你的用量里，一天最多 ' + plays.limit + ' 次。玩完它会在聊天里记一小段。'"></span></p>
            <label class="check" x-show="!game.hears && !game.hosts.length"><input type="checkbox" x-model="game.bring"><span x-text="'带着你们的聊天来。这个是别处拿来的，不勾就只带' + identity.name + '自己的人设'"></span></label>
            <div class="acts"><button class="btn small" type="button" @click="answerGame(false)">不用</button><button class="btn small primary" type="button" @click="answerGame(true)">一起玩</button></div>
          </div>
          <div class="game-note" x-show="game.ask === 'go on'" role="alertdialog" aria-label="还要继续吗">
            <p x-text="'它自己接着问了' + identity.name + '好几次，你没动过。还继续吗？'"></p>
            <div class="acts"><button class="btn small" type="button" @click="answerGame(false)">停下</button><button class="btn small primary" type="button" @click="answerGame(true)">继续</button></div>
          </div>
          <div class="game-note" x-show="game.moved" role="alertdialog" aria-label="别的设备上有新进度">
            <p>这一局在别的设备上有新的进度。</p>
            <div class="acts"><button class="btn small" type="button" @click="settleMoved(true)">用这边的</button><button class="btn small primary" type="button" @click="settleMoved(false)">接着那边的</button></div>
          </div>
          <div class="game-note" x-show="game.newer && !game.moved">
            <p x-text="'「' + game.name + '」有新的一版，存档会留着。'"></p>
            <div class="acts"><button class="btn small" type="button" @click="game.newer = false">等会儿</button><button class="btn small primary" type="button" @click="runGame(game.id)">换上</button></div>
          </div>
          <template x-for="host in game.blocked" :key="host">
            <div class="game-note">
              <p>它想用 <b x-text="host"></b> 上的东西，现在没有网络。放行后，它知道的都可能发到那里。</p>
              <div class="acts"><button class="btn small" type="button" @click="game.blocked = game.blocked.filter((one) => one !== host)">不用</button><button class="btn small" type="button" @click="letThrough(host, true)">放行</button></div>
            </div>
          </template>
          <div class="game-note" x-show="game.link">
            <p>它给了一个外面的链接：<b x-text="hostOf(game.link)"></b> <span x-text="game.link"></span></p>
            <div class="acts"><button class="btn small" type="button" @click="game.link = ''">不看</button><a class="btn small" :href="game.link || '#'" target="_blank" rel="noopener noreferrer" @click="game.link = ''">打开</a></div>
          </div>
          <div class="game-note" x-show="game.broke">
            <p><span x-text="'出错了：' + (game.broke ? game.broke.message : '')"></span></p>
            <div class="acts"><button class="btn small" type="button" @click="game.broke = null">不管它</button><button class="btn small primary" type="button" @click="fixGame()" x-text="'让' + identity.name + '修'"></button></div>
          </div>
        </div>
        <div class="game-menu" x-show="game.menu" role="menu" aria-label="这个玩法" @keydown.escape.window="game && (game.menu = false)">
          <div class="seg" role="group" aria-label="大小">
            <button type="button" :aria-pressed="String(game.zoom === 'auto')" @click="zoomGame('auto')">合适</button>
            <button type="button" :aria-pressed="String(game.zoom === 'whole')" @click="zoomGame('whole')">整页</button>
            <button type="button" :aria-pressed="String(game.zoom === 'plain')" @click="zoomGame('plain')">原样</button>
          </div>
          <button type="button" role="menuitem" @click="changeGame()" x-text="'让' + identity.name + '改一改'"></button>
          <button type="button" role="menuitemcheckbox" :aria-checked="String(game.tell)" @click="game.tell = !game.tell"><span x-text="'聊天里' + identity.name + '知道这一局'"></span><i class="i i-check" x-show="game.tell" aria-hidden="true"></i></button>
          <button type="button" role="menuitemcheckbox" :aria-checked="String(game.play === 'on')" @click="allowWork(game.id, { play: game.play !== 'on' })"><span x-text="identity.name + '陪玩（今天 ' + plays.used + ' / ' + plays.limit + '）'"></span><i class="i i-check" x-show="game.play === 'on'" aria-hidden="true"></i></button>
          <button type="button" role="menuitemcheckbox" x-show="!game.hosts.length" :aria-checked="String(game.hears)" @click="allowWork(game.id, { hears: !game.hears })"><span x-text="identity.name + '带着你们的聊天来玩'"></span><i class="i i-check" x-show="game.hears" aria-hidden="true"></i></button>
          <template x-for="host in game.hosts" :key="host"><button type="button" role="menuitem" @click="letThrough(host, false)" x-text="'不再放行 ' + host"></button></template>
          <button type="button" role="menuitem" @click="runGame(game.id)">重新打开</button>
          <button type="button" role="menuitem" @click="game.menu = false; openPark()">游乐园</button>
        </div>
      </div>
      <div class="game-line" role="separator" tabindex="0" :aria-orientation="gameSide ? 'vertical' : 'horizontal'" aria-label="拖动调整大小" @pointerdown.prevent="dragGame($event)" @keydown="nudgeGame($event)"></div>
    </section>
  </template>
  <button class="game-pill" type="button" x-show="game && !gameShown() && authed && view !== 'group'" x-transition.opacity @click="openGame(game.id)" :aria-label="'回到' + (game ? game.name : '')">
    <span aria-hidden="true" x-text="game ? workIcon(game) : ''"></span><span class="game-name" x-text="game ? (game.thinking ? identity.name + '在想…' : game.say || game.name) : ''"></span><i class="unread" x-show="game && game.news" role="img" aria-label="有动静"></i>
  </button>

  <!-- ===== the playground: what is in it ===== -->
  <div class="scrim" x-show="park.open" x-transition.opacity @click.self="park.open = false" @keydown.escape.window="park.open = false">
    <section class="sheet park" role="dialog" aria-label="游乐园">
      <span class="grab" aria-hidden="true"></span>
      <div class="sheet-head"><h2>游乐园</h2>
        <button class="icon-btn" type="button" @click="addToPark()" :aria-expanded="String(park.adding)" title="放一个进来" aria-label="放一个进来"><i class="i i-plus" aria-hidden="true"></i></button>
        <button class="icon-btn" type="button" @click="park.open = false" aria-label="关上" title="关上"><i class="i i-x" aria-hidden="true"></i></button></div>
      <div class="park-list">
        <p class="error" x-show="park.error" x-text="park.error"></p>
        <div class="park-new" x-show="park.adding && !park.same">
          <p><b>让外面的 AI 写</b>点右边复制提示词，贴给 ChatGPT、Claude 这些，它就知道怎么写。</p>
          <div class="park-take"><textarea rows="2" maxlength="1000" x-model="park.idea" aria-label="想玩什么" placeholder="想玩什么？空着也行，它会先问你"></textarea>
            <button class="icon-btn primary" type="button" :disabled="!park.guided" @click="copyPrompt()" title="复制提示词" aria-label="复制提示词"><i class="i i-copy" aria-hidden="true"></i></button></div>
          <template x-if="park.prompt"><div><p>这里不让直接复制，点一下会全选，自己复制走。</p><div class="park-take"><textarea rows="3" readonly aria-label="提示词" :value="park.prompt" @focus="$event.target.select()"></textarea></div></div></template>
          <p><b>写好了拿回来</b>它写的代码或整条回复，贴在下面就行；有文件就点右边选。</p>
          <div class="park-take"><textarea rows="2" aria-label="网页代码" placeholder="贴在这里" :disabled="Boolean(park.busy)" @input="pastePage($event)"></textarea>
            <label class="icon-btn" title="选 HTML 文件" aria-label="选 HTML 文件"><i class="i i-import" aria-hidden="true"></i><input type="file" accept=".html,.htm,text/html" @change="addPageFile($event)" hidden></label></div>
        </div>
        <template x-if="park.same">
          <div class="game-note"><p x-text="'已经有一个「' + park.same.name + '」了。换成新的一版，存档留着；还是另放一个？'"></p>
            <div class="acts"><button class="icon-btn sm" type="button" @click="park.same = null" title="算了" aria-label="算了"><i class="i i-x" aria-hidden="true"></i></button><button class="btn small" type="button" :disabled="Boolean(park.busy)" @click="keepSame(false)">另放一个</button><button class="btn small primary" type="button" :disabled="Boolean(park.busy)" @click="keepSame(true)">换成新版</button></div></div>
        </template>
        <div class="empty" x-show="worksLoaded && !works.length && !park.adding"><p x-text="'这里还空着。想玩什么就跟' + identity.name + '说，它会自己写一个放进来，陪你玩；也可以拿提示词去让外面的 AI 写，写好放进来。'"></p><div class="acts"><button class="btn small" type="button" @click="addToPark()">让外面的 AI 写</button><button class="btn small primary" type="button" @click="makeGame()" x-text="'让' + identity.name + '做一个'"></button></div></div>
        <template x-for="work in works" :key="work.id">
          <div class="park-item" :class="park.more === work.id && 'open'">
            <div class="park-row">
              <button class="park-open" type="button" @click="openGame(work.id)" :title="'打开' + work.name">
                <span class="game-icon" aria-hidden="true" x-text="workIcon(work)"></span>
                <span class="txt"><b x-text="work.name"></b><span x-text="workSub(work)"></span></span>
              </button>
              <button class="icon-btn sm" type="button" @click="moreOf(work)" :aria-expanded="String(park.more === work.id)" title="更多" aria-label="更多"><i class="i i-dots" aria-hidden="true"></i></button>
            </div>
            <template x-if="park.more === work.id">
              <div class="park-more">
                <div class="inline"><input type="text" :value="work.name" maxlength="40" aria-label="名字" @change="renameWork(work, $event.target.value)" @keydown.enter.prevent="$event.target.blur()">
                  <button class="icon-btn sm" type="button" @click="exportWork(work)" title="导出 HTML" aria-label="导出 HTML"><i class="i i-download" aria-hidden="true"></i></button>
                  <button class="icon-btn sm danger" type="button" @click="askRemove(work)" title="删掉" aria-label="删掉"><i class="i i-trash" aria-hidden="true"></i></button></div>
                <template x-if="park.notes">
                  <div class="game-note">
                    <p x-text="park.notes.length ? '删掉后页面、存档和版本都没了。这些事要留进长期记忆吗？' : '删掉后页面、存档和版本都没了，找不回来。'"></p>
                    <template x-for="note in park.notes.slice(0, 30)" :key="note.id"><label class="check"><input type="checkbox" x-model="park.keep[note.id]"><span x-text="note.content"></span></label></template>
                    <div class="acts"><button class="icon-btn sm" type="button" @click="park.notes = null" title="算了" aria-label="算了"><i class="i i-x" aria-hidden="true"></i></button><button class="icon-btn sm danger" type="button" :disabled="Boolean(park.busy)" @click="removeWork(work)" title="确定删掉" aria-label="确定删掉"><i class="i i-trash" aria-hidden="true"></i></button></div>
                  </div>
                </template>
                <template x-for="version in park.versions" :key="version.n">
                  <div class="version"><span class="when" x-text="'第 ' + version.n + ' 版 · ' + fmt(version.at)"></span><span class="text" x-text="version.note || (version.maker === 'resident' ? identity.name + '改的' : '你放的')"></span>
                    <button class="btn small text" type="button" x-show="version.n !== work.version" :disabled="Boolean(park.busy)" @click="backTo(work, version)">用这版</button><span class="hint" x-show="version.n === work.version">现在这版</span></div>
                </template>
              </div>
            </template>
          </div>
        </template>
      </div>
      <div class="sheet-foot" x-show="works.length"><button class="btn small text" type="button" @click="makeGame()" x-text="'让' + identity.name + '再做一个'"></button><span class="spacer"></span><span x-text="'一天里陪玩了 ' + plays.used + ' / ' + plays.limit + ' 次'"></span></div>
    </section>
  </div>
`));
})();
