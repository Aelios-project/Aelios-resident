// Static application markup, mounted in place before the deferred Alpine script starts.
(function () {
  var marker = document.currentScript.previousElementSibling;
  var range = document.createRange();
  range.selectNode(marker);
  marker.replaceWith(range.createContextualFragment(String.raw`
  <!-- ===== a group chat (group.js, src/group.ts) ===== -->
  <header class="top plain" x-show="authed && view === 'group'">
    <button class="icon-btn" type="button" @click="goBack()" aria-label="回到聊天" title="回到聊天"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></button>
    <div class="who"><span class="name" x-text="group.name || '群聊'"></span><span class="status" x-text="groupStatus()"></span></div>
    <button class="icon-btn" type="button" x-show="group.running || group.speaking" @click="stopGroup()" aria-label="让大家先停一下" title="停一下">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="2"/></svg>
    </button>
    <button class="icon-btn" type="button" @click="openGroupSettings()" aria-label="群聊设置" title="群聊设置">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>
    </button>
  </header>
  <main class="chat" x-show="authed && view === 'group'">
    <div class="stream" x-ref="groupStream">
      <div class="grow"></div>
      <button class="icon-btn sm" type="button" x-show="group.more" @click="loadGroup(true)" style="align-self: center" title="更早的" aria-label="更早的"><i class="i i-more-up" aria-hidden="true"></i></button>
      <div class="empty" x-show="group.loaded && !group.lines.length">说句话，大家按顺序回；@ 谁只叫谁。群里的话也会进各自的私聊。</div>
      <template x-for="line in group.lines" :key="line.seq">
        <div class="slot">
          <template x-if="line.kind === 'note'"><div class="divider" x-text="line.text"></div></template>
          <template x-if="line.kind === 'say' && !line.author">
            <div class="row me">
              <template x-if="groupPics(line).length">
                <div class="pics" :class="line.pictures === 1 && 'one'">
                  <template x-for="n in groupPics(line)" :key="n">
                    <button type="button" @click="lightbox = groupPicUrl(line, n)" aria-label="看大图" title="看大图">
                      <template x-if="groupPicUrl(line, n)"><img :src="groupPicUrl(line, n)" alt="你发的图"></template>
                      <template x-if="!groupPicUrl(line, n)"><span class="missing">图片</span></template>
                    </button>
                  </template>
                </div>
              </template>
              <template x-for="(s, i) in groupStickers(line)" :key="i">
                <div class="sticker">
                  <template x-if="s.video"><video :src="s.url" autoplay loop muted playsinline aria-label="表情包"></video></template>
                  <template x-if="!s.video"><img :src="s.url" alt="表情包" loading="lazy"></template>
                </div>
              </template>
              <template x-for="(b, i) in groupBubbles(line)" :key="i">
                <div class="bubble first last only"><span x-text="b.text"></span><span class="meta" x-text="fmt(line.at)"></span></div>
              </template>
            </div>
          </template>
          <template x-if="line.kind === 'say' && line.author">
            <div class="row ai group-line">
              <span class="who-g"><span class="avatar mini"><template x-if="groupMember(line.author).avatar"><img :src="groupMember(line.author).avatar" alt=""></template><template x-if="!groupMember(line.author).avatar"><span class="initial" x-text="initialOf(groupMember(line.author).name)"></span></template></span><span x-text="groupMember(line.author).name"></span></span>
              <template x-for="(b, i) in groupBubbles(line)" :key="i">
                <div class="bubble" :class="{ first: b.first }">
                  <div class="md" x-markdown="b.text"></div>
                  <template x-if="b.last"><span class="meta" x-text="fmt(line.at)"></span></template>
                </div>
              </template>
              <template x-for="(s, i) in groupStickers(line)" :key="i">
                <div class="sticker">
                  <template x-if="s.video"><video :src="s.url" autoplay loop muted playsinline aria-label="表情包"></video></template>
                  <template x-if="!s.video"><img :src="s.url" alt="表情包" loading="lazy"></template>
                </div>
              </template>
            </div>
          </template>
        </div>
      </template>
      <template x-if="group.speaking">
        <div class="row ai group-line"><span class="who-g" x-text="groupMember(group.speaking).name"></span><div class="bubble first typing" role="img" aria-label="正在想"><span></span><span></span><span></span></div></div>
      </template>
    </div>
  </main>
  <footer class="compose" x-show="authed && view === 'group'">
    <div class="group-call" aria-label="点头像叫它">
      <template x-for="m in groupMembers()" :key="m.id">
        <button type="button" class="avatar mini" @click="callInGroup(m.id)" :title="'@' + m.name" :aria-label="'@' + m.name">
          <template x-if="m.avatar"><img :src="m.avatar" alt=""></template>
          <template x-if="!m.avatar"><span class="initial" x-text="initialOf(m.name)"></span></template>
        </button>
      </template>
    </div>
    <template x-if="pics.length">
      <div class="thumbs">
        <template x-for="(p, i) in pics" :key="p.url">
          <div><img :src="p.url" alt=""><button type="button" @click="removePic(i)" aria-label="拿掉这张" title="拿掉这张"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>
        </template>
      </div>
    </template>
    <p class="error" x-show="group.error" x-text="group.error" style="margin: 6px 16px 0"></p>
    <form class="bar" @submit.prevent="sayInGroup()">
      <label class="round" title="发图" aria-label="发图">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="M20 16l-5-5-8.5 8.5"/></svg>
        <input type="file" accept="image/*" multiple @change="addPhotos($event)" hidden>
      </label>
      <div class="field">
        <textarea x-ref="groupInput" rows="1" x-model="group.draft" @input="saveTextDraft('group', '', group.id, $event.target.value)" @keydown="groupKeydown($event)" @focus="panel = ''" placeholder="跟大家说…" aria-label="群聊消息" maxlength="4000"></textarea>
        <button class="icon-btn" :class="panel && panelTab === 'stickers' && 'on'" type="button" @click="togglePanel('stickers')" :aria-expanded="Boolean(panel && panelTab === 'stickers')" aria-label="表情包" title="表情包">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5c1.8 2 5.2 2 7 0"/><path d="M9 9.5h.01M15 9.5h.01"/></svg>
        </button>
      </div>
      <button class="round go" type="submit" :disabled="!canSayInGroup()" aria-label="发送" title="发送">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="M5.5 11.5L12 5l6.5 6.5"/></svg>
      </button>
    </form>
    <template x-if="panel && panelTab === 'stickers'">
      <section class="panel" aria-label="表情包">
        <p class="hint" x-show="!stickerList.length">还没有开着的表情包：去 设置 → 表情包 导一个。</p>
        <div class="sticker-pick">
          <template x-for="s in stickerList" :key="s.key">
            <button type="button" @click="sayInGroup(s)" :aria-label="'发表情包 ' + (s.when || s.emoji)" :title="s.when || s.emoji">
              <template x-if="s.video"><video :src="stickerUrl(s.key)" autoplay loop muted playsinline></video></template>
              <template x-if="!s.video"><img :src="stickerUrl(s.key)" alt="" loading="lazy"></template>
            </button>
          </template>
        </div>
      </section>
    </template>
  </footer>
`));
})();
