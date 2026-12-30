import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { PaseoAgent, PaseoApi, PaseoWorkspace } from "@getpaseo/client";
import {
  officeAcceptanceCommitInputSchema, officeAcceptancePreviewInputSchema,
  type OfficeAcceptanceAction as Action, type OfficeAcceptanceItem as Item,
  type OfficeAcceptanceReceipt as Receipt, type OfficeAcceptanceRef as Ref,
} from "../shared/office-acceptance";
import { isThingOpen, thingSchema, type RouteBook, type Thing } from "../shared/route-contracts";
import { readTaskBucketFromMetadata } from "../shared/secretary-contracts";
import { approvalBlockers, type RouteStore } from "./route-store";
import { isSecretaryRootWorkspace, listSecretaryAgents, listSecretaryWorkspaces } from "./secretary-directory";
import { buildReviewFeedbackMessage, reviewRecipient } from "./review-attachments";

class Stale extends Error {}
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);
const root = (ws: PaseoWorkspace) => !ws.internal && !ws.archivingAt &&
  !("archivedAt" in ws && ws.archivedAt) && isSecretaryRootWorkspace(ws);
const key = (r: Ref) => JSON.stringify([r.workspaceId, r.thingId]);
const eligible = (t: Thing) => isThingOpen(t) && !t.supersededBy && !t.acceptedAt && (t.reviewStatus === "pending" ||
  t.steps.some(s => s.acceptanceCriteria.some(c => c.kind === "manual")));

async function imageDigest(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    if (!info.isFile() || !info.size || info.size > 12 * 1024 * 1024) throw new Error("截图不可读");
    return createHash("sha256").update(await file.readFile()).digest("hex");
  } finally {
    await file.close();
  }
}

// Hash only this delivery. A sibling commit in the same batch changes the book revision.
async function snapshot(ws: PaseoWorkspace, agents: PaseoAgent[], thing: Thing) {
  const leaderId = reviewRecipient(agents, ws.id, thing.reviewAgentId) ?? null;
  const leaderName = agents.find(a => a.id === leaderId)?.title?.trim() || leaderId;
  const screenshots = [...(thing.reviewStatus === "none" ? [] : thing.report?.screenshots ?? []),
    ...thing.steps.flatMap(s => s.verification?.screenshots ?? [])];
  const digests = [];
  for (const shot of screenshots) digests.push(await imageDigest(shot.path).catch(() => null));
  const blockers = approvalBlockers(thing);
  if (digests.includes(null)) blockers.push("本版截图缺失或不可读");
  const version = createHash("sha256").update(JSON.stringify([
    ws.id, ws.projectId, readTaskBucketFromMetadata(ws.metadata), leaderId, thingSchema.parse(thing), digests,
  ])).digest("hex");
  const ref = { workspaceId: ws.id, thingId: thing.id, reviewId: thing.reviewId, version };
  return { ref, leaderId, leaderName, blockers };
}

function unique(book: RouteBook, id: string) {
  const matches = book.things.filter(t => t.id === id);
  if (matches.length !== 1) throw new Stale("事项不存在或编号不唯一");
  return matches[0]!;
}

function manual(thing: Thing, action: Extract<Action, { action: "manual" }>) {
  const steps = thing.steps.filter(s => s.id === action.nodeId);
  const goal = action.nodeId === "goal";
  if (goal ? steps.length || thing.reviewStatus !== "pending" : steps.length !== 1) {
    throw new Stale("无法定位当前人工验收阶段");
  }
  const criteria = (goal ? thing : steps[0]!).acceptanceCriteria.filter(c => c.id === action.criterionId);
  if (criteria.length !== 1 || criteria[0]!.kind !== "manual") throw new Stale("仅能确认指定的人工项");
  return criteria[0]!;
}

async function verify(book: RouteBook, paseo: PaseoApi, a: Action) {
  const { workspaceId, thingId, reviewId, version } = a.ref;
  const [ws, agents] = await Promise.all([paseo.workspaces.ref(workspaceId).refresh(), listSecretaryAgents(paseo)]);
  if (!ws || ws.id !== workspaceId || !root(ws) || book.taskRootWorkspaceId !== workspaceId) {
    throw new Stale("工作区已变化");
  }
  const thing = unique(book, thingId);
  if (!eligible(thing) || thing.reviewId !== reviewId ||
      (a.action !== "manual" && (!reviewId || thing.reviewStatus !== "pending"))) {
    throw new Stale("事项状态或提审版本已过期");
  }
  const current = await snapshot(ws, agents, thing);
  if (current.ref.version !== version) throw new Stale("负责人、事项或证据已变化，请重新查看");
  if (a.action === "manual") {
    const c = manual(thing, a);
    if (a.passed === (c.passed && c.verifiedBy === "user")) throw new Stale("人工项状态未变");
    if (a.passed && a.nodeId === "goal" && !c.evidence?.trim()) throw new Stale("人工项缺少本版证据");
  }
  if (a.action === "approve" && current.blockers.length) throw new Stale(current.blockers.join("；"));
  if (a.action === "reject" && !current.leaderId) throw new Stale("无法唯一确定提审 Leader，未打回");
  if (a.action === "supersede") {
    const r = a.replacement;
    const other = unique(book, r.thingId);
    if (r.workspaceId !== workspaceId || other === thing || other.closedAt || other.supersededBy ||
        other.reviewId !== r.reviewId || (await snapshot(ws, agents, other)).ref.version !== r.version) {
      throw new Stale("替代对象已失效或版本不匹配");
    }
  }
  return current.leaderId;
}

type Draft = { expires: number; actions: Action[]; result?: Promise<{ receipts: Receipt[] }> };
type After = (book: RouteBook, action: Action, paseo: PaseoApi) => Promise<void>;

export class OfficeAcceptance {
  private readonly drafts = new Map<string, Draft>();
  constructor(private readonly store: RouteStore, private readonly after: After, private readonly now = Date.now) {}

  async list(paseo: PaseoApi) {
    const warnings: string[] = [];
    const items: Item[] = [];
    const [workspaces, agents] = await Promise.all([listSecretaryWorkspaces(paseo), listSecretaryAgents(paseo)]);
    for (const ws of workspaces.filter(root)) {
      try {
        const book = await this.store.getBook(ws.id);
        if (book.taskRootWorkspaceId !== ws.id) throw new Error("进展图归属不匹配");
        if (!book.things.some(eligible)) continue;
        const rows = [];
        for (const thing of book.things.filter(t => !t.closedAt)) {
          unique(book, thing.id);
          rows.push({ thing, ...await snapshot(ws, agents, thing) });
        }
        for (const row of rows.filter(r => eligible(r.thing))) {
          // RouteStore keeps an earlier report for history after reopening a
          // step. Do not present it as evidence for the current phase.
          const thing = row.thing.reviewStatus === "none"
            ? { ...row.thing, report: null, verificationSummary: null } : row.thing;
          items.push({ ...row, thing, workspaceName: ws.title?.trim() || ws.name || ws.projectDisplayName || ws.id,
            replacements: rows.filter(r => r !== row && !r.thing.supersededBy)
              .map(r => ({ ref: r.ref, title: r.thing.title })) });
        }
      } catch (e) { warnings.push(ws.id + " " + errorText(e)); }
    }
    return { items, warnings };
  }

  preview(input: unknown) {
    const { actions } = officeAcceptancePreviewInputSchema.parse(input);
    const selected = new Set(actions.map(a => key(a.ref)));
    if (selected.size !== actions.length) throw new Error("每件事一次只能提交一个动作");
    for (const a of actions) {
      if (a.action === "supersede" && (selected.has(key(a.replacement)) || a.replacement.workspaceId !== a.ref.workspaceId)) {
        throw new Error("替代对象必须是同一工作区中未被本次修改的另一件事");
      }
    }
    const now = this.now();
    const previewId = randomUUID();
    const ttl = 10 * 60_000;
    const expires = now + ttl;
    setTimeout(() => this.drafts.delete(previewId), ttl).unref();
    this.drafts.set(previewId, { actions, expires });
    return { actions: structuredClone(actions), previewId, expiresAt: new Date(expires).toISOString() };
  }

  async commit(input: unknown, paseo: PaseoApi) {
    const { previewId } = officeAcceptanceCommitInputSchema.parse(input);
    const draft = this.drafts.get(previewId);
    if (!draft || this.now() >= draft.expires) throw new Error("验收清单无效或已过期，请重新预览");
    // Share in-flight work too. Never retry an ambiguous attachment send.
    draft.result ??= this.execute(draft, paseo);
    return structuredClone(await draft.result);
  }

  private async execute(draft: Draft, paseo: PaseoApi) {
    const receipts: Receipt[] = [];
    for (const action of draft.actions) {
      try { receipts.push(await this.apply(action, paseo, draft.expires)); }
      catch (e) {
        receipts.push({ ref: action.ref, status: e instanceof Stale ? "skipped" : "error",
          message: errorText(e), thing: null });
      }
    }
    return { receipts };
  }

  private async apply(a: Action, paseo: PaseoApi, expires: number): Promise<Receipt> {
    const { workspaceId, thingId, reviewId } = a.ref;
    let recipient: string | null = null;
    const check = async (book: RouteBook) => {
      recipient = await verify(book, paseo, a);
      if (this.now() >= expires) throw new Stale("清单已过期");
    };
    let book: RouteBook;
    if (a.action === "manual") {
      book = await this.store.toggleCriterion(workspaceId, { deliveryId: thingId, nodeId: a.nodeId,
        criterionId: a.criterionId, passed: a.passed, reviewId: reviewId ?? undefined }, check);
    } else if (a.action === "supersede") {
      ({ book } = await this.store.closeThing(workspaceId, { thingId, reason: "superseded",
        supersededBy: a.replacement.thingId }, { check, reason: a.reason }));
    } else {
      book = await this.store.reviewThing(workspaceId, { thingId, reviewId: reviewId!, approved: a.action === "approve",
        ...(a.action === "reject" && { comment: a.comment, images: a.images }) }, check);
    }
    const warnings: string[] = [];
    const saved = unique(book, thingId);
    try { await this.after(book, a, paseo); }
    catch { warnings.push("已写入，后续同步失败，请检查秘书跟进和任务记忆。"); }
    if (a.action === "reject" && recipient) {
      try {
        const leader = paseo.agents.ref(recipient);
        const agent = (await leader.refresh())?.agent;
        if (!agent || reviewRecipient([agent], workspaceId, recipient) !== recipient ||
            reviewRecipient(await listSecretaryAgents(paseo), workspaceId, saved.reviewAgentId) !== recipient ||
            unique(await this.store.getBook(workspaceId), thingId) !== saved) throw new Error("归属或版本已变更");
        await leader.send(buildReviewFeedbackMessage(saved), { activeTurnBehavior: "queue", messageId: reviewId!,
          ...(a.images?.length ? { images: a.images } : {}) });
      } catch { warnings.push("已打回并保存意见及附件，但未能确认 Leader 收到反馈，请检查提审对话。"); }
    }
    const latest = await this.store.archivedBook(workspaceId);
    if (!latest) throw new Error("已写入，回读失败，请刷新核对");
    const thing = unique(latest, thingId);
    if (JSON.stringify(thingSchema.parse(saved)) !== JSON.stringify(thing)) throw new Error("已写入，回读时事项已变化，请刷新核对");
    return { ref: a.ref, status: "applied", thing, message: a.action === "approve" ? "已验收完成" :
      a.action === "reject" ? "已打回" : a.action === "supersede" ? "已按替代收起，未通过" :
      a.passed ? "已确认人工项" : "已撤销人工项", ...(warnings.length && { warning: warnings.join("；") }) };
  }
}
