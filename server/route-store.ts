import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
  AcceptanceCriterion,
  AcceptanceReport,
  ReviewGap,
  ReviewImage,
  TaskPlan,
  TaskPlanSummary,
} from "../shared/plan-contracts";
import {
  assignmentInputSchema,
  type Assignment,
  type CloseThingInput,
  createThingInputSchema,
  type CreateThingInput,
  decideInputSchema,
  type DecideInput,
  isThingAccepted,
  isThingClosed,
  planThingInputSchema,
  type PlanThingInput,
  type RouteBook,
  routeBookSchema,
  requireStep,
  requireThing,
  type Step,
  type StepActionInput,
  stepActionInputSchema,
  stripDecisionPrefix,
  type StepInput,
  type SubmitThingReviewInput,
  type Thing,
  type ThingCloseReason,
} from "../shared/route-contracts";
import { PROJECTED_GOAL_ID, projectRouteBook, summarizeRouteBook } from "../shared/route-projection";
import { normalizeStringList, validateReportScreenshot } from "./report-screenshots";
import { withReviewAttachments } from "./review-attachments";

function sanitizeFileKey(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]+/g, "_");
}

function newThingId(existing: ReadonlySet<string>): string {
  let id = `t_${randomUUID().slice(0, 8)}`;
  while (existing.has(id)) id = `t_${randomUUID().slice(0, 8)}`;
  return id;
}

function nextStepId(used: ReadonlySet<string>): string {
  let n = used.size + 1;
  while (used.has(`s${n}`)) n++;
  return `s${n}`;
}

function normalizeCriteria(
  existing: readonly AcceptanceCriterion[],
  incoming: NonNullable<StepInput["acceptanceCriteria"]>,
): AcceptanceCriterion[] {
  const existingById = new Map(existing.map((c) => [c.id, c]));
  const existingByText = new Map(existing.map((c) => [c.text.trim(), c]));
  const usedIds = new Set<string>();

  return incoming.map((item, idx) => {
    const rawId = item.id?.trim() || `c${idx + 1}`;
    let id = rawId;
    let suffix = 2;
    while (usedIds.has(id)) id = `${rawId}_${suffix++}`;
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

function buildAssignments(
  incoming: NonNullable<StepInput["assignments"]>,
  existing: readonly Assignment[],
  defaultStatus: Assignment["status"],
): Assignment[] {
  return incoming.map((raw) => {
    const item = assignmentInputSchema.parse(raw);
    const prev = existing.find((entry) => entry.title === item.title);
    return {
      title: item.title,
      workerAgentId: item.workerAgentId !== undefined ? item.workerAgentId || null : (prev?.workerAgentId ?? null),
      status: item.status ?? prev?.status ?? defaultStatus,
    };
  });
}

function buildStep(input: StepInput, existing: Step | undefined, id: string): Step {
  return {
    id,
    title: input.title,
    handoff: input.handoff !== undefined ? input.handoff : (existing?.handoff ?? ""),
    acceptanceCriteria: input.acceptanceCriteria
      ? normalizeCriteria(existing?.acceptanceCriteria ?? [], input.acceptanceCriteria)
      : (existing?.acceptanceCriteria ?? []),
    status: existing?.status ?? "todo",
    assignments: input.assignments
      ? buildAssignments(input.assignments, existing?.assignments ?? [], "todo")
      : (existing?.assignments ?? []),
    waitingOnUser: input.waitingOnUser !== undefined
      ? (input.waitingOnUser?.trim() || null)
      : (existing?.waitingOnUser ?? null),
    verification: existing?.verification ?? null,
    failureReason: existing?.failureReason ?? null,
    startedAt: existing?.startedAt ?? null,
    doneAt: existing?.doneAt ?? null,
  };
}

function assertEditable(thing: Thing) {
  if (isThingAccepted(thing)) {
    throw new Error(`事「${thing.title}」已经验收封板，不能修改。请用 task_map_create 创建新的事（可传 parentThingId 关联）。`);
  }
}

function assertCurrentReview(target: Pick<Thing, "reviewStatus" | "reviewId">, reviewId?: string) {
  if (target.reviewStatus !== "pending" || !target.reviewId || target.reviewId !== reviewId) {
    throw new Error("提审版本（reviewId）缺失或已过期，请查看最新的验收报告。");
  }
}

/** What a criterion promises, not how far its verification has come. */
function criteriaDefinition(criteria: readonly AcceptanceCriterion[]) {
  return criteria.map(({ id, text, kind, description, howToVerify }) => ({ id, text, kind, description, howToVerify }));
}

function stepFingerprint(step: Step) {
  return {
    id: step.id,
    title: step.title,
    handoff: step.handoff,
    acceptanceCriteria: criteriaDefinition(step.acceptanceCriteria),
    verification: step.verification,
  };
}

/**
 * A pending submission covers the current goal, criteria and route. Edits to any of them
 * (or unfinished steps) send the thing back to "not submitted"; administrative edits don't.
 */
function reconcileThing(next: Thing, previous?: Thing): Thing {
  if (next.reviewStatus === "accepted" || next.reviewStatus === "none") return next;
  // A fresh submission or verdict carries its own review ID and stands on its own.
  if (previous && next.reviewId !== previous.reviewId) return next;
  const unfinished = next.steps.some((step) => step.status !== "done");
  const pending = next.reviewStatus === "pending";
  const goalChanged = Boolean(previous) && (
    next.title !== previous!.title || next.goal !== previous!.goal || next.method !== previous!.method ||
    !isDeepStrictEqual(next.preview, previous!.preview) ||
    !isDeepStrictEqual(criteriaDefinition(next.acceptanceCriteria), criteriaDefinition(previous!.acceptanceCriteria))
  );
  const routeChanged = Boolean(previous) && !isDeepStrictEqual(next.steps.map(stepFingerprint), previous!.steps.map(stepFingerprint));
  const reset = pending
    ? (!next.reviewId || unfinished || goalChanged || routeChanged)
    : unfinished;
  if (!reset) return next;
  return {
    ...next,
    reviewStatus: "none",
    reviewId: null,
    failureReason: null,
    report: goalChanged ? null : next.report,
    verificationSummary: goalChanged ? null : next.verificationSummary,
  };
}

function parseBook(raw: string): RouteBook {
  const book = routeBookSchema.parse(JSON.parse(raw));
  return { ...book, things: book.things.map((thing) => reconcileThing(thing)) };
}

function emptyBook(taskRootWorkspaceId: string): RouteBook {
  return { taskRootWorkspaceId, things: [], revision: 0, updatedAt: new Date().toISOString(), focusThingId: null };
}

export interface StepOutcome {
  book: RouteBook;
  thing: Thing;
  step: Step;
  transitionedToDone: boolean;
  missingCriteria: readonly AcceptanceCriterion[];
  warnings: string[];
}

interface Edit<T> {
  things: Thing[];
  focusThingId?: string | null;
  result: T;
}

export class RouteStore {
  private readonly baseDir: string;
  private readonly attachmentDir: string;
  private readonly cache = new Map<string, RouteBook>();
  private readonly listeners = new Map<string, Set<(book: RouteBook) => void>>();
  private readonly allListeners = new Set<() => void>();
  private readonly writeLocks = new Map<string, Promise<unknown>>();

  constructor(baseDir?: string) {
    const root = baseDir ?? path.join(os.homedir(), ".paseo", "plugin-data", "paseo-task-view");
    // The retired `plans/` directory is never read or written; routes start clean.
    this.baseDir = baseDir ?? path.join(root, "routes");
    this.attachmentDir = path.resolve(root, "review-attachments");
  }

  private filePathFor(taskRootWorkspaceId: string): string {
    return path.join(this.baseDir, `${sanitizeFileKey(taskRootWorkspaceId)}.json`);
  }

  private enqueue<T>(taskRootWorkspaceId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.writeLocks.get(taskRootWorkspaceId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.writeLocks.set(taskRootWorkspaceId, next.catch(() => undefined));
    return next;
  }

  subscribe(taskRootWorkspaceId: string, listener: (book: RouteBook) => void): () => void {
    let bucket = this.listeners.get(taskRootWorkspaceId);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(taskRootWorkspaceId, bucket);
    }
    bucket.add(listener);
    return () => {
      bucket?.delete(listener);
      if (bucket && bucket.size === 0) this.listeners.delete(taskRootWorkspaceId);
    };
  }

  subscribeAll(listener: () => void): () => void {
    this.allListeners.add(listener);
    return () => {
      this.allListeners.delete(listener);
    };
  }

  private emit(book: RouteBook): void {
    for (const listener of this.listeners.get(book.taskRootWorkspaceId) ?? []) {
      try {
        listener(book);
      } catch {
        // Isolate subscriber errors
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

  async getBook(taskRootWorkspaceId: string): Promise<RouteBook> {
    const cached = this.cache.get(taskRootWorkspaceId);
    if (cached) return cached;
    try {
      const raw = await readFile(this.filePathFor(taskRootWorkspaceId), "utf-8");
      const parsed = parseBook(raw);
      this.cache.set(taskRootWorkspaceId, parsed);
      return parsed;
    } catch (error) {
      // Never overwrite an unreadable history with a new book.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const empty = emptyBook(taskRootWorkspaceId);
      this.cache.set(taskRootWorkspaceId, empty);
      return empty;
    }
  }

  /** Read-only legacy-shaped projection for the side-panel UI and plan readers. */
  async getPlan(taskRootWorkspaceId: string): Promise<TaskPlan> {
    return projectRouteBook(await this.getBook(taskRootWorkspaceId));
  }

  async listPlanSummaries(): Promise<TaskPlanSummary[]> {
    try {
      for (const file of await readdir(this.baseDir)) {
        if (!file.endsWith(".json")) continue;
        try {
          const parsed = parseBook(await readFile(path.join(this.baseDir, file), "utf-8"));
          if (!this.cache.has(parsed.taskRootWorkspaceId)) this.cache.set(parsed.taskRootWorkspaceId, parsed);
        } catch {
          // Ignore malformed or unrelated files
        }
      }
    } catch {
      // Directory may not exist yet
    }
    return [...this.cache.values()]
      .filter((book) => book.things.some((thing) => thing.steps.length > 0))
      .map(summarizeRouteBook);
  }

  private async persist(book: RouteBook, things: Thing[], focusThingId: string | null): Promise<RouteBook> {
    const next: RouteBook = {
      taskRootWorkspaceId: book.taskRootWorkspaceId,
      things,
      revision: book.revision + 1,
      updatedAt: new Date().toISOString(),
      focusThingId,
    };
    await mkdir(this.baseDir, { recursive: true });
    const destination = this.filePathFor(next.taskRootWorkspaceId);
    const temporary = `${destination}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      await rename(temporary, destination);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
    this.cache.set(next.taskRootWorkspaceId, next);
    this.emit(next);
    return next;
  }

  /** Reconciles review state of every thing that changed, then writes the new book. */
  private async commit<T>(book: RouteBook, edit: Edit<T>): Promise<{ book: RouteBook; result: T }> {
    const unchangedFocus = edit.focusThingId === undefined || edit.focusThingId === (book.focusThingId ?? null);
    // A no-op edit (for example a submission that only found gaps) must not bump the revision.
    if (edit.things === book.things && unchangedFocus) return { book, result: edit.result };
    const previousById = new Map(book.things.map((thing) => [thing.id, thing]));
    const things = edit.things.map((thing) => {
      const previous = previousById.get(thing.id);
      return previous === thing ? thing : reconcileThing(thing, previous);
    });
    const focus = edit.focusThingId !== undefined ? edit.focusThingId : (book.focusThingId ?? null);
    return { book: await this.persist(book, things, focus), result: edit.result };
  }

  /** Runs one serialized read-modify-write. */
  private edit<T>(
    taskRootWorkspaceId: string,
    fn: (book: RouteBook) => Promise<Edit<T>> | Edit<T>,
  ): Promise<{ book: RouteBook; result: T }> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const book = await this.getBook(taskRootWorkspaceId);
      return this.commit(book, await fn(book));
    });
  }

  private static replace(book: RouteBook, next: Thing): Thing[] {
    return book.things.map((thing) => (thing.id === next.id ? next : thing));
  }

  async focusThing(taskRootWorkspaceId: string, thingId: string): Promise<RouteBook> {
    const { book } = await this.edit(taskRootWorkspaceId, (current) => {
      requireThing(current, thingId);
      return { things: current.things, focusThingId: thingId, result: null };
    });
    return book;
  }

  async createThing(
    taskRootWorkspaceId: string,
    rawInput: CreateThingInput,
    warnings: string[] = [],
  ): Promise<{ book: RouteBook; thing: Thing }> {
    const input = createThingInputSchema.parse(rawInput);
    const { book, result } = await this.edit(taskRootWorkspaceId, async (current) => {
      if (input.parentThingId) requireThing(current, input.parentThingId);
      const now = new Date().toISOString();
      const id = newThingId(new Set(current.things.map((thing) => thing.id)));
      const stepIds = new Set<string>();
      for (const step of input.steps) {
        if (step.id && stepIds.has(step.id)) throw new Error(`步骤 ID 重复：${step.id}`);
        if (step.id) stepIds.add(step.id);
      }
      const used = new Set(stepIds);
      const steps = input.steps.map((raw) => {
        const stepId = raw.id ?? nextStepId(used);
        used.add(stepId);
        return buildStep(raw, undefined, stepId);
      });
      const acceptanceCriteria = normalizeCriteria([], input.acceptanceCriteria);
      const criterionIds = new Set(acceptanceCriteria.map((c) => c.id));
      const preview = input.preview && {
        summary: input.preview.summary.trim(),
        screenshots: await Promise.all(
          input.preview.screenshots.map((shot) => validateReportScreenshot(shot, criterionIds, warnings)),
        ),
      };
      const thing: Thing = {
        id,
        title: input.title,
        goal: input.goal,
        method: input.method ?? "",
        ...(preview ? { preview } : {}),
        acceptanceCriteria,
        summary: input.summary ?? "",
        steps,
        decisions: [],
        parentThingId: input.parentThingId ?? null,
        supersededBy: null,
        closedAt: null,
        closeReason: null,
        report: null,
        verificationSummary: null,
        reviewStatus: "none",
        reviewId: null,
        failureReason: null,
        acceptedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      let things = [...current.things, thing];
      if (input.supersedes?.length) {
        const wanted = [...new Set(input.supersedes)];
        const known = new Set(current.things.map((entry) => entry.id));
        for (const target of wanted) {
          if (target === id) warnings.push(`事不能取代它自己：${target}`);
          else if (!known.has(target)) warnings.push(`未找到要收起的事（thingId）：${target}`);
        }
        const targets = new Set(wanted.filter((target) => target !== id && known.has(target)));
        things = things.map((entry) =>
          targets.has(entry.id) && !isThingClosed(entry)
            ? { ...entry, closedAt: now, closeReason: "superseded" as const, supersededBy: id, updatedAt: now }
            : entry,
        );
      }
      return { things, focusThingId: id, result: id };
    });
    return { book, thing: requireThing(book, result) };
  }

  async planThing(
    taskRootWorkspaceId: string,
    rawInput: PlanThingInput,
    warnings: string[] = [],
  ): Promise<{ book: RouteBook; thing: Thing }> {
    const input = planThingInputSchema.parse(rawInput);
    const { book, result } = await this.edit(taskRootWorkspaceId, async (current) => {
      const thing = requireThing(current, input.thingId);
      assertEditable(thing);
      const now = new Date().toISOString();

      const acceptanceCriteria = input.acceptanceCriteria
        ? normalizeCriteria(thing.acceptanceCriteria, input.acceptanceCriteria)
        : thing.acceptanceCriteria;
      if (!acceptanceCriteria.length) throw new Error("事至少需要一条验收标准（acceptanceCriteria）。");
      const criterionIds = new Set(acceptanceCriteria.map((c) => c.id));
      const preview = input.preview === undefined ? thing.preview : input.preview && {
        summary: input.preview.summary.trim(),
        screenshots: await Promise.all(
          input.preview.screenshots.map((shot) => validateReportScreenshot(shot, criterionIds, warnings)),
        ),
      };

      let steps = thing.steps;
      let decisions = thing.decisions;
      if (input.steps) {
        const incomingIds = input.steps.flatMap((step) => (step.id ? [step.id] : []));
        if (new Set(incomingIds).size !== incomingIds.length) throw new Error("同一次更新不能重复指定同一个步骤 ID。");
        if (input.replanFrom) {
          const from = thing.steps.findIndex((step) => step.id === input.replanFrom);
          if (from < 0) throw new Error(`未找到要换路线的起点步骤 "${input.replanFrom}"。`);
          const kept = thing.steps.slice(0, from);
          const dropped = thing.steps.slice(from);
          const keptIds = new Set(kept.map((step) => step.id));
          for (const id of incomingIds) {
            if (keptIds.has(id)) throw new Error(`新路线的步骤 ID "${id}" 与此前保留的脚印重复。`);
          }
          const used = new Set([...keptIds, ...incomingIds]);
          const droppedById = new Map(dropped.map((step) => [step.id, step]));
          const replanned = input.steps.map((raw) => {
            const stepId = raw.id ?? nextStepId(used);
            used.add(stepId);
            return buildStep(raw, droppedById.get(stepId), stepId);
          });
          const abandoned = dropped.filter((step) => step.status === "done").length;
          const note = [
            `换做法：${replanned.map((step) => step.title).join(" → ")}`,
            abandoned ? `原路线已完成的 ${abandoned} 步不再计入` : "",
          ].filter(Boolean).join("；") + (input.reason?.trim() ? `（原因：${input.reason.trim()}）` : "");
          steps = [...kept, ...replanned];
          decisions = [...decisions, { at: now, text: note, stepId: kept.at(-1)?.id ?? null }];
        } else {
          const used = new Set([...thing.steps.map((step) => step.id), ...incomingIds]);
          const byId = new Map(thing.steps.map((step) => [step.id, step]));
          const next = [...thing.steps];
          for (const raw of input.steps) {
            const existing = raw.id ? byId.get(raw.id) : undefined;
            if (existing) {
              next[next.findIndex((step) => step.id === existing.id)] = buildStep(raw, existing, existing.id);
            } else {
              const stepId = raw.id ?? nextStepId(used);
              used.add(stepId);
              next.push(buildStep(raw, undefined, stepId));
            }
          }
          steps = next;
        }
      }

      const updated: Thing = {
        ...thing,
        title: input.title ?? thing.title,
        goal: input.goal ?? thing.goal,
        method: input.method ?? thing.method,
        summary: input.summary ?? thing.summary,
        ...(preview ? { preview } : {}),
        acceptanceCriteria,
        steps,
        decisions,
        updatedAt: now,
      };
      if (preview === null || preview === undefined) delete (updated as { preview?: unknown }).preview;
      return { things: RouteStore.replace(current, updated), result: thing.id };
    });
    return { book, thing: requireThing(book, result) };
  }

  async stepAction(
    taskRootWorkspaceId: string,
    rawInput: StepActionInput,
  ): Promise<StepOutcome> {
    const input = stepActionInputSchema.parse(rawInput);
    const warnings: string[] = [];
    const { book, result } = await this.edit(taskRootWorkspaceId, async (current) => {
      const thing = requireThing(current, input.thingId);
      assertEditable(thing);
      const target = requireStep(thing, input.stepId);
      const now = new Date().toISOString();
      let step: Step = { ...target };
      let missingCriteria: AcceptanceCriterion[] = [];

      if (input.assignments) {
        step.assignments = buildAssignments(
          input.assignments,
          target.assignments,
          input.action === "start" ? "doing" : "todo",
        );
      }
      if (input.waitingOnUser !== undefined) step.waitingOnUser = input.waitingOnUser?.trim() || null;

      if (input.action === "start") {
        const behind = thing.steps.slice(0, thing.steps.findIndex((entry) => entry.id === target.id))
          .filter((entry) => entry.status !== "done");
        if (behind.length) {
          warnings.push(`前面还有 ${behind.length} 步没完成（${behind.map((entry) => entry.title).join("、")}）。步骤默认一条链，并行的活请放进分工。`);
        }
        step = {
          ...step,
          status: "doing",
          failureReason: null,
          startedAt: target.startedAt ?? now,
          doneAt: null,
        };
      } else if (input.action === "fail") {
        step = {
          ...step,
          status: "failed",
          failureReason: input.reason?.trim() || target.failureReason || "标记为失败",
          assignments: step.assignments.map((a) => (a.status === "doing" ? { ...a, status: "failed" as const } : a)),
        };
      } else if (input.action === "complete") {
        const summary = input.summary?.trim() ?? "";
        if (!summary) throw new Error("完成步骤需要一句话结论（summary）。");
        const results = new Map((input.criteriaResults ?? []).map((r) => [r.id, r]));
        for (const id of results.keys()) {
          if (!target.acceptanceCriteria.some((c) => c.id === id)) warnings.push(`步骤里没有验收点 "${id}"，已忽略。`);
        }
        const criteria = target.acceptanceCriteria.map((criterion) => {
          const res = results.get(criterion.id);
          if (!res) return criterion;
          return {
            ...criterion,
            passed: res.passed,
            evidence: res.evidence?.trim() || criterion.evidence,
            verifiedBy: "agent" as const,
            verifiedAt: now,
          };
        });
        const screenshots = input.screenshots
          ? await Promise.all(input.screenshots.map((shot) =>
              validateReportScreenshot(shot, new Set(criteria.map((c) => c.id)), warnings)))
          : (target.verification?.screenshots ?? []);
        const leftovers = input.leftovers !== undefined
          ? normalizeStringList(input.leftovers)
          : target.verification?.leftovers;
        const failedCriteria = criteria.filter((c) => results.get(c.id)?.passed === false);
        missingCriteria = criteria.filter((c) => !c.passed || !c.evidence?.trim());
        const verification = {
          summary,
          evidence: input.evidence?.trim() || null,
          screenshots,
          ...(leftovers !== undefined ? { leftovers } : {}),
        };
        step = { ...step, acceptanceCriteria: criteria, verification };
        if (failedCriteria.length) {
          step = {
            ...step,
            status: "failed",
            failureReason: `验收未通过：${failedCriteria.map((c) => c.text).join("；")}`,
          };
        } else if (!missingCriteria.length) {
          step = {
            ...step,
            status: "done",
            failureReason: null,
            startedAt: target.startedAt ?? now,
            doneAt: now,
            waitingOnUser: null,
            assignments: step.assignments.map((a) => ({ ...a, status: "done" as const })),
          };
        } else {
          step = { ...step, status: "doing", startedAt: target.startedAt ?? now };
        }
      }

      const updated: Thing = {
        ...thing,
        steps: thing.steps.map((entry) => (entry.id === target.id ? step : entry)),
        updatedAt: now,
      };
      return {
        things: RouteStore.replace(current, updated),
        result: { thingId: thing.id, stepId: step.id, missingCriteria, transitionedToDone: step.status === "done" && target.status !== "done" },
      };
    });
    const thing = requireThing(book, result.thingId);
    return {
      book,
      thing,
      step: requireStep(thing, result.stepId),
      transitionedToDone: result.transitionedToDone,
      missingCriteria: result.missingCriteria,
      warnings,
    };
  }

  async decide(taskRootWorkspaceId: string, rawInput: DecideInput): Promise<{ book: RouteBook; thing: Thing }> {
    const input = decideInputSchema.parse(rawInput);
    const { book, result } = await this.edit(taskRootWorkspaceId, (current) => {
      const thing = requireThing(current, input.thingId);
      if (input.stepId) requireStep(thing, input.stepId);
      const now = new Date().toISOString();
      const updated: Thing = {
        ...thing,
        decisions: [...thing.decisions, { at: now, text: stripDecisionPrefix(input.text), stepId: input.stepId ?? null }],
        updatedAt: now,
      };
      return { things: RouteStore.replace(current, updated), result: thing.id };
    });
    return { book, thing: requireThing(book, result) };
  }

  async closeThing(
    taskRootWorkspaceId: string,
    input: Pick<CloseThingInput, "thingId" | "reopen" | "reason" | "supersededBy">,
  ): Promise<{ book: RouteBook; thing: Thing }> {
    const { book } = await this.edit(taskRootWorkspaceId, (current) => {
      const thing = requireThing(current, input.thingId);
      const now = new Date().toISOString();
      if (input.reopen) {
        if (!isThingClosed(thing)) return { things: current.things, result: null };
        const reopened: Thing = { ...thing, closedAt: null, closeReason: null, supersededBy: null, updatedAt: now };
        const focus = current.things.find((entry) => entry.id === current.focusThingId);
        return {
          things: RouteStore.replace(current, reopened),
          focusThingId: !focus || isThingClosed(focus) ? thing.id : current.focusThingId,
          result: null,
        };
      }
      if (!input.reason) throw new Error("收起一件事需要说明原因（reason）：superseded / dropped / paused。");
      if (isThingAccepted(thing)) throw new Error(`事「${thing.title}」已经验收，无需再收起。`);
      if (input.supersededBy) requireThing(current, input.supersededBy);
      const closed: Thing = {
        ...thing,
        closedAt: thing.closedAt ?? now,
        closeReason: input.reason as ThingCloseReason,
        supersededBy: input.reason === "superseded" ? (input.supersededBy ?? thing.supersededBy ?? null) : null,
        updatedAt: now,
      };
      const things = RouteStore.replace(current, closed);
      let focus = current.focusThingId ?? null;
      if (focus === thing.id) {
        const live = things.filter((entry) => !isThingClosed(entry));
        focus = (live.find((entry) => !isThingAccepted(entry)) ?? live[0] ?? closed).id;
      }
      return { things, focusThingId: focus, result: null };
    });
    return { book, thing: requireThing(book, input.thingId) };
  }

  async submitReview(
    taskRootWorkspaceId: string,
    input: SubmitThingReviewInput,
    reviewAgentId?: string,
  ): Promise<{ book: RouteBook; thing: Thing; gaps: ReviewGap[]; warnings: string[] }> {
    const warnings: string[] = [];
    const gaps: ReviewGap[] = [];
    const { book, result } = await this.edit(taskRootWorkspaceId, async (current) => {
      const thing = requireThing(current, input.thingId);
      assertEditable(thing);
      if (isThingClosed(thing)) throw new Error(`事「${thing.title}」已被收起，请先用 task_map_close 恢复。`);

      if (!thing.goal.trim() || !thing.acceptanceCriteria.length) {
        gaps.push({ code: "goal", message: "请补全目标意图（goal）和至少一条验收标准。" });
      }
      for (const step of thing.steps) {
        if (step.status !== "done") {
          gaps.push({ code: "unfinished_path", nodeId: step.id, message: `尚未完成的步骤：${step.title}（${step.status}）` });
        }
      }

      // Each submission must stand on its own; never reuse evidence from an earlier review.
      const byId = new Map<string, SubmitThingReviewInput["criteriaResults"][number]>();
      const expectedIds = new Set(thing.acceptanceCriteria.map((c) => c.id));
      for (const res of input.criteriaResults ?? []) {
        if (!expectedIds.has(res.id) || byId.has(res.id)) {
          gaps.push({ code: "invalid_result", criterionId: res.id, message: `未知或重复的验收项：${res.id}` });
        }
        byId.set(res.id, res);
      }
      const now = new Date().toISOString();
      const criteria = thing.acceptanceCriteria.map((criterion): AcceptanceCriterion => {
        const res = byId.get(criterion.id);
        const evidence = res?.evidence?.trim() || null;
        const auto = criterion.kind === "auto";
        const passed = auto && res?.passed === true;
        if (auto && (!passed || !evidence)) {
          gaps.push({ code: "auto", criterionId: criterion.id, message: `自动验收项未通过或缺少证据（evidence）：${criterion.text}` });
        } else if (!auto && !evidence) {
          gaps.push({ code: "manual", criterionId: criterion.id, message: `人工验收项缺少评审证据（evidence）：${criterion.text}` });
        }
        return { ...criterion, passed, evidence, verifiedBy: passed ? "agent" : null, verifiedAt: passed ? now : null };
      });

      const summary = input.report?.summary?.trim() ?? "";
      if (!summary) gaps.push({ code: "summary", message: "验收报告摘要（report.summary）不能为空。" });
      const screenshots: AcceptanceReport["screenshots"] = [];
      for (const shot of input.report?.screenshots ?? []) {
        try {
          screenshots.push(await validateReportScreenshot(shot, expectedIds, warnings));
        } catch (error) {
          gaps.push({ code: "screenshot", message: error instanceof Error ? error.message : String(error) });
        }
      }
      if (gaps.length) return { things: current.things, result: thing.id };

      const leftovers = input.report?.leftovers !== undefined ? normalizeStringList(input.report.leftovers) : undefined;
      const submitted: Thing = {
        ...thing,
        reviewStatus: "pending",
        reviewId: randomUUID(),
        reviewAgentId: reviewAgentId ?? null,
        rejectionImagePaths: [],
        acceptanceCriteria: criteria,
        verificationSummary: summary,
        report: { summary, screenshots, ...(leftovers !== undefined ? { leftovers } : {}) },
        failureReason: null,
        updatedAt: now,
      };
      return { things: RouteStore.replace(current, submitted), result: thing.id };
    });
    return { book, thing: requireThing(book, result), gaps, warnings };
  }

  /** User-side checkbox on a thing's goal criteria (`nodeId` = "goal") or a step's own criteria. */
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
  ): Promise<RouteBook> {
    const { book } = await this.edit(taskRootWorkspaceId, (current) => {
      const thing = requireThing(current, input.deliveryId);
      assertEditable(thing);
      const now = new Date().toISOString();
      const isGoal = input.nodeId === PROJECTED_GOAL_ID;
      const step = isGoal ? undefined : requireStep(thing, input.nodeId);
      const criteria = isGoal ? thing.acceptanceCriteria : step!.acceptanceCriteria;
      const criterion = criteria.find((c) => c.id === input.criterionId);
      if (!criterion) throw new Error(`未找到验收标准 "${input.criterionId}"。`);
      if (isGoal && criterion.kind === "auto") {
        throw new Error("目标的自动验收项必须由 task_map_submit_review 提交验证结果及证据。");
      }
      if (input.reviewId || (isGoal && thing.reviewStatus === "pending")) assertCurrentReview(thing, input.reviewId);

      const nextCriteria = criteria.map((c) => {
        if (c.id !== input.criterionId) return c;
        if (!input.passed) return { ...c, passed: false, verifiedBy: null, verifiedAt: null };
        return {
          ...c,
          passed: true,
          evidence: isGoal ? c.evidence : input.evidence?.trim() || c.evidence || "用户验收确认通过",
          verifiedBy: "user" as const,
          verifiedAt: now,
        };
      });
      if (isGoal) {
        return { things: RouteStore.replace(current, { ...thing, acceptanceCriteria: nextCriteria, updatedAt: now }), result: null };
      }
      const allPassed = nextCriteria.length > 0 && nextCriteria.every((c) => c.passed && c.evidence?.trim());
      const status = allPassed ? "done" as const : step!.status === "done" ? "doing" as const : step!.status;
      const nextStep: Step = {
        ...step!,
        acceptanceCriteria: nextCriteria,
        status,
        doneAt: status === "done" ? (step!.doneAt ?? now) : null,
      };
      return {
        things: RouteStore.replace(current, {
          ...thing,
          steps: thing.steps.map((entry) => (entry.id === step!.id ? nextStep : entry)),
          updatedAt: now,
        }),
        result: null,
      };
    });
    return book;
  }

  async reviewThing(
    taskRootWorkspaceId: string,
    input: {
      thingId?: string;
      reviewId: string;
      approved: boolean;
      comment?: string | null;
      images?: ReviewImage[];
    },
  ): Promise<RouteBook> {
    return this.enqueue(taskRootWorkspaceId, async () => {
      const current = await this.getBook(taskRootWorkspaceId);
      const thing = requireThing(current, input.thingId);
      if (thing.reviewStatus !== "pending") {
        throw new Error("只能验收当前待验收的事（pending）；已验收的不能退回。");
      }
      assertCurrentReview(thing, input.reviewId);
      const now = new Date().toISOString();
      const comment = input.comment?.trim() || null;
      const save = (next: Thing) =>
        this.commit(current, { things: RouteStore.replace(current, next), result: null }).then((saved) => saved.book);

      if (input.approved) {
        if (input.images?.length) throw new Error("验收通过时不能附带打回图片。");
        const invalidAuto = thing.acceptanceCriteria.filter((c) => c.kind === "auto" && (!c.passed || !c.evidence?.trim()));
        if (invalidAuto.length) {
          throw new Error(`自动验收项未通过或缺少证据（evidence）：${invalidAuto.map((c) => c.text).join("；")}`);
        }
        return save({
          ...thing,
          reviewStatus: "accepted",
          acceptedAt: now,
          acceptanceCriteria: thing.acceptanceCriteria.map((c) =>
            c.kind !== "manual" ? c : { ...c, passed: true, verifiedBy: "user" as const, verifiedAt: now }),
          verificationSummary: comment || thing.verificationSummary || "用户最终验收通过",
          failureReason: null,
          updatedAt: now,
        });
      }
      // Attachments are kept only when the matching rejection commits with them.
      return withReviewAttachments(this.attachmentDir, input.images ?? [], (paths) => save({
        ...thing,
        reviewStatus: "rejected",
        rejectionImagePaths: paths,
        failureReason: [comment || "用户打回修改", ...paths].join("\n"),
        updatedAt: now,
      }));
    });
  }
}
