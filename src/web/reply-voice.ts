import { audioTypeOf, mp3Seconds, SPEAK_MAX_CHARS, speakable, type Speak, type SpeakStream, type Spoken } from "../voice";
import { PicSummaryFilter } from "../pic-summaries";
import { LiveAudioStream } from "./live-audio";

export type VoiceClip = { key: string; seconds: number | null };
export type VoicePlayback = VoiceClip & { parts?: string[]; live?: true };

export function playbackOf(clips: VoiceClip[], live = false): VoicePlayback | null {
  const first = clips[0];
  if (!first) return null;
  return {
    key: first.key,
    seconds: clips.reduce((total, clip) => total + (clip.seconds ?? 0), 0) || null,
    ...(clips.length > 1 ? { parts: clips.map(clip => clip.key) } : {}),
    ...(live ? { live: true as const } : {})
  };
}

const CONCURRENCY = 2;
const MAX_SEGMENTS = 12;
// Treat URLs, Markdown links and voice/sticker marks as units, even if a delta ended inside one.
const BOUNDARY = /\[[^\]\n]*(?:\](?:\(https?:\/\/[^\s)]*(?:\)|$))?|$)|<[^>\n]*(?:>|$)|https?:\/\/[^\s]*|([。！？!?；;…]+[”’」』）)]*|\.+(?=\s)|\n+)|([，、,]|\s+)/gu;

// Audio tags ([gentle warm soft voice], [laughs]) and marks say nothing by themselves. ElevenLabs refuses a request
// that is only tags ("input_text_empty"), and on 2026-11-30 a reply that opened with a tag lost its whole voice.
const TAGS = /\[[^\]\n]*\]|<[^>\n]*>/g;
function hasWords(text: string): boolean {
  return /\S/.test(text.replace(TAGS, ""));
}

function splitAt(text: string, first: boolean, call: boolean): number {
  const minimum = call ? (first ? 4 : 24) : (first ? 16 : 55);
  const softMinimum = call && first ? 6 : minimum;
  const target = call ? (first ? 14 : 70) : (first ? 55 : 140);
  let soft = 0;
  for (const match of text.matchAll(BOUNDARY)) {
    const end = match.index + match[0].length;
    // A tag stays with the words it colours: no cut before any word has been said.
    if (!hasWords(text.slice(0, end))) continue;
    if (match[1] && end >= minimum) return end;
    if (match[2] && end >= softMinimum) soft = end;
    if (end >= target && soft) return soft;
  }
  return text.length >= target ? soft : 0;
}

type Host = {
  speak: Speak;
  speakStream?: SpeakStream;
  call?: boolean;
  liveAudio?: { register(key: string, stream: LiveAudioStream): void; release(key: string): void };
  maxBytes: number;
  keep: (spoken: Spoken, key?: string) => string | null;
  release: (key: string) => void;
  changed: () => void;
  waitUntil: (work: Promise<void>) => void;
  firstAudio?: () => void;
  clipReady?: (key: string, text: string, index: number, live: boolean) => void;
};

type Segment = { text: string; clip?: VoiceClip; stream?: LiveAudioStream };

/** One web reply. Synthesis can finish out of order, but only the contiguous prefix is playable. */
export class ReplyVoice {
  private readonly abort = new AbortController();
  private readonly segments: Segment[] = [];
  private readonly unsaid = new PicSummaryFilter();
  private tail = "";
  private chars = 0;
  private bytes = 0;
  private started = 0;
  private running = 0;
  private closed = false;
  private inputFull = false;
  private error: unknown;
  private settle!: () => void;
  private readonly done = new Promise<void>(resolve => { this.settle = resolve; });

  constructor(private readonly host: Host) {}

  push(delta: string): void {
    if (this.closed || this.inputFull || this.abort.signal.aborted) return;
    // The summaries of her pictures at the end of a reply are never said (pic-summaries.ts).
    delta = this.unsaid.push(delta);
    if (!delta) return;
    this.tail += delta;
    if (this.tail.length > SPEAK_MAX_CHARS * 4) {
      // Keep the playable prefix and reconcile the unsaid tail against the stored reply once it is complete.
      this.tail = "";
      this.inputFull = true;
    } else {
      this.segment(false);
    }
    this.pump();
  }

  live(): VoicePlayback | null {
    if (this.abort.signal.aborted) return null;
    const clips: VoiceClip[] = [];
    for (const segment of this.segments) {
      if (!segment.clip) break;
      clips.push(segment.clip);
    }
    return playbackOf(clips, true);
  }

  async finish(reply: string): Promise<VoiceClip[] | null> {
    if (!this.abort.signal.aborted) {
      const final = speakable(reply);
      const spoken = this.segments.map(segment => segment.text).join("").replace(/\s+/g, "");
      if (!final || !final.replace(/\s+/g, "").startsWith(spoken)) {
        this.cancel();
      } else {
        // The stored reply can trim text after tools. Only synthesize what follows the already queued prefix.
        let offset = 0;
        for (let length = 0; length < spoken.length; offset++) {
          if (!/\s/.test(final[offset])) length++;
        }
        this.tail = final.slice(offset);
        this.segment(true);
      }
    }
    this.closed = true;
    this.pump();
    await this.done;
    if (this.error) throw this.error;
    return this.abort.signal.aborted ? null : this.segments.flatMap(segment => segment.clip ?? []);
  }

  cancel(): void {
    if (this.abort.signal.aborted) return;
    this.abort.abort();
    for (const { clip, stream } of this.segments) {
      stream?.fail(this.abort.signal.reason);
      if (clip) {
        if (stream) this.host.liveAudio?.release(clip.key);
        else this.host.release(clip.key);
      }
    }
    this.host.changed();
    if (!this.running) this.settle();
  }

  private segment(flush: boolean): void {
    while (this.tail) {
      const at = this.segments.length < MAX_SEGMENTS - 1 ? splitAt(this.tail, !this.segments.length, this.host.call === true) : 0;
      if (!at && !flush) break;
      const text = speakable(this.tail.slice(0, at || this.tail.length));
      this.tail = this.tail.slice(at || this.tail.length);
      // A tag left over at the very end has nothing to colour.
      if (!text || !hasWords(text)) continue;
      const remaining = SPEAK_MAX_CHARS - this.chars;
      const bounded = text.slice(0, remaining).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
      if (bounded) {
        this.chars += bounded.length;
        this.segments.push({ text: bounded });
      }
      if (text.length >= remaining) {
        this.tail = "";
        this.inputFull = true;
        return;
      }
    }
  }

  private pump(): void {
    const concurrency = this.host.call ? 3 : CONCURRENCY;
    while (!this.abort.signal.aborted && this.running < concurrency && this.started < this.segments.length) {
      const segment = this.segments[this.started++];
      this.running++;
      this.host.waitUntil(this.make(segment));
    }
    if (!this.running && (this.closed || this.abort.signal.aborted)) this.settle();
  }

  private async make(segment: Segment): Promise<void> {
    try {
      const first = segment === this.segments[0] ? this.host.firstAudio : undefined;
      if (this.host.speakStream && this.host.liveAudio) {
        await this.makeStream(segment, this.host.speakStream, this.host.liveAudio, first);
        return;
      }
      const audio = await this.host.speak(segment.text, { signal: this.abort.signal, onFirstAudio: first });
      if (this.abort.signal.aborted) return;
      if (audioTypeOf(audio.audio) !== "audio/mpeg") throw new Error("the voice provider returned audio in a format other than MP3");
      this.bytes += audio.audio.length;
      if (this.bytes > this.host.maxBytes) throw new Error("the spoken reply is too large");
      const key = this.host.keep(audio);
      if (!key) throw new Error("could not store a voice segment");
      segment.clip = { key, seconds: audio.seconds || null };
      this.host.clipReady?.(key, segment.text, this.segments.indexOf(segment), false);
      this.host.changed();
    } catch (error) {
      if (!this.abort.signal.aborted) {
        this.error = error;
        this.cancel();
      }
    } finally {
      this.running--;
      this.pump();
    }
  }

  private async makeStream(segment: Segment, speak: SpeakStream, registry: NonNullable<Host["liveAudio"]>, first?: () => void): Promise<void> {
    const signal = this.abort.signal;
    const reader = (await speak(segment.text, { signal })).getReader();
    const live = new LiveAudioStream();
    const key = crypto.randomUUID().replace(/-/g, "");
    const header = new Uint8Array(4);
    let headerBytes = 0;
    let ready = false;
    const cancel = () => { void reader.cancel(signal.reason).catch(() => {}); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      signal.throwIfAborted();
      for (;;) {
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        this.bytes += value.byteLength;
        if (this.bytes > this.host.maxBytes) throw new Error("the spoken reply is too large");
        live.push(value);
        if (ready) continue;
        const part = value.subarray(0, header.length - headerBytes);
        header.set(part, headerBytes);
        headerBytes += part.byteLength;
        if (headerBytes < header.length) continue;
        if (audioTypeOf(header) !== "audio/mpeg") throw new Error("the voice provider returned audio in a format other than MP3");
        ready = true;
        segment.stream = live;
        segment.clip = { key, seconds: null };
        registry.register(key, live);
        first?.();
        this.host.clipReady?.(key, segment.text, this.segments.indexOf(segment), true);
        this.host.changed();
      }
      if (!ready) throw new Error("the voice provider sent back no MP3 audio");
      const audio = live.bytes();
      const seconds = mp3Seconds(audio);
      if (!this.host.keep({ audio, seconds }, key)) throw new Error("could not store a voice segment");
      segment.clip = { key, seconds: seconds || null };
      segment.stream = undefined;
      live.finish();
      this.host.changed();
    } catch (error) {
      live.fail(error);
      throw error;
    } finally {
      signal.removeEventListener("abort", cancel);
      void reader.cancel().catch(() => {});
      registry.release(key);
    }
  }
}
