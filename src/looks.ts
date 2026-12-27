// How the chat page looks (主题), when the resident makes it itself (theme-tool.ts, with THEME_EDIT on). A model that
// writes good CSS writes all of it; for the others a handful of colours is enough: paint() works out the rest, for day
// and for night, and sees to it that every word can be read. What comes of either is a theme like any other: CSS, which
// the page takes apart and tries on (public/app/theme.js) and the user keeps or not.

import type { Sql } from "./sticker-store";
import { bytesOf, plain } from "./works";

export const LOOK_MAX = 128 * 1024;
/** The last ones made or worn, so one can be put up again. */
export const KEEP_LOOKS = 8;

// ---- colours ----

type Rgb = readonly [number, number, number];
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

function rgbOf(value: unknown): Rgb | null {
  const found = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value ?? "").trim())?.[1];
  if (!found) return null;
  const full = found.length === 3 ? [...found].map((c) => c + c).join("") : found;
  return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16)) as unknown as Rgb;
}
const hex = (rgb: Rgb) => `#${rgb.map((part) => Math.round(part).toString(16).padStart(2, "0")).join("")}`;
const sheer = (rgb: Rgb, alpha: number) => `rgba(${rgb.map(Math.round).join(", ")}, ${alpha})`;
const mix = (from: Rgb, to: Rgb, part: number) => from.map((value, i) => value + (to[i] - value) * part) as unknown as Rgb;

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((part) => part / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: Rgb, b: Rgb): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}
const against = (colour: Rgb, grounds: readonly Rgb[]) => Math.min(...grounds.map((ground) => contrast(colour, ground)));

/** The colour itself when it reads on all of these, else as little of white or black in it as it takes. */
function readable(colour: Rgb, grounds: readonly Rgb[], wanted: number): Rgb {
  if (against(colour, grounds) >= wanted) return colour;
  const end = against(WHITE, grounds) >= against(BLACK, grounds) ? WHITE : BLACK;
  for (let part = 0.05; part < 1; part += 0.05) {
    const next = mix(colour, end, part);
    if (against(next, grounds) >= wanted) return next;
  }
  return end;
}

/** Its hue at another lightness, with no more than this much of the colour left. */
function toned(rgb: Rgb, lightness: number, most: number): Rgb {
  const [r, g, b] = rgb.map((part) => part / 255);
  const high = Math.max(r, g, b);
  const low = Math.min(r, g, b);
  const spread = high - low;
  if (!spread) return mix(BLACK, WHITE, lightness);
  const middle = (high + low) / 2;
  const hue = high === r ? ((g - b) / spread + 6) % 6 : high === g ? (b - r) / spread + 2 : (r - g) / spread + 4;
  const saturation = Math.min(most, spread / (1 - Math.abs(2 * middle - 1)));
  const reach = saturation * Math.min(lightness, 1 - lightness);
  const channel = (n: number) => {
    const k = (n + hue * 2) % 12;
    return 255 * (lightness - reach * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [channel(0), channel(8), channel(4)];
}

// ---- a few colours made into a theme ----

/** you: the resident's own bubbles. them: the user's. */
export type Paints = { bg?: string; accent?: string; text?: string; you?: string; them?: string };
export type Painting = {
  dark?: Paints;
  light?: Paints;
  scatter?: string;
  corners?: "round" | "soft" | "square";
  font?: "sans" | "serif" | "rounded" | "mono";
  words?: { thinking?: string; thought?: string; tools?: string };
};

const FONTS = {
  serif: `"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif`,
  rounded: `ui-rounded, "SF Pro Rounded", "Yuanti SC", "PingFang SC", "HarmonyOS Sans SC", "Noto Sans SC", system-ui, sans-serif`,
  mono: `ui-monospace, SFMono-Regular, Menlo, "PingFang SC", "Noto Sans SC", monospace`
};
const CORNERS = {
  round: { bubble: 22, tip: 8, card: 22, button: 999, field: 22 },
  soft: { bubble: 12, tip: 4, card: 12, button: 9, field: 14 },
  square: { bubble: 3, tip: 0, card: 4, button: 3, field: 4 }
};
// Where the scattered characters stand in their tile, turned by how much, and how big: uneven, so it reads as strewn.
const STREWN = [[38, 56, -14, 26], [152, 34, 12, 19], [226, 104, -6, 27], [104, 136, 16, 21], [30, 208, 8, 23], [170, 206, -18, 25], [238, 250, 10, 18]];

type Colours = { bg: Rgb; accent: Rgb; text?: Rgb; you?: Rgb; them?: Rgb };

function coloursOf(paints: Paints, mode: string): Colours | { error: string } {
  const found: Partial<Record<keyof Paints, Rgb>> = {};
  for (const key of ["bg", "accent", "text", "you", "them"] as const) {
    if (paints[key] === undefined || paints[key] === "") continue;
    const rgb = rgbOf(paints[key]);
    if (!rgb) return { error: `${mode}.${key} is not a colour like #1f3f66: ${plain(paints[key], 40)}` };
    found[key] = rgb;
  }
  return found.bg && found.accent ? { ...found, bg: found.bg, accent: found.accent } : { error: `${mode} needs at least bg and accent.` };
}

/** The other half of the day in the same hues. */
function otherHalf({ bg, accent }: Colours, night: boolean): Colours {
  return night ? { bg: toned(bg, 0.955, 0.5), accent } : { bg: toned(bg, 0.085, 0.42), accent };
}

/** The four strengths of text and the accent as text, on one ground (or two that are close). */
function inks(text: Rgb, accent: Rgb, grounds: readonly Rgb[]) {
  const first = readable(text, grounds, 7);
  const fainter = (part: number, wanted: number) => hex(readable(mix(first, grounds[0], part), grounds, wanted));
  return [hex(first), fainter(0.16, 5.5), fainter(0.32, 4.6), fainter(0.42, 3.8), hex(readable(accent, grounds, 4.6))];
}

function half(colours: Colours): string[] {
  const { bg, accent } = colours;
  const night = luminance(bg) < 0.18;
  const text = colours.text ?? toned(bg, night ? 0.94 : 0.15, 0.4);
  const panel = mix(bg, WHITE, night ? 0.07 : 0.7);
  const raised = mix(bg, WHITE, night ? 0.1 : 0.85);
  const you = colours.you ?? panel;
  const them = colours.them ?? mix(bg, accent, night ? 0.26 : 0.24);
  const page = inks(text, accent, [bg, panel, raised]);
  const own = inks(text, accent, [you]);
  const theirs = inks(text, accent, [them]);
  const ink = rgbOf(page[0])!;
  const second = mix(accent, ink, 0.3);
  const state = (dark: string, light: string) => hex(readable(rgbOf(night ? dark : light)!, [bg, panel], 4.6));
  return [
    `color-scheme: ${night ? "dark" : "light"}`,
    `--bg: ${hex(bg)}`,
    `--nebula-a: ${sheer(accent, night ? 0.16 : 0.2)}`, `--nebula-b: ${sheer(them, night ? 0.3 : 0.4)}`, "--nebula-c: transparent", "--stars-opacity: 0",
    `--panel: ${hex(panel)}`, `--panel-strong: ${hex(raised)}`, `--glass: ${sheer(bg, 0.82)}`,
    `--sheet-bg: ${hex(raised)}`, `--input-bg: ${hex(mix(bg, night ? BLACK : WHITE, night ? 0.22 : 0.9))}`, `--scrim: ${night ? "rgba(0, 0, 0, .55)" : sheer(ink, 0.34)}`,
    `--line: ${sheer(ink, 0.15)}`, `--line-soft: ${sheer(ink, 0.08)}`, `--line-dash: ${sheer(ink, 0.3)}`,
    `--text-1: ${page[0]}`, `--text-2: ${page[1]}`, `--text-3: ${page[2]}`, `--text-4: ${page[3]}`,
    `--accent: ${hex(accent)}`, `--on-accent: ${hex(contrast(WHITE, accent) >= 4.5 ? WHITE : readable(mix(accent, BLACK, 0.8), [accent], 4.5))}`,
    `--accent-text: ${page[4]}`, `--accent-soft: ${sheer(accent, night ? 0.16 : 0.14)}`,
    `--violet: ${hex(second)}`, `--violet-text: ${hex(readable(second, [bg, panel], 4.6))}`, `--moon: ${hex(accent)}`,
    `--ok: ${night ? "#7bd3a0" : "#3e9a6a"}`, `--ok-text: ${state("#a7e6c2", "#2c7a52")}`, `--err: ${night ? "#f87171" : "#b23b31"}`, `--err-text: ${state("#fca5a5", "#b23b31")}`,
    `--shadow: ${night ? "0 8px 24px rgba(0, 0, 0, .28)" : `0 6px 18px ${sheer(ink, 0.08)}`}`,
    `--avatar-bg: ${hex(raised)}`, `--avatar-ring: ${sheer(accent, 0.5)}`,
    `--mine: ${hex(them)}`, `--mine-line: ${sheer(rgbOf(theirs[0])!, 0.16)}`,
    `--you: ${hex(you)}`, `--you-line: ${sheer(rgbOf(own[0])!, 0.13)}`,
    ...own.map((value, i) => `--you-${i + 1}: ${value}`),
    ...theirs.map((value, i) => `--them-${i + 1}: ${value}`)
  ];
}

const rule = (head: string, lines: readonly string[]) => `${head} {\n${lines.map((line) => `  ${line};`).join("\n")}\n}`;

/** Up to three characters or emoji, strewn over the backdrop. Letters and digits are a word gone astray, not a pattern. */
function strewn(asked: string | undefined): string[] {
  const all = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(String(asked ?? ""))].map((part) => part.segment);
  return [...new Set(all.filter((one) => !/^[\s\p{P}a-z0-9<>&]$/iu.test(one)))].slice(0, 3);
}
function backdrop(marks: readonly string[], colour: string, opacity: number): string {
  const drawn = STREWN.map(([x, y, turn, size], i) => `<text x="${x}" y="${y}" font-size="${size}" transform="rotate(${turn} ${x} ${y})">${marks[i % marks.length]}</text>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="270" height="270" fill="${colour}" opacity="${opacity}">${drawn}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** The words of the thinking line, as CSS strings. {n} in the one for tools is how many times. */
function wordLines(words: Painting["words"]): string[] {
  const text = (value: string | undefined) => plain(value, 24).replace(/["\\]/g, "");
  const tools = text(words?.tools);
  return [
    ...(text(words?.thinking) ? [`--word-thinking: "${text(words?.thinking)}"`] : []),
    ...(text(words?.thought) ? [`--word-thought: "${text(words?.thought)}"`] : []),
    ...(tools ? [`--word-tools: ${tools.split("{n}").slice(0, 2).map((part) => `"${part}"`).join(" counter(n) ")}`] : [])
  ];
}

/** A whole theme from a few colours, or what is wrong with them. */
export function paint(name: string, asked: Painting): { css: string } | { error: string } {
  const night = asked.dark && coloursOf(asked.dark, "dark");
  const day = asked.light && coloursOf(asked.light, "light");
  if (night && "error" in night) return night;
  if (day && "error" in day) return day;
  const given = night || day;
  if (!given) return { error: "Give dark or light, with at least bg and accent." };
  const dark = night || otherHalf(given, false);
  const light = day || otherHalf(given, true);
  const marks = strewn(asked.scatter);
  const words = wordLines(asked.words);
  const font = asked.font && asked.font !== "sans" ? FONTS[asked.font] : "";
  const corners = asked.corners ? CORNERS[asked.corners] : null;
  const bubble = (side: string, ground: string, line: string) => rule(`.row.${side} .bubble`, [
    `background: var(${ground})`, `border-color: var(${line})`, `color: var(--${side === "ai" ? "you" : "them"}-1)`,
    ...[1, 2, 3, 4].map((n) => `--text-${n}: var(--${side === "ai" ? "you" : "them"}-${n})`), `--accent-text: var(--${side === "ai" ? "you" : "them"}-5)`
  ]);
  const seen = (colours: Colours) => (luminance(colours.bg) < 0.18 ? 0.17 : 0.2);
  const parts = [
    `/* 名称：${nameOf(name)} */`,
    rule(":root", [...half(dark), ...words, ...(font ? [`--font: ${font}`] : []), ...(asked.font === "serif" || !font ? [] : [`--serif: ${font}`])]),
    rule(`:root[data-theme="light"]`, half(light)),
    bubble("ai", "--you", "--you-line"),
    bubble("me", "--mine", "--mine-line"),
    ...(marks.length ? [
      rule(".sky::after", ["opacity: 1", "background-size: 270px 270px", `background-image: ${backdrop(marks, hex(dark.accent), seen(dark))}`]),
      rule(`:root[data-theme="light"] .sky::after`, [`background-image: ${backdrop(marks, hex(light.accent), seen(light))}`])
    ] : []),
    ...(corners ? [
      rule(".row.ai .bubble", [`border-radius: ${corners.tip}px ${corners.bubble}px ${corners.bubble}px ${corners.tip}px`]),
      rule(".row.ai .bubble.first", [`border-radius: ${corners.bubble}px ${corners.bubble}px ${corners.bubble}px ${corners.tip}px`]),
      rule(".row.ai .bubble.last", [`border-radius: ${corners.tip}px ${corners.bubble}px ${corners.bubble}px ${corners.bubble}px`]),
      rule(".row.ai .bubble.first.last", [`border-radius: ${corners.bubble}px`]),
      rule(".row.me .bubble", [`border-radius: ${corners.bubble}px ${corners.bubble}px ${corners.tip}px ${corners.bubble}px`]),
      rule(".card, .list, .ccard, .page-card", [`border-radius: ${corners.card}px`]),
      rule(".btn, .btn.small", [`border-radius: ${corners.button}px`]),
      rule(".field", [`border-radius: ${corners.field}px`])
    ] : [])
  ];
  return { css: parts.join("\n\n") };
}

// ---- a theme as CSS ----

const NAMED = /\/\*[\s*!]*(?:主题)?(?:名称?|name|theme)\s*[:：]\s*([^\n*]{1,40})/i;
const nameOf = (name: string | undefined) => plain(name, 24).replace(/[*/]/g, "").trim() || "自定义";
export const lookName = (css: string) => NAMED.exec(css.slice(0, 2000))?.[1].trim() || "自定义";

/** The CSS with this name on its first line. */
export function named(css: string, name: string | undefined): string {
  if (!name?.trim()) return NAMED.test(css.slice(0, 2000)) ? css : `/* 名称：自定义 */\n${css}`;
  const line = `/* 名称：${nameOf(name)} */`;
  return NAMED.test(css.slice(0, 2000)) ? css.replace(/\/\*[\s*!]*(?:主题)?(?:名称?|name|theme)\s*[:：][^*]*\*\//i, () => line) : `${line}\n${css}`;
}

/** What stops this from being a theme, or what in it the page will leave out. The browser is what really reads it. */
export function checkCss(css: string): { error: string } | { notes: string[] } {
  if (bytesOf(css) > LOOK_MAX) return { error: `A theme is at most ${LOOK_MAX / 1024} KB.` };
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, (text) => (/^.data:/i.test(text) ? '"data"' : /^.https?:/i.test(text) ? '"https:"' : '""'));
  const opened = bare.split("{").length;
  if (opened < 2) return { error: "There is no CSS rule in this." };
  if (opened !== bare.split("}").length || bare.includes("/*")) return { error: "The CSS is not whole: a bracket or a comment is not closed." };
  return {
    notes: [
      ...(/@import|@font-face|https?:|url\(\s*["']?\/\//i.test(bare) ? ["Nothing is loaded from outside: @import, @font-face and links are left out."] : []),
      ...(!/:root\[data-theme=(?:"light"|'light'|light|"")\]/.test(bare) && !/data-theme/.test(bare) ? [`There is nothing for the light half: put its colours in :root[data-theme="light"].`] : [])
    ]
  };
}

// ---- the ones kept ----

export type Look = { id: string; name: string; css: string; at: number };

export class LookStore {
  constructor(private readonly sql: Sql) {
    sql`CREATE TABLE IF NOT EXISTS res_looks (id TEXT PRIMARY KEY, css TEXT NOT NULL, at INTEGER NOT NULL)`;
  }

  /** The newest from now on. The same CSS again (but for blanks around it) stays the one it was. `worn` is never the one let go. */
  keep(given: string, worn = ""): Look {
    const css = given.trim();
    const at = Math.max(Date.now(), (this.sql<{ at: number | null }>`SELECT MAX(at) AS at FROM res_looks`[0]?.at ?? 0) + 1);
    const id = this.idOf(css) || `t_${crypto.randomUUID().slice(0, 8)}`;
    this.sql`INSERT INTO res_looks (id, css, at) VALUES (${id}, ${css}, ${at}) ON CONFLICT (id) DO UPDATE SET at = excluded.at`;
    this.sql`DELETE FROM res_looks WHERE css <> ${worn.trim()} AND id NOT IN (SELECT id FROM res_looks ORDER BY at DESC LIMIT ${KEEP_LOOKS})`;
    return { id, name: lookName(css), css, at };
  }

  idOf(css: string): string {
    return css.trim() ? (this.sql<{ id: string }>`SELECT id FROM res_looks WHERE css = ${css.trim()}`[0]?.id ?? "") : "";
  }

  one(id: string): Look | null {
    const row = this.sql<{ id: string; css: string; at: number }>`SELECT id, css, at FROM res_looks WHERE id = ${id}`[0];
    return row ? { ...row, name: lookName(row.css) } : null;
  }

  /** Newest first. */
  all(): Look[] {
    return this.sql<{ id: string; css: string; at: number }>`SELECT id, css, at FROM res_looks ORDER BY at DESC`.map((row) => ({ ...row, name: lookName(row.css) }));
  }
}
