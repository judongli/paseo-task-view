import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MemoryStore, memoryProject } from "../server/memory-store";
import { syncProjectKnowledge } from "../server/memory-knowledge";
import { RouteStore } from "../server/route-store";
import { TaskReflow } from "../server/task-reflow";

const at = n => new Date(1700000000000 + n * 1000).toISOString();
const hash = id => createHash("sha256").update(id).digest("hex").slice(0, 16);
const projectId = "p/甲";
const time = at(1);
const root = id => ({ id, projectId, projectDisplayName: "同名", title: "订单记录" });
const thing = (id, decisions = []) => ({
  id, title: "订单导出", goal: "让客户离线查看订单", createdAt: time, updatedAt: time,
  decisions, reviewStatus: "none", acceptanceCriteria: [],
});
async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "knowledge-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new MemoryStore({ dir });
  const routes = new RouteStore(dir);
  const log = new TaskReflow(dir);
  const workspaces = [root("a")];
  const book = (id, things) => writeFile(path.join(dir, id + ".json"),
    JSON.stringify({ taskRootWorkspaceId: id, things, updatedAt: time }));
  const events = rows => writeFile(path.join(dir, "reflow-events.jsonl"), rows.map(e => JSON.stringify(e)).join("\n"));
  const sync = (dryRun = false) => syncProjectKnowledge({ store, routes, log, workspaces, dryRun });
  const all = async () => (await store.previewDocuments()).filter(f => /^(topic|project)-/.test(f.name));
  const text = async () => (await all()).map(f => f.content).join("\n");
  return { store, routes, dir, book, events, sync, all, text, workspaces };
}

test("preview never initializes memory; decisions from one thing survive alongside independent topics and locators", async t => {
  const { dir, sync, all, book, events, text } = await fixture(t);
  const d = { text: "导出默认使用 CSV", at: time, reason: "兼容旧工具 password=abc123 /Users/person/private" };
  await book("a", [thing("order", [d,
    { text: "权限必须逐项校验", at: at(2) },
    { text: "仅本轮切换模型并去找同事", at: at(3) },
    { text: "今日推进排查", at: at(4) },
    { text: "已完成交付", at: at(5) },
  ])]);
  await events([{ workspaceId: "a", deliveryId: "order", type: "decided", at: time, content: d,
    leaderId: "leader-7", nearby: [{ messageId: "msg-9", seq: 0 }] }]);
  const before = await readdir(dir);
  assert.deepEqual(await sync(true), { projects: 1, topics: 2, changed: 3, errors: [] });
  assert.deepEqual(await readdir(dir), before);
  assert.equal((await sync()).changed, 3);
  assert.equal((await sync()).changed, 0);
  for (const file of await all()) {
    assert.match(file.name, new RegExp("^(project-" + hash(projectId) + "|topic-" + hash(projectId) + "-[a-z0-9-]+)\\.md$"));
    assert.equal(memoryProject(file.content), projectId);
    assert.match(file.content, /^<!-- project:\S+ -->\n# .+\n[^#\n]+/);
  }
  const body = await text();
  for (const value of ["msg-9", "leader-7", "序号 0", "order", time, "权限必须", "导出默认", "兼容旧工具"]) assert.ok(body.includes(value), value);
  assert.doesNotMatch(body, /abc123|person|今日推进|切换模型|已完成交付/);
});

test("rotation, explicit correction, cross-task agreement and manual appendix", async t => {
  const { sync, all, store, book, workspaces, text } = await fixture(t);
  const before = { at: time, text: "导出默认使用 CSV" };
  await book("a", [thing("t", [before])]);
  await sync();
  const old = (await all()).find(f => f.name.startsWith("topic"));
  await store.appendFile({ name: old.name, appendText: "## 人工补充\n不要删" });
  workspaces.push(root("b"));
  const corrected = { at: at(2), text: "导出默认使用 XLSX", supersedesAt: time, reason: "避免编码错误" };
  await book("a", [thing("t", [corrected])]);
  await book("b", [thing("t", [{ at: at(3), text: corrected.text }])]);
  assert.deepEqual((await sync()).errors, []);
  const body = await text();
  assert.match(body, /不要删/);
  assert.match(body, /CSV/);
  assert.match(body, /2 个任务一致/);
  assert.doesNotMatch((await all()).find(f => f.name.startsWith("project")).content, /CSV/);
  assert.equal((await sync()).changed, 0);
});

test("only trusted roots and non-conflicting archives authorize lookup or history", async t => {
  const { dir, workspaces, routes, events, sync, text, book } = await fixture(t);
  workspaces.push({ ...root("child"), parentWorkspaceId: "a" }, { ...root("hidden"), background: true }, root("conflict"));
  const calls = [];
  const read = routes.archivedBook.bind(routes);
  routes.archivedBook = id => { calls.push(id); return read(id); };
  await writeFile(path.join(dir, ".reflow-references.json"), JSON.stringify([
    ["old", { archive: { projectId } }], ["conflict", { archive: { projectId: "other" } }],
  ]));
  await book("old", [thing("s", [{ text: "默认保留离线副本", at: time }])]);
  await events(["untrusted", "child", "hidden", "conflict", "a"].map(workspaceId => ({
    type: "decided", workspaceId, projectId: "other", deliveryId: "s", at: time, content: { at: time, text: "禁止串入" },
  })));
  await writeFile(path.join(dir, "tasks.md"), "<!-- task:old -->\n<!-- project:other -->\n背景：禁止串入\n<!-- /task -->");
  assert.deepEqual((await sync()).errors, []);
  assert.deepEqual(calls.sort(), ["a", "old"]);
  assert.doesNotMatch(await text(), /禁止串入/);
  assert.match(await text(), /默认保留离线副本/);
});

test("historical, proposal, pending and rejected cannot create a topic; verdict supplies evidence", async t => {
  const { book, events, sync, text } = await fixture(t);
  const common = { workspaceId: "a", at: time, deliveryId: "old" };
  await events([
    { ...common, type: "decision", content: { title: "草案", goal: "查看订单" } },
    { ...common, type: "review", content: { approved: true, comment: "默认导出已通过" }, historical: true },
    { ...common, type: "submitted", at: at(3), content: { summary: "自称已通过" } },
  ]);
  const item = { ...thing("t"), reviewId: "r-1", report: null, verificationSummary: "导出支持离线查阅" };
  for (const reviewStatus of ["pending", "rejected"]) {
    await book("a", [{ ...item, reviewStatus }]);
    assert.equal((await sync()).topics, 0);
    assert.doesNotMatch(await text(), /已验收|已通过|离线查阅/);
  }
  await book("a", [{ ...item, reviewStatus: "accepted" }]);
  assert.equal((await sync()).topics, 1);
  assert.match(await text(), /已验收 · 导出支持离线查阅/);
  assert.match(await text(), /r-1/);
});

test("partial write retries, concurrent edits and manual replacements are never overwritten", async t => {
  const { store, sync, all, book } = await fixture(t);
  await book("a", [thing("t", [{ at: time, text: "导出统一为 CSV" }])]);
  const save = store.saveFile.bind(store);
  store.saveFile = async input => {
    if (input.name.startsWith("project")) throw Error("token=private");
    return save(input);
  };
  const partial = await sync();
  assert.equal(partial.changed, 1);
  assert.equal(partial.errors.length, 1);
  assert.doesNotMatch(partial.errors.join(), /private/);
  store.saveFile = save;
  assert.equal((await sync()).changed, 1);
  await book("a", [thing("t", [{ at: at(2), text: "导出统一为 JSON", supersedesAt: time }])]);
  store.saveFile = async input => {
    await save({ name: input.name, content: "# 人工修改" });
    return save(input);
  };
  assert.equal((await sync()).errors.length, 1);
  store.saveFile = save;
  assert.equal((await sync()).errors.length, 1);
  assert.ok((await all()).some(f => f.content === "# 人工修改"));
});

test("same-time decisions stay distinct, correction displaces only its subject and retains the whole division of work", async t => {
  const { book, sync, all } = await fixture(t);
  const items = [
    { at: time, text: "订单标签统一用圆角红框" },
    { at: time, text: "导出必须使用 CSV。财务负责准备，销售负责核对，客户保留确认权。" },
  ];
  await book("a", [thing("t", items)]);
  await sync();
  items.push({ at: at(2), text: "用户纠偏：不要圆角红框，改为蓝色方框。" });
  await book("a", [thing("t", items)]);
  assert.equal((await sync()).errors.length, 0);
  const files = await all();
  const current = files.map(f => f.content.split("## 历史变更")[0]).join("\n");
  assert.doesNotMatch(current, /统一用圆角红框/);
  assert.match(current, /改为蓝色方框/);
  assert.match(current, /财务负责准备，销售负责核对，客户保留确认权/);
  assert.match(files.map(f => f.content).join(""), /统一用圆角红框/);
  assert.equal((await sync()).changed, 0);
});

test("rotated evidence can still be superseded; an ambiguous correction is marked for review", async t => {
  const { sync, events, text } = await fixture(t);
  const decision = (n, text) => ({ workspaceId: "a", deliveryId: "k", type: "decided", at: at(n),
    content: { at: at(n), text, reason: "适用过去的设备" } });
  await events([decision(1, "缓存必须保留七天")]);
  await sync();
  await events([decision(2, "纠正：缓存改为三天")]);
  await sync();
  await events([]);
  assert.equal((await sync()).changed, 0);
  const body = await text();
  assert.match(body, /待核，后有纠偏/);
  assert.match(body, /适用过去的设备/);
  assert.doesNotMatch(body.split("## 历史变更")[0], /七天/);
  assert.match(body, /缓存改为三天/);
});

test("large histories split into stable readable volumes below the file limit", async t => {
  const { book, all, sync } = await fixture(t);
  await book("a", [thing("many", Array.from({ length: 180 }, (_, i) => ({
    at: at(i), text: "缓存必须按地区隔离，分区 " + i, reason: "合规要求".repeat(25),
  })))]);
  const result = await sync();
  assert.deepEqual(result.errors, []);
  assert.ok(result.topics > 1);
  for (const file of await all()) assert.ok(file.byteSize <= 65536);
  assert.equal((await sync()).changed, 0);
});

test("revoked root is absent from both warm and cold projections, including source rows", async t => {
  const warm = await fixture(t), cold = await fixture(t);
  await warm.book("a", [thing("t", [{ at: time, text: "默认缓存十分钟" }])]);
  await warm.sync();
  for (const f of [warm, cold]) {
    f.workspaces.push(root("b"));
    await writeFile(path.join(f.dir, ".reflow-references.json"), JSON.stringify([["a", { archive: { projectId: "Q" } }]]));
    await f.sync();
  }
  assert.equal(await warm.text(), await cold.text());
  assert.doesNotMatch(await warm.text(), /十分钟/);
  assert.equal((await warm.sync()).changed, 0);
});

test("archive tombstone revokes prior decision after log rotation and survives another rotation", async t => {
  const { sync, text, events, workspaces } = await fixture(t);
  await events([{ workspaceId: "a", deliveryId: "t", type: "decided", at: time, content: { at: time, text: "默认缓存十分钟" } }]);
  await sync();
  workspaces.length = 0;
  await events([{ workspaceId: "a", type: "close", at: at(3), projectId, content: {
    reason: "archived", deliveries: [{ id: "t", title: "原要求", supersededBy: "z" }],
  } }]);
  await sync();
  assert.doesNotMatch((await text()).split("## 历史变更")[0], /十分钟/);
  assert.match(await text(), /撤回/);
  workspaces.push(root("a"));
  await events([]);
  await sync();
  assert.doesNotMatch((await text()).split("## 历史变更")[0], /十分钟/);
});

test("a new decision after reopening is not blocked by an earlier withdrawal", async t => {
  const { book, sync, text } = await fixture(t);
  const before = { at: time, text: "默认缓存十分钟" };
  await book("a", [thing("t", [before])]);
  await sync();
  await book("a", [{ ...thing("t", [before]), supersededBy: "z", updatedAt: at(2) }]);
  await sync();
  await book("a", [{ ...thing("t", [before, { at: at(3), text: "默认缓存两分钟", supersedesAt: time }]), updatedAt: at(3) }]);
  await sync();
  assert.match((await text()).split("## 历史变更")[0], /默认缓存两分钟/);
  assert.equal((await sync()).changed, 0);
});

test("a correction without evidence linking it to the previous rule leaves that rule intact", async t => {
  const { book, sync, all } = await fixture(t);
  await book("a", [thing("t", [{ at: time, text: "密码必须加密存储" }, { at: at(2), text: "更正：导出默认使用 CSV" }])]);
  await sync();
  const profile = (await all()).find(f => f.name.startsWith("project-")).content;
  assert.match(profile, /密码必须加密存储/);
  assert.match(profile, /导出默认使用 CSV/);
});

test("competing defaults for the same scope are unresolved, not two current rules", async t => {
  const { book, workspaces, all, sync } = await fixture(t);
  workspaces.push(root("b"));
  await book("a", [thing("one", [{ at: time, text: "默认缓存十分钟" }])]);
  await book("b", [thing("two", [{ at: at(3), text: "默认缓存五分钟" }])]);
  await sync();
  const files = await all();
  for (const f of files) {
    assert.match(f.description, /待核/);
    assert.doesNotMatch(f.content, /已定 · 默认缓存/);
  }
  assert.equal((await sync()).changed, 0);
  await book("b", [{ ...thing("two", [{ at: at(3), text: "默认缓存五分钟" }]), title: "另一个范围" }]);
  await sync();
  assert.ok((await all()).every(f => !f.description.includes("待核")));
});

test("archive event cannot permanently suppress later decisions without a live book", async t => {
  const { events, sync, all } = await fixture(t);
  await events([
    { workspaceId: "a", type: "close", at: time, projectId, content: {
      reason: "archived", deliveries: [{ id: "t", title: "原要求", supersededBy: "z" }],
    } },
    { workspaceId: "a", deliveryId: "t", type: "decided", at: at(2), content: { at: at(2), text: "默认缓存两分钟" } },
  ]);
  await sync();
  assert.match((await all()).find(f => f.name.startsWith("project")).content, /默认缓存两分钟/);
  assert.equal((await sync()).changed, 0);
});

test("concurrent manual edit prevents cleanup after a binding conflict", async t => {
  const { book, store, sync, workspaces, dir, text } = await fixture(t);
  await book("a", [thing("t", [{ at: time, text: "默认缓存十分钟" }])]);
  await sync();
  workspaces.push(root("b"));
  await writeFile(path.join(dir, ".reflow-references.json"), JSON.stringify([["a", { archive: { projectId: "Q" } }]]));
  const remove = store.deleteFile.bind(store);
  store.deleteFile = async (name, revision) => {
    await store.saveFile({ name, content: "人工保留" });
    return remove(name, revision);
  };
  assert.equal((await sync()).errors.length, 1);
  assert.match(await text(), /人工保留/);
});

test("project and topic leads favor positioning over repeated role names, with a direction-only fallback", async t => {
  const { book, sync, all } = await fixture(t);
  const local = { at: at(2), text: "团队候选负责人名单必须过滤无效负责人，默认只显示十条。" };
  await book("a", [thing("t", [local])]);
  await sync();
  const profile = (await all()).find(f => f.name.startsWith("project-"));
  assert.doesNotMatch(profile.description, /候选|过滤|十条/);
  assert.match(profile.description, /订单/);
  const purpose = { at: time, text: "团队的定位是协调供应。仓库负责备货，客服负责跟踪。" };
  const combined = await fixture(t);
  await combined.book("a", [thing("t", [purpose, local])]);
  await combined.sync();
  const files = await combined.all();
  assert.equal(files.length, 2);
  for (const f of files) {
    assert.match(f.description, /团队的定位.*仓库负责.*客服负责/);
    assert.ok(f.content.includes(local.text));
  }
  assert.equal((await combined.sync()).changed, 0);
});
