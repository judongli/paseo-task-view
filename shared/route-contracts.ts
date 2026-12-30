import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import {
  acceptanceCriterionSchema,
  acceptanceReportSchema,
  criterionInputSchema,
  NODE_METHOD_DESCRIPTION,
  previewInputSchema,
  REPORT_LEFTOVERS_DESCRIPTION,
  reportScreenshotInputSchema,
  reportScreenshotSchema,
  reviewImagesSchema,
  SCREENSHOT_LIST_DESCRIPTION,
  submitReviewInputSchema,
} from "./plan-contracts";

/**
 * Route book: the task map as a ledger of "things" (事), each with an ordered route of steps.
 * No node graph, no dependencies — the order of `steps` is the route.
 */

export const stepStatusSchema = z.enum(["todo", "doing", "done", "failed"]);
export type StepStatus = z.infer<typeof stepStatusSchema>;

/** Why a thing was put away. Paused things stay in the digest as 暂缓 and can be resumed. */
export const thingCloseReasonSchema = z.enum(["superseded", "dropped", "paused"]);
export type ThingCloseReason = z.infer<typeof thingCloseReasonSchema>;

export const thingReviewStatusSchema = z.enum(["none", "pending", "rejected", "accepted"]);
export type ThingReviewStatus = z.infer<typeof thingReviewStatusSchema>;

export const assignmentSchema = z.object({
  title: z.string().min(1),
  workerAgentId: z.string().min(1).nullable().default(null),
  status: stepStatusSchema.default("todo"),
});
export type Assignment = z.infer<typeof assignmentSchema>;

export const stepVerificationSchema = z.object({
  /** One-sentence conclusion. */
  summary: z.string().default(""),
  evidence: z.string().nullable().default(null),
  screenshots: z.array(reportScreenshotSchema).default([]),
  leftovers: z.array(z.string().min(1)).optional(),
});
export type StepVerification = z.infer<typeof stepVerificationSchema>;

export const stepSchema = z.object({
  id: z.string().min(1),
  /** A result sentence: what is true when this step is done. */
  title: z.string().min(1),
  /** What this step hands over to the next one. */
  handoff: z.string().default(""),
  acceptanceCriteria: z.array(acceptanceCriterionSchema).default([]),
  status: stepStatusSchema.default("todo"),
  assignments: z.array(assignmentSchema).default([]),
  waitingOnUser: z.string().nullable().default(null),
  verification: stepVerificationSchema.nullable().default(null),
  failureReason: z.string().nullable().default(null),
  startedAt: z.string().nullable().default(null),
  doneAt: z.string().nullable().default(null),
});
export type Step = z.infer<typeof stepSchema>;

export const decisionSchema = z.object({
  reason: z.string().trim().min(1).optional(),
  supersedesAt: z.string().optional(),
  leaderId: z.string().optional(),
  at: z.string(),
  text: z.string().min(1),
  stepId: z.string().min(1).nullish(),
});
/** Drop a leading "MM/DD 定：" the writer already typed; the view adds its own date. */
export function stripDecisionPrefix(text: string): string {
  const stripped = text.trim().replace(/^\d{1,2}[/-]\d{1,2}\s*定\s*[:：]\s*/, "");
  return stripped || text.trim();
}
export type Decision = z.infer<typeof decisionSchema>;

const thingIdSchema = z.string().trim().min(1);

export const thingSchema = z.object({
  id: thingIdSchema,
  title: z.string().min(1),
  /** What it looks like when done. */
  goal: z.string().default(""),
  method: z.string().default(""),
  preview: acceptanceReportSchema.optional(),
  acceptanceCriteria: z.array(acceptanceCriterionSchema).default([]),
  /** "Where things stand now", one or two sentences. */
  summary: z.string().default(""),
  steps: z.array(stepSchema).default([]),
  decisions: z.array(decisionSchema).default([]),
  parentThingId: thingIdSchema.nullish(),
  supersededBy: thingIdSchema.nullish(),
  closedAt: z.string().nullish(),
  closeReason: thingCloseReasonSchema.nullish(),
  report: acceptanceReportSchema.nullable().default(null),
  verificationSummary: z.string().nullable().default(null),
  reviewStatus: thingReviewStatusSchema.default("none"),
  reviewId: z.string().trim().min(1).nullable().default(null),
  reviewAgentId: z.string().min(1).nullish(),
  rejectionImagePaths: z.array(z.string().min(1)).optional(),
  failureReason: z.string().nullable().default(null),
  acceptedAt: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Thing = z.infer<typeof thingSchema>;

export const routeBookSchema = z.object({
  taskRootWorkspaceId: z.string().min(1),
  things: z.array(thingSchema),
  revision: z.number().int().nonnegative().default(0),
  updatedAt: z.string(),
  /** The thing the side panel shows; navigation only, never content. */
  focusThingId: thingIdSchema.nullish(),
});
export type RouteBook = z.infer<typeof routeBookSchema>;

// ─── Derived ledger state ────────────────────────────────────────────────────

export type LedgerStatus = "advancing" | "waiting" | "pending_review" | "paused" | "ended";

export const LEDGER_LABEL: Record<LedgerStatus, string> = {
  advancing: "在推进",
  waiting: "等你",
  pending_review: "待验收",
  paused: "暂缓",
  ended: "结束",
};

export function isThingClosed(thing: Pick<Thing, "closedAt">): boolean {
  return Boolean(thing.closedAt);
}

export function isThingAccepted(thing: Pick<Thing, "reviewStatus">): boolean {
  return thing.reviewStatus === "accepted";
}

export function stepWaitingNotes(thing: Pick<Thing, "steps">): string[] {
  return thing.steps
    .map((step) => step.waitingOnUser?.trim())
    .filter((note): note is string => Boolean(note));
}

export function thingLedgerStatus(thing: Thing): LedgerStatus {
  if (isThingClosed(thing)) return thing.closeReason === "paused" ? "paused" : "ended";
  if (isThingAccepted(thing)) return "ended";
  if (thing.reviewStatus === "pending") return "pending_review";
  if (stepWaitingNotes(thing).length) return "waiting";
  return "advancing";
}

/** Index of the first step not yet done; -1 once the whole route is walked. */
export function currentStepIndex(thing: Pick<Thing, "steps">): number {
  return thing.steps.findIndex((step) => step.status !== "done");
}

export function isThingOpen(thing: Thing): boolean {
  return !isThingClosed(thing) && !isThingAccepted(thing);
}

export function ledgerEntries(book: Pick<RouteBook, "things">) {
  return book.things.map((thing) => {
    const index = currentStepIndex(thing);
    return {
      id: thing.id,
      title: thing.title,
      status: thingLedgerStatus(thing),
      statusLabel: LEDGER_LABEL[thingLedgerStatus(thing)],
      stepCount: thing.steps.length,
      doneSteps: thing.steps.filter((step) => step.status === "done").length,
      currentStep: index >= 0 ? { index: index + 1, id: thing.steps[index]!.id, title: thing.steps[index]!.title } : null,
      waiting: stepWaitingNotes(thing),
      reviewStatus: thing.reviewStatus,
      closeReason: thing.closeReason ?? null,
      parentThingId: thing.parentThingId ?? null,
      supersededBy: thing.supersededBy ?? null,
      updatedAt: thing.updatedAt,
    };
  });
}

/** Open things that are all accepted. A paused, unaccepted thing keeps the task open. */
export function allThingsDone(book: Pick<RouteBook, "things">): boolean {
  const live = book.things.filter((thing) => !isThingClosed(thing));
  const pausedUnfinished = book.things.some(
    (thing) => isThingClosed(thing) && thing.closeReason === "paused" && !isThingAccepted(thing),
  );
  return live.length > 0 && !pausedUnfinished && live.every(isThingAccepted);
}

export function defaultFocusThing(book: Pick<RouteBook, "things" | "focusThingId">): Thing | undefined {
  return (
    book.things.find((thing) => thing.id === book.focusThingId) ??
    book.things.find(isThingOpen) ??
    book.things.find((thing) => !isThingClosed(thing)) ??
    book.things.at(0)
  );
}

export function requireThing(book: Pick<RouteBook, "things" | "focusThingId">, thingId?: string): Thing {
  const thing = thingId === undefined ? defaultFocusThing(book) : book.things.find((entry) => entry.id === thingId);
  if (!thing) throw new Error(thingId ? `事不存在（thingId）：${thingId}` : "当前没有事，请先用 task_map_create 创建。");
  return thing;
}

export function requireStep(thing: Thing, stepId: string): Step {
  const step = thing.steps.find((entry) => entry.id === stepId);
  if (!step) throw new Error(`未找到步骤 "${stepId}"（事「${thing.title}」）。`);
  return step;
}

// ─── Tool inputs ─────────────────────────────────────────────────────────────

const thingIdInput = z.string().trim().min(1).optional().describe("目标事的 ID，默认当前焦点。同时推进多件事时请始终指定。");

export const assignmentInputSchema = z.object({
  title: z.string().trim().min(1).describe("这份活是什么（一句话）"),
  workerAgentId: z.string().trim().nullable().optional(),
  status: stepStatusSchema.optional(),
});
export type AssignmentInput = z.infer<typeof assignmentInputSchema>;

export const stepInputSchema = z.object({
  id: z.string().trim().min(1).optional().describe("步骤 ID；不填自动生成。已有 ID 表示修改该步骤。"),
  title: z.string().trim().min(1).describe("步骤标题写成结果句：做完这一步，什么已经成立。"),
  handoff: z.string().trim().optional().describe("这一步交出什么（一句话），下一步从它开始。"),
  acceptanceCriteria: z.array(criterionInputSchema).optional().describe("这一步怎么验：至少一条验收点。"),
  assignments: z.array(assignmentInputSchema).optional().describe("分工：这一步里同时干的几份活（多个 Worker）。并行的活放这里，不在路线上分叉。"),
  waitingOnUser: z.string().trim().nullable().optional().describe(
    "一句话写这一步正在等用户拍板或操作什么。用户答复或自行完成后，再改这一步并传 null 清除。",
  ),
});
export type StepInput = z.infer<typeof stepInputSchema>;

export const createThingInputSchema = z.object({
  title: z.string().trim().min(1),
  goal: z.string().trim().min(1, "请填写非空的目标说明（goal）。"),
  method: z.string().trim().optional().describe(NODE_METHOD_DESCRIPTION),
  preview: previewInputSchema.optional(),
  acceptanceCriteria: z.array(criterionInputSchema).min(1, "请至少提供一条验收标准（acceptanceCriteria）。"),
  steps: z.array(stepInputSchema).min(1, "请至少提供一个步骤（steps）。").describe(
    "有序路线：默认一条链，上一步交出的就是下一步的起点；每步写清交出什么、怎么验。",
  ),
  summary: z.string().trim().optional().describe("现在怎样（一两句）"),
  parentThingId: thingIdSchema.nullable().optional().describe("接着已验收的那件事往下做时，关联上一件事（只关联历史）"),
  supersedes: z.array(thingIdSchema).optional().describe(
    "创建成功后要一并收起的旧事 ID（标记 superseded，supersededBy 指向新事）。用于「新方案取代旧方案」。",
  ),
});
export type CreateThingInput = z.infer<typeof createThingInputSchema>;

export const planThingInputSchema = z.object({
  thingId: thingIdInput,
  title: z.string().trim().min(1).optional(),
  goal: z.string().trim().min(1).optional(),
  method: z.string().trim().optional().describe(NODE_METHOD_DESCRIPTION),
  summary: z.string().trim().optional().describe("现在怎样（一两句：到哪了、在等谁）"),
  preview: previewInputSchema.nullable().optional(),
  acceptanceCriteria: z.array(criterionInputSchema).optional(),
  steps: z.array(stepInputSchema).optional().describe(
    "不带 replanFrom：按 ID 增改步骤（新 ID 追加到路线末尾）。带 replanFrom：这是从该步起的新路线。",
  ),
  replanFrom: z.string().trim().min(1).optional().describe(
    "换做法：保留此前的脚印，从这个步骤起（含它）整段换成 steps 里的新路线；系统会自动记一条决定。",
  ),
  reason: z.string().trim().optional().describe("换做法的原因（replanFrom 时写进决定）"),
}).refine((input) => !input.replanFrom || input.steps?.length, {
  message: "replanFrom 需要同时给出新的路线 steps。",
  path: ["steps"],
});
export type PlanThingInput = z.infer<typeof planThingInputSchema>;

export const stepActionSchema = z.enum(["start", "complete", "fail"]);

export const stepActionInputSchema = z.object({
  thingId: thingIdInput,
  stepId: z.string().trim().min(1),
  action: stepActionSchema.optional().describe("start 开始；complete 完成并挂结论和证据；fail 失败。只改分工或等你时可省略。"),
  summary: z.string().trim().optional().describe("complete 必填：一句话结论（要短）"),
  evidence: z.string().trim().nullable().optional().describe("complete：证据说明，测试输出、命令结果或成果描述"),
  criteriaResults: z.array(z.object({
    id: z.string().trim().min(1),
    passed: z.boolean(),
    evidence: z.string().trim().nullable().optional().describe("该验收点的真实证据"),
  })).optional(),
  screenshots: z.array(reportScreenshotInputSchema).optional().describe(SCREENSHOT_LIST_DESCRIPTION),
  leftovers: z.array(z.string().trim().min(1)).optional().describe(REPORT_LEFTOVERS_DESCRIPTION),
  reason: z.string().trim().nullable().optional().describe("fail 时的原因"),
  assignments: z.array(assignmentInputSchema).optional().describe("整体替换这一步的分工"),
  waitingOnUser: z.string().trim().nullable().optional().describe("设置或清除（null）这一步在等用户什么"),
});
export type StepActionInput = z.infer<typeof stepActionInputSchema>;

export const decideInputSchema = z.object({
  reason: z.string().trim().min(1).optional(),
  supersedesAt: z.string().optional(),
  thingId: thingIdInput,
  text: z.string().trim().min(1).describe("聊天里定下的方向或取舍，一句话"),
  stepId: z.string().trim().min(1).optional().describe("可选：挂到当时所处的步骤"),
});
export type DecideInput = z.infer<typeof decideInputSchema>;

export const submitThingReviewInputSchema = submitReviewInputSchema
  .omit({ deliveryId: true, nodeId: true })
  .extend({ thingId: thingIdInput });
export type SubmitThingReviewInput = z.infer<typeof submitThingReviewInputSchema>;

export const closeThingInputSchema = z.object({
  thingId: thingIdSchema,
  reopen: z.boolean().optional().describe("true 恢复这件事（清除原因和取代关系）"),
  reason: thingCloseReasonSchema.optional().describe(
    "收起原因：superseded＝被新事取代；dropped＝确定不做了；paused＝用户明确说先放着（待办里以「暂缓」显示）。",
  ),
  supersededBy: thingIdSchema.optional().describe("reason=superseded 时可指向取代它的事"),
});
export type CloseThingInput = z.infer<typeof closeThingInputSchema>;

// ─── Review helpers ──────────────────────────────────────────────────────────

export { type ReviewGap } from "./plan-contracts";

// ─── Side-panel RPCs ─────────────────────────────────────────────────────────

const workspaceInput = { workspaceId: z.string().min(1) };

export const getRouteRpc = defineRpc({
  name: "route.get",
  input: z.object(workspaceInput),
  output: z.object({ book: routeBookSchema }),
});

export const watchRouteSubscription = defineSubscription({
  name: "route.watch",
  input: z.object(workspaceInput),
  event: z.object({ book: routeBookSchema }),
});

export const focusThingRpc = defineRpc({
  name: "route.focus_thing",
  input: z.object({ ...workspaceInput, thingId: thingIdSchema }),
  output: z.object({ book: routeBookSchema }),
});

export const closeThingRpc = defineRpc({
  name: "route.close_thing",
  input: z.object({ ...workspaceInput, ...closeThingInputSchema.shape }),
  output: z.object({ book: routeBookSchema }),
});

export const toggleStepCriterionRpc = defineRpc({
  name: "route.toggle_criterion",
  input: z.object({
    ...workspaceInput,
    thingId: thingIdSchema.optional(),
    /** A step id, or "goal" for the thing's own acceptance criteria. */
    nodeId: z.string().min(1),
    criterionId: z.string().min(1),
    reviewId: z.string().trim().min(1).optional(),
    passed: z.boolean(),
    evidence: z.string().trim().nullable().optional(),
  }),
  output: z.object({ book: routeBookSchema }),
});

export const reviewThingRpc = defineRpc({
  name: "route.review_thing",
  input: z.object({
    ...workspaceInput,
    thingId: thingIdSchema.optional(),
    reviewId: z.string().trim().min(1),
    approved: z.boolean(),
    comment: z.string().trim().nullable().optional(),
    images: reviewImagesSchema.optional(),
  }).refine((input) => !input.approved || !input.images?.length, "仅打回修改时可以附图"),
  output: z.object({ book: routeBookSchema, deliveryWarning: z.string().optional() }),
});
