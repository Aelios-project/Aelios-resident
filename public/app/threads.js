function emptyThread() {
  return { loaded: false, id: '', title: '', runs: 'local', status: 'done', tasks: [], lines: [], files: [], canSay: false };
}
function emptyFileView() {
  return { path: '', key: '', item: '', size: 0, busy: false, kind: '', text: '', url: '' };
}

function residentThreadsPage(FAVORITES, pollMs) {
  // How a cloud task stands, in words (cloud-tasks.ts TaskStatus).
  // chosen and settled: a task that waited for her and no longer does (stateOf).
  var TASK_STATUS = { sent: '已提交', working: '进行中', queued: '排队中', done: '已完成', failed: '失败', needs_you: '等待确认', quiet: '无响应', stopped: '已停止', chosen: '已确认', settled: '已处理' };
  var threadTimer = 0;
  // A thread's files the page shows as pictures, sounds and videos; anything else that reads as text shows as text.
  var IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
  var AUDIO_TYPES = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac' };
  var VIDEO_TYPES = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };
  // A kept file larger than this is not read into the page to be shown; it can be downloaded.
  var PREVIEW_MAX = 20 * 1024 * 1024;
  var extOf = function (path) { var m = String(path).match(/\.([A-Za-z0-9]+)$/); return m ? m[1].toLowerCase() : ''; };

  return {
    TASK_STATUS: TASK_STATUS,
    cloud: { on: false, configured: false, mode: 'off', origin: '', github: { on: false, repo: '', url: '', problem: '', tokenPage: '' }, today: 0, limit: 10, tasks: [], roles: [] },
    // The role being written: its name, how it works, and its model ('' the threads' own, '…' one written in own).
    roleEdit: null,
    roleBusy: false,
    roleError: '',
    threads: { loaded: false, on: false, threads: [] },
    thread: emptyThread(),
    fileView: emptyFileView(),
    threadDraft: '',
    threadBusy: false,
    choosing: '',
    cloudBusy: false,
    cloudError: '',
    // ---- threads' cards in the chat ----
    async choose(task, choice) {
      if (this.choosing || task.chosen) return;
      this.choosing = task.id;
      // The card says what she picked at once; it goes back if the choice did not get through.
      task.chosen = choice;
      task.waiting = false;
      try {
        var done = this.api('/web/task/choose', { method: 'POST', body: { id: task.id, text: choice } });
        this.sending += 1;
        this.poll(true);
        await done;
        this.notify('已回复');
      } catch (error) {
        task.chosen = null;
        task.waiting = true;
        this.notify(error.message);
      } finally {
        this.sending = Math.max(0, this.sending - 1);
        this.choosing = '';
        await this.refresh().catch(function () {});
        this.loadTasks().catch(function () {});
        if (this.view === 'thread' && this.thread.id) this.loadThread(this.thread.id).catch(function () {});
      }
    },
    // A card that waits for her with nothing left to decide: it stops asking. The resident is not told.
    async settle(task) {
      if (this.choosing || !task || !task.waiting) return;
      this.choosing = task.id;
      // Every card of it in the chat stops asking at once (the one that sent it and the one that reports on it).
      var mark = function (waiting) {
        task.waiting = waiting;
        this.lines.forEach(function (line) { (line.tasks || []).forEach(function (t) { if (t.id === task.id) t.waiting = waiting; }); });
      }.bind(this);
      mark(false);
      try {
        await this.api('/web/task/settle', { method: 'POST', body: { id: task.id } });
        this.notify('已忽略');
      } catch (error) {
        mark(true);
        this.notify(error.message);
      } finally {
        this.choosing = '';
        this.refresh().catch(function () {});
        this.loadTasks().catch(function () {});
        if (this.view === 'thread' && this.thread.id) this.loadThread(this.thread.id).catch(function () {});
      }
    },
    // How a task stands: one that waited for her and was dealt with (picked, put aside or carried on) asks no more.
    stateOf(task) {
      if (!task) return '';
      // Sent or taken, but the machine is at work on something else first.
      if (task.queued && (task.status === 'sent' || task.status === 'working')) return 'queued';
      if (task.status !== 'needs_you' || task.waiting !== false) return task.status;
      return task.chosen ? 'chosen' : 'settled';
    },
    taskPill(status) {
      return { working: 'warn', sent: 'warn', queued: 'warn', needs_you: 'hot', done: 'ok', failed: 'bad', quiet: 'bad', chosen: 'ok' }[status] || '';
    },
    // A follow-up carries its thread's title: its number says it is not the same task sent twice.
    taskTitle(task) {
      return task.nth > 1 ? task.title + '（第 ' + task.nth + ' 次）' : task.title;
    },
    taskNote(task) {
      if (task.status === 'sent' || task.status === 'working') return task.progress || '已提交，等待开始';
      return task.summary || task.progress || '';
    },
    // What a thread's card in the chat says: one or two lines, without the report's marks. The thread has it all.
    taskPreview(task) {
      var note = this.taskNote(task);
      return typeof markdownPlain === 'function' ? markdownPlain(note) : note;
    },
    taskLinks(task) {
      var self = this;
      var https = function (url) { return /^https:\/\//.test(url || ''); };
      return (https(task.sessionUrl) ? [{ url: task.sessionUrl, text: '查看会话' }] : [])
        .concat((task.links || []).filter(https).map(function (url) { return { url: url, text: self.linkText(url) }; }));
    },
    // Threads at work or waiting for her, counted as 线程 lists them.
    workingTasks() {
      if (typeof this.cloud.open === 'number') return this.cloud.open;
      return (this.cloud.tasks || []).filter(function (task) { return !task.test && (task.status === 'sent' || task.status === 'working' || task.waiting); }).length;
    },

    // ---- threads (线程): the work the resident handed out, each thread with its conversation and files ----
    async openThreads() {
      clearTimeout(threadTimer);
      this.closeFile();
      this.view = 'threads';
      try {
        var data = await this.api('/web/threads');
        this.threads = { loaded: true, on: Boolean(data.on), threads: data.threads || [] };
        this.loadWaiting();
      } catch (error) {
        this.notify(error.message);
      }
    },
    async openThread(id) {
      if (!id) return;
      if (this.thread.id !== id) {
        this.thread = emptyThread();
        this.thread.id = id;
        this.threadDraft = this.loadTextDraft('thread', this.resident, id);
        this.closeFile();
      }
      this.view = 'thread';
      this.waitingRead(id);
      await this.loadThread(id);
    },
    async loadThread(id) {
      var self = this;
      clearTimeout(threadTimer);
      try {
        var data = await this.api('/web/thread?id=' + encodeURIComponent(id));
        if (this.view !== 'thread' || (this.thread.id && this.thread.id !== id)) return;
        this.thread = Object.assign({ loaded: true }, data);
      } catch (error) {
        this.notify(error.message);
        return;
      }
      // While it is still at work, look again now and then.
      if (this.thread.status === 'sent' || this.thread.status === 'working') {
        threadTimer = setTimeout(function () {
          if (self.view === 'thread' && self.thread.id === id) self.loadThread(id).catch(function () {});
        }, pollMs);
      }
    },
    threadsIn(group) {
      var open = function (t) { return t.status === 'sent' || t.status === 'working' || t.waiting; };
      return this.threads.threads.filter(function (t) { return group === 'open' ? open(t) : !open(t); });
    },
    runsText(runs) {
      return { local: 'Cloudflare', linux: 'GitHub Actions', machine: '你的机器', retired: '已停用' }[runs] || '';
    },
    threadSub() {
      var latest = (this.thread.tasks || []).at(-1);
      // On the machine: which helper and engine its runner says it uses now.
      var helper = this.thread.runs === 'machine' && this.thread.helper ? '（' + this.thread.helper + '）' : '';
      return this.runsText(this.thread.runs) + helper + (this.thread.loaded ? ' · ' + (machineThreadAskLabel(this.thread) || this.taskStatusText(latest ? this.stateOf(latest) : this.thread.status)) : '');
    },
    // The task a report in the thread is for, while it waits for her.
    waitingFor(line) {
      if (line.role !== 'result') return null;
      return (this.thread.tasks || []).find(function (task) { return task.id === line.task && task.waiting; }) || null;
    },
    // How a report in the thread stands, by its task.
    lineState(line) {
      var task = (this.thread.tasks || []).find(function (t) { return t.id === line.task; });
      return task && task.status === line.status ? this.stateOf(task) : line.status;
    },
    sizeText(n) {
      return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
    },
    // A thread's file by its path, a file a reply handed over by its key, or one she kept (收藏) by its id there.
    fileBytes(file) {
      if (file.item) return this.api('/web/collection/file?item=' + file.item, { bytes: true });
      if (file.key) return this.api('/web/file?key=' + encodeURIComponent(file.key), { bytes: true });
      return this.api('/web/thread/file?id=' + encodeURIComponent(this.thread.id) + '&path=' + encodeURIComponent(file.path), { bytes: true });
    },
    // Pictures as pictures, a page in a sandboxed frame (its scripts run apart from this page and its sign-in), text as text.
    async viewFile(file) {
      this.closeFile();
      var ref = file.key ? { key: file.key } : { id: this.thread.id, path: file.path };
      this.fileView = { path: file.path, key: file.key || '', item: file.item || '', size: file.size, busy: true, kind: '', text: '', url: '' };
      var view = this.fileView;
      try {
        var ext = extOf(file.path);
        var plays = AUDIO_TYPES[ext] ? 'audio' : VIDEO_TYPES[ext] ? 'video' : '';
        // A kept one can be large: what plays is read as it plays.
        if (file.item && (plays || file.size > PREVIEW_MAX)) {
          var link = plays ? await this.collectedLink(file.item) : '';
          if (this.fileView === view) Object.assign(view, { busy: false, kind: plays || 'other', url: link });
          return;
        }
        var bytes = await this.fileBytes(file);
        if (this.fileView !== view) return;
        var kind = 'other';
        var text = '';
        var url = '';
        var media = ext === 'pdf' ? 'pdf' : IMAGE_TYPES[ext] ? 'image' : plays;
        if (media) {
          kind = media;
          var type = media === 'pdf' ? 'application/pdf' : IMAGE_TYPES[ext] || AUDIO_TYPES[ext] || VIDEO_TYPES[ext];
          url = URL.createObjectURL(new Blob([bytes], { type: type }));
        } else {
          try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            kind = text.indexOf('\u0000') >= 0 ? 'other' : /^(html?|xhtml)$/.test(ext) ? 'html' : /^(md|markdown)$/.test(ext) ? 'markdown' : 'text';
          } catch (e) {
            kind = 'other';
          }
          if (kind === 'other') text = '';
        }
        Object.assign(view, { busy: false, kind: kind, text: text, url: url });
        if ((kind === 'text' || kind === 'markdown') && !file.item && this.loadReadingNotes) this.loadReadingNotes(view, bytes, ref);
        var card = this.$refs && this.$refs.fileView;
        if (card && card.scrollIntoView) this.$nextTick(function () { card.scrollIntoView({ block: 'start', behavior: 'smooth' }); });
      } catch (error) {
        if (this.fileView !== view) return;
        this.closeFile();
        this.notify(error.message);
      }
    },
    closeFile() {
      if (this.fileView.url) URL.revokeObjectURL(this.fileView.url);
      this.fileView = emptyFileView();
      this.dropStar();
    },
    // Open PDFs in the browser, and download other user attachments. Replies keep their text and page previews.
    openChatFile(file, attached, at) {
      var ref = { path: file.name, key: file.key, size: file.size };
      var ext = extOf(file.name);
      if (!file.key) return;
      if (ext !== 'pdf' && (attached || /^(docx?|xlsx?|pptx?|odt|ods|odp|rtf)$/.test(ext))) return this.saveFile(ref);
      this.view = 'file';
      var seen = this.viewFile(ref);
      this.lookForStar({ key: file.key }, at, file.name);
      return seen;
    },
    async saveFile(file) {
      try {
        var url = file.item ? await this.collectedLink(file.item) + '&download=1' : URL.createObjectURL(new Blob([await this.fileBytes(file)], { type: 'application/octet-stream' }));
        var link = document.createElement('a');
        link.href = url;
        link.download = file.path.split('/').pop() || 'file';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
      } catch (error) {
        this.notify(error.message);
      }
    },
    async sayToThread() {
      var owner = this.resident;
      var id = this.thread.id;
      var sent = this.threadDraft;
      var text = this.threadDraft.trim();
      if (!this.threadCanSay() || this.threadBusy) return;
      this.threadBusy = true;
      try {
        var body = { id: id, text: text };
        if (this.threadPics.length) body.pictures = this.threadPics.map(function (pic) { return { data: pic.data }; });
        if (this.threadDocs.length) body.files = this.threadDocs.map(function (doc) { return { name: doc.name, data: doc.data }; });
        var data = await this.api('/web/thread/say', { method: 'POST', body: body });
        this.clearSentTextDraft('thread', owner, id, sent);
        if (this.resident === owner && this.thread.id === id) {
          if (this.threadDraft === sent) this.threadDraft = '';
          this.threadPics = [];
          this.threadDocs = [];
          this.thread = Object.assign({ loaded: true }, data);
          this.loadThread(id).catch(function () {});
        }
      } catch (error) {
        this.notify(error.message);
      } finally {
        this.threadBusy = false;
      }
    },

    // ---- 后台帮忙 on the settings page ----
    async loadTasks() {
      this.cloud = await this.api('/web/tasks');
    },
    taskStatusText(status, runs) {
      return TASK_STATUS[status] || status;
    },
    linkText(link) {
      var pull = link.match(/github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/);
      if (pull) return pull[1] + ' #' + pull[2];
      try { return new URL(link).host; } catch (e) { return '链接'; }
    },
    async setUpGitHub() {
      if (this.cloudBusy) return;
      this.cloudBusy = 'github';
      this.cloudError = '';
      try {
        this.cloud = await this.api('/web/tasks/github', { method: 'POST', body: {} });
      } catch (error) {
        await this.loadTasks().catch(function () {});
      } finally {
        this.cloudBusy = false;
      }
    },
    async testTask(execution) {
      if (this.cloudBusy) return;
      this.cloudBusy = execution || true;
      this.cloudError = '';
      try {
        this.cloud = await this.api('/web/tasks/test', { method: 'POST', body: execution ? { execution: execution } : {} });
        this.notify('测试任务已提交，请稍后查看结果');
      } catch (error) {
        this.cloudError = error.message;
      } finally {
        this.cloudBusy = false;
      }
    },

    // ---- roles: job templates for threads, each with the model its threads use ----
    // The models to pick from: the chat's, the recent ones, the usual ones, and the list kept in Aelios.
    roleModels() {
      var seen = {};
      var list = [];
      var add = function (id) { if (id && !seen[id]) { seen[id] = true; list.push(id); } };
      add(this.model.model);
      (this.model.recent || []).forEach(add);
      FAVORITES.forEach(add);
      if (this.aeliosModels.curated) this.aeliosModels.items.forEach(function (item) { add(item.id); });
      return list;
    },
    // The roles as rows, and a row for a new one while it is being written; the one being edited shows its form.
    roleRows() {
      var rows = this.cloud.roles.map(function (role) { return { key: role.name, role: role }; });
      if (this.roleEdit && this.roleEdit.fresh) rows.push({ key: ' new', role: null });
      return rows;
    },
    editingRole(row) {
      var edit = this.roleEdit;
      return Boolean(edit) && (row.role ? !edit.fresh && edit.name === row.role.name : edit.fresh);
    },
    editRole(role) {
      var model = role ? role.model : '';
      var listed = !model || this.roleModels().indexOf(model) >= 0;
      this.roleError = '';
      this.roleEdit = { fresh: !role, name: role ? role.name : '', template: role ? role.template : '', pick: listed ? model : '…', own: listed ? '' : model, machineModel: role ? role.machineModel || '' : '', family: role ? role.family || '' : '' };
    },
    roleModelText(role) {
      return role.model ? this.shortName(role.model) : '线程模型';
    },
    async saveRole() {
      var edit = this.roleEdit;
      if (!edit || this.roleBusy) return;
      this.roleBusy = true;
      this.roleError = '';
      try {
        var model = edit.pick === '…' ? edit.own.trim() : edit.pick;
        var saved = await this.api('/web/tasks/roles', { method: 'POST', body: { name: edit.name, template: edit.template, model: model, machineModel: (edit.machineModel || '').trim(), family: (edit.family || '').trim() } });
        this.cloud.roles = saved.roles;
        this.roleEdit = null;
      } catch (error) {
        this.roleError = error.message;
      } finally {
        this.roleBusy = false;
      }
    },
    async removeRole(role) {
      if (this.roleBusy || !confirm('删除 ' + role.name + '？')) return;
      this.roleBusy = true;
      try {
        this.cloud.roles = (await this.api('/web/tasks/roles/remove', { method: 'POST', body: { name: role.name } })).roles;
        if (this.roleEdit && this.roleEdit.name === role.name) this.roleEdit = null;
      } catch (error) {
        this.roleError = error.message;
      } finally {
        this.roleBusy = false;
      }
    },
  };
}
