import { redact } from "./memory-redaction";
import { createHash } from "node:crypto";
import type { PaseoWorkspace } from "@getpaseo/client";
import { isTaskArchive, linkedTaskCopies, memoryProject, taskSectionPage, taskSections, TASK_MEMORY_NAME, type MemoryStore } from "./memory-store";
import type { RouteStore } from "./route-store";
import { isSecretaryRootWorkspace } from "./secretary-directory";
import type { ReflowEvent, TaskReflow } from "./task-reflow";

const unknown = "待核";
export function memoryProjectKey(id: string) {
  return createHash("sha256").update(id).digest("hex").slice(0, 24);
}
type Query = {
  view: "index" | "overview" | "source" | "preview";
  projectId?: string;
  projectKey?: string;
  keyword?: string;
  section?: "knowledge" | "history";
  preferredProjectId?: string;
  workspaceId?: string;
  sourceId?: string;
  offset?: number;
};
type Source = {
  workspaceId?: string;
  projectId?: string;
  kind: string;
  title: string;
  stage: string;
  body: string;
  thingId?: string;
  leaderId?: string;
  at?: string;
  nearby?: ReflowEvent["nearby"];
  supersededBy?: string;
  supersedes?: string;
  reviewId?: string;
  historical?: boolean;
};

export function browseText(text: string) {
  return redact(text)
    .replace(/(?:file:\/\/|~?\/(?:Users|home|private|tmp|var|etc|Volumes|mnt)\/|[A-Za-z]:\\)[^\s"'，；）]+/gi, "[路径已隐藏]")
    .replace(/^<!-- (?:project:[^\n]+|sync:[^\n]+|\/sync|task:[^\n]+|\/task) -->\r?$/gm, "").trim();
}

// Search and paginate the exact same plain text the drawer renders. Never
// send attachment paths, arbitrary event fields or executable Markdown to the UI.
function browseBody(source: Source) {
  if (source.kind.endsWith(".md") || source.kind === "workspace") return browseText(source.body);
  const record = JSON.parse(source.body);
  const lines: string[] = [];
  const add = (label: string, value: unknown) => {
    if (typeof value !== "string" || !value.trim()) return;
    lines.push((label ? label + "　" : "") + browseText(value));
  };
  const list = (label: string, value: unknown) => {
    if (Array.isArray(value)) for (const item of value) add(label, item);
  };
  switch (source.kind) {
    case "decided":
      add("", record.text);
      add("理由", record.reason || unknown);
      add("步骤", record.stepId || unknown);
      break;
    case "decision":
    case "route":
      add("目标", record.goal);
      add("方案", record.method);
      add("概况", record.summary);
      add("报告", record.report);
      add("验收", record.verification);
      list("标准", record.acceptanceCriteria);
      list("步骤", record.paths);
      for (const criterion of record.criteria ?? []) {
        add("标准", criterion.text);
        add("证据", criterion.evidence);
      }
      if (Array.isArray(record.context)) {
        for (const message of record.context) add("邻近消息", message?.text);
      }
      break;
    case "submitted":
    case "review":
      if (Number.isInteger(record.round)) lines.push("第 " + record.round + " 轮");
      add("报告", record.summary);
      add("意见", record.comment);
      list("证据", record.evidence);
      break;
    case "close":
      add("收尾", record.lastReport);
      if (Array.isArray(record.deliveries)) for (const item of record.deliveries) {
        add("事项", item?.title);
        add("事项标识", item?.id);
        add("验收单", item?.reviewId);
        add("概况", item?.summary);
        list("待办", item?.outstanding);
      }
  }
  return lines.join("\n\n") || browseText(source.title || unknown);
}

function markerProject(content: string) {
  const marker = memoryProject(content);
  return marker === null ? unknown : marker;
}

// Scrub text before serialization and pagination. Applying regular expressions to
// serialized JSON can remove field delimiters or expose secrets across pages.
function evidence(value: object) {
  return JSON.stringify(value, (_, field) => typeof field === "string" ? redact(field) : field);
}

function eventSource(e: ReflowEvent): Source {
  const base = {
    projectId: e.projectId, historical: e.historical, workspaceId: e.workspaceId, thingId: e.deliveryId ?? undefined, leaderId: e.leaderId,
    at: e.sourceAt ?? e.at, nearby: e.nearby, reviewId: e.reviewId, kind: e.type,
  };
  switch (e.type) {
    case "decision":
      return { ...base, title: e.content.title || e.content.summary, stage: "设想", body: evidence(e.content) };
    case "decided":
      return { ...base, title: e.content.text, stage: "已定", supersedes: e.content.supersedesAt,
        body: evidence({ ...e.content, reason: e.content.reason || unknown }) };
    case "submitted":
      return { ...base, title: e.content.summary, stage: e.historical ? "历史提审" : "已提审，待验收", body: evidence(e.content) };
    case "review": {
      const { imagePaths, ...verdict } = e.content;
      return { ...base, title: verdict.comment || (verdict.approved === true ? "通过" : verdict.approved === false ? "打回" : unknown),
        stage: verdict.approved === true ? "实际交付" : verdict.approved === false ? "打回" : unknown, body: evidence(verdict) };
    }
    case "close":
      return { ...base, title: e.content.lastReport || "收尾", body: evidence(e.content),
        stage: e.content.reason === "all_approved" ? "实际交付" : e.content.reason === "archived" ? "归档" : unknown };
  }
}

// A disposable projection. Never resolve paths, agent IDs or workspace handles from model input.
export async function readProjectMemory(store: MemoryStore, routes: Pick<RouteStore, "getBook" | "archivedBook">,
  log: Pick<TaskReflow, "projectSources">, workspaces: PaseoWorkspace[], query: Query) {
  const [files, { events, references }] = await Promise.all([store.previewDocuments(), log.projectSources()]);
  const knowledgeOnly = query.section === "knowledge" && !query.keyword;
  const summaries = new Map<string, string>();
  const roots = workspaces.filter(isSecretaryRootWorkspace);
  const excluded = new Set(workspaces.filter(w => !isSecretaryRootWorkspace(w)).map(w => w.id));
  // Only the directory and archive hooks can authorize a book lookup.
  // Explicit section/event IDs are local to that source, never workspace aliases.
  const live = new Set(roots.map(w => w.id));
  const authorized = new Set(live);
  const projects = new Map<string, string>();
  const conflicts = new Set<string>();
  const bind = (id: string, projectId?: string) => {
    if (excluded.has(id)) return;
    authorized.add(id);
    if (!projectId?.trim() || projectId === unknown) return;
    if (projects.has(id) && projects.get(id) !== projectId) conflicts.add(id);
    projects.set(id, projectId);
  };
  const names = new Map<string, string>();
  const sources: Source[] = [];
  for (const w of roots) bind(w.id, w.projectId);
  for (const [id, ref] of references) {
    if (!ref.archive) continue;
    bind(id, ref.archive.projectId);
    if (ref.archive.conflict) conflicts.add(id);
  }
  for (const event of events) {
    if (excluded.has(event.workspaceId)) continue;
    if (event.type === "close" && event.content.reason === "archived") bind(event.workspaceId, event.projectId);
  }
  for (const id of conflicts) {
    excluded.add(id);
    projects.delete(id);
    authorized.delete(id);
  }
  // Resolve conflicts before publishing names, events or any generated document.
  // Per-record Markdown markers never establish authority for other files.
  const trustedProjects = new Set(projects.values());
  for (const w of roots) {
    if (excluded.has(w.id)) continue;
    if (w.projectId) names.set(w.projectId, w.projectCustomName || w.projectDisplayName || unknown);
    sources.push({ workspaceId: w.id, projectId: w.projectId, kind: "workspace", stage: "任务",
      title: w.title || w.name, body: redact(w.title || w.name || unknown) });
  }
  for (const event of events) {
    if (excluded.has(event.workspaceId)) continue;
    if (knowledgeOnly || query.view === "index" || query.view === "preview") {
      // Retain project membership even for orphaned legacy events without building their full evidence.
      sources.push({ projectId: event.projectId, workspaceId: event.workspaceId, kind: event.type,
        stage: "", title: "", body: "" });
    } else sources.push(eventSource(event));
  }
  // A rotated close event must not make an otherwise empty archived project disappear.
  for (const id of authorized) {
    if (!live.has(id) && !sources.some(s => s.workspaceId === id && s.kind === "close")) {
      sources.push({ workspaceId: id, kind: "workspace", title: id, stage: "归档", body: id });
    }
  }
  const links = linkedTaskCopies(files);
  const currentCopies = new Set(links.values());
  for (const file of files) {
    const taskFile = file.name === TASK_MEMORY_NAME || isTaskArchive(file.name);
    const sections = taskFile ? taskSections(file.content) : [];
    let rest = file.content;
    for (const section of sections.reverse()) {
      rest = rest.slice(0, section.start) + rest.slice(section.end);
      if (excluded.has(section.id) || links.has(section.raw)) continue;
      sources.push({ projectId: markerProject(section.raw), workspaceId: section.id, kind: file.name, title: section.raw.split(/\r?\n/).find(line => line.trim() && !line.trim().startsWith("<!--")) || section.id,
        stage: isTaskArchive(file.name) && !currentCopies.has(section.raw) ? "历史归档" : "任务摘要", body: redact(section.raw) });
    }
    if (!browseText(rest)) continue;
    const generated = /^(project|topic)-([a-f0-9]{16})(?:-(.+))?\.md$/.exec(file.name);
    let projectId = file.isIndex ? unknown : markerProject(rest);
    // Public fragments may describe an existing project but cannot create one.
    if (taskFile && (!projectId || !trustedProjects.has(projectId))) projectId = unknown;
    // Omit stale or inconsistent generated files entirely, including from global
    // search and direct source reads. A matching filename alone proves no binding.
    if (generated && (!projectId || !trustedProjects.has(projectId) ||
      memoryProjectKey(projectId).slice(0, 16) !== generated[2] ||
      memoryProject(rest.split(/\r?\n/, 1)[0]) !== projectId)) continue;
    const profile = generated?.[1] === "project" && !generated[3];
    const stage = file.isIndex ? "旧索引" : taskFile ? "公共记录"
      : !projectId || projectId === unknown ? "全局与待核" : profile ? "项目档案" : "专题";
    if (!taskFile) summaries.set(file.name, browseText(file.description));
    if (stage === "项目档案" && projectId && (!names.has(projectId) || names.get(projectId) === unknown)) {
      names.set(projectId, file.title.replace(/\s*·\s*项目档案$/, "") || unknown);
    }
    sources.push({ projectId, kind: file.name, title: taskFile ? file.name : file.title,
      stage, body: redact(rest) });
  }
  const projectOf = (s: Pick<Source, "projectId" | "workspaceId">) => s.projectId || (s.workspaceId && projects.get(s.workspaceId)) || unknown;
  const grouped = new Map<string, { tasks: Set<string>; topics: Set<string> }>();
  for (const source of sources) {
    const projectId = projectOf(source);
    const group = grouped.get(projectId) ?? { tasks: new Set<string>(), topics: new Set<string>() };
    if (source.workspaceId) group.tasks.add(source.workspaceId);
    else if (source.stage === "专题") group.topics.add(source.kind);
    grouped.set(projectId, group);
  }
  const offset = query.offset ?? 0;
  const page = <T>(rows: T[]) => ({ items: rows.slice(offset, offset + 24), nextOffset: rows.length > offset + 24 ? offset + 24 : null });
  if (query.view === "index" || query.view === "preview") {
    const groups = [...grouped].filter(([id]) => !query.preferredProjectId || id === query.preferredProjectId);
    if (query.view === "index") {
      groups.sort(([a], [b]) => Number(a === unknown) - Number(b === unknown));
    }
    return { readOnly: true, projectCount: groups.length - Number(groups.some(([id]) => id === unknown)), ...page(groups.map(([projectId, group]) => ({
      projectId, name: names.get(projectId) || unknown, tasks: group.tasks.size, topics: [...group.topics],
      ...(query.view === "preview" ? { workspaceIds: [...group.tasks], action: projectId === unknown ? unknown : "关联" } : {}),
    }))) };
  }
  const projectId = query.projectKey
    ? [...grouped.keys()].find(id => memoryProjectKey(id) === query.projectKey) : query.projectId;
  if (!projectId) throw new Error("请先按索引选择项目");
  const matches = (s: Pick<Source, "projectId" | "workspaceId">) => projectOf(s) === projectId && (!query.workspaceId || s.workspaceId === query.workspaceId);
  const selected = sources.filter(s => matches(s) && (query.keyword ||
    (knowledgeOnly ? !s.workspaceId : query.section !== "history" || !!s.workspaceId)));
  for (const id of knowledgeOnly ? [] : authorized) {
    if (!matches({ workspaceId: id })) continue;
    const book = live.has(id) && !query.projectKey ? await routes.getBook(id) : await routes.archivedBook(id);
    if (!book || book.taskRootWorkspaceId !== id) continue;
    const messages = references.get(id)?.messages;
    for (const thing of book.things) {
      const base = { workspaceId: id, thingId: thing.id };
      selected.push({ ...base, kind: "route", title: thing.title, at: thing.acceptedAt || thing.updatedAt,
        leaderId: thing.reviewAgentId ?? undefined, reviewId: thing.reviewId ?? undefined, supersededBy: thing.supersededBy ?? undefined,
        stage: thing.reviewStatus === "accepted" ? "实际交付" : thing.reviewStatus === "pending" ? "已提审，待验收"
          : thing.reviewStatus === "rejected" ? "打回" : "设想",
        body: evidence({ goal: thing.goal, method: thing.method, summary: thing.summary,
          report: thing.report?.summary, verification: thing.verificationSummary, reviewId: thing.reviewId,
          criteria: thing.acceptanceCriteria.map(({ text, passed, evidence }) => ({ text, passed, evidence })) }) });
      for (const decision of thing.decisions) {
        const index = selected.findIndex(s => s.kind === "decided" && s.workspaceId === id &&
          s.thingId === thing.id && s.at === decision.at);
        const event = selected[index];
        const nearby = messages?.find(m => m.thingId === thing.id && m.at === decision.at)?.nearby ?? event?.nearby;
        const source = { ...base, kind: "decided", stage: "已定", title: decision.text, at: decision.at,
          leaderId: decision.leaderId ?? event?.leaderId, nearby, supersedes: decision.supersedesAt,
          body: evidence({ at: decision.at, text: decision.text, stepId: decision.stepId ?? unknown,
            reason: decision.reason || unknown, supersedesAt: decision.supersedesAt, leaderId: decision.leaderId ?? event?.leaderId ?? unknown }) };
        if (event) selected[index] = source;
        else selected.push(source);
      }
    }
  }
  const replacements = new Map<string, string>();
  for (const item of selected) {
    if (item.kind === "decided" && item.supersedes && item.at) {
      replacements.set(JSON.stringify([item.workspaceId, item.thingId, item.supersedes]), item.at);
    }
  }
  const rank = (s: Source) => s.workspaceId ? 3 : s.stage === "项目档案" ? 0 : s.stage === "专题" ? 1 : 2;
  if (query.projectKey) selected.sort((a, b) => rank(a) - rank(b));
  const rows = new Map<string, object>();
  const exact = new Map<string, object>();
  const keyword = query.keyword?.trim().toLowerCase();
  for (const s of selected) {
    const replacement = s.kind === "decided"
      ? replacements.get(JSON.stringify([s.workspaceId, s.thingId, s.at])) : undefined;
    const { body, ...meta } = s;
    const sourceId = createHash("sha256").update(JSON.stringify([projectId, s])).digest("hex").slice(0, 24);
    if (query.view === "source" && sourceId !== query.sourceId) continue;
    // Scope first, then search the complete sanitized record before slicing either page.
    const text = query.projectKey && (keyword || query.view === "source") ? browseBody(s) : body;
    const title = query.projectKey ? browseText(s.title || unknown) : redact(s.title || unknown);
    const hit = keyword ? text.toLowerCase().indexOf(keyword) : -1;
    const identifier = keyword && [sourceId, s.workspaceId, s.thingId, s.reviewId, s.leaderId, s.at,
      ...(Array.isArray(s.nearby) ? s.nearby.flatMap(m => [m?.messageId, m?.turnId]) : [])]
      .some(id => typeof id === "string" && browseText(id).toLowerCase() === keyword);
    if (keyword && !identifier && hit < 0 && !title.toLowerCase().includes(keyword)) continue;
    const start = Math.max(0, hit - 42);
    const matchOffset = start && /[\uDC00-\uDFFF]/.test(text[start]) ? start - 1 : start;
    const row = { ...meta, projectId, sourceId, title: title.slice(0, 120),
      ...(query.projectKey && summaries.has(s.kind) ? { snippet: summaries.get(s.kind) } : {}),
      ...(hit >= 0 ? { matchOffset, snippet: text.slice(matchOffset, hit + keyword!.length + 55).replace(/\s+/g, " ") } : {}),
      workspaceId: s.workspaceId || unknown,
      thingId: s.thingId || unknown, leaderId: s.leaderId || unknown, at: s.at || unknown,
      nearby: s.nearby?.length ? s.nearby : unknown, supersededBy: replacement || s.supersededBy };
    if (query.view === "source" && sourceId === query.sourceId) {
      const { content, nextOffset } = taskSectionPage(text, undefined, offset);
      return { ...row, content, nextOffset };
    }
    if (keyword === sourceId) return page([row]);
    (identifier ? exact : rows).set(sourceId, row);
  }
  if (query.view === "source") throw new Error("出处不存在或已变化");
  return page([...exact.values(), ...rows.values()]);
}
