// Pictures the helper made in a reply go back to the resident, which shows them under the reply (and sends them to
// Telegram or WeCom). agy's generate_image saves into the conversation's artifact folder in the box user's home, a
// script or write_file can save one in the work folder, and an ACP agent may also send one inline. So a reply collects:
//   - image content the helper itself sent (an agent_message_chunk), or that a generate_image call returned; not
//     pictures another tool returned (read_file showing her photo back is not a drawing)
//   - the files its tool calls name (tool_call / tool_call_update `locations`, `resource_link` content, and absolute
//     paths in their text or raw output), and absolute paths its own words name
//   - picture files new in the session's work folder (not the attachments the resident wrote there)
// and, when the reply ends, sends each as one line { image: { name, mimeType, data } } (data: base64) before `done`.
//
// A named file is only read when its real path (symlinks resolved) is inside one of the session's picture folders
// (`roots`: the work folder, and for agy its artifact folder) and not under a dot folder there; when its real name says
// PNG, JPEG, GIF, WebP or SVG and its first bytes agree; when it is at most PICTURE_MAX_BYTES; and when it was written
// since the reply began. Anything else in the reply's text or tool output (a path to ~/.ssh, a link to one) stays on
// the box. A reply sends at most PICTURES_MAX pictures and REPLY_MAX_BYTES in all, and a session never sends the same
// file (path, time and size) or inline picture twice, so a reply that continues after the resident's tools does not
// resend what the part before them sent.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, readlink, realpath } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const PICTURE_MAX_BYTES = 10 * 1024 * 1024;
// The resident takes at most this many files a reply in all (src/made-files.ts FILES_PER_REPLY).
export const PICTURES_MAX = 3;
export const REPLY_MAX_BYTES = 12 * 1024 * 1024;
const TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml" };
const MIME_TYPES = new Set(Object.values(TYPES));
const PATH_IN_TEXT = /(?:file:\/\/)?(\/[^\s"'`<>()[\]{}|*?]*?\.(?:png|jpe?g|gif|webp|svg))(?![\w/])/gi;
// How many paths one reply keeps to look at; a reply that names more is not drawing.
const PATHS_MAX = 64;
// agy's image tool; what it returns inline counts as a drawing. Its title is what agy shows for the call (unverified).
const DRAWING_TITLE = /^\s*generat(?:e|ing)[\s_-]images?\b/i;
// The work folder is small and the helper's own; a bounded look is enough.
const SCAN_DEPTH = 4;
const SCAN_ENTRIES = 2000;
// File times can trail the clock a little.
const SLACK_MS = 2000;
const SVG_START = /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE svg[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>/]/i;

/** What one reply has collected so far. */
export function newCollection(since = Date.now()) {
  return { since, paths: new Set(), inline: [], inlineBytes: 0, drawing: new Set() };
}

/** The picture type the bytes start like, or null. */
export function pictureKind(bytes) {
  const at = (offset, ...values) => values.every((value, index) => bytes[offset + index] === value);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return SVG_START.test(Buffer.from(bytes.subarray(0, 4096)).toString("utf8")) ? "image/svg+xml" : null;
}

function notePaths(text, into) {
  for (const match of String(text).matchAll(PATH_IN_TEXT)) {
    if (into.paths.size >= PATHS_MAX) return;
    into.paths.add(match[1]);
  }
}

function noteInline(content, into) {
  if (typeof content.data !== "string" || !MIME_TYPES.has(content.mimeType)) return;
  const size = Buffer.byteLength(content.data, "base64");
  // ACP updates often repeat the same content: one picture takes one place, however often it arrives.
  if (into.inline.some((picture) => picture.data === content.data)) return;
  if (into.inline.length >= PICTURES_MAX || !size || size > PICTURE_MAX_BYTES || into.inlineBytes + size > REPLY_MAX_BYTES) return;
  into.inlineBytes += size;
  into.inline.push({ name: "picture", mimeType: content.mimeType, data: content.data });
}

function noteContent(content, into, drawn) {
  if (!content || typeof content !== "object") return;
  if (content.type === "image") {
    if (drawn) noteInline(content, into);
  } else if (content.type === "resource_link" && typeof content.uri === "string" && content.uri.startsWith("file://")) {
    try {
      if (into.paths.size < PATHS_MAX) into.paths.add(fileURLToPath(content.uri));
    } catch {
      // Not a local file.
    }
  } else if (content.type === "text" && typeof content.text === "string") {
    notePaths(content.text, into);
  }
}

/** Notes what one ACP session/update says about pictures. */
export function notePictures(update, into) {
  if (!update || typeof update !== "object") return;
  const kind = update.sessionUpdate;
  if (kind === "agent_message_chunk") {
    if (update.content?.type === "text") notePaths(update.content.text ?? "", into);
    else noteContent(update.content, into, true);
    return;
  }
  if (kind !== "tool_call" && kind !== "tool_call_update") return;
  if (typeof update.toolCallId === "string" && typeof update.title === "string" && DRAWING_TITLE.test(update.title)) into.drawing.add(update.toolCallId);
  const drawn = into.drawing.has(update.toolCallId);
  for (const place of Array.isArray(update.locations) ? update.locations : []) {
    if (typeof place?.path === "string" && into.paths.size < PATHS_MAX) into.paths.add(place.path);
  }
  for (const item of Array.isArray(update.content) ? update.content : []) noteContent(item?.type === "content" ? item.content : item, into, drawn);
  if (update.rawOutput !== undefined) notePaths(typeof update.rawOutput === "string" ? update.rawOutput : JSON.stringify(update.rawOutput), into);
}

/** Picture files under the work folder written since `since`, outside its attachments and dot folders. */
async function newInWork(work, since) {
  const found = [];
  let seen = 0;
  async function walk(dir, depth) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if ((seen += 1) > SCAN_ENTRIES) return;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < SCAN_DEPTH && !entry.name.startsWith(".") && !(depth === 0 && entry.name === "attachments") && entry.name !== "node_modules") await walk(path, depth + 1);
      } else if (entry.isFile() && TYPES[extname(entry.name).toLowerCase()]) {
        const info = await lstat(path).catch(() => null);
        if (info && info.mtimeMs >= since - SLACK_MS) found.push(path);
      }
    }
  }
  if (work) await walk(work, 0);
  return found;
}


/** The folder of `roots` holding `real` with no dot folder between, or null. */
function rootOf(real, roots) {
  for (const root of roots) {
    if (real !== root && !real.startsWith(`${root}${sep}`)) continue;
    const inside = relative(root, real).split(sep);
    if (inside.slice(0, -1).some((part) => part.startsWith("."))) return null;
    return root;
  }
  return null;
}

async function readPicture(path, { since, roots, attachments, sent }) {
  if (!isAbsolute(path)) return { skip: "not an absolute path" };
  let real;
  try {
    real = await realpath(path);
  } catch {
    return { skip: "missing" };
  }
  if (!rootOf(real, roots)) return { skip: "outside the picture folders, or in a hidden one" };
  const type = TYPES[extname(real).toLowerCase()];
  if (!type) return { skip: "not a picture by name" };
  if (attachments && real.startsWith(`${attachments}${sep}`)) return { skip: "an attachment" };
  // The real path has no link left; one swapped in since is not followed.
  const handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);
  if (!handle) return { skip: "unreadable" };
  try {
    // A folder on the way swapped for a link would land elsewhere: what was opened must be what was checked.
    const opened = await readlink(`/proc/self/fd/${handle.fd}`).catch(() => real);
    if (opened !== real) return { skip: "moved while read" };
    const info = await handle.stat();
    if (!info.isFile()) return { skip: "not a file" };
    if (info.mtimeMs < since - SLACK_MS) return { skip: "older than the reply" };
    if (!info.size || info.size > PICTURE_MAX_BYTES) return { skip: `empty or over ${PICTURE_MAX_BYTES / 1024 / 1024} MB` };
    const key = `${real}:${info.mtimeMs}:${info.size}`;
    if (sent.has(key)) return { skip: "already sent", quiet: true };
    const bytes = await handle.readFile();
    const kind = pictureKind(bytes);
    if (kind !== type) return { skip: "not that kind of picture inside" };
    return { key, size: bytes.length, picture: { name: basename(real), mimeType: type, data: bytes.toString("base64") } };
  } finally {
    await handle.close();
  }
}

/**
 * The pictures one reply made, at most PICTURES_MAX and REPLY_MAX_BYTES, none `sent` already (the session's record,
 * which this adds to): inline ones first, then named files, then new files in the work folder. A file is only read
 * from inside `roots` (the work folder when none are given). Never throws; a picture that cannot be sent is logged
 * with why (`log`), not its contents.
 */
export async function gatherPictures(into, { work, roots = [work], scan = [], sent = new Set(), log = () => {} } = {}) {
  const out = [];
  let total = 0;
  const fits = (size) => out.length < PICTURES_MAX && total + size <= REPLY_MAX_BYTES;
  try {
    for (const picture of into.inline) {
      const size = Buffer.byteLength(picture.data, "base64");
      const key = `inline:${createHash("sha256").update(picture.data).digest("hex")}`;
      if (sent.has(key)) continue;
      if (pictureKind(Buffer.from(picture.data.slice(0, 8192), "base64")) !== picture.mimeType) {
        log("picture skipped (not that kind of picture inside)");
        continue;
      }
      if (!fits(size)) {
        log("picture skipped (over the reply's limit)");
        continue;
      }
      sent.add(key);
      total += size;
      out.push(picture);
    }
    const real = [];
    for (const root of roots) {
      const found = root ? await realpath(root).catch(() => null) : null;
      if (found) real.push(found);
    }
    const attachments = work ? await realpath(join(work, "attachments")).catch(() => null) : null;
    // New picture files in the work folder, and in folders the helper saves to without saying so (scan).
    const fresh = [];
    for (const dir of [work, ...scan]) fresh.push(...(await newInWork(dir, into.since)));
    for (const path of new Set([...into.paths, ...fresh])) {
      if (out.length >= PICTURES_MAX) break;
      const read = await readPicture(path, { since: into.since, roots: real, attachments, sent });
      if (read.skip) {
        if (!read.quiet && TYPES[extname(path).toLowerCase()]) log(`picture skipped (${read.skip})`);
        continue;
      }
      if (!fits(read.size)) {
        log("picture skipped (over the reply's limit)");
        continue;
      }
      sent.add(read.key);
      total += read.size;
      out.push(read.picture);
    }
  } catch (error) {
    log(`pictures not gathered: ${error?.message ?? error}`);
  }
  return out;
}
