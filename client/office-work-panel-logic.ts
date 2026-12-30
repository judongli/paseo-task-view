import type { OfficeState } from "../shared/office";
import type { OverviewLeader } from "../shared/overview-contracts";
import type { OfficeDraft } from "./office-logic";

export type PendingMatterStatus = "pending_review" | "waiting" | "failed" | "attention";

export type PendingMatter = {
  id: string;
  workspaceId: string;
  thingId?: string;
  ownerName: string;
  leaderId?: string | null;
  reportReference?: string;
  hasUniqueOwner: boolean;
  title: string;
  status: PendingMatterStatus;
  statusLabel: string;
  detail: string;
  progress?: { done: number; total: number };
  updatedAt: string | null;
};

const STATUS_PRIORITY: Record<PendingMatterStatus, number> = {
  pending_review: 0,
  waiting: 1,
  failed: 2,
  attention: 3,
};

export const PENDING_MATTER_LABEL: Record<PendingMatterStatus, string> = {
  pending_review: "待验收",
  waiting: "等你回复",
  failed: "执行异常",
  attention: "待你关注",
};

function mapLiveState(liveState: OverviewLeader["entry"]["liveState"]): PendingMatterStatus | null {
  if (liveState === "pending_review") return "pending_review";
  if (liveState === "needs_input") return "waiting";
  if (liveState === "failed") return "failed";
  if (liveState === "attention") return "attention";
  return null;
}

export function buildPendingMatters(leaders: readonly OverviewLeader[]): PendingMatter[] {
  const ownerCounts = new Map<string, number>();
  for (const leader of leaders) {
    const name = leader.entry.workspaceTitle.trim();
    if (!name) continue;
    ownerCounts.set(name, (ownerCounts.get(name) ?? 0) + 1);
  }

  const matters: PendingMatter[] = [];
  for (const leader of leaders) {
    const ownerName = leader.entry.workspaceTitle.trim();
    const hasUniqueOwner = ownerName.length > 0 && ownerCounts.get(ownerName) === 1;
    let emittedForLeader = false;

    for (const thing of leader.things) {
      if (thing.status !== "pending_review" && thing.status !== "waiting") continue;
      emittedForLeader = true;
      const done = thing.steps.filter(s => s.status === "done").length;
      const total = thing.steps.length;
      const detail = (
        thing.status === "waiting"
          ? thing.waiting[0] || thing.summary
          : thing.summary || thing.waiting[0]
      )?.trim() ?? "";
      matters.push({
        id: `${leader.entry.workspaceId}:${thing.id}`,
        workspaceId: leader.entry.workspaceId,
        thingId: thing.id,
        ownerName,
        hasUniqueOwner,
        title: thing.title.trim() || ownerName || "未命名事项",
        status: thing.status,
        statusLabel: PENDING_MATTER_LABEL[thing.status],
        detail,
        progress: total > 0 ? { done, total } : undefined,
        updatedAt: leader.entry.updatedAt,
      });
    }

    if (!emittedForLeader) {
      const fallbackStatus = mapLiveState(leader.entry.liveState);
      if (!fallbackStatus) continue;
      const focusThing = leader.things.find(t => t.id === leader.focusThingId) ?? leader.things[0];
      const detail = (focusThing?.waiting[0] || focusThing?.summary || leader.entry.activityLabel || "").trim();
      const total = focusThing?.steps.length || leader.entry.total;
      const done = focusThing?.steps.length
        ? focusThing.steps.filter(s => s.status === "done").length
        : leader.entry.done;
      matters.push({
        id: `${leader.entry.workspaceId}:leader`,
        workspaceId: leader.entry.workspaceId,
        thingId: focusThing?.id,
        ownerName,
        hasUniqueOwner,
        title: focusThing?.title?.trim() || ownerName || "未命名事项",
        status: fallbackStatus,
        statusLabel: PENDING_MATTER_LABEL[fallbackStatus],
        detail,
        progress: total > 0 ? { done, total } : undefined,
        updatedAt: leader.entry.updatedAt,
      });
    }
  }

  return matters.sort((a, b) =>
    STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status] ||
    (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") ||
    a.id.localeCompare(b.id),
  );
}

export type InviteDraftResult =
  | { status: "no_unique_owner"; notice: string }
  | { status: "other_leader_present"; notice: string }
  | { status: "draft_exists"; notice: string }
  | { status: "already_present"; draft: OfficeDraft; notice: string }
  | { status: "confirm_in_chat"; draft: OfficeDraft; notice: string };

export function formatMatterReference(matter: PendingMatter): string {
  const head = `事项：${matter.title}（${matter.statusLabel}）`;
  const owner = matter.ownerName ? `负责人：${matter.ownerName}` : "";
  const detail = matter.detail ? `说明：${matter.detail}` : "";
  return [head, owner, detail].filter(Boolean).join("\n").slice(0, 600);
}

// Prepare an office invitation draft for user confirmation without forging authorization,
// auto-executing any action, or overwriting an existing composer draft.
export function buildOfficeInviteDraft(
  matter: PendingMatter,
  currentDraft: OfficeDraft & { images?: readonly unknown[] },
  currentLeader: OfficeState["leader"],
): InviteDraftResult {
  if (!matter.hasUniqueOwner || !matter.ownerName) {
    return {
      status: "no_unique_owner",
      notice: "该事项未对应唯一负责人，请先在聊天中向秘书确认具体人选。",
    };
  }
  const ownerName = matter.ownerName.trim();
  if (currentLeader && (matter.leaderId ? currentLeader.id !== matter.leaderId : currentLeader.name.trim() !== ownerName)) {
    return {
      status: "other_leader_present",
      notice: `当前 ${currentLeader.name} 正在办公室，秘书暂不能同时邀请他人；请先请 ${currentLeader.name} 离场后再邀请 ${ownerName}。`,
    };
  }
  if (
    currentDraft.text.trim().length > 0 ||
    (currentDraft.reference?.trim().length ?? 0) > 0 ||
    (currentDraft.images?.length ?? 0) > 0
  ) {
    return {
      status: "draft_exists",
      notice: "聊天框已有草稿，未覆盖；请先处理当前草稿后再邀请。",
    };
  }
  const reference = matter.reportReference ?? formatMatterReference(matter);
  if (currentLeader) {
    return {
      status: "already_present",
      draft: { text: matter.reportReference ? "请按这份报告逐项讲解验证结果和遗留问题。" : "", reference, recipient: currentLeader.id },
      notice: `${ownerName} 已在办公室，已将事项信息填入引用，可直接沟通。`,
    };
  }
  // Keep a space before 负责人 so server/office.ts directInvite does not strip a trailing "的".
  const text = ownerName.endsWith("的")
    ? `请 ${ownerName} 负责人来办公室`
    : `请 ${ownerName} 的负责人来办公室`;
  return {
    status: "confirm_in_chat",
    draft: {
      text: matter.reportReference ? text + "讲解进展" : text,
      reference,
      recipient: "secretary",
    },
    notice: `已填入邀请 ${ownerName} 的草稿并附带事项信息，请确认后发送。`,
  };
}
