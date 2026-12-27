// A helper's own web searches, told to the resident: { "searched": { "query", "results" } }. Once when one starts (the
// resident treats the rest of the turn as one that has read the web), and once more with what it found when the helper
// says so: the resident learns from that, as from a search of its own.

// The search by its own name: Kiro gives it under _meta, agy beside the title (seen on kiro-cli 3.14 and agy 1.5.21).
const NAMES = new Set(["web_search", "search_web"]);
// By the title only for a helper that names no tool: a title may be the words searched for.
const WEB = /web[\s_-]*search|search(?:ing|ed)?[\s_-]*(?:the[\s_-]*)?(?:web|internet)\b/i;
const RESULTS_MAX = 12_000;

function isSearch(update) {
  const name = update._meta?.kiro?.toolName ?? update.name;
  return typeof name === "string" && name ? NAMES.has(name) : WEB.test(String(update.title ?? ""));
}

/** Kiro's results, { items: [{ Json: { results: [{ title, url, snippet, … }] } }] }, or null for anything else. */
function kiroResults(rawOutput) {
  const lists = (Array.isArray(rawOutput?.items) ? rawOutput.items : []).map((item) => item?.Json?.results).filter(Array.isArray);
  return lists.length ? lists.flat().map((one) => [one?.title, one?.url, one?.snippet].filter((part) => typeof part === "string" && part).join("\n")).filter(Boolean).join("\n\n") : null;
}

/** The words in what a tool call of ACP's came back with. */
function wordsOf({ content, rawOutput }) {
  const found = kiroResults(rawOutput);
  if (found !== null) return found.slice(0, RESULTS_MAX);
  const said = (Array.isArray(content) ? content : []).map((part) => part?.content?.text ?? part?.text).filter((text) => typeof text === "string" && text);
  const text = said.join("\n") || (typeof rawOutput === "string" ? rawOutput : rawOutput && typeof rawOutput === "object" ? JSON.stringify(rawOutput) : "");
  return text.slice(0, RESULTS_MAX);
}

/** Follows one ACP update; true when it is about a search. `open` holds the searches under way, by the id of their call. */
export function noteSearch(update, open, tell) {
  if (update?.sessionUpdate !== "tool_call" && update?.sessionUpdate !== "tool_call_update") return false;
  const id = String(update.toolCallId ?? "");
  const asked = update.rawInput?.query ?? update.rawInput?.search_term;
  if (!open.has(id)) {
    if (!isSearch(update)) return false;
    open.set(id, "");
    tell({ query: String(asked ?? ""), results: "" });
  }
  if (asked) open.set(id, String(asked));
  if (update.status !== "completed") return true;
  const results = wordsOf(update);
  if (results) tell({ query: open.get(id), results });
  open.delete(id);
  return true;
}
