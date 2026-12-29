// Static application markup, mounted in place before the deferred Alpine script starts.
(function () {
  var marker = document.currentScript.previousElementSibling;
  var range = document.createRange();
  range.selectNode(marker);
  marker.replaceWith(range.createContextualFragment(String.raw`
  <!-- ===== sheets and menus ===== -->
  <div class="scrim" x-show="picker.open" x-transition.opacity @click.self="closePicker()" @keydown.escape.window="closePicker()">
    <section class="sheet" role="dialog" aria-label="模型" style="height: min(640px, calc(100dvh - 60px))">
      <span class="grab" aria-hidden="true"></span>
      <div class="sheet-head"><h2>模型</h2>
        <button class="icon-btn" type="button" @click="closePicker()" aria-label="关闭" title="关闭"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>
      <div class="search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg>
        <input x-model="picker.q" @input="picker.active = 0; picker.error = ''; searchMore()" @keydown.down.prevent="move(1)" @keydown.up.prevent="move(-1)" @keydown.enter.prevent="chooseActive()"
          type="search" enterkeyhint="go" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="搜索模型或输入 ID" aria-label="搜索模型">
      </div>
      <div class="models">
        <p class="hint" style="padding: 4px 12px" x-show="pickerNote()" x-text="pickerNote()"></p>
        <template x-for="group in pickerGroups()" :key="group.title">
          <div>
            <div class="group" x-text="group.title"></div>
            <template x-for="item in group.items" :key="group.title + item.id">
              <button class="option" type="button" :class="{ active: item.index === picker.active, dim: item.main === false, current: same(item.id, currentModel()) }" :disabled="Boolean(picker.busy)"
                @click="chooseModel(item.id)" @mouseenter="picker.active = item.index" :aria-pressed="String(same(item.id, currentModel()))"
                :title="item.main === false ? '不在此身份的主模型列表中，长期记忆不可用' : item.id">
                <span class="mark" x-text="markFor(item)"></span>
                <span class="body"><b x-text="item.custom ? '使用此 ID' : item.name"></b><span x-text="optionSub(item)"></span></span>
                <span class="pill warn" x-show="item.main === false">无记忆</span>
                <span class="state">
                  <span x-show="picker.busy === item.id">测试中…</span>
                  <svg x-show="picker.busy !== item.id && same(item.id, currentModel())" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>
                </span>
              </button>
            </template>
            <!-- what is set for the model in use, under it -->
            <template x-if="group.title === '当前使用' && plainFields(groupOf('model')).length"><div class="sets model-sets">${settingRows("plainFields(groupOf('model'))")}</div></template>
          </div>
        </template>
        <div class="group" x-show="picker.more.busy">正在搜索…</div>
        <p class="hint" style="padding: 4px 12px" x-show="picker.more.error" x-text="picker.more.error"></p>
        <div class="group" x-show="!pickerGroups().length && !picker.more.busy && !picker.more.error">未找到。可直接输入完整 ID，如 anthropic/claude-opus-5.5</div>
      </div>
      <div class="sheet-foot">
        <p class="error" x-show="picker.error" x-text="picker.error"></p>
        <span>切换前会先测试，最长等待 90 秒</span>
      </div>
    </section>
  </div>

  <div class="scrim" x-show="residents.add.open" x-transition.opacity @click.self="residents.add.open = false" @keydown.escape.window="residents.add.open = false">
    <section class="sheet" role="dialog" aria-label="新住户">
      <span class="grab" aria-hidden="true"></span>
      <div class="sheet-head"><h2>新住户</h2></div>
      <form class="sheet-body" @submit.prevent="addResident()">
        <div class="inline"><input x-model="residents.add.name" maxlength="20" placeholder="名称" aria-label="名称"></div>
        <div class="inline"><input x-model="residents.add.id" maxlength="24" placeholder="代号，如 mochi" aria-label="代号" autocapitalize="off" autocomplete="off" spellcheck="false"></div>
        <p class="hint">代号用于网址和 Aelios 身份，创建后不可修改</p>
        <p class="error" x-show="residents.add.error" x-text="residents.add.error"></p>
        <div class="inline"><span class="spacer"></span><button class="btn small" type="button" @click="residents.add.open = false">取消</button><button class="btn small primary" type="submit" :disabled="residents.add.busy">创建</button></div>
      </form>
    </section>
  </div>

  <div class="scrim" x-show="groupEdit" x-transition.opacity @click.self="groupEdit = null" @keydown.escape.window="groupEdit = null">
    <template x-if="groupEdit">
      <section class="sheet" role="dialog" :aria-label="groupEdit.id ? '群聊设置' : '新群聊'">
        <span class="grab" aria-hidden="true"></span>
        <div class="sheet-head"><h2 x-text="groupEdit.id ? '群聊设置' : '新群聊'"></h2></div>
        <form class="sheet-body" @submit.prevent="saveGroupEdit()">
          <div class="inline">
            <template x-if="groupEdit.id">
              <label class="avatar group-icon" title="更换图标" aria-label="更换图标">
                <template x-if="groupEdit.icon"><img :src="groupEdit.icon" alt=""></template>
                <template x-if="!groupEdit.icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 15.5V7a2.5 2.5 0 0 1 2.5-2.5h7A2.5 2.5 0 0 1 16 7v4.5a2.5 2.5 0 0 1-2.5 2.5H8z"/><path d="M19 9.5a2 2 0 0 1 1 1.7v8.3l-3-2.5h-5a2 2 0 0 1-1.7-1"/></svg></template>
                <input type="file" accept="image/*" @change="pickGroupIcon($event)" hidden>
              </label>
            </template>
            <input type="text" x-model="groupEdit.name" maxlength="30" placeholder="群名称，留空则使用成员名称" aria-label="群名称" style="flex: 1">
            <button class="icon-btn sm" type="button" x-show="groupEdit.icon" @click="removeGroupIcon()" title="移除图标" aria-label="移除图标"><i class="i i-x" aria-hidden="true"></i></button>
          </div>
          <p class="hint">成员</p>
          <template x-for="r in residents.list" :key="r.id">
            <label class="check"><input type="checkbox" x-model="groupEdit.on[r.id]"><span x-text="r.name"></span></label>
          </template>
          <div class="inline"><span class="grow-label">未 @ 时</span><select x-model="groupEdit.reply" aria-label="未 @ 时的回复方式"><option value="all">全部回复</option><option value="one">轮流回复</option><option value="none">不回复</option></select></div>
          <div class="inline"><span class="grow-label">发言顺序</span><select x-model="groupEdit.order" aria-label="发言顺序"><option value="list">按列表顺序</option><option value="random">随机</option></select></div>
          <div class="inline"><span class="grow-label">最多轮数</span><select x-model="groupEdit.rounds" aria-label="最多轮数"><option value="1">1 轮</option><option value="2">2 轮</option><option value="3">3 轮</option><option value="4">4 轮</option><option value="5">5 轮</option></select></div>
          <p class="hint">群聊内容会同步到成员各自的私聊和长期记忆</p>
          <p class="error" x-show="groupEdit.error" x-text="groupEdit.error"></p>
          <div class="inline">
            <button class="icon-btn sm danger" type="button" x-show="groupEdit.id" :disabled="groupEdit.busy" @click="removeGroup()" title="删除群聊" aria-label="删除群聊"><i class="i i-trash" aria-hidden="true"></i></button>
            <span class="spacer"></span>
            <button class="btn small" type="button" @click="groupEdit = null">取消</button>
            <button class="btn small primary" type="submit" :disabled="groupEdit.busy" x-text="groupEdit.id ? '保存' : '创建'"></button>
          </div>
        </form>
      </section>
    </template>
  </div>

  <div class="scrim" x-show="alarmEdit.open" x-transition.opacity @click.self="alarmEdit.open = false" @keydown.escape.window="alarmEdit.open = false">
    <section class="sheet" role="dialog" aria-label="修改闹钟时间">
      <span class="grab" aria-hidden="true"></span>
      <div class="sheet-head"><h2>修改时间</h2></div>
      <form class="sheet-body" @submit.prevent="saveAlarm()">
        <p class="hint" x-text="alarmEdit.note"></p>
        <div class="inline">
          <input type="date" x-show="alarmEdit.kind === 'date'" x-model="alarmEdit.date" aria-label="日期">
          <input type="time" x-model="alarmEdit.time" aria-label="时间">
        </div>
        <p class="hint" x-show="alarmEdit.kind === 'time'">重复闹钟，仅可修改时间</p>
        <p class="error" x-show="alarmEdit.error" x-text="alarmEdit.error"></p>
        <div class="inline"><span class="spacer"></span><button class="btn small" type="button" @click="alarmEdit.open = false">取消</button><button class="btn small primary" type="submit" :disabled="alarmEdit.busy">保存</button></div>
      </form>
    </section>
  </div>

  <div class="scrim" x-show="answer.open" x-transition.opacity @click.self="if (!answer.busy) answer.open = false">
    <section class="sheet" role="dialog" :aria-label="answer.title">
      <span class="grab" aria-hidden="true"></span>
      <div class="sheet-head"><h2 x-text="answer.title"></h2>
        <button class="icon-btn" type="button" x-show="!answer.busy" @click="answer.open = false" aria-label="关闭" title="关闭"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>
      <div class="sheet-body">
        <div class="typing" x-show="answer.busy" role="status" aria-label="正在整理"><span></span><span></span><span></span></div>
        <div class="answer" x-show="!answer.busy" x-text="answer.text"></div>
      </div>
    </section>
  </div>

  <div x-show="menu.open" style="position: fixed; inset: 0; z-index: 29"
    @pointerdown="menu.backdropPressed = true" @pointercancel="menu.backdropPressed = false"
    @click="dismissMenuFromBackdrop()" @contextmenu.prevent="dismissMenuFromBackdrop()" @keydown.escape.window="closeMenu()"></div>
  <div class="menu-pop" :class="menuTakesBack() && 'six'" role="menu" aria-label="消息操作" x-show="menu.open" :style="{ left: menu.x + 'px', top: menu.y + 'px' }">
    <button type="button" role="menuitem" class="hot" x-show="menu.role === 'assistant' && aelios" @click="pinFromMenu()">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z"/></svg><span x-text="pinned[menu.id] ? '已珍藏' : '存为珍藏'"></span></button>
    <button type="button" role="menuitem" @click="quoteFromMenu()">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>引用</button>
    <button type="button" role="menuitem" x-show="menu.text" @click="copyFromMenu()">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg>复制</button>
    <button type="button" role="menuitem" x-show="menu.role === 'assistant' && menu.text" @click="speak(menu.id)">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>朗读</button>
    <button type="button" role="menuitem" x-show="menuTakesBack() && answersHer(menuLine())" @click="takeBackFromMenu(true)">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v4.5h-4.5"/></svg>重新生成</button>
    <button type="button" role="menuitem" x-show="menuTakesBack()" @click="takeBackFromMenu(false)">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"/></svg>删除</button>
  </div>

  <div class="lightbox" x-show="lightbox" @click="closePicture()" @keydown.escape.window="closePicture()" role="dialog" aria-label="图片">
    <img :src="lightbox || ''" alt="">
    <p x-show="star.note" x-text="star.note"></p>
    <button class="icon-btn star" type="button" x-show="star.ready" @click.stop="toggleStar()" :disabled="star.busy" :aria-busy="String(star.busy)" :title="star.item ? '取消收藏' : '收藏'" :aria-label="star.item ? '取消收藏' : '收藏'"><svg viewBox="0 0 24 24" :fill="star.item ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg></button>
    <button class="icon-btn" type="button" aria-label="关闭" title="关闭"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg></button>
  </div>

  <div class="toast" x-show="toast" x-transition.opacity><span x-text="toast" role="status"></span><template x-if="toastAct"><button type="button" @click="toast = ''; toastAct.run()" x-text="toastAct.label"></button></template></div>
`));
})();
