// Static application markup, mounted in place before the deferred Alpine script starts.
(function () {
  var marker = document.currentScript.previousElementSibling;
  var range = document.createRange();
  range.selectNode(marker);
  marker.replaceWith(range.createContextualFragment(String.raw`
  <!-- ===== 长期记忆 (app/memory.js): what Aelios remembers, and at the end the connection to it ===== -->
  <header class="top plain" x-show="authed && view === 'memory' && !memory.entry">
    <button class="icon-btn" type="button" x-show="backHere()" @click="goBack()" aria-label="返回" title="返回">${VIEW_ICONS.back}</button>
    <h1 class="title">长期记忆</h1>
  </header>
  <section class="page" x-ref="memory" x-show="authed && view === 'memory' && !memory.entry">
    <p class="status-line needs" x-show="aelios && memory.link !== 'choose' && model.memoryOff && !model.manage">当前模型不在此身份的主模型列表中，长期记忆不可用。</p>
    <button class="status-line needs" type="button" x-show="aelios && memory.link !== 'choose' && model.memoryOff && model.manage" :disabled="enabling" @click="enableMemory()" x-text="memoryNudge()"></button>
    <p class="status-line needs" x-show="memoryShown() && memory.ready === false">当前 API Key 无法使用此记忆空间</p>
    <div class="seg wide" role="group" aria-label="长期记忆" x-show="memoryShown() && memory.ready">
      <template x-for="tab in MEMORY_TABS" :key="tab.id">
        <button type="button" :aria-pressed="String(memory.tab === tab.id)" @click="showMemoryTab(tab.id)" x-text="tab.label"></button>
      </template>
    </div>
    <form class="search-bar memory-search" action="/" x-show="memoryShown() && memory.ready && memory.tab === 'memory'" @submit.prevent="searchMemory(memory.q); $refs.memoryQuery.blur()">
      <input type="search" x-ref="memoryQuery" x-model="memory.q" @input="$event.target.value || searchMemory('')" maxlength="200" placeholder="搜索记忆" aria-label="搜索记忆" enterkeyhint="search" autocomplete="off">
    </form>
    <div class="inline" x-show="memoryShown() && memoryList().error">
      <p class="error" role="alert" x-text="memoryList().error"></p>
      <button class="icon-btn sm" type="button" @click="loadMemory(memory.tab)" title="重试" aria-label="重试"><i class="i i-refresh" aria-hidden="true"></i></button>
    </div>
    <div class="list" x-show="memoryShown() && memoryList().items.length">
      <template x-for="item in memoryList().items" :key="item.id">
        <button class="remembered" type="button" @click="openEntry(memory.tab, item)"><span x-text="item.name || item.text"></span><small x-text="memoryDay(item.date)"></small></button>
      </template>
    </div>
    <p class="hint memory-hint" x-show="aelios && memory.link !== 'choose' && memoryList().busy && !memoryList().items.length">正在加载…</p>
    <p class="hint memory-hint" x-show="memoryShown() && memory.ready && memoryList().loaded && !memoryList().items.length && !memoryList().next" x-text="memoryEmpty()"></p>
    <button class="btn small memory-more" type="button" x-show="memoryShown() && memoryList().next" :disabled="memoryList().busy" @click="loadMemory(memory.tab, true)" x-text="memoryList().busy ? '正在加载…' : '加载更多'"></button>
    <h2 class="group-title" x-show="aelios && memory.link === 'choose'">选择助手</h2>
    <div class="list" x-show="aelios && memory.link === 'choose'">
      <template x-for="one in memory.choices" :key="one.slug">
        <button class="li" type="button" :disabled="memory.linking" @click="linkMemory(one.slug)"><span class="name" x-text="one.name"></span><span class="val" x-text="one.name === one.slug ? '' : one.slug"></span></button>
      </template>
      <button class="li" type="button" :disabled="memory.linking" @click="linkMemory('')"><span class="name">新建</span><i class="i i-plus" aria-hidden="true"></i></button>
    </div>
    <p class="error" role="alert" x-show="!aelios && memory.link === 'pending' && memory.why" x-text="memory.why"></p>
    <div class="list" x-show="aelios || memory.link === 'pending'">
      <button class="li" type="button" @click="memory.linkOpen = !memory.linkOpen" :aria-expanded="String(memory.linkOpen)"><span class="name">连接</span><span class="val" x-text="linkSaid()"></span>${VIEW_ICONS.chev}</button>
    </div>
    <div class="card sets" x-show="(memory.linkOpen || !aelios && memory.link !== 'pending') && plainFields(groupOf('aelios')).length">
      ${settingRows("plainFields(groupOf('aelios'))")}
      <button class="more" type="button" @click="configMore = !configMore" :aria-expanded="String(configMore)"><span x-text="configMore ? '收起' : '更多'"></span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>
    </div>
  </section>

  <!-- one of them, on a page of its own: the keyboard takes half of the screen -->
  <header class="top plain" x-show="authed && view === 'memory' && memory.entry">
    <button class="icon-btn" type="button" @click="goBack()" aria-label="返回" title="返回">${VIEW_ICONS.back}</button>
    <h1 class="title" x-text="entryTitle()"></h1>
    <button class="icon-btn sm primary" type="button" x-show="entryDirty() && memory.entry.draft.trim()" :disabled="Boolean(memory.entry && memory.entry.busy)" @click="saveEntry()" title="保存" aria-label="保存"><i class="i i-check" aria-hidden="true"></i></button>
    <button class="icon-btn" type="button" :disabled="!entryRead() || memory.entry.busy" @click="deleteEntry()" title="删除" aria-label="删除"><i class="i i-trash" aria-hidden="true"></i></button>
  </header>
  <template x-if="authed && view === 'memory' && memory.entry">
    <section class="page">
      <p class="error" role="alert" x-show="memory.entry && memory.entry.error" x-text="memory.entry && memory.entry.error"></p>
      <p class="hint" x-show="memory.entry && memory.entry.loading">正在加载…</p>
      <template x-if="memory.entry && memory.entry.edit">
        <textarea class="persona-edit memory-edit" x-init="keepCaret($el)" x-model="memory.entry.draft" :maxlength="memory.entry.kind === 'notebook' ? 20000 : null" :aria-label="entryTitle()"></textarea>
      </template>
      <template x-if="memory.entry && !memory.entry.edit && memory.entry.text">
        <p class="card memory-text" x-text="memory.entry.text"></p>
      </template>
      <div class="memory-foot">
        <template x-if="memory.entry && memory.entry.sourced">
          <label class="check"><input type="checkbox" x-model="memory.entry.proofread"><span>仅校对，保留来源</span></label>
        </template>
        <span class="hint memory-day" x-text="memory.entry && memoryDay(memory.entry.date)"></span>
      </div>
    </section>
  </template>
`));
})();
