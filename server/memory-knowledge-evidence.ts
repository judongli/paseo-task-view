import type { PaseoWorkspace } from "@getpaseo/client";
import { stripDecisionPrefix } from "../shared/route-contracts";
import { isTaskArchive, memoryProject, proseLines, taskSections, TASK_MEMORY_NAME, type MemoryStore } from "./memory-store";
import { browseText } from "./project-memory";
import type { RouteStore } from "./route-store";
import { isSecretaryRootWorkspace } from "./secretary-directory";
import type { ReflowEvent, TaskReflow } from "./task-reflow";

export type Inputs = {
  store: MemoryStore;
  routes: Pick<RouteStore, "getBook" | "archivedBook">;
  log: Pick<TaskReflow, "projectSources">;
  workspaces: PaseoWorkspace[];
};
export type Documents = Awaited<ReturnType<MemoryStore["previewDocuments"]>>;
export type Fact = {
  kind: "决定" | "通过" | "打回" | "提审" | "撤回";
  scope: string;
  text: string;
  reason: string;
  workspace: string;
  thing: string;
  at: string;
  review: string;
  replaces: string;
  historical: boolean;
  locator: string;
};
export type Project = {
  name: string;
  authorized: Set<string>;
  goals: Set<string>;
  context: Set<string>;
  facts: Fact[];
  failed: boolean;
};

// Clean before clipping or splitting. Keep prose inert even in a Markdown renderer.
export function clean(value: unknown, limit = 190) {
  if (typeof value !== "string") return "";
  const text = browseText(value)
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:om|ou|oc|on)_[a-f0-9]{20,}/gi, "[已隐藏]")
    .replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+\.[a-z]+/gi, "[已隐藏]")
    .replace(/(?:^|\s)(?:~?\/|\.\.\/)[^\s，；]+/g, " [路径已隐藏]")
    .replace(/[<>｜|`\\*\[\]\u200b-\u200f\u202a-\u202e]/g, " ")
    .replace(/[\s\p{Cc}]+/gu, " ").trim();
  return text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

function useful(text: string) {
  return text.length > 1 && !/^(?:无|无内容|未命名|待核|待定|完成|通过|已完成|同意|好的|ok|done|test|untitled|新任务)[。.!！]*$/i.test(text);
}

function add(set: Set<string>, value: unknown) {
  const text = clean(value, 110);
  if (useful(text)) set.add(text);
}

function collectTask(project: Project, workspace: string, events: ReflowEvent[],
  messages: { thingId: string; at: string; nearby: ReflowEvent["nearby"] }[],
  book: Awaited<ReturnType<RouteStore["archivedBook"]>>) {
  const things = new Map(book?.things.map(t => [t.id, t]));
  const scopes = new Map<string, string>();
  for (const e of events) {
    if (e.type === "decision" && e.deliveryId) {
      scopes.set(e.deliveryId, clean(e.content.title, 75));
      if (!things.has(e.deliveryId)) add(project.goals, e.content.goal || e.content.title);
    }
    if (e.type === "close") for (const d of e.content.deliveries ?? []) {
      scopes.set(d.id, clean(d.title, 75));
      if (!things.has(d.id)) add(project.context, d.title);
    }
  }
  for (const t of things.values()) {
    scopes.set(t.id, clean(t.title, 75));
    if (!t.supersededBy) add(project.goals, t.goal || t.title);
  }

  function record(id: string, kind: Fact["kind"], at: string, value: unknown,
    reason?: unknown, review?: unknown, replaces?: unknown, historical = false, leader?: string, origin?: ReflowEvent) {
    const scope = scopes.get(id) || "";
    const text = clean(value, kind === "决定" ? 420 : 200);
    if (!text && !scope && kind !== "撤回") return;
    const event = origin ?? events.find(e => e.deliveryId === id && (kind === "决定"
      ? e.type === "decided" && (e.content.at || e.sourceAt || e.at) === at
      : e.type === "review" && review && e.reviewId === review));
    const nearby = (kind === "决定" ? messages.find(m => m.thingId === id && m.at === at)?.nearby : undefined) ?? event?.nearby;
    const pointer = nearby?.findLast(m => m.messageId || m.turnId || m.seq != null || m.timestamp);
    const actor = leader || event?.leaderId;
    const locator = [
      actor && "Leader " + clean(actor),
      pointer?.messageId && "消息 " + clean(pointer.messageId),
      pointer?.turnId && "轮次 " + clean(pointer.turnId),
      pointer?.seq != null && "序号 " + clean(String(pointer.seq)),
      pointer?.epoch && "epoch " + clean(pointer.epoch),
      pointer?.timestamp && "时间 " + clean(pointer.timestamp),
    ].filter(Boolean).join(" ");
    project.facts.push({ workspace: clean(workspace), thing: clean(id), kind, at: clean(at),
      scope, locator, text: text || scope, reason: clean(reason, 150), review: clean(review),
      replaces: clean(replaces), historical });
  }
  for (const e of events) {
    const id = e.deliveryId;
    const at = e.sourceAt || e.at;
    if (e.type === "close") {
      for (const d of e.content.deliveries ?? []) {
        if (things.has(d.id) && !d.supersededBy) continue;
        if (d.supersededBy) {
          record(d.id, "撤回", at, d.title, "已由 " + d.supersededBy + " 替代", d.reviewId, "", e.historical, d.leaderId, e);
          continue;
        }
        if (e.content.reason !== "all_approved" && !d.acceptedAt) continue;
        record(d.id, "通过", d.acceptedAt || at, d.summary || d.title, "", d.reviewId, "", e.historical, d.leaderId, e);
      }
    }
    if (!id) continue;
    const current = things.get(id);
    if (e.type === "decided") {
      const d = e.content;
      record(id, "决定", d.at || at, stripDecisionPrefix(d.text), d.reason, "", d.supersedesAt, e.historical, d.leaderId, e);
    }
    if (e.type === "review" || e.type === "submitted") {
      // A review may have arrived after a newer submission. A matching book
      // verdict is emitted below with the actual result and passed criteria.
      if (current && current.reviewId && e.reviewId === current.reviewId &&
          (e.type === "submitted" || current.reviewStatus === (e.content.approved ? "accepted" : "rejected"))) continue;
      if (e.type === "review" && typeof e.content.approved !== "boolean") continue;
      const kind = e.type === "submitted" ? "提审" : e.content.approved ? "通过" : "打回";
      record(id, kind, at, e.type === "submitted" ? e.content.summary : e.content.comment,
        "", e.reviewId, "", !!current || e.historical, e.leaderId, e);
    }
  }
  for (const t of things.values()) {
    for (const d of t.decisions) record(t.id, "决定", d.at, stripDecisionPrefix(d.text), d.reason, "", d.supersedesAt, false, d.leaderId);
    if (t.supersededBy) record(t.id, "撤回", t.updatedAt, t.title, "已由 " + t.supersededBy + " 替代");
    else if (t.reviewStatus === "accepted") {
      const criteria = t.acceptanceCriteria.filter(c => c.passed === true).map(c => c.text);
      const comment = events.find(e => e.type === "review" && e.content.approved === true &&
        e.deliveryId === t.id && e.reviewId && e.reviewId === t.reviewId);
      const verdict = comment?.type === "review" ? comment.content.comment : "";
      record(t.id, "通过", t.acceptedAt || t.updatedAt,
        t.verificationSummary || t.report?.summary || criteria.join("；") || t.summary || t.goal || t.title,
        [verdict, ...criteria].filter(Boolean).join("；"), t.reviewId, "", false, t.reviewAgentId ?? undefined);
    } else if (t.reviewStatus === "pending" || t.reviewStatus === "rejected") {
      record(t.id, t.reviewStatus === "pending" ? "提审" : "打回", t.updatedAt,
        t.reviewStatus === "pending" ? t.title : t.failureReason || t.title, "", t.reviewId, "", false, t.reviewAgentId ?? undefined);
    }
  }
}

export async function collectProjects({ routes, log, workspaces }: Inputs, files: Documents, errors: string[]) {
  const { references, events } = await log.projectSources();
  const excluded = new Set(workspaces.filter(w => !isSecretaryRootWorkspace(w)).map(w => w.id));
  const bindings = new Map<string, string>();
  const roots = new Map(workspaces.filter(isSecretaryRootWorkspace).map(w => [w.id, w]));
  function bind(id: string, pid?: string) {
    if (!pid || !pid.trim() || pid === "待核" || excluded.has(id)) return;
    if (bindings.has(id) && bindings.get(id) !== pid) excluded.add(id);
    else bindings.set(id, pid);
  }
  for (const w of workspaces) bind(w.id, w.projectId);
  for (const [id, ref] of references) {
    if (ref.archive?.conflict) excluded.add(id);
    else bind(id, ref.archive?.projectId);
  }
  const groups = new Map<string, ReflowEvent[]>();
  for (const e of events) {
    if (e.type === "close" && e.content.reason === "archived") bind(e.workspaceId, e.projectId);
    const list = groups.get(e.workspaceId) ?? [];
    list.push(e);
    groups.set(e.workspaceId, list);
  }
  const projects = new Map<string, Project>();
  const projectFor = (pid: string) => {
    const project: Project = projects.get(pid) ?? { name: "", authorized: new Set(), context: new Set(), goals: new Set(), facts: [], failed: false };
    projects.set(pid, project);
    return project;
  };
  // Include previously published projects for revocation even when the last
  // root has moved. A file marker never grants authority to read a book.
  for (const file of files) {
    if (!workspaces.length && !bindings.size && !excluded.size) break;
    if (!/^project-[a-f0-9]{16}\.md$/.test(file.name) || !file.content.includes("<!-- sync:")) continue;
    const pid = memoryProject(file.content);
    if (pid) projectFor(pid);
  }
  const authorized = [...bindings].filter(([id]) => !excluded.has(id)).sort(([a], [b]) => a.localeCompare(b));
  // Bound open descriptors while overlapping independent filesystem reads.
  for (let offset = 0; offset < authorized.length; offset += 8) {
    const batch = authorized.slice(offset, offset + 8);
    const books = await Promise.allSettled(batch.map(async ([id]) => routes.archivedBook(id)));
    for (const [i, [id, pid]] of batch.entries()) {
      const project = projectFor(pid);
      project.authorized.add(id);
      const root = roots.get(id);
      project.name ||= clean(root?.projectCustomName || root?.projectDisplayName, 70);
      add(project.context, root?.title || root?.name);
      try {
        // archivedBook is the no-follow, non-initializing reader for both live and cold books.
        const result = books[i];
        if (result.status === "rejected") throw new Error();
        const book = result.value;
        if (book && book.taskRootWorkspaceId !== id) throw new Error();
        collectTask(project, id, (groups.get(id) ?? []).filter(e => !e.projectId || e.projectId === pid), references.get(id)?.messages ?? [], book);
      } catch {
        project.failed = true;
        errors.push("任务证据读取失败，已跳过所属项目");
      }
    }
  }
  // Notes can supply background but cannot authorize a lookup or certify delivery.
  for (const file of files) {
    if (file.name !== TASK_MEMORY_NAME && !isTaskArchive(file.name)) continue;
    for (const { id, raw } of taskSections(file.content)) {
      const pid = bindings.get(id);
      const marker = memoryProject(raw);
      if (!pid || excluded.has(id) || (marker !== undefined && marker !== pid)) continue;
      const lines = browseText(raw).split(/\r?\n/);
      for (const i of proseLines(lines)) {
        const line = lines[i].replace(/^[#*>\s-]+/, "");
        if (!line || line.startsWith("<!--")) continue;
        if (/^(?:背景|目标|需求|约束|经验|教训|历史|问题|原因|约定|决定|已定)[：:]/.test(line) || i === 0) {
          add(projects.get(pid)!.context, "历史记录（" + clean(id) + "）" + line);
          break;
        }
      }
    }
  }
  return projects;
}
