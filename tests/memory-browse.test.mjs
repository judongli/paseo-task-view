import assert from "node:assert/strict";
import { test } from "node:test";
import { readdir, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { openBackup } from "./memory-browse-backup.mjs";
import { memoryFixture } from "./memory-browse-fixture.mjs";
import { memoryProjectKey } from "../server/project-memory.ts";

test("browse RPC resolves only explicit workspace or Leader context and never initializes the file manager", async t => {
  const { dir, browse, cleanup } = await memoryFixture();
  t.after(cleanup);
  const snapshot = async () => Promise.all((await readdir(dir)).sort().map(name => readFile(path.join(dir, name), "utf8")));
  const before = await snapshot();
  for (const context of [{ workspaceId: "a" }, { leaderId: "leader" }]) {
    const index = await browse({ view: "index", context });
    assert.equal(index.items.length, 1);
    assert.equal(index.items[0].name, "Paseo");
    assert.equal(index.items[0].current, true);
    assert.doesNotMatch(JSON.stringify(index), /private|topic.md|OTHER_ONLY/);
  }
  for (const context of [undefined, { leaderId: "missing" }]) {
    assert.ok((await browse({ view: "index", context })).items.every(i => !i.current));
  }
  for (const bad of [{ view: "preview" }, { view: "index", path: "../" }, { view: "index", context: { workspaceId: "../a" } },
    { view: "overview", projectKey: "../tasks.md" }, { view: "source", sourceId: "../a", projectKey: "a".repeat(24) }]) {
    await assert.rejects(browse(bad), /记忆暂不可用/);
  }
  assert.deepEqual(await snapshot(), before);
});

test("project search covers page 15, Chinese title and sanitized full body, with no cross-project read or search oracle", async t => {
  const { browse, cleanup } = await memoryFixture();
  t.after(cleanup);
  const { items: [b, a] } = await browse({ view: "index" });
  const overview = { view: "overview", projectKey: a.projectKey };
  const first = await browse(overview);
  assert.equal(first.items.length, 24);
  const page15 = await browse({ ...overview, offset: 14 * 24 });
  const found = await browse({ ...overview, keyword: "零预读" });
  assert.equal(found.items.length, 1);
  const row = found.items[0];
  assert.equal(row.sourceId, page15.items.find(i => i.title === "文档读取约定").sourceId);
  assert.equal((await browse({ ...overview, keyword: "读取约定" })).items[0].sourceId, row.sourceId);
  assert.doesNotMatch(JSON.stringify(found), /doNotExpose|OTHER_ONLY/);
  assert.equal((await browse({ ...overview, keyword: "doNotExpose" })).items.length, 0);
  assert.equal((await browse({ ...overview, keyword: "OTHER_ONLY" })).items.length, 0);
  const source = { view: "source", projectKey: a.projectKey, sourceId: row.sourceId };
  assert.match((await browse(source)).content, /零预读/);
  await assert.rejects(browse({ ...source, projectKey: b.projectKey }), /记忆暂不可用/);
  const [long] = (await browse({ ...overview, keyword: "跨段检索" })).items;
  assert.ok(long.matchOffset > 2000);
  const text = await browse({ ...source, sourceId: long.sourceId, offset: long.matchOffset });
  assert.match(text.content, /跨段检索/);
  assert.doesNotMatch(text.content, /私密凭据|private/);
  assert.deepEqual(await browse(overview), first);
});

test("project counts, knowledge paging and refresh isolate profiles, legacy topics and public fragments", async t => {
  const { dir, browse, cleanup } = await memoryFixture();
  t.after(cleanup);
  const index = () => browse({ view: "index" });
  const projectKey = (await index()).items.find(i => i.name === "Paseo").projectKey;
  const hash = projectKey.slice(0, 16);
  const marker = "<!-- project:%2FUsers%2Fprivate%2Frepo -->\n";
  const put = (name, body) => writeFile(path.join(dir, name), body);
  const profile = "project-" + hash + ".md";
  await put(profile, marker + "# 项目档案\n首屏阅读 token=hidden");
  await put("MEMORY.md", marker + "# 全局\nGLOBAL_ONLY");
  await put("tasks-archive-3.md", marker + "公共说明\n<!-- task:b -->\n<!-- project:other -->\nOTHER_ONLY\n<!-- /task -->");
  await put("tasks.md", marker + "任务目录");
  await put("unbound.md", "# 未归属");
  await put("topic-" + hash + "-wrong.md", "<!-- project:other -->\n# WRONG_ONLY");
  await put("ambiguous.md", marker + "<!-- project:other -->\n# AMBIGUOUS_ONLY");
  for (let i = 0; i < 25; i++) await put("topic-" + hash + "-" + i + ".md", marker + "# 专题 " + i + "\n简要结论 " + i);
  const list = await index();
  assert.equal(list.projectCount, 2);
  assert.equal(list.items.find(item => item.global).topics, 0);
  assert.equal(list.items.find(item => item.name === "Paseo").topics, 26);
  assert.equal(list.items.find(item => item.name === "其他项目").topics, 1);
  const request = { view: "overview", section: "knowledge", projectKey };
  const first = await browse(request);
  assert.equal(first.items[0].stage, "项目档案");
  assert.match(first.items[0].snippet, /首屏阅读/);
  assert.doesNotMatch(JSON.stringify(first), /hidden|GLOBAL_ONLY|OTHER_ONLY|WRONG_ONLY|AMBIGUOUS_ONLY/);
  assert.equal(first.nextOffset, 24);
  const second = await browse({ ...request, offset: first.nextOffset });
  const all = first.items.concat(second.items);
  assert.equal(all.filter(r => r.stage === "专题").length, 26);
  assert.ok(all.every(r => r.workspaceId === "待核"));
  assert.equal(all.find(r => r.title === "专题 24").snippet, "简要结论 24");
  assert.ok(all.find(r => r.title === "阅读规范"));
  assert.ok((await browse({ ...request, section: "history" })).items.every(r => r.workspaceId === "a"));
  await put(profile, marker + "# 项目档案\n更新结论");
  assert.equal((await browse(request)).items[0].snippet, "更新结论");
  await assert.rejects(browse({ view: "source", projectKey, sourceId: first.items[0].sourceId }));
});

test("identifier search resolves the original record even when cited in a topic", async t => {
  const { dir, browse, cleanup } = await memoryFixture();
  t.after(cleanup);
  const [b, a] = (await browse({ view: "index" })).items;
  const find = (keyword, projectKey = a.projectKey) => browse({ view: "overview", projectKey, keyword });
  const [row] = (await find("msg-335")).items;
  assert.equal(row.title, "文档读取约定");
  await writeFile(path.join(dir, "citation.md"), "<!-- project:%2FUsers%2Fprivate%2Frepo -->\n# 参考\n来源 " + row.sourceId);
  for (const key of [row.sourceId, "plan-335", "msg-335"]) {
    assert.deepEqual((await find(key)).items.map(i => i.sourceId), [row.sourceId]);
    assert.deepEqual((await find(key, b.projectKey)).items, []);
  }
});

test("public task fragments cannot invent a project, independent legacy topics still work offline", async t => {
  const { dir, browse, cleanup, workspaces } = await memoryFixture();
  t.after(cleanup);
  workspaces.splice(0, 1);
  await rm(path.join(dir, "other.md"));
  const index = () => browse({ view: "index" });
  const z = memoryProjectKey("Z");
  for (const file of ["tasks.md", "tasks-archive.md", "tasks-archive-4.md"]) {
    await writeFile(path.join(dir, file), "<!-- project:Z -->\n公共说明");
    const list = await index();
    assert.equal(list.projectCount, 1);
    assert.ok(!list.items.some(i => i.projectKey === z));
    await assert.rejects(browse({ view: "overview", projectKey: z }));
  }
  await writeFile(path.join(dir, "old-guide.md"), "<!-- project:Z -->\n# 老指南\n旧专题仍可读");
  const list = await index();
  assert.equal(list.projectCount, 2);
  assert.equal(list.items.find(i => i.projectKey === z).topics, 1);
  const rows = await browse({ view: "overview", projectKey: z, keyword: "旧专题" });
  assert.equal(rows.items[0].title, "老指南");
});

test("generated files need a non-conflicting live or archived binding, including for stale source IDs", async t => {
  const { dir, browse, cleanup, workspaces, documents } = await memoryFixture({ generated: true });
  t.after(cleanup);
  const root = workspaces.pop();
  const projectKey = memoryProjectKey(root.projectId);
  const query = { view: "overview", projectKey, section: "knowledge" };
  const refs = archive => writeFile(path.join(dir, ".reflow-references.json"), JSON.stringify([[root.id, { archive }]]));
  await refs({ projectId: root.projectId });
  const original = await browse(query);
  assert.deepEqual(original.items.map(i => i.stage), ["项目档案", "专题"]);
  for (const archive of [{}, { conflict: true }, { projectId: "other" }]) {
    await refs(archive);
    if (archive.projectId) workspaces.push(root);
    const index = await browse({ view: "index" });
    assert.ok(!index.items.some(i => i.projectKey === projectKey));
    await assert.rejects(browse(query));
    for (const item of original.items) {
      await assert.rejects(browse({ view: "source", projectKey, sourceId: item.sourceId }));
    }
    for (const project of index.items) {
      const result = await browse({ view: "overview", projectKey: project.projectKey, keyword: "文档" });
      assert.ok(result.items.every(i => !/^project-|^topic-/.test(i.kind)));
    }
  }
  await writeFile(path.join(dir, "legacy.md"), "<!-- project:" + encodeURIComponent(root.projectId) + " -->\n# 独立专题\n人工记录");
  const restored = await browse(query);
  assert.deepEqual(restored.items.map(i => i.kind), ["legacy.md"]);
  assert.equal((await browse({ ...query, keyword: "文档" })).items.length, 0);
  assert.ok(documents.some(f => f.name === original.items[0].kind));
  await refs({ projectId: root.projectId });
  assert.equal((await browse(query)).items.length, 3);
});

test("offline backup requires an independent trusted binding and limits results to the chosen project", async t => {
  const { dir, workspaces, cleanup } = await memoryFixture({ generated: true });
  t.after(cleanup);
  const { dir: bindings, cleanup: cleanBindings } = await memoryFixture();
  t.after(cleanBindings);
  const { projectId, id: workspaceId } = workspaces[1];
  const projectKey = memoryProjectKey(projectId);
  const profile = "project-" + projectKey.slice(0, 16) + ".md";
  const open = () => openBackup([dir, "--bindings", bindings, profile]);
  await assert.rejects(openBackup([dir, profile]), /绑定/);
  await writeFile(path.join(bindings, "projects.json"), JSON.stringify(
    workspaces.map(w => ({ projectId: w.projectId, displayName: w.projectDisplayName }))));
  const write = patch => writeFile(path.join(bindings, "workspaces.json"), JSON.stringify([
    { workspaceId, projectId, background: false, ...patch }, { workspaceId: "b", projectId: "other" },
  ]));
  for (const patch of [{ metadata: { "paseo.taskParentWorkspaceId": "parent" } },
    { background: true }, { archivedAt: "2026-11-01" }, { projectId: "unknown" }]) {
    await write(patch);
    await assert.rejects(open(), /绑定/);
  }
  await write({});
  const { browse } = await open();
  const list = await browse({ view: "index" });
  assert.deepEqual(list.items.map(p => p.projectKey), [projectKey]);
  await assert.rejects(browse({ view: "overview", section: "knowledge", projectKey: memoryProjectKey("other") }));
  await writeFile(path.join(dir, ".reflow-references.json"), JSON.stringify([[workspaceId, { archive: { projectId: "other" } }]]));
  await assert.rejects(open(), /绑定/);
});
