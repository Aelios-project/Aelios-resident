import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { MockLanguageModelV4 } from "ai/test";

mkdirSync("node_modules/.cache", { recursive: true });
const dir = mkdtempSync(join("node_modules/.cache", "messenger-files-"));
const out = join(dir, "files.mjs");
let files;
try {
  await build({
    stdin: {
      contents: ["messenger-files", "attachments", "file-summary", "picture-summary", "pictures", "media-store", "resident/web-chat-service"]
        .map((name) => `export * from "./src/${name}.ts";`).join("\n"),
      resolveDir: process.cwd(), loader: "ts"
    },
    outfile: out, bundle: true, platform: "node", format: "esm", external: ["ai", "zod"], logLevel: "error",
    plugins: [{
      name: "workers-modules",
      setup(build) {
        build.onResolve({ filter: /^cloudflare:/ }, (args) => ({ path: args.path, namespace: "workers-stub" }));
        build.onLoad({ filter: /.*/, namespace: "workers-stub" }, () => ({
          contents: "export class RpcTarget {} export class DurableObject {} export class WorkerEntrypoint {} export class EmailMessage {} export const exports = {}; export const env = {}; export default {};"
        }));
      }
    }]
  });
  files = await import(pathToFileURL(out).href);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const entry = (attachments) => ({ id: "m", text: "看看附件", author: { userId: "1" }, attachments });
const context = (attachments, skipped) => ({ messengerId: "telegram", thread: { id: "t", isDirectMessage: true }, message: entry(attachments), skipped });
const message = { id: "m", role: "user", parts: [{ type: "text", text: "看看附件" }] };
const attach = (fileId, name, mediaType, size) => ({ fetchMetadata: { fileId }, name, mediaType, size });
const jpeg = (length = 12) => Object.assign(new Uint8Array(length), { 0: 0xff, 1: 0xd8, 2: 0xff });
const docs = {
  pdf: Buffer.from("%PDF-1.7 synthetic fixture"),
  docx: Uint8Array.from([0x50, 0x4b, 3, 4, 9]),
  txt: Buffer.from("这里是文本原文。"),
  image: jpeg()
};
const aux = {
  name: "@cf/example/reader",
  model: new MockLanguageModelV4({ doGenerate: async () => ({
    content: [{ type: "text", text: "附件内容摘要。" }], finishReason: { unified: "stop", raw: "stop" },
    usage: { inputTokens: { total: 20 }, outputTokens: { total: 8 } }, warnings: []
  }) })
};

function mediaFor(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  return new files.MediaStore((strings, ...values) => {
    const query = db.prepare(strings.join("?"));
    const params = values.map((value) => value instanceof ArrayBuffer ? new Uint8Array(value) : value);
    return /^\s*(?:SELECT|PRAGMA)\b/i.test(strings[0]) ? query.all(...params) : (query.run(...params), []);
  });
}

await test("PDF, DOCX and TXT from Telegram have summary and working file keys, including a skipped message", async (t) => {
  const media = mediaFor(t);
  const input = context([
    attach("docx", "report.bin", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    attach("txt", "readme.txt", "text/plain")
  ], [entry([attach("pdf", "report.pdf", "application/pdf")])]);
  const result = await files.withMessengerFiles(message, input, {
    download: async (id) => docs[id], media: () => media, aux: () => aux,
    ai: { toMarkdown: async ({ name }) => ({ format: "markdown", data: `原文 ${name}` }) }
  });
  assert.doesNotMatch(result.parts[0].text, /Attachments:/);
  assert.equal(result.parts.length, 4);
  const tool = files.openFileTools(() => media).read_attached_file;
  for (const [index, name] of ["report.pdf", "report.docx", "readme.txt"].entries()) {
    const part = result.parts[index + 1];
    assert.match(part.text, /Summary: 附件内容摘要。/);
    const mark = files.attachedFileOf(part.text);
    assert.equal(mark.name, name);
    const page = await tool.execute({ key: mark.key }, { toolCallId: "read", messages: [] });
    assert.equal(page.text, index === 2 ? "这里是文本原文。" : `原文 ${name}`);
  }
});

await test("the hosted Telegram size limit is explicit before and after trying a download", async (t) => {
  const media = mediaFor(t);
  const downloaded = [];
  const result = await files.withMessengerFiles(message, context([
    attach("known", "huge.pdf", "application/pdf", files.MESSENGER_FILE_MAX_BYTES + 1),
    attach("refused", "huge.txt", "text/plain"),
    attach("body", "too-large.jpg", "image/jpeg")
  ]), {
    download: async (id) => {
      downloaded.push(id);
      if (id === "refused") throw new Error("Bad Request: file is too big");
      return jpeg(files.MESSENGER_FILE_MAX_BYTES + 1);
    },
    media: () => media, aux: () => null
  });
  assert.deepEqual(downloaded, ["refused", "body"]);
  assert.doesNotMatch(result.parts[0].text, /Attachments:/);
  for (const part of result.parts.slice(1)) assert.match(part.text, /文件太大，没收下（超过 Telegram 20 MB 下载上限）/);
});

await test("a normal Telegram photo stays inline, and an image document also leaves an immediately openable key", async (t) => {
  const media = mediaFor(t);
  const downloaded = [];
  const input = context([attach("photo", undefined, "image/jpeg"), attach("image", "photo.bin", "application/octet-stream")]);
  const download = async (id) => { downloaded.push(id); return docs.image; };
  const pictured = await files.takePictures(message, input, download);
  const result = await files.withMessengerFiles(pictured.message, pictured.remainingContext, {
    download, media: () => media, aux: () => null, pictureReader: () => ({ model: "vision", read: async () => "照片里有窗户。" })
  });
  assert.deepEqual(downloaded, ["photo", "image"]);
  assert.equal(result.parts[1].type, "file");
  assert.match(result.parts[2].text, /图片内容摘要：照片里有窗户。/);
  const key = files.pictureKey(result.parts[2]);
  const opened = await files.pictureTools(() => media, { sees: () => true }).read_attached_picture
    .execute({ key }, { toolCallId: "read", messages: [] });
  assert.deepEqual(opened, { key, shown: true });
  assert.deepEqual(files.keptPicture(media, key).bytes, docs.image);
  assert.match(files.readPage(media, key, 1).error, /read_attached_picture/);
  const kept = files.swapSummarizedPictures([result], '<pic-summary n="1">窗边。</pic-summary>', media);
  assert.equal(kept.swapped, 1);
  assert.ok(files.pictureKey(kept.changed[0].parts[1]));
});

await test("original documents and pictures larger than the voice limit can be kept in pieces", (t) => {
  const media = mediaFor(t);
  const bytes = jpeg(files.MEDIA_MAX_BYTES + 1);
  assert.ok(media.put("voice", "audio/wav", bytes).error);
  for (const kind of ["file", "picture"]) {
    const saved = media.put(kind, "image/jpeg", bytes);
    assert.equal(media.get(saved.key).bytes.length, bytes.length);
  }
});

await test("the download route's service accepts legacy chat attachment marks and rejects other media keys", (t) => {
  const media = mediaFor(t);
  const attached = files.loadFileBytes("report.pdf", docs.pdf);
  const original = media.put("file", attached.type, attached.bytes).key;
  const threadOnly = media.put("file", "text/plain", docs.txt).key;
  const voice = media.put("voice", "audio/ogg", docs.txt).key;
  media.putText(original, "Only the original goes to the web download.");
  const messages = [{ ...message, parts: [message.parts[0], files.chatLine(attached, original, null)] }];
  const service = new files.WebChatService({ media: () => media, messages: () => messages, delayMs: () => 0 });
  service.madeFiles = () => ({ get: () => null });
  assert.deepEqual(service.webFile(original), new Uint8Array(docs.pdf));
  assert.equal(service.webFile(media.textKeyOf(original)), null);
  assert.equal(service.webFile(threadOnly), null);
  assert.equal(service.webFile(voice), null);
});

await test("a missing photo leaves a useful failure in the model's message", async (t) => {
  const media = mediaFor(t);
  const input = context([attach("gone", undefined, "image/jpeg")]);
  let attempts = 0;
  const download = async () => { attempts++; throw new Error("Bad Request: invalid file_id"); };
  const pictured = await files.takePictures(message, input, download);
  const result = await files.withMessengerFiles(pictured.message, pictured.remainingContext, {
    download, failedDownloads: pictured.failedDownloads, media: () => media, aux: () => null
  });
  assert.equal(attempts, 1);
  assert.doesNotMatch(result.parts[0].text, /Attachments:/);
  assert.match(result.parts[1].text, /未收下：附件下载失败/);
});
