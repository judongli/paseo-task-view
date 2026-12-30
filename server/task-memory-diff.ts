import { redact } from "./memory-redaction";
import type { ReflowEvent } from "./task-reflow";
import type { PaseoWorkspace } from "@getpaseo/client";
import { createHash } from "node:crypto";
import { z } from "zod";
import { planNodeStatusSchema, type PlanNodeStatus, type TaskPlan } from "../shared/plan-contracts";
import { isSecretaryRootWorkspace } from "./secretary-directory";
import { truncateTimelineText } from "./timeline-utils";

export const TASK_MEMORY_DELTA_BUDGET = 9_000;
const RECENT_COMPLETION_MS = 30 * 24 * 60 * 60_000;
const TASK_BUCKET_META_KEY = "paseo.taskBucket";

const taskBucketSchema = z.enum(["active", "paused", "completed"]);
type TaskBucket = z.infer<typeof taskBucketSchema>;

const snapshotTextSchema = z.object({ digest: z.string(), excerpt: z.string() });
const snapshotNodeSchema = z.object({
  deliveryId: z.string().optional(),
  id: z.string(),
  status: planNodeStatusSchema,
  title: snapshotTextSchema,
  goal: snapshotTextSchema,
  verificationSummary: snapshotTextSchema,
  reportSummary: snapshotTextSchema,
});
const snapshotTaskSchema = z.object({
  workspaceId: z.string(),
  title: snapshotTextSchema,
  project: z.string(),
  projectId: z.string().optional(),
  branch: z.string(),
  bucket: taskBucketSchema,
  completedAt: z.string().nullable(),
  includeInBaseline: z.boolean(),
  goalNodeId: z.string().optional(),
  nodes: z.array(snapshotNodeSchema),
});
export const taskMemorySnapshotSchema = z.object({
  version: z.literal(2),
  reflowAcknowledged: z.array(z.string()).optional(),
  reflowCheckpoint: z.string().datetime().optional(),
  tasks: z.array(snapshotTaskSchema),
  pendingBaseline: z.array(z.string()).optional(),
});
export type TaskMemorySnapshot = z.infer<typeof taskMemorySnapshotSchema>;
type SnapshotTask = z.infer<typeof snapshotTaskSchema>;
type SnapshotNode = z.infer<typeof snapshotNodeSchema>;

const nodeFields = ["title", "goal", "verificationSummary", "reportSummary"] as const;
type NodeField = (typeof nodeFields)[number];

type TaskMemoryNodeDelta = {
  nodeId: string;
  deliveryId?: string;
  change: "added" | "removed" | "updated";
  title: string;
  previousTitle?: string;
  oldStatus: PlanNodeStatus | null;
  newStatus: PlanNodeStatus | null;
  changedFields?: NodeField[];
  goal?: string;
  verificationSummary?: string;
  reportSummary?: string;
};

type TaskMemoryTaskDelta = {
  workspaceId: string;
  change: "baseline" | "added" | "removed" | "updated";
  title: string;
  previousTitle?: string;
  project: string;
  projectId?: string;
  branch: string;
  oldBucket: TaskBucket | null;
  newBucket: TaskBucket | null;
  completedAt?: string;
  nodeStatusCounts?: Partial<Record<PlanNodeStatus, number>>;
  nodes: TaskMemoryNodeDelta[];
  reflow?: ReflowEvent[];
};

export type TaskMemoryDelta = {
  hasChanges: boolean;
  hasMore?: boolean;
  baseline: boolean;
  tasks: TaskMemoryTaskDelta[];
  // Commit only after a successful worker. Baselines acknowledge complete root
  // overviews, while subsequent runs acknowledge only the exact deltas sent.
  nextSnapshot: TaskMemorySnapshot;
};

/** The task grouping comes from metadata, never from transient workspace runtime status. */
export function readTaskBucket(workspace: Pick<PaseoWorkspace, "metadata">): TaskBucket {
  const bucket = workspace.metadata?.[TASK_BUCKET_META_KEY];
  return bucket === "paused" || bucket === "completed" ? bucket : "active";
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function briefText(value: string, max: number): string {
  return truncateTimelineText(redact(value).replace(/\s+/g, " ").trim(), max);
}

function summaryExcerpt(value: string, max: number): string {
  // Keep brief prose. Never send fenced content, diff hunks, stack traces or embedded images.
  let fence: string | undefined;
  let inDiff = false;
  const lines = value.split(/\r?\n/).filter((line) => {
    const marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
      return false;
    }
    if (marker) {
      fence = marker[1];
      return false;
    }
    if (/^\s*(?:diff --git\b|@@\s)/.test(line)) inDiff = true;
    if (inDiff && !line.trim()) inDiff = false;
    return !inDiff && !/^\s*(?:index [\da-f]{6,}\.\.|[+-]{3}\s|[+-](?!\s)|at \S+\s*\(|\[?(?:DEBUG|INFO|WARN(?:ING)?|ERROR|TRACE)\]?[:\s]|[!]?\[[^\]]*\]\(data:|data:[^;,]+;base64,)/i.test(line);
  });
  return briefText(lines.join(" ").replace(/data:[^;,\s]+;base64,[A-Za-z\d+/_=-]+/gi, ""), max);
}

function snapshotText(value: string | null | undefined, max: number, sanitize = briefText) {
  const text = redact(value ?? "");
  return { digest: createHash("sha256").update(text).digest("hex"), excerpt: sanitize(text, max) };
}

function timestamp(value: string | null | undefined): number {
  const time = Date.parse(value ?? "");
  return Number.isFinite(time) ? time : -Infinity;
}

// Old version-2 snapshots used bare node IDs. Treat those as the migrated
// delivery so an upgrade or a focus change never fabricates node churn.
function nodeKey(node: Pick<SnapshotNode, "deliveryId" | "id">): string {
  return JSON.stringify([node.deliveryId ?? "legacy", node.id]);
}

export function buildTaskMemorySnapshot(
  workspaces: readonly PaseoWorkspace[],
  plans: readonly TaskPlan[],
  now: Date,
): TaskMemorySnapshot {
  const plansById = new Map(plans.map((plan) => [plan.taskRootWorkspaceId, plan]));
  const cutoff = now.getTime() - RECENT_COMPLETION_MS;
  // The archive-in-progress marker can be cleared after a failure. Only absence from the
  // authoritative workspace listing counts as an archive.
  const tasks = workspaces.filter(isSecretaryRootWorkspace)
    .map((workspace): SnapshotTask => {
      const plan = plansById.get(workspace.id);
      const goal = plan?.nodes.find((node) => node.role === "goal");
      const deliveries = plan?.deliveries?.length ? plan.deliveries : [{ id: undefined, nodes: plan?.nodes ?? [] }];
      const goals = deliveries.map((delivery) => delivery.nodes.find((node) => node.role === "goal"));
      const acceptanceTime = goals.every((item) => item?.status === "done")
        ? Math.max(...goals.map((item) => timestamp(item?.updatedAt))) : -Infinity;
      const completedActivityTime = Number.isFinite(acceptanceTime) ? acceptanceTime : Math.max(
        timestamp(workspace.activityAt), timestamp(workspace.statusEnteredAt),
        timestamp(workspace.createdAt), timestamp(plan?.updatedAt),
      );
      const bucket = readTaskBucket(workspace);
      return {
        workspaceId: workspace.id,
        title: snapshotText(workspace.title?.trim() || workspace.name, 120),
        ...(workspace.projectId ? { projectId: redact(workspace.projectId) } : {}),
        project: briefText(workspace.projectCustomName?.trim() || workspace.projectDisplayName || "", 80),
        branch: briefText(workspace.gitRuntime?.currentBranch ?? "", 90),
        bucket,
        completedAt: bucket === "completed" && Number.isFinite(acceptanceTime) ? new Date(acceptanceTime).toISOString() : null,
        includeInBaseline: bucket !== "completed" || completedActivityTime >= cutoff,
        ...(goal ? { goalNodeId: nodeKey({ id: goal.id, deliveryId: plan?.focusDeliveryId ?? undefined }) } : {}),
        nodes: deliveries.flatMap(({ id: deliveryId, nodes }) => nodes.map((node) => ({
          ...(deliveryId ? { deliveryId } : {}),
          id: node.id,
          status: node.status,
          title: snapshotText(node.title, 110),
          goal: snapshotText(node.goal, 220, summaryExcerpt),
          verificationSummary: snapshotText(node.verificationSummary, 260, summaryExcerpt),
          reportSummary: snapshotText(node.report?.summary, 320, summaryExcerpt),
        }))).sort((a, b) => compareIds(nodeKey(a), nodeKey(b))),
      };
    }).sort((a, b) => compareIds(a.workspaceId, b.workspaceId));
  return { version: 2, tasks };
}

function diffNodes(previous: SnapshotNode[], current: SnapshotNode[]): {
  delta: TaskMemoryNodeDelta;
  node: SnapshotNode | undefined;
  id: string;
}[] {
  const beforeById = new Map(previous.map((node) => [nodeKey(node), node]));
  const afterById = new Map(current.map((node) => [nodeKey(node), node]));
  const ids = [...new Set([...beforeById.keys(), ...afterById.keys()])].sort(compareIds);
  return ids.flatMap((id) => {
    const before = beforeById.get(id);
    const after = afterById.get(id);
    const shown = after ?? before!;
    const changedFields = before && after
      ? nodeFields.filter((field) => before[field].digest !== after[field].digest)
      : [];
    if (before && after && before.status === after.status && changedFields.length === 0) return [];
    const delta: TaskMemoryNodeDelta = {
      nodeId: briefText(shown.id, 120),
      ...(shown.deliveryId ? { deliveryId: shown.deliveryId } : {}),
      change: !before ? "added" : !after ? "removed" : "updated",
      title: shown.title.excerpt,
      ...(changedFields.includes("title") ? { previousTitle: before!.title.excerpt } : {}),
      oldStatus: before?.status ?? null,
      newStatus: after?.status ?? null,
      ...(changedFields.length ? { changedFields } : {}),
    };
    if (after) {
      for (const field of ["goal", "verificationSummary", "reportSummary"] as const) {
        const text = after[field].excerpt;
        if (text || changedFields.includes(field)) delta[field] = text;
      }
    }
    return [{ id, delta, node: after }];
  });
}

function baselineOverview(current: TaskMemorySnapshot, previous?: TaskMemorySnapshot): TaskMemoryDelta {
  const tasks: TaskMemoryTaskDelta[] = [];
  const included = new Map(previous?.tasks.map((task) => [task.workspaceId, task]));
  const pending = new Set(previous?.pendingBaseline);
  const deferred: string[] = [];
  const candidates: Array<{ task: TaskMemoryTaskDelta; nodes: SnapshotNode[]; goalId?: string }> = [];
  let remaining = TASK_MEMORY_DELTA_BUDGET - JSON.stringify({ baseline: true, tasks }).length;
  for (const entry of current.tasks) {
    if (previous && !pending.has(entry.workspaceId)) continue;
    // Older completed tasks are tracked but don't crowd out this overview.
    if (!previous && !entry.includeInBaseline) {
      included.set(entry.workspaceId, entry);
      continue;
    }
    const nodeStatusCounts: Partial<Record<PlanNodeStatus, number>> = {};
    for (const { status } of entry.nodes) nodeStatusCounts[status] = (nodeStatusCounts[status] ?? 0) + 1;
    const task: TaskMemoryTaskDelta = {
      workspaceId: entry.workspaceId,
      change: "baseline",
      title: entry.title.excerpt,
      project: entry.project,
      ...(entry.projectId ? { projectId: entry.projectId } : {}),
      branch: entry.branch,
      oldBucket: null,
      newBucket: entry.bucket,
      ...(entry.completedAt ? { completedAt: entry.completedAt } : {}),
      ...(entry.nodes.length ? { nodeStatusCounts } : {}),
      nodes: [],
    };
    const cost = JSON.stringify(task).length + Number(tasks.length > 0);
    if (cost > remaining) {
      deferred.push(entry.workspaceId);
      continue;
    }
    remaining -= cost;
    included.set(entry.workspaceId, entry);
    tasks.push(task);
    const priority = ["pending_review", "failed", "needs_reverify", "in_progress", "done", "planned"];
    const nodes = [...entry.nodes].sort((a, b) =>
      Number(nodeKey(b) === entry.goalNodeId) - Number(nodeKey(a) === entry.goalNodeId) ||
      priority.indexOf(a.status) - priority.indexOf(b.status) ||
      Number(Boolean(b.reportSummary.excerpt || b.verificationSummary.excerpt)) -
        Number(Boolean(a.reportSummary.excerpt || a.verificationSummary.excerpt)),
    );
    candidates.push({ task, nodes, goalId: entry.goalNodeId });
  }
  // Spend the remaining budget round-robin on representative nodes only after
  // every root that fits has a summary. Baseline progress is not a node delta.
  for (let i = 0; i < 2; i++) {
    for (const { task, nodes, goalId } of candidates) {
      const node = nodes[i];
      if (!node) continue;
      const sample: TaskMemoryNodeDelta = {
        nodeId: briefText(node.id, 70),
        ...(node.deliveryId ? { deliveryId: node.deliveryId } : {}),
        change: "added",
        title: briefText(node.title.excerpt, 72),
        oldStatus: null,
        newStatus: node.status,
        ...(nodeKey(node) === goalId && node.goal.excerpt ? { goal: briefText(node.goal.excerpt, 96) } : {}),
        ...(node.reportSummary.excerpt ? { reportSummary: briefText(node.reportSummary.excerpt, 110) }
          : node.verificationSummary.excerpt ? { verificationSummary: briefText(node.verificationSummary.excerpt, 110) }
            : {}),
      };
      const cost = JSON.stringify(sample).length + Number(task.nodes.length > 0);
      if (cost > remaining) continue;
      remaining -= cost;
      task.nodes.push(sample);
    }
  }
  return {
    baseline: true,
    hasChanges: tasks.length > 0,
    tasks,
    // Store every exact node of covered roots. Only the initial overview is
    // compact, so later edits to an unsampled node are still detected in full.
    nextSnapshot: {
      version: 2,
      tasks: [...included.values()].sort((a, b) => compareIds(a.workspaceId, b.workspaceId)),
      ...(deferred.length ? { pendingBaseline: deferred } : {}),
    },
  };
}

export function diffTaskMemory(previous: TaskMemorySnapshot | null, current: TaskMemorySnapshot, maxTasks?: number): TaskMemoryDelta {
  // Sync workers must account for every delivery, including unsampled nodes.
  // Only historical completions are pre-acknowledged on a fresh installation.
  const baseline = !previous;
  if (maxTasks !== undefined) {
    previous ??= { version: 2, tasks: current.tasks.filter(t => !t.includeInBaseline) };
    if (previous.pendingBaseline?.length) previous = { ...previous, pendingBaseline: undefined };
  }
  if (!previous) return baselineOverview(current);
  if (previous.pendingBaseline?.length) {
    const continuation = baselineOverview(current, previous);
    if (continuation.hasChanges) return continuation;
  }
  let hasMore = false;
  const beforeById = new Map(previous.tasks.map((task) => [task.workspaceId, task]));
  const afterById = new Map(current.tasks.map((task) => [task.workspaceId, task]));
  const nextById = new Map(beforeById);
  const tasks: TaskMemoryTaskDelta[] = [];
  let remaining = TASK_MEMORY_DELTA_BUDGET - JSON.stringify({ baseline, tasks }).length;
  const ids = [...new Set([...beforeById.keys(), ...afterById.keys()])].sort(compareIds);
  for (const id of ids) {
    const before = beforeById.get(id);
    const after = afterById.get(id);
    const shown = after ?? before!;
    const renamed = !!before && !!after && before.title.digest !== after.title.digest;
    const taskChanged = !before || !after || renamed || before.projectId !== after.projectId || before.bucket !== after.bucket;
    // A missing root is one task removal, not an individual removal of every archived node.
    const changes = after ? diffNodes(before?.nodes ?? [], after.nodes) : [];
    if (!taskChanged && changes.length === 0) continue;

    const task: TaskMemoryTaskDelta = {
      workspaceId: id,
      change: !before ? "added" : !after ? "removed" : "updated",
      title: shown.title.excerpt,
      ...(renamed ? { previousTitle: before!.title.excerpt } : {}),
      project: shown.project,
      ...(shown.projectId ? { projectId: shown.projectId } : {}),
      branch: shown.branch,
      oldBucket: before?.bucket ?? null,
      newBucket: after?.bucket ?? null,
      ...(shown.completedAt ? { completedAt: shown.completedAt } : {}),
      nodes: [],
    };
    const taskCost = JSON.stringify(task).length + Number(tasks.length > 0);
    const firstNodeCost = changes.length ? JSON.stringify(changes[0].delta).length : 0;
    if (tasks.length >= (maxTasks ?? Infinity) || taskCost + (taskChanged ? 0 : firstNodeCost) > remaining) {
      if (!tasks.length) throw new Error("Task delta exceeds budget");
      hasMore = true;
      break;
    }
    if (baseline) task.change = "baseline";
    remaining -= taskCost;
    tasks.push(task);
    if (!after) {
      nextById.delete(id);
      continue;
    }

    const nextNodes = new Map(before?.nodes.map((node) => [nodeKey(node), node]));
    for (const { id: nodeId, delta, node } of changes) {
      const cost = JSON.stringify(delta).length + Number(task.nodes.length > 0);
      if (cost > remaining) break;
      remaining -= cost;
      task.nodes.push(delta);
      if (node) nextNodes.set(nodeId, node);
      else nextNodes.delete(nodeId);
    }
    nextById.set(id, { ...after, nodes: [...nextNodes.values()].sort((a, b) => compareIds(nodeKey(a), nodeKey(b))) });
    if (task.nodes.length < changes.length) {
      hasMore = true;
      break;
    }
  }
  return {
    hasChanges: tasks.length > 0,
    baseline,
    ...(hasMore ? { hasMore } : {}),
    tasks,
    nextSnapshot: { version: 2, tasks: [...nextById.values()].sort((a, b) => compareIds(a.workspaceId, b.workspaceId)) },
  };
}
