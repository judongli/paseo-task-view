import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const planNodeStatusSchema = z.enum([
  "planned",
  "in_progress",
  "pending_review",
  "done",
  "failed",
  "needs_reverify",
]);
export type PlanNodeStatus = z.infer<typeof planNodeStatusSchema>;

export const planNodeRoleSchema = z.enum(["path", "goal"]);
export type PlanNodeRole = z.infer<typeof planNodeRoleSchema>;

export const acceptanceCriterionSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  kind: z.enum(["auto", "manual"]).default("auto"),
  passed: z.boolean().default(false),
  evidence: z.string().nullable().default(null),
  verifiedBy: z.enum(["agent", "user"]).nullable().default(null),
  verifiedAt: z.string().nullable().default(null),
});
export type AcceptanceCriterion = z.infer<typeof acceptanceCriterionSchema>;

export const reportScreenshotSchema = z.object({
  path: z.string().min(1),
  caption: z.string().default(""),
});
export type ReportScreenshot = z.infer<typeof reportScreenshotSchema>;

export const acceptanceReportSchema = z.object({
  summary: z.string().default(""),
  screenshots: z.array(reportScreenshotSchema).default([]),
});
export type AcceptanceReport = z.infer<typeof acceptanceReportSchema>;

export const MAX_REVIEW_IMAGES = 4;
export const MAX_REVIEW_IMAGE_BYTES = 3 * 1024 * 1024;
export const MAX_REVIEW_TOTAL_BYTES = 6 * 1024 * 1024;

const reviewImageSchema = z.object({
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
  data: z.string().min(1).max(Math.ceil(MAX_REVIEW_IMAGE_BYTES / 3) * 4, "单张图片不能超过 3 MB")
    .refine((value) => value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value), "图片编码无效"),
});
export type ReviewImage = z.infer<typeof reviewImageSchema>;
export const reviewImagesSchema = z.array(reviewImageSchema).max(MAX_REVIEW_IMAGES, "最多附 4 张图片")
  .refine((images) => images.reduce((sum, { data }) =>
    sum + data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0), 0
  ) <= MAX_REVIEW_TOTAL_BYTES, "图片合计不能超过 6 MB");

export const planNodeSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  role: planNodeRoleSchema.default("path"),
  // Read-only history preserved when importing a legacy graph.
  sealed: z.literal(true).optional(),
  goal: z.string().default(""),
  method: z.string().default(""),
  status: planNodeStatusSchema.default("planned"),
  dependsOn: z.array(z.string().min(1)).default([]),
  acceptanceCriteria: z.array(acceptanceCriterionSchema).default([]),
  workspaceId: z.string().nullable().default(null),
  branch: z.string().nullable().default(null),
  workerAgentId: z.string().nullable().default(null),
  verificationSummary: z.string().nullable().default(null),
  report: acceptanceReportSchema.nullable().default(null),
  reviewId: z.string().trim().min(1).nullable().optional(),
  reviewAgentId: z.string().min(1).nullish(),
  rejectionImagePaths: z.array(z.string().min(1)).optional(),
  failureReason: z.string().nullable().default(null),
  notes: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PlanNode = z.infer<typeof planNodeSchema>;

const deliveryIdSchema = z.string().trim().min(1);
export const deliverySchema = z.object({
  id: deliveryIdSchema,
  title: z.string().default(""),
  summary: z.string().default(""),
  parentDeliveryId: deliveryIdSchema.nullable().optional(),
  nodes: z.array(planNodeSchema).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Delivery = z.infer<typeof deliverySchema>;

const planBookSchema = z.object({
  taskRootWorkspaceId: z.string().min(1),
  revision: z.number().int().nonnegative().default(0),
  updatedAt: z.string(),
  deliveries: z.array(deliverySchema),
  focusDeliveryId: deliveryIdSchema.nullable(),
});
export type PlanBook = z.infer<typeof planBookSchema>;

// The top-level graph is a read projection, never a second source of truth.
export function projectPlan(book: PlanBook) {
  const focused = book.deliveries.find((d) => d.id === book.focusDeliveryId) ?? book.deliveries.at(0);
  return {
    ...book,
    focusDeliveryId: focused?.id ?? null,
    title: focused?.title ?? "",
    summary: focused?.summary ?? "",
    nodes: focused?.nodes ?? [],
  };
}
export type TaskPlan = ReturnType<typeof projectPlan>;

// Only the legacy reader recognizes the retired historical marker. Preserve the
// whole DAG, evidence and review identities, including shared prerequisites.
const legacyPlanSchema = planBookSchema.omit({ deliveries: true, focusDeliveryId: true }).extend({
  title: z.string().default(""),
  summary: z.string().default(""),
  nodes: z.array(planNodeSchema.extend({ acceptedAsGoal: z.literal(true).optional() })).default([]),
  deliveries: z.undefined().optional(),
}).transform(({ nodes, title, summary, ...base }): PlanBook => {
  const deliveries: Delivery[] = [];
  if (nodes.length || title || summary) {
    deliveries.push({
      id: "legacy",
      title,
      summary,
      parentDeliveryId: null,
      createdAt: nodes.map((n) => n.createdAt).sort()[0] ?? base.updatedAt,
      updatedAt: base.updatedAt,
      nodes: nodes.map(({ acceptedAsGoal, ...node }) => acceptedAsGoal ? { ...node, sealed: true } : node),
    });
  }
  return { ...base, deliveries, focusDeliveryId: deliveries[0]?.id ?? null };
});
export const taskPlanSchema = z.union([planBookSchema, legacyPlanSchema]).transform(projectPlan);

export function requireDelivery(plan: PlanBook, deliveryId?: string): Delivery {
  const id = deliveryId ?? plan.focusDeliveryId;
  const delivery = plan.deliveries.find((entry) => entry.id === id);
  if (!delivery) throw new Error(id ? `交付不存在（deliveryId）：${id}` : "当前没有交付，请先创建交付。");
  return delivery;
}

export function allDeliveriesDone(plan: PlanBook): boolean {
  const populated = plan.deliveries.filter(({ nodes }) => nodes.length > 0);
  return populated.length > 0 && populated.every(({ nodes }) =>
    nodes.some((node) => node.role === "goal" && node.status === "done")
  );
}

export function deliveryDirectory(plan: PlanBook) {
  return plan.deliveries.map(({ id, title, nodes, parentDeliveryId }) => ({
    id, title,
    goalStatus: nodes.find((n) => n.role === "goal")?.status ?? null,
    parentDeliveryId: parentDeliveryId ?? null,
    pendingReviewCount: nodes.filter((n) => n.role === "goal" && n.status === "pending_review").length,
  }));
}

const criterionInputSchema = z.object({
  id: z.string().trim().min(1).optional(),
  text: z.string().trim().min(1),
  kind: z.enum(["auto", "manual"]).optional(),
});

export const upsertNodeInputSchema = z.object({
  id: z.string().trim().min(1),
  title: z.string().trim().min(1),
  role: planNodeRoleSchema.optional(),
  goal: z.string().trim().optional(),
  method: z.string().trim().optional(),
  dependsOn: z.array(z.string().trim().min(1)).optional(),
  acceptanceCriteria: z.array(criterionInputSchema).optional(),
  workspaceId: z.string().trim().nullable().optional(),
  branch: z.string().trim().nullable().optional(),
  workerAgentId: z.string().trim().nullable().optional(),
  notes: z.string().trim().nullable().optional(),
}).superRefine((node, ctx) => {
  if (node.role !== "goal") return;
  if (!node.goal) {
    ctx.addIssue({ code: "custom", path: ["goal"], message: "目标节点必须填写非空的目标说明（goal）。" });
  }
  if (!node.acceptanceCriteria?.length) {
    ctx.addIssue({ code: "custom", path: ["acceptanceCriteria"], message: "目标节点至少需要一条验收标准（acceptanceCriteria）。" });
  }
});
export type UpsertNodeInput = z.infer<typeof upsertNodeInputSchema>;

export const createDeliveryInputSchema = z.object({
  title: z.string().trim().min(1),
  summary: z.string().trim().optional(),
  parentDeliveryId: deliveryIdSchema.nullable().optional(),
  goal: z.string().trim().min(1, "请填写非空的目标说明（goal）。"),
  acceptanceCriteria: z.array(criterionInputSchema).min(1, "请至少提供一条验收标准（acceptanceCriteria）。"),
  paths: z.array(upsertNodeInputSchema.refine((node) => node.role !== "goal" && node.id !== "goal", {
    message: "paths 仅包含路径节点，goal 是保留的目标 ID。",
  })).optional(),
});
export type CreateDeliveryInput = z.infer<typeof createDeliveryInputSchema>;

// Missing evidence and report fields are assessed together in the store.
export const submitReviewInputSchema = z.object({
  deliveryId: deliveryIdSchema.optional(),
  nodeId: z.string().trim().min(1),
  criteriaResults: z.array(z.object({
    id: z.string().trim().min(1),
    passed: z.boolean().default(false).describe("自动项填写实测结果，人工项保持 false"),
    evidence: z.string().trim().nullable().optional().describe("自动项提供验证证据，人工项提供可评审的预览或对比说明"),
  })).default([]),
  report: z.object({
    summary: z.string().trim().default(""),
    screenshots: z.array(z.object({
      path: z.string().trim().describe("截图文件的本地路径"),
      caption: z.string().trim().optional(),
    })).optional(),
  }).default({ summary: "" }),
});
export type SubmitReviewInput = z.infer<typeof submitReviewInputSchema>;

export interface ReviewGap {
  code: "unfinished_path" | "auto" | "manual" | "summary" | "screenshot" | "goal" | "invalid_result";
  message: string;
  criterionId?: string;
  nodeId?: string;
}

// ─── RPC & Subscription Contracts ────────────────────────────────────────────

export const getPlanRpc = defineRpc({
  name: "plan.get",
  input: z.object({
    workspaceId: z.string().min(1),
  }),
  output: z.object({
    plan: taskPlanSchema,
  }),
});

export const watchPlanSubscription = defineSubscription({
  name: "plan.watch",
  input: z.object({
    workspaceId: z.string().min(1),
  }),
  event: z.object({
    plan: taskPlanSchema,
  }),
});

export const focusDeliveryRpc = defineRpc({
  name: "plan.focus_delivery",
  input: z.object({
    workspaceId: z.string().min(1),
    deliveryId: deliveryIdSchema,
  }),
  output: z.object({ plan: taskPlanSchema }),
});

export const upsertPlanNodesRpc = defineRpc({
  name: "plan.upsert_nodes",
  input: z.object({
    deliveryId: deliveryIdSchema.optional(),
    workspaceId: z.string().min(1),
    title: z.string().trim().optional(),
    summary: z.string().trim().optional(),
    nodes: z.array(upsertNodeInputSchema),
  }),
  output: z.object({
    plan: taskPlanSchema,
  }),
});

export const toggleCriterionRpc = defineRpc({
  name: "plan.toggle_criterion",
  input: z.object({
    deliveryId: deliveryIdSchema.optional(),
    workspaceId: z.string().min(1),
    nodeId: z.string().min(1),
    criterionId: z.string().min(1),
    reviewId: z.string().trim().min(1).optional(),
    passed: z.boolean(),
    evidence: z.string().trim().nullable().optional(),
  }),
  output: z.object({
    plan: taskPlanSchema,
  }),
});

export const updateNodeStatusRpc = defineRpc({
  name: "plan.update_node_status",
  input: z.object({
    deliveryId: deliveryIdSchema.optional(),
    workspaceId: z.string().min(1),
    nodeId: z.string().min(1),
    status: planNodeStatusSchema,
    reason: z.string().trim().nullable().optional(),
  }),
  output: z.object({
    plan: taskPlanSchema,
  }),
});

export const reviewGoalRpc = defineRpc({
  name: "plan.review_goal",
  input: z.object({
    deliveryId: deliveryIdSchema.optional(),
    workspaceId: z.string().min(1),
    nodeId: z.string().min(1),
    reviewId: z.string().trim().min(1),
    approved: z.boolean(),
    comment: z.string().trim().nullable().optional(),
    images: reviewImagesSchema.optional(),
  }).refine((input) => !input.approved || !input.images?.length, "仅打回修改时可以附图"),
  output: z.object({
    plan: taskPlanSchema,
    deliveryWarning: z.string().optional(),
  }),
});

export const readReportImageRpc = defineRpc({
  name: "plan.read_image",
  input: z.object({
    path: z.string().min(1),
  }),
  output: z.object({
    dataUrl: z.string(),
    fileName: z.string(),
  }),
});

export const taskPlanSummarySchema = z.object({
  taskRootWorkspaceId: z.string().min(1),
  title: z.string().default(""),
  goalTitle: z.string().nullable().default(null),
  goalStatus: planNodeStatusSchema.nullable().default(null),
  allDeliveriesDone: z.boolean().optional(),
  total: z.number().int().nonnegative().default(0),
  done: z.number().int().nonnegative().default(0),
  inProgress: z.number().int().nonnegative().default(0),
  pendingReview: z.number().int().nonnegative().default(0),
  failed: z.number().int().nonnegative().default(0),
});
export type TaskPlanSummary = z.infer<typeof taskPlanSummarySchema>;

export const watchAllPlanSummariesSubscription = defineSubscription({
  name: "plan.watch_all",
  input: z.object({}),
  event: z.object({
    summaries: z.array(taskPlanSummarySchema),
  }),
});

export const deletePlanNodeRpc = defineRpc({
  name: "plan.delete_node",
  input: z.object({
    deliveryId: deliveryIdSchema.optional(),
    workspaceId: z.string().min(1),
    nodeId: z.string().min(1),
  }),
  output: z.object({
    plan: taskPlanSchema,
  }),
});

// ─── Pure DAG Helpers (shared by server & client) ────────────────────────────

export interface PlanLayer {
  readonly layerIndex: number;
  readonly nodes: readonly PlanNode[];
}

export function validateDagNoCycles(nodes: readonly Pick<PlanNode, "id" | "dependsOn">[]): string | null {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const state = new Map<string, "visiting" | "visited">();
  const stack: string[] = [];

  const dfs = (id: string): string | null => {
    state.set(id, "visiting");
    stack.push(id);
    const node = byId.get(id);
    if (node) {
      for (const dep of node.dependsOn) {
        if (!byId.has(dep)) continue;
        const depState = state.get(dep);
        if (depState === "visiting") {
          const cycleStart = stack.indexOf(dep);
          return [...stack.slice(cycleStart), dep].join(" -> ");
        }
        if (!depState) {
          const found = dfs(dep);
          if (found) return found;
        }
      }
    }
    stack.pop();
    state.set(id, "visited");
    return null;
  };

  for (const node of nodes) {
    if (!state.has(node.id)) {
      const cycle = dfs(node.id);
      if (cycle) return cycle;
    }
  }
  return null;
}

/**
 * Computes top-down topological layers (Layer 0 has no upstream dependencies;
 * Layer k depends on at least one node in Layer k-1). Nodes in the same layer
 * have no dependencies on each other and can execute in parallel.
 */
export function computePlanLayers(nodes: readonly PlanNode[]): PlanLayer[] {
  if (nodes.length === 0) return [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const depth = new Map<string, number>();

  const resolveDepth = (id: string, visiting: Set<string>): number => {
    const cached = depth.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const node = byId.get(id);
    let maxParent = -1;
    if (node) {
      for (const dep of node.dependsOn) {
        if (!byId.has(dep)) continue;
        const d = resolveDepth(dep, visiting);
        if (d > maxParent) maxParent = d;
      }
    }
    visiting.delete(id);
    const myDepth = maxParent + 1;
    depth.set(id, myDepth);
    return myDepth;
  };

  for (const node of nodes) {
    resolveDepth(node.id, new Set());
  }

  // Keep the unique current Goal node anchored at the bottom destination layer
  // even while intermediate path nodes are still growing toward it.
  const maxPathDepth = nodes
    .filter((n) => n.role !== "goal")
    .reduce((max, n) => Math.max(max, depth.get(n.id) ?? 0), -1);
  for (const node of nodes) {
    if (node.role === "goal" && maxPathDepth >= 0) {
      const cur = depth.get(node.id) ?? 0;
      if (cur <= maxPathDepth) {
        depth.set(node.id, maxPathDepth + 1);
      }
    }
  }

  const buckets = new Map<number, PlanNode[]>();
  for (const node of nodes) {
    const d = depth.get(node.id) ?? 0;
    const list = buckets.get(d);
    if (list) list.push(node);
    else buckets.set(d, [node]);
  }

  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([layerIndex, layerNodes]) => ({
      layerIndex,
      nodes: layerNodes,
    }));
}

export function findReadyNodeIds(nodes: readonly PlanNode[]): string[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return nodes
    .filter((node) => {
      if (node.role !== "path") return false;
      if (node.status !== "planned" && node.status !== "needs_reverify" && node.status !== "failed") {
        return false;
      }
      return node.dependsOn.every((depId) => {
        const dep = byId.get(depId);
        return !dep || dep.status === "done";
      });
    })
    .map((n) => n.id);
}

export function collectPrerequisiteIds(nodes: readonly PlanNode[], rootIds: readonly string[]): Set<string> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const visited = new Set<string>();
  const stack = [...rootIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const dep of byId.get(id)?.dependsOn ?? []) stack.push(dep);
  }
  return visited;
}

export function acceptedHistoryIds(nodes: readonly PlanNode[]): Set<string> {
  if (nodes.some((node) => node.role === "goal" && node.status === "done")) {
    return new Set(nodes.map((node) => node.id));
  }
  return collectPrerequisiteIds(
    nodes,
    nodes.filter((node) => node.sealed)
      .map((node) => node.id),
  );
}

export function summarizePlanProgress(nodes: readonly PlanNode[]): {
  total: number;
  done: number;
  pendingReview: number;
  inProgress: number;
  planned: number;
  failed: number;
  needsReverify: number;
} {
  let done = 0;
  let pendingReview = 0;
  let inProgress = 0;
  let planned = 0;
  let failed = 0;
  let needsReverify = 0;
  for (const node of nodes) {
    switch (node.status) {
      case "done":
        done++;
        break;
      case "pending_review":
        pendingReview++;
        break;
      case "in_progress":
        inProgress++;
        break;
      case "planned":
        planned++;
        break;
      case "failed":
        failed++;
        break;
      case "needs_reverify":
        needsReverify++;
        break;
    }
  }
  return { total: nodes.length, done, pendingReview, inProgress, planned, failed, needsReverify };
}
