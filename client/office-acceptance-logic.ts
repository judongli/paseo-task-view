import type {
  OfficeAcceptanceAction as Action,
  OfficeAcceptanceItem as Item,
  OfficeAcceptanceRef as Ref,
} from "../shared/office-acceptance";
import type { PendingMatter } from "./office-work-panel-logic";

export function itemKey(ref: Pick<Ref, "workspaceId" | "thingId">) {
  return JSON.stringify([ref.workspaceId, ref.thingId]);
}

export function versionKey(ref: Ref) {
  return JSON.stringify([ref.workspaceId, ref.thingId, ref.reviewId, ref.version]);
}

export function approvalBlocks({ thing, ref, blockers }: Item) {
  const reasons = [...blockers];
  if (thing.reviewStatus !== "pending" || !thing.report || !ref.reviewId) reasons.push("尚无待验收报告");
  const pending = [...thing.acceptanceCriteria, ...thing.steps.flatMap((s) => s.acceptanceCriteria)].filter(
    (c) => c.kind === "manual" && (!c.passed || c.verifiedBy !== "user"),
  );
  if (pending.length) reasons.push(`待人工核实 ${pending.length} 项`);
  return [...new Set(reasons)];
}

export function groupFor(item: Item, selected?: Action) {
  if (selected?.action === "supersede" || item.thing.supersededBy) return "已被取代";
  return approvalBlocks(item).length ? "需单看" : "可验收";
}

export function currentAction(action: Action, items: Item[]) {
  const item = items.find((i) => versionKey(i.ref) === versionKey(action.ref));
  if (!item) return false;
  if (action.action === "approve") return groupFor(item) === "可验收";
  if (action.action === "supersede")
    return (
      !!action.reason.trim() &&
      !!item.ref.reviewId &&
      item.thing.reviewStatus === "pending" &&
      item.ref.workspaceId === action.replacement.workspaceId &&
      item.ref.thingId !== action.replacement.thingId &&
      item.replacements.some((r) => versionKey(r.ref) === versionKey(action.replacement))
    );
  if (action.action === "reject")
    return !!item.leaderId && !!item.ref.reviewId && item.thing.reviewStatus === "pending";
  return true;
}

export function actionLabel(actions: Action[]) {
  const first = actions[0];
  if (first?.action === "manual") return first.passed ? "已核实" : "撤销核实";
  if (first?.action === "reject") return "打回修改";
  return `通过 ${actions.filter((a) => a.action === "approve").length} 项 / 按替代收起 ${actions.filter((a) => a.action === "supersede").length} 项`;
}

export function reportMatter(item: Item): PendingMatter {
  const { thing, leaderId, leaderName, ref } = item;
  const reference = [
    "验收会 · 仅讲解和答疑，不执行签收、打回或收起。请按此版本说明证据与遗留。",
    `工作区 ${ref.workspaceId} · 事项 ${ref.thingId} · 报告 ${ref.reviewId ?? "步骤"} · 版本 ${ref.version}`,
    thing.title,
    `原目标：${thing.goal}`,
    `遗留：${thing.report?.leftovers?.join("、") ?? "未说明"}`,
    thing.report?.summary || thing.summary,
    ...thing.acceptanceCriteria.map((c) => [c.text, c.evidence].filter(Boolean).join(" · ")),
    ...(thing.report?.screenshots.map((shot) => shot.caption) ?? []),
    ...thing.steps.map((s) =>
      [
        s.title,
        s.verification?.summary,
        s.verification?.evidence,
        ...s.acceptanceCriteria.map((c) => c.evidence),
        s.verification?.leftovers?.join("、"),
      ]
        .filter(Boolean)
        .join(" · "),
    ),
  ].join("\n");
  return {
    id: itemKey(ref),
    workspaceId: ref.workspaceId,
    thingId: ref.thingId,
    ownerName: item.workspaceName,
    hasUniqueOwner: !!leaderId && !!leaderName,
    leaderId,
    title: thing.title,
    status: "pending_review",
    statusLabel: "验收会",
    detail: thing.summary,
    updatedAt: thing.updatedAt,
    reportReference: reference.length > 4000 ? reference.slice(0, 3975) + "…（节选，请核对原报告）" : reference,
  };
}
