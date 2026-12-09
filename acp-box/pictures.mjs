// Pictures the helper made in a reply go back to the resident, which shows them under the reply (and sends them to
// Telegram or WeCom). agy's generate_image saves into the conversation's artifact folder in the box user's home, a
// script or write_file can save one anywhere, and an ACP agent may also send one inline. So a reply collects:
//   - image content the helper sent (an agent_message_chunk or tool_call content of type "image")
//   - the files its tool calls name (tool_call / tool_call_update `locations`, `resource_link` content, and absolute
//     paths in their text or raw output), and absolute paths its own words name
//   - picture files new in the session's work folder (not the attachments the resident wrote there)
// and, when the reply ends, sends each as one line { image: { name, mimeType, data } } (data: base64) before `done`.
// A file counts only if it is a PNG, JPEG, GIF, WebP or SVG by name, at most PICTURE_MAX_BYTES, and was written
// since the reply began: a picture from an earlier turn that the reply names again is not sent twice.
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, extname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

export const PICTURE_MAX_BYTES = 10 * 1024 * 1024;
export const PICTURES_MAX = 4;
const TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml" };
const PATH_IN_TEXT = /(?:file:\/\/)?(\/[^\s"'`<>()[\]{}|*?]*?\.(?:png|jpe?g|gif|webp|svg))(?![\w/])/gi;
// The work folder is small and the helper's own; a bounded look is enough.
const SCAN_DEPTH = 4;
const SCAN_ENTRIES = 2000;
// File times can trail the clock a little.
const SLACK_MS = 2000;

/** What one reply has collected so far. */
export function newCollection(since = Date.now()) {
  return { since, paths: new Set(), inline: [] };
}

function notePaths(text, into) {
  for (const match of String(text).matchAll(PATH_IN_TEXT)) into.paths.add(match[1]);
}

function noteContent(content, into) {
  if (!content || typeof content !== "object") return;
  if (content.type === "image" && typeof content.data === "string" && typeof content.mimeType === "string") {
    into.inline.push({ name: "picture", mimeType: content.mimeType, data: content.data });
  } else if (content.type === "resource_link" && typeof content.uri === "string" && content.uri.startsWith("file://")) {
    try {
      into.paths.add(fileURLToPath(content.uri));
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
    else noteContent(update.content, into);
    return;
  }
  if (kind !== "tool_call" && kind !== "tool_call_update") return;
  for (const place of Array.isArray(update.locations) ? update.locations : []) {
    if (typeof place?.path === "string") into.paths.add(place.path);
  }
  for (const item of Array.isArray(update.content) ? update.content : []) noteContent(item?.type === "content" ? item.content : item, into);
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

async function readPicture(path, since, attachments) {
  if (!isAbsolute(path)) return { skip: "not an absolute path" };
  const type = TYPES[extname(path).toLowerCase()];
  if (!type) return { skip: "not a picture" };
  let real;
  try {
    real = await realpath(path);
  } catch {
    return { skip: "missing" };
  }
  if (attachments && real.startsWith(`${attachments}/`)) return { skip: "an attachment" };
  const handle = await open(real, "r").catch(() => null);
  if (!handle) return { skip: "unreadable" };
  try {
    const info = await handle.stat();
    if (!info.isFile()) return { skip: "not a file" };
    if (info.mtimeMs < since - SLACK_MS) return { skip: "older than the reply" };
    if (!info.size || info.size > PICTURE_MAX_BYTES) return { skip: `empty or over ${PICTURE_MAX_BYTES / 1024 / 1024} MB` };
    return { real, picture: { name: basename(real), mimeType: type, data: (await handle.readFile()).toString("base64") } };
  } finally {
    await handle.close();
  }
}

/**
 * The pictures one reply made, at most PICTURES_MAX, each once: inline ones first, then named files, then new files
 * in the work folder. Never throws; a picture that cannot be sent is logged with why (`log`), not its contents.
 */
export async function gatherPictures(into, { work, log = () => {} } = {}) {
  const out = [];
  const sent = new Set();
  try {
    for (const picture of into.inline) {
      if (out.length >= PICTURES_MAX) break;
      if (Buffer.byteLength(picture.data, "base64") > PICTURE_MAX_BYTES) log("picture skipped: over the size limit");
      else out.push(picture);
    }
    const attachments = work ? await realpath(join(work, "attachments")).catch(() => null) : null;
    for (const path of [...into.paths, ...(await newInWork(work, into.since))]) {
      if (out.length >= PICTURES_MAX) break;
      const read = await readPicture(path, into.since, attachments);
      if (read.skip) {
        if (TYPES[extname(path).toLowerCase()]) log(`picture skipped (${read.skip})`);
        continue;
      }
      if (sent.has(read.real)) continue;
      sent.add(read.real);
      out.push(read.picture);
    }
  } catch (error) {
    log(`pictures not gathered: ${error?.message ?? error}`);
  }
  return out;
}
