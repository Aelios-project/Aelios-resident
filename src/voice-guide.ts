// 电话提示词和 send_voice 工具说明共用这份教程。以后改这里，两处会一起更新。

export type VoiceGuideKind = "square" | "other" | "plain";

export const SQUARE_TAG_RULE =
  "Write English audio tags in ASCII square brackets and use … for pauses. Use up to three tags per voice message, each followed by spoken words. " +
  "Place sounds like [laughs], [sighs] and [sniffs] at the end of a sentence before the next spoken line, or set them off with … on both sides. " +
  "Keep the opening clear of laughter. Use about four space-separated words with no commas for a descriptive tag, like [gentle warm soft voice].";

export const VOICE_GUIDE_GENERAL = [
  "需要留气口的地方用省略号（…）代替句号。句号会让语速听起来更紧。",
  "啧、啊、呼、啦容易被照字念出来。想要气声，可以试试唔、嘶、哈、嗯哼。",
  "先调标点，再调选词，最后按语音模型支持的写法加标签。",
  "（笑）、*轻笑* 这类动作描写容易被照字念出来，直接写你要说的话。",
  "打电话时一轮只说一两句。"
];

export const VOICE_GUIDE_SQUARE_TAGS = [
  "标签用半角方括号，里面写英文。",
  "一条语音最多三个标签。每个标签后都要接着说话。",
  "笑、叹气、吸鼻子这类音效放句尾再接下一句，或者前后用省略号隔开。开头先说话，别拿笑起头。",
  "描述型标签写四个词左右，用空格隔开，不带逗号，例如 [gentle warm soft voice]。五个词以上容易吞字，带逗号可能让整句重读。"
];

export function voiceWritingGuide(kind: VoiceGuideKind): string {
  const rules = kind === "square" ? [...VOICE_GUIDE_GENERAL, ...VOICE_GUIDE_SQUARE_TAGS] : VOICE_GUIDE_GENERAL;
  return ["语音写法", ...rules.map((rule) => `- ${rule}`)].join("\n");
}
