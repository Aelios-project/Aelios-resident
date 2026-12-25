import { createHash } from "node:crypto";
import type { ChatRecoveryOptions, SessionMessage, ThinkSubmissionInspection } from "@cloudflare/think";
import type { UIMessage } from "ai";
import { stamp } from "../prompts";
import { withoutStickerMarks } from "../sticker-marks";
import { VOICE_DESIGN_PROMPT, VoiceDesignHttpError, elevenLabsVoiceDesign, providerOf } from "../voice";

type VoiceDesign = {
  id: string;
  revision: number;
  stage: "writing" | "preview" | "saving" | "done" | "failed";
  configHash: string;
  error?: string;
};

export type WebVoiceDesign = Omit<VoiceDesign, "configHash">;
export const VOICE_DESIGN_PREFIX = "voice_design_";
const VOICE_DESIGN_SETTINGS = ["VOICE_PROVIDER", "VOICE_API_KEY", "VOICE_BASE_URL", "VOICE_ID", "VOICE_MODEL", "AI_GATEWAY_ID"] as const;
const VOICE_SETTINGS_CHANGED = "语音设置已在生成期间修改，请重试。";
const VOICE_SAVE_UNCERTAIN = "ElevenLabs 可能已经保存了音色，请在音色库中确认。";

type DesignHost = {
  cfg(): Env;
  timeZone(): string;
  name(): string;
  setting(key: "voice:design"): string | undefined;
  saveSetting(key: "voice:design", value: string): void;
  storeVoiceId(id: string): void;
  addNotice(text: string): void;
  transaction(work: () => void): void;
  submitMessages(messages: UIMessage[], options: { submissionId: string; idempotencyKey: string }): Promise<unknown>;
  inspectSubmission(id: string): Promise<ThinkSubmissionInspection | null>;
  cancelSubmission(id: string): Promise<unknown>;
  message(id: string): Promise<SessionMessage | null>;
  textOf(message: SessionMessage): string;
  waitUntil(work: Promise<unknown>): void;
};

/** Owns the persisted design workflow and identifies its tool-free, silent model turn. */
export class VoiceDesignService {
  #designTurn: string | null = null;

  constructor(private readonly host: DesignHost) {}

  markDesignTurn(requestId: string): void {
    this.#designTurn = requestId;
  }

  isVoiceDesignTurn(requestId: string | undefined): boolean {
    return this.#designTurn !== null && requestId === this.#designTurn;
  }

  async isRecoveredDesignTurn(requestId: string): Promise<boolean> {
    const design = this.voiceDesign();
    if (design?.stage !== "writing") return false;
    const submission = await this.host.inspectSubmission(design.id);
    return submission?.status === "running" && submission.requestId === requestId;
  }

  recoveryOptions(requestId: string): ChatRecoveryOptions | void {
    if (!requestId.startsWith(VOICE_DESIGN_PREFIX)) return;
    const design = this.voiceDesign();
    if (design?.id !== requestId || design.stage !== "writing") return { continue: false };
  }

  private voiceDesign(): VoiceDesign | null {
    const value = this.host.setting("voice:design");
    return value === undefined ? null : JSON.parse(value) as VoiceDesign;
  }

  view(): WebVoiceDesign | null {
    const design = this.voiceDesign();
    if (!design) return null;
    const { id, revision, stage, error } = design;
    return { id, revision, stage, error };
  }

  private voiceSettingsHash(): string {
    return createHash("sha256").update(JSON.stringify(VOICE_DESIGN_SETTINGS.map((field) => this.host.cfg()[field] ?? ""))).digest("hex");
  }

  private saveVoiceDesign(design: Omit<VoiceDesign, "revision">): void {
    const revision = (this.voiceDesign()?.revision ?? 0) + 1;
    this.host.saveSetting("voice:design", JSON.stringify({ ...design, revision }));
  }

  private failVoiceDesign(design: VoiceDesign, error: string): void {
    this.saveVoiceDesign({ ...design, stage: "failed", error });
    this.host.addNotice(error);
  }

  async webStartVoiceDesign(previousId: string): Promise<{ voiceDesign: WebVoiceDesign | null } | { error: string }> {
    const previous = this.voiceDesign();
    if ((previous?.id ?? "") !== previousId || (previous && previous.stage !== "done" && previous.stage !== "failed")) {
      return { voiceDesign: this.view() };
    }
    if (providerOf(this.host.cfg()) !== "elevenlabs") return { error: "请先将语音服务设置为 ElevenLabs。" };
    if (!/^[\x21-\x7e]+$/.test(this.host.cfg().VOICE_API_KEY?.trim() ?? "")) {
      return { error: "请填写有音色生成权限的 ElevenLabs API Key。" };
    }
    const at = Date.now();
    const id = `${VOICE_DESIGN_PREFIX}${crypto.randomUUID()}`;
    this.saveVoiceDesign({ id, stage: "writing", configHash: this.voiceSettingsHash() });
    const message: UIMessage = {
      id, role: "user", parts: [{ type: "text", text: `[${stamp(new Date(at), this.host.timeZone())}] ${VOICE_DESIGN_PROMPT}` }], metadata: { at }
    };
    const submit = () => this.host.submitMessages([message], { submissionId: id, idempotencyKey: id });
    await submit().catch(submit).catch(async () => {
      const submission = await this.host.inspectSubmission(id);
      if (!submission || submission.status === "pending") {
        if (submission) await this.host.cancelSubmission(id).catch(() => undefined);
        const design = this.voiceDesign();
        if (design?.id === id && design.stage === "writing") this.failVoiceDesign(design, "请求发送失败，请重试。");
      }
    });
    return { voiceDesign: this.view() };
  }

  async onSubmissionStatus(submission: ThinkSubmissionInspection): Promise<void> {
    if (!submission.submissionId.startsWith(VOICE_DESIGN_PREFIX) || submission.status === "pending" || submission.status === "running") return;
    const design = this.voiceDesign();
    if (design?.id !== submission.submissionId || design.stage !== "writing") return;
    const message = submission.status === "completed" && submission.messageId
      ? await this.host.message(submission.messageId).catch(() => null)
      : null;
    const current = this.voiceDesign();
    if (current?.id !== design.id || current.stage !== "writing") return;
    const description = message?.role === "assistant" && !message.parts.some((part) => part.type.startsWith("tool-") || part.type === "dynamic-tool")
      ? withoutStickerMarks(this.host.textOf(message)).replace(/\s+/g, " ").trim()
      : "";
    if (description.length < 20 || description.length > 500) {
      this.failVoiceDesign(current, "音色设计失败，未生成可用的描述。");
      return;
    }
    if (current.configHash !== this.voiceSettingsHash()) {
      this.failVoiceDesign(current, VOICE_SETTINGS_CHANGED);
      return;
    }
    this.saveVoiceDesign({ ...current, stage: "preview" });
    this.host.waitUntil(this.makeDesignedVoice(current, description));
  }

  async recover(): Promise<void> {
    const design = this.voiceDesign();
    if (design?.stage === "writing") {
      const submission = await this.host.inspectSubmission(design.id);
      if (submission) await this.onSubmissionStatus(submission);
      else this.failVoiceDesign(design, "请求发送失败，请重试。");
    } else if (design?.stage === "preview" || design?.stage === "saving") {
      this.failVoiceDesign(design, design.stage === "saving" ? VOICE_SAVE_UNCERTAIN : "生成过程中住户已重启，请重试。");
    }
  }

  private async makeDesignedVoice(design: VoiceDesign, description: string): Promise<void> {
    const cfg = this.host.cfg();
    let saving = false;
    try {
      const voice = elevenLabsVoiceDesign(cfg, cfg.VOICE_API_KEY!.trim());
      const previewId = await voice.preview(description);
      if (design.configHash !== this.voiceSettingsHash()) {
        this.failVoiceDesign(design, VOICE_SETTINGS_CHANGED);
        return;
      }
      this.saveVoiceDesign({ ...design, stage: "saving" });
      saving = true;
      const name = Array.from(this.host.name()).slice(0, 64).join("");
      const voiceId = await voice.save(name, description, previewId);
      if (design.configHash !== this.voiceSettingsHash()) {
        this.failVoiceDesign(design, `音色已保存到 ElevenLabs。语音设置已修改，可手动填写音色 ${voiceId}。`);
        return;
      }
      this.host.transaction(() => {
        this.host.storeVoiceId(voiceId);
        this.saveVoiceDesign({ ...design, stage: "done" });
        this.host.addNotice("音色已生成，下一条语音起使用。");
      });
    } catch (error) {
      const status = error instanceof VoiceDesignHttpError ? error.status : 0;
      if (status === 401 || status === 403) {
        this.failVoiceDesign(design, "ElevenLabs API Key 无效或没有音色生成权限。");
      } else if (saving && status === 409) {
        this.failVoiceDesign(design, "ElevenLabs 仍在生成预览，音色未保存，请稍后重试。");
      } else if (saving && (status < 400 || status >= 500 || status === 408)) {
        this.failVoiceDesign(design, VOICE_SAVE_UNCERTAIN);
      } else {
        this.failVoiceDesign(design, `ElevenLabs ${saving ? "保存" : "生成"}音色失败${status ? `（HTTP ${status}）` : ""}，请再试一次。`);
      }
    }
  }
}
