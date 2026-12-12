// ---- recording a voice message: PCM from the microphone, made a 16 kHz WAV, which every speech model reads ----

function encodeWav(chunks, inRate, outRate) {
  var length = chunks.reduce(function (n, chunk) { return n + chunk.length; }, 0);
  var input = new Float32Array(length);
  var at = 0;
  chunks.forEach(function (chunk) { input.set(chunk, at); at += chunk.length; });
  var ratio = inRate / outRate;
  var count = Math.floor(input.length / ratio);
  var bytes = new DataView(new ArrayBuffer(44 + count * 2));
  var text = function (offset, s) { for (var i = 0; i < s.length; i++) bytes.setUint8(offset + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); bytes.setUint32(4, 36 + count * 2, true); text(8, 'WAVE'); text(12, 'fmt ');
  bytes.setUint32(16, 16, true); bytes.setUint16(20, 1, true); bytes.setUint16(22, 1, true); bytes.setUint32(24, outRate, true);
  bytes.setUint32(28, outRate * 2, true); bytes.setUint16(32, 2, true); bytes.setUint16(34, 16, true); text(36, 'data'); bytes.setUint32(40, count * 2, true);
  for (var i = 0; i < count; i++) {
    // Each output sample is the average of the input samples it stands for.
    var from = Math.floor(i * ratio);
    var to = Math.min(input.length, Math.floor((i + 1) * ratio));
    var sum = 0;
    for (var j = from; j < to; j++) sum += input[j];
    var value = Math.max(-1, Math.min(1, sum / Math.max(1, to - from)));
    bytes.setInt16(44 + i * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
  }
  return new Uint8Array(bytes.buffer);
}

function residentVoicePage() {
  var RECORD_MAX_SECONDS = 60;
  var recorder = null;
  var player = null;
  var mediaUrls = {};
  var playback = null;
  var callPlaybackListener = null;
  // Each ask for the kept voices (openKept), so only the latest one's answer is shown.
  var keptAsk = 0;
  // Which resident's page this is, counted up at each switch: a keep or let-go answered for an earlier one is dropped.
  var keptTurn = 0;
  // The keeps and let-gos under way for each resident, every one of them (keptWrite): its list waits for them all, so
  // it never shows what was just let go, even after switching away and back, or when a later one failed.
  var keptWriting = Object.create(null);

  function playbackQuiet(state) {
    if (!state?.started) return;
    state.started = false;
    if (state.call) callPlaybackListener?.onQuiet?.();
  }

  function releaseVoiceUrl(state) {
    if (!state?.streamUrl) return;
    URL.revokeObjectURL(state.streamUrl);
    state.streamUrl = null;
  }

  function partPath(state, key) {
    return '/web/media?key=' + encodeURIComponent(key) + (state.segmented ? '&part=1' : '');
  }

  function setVoiceKept(line, key, on) {
    var kept = on || undefined;
    if (line.voice && (!key || line.voice.key === key)) line.voice.kept = kept;
    if (Array.isArray(line.voices) && line.voices.length) {
      var target = line.voices.find(function (voice) { return voice.key === key; });
      if (target) target.kept = kept;
      line.kept = line.voices.some(function (voice) { return voice.kept; }) || undefined;
    } else {
      line.kept = kept;
    }
  }

  return {
    hasLiveVoice() { return Boolean(playback?.live || this.calling); },
    isVoicePlaying() { return Boolean(playback); },
    isVoiceAudible() { return playback?.started === true; },
    setCallPlaybackListener(listener) { callPlaybackListener = listener; },
    resetKeptVoices() {
      this.keptVoices = { loaded: false, busy: false, items: [] };
      keptAsk += 1;
      keptTurn += 1;
      this.keeping = '';
    },
    playing: '',
    audioBusy: '',
    translating: {},
    // Translations this page got, by audio key: a refresh that replaces the lines does not lose one.
    translations: {},
    recording: null,
    // 语音收藏: the voice messages she kept; `keeping` is the message whose star was just pressed.
    keptVoices: { loaded: false, busy: false, items: [] },
    keeping: '',
    async startRecord() {
      if (this.recording) return;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { this.notify('这个浏览器录不了音'); return; }
      var stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      } catch (error) {
        this.notify('没拿到麦克风：在浏览器设置里允许这个网页用麦克风');
        return;
      }
      var Context = window.AudioContext || window.webkitAudioContext;
      var context = new Context();
      var source = context.createMediaStreamSource(stream);
      var node = context.createScriptProcessor(4096, 1, 1);
      var chunks = [];
      node.onaudioprocess = function (event) { chunks.push(new Float32Array(event.inputBuffer.getChannelData(0))); };
      source.connect(node);
      node.connect(context.destination);
      var self = this;
      recorder = { stream: stream, context: context, source: source, node: node, chunks: chunks, start: Date.now(),
        tick: setInterval(function () {
          if (!self.recording) return;
          self.recording.seconds = (Date.now() - recorder.start) / 1000;
          if (self.recording.seconds >= RECORD_MAX_SECONDS) self.stopRecord(true);
        }, 250) };
      this.recording = { seconds: 0 };
    },
    async stopRecord(send) {
      if (!recorder) return;
      var r = recorder;
      recorder = null;
      clearInterval(r.tick);
      try { r.source.disconnect(); r.node.disconnect(); } catch (e) {}
      r.stream.getTracks().forEach(function (track) { track.stop(); });
      var seconds = (Date.now() - r.start) / 1000;
      var rate = r.context.sampleRate;
      r.context.close().catch(function () {});
      this.recording = null;
      if (!send) return;
      if (seconds < 0.8 || !r.chunks.length) { this.notify('太短了，按住多说一会儿'); return; }
      var wav = encodeWav(r.chunks, rate, 16000);
      var url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
      var payload = { voice: { data: base64Of(wav) } };
      if (this.quote) payload.quote = this.quote.id;
      var shown = { voice: { url: url, seconds: seconds }, quote: this.quote };
      this.quote = null;
      this.send(payload, shown);
    },

    // ---- playing a voice ----
    ensureVoicePlayer() {
      if (typeof Audio !== 'function') return false;
      if (!player) player = new Audio();
      if (!playback) {
        player.src = 'data:audio/wav;base64,' + base64Of(encodeWav([new Float32Array(1600)], 16000, 16000));
        void player.play().catch(function () {});
      }
      return true;
    },
    resumeVoicePlayback() {
      if (!playback?.blocked) return;
      playback.blocked = false;
      void this.playNextPart(playback);
    },
    async play(key, url, voice, callTurnId) {
      var id = key || url;
      if (!id) return;
      var wasPlaying = playback?.id === id;
      this.stopPlaying();
      if (wasPlaying) return;
      if (!player) player = new Audio();
      playback = { id: id, url: url, parts: voice?.parts?.slice() || [id], segmented: Boolean(voice?.parts || voice?.live),
        live: Boolean(voice?.live), index: 0, active: false, started: false, call: Boolean(this.calling),
        fromCallEvents: voice?.fromCallEvents === true, callTurnId: callTurnId, prefetch: new Map() };
      this.playing = id;
      await this.playNextPart(playback);
    },
    stopPlaying() {
      var state = playback;
      playback = null;
      playbackQuiet(state);
      state?.streamAbort?.abort();
      if (state) {
        clearTimeout(state.fadeTimer);
        for (var pending of state.prefetch.values()) pending.abort.abort();
      }
      if (player) {
        player.onended = player.onerror = player.onplaying = player.onwaiting = null;
        player.pause();
        if (state?.startVolume !== undefined) {
          try { player.volume = state.startVolume; } catch (error) {}
        }
      }
      releaseVoiceUrl(state);
      this.playing = '';
      this.audioBusy = '';
      if (state?.call) callPlaybackListener?.onEnded?.();
    },
    fadeStopPlaying(ms) {
      var state = playback;
      if (!ms || !state?.started || typeof player.volume !== 'number' || player.volume === 0) return this.stopPlaying();
      if (state.fading) return;
      state.fading = true;
      state.startVolume = player.volume;
      var at = Date.now();
      var page = this;
      function fade() {
        if (playback !== state) return;
        var left = 1 - (Date.now() - at) / ms;
        if (left <= 0) return page.stopPlaying();
        try { player.volume = state.startVolume * left; } catch (error) { return page.stopPlaying(); }
        state.fadeTimer = setTimeout(fade, 12);
      }
      state.fadeTimer = setTimeout(fade, 12);
    },
    clearVoicePlayback() {
      this.endCall?.(true);
      this.stopPlaying();
      Object.values(mediaUrls).forEach(function (url) { URL.revokeObjectURL(url); });
      mediaUrls = {};
    },
    prefetchNextPart(state) {
      var key = state.parts[state.index + 1];
      if (!state.call || !state.active || state.fading || !key || mediaUrls[key] || state.prefetch.has(key)) return;
      var abort = new AbortController();
      var pending = { abort: abort };
      state.prefetch.set(key, pending);
      pending.work = this.api(partPath(state, key), { blob: true, signal: abort.signal }).then(function (blob) {
        if (playback === state && !abort.signal.aborted && !mediaUrls[key]) mediaUrls[key] = URL.createObjectURL(blob);
      }).catch(function () {}).finally(function () { state.prefetch.delete(key); });
    },
    pushCallClip(turnId, key) {
      var state = playback;
      if (!state || state.callTurnId !== turnId || state.fading) return false;
      if (!state.parts.includes(key)) state.parts.push(key);
      this.prefetchNextPart(state);
      void this.playNextPart(state);
      return true;
    },
    finishCallClips(turnId, stopped) {
      var state = playback;
      if (!state || state.callTurnId !== turnId) return;
      if (stopped) { this.stopPlaying(); return; }
      state.live = false;
      void this.playNextPart(state);
    },
    syncVoicePlayback() {
      var state = playback;
      if (!state?.live) return;
      // The draft and saved reply share one audio key. Push events can get ahead of the history projection.
      var line = this.lines.find(function (line) { return line.voice?.key === state.id; });
      if (!line) {
        // The call may have received a clip before history caught up, or missed its terminal event on disconnect.
        var turnSeen = state.callTurnId && this.lines.some(function (item) {
          return item.role === 'user' && item.callTurnId === state.callTurnId;
        });
        var voicePending = this.lines.some(function (item) { return item.callTurnId === state.callTurnId && item.voicePending; });
        if (!state.fromCallEvents || (turnSeen && !voicePending && !this.replying())) this.stopPlaying();
        return;
      }
      var parts = line.voice.parts || [state.id];
      if (parts.length > state.parts.length) state.parts = parts.slice();
      state.live = Boolean(line.voice.live);
      this.prefetchNextPart(state);
      void this.playNextPart(state);
    },
    async playNextPart(state) {
      if (playback !== state || state.active || state.fading || state.blocked) return;
      var key = state.parts[state.index];
      if (!key) {
        if (!state.live) this.stopPlaying();
        return;
      }
      var self = this;
      var index = state.index;
      var current = () => playback === state && state.index === index;
      var began = false;
      function started() {
        if (!current() || state.fading) return;
        state.started = true;
        if (state.call) callPlaybackListener?.onStarted?.(key, state.callTurnId, index, !began);
        began = true;
      }
      state.active = true;
      this.audioBusy = state.id;
      var path = partPath(state, key);
      this.prefetchNextPart(state);
      player.onerror = null;
      player.onplaying = started;
      player.onwaiting = () => { if (current()) playbackQuiet(state); };
      player.onended = function () {
        if (!current()) return;
        playbackQuiet(state);
        releaseVoiceUrl(state);
        state.index += 1;
        state.active = false;
        void self.playNextPart(state);
      };
      try {
        var src = state.url || mediaUrls[key];
        var Media = state.call && state.segmented && [window.MediaSource, window.ManagedMediaSource]
          .find(function (type) { return type?.isTypeSupported?.('audio/mpeg'); });
        var pending = state.prefetch.get(key);
        if (!src && pending && !Media) {
          await pending.work;
          if (!current()) return;
          src = mediaUrls[key];
        }
        if (!src && Media) {
          pending?.abort.abort();
          var abort = state.streamAbort = new AbortController();
          try {
            var response = await this.api(path, { stream: true, signal: abort.signal });
            if (!current()) return;
            var media = new Media();
            player.disableRemotePlayback = Media === window.ManagedMediaSource;
            state.streamUrl = URL.createObjectURL(media);
            var full = await playVoiceStream(player, media, state.streamUrl, response.body, abort.signal, started);
            if (current() && !mediaUrls[key]) mediaUrls[key] = URL.createObjectURL(full);
            return;
          } catch (error) {
            if (!current()) return;
            if (began) throw error;
            releaseVoiceUrl(state);
          } finally {
            abort.abort();
            if (state.streamAbort === abort) state.streamAbort = null;
          }
        }
        if (!src) {
          var blob = await this.api(path, { blob: true });
          if (!current()) return;
          src = mediaUrls[key] = URL.createObjectURL(blob);
        }
        player.disableRemotePlayback = false;
        player.onerror = function () { if (current()) self.stopPlaying(); };
        player.src = src;
        await player.play();
        started();
      } catch (error) {
        if (!current()) return;
        if (state.call && error.name === 'NotAllowedError') {
          state.active = false;
          state.blocked = true;
          callPlaybackListener?.onBlocked?.();
        } else {
          this.stopPlaying();
          this.notify('放不出来，' + error.message);
        }
      } finally {
        if (current()) this.audioBusy = '';
      }
    },
    async speak(id) {
      this.closeMenu();
      this.audioBusy = 'speak:' + id;
      try {
        var spoken = await this.api('/web/speak', { method: 'POST', body: { id: id } });
        await this.refresh().catch(function () {});
        this.audioBusy = '';
        await this.play(spoken.key, null, spoken);
      } catch (error) {
        this.notify(error.message);
      } finally {
        if (this.audioBusy === 'speak:' + id) this.audioBusy = '';
      }
    },

    // ---- the translation button on a voice message ----
    translationOf(voice) {
      return (voice && (voice.translation || (voice.key && this.translations[voice.key]))) || '';
    },
    canTranslate(line, voice) {
      // With several voices, the message's text is none of theirs: only a voice's own words can be translated.
      var own = Array.isArray(line && line.voices) && line.voices.length > 1 ? voice && voice.text : voice && (voice.text || line.text);
      return Boolean(line && voice && voice.key && !voice.live && !voice.missed && own);
    },
    async translateVoice(line, voice) {
      if (!line || !voice || !voice.key || this.translating[voice.key] || this.translationOf(voice)) return;
      var key = voice.key;
      this.translating = Object.assign({}, this.translating, { [key]: true });
      try {
        var result = await this.api('/web/voice/translate', { method: 'POST', body: { id: line.id, key: key } });
        var translation = result && typeof result.translation === 'string' ? result.translation.trim() : '';
        if (!translation) throw new Error('没有拿到译文，请再试一次');
        // Kept by key as well as on the voice: the voice may be an object a refresh has since replaced.
        this.translations = Object.assign({}, this.translations, { [key]: translation });
        voice.translation = translation;
        this.resettle();
      } catch (error) {
        if (!error.moved) this.notify(error.message || '翻译失败，请再试一次');
      } finally {
        var next = Object.assign({}, this.translating);
        delete next[key];
        this.translating = next;
      }
    },

    // ---- 语音收藏: voice messages she keeps, hers or its (a call's too); never cleared out to make room ----
    // A voice that is all there: not one still being said.
    keepable(line, voice) {
      var v = voice || (line && line.voice);
      return Boolean(line && v && v.key && !v.live && !line.pending);
    },
    // Keeps or lets go of a voice. Its answer, or its error, only for the resident it was asked for: null when the
    // page has switched since (even back again), so nothing of it reaches this one.
    async keptWrite(id, on, key) {
      var turn = keptTurn;
      var resident = this.resident;
      var write = this.api('/web/voice/keep', { method: 'POST', body: { id: id, on: on, ...(key ? { key: key } : {}) } });
      var settled = write.then(function () {}, function () {});
      (keptWriting[resident] = keptWriting[resident] || []).push(settled);
      settled.then(function () {
        var under = keptWriting[resident] || [];
        if (under.indexOf(settled) >= 0) under.splice(under.indexOf(settled), 1);
        if (!under.length) delete keptWriting[resident];
      });
      try {
        var result = await write;
        if (turn === keptTurn) return result;
        // Switched away and back meanwhile: no word of it, but what is shown of this resident follows it.
        if (resident === this.resident) this.keptSettled(id, on);
        return null;
      } catch (error) {
        if (turn === keptTurn) throw error;
        return null;
      }
    },
    keptSettled(id, on) {
      if (!on) this.keptVoices.items = this.keptVoices.items.filter(function (item) { return item.id !== id; });
      else this.keptVoices.loaded = false;
      this.refresh().catch(function () {});
    },
    isVoiceKept(line, voice) {
      var target = voice || (line && line.voice);
      if (!target) return false;
      if (Array.isArray(line && line.voices) && line.voices.length) return Boolean(target.kept);
      return Boolean(target.kept ?? (line && line.kept));
    },
    async toggleKept(line, voice) {
      var target = voice || (line && line.voice);
      if (!this.keepable(line, target) || this.keeping) return;
      var on = !this.isVoiceKept(line, target);
      var turn = keptTurn;
      this.keeping = line.id;
      try {
        var result = await this.keptWrite(line.id, on, target.key);
        if (!result) return;
        setVoiceKept(line, target.key, on);
        this.keptVoices.loaded = false;
        this.notify(on ? (result.memory ? '收藏好了，说的话也记进了 Aelios' : '收藏好了') : '取消收藏了');
        this.refresh().catch(function () {});
      } catch (error) {
        this.notify(error.message);
      } finally {
        if (turn === keptTurn) this.keeping = '';
      }
    },
    async openKept() {
      this.view = 'kept';
      // Only the answer to the latest ask counts: a switch of resident (even back to this one) or a newer ask
      // makes an older answer, or its failure, nothing. What was listed before goes first.
      var ask = ++keptAsk;
      this.keptVoices = { loaded: false, busy: true, items: [] };
      try {
        // Asked for only once none is under way, so it is what the server has after them, failed ones included.
        while (keptWriting[this.resident]) {
          await Promise.all(keptWriting[this.resident].slice());
          if (ask !== keptAsk) return;
        }
        var data = await this.api('/web/voice/kept');
        if (ask === keptAsk) this.keptVoices = { loaded: true, busy: false, items: data.voices };
      } catch (error) {
        if (ask !== keptAsk) return;
        this.keptVoices = { loaded: false, busy: false, items: [] };
        this.notify(error.message);
      }
    },
    async unkeepVoice(item) {
      if (this.keeping || !confirm('取消收藏这段语音？之后它会和别的语音一样，存满了会被清掉。')) return;
      var turn = keptTurn;
      this.keeping = item.id;
      try {
        if (!(await this.keptWrite(item.id, false))) return;
        this.keptVoices.items = this.keptVoices.items.filter(function (other) { return other.id !== item.id; });
        var hash = item.id.lastIndexOf('#');
        var message = hash < 0 ? item.id : item.id.slice(0, hash);
        var key = hash < 0 ? item.voice?.key : item.id.slice(hash + 1);
        var line = this.lines.find(function (line) { return line.id === message; });
        if (line) setVoiceKept(line, key, false);
        this.refresh().catch(function () {});
      } catch (error) {
        this.notify(error.message);
      } finally {
        if (turn === keptTurn) this.keeping = '';
      }
    },
    async downloadVoice(item) {
      try {
        var blob = await this.api('/web/media?key=' + encodeURIComponent(item.voice.key) + '&download=1', { blob: true });
        var ext = { 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/amr': 'amr' }[blob.type] || 'bin';
        var url = URL.createObjectURL(blob);
        var link = document.createElement('a');
        link.href = url;
        var d = new Date(item.at || item.keptAt);
        var pad = function (n) { return String(n).padStart(2, '0'); };
        var when = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes());
        link.download = ((item.role === 'assistant' ? this.identity.name : '我') + '-' + when).replace(/[\\/:*?"<>|\s]+/g, '-') + '.' + ext;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
      } catch (error) {
        this.notify(error.message);
      }
    },
  };
}
