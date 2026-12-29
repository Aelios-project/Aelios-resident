// Which of Aelios' assistants a resident talks as, when nobody has said (aelios-admin.ts linkAssistant). Two residents
// never get the same one from here: a guess would mix two people's memories. Only looks at names, asks nothing.

export type Assistant = Record<string, unknown> & { slug?: unknown; namespace?: unknown; keys?: unknown; models?: unknown; assistantName?: unknown };
/** What another resident on the same Aelios talks as ("" for the key's first assistant) and remembers in. */
export type Taken = { identity: string; namespace: string };
export type Found = { keep: true } | { claim: Assistant } | { create: { slug: string; namespace: string } } | { choose: Assistant[] };

/** Aelios' main key, as an assistant names the keys it answers to. */
export const MAIN_KEY = "CHATBOX_API_KEY";
const FIRST = "default";
/** Aelios' own addresses (its src/gateway/config.ts), which no assistant can be named. */
const RESERVED = ["v1", "api", "admin", "health", "mcp", "memory-mcp", "memory-admin", "guide-dog"];

export const slugOf = (one: Assistant): string => (typeof one.slug === "string" ? one.slug : "");
/** Where it remembers: its own name's space until another is given. */
export const spaceOf = (one: Assistant): string => (typeof one.namespace === "string" && one.namespace) || slugOf(one);

/**
 * The first resident takes the only assistant nobody else talks as, unless another remembers in its space too: then, and
 * among several, the user chooses. Another resident takes the assistant with its own name and no other, in whatever space
 * the user gave that. With none to take, a new one, in a space nobody has.
 * `keep`: what it talks as now ("" for the key's first), which stays while it is there, whoever else does too.
 * `back`: it was that one's before it went to another Aelios, and remembered in this space: only while no other resident has
 * either by now, or else the user chooses. `pick`: the user's choice, "" for a new one, or null: not chosen yet.
 */
export function findAssistant(assistants: Assistant[], others: Taken[], id: string, keep?: string, pick?: string | null, back?: string): Found {
  const open = assistants.filter((one) => slugOf(one) && Array.isArray(one.keys) && one.keys.includes(MAIN_KEY));
  const used = new Set(others.map((one) => one.identity || (open[0] ? slugOf(open[0]) : "")));
  const free = open.filter((one) => !used.has(slugOf(one)));
  if (pick === null) return { choose: free };
  const kept = pick === undefined && keep !== undefined && open.find((one) => !keep || slugOf(one) === keep);
  if (kept) return back !== undefined && (!free.includes(kept) || others.some((one) => one.namespace === back)) ? { choose: free } : { keep: true };
  const picked = pick && free.find((one) => slugOf(one) === pick);
  if (picked) return { claim: picked };
  // The one picked is gone or taken by now.
  if (pick) return { choose: free };
  const first = id === FIRST;
  if (first && pick === undefined && free.length) {
    return free.length === 1 && !others.some((one) => one.namespace === spaceOf(free[0])) ? { claim: free[0] } : { choose: free };
  }

  const base = first ? "home" : id;
  const spaces = new Set([...assistants.map(spaceOf), ...others.map((one) => one.namespace)]);
  for (let n = 1; ; n += 1) {
    const slug = n === 1 ? base : `${base}-${n}`;
    const namespace = first && n === 1 ? "default" : slug;
    const there = assistants.find((one) => slugOf(one).toLowerCase() === slug);
    // One with a number is this resident's own from an earlier try that was cut off.
    if (there && !first && slugOf(there) === slug && free.includes(there) && (n === 1 || spaceOf(there) === slug)) return { claim: there };
    if (!there && !RESERVED.includes(slug) && !spaces.has(namespace)) return { create: { slug, namespace } };
  }
}

/** Whether an assistant has memory for a model already, by the patterns Aelios matches names with. */
export function remembers(models: unknown[], model: string): boolean {
  const names = [model, model.slice(model.lastIndexOf("/") + 1)];
  return models.some((pattern) => {
    const source = String(pattern).split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
    return names.some((name) => new RegExp(`^${source}$`, "i").test(name));
  });
}
