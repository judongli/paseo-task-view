import {
  allDeliveriesDone,
  projectPlan,
  summarizePlanProgress,
  deliveryDirectory,
  type Delivery,
  type PlanNode,
  type PlanNodeStatus,
  type TaskPlan,
  type TaskPlanSummary,
} from "./plan-contracts";
import { defaultFocusThing, stripDecisionPrefix, type RouteBook, type Step, type StepStatus, type Thing } from "./route-contracts";

/**
 * Read-only projection of a route book onto the legacy delivery/node shape, so the existing
 * side-panel UI keeps rendering until it is rebuilt around the ledger. The route book stays
 * the only source of truth; nothing here is ever written back.
 */

/** The legacy goal node of a delivery always carries this id. */
export const PROJECTED_GOAL_ID = "goal";

const STEP_STATUS_MAP: Record<StepStatus, PlanNodeStatus> = {
  todo: "planned",
  doing: "in_progress",
  done: "done",
  failed: "failed",
};

function formatDecisionDate(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return `${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}`;
}

function decisionNotes(thing: Thing, stepId: string | null): string | null {
  const lines = thing.decisions
    .filter((decision) => (decision.stepId ?? null) === stepId)
    .map((decision) => `${formatDecisionDate(decision.at)} 定：${stripDecisionPrefix(decision.text)}`);
  return lines.length ? lines.join("\n") : null;
}

export function projectStep(thing: Thing, step: Step, index: number): PlanNode {
  const previous = thing.steps[index - 1];
  const worker = step.assignments.find((assignment) => assignment.workerAgentId)?.workerAgentId ?? null;
  const timestamp = step.doneAt ?? step.startedAt ?? thing.updatedAt;
  return {
    id: step.id,
    title: step.title,
    role: "path",
    goal: step.handoff,
    method: "",
    status: STEP_STATUS_MAP[step.status],
    dependsOn: previous ? [previous.id] : [],
    acceptanceCriteria: step.acceptanceCriteria,
    workspaceId: null,
    branch: null,
    workerAgentId: worker,
    verificationSummary: step.verification?.summary || null,
    report: step.verification
      ? {
          summary: step.verification.summary,
          screenshots: step.verification.screenshots,
          ...(step.verification.leftovers ? { leftovers: step.verification.leftovers } : {}),
        }
      : null,
    failureReason: step.failureReason,
    notes: decisionNotes(thing, step.id),
    waitingOnUser: step.waitingOnUser,
    createdAt: thing.createdAt,
    updatedAt: timestamp > thing.createdAt ? timestamp : thing.createdAt,
  };
}

function goalStatus(thing: Thing): PlanNodeStatus {
  switch (thing.reviewStatus) {
    case "pending":
      return "pending_review";
    case "accepted":
      return "done";
    case "rejected":
      return "failed";
    default:
      return "planned";
  }
}

export function projectGoal(thing: Thing): PlanNode {
  return {
    id: PROJECTED_GOAL_ID,
    title: thing.title,
    role: "goal",
    goal: thing.goal,
    method: thing.method,
    ...(thing.preview ? { preview: thing.preview } : {}),
    status: goalStatus(thing),
    dependsOn: thing.steps.length ? [thing.steps[thing.steps.length - 1]!.id] : [],
    acceptanceCriteria: thing.acceptanceCriteria,
    workspaceId: null,
    branch: null,
    workerAgentId: null,
    verificationSummary: thing.verificationSummary,
    report: thing.report,
    reviewId: thing.reviewId,
    ...(thing.reviewAgentId ? { reviewAgentId: thing.reviewAgentId } : {}),
    ...(thing.rejectionImagePaths ? { rejectionImagePaths: thing.rejectionImagePaths } : {}),
    failureReason: thing.failureReason,
    notes: decisionNotes(thing, null),
    waitingOnUser: null,
    createdAt: thing.createdAt,
    updatedAt: thing.updatedAt,
  };
}

export function projectThing(thing: Thing): Delivery {
  return {
    id: thing.id,
    title: thing.title,
    summary: thing.summary,
    parentDeliveryId: thing.parentThingId ?? null,
    archivedAt: thing.closedAt ?? null,
    archiveReason: thing.closeReason ?? null,
    supersededBy: thing.supersededBy ?? null,
    nodes: [...thing.steps.map((step, index) => projectStep(thing, step, index)), projectGoal(thing)],
    createdAt: thing.createdAt,
    updatedAt: thing.updatedAt,
  };
}

export function projectRouteBook(book: RouteBook): TaskPlan {
  const deliveries = book.things.map(projectThing);
  const focus = defaultFocusThing(book);
  return projectPlan({
    taskRootWorkspaceId: book.taskRootWorkspaceId,
    revision: book.revision,
    updatedAt: book.updatedAt,
    deliveries,
    focusDeliveryId: focus?.id ?? null,
  });
}

export function summarizeRouteBook(book: RouteBook): TaskPlanSummary {
  const plan = projectRouteBook(book);
  const active = plan.deliveries.filter((delivery) => !delivery.archivedAt);
  const focused =
    active.find((delivery) => delivery.id === plan.focusDeliveryId) ??
    active.find((delivery) => !delivery.nodes.some((node) => node.role === "goal" && node.status === "done")) ??
    active.at(0) ??
    null;
  const focusNodes = focused?.nodes ?? [];
  const progress = summarizePlanProgress(focusNodes);
  const goalNode = focusNodes.find((node) => node.role === "goal") ?? null;
  return {
    taskRootWorkspaceId: plan.taskRootWorkspaceId,
    title: focused?.title ?? "",
    goalTitle: goalNode?.title ?? null,
    goalStatus: goalNode?.status ?? null,
    allDeliveriesDone: allDeliveriesDone(plan),
    total: progress.total,
    done: progress.done,
    inProgress: progress.inProgress,
    pendingReview: deliveryDirectory(plan).reduce((count, entry) => count + entry.pendingReviewCount, 0),
    failed: active.reduce((count, delivery) => count + summarizePlanProgress(delivery.nodes).failed, 0),
  };
}
