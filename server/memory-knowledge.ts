import { rule, domains, focus, mentions } from "./memory-knowledge-claims";
import { createHash } from "node:crypto";
import { MAX_MEMORY_FILE_BYTES, memoryProject } from "./memory-store";
import { clean, collectProjects, type Documents, type Fact, type Inputs, type Project } from "./memory-knowledge-evidence";
import { conclusion, leadFact, identity, mergeFacts, priorFacts, ranked, row, theme, topicBody } from "./memory-knowledge-topics";

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const marker = (pid: string) => "<!-- project:" + encodeURIComponent(pid) + " -->\n";

function document(pid: string, name: string, body: string) {
  const text = marker(pid) + body;
  return text + "<!-- sync:" + digest(name + "\n" + text) + " -->\n";
}

function managedBody(file: Documents[number], pid: string) {
  const { name, content } = file;
  const end = /^<!-- sync:[0-9a-f]{64} -->\n/m.exec(content);
  if (!end) throw new Error();
  const body = content.slice(marker(pid).length, end.index);
  if (memoryProject(content) !== pid || document(pid, name, body) !== content.slice(0, end.index + end[0].length)) throw new Error();
  return { body, notes: content.slice(end.index + end[0].length) };
}

function profile(project: Project, id: string, active: Set<Fact>, links: string[], terms: string[], conflicts: Set<Fact>) {
  const claims = ranked([...active], terms);
  const goals = focus(project.goals, terms);
  const background = focus(project.context, terms).filter(t => !goals.includes(t));
  const scope = terms.slice(0, 4).join("、");
  const decisions = claims.filter(c => c.fact.kind === "决定");
  const accepted = claims.filter(c => c.fact.kind === "通过");
  const first = claims[0]?.fact;
  const positioning = leadFact(claims, "project");
  const direction = goals[0] || first?.scope || background[0] || scope || (first ? theme(first).title : project.name);
  const lead = !first && conflicts.size ? "待核，记录中的默认值或限额不一致。"
    : terms.length >= 2 ? "主要工作围绕" + scope + "展开。" + (positioning ? clean(rule(positioning), 160) : "")
    : positioning ? conclusion(positioning) : "工作方向 · " + clean(direction, 105);
  return [
    "# " + (project.name || clean(id, 70)) + " · 项目档案", lead,
    "", "## 背景",
    ...(terms.length >= 2 && active.size > 4
      ? ["以下约定和验收结果来自 " + new Set([...active].map(f => f.workspace)).size + " 个任务。",
        ...focus(new Set([...active].map(f => f.scope).filter(Boolean)), terms).map(t => "- " + t)]
      : background.length ? background.map(t => "- " + t) : [first?.scope || goals[0] || first?.text]),
    "", "## 目标",
    ...(goals.length ? goals.map(t => "- " + t) : ["尚无单独记录的目标。"]),
    "", "## 重要约定",
    ...(decisions.length ? decisions.slice(0, 6).map(({ fact }) => "- " + rule(fact)) : ["暂无明确决定。"]),
    ...(accepted.length ? ["", "## 已验收结果", ...accepted.slice(0, 4).map(({ fact }) => "- " + rule(fact))] : []),
    ...(conflicts.size ? ["", "## 待核", ...[...conflicts].slice(0, 8).map(f =>
      "- " + rule(f) + "（" + [f.workspace, f.thing, f.at, f.locator].filter(Boolean).join(" · ") + "）")] : []),
    "", "## 专题目录", ...(links.length ? links : ["尚无可归纳的决定或验收结果。"]), "",
  ].join("\n");
}

function plan(pid: string, project: Project, files: Documents) {
  const hash = digest(pid).slice(0, 16);
  const prefix = "topic-" + hash + "-";
  const index = "project-" + hash + ".md";
  const stale = new Map<string, string>();
  const previous: Fact[] = [];
  const ownership = new Map<string, string>();
  const titles = new Map<string, string>();
  for (const file of files) {
    if (file.name === index) stale.set(index, managedBody(file, pid).notes);
    if (!file.name.startsWith(prefix) || !file.content.includes("<!-- sync:")) continue;
    const { body, notes } = managedBody(file, pid);
    const facts = priorFacts(body).filter(f => project.authorized.has(f.workspace));
    if (!facts.length) stale.set(file.name, notes);
    titles.set(file.name, file.title);
    for (const f of facts) ownership.set(identity(f), file.name);
    previous.push(...facts);
  }
  const { facts, active, corrections, uncertain, conflicts } = mergeFacts(previous, project.facts);
  const outputs = new Map<string, string>();
  if (!active.size && !conflicts.size && !previous.length && !project.context.size && !project.goals.size) return { outputs, stale };
  const terms = domains(project.goals, [...active]);
  const groups = new Map<string, Fact[]>();
  const sizes = new Map<string, number>();
  const push = (name: string, f: Fact) => {
    const list = groups.get(name) ?? [];
    list.push(f);
    groups.set(name, list);
    ownership.set(identity(f), name);
    sizes.set(name, (sizes.get(name) ?? 0) + Buffer.byteLength(row(f)) + 1);
  };
  const key = (f: Fact) => JSON.stringify([f.workspace, f.thing]);
  const anchors = new Map<string, string>();
  const corrected = new Map<Fact, string>();
  for (const [old, next] of corrections) {
    const file = ownership.get(identity(old));
    if (file) corrected.set(next, file);
  }
  // Keep each old citation in its original document, even after a rename.
  for (const f of facts) {
    const name = ownership.get(identity(f));
    if (!name) continue;
    push(name, f);
    anchors.set(key(f), name);
  }
  const candidates = new Set([...active, ...conflicts]);
  const choices = new Map<Fact, string>();
  const counts = new Map<string, number>();
  for (const f of candidates) {
    const text = rule(f);
    const object = terms.find(t => mentions(text, t)) ?? (active.size >= 8 ? terms.find(t => mentions(f.scope, t)) : undefined);
    const choice = object || theme(f).title;
    choices.set(f, choice);
    counts.set(choice, (counts.get(choice) ?? 0) + 1);
  }
  for (const f of candidates) {
    if (ownership.has(identity(f))) continue;
    const choice = choices.get(f)!;
    const facet = theme(f);
    const broad = active.size >= 8 && counts.get(choice)! < 3;
    const title = broad ? "跨领域约定与验收边界" : choice === facet.title ? choice : choice + "的约定与实践";
    const slug = broad ? "guidelines" : choice === facet.title ? facet.slug : "subject-" + digest(choice.toLowerCase()).slice(0, 12);
    let volume = 1;
    let name = corrected.get(f) ?? prefix + slug + ".md";
    while ((sizes.get(name) ?? 0) + Buffer.byteLength(row(f)) > MAX_MEMORY_FILE_BYTES * 0.70) {
      name = prefix + slug + "-" + ++volume + ".md";
    }
    if (!titles.has(name)) titles.set(name, title + (volume === 1 ? "" : " · " + volume));
    push(name, f);
    anchors.set(key(f), name);
  }
  // Attach obsolete claims to the correction even if its vocabulary changed.
  // A historical/procedural record by itself never creates a topic.
  for (const f of [...facts].reverse()) {
    if (ownership.has(identity(f))) continue;
    const next = corrections.get(f);
    const name = corrected.get(f) ?? (next ? ownership.get(identity(next)) : anchors.get(key(f)));
    if (name && (corrected.has(f) || next || f.kind !== "决定" || f.replaces)) push(name, f);
  }
  const links: string[] = [];
  for (const name of [...groups.keys()].sort()) {
    const list = groups.get(name)!.sort((a, b) => a.at.localeCompare(b.at) || identity(a).localeCompare(identity(b)));

    const base = titles.get(name)!;
    const facet = ranked(list.filter(f => active.has(f)), terms)[0]?.fact;
    const title = facet && base.endsWith("的约定与实践") ? base.replace(/的约定与实践$/, " · " + theme(facet).title) : base;
    const body = topicBody(title, list, active, terms, corrections, uncertain, conflicts);
    outputs.set(name, document(pid, name, body));
    links.push("- [" + title + "](" + name + ") " + body.split("\n")[1]);
  }
  outputs.set(index, document(pid, index, profile(project, pid, active, links, terms, conflicts)));
  stale.delete(index);
  return { outputs, stale };
}

export async function syncProjectKnowledge({ store, routes, log, workspaces, dryRun = false }: Inputs & { dryRun?: boolean }) {
  const result = { projects: 0, topics: 0, changed: 0, errors: [] as string[] };
  try {
    const files = await store.previewDocuments();
    const existing = new Map(files.map(file => [file.name, file]));
    const projects = await collectProjects({ store, routes, log, workspaces }, files, result.errors);
    for (const [pid, project] of projects) {
      if (project.failed) continue;
      let target = "project-" + digest(pid).slice(0, 16) + ".md";
      try {
        const { outputs, stale } = plan(pid, project, files);
        if (outputs.size) {
          result.projects++;
          result.topics += outputs.size - 1;
        }
        // Preflight the whole project. Publish its directory last so partial
        // failures leave no dangling links and can be replayed on the next run.
        for (const [name, content] of outputs) {
          target = name;
          const prior = existing.get(name);
          if (prior) outputs.set(name, content + managedBody(prior, pid).notes);
          if (Buffer.byteLength(outputs.get(name)!) > MAX_MEMORY_FILE_BYTES || memoryProject(content) !== pid) throw new Error();
        }
        // An invalidated binding must also disappear from previously
        // published files. Preserve any manually appended Markdown.
        for (const [name, notes] of stale) {
          if (outputs.has(name)) continue;
          target = name;
          const prior = existing.get(name)!;
          if (!dryRun) {
            if (notes.trim()) await store.saveFile({ name, content: marker(pid) + notes, baseRevision: prior.revision });
            else await store.deleteFile(name, prior.revision);
          }
          result.changed++;
        }
        for (const [name, content] of outputs) {
          target = name;
          const prior = existing.get(name);
          if (prior?.content === content) continue;
          if (!dryRun) await store.saveFile({ name, content, ...(prior ? { baseRevision: prior.revision } : { createOnly: true }) });
          result.changed++;
        }
      } catch {
        result.errors.push(target + " 未能同步，请检查人工修改、并发冲突或文件大小。");
      }
    }
  } catch {
    result.errors.push("读取秘书记忆或项目证据失败，请重试。");
  }
  return result;
}
