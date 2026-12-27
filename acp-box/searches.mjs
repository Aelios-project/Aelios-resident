// A helper's own web searches, told to the resident: { "searched": { "query", "results" } }. Once when one starts (the
// resident treats the rest of the turn as one that has read the web), and once more with what it found when the helper
// says so: the resident learns from that, as from a search of its own.

const WEB = /web[\s_-]*search|search(?:ing|ed)?[\s_-]*(?:the[\s_-]*)?(?:web|internet)\b/i;
const RESULTS_MAX = 12_000;

/** The words in what a tool call of ACP's came back with. */
function wordsOf({ content, rawOutput }) {
  const said = (Array.isArray(content) ? content : []).map((part) => part?.content?.text ?? part?.text).filter((text) => typeof text === "string" && text);
  const text = said.join("\n") || (typeof rawOutput === "string" ? rawOutput : rawOutput && typeof rawOutput === "object" ? JSON.stringify(rawOutput) : "");
  return text.slice(0, RESULTS_MAX);
}

/** Follows one ACP update. `open` holds the searches under way, by the id of their call. */
export function noteSearch(update, open, tell) {
  if (update?.sessionUpdate !== "tool_call" && update?.sessionUpdate !== "tool_call_update") return;
  const id = String(update.toolCallId ?? "");
  const asked = update.rawInput?.query ?? update.rawInput?.search_term;
  if (!open.has(id)) {
    if (!WEB.test(String(update.title ?? ""))) return;
    open.set(id, "");
    tell({ query: String(asked ?? ""), results: "" });
  }
  if (asked) open.set(id, String(asked));
  if (update.status !== "completed") return;
  const results = wordsOf(update);
  if (results) tell({ query: open.get(id), results });
  open.delete(id);
}
