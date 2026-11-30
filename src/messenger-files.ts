import { toMessengerUserMessage, type MessengerAttachment, type MessengerContext } from "@cloudflare/think/messengers";
import type { UIMessage } from "ai";
import { ATTACH_MARK, loadFileBytes, safeName } from "./attachments";
import { chatLine } from "./file-summary";
import type { PictureReader } from "./media-describe";
import { FILE_MAX_BYTES, type MediaStore } from "./media-store";
import { extractAndSummarizeFile } from "./pdf-fallback";
import { capturePicture } from "./picture-summary";
import { withoutMessengerAttachments, type Download, type Shrink } from "./pictures";
import { sniff } from "./stickers";
import type { Compressor } from "./web/compress";

export const MESSENGER_FILE_MAX_BYTES = FILE_MAX_BYTES;

type Readers = {
  download: Download;
  failedDownloads?: ReadonlyMap<MessengerAttachment, unknown>;
  media: () => MediaStore;
  ai?: Pick<Ai, "toMarkdown">;
  aux: () => Compressor | null;
  shrink?: Shrink | null;
  pictureReader?: () => PictureReader | undefined;
};

/** Turn the messenger's remaining filenames into kept documents or an explanation of what was refused. */
export async function withMessengerFiles(message: UIMessage, context: MessengerContext, readers: Readers): Promise<UIMessage> {
  const entries = [...(context.skipped ?? []), ...(context.message ? [context.message] : [])];
  const attachments = entries.flatMap((entry) => entry.attachments);
  const handled = new Set<MessengerAttachment>();
  const parts: UIMessage["parts"] = [];
  for (const attachment of attachments) {
    if (!attachment.fetchMetadata?.fileId && (attachment.size ?? 0) <= MESSENGER_FILE_MAX_BYTES) continue;
    handled.add(attachment);
    parts.push({ type: "text", text: await readAttachment(context, attachment, readers) });
  }
  if (!handled.size) return message;
  const listed = toMessengerUserMessage(withoutMessengerAttachments(context, handled));
  // The other parts can include the inline photos already downloaded by takePictures.
  return { ...message, parts: [...listed.parts, ...message.parts.slice(1), ...parts] };
}

async function readAttachment(context: MessengerContext, attachment: MessengerAttachment, readers: Readers): Promise<string> {
  const name = safeName(attachment.name || "file");
  const label = `${ATTACH_MARK}"${name}"]`;
  const limit = context.messengerId === "telegram" ? "超过 Telegram 20 MB 下载上限" : "超过 20 MB 上限";
  const tooLarge = `${label} 文件太大，没收下（${limit}）。`;
  if ((attachment.size ?? 0) > MESSENGER_FILE_MAX_BYTES) return tooLarge;
  let bytes: Uint8Array;
  try {
    if (readers.failedDownloads?.has(attachment)) throw readers.failedDownloads.get(attachment);
    const data = await readers.download(attachment.fetchMetadata!.fileId);
    bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  } catch (error) {
    // A Bot API error may include the file URL and credentials. Only inspect it to classify the limit refusal.
    return /file is too big|file too (?:big|large)|\b413\b/i.test(String(error)) ? tooLarge : `${label} 未收下：附件下载失败。`;
  }
  if (bytes.length > MESSENGER_FILE_MAX_BYTES) return tooLarge;
  const type = sniff(bytes);
  if (type && /^image\/(jpeg|png|gif|webp)$/.test(type)) {
    const smaller = await readers.shrink?.(bytes).catch(() => null);
    const reader = readers.pictureReader?.();
    const image = { bytes, type };
    const view = smaller && reader
      ? { model: reader.model, read: (_: typeof image, signal: AbortSignal) => reader.read({ bytes: smaller, type: sniff(smaller) ?? type }, signal) }
      : reader;
    const captured = await capturePicture(readers.media(), view, image, AbortSignal.timeout(40_000));
    return captured?.text ?? `${label} 未收下：图片未能保存。`;
  }
  const file = loadFileBytes(name, bytes, { maxBytes: MESSENGER_FILE_MAX_BYTES, mediaType: attachment.mediaType ?? "" });
  if ("error" in file) return `${label} 未收下：${file.error}`;
  const { text, summary } = await extractAndSummarizeFile({ ai: readers.ai, aux: readers.aux() }, file);
  const media = readers.media();
  const saved = media.put("file", file.type, file.bytes);
  if ("error" in saved) return `${label} 未收下：${saved.error}`;
  if (text) media.putText(saved.key, text);
  return chatLine(file, saved.key, summary).text;
}
