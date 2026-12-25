import { tool, type ToolSet, type UIMessage } from "ai";
import { z } from "zod";
import {
  AlarmStore,
  CANCEL_ALARM_DESCRIPTION,
  LIST_ALARMS_DESCRIPTION,
  MAX_ALARMS,
  SET_ALARM_DESCRIPTION,
  alarmNote,
  localOf,
  nextRing,
  parseAt,
  parseRule,
  planAlarm,
  ruleInWords,
  type Alarm,
  type AlarmInput
} from "../alarms";
import { proactiveCallPromptHint } from "../proactive-call";
import { stamp } from "../prompts";
import type { Sql } from "../sticker-store";

type AlarmHost = {
  sql: Sql;
  env: Pick<Env, "ALARM_MINUTE_SECONDS">;
  cfg(): Pick<Env, "ALARMS">;
  timeZone(): string;
  requestId(): string | undefined;
  writingLetter(): boolean;
  fromUser(id: string): boolean;
  canOfferProactiveCall(now: number): boolean;
  schedule(when: Date, callback: "alarmRings", payload: { id: string; at: number }, options: { idempotent: true }): Promise<{ id: string }>;
  cancelSchedule(id: string): Promise<boolean>;
  submitMessages(messages: UIMessage[], options: { submissionId: string; idempotencyKey: string }): Promise<unknown>;
  inspectSubmission(id: string): Promise<unknown>;
};

/** Owns the schedule, recovery and delivery of a resident's alarms. */
export class AlarmsService {
  constructor(private readonly host: AlarmHost) {}

  #alarmStore: AlarmStore | null = null;

  private alarms(): AlarmStore {
    this.#alarmStore ??= new AlarmStore(this.host.sql);
    return this.#alarmStore;
  }

  count(): number { return this.alarms().all().length; }

  // Off unless they turn it on: a ring after an hour of quiet pays for the whole conversation again.
  alarmsOn(): boolean {
    return this.host.cfg().ALARMS?.trim().toLowerCase() === "on";
  }

  /** A minute, shorter in the local tests (ALARM_MINUTE_SECONDS). */
  private minuteMs(): number {
    const seconds = Number(this.host.env.ALARM_MINUTE_SECONDS);
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 60_000;
  }

  /** set_alarm, list_alarms and cancel_alarm, when ALARMS is on. The descriptions never change, for the cache. */
  alarmTools(): ToolSet {
    if (!this.alarmsOn()) return {};
    return {
      set_alarm: tool({
        description: SET_ALARM_DESCRIPTION,
        inputSchema: z.object({
          note: z.string().describe("What it is for, written to yourself: you read it when it rings."),
          in_minutes: z.number().optional().describe("Ring once, this many minutes from now."),
          at: z.string().optional().describe('Ring once at their local time: "2026-10-24 21:30", or "21:30" for the next time the clock shows it.'),
          repeat: z
            .string()
            .optional()
            .describe('Ring again and again: "every day at 21:30", "every weekday at 08:00", "every week on sat,sun at 10:00" or "every 3 hours".')
        }),
        execute: async (input) => this.setAlarm(input)
      }),
      list_alarms: tool({
        description: LIST_ALARMS_DESCRIPTION,
        inputSchema: z.object({}),
        execute: async () => ({ alarms: this.alarms().all().map((alarm) => this.alarmForModel(alarm)) })
      }),
      cancel_alarm: tool({
        description: CANCEL_ALARM_DESCRIPTION,
        inputSchema: z.object({ id: z.string().describe("The alarm's id, a_…") }),
        execute: async ({ id }) => ((await this.removeAlarm(id.trim())) ? { cancelled: id.trim() } : { error: `No alarm ${id}. list_alarms shows them.` })
      })
    };
  }

  private alarmForModel(alarm: Alarm): Record<string, string> {
    return { id: alarm.id, note: alarm.note, rings: stamp(new Date(alarm.next), this.host.timeZone()), ...(alarm.repeat ? { repeat: alarm.repeat } : {}) };
  }

  private async setAlarm(input: AlarmInput): Promise<Record<string, unknown>> {
    const id = this.host.requestId();
    if (!id || this.host.writingLetter()) return { error: "Not set: no alarms from this turn." };
    const now = Date.now();
    const plan = planAlarm(input, now, this.host.timeZone(), this.host.fromUser(id), this.minuteMs());
    if ("error" in plan) return plan;
    const added = this.alarms().add(input.note ?? "", plan.next, plan.repeat, now);
    if ("error" in added) return added;
    try {
      await this.armAlarm(added, plan.next);
    } catch (error) {
      // Not left behind unarmed, taking a place and never ringing.
      this.alarms().remove(added.id);
      return { error: `Not set: ${error instanceof Error ? error.message : String(error)}` };
    }
    return { ...this.alarmForModel(this.alarms().get(added.id) ?? added), status: "Set. When it rings you get your note back." };
  }

  /** Point the alarm's one schedule at its next ring. */
  private async armAlarm(alarm: Alarm, next: number): Promise<void> {
    if (alarm.next !== next) this.alarms().next(alarm.id, next);
    try {
      const schedule = await this.host.schedule(new Date(next), "alarmRings", { id: alarm.id, at: next }, { idempotent: true });
      if (alarm.scheduleId && alarm.scheduleId !== schedule.id) await this.host.cancelSchedule(alarm.scheduleId).catch(() => false);
      this.alarms().armed(alarm.id, next, schedule.id);
    } catch (error) {
      if (alarm.next !== next) this.alarms().next(alarm.id, alarm.next);
      throw error;
    }
  }

  private async removeAlarm(id: string): Promise<boolean> {
    const alarm = this.alarms().get(id);
    if (!alarm) return false;
    if (alarm.scheduleId) await this.host.cancelSchedule(alarm.scheduleId).catch(() => false);
    return this.alarms().remove(id);
  }

  /** A new time zone moves the repeating alarms' wall-clock times with it. */
  async rearmAlarms(): Promise<void> {
    const now = Date.now();
    for (const alarm of this.alarms().all()) {
      const rule = alarm.repeat ? parseRule(alarm.repeat) : null;
      if (rule && !("error" in rule) && rule.kind === "days") await this.armAlarm(alarm, nextRing(rule, alarm.anchor, now, this.host.timeZone()));
    }
  }

  async recoverOnStart(kind: (error: unknown) => { error: string }): Promise<void> {
    try {
      for (const alarm of this.alarms().all()) {
        try {
          await this.armAlarm(alarm, alarm.next);
        } catch (error) {
          console.error("startup: alarm scheduling failed; durable alarm retained for retry", { id: alarm.id, ...kind(error) });
        }
      }
    } catch (error) {
      console.error("startup: alarm restoration failed; durable alarms retained for retry", kind(error));
    }
  }

  /**
   * An alarm's time has come: if alarms are on and today's rings are not used up, one turn of the resident's with
   * its note, like a check-in. Then a repeating one is set for its next time, a one-time one is gone. The ring is
   * counted under a key of its own, so a schedule that runs again after a restart neither rings twice nor uses
   * up a second one of today's rings.
   */
  async alarmRings(payload: { id: string; at?: number }): Promise<void> {
    const store = this.alarms();
    const alarm = store.get(payload.id);
    const now = Date.now();
    // Only the ring the alarm is set for now: a schedule left from before it was moved (and not cancelled) passes.
    if (!alarm || (payload.at === undefined ? now < alarm.next - 30_000 : payload.at !== alarm.next)) return;
    const rule = alarm.repeat ? parseRule(alarm.repeat) : null;
    // The next ring is counted from this ring's time, not from now: schedules keep whole seconds and can run a
    // moment early, which would land on this same ring again.
    const advance = async () => {
      if (rule && !("error" in rule)) await this.armAlarm(alarm, nextRing(rule, alarm.anchor, Math.max(now, alarm.next), this.host.timeZone()));
      else store.remove(alarm.id);
    };
    if (!this.alarmsOn()) {
      await advance();
      return;
    }
    const ringKey = `alarm_${alarm.id}_${alarm.next}`;
    if (!store.ring(now, ringKey)) {
      console.log("alarm: today's rings are used up, this one passes", { id: alarm.id });
      await advance();
      return;
    }
    const text = alarmNote(
      alarm,
      stamp(new Date(now), this.host.timeZone()),
      stamp(new Date(alarm.setAt), this.host.timeZone()),
      this.host.canOfferProactiveCall(now) ? proactiveCallPromptHint() : ""
    );
    const message = { id: ringKey, role: "user", parts: [{ type: "text", text }], metadata: { at: now } } as UIMessage;
    try {
      await this.host.submitMessages([message], { submissionId: ringKey, idempotencyKey: ringKey });
    } catch (error) {
      if (!(await this.host.inspectSubmission(ringKey))) {
        store.releaseRing(ringKey);
        throw error;
      }
    }
    await advance();
  }

  /** The settings page's list of the alarms it set. */
  webAlarms(): {
    on: boolean;
    limit: number;
    alarms: { id: string; note: string; next: string; when: string; date: string; time: string; edit: "date" | "time" | null }[];
  } {
    const pad = (n: number) => String(n).padStart(2, "0");
    return {
      on: this.alarmsOn(),
      limit: MAX_ALARMS,
      alarms: this.alarms()
        .all()
        .map((alarm) => {
          const local = localOf(alarm.next, this.host.timeZone());
          const rule = alarm.repeat ? parseRule(alarm.repeat) : null;
          return {
            id: alarm.id,
            note: alarm.note,
            next: stamp(new Date(alarm.next), this.host.timeZone()),
            when: ruleInWords(alarm.repeat),
            date: `${local.year}-${pad(local.month)}-${pad(local.day)}`,
            time: `${pad(local.hour)}:${pad(local.minute)}`,
            // What the page lets her change: a one-time alarm's day and time, a daily or weekly one's time of day.
            edit: !rule ? "date" : !("error" in rule) && rule.kind === "days" ? "time" : null
          };
        })
    };
  }

  /** The web page moves an alarm: a one-time one to another day and time, a repeating one to another time of day. */
  async webEditAlarm(id: string, when: string): Promise<ReturnType<AlarmsService["webAlarms"]> | { error: string }> {
    const alarm = this.alarms().get(id);
    if (!alarm) return { error: "闹钟不存在" };
    const now = Date.now();
    const text = when.trim();
    if (alarm.repeat) {
      const time = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text);
      if (!time) return { error: "请填写时间，如 07:30" };
      if (!/ at \d{1,2}:\d{2}$/.test(alarm.repeat)) return { error: "按小时重复的闹钟不能修改时间" };
      const repeat = alarm.repeat.replace(/ at \d{1,2}:\d{2}$/, ` at ${time[1].padStart(2, "0")}:${time[2]}`);
      const rule = parseRule(repeat);
      if ("error" in rule) return { error: "此时间无法设置" };
      this.alarms().repeatAt(id, repeat, now);
      await this.armAlarm({ ...alarm, repeat, anchor: now }, nextRing(rule, now, now, this.host.timeZone()));
    } else {
      const at = parseAt(text, now, this.host.timeZone());
      if (typeof at !== "number") return { error: "请填写日期和时间，如 2026-11-02 09:00" };
      if (at < now + 60_000) return { error: "时间需在 1 分钟之后" };
      if (at > now + 366 * 86400_000) return { error: "时间需在 1 年之内" };
      await this.armAlarm(alarm, at);
    }
    return this.webAlarms();
  }

  async webRemoveAlarm(id: string): Promise<ReturnType<AlarmsService["webAlarms"]>> {
    await this.removeAlarm(id);
    return this.webAlarms();
  }
}
