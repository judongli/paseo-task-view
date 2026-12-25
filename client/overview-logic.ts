import type { LeaderRosterEntry } from "../shared/secretary-contracts";
import type { OverviewLeader, OverviewThing } from "../shared/overview-contracts";

/** Pure view-model helpers for the Leader overview screen. */

export type OverviewStatus = "waiting" | "pending_review" | "advancing" | "idle";
export type OverviewLayout = "split" | "grid";

export const OVERVIEW_ORDER: readonly OverviewStatus[] = ["waiting", "pending_review", "advancing", "idle"];
export const OVERVIEW_LABEL: Record<OverviewStatus, string> = {
  waiting: "等你",
  pending_review: "待验收",
  advancing: "在推进",
  idle: "空闲",
};
export const TILE_STEP_LIMIT = 4;

export function leaderStatus(leader: OverviewLeader): OverviewStatus {
  const { liveState } = leader.entry;
  const things = leader.things;
  if (liveState === "needs_input" || things.some((t) => t.status === "waiting")) return "waiting";
  if (liveState === "pending_review" || things.some((t) => t.status === "pending_review")) return "pending_review";
  // Failed / attention need a human look, so they sit with 等你.
  if (liveState === "failed" || liveState === "attention") return "waiting";
  if (liveState === "running" || leader.entry.runningAgentCount > 0) return "advancing";
  return "idle";
}

/** The thing the row speaks for: the waiting one, then the one in review, else the focused one. */
export function headlineThing(leader: OverviewLeader): OverviewThing | null {
  const { things } = leader;
  return (
    things.find((t) => t.status === "waiting") ??
    things.find((t) => t.status === "pending_review") ??
    things.find((t) => t.id === leader.focusThingId) ??
    things[0] ??
    null
  );
}

export function waitingNote(thing: OverviewThing | null): string | null {
  return thing?.status === "waiting" ? thing.waiting[0] ?? null : null;
}

export interface OverviewGroup {
  status: OverviewStatus;
  leaders: OverviewLeader[];
}

function byRecency(a: OverviewLeader, b: OverviewLeader): number {
  return (b.entry.updatedAt ?? "").localeCompare(a.entry.updatedAt ?? "");
}

export function groupLeaders(leaders: readonly OverviewLeader[]): OverviewGroup[] {
  return OVERVIEW_ORDER.map((status) => ({
    status,
    leaders: leaders.filter((l) => leaderStatus(l) === status).sort(byRecency),
  })).filter((group) => group.leaders.length > 0);
}

export function flattenGroups(groups: readonly OverviewGroup[]): OverviewLeader[] {
  return groups.flatMap((group) => group.leaders);
}

export function countByStatus(leaders: readonly OverviewLeader[]): Record<OverviewStatus, number> {
  const counts: Record<OverviewStatus, number> = { waiting: 0, pending_review: 0, advancing: 0, idle: 0 };
  for (const leader of leaders) counts[leaderStatus(leader)] += 1;
  return counts;
}

/** Selection to show: the current one if it still exists, else the first 等你 (the first row overall). */
export function resolveSelection(groups: readonly OverviewGroup[], current: string | null): string | null {
  const flat = flattenGroups(groups);
  if (current && flat.some((l) => l.entry.workspaceId === current)) return current;
  return flat[0]?.entry.workspaceId ?? null;
}

export function moveSelection(
  groups: readonly OverviewGroup[],
  current: string | null,
  delta: 1 | -1,
): string | null {
  const flat = flattenGroups(groups);
  if (!flat.length) return null;
  const index = flat.findIndex((l) => l.entry.workspaceId === current);
  if (index < 0) return flat[0]!.entry.workspaceId;
  const next = Math.min(flat.length - 1, Math.max(0, index + delta));
  return flat[next]!.entry.workspaceId;
}

export function tileSteps<T>(steps: readonly T[], limit = TILE_STEP_LIMIT): { shown: T[]; hidden: number } {
  return { shown: steps.slice(0, limit), hidden: Math.max(0, steps.length - limit) };
}

export function stepProgress(thing: OverviewThing | null, entry: Pick<LeaderRosterEntry, "done" | "total">) {
  if (thing && thing.steps.length) {
    return { done: thing.steps.filter((s) => s.status === "done").length, total: thing.steps.length };
  }
  return { done: entry.done, total: entry.total };
}

export function relativeTime(iso: string | null, now: number): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return "";
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}
