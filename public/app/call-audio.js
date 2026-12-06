function callRms(samples) {
  var power = 0;
  for (var i = 0; i < samples.length; i++) power += samples[i] * samples[i];
  return Math.sqrt(power / Math.max(1, samples.length));
}

function createCallVad() {
  var noiseFloor = 0.004;
  return {
    measure(chunk, speaking, aiAudible) {
      var rms = callRms(chunk);
      var start = Math.max(0.018, noiseFloor * 2.6);
      var sustain = Math.max(0.012, noiseFloor * 1.8);
      var barge = Math.max(0.035, noiseFloor * 3.5);
      if (!speaking && !aiAudible && rms < start) {
        noiseFloor = Math.max(0.004, Math.min(0.028, noiseFloor * 0.95 + rms * 0.05));
      }
      return { rms: rms, level: Math.min(1, rms / 0.12), loud: rms >= (speaking ? sustain : start),
        bargeLoud: rms >= barge, threshold: sustain };
    },
    reset() { noiseFloor = 0.004; }
  };
}

async function openCallMic(context, stream, onFrame) {
  var input = context.createMediaStreamSource(stream);
  var node;
  if (context.audioWorklet && typeof AudioWorkletNode === 'function') {
    try {
      await context.audioWorklet.addModule('/call-mic-worklet.js');
      node = new AudioWorkletNode(context, 'resident-call-mic', { channelCount: 1 });
      node.port.onmessage = function (event) { onFrame(event.data); };
    } catch (error) {
      if (node) node.port.close();
      node = null;
    }
  }
  var frameSamples = node ? 1024 : 4096;
  function close() {
    if (node?.port) { node.port.onmessage = null; node.port.close(); }
    else if (node) node.onaudioprocess = null;
    try { input.disconnect(); node?.disconnect(); } catch (error) {}
  }
  try {
    if (!node) {
      node = context.createScriptProcessor(frameSamples, 1, 1);
      node.onaudioprocess = function (event) { onFrame(new Float32Array(event.inputBuffer.getChannelData(0))); };
    }
    input.connect(node);
    // The node has a silent output. A connected graph is needed to keep it processing.
    node.connect(context.destination);
    return { frameSamples: frameSamples, close: close };
  } catch (error) {
    close();
    throw error;
  }
}

function trimSilenceChunks(chunks, rate, threshold) {
  if (!chunks.length) return chunks;
  var padding = Math.ceil(rate * 0.15 / chunks[0].length);
  var first = 0;
  var last = chunks.length - 1;
  while (first < last && callRms(chunks[first]) < threshold) first++;
  if (callRms(chunks[first]) < threshold) return chunks;
  while (last > first && callRms(chunks[last]) < threshold) last--;
  return chunks.slice(Math.max(0, first - padding), last + padding + 1);
}

function stripVoiceTags(text) {
  return text.replace(/<pic-summary\b[^>]*>[\s\S]*?(?:<\/pic-summary>|$)/gi, '')
    .replace(/\[([^\]\n]+)\]\(https?:\/\/[^)\n]+\)/g, '$1')
    .replace(/\[sticker:[^\]\n]*(?:\]|$)|\[[a-z][a-z ,'-]*(?:\]|$)/gi, '')
    .replace(/<(?:#|\/?[a-z])[\w\s#\-\.="']*(?:\/?\s*>|$)/gi, '')
    .replace(/\((?:laughs|laughter|chuckles?|sighs|breath|sniffs|emm|gasps)\)/gi, '')
    .trim();
}

function looksHesitating(text) {
  var end = text.trim();
  return /[，、,…]$|(?:那个|就是|然后|但是|因为|所以|或者|嗯|呃)[。.!！?？]*$/.test(end);
}

function looksCompleteUtterance(text) {
  var end = text.trim().replace(/[”’」』）]+$/u, '');
  return !looksHesitating(end) && (/[。！？.!?]$/u.test(end) || (end.length >= 4 && /[吗呢吧呀啊啦了]$/u.test(end)));
}

function playCallTone(context, kind) {
  if (context.state !== 'running' || !context.createOscillator || !context.createGain) return 0;
  var notes = { connect: [440, 587], end: [587, 392], ptt_on: [520], ptt_off: [392] }[kind];
  var now = context.currentTime;
  var noteSeconds = 0.075;
  for (var i = 0; i < notes.length; i++) {
    var tone = context.createOscillator();
    var gain = context.createGain();
    var at = now + i * noteSeconds;
    tone.frequency.value = notes[i];
    gain.gain.setValueAtTime(0.001, at);
    gain.gain.exponentialRampToValueAtTime(0.04, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, at + noteSeconds);
    tone.connect(gain);
    gain.connect(context.destination);
    tone.onended = function (oscillator, envelope) {
      return function () { oscillator.disconnect(); envelope.disconnect(); };
    }(tone, gain);
    tone.start(at);
    tone.stop(at + noteSeconds);
  }
  return notes.length * noteSeconds * 1000;
}

function createCallKeepAlive(identity, onHangup) {
  var active = true;
  var acquiring = false;
  var wake;
  var media = navigator.mediaSession;
  var actions = ['hangup', 'pause'];
  var metadata = media?.metadata;
  var playbackState = media?.playbackState;
  async function holdScreen() {
    if (!active || document.hidden || acquiring || (wake && !wake.released) || !navigator.wakeLock?.request) return;
    acquiring = true;
    try {
      var lock = await navigator.wakeLock.request('screen');
      if (active) wake = lock; else await lock.release();
    } catch (error) {} finally { acquiring = false; }
  }
  void holdScreen();
  document.addEventListener?.('visibilitychange', holdScreen);
  if (media) {
    try {
      if (typeof MediaMetadata === 'function') media.metadata = new MediaMetadata({
        title: identity.name, artwork: identity.avatar ? [{ src: identity.avatar }] : []
      });
      media.playbackState = 'playing';
    } catch (error) {}
    for (var action of actions) {
      try { media.setActionHandler(action, onHangup); } catch (error) {}
    }
  }
  return {
    close() {
      active = false;
      document.removeEventListener?.('visibilitychange', holdScreen);
      if (wake && !wake.released) void wake.release().catch(function () {});
      if (!media) return;
      for (var action of actions) {
        try { media.setActionHandler(action, null); } catch (error) {}
      }
      try { media.metadata = metadata; media.playbackState = playbackState; } catch (error) {}
    }
  };
}
