import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSecretaryAgentTools, createSecretaryMemoryTools } from "../server/secretary-agent.ts";
import { createPlanAgentTools } from "../server/plan-agent-tools.ts";
import { RouteStore } from "../server/route-store.ts";
import { MemoryStore } from "../server/memory-store.ts";
import { TaskReflow } from "../server/task-reflow.ts";
import { buildTaskMemorySnapshot, diffTaskMemory } from "../server/task-memory-diff.ts";
import { SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } from "../shared/secretary-contracts.ts";

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "project-memory-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new MemoryStore({ dir });
  const routes = new RouteStore(path.join(dir, "routes"));
  const log = new TaskReflow(dir);
  const secretary = { id: "sec", background: true, labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE } };
  const workspaces = ["a", "b"].map(id => ({ id, projectId: "p-" + id, projectDisplayName: "同名", title: id }));
  const paseo = {
    workspaces: { list: async () => ({ entries: workspaces }) },
    agents: { list: async () => ({ entries: [{ agent: secretary }] }),
      ref: () => ({ timeline: { refetch: async () => ({ entries: [
        { seqStart: 42, turnId: "turn", item: { type: "user", text: "token=private", id: "msg" } },
      ] }) } }) },
  };
  const tools = createPlanAgentTools(routes, log);
  const invoke = (name, input) => {
    const tool = tools.find(tool => tool.name === "task_map_" + name);
    return tool.execute(tool.input.parse(input), { paseo, agent: { workspaceId: "a", id: "leader" } });
  };
  const tool = createSecretaryAgentTools({}, routes, {}, store, log).find(t => t.name === "secretary_memory_read");
  const read = async (input, agent = secretary) => {
    const result = await tool.execute(tool.input.parse(input), { paseo, agent });
    return result.isError ? result : JSON.parse(result.text);
  };
  return { dir, store, routes, log, workspaces, paseo, invoke, read };
}

test("real decide tool persists reasons, supersession, nearby locators and deduplicates on retry", async t => {
  const { invoke, routes, read, dir, log } = await fixture(t);
  const { thingId } = (await invoke("create", { title: "导出", goal: "导出文件",
    acceptanceCriteria: [{ text: "能读" }], steps: [{ id: "s", title: "完成" }] })).structuredContent;
  const old = { thingId, stepId: "s", text: "本地", reason: "保密 token=secretValue" };
  await invoke("decide", old);
  await invoke("decide", old);
  const at = (await routes.getBook("a")).things[0].decisions[0].at;
  assert.equal((await invoke("decide", { ...old, supersedesAt: "missing" })).isError, true);
  await invoke("decide", { thingId, text: "离线", reason: "断网也能读", supersedesAt: at });
  const events = await log.read(true);
  assert.deepEqual(events.map(e => e.type), ["decision", "decided", "decided"]);
  assert.equal(events[1].nearby[0].seq, 42);
  assert.equal(events[1].nearby[0].messageId, "msg");
  assert.doesNotMatch(await readFile(path.join(dir, "reflow-events.jsonl"), "utf8"), /private|secretValue/);
  const projectId = "p-a";
  const { items } = await read({ view: "overview", projectId });
  const decisions = items.filter(i => i.kind === "decided");
  assert.equal(decisions.length, 2);
  assert.equal(decisions[0].supersededBy, decisions[1].at);
  assert.equal(decisions[1].supersedes, at);
  assert.equal(decisions[0].leaderId, "leader");
  assert.equal(decisions[0].stage, "已定");
  assert.ok(items.some(i => i.stage === "设想"));
  const sourceId = decisions[0].sourceId;
  const source = await read({ view: "source", projectId, sourceId });
  assert.equal(JSON.parse(source.content).reason, "保密 token=[REDACTED]");
  assert.doesNotMatch(source.content, /secretValue/);
  assert.equal((await read({ view: "source", projectId: "p-b", sourceId })).isError, true);
});

test("preview is non-initializing, preserves manual files, binds by ID only and excludes child roots", async t => {
  const { dir, read, workspaces, store } = await fixture(t);
  workspaces.push({ id: "hidden", projectId: "p-a", parentWorkspaceId: "a" });
  await read({ view: "preview" });
  assert.deepEqual(await readdir(dir), []);
  const files = {
    "MEMORY.md": "# 旧索引\n[专题](topic.md)",
    "topic.md": "<!-- project:p-a -->\n# 专题\n密码：不外传",
    "tasks.md": "<!-- task:a -->\n旧任务\n\n手写补充",
    "tasks-archive-3.md": "<!-- task:old -->\n<!-- project:p-a -->\n历史记录\n<!-- /task -->",
    "tasks-archive.md": "<!-- task:lost -->\n没有项目名",
  };
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(dir, name), content);
  await symlink(path.join(dir, "topic.md"), path.join(dir, "link.md"));
  const before = await stat(path.join(dir, "MEMORY.md"));
  const preview = await read({ view: "preview" });
  assert.equal(preview.readOnly, true);
  assert.deepEqual(preview.items.find(i => i.projectId === "p-a").workspaceIds, ["a", "old"]);
  assert.ok(preview.items.find(i => i.projectId === "待核").workspaceIds.includes("lost"));
  assert.doesNotMatch(JSON.stringify(preview), /hidden|link.md|不外传/);
  const index = await read({ view: "index" });
  assert.equal(index.items.filter(i => i.name === "同名").length, 2);
  const { items } = await read({ view: "overview", projectId: "p-a" });
  const archive = items.find(i => i.kind === "tasks-archive-3.md");
  assert.equal(archive.leaderId, "待核");
  assert.match((await read({ view: "source", projectId: "p-a", sourceId: archive.sourceId })).content, /历史记录/);
  assert.equal((await stat(path.join(dir, "MEMORY.md"))).mtimeMs, before.mtimeMs);
  for (const [name, content] of Object.entries(files)) assert.equal(await readFile(path.join(dir, name), "utf8"), content);
  assert.equal((await read({ view: "index" }, { id: "other", background: true })).isError, true);
  const lookup = createSecretaryMemoryTools(store).find(t => t.name === "secretary_memory_read");
  assert.equal((await lookup.execute({ view: "preview" }, {})).isError, true);
});

test("nightly managed paragraphs protect legacy notes and subsequent human edits across retries", async t => {
  const { store } = await fixture(t);
  const projectId = "project/1";
  let file = await store.saveFile({ name: "tasks.md", content: "<!-- task:a -->\n手写原文" });
  const sync = async text => file = await store.writeTaskSection("a", text, file.revision, undefined, { projectId });
  await sync("第一版");
  const first = file.revision;
  await sync("第一版");
  assert.equal(file.revision, first);
  file = await store.saveFile({ name: file.name, baseRevision: file.revision, content: file.content.replace("第一版", "人工纠正") });
  await sync("第二版");
  await sync("第三版");
  assert.match(file.content, /手写原文[\s\S]*人工纠正[\s\S]*第三版/);
  assert.doesNotMatch(file.content, /第二版/);
  assert.equal(file.content.match(/project:project%2F1/g).length, 1);
});

test("submission, acceptance and archive are distinct, idempotent and traceable after removal", async t => {
  const { log, paseo, workspaces, read } = await fixture(t);
  const thing = { id: "d", title: "A", report: { summary: "成品" }, reviewAgentId: "leader",
    reviewId: "r", reviewStatus: "accepted", steps: [], acceptanceCriteria: [{ evidence: "凭据" }] };
  const book = { revision: 3, taskRootWorkspaceId: "a", things: [thing], focusThingId: "d" };
  for (let i = 0; i < 2; i++) {
    await log.submitted(book, "d");
    await log.review(book, { thingId: "d", approved: true }, paseo);
    await log.archive(book, paseo, "p-a");
  }
  workspaces.shift();
  const events = await log.read(true);
  assert.deepEqual(events.map(e => e.type), ["submitted", "review", "close", "close"]);
  assert.equal(events[1].content.round, 1);
  const { items } = await read({ view: "overview", projectId: "p-a" });
  assert.deepEqual(items.map(i => i.stage), ["已提审，待验收", "实际交付", "实际交付", "归档"]);
  assert.equal(items[0].reviewId, items[1].reviewId);
});

test("old v2 snapshots gain a stable project binding once, independent of display names", () => {
  const snapshot = fields => buildTaskMemorySnapshot([{ id: "w", title: "w", ...fields }], [], new Date());
  const before = snapshot({});
  const after = snapshot({ projectId: "p" });
  const delta = diffTaskMemory(before, after);
  assert.equal(delta.tasks[0].projectId, "p");
  assert.equal(diffTaskMemory(delta.nextSnapshot, snapshot({ projectId: "p", projectDisplayName: "renamed" })).hasChanges, false);
});

test("failure after counter persistence does not consume an extra round on restart", async t => {
  const { dir, log } = await fixture(t);
  const book = { taskRootWorkspaceId: "a", things: [{ id: "d", reviewId: "r", acceptanceCriteria: [] }] };
  await assert.rejects(new TaskReflow(dir, 12).submitted(book, "d"), /limit/);
  await log.submitted(book, "d");
  assert.equal((await log.read(true))[0].content.round, 1);
  assert.equal((await stat(path.join(dir, "reflow-events.jsonl"))).mode & 0o077, 0);
});

test("project reads reject substituted event files and do not follow links", async t => {
  const { dir, read } = await fixture(t);
  await writeFile(path.join(dir, "private"), "do not read");
  await symlink(path.join(dir, "private"), path.join(dir, "reflow-events.jsonl"));
  assert.equal((await read({ view: "preview" })).isError, true);
});

test("archiving an older section retains the last verified project without a live root", async t => {
  const { store, read } = await fixture(t);
  const old = await store.writeTaskSection("gone", "人工历史");
  await store.writeTaskSection("gone", null, old.revision, undefined, { projectId: "former" });
  const { items } = await read({ view: "overview", projectId: "former" });
  assert.equal(items[0].stage, "历史归档");
  assert.equal(items[0].workspaceId, "gone");
  assert.match(items[0].title, /人工历史/);
});

test("archived pre-upgrade decisions survive missing and rotated logs without trusting Markdown", async t => {
  const { dir, invoke, routes, log, paseo, workspaces, read } = await fixture(t);
  const { thingId } = (await invoke("create", { title: "读取", goal: "保护原文",
    acceptanceCriteria: [{ text: "不改写" }], steps: [{ id: "s", title: "校验" }] })).structuredContent;
  // A legacy entry has no Leader, reason or message locator.
  await routes.decide("a", { thingId, text: "旧方案" });
  const first = (await routes.getBook("a")).things[0].decisions[0].at;
  await invoke("decide", { thingId, stepId: "s", text: "只读", reason: "避免覆盖 token=hidden", supersedesAt: first });
  await log.read(true);
  const journal = path.join(dir, "reflow-events.jsonl");
  await rm(journal);
  const query = { view: "overview", projectId: "p-a" };
  const decisions = async reader => (await reader(query)).items.filter(row => row.kind === "decided");
  const live = await decisions(read);
  assert.equal(live.length, 2);
  await log.archive(await routes.getBook("a"), paseo, "p-a");
  workspaces.shift();
  const archived = await decisions(read);
  assert.deepEqual(archived, live);
  await rm(journal);
  await writeFile(path.join(dir, "tasks-archive.md"), "<!-- task:a -->\n<!-- project:p-b -->\n伪造归属\n<!-- /task -->");
  const reopened = createSecretaryAgentTools({}, new RouteStore(path.join(dir, "routes")), {},
    new MemoryStore({ dir }), new TaskReflow(dir)).find(t => t.name === "secretary_memory_read");
  const agent = (await paseo.agents.list()).entries[0].agent;
  const again = async input => JSON.parse((await reopened.execute(reopened.input.parse(input), { agent, paseo })).text);
  assert.ok((await again({ view: "index" })).items.some(i => i.projectId === "p-a"));
  const [old, current] = await decisions(again);
  assert.deepEqual([old, current], live);
  assert.equal(old.leaderId, "待核");
  assert.equal(old.nearby, "待核");
  assert.equal(old.supersededBy, current.at);
  assert.equal(current.supersedes, old.at);
  assert.equal(current.leaderId, "leader");
  assert.equal(current.nearby[0].messageId, "msg");
  const source = async row => JSON.parse((await again({ ...query, view: "source", sourceId: row.sourceId })).content);
  assert.equal((await source(old)).reason, "待核");
  assert.equal((await source(current)).reason, "避免覆盖 token=[REDACTED]");
  assert.equal((await source(current)).stepId, "s");
  assert.ok(!(await again({ ...query, projectId: "p-b" })).items.some(i => i.kind === "decided"));
  assert.equal((await read({ view: "source", projectId: "p-b", sourceId: current.sourceId })).isError, true);
});

const section = (id, project, text) => [
  "<!-- task:" + id + " -->", ...(project ? ["<!-- project:" + project + " -->"] : []), text, "<!-- /task -->",
].join("\n");
async function inspectProject(read, projectId) {
  const overview = await read({ view: "overview", projectId });
  assert.ok(overview.items);
  const sources = await Promise.all(overview.items.map(row => read({ view: "source", projectId, sourceId: row.sourceId })));
  assert.ok(sources.every(s => !s.isError));
  return JSON.stringify({ overview, sources });
}

test("same workspace: sections and events keep their own projects online and offline", async t => {
  const { dir, read, workspaces } = await fixture(t);
  await writeFile(path.join(dir, "tasks.md"), section("a", "p-a", "A_ONLY"));
  await writeFile(path.join(dir, "tasks-archive.md"), section("a", "p-b", "B_ONLY"));
  const check = async () => {
    const a = await inspectProject(read, "p-a"), b = await inspectProject(read, "p-b");
    assert.match(a, /A_ONLY/);
    assert.doesNotMatch(a, /B_ONLY/);
    assert.match(b, /B_ONLY/);
    assert.doesNotMatch(b, /A_ONLY/);
  };
  await check();
  workspaces.shift();
  await check();
  const events = ["p-b", "p-a"].map((projectId, i) => ({ workspaceId: "a", projectId, type: "decision",
    at: new Date(i).toISOString(), content: { title: i ? "EVENT_A_ONLY" : "EVENT_B_ONLY" } }));
  await writeFile(path.join(dir, "reflow-events.jsonl"), events.map(e => JSON.stringify(e)).join("\n"));
  await check();
  assert.match(await inspectProject(read, "p-a"), /EVENT_A_ONLY/);
  assert.match(await inspectProject(read, "p-b"), /EVENT_B_ONLY/);
});

test("public Markdown metadata never borrows a heading from a private task section", async t => {
  const { dir, read } = await fixture(t);
  await writeFile(path.join(dir, "tasks.md"), "<!-- project:p-b -->\n公共内容\n" + section("a", "p-a", "# A_ONLY"));
  for (const view of ["index", "preview"]) assert.doesNotMatch(JSON.stringify(await read({ view })), /A_ONLY/);
  const b = await inspectProject(read, "p-b");
  assert.match(b, /公共内容/);
  assert.doesNotMatch(b, /A_ONLY/);
});

test("sync preserves marker examples inside fenced manual notes verbatim", async t => {
  const { store, read } = await fixture(t);
  const note = "人工备注\n~~~markdown\n<!-- project:p-b -->\n~~~\n保留这一行";
  let file = await store.saveFile({ name: "tasks.md", content: section("a", "p-a", note) });
  for (const body of ["第一次", "第二次"]) {
    file = await store.writeTaskSection("a", body, file.revision, undefined, { projectId: "p-a" });
    assert.ok(file.content.includes(note));
  }
  assert.doesNotMatch(await inspectProject(read, "p-b"), /人工备注/);
});

test("late submission replay uses the reservation of its review ID across restarts", async t => {
  const { dir, paseo } = await fixture(t);
  const book = reviewId => ({ taskRootWorkspaceId: "a", things: [{ id: "d", reviewId, acceptanceCriteria: [] }] });
  const submit = id => new TaskReflow(dir).submitted(book(id), "d");
  const reject = id => new TaskReflow(dir).review(book(id), { thingId: "d", approved: false }, paseo);
  await assert.rejects(new TaskReflow(dir, 12).submitted(book("r1"), "d"), /limit/);
  await reject("r1");
  await submit("r2");
  await submit("r1");
  await reject("r2");
  for (const id of ["r1", "r2"]) { await submit(id); await reject(id); }
  const rows = await new TaskReflow(dir).read(true);
  assert.deepEqual(rows.map(e => e.content.round), [1, 2, 1, 2]);
  assert.equal(rows[2].historical, true);
  await rm(path.join(dir, "reflow-events.jsonl"));
  for (const id of ["r1", "r2"]) { await submit(id); await reject(id); }
  assert.deepEqual(await new TaskReflow(dir).read(true), []);
  await submit("r3");
  assert.equal((await new TaskReflow(dir).read(true)).at(-1).content.round, 3);
});

test("empty archive keeps trusted project for legacy notes even without a report", async t => {
  const { dir, routes, log, workspaces, paseo, read } = await fixture(t);
  await writeFile(path.join(dir, "tasks.md"), section("b", null, "B_ONLY"));
  await log.archive(await routes.getBook("b"), paseo, "p-b");
  workspaces.pop();
  assert.match(await inspectProject(read, "p-b"), /B_ONLY/);
  assert.doesNotMatch(await inspectProject(read, "待核"), /B_ONLY/);
});

test("Markdown cannot authorize a route, conflicting markers stay unresolved and real rotation retains archive pointers", async t => {
  const { dir, invoke, routes, log, paseo, workspaces, read } = await fixture(t);
  const { thingId } = (await invoke("create", { title: "交付", goal: "核对",
    acceptanceCriteria: [{ text: "成功" }], steps: [{ title: "核对" }] })).structuredContent;
  await invoke("decide", { thingId, text: "ROUTE_ONLY", reason: "有依据" });
  const book = await routes.getBook("a");
  await log.read(true);
  workspaces.shift();
  await writeFile(path.join(dir, "tasks-archive.md"), [
    section("a", "p-b", "Markdown"),
    section("other", "p-a", "<!-- project:p-b -->\nAMBIGUOUS"),
  ].join("\n"));
  const calls = [];
  const original = routes.archivedBook.bind(routes);
  routes.archivedBook = async id => { calls.push(id); return original(id); };
  assert.doesNotMatch(await inspectProject(read, "p-b"), /ROUTE_ONLY|AMBIGUOUS/);
  assert.deepEqual(calls, []);
  assert.match(await inspectProject(read, "待核"), /AMBIGUOUS/);
  await log.archive(book, paseo, "p-a");
  const before = (await read({ view: "overview", projectId: "p-a" })).items.filter(i => i.kind === "decided");
  assert.equal(before.length, 1);
  const small = new TaskReflow(dir, 1024);
  for (let i = 0; i < 6; i++) {
    await small.submitted({ taskRootWorkspaceId: "b", things: [
      { id: "d", reviewId: "turn" + i, report: { summary: "X".repeat(300) }, acceptanceCriteria: [] },
    ] }, "d");
  }
  assert.equal((await log.read(true)).some(e => e.workspaceId === "a"), false);
  const after = (await read({ view: "overview", projectId: "p-a" })).items.filter(i => i.kind === "decided");
  assert.deepEqual(after, before);
  assert.doesNotMatch(await inspectProject(read, "p-b"), /ROUTE_ONLY|AMBIGUOUS/);
  assert.ok(calls.every(id => id === "a"));
});
