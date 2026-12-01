// The resident sends text, images and file attachments with a mark for each message. A live session gets only what
// is new. A new session is seeded from the retained conversation.

import { lstat, mkdir, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";

export const PROMPT_MAX_CHARS = 100_000;
export const BOX_FILE_MAX_BYTES = 10 * 1024 * 1024;
const MAX_FILE_BASE64 = Math.ceil((BOX_FILE_MAX_BYTES * 4) / 3) + 8;
const HEAD = "The conversation so far is below. Reply as You, to the User's last message, and write only the reply.\n\n";

const say = (message) => `${message.who}: ${message.text}`;
const hasContent = (message) => message.text || message.images?.length || message.files?.length;

function textWithNotes(text, message) {
  return message.savedNotes?.length ? `${text}\n${message.savedNotes.join("\n")}` : text;
}

/** Trim old text and keep each image and attachment note beside its retained message. */
function inputOf(messages, head, tail, limit = Infinity) {
  const body = messages.map(say).join("\n\n");
  let skip = Math.max(0, body.length - limit);
  const hasImages = messages.some((message) => message.images?.length);
  if (!hasImages && !messages.some((message) => message.savedNotes?.length)) return `${head}${body.slice(skip)}${tail}`;
  const blocks = [{ type: "text", text: head }];
  for (const [index, message] of messages.entries()) {
    const text = `${index ? "\n\n" : ""}${say(message)}`;
    if (skip >= text.length) { skip -= text.length; continue; }
    blocks.push({ type: "text", text: textWithNotes(text.slice(skip), message) });
    skip = 0;
    for (const image of message.images ?? []) blocks.push({ type: "image", data: image.data, mimeType: image.mimeType });
  }
  if (tail) blocks.push({ type: "text", text: tail });
  const content = blocks.filter((block) => block.type !== "text" || block.text);
  return hasImages ? content : content.map((block) => block.text).join("");
}

export function buildPrompt(messages, note = "", seed = false) {
  return inputOf(messages, seed ? HEAD : "", note ? `\n\n${note}` : "", seed ? PROMPT_MAX_CHARS : Infinity);
}

/** The messages that contribute text or media to a new session's prompt. */
export function retainedMessages(messages, limit = PROMPT_MAX_CHARS) {
  let remaining = limit;
  let from = messages.length;
  while (from > 0 && remaining > 0) {
    from -= 1;
    remaining -= say(messages[from]).length + (from ? 2 : 0);
  }
  return messages.slice(from);
}

/** Keeps the original extension and removes directories and special filename characters. */
export function safeFileName(name) {
  const last = name.split(/[\\/]/).pop();
  const clean = last.replace(/[^\p{L}\p{N}._ ()-]/gu, "_").replace(/\s+/g, " ").replace(/^[.\s]+/, "").trim();
  const ext = extname(clean).slice(0, 12);
  const base = (ext ? clean.slice(0, clean.lastIndexOf(".")) : clean).slice(0, 80 - ext.length);
  return base ? base + ext : "file";
}

async function saveAttachment(dir, file) {
  const bytes = Buffer.from(file.data, "base64");
  if (!bytes.length || bytes.length > BOX_FILE_MAX_BYTES) throw new Error("an attachment is empty or exceeds 10 MB");
  const name = safeFileName(file.name);
  const ext = extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  for (let n = 1; n <= 1000; n += 1) {
    const path = join(dir, n === 1 ? name : `${base}-${n}${ext}`);
    try {
      await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
      return `[Attachment "${name}" saved at ${path}]`;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  throw new Error("too many attachments with the same name");
}

export async function materializeFiles(work, messages) {
  if (!messages.some((message) => message.files?.length)) return messages;
  const dir = join(work, "attachments");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory()) throw new Error("attachments must be a directory inside the session workspace");
  const out = [];
  for (const message of messages) {
    const savedNotes = [];
    for (const file of message.files ?? []) savedNotes.push(await saveAttachment(dir, file));
    out.push(savedNotes.length ? { ...message, savedNotes } : message);
  }
  return out;
}

/** Checks the messages of a turn; the reason they cannot run, or null. */
export function messagesProblem(messages, needMarks) {
  if (!Array.isArray(messages) || !messages.length) return "messages is empty";
  for (const message of messages) {
    if (!message || typeof message.text !== "string" || (message.who !== "User" && message.who !== "You")) return "a message is malformed";
    if (needMarks && typeof message.mark !== "string") return "a message has no mark";
    if (message.images !== undefined && (!Array.isArray(message.images) || message.images.some((image) =>
      !image || image.type !== "image" || typeof image.data !== "string" || !image.data || typeof image.mimeType !== "string" || !image.mimeType.startsWith("image/")))) return "a message has malformed images";
    if (message.files !== undefined && (!Array.isArray(message.files) || message.files.some((file) =>
      !file || typeof file.name !== "string" || !file.name.trim() || file.name.length > 120 ||
      typeof file.data !== "string" || !file.data || file.data.length > MAX_FILE_BASE64 ||
      (file.mimeType !== undefined && typeof file.mimeType !== "string")))) return "a message has malformed files";
  }
  return null;
}

/** A stored count and mark let a matching session skip the messages it already has, including its own reply. */
export function plan(messages, state, note = "") {
  const spoken = messages.filter(hasContent);
  const seed = buildPrompt(spoken, note, true);
  if (state && state.count >= 1 && messages[state.count - 1]?.mark === state.hash) {
    const from = messages[state.count]?.who === "You" ? state.count + 1 : state.count;
    const fresh = messages.slice(from).filter(hasContent);
    if (fresh.length) return { resume: true, input: buildPrompt(fresh, note), seed, fresh, spoken };
  }
  return { resume: false, input: seed, seed, spoken };
}
