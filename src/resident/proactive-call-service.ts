import { tool, type ToolSet, type UIMessage } from "ai";
import { z } from "zod";
import { aeliosConfig, ingest } from "../aelios";
import { stamp } from "../prompts";
import {
  PROACTIVE_CALL_TOOL, PROACTIVE_CALL_TOOL_DESCRIPTION, ProactiveCallStore, incomingCallView,
  normalizeCallContent, proactiveCallAnsweredNote, proactiveCallFallbackNote, proactiveCallOnlineMs,
  proactiveCallRingMs, staleErrorOf, type IncomingCallView, type ProactiveCall, type ProactiveCallContent,
  type ProactiveCallStaleReason
} from "../proactive-call";
import { inQuietHours, quietHoursOf } from "../quiet-hours";
import type { Sql } from "../sticker-store";
import { SPEAK_MAX_CHARS, speakable, speakingGap } from "../voice";

const WEB_AWAY_MS = 20_000;

type CallHost = {
  sql: Sql;
  residentId: string;
  cfg(): Env;
  timeZone(): string;
  activeRequestId(): string | undefined;
  storage: Pick<DurableObjectStorage, "get" | "put">;
  scheduleTimeout(when: Date, id: string): Promise<{ id: string }>;
  cancelSchedule(id: string): Promise<boolean>;
  addMessages(messages: UIMessage[]): Promise<void>;
  stopHeartbeats(): Promise<void>;
  planIdleLetter(activity: boolean): Promise<void>;
  speakOpening(id: string, opening: string): void;
  postProactiveReply(text: string, id: string): Promise<void>;
  webChanged(): void;
  webHistoryChanged(): void;
  waitUntil(work: Promise<unknown>): void;
};

/** A resident's incoming calls, persisted fallback delivery, and knowledge of whether its web door is open. */
export class ProactiveCallService {
  #store?: ProactiveCallStore;
  #proactiveTurns = new Set<string>();
  #turnCall = new Set<string>();
  #webSeenAt = 0;
  #webSeenPersistedAt = 0;

  constructor(private readonly host: CallHost) {}

  startTurn(requestId: string, eligible: boolean): void {
    if (this.#proactiveTurns.size > 20) this.#proactiveTurns.clear();
    if (this.#turnCall.size > 20) this.#turnCall.clear();
    if (eligible) this.#proactiveTurns.add(requestId);
  }

  clearTurn(requestId: string): void {
    this.#proactiveTurns.delete(requestId);
    this.#turnCall.delete(requestId);
  }

  hasTurnCall(requestId: string): boolean {
    return this.#turnCall.has(requestId);
  }

  isWebAway(now = Date.now()): boolean {
    return now - this.#webSeenAt > WEB_AWAY_MS;
  }

  touchWebSeen(now = Date.now()): void {
    this.#webSeenAt = now;
  }

  incoming(now: number): IncomingCallView | null {
    return this.canOffer(now) ? incomingCallView(this.proactiveCalls().active(now), this.host.residentId) : null;
  }

  private proactiveCalls(): ProactiveCallStore {
    return this.#store ??= new ProactiveCallStore(this.host.sql);
  }

  isOn(): boolean {
    return this.host.cfg().PROACTIVE_CALL?.trim().toLowerCase() === "on";
  }

  canOffer(now = Date.now()): boolean {
    return this.isOn() && !speakingGap(this.host.cfg()) && !inQuietHours(quietHoursOf(this.host.cfg().QUIET_HOURS), now, this.host.timeZone());
  }

  noteWebSeen(now = Date.now()): void {
    this.touchWebSeen(now);
    if (this.isOn() && now - this.#webSeenPersistedAt >= 10_000) {
      this.#webSeenPersistedAt = now;
      this.host.waitUntil(this.host.storage.put("web_seen_at", now));
    }
  }

  private async lastWebSeen(): Promise<number> {
    const stored = (await this.host.storage.get<number>("web_seen_at")) ?? 0;
    return Math.max(this.#webSeenAt, stored);
  }

  tools(): ToolSet {
    if (!this.isOn() || speakingGap(this.host.cfg())) return {};
    return {
      [PROACTIVE_CALL_TOOL]: tool({
        description: PROACTIVE_CALL_TOOL_DESCRIPTION,
        inputSchema: z.object({
          opening: z.string().describe("What you will say aloud first as soon as they answer the call."),
          fallback: z.string().describe("A short proactive message to leave instead if they decline, miss it, or the web page is closed."),
          topic: z.string().optional().describe("Optional short subtitle (a few words) for the incoming call prompt.")
        }),
        execute: ({ opening, fallback, topic }) => {
          const now = Date.now();
          const requestId = this.host.activeRequestId() ?? "";
          if (!requestId || !this.#proactiveTurns.has(requestId)) {
            return "Not placed: proactive calls can only be started during a scheduled check-in, heartbeat, or alarm.";
          }
          if (this.#turnCall.has(requestId)) return "Not placed: a call was already placed in this turn.";
          if (!this.isOn()) return "Not placed: proactive calls are turned off.";
          if (speakingGap(this.host.cfg())) return "Not placed: voice is not configured.";
          if (inQuietHours(quietHoursOf(this.host.cfg().QUIET_HOURS), now, this.host.timeZone())) {
            return "Not placed: it is quiet hours now.";
          }
          const cleaned = normalizeCallContent({ opening, fallback, topic });
          if ("error" in cleaned) return `Not placed: ${cleaned.error}`;
          const spokenOpening = speakable(cleaned.opening);
          if (!spokenOpening) return "Not placed: opening has nothing to say aloud.";
          if (spokenOpening.length > SPEAK_MAX_CHARS) {
            return `Not placed: opening is too long to speak (${spokenOpening.length} characters; at most ${SPEAK_MAX_CHARS}).`;
          }
          if (this.proactiveCalls().active(now)) return "Not placed: a call is already ringing.";
          this.#turnCall.add(requestId);
          return "Placed: your web call is being placed now. Reply with just SKIP and do not send another text message.";
        }
      })
    };
  }

  async commit(id: string, content: ProactiveCallContent): Promise<void> {
    const lastSeen = await this.lastWebSeen();
    const now = Date.now();
    if (!this.canOffer(now)) return;
    const online = lastSeen > 0 && now - lastSeen <= proactiveCallOnlineMs(this.host.cfg().PROACTIVE_CALL_ONLINE_SECONDS);
    const expiresAt = online ? now + proactiveCallRingMs(this.host.cfg().PROACTIVE_CALL_RING_SECONDS) : null;
    const call = this.proactiveCalls().start({ ...content, id, now, expiresAt });
    if (!call) return;
    try {
      await this.armProactiveCallTimeout(call);
    } catch (error) {
      console.error("proactive-call: failed to arm timeout schedule", { id: call.id, error: error instanceof Error ? error.name : typeof error });
    }
    if (call.status === "missed") await this.deliverProactiveFallback(call);
  }

  private async armProactiveCallTimeout(call: ProactiveCall): Promise<void> {
    const due = Math.max(Date.now(), call.expiresAt);
    const scheduled = await this.host.scheduleTimeout(new Date(Math.ceil(due / 1000) * 1000), call.id);
    const store = this.proactiveCalls();
    if (store.get(call.id)?.status === "ringing") store.setScheduleId(call.id, scheduled.id);
  }

  async cancelRingingCalls(reason: "user_replied" | "config_off"): Promise<void> {
    const cancelled = this.proactiveCalls().cancelRinging(Date.now(), reason);
    for (const call of cancelled) {
      if (call.scheduleId) await this.host.cancelSchedule(call.scheduleId).catch(() => false);
    }
    if (cancelled.length) this.host.webChanged();
  }

  async expireOverdueProactiveCalls(now = Date.now()): Promise<void> {
    const store = this.proactiveCalls();
    for (const call of store.expiredRinging(now)) {
      const expired = store.expire(call.id, now);
      if (expired) {
        await this.deliverProactiveFallback(expired);
        if (expired.scheduleId) await this.host.cancelSchedule(expired.scheduleId).catch(() => false);
      }
    }
  }

  async recover(): Promise<void> {
    const store = this.proactiveCalls();
    if (!this.isOn() || speakingGap(this.host.cfg())) await this.cancelRingingCalls("config_off");
    for (const call of [...store.allRinging(), ...store.pendingFallbacks()]) {
      await this.armProactiveCallTimeout(call);
    }
  }

  async proactiveCallTimeout(payload: { id: string }): Promise<void> {
    const store = this.proactiveCalls();
    const call = store.get(payload.id);
    if (!call) return;
    const now = Date.now();
    if (call.status === "ringing" && now < call.expiresAt) {
      await this.armProactiveCallTimeout(call);
      return;
    }
    const resolved = call.status === "ringing" ? store.expire(call.id, now) : call;
    if (resolved) await this.deliverProactiveFallback(resolved);
  }

  private async deliverProactiveFallback(call: ProactiveCall): Promise<string | null> {
    if (call.fallbackSentAt !== null || (call.status !== "declined" && call.status !== "missed")) return call.messageId || null;
    const at = call.resolvedAt ?? Date.now();
    const replyId = `call_fb_a_${call.id}`;
    const fallback = call.fallback;
    await this.host.addMessages([{
      id: `call_fb_u_${call.id}`,
      role: "user",
      parts: [{ type: "text", text: proactiveCallFallbackNote(call.reason, stamp(new Date(at), this.host.timeZone())) }],
      metadata: { at }
    }, {
      id: replyId,
      role: "assistant",
      parts: [{ type: "text", text: fallback }],
      metadata: { at }
    }]);
    const store = this.proactiveCalls();
    const now = Date.now();
    if (!store.claimFallbackDelivery(call.id, now)) return replyId;
    store.setMessageId(call.id, replyId);
    await this.host.storage.put("said_at", now);
    this.host.webHistoryChanged();
    this.host.waitUntil(this.host.postProactiveReply(fallback, replyId).catch((error) =>
      console.error("proactive-call: fallback delivery failed", { id: call.id, error: error instanceof Error ? error.name : typeof error })
    ));
    const memory = aeliosConfig(this.host.cfg());
    if (memory) {
      this.host.waitUntil(ingest(memory, [{ role: "assistant", content: fallback }], "aelios-resident:checkin"));
    }
    return replyId;
  }

  async webAnswerProactiveCall(input: { id?: unknown; residentId?: unknown; clientId?: unknown }): Promise<
    | { status: "answered"; id: string; residentId: string; messageId: string; opening: string }
    | { status: "stale"; reason: ProactiveCallStaleReason; error: string }
    | { error: string }
  > {
    const id = typeof input.id === "string" ? input.id.trim() : "";
    if (!id) return { error: "缺少来电编号" };
    if (typeof input.residentId === "string" && input.residentId.trim() && input.residentId.trim() !== this.host.residentId) {
      return { status: "stale", reason: "wrong_resident", error: staleErrorOf("wrong_resident") };
    }
    const clientId = typeof input.clientId === "string" ? input.clientId : "";
    const now = Date.now();
    this.noteWebSeen(now);
    const store = this.proactiveCalls();
    if (!this.canOffer(now) && store.get(id)?.status === "ringing") await this.cancelRingingCalls("config_off");
    const claimed = store.answer(id, now, clientId);
    if (!claimed.ok) {
      if (claimed.expiredCall) {
        await this.deliverProactiveFallback(claimed.expiredCall);
        if (claimed.expiredCall.scheduleId) await this.host.cancelSchedule(claimed.expiredCall.scheduleId).catch(() => false);
      }
      return { status: "stale", reason: claimed.reason, error: staleErrorOf(claimed.reason) };
    }
    const call = claimed.call;
    if (call.scheduleId) await this.host.cancelSchedule(call.scheduleId).catch(() => false);
    const replyId = `call_ans_a_${call.id}`;
    await this.host.addMessages([{
      id: `call_ans_u_${call.id}`,
      role: "user",
      parts: [{ type: "text", text: proactiveCallAnsweredNote(stamp(new Date(now), this.host.timeZone())) }],
      metadata: { at: now }
    }, {
      id: replyId,
      role: "assistant",
      parts: [{ type: "text", text: call.opening }],
      metadata: { at: now }
    }]);
    store.setMessageId(call.id, replyId);
    await this.host.storage.put("said_at", now);
    await this.host.storage.put("their_last_at", now);
    await this.host.storage.put("wrote_since_letter", true);
    await this.host.stopHeartbeats();
    await this.host.planIdleLetter(true);
    this.host.speakOpening(replyId, call.opening);
    const memory = aeliosConfig(this.host.cfg());
    if (memory) {
      this.host.waitUntil(ingest(memory, [{ role: "assistant", content: call.opening }], "aelios-resident:checkin"));
    }
    this.host.webHistoryChanged();
    return { status: "answered", id: call.id, residentId: this.host.residentId, messageId: replyId, opening: call.opening };
  }

  async webDeclineProactiveCall(input: { id?: unknown; residentId?: unknown; clientId?: unknown }): Promise<
    | { status: "declined"; id: string; residentId: string; messageId: string | null }
    | { status: "stale"; reason: ProactiveCallStaleReason; error: string }
    | { error: string }
  > {
    const id = typeof input.id === "string" ? input.id.trim() : "";
    if (!id) return { error: "缺少来电编号" };
    if (typeof input.residentId === "string" && input.residentId.trim() && input.residentId.trim() !== this.host.residentId) {
      return { status: "stale", reason: "wrong_resident", error: staleErrorOf("wrong_resident") };
    }
    const clientId = typeof input.clientId === "string" ? input.clientId : "";
    const now = Date.now();
    this.noteWebSeen(now);
    const store = this.proactiveCalls();
    const claimed = store.decline(id, now, clientId);
    if (!claimed.ok) {
      if (claimed.expiredCall) {
        await this.deliverProactiveFallback(claimed.expiredCall);
        if (claimed.expiredCall.scheduleId) await this.host.cancelSchedule(claimed.expiredCall.scheduleId).catch(() => false);
      }
      return { status: "stale", reason: claimed.reason, error: staleErrorOf(claimed.reason) };
    }
    const call = claimed.call;
    const messageId = await this.deliverProactiveFallback(call);
    if (call.scheduleId) await this.host.cancelSchedule(call.scheduleId).catch(() => false);
    return { status: "declined", id: call.id, residentId: this.host.residentId, messageId };
  }
}
