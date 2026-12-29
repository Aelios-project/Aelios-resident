// Static application markup, mounted in place before the deferred Alpine script starts.
(function () {
  var marker = document.currentScript.previousElementSibling;
  // The rows of one of the two pages (HOME, app/settings-fields.js).
  var rows = function (home) { return `
    <template x-for="(rows, i) in HOME.${home}" :key="i">
      <nav class="list">
        <template x-for="row in rows" :key="row.id">
          <button class="li" type="button" :class="paned && rowOf() === row.id && 'on'" :aria-current="paned && rowOf() === row.id ? 'page' : null" @click="openRow(row.id)">
            <span class="name" x-text="row.title"></span><span class="val" :class="sectionNeeds(row.id) && 'needs'" x-text="rowText(row.id)"></span>${VIEW_ICONS.chev}
          </button>
        </template>
      </nav>
    </template>`; };
  var back = `<button class="icon-btn" type="button" @click="rowOf() ? showChat() : goBack()" aria-label="返回" title="返回">${VIEW_ICONS.back}</button>`;
  var range = document.createRange();
  range.selectNode(marker);
  marker.replaceWith(range.createContextualFragment(String.raw`
  <!-- ===== the resident's page: who it is ===== -->
  <header class="top plain hub" x-show="authed && onHome('profile')">${back}</header>
  <section class="page hub" x-show="authed && onHome('profile')">
    <div class="hero">
      <label class="avatar" :class="avatarBusy && 'busy-up'" title="换头像">
        <template x-if="identity.avatar"><img :src="identity.avatar" alt=""></template>
        <template x-if="!identity.avatar">${VIEW_ICONS.person}</template>
        <input class="sr" type="file" accept="image/*" @change="pickAvatar($event)" aria-label="换头像">
      </label>
      <template x-if="!nameEdit.open">
        <h1><button type="button" @click="startName()" x-text="identity.name" aria-label="修改名称"></button></h1>
      </template>
      <template x-if="nameEdit.open">
        <form class="name-edit" @submit.prevent="saveName()">
          <input x-model="nameEdit.text" maxlength="20" aria-label="名称">
          <button class="icon-btn sm primary" type="submit" :disabled="nameEdit.busy" title="保存" aria-label="保存"><i class="i i-check" aria-hidden="true"></i></button>
          <button class="icon-btn sm" type="button" @click="nameEdit.open = false" title="取消" aria-label="取消"><i class="i i-x" aria-hidden="true"></i></button>
        </form>
      </template>
      <button class="quiet" type="button" x-show="nameEdit.open && identity.avatar" @click="removeAvatar()">移除头像</button>
    </div>
${rows('profile')}
    <div class="quiet-row" x-show="residents.list.length > 1 && !miniApp">
      <button class="quiet" type="button" @click="removeResident()" :disabled="residents.busy" x-text="resident === 'default' ? '移除住户' : '删除住户'"></button>
    </div>
  </section>

  <!-- ===== settings: finding things, what it is connected to, how the page looks, this device ===== -->
  <header class="top plain hub" x-show="authed && onHome('settings')">${back}<h1 class="title">设置</h1></header>
  <section class="page hub" x-show="authed && onHome('settings')">${rows('settings')}
    <div class="list">
      <div class="li">
        <span class="name">外观</span><span class="spacer"></span>
        <div class="seg" role="group" aria-label="外观">
          <button type="button" :aria-pressed="themePref === 'dark'" @click="setTheme('dark')" title="深色" aria-label="深色"><i class="i i-moon" aria-hidden="true"></i></button>
          <button type="button" :aria-pressed="themePref === 'light'" @click="setTheme('light')" title="浅色" aria-label="浅色"><i class="i i-sun" aria-hidden="true"></i></button>
          <button type="button" :aria-pressed="themePref === 'auto'" @click="setTheme('auto')" title="跟随系统" aria-label="跟随系统"><i class="i i-auto" aria-hidden="true"></i></button>
        </div>
      </div>
      <button class="li" type="button" :class="paned && rowOf() === 'theme' && 'on'" :aria-current="paned && rowOf() === 'theme' ? 'page' : null" @click="openRow('theme')">
        <span class="name">主题</span><span class="val" x-text="look.name || '默认'"></span>${VIEW_ICONS.chev}
      </button>
      <div class="li">
        <label class="name wall-pick"><span>聊天壁纸</span><span class="val" x-text="wallpaperBusy ? '正在上传…' : wallpaper ? '更换' : '选择图片'"></span>
          <input class="sr" type="file" accept="image/*" @change="pickWallpaper($event)" :disabled="wallpaperBusy" aria-label="聊天壁纸"></label>
        <button class="icon-btn sm" type="button" x-show="wallpaper" :disabled="wallpaperBusy" @click="removeWallpaper()" title="移除壁纸" aria-label="移除壁纸"><i class="i i-x" aria-hidden="true"></i></button>
      </div>
    </div>
    <div class="list">
      <button class="li" type="button" x-show="home.can === 'prompt'" @click="addToHome()"><span class="name">添加到主屏幕</span></button>
      <div class="li" x-show="home.can === 'ios'"><span class="name">添加到主屏幕</span><span class="val">在 Safari 的分享菜单中添加</span></div>
      <button class="li" type="button" x-show="!miniApp" @click="toggleUpdate()" :aria-expanded="String(update.open)">
        <span class="name">更新</span><span class="val" :class="updateNeeds() && 'needs'" x-text="updateSummary()"></span>${VIEW_ICONS.chev}
      </button>
      <!-- one-click update from the signed releases (src/self-update.ts) -->
      <div class="li-more" x-show="!miniApp && update.open" aria-live="polite">
        <template x-for="row in updateRows()" :key="row.name">
          <div class="update-row"><span x-text="row.name"></span><span class="val" x-show="!row.link" x-text="row.text"></span><a class="val" x-show="row.link" :href="row.link || null" target="_blank" rel="noopener noreferrer">前往连接</a></div>
        </template>
        <p class="hint" x-show="updateTheirError() && !(updateAsks() && updateTokenHint() === updateTheirError())" x-text="updateTheirError()"></p>
        <p class="hint" x-show="updateLine()" x-text="updateLine()"></p>
        <template x-if="updateAsks()">
          <div class="section">
            <p class="hint" x-text="updateTokenHint()"></p>
            <div class="inline">
              <input x-model="update.token" type="password" placeholder="Cloudflare Token" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Cloudflare Token">
              <a class="btn small" x-show="!update.token.trim()" :href="update.info.tokenPage" target="_blank" rel="noopener noreferrer">获取</a>
              <button class="icon-btn sm primary" type="button" x-show="update.token.trim()" :disabled="Boolean(update.busy)" @click="connectUpdate()" title="保存" aria-label="保存"><i class="i i-check" aria-hidden="true"></i></button>
            </div>
          </div>
        </template>
        <button class="btn" type="button" x-show="updateCan()" :disabled="Boolean(update.busy)" @click="startUpdate()" x-text="update.info && update.info.aelios ? '更新' : '更新到 ' + (update.info && update.info.latest)"></button>
        <button class="btn small" type="button" x-show="updateReload()" @click="location.reload()">刷新页面</button>
        <p class="error" role="alert" x-show="update.error" x-text="update.error"></p>
        <button class="quiet update-token" type="button" x-show="update.info && update.info.connected && update.info.state !== 'running' && !updateAsks()" :disabled="Boolean(update.busy)" @click="forgetUpdate()">更换 Token</button>
      </div>
    </div>
    <div class="quiet-row">
      <button class="quiet" type="button" @click="logout()">退出登录</button>
    </div>
  </section>

  <!-- ===== the persona ===== -->
  <header class="top plain" x-show="authed && view === 'persona'">
    <button class="icon-btn" type="button" x-show="backHere()" @click="goBack()" aria-label="返回" title="返回">${VIEW_ICONS.back}</button>
    <h1 class="title">人设</h1>
    <button class="icon-btn sm primary" type="button" x-show="personaDirty" @click="savePersona()" :disabled="savingPersona" title="保存" aria-label="保存"><i class="i i-check" aria-hidden="true"></i></button>
  </header>
  <section class="page" x-show="authed && view === 'persona'">
    <textarea class="persona-edit" x-model="personaDraft" :maxlength="PERSONA_MAX" placeholder="住户的身份、性格、说话方式，以及对你的称呼" aria-label="人设"></textarea>
    <p class="error" x-show="/claude\s*code/i.test(personaDraft)">使用 Max 附带的 API Key 时，人设中包含「Claude Code」会导致请求失败，请修改。</p>
    <span class="hint end" x-text="personaDraft.trim().length + ' / ' + PERSONA_MAX"></span>
    <div class="card sets">${settingRows("plainFields(groupOf('persona'))")}</div>
    <details x-show="persona.versions.length">
      <summary x-text="'历史版本（' + persona.versions.length + '）'"></summary>
      <template x-for="version in persona.versions" :key="version.at">
        <div class="version">
          <span class="when" x-text="fmt(version.at)"></span>
          <span class="text" x-text="version.text"></span>
          <button class="icon-btn sm" type="button" @click="personaDraft = version.text" title="恢复" aria-label="恢复"><i class="i i-undo" aria-hidden="true"></i></button>
        </div>
      </template>
    </details>
  </section>
`));
})();
