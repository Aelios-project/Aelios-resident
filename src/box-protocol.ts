// The wire between the resident's box hub (box-hub.ts) and a box (acp-box/), `aelios-box/1`. The box dials out: it
// opens a WebSocket to the resident and keeps it. Frames are JSON text. A frame with a field the protocol does not
// name is refused, and nothing in a frame is ever a credential: the helper's keys stay on the box machine.
//
//   box -> resident   { t: "hello", proto, name, plugs, down }   first frame: the machine's name, the plugs it offers, and
//                                                          the plugs it has but cannot use now ({ plug: one-line reason })
//                     { t: "line", id, line }              one NDJSON line of turn `id` (text, tool, done, error …)
//                     { t: "end", id }                     turn `id` is over
//                     { t: "quota", plugs }                what each plug has left ({ plug: QuotaReport }), only as the
//                                                          answer to the resident's ask: one frame per plug as it is read,
//                                                          then `plugs: {}` for "done". A bad entry is dropped, not refused
//   resident -> box   { t: "turn", id, plug, body }        a turn for one plug; `body` is what the plug takes
//                     { t: "cancel", id }                  stop turn `id`
//                     { t: "quota" }                       ask what each plug has left (a box that does not know it
//                                                          ignores it, so an older box never answers)
//
// "ping" / "pong" are plain strings answered by the runtime without waking the hub (hibernation).
// A box that answers quota asks says so on the upgrade, in FEATURES_HEADER ("quota"); a field in hello would make an
// older resident refuse a newer box. The header is only a hint for how long to wait: a proxy in front of the resident
// may drop it, so every online box is asked.

export const BOX_PROTOCOL = "aelios-box/1";
export const FEATURES_HEADER = "x-aelios-box-features";
export const VERSION_HEADER = "x-aelios-box-version";
const BOX_VERSION_BAD = /[^0-9A-Za-z._+-]/;
export const PLUG_NAME = /^[a-z][a-z0-9-]{0,19}$/;
export const TURN_ID = /^[0-9a-f]{32}$/;
export const BOX_NAME_MAX = 60;
export const MAX_PLUGS = 8;
export const REASON_MAX = 140;
/** Close code for a box whose token was revoked or is wrong: it stops for good. */
export const CLOSE_REVOKED = 4401;
/** Close code for a box that sent a frame the protocol does not allow. */
export const CLOSE_PROTOCOL = 4400;

/** The plug that serves a model id, by its prefix; null for a model no box serves. */
const PREFIXES: [string, string][] = [
  ["kiro/", "kiro"],
  ["agy/", "agy"],
  ["codex/", "codex"],
  ["claude-code/", "claude"]
];
export function plugOfModel(id: string): string | null {
  return PREFIXES.find(([prefix]) => id.startsWith(prefix))?.[1] ?? null;
}

/** One meter of a helper's: `left` is the percent still there (0-100) or null when unknown; times are milliseconds. */
export type QuotaMeter = { name: string; left: number | null; used?: number; limit?: number; unit?: string; resetsAt?: number; expiresAt?: number };
/** What one plug has left, as its box read it at `at`. No meters and an `error` or `note`: the helper cannot tell. */
/** `off`: quota reading is turned off for this helper on the box (it runs nothing for it). */
export type QuotaReport = { at: number; plan?: string; note?: string; error?: string; off?: true; meters: QuotaMeter[] };
export const MAX_METERS = 12;

export type BoxFrame =
  | { t: "hello"; proto: string; name: string; plugs: string[]; down: Record<string, string> }
  | { t: "line"; id: string; line: Record<string, unknown> }
  | { t: "end"; id: string }
  | { t: "quota"; plugs: Record<string, QuotaReport> };

const FIELDS: Record<string, string[]> = { hello: ["t", "proto", "name", "plugs", "down"], line: ["t", "id", "line"], end: ["t", "id"], quota: ["t", "plugs"] };
// eslint-disable-next-line no-control-regex
const text = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, max) : "");
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** A box's reported version when it is a short safe token; missing or invalid values become null. */
export function cleanVersion(value: unknown): string | null {
  return typeof value === "string" && value.length >= 1 && value.length <= 32 && !BOX_VERSION_BAD.test(value) ? value : null;
}

/** A report as the resident keeps it: only the fields named above, with their types and lengths; others are dropped. */
export function cleanQuota(value: unknown, now = Date.now()): QuotaReport | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const given = value as Record<string, unknown>;
  const at = num(given.at);
  const report: QuotaReport = { at: at !== undefined && at > 0 && at <= now ? at : now, meters: [] };
  if (given.off === true) report.off = true;
  for (const key of ["plan", "note", "error"] as const) {
    const said = text(given[key], key === "plan" ? 60 : REASON_MAX);
    if (said) report[key] = said;
  }
  for (const meter of Array.isArray(given.meters) ? given.meters.slice(0, MAX_METERS) : []) {
    if (!meter || typeof meter !== "object") continue;
    const m = meter as Record<string, unknown>;
    const left = num(m.left);
    const out: QuotaMeter = { name: text(m.name, 60) || "?", left: left === undefined ? null : Math.min(100, Math.max(0, left)) };
    for (const key of ["used", "limit", "resetsAt", "expiresAt"] as const) {
      const n = num(m[key]);
      if (n !== undefined && n >= 0) out[key] = n;
    }
    const unit = text(m.unit, 20);
    if (unit) out.unit = unit;
    report.meters.push(out);
  }
  return report;
}

/** A frame of a box, or null when it is not one the protocol names (unknown field, wrong type, bad id). */
export function parseBoxFrame(raw: string | ArrayBuffer): BoxFrame | null {
  if (typeof raw !== "string") return null;
  let frame: unknown;
  try {
    frame = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!frame || typeof frame !== "object" || Array.isArray(frame)) return null;
  const body = frame as Record<string, unknown>;
  const allowed = typeof body.t === "string" ? FIELDS[body.t] : undefined;
  if (!allowed || Object.keys(body).some((key) => !allowed.includes(key))) return null;
  if (body.t === "hello") {
    const { proto, name, plugs } = body;
    if (proto !== BOX_PROTOCOL || typeof name !== "string" || !Array.isArray(plugs)) return null;
    if (plugs.length > MAX_PLUGS || plugs.some((plug) => typeof plug !== "string" || !PLUG_NAME.test(plug))) return null;
    // eslint-disable-next-line no-control-regex
    const clean = name.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, BOX_NAME_MAX) || "Box";
    const down: Record<string, string> = {};
    const given = body.down === undefined ? {} : body.down;
    if (!given || typeof given !== "object" || Array.isArray(given) || Object.keys(given).length > MAX_PLUGS) return null;
    for (const [plug, reason] of Object.entries(given)) {
      if (!PLUG_NAME.test(plug) || typeof reason !== "string") return null;
      // eslint-disable-next-line no-control-regex
      down[plug] = reason.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, REASON_MAX);
    }
    return { t: "hello", proto, name: clean, plugs: [...new Set(plugs as string[])].filter((plug) => !(plug in down)), down };
  }
  if (body.t === "quota") {
    const given = body.plugs;
    if (!given || typeof given !== "object" || Array.isArray(given)) return null;
    const plugs: Record<string, QuotaReport> = {};
    // A quota reading is not worth a box's connection (and its turns): an entry that is wrong is only dropped.
    for (const [plug, report] of Object.entries(given).slice(0, MAX_PLUGS)) {
      const clean = PLUG_NAME.test(plug) ? cleanQuota(report) : null;
      if (clean) plugs[plug] = clean;
    }
    return { t: "quota", plugs };
  }
  if (typeof body.id !== "string" || !TURN_ID.test(body.id)) return null;
  if (body.t === "end") return { t: "end", id: body.id };
  if (!body.line || typeof body.line !== "object" || Array.isArray(body.line)) return null;
  return { t: "line", id: body.id, line: body.line as Record<string, unknown> };
}
