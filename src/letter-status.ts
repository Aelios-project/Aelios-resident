import type { LetterStateStore, WriteState } from "./letter-state";

export function letterWriteStatus(state: WriteState | null): string {
  if (!state) return "尚未写过";
  switch (state.state) {
    case "writing": return "正在整理";
    case "recovering": return "正在恢复上次未完成的整理，请稍后查看";
    case "written": return "已完成，较早的聊天已整理";
    case "empty": return "暂无需要整理的内容";
    case "failed": return `整理失败：${state.error ?? "未完成"}，可发送 /handoff 重试`;
  }
}

export function letterDeliveryStatus(summary: ReturnType<LetterStateStore["summary"]>): string {
  const parts: string[] = [];
  if (summary.pending) parts.push(`${summary.pending} 封待送达或等待重试`);
  if (summary.failed) parts.push(`${summary.failed} 封重试次数用尽，可在「交接信」中重新发送`);
  if (summary.blocked) parts.push(`${summary.blocked} 封因 Aelios 配置改变而暂停`);
  if (summary.latest?.status === "sent") parts.push("最近一封已送达 Aelios");
  if (summary.latest?.lastError) parts.push(summary.latest.lastError);
  return parts.join("；") || "暂无同步记录（未配置 Aelios 时只保存在本地）";
}
