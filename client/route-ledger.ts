import {
  currentStepIndex,
  stepWaitingNotes,
  thingLedgerStatus,
  LEDGER_LABEL,
  stripDecisionPrefix,
  type Decision,
  type LedgerStatus,
  type RouteBook,
  type Step,
  type Thing,
} from "../shared/route-contracts";

/** Pure view-model helpers for the side panel: the ledger of things and the route of one thing. */

export const STALE_AFTER_DAYS = 3;
const DAY_MS = 86_400_000;

const LIVE_ORDER: Record<LedgerStatus, number> = { waiting: 0, pending_review: 1, advancing: 2, paused: 3, ended: 3 };

export interface LedgerRow {
  id: string;
  title: string;
  status: LedgerStatus;
  statusLabel: string;
  /** "第 N/M 步 · 标题", or null when the thing has no route yet. */
  progress: string | null;
  /** What the user is asked for, first waiting step only. */
  waitingNote: string | null;
  idleDays: number | null;
  /** Why it was put away, for paused / ended rows. */
  closeNote: string | null;
}

export interface Ledger {
  live: LedgerRow[];
  paused: LedgerRow[];
  ended: LedgerRow[];
}

/** Whole days an unfinished thing has sat untouched, or null when fresh, closed or accepted. */
export function thingIdleDays(thing: Thing, now: number): number | null {
  const status = thingLedgerStatus(thing);
  if (status === "paused" || status === "ended") return null;
  const updated = Date.parse(thing.updatedAt);
  if (!Number.isFinite(updated)) return null;
  const days = Math.floor((now - updated) / DAY_MS);
  return days >= STALE_AFTER_DAYS ? days : null;
}

export function progressText(thing: Pick<Thing, "steps">): string | null {
  const total = thing.steps.length;
  if (!total) return null;
  const index = currentStepIndex(thing);
  if (index < 0) return `${total} 步已走完`;
  return `第 ${index + 1}/${total} 步 · ${thing.steps[index]!.title}`;
}

/** Why a thing is off the live list: 暂缓 / 被「X」取代 / 不做了 / 已验收. */
export function closeNote(thing: Thing, titles: ReadonlyMap<string, string>): string | null {
  if (thing.closedAt) {
    if (thing.closeReason === "paused") return "暂缓";
    if (thing.closeReason === "superseded") {
      const by = thing.supersededBy ? titles.get(thing.supersededBy)?.trim() : "";
      return by ? `被「${by}」取代` : "已被取代";
    }
    return "不做了";
  }
  return thing.reviewStatus === "accepted" ? "已验收" : null;
}

function toRow(thing: Thing, titles: ReadonlyMap<string, string>, now: number): LedgerRow {
  const status = thingLedgerStatus(thing);
  return {
    id: thing.id,
    title: thing.title.trim() || "未命名的事",
    status,
    statusLabel: LEDGER_LABEL[status],
    progress: progressText(thing),
    waitingNote: stepWaitingNotes(thing)[0] ?? null,
    idleDays: thingIdleDays(thing, now),
    closeNote: closeNote(thing, titles),
  };
}

const newestFirst = (a: Thing, b: Thing) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt);

export function buildLedger(book: Pick<RouteBook, "things">, now: number = Date.now()): Ledger {
  const titles = new Map(book.things.map((thing) => [thing.id, thing.title]));
  const rows = [...book.things].sort(newestFirst).map((thing) => ({ thing, row: toRow(thing, titles, now) }));
  const pick = (wanted: (status: LedgerStatus) => boolean) =>
    rows.filter(({ row }) => wanted(row.status)).map(({ row }) => row);
  return {
    live: pick((s) => s !== "paused" && s !== "ended")
      .map((row, index) => ({ row, index }))
      .sort((a, b) => LIVE_ORDER[a.row.status] - LIVE_ORDER[b.row.status] || a.index - b.index)
      .map(({ row }) => row),
    paused: pick((s) => s === "paused"),
    ended: pick((s) => s === "ended"),
  };
}

export function formatDecisionDate(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return `${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}`;
}

export interface GroupedDecisions {
  byStep: ReadonlyMap<string, Decision[]>;
  /** Decisions that name no step, or a step that no longer exists after a replan. */
  loose: Decision[];
}

export function groupDecisions(thing: Pick<Thing, "steps" | "decisions">): GroupedDecisions {
  const known = new Set(thing.steps.map((step) => step.id));
  const byStep = new Map<string, Decision[]>();
  const loose: Decision[] = [];
  for (const decision of thing.decisions) {
    if (decision.stepId && known.has(decision.stepId)) {
      byStep.set(decision.stepId, [...(byStep.get(decision.stepId) ?? []), decision]);
    } else {
      loose.push(decision);
    }
  }
  return { byStep, loose };
}

export function decisionLine(decision: Decision): string {
  const date = formatDecisionDate(decision.at);
  return date ? `${date} 定：${stripDecisionPrefix(decision.text)}` : `定：${stripDecisionPrefix(decision.text)}`;
}

export interface DecisionSection {
  key: string;
  /** "第 N 步 · 标题", or "未归步骤" for decisions that name no live step. */
  heading: string;
  lines: string[];
}

/** Decisions grouped by step (route order, oldest first within a step); unattached ones come last. */
export function decisionSections(thing: Pick<Thing, "steps" | "decisions">): DecisionSection[] {
  const { byStep, loose } = groupDecisions(thing);
  const byTime = (list: readonly Decision[]) =>
    list.map((d, i) => ({ d, i, t: Date.parse(d.at) }))
      .sort((a, b) => (Number.isFinite(a.t) && Number.isFinite(b.t) && a.t !== b.t ? a.t - b.t : a.i - b.i))
      .map(({ d }) => decisionLine(d));
  const sections: DecisionSection[] = [];
  thing.steps.forEach((step, index) => {
    const list = byStep.get(step.id);
    if (list?.length) sections.push({ key: step.id, heading: `第 ${index + 1} 步 · ${step.title}`, lines: byTime(list) });
  });
  if (loose.length) sections.push({ key: "__loose", heading: "未归步骤", lines: byTime(loose) });
  return sections;
}

export type StepTone = Step["status"];

export function assignmentLabel(status: Step["status"]): string {
  return status === "done" ? "完成" : status === "doing" ? "进行中" : status === "failed" ? "失败" : "待开始";
}
