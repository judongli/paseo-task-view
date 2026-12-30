import assert from "node:assert/strict";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { MemoryStore, memoryProject } from "../server/memory-store.ts";
import { memoryProjectKey } from "../server/project-memory.ts";
import { createMemoryBrowser } from "../server/browse-memory.ts";
import { RouteStore } from "../server/route-store.ts";
import { TaskReflow } from "../server/task-reflow.ts";

// Mirror the live directory from the two trusted exports. Archived ownership
// still comes from the normal reflow reader, never from a Markdown filename.
async function backupDirectory(directory) {
  if (!directory) return [];
  const load = async name => JSON.parse(await readFile(path.join(directory, name), "utf8"));
  const [projects, workspaces] = await Promise.all([load("projects.json"), load("workspaces.json")]);
  const unique = (rows, key) => {
    if (!Array.isArray(rows) || rows.some(row => typeof row?.[key] !== "string" || !row[key].trim()) ||
        new Set(rows.map(row => row[key])).size !== rows.length) throw Error("备份清单缺少有效标识或标识重复");
  };
  unique(projects, "projectId");
  unique(workspaces, "workspaceId");
  const byId = new Map(projects.filter(p => !p.archivedAt).map(p => [p.projectId, p]));
  return workspaces.filter(w => !w.archivedAt && byId.has(w.projectId)).map(w => {
    const project = byId.get(w.projectId);
    return {
      id: w.workspaceId, projectId: w.projectId, metadata: w.metadata,
      parentWorkspaceId: w.parentWorkspaceId, background: w.background,
      title: w.title || w.displayName, name: w.displayName,
      projectCustomName: project.customName, projectDisplayName: project.displayName,
    };
  });
}

// Never initialize, migrate, sync or delete the supplied directory.
export async function openBackup(args) {
  const positional = [...args];
  const flag = positional.indexOf("--bindings");
  const bindings = flag < 0 ? undefined : positional.splice(flag, 2)[1];
  const [directory, profile, topic, ...extra] = positional;
  const hash = /^project-([a-f0-9]{16})\.md$/.exec(profile ?? "")?.[1];
  if ((flag >= 0 && !bindings) || !directory || !hash || extra.length || (topic && !topic.startsWith("topic-" + hash + "-"))) {
    throw Error("用法：--backup 记忆目录 project-<16位哈希>.md [topic-<同哈希>-<slug>.md] [--bindings 清单目录]");
  }
  const dir = path.resolve(directory);
  const store = new MemoryStore({ dir });
  const files = await store.previewDocuments();
  const file = files.find(f => f.name === profile);
  const pid = file && memoryProject(file.content);
  if (!pid || memoryProjectKey(pid).slice(0, 16) !== hash || memoryProject(file.content.split("\n")[0]) !== pid) {
    throw Error("找不到档案或项目标记与档案名不匹配");
  }
  const projectKey = memoryProjectKey(pid);
  const handler = createMemoryBrowser(store, new RouteStore(path.join(dir, "routes")), new TaskReflow(dir));
  const entries = await backupDirectory(bindings);
  const paseo = { workspaces: { list: async () => ({ entries }) } };
  const read = input => handler(input, { paseo });
  let offset, project;
  do {
    const page = await read({ view: "index", offset });
    project = page.items.find(i => i.projectKey === projectKey);
    offset = page.nextOffset;
  } while (!project && offset != null);
  if (!project || project.global) throw Error("目标项目不可用，请检查 --bindings 清单与归档绑定");
  // Only the selected index row and its knowledge pages may reach Chromium.
  const browse = async input => {
    if (input.view === "index") return { view: "index", items: [project], projectCount: 1, nextOffset: null };
    if (input.projectKey !== projectKey || input.section !== "knowledge" || input.keyword) throw Error("超出备份验收范围");
    return read(input);
  };
  const pages = [];
  offset = undefined;
  do {
    const page = await browse({ view: "overview", section: "knowledge", projectKey, offset });
    pages.push(page.items);
    offset = page.nextOffset;
  } while (offset != null);
  const head = pages[0][0];
  assert.ok(head?.kind === profile && head.stage === "项目档案", "未找到可信项目档案，请检查 --bindings 清单与归档绑定");
  const topics = pages.flat().filter(row => row.stage === "专题");
  assert.equal(topics.length, project.topics);
  const target = topics.find(row => topic ? row.kind === topic : row.kind.startsWith("topic-" + hash + "-"));
  if (!target) throw Error("当前项目没有匹配的生成专题");
  return {
    browse,
    cleanup: async () => {},
    async capture(id, shot) {
      const row = item => id("memory-row-" + item.sourceId);
      await id("memory-project-" + projectKey).click();
      await row(head).waitFor();
      assert.ok((await row(head).innerText()).includes(head.title));
      await shot("overview");
      const open = async (item, name) => {
        await row(item).click();
        await id("memory-evidence").waitFor();
        assert.ok((await id("memory-evidence").innerText()).includes(item.sourceId));
        await shot(name);
      };
      await open(head, "profile");
      await id("memory-back").click();
      await row(head).waitFor();
      for (let i = 0; !pages[i].includes(target); i++) {
        await id("memory-next").click();
        await row(pages[i + 1][0]).waitFor();
      }
      await row(target).scrollIntoViewIfNeeded();
      assert.ok((await row(target).innerText()).includes(target.title));
      await shot("topic-card");
      await open(target, "topic");
      console.log("BACKUP PASS", profile, project.topics, "个专题", target.kind);
    },
  };
}
