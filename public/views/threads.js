// Static application markup, mounted in place before the deferred Alpine script starts.
(function () {
  var marker = document.currentScript.previousElementSibling;
  var range = document.createRange();
  range.selectNode(marker);
  marker.replaceWith(range.createContextualFragment(String.raw`
  <!-- ===== threads ===== -->
  <header class="top plain" x-show="authed && (view === 'threads' || view === 'thread')">
    <button class="icon-btn" type="button" x-show="backHere()" @click="goBack()" aria-label="返回" title="返回">${VIEW_ICONS.back}</button>
    <div class="who" x-show="view === 'thread'"><span class="name" x-text="thread.title || '线程'"></span><span class="hint" style="font-size: 12px" x-text="threadSub()"></span></div>
    <h1 class="title" x-show="view === 'threads'">线程</h1>
    <button class="icon-btn" type="button" x-show="view === 'threads'" @click="openSection('tasks')" title="线程设置" aria-label="线程设置"><i class="i i-tune" aria-hidden="true"></i></button>
  </header>
  <section class="page tpage" x-show="authed && view === 'threads'" x-effect="progressWatch(view)">
    <div class="empty" x-show="threads.loaded && !threads.on"><p>住户可以在后台查资料、写内容，完成后在聊天中回复</p><button class="btn small primary" type="button" @click="openSection('tasks')">启用线程</button></div>
    <template x-if="waitList.items.length">
      <div class="tgroup" aria-label="待处理">
        <p class="group-title">待处理 <span x-text="waitList.items.length || ''"></span></p>
        <template x-for="item in waitList.items" :key="item.id">
          <div class="trow" :class="{ ask: item.kind === 'ask' || item.kind === 'permission' }" x-data="{ more: false }">
            <span class="top-line"><span class="t" x-text="item.title"></span><span class="pill" :class="item.kind === 'stuck' ? 'bad' : 'hot'" x-text="waitingKind(item)"></span></span>
            <span class="sub"><span class="what" :class="{ more }" role="button" tabindex="0" :aria-expanded="more" title="展开全文" @click="more = !more" @keydown.enter.prevent="more = !more" @keydown.space.prevent="more = !more" x-text="item.line"></span><span x-text="fmt(item.at)"></span></span>
            <span class="sub" x-show="item.detail"><span class="what more" x-text="item.detail"></span></span>
            <span class="links">
              <template x-if="item.perm"><span class="links">
                <button class="btn small primary" type="button" :disabled="Boolean(choosing)" @click="waitingPermission(item, true)">允许</button>
                <button class="btn small" type="button" :disabled="Boolean(choosing)" @click="waitingPermission(item, false)">拒绝</button>
              </span></template>
              <template x-for="(option, i) in item.options" :key="option">
                <button class="btn small" :class="i === 0 && 'primary'" type="button" :disabled="Boolean(choosing)" @click="waitingAnswer(item, option)" x-text="option"></button>
              </template>
              <button class="btn small" type="button" x-show="item.kind === 'stuck' && !item.options.length" @click="waitingAct(item)" x-text="item.action === 'settings' ? '前往设置' : '查看线程'"></button>
              <button class="icon-btn sm" type="button" @click="openThread(item.thread)" title="查看线程" aria-label="查看线程"><i class="i i-open" aria-hidden="true"></i></button>
              <button class="icon-btn sm" type="button" x-show="item.kind === 'stuck'" @click="waitingDismiss(item)" title="忽略" aria-label="忽略"><i class="i i-x" aria-hidden="true"></i></button>
            </span>
          </div>
        </template>
      </div>
    </template>
    <template x-for="item in waitingThreads('open')" :key="item.id">
      <button class="trow" :class="{ working: item.status === 'sent' || item.status === 'working', ask: item.waiting }" type="button" @click="openThread(item.id)" title="查看线程">
        <span class="top-line"><span class="t"><span x-text="item.title"></span><i class="unread" x-show="unreadOf(item.id)" role="img" aria-label="有新动态" title="有新动态"></i></span><span class="pill" :class="taskPill(stateOf(item))" x-text="taskStatusText(stateOf(item), item.runs)"></span></span>
        <template x-if="item.status === 'sent' || item.status === 'working'"><span class="track" aria-hidden="true"><span></span></span></template>
        <span class="progress" x-show="progressLines(item).length" aria-label="进行中"><template x-for="(s, i) in progressLines(item)" :key="i"><span x-text="s.title"></span></template></span>
        <span class="sub"><span x-text="runsText(item.runs) + ' · ' + item.tasks + ' 次任务'"></span><span x-text="fmt(item.updatedAt)"></span></span>
      </button>
    </template>
    <p class="group-title" x-show="waitingThreads('done').length">已完成</p>
    <div class="list" x-show="waitingThreads('done').length">
      <template x-for="item in waitingThreads('done')" :key="item.id">
        <button class="li" type="button" @click="openThread(item.id)" title="查看线程">
          <span class="pill" :class="taskPill(stateOf(item))" style="height: 8px; width: 8px; padding: 0; background: currentColor" aria-hidden="true"></span>
          <span class="name"><span x-text="item.title"></span><i class="unread" x-show="unreadOf(item.id)" role="img" aria-label="有新动态" title="有新动态"></i></span>
          <span class="val" x-text="taskStatusText(stateOf(item), item.runs) + ' · ' + fmt(item.updatedAt)"></span>
        </button>
      </template>
    </div>
    <div class="empty" x-show="threads.loaded && threads.on && !threads.threads.length">暂无线程。在聊天中让住户查资料或写内容，任务会显示在这里。</div>
  </section>
  <section class="page" x-show="authed && view === 'thread'">
    <div class="progress card" x-show="progressLines(thread).length" aria-live="polite" aria-label="进行中">
      <template x-for="(s, i) in progressLines(thread)" :key="i"><span x-text="s.title"></span></template>
    </div>
    <template x-for="line in thread.lines" :key="line.id">
      <div class="tline" :class="'r-' + line.role">
        <div class="who-l">
          <span x-text="line.role === 'user' ? (line.direct ? '你' : '住户') : line.role === 'result' ? '结果' : '线程'"></span>
          <span class="pill" x-show="line.role === 'result'" :class="taskPill(lineState(line))" x-text="taskStatusText(lineState(line))"></span>
        </div>
        <template x-for="(step, i) in line.steps" :key="i"><div class="step-l" x-text="step"></div></template>
        <div class="text" x-show="line.text && line.direct" x-text="line.text"></div>
        <div class="text md" x-show="line.text && !line.direct" x-markdown="line.text"></div>
        <div class="note-l" x-show="line.note"><span class="who-l">备注</span><span x-text="line.note"></span></div>
        <div class="links" x-show="(line.files && line.files.length) || (line.links && line.links.length) || line.sessionUrl || waitingFor(line)">
          <template x-for="file in line.files || []" :key="file.path"><button class="btn small" type="button" @click="viewFile(file)" :title="file.path" x-text="file.path.split('/').pop()"></button></template>
          <a class="icon-btn sm" x-show="line.sessionUrl" :href="line.sessionUrl || '#'" target="_blank" rel="noopener noreferrer" title="查看会话" aria-label="查看会话"><i class="i i-open" aria-hidden="true"></i></a>
          <template x-for="link in line.links || []" :key="link"><a class="btn small" :href="link" target="_blank" rel="noopener noreferrer" x-text="linkText(link)"></a></template>
          <template x-if="waitingFor(line)">
            <span class="links-end">
              <template x-for="(choice, i) in waitingFor(line).choices || []" :key="i">
                <button class="btn small" :class="i === 0 && 'primary'" type="button" :disabled="Boolean(choosing)" @click="choose(waitingFor(line), choice)" x-text="choice"></button>
              </template>
              <button class="icon-btn sm end" type="button" :disabled="Boolean(choosing)" @click="settle(waitingFor(line))" title="忽略" aria-label="忽略"><i class="i i-x" aria-hidden="true"></i></button>
            </span>
          </template>
        </div>
      </div>
    </template>
    <div class="card" x-ref="fileView" x-show="fileView.path">
      <div class="inline" style="margin-bottom: 8px"><strong style="min-width: 0; font-size: 14px; overflow-wrap: anywhere" x-text="fileView.path"></strong><span class="spacer"></span>
        <button class="icon-btn sm" type="button" x-show="fileView.kind === 'html'" @click="keepFile(fileView)" title="添加到游乐园" aria-label="添加到游乐园"><i class="i i-plus" aria-hidden="true"></i></button>
        <button class="icon-btn sm" type="button" @click="saveFile(fileView)" title="下载" aria-label="下载"><i class="i i-download" aria-hidden="true"></i></button>
        <button class="icon-btn sm" type="button" @click="closeFile()" title="关闭" aria-label="关闭"><i class="i i-x" aria-hidden="true"></i></button>
      </div>
      <p class="hint" x-show="fileView.busy">正在加载…</p>
      <div x-show="fileView.kind === 'text' || fileView.kind === 'markdown'" class="reading-document" @selectionchange.document="trackReadingSelection($el, 'thread')">
        <template x-if="fileView.reading">
          <div class="reading-notes">
            <p class="hint" x-show="!fileView.reading.selection && !fileView.reading.notes.length">选中文字后，可由住户写批注</p>
            <template x-if="fileView.reading.selection">
              <div class="reading-selection">
                <blockquote x-text="fileView.reading.selection.quote"></blockquote>
                <button class="btn small" type="button" @click="saveReadingNote()" :disabled="fileView.reading.loading || fileView.reading.busy || !fileView.reading.revision || fileView.reading.selection.quote.length > 1200" x-text="fileView.reading.busy ? '正在生成…' : '生成批注'"></button>
              </div>
            </template>
            <p class="hint" x-show="fileView.reading.error" role="status" x-text="fileView.reading.error"></p>
            <details x-show="fileView.reading.notes.length" :open="fileView.reading.savedOpen" @toggle="if (fileView.reading) fileView.reading.savedOpen = $el.open">
              <summary x-text="'批注（' + fileView.reading.notes.length + '）'"></summary>
              <div class="reading-saved">
                <template x-for="note in fileView.reading.notes" :key="note.start + ':' + note.end">
                  <article class="reading-note">
                    <button class="reading-quote" type="button" title="定位原文" @click="showReadingPassage($el.closest('.reading-document'), note)" x-text="note.quote"></button>
                    <p x-text="note.note"></p>
                  </article>
                </template>
              </div>
            </details>
          </div>
        </template>
        <pre class="file-text" x-show="fileView.kind === 'text'" x-text="fileView.text"></pre>
        <div class="file-md md" x-show="fileView.kind === 'markdown'" x-markdown="fileView.text"></div>
      </div>
      <img class="file-image" x-show="fileView.kind === 'image'" :src="fileView.url || ''" alt="">
      <template x-if="fileView.kind === 'audio'"><audio class="file-media" controls :src="fileView.url"></audio></template>
      <template x-if="fileView.kind === 'video'"><video class="file-media" controls playsinline :src="fileView.url"></video></template>
      <template x-if="fileView.kind === 'html'">
        <iframe class="file-page" sandbox="allow-scripts" referrerpolicy="no-referrer" :srcdoc="fileView.text" title="页面预览"></iframe>
      </template>
      <template x-if="fileView.kind === 'pdf' && view === 'thread'">
        <div><iframe class="file-page" :src="fileView.url" referrerpolicy="no-referrer" title="PDF 预览"></iframe>
          <a class="btn small" :href="fileView.url" target="_blank" rel="noopener noreferrer">在新标签页中打开</a></div>
      </template>
      <p class="hint" x-show="fileView.kind === 'other'">不支持预览此文件，请下载后查看</p>
    </div>
    <div class="card" x-show="thread.files.length">
      <h2>文件</h2>
      <template x-for="file in thread.files" :key="file.path">
        <div class="file-row">
          <button class="file-name" type="button" @click="viewFile(file)" x-text="file.path"></button>
          <span class="file-size" x-text="sizeText(file.size)"></span>
          <button class="icon-btn sm" type="button" @click="saveFile(file)" title="下载" aria-label="下载"><i class="i i-download" aria-hidden="true"></i></button>
        </div>
      </template>
    </div>
    <div class="links" x-show="thread.runs === 'machine' && thread.status === 'working'">
      <button class="icon-btn sm" type="button" :disabled="threadBusy" @click="stopThread()" title="停止" aria-label="停止"><i class="i i-stop" aria-hidden="true"></i></button>
    </div>
    <div class="thumbs" x-show="thread.canSay && threadPics.length" style="margin: 0 0 8px">
      <template x-for="(p, i) in threadPics" :key="p.url"><div><img :src="p.url" alt=""><button type="button" @click="removeThreadPic(i)" aria-label="移除图片"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div></template>
    </div>
    <div class="docs" x-show="thread.canSay && threadDocs.length">
      <template x-for="(d, i) in threadDocs" :key="i"><span class="doc"><span x-text="d.name + ' · ' + fileSize(d.size)"></span><button type="button" @click="removeThreadDoc(i)" aria-label="移除文件">×</button></span></template>
    </div>
    <div class="thread-say" x-show="thread.canSay">
      <label class="round" x-show="thread.runs === 'machine'" title="发送图片或文件" aria-label="发送图片或文件">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12l-8.5 8.5a5 5 0 0 1-7-7L14 5a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7.5"/></svg>
        <input type="file" :accept="attachAccept" multiple @change="addThreadFiles($event)" hidden>
      </label>
      <textarea x-model="threadDraft" @input="saveTextDraft('thread', resident, thread.id, $event.target.value)" rows="2" placeholder="直接发送给线程" aria-label="发送给线程"></textarea>
      <button class="round go" type="button" :disabled="threadBusy || !threadCanSay()" @click="sayToThread()" aria-label="发送">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="M5.5 11.5L12 5l6.5 6.5"/></svg>
      </button>
    </div>
    <p class="hint" x-show="thread.loaded && !thread.canSay && thread.runs !== 'local'">请在「查看会话」中继续</p>
  </section>
`));
})();
