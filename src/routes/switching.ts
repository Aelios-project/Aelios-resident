// For a moment after an update the Worker in front is the new version and a resident is still the one before, or is
// just being replaced. These are Cloudflare's own words; the errors carry nothing else to tell them by.
const SWITCHING = /RPC receiver does not implement the method|Durable Object reset because its code was updated/;

/** The answer when a call to a resident failed only because it is between two versions; null for any other failure. */
export function switchingAnswer(error: unknown): Response | null {
  if (!SWITCHING.test(String(error))) return null;
  return Response.json({ error: "正在更新，请稍后重试" }, { status: 503, headers: { "cache-control": "no-store", "retry-after": "5" } });
}
