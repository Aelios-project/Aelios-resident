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

function residentVoicePage(getEpoch) {
  var RECORD_MAX_SECONDS = 60;
  // A call: the microphone stays open; what she says between pauses goes out as a voice message, and the reply's voice
  // plays as it comes. Loudness is the RMS of one 4096-sample chunk (about 85 ms).
  var CALL_SPEECH_RMS = 0.02;
  // While the reply plays, the speaker leaks into the microphone even with echo cancellation: talking over it has to
  // be louder, for longer.
  var CALL_BARGE_RMS = 0.035;
  var CALL_BARGE_SECONDS = 0.34;
  var CALL_START_CHUNKS = 2;
  var CALL_PREROLL_CHUNKS = 5;
  var CALL_PAUSE_MS = 900;
  var CALL_SMART_TURN_SILENCE_MS = 500;
  var CALL_SMART_TURN_MAX_WAIT_MS = 3000;
  var CALL_SMART_TURN_AUDIO_SECONDS = 8;
  var CALL_SMART_TURN_TIMEOUT_MS = 1200;
  var CALL_COOLDOWN_MS = 400;
  var CALL_ECHO_TAIL_MS = 300;
  // Less loud audio than this is a cough or a knock, not words: not sent.
  var CALL_MIN_SECONDS = 0.4;
  // A reply that came with no voice: back to listening after this long.
  var CALL_NO_VOICE_MS = 4000;
  var recorder = null;
  // The call now on (startCall): the microphone, what she is saying, and the reply it waits for.
  var call = null;
  var player = null;
  var mediaUrls = {};
  var playback = null;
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
    if (call && state.call === call) call.lastPlaybackEndAt = Date.now();
  }

  function releaseVoiceUrl(state) {
    if (!state?.streamUrl) return;
    URL.revokeObjectURL(state.streamUrl);
    state.streamUrl = null;
  }

  return {
    hasLiveVoice() { return Boolean(playback?.live || call); },
    resetKeptVoices() {
      this.keptVoices = { loaded: false, busy: false, items: [] };
      keptAsk += 1;
      keptTurn += 1;
      this.keeping = '';
    },
    playing: '',
    audioBusy: '',
    recording: null,
    // A call: { phase: 'listening' | 'hearing' | 'thinking' | 'speaking' }.
    calling: null,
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

    // ---- a call: voice messages back and forth, hands free ----
    callEpoch() {
      return getEpoch();
    },
    prepareCallAudio() {
      var Context = window.AudioContext || window.webkitAudioContext;
      if (!Context || typeof Audio !== 'function') return null;
      var context;
      try {
        context = new Context();
        if (context.state === 'suspended') context.resume().catch(function () {});
        if (!player) player = new Audio();
        if (!playback) {
          player.src = 'data:audio/wav;base64,' + base64Of(encodeWav([new Float32Array(1600)], 16000, 16000));
          player.play().catch(function () {});
        }
        return context;
      } catch (error) {
        if (context) context.close().catch(function () {});
        return null;
      }
    },
    async startCall(options) {
      var context = options && options.context;
      if (this.calling || this.recording || (this.incomingCallBusy && !context)) {
        if (context) context.close().catch(function () {});
        return false;
      }
      this.panel = '';
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (context) context.close().catch(function () {});
        this.notify('这个浏览器录不了音');
        return false;
      }
      var epoch = getEpoch();
      var targetResident = this.resident;
      // Both made while she is still pressing the button: the reply plays later with no tap of hers, and the
      // microphone's audio runs (Safari holds back either otherwise).
      context = context || this.prepareCallAudio();
      if (!context) {
        this.notify('这个浏览器录不了音');
        return false;
      }
      var initialWait = options && options.initialWait;
      try {
        var config = await this.api('/web/config');
        if (epoch === getEpoch() && this.resident === targetResident && config?.voice) {
          this.config = config;
          this.fillDrafts();
        }
      } catch (error) {}
      if (epoch !== getEpoch() || this.resident !== targetResident) {
        context.close().catch(function () {});
        return false;
      }
      if (!initialWait) {
        var gap = this.config.voice && this.config.voice.gap;
        if (gap) {
          context.close().catch(function () {});
          this.notify(gap === 'off' ? '它还不会说话：先在 设置 → 声音 里选一家' : '它的声音还差' + this.voiceGapLabel() + '，在 设置 → 声音 里填好再打');
          return false;
        }
      }
      var stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch (error) {
        context.close().catch(function () {});
        if (epoch === getEpoch()) this.notify('没拿到麦克风：在浏览器设置里允许这个网页用麦克风');
        return false;
      }
      if (epoch !== getEpoch() || this.resident !== targetResident || this.calling || this.recording) {
        stream.getTracks().forEach(function (track) { track.stop(); });
        context.close().catch(function () {});
        return false;
      }
      var source;
      var node;
      try {
        if (context.state === 'suspended') context.resume().catch(function () {});
        source = context.createMediaStreamSource(stream);
        node = context.createScriptProcessor(4096, 1, 1);
        source.connect(node);
        node.connect(context.destination);
      } catch (error) {
        stream.getTracks().forEach(function (track) { track.stop(); });
        context.close().catch(function () {});
        this.notify('麦克风开了，但没能开始通话');
        return false;
      }
      var self = this;
      var initialPhase = initialWait ? 'thinking' : 'listening';
      var realtime = this.config.voice?.realtimeStt ? createRealtimeStt(this.api.bind(this)) : null;
      call = { id: crypto.randomUUID(), stream: stream, context: context, source: source, node: node, rate: context.sampleRate, phase: initialPhase,
        preroll: [], loud: 0, bargeSamples: 0, utterance: null, cooldownUntil: 0, lastPlaybackEndAt: 0, committing: false, turnId: null,
        bargeIn: this.config.voice?.callBargeIn === true, smartTurn: this.config.voice?.smartTurn === true, realtime: realtime,
        known: initialWait ? initialWait.known : null,
        expectId: initialWait ? initialWait.messageId : null,
        played: new Set(), quietSince: 0,
        tick: setInterval(function () { self.followCall(); }, 100) };
      if (realtime) void realtime.connect();
      node.onaudioprocess = function (event) { self.callHeard(new Float32Array(event.inputBuffer.getChannelData(0))); };
      this.calling = { phase: initialPhase };
      this.poll(true);
      return true;
    },
    endCall() {
      var c = call;
      if (!c) return;
      call = null;
      clearInterval(c.tick);
      c.realtime?.close();
      c.utterance?.turnCheck?.abort();
      c.node.onaudioprocess = null;
      try { c.source.disconnect(); c.node.disconnect(); } catch (e) {}
      c.stream.getTracks().forEach(function (track) { track.stop(); });
      c.context.close().catch(function () {});
      if (playback) this.stopPlaying();
      this.calling = null;
    },
    setCallPhase(phase) {
      if (!call) return;
      call.phase = phase;
      this.calling = { phase: phase };
    },
    // One chunk from the microphone.
    callHeard(chunk) {
      var c = call;
      if (!c || c.expectId || c.committing) return;
      var now = Date.now();
      var over = playback?.started === true;
      if ((!c.bargeIn && (playback || c.phase === 'speaking')) || now < c.cooldownUntil) {
        c.preroll = [];
        c.loud = 0;
        c.bargeSamples = 0;
        return;
      }
      var sum = 0;
      for (var i = 0; i < chunk.length; i++) sum += chunk[i] * chunk[i];
      var rms = Math.sqrt(sum / chunk.length);
      var u = c.utterance;
      if (u) {
        u.chunks.push(chunk);
        u.samples += chunk.length;
        c.realtime?.push(chunk, c.rate);
        if (rms >= CALL_SPEECH_RMS) {
          u.lastLoud = now;
          u.loud += 1;
          u.overlapped ||= over;
          u.turnCheck?.abort();
          u.turnCheck = null;
          u.turnState = 'idle';
        }
        var silence = now - u.lastLoud;
        var smart = c.smartTurn && u.loud * 4096 / c.rate >= CALL_MIN_SECONDS;
        if (u.samples / c.rate >= RECORD_MAX_SECONDS || silence >= CALL_SMART_TURN_MAX_WAIT_MS ||
            (silence >= CALL_PAUSE_MS && (!smart || u.turnState === 'fallback'))) {
          void this.sendCallUtterance();
        } else if (smart && u.turnState === 'idle' && silence >= CALL_SMART_TURN_SILENCE_MS) {
          void this.checkSmartTurn(c, u);
        }
        return;
      }
      if (over !== Boolean(c.bargeSamples) && c.loud) c.loud = 0;
      c.loud = rms >= (over ? CALL_BARGE_RMS : CALL_SPEECH_RMS) ? c.loud + 1 : 0;
      c.bargeSamples = over && c.loud ? c.bargeSamples + chunk.length : 0;
      c.preroll.push(chunk);
      var preRoll = over ? Math.max(CALL_PREROLL_CHUNKS, Math.ceil(c.rate * CALL_BARGE_SECONDS / chunk.length)) : CALL_PREROLL_CHUNKS;
      if (c.preroll.length > preRoll) c.preroll.shift();
      if (over ? c.bargeSamples / c.rate < CALL_BARGE_SECONDS : c.loud < CALL_START_CHUNKS) return;
      var started = c.loud;
      var chunks = over ? c.preroll.slice(-started) : c.preroll;
      if (playback) {
        this.stopPlaying();
        c.cooldownUntil = 0;
      }
      c.loud = 0;
      c.bargeSamples = 0;
      c.preroll = [];
      c.utterance = { chunks: chunks, samples: chunks.reduce(function (n, part) { return n + part.length; }, 0),
        lastLoud: now, loud: started, overlapped: over || (c.lastPlaybackEndAt > 0 && now - c.lastPlaybackEndAt <= CALL_ECHO_TAIL_MS), turnState: 'idle' };
      if (c.known) this.api('/web/call/timing', { method: 'POST', body: { callId: c.id, speaking: true } }).catch(function () {});
      for (var part of chunks) c.realtime?.push(part, c.rate);
      this.setCallPhase('hearing');
    },
    async checkSmartTurn(c, u) {
      u.turnState = 'checking';
      var check = u.turnCheck = new AbortController();
      var maxChunks = Math.floor(CALL_SMART_TURN_AUDIO_SECONDS * c.rate / 4096);
      var audio = encodeWav(u.chunks.slice(-maxChunks), c.rate, 16000);
      var timeout;
      var result;
      try {
        result = await Promise.race([
          this.api('/web/call/turn', { method: 'POST', body: { data: base64Of(audio) }, signal: check.signal }),
          new Promise(function (resolve) { timeout = setTimeout(function () { resolve(null); check.abort(); }, CALL_SMART_TURN_TIMEOUT_MS); })
        ]);
      } catch (error) {
        result = null;
      } finally {
        clearTimeout(timeout);
      }
      if (call !== c || c.utterance !== u || u.turnCheck !== check) return;
      u.turnCheck = null;
      u.turnState = result?.complete === false ? 'hold' : 'fallback';
      if (result?.complete === true || (u.turnState === 'fallback' && Date.now() - u.lastLoud >= CALL_PAUSE_MS)) {
        void this.sendCallUtterance();
      }
    },
    async sendCallUtterance() {
      var c = call;
      var u = c && c.utterance;
      if (!u) return;
      c.utterance = null;
      u.turnCheck?.abort();
      var seconds = u.samples / c.rate;
      if ((u.loud * 4096) / c.rate < CALL_MIN_SECONDS) {
        c.realtime?.discard();
        if (c.known) this.api('/web/call/timing', { method: 'POST', body: { callId: c.id, speaking: false } }).catch(function () {});
        this.setCallPhase(playback ? 'speaking' : c.known ? 'thinking' : 'listening');
        return;
      }
      var timing = { callId: c.id, turnId: crypto.randomUUID(), vadEndAt: Date.now(), lastSpeechAt: u.lastLoud, overlapped: u.overlapped };
      c.committing = true;
      var transcript = c.realtime ? await c.realtime.commit() : null;
      if (call !== c) return;
      c.committing = false;
      if (transcript) timing.sttDoneAt = Date.now();
      var wav = encodeWav(u.chunks, c.rate, 16000);
      var url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
      var prevKnown = c.known, prevTurnId = c.turnId;
      c.known = new Set(this.lines.map(function (line) { return line.id; }));
      c.turnId = timing.turnId;
      c.expectId = null;
      c.quietSince = 0;
      this.setCallPhase('thinking');
      var result = await this.send({ voice: { data: base64Of(wav), transcript: transcript, sttMode: transcript ? 'realtime' : 'batch' },
        call: true, callTiming: timing }, { voice: { url: url, seconds: seconds } });
      if (call === c && c.turnId === timing.turnId && result?.status === 'echo_dropped') {
        c.known = prevTurnId ? prevKnown : null;
        c.turnId = prevTurnId || null;
        if (!c.utterance && !c.committing) {
          if (prevTurnId) this.api('/web/call/timing', { method: 'POST', body: { callId: c.id, speaking: false } }).catch(function () {});
          this.setCallPhase(playback ? 'speaking' : prevTurnId ? 'thinking' : 'listening');
        }
      }
    },
    // Whether its reply has a voice to play yet, and whether it has finished playing.
    followCall() {
      var c = call;
      if (!c || c.utterance || c.committing) return;
      if (c.phase === 'speaking') {
        if (playback) return;
        this.setCallPhase(c.known ? 'thinking' : 'listening');
      }
      if (c.phase !== 'thinking' || !c.known) return;
      var known = c.known;
      // Its replies since she spoke, but for ones already played (the live draft and the saved reply share a key).
      var replies = c.expectId
        ? this.lines.filter(function (line) {
            return line.id === c.expectId && line.role === 'assistant' && line.kind === 'chat' && !(line.voice && c.played.has(line.voice.key));
          })
        : this.lines.filter(function (line) {
            return line.role === 'assistant' && line.kind === 'chat' && !known.has(line.id) && (!c.turnId || line.callTurnId === c.turnId) && !(line.voice && c.played.has(line.voice.key));
          });
      var spoken = replies.find(function (line) { return line.voice && line.voice.key; });
      if (spoken) {
        c.played.add(spoken.voice.key);
        if (c.expectId && spoken.id === c.expectId) {
          c.known = null;
        }
        this.setCallPhase('speaking');
        c.expectId = null;
        void this.play(spoken.voice.key, null, spoken.voice, spoken.callTurnId);
        return;
      }
      var voicePending = replies.some(function (line) { return Boolean(line.voicePending); });
      var done = !voicePending && !this.replying() && !this.outbox.some(function (item) { return item.state === 'sending'; });
      if (!done) { c.quietSince = 0; return; }
      // Its voice is made after the words: a moment more before going back to listening.
      if (!c.quietSince) c.quietSince = Date.now();
      if ((replies.length || c.expectId) && Date.now() - c.quietSince < CALL_NO_VOICE_MS) return;
      if (replies.length) this.notify('这句它没念出来，回在聊天里了');
      c.expectId = null;
      c.known = null;
      c.turnId = null;
      this.setCallPhase('listening');
    },
    callLabel() {
      var phase = this.calling && this.calling.phase;
      return { listening: '在听', hearing: '在听你说', thinking: '在想', speaking: '在说' }[phase] || '';
    },

    // ---- playing a voice ----
    async play(key, url, voice, callTurnId) {
      var id = key || url;
      if (!id) return;
      var wasPlaying = playback?.id === id;
      this.stopPlaying();
      if (wasPlaying) return;
      if (!player) player = new Audio();
      playback = { id: id, url: url, parts: voice?.parts || [id], segmented: Boolean(voice?.parts || voice?.live),
        live: Boolean(voice?.live), index: 0, active: false, started: false, call: call, callTurnId: callTurnId };
      this.playing = id;
      await this.playNextPart(playback);
    },
    stopPlaying() {
      var state = playback;
      playback = null;
      playbackQuiet(state);
      state?.streamAbort?.abort();
      if (state && call) {
        if (call.lastPlaybackEndAt) call.cooldownUntil = call.lastPlaybackEndAt + CALL_COOLDOWN_MS;
        call.preroll = [];
        call.loud = 0;
        call.bargeSamples = 0;
      }
      if (player) {
        player.onended = player.onerror = player.onplaying = player.onwaiting = null;
        player.pause();
      }
      releaseVoiceUrl(state);
      this.playing = '';
      this.audioBusy = '';
    },
    clearVoicePlayback() {
      if (call) this.endCall();
      this.stopPlaying();
      Object.values(mediaUrls).forEach(function (url) { URL.revokeObjectURL(url); });
      mediaUrls = {};
    },
    syncVoicePlayback() {
      var state = playback;
      if (!state?.live) return;
      // The draft and the saved reply share the first audio key.
      var line = this.lines.find(function (line) { return line.voice?.key === state.id; });
      if (!line) { this.stopPlaying(); return; }
      state.parts = line.voice.parts || [state.id];
      state.live = Boolean(line.voice.live);
      this.playNextPart(state);
    },
    async playNextPart(state) {
      if (playback !== state || state.active) return;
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
        if (!current()) return;
        state.started = true;
        if (began) return;
        began = true;
        if (call && state.call === call && /^[a-f0-9]{32}$/.test(key)) {
          void self.api('/web/call/timing', { method: 'POST', body: {
            callId: call.id, turnId: index === 0 ? state.callTurnId : undefined, key: key, playStartAt: Date.now()
          } }).catch(function () {});
        }
      }
      state.active = true;
      this.audioBusy = state.id;
      var path = '/web/media?key=' + encodeURIComponent(key) + (state.segmented ? '&part=1' : '');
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
        if (!src && Media) {
          var abort = state.streamAbort = new AbortController();
          try {
            var response = await this.api(path, { stream: true, signal: abort.signal });
            if (!current()) return;
            var media = new Media();
            player.disableRemotePlayback = Media === window.ManagedMediaSource;
            state.streamUrl = URL.createObjectURL(media);
            var full = await playVoiceStream(player, media, state.streamUrl, response.body, abort.signal, started);
            if (current()) mediaUrls[key] = URL.createObjectURL(full);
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
        if (current()) { this.stopPlaying(); this.notify('放不出来：' + error.message); }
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

    // ---- 语音收藏: voice messages she keeps, hers or its (a call's too); never cleared out to make room ----
    // A voice that is all there: not one still being said.
    keepable(line) {
      return Boolean(line && line.voice && line.voice.key && !line.voice.live && !line.pending);
    },
    // Keeps or lets go of a voice. Its answer, or its error, only for the resident it was asked for: null when the
    // page has switched since (even back again), so nothing of it reaches this one.
    async keptWrite(id, on) {
      var turn = keptTurn;
      var resident = this.resident;
      var write = this.api('/web/voice/keep', { method: 'POST', body: { id: id, on: on } });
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
    async toggleKept(line) {
      if (!this.keepable(line) || this.keeping) return;
      var on = !line.kept;
      var turn = keptTurn;
      this.keeping = line.id;
      try {
        var result = await this.keptWrite(line.id, on);
        if (!result) return;
        line.kept = on || undefined;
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
        var line = this.lines.find(function (line) { return line.id === item.id; });
        if (line) line.kept = undefined;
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
