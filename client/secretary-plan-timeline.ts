import type { RpcOutput } from "@getpaseo/plugin";
import type { secretaryPlansRpc } from "../shared/secretary-plans";

export type PlanSnapshot = RpcOutput<typeof secretaryPlansRpc>;

function dateLabel(date: Date, today: Date) {
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  const prefix = date.toDateString() === today.toDateString() ? "今天 · "
    : date.toDateString() === tomorrow.toDateString() ? "明天 · " : "";
  const year = date.getFullYear() === today.getFullYear() ? "" : date.getFullYear() + "年";
  return prefix + year + (date.getMonth() + 1) + "月" + date.getDate() + "日";
}

function reportedLabel(iso: string, today: Date) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const time = [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, "0")).join(":");
  // "今天 · 12月29日" → "今天"; dates beyond tomorrow keep the full date.
  return dateLabel(date, today).split(" · ")[0] + " " + time;
}

export function planTimeline({ plans, now, pending = [] }: PlanSnapshot) {
  const today = new Date(now);
  if (!Number.isFinite(today.getTime())) {
    throw new Error("计划时间无效");
  }
  const rows = plans.map(plan => {
    const date = new Date(plan.at);
    if (!Number.isFinite(date.getTime())) {
      throw new Error("计划时间无效");
    }
    return {
      ...plan,
      day: dateLabel(date, today),
      time: [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, "0")).join(":"),
      delay: date.getTime() - today.getTime(),
    };
  }).sort((a, b) => a.delay - b.delay);

  // Legacy autonomous-work rows are shown as ordinary follow-ups so nothing is lost.
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const group = groups.get(row.day);
    if (group) group.push(row);
    else groups.set(row.day, [row]);
  }
  const waiting = pending
    .map(item => ({
      ...item,
      reportedLabel: reportedLabel(item.reportedAt, today),
      reportedMs: Date.parse(item.reportedAt),
    }))
    .sort((a, b) => (Number.isFinite(b.reportedMs) ? b.reportedMs : 0) - (Number.isFinite(a.reportedMs) ? a.reportedMs : 0));
  const next = rows.find(row => row.delay > 0);
  return {
    groups,
    next,
    pending: waiting,
    followupCount: rows.length,
    hasContent: rows.length > 0 || waiting.length > 0,
  };
}

export type Timeline = ReturnType<typeof planTimeline>;
export type PlanRow = NonNullable<Timeline["next"]>;

// A visible panel owns one polling loop. Ignore late responses after it closes.
export function watchPlans(
  read: () => Promise<PlanSnapshot>,
  update: (timeline: Timeline | null) => void,
) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function refresh() {
    let delay = 30_000;
    try {
      const timeline = planTimeline(await read());
      if (stopped) return;
      update(timeline);
      if (timeline.next) delay = Math.max(1000, Math.min(delay, timeline.next.delay));
    } catch {
      if (!stopped) update(null);
    }
    if (!stopped) timer = setTimeout(refresh, delay);
  }
  void refresh();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
