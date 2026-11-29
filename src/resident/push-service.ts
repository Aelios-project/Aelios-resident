import { fcmTokenOf, type FcmClient } from "../fcm";
import { DEFAULT_RESIDENT } from "../residents";
import { dialectOf, unmarked } from "../voice";
import { makePushKeys, pushTargetOf, sendPush, type PushKeys, type PushTarget } from "../web-push";
import type { WebIdentity } from "./types";

const PUSH_DEVICES_MAX = 10;
type PushMode = "on" | "always" | "off";
type PushSettings = { publicKey: string; devices: number; mode: PushMode; native: boolean };
type PushOutcome = { sent: number; failed: string[] };
type PushOptions = { urgency: "high" | "normal"; topic: string };

type PushHomeStub = {
  pushKeysForAll(): Promise<PushKeys>;
  pushDevices(): Promise<number>;
  pushDeviceAdd(target: PushTarget): Promise<void>;
  pushDeviceDrop(endpoint: string): Promise<void>;
  nativePushDeviceAdd(token: string, previous?: string): Promise<void>;
  pushToDevices(payload: string, options: PushOptions): Promise<PushOutcome>;
};

type PushHost = {
  sql<T>(strings: TemplateStringsArray, ...values: (string | number)[]): T[];
  residentId: string;
  cfg(): Env;
  env: Pick<Env, "FCM_SERVICE_ACCOUNT">;
  storage: Pick<DurableObjectStorage, "get" | "put">;
  fcmClient: Pick<FcmClient, "send">;
  webIdentity(): Pick<WebIdentity, "name" | "avatar">;
  pushHome(): Promise<PushHomeStub>;
  sendWebPush?: typeof sendPush;
  makeKeys?: typeof makePushKeys;
};

/** Each resident owns its delivery policy. The default resident owns every device and the site key pair. */
export class PushService {
  constructor(private readonly host: PushHost) {}

  private async pushKeys(): Promise<PushKeys> {
    // One key pair for the whole site, the default resident's: a device's one subscription then takes every
    // resident's pushes (residents.ts).
    if (this.host.residentId !== DEFAULT_RESIDENT) return (await this.host.pushHome()).pushKeysForAll();
    const kept = await this.host.storage.get<PushKeys>("push_keys");
    if (kept) return kept;
    const made = await (this.host.makeKeys ?? makePushKeys)();
    await this.host.storage.put("push_keys", made);
    return made;
  }

  /** The default resident's key pair, for the other residents to sign their pushes with. */
  async pushKeysForAll(): Promise<PushKeys> {
    if (this.host.residentId !== DEFAULT_RESIDENT) throw new Error("only the default resident keeps the push keys");
    return this.pushKeys();
  }

  /**
   * The devices that turned notifications on. A browser has one subscription for the whole site, so the default
   * resident keeps the list for every resident (residents.ts): another one reads, adds and pushes through it.
   */
  private pushTargets(): (PushTarget & { at: number })[] {
    this.host.sql`CREATE TABLE IF NOT EXISTS res_push_targets (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, at INTEGER NOT NULL)`;
    return this.host.sql<{ endpoint: string; p256dh: string; auth: string; at: number }>`SELECT endpoint, p256dh, auth, at FROM res_push_targets
      ORDER BY at DESC`.map((row) => ({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth }, at: row.at }));
  }

  pushMode(): PushMode {
    const mode = this.host.cfg().WEB_PUSH?.trim().toLowerCase();
    return mode === "off" || mode === "always" ? mode : "on";
  }

  /** The settings page's 通知: the key a device subscribes with, and how many devices have. */
  async webPush(): Promise<PushSettings> {
    const devices = this.host.residentId === DEFAULT_RESIDENT ? this.pushTargets().length : await (await this.host.pushHome()).pushDevices();
    // native: the Worker can send to the Android app (FCM_SERVICE_ACCOUNT is set).
    return { publicKey: (await this.pushKeys()).publicKey, devices, mode: this.pushMode(), native: Boolean(this.host.env.FCM_SERVICE_ACCOUNT?.trim()) };
  }

  /** A device that turned notifications on (its PushSubscription). The oldest goes when there are too many. */
  async webPushSubscribe(value: unknown): Promise<PushSettings | { error: string }> {
    const target = pushTargetOf(value);
    if (!target) return { error: "这台设备给的推送地址不对" };
    if (this.host.residentId === DEFAULT_RESIDENT) this.pushDeviceAdd(target);
    else await (await this.host.pushHome()).pushDeviceAdd(target);
    return this.webPush();
  }

  async webPushUnsubscribe(endpoint: string): Promise<PushSettings> {
    if (this.host.residentId === DEFAULT_RESIDENT) this.pushDeviceDrop(endpoint);
    else await (await this.host.pushHome()).pushDeviceDrop(endpoint);
    return this.webPush();
  }

  /** Native tokens share the site's existing device table and limit with browser subscriptions.
   * The fcm: prefix cannot be a validated HTTPS Web Push endpoint; its key columns stay empty.
   */
  async nativePushSubscribe(value: unknown, previous?: unknown): Promise<PushSettings | { error: string }> {
    const token = fcmTokenOf(value);
    const old = previous === undefined ? null : fcmTokenOf(previous);
    if (!token || (previous !== undefined && !old)) return { error: "这台设备给的推送令牌不对" };
    // Without the secret nothing would reach it: do not let it look turned on or take a device's place.
    if (!this.host.env.FCM_SERVICE_ACCOUNT?.trim()) return { error: "服务器还没配安卓通知（FCM_SERVICE_ACCOUNT）" };
    if (this.host.residentId === DEFAULT_RESIDENT) this.nativePushDeviceAdd(token, old ?? undefined);
    else await (await this.host.pushHome()).nativePushDeviceAdd(token, old ?? undefined);
    return this.webPush();
  }

  async nativePushUnsubscribe(value: unknown): Promise<PushSettings | { error: string }> {
    const token = fcmTokenOf(value);
    if (!token) return { error: "这台设备给的推送令牌不对" };
    if (this.host.residentId === DEFAULT_RESIDENT) this.pushDeviceDrop(`fcm:${token}`);
    else await (await this.host.pushHome()).pushDeviceDrop(`fcm:${token}`);
    return this.webPush();
  }

  nativePushDeviceAdd(token: string, previous?: string): void {
    if (this.host.residentId !== DEFAULT_RESIDENT) throw new Error("only the default resident keeps the devices");
    if (previous && previous !== token) this.pushDeviceDrop(`fcm:${previous}`);
    this.pushDeviceAdd({ endpoint: `fcm:${token}`, keys: { p256dh: "", auth: "" } });
  }

  /** The default resident's device list, for the others. */
  pushDevices(): number {
    if (this.host.residentId !== DEFAULT_RESIDENT) throw new Error("only the default resident keeps the devices");
    return this.pushTargets().length;
  }

  pushDeviceAdd(target: PushTarget): void {
    if (this.host.residentId !== DEFAULT_RESIDENT) throw new Error("only the default resident keeps the devices");
    this.pushTargets();
    this.host.sql`INSERT INTO res_push_targets (endpoint, p256dh, auth, at) VALUES (${target.endpoint}, ${target.keys.p256dh}, ${target.keys.auth}, ${Date.now()})
      ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, at = excluded.at`;
    this.host.sql`DELETE FROM res_push_targets WHERE endpoint NOT IN (SELECT endpoint FROM res_push_targets ORDER BY at DESC LIMIT ${PUSH_DEVICES_MAX})`;
  }

  pushDeviceDrop(endpoint: string): void {
    if (this.host.residentId !== DEFAULT_RESIDENT) throw new Error("only the default resident keeps the devices");
    this.pushTargets();
    this.host.sql`DELETE FROM res_push_targets WHERE endpoint = ${endpoint}`;
  }

  /** 「试一下」: one notification to every device. */
  async webPushTest(): Promise<PushOutcome> {
    return this.push({ title: this.host.webIdentity().name, body: "通知开好了，之后它找你会出现在这里。", tag: "test" });
  }

  /**
   * A message of the resident's pushed to her devices: a proactive one that Telegram and WeCom did not get (or got,
   * with WEB_PUSH=always), and a reply on the web page that came after she left the page.
   */
  async pushOut(text: string, why: "proactive" | "delivered" | "reply"): Promise<void> {
    const mode = this.pushMode();
    if (mode === "off" || (why === "delivered" && mode !== "always")) return;
    const first = unmarked(text, dialectOf(this.host.cfg())).replace(/\s+/g, " ").trim();
    if (!first) return;
    await this.push({ title: this.host.webIdentity().name, body: first.length > 160 ? `${first.slice(0, 160)}…` : first, tag: "chat" });
  }

  /**
   * One notification of this resident's. It opens this resident's page, the default one's too (the page would
   * otherwise open on whichever resident was open last), and another resident's does not take the default one's
   * place on the device.
   */
  async push(message: { title: string; body: string; tag: string }): Promise<PushOutcome> {
    const own = this.host.residentId !== DEFAULT_RESIDENT;
    const tag = own ? `${this.host.residentId}-${message.tag}` : message.tag;
    const icon = this.host.webIdentity().avatar ?? "/icon-192.png";
    const payload = JSON.stringify({ ...message, tag, icon, url: `/?r=${this.host.residentId}` });
    const options = { urgency: message.tag === "chat" ? "high" : "normal", topic: tag.length <= 32 ? tag : message.tag } as const;
    return own ? (await this.host.pushHome()).pushToDevices(payload, options) : this.pushToDevices(payload, options);
  }

  /** Sends a resident's notification to every device, signed with the site's key pair; the default resident only. */
  async pushToDevices(payload: string, options: PushOptions): Promise<PushOutcome> {
    if (this.host.residentId !== DEFAULT_RESIDENT) throw new Error("only the default resident keeps the devices");
    const targets = this.pushTargets();
    if (!targets.length) return { sent: 0, failed: [] };
    const keys = await this.pushKeys();
    const origin = (await this.host.storage.get<string>("origin")) ?? "";
    // The push services want a way to reach whoever sends: the site's own address.
    const subject = origin.startsWith("https://") ? origin : "mailto:resident@localhost";
    let sent = 0;
    const failed: string[] = [];
    for (const target of targets) {
      const result = target.endpoint.startsWith("fcm:")
        ? await this.host.fcmClient.send(this.host.env.FCM_SERVICE_ACCOUNT, target.endpoint.slice(4), payload, options)
        : await (this.host.sendWebPush ?? sendPush)(target, payload, keys, subject, options);
      if ("skipped" in result) continue;
      if ("ok" in result) sent += 1;
      else if ("gone" in result) this.host.sql`DELETE FROM res_push_targets WHERE endpoint = ${target.endpoint}`;
      else {
        console.error("push: not sent", { error: result.error });
        failed.push(result.error);
      }
    }
    return { sent, failed };
  }
}
