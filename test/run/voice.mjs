import assert from "node:assert/strict";
import { MOCK, sleep, log, sent, post, web, waitForSends, step } from "./helpers.mjs";

export async function voice() {
  await fetch(`${MOCK}/__reset`);
  const KEY = "test-web-key";
  const set = async (settings) => {
    for (const [key, text] of Object.entries(settings)) {
      const response = await web("/web/config", KEY, { key, text });
      assert.equal(response.status, 200, `${key}: ${await response.clone().text()}`);
    }
  };
  const ofKind = async (kind) => (await log()).filter((e) => e.kind === kind);
  const voiceCalls = async () => ofKind("voice");
  const voicesSent = async () => ofKind("tg.sendVoice");
  const ask = async (text) => {
    const before = (await sent()).length;
    await post(text);
    return (await waitForSends(before, 1)).join("\n");
  };
  // Settle: a reply that is a voice message shows up as sendVoice, not sendMessage.
  const waitForVoices = async (before, count, timeoutMs = 20000) => {
    const start = Date.now();
    for (;;) {
      const all = await voicesSent();
      if (all.length >= before + count) return all.slice(before);
      if (Date.now() - start > timeoutMs) throw new Error(`timed out: wanted ${count} voice messages, have ${all.length - before}`);
      await sleep(200);
    }
  };
  await set({ VOICE_BASE_URL: `${MOCK}/voice`, VOICE_API_KEY: "test-voice-key" });
  // Every voice message it sends shows on the web page too, with the reply it says, playable from /web/media.
  const webVoiceOfLastReply = async () => {
    for (let i = 0; i < 40; i += 1) {
      const lines = (await (await web("/web/messages", KEY)).json()).data;
      const reply = lines.findLast((line) => line.role === "assistant" && line.kind === "chat");
      if (reply?.voice?.key) return reply.voice;
      await sleep(250);
    }
    return null;
  };
  const playsOnWeb = async (voice) => {
    assert.ok(voice && /^[0-9a-f]{32}$/.test(voice.key), "the web page shows the voice with its reply");
    const audio = await web(`/web/media?key=${voice.key}`, KEY);
    assert.equal(audio.status, 200);
    assert.equal(audio.headers.get("content-type"), "audio/mpeg");
  };

  await step("with no voice provider, a voice message she sends still reaches the model (here: not heard, no AI binding), and nothing about sending voice is added", async () => {
    const before = (await sent()).length;
    await post("", { voice: "voice-a" });
    const out = await waitForSends(before, 2);
    assert.match(out[0], /^收到：\[\d\d-\d\d 周. \d\d:\d\d\] \[voice 0:03, could not be heard\]$/);
    assert.equal((await voicesSent()).length, 0);
    assert.equal(await ask("语音工具有哪些"), "工具:没有；提示:没有");
  });

  await step("ElevenLabs picked without a voice: /status says what is missing, and still no tool", async () => {
    await set({ VOICE_PROVIDER: "elevenlabs" });
    assert.equal(await ask("语音工具有哪些"), "工具:没有；提示:没有");
    const status = await ask("/status");
    assert.match(status, /语音：收到的用 ElevenLabs Scribe（不行就 Whisper） 听；发语音还差 VOICE_ID/);
  });

  await step("with ElevenLabs set up, her voice message is heard by Scribe and answered with a voice message", async () => {
    await set({ VOICE_ID: "voice-123" });
    const before = (await sent()).length;
    const voices = (await voicesSent()).length;
    await post("", { voice: "voice-b" });
    const [voice] = await waitForVoices(voices, 1);
    await sleep(1500);
    assert.equal((await sent()).length, before, "the reply is the voice message only");
    assert.equal(voice.body.chat_id, "42");
    assert.equal(voice.body.duration, "1");
    assert.deepEqual([voice.body.voice.type, voice.body.voice.head.slice(0, 3)], ["audio/mpeg", "ID3"]);
    const [stt, tts] = (await voiceCalls()).slice(-2);
    assert.equal(stt.endpoint, "v1/speech-to-text");
    assert.equal(stt.headers["xi-api-key"], "test-voice-key");
    assert.equal(stt.body.model_id, "scribe_v2");
    assert.equal(tts.endpoint, "v1/text-to-speech/voice-123");
    assert.equal(tts.query, "?output_format=mp3_44100_128");
    assert.equal(tts.body.model_id, "eleven_v4");
    assert.match(tts.body.text, /今天好累呀/);
    assert.ok(!/这是第二个气泡。\n\n/.test(tts.body.text), "said as one message");
    assert.ok((await ofKind("tg.sendChatAction")).some((e) => e.body.action === "record_voice"), "shows recording");
    await playsOnWeb(await webVoiceOfLastReply());
    assert.equal((await voiceCalls()).filter((call) => call.endpoint.startsWith("v1/text-to-speech")).length, 1, "said once, for both");
  });

  await step("in mirror mode a typed message is answered in text", async () => {
    const voices = (await voicesSent()).length;
    const out = await ask("打字的");
    assert.match(out, /打字的/);
    await sleep(1000);
    assert.equal((await voicesSent()).length, voices);
  });

  await step("the model is given send_voice and ElevenLabs v4's square-bracket tags; it sends one, and writes nothing after", async () => {
    assert.equal(await ask("语音工具有哪些"), "工具:text；提示:[laughs]");
    const before = (await sent()).length;
    const voices = (await voicesSent()).length;
    await post("发条语音");
    await waitForVoices(voices, 1);
    await sleep(2000);
    assert.equal((await sent()).length, before, "no '我好像没说出话来' after it");
    assert.equal((await voiceCalls()).at(-1).body.text, "晚安呀，[laughs] 早点睡。");
    await playsOnWeb(await webVoiceOfLastReply());
  });

  await step("four send_voice calls in one turn are four voice messages on the web page, each with its own translation", async () => {
    const voices = (await voicesSent()).length;
    await post("发四条语音");
    await waitForVoices(voices, 4);
    let reply = null;
    for (let i = 0; i < 40; i += 1) {
      const lines = (await (await web("/web/messages", KEY)).json()).data;
      reply = lines.findLast((line) => line.role === "assistant" && line.kind === "chat");
      if (reply?.voices?.length === 4) break;
      await sleep(250);
    }
    assert.ok(reply?.voices?.length === 4, JSON.stringify(reply));
    assert.deepEqual(reply.voices.map((voice) => voice.text), ["第 1 条：こんにちは", "第 2 条：こんにちは", "第 3 条：こんにちは", "第 4 条：こんにちは"]);
    assert.equal(new Set(reply.voices.map((voice) => voice.key)).size, 4, "each voice keeps its own audio");
    for (const voice of reply.voices) {
      const audio = await web(`/web/media?key=${voice.key}`, KEY);
      assert.equal(audio.status, 200);
      assert.equal(audio.headers.get("content-type"), "audio/mpeg");
    }
    const second = reply.voices[1];
    const translated = await web("/web/voice/translate", KEY, { id: reply.id, key: second.key });
    assert.equal(translated.status, 200, await translated.clone().text());
    const { translation } = await translated.json();
    assert.match(translation, /^中文：第 2 条：こんにちは/);
    const again = (await (await web("/web/messages", KEY)).json()).data.find((line) => line.id === reply.id);
    assert.equal(again.voices[1].translation, translation, "the translation is cached with the voice");
    const kept = await web("/web/voice/keep", KEY, { id: reply.id, key: second.key });
    assert.equal(kept.status, 200, await kept.clone().text());
    const withKept = (await (await web("/web/messages", KEY)).json()).data.find((line) => line.id === reply.id);
    assert.deepEqual(withKept.voices.map((voice) => Boolean(voice.kept)), [false, true, false, false], "only the starred voice is kept");
    assert.deepEqual((await (await web("/web/voice/kept", KEY)).json()).voices.map((voice) => voice.id), [`${reply.id}#${second.key}`]);
    assert.deepEqual((await (await web("/web/voice/keep", KEY, { id: reply.id, key: second.key, on: false })).json()), { kept: false });
    const unkept = (await (await web("/web/messages", KEY)).json()).data.find((line) => line.id === reply.id);
    assert.equal(unkept.voices[1].kept, undefined);

    // With a small model for web_fetch it translates there (no Workers AI binding here, so the one above went to
    // the work model): one auxiliary call through Aelios, and the page's next look carries the translation.
    await set({ WEB_FETCH_MODEL: "openai/gpt-4.1-mini" });
    try {
      const { rev } = await (await web("/web/messages", KEY)).json();
      const third = reply.voices[2];
      const small = await web("/web/voice/translate", KEY, { id: reply.id, key: third.key });
      assert.equal(small.status, 200, await small.clone().text());
      assert.equal((await small.json()).translation, "Aelios（openai/gpt-4.1-mini）收到：第 3 条：こんにちは");
      const call = (await ofKind("aelios.chat")).findLast((entry) => entry.body.model === "openai/gpt-4.1-mini");
      assert.equal(call?.purpose, "auxiliary");
      assert.match(call.body.messages[0].content, /^You are a translator\./);
      const look = await (await web(`/web/messages?since=${encodeURIComponent(rev)}`, KEY)).json();
      assert.ok(!look.same, "a new translation is news to the page");
      assert.equal(look.data.find((line) => line.id === reply.id).voices[2].translation, "Aelios（openai/gpt-4.1-mini）收到：第 3 条：こんにちは");
    } finally {
      await set({ WEB_FETCH_MODEL: "" });
    }
  });

  await step("a voice recorded on the web page can be translated and keeps the translation", async () => {
    const n = 16000;
    const b = Buffer.alloc(44 + n * 2);
    b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12);
    b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24);
    b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
    const said = await web("/web/say", KEY, { voice: { data: b.toString("base64") } });
    assert.equal(said.status, 200, await said.clone().text());
    const lines = (await (await web("/web/messages", KEY)).json()).data;
    const mine = lines.findLast((line) => line.role === "user" && line.voice?.key);
    assert.ok(mine?.voice?.key, JSON.stringify(mine));
    const translated = await web("/web/voice/translate", KEY, { id: mine.id, key: mine.voice.key });
    assert.equal(translated.status, 200, await translated.clone().text());
    const { translation } = await translated.json();
    assert.match(translation, /^中文：/);
    const again = (await (await web("/web/messages", KEY)).json()).data.find((line) => line.id === mine.id);
    assert.equal(again.voice.translation, translation);
  });

  await step("an older ElevenLabs model reads no tags, so none are taught", async () => {
    await set({ VOICE_MODEL: "eleven_multilingual_v2" });
    assert.equal(await ask("语音工具有哪些"), "工具:text；提示:没有标记");
    await set({ VOICE_MODEL: "" });
  });

  await step("OpenRouter with a Gemini voice: angle-bracket marks and a style; always mode speaks every reply in OpenAI's format", async () => {
    await set({ VOICE_PROVIDER: "openrouter", VOICE_API_KEY: "test-openrouter-key", VOICE_ID: "" });
    assert.match(await ask("/status"), /发语音还差 VOICE_MODEL/);
    await set({ VOICE_MODEL: "google/gemini-3.8-flash-tts", VOICE_ID: "Kore" });
    assert.equal(await ask("语音工具有哪些"), "工具:text|style；提示:<laugh>");
    await set({ VOICE_REPLY: "always" });
    let voices = (await voicesSent()).length;
    await post("语音工具有哪些");
    await waitForVoices(voices, 1);
    assert.equal((await voiceCalls()).at(-1).body.input, "工具:没有；提示:<laugh>", "every reply is a voice message, so no send_voice");
    voices = (await voicesSent()).length;
    await post("你好呀");
    await waitForVoices(voices, 1);
    const call = (await voiceCalls()).at(-1);
    assert.equal(call.endpoint, "v1/audio/speech");
    assert.equal(call.headers.authorization, "Bearer test-openrouter-key");
    assert.deepEqual([call.body.model, call.body.voice, call.body.response_format], ["google/gemini-3.8-flash-tts", "Kore", "mp3"]);
    assert.match(call.body.input, /你好呀/);
  });

  await step("when the voice cannot be made, the reply goes out as text and /status says why", async () => {
    const before = (await sent()).length;
    await post("炸了");
    const out = await waitForSends(before, 2);
    assert.match(out[0], /炸了/);
    assert.match(await ask("/status"), /那条没发出去：OpenRouter 500/);
  });

  await step("a reply with a link is said, then the link follows as text without the marks", async () => {
    const before = (await sent()).length;
    const voices = (await voicesSent()).length;
    await post("带链接");
    await waitForVoices(voices, 1);
    const [text] = await waitForSends(before, 1);
    // MarkdownV2 makes it a link, so the address shows twice in the raw text.
    assert.match(text, /^你看这个 \[?https:\/\/example\.com\/a.* 好不好$/);
    assert.ok(!text.includes("laugh"), text);
    assert.equal((await voiceCalls()).at(-1).body.input, "你看这个 <laugh> 好不好");
  });

  await step("switching voice providers restores each voice, model and private key without sending the previous profile", async () => {
    const readConfig = async () => {
      const data = await (await web("/web/config", KEY)).json();
      const fields = Object.fromEntries(data.fields.map(field => [field.key, field]));
      assert.equal(fields.VOICE_API_KEY.value, "");
      assert.equal(fields.VOICE_API_KEY.fromWorker, "");
      for (const key of ["test-voice-key", "test-openrouter-key", "test-cartesia-key"]) {
        assert.ok(!JSON.stringify(data).includes(key), "settings responses never return voice keys");
      }
      return { voice: data.voice, fields };
    };
    const speak = async () => {
      const before = (await voicesSent()).length;
      await post("发条语音");
      await waitForVoices(before, 1);
      return (await voiceCalls()).at(-1);
    };

    await set({ VOICE_PROVIDER: "elevenlabs", VOICE_MODEL: "eleven_v3", VOICE_REPLY: "tool" });
    const eleven = (await readConfig()).fields;
    assert.deepEqual([eleven.VOICE_ID.value, eleven.VOICE_MODEL.value, eleven.VOICE_API_KEY.saved], ["voice-123", "eleven_v3", true]);
    await set({ VOICE_PROVIDER: "cartesia" });
    const empty = await readConfig();
    assert.deepEqual([empty.fields.VOICE_ID.value, empty.fields.VOICE_MODEL.value, empty.fields.VOICE_API_KEY.saved], ["", "", false]);
    assert.equal(empty.voice.gap, "VOICE_API_KEY");
    const before = (await voiceCalls()).length;
    assert.match(await ask("/status"), /发语音还差 VOICE_API_KEY/);
    assert.equal(await ask("语音工具有哪些"), "工具:没有；提示:没有");
    const lines = (await (await web("/web/messages", KEY)).json()).data;
    const reply = lines.findLast(line => line.role === "assistant" && !line.voice);
    assert.equal((await web("/web/speak", KEY, { id: reply.id })).status, 400);
    assert.equal((await voiceCalls()).length, before, "an empty profile sends no TTS request");

    await set({ VOICE_ID: "cart-voice", VOICE_MODEL: "sonic-3.5", VOICE_API_KEY: "test-cartesia-key" });
    const cartesia = await speak();
    assert.equal(cartesia.endpoint, "tts/bytes");
    assert.deepEqual([cartesia.body.voice.id, cartesia.body.model_id, cartesia.headers.authorization], ["cart-voice", "sonic-3.5", "Bearer test-cartesia-key"]);
    await set({ VOICE_PROVIDER: "elevenlabs" });
    const stale = await web("/web/config", KEY, { key: "VOICE_ID", text: "stale-id", provider: "cartesia" });
    assert.equal(stale.status, 400);
    assert.match((await stale.json()).error, /刷新设置页再保存/);
    const restored = (await readConfig()).fields;
    assert.deepEqual([restored.VOICE_ID.value, restored.VOICE_MODEL.value, restored.VOICE_API_KEY.saved], ["voice-123", "eleven_v3", true]);
    const call = await speak();
    assert.deepEqual([call.endpoint, call.body.model_id, call.headers["xi-api-key"]], ["v1/text-to-speech/voice-123", "eleven_v3", "test-voice-key"]);
    await set({ VOICE_PROVIDER: "cartesia" });
    assert.equal((await readConfig()).fields.VOICE_ID.value, "cart-voice");
  });

  await step("Cartesia: its own request, sonic-3.6 by default, the language read from the words, its own tags", async () => {
    await set({ VOICE_PROVIDER: "cartesia", VOICE_MODEL: "", VOICE_ID: "cart-voice", VOICE_REPLY: "tool" });
    assert.equal(await ask("语音工具有哪些"), "工具:text；提示:[laughter]");
    const voices = (await voicesSent()).length;
    await post("发条语音");
    await waitForVoices(voices, 1);
    const call = (await voiceCalls()).at(-1);
    assert.equal(call.endpoint, "tts/bytes");
    assert.equal(call.headers["cartesia-version"], "2026-08-14");
    assert.equal(call.headers.authorization, "Bearer test-cartesia-key");
    assert.deepEqual(call.body.voice, { mode: "id", id: "cart-voice" });
    assert.deepEqual([call.body.model_id, call.body.language, call.body.output_format.container], ["sonic-3.6", "zh", "mp3"]);
  });

  await step("the web page shows her voice messages as a voice bubble with their length and what was heard", async () => {
    const lines = (await (await web("/web/messages", KEY)).json()).data;
    const theirs = lines.filter((line) => line.role === "user" && line.voice);
    assert.ok(theirs.some((line) => line.voice.seconds === 3 && line.text === "今天好累呀" && !line.voice.missed), JSON.stringify(theirs.slice(-6)));
    assert.ok(theirs.some((line) => line.voice.seconds === 3 && line.voice.missed));
    assert.ok(!JSON.stringify(theirs).includes("🎤"), "the mark the model reads is not shown");
  });

  await set({ VOICE_API_KEY: "", VOICE_MODEL: "", VOICE_ID: "", VOICE_PROVIDER: "", VOICE_REPLY: "", VOICE_BASE_URL: "" });
}
