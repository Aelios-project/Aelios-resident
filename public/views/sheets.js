// Static application markup, mounted in place before the deferred Alpine script starts.
(function () {
  var marker = document.currentScript.previousElementSibling;
  var range = document.createRange();
  range.selectNode(marker);
  marker.replaceWith(range.createContextualFragment(String.raw`
  <!-- ===== sheets and menus ===== -->
  <div class="scrim" x-show="picker.open" x-transition.opacity @click.self="closePicker()" @keydown.escape.window="closePicker()">
    <section class="sheet" role="dialog" aria-label="换模型" style="height: min(640px, calc(100dvh - 60px))">
      <span class="grab" aria-hidden="true"></span>
      <div class="sheet-head"><h2>换模型</h2>
        <button class="icon-btn" type="button" @click="closePicker()" aria-label="关上" title="关上"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>
      <div class="search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg>
        <input x-model="picker.q" @input="picker.active = 0; picker.error = ''" @keydown.down.prevent="move(1)" @keydown.up.prevent="move(-1)" @keydown.enter.prevent="chooseActive()"
          type="search" enterkeyhint="go" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="搜模型，或直接填 id" aria-label="搜模型">
      </div>
      <div class="models" role="listbox" aria-label="模型">
        <p class="hint" style="padding: 4px 12px" x-show="pickerNote()" x-text="pickerNote()"></p>
        <template x-for="group in pickerGroups()" :key="group.title">
          <div>
            <div class="group" x-text="group.title"></div>
            <template x-for="item in group.items" :key="group.title + item.id">
              <button class="option" type="button" role="option" :class="{ active: item.index === picker.active, dim: item.main === false, current: same(item.id, currentModel()) }" :disabled="Boolean(picker.busy)"
                @click="chooseModel(item.id)" @mouseenter="picker.active = item.index" :aria-selected="same(item.id, currentModel())"
                :title="item.main === false ? '在 Aelios 里不是这个身份的主模型：从它过不会想起旧事，也不会记下来' : item.id">
                <span class="mark" x-text="markFor(item)"></span>
                <span class="body"><b x-text="item.custom ? '直接用这个 id' : item.name"></b><span x-text="optionSub(item)"></span></span>
                <span class="pill warn" x-show="item.main === false">记不住</span>
                <span class="state">
                  <span x-show="picker.busy === item.id">试一句…</span>
                  <svg x-show="picker.busy !== item.id && same(item.id, currentModel())" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>
                </span>
              </button>
            </template>
          </div>
        </template>
        <div class="group" x-show="!pickerGroups().length">没找到。完整的 id 可以直接填，比如 anthropic/claude-opus-5.5</div>
      </div>
      <div class="sheet-foot">
        <p class="error" x-show="picker.error" x-text="picker.error"></p>
        <span>换之前先让它说一句，不通就不换。慢的最多等 90 秒，可以先关掉。<span x-show="aelios">「记不住」的不在 Aelios 主模型里。</span></span>
      </div>
    </section>
  </div>

  <div class="scrim" x-show="residents.add.open" x-transition.opacity @click.self="residents.add.open = false" @keydown.escape.window="residents.add.open = false">
    <section class="sheet" role="dialog" aria-label="新住户">
      <span class="grab" aria-hidden="true"></span>
      <div class="sheet-head"><h2>新住户</h2></div>
      <form class="sheet-body" @submit.prevent="addResident()">
        <div class="inline"><input x-model="residents.add.name" maxlength="20" placeholder="名字" aria-label="名字"></div>
        <div class="inline"><input x-model="residents.add.id" maxlength="24" placeholder="代号，比如 mochi" aria-label="代号" autocapitalize="off" autocomplete="off" spellcheck="false"></div>
        <p class="hint">代号用在网址和 Aelios 身份上，小写英文字母开头。人设、模型、设置、聊天都是它自己的。</p>
        <p class="error" x-show="residents.add.error" x-text="residents.add.error"></p>
        <div class="inline"><span class="spacer"></span><button class="icon-btn sm" type="button" @click="residents.add.open = false" title="算了" aria-label="算了"><i class="i i-x" aria-hidden="true"></i></button><button class="icon-btn sm primary" type="submit" :disabled="residents.add.busy" title="建好" aria-label="建好"><i class="i i-check" aria-hidden="true"></i></button></div>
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
              <label class="avatar group-icon" title="换图标" aria-label="换图标">
                <template x-if="groupEdit.icon"><img :src="groupEdit.icon" alt=""></template>
                <template x-if="!groupEdit.icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 15.5V7a2.5 2.5 0 0 1 2.5-2.5h7A2.5 2.5 0 0 1 16 7v4.5a2.5 2.5 0 0 1-2.5 2.5H8z"/><path d="M19 9.5a2 2 0 0 1 1 1.7v8.3l-3-2.5h-5a2 2 0 0 1-1.7-1"/></svg></template>
                <input type="file" accept="image/*" @change="pickGroupIcon($event)" hidden>
              </label>
            </template>
            <input type="text" x-model="groupEdit.name" maxlength="30" placeholder="群名（不填就用大家的名字）" aria-label="群名" style="flex: 1">
            <button class="icon-btn sm" type="button" x-show="groupEdit.icon" @click="removeGroupIcon()" title="不用图标了" aria-label="不用图标了"><i class="i i-x" aria-hidden="true"></i></button>
          </div>
          <p class="hint">群里有谁</p>
          <template x-for="r in residents.list" :key="r.id">
            <label class="check"><input type="checkbox" x-model="groupEdit.on[r.id]"><span x-text="r.name"></span></label>
          </template>
          <div class="inline"><span class="grow-label">没 @ 人时</span><select x-model="groupEdit.reply" aria-label="没 @ 人时谁回"><option value="all">大家都回</option><option value="one">一个人回，轮着来</option><option value="none">都不回</option></select></div>
          <div class="inline"><span class="grow-label">谁先说</span><select x-model="groupEdit.order" aria-label="谁先说"><option value="list">按侧栏的顺序</option><option value="random">每次打乱</option></select></div>
          <div class="inline"><span class="grow-label">你说一句，最多聊几轮</span><select x-model="groupEdit.rounds" aria-label="最多聊几轮"><option value="1">1 轮</option><option value="2">2 轮</option><option value="3">3 轮</option><option value="4">4 轮</option><option value="5">5 轮</option></select></div>
          <p class="hint">@ 谁只叫谁。大家说完一轮还有话就接着下一轮，都不说了就停。轮到谁，群里它没听过的话就进它自己的私聊，在那里回，也记进 Aelios。</p>
          <p class="error" x-show="groupEdit.error" x-text="groupEdit.error"></p>
          <div class="inline">
            <button class="icon-btn sm danger" type="button" x-show="groupEdit.id" :disabled="groupEdit.busy" @click="removeGroup()" title="删掉这个群" aria-label="删掉这个群"><i class="i i-trash" aria-hidden="true"></i></button>
            <span class="spacer"></span>
            <button class="icon-btn sm" type="button" @click="groupEdit = null" title="算了" aria-label="算了"><i class="i i-x" aria-hidden="true"></i></button>
            <button class="icon-btn sm primary" type="submit" :disabled="groupEdit.busy" :title="groupEdit.id ? '好' : '建群'" :aria-label="groupEdit.id ? '好' : '建群'"><i class="i i-check" aria-hidden="true"></i></button>
          </div>
        </form>
      </section>
    </template>
  </div>

  <div class="scrim" x-show="alarmEdit.open" x-transition.opacity @click.self="alarmEdit.open = false" @keydown.escape.window="alarmEdit.open = false">
    <section class="sheet" role="dialog" aria-label="改闹钟时间">
      <span class="grab" aria-hidden="true"></span>
      <div class="sheet-head"><h2>改时间</h2></div>
      <form class="sheet-body" @submit.prevent="saveAlarm()">
        <p class="hint" x-text="alarmEdit.note"></p>
        <div class="inline">
          <input type="date" x-show="alarmEdit.kind === 'date'" x-model="alarmEdit.date" aria-label="哪天">
          <input type="time" x-model="alarmEdit.time" aria-label="几点">
        </div>
        <p class="hint" x-show="alarmEdit.kind === 'time'">每次都在这个钟点响。</p>
        <p class="error" x-show="alarmEdit.error" x-text="alarmEdit.error"></p>
        <div class="inline"><span class="spacer"></span><button class="icon-btn sm" type="button" @click="alarmEdit.open = false" title="算了" aria-label="算了"><i class="i i-x" aria-hidden="true"></i></button><button class="icon-btn sm primary" type="submit" :disabled="alarmEdit.busy" title="好" aria-label="好"><i class="i i-check" aria-hidden="true"></i></button></div>
      </form>
    </section>
  </div>

  <div class="scrim" x-show="answer.open" x-transition.opacity @click.self="if (!answer.busy) answer.open = false">
    <section class="sheet" role="dialog" :aria-label="answer.title">
      <span class="grab" aria-hidden="true"></span>
      <div class="sheet-head"><h2 x-text="answer.title"></h2>
        <button class="icon-btn" type="button" x-show="!answer.busy" @click="answer.open = false" aria-label="关上" title="关上"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>
      <div class="sheet-body">
        <div class="typing" x-show="answer.busy" role="status" aria-label="正在写"><span></span><span></span><span></span></div>
        <div class="answer" x-show="!answer.busy" x-text="answer.text"></div>
      </div>
    </section>
  </div>

  <div x-show="menu.open" style="position: fixed; inset: 0; z-index: 29"
    @pointerdown="menu.backdropPressed = true" @pointercancel="menu.backdropPressed = false"
    @click="dismissMenuFromBackdrop()" @contextmenu.prevent="dismissMenuFromBackdrop()" @keydown.escape.window="closeMenu()"></div>
  <div class="menu-pop" :class="menuTakesBack() && 'six'" role="menu" aria-label="这条消息" x-show="menu.open" :style="{ left: menu.x + 'px', top: menu.y + 'px' }">
    <button type="button" role="menuitem" class="hot" x-show="menu.role === 'assistant' && aelios" @click="pinFromMenu()">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z"/></svg><span x-text="pinned[menu.id] ? '已存' : '存进珍贵'"></span></button>
    <button type="button" role="menuitem" @click="quoteFromMenu()">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>引用</button>
    <button type="button" role="menuitem" x-show="menu.text" @click="copyFromMenu()">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg>复制</button>
    <button type="button" role="menuitem" x-show="menu.role === 'assistant' && menu.text" @click="speak(menu.id)">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>念给我听</button>
    <button type="button" role="menuitem" x-show="menuTakesBack() && answersHer(menuLine())" @click="takeBackFromMenu(true)">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v4.5h-4.5"/></svg>重新生成</button>
    <button type="button" role="menuitem" x-show="menuTakesBack()" @click="takeBackFromMenu(false)">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"/></svg>删掉</button>
  </div>

  <div class="lightbox" x-show="lightbox" @click="lightbox = ''" @keydown.escape.window="lightbox = ''" role="dialog" aria-label="大图">
    <img :src="lightbox || ''" alt="">
    <button class="icon-btn" type="button" aria-label="关上" title="关上"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg></button>
  </div>

  <div class="toast" x-show="toast" x-text="toast" x-transition.opacity role="status"></div>
`));
})();
