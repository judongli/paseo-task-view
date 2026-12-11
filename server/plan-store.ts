import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  acceptedHistoryIds,
  collectPrerequisiteIds,
  type AcceptanceCriterion,
  type AcceptanceReport,
  type PlanNode,
  type PlanNodeStatus,
  summarizePlanProgress,
  type TaskPlan,
  taskPlanSchema,
  type TaskPlanSummary,
  type UpsertNodeInput,
  validateDagNoCycles,
} from "../shared/plan-contracts";

const ALLOWED_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

/**
 * An unaccepted goal cannot remain in `pending_review` or `failed`
 * while any path node is still unfinished (`!== "done"`).
 * Whenever new incomplete work is added or in progress, the goal cleanly reverts to `planned`.
 */
function reconcileGoalStatus(plan: TaskPlan): TaskPlan {
  const goalIdx = plan.nodes.findIndex((n) => n.role === "goal");
  if (goalIdx < 0) return plan;
  const goal = plan.nodes[goalIdx]!;
  if (goal.status !== "pending_review" && goal.status !== "failed") {
    return plan;
  }
  const hasUnfinishedPath = plan.nodes.some(
    (n) => n.id !== goal.id && n.status !== "done",
  );
  if (!hasUnfinishedPath) return plan;

  const nextNodes = plan.nodes.map((n, idx) =>
    idx === goalIdx
      ? {
          ...n,
          status: "planned" as const,
          failureReason: null,
        }
      : n,
  );
  return { ...plan, nodes: nextNodes };
}

function assertNotInAcceptedHistory(acceptedIds: ReadonlySet<string>, nodeId: string) {
  if (acceptedIds.has(nodeId)) {
    throw new Error(`节点 "${nodeId}" 属于已验收封板的目标或其前置路径，不能修改或退回。请在新目标下追加路径。`);
  }
}

async function validateReportScreenshots(
  screenshots: readonly { path: string; caption?: string | null }[],
): Promise<{ path: string; caption: string }[]> {
  const result: { path: string; caption: string }[] = [];
  for (const item of screenshots) {
    const absPath = path.resolve(item.path.trim());
    const ext = path.extname(absPath).toLowerCase();
    if (!ALLOWED_IMAGE_EXTS.has(ext)) {
      throw new Error(`验收报告截图仅支持 png/jpg/webp/gif 格式：${absPath}`);
    }
    try {
      const info = await stat(absPath);
      if (!info.isFile()) {
        throw new Error(`验收报告截图不是有效文件：${absPath}`);
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("验收报告截图")) throw err;
      throw new Error(`验收报告中的截图文件不存在：${absPath}`);
    }
    result.push({
      path: absPath,
      caption: item.caption?.trim() ?? "",
    });
  }
  return result;
}

function sanitizeFileKey(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]+/g, "_");
}

function createEmptyPlan(taskRootWorkspaceId: string): TaskPlan {
  return {
    taskRootWorkspaceId,
    title: "",
    summary: "",
    revision: 0,
    updatedAt: new Date().toISOString(),
    nodes: [],
  };
}

function collectDownstreamIds(nodes: readonly PlanNode[], rootId: string): Set<string> {
  const downstream = new Set<string>();
  const queue = [rootId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const candidate of nodes) {
      if (downstream.has(candidate.id)) continue;
      if (candidate.dependsOn.includes(cur)) {
        downstream.add(candidate.id);
        queue.push(candidate.id);
      }
    }
  }
  return downstream;
}

function cascadeDownstreamReverify(nodes: PlanNode[], changedNodeId: string): PlanNode[] {
  const downstream = collectDownstreamIds(nodes, changedNodeId);
  if (downstream.size === 0) return nodes;
  const now = new Date().toISOString();
  return nodes.map((node) => {
    if (downstream.has(node.id) && (node.status === "done" || node.status === "pending_review")) {
      return {
        ...node,
        status: "needs_reverify",
        updatedAt: now,
      };
    }
    return node;
  });
}

function normalizeCriteria(
  existing: readonly AcceptanceCriterion[],
  incoming: NonNullable<UpsertNodeInput["acceptanceCriteria"]>,
): AcceptanceCriterion[] {
  const existingById = new Map(existing.map((c) => [c.id, c]));
  const existingByText = new Map(existing.map((c) => [c.text.trim(), c]));
  const usedIds = new Set<string>();

  return incoming.map((item, idx) => {
    const rawId = item.id?.trim() || `c${idx + 1}`;
    let id = rawId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${rawId}_${suffix++}`;
    }
    usedIds.add(id);

    const prev = existingById.get(id) ?? existingByText.get(item.text.trim());
    if (prev && prev.text.trim() === item.text.trim()) {
      return {
        ...prev,
        id,
        kind: item.kind ?? prev.kind,
      };
    }
    return {
      id,
      text: item.text.trim(),
      kind: item.kind ?? "auto",
      passed: false,
      evidence: null,
      verifiedBy: null,
      verifiedAt: null,
    };
  });
}

export interface VerifyNodeInput {
  nodeId: string;
  criteriaResults?: readonly {
    id: string;
    passed: boolean;
    evidence?: string | null;
  }[];
  verificationSummary?: string | null;
  report?: {
    summary?: string | null;
    screenshots?: readonly {
      path: string;
      caption?: string | null;
    }[];
  } | null;
  failureReason?: string | null;
  verifiedBy?: "agent" | "user";
}

export interface VerifyNodeOutcome {
  plan: TaskPlan;
  node: PlanNode;
  transitionedToDone: boolean;
  awaitingUserReview: boolean;
  missingCriteria: readonly AcceptanceCriterion[];
}

export class TaskPlanStore {
  private readonly baseDir: string;
  private readonly cache = new Map<string, TaskPlan>();
  private readonly listeners = new Map<string, Set<(plan: TaskPlan) => void>>();
  private readonly allListeners = new Set<() => void>();
  private readonly writeLocks = new Map<string, Promise<unknown>>();

  constructor(baseDir?: string) {
    this.baseDir =
      baseDir ?? path.join(os.homedir(), ".paseo", "plugin-data", "paseo-task-view", "plans");
  }

  private filePathFor(taskRootWorkspaceId: string): string {
    return path.join(this.baseDir, `${sanitizeFileKey(taskRootWorkspaceId)}.json`);
  }

  private enqueue<T>(taskRootWorkspaceId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.writeLocks.get(taskRootWorkspaceId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.writeLocks.set(
      taskRootWorkspaceId,
      next.catch(() => undefined),
    );
    return next;
  }

  subscribe(taskRootWorkspaceId: string, listener: (plan: TaskPlan) => void): () => void {
    let bucket = this.listeners.get(taskRootWorkspaceId);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(taskRootWorkspaceId, bucket);
    }
    bucket.add(listener);
    return () => {
      bucket?.delete(listener);
      if (bucket && bucket.size === 0) {
        this.listeners.delete(taskRootWorkspaceId);
      }
    };
  }

  subscribeAll(listener: () => void): () => void {
    this.allListeners.add(listener);
    return () => {
      this.allListeners.delete(listener);
    };
  }

  private toSummary(plan: TaskPlan): TaskPlanSummary {
    const progress = summarizePlanProgress(plan.nodes);
    const goalNode = plan.nodes.find((n) => n.role === "goal") ?? null;
    return {
      taskRootWorkspaceId: plan.taskRootWorkspaceId,
      title: plan.title,
      goalTitle: goalNode?.title ?? null,
      goalStatus: goalNode?.status ?? null,
      total: progress.total,
      done: progress.done,
      inProgress: progress.inProgress,
      pendingReview: progress.pendingReview,
      failed: progress.failed,
    };
  }

  async listPlanSummaries(): Promise<TaskPlanSummary[]> {
    try {
      const files = await readdir(this.baseDir);
      for (const file of files) {
        if (!file.endsWith(".json")) continue;
        const full = path.join(this.baseDir, file);
        try {
          const raw = await readFile(full, "utf-8");
          const parsed = reconcileGoalStatus(taskPlanSchema.parse(JSON.parse(raw)));
          if (!this.cache.has(parsed.taskRootWorkspaceId)) {
            this.cache.set(parsed.taskRootWorkspaceId, parsed);
          }
        } catch {
          // Ignore malformed or unrelated files
        }
      }
    } catch {
      // Directory may not exist yet
    }
    return [...this.cache.values()]
      .filter((plan) => plan.nodes.length > 0)
      .map((plan) => this.toSummary(plan));
  }

  private emit(plan: TaskPlan): void {
    const bucket = this.listeners.get(plan.taskRootWorkspaceId);
    if (bucket) {
      for (const listener of bucket) {
        try {
          listener(plan);
        } catch {
          // Isolate subscriber errors
        }
      }
    }
    for (const listener of this.allListeners) {
      try {
        listener();
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  async getPlan(taskRootWorkspaceId: string): Promise<TaskPlan> {
    const cached = this.cache.get(taskRootWorkspaceId);
    if (cached) return cached;
    try {
      const raw = await readFile(this.filePathFor(taskRootWorkspaceId), "utf-8");
      const parsed = reconcileGoalStatus(taskPlanSchema.parse(JSON.parse(raw)));
      this.cache.set(taskRootWorkspaceId, parsed);
      return parsed;
    } catch {
      const empty = createEmptyPlan(taskRootWorkspaceId);
      this.cache.set(taskRootWorkspaceId, empty);
      return empty;
    }
  }

  private async persist(plan: TaskPlan): Promise<TaskPlan> {
    const reconciled = reconcileGoalStatus(plan);
    await mkdir(this.baseDir, { recursive: true });
    await writeFile(
      this.filePathFor(reconciled.taskRootWorkspaceId),
      `${JSON.stringify(reconciled, null, 2)}\n`,
      "utf-8",
    );
    this.cache.set(reconciled.taskRootWorkspaceId, reconciled);
    this.emit(reconciled);
    return reconciled;
  }

  async upsertNodes(
    taskRootWorkspaceId: string,
    input: {
      title?: string;
      summary?: string;
      resetMap?: boolean;
      nodes: readonly UpsertNodeInput[];
    },
  ): Promise<TaskPlan> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const current = await this.getPlan(taskRootWorkspaceId);
      const now = new Date().toISOString();
      const currentGoal = current.nodes.find((node) => node.role === "goal");
      const reset = input.resetMap === true;
      if (reset && currentGoal && currentGoal.status !== "done") {
        throw new Error("当前目标尚未验收通过，不能直接 resetMap 清空。请先在当前目标下补充路径，或等待用户验收通过后再开新图。若用户明确要求清空，可用 task_map_remove_nodes 移除旧节点。");
      }
      const nextNodes = reset ? [] : [...current.nodes];
      const indexById = new Map(nextNodes.map((n, idx) => [n.id, idx]));

      if (new Set(input.nodes.map((node) => node.id)).size !== input.nodes.length) {
        throw new Error("同一次更新不能重复指定同一个节点 ID。");
      }
      const incomingGoals = input.nodes.filter((n) => n.role === "goal");
      if (incomingGoals.length > 1) {
        throw new Error(
          "同一时刻只能有一个当前最终目标节点（role: 'goal'），请只指定一个目标节点。",
        );
      }
      const nextGoalId = incomingGoals[0]?.id ?? null;
      const accepted = !reset && currentGoal?.status === "done" ? currentGoal : null;
      if (accepted && (!nextGoalId || indexById.has(nextGoalId))) {
        throw new Error("当前目标已验收封板。延续迭代请新建 role: 'goal' 节点，无关联的新需求请使用 resetMap: true。");
      }
      if (!reset && currentGoal && currentGoal.status !== "done" && (
        (nextGoalId && nextGoalId !== currentGoal.id) ||
        input.nodes.some((patch) => patch.id === currentGoal.id && patch.role === "path")
      )) {
        throw new Error("当前目标尚未验收通过，不能替换或降级。请把新增路径挂到当前目标的 dependsOn 下。");
      }
      const acceptedIds = reset ? new Set<string>() : acceptedHistoryIds(current.nodes);
      const addedPaths = new Set<string>();

      for (const patch of input.nodes) {
        assertNotInAcceptedHistory(acceptedIds, patch.id);
        const existingIdx = indexById.get(patch.id);
        const existing = existingIdx !== undefined ? nextNodes[existingIdx] : undefined;
        const rawDepends = patch.dependsOn ?? existing?.dependsOn ?? [];
        const dedupedDepends = [...new Set(rawDepends.filter((d) => d.length > 0))];
        if (dedupedDepends.includes(patch.id)) {
          throw new Error(`节点 "${patch.id}" 不能依赖自身。`);
        }

        const resolvedRole = patch.role ?? existing?.role ?? "path";
        const nextNode: PlanNode = {
          id: patch.id,
          title: patch.title,
          role: resolvedRole,
          goal: patch.goal ?? existing?.goal ?? "",
          method: patch.method ?? existing?.method ?? "",
          status: resolvedRole === "goal" && existing?.role !== "goal"
            ? "planned"
            : (existing?.status ?? "planned"),
          dependsOn: dedupedDepends,
          acceptanceCriteria: patch.acceptanceCriteria
            ? normalizeCriteria(existing?.acceptanceCriteria ?? [], patch.acceptanceCriteria)
            : (existing?.acceptanceCriteria ?? []),
          workspaceId:
            patch.workspaceId !== undefined ? patch.workspaceId : (existing?.workspaceId ?? null),
          branch: patch.branch !== undefined ? patch.branch : (existing?.branch ?? null),
          workerAgentId:
            patch.workerAgentId !== undefined
              ? patch.workerAgentId
              : (existing?.workerAgentId ?? null),
          verificationSummary: existing?.verificationSummary ?? null,
          report: existing?.report ?? null,
          failureReason: existing?.failureReason ?? null,
          notes: patch.notes !== undefined ? patch.notes : (existing?.notes ?? null),
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };

        if (existing?.role === "goal" && existing.status === "pending_review" && (
          nextNode.title !== existing.title ||
          nextNode.goal !== existing.goal ||
          nextNode.method !== existing.method ||
          JSON.stringify(nextNode.dependsOn) !== JSON.stringify(existing.dependsOn) ||
          JSON.stringify(nextNode.acceptanceCriteria) !== JSON.stringify(existing.acceptanceCriteria)
        )) {
          // A review must cover the current goal and acceptance criteria.
          nextNode.status = "planned";
          nextNode.report = null;
          nextNode.verificationSummary = null;
          nextNode.failureReason = null;
        }

        if (existingIdx !== undefined) {
          nextNodes[existingIdx] = nextNode;
        } else {
          indexById.set(nextNode.id, nextNodes.length);
          nextNodes.push(nextNode);
          if (nextNode.role === "path") addedPaths.add(nextNode.id);
        }
      }

      if (accepted) {
        nextNodes[indexById.get(accepted.id)!] = { ...accepted, role: "path", acceptedAsGoal: true };
      }
      const goalIdx = nextNodes.findIndex((node) => node.role === "goal");
      if (goalIdx >= 0) {
        const goal = nextNodes[goalIdx]!;
        const deps = new Set(goal.dependsOn);
        if (accepted) deps.add(accepted.id);
        const alreadyAttached = collectPrerequisiteIds(nextNodes, [...deps]);
        const unattachedPaths = new Set([...addedPaths].filter((id) => !alreadyAttached.has(id)));
        const intermediatePaths = new Set(nextNodes
          .filter((node) => unattachedPaths.has(node.id))
          .flatMap((node) => node.dependsOn));
        for (const id of unattachedPaths) {
          // Link the new path's downstream endpoint, not each intermediate step.
          if (!intermediatePaths.has(id)) deps.add(id);
        }
        if (deps.size !== goal.dependsOn.length) {
          nextNodes[goalIdx] = { ...goal, dependsOn: [...deps], updatedAt: now };
        }
      }

      // Validate that all dependsOn targets exist and graph has no cycles
      const validIds = new Set(nextNodes.map((n) => n.id));
      for (const node of nextNodes) {
        for (const dep of node.dependsOn) {
          if (!validIds.has(dep)) {
            throw new Error(`节点 "${node.id}" 依赖了不存在的节点 "${dep}"。`);
          }
        }
      }

      const cycle = validateDagNoCycles(nextNodes);
      if (cycle) {
        throw new Error(`检测到循环依赖，已拒绝更新：${cycle}`);
      }

      return this.persist({
        ...current,
        title: input.title ?? (reset ? "" : current.title),
        summary: input.summary ?? (reset ? "" : current.summary),
        revision: current.revision + 1,
        updatedAt: now,
        nodes: nextNodes,
      });
    });
  }

  async removeNodes(taskRootWorkspaceId: string, nodeIds: readonly string[]): Promise<TaskPlan> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const current = await this.getPlan(taskRootWorkspaceId);
      const removeSet = new Set(nodeIds);
      const currentGoal = current.nodes.find((node) => node.role === "goal");
      // An explicit removal of all nodes is the escape hatch for an unaccepted map.
      const clearingUnacceptedMap = currentGoal?.status !== "done" &&
        current.nodes.every((node) => removeSet.has(node.id));
      if (!clearingUnacceptedMap) {
        if (currentGoal && currentGoal.status !== "done" && removeSet.has(currentGoal.id)) {
          throw new Error("当前目标尚未验收通过，不能单独移除。若用户明确要求清空，请传入全部旧节点 ID。");
        }
        const acceptedIds = acceptedHistoryIds(current.nodes);
        for (const id of removeSet) assertNotInAcceptedHistory(acceptedIds, id);
      }
      const now = new Date().toISOString();
      const nextNodes = current.nodes
        .filter((n) => !removeSet.has(n.id))
        .map((n) => {
          const filteredDeps = n.dependsOn.filter((dep) => !removeSet.has(dep));
          return filteredDeps.length === n.dependsOn.length
            ? n
            : { ...n, dependsOn: filteredDeps, updatedAt: now };
        });

      return this.persist({
        ...current,
        revision: current.revision + 1,
        updatedAt: now,
        nodes: nextNodes,
      });
    });
  }

  async startNode(
    taskRootWorkspaceId: string,
    input: {
      nodeId: string;
      workspaceId?: string | null;
      branch?: string | null;
      workerAgentId?: string | null;
      force?: boolean;
    },
  ): Promise<{ plan: TaskPlan; node: PlanNode; unmetDependencies: readonly string[] }> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const current = await this.getPlan(taskRootWorkspaceId);
      const idx = current.nodes.findIndex((n) => n.id === input.nodeId);
      if (idx === -1) {
        throw new Error(`未找到节点 "${input.nodeId}"。`);
      }

      const target = current.nodes[idx];
      assertNotInAcceptedHistory(acceptedHistoryIds(current.nodes), target.id);
      const byId = new Map(current.nodes.map((n) => [n.id, n]));
      const unmetDependencies = target.dependsOn.filter((depId) => byId.get(depId)?.status !== "done");
      if (unmetDependencies.length > 0 && !input.force) {
        throw new Error(
          `节点 "${target.id}" 还有未验收通过的前置依赖：${unmetDependencies.join(", ")}。请先完成并验收前置节点（或传 force: true 说明原因）。`,
        );
      }

      const wasDone = target.status === "done";
      const now = new Date().toISOString();
      const updatedNode: PlanNode = {
        ...target,
        status: "in_progress",
        failureReason: null,
        workspaceId: input.workspaceId !== undefined ? input.workspaceId : target.workspaceId,
        branch: input.branch !== undefined ? input.branch : target.branch,
        workerAgentId:
          input.workerAgentId !== undefined ? input.workerAgentId : target.workerAgentId,
        updatedAt: now,
      };

      let nextNodes = current.nodes.map((n, i) => (i === idx ? updatedNode : n));
      if (wasDone) {
        nextNodes = cascadeDownstreamReverify(nextNodes, updatedNode.id);
      }

      const plan = await this.persist({
        ...current,
        revision: current.revision + 1,
        updatedAt: now,
        nodes: nextNodes,
      });
      return { plan, node: updatedNode, unmetDependencies };
    });
  }

  async verifyNode(
    taskRootWorkspaceId: string,
    input: VerifyNodeInput,
  ): Promise<VerifyNodeOutcome> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const current = await this.getPlan(taskRootWorkspaceId);
      const idx = current.nodes.findIndex((n) => n.id === input.nodeId);
      if (idx === -1) {
        throw new Error(`未找到节点 "${input.nodeId}"。`);
      }

      const target = current.nodes[idx];
      assertNotInAcceptedHistory(acceptedHistoryIds(current.nodes), target.id);
      const now = new Date().toISOString();
      const byId = new Map((input.criteriaResults ?? []).map((r) => [r.id, r]));
      const verifier = input.verifiedBy ?? "agent";

      const isGoalNode = target.role === "goal";
      const nextCriteria = target.acceptanceCriteria.map((criterion) => {
        const res = byId.get(criterion.id);
        if (!res) return criterion;
        const cleanEvidence = res.evidence?.trim() || null;

        // Hard gate: on the Goal node, Agents cannot self-approve manual acceptance items.
        // We preserve any evidence/preview notes the Agent provides for human review,
        // while keeping passed=false until the human approves.
        if (isGoalNode && verifier === "agent" && criterion.kind === "manual" && res.passed) {
          return {
            ...criterion,
            passed: false,
            evidence: cleanEvidence ?? criterion.evidence,
          };
        }

        return {
          ...criterion,
          passed: res.passed,
          evidence: cleanEvidence ?? criterion.evidence,
          verifiedBy: verifier,
          verifiedAt: now,
        };
      });

      const hasFailed = nextCriteria.some((c) => byId.get(c.id)?.passed === false);
      const reportSummary = input.report?.summary?.trim() || "";
      const summary = input.verificationSummary?.trim() || reportSummary || target.verificationSummary;

      let nextReport: AcceptanceReport | null = target.report ?? null;
      if (input.report) {
        const validatedScreenshots = input.report.screenshots
          ? await validateReportScreenshots(input.report.screenshots)
          : (target.report?.screenshots ?? []);
        nextReport = {
          summary: reportSummary || summary || target.report?.summary || "",
          screenshots: validatedScreenshots,
        };
      }

      let nextStatus: PlanNodeStatus = target.status;
      let transitionedToDone = false;
      let awaitingUserReview = false;
      let failureReason = input.failureReason?.trim() || null;
      let missingCriteria: AcceptanceCriterion[] = [];

      if (isGoalNode && verifier === "agent") {
        // Goal node submitted by Agent: check all AUTO criteria.
        // Never allow Agent to directly mark Goal as "done"; once auto checks pass
        // AND an acceptance report explanation is provided, transition to "pending_review".
        const autoCriteria = nextCriteria.filter((c) => c.kind !== "manual");
        missingCriteria = autoCriteria.filter(
          (c) => !c.passed || !c.evidence || c.evidence.trim().length === 0,
        );
        const hasReportSummary = Boolean(nextReport?.summary.trim() || summary?.trim());

        if (hasFailed || failureReason) {
          nextStatus = "failed";
          failureReason =
            failureReason ||
            `验收未通过：${nextCriteria
              .filter((c) => !c.passed)
              .map((c) => c.text)
              .join("；")}`;
        } else if (missingCriteria.length === 0 && hasReportSummary) {
          nextStatus = "pending_review";
          awaitingUserReview = true;
          failureReason = null;
          if (!nextReport) {
            nextReport = {
              summary: summary!.trim(),
              screenshots: [],
            };
          }
        } else {
          nextStatus = "in_progress";
        }
      } else {
        missingCriteria = nextCriteria.filter(
          (c) => !c.passed || !c.evidence || c.evidence.trim().length === 0,
        );

        if (hasFailed || failureReason) {
          nextStatus = "failed";
          failureReason =
            failureReason ||
            `验收未通过：${nextCriteria
              .filter((c) => !c.passed)
              .map((c) => c.text)
              .join("；")}`;
        } else if (nextCriteria.length === 0) {
          if (summary && summary.length > 0) {
            nextStatus = "done";
            transitionedToDone = true;
            failureReason = null;
          } else {
            nextStatus = isGoalNode ? "pending_review" : "in_progress";
            awaitingUserReview = isGoalNode;
          }
        } else if (missingCriteria.length === 0) {
          nextStatus = "done";
          transitionedToDone = true;
          failureReason = null;
        } else if (isGoalNode && verifier === "user") {
          // User unchecked a criterion on Goal: stay in pending_review if auto checks are still green
          const autoAllGood = nextCriteria
            .filter((c) => c.kind !== "manual")
            .every((c) => c.passed && c.evidence && c.evidence.trim().length > 0);
          nextStatus = autoAllGood ? "pending_review" : "in_progress";
          awaitingUserReview = autoAllGood;
        } else {
          nextStatus = "in_progress";
        }
      }

      // Goal completion is reserved for the explicit user review action.
      if (isGoalNode && nextStatus === "done") {
        nextStatus = "pending_review";
        transitionedToDone = false;
        awaitingUserReview = true;
      }

      const updatedNode: PlanNode = {
        ...target,
        status: nextStatus,
        acceptanceCriteria: nextCriteria,
        verificationSummary: summary,
        report: nextReport,
        failureReason,
        updatedAt: now,
      };

      let nextNodes = current.nodes.map((n, i) => (i === idx ? updatedNode : n));
      if (target.status === "done" && nextStatus !== "done") {
        nextNodes = cascadeDownstreamReverify(nextNodes, updatedNode.id);
      }

      const plan = await this.persist({
        ...current,
        revision: current.revision + 1,
        updatedAt: now,
        nodes: nextNodes,
      });

      const node = plan.nodes[idx]!;
      return {
        plan,
        node,
        transitionedToDone,
        awaitingUserReview: awaitingUserReview && node.status === "pending_review",
        missingCriteria,
      };
    });
  }

  async toggleCriterion(
    taskRootWorkspaceId: string,
    input: {
      nodeId: string;
      criterionId: string;
      passed: boolean;
      evidence?: string | null;
    },
  ): Promise<TaskPlan> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const current = await this.getPlan(taskRootWorkspaceId);
      const idx = current.nodes.findIndex((n) => n.id === input.nodeId);
      if (idx === -1) {
        throw new Error(`未找到节点 "${input.nodeId}"。`);
      }

      const target = current.nodes[idx];
      assertNotInAcceptedHistory(acceptedHistoryIds(current.nodes), target.id);
      const now = new Date().toISOString();
      const nextCriteria = target.acceptanceCriteria.map((c) => {
        if (c.id !== input.criterionId) return c;
        if (input.passed) {
          return {
            ...c,
            passed: true,
            evidence: input.evidence?.trim() || c.evidence || "用户验收确认通过",
            verifiedBy: "user" as const,
            verifiedAt: now,
          };
        }
        return {
          ...c,
          passed: false,
          verifiedBy: null,
          verifiedAt: null,
        };
      });

      const allPassed =
        nextCriteria.length > 0 &&
        nextCriteria.every((c) => c.passed && c.evidence && c.evidence.trim().length > 0);
      const autoAllPassed = nextCriteria
        .filter((c) => c.kind !== "manual")
        .every((c) => c.passed && c.evidence && c.evidence.trim().length > 0);

      let nextStatus: PlanNodeStatus = target.status;
      if (target.role === "goal" && autoAllPassed) {
        if (target.status === "pending_review" || allPassed) nextStatus = "pending_review";
      } else if (allPassed) {
        nextStatus = "done";
      } else if (target.status === "done" || target.status === "pending_review") {
        nextStatus = "in_progress";
      }

      const updatedNode: PlanNode = {
        ...target,
        status: nextStatus,
        acceptanceCriteria: nextCriteria,
        failureReason: nextStatus === "failed" ? target.failureReason : null,
        updatedAt: now,
      };

      let nextNodes = current.nodes.map((n, i) => (i === idx ? updatedNode : n));
      if (target.status === "done" && nextStatus !== "done") {
        nextNodes = cascadeDownstreamReverify(nextNodes, updatedNode.id);
      }

      return this.persist({
        ...current,
        revision: current.revision + 1,
        updatedAt: now,
        nodes: nextNodes,
      });
    });
  }

  async reviewGoal(
    taskRootWorkspaceId: string,
    input: {
      nodeId: string;
      approved: boolean;
      comment?: string | null;
    },
  ): Promise<TaskPlan> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const current = await this.getPlan(taskRootWorkspaceId);
      const idx = current.nodes.findIndex((n) => n.id === input.nodeId);
      if (idx === -1) {
        throw new Error(`未找到节点 "${input.nodeId}"。`);
      }

      const target = current.nodes[idx];
      if (target.role !== "goal" || target.status !== "pending_review") {
        throw new Error("只能验收当前待验收目标（pending_review）；已验收目标不能退回。");
      }
      const now = new Date().toISOString();
      const cleanComment = input.comment?.trim() || null;

      let updatedNode: PlanNode;
      if (input.approved) {
        const nextCriteria = target.acceptanceCriteria.map((c) =>
          c.passed
            ? c
            : {
                ...c,
                passed: true,
                evidence: c.evidence?.trim() || cleanComment || "用户最终验收通过",
                verifiedBy: "user" as const,
                verifiedAt: now,
              },
        );
        updatedNode = {
          ...target,
          status: "done",
          acceptanceCriteria: nextCriteria,
          verificationSummary: cleanComment || target.verificationSummary || "用户最终验收通过",
          failureReason: null,
          updatedAt: now,
        };
      } else {
        updatedNode = {
          ...target,
          status: "failed",
          failureReason: cleanComment || "用户打回修改",
          updatedAt: now,
        };
      }

      return this.persist({
        ...current,
        revision: current.revision + 1,
        updatedAt: now,
        nodes: current.nodes.map((n, i) => (i === idx ? updatedNode : n)),
      });
    });
  }

  async updateNodeStatus(
    taskRootWorkspaceId: string,
    input: {
      nodeId: string;
      status: PlanNodeStatus;
      reason?: string | null;
    },
  ): Promise<TaskPlan> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const current = await this.getPlan(taskRootWorkspaceId);
      const idx = current.nodes.findIndex((n) => n.id === input.nodeId);
      if (idx === -1) {
        throw new Error(`未找到节点 "${input.nodeId}"。`);
      }

      const target = current.nodes[idx];
      assertNotInAcceptedHistory(acceptedHistoryIds(current.nodes), target.id);
      if (target.role === "goal" && input.status === "done") {
        throw new Error("目标必须由用户点击「✓ 验收通过」后才能标为 done。");
      }
      const now = new Date().toISOString();
      const updatedNode: PlanNode = {
        ...target,
        status: input.status,
        failureReason:
          input.status === "failed"
            ? input.reason?.trim() || target.failureReason || "人工标记为未通过"
            : null,
        updatedAt: now,
      };

      let nextNodes = current.nodes.map((n, i) => (i === idx ? updatedNode : n));
      if (target.status === "done" && input.status !== "done") {
        nextNodes = cascadeDownstreamReverify(nextNodes, updatedNode.id);
      }

      return this.persist({
        ...current,
        revision: current.revision + 1,
        updatedAt: now,
        nodes: nextNodes,
      });
    });
  }
}
