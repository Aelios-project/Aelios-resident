// A turn through a helper that speaks ACP (Agent Client Protocol), signed in with the owner's own account. Today the
// plug is Kiro (plugs/kiro.mjs, `kiro-cli acp` on the owner's Kiro credits). A turn arrives over the box's outbound
// socket (link.mjs) as
//   { model, system, tools?, conversation?, messages, note?, results? }
// and its reply goes back as lines:
//                    { "text": "…" } …                    a piece of the reply
//                    { "tool": { id, name, input } } …    a call of the resident's tools the reply stops at
//                    { "image": { name, mimeType, data } } a picture the helper made (base64), just before the reply ends
//                    { "done": { "credits": n } }          the reply ended (n: what the helper reports, or null); with
//                                                          "toolsOff", why the model has none of the resident's tools, or null
//                                                          when it has them (not there: not known)
//                    { "error": "…" }                      instead of done when the turn failed
// The API key is not in the turn: the box adds its own (engines.mjs).
//
// messages is the conversation as [{ who: "User" | "You", text, mark, images? }], mark a hash of the conversation up to that
// message. With a conversation id, the box keeps one live helper session for it while it runs and sends only what is
// new (session.mjs, prompt.mjs); without one, the turn is on its own. Nothing is written down: the cloud keeps the
// conversation, and a session that is gone is seeded again from it. tools are the resident's (Messages API
// definitions); results are the tool_result blocks that answer the calls the reply before stopped at.

import { buildPrompt, materializeFiles, messagesProblem, plan, retainedMessages } from "./prompt.mjs";
import agy from "./plugs/agy.mjs";
import kiro from "./plugs/kiro.mjs";
import { byCall, byConversation, fingerprintOf, scrub, Session } from "./session.mjs";

const PLUGS = new Map([kiro, agy].map((plug) => [plug.name, plug]));

async function withFiles(session, messages, note, seed) {
  const retained = seed ? retainedMessages(messages) : messages;
  const materialized = await materializeFiles(session.work, retained);
  const omitted = messages.length - retained.length;
  return buildPrompt([...messages.slice(0, omitted), ...materialized], note, seed);
}

/** Checks a turn's body; the reason it cannot run, or null. */
export function problem(turn) {
  if (!turn || typeof turn !== "object") return "turn must be a JSON object";
  const plug = PLUGS.get(turn.helper ?? "kiro");
  if (!plug) return "unknown helper";
  if (typeof turn.system !== "string") return "no system prompt";
  if (turn.conversation !== undefined && (typeof turn.conversation !== "string" || !turn.conversation)) return "conversation must be a non-empty string";
  return messagesProblem(turn.messages, turn.conversation !== undefined) ?? plug.problem(turn);
}

/** A turn: the results a running turn waits on, or a new turn. Settles when its reply has ended. */
export async function takeTurn(turn, write, signal, ctx) {
  const results = Array.isArray(turn.results) ? turn.results : [];
  const sync = { count: turn.messages.length, hash: turn.messages.at(-1).mark };
  const waiter = byCall.get(results[0]?.tool_use_id);
  if (waiter?.answers(results)) return waiter.go(results, write, signal, sync);
  // A turn that waits on some of these calls but is not answered by this request waits for nothing now.
  for (const block of results) await byCall.get(block?.tool_use_id)?.drop("its calls were answered another way");
  const plug = PLUGS.get(turn.helper ?? "kiro");
  const key = turn.conversation ? `${plug.name}:${turn.conversation}` : null;
  const live = key ? byConversation.get(key) : null;
  // The live session carries on only if nothing it cannot change differs, and the conversation is what it was told.
  const next = live && !live.busy && live.fingerprint === fingerprintOf(turn, plug) ? plan(turn.messages, live.sync, turn.note) : null;
  const resume = next?.resume === true;
  if (!resume && signal.aborted) {
    write({ error: "cancelled" });
    return;
  }
  const session = resume ? live : new Session({ plug, turn, key, ctx });
  // Claim the conversation before doing any asynchronous work, including writing attachments for a reused session.
  session.opening = true;
  if (key && !resume) byConversation.set(key, session);
  const checkActive = () => {
    if (session.dropped || signal.aborted) throw new Error(session.dropReason ?? "cancelled");
  };
  try {
    if (!resume) {
      // A compacted, edited or busy conversation starts with a new session.
      await live?.drop("replaced");
      checkActive();
      await session.open(signal);
    }
    const planned = next ?? plan(turn.messages, null, turn.note);
    const messages = resume ? planned.fresh : planned.spoken;
    const input = plug.acceptsFiles && messages.some((message) => message.files?.length)
      ? await withFiles(session, messages, turn.note, !resume)
      : planned.input;
    checkActive();
    session.opening = false;
    return session.prompt(input, write, signal, sync);
  } catch (error) {
    const reason = session.dropReason ?? (signal.aborted ? "cancelled" : null);
    await session.drop(reason ?? "failed");
    write({ error: scrub(reason ?? (error instanceof Error ? error.message : String(error)), session.apiKey, session.secret).slice(0, 400) });
  }
}
