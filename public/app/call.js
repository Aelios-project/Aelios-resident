function freshCallUi() {
  return { minimized: false, muted: false, mode: 'handsfree', bargeIn: false, pttHeld: false,
    seconds: 0, userCaption: '', aiCaption: '', statusHint: '', micLevel: 0, speakerLevel: 0,
    showCaptions: true, realtimeOn: false, audioBlocked: false, slowThinkingHint: false, settingsBusy: false };
}

function callReply(turnId, known, expectId) {
  return { turnId: turnId, known: known, expectId: expectId, requestId: '', text: '', tools: [],
    clips: new Map(), nextClip: 0, finalClipCount: null, ended: false, quietSince: 0 };
}

function callToolLabel(name) {
  if (!name) return '';
  if (name.startsWith('memory_') || name === 'find') return '在翻记忆…';
  if (name === 'web_search' || name === 'web_fetch') return '在查资料…';
  if (name === 'cloud_task') return '在安排事情…';
  return '在处理你说的事…';
}

function callSetting(config, key) {
  var field = config?.fields?.find(function (item) { return item.key === key; });
  return (field?.value || field?.fromWorker || '').toLowerCase();
}

function residentCallPage(getEpoch) {
  var START_SECONDS = 0.16;
  var BARGE_SECONDS = 0.34;
  var MIN_SECONDS = 0.4;
  var MAX_SECONDS = 60;
  var PAUSE_MS = 900;
  var SMART_PAUSE_MS = 500;
  var MAX_PAUSE_MS = 3000;
  var TAIL_MS = 300;
  var call = null;
  var opening = null;

  function current(page, candidate) {
    return opening === candidate && page.resident === candidate.resident && getEpoch() === candidate.epoch;
  }

  function microphoneEnabled(c, enabled) {
    for (var track of c.stream.getAudioTracks?.() || c.stream.getTracks()) track.enabled = enabled;
  }

  function resetSpeechStart(c) {
    c.preroll = [];
    c.loud = 0;
    c.bargeSamples = 0;
  }

  function activity(page, c, speaking) {
    if (c.speakingReported === speaking) return;
    c.speakingReported = speaking;
    void page.api('/web/call/timing', { method: 'POST', body: { callId: c.id, speaking: speaking } }).catch(function () {});
  }

  function closeContext(context) {
    if (context.state !== 'closed') void context.close().catch(function () {});
  }

  function stopTracks(stream) {
    stream?.getTracks().forEach(function (track) { track.stop(); });
  }

  function newUtterance(chunks, now, loudSamples, overlapped, threshold) {
    return { chunks: chunks, samples: chunks.reduce(function (sum, part) { return sum + part.length; }, 0),
      lastLoud: now, loudSamples: loudSamples, overlapped: overlapped, threshold: threshold, turnState: 'idle' };
  }

  return {
    calling: null,
    callUi: freshCallUi(),
    callEpoch() { return getEpoch(); },
    callSseConnected() { return call?.sseConnected === true; },
    prepareCallAudio() {
      var Context = window.AudioContext || window.webkitAudioContext;
      if (!Context || typeof Audio !== 'function') return null;
      var context;
      try {
        context = new Context();
        if (context.state === 'suspended') void context.resume().catch(function () {});
        if (this.ensureVoicePlayer()) return context;
      } catch (error) {}
      if (context) closeContext(context);
      return null;
    },
    async startCall(options) {
      var context = options?.context;
      if (opening || this.calling || this.recording || (this.incomingCallBusy && !context)) {
        if (context) closeContext(context);
        return false;
      }
      this.panel = '';
      if (!navigator.mediaDevices?.getUserMedia || !(context ||= this.prepareCallAudio())) {
        if (context) closeContext(context);
        this.notify('这个浏览器无法使用通话麦克风');
        return false;
      }
      var candidate = opening = { context: context, epoch: getEpoch(), resident: this.resident, abort: new AbortController() };
      var initialWait = options?.initialWait;
      var stream, mic, c;
      try {
        try {
          var config = await this.api('/web/config', { signal: candidate.abort.signal });
          if (current(this, candidate) && config?.voice) { this.config = config; this.fillDrafts(); }
        } catch (error) {}
        if (!current(this, candidate)) return false;
        var gap = this.config.voice?.gap;
        if (!initialWait && gap) {
          this.notify(gap === 'off' ? '它还不会说话，请先在设置里选一家声音服务' : '它的声音还差' + this.voiceGapLabel() + '，填好再打');
          return false;
        }
        stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        candidate.stream = stream;
        if (!current(this, candidate) || this.recording) return false;
        var page = this;
        mic = await openCallMic(context, stream, function (frame) { if (call === c) page.callHeard(frame); });
        if (!current(this, candidate) || this.recording) return false;

        this.stopPlaying();
        this.callUi = freshCallUi();
        this.callUi.bargeIn = this.config.voice?.callBargeIn === true;
        var effort = callSetting(this.config, 'CALL_THINKING_EFFORT');
        this.callUi.slowThinkingHint = (!effort || effort === 'same') && ['high', 'xhigh'].includes(callSetting(this.config, 'THINKING_EFFORT'));
        c = call = { id: crypto.randomUUID(), stream: stream, context: context, mic: mic, rate: context.sampleRate,
          phase: initialWait ? 'thinking' : 'listening', started: Date.now(), smartTurn: this.config.voice?.smartTurn === true,
          vad: createCallVad(), lastMeterAt: -Infinity, lastPlaybackEndAt: 0, cooldownUntil: 0, speakingReported: false,
          reply: initialWait ? callReply(null, initialWait.known, initialWait.messageId) : null,
          played: new Set(), ignoredTurns: new Set(), commitFrames: [], eventsAbort: new AbortController() };
        candidate.stream = null;
        opening = null;
        resetSpeechStart(c);
        var onState = c.onState = function () {
          if (call === c) page.callUi.audioBlocked = context.state !== 'running' || c.playbackBlocked === true;
        };
        context.addEventListener?.('statechange', onState);
        onState();
        this.setCallPlaybackListener({
          onStarted(key, turnId, index, firstStart) {
            if (call !== c) return;
            page.callUi.speakerLevel = 1;
            if (firstStart && /^[a-f0-9]{32}$/.test(key)) {
              void page.api('/web/call/timing', { method: 'POST', body: {
                callId: c.id, turnId: index === 0 ? turnId : undefined, key: key, playStartAt: Date.now()
              } }).catch(function () {});
            }
          },
          onQuiet() {
            if (call !== c) return;
            c.lastPlaybackEndAt = Date.now();
            page.callUi.speakerLevel = 0;
          },
          onEnded() {
            if (call !== c || c.utterance) return;
            if (c.lastPlaybackEndAt) c.cooldownUntil = c.lastPlaybackEndAt + 400;
            resetSpeechStart(c);
          },
          onBlocked() {
            c.playbackBlocked = true;
            onState();
          }
        });
        if (this.config.voice?.realtimeStt) {
          c.realtime = createRealtimeStt(this.api.bind(this), {
            commitTimeoutMs: 900,
            onPartial(text) { if (call === c && !page.callUi.muted) page.callUi.userCaption = text; },
            onReady(ready) { if (call === c) page.callUi.realtimeOn = ready; }
          });
          void c.realtime.connect();
        }
        c.keepAlive = createCallKeepAlive(this.identity, function () { if (call === c) page.endCall(); });
        playCallTone(context, 'connect');
        c.tick = setInterval(function () {
          var seconds = Math.floor((Date.now() - c.started) / 1000);
          if (page.callUi.seconds !== seconds) page.callUi.seconds = seconds;
          page.followCall();
        }, 100);
        this.setCallPhase(c.phase);
        void this.openCallEvents(c);
        this.poll(true);
        return true;
      } catch (error) {
        if (current(this, candidate) || (c && call === c)) {
          this.notify(!stream ? '没拿到麦克风，请在浏览器里允许这个网页使用麦克风' : '麦克风打开了，通话音频没有接上');
        }
        if (c && call === c) this.endCall(true);
        return false;
      } finally {
        if (opening === candidate) opening = null;
        if (!c) {
          mic?.close();
          stopTracks(candidate.stream);
          if (!candidate.closed) closeContext(context);
        }
      }
    },
    endCall(quiet) {
      if (opening) {
        var candidate = opening;
        opening = null;
        candidate.closed = true;
        candidate.abort.abort();
        stopTracks(candidate.stream);
        candidate.stream = null;
        closeContext(candidate.context);
      }
      var c = call;
      if (!c) return;
      call = null;
      clearInterval(c.tick);
      clearTimeout(c.eventsRetry);
      c.eventsAbort.abort();
      if (c.eventReader) void c.eventReader.cancel().catch(function () {});
      c.realtime?.close();
      c.utterance?.turnCheck?.abort();
      activity(this, c, false);
      c.mic.close();
      stopTracks(c.stream);
      c.keepAlive?.close();
      c.context.removeEventListener?.('statechange', c.onState);
      this.setCallPlaybackListener(null);
      if (this.isVoicePlaying()) this.stopPlaying();
      var tone = quiet || c.context.state === 'closed' ? 0 : playCallTone(c.context, 'end');
      if (tone) setTimeout(function () { closeContext(c.context); }, tone + 20); else closeContext(c.context);
      this.calling = null;
      this.callUi = freshCallUi();
      if (!quiet && this.authed) void this.refresh().catch(function () {});
    },
    setCallPhase(phase) {
      if (!call || (this.calling && call.phase === phase)) return;
      call.phase = phase;
      this.calling = { phase: phase };
    },
    callLabel() {
      if (this.callUi.muted) return '麦克风已静音';
      return { listening: '在听', hearing: '在听你说', thinking: '在想', speaking: '在说' }[this.calling?.phase] || '';
    },
    callClock() {
      var seconds = this.callUi.seconds;
      return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    },

    // Only the current call and turn can wake the player. Chat history catches up independently.
    async openCallEvents(c) {
      var reader;
      var retry = false;
      try {
        var response = await this.api('/web/call/events?callId=' + encodeURIComponent(c.id), { stream: true, signal: c.eventsAbort.signal });
        if (call !== c || !response?.body?.getReader) return;
        var type = response.headers?.get('content-type');
        if (type && !type.startsWith('text/event-stream')) return;
        reader = c.eventReader = response.body.getReader();
        retry = true;
        var decoder = new TextDecoder();
        var buffer = '';
        while (call === c) {
          var part = await reader.read();
          if (part.done || call !== c) break;
          buffer += decoder.decode(part.value, { stream: true });
          var end;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            var data = buffer.slice(0, end).split('\n').find(function (line) { return line.startsWith('data: '); });
            buffer = buffer.slice(end + 2);
            if (!data) continue;
            var event;
            try { event = JSON.parse(data.slice(6)); } catch (error) { continue; }
            this.takeCallEvent(c, event);
          }
          if (buffer.length > 64 * 1024) break;
        }
      } catch (error) {
        retry = retry || (!error.moved && (!error.status || error.status >= 500));
      } finally {
        if (reader) {
          c.eventReader = null;
          void reader.cancel().catch(function () {});
          reader.releaseLock();
        }
        if (call === c) {
          c.sseConnected = false;
          if (retry) {
            this.poll(true);
            var page = this;
            c.eventsRetry = setTimeout(function () { if (call === c) void page.openCallEvents(c); }, 1500);
          }
        }
      }
    },
    takeCallEvent(c, event) {
      if (call !== c || event?.callId !== c.id) return;
      if (event.type === 'ready') { c.sseConnected = true; this.poll(true); return; }
      var reply = c.reply;
      if (!reply?.turnId || event.turnId !== reply.turnId || c.ignoredTurns.has(event.turnId) || reply.ended) return;
      switch (event.type) {
        case 'turn_start':
          reply.requestId = event.requestId;
          break;
        case 'text':
          if (typeof event.delta !== 'string') break;
          reply.text = (reply.text + event.delta).slice(0, 8000);
          this.callUi.aiCaption = stripVoiceTags(reply.text).slice(-360);
          break;
        case 'tool': {
          if (typeof event.name !== 'string') break;
          var index = reply.tools.indexOf(event.name);
          if (event.state === 'start') reply.tools.push(event.name);
          else if (index >= 0) reply.tools.splice(index, 1);
          this.callUi.statusHint = callToolLabel(reply.tools.at(-1));
          break;
        }
        case 'clip':
          if (Number.isInteger(event.index) && event.index >= 0 && event.index < 12 && typeof event.key === 'string') {
            reply.clips.set(event.index, event.key);
            this.flushCallClips(c);
          }
          break;
        case 'turn_end':
          reply.ended = true;
          this.callUi.statusHint = '';
          if (!event.hasVoice) {
            this.finishCallClips(reply.turnId, event.reason === 'stopped');
            c.reply = null;
            if (!c.utterance && !c.committing) this.setCallPhase(this.isVoicePlaying() ? 'speaking' : 'listening');
          } else {
            if (Array.isArray(event.parts) && event.parts.length && event.parts.every(function (key) { return typeof key === 'string'; })) {
              reply.finalClipCount = event.parts.length;
              for (var part = reply.nextClip; part < reply.finalClipCount; part++) reply.clips.set(part, event.parts[part]);
            }
            this.flushCallClips(c);
          }
          if (this.authed) void this.refresh().catch(function () {});
          break;
      }
    },
    flushCallClips(c) {
      var reply = c.reply;
      if (!reply?.turnId || c.utterance || c.committing) return;
      while (reply.clips.has(reply.nextClip)) {
        var index = reply.nextClip++;
        var key = reply.clips.get(index);
        reply.clips.delete(index);
        if (this.pushCallClip(reply.turnId, key)) continue;
        if (index !== 0 || c.played.has(key)) continue;
        c.played.add(key);
        this.setCallPhase('speaking');
        void this.play(key, null, { key: key, live: true, fromCallEvents: true }, reply.turnId);
      }
      // A terminal event without a playlist leaves history responsible for finding any missing clips.
      if (reply.finalClipCount !== null && reply.nextClip >= reply.finalClipCount) this.finishCallClips(reply.turnId);
    },

    callHeard(chunk, recordedAt) {
      var c = call;
      if (!c || c.reply?.expectId || this.callUi.muted || !chunk?.length) return;
      var now = recordedAt ?? Date.now();
      var manual = this.callUi.mode === 'ptt';
      if (manual && !this.callUi.pttHeld) return;
      if (c.committing) {
        if (!manual && c.commitFrames.length < Math.ceil(c.rate / chunk.length)) c.commitFrames.push({ chunk: chunk, at: now });
        return;
      }
      var over = this.isVoiceAudible();
      if (!manual && ((!this.callUi.bargeIn && (this.isVoicePlaying() || c.phase === 'speaking')) || now < c.cooldownUntil)) {
        resetSpeechStart(c);
        return;
      }
      var u = c.utterance;
      var sample = c.vad.measure(chunk, Boolean(u), over);
      if (now - c.lastMeterAt >= 50) {
        c.lastMeterAt = now;
        this.callUi.micLevel = this.callUi.micLevel * 0.35 + sample.level * 0.65;
      }
      if (u) {
        u.chunks.push(chunk);
        u.samples += chunk.length;
        c.realtime?.push(chunk, c.rate);
        if (sample.loud || manual) {
          u.lastLoud = now;
          u.loudSamples += chunk.length;
          u.overlapped ||= over;
          u.turnCheck?.abort();
          u.turnCheck = null;
          u.turnState = 'idle';
        }
        if (u.samples / c.rate >= MAX_SECONDS) { void this.sendCallUtterance({ immediate: manual }); return; }
        if (manual) return;
        var silence = now - u.lastLoud;
        var partial = c.realtime?.getPartial() || '';
        var smart = c.smartTurn && u.loudSamples / c.rate >= MIN_SECONDS;
        if (silence >= 650 && u.turnState !== 'hold' && looksCompleteUtterance(partial)) {
          void this.sendCallUtterance({ immediate: true });
        } else if (silence >= MAX_PAUSE_MS || (silence >= PAUSE_MS && (!smart || u.turnState === 'fallback') && (!looksHesitating(partial) || silence >= 1250))) {
          void this.sendCallUtterance();
        } else if (smart && u.turnState === 'idle' && silence >= SMART_PAUSE_MS) {
          void this.checkSmartTurn(c, u, chunk.length);
        }
        return;
      }
      if (over !== Boolean(c.bargeSamples) && c.loud) c.loud = 0;
      c.loud = (over ? sample.bargeLoud : sample.loud) ? c.loud + 1 : 0;
      c.bargeSamples = over && c.loud ? c.bargeSamples + chunk.length : 0;
      c.preroll.push(chunk);
      if (c.preroll.length > Math.ceil(c.rate * 0.4 / chunk.length)) c.preroll.shift();
      if (over ? c.bargeSamples / c.rate < BARGE_SECONDS : c.loud * chunk.length / c.rate < START_SECONDS) return;
      var loudSamples = c.loud * chunk.length;
      var chunks = over ? c.preroll.slice(-c.loud) : c.preroll;
      var overlapped = over || (c.lastPlaybackEndAt > 0 && now - c.lastPlaybackEndAt <= TAIL_MS);
      if (this.isVoicePlaying()) this.interruptCall(true);
      resetSpeechStart(c);
      c.utterance = newUtterance(chunks, now, loudSamples, overlapped, sample.threshold);
      this.callUi.userCaption = '';
      if (c.reply) activity(this, c, true);
      for (var part of chunks) c.realtime?.push(part, c.rate);
      this.setCallPhase('hearing');
    },
    async checkSmartTurn(c, u, frameSamples) {
      u.turnState = 'checking';
      var check = u.turnCheck = new AbortController();
      var audio = encodeWav(u.chunks.slice(-Math.floor(8 * c.rate / frameSamples)), c.rate, 16000);
      var timeout;
      var result;
      try {
        result = await Promise.race([
          this.api('/web/call/turn', { method: 'POST', body: { data: base64Of(audio) }, signal: check.signal }),
          new Promise(function (resolve) { timeout = setTimeout(function () { resolve(null); check.abort(); }, 1200); })
        ]);
      } catch (error) {} finally { clearTimeout(timeout); }
      if (call !== c || c.utterance !== u || u.turnCheck !== check) return;
      u.turnCheck = null;
      u.turnState = result?.complete === false ? 'hold' : 'fallback';
      if (result?.complete === true) void this.sendCallUtterance({ immediate: true });
      else if (u.turnState === 'fallback' && Date.now() - u.lastLoud >= PAUSE_MS && !looksHesitating(c.realtime?.getPartial() || '')) {
        void this.sendCallUtterance();
      }
    },
    discardCallUtterance(c) {
      var u = c.utterance;
      c.utterance = null;
      u?.turnCheck?.abort();
      if (u?.chunks.length) c.realtime?.discard();
      activity(this, c, false);
      resetSpeechStart(c);
      this.callUi.userCaption = '';
      this.setCallPhase(this.isVoicePlaying() ? 'speaking' : c.reply ? 'thinking' : 'listening');
      this.flushCallClips(c);
    },
    async sendCallUtterance(options) {
      var c = call;
      var u = c?.utterance;
      if (!u) return;
      var manual = this.callUi.mode === 'ptt';
      var partial = c.realtime?.getPartial() || '';
      var minimum = manual ? 0.12 : /[\p{L}\p{N}]/u.test(partial) ? 0.18 : MIN_SECONDS;
      if (u.loudSamples / c.rate < minimum) { this.discardCallUtterance(c); return; }
      c.utterance = null;
      u.turnCheck?.abort();
      c.committing = true;
      this.setCallPhase('thinking');
      var timing = { callId: c.id, turnId: crypto.randomUUID(), vadEndAt: Date.now(), lastSpeechAt: u.lastLoud, overlapped: u.overlapped };
      var commit = c.realtime?.commit();
      var chunks = manual ? u.chunks : trimSilenceChunks(u.chunks, c.rate, u.threshold);
      var wav = encodeWav(chunks, c.rate, 16000);
      var transcript = commit ? await commit : null;
      if (call !== c) return;
      c.committing = false;
      if (transcript) timing.sttDoneAt = Date.now();
      if (options?.immediate || (transcript && looksCompleteUtterance(transcript))) timing.immediate = true;
      if (transcript) this.callUi.userCaption = transcript;
      this.callUi.aiCaption = '';
      this.callUi.statusHint = '';
      var url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
      var seconds = (wav.byteLength - 44) / 32000;
      var previous = c.reply;
      var reply = c.reply = callReply(timing.turnId, new Set(this.lines.map(function (line) { return line.id; })));
      c.speakingReported = false;
      var pending = this.send({ voice: { data: base64Of(wav), transcript: transcript, sttMode: transcript ? 'realtime' : 'batch' },
        call: true, callTiming: timing }, { voice: { url: url, seconds: seconds } });
      var buffered = c.commitFrames;
      c.commitFrames = [];
      for (var frame of buffered) this.callHeard(frame.chunk, frame.at);
      var result = await pending;
      if (result?.status) URL.revokeObjectURL(url);
      if (call === c && c.reply === reply && result?.status === 'echo_dropped') {
        c.reply = previous?.turnId ? previous : null;
        if (!c.utterance && !c.committing) {
          if (c.reply) {
            c.speakingReported = true;
            activity(this, c, false);
          }
          this.setCallPhase(this.isVoicePlaying() ? 'speaking' : c.reply ? 'thinking' : 'listening');
          this.flushCallClips(c);
        }
      }
    },
    // This also handles incoming calls and browsers that cannot keep an event stream open.
    followCall() {
      var c = call;
      if (!c || c.utterance || c.committing) return;
      if (c.phase === 'speaking') {
        if (this.isVoicePlaying()) return;
        this.setCallPhase(c.reply ? 'thinking' : 'listening');
      }
      var reply = c.reply;
      if (c.phase !== 'thinking' || !reply) return;
      this.flushCallClips(c);
      if (c.phase === 'speaking') return;
      var replies = this.lines.filter(function (line) {
        if (line.role !== 'assistant' || line.kind !== 'chat' || c.ignoredTurns.has(line.callTurnId)) return false;
        return reply.expectId ? line.id === reply.expectId
          : !reply.known.has(line.id) && (!reply.turnId || line.callTurnId === reply.turnId);
      });
      var caption = replies.at(-1)?.text;
      if (caption && !c.sseConnected) this.callUi.aiCaption = stripVoiceTags(caption).slice(-360);
      var user = reply.turnId && this.lines.find(function (line) { return line.role === 'user' && line.callTurnId === reply.turnId; });
      if (user?.text && user.text !== this.callUi.userCaption) this.callUi.userCaption = user.text;
      var spoken = replies.find(function (line) { return line.voice?.key && !c.played.has(line.voice.key); });
      if (spoken) {
        c.played.add(spoken.voice.key);
        if (reply.expectId === spoken.id) c.reply = null;
        this.setCallPhase('speaking');
        void this.play(spoken.voice.key, null, spoken.voice, spoken.callTurnId);
        return;
      }
      if (replies.some(function (line) { return line.voicePending; }) || this.replying() || this.outbox.some(function (item) { return item.state === 'sending'; })) {
        reply.quietSince = 0;
        return;
      }
      if (!reply.quietSince) reply.quietSince = Date.now();
      var noVoice = replies.length && !replies.some(function (line) { return line.voice?.key; });
      if ((noVoice || reply.expectId) && Date.now() - reply.quietSince < 4000) return;
      if (noVoice) this.callUi.statusHint = '这句可以回聊天里看';
      c.reply = null;
      this.setCallPhase('listening');
    },
    interruptCall(fromVoice) {
      var c = call;
      if (!c) return;
      var reply = c.reply;
      var requestId = reply?.requestId;
      var polled = this.chatTurn?.requestId;
      if (!requestId && reply?.turnId && polled && this.lines.some(function (line) {
        return line.callTurnId === reply.turnId && line.id === 'live_' + polled;
      })) requestId = polled;
      if (reply?.turnId) {
        if (c.ignoredTurns.size >= 20) c.ignoredTurns.delete(c.ignoredTurns.values().next().value);
        c.ignoredTurns.add(reply.turnId);
      }
      c.reply = null;
      this.callUi.aiCaption = '';
      this.callUi.statusHint = '';
      this.fadeStopPlaying(fromVoice ? 45 : 60);
      if (requestId) void this.api('/web/stop', { method: 'POST', body: { requestId: requestId } }).catch(function () {});
      c.cooldownUntil = 0;
      if (!fromVoice) this.setCallPhase('listening');
    },
    toggleCallMute() {
      var c = call;
      if (!c) return;
      this.callUi.muted = !this.callUi.muted;
      this.callUi.pttHeld = false;
      this.callUi.micLevel = 0;
      c.commitFrames = [];
      microphoneEnabled(c, !this.callUi.muted && this.callUi.mode === 'handsfree');
      if (this.callUi.muted && c.utterance) this.discardCallUtterance(c);
      resetSpeechStart(c);
    },
    async saveCallSetting(key, value) {
      var c = call;
      if (!c || this.callUi.settingsBusy) return null;
      this.callUi.settingsBusy = true;
      try {
        var config = await this.api('/web/config', { method: 'POST', body: { key: key, text: value } });
        if (call !== c || !config?.voice) return null;
        this.config = config;
        this.configDraft[key] = value;
        return config;
      } catch (error) {
        if (call === c) this.notify(error.message);
        return null;
      } finally { if (call === c) this.callUi.settingsBusy = false; }
    },
    async toggleCallBargeIn() {
      var c = call;
      var config = await this.saveCallSetting('CALL_BARGE_IN', this.callUi.bargeIn ? 'off' : 'on');
      if (call === c && config) this.callUi.bargeIn = config.voice.callBargeIn === true;
    },
    async applyFastCallThinking() {
      var c = call;
      var config = await this.saveCallSetting('CALL_THINKING_EFFORT', 'low');
      if (call === c && config) this.callUi.slowThinkingHint = false;
    },
    setCallMode(mode) {
      var c = call;
      if (!c || (mode !== 'ptt' && mode !== 'handsfree') || mode === this.callUi.mode) return;
      if (c.utterance) this.discardCallUtterance(c);
      this.callUi.mode = mode;
      this.callUi.pttHeld = false;
      this.callUi.micLevel = 0;
      c.commitFrames = [];
      c.vad.reset();
      resetSpeechStart(c);
      microphoneEnabled(c, mode === 'handsfree' && !this.callUi.muted);
    },
    pttStart() {
      var c = call;
      if (!c || c.reply?.expectId || c.committing || this.callUi.mode !== 'ptt' || this.callUi.muted || this.callUi.pttHeld) return;
      var overlapped = this.isVoiceAudible();
      if (this.isVoicePlaying()) this.interruptCall(true);
      this.callUi.pttHeld = true;
      this.callUi.userCaption = '';
      c.utterance = newUtterance([], Date.now(), 0, overlapped, 0);
      if (c.reply) activity(this, c, true);
      microphoneEnabled(c, true);
      playCallTone(c.context, 'ptt_on');
      this.setCallPhase('hearing');
    },
    pttEnd(send = true) {
      var c = call;
      if (!c || !this.callUi.pttHeld) return;
      this.callUi.pttHeld = false;
      this.callUi.micLevel = 0;
      microphoneEnabled(c, false);
      playCallTone(c.context, 'ptt_off');
      if (send) void this.sendCallUtterance({ immediate: true });
      else this.discardCallUtterance(c);
    },
    toggleCallMinimize() {
      if (!call) return;
      if (this.callUi.pttHeld) this.pttEnd(false);
      this.callUi.minimized = !this.callUi.minimized;
      if (this.callUi.minimized) {
        this.view = 'chat';
        this.fit();
        this.$nextTick?.(() => this.$refs.callExpand?.focus());
      } else this.panel = '';
    },
    keepCallFocus(event) {
      var buttons = [...event.currentTarget.querySelectorAll('button:not([disabled])')].filter(function (button) {
        return button.getClientRects().length > 0;
      });
      if (event.target !== (event.shiftKey ? buttons[0] : buttons.at(-1))) return;
      event.preventDefault();
      (event.shiftKey ? buttons.at(-1) : buttons[0]).focus();
    },
    toggleCallCaptions() { if (call) this.callUi.showCaptions = !this.callUi.showCaptions; },
    resumeCallAudio() {
      var c = call;
      if (!c) return;
      c.playbackBlocked = false;
      this.resumeVoicePlayback();
      if (c.context.state === 'running') c.onState();
      else void c.context.resume().then(c.onState, c.onState);
    }
  };
}
