// Files the resident hands over in the chat itself (make_file): a document, a plan, a list, a page, instead of a
// long text to copy on a phone, or a drawing (.svg). The bytes go in the media store (media-store.ts) with the voice
// messages; this keeps each file's name and the reply it came with. Telegram and WeCom get it as a file; the web page
// shows it under the reply, to open and download. Pictures a model makes itself (an agy box's image, a ChatGPT
// image_generation result) go the same way (handPicture): the page shows them as pictures, Telegram and WeCom get a
// photo where they can show one. A file and a picture count alike: at most FILES_PER_REPLY of them in one reply.
//
// An SVG is only checked to start with its <svg> element, not cleaned: it may hold scripts. It is safe because nothing
// ever opens one as a page: /web/file sends it as an attachment (octet-stream, nosniff, sandboxed), and the web page
// shows it only through <img> (blob: URL), where scripts never run. Never put one inline in the page or open it in a
// tab of its own.
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import type { Sql } from "./sticker-store";

const NAME_MAX = 80;
const TEXT_MAX = 1024 * 1024;
/** Files and pictures in one reply, together (a box sends at most as many: acp-box/pictures.mjs). */
export const FILES_PER_REPLY = 3;
/** A picture a model made: at most this big. */
export const PICTURE_MAX_BYTES = 10 * 1024 * 1024;

export const MAKE_FILE_DESCRIPTION =
  "Give them a file instead of a long text in the chat: a plan, a document, a list, a table. Name it with an " +
  "extension (.md, .txt, .html, .csv, .json, or .svg for a drawing) and write all of it. It goes to the chat they wrote " +
  "from and shows under your reply on the web page; then say in a line what it is.";

// Text types by extension; anything else is plain text.
const TYPES: Record<string, string> = {
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  html: "text/html",
  htm: "text/html",
  csv: "text/csv",
  json: "application/json",
  svg: "image/svg+xml"
};

/** A name to keep and send: no folders, quotes or control characters, at most 80 characters; .md without an extension. */
export function fileName(raw: string): string | null {
  const name = raw.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "").trim().slice(0, NAME_MAX).trim();
  if (!name || /^\.+$/.test(name)) return null;
  return /\.[A-Za-z0-9]{1,8}$/.test(name) ? name : `${name}.md`;
}

export function fileType(name: string): string {
  const ext = name.split(".").pop()!.toLowerCase();
  return `${TYPES[ext] ?? "text/plain"}; charset=utf-8`;
}

export type MadeFile = { key: string; name: string; size: number };

export class MadeFiles {
  /** The files each running turn has made, for its reply. */
  readonly #turns = new Map<string, string[]>();
  /** What the pictures each running turn has handed over look like (pictureMark), so none goes out twice. */
  readonly #pictures = new Map<string, Set<string>>();

  constructor(private readonly sql: Sql) {
    sql`CREATE TABLE IF NOT EXISTS res_made_files (key TEXT PRIMARY KEY, message TEXT NOT NULL, name TEXT NOT NULL,
      size INTEGER NOT NULL, at INTEGER NOT NULL)`;
  }

  /** A file a turn made (its bytes kept in the media store under key). */
  add(turn: string, key: string, name: string, size: number): void {
    // Ones the media store has let go of (the oldest go first) are forgotten too.
    this.sql`DELETE FROM res_made_files WHERE key NOT IN (SELECT key FROM res_media)`;
    this.sql`INSERT INTO res_made_files (key, message, name, size, at) VALUES (${key}, ${""}, ${name}, ${size}, ${Date.now()})`;
    if (this.#turns.size > 20) this.#turns.clear();
    this.#turns.set(turn, [...(this.#turns.get(turn) ?? []), key]);
  }

  /** Whether this turn has handed over this picture already; notes it if not. */
  pictureSeen(turn: string, mark: string): boolean {
    if (this.#pictures.size > 20) this.#pictures.clear();
    const marks = this.#pictures.get(turn) ?? new Set<string>();
    this.#pictures.set(turn, marks);
    if (marks.has(mark)) return true;
    marks.add(mark);
    return false;
  }

  madeIn(turn: string): number {
    return this.#turns.get(turn)?.length ?? 0;
  }

  /** The files a turn made go with its reply. */
  withReply(turn: string, message: string): void {
    for (const key of this.#turns.get(turn) ?? []) this.sql`UPDATE res_made_files SET message = ${message} WHERE key = ${key}`;
    this.#turns.delete(turn);
    this.#pictures.delete(turn);
  }

  get(key: string): MadeFile | null {
    const [row] = this.sql<MadeFile>`SELECT key, name, size FROM res_made_files WHERE key = ${key}`;
    return row ?? null;
  }

  /** The latest ones still there, the newest first. */
  latest(): (MadeFile & { message: string; at: number })[] {
    return this.sql<MadeFile & { message: string; at: number }>`SELECT f.key, f.name, f.size, f.message, f.at FROM res_made_files f
      JOIN res_media m ON m.key = f.key ORDER BY f.at DESC, f.rowid DESC LIMIT 100`;
  }

  /** The files of these replies, by message id; ones the media store has let go of are left out. */
  ofReplies(messages: readonly string[]): Map<string, MadeFile[]> {
    const found = new Map<string, MadeFile[]>();
    if (!messages.length) return found;
    const wanted = new Set(messages);
    for (const row of this.sql<MadeFile & { message: string }>`SELECT f.key, f.name, f.size, f.message FROM res_made_files f
      JOIN res_media m ON m.key = f.key WHERE f.message != '' ORDER BY f.at`) {
      if (!wanted.has(row.message)) continue;
      found.set(row.message, [...(found.get(row.message) ?? []), { key: row.key, name: row.name, size: row.size }]);
    }
    return found;
  }
}

/** What make_file needs from the resident. */
export type FileHost = {
  /** The running turn, or null when no file can go out from it (the letter). */
  turn(): string | null;
  /** Files and pictures the turn has made already. */
  made(turn: string): number;
  /** Whether the turn has handed over a picture that looks like this already (pictureMark); notes it if not. */
  pictureSeen(turn: string, mark: string): boolean;
  /** Keeps the bytes (media-store.ts), and the file for the turn's reply. */
  keep(turn: string, name: string, type: string, bytes: Uint8Array): { key: string } | { error: string };
  /** Sends it to the chat the turn answers; where it went ("Telegram", "WeCom"), or null when that is the web page. */
  send(turn: string, file: { name: string; type: string; bytes: Uint8Array }): Promise<string | null>;
};

export function fileTools(host: FileHost): ToolSet {
  return {
    make_file: tool({
      description: MAKE_FILE_DESCRIPTION,
      inputSchema: z.object({
        name: z.string().describe("The file's name with its extension, like plan.md."),
        content: z.string().describe("The whole text of the file.")
      }),
      execute: async ({ name, content }) => makeFile(host, name, content)
    })
  };
}

async function makeFile(host: FileHost, rawName: string, content: string): Promise<Record<string, unknown>> {
  const turn = host.turn();
  if (!turn) return { error: "No files from here." };
  if (host.made(turn) >= FILES_PER_REPLY) return { error: `At most ${FILES_PER_REPLY} files and pictures per reply.` };
  const name = fileName(rawName);
  if (!name) return { error: "Give the file a name, like plan.md." };
  const bytes = new TextEncoder().encode(content);
  if (!content.trim()) return { error: "The file is empty: write its whole content." };
  if (bytes.length > TEXT_MAX) return { error: `Too long for one file (at most ${TEXT_MAX / 1024} KB): split it.` };
  const type = fileType(name);
  if (type.startsWith("image/svg+xml") && pictureType(bytes) !== "image/svg+xml") return { error: "An .svg file must start with its <svg> element." };
  const kept = host.keep(turn, name, type, bytes);
  if ("error" in kept) return kept;
  try {
    const where = await host.send(turn, { name, type, bytes });
    return { made: name, size: bytes.length, note: where ? `Sent to ${where} as a file, and shown under your reply on the web page.` : "Shown under your reply on the web page." };
  } catch (error) {
    // The web page has it either way.
    return { made: name, size: bytes.length, note: `Not sent to their chat (${String(error instanceof Error ? error.message : error).slice(0, 160)}); it shows under your reply on the web page.` };
  }
}

/** A picture a model made, as the chat shows it. */
export type Picture = { name: string; type: string; bytes: Uint8Array };

const PICTURE_EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg" };
const SVG_START = /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE svg[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>/]/i;

/** What a picture's bytes are, by their first bytes: PNG, JPEG, GIF, WebP or SVG; null for anything else. */
export function pictureType(bytes: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes.length >= 12) {
    if (bytes[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png";
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (ascii(0, 4) === "GIF8") return "image/gif";
    if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  }
  return SVG_START.test(new TextDecoder().decode(bytes.subarray(0, 4096)).replace(/^\uFEFF/, "")) ? "image/svg+xml" : null;
}

/** The name a picture is kept under: its own name cleaned (fileName), with the extension its bytes call for. */
export function pictureName(raw: string, type: string): string {
  const base = (fileName(raw) ?? "").replace(/\.[A-Za-z0-9]{1,8}$/, "");
  return `${base || "picture"}.${PICTURE_EXTENSIONS[type] ?? "png"}`;
}

/** What a picture looks like, to tell the same one sent twice: its size and an FNV-1a hash of all its bytes. */
export function pictureMark(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
  return `${bytes.length}:${(hash >>> 0).toString(16)}`;
}

/**
 * A picture the model made in this turn: kept for the reply (the web page shows it under the reply) and sent to the
 * chat the turn answers. Why it was not kept instead: no turn, too many, too big, not a picture, or this turn handed
 * over the same picture already (a stream that carries it twice, a box that sends it again).
 */
export function handPicture(host: FileHost, raw: { name?: string; bytes: Uint8Array }): { picture: Picture; sent: Promise<string | null> } | { error: string } {
  const turn = host.turn();
  if (!turn) return { error: "no reply to show it under" };
  if (!raw.bytes.length || raw.bytes.length > PICTURE_MAX_BYTES) return { error: `empty, or over ${PICTURE_MAX_BYTES / 1024 / 1024} MB` };
  const type = pictureType(raw.bytes);
  if (!type) return { error: "not a PNG, JPEG, GIF, WebP or SVG picture" };
  if (host.pictureSeen(turn, pictureMark(raw.bytes))) return { error: "handed over already in this reply" };
  if (host.made(turn) >= FILES_PER_REPLY) return { error: `at most ${FILES_PER_REPLY} files and pictures per reply` };
  const picture = { name: pictureName(raw.name ?? "", type), type, bytes: raw.bytes };
  const kept = host.keep(turn, picture.name, type, raw.bytes);
  if ("error" in kept) return kept;
  return { picture, sent: host.send(turn, picture) };
}
