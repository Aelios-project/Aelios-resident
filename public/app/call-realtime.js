// The browser talks to Scribe directly using a single-use token minted by the resident.
// Keep the WAV on the page for playback and batch transcription if any part of realtime fails.
function createRealtimeStt(api) {
  var MAX_QUEUE_BYTES = 64 * 1024;
  var socket = null;
  var connecting = false;
  var ready = false;
  var closed = false;
  var failed = false;
  var generation = 0;
  var queue = [];
  var queuedBytes = 0;
  var pending = null;
  var readyTimer;

  function settle(text) {
    if (!pending) return;
    clearTimeout(pending.timer);
    var resolve = pending.resolve;
    pending = null;
    resolve(text);
  }
  function disconnect() {
    generation++;
    clearTimeout(readyTimer);
    var link = socket;
    socket = null;
    ready = false;
    connecting = false;
    queue = [];
    queuedBytes = 0;
    settle(null);
    if (link) link.close();
  }
  function fail() {
    failed = true;
    disconnect();
  }
  function post(bytes, commit) {
    if (!ready || socket.bufferedAmount > MAX_QUEUE_BYTES) { fail(); return; }
    try {
      socket.send(JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: bytes ? base64Of(bytes) : '', sample_rate: 16000, commit: commit }));
    } catch (error) { fail(); }
  }
  async function connect() {
    if (closed || failed || ready || connecting || typeof WebSocket !== 'function') return;
    connecting = true;
    var attempt = ++generation;
    try {
      var token = await api('/web/voice/realtime-token', { method: 'POST' });
      if (attempt !== generation) return;
      if (!token || !token.token || !token.wsUrl) return fail();
      var url = new URL(token.wsUrl);
      url.searchParams.set('model_id', 'scribe_v2_realtime');
      url.searchParams.set('audio_format', 'pcm_16000');
      url.searchParams.set('commit_strategy', 'manual');
      url.searchParams.set('keepalive_interval_ms', '1000');
      url.searchParams.set('token', token.token);
      socket = new WebSocket(url.href);
      readyTimer = setTimeout(fail, 3500);
      socket.onmessage = function (event) {
        if (attempt !== generation) return;
        var packet;
        try { packet = JSON.parse(event.data); } catch (error) { return; }
        var type = packet && packet.message_type;
        if (type === 'session_started') {
          clearTimeout(readyTimer);
          connecting = false;
          ready = true;
          var buffered = queue;
          queue = [];
          queuedBytes = 0;
          for (var bytes of buffered) { if (!ready) break; post(bytes, false); }
          if (pending && ready) post(null, true);
        } else if (type === 'committed_transcript' || type === 'committed_transcript_with_timestamps') {
          settle(typeof packet.text === 'string' && packet.text.trim() || null);
        } else if (type !== 'partial_transcript' && type !== 'keepalive' && type !== 'pong') fail();
      };
      socket.onerror = socket.onclose = function () { if (attempt === generation) fail(); };
    } catch (error) { if (attempt === generation) fail(); }
  }
  return {
    connect: connect,
    push: function (chunk, rate) {
      if (closed || failed) return;
      var pcm = encodeWav([chunk], rate, 16000).subarray(44);
      if (ready) { post(pcm, false); return; }
      if (queuedBytes + pcm.length > MAX_QUEUE_BYTES) { fail(); return; }
      queue.push(pcm);
      queuedBytes += pcm.length;
      if (!connecting) void connect();
    },
    commit: function () {
      if (closed || failed || pending || (!ready && !connecting)) return Promise.resolve(null);
      return new Promise(function (resolve) {
        pending = { resolve: resolve, timer: setTimeout(fail, 1500) };
        if (ready) post(null, true);
      });
    },
    discard: function () { if (!closed && !failed) { disconnect(); void connect(); } },
    close: function () { closed = true; disconnect(); }
  };
}

function voiceStreamEvent(target, event, signal, start, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var timer;
    function finish(error) {
      clearTimeout(timer);
      target.removeEventListener(event, ready);
      target.removeEventListener('error', failed);
      signal.removeEventListener('abort', aborted);
      if (error) reject(error); else resolve();
    }
    function ready() { finish(); }
    function failed() { finish(new Error('浏览器读不了这段音频流')); }
    function aborted() { finish(signal.reason); }
    if (signal.aborted) return aborted();
    target.addEventListener(event, ready);
    target.addEventListener('error', failed);
    signal.addEventListener('abort', aborted, { once: true });
    if (timeoutMs) timer = setTimeout(failed, timeoutMs);
    try { start(); } catch (error) { finish(error); }
  });
}

// Keep feeding frames even if play() still needs more data before it can resolve.
async function playVoiceStream(player, media, url, body, signal, started) {
  await voiceStreamEvent(media, 'sourceopen', signal, function () { player.src = url; }, 1500);
  var buffer = media.addSourceBuffer('audio/mpeg');
  var reader = body.getReader();
  var parts = [];
  var playing;
  var playError;
  function cancel() { void reader.cancel().catch(function () {}); }
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      var next = await reader.read();
      if (playError) throw playError;
      signal.throwIfAborted();
      if (next.done) break;
      if (!next.value.byteLength) continue;
      await voiceStreamEvent(buffer, 'updateend', signal, function () { buffer.appendBuffer(next.value); });
      parts.push(next.value);
      if (!playing) {
        playing = player.play().then(started);
        void playing.catch(function (error) { playError = error; cancel(); });
      }
    }
    if (!playing) throw new Error('没有收到音频');
    media.endOfStream();
    await playing;
    return new Blob(parts, { type: 'audio/mpeg' });
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}
