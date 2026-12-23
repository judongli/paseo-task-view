import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  acceptedHistoryIds,
  allDeliveriesDone,
  collectPrerequisiteIds,
  createDeliveryInputSchema,
  type CreateDeliveryInput,
  type Delivery,
  deliveryDirectory,
  type PlanBook,
  projectPlan,
  requireDelivery,
  type AcceptanceCriterion,
  type AcceptanceReport,
  type PlanNode,
  type PlanNodeStatus,
  type ReportScreenshot,
  type ReviewGap,
  type ReviewImage,
  type ScreenshotFocus,
  type SubmitReviewInput,
  summarizePlanProgress,
  type TaskPlan,
  taskPlanSchema,
  type TaskPlanSummary,
  type UpsertNodeInput,
  upsertNodeInputSchema,
  validateDagNoCycles,
} from "../shared/plan-contracts";
import { withReviewAttachments } from "./review-attachments";

const ALLOWED_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

// A pending review covers all paths, including paths outside the goal's direct dependencies.
function reconcileGoalStatus(plan: Delivery, previous?: Delivery): Delivery {
  const goal = plan.nodes.find((n) => n.role === "goal");
  if (!goal || goal.status === "done") return plan;

  const pending = goal.status === "pending_review";
  const unfinished = plan.nodes.some((n) => n.role === "path" && n.status !== "done");
  const pathsChanged = pending && previous && (
    previous.nodes.length !== plan.nodes.length ||
    plan.nodes.some((node, index) => {
      const old = previous.nodes[index];
      if (node.role !== "path" || old === node) return false;
      // Administrative edits alone don't invalidate the submission.
      return node.id !== old.id || node.title !== old.title || node.goal !== old.goal ||
        node.method !== old.method || node.verificationSummary !== old.verificationSummary ||
        !isDeepStrictEqual(node.dependsOn, old.dependsOn) ||
        !isDeepStrictEqual(node.acceptanceCriteria, old.acceptanceCriteria) ||
        !isDeepStrictEqual(node.report, old.report);
    })
  );
  // Legacy pending goals have no versioned submission. Keep their evidence for resubmission.
  const reset = (pending && (!goal.reviewId || pathsChanged || unfinished)) ||
    (goal.status === "failed" && unfinished);
  if (!reset && (pending || !goal.reviewId)) return plan;

  const updated: PlanNode = {
    ...goal,
    status: reset ? "planned" : goal.status,
    reviewId: null,
    failureReason: reset ? null : goal.failureReason,
  };
  return { ...plan, nodes: plan.nodes.map((n) => n === goal ? updated : n) };
}

function assertNotInAcceptedHistory(acceptedIds: ReadonlySet<string>, nodeId: string) {
  if (acceptedIds.has(nodeId)) {
    throw new Error(`节点 "${nodeId}" 属于已验收封板的目标或其前置路径，不能修改或退回。请创建新的交付。`);
  }
}

function assertCurrentReview(target: PlanNode, reviewId?: string) {
  if (target.status !== "pending_review" || !target.reviewId || target.reviewId !== reviewId) {
    throw new Error("提审版本（reviewId）缺失或已过期，请查看最新的验收报告。");
  }
}

const MIN_FOCUS_SIZE = 0.005;
const WIDE_FOCUS_WIDTH = 0.6;
const WIDE_FOCUS_PX_THRESHOLD = 600;
const IMAGE_HEADER_READ_BYTES = 65536;

function parseImageWidth(buf: Buffer): number | null {
  // PNG: 8-byte signature + IHDR chunk (width at offset 16, UInt32BE)
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a &&
    buf.toString("ascii", 12, 16) === "IHDR"
  ) {
    const w = buf.readUInt32BE(16);
    return w > 0 ? w : null;
  }

  // GIF: "GIF87a" or "GIF89a" (width at offset 6, UInt16LE)
  if (
    buf.length >= 10 &&
    (buf.toString("ascii", 0, 6) === "GIF87a" || buf.toString("ascii", 0, 6) === "GIF89a")
  ) {
    const w = buf.readUInt16LE(6);
    return w > 0 ? w : null;
  }

  // WebP: "RIFF" + size + "WEBP" + VP8/VP8L/VP8X chunk
  if (
    buf.length >= 30 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    const chunk = buf.toString("ascii", 12, 16);
    if (chunk === "VP8 " && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      const w = buf.readUInt16LE(26) & 0x3fff;
      return w > 0 ? w : null;
    }
    if (chunk === "VP8L" && buf[20] === 0x2f) {
      const w = (buf.readUInt32LE(21) & 0x3fff) + 1;
      return w > 0 ? w : null;
    }
    if (chunk === "VP8X") {
      const w = (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16)) + 1;
      return w > 0 ? w : null;
    }
  }

  // JPEG: SOI (FF D8) followed by marker segments until SOF0..SOF15 (excluding DHT/DAC/JPG)
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset < buf.length - 1) {
      if (buf[offset] !== 0xff) return null;
      while (offset < buf.length && buf[offset] === 0xff) offset++;
      if (offset >= buf.length) return null;
      const marker = buf[offset++]!;
      if (marker === 0xd9 || marker === 0xda) return null; // EOI / SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (offset + 2 > buf.length) return null;
      const segLen = buf.readUInt16BE(offset);
      if (segLen < 2) return null;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof) {
        if (offset + 7 > buf.length) return null;
        const w = buf.readUInt16BE(offset + 5);
        return w > 0 ? w : null;
      }
      offset += segLen;
    }
  }

  return null;
}

async function readImageWidth(filePath: string): Promise<number | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(filePath, "r");
    const buf = Buffer.alloc(IMAGE_HEADER_READ_BYTES);
    const { bytesRead } = await handle.read(buf, 0, IMAGE_HEADER_READ_BYTES, 0);
    return parseImageWidth(buf.subarray(0, bytesRead));
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

interface ScreenshotInput {
  path: string;
  caption?: string | null;
  criterionIds?: readonly string[];
  focus?: ScreenshotFocus | null;
}

function normalizeStringList(items?: readonly string[]): string[] {
  if (!items?.length) return [];
  return items.map((item) => item.trim()).filter((item) => item.length > 0);
}

function normalizeScreenshotCriterionIds(
  rawIds: readonly string[] | undefined,
  validCriterionIds: ReadonlySet<string>,
  label: string,
  warnings: string[],
): string[] {
  if (!rawIds?.length) return [];
  const kept: string[] = [];
  const seen = new Set<string>();
  const unknown: string[] = [];
  for (const raw of rawIds) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (validCriterionIds.has(id)) {
      kept.push(id);
    } else {
      unknown.push(id);
    }
  }
  if (unknown.length > 0) {
    warnings.push(
      `截图「${label}」包含不存在于该节点验收标准的 criterionIds：${unknown.join(", ")}，已丢弃。`,
    );
  }
  return kept;
}

function normalizeScreenshotFocus(
  focus: ScreenshotFocus | null | undefined,
  label: string,
  warnings: string[],
  imgPxW: number | null = null,
): ScreenshotFocus | null {
  if (focus == null) return null;
  const { x: rawX, y: rawY, w: rawW, h: rawH } = focus;
  if (
    !Number.isFinite(rawX) ||
    !Number.isFinite(rawY) ||
    !Number.isFinite(rawW) ||
    !Number.isFinite(rawH)
  ) {
    warnings.push(`截图「${label}」的 focus 包含非有限数值，已忽略并置为 null。`);
    return null;
  }
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const x = clamp01(rawX);
  const y = clamp01(rawY);
  let w = clamp01(rawW);
  let h = clamp01(rawH);
  if (x + w > 1) w = Math.max(0, 1 - x);
  if (y + h > 1) h = Math.max(0, 1 - y);
  if (w <= MIN_FOCUS_SIZE || h <= MIN_FOCUS_SIZE) {
    warnings.push(`截图「${label}」的 focus 宽高过小（≤ ${MIN_FOCUS_SIZE}）或无效，已忽略并置为 null。`);
    return null;
  }
  if (x !== rawX || y !== rawY || w !== rawW || h !== rawH) {
    warnings.push(
      `截图「${label}」的 focus 超出 [0,1] 范围，已归一化为 { x: ${x}, y: ${y}, w: ${w}, h: ${h} }。`,
    );
  }
  if (w > WIDE_FOCUS_WIDTH && (imgPxW == null || w * imgPxW > WIDE_FOCUS_PX_THRESHOLD)) {
    warnings.push(
      `截图「${label}」的 focus 宽度占 ${Math.round(w * 100)}%，前端显示可能过小，建议框更小的元素或改用 element 截图。`,
    );
  }
  return { x, y, w, h };
}

async function validateReportScreenshot(
  item: ScreenshotInput,
  validCriterionIds: ReadonlySet<string>,
  warnings: string[],
): Promise<ReportScreenshot> {
  const absPath = path.resolve(item.path.trim());
  if (!ALLOWED_IMAGE_EXTS.has(path.extname(absPath).toLowerCase())) {
    throw new Error(`截图仅支持 png/jpg/webp/gif 格式：${absPath}`);
  }
  const info = await stat(absPath).catch(() => null);
  if (!info) throw new Error(`截图文件不存在：${absPath}`);
  if (!info.isFile()) throw new Error(`截图不是有效文件：${absPath}`);
  const caption = item.caption?.trim() ?? "";
  const label = caption || path.basename(absPath);
  const criterionIds = normalizeScreenshotCriterionIds(item.criterionIds, validCriterionIds, label, warnings);
  const imgPxW = item.focus != null ? await readImageWidth(absPath) : null;
  const focus = normalizeScreenshotFocus(item.focus, label, warnings, imgPxW);
  return { path: absPath, caption, criterionIds, focus };
}

function sanitizeFileKey(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]+/g, "_");
}

function parsePlan(raw: string): TaskPlan {
  const plan = taskPlanSchema.parse(JSON.parse(raw));
  return projectPlan({ ...plan, deliveries: plan.deliveries.map((d) => reconcileGoalStatus(d)) });
}

function createEmptyPlan(taskRootWorkspaceId: string): TaskPlan {
  return projectPlan({
    taskRootWorkspaceId,
    revision: 0,
    updatedAt: new Date().toISOString(),
    deliveries: [],
    focusDeliveryId: null,
  });
}

type UpsertNodesInput = {
  deliveryId?: string;
  title?: string;
  summary?: string;
  nodes: readonly UpsertNodeInput[];
};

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
        description: item.description !== undefined ? item.description.trim() : prev.description,
        howToVerify: item.howToVerify !== undefined ? normalizeStringList(item.howToVerify) : prev.howToVerify,
      };
    }
    return {
      id,
      text: item.text.trim(),
      kind: item.kind ?? "auto",
      description: item.description?.trim() ?? "",
      howToVerify: normalizeStringList(item.howToVerify),
      passed: false,
      evidence: null,
      verifiedBy: null,
      verifiedAt: null,
    };
  });
}

export interface VerifyNodeInput {
  deliveryId?: string;
  nodeId: string;
  criteriaResults?: readonly {
    id: string;
    passed: boolean;
    evidence?: string | null;
  }[];
  verificationSummary?: string | null;
  report?: {
    summary?: string | null;
    screenshots?: readonly ScreenshotInput[];
    leftovers?: readonly string[];
  } | null;
  failureReason?: string | null;
  verifiedBy?: "agent" | "user";
}

export interface VerifyNodeOutcome {
  plan: TaskPlan;
  node: PlanNode;
  transitionedToDone: boolean;
  missingCriteria: readonly AcceptanceCriterion[];
  warnings: string[];
}

export class TaskPlanStore {
  private readonly baseDir: string;
  private readonly attachmentDir: string;
  private readonly cache = new Map<string, TaskPlan>();
  private readonly listeners = new Map<string, Set<(plan: TaskPlan) => void>>();
  private readonly allListeners = new Set<() => void>();
  private readonly writeLocks = new Map<string, Promise<unknown>>();

  constructor(baseDir?: string) {
    const root = baseDir ?? path.join(os.homedir(), ".paseo", "plugin-data", "paseo-task-view");
    this.baseDir = baseDir ?? path.join(root, "plans");
    this.attachmentDir = path.resolve(root, "review-attachments");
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
      allDeliveriesDone: allDeliveriesDone(plan),
      total: progress.total,
      done: progress.done,
      inProgress: progress.inProgress,
      pendingReview: deliveryDirectory(plan).reduce((count, entry) => count + entry.pendingReviewCount, 0),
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
          const parsed = parsePlan(raw);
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
      .filter((plan) => plan.deliveries.some((d) => d.nodes.length > 0))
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
      const parsed = parsePlan(raw);
      this.cache.set(taskRootWorkspaceId, parsed);
      return parsed;
    } catch (error) {
      // Never overwrite an unreadable history with a new map.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const empty = createEmptyPlan(taskRootWorkspaceId);
      this.cache.set(taskRootWorkspaceId, empty);
      return empty;
    }
  }

  private async persist(
    plan: TaskPlan,
    deliveries: Delivery[],
    focusDeliveryId: string,
  ): Promise<TaskPlan> {
    const book: PlanBook = {
      taskRootWorkspaceId: plan.taskRootWorkspaceId,
      revision: plan.revision + 1,
      updatedAt: new Date().toISOString(),
      deliveries,
      focusDeliveryId,
    };
    await mkdir(this.baseDir, { recursive: true });
    // Replace the entire book only after its new contents have been written.
    const destination = this.filePathFor(book.taskRootWorkspaceId);
    const temporary = `${destination}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(book, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      await rename(temporary, destination);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
    const next = projectPlan(book);
    this.cache.set(next.taskRootWorkspaceId, next);
    this.emit(next);
    return next;
  }

  private saveDelivery(book: TaskPlan, delivery: Delivery): Promise<TaskPlan> {
    const previous = book.deliveries.find((d) => d.id === delivery.id);
    const next = reconcileGoalStatus(delivery, previous);
    if (!previous) return this.persist(book, [...book.deliveries, next], next.id);
    const deliveries = book.deliveries.map((d) => d === previous ? next : d);
    return this.persist(book, deliveries, book.focusDeliveryId ?? next.id);
  }

  async focusDelivery(taskRootWorkspaceId: string, deliveryId: string): Promise<TaskPlan> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const book = await this.getPlan(taskRootWorkspaceId);
      requireDelivery(book, deliveryId);
      if (book.focusDeliveryId === deliveryId) return book;
      return this.persist(book, book.deliveries, deliveryId);
    });
  }

  async createDelivery(
    taskRootWorkspaceId: string,
    input: CreateDeliveryInput,
    warnings?: string[],
  ): Promise<TaskPlan> {
    const { title, summary, parentDeliveryId, goal, method, preview, acceptanceCriteria, paths } = createDeliveryInputSchema.parse(input);
    return this.writeNodes(taskRootWorkspaceId, {
      title, summary,
      nodes: [...(paths ?? []), { id: "goal", role: "goal", title, goal, method, preview, acceptanceCriteria }],
    }, { parentDeliveryId: parentDeliveryId ?? null }, warnings);
  }

  async upsertNodes(
    taskRootWorkspaceId: string,
    input: UpsertNodesInput,
    warnings?: string[],
  ): Promise<TaskPlan> {
    return this.writeNodes(taskRootWorkspaceId, input, undefined, warnings);
  }

  private writeNodes(
    taskRootWorkspaceId: string,
    input: UpsertNodesInput,
    create?: { parentDeliveryId: string | null },
    warnings: string[] = [],
  ): Promise<TaskPlan> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const patches = input.nodes.map((node) => upsertNodeInputSchema.parse(node));
      const book = await this.getPlan(taskRootWorkspaceId);
      if (create?.parentDeliveryId) requireDelivery(book, create.parentDeliveryId);
      const now = new Date().toISOString();
      const current: Delivery = create || (book.deliveries.length === 0 && input.deliveryId === undefined)
        ? {
            id: randomUUID(),
            title: input.title ?? patches.find((node) => node.role === "goal")?.title ?? patches[0]?.title ?? "",
            summary: input.summary ?? "",
            parentDeliveryId: create?.parentDeliveryId ?? null,
            createdAt: now,
            updatedAt: now,
            nodes: [],
          }
        : requireDelivery(book, input.deliveryId);
      const currentGoal = current.nodes.find((node) => node.role === "goal");
      if (currentGoal?.status === "done") throw new Error("该交付已经验收，不能修改。请创建新的交付。");
      const nextNodes = [...current.nodes];
      const indexById = new Map(nextNodes.map((n, idx) => [n.id, idx]));

      if (new Set(patches.map((node) => node.id)).size !== patches.length) {
        throw new Error("同一次更新不能重复指定同一个节点 ID。");
      }
      const incomingGoals = patches.filter((n) => n.role === "goal");
      if (incomingGoals.length > 1) {
        throw new Error(
          "同一时刻只能有一个当前最终目标节点（role: 'goal'），请只指定一个目标节点。",
        );
      }
      const nextGoalId = incomingGoals[0]?.id ?? null;
      if (currentGoal && (
        (nextGoalId && nextGoalId !== currentGoal.id) ||
        patches.some((patch) => patch.id === currentGoal.id && patch.role === "path")
      )) {
        throw new Error("同一交付不能替换或降级目标。新需求请创建新的交付。");
      }
      const acceptedIds = acceptedHistoryIds(current.nodes);
      const addedPaths = new Set<string>();

      for (const patch of patches) {
        assertNotInAcceptedHistory(acceptedIds, patch.id);
        const existingIdx = indexById.get(patch.id);
        const existing = existingIdx !== undefined ? nextNodes[existingIdx] : undefined;
        const rawDepends = patch.dependsOn ?? existing?.dependsOn ?? [];
        const dedupedDepends = [...new Set(rawDepends.filter((d) => d.length > 0))];
        if (dedupedDepends.includes(patch.id)) {
          throw new Error(`节点 "${patch.id}" 不能依赖自身。`);
        }

        const resolvedRole = patch.role ?? existing?.role ?? "path";
        if (patch.preview && resolvedRole !== "goal") throw new Error("只有目标节点可以填写方案预览。");
        const nextCriteria = patch.acceptanceCriteria
          ? normalizeCriteria(existing?.acceptanceCriteria ?? [], patch.acceptanceCriteria)
          : (existing?.acceptanceCriteria ?? []);
        const validCriterionIds = new Set(nextCriteria.map((c) => c.id));
        const preview = patch.preview === undefined ? existing?.preview : patch.preview && {
          summary: patch.preview.summary.trim(),
          screenshots: await Promise.all(
            patch.preview.screenshots.map((shot) => validateReportScreenshot(shot, validCriterionIds, warnings)),
          ),
        };
        const nextNode: PlanNode = {
          id: patch.id,
          ...(preview ? { preview } : {}),
          title: patch.title,
          role: resolvedRole,
          goal: patch.goal ?? existing?.goal ?? "",
          method: patch.method ?? existing?.method ?? "",
          status: resolvedRole === "goal" && existing?.role !== "goal"
            ? "planned"
            : (existing?.status ?? "planned"),
          dependsOn: dedupedDepends,
          acceptanceCriteria: nextCriteria,
          workspaceId:
            patch.workspaceId !== undefined ? patch.workspaceId : (existing?.workspaceId ?? null),
          branch: patch.branch !== undefined ? patch.branch : (existing?.branch ?? null),
          workerAgentId:
            patch.workerAgentId !== undefined
              ? patch.workerAgentId
              : (existing?.workerAgentId ?? null),
          verificationSummary: existing?.verificationSummary ?? null,
          report: existing?.report ?? null,
          reviewId: existing?.reviewId ?? null,
          ...(existing?.reviewAgentId && { reviewAgentId: existing.reviewAgentId }),
          ...(existing?.rejectionImagePaths && { rejectionImagePaths: existing.rejectionImagePaths }),
          failureReason: existing?.failureReason ?? null,
          notes: patch.notes !== undefined ? patch.notes : (existing?.notes ?? null),
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };

        // A patch without a role can still edit an existing goal.
        if (resolvedRole === "goal" && (!nextNode.goal.trim() || !nextNode.acceptanceCriteria.length)) {
          throw new Error("目标必须提供非空 goal 意图说明和至少一条验收标准（acceptanceCriteria）。");
        }

        if (existing?.role === "goal" && existing.status === "pending_review" && (
          nextNode.title !== existing.title ||
          nextNode.goal !== existing.goal ||
          nextNode.method !== existing.method ||
          !isDeepStrictEqual(nextNode.preview, existing.preview) ||
          JSON.stringify(nextNode.dependsOn) !== JSON.stringify(existing.dependsOn) ||
          JSON.stringify(nextNode.acceptanceCriteria) !== JSON.stringify(existing.acceptanceCriteria)
        )) {
          // A review must cover the current goal and acceptance criteria.
          nextNode.status = "planned";
          nextNode.reviewId = null;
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

      const goalIdx = nextNodes.findIndex((node) => node.role === "goal");
      if (goalIdx >= 0) {
        const goal = nextNodes[goalIdx]!;
        const deps = new Set(goal.dependsOn);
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

      return this.saveDelivery(book, {
        ...current,
        title: input.title ?? current.title,
        summary: input.summary ?? current.summary,
        updatedAt: now,
        nodes: nextNodes,
      });
    });
  }

  async removeNodes(taskRootWorkspaceId: string, nodeIds: readonly string[], deliveryId?: string): Promise<TaskPlan> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const book = await this.getPlan(taskRootWorkspaceId);
      const current = requireDelivery(book, deliveryId);
      const removeSet = new Set(nodeIds);
      const currentGoal = current.nodes.find((node) => node.role === "goal");
      if (currentGoal && removeSet.has(currentGoal.id)) {
        throw new Error("不能移除交付目标。新需求请创建新的交付。");
      }
      const acceptedIds = acceptedHistoryIds(current.nodes);
      for (const id of removeSet) assertNotInAcceptedHistory(acceptedIds, id);
      const now = new Date().toISOString();
      const nextNodes = current.nodes
        .filter((n) => !removeSet.has(n.id))
        .map((n) => {
          const filteredDeps = n.dependsOn.filter((dep) => !removeSet.has(dep));
          return filteredDeps.length === n.dependsOn.length
            ? n
            : { ...n, dependsOn: filteredDeps, updatedAt: now };
        });

      return this.saveDelivery(book, {
        ...current,
        updatedAt: now,
        nodes: nextNodes,
      });
    });
  }

  async startNode(
    taskRootWorkspaceId: string,
    input: {
      deliveryId?: string;
      nodeId: string;
      workspaceId?: string | null;
      branch?: string | null;
      workerAgentId?: string | null;
      force?: boolean;
    },
  ): Promise<{ plan: TaskPlan; node: PlanNode; unmetDependencies: readonly string[] }> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const book = await this.getPlan(taskRootWorkspaceId);
      const current = requireDelivery(book, input.deliveryId);
      const idx = current.nodes.findIndex((n) => n.id === input.nodeId);
      if (idx === -1) {
        throw new Error(`未找到节点 "${input.nodeId}"。`);
      }

      const target = current.nodes[idx];
      assertNotInAcceptedHistory(acceptedHistoryIds(current.nodes), target.id);
      if (target.role !== "path") throw new Error("仅路径节点可以启动执行，目标请用 task_map_submit_review 提交评审。");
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

      const plan = await this.saveDelivery(book, {
        ...current,
        updatedAt: now,
        nodes: nextNodes,
      });
      return { plan, node: requireDelivery(plan, current.id).nodes[idx]!, unmetDependencies };
    });
  }

  async verifyNode(
    taskRootWorkspaceId: string,
    input: VerifyNodeInput,
  ): Promise<VerifyNodeOutcome> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const book = await this.getPlan(taskRootWorkspaceId);
      const current = requireDelivery(book, input.deliveryId);
      const idx = current.nodes.findIndex((n) => n.id === input.nodeId);
      if (idx === -1) {
        throw new Error(`未找到节点 "${input.nodeId}"。`);
      }

      const target = current.nodes[idx];
      if (target.role !== "path") {
        throw new Error("task_map_verify_node 仅用于路径节点，目标请使用 task_map_submit_review 提交评审。");
      }
      assertNotInAcceptedHistory(acceptedHistoryIds(current.nodes), target.id);
      const now = new Date().toISOString();
      const byId = new Map((input.criteriaResults ?? []).map((r) => [r.id, r]));
      const verifier = input.verifiedBy ?? "agent";

      const nextCriteria = target.acceptanceCriteria.map((criterion) => {
        const res = byId.get(criterion.id);
        if (!res) return criterion;
        const cleanEvidence = res.evidence?.trim() || null;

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

      const warnings: string[] = [];
      const validCriterionIds = new Set(nextCriteria.map((c) => c.id));
      let nextReport: AcceptanceReport | null = target.report ?? null;
      if (input.report) {
        const validatedScreenshots = input.report.screenshots
          ? await Promise.all(
              input.report.screenshots.map((shot) => validateReportScreenshot(shot, validCriterionIds, warnings)),
            )
          : (target.report?.screenshots ?? []);
        const leftovers = input.report.leftovers !== undefined
          ? normalizeStringList(input.report.leftovers)
          : target.report?.leftovers;
        nextReport = {
          summary: reportSummary || summary || target.report?.summary || "",
          screenshots: validatedScreenshots,
          ...(leftovers !== undefined ? { leftovers } : {}),
        };
      }

      const missingCriteria = nextCriteria.filter((c) => !c.passed || !c.evidence?.trim());
      let nextStatus: PlanNodeStatus = "in_progress";
      let failureReason = input.failureReason?.trim() || null;
      if (hasFailed || failureReason) {
        nextStatus = "failed";
        failureReason ||= `验收未通过：${nextCriteria.filter((c) => !c.passed).map((c) => c.text).join("；")}`;
      } else if (nextCriteria.length ? !missingCriteria.length : summary?.trim()) {
        nextStatus = "done";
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

      const plan = await this.saveDelivery(book, {
        ...current,
        updatedAt: now,
        nodes: nextNodes,
      });

      const node = requireDelivery(plan, current.id).nodes[idx]!;
      return {
        plan,
        node,
        transitionedToDone: node.status === "done" && target.status !== "done",
        missingCriteria,
        warnings,
      };
    });
  }

  async submitReview(
    taskRootWorkspaceId: string,
    input: SubmitReviewInput,
    reviewAgentId?: string,
  ): Promise<{ plan: TaskPlan; gaps: ReviewGap[]; warnings: string[] }> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const book = await this.getPlan(taskRootWorkspaceId);
      const current = requireDelivery(book, input.deliveryId);
      const target = current.nodes.find((n) => n.id === input.nodeId);
      if (target?.role !== "goal") {
        throw new Error("task_map_submit_review 只能提交当前目标（goal）。");
      }
      assertNotInAcceptedHistory(acceptedHistoryIds(current.nodes), target.id);

      const gaps: ReviewGap[] = [];
      if (!target.goal.trim() || !target.acceptanceCriteria.length) {
        gaps.push({ code: "goal", message: "请补全目标意图（goal）和至少一条验收标准。" });
      }
      for (const node of current.nodes) {
        if (node.role === "path" && node.status !== "done") {
          gaps.push({ code: "unfinished_path", nodeId: node.id, message: `尚未完成的路径：${node.title}（${node.status}）` });
        }
      }

      // Each submission must stand on its own; never reuse evidence from an earlier review.
      const byId = new Map<string, SubmitReviewInput["criteriaResults"][number]>();
      const expectedIds = new Set(target.acceptanceCriteria.map((c) => c.id));
      for (const result of input.criteriaResults ?? []) {
        if (!expectedIds.has(result.id) || byId.has(result.id)) {
          gaps.push({ code: "invalid_result", criterionId: result.id, message: `未知或重复的验收项：${result.id}` });
        }
        byId.set(result.id, result);
      }
      const now = new Date().toISOString();
      const criteria = target.acceptanceCriteria.map((criterion): AcceptanceCriterion => {
        const result = byId.get(criterion.id);
        const evidence = result?.evidence?.trim() || null;
        const auto = criterion.kind === "auto";
        const passed = auto && result?.passed === true;
        if (auto && (!passed || !evidence)) {
          gaps.push({ code: "auto", criterionId: criterion.id, message: `自动验收项未通过或缺少证据（evidence）：${criterion.text}` });
        } else if (!auto && !evidence) {
          gaps.push({ code: "manual", criterionId: criterion.id, message: `人工验收项缺少评审证据（evidence）：${criterion.text}` });
        }
        return { ...criterion, passed, evidence, verifiedBy: passed ? "agent" : null, verifiedAt: passed ? now : null };
      });

      const summary = input.report?.summary?.trim() ?? "";
      if (!summary) gaps.push({ code: "summary", message: "验收报告摘要（report.summary）不能为空。" });
      const warnings: string[] = [];
      const screenshots: AcceptanceReport["screenshots"] = [];
      for (const shot of input.report?.screenshots ?? []) {
        try {
          screenshots.push(await validateReportScreenshot(shot, expectedIds, warnings));
        } catch (error) {
          gaps.push({ code: "screenshot", message: error instanceof Error ? error.message : String(error) });
        }
      }
      if (gaps.length) return { plan: book, gaps, warnings };

      const leftovers = input.report?.leftovers !== undefined
        ? normalizeStringList(input.report.leftovers)
        : undefined;
      const submitted: PlanNode = {
        ...target,
        status: "pending_review",
        reviewId: randomUUID(),
        reviewAgentId: reviewAgentId ?? null,
        rejectionImagePaths: [],
        acceptanceCriteria: criteria,
        verificationSummary: summary,
        report: {
          summary,
          screenshots,
          ...(leftovers !== undefined ? { leftovers } : {}),
        },
        failureReason: null,
        updatedAt: now,
      };
      const plan = await this.saveDelivery(book, {
        ...current,
        updatedAt: now,
        nodes: current.nodes.map((node) => node === target ? submitted : node),
      });
      return { plan, gaps, warnings };
    });
  }

  async toggleCriterion(
    taskRootWorkspaceId: string,
    input: {
      deliveryId?: string;
      nodeId: string;
      criterionId: string;
      reviewId?: string;
      passed: boolean;
      evidence?: string | null;
    },
  ): Promise<TaskPlan> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const book = await this.getPlan(taskRootWorkspaceId);
      const current = requireDelivery(book, input.deliveryId);
      const idx = current.nodes.findIndex((n) => n.id === input.nodeId);
      if (idx === -1) {
        throw new Error(`未找到节点 "${input.nodeId}"。`);
      }

      const target = current.nodes[idx];
      assertNotInAcceptedHistory(acceptedHistoryIds(current.nodes), target.id);
      const criterion = target.acceptanceCriteria.find((c) => c.id === input.criterionId);
      if (!criterion) throw new Error(`未找到验收标准 "${input.criterionId}"。`);
      if (target.role === "goal" && criterion.kind === "auto") {
        throw new Error("目标的自动验收项必须由 task_map_submit_review 提交验证结果及证据。");
      }
      if (input.reviewId || (target.role === "goal" && target.status === "pending_review")) {
        assertCurrentReview(target, input.reviewId);
      }
      const now = new Date().toISOString();
      const nextCriteria = target.acceptanceCriteria.map((c) => {
        if (c.id !== input.criterionId) return c;
        if (input.passed) {
          return {
            ...c,
            passed: true,
            evidence: target.role === "goal" ? c.evidence : input.evidence?.trim() || c.evidence || "用户验收确认通过",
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

      let nextStatus: PlanNodeStatus = target.status;
      if (target.role === "path") {
        if (allPassed) nextStatus = "done";
        else if (target.status === "done" || target.status === "pending_review") nextStatus = "in_progress";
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

      return this.saveDelivery(book, {
        ...current,
        updatedAt: now,
        nodes: nextNodes,
      });
    });
  }

  async reviewGoal(
    taskRootWorkspaceId: string,
    input: {
      deliveryId?: string;
      nodeId: string;
      reviewId: string;
      approved: boolean;
      comment?: string | null;
      images?: ReviewImage[];
    },
  ): Promise<TaskPlan> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const book = await this.getPlan(taskRootWorkspaceId);
      const current = requireDelivery(book, input.deliveryId);
      const idx = current.nodes.findIndex((n) => n.id === input.nodeId);
      if (idx === -1) {
        throw new Error(`未找到节点 "${input.nodeId}"。`);
      }

      const target = current.nodes[idx];
      if (target.role !== "goal" || target.status !== "pending_review") {
        throw new Error("只能验收当前待验收目标（pending_review）；已验收目标不能退回。");
      }
      assertCurrentReview(target, input.reviewId);
      const now = new Date().toISOString();
      const cleanComment = input.comment?.trim() || null;

      const save = (updatedNode: PlanNode) => this.saveDelivery(book, {
        ...current,
        updatedAt: now,
        nodes: current.nodes.map((n, i) => (i === idx ? updatedNode : n)),
      });
      if (input.approved) {
        if (input.images?.length) throw new Error("验收通过时不能附带打回图片。");
        const invalidAuto = target.acceptanceCriteria.filter((c) => c.kind === "auto" && (!c.passed || !c.evidence?.trim()));
        if (invalidAuto.length) {
          throw new Error(`自动验收项未通过或缺少证据（evidence）：${invalidAuto.map((c) => c.text).join("；")}`);
        }
        const nextCriteria = target.acceptanceCriteria.map((c) =>
          c.kind !== "manual"
            ? c
            : {
                ...c,
                passed: true,
                verifiedBy: "user" as const,
                verifiedAt: now,
              },
        );
        return save({
          ...target,
          status: "done",
          acceptanceCriteria: nextCriteria,
          verificationSummary: cleanComment || target.verificationSummary || "用户最终验收通过",
          failureReason: null,
          updatedAt: now,
        });
      }

      return withReviewAttachments(this.attachmentDir, input.images ?? [], (paths) => save({
        ...target,
        status: "failed",
        rejectionImagePaths: paths,
        failureReason: [cleanComment || "用户打回修改", ...paths].join("\n"),
        updatedAt: now,
      }));
    });
  }

  async updateNodeStatus(
    taskRootWorkspaceId: string,
    input: {
      deliveryId?: string;
      nodeId: string;
      status: PlanNodeStatus;
      reason?: string | null;
    },
  ): Promise<TaskPlan> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const book = await this.getPlan(taskRootWorkspaceId);
      const current = requireDelivery(book, input.deliveryId);
      const idx = current.nodes.findIndex((n) => n.id === input.nodeId);
      if (idx === -1) {
        throw new Error(`未找到节点 "${input.nodeId}"。`);
      }

      const target = current.nodes[idx];
      assertNotInAcceptedHistory(acceptedHistoryIds(current.nodes), target.id);
      if (target.role === "goal" && input.status === "pending_review") {
        throw new Error("目标只能通过 task_map_submit_review 进入 pending_review。");
      }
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

      return this.saveDelivery(book, {
        ...current,
        updatedAt: now,
        nodes: nextNodes,
      });
    });
  }
}
