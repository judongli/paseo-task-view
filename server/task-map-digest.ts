import { createHash } from "node:crypto";
import { currentStepIndex, stepWaitingNotes, type RouteBook, type Thing } from "../shared/route-contracts";

/** The attachment is appended straight after the user's text, so it opens on its own lines. */
const SOURCE_NOTE = "（以下为插件自动附带的进展图待办，不是用户输入）";
const MAX_RUNNING_TITLES = 3;
/** Total body lines (header, section label, one line per thing, 暂缓) before folding. */
export const TASK_MAP_DIGEST_MAX_LINES = 12;
/** A thing whose updatedAt is this many days old is flagged as untouched. */
export const TASK_MAP_DIGEST_STALE_DAYS = 3;
const MAX_PAUSED_TITLES = 5;
const MAX_HANDOFF_CHARS = 60;
const MAX_WAITING_CHARS = 80;
/** A paused thing parked this many days gets the "ask the user once" nudge. */
export const TASK_MAP_DIGEST_PAUSED_WEEK_DAYS = 7;
const DAY_MS = 86_400_000;

export interface TaskMapDigest {
  /** Attachment text: blank-line opener, source note, then the body. */
  text: string;
  /** The todo itself without the source-note preamble; reused by tool receipts and relays. */
  body: string;
  /** Open (not closed, not accepted) things, including any folded away. */
  count: number;
  /** Open things folded out of the body by the line budget. */
  folded: number;
  /** Waiting-on-user notes across open things. */
  waitingCount: number;
  /** Things closed with reason "paused" (shown as one 暂缓 line). */
  pausedCount: number;
  /** Content hash of the body; equal hashes mean the Leader already saw this exact todo. */
  hash: string;
}

/** A thing's line plus the waiting-on-user notes found on its steps. */
export interface ThingSummary {
  line: string;
  label: string;
  waiting: readonly string[];
}

type DigestibleThing = Pick<Thing, "title" | "steps" | "reviewStatus"> & {
  updatedAt?: string | null;
};

function daysUntouched(updatedAt?: string | null, now = new Date()): number {
  if (!updatedAt) return 0;
  const time = Date.parse(updatedAt);
  return Number.isFinite(time) ? Math.floor((now.getTime() - time) / DAY_MS) : 0;
}

/** One-line status for an open thing, rolled up from its route; null when it is accepted. */
export function summarizeThing(
  thing: DigestibleThing,
  now = new Date(),
  inactiveWorkerIds?: ReadonlySet<string>,
): ThingSummary | null {
  if (thing.reviewStatus === "accepted") return null;
  const total = thing.steps.length;
  const doneCount = thing.steps.filter((step) => step.status === "done").length;
  const index = currentStepIndex(thing);
  const current = index >= 0 ? thing.steps[index]! : null;
  const waiting = stepWaitingNotes(thing);

  let label: string;
  if (thing.reviewStatus === "pending") label = "待验收";
  else if (thing.reviewStatus === "rejected") label = "验收未通过";
  else if (!current && total) label = `该提审了 ${doneCount}/${total}`;
  else if (current && (doneCount || thing.steps.some((step) => step.status !== "todo"))) {
    label = `第 ${index + 1}/${total} 步`;
  } else label = "待开始";

  const parts: string[] = [];
  if (thing.reviewStatus === "none" || thing.reviewStatus === "rejected") {
    if (current) {
      parts.push(`当前：${current.title}`);
      if (current.handoff.trim()) parts.push(`交出 → ${clip(current.handoff, MAX_HANDOFF_CHARS)}`);
      // A bound Worker that is no longer running is surfaced separately from live ones.
      const ended = inactiveWorkerIds && current.status === "doing"
        ? current.assignments.filter((a) =>
            a.workerAgentId && a.status !== "done" && inactiveWorkerIds.has(a.workerAgentId))
        : [];
      if (ended.length) parts.push(`执行中？Worker 已结束：${listTitles(ended)}`);
    }
  }
  if (waiting.length) parts.push(`等你：${waiting.map((note) => clip(note, MAX_WAITING_CHARS)).join("；")}`);
  const staleDays = daysUntouched(thing.updatedAt, now);
  if (staleDays >= TASK_MAP_DIGEST_STALE_DAYS) parts.push(`${staleDays} 天未动`);
  return {
    line: `- [${label}] ${thing.title}${parts.map((part) => ` · ${part}`).join("")}`,
    label,
    waiting,
  };
}

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function listTitles(items: readonly { title: string }[]): string {
  return `${items.slice(0, MAX_RUNNING_TITLES).map((item) => item.title).join("、")}${items.length > MAX_RUNNING_TITLES ? "等" : ""}`;
}

/** The notice sent instead of the full body when nothing on the map changed since the last message. */
export function sameAsLastLine(digest: Pick<TaskMapDigest, "count" | "waitingCount">): string {
  return `进展图待办与上一条相同（事 ${digest.count} · 等你 ${digest.waitingCount}）`;
}

/** Attachment-shaped text for an unchanged todo: still opens on its own lines with the source note. */
export function sameAsLastText(digest: Pick<TaskMapDigest, "count" | "waitingCount">): string {
  return `\n\n${SOURCE_NOTE}\n${sameAsLastLine(digest)}`;
}

/** What the user owes sorts first so the line budget never folds it away. */
function labelPriority(summary: ThingSummary): number {
  if (summary.label === "待验收") return 0;
  if (summary.label === "验收未通过") return 1;
  if (summary.waiting.length) return 2;
  if (summary.label.startsWith("该提审了")) return 3;
  if (summary.label === "待开始") return 5;
  return 4;
}

/**
 * Plain-text todo covering every open thing on the map. Each entry has exactly one of five endings
 * (推进 / 提审 / 等你 / 收掉 / 暂缓); the body is folded to TASK_MAP_DIGEST_MAX_LINES.
 */
export function buildTaskMapDigest(
  book: Pick<RouteBook, "things">,
  now = new Date(),
  inactiveWorkerIds?: ReadonlySet<string>,
): TaskMapDigest {
  const open: { summary: ThingSummary; index: number }[] = [];
  for (const [index, thing] of book.things.entries()) {
    if (thing.closedAt) continue;
    const summary = summarizeThing(thing, now, inactiveWorkerIds);
    if (summary) open.push({ summary, index });
  }
  open.sort((a, b) => {
    const pa = labelPriority(a.summary);
    const pb = labelPriority(b.summary);
    return pa !== pb ? pa - pb : a.index - b.index;
  });
  const entries = open.map(({ summary }) => [summary.line]);
  const waitingCount = open.reduce((count, { summary }) => count + summary.waiting.length, 0);
  const paused = book.things.filter((thing) => thing.closedAt && thing.closeReason === "paused");

  const lines: string[] = [];
  let folded = 0;
  if (entries.length || paused.length) {
    lines.push("📋 进展图待办", "事");
    // Paused for a full week gets its own ask-the-user line; fresh pauses stay a plain count.
    const pausedTitles = (items: readonly (typeof paused)[number][]) =>
      `${items
        .slice(0, MAX_PAUSED_TITLES)
        .map((d) => d.title || d.id)
        .join("、")}${items.length > MAX_PAUSED_TITLES ? "等" : ""}`;
    const pausedWeekOld = paused.filter((d) => daysUntouched(d.closedAt, now) >= TASK_MAP_DIGEST_PAUSED_WEEK_DAYS);
    const pausedFresh = paused.filter((d) => !pausedWeekOld.includes(d));
    const tail = [
      ...(pausedWeekOld.length ? [`暂缓满一周：${pausedTitles(pausedWeekOld)}——问一次用户还要不要`] : []),
      ...(pausedFresh.length ? [`暂缓 ${pausedFresh.length}：${pausedTitles(pausedFresh)}`] : []),
    ];
    const flat = entries.flat();
    let kept: string[];
    if (2 + flat.length + tail.length <= TASK_MAP_DIGEST_MAX_LINES) {
      kept = flat;
    } else {
      // One line is reserved for the fold notice; entries fold whole.
      const cap = TASK_MAP_DIGEST_MAX_LINES - 3 - tail.length;
      kept = [];
      let keptEntries = 0;
      for (const entry of entries) {
        if (kept.length + entry.length > cap) {
          folded = entries.length - keptEntries;
          break;
        }
        kept.push(...entry);
        keptEntries += 1;
      }
    }
    lines.push(...kept);
    if (folded) lines.push(`另有 ${folded} 项，task_map_get 查看`);
    lines.push(...tail);
  } else {
    lines.push("📋 进展图待办：当前没有未完成的事");
  }

  const body = lines.join("\n");
  return {
    text: `\n\n${SOURCE_NOTE}\n${body}`,
    body,
    count: entries.length,
    folded,
    waitingCount,
    pausedCount: paused.length,
    hash: createHash("sha256").update(body).digest("hex").slice(0, 16),
  };
}
