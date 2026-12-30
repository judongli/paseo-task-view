import { buildTaskMemorySnapshot } from "../server/task-memory-diff.ts";
import { allDeliveriesDone } from "../shared/plan-contracts.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { MEMORY_DREAM_LABEL, MemoryDream, protectKnowledgeTool } from "../server/memory-dream.ts";
import { KnowledgeSchedule } from "../server/memory-knowledge-schedule.ts";
import { MemoryStore } from "../server/memory-store.ts";
import { SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } from "../shared/secretary-contracts.ts";

const at = (day) => `2026-12-${String(day).padStart(2, "0")}T00:00:00Z`;
const workspace = (id, day, fields = {}) => ({
  id, title: id, projectDisplayName: "检索项目", activityAt: at(day), status: "done", ...fields,
});
const assistant = (text) => ({ item: { type: "assistant_message", text }, timestamp: at(5) });
const noise = { item: { type: "tool_response", text: "原始工具输出不得采集".repeat(1_000) } };
const user = { item: { type: "user_message", text: "不应采集 Leader 对话里的用户原文" } };
const node = (id, fields = {}) => ({
  id, title: id, role: "path", status: "in_progress", updatedAt: at(5), ...fields,
});
const plan = (workspaceId, nodes, fields = {}) => ({
  taskRootWorkspaceId: workspaceId, title: `计划 ${workspaceId}`, summary: "方案说明", revision: 1, updatedAt: at(5), nodes, ...fields,
});
const memo = (id, fields = {}) => ({
  id, title: `备忘 ${id}`, preview: "共享方案要点", checklistDone: 2, checklistTotal: 5, updatedAt: at(5), ...fields,
});

async function fixture(t, {
  workspaces = [], plans = [], docs = [], reflow, sync, submitTasks = () => true, submitSection = () => true,
  waitForFinish = async () => ({ status: "idle" }), archive = async () => {},
} = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-dream-task-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new MemoryStore({ dir });
  const requests = [];
  const sent = [];
  const reads = [];
  const archived = [];
  const dreams = [];
  const timelines = {};
  const secretary = { id: "secretary", provider: "codex", model: "fixture", labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE } };
  const paseo = {
    workspaces: { list: async () => ({ entries: workspaces }) },
    agents: {
      list: async ({ filter }) => ({ entries: (filter ? [secretary] : [secretary, ...workspaces.map(({ id, activityAt }) => ({
        id: `leader-${id}`, workspaceId: id, updatedAt: activityAt,
      }))]).map((agent) => ({ agent })) }),
      ref: (id) => ({ timeline: { refetch: async (options) => {
        reads.push({ id, ...options });
        const input = timelines[id];
        return typeof input === "function" ? input(options) : { entries: input ?? [] };
      } } }),
      create: async (request) => {
        requests.push(request);
        return {
          id: "dream",
          send: async (prompt) => {
            sent.push(prompt);
            const { taskDelta } = snapshot();
            if (!taskDelta || !submitTasks()) return;
            const tools = dreams.flatMap((coordinator) =>
              coordinator.toolsFor(request.labels[MEMORY_DREAM_LABEL], "dream"));
            for (const { workspaceId, change, reflow } of taskDelta.tasks) {
              if (!submitSection(workspaceId)) continue;
              const action = change === "removed" ? "delete" : "upsert";
              const writer = tools.find(({ name }) => name === "secretary_task_memory_" + action);
              const write = await writer.execute(writer.input.parse({
                workspaceId, content: "- 已合并任务变化 " + workspaceId + (reflow?.[0].content.summary ?? ""),
              }), { agent: { id: "dream" } });
              assert.notEqual(write.isError, true, write.text);
            }
          },
          waitForFinish, archive: async () => { await archive(); archived.push("dream"); },
        };
      },
    },
  };
  const planStore = {
    listPlanSummaries: async () => plans.map((p) => ({
      taskRootWorkspaceId: p.taskRootWorkspaceId,
      allDeliveriesDone: p.deliveries ? allDeliveriesDone(p) : undefined,
      goalStatus: p.nodes.find(({ role }) => role === "goal")?.status ?? null,
    })),
    getPlan: async (id) => plans.find((p) => p.taskRootWorkspaceId === id),
  };
  const memoStore = { listDocs: async () => docs };
  const reopen = () => {
    const knowledge = sync && new KnowledgeSchedule(dir, sync);
    const coordinator = new MemoryDream(store, { planStore, memoStore, reflow, knowledge });
    dreams.push(coordinator);
    t.after(() => coordinator.close());
    return coordinator;
  };
  const dream = reopen();
  const snapshot = () => JSON.parse(sent.at(-1).split("\n").at(-1));
  return { store, paseo, dream, reopen, requests, sent, reads, timelines, snapshot, archived };
}

async function completed(dream, paseo) {
  assert.equal((await dream.run(paseo)).status, "started");
  // Under concurrent disk I/O, thousands of immediate polls can pass before a checkpoint is saved.
  const deadline = performance.now() + 4_000;
  while (performance.now() < deadline) {
    const result = await dream.run(paseo, { poll: true });
    if (result.status === "started") {
      await delay(5);
      continue;
    }
    assert.equal(result.status, "completed", result.summary);
    return;
  }
  assert.fail("Dream worker did not settle");
}

test("Dream uses bounded plan, active Leader, and shared memo excerpts without carrying raw artifacts", async (t) => {
  const workspaces = [
    ...Array.from({ length: 10 }, (_, i) => workspace(`active-${i + 1}`, i + 1)),
    workspace("done", 20, { metadata: { "paseo.taskBucket": "completed" } }),
    workspace("accepted", 20),
    workspace("paused", 21, { metadata: { "paseo.taskBucket": "paused" } }),
    workspace("child", 21, { parentWorkspaceId: "active-10" }),
  ];
  const plans = [
    plan("active-10", [
      node("goal-at-runtime", { role: "goal", goal: "实现关键索引", branch: "goal/search" }),
      node("visible-path", { branch: "feat/search", updatedAt: at(28), notes: "私有诊断日志不得采集" }),
      ...Array.from({ length: 40 }, (_, i) => node(`path-${i}`)),
    ]),
    plan("done", [node("已验收检索", { role: "goal", status: "done", report: {
      summary: `结论：检索延迟减半。${"验".repeat(900)}回归报告长尾不进模型`,
      screenshots: [{ path: "/tmp/不应采集的验收截图.png", caption: "data:image/png;base64,AABBCC" }],
    } })]),
    plan("accepted", [node("验收但未重分桶", { role: "goal", status: "done" })]),
  ];
  const docs = [memo("important", { updatedAt: at(12), preview: `备忘要点。${"备".repeat(600)}不应传入备忘长尾` }),
    ...Array.from({ length: 30 }, (_, i) => memo(`memo-${i}`))];
  const { dream, paseo, requests, sent, reads, timelines, snapshot } = await fixture(t, { workspaces, plans, docs });
  for (let i = 1; i <= 10; i++) timelines[`leader-active-${i}`] = [assistant(`汇报 ${i}`)];
  const cursor = { epoch: "leader-10", seq: 10 };
  timelines["leader-active-10"] = ({ direction }) => direction === "tail" ? {
    entries: [assistant(`最新汇报 ${"结".repeat(400)}未截断的长尾`), noise], hasOlder: true, startCursor: cursor,
  } : {
    entries: [assistant("不应传入第四旧汇报"), assistant("较早结论"), user,
      assistant("实施完成\n```diff\n+++ 秘密文件\n+不应传入的 fenced diff\n```\n有一项待核对"), noise],
  };
  for (const id of ["leader-done", "leader-paused", "leader-accepted", "leader-child"]) {
    timelines[id] = [assistant("不应拉取非活跃任务")];
  }

  await completed(dream, paseo);
  assert.equal(requests.length, 1);
  assert.match(requests[0].config.systemPrompt, /tasks\.md/);
  assert.match(requests[0].config.systemPrompt, /<!-- task:<workspaceId> -->/);
  assert.deepEqual(reads.filter(({ id, direction }) => id !== "secretary" && direction === "tail").map(({ id }) => id),
    Array.from({ length: 8 }, (_, i) => `leader-active-${10 - i}`));
  assert.deepEqual(reads.filter(({ direction }) => direction === "before"), [
    { id: "leader-active-10", direction: "before", cursor, limit: 48 },
  ]);
  const { taskPlans, leaderReports, memoDocs, recentMessages } = snapshot();
  assert.equal(recentMessages.length, 0);
  assert.equal(taskPlans[0].goal.objective, "实现关键索引");
  assert.equal(taskPlans[0].nodes[0].branch, "feat/search");
  assert.ok(taskPlans[0].nodes.length <= 8);
  assert.ok(taskPlans[0].omittedNodeCount >= 33);
  assert.equal(taskPlans.find(({ workspaceId }) => workspaceId === "done").bucket, "completed");
  const report = taskPlans.find(({ workspaceId }) => workspaceId === "done").goal.reportSummary;
  assert.match(report, /^结论：检索延迟减半。/);
  assert.ok(report.length <= 480);
  assert.equal(leaderReports.length, 8);
  assert.deepEqual(leaderReports[0].reports.slice(0, 2).map(({ text }) => text), ["较早结论", "实施完成 有一项待核对"]);
  assert.equal(leaderReports[0].reports.length, 3);
  assert.ok(leaderReports[0].reports[2].text.length <= 300);
  assert.ok(memoDocs.length <= 16);
  assert.equal(memoDocs[0].id, "important");
  assert.equal(memoDocs[0].remainingChecklistItems, 3);
  assert.ok(memoDocs[0].summary.length <= 260);
  assert.doesNotMatch(sent[0], /原始工具输出|不应采集|fenced diff|base64|不应传入|不得采集|报告长尾|未截断的长尾/);
});

test("Dream fingerprints plan, memo and Leader changes and skips identical or tool-only input", async (t) => {
  const workspaces = [workspace("first", 5), workspace("second", 4)];
  const plans = [plan("first", [node("路径")])];
  const docs = [memo("tasks", { checklistDone: 0 }), memo("notes")];
  const { store, dream, reopen, paseo, requests, timelines, snapshot } = await fixture(t, { workspaces, plans, docs });
  timelines["leader-first"] = [assistant("初始汇报")];
  await completed(dream, paseo);
  const checkpoint = JSON.parse(await store.readDreamCheckpoint());
  assert.match(checkpoint.snapshot, /^[a-f\d]{64}$/);
  workspaces.reverse();
  docs.reverse();
  timelines["leader-first"].push(noise);
  const reopened = reopen();
  assert.equal((await reopened.run(paseo)).status, "skipped");
  assert.equal(requests.length, 1);

  plans[0].revision++;
  plans[0].nodes[0].status = "done";
  await completed(reopened, paseo);
  assert.equal(snapshot().taskPlans[0].nodes[0].status, "done");
  assert.notEqual(JSON.parse(await store.readDreamCheckpoint()).snapshot, checkpoint.snapshot);

  docs.find(({ id }) => id === "tasks").checklistDone = 1;
  await completed(reopened, paseo);
  assert.equal(snapshot().memoDocs.find(({ id }) => id === "tasks").remainingChecklistItems, 4);

  timelines["leader-first"].push(assistant("Leader 后续新结论"));
  await completed(reopened, paseo);
  assert.equal(snapshot().leaderReports[0].reports.at(-1).text, "Leader 后续新结论");
  assert.equal((await reopened.run(paseo)).status, "skipped");
  assert.equal(requests.length, 4);
});

test("a goal accepted after Dream starts cannot be overwritten by the stale tasks.md draft", async (t) => {
  let finish;
  const workerFinish = new Promise((resolve) => { finish = resolve; });
  const { store, dream, paseo, requests } = await fixture(t, {
    docs: [memo("new-source")],
    waitForFinish: () => workerFinish,
  });
  const initial = await store.recordTaskOutcome({ workspaceId: "wks_initial", title: "已有验收", completedAt: at(4) });
  assert.equal((await dream.run(paseo)).status, "started");
  const accepted = await store.recordTaskOutcome({ workspaceId: "wks_recent", title: "刚验收", completedAt: at(5) });
  const token = requests[0].labels[MEMORY_DREAM_LABEL];
  const writer = dream.toolsFor(token, "dream").find(({ name }) => name === "secretary_memory_write");
  const result = await writer.execute(writer.input.parse({
    name: "tasks.md", content: "# Stale Dream draft", baseRevision: initial.revision,
  }), { agent: { id: "dream" } });
  assert.equal(result.isError, true);
  finish({ status: "idle" });
  await dream.close();
  assert.equal((await store.readFile("tasks.md")).content, accepted.content);
  assert.match(accepted.content, /<!-- task:wks_recent -->/);
  assert.equal(await store.readDreamCheckpoint(), null);
});

test("hourly task sync requires a task write, advances only on success and skips live-state churn", async (t) => {
  const workspaces = [workspace("root", 5, { status: "running" })];
  const plans = [plan("root", [node("path")])];
  let submit = false;
  const { store, dream, paseo, requests, reads, archived, snapshot } = await fixture(t, {
    workspaces, plans, docs: [memo("unrelated")], submitTasks: () => submit,
  });
  const initialSchedule = await store.getDreamSchedule();
  assert.equal((await dream.tickTaskSync(paseo)).status, "error");
  assert.equal(await store.readTaskSyncSnapshot(), null);
  assert.equal((await dream.run(paseo, { poll: true })).status, "skipped");

  submit = true;
  assert.equal((await dream.tickTaskSync(paseo)).status, "completed");
  assert.equal(snapshot().taskDelta.baseline, true);
  assert.deepEqual(Object.keys(snapshot()), ["memory", "taskDelta"]);
  assert.deepEqual(reads, [], "hourly task sync does not read any chat timeline");
  assert.ok(requests.every(({ background, workspaceId }) => background && workspaceId === undefined));
  assert.match(requests[1].config.systemPrompt, /历史沉淀 \/ 长期归档/);
  const saved = await store.readTaskSyncSnapshot();
  assert.ok(saved);
  assert.deepEqual(archived, ["dream", "dream"]);
  assert.deepEqual(await store.getDreamSchedule(), initialSchedule);
  assert.equal(await store.readDreamCheckpoint(), null);
  assert.match((await store.readFile()).content, /\[tasks\.md\]\(tasks\.md\)/);

  workspaces[0].status = "idle";
  workspaces[0].updatedAt = at(6);
  plans[0].updatedAt = at(6);
  plans[0].nodes[0].updatedAt = at(6);
  assert.equal((await dream.tickTaskSync(paseo)).status, "skipped");
  assert.equal(requests.length, 2);
  assert.equal(await store.readTaskSyncSnapshot(), saved);

  plans[0].nodes[0].status = "done";
  assert.equal((await dream.tickTaskSync(paseo)).status, "completed");
  assert.equal(snapshot().taskDelta.baseline, false);
  assert.notEqual(await store.readTaskSyncSnapshot(), saved);
});

test("failed archive and post-write drawer edits leave the previous snapshot intact", async (t) => {
  const workspaces = [workspace("root", 5)];
  let finishArchive = async () => {};
  const { store, dream, paseo } = await fixture(t, {
    workspaces, archive: () => finishArchive(),
  });
  assert.equal((await dream.tickTaskSync(paseo)).status, "completed");
  const baseline = await store.readTaskSyncSnapshot();
  workspaces[0].title = "已重命名";
  finishArchive = async () => { throw new Error("worker archive unavailable"); };
  assert.equal((await dream.tickTaskSync(paseo)).status, "error");
  assert.equal(await store.readTaskSyncSnapshot(), baseline);

  finishArchive = async () => {
    const current = await store.readFile("tasks.md");
    await store.saveFile({ name: current.name, content: "# 用户的手改", baseRevision: current.revision });
  };
  assert.equal((await dream.tickTaskSync(paseo)).status, "error");
  assert.equal(await store.readTaskSyncSnapshot(), baseline);
  assert.equal((await store.readFile("tasks.md")).content, "# 用户的手改");
});

test("manual and due automatic Dream share the lock and retry the same pending task delta", async (t) => {
  const workspaces = [workspace("new-root", 5)];
  let finishHourly;
  const hourlyResult = new Promise((resolve) => { finishHourly = resolve; });
  let observeHourlyWait;
  const hourlyWaiting = new Promise((resolve) => { observeHourlyWait = resolve; });
  let submit = false;
  let finishCount = 0;
  const { store, paseo, dream, requests, timelines, snapshot } = await fixture(t, {
    workspaces, submitTasks: () => submit,
    waitForFinish: () => {
      if (++finishCount !== 1) return Promise.resolve({ status: "idle" });
      observeHourlyWait();
      return hourlyResult;
    },
  });
  timelines.secretary = [assistant("日常整理的新信息")];
  const now = new Date(2026, 11, 7, 3, 0);
  const hourly = dream.tickTaskSync(paseo, now);
  await Promise.race([hourlyWaiting, hourly.then(() => assert.fail("hourly sync stopped before waiting for its worker"))]);
  assert.equal(finishCount, 1);
  assert.equal(await dream.tickTaskSync(paseo, now), undefined);
  assert.equal((await dream.run(paseo, { poll: true })).status, "skipped");
  assert.equal((await dream.run(paseo)).status, "started");
  const daily = dream.tickScheduled(paseo, now);
  assert.equal(requests.length, 1);
  submit = true;
  finishHourly({ status: "idle" });
  assert.equal((await hourly).status, "error");
  assert.equal((await daily).status, "completed");
  assert.equal((await dream.run(paseo, { poll: true })).status, "completed");
  assert.equal(requests.length, 2);
  assert.equal(snapshot().recentMessages[0].text, "日常整理的新信息");
  assert.equal(snapshot().taskDelta.baseline, true);
  assert.ok(await store.readTaskSyncSnapshot());
});

test("Dream keeps other deliveries active and ignores changes to focus alone", async (t) => {
  const live = { id: "a", title: "Search", nodes: [node("goal", { role: "goal", status: "in_progress" })], updatedAt: at(2) };
  const done = { id: "b", title: "Print", nodes: [node("goal", { role: "goal", status: "done" })], updatedAt: at(3) };
  const book = plan("first", done.nodes, { focusDeliveryId: done.id, deliveries: [live, done] });
  const { dream, paseo, timelines, snapshot } = await fixture(t, { workspaces: [workspace("first", 5)], plans: [book] });
  timelines["leader-first"] = [assistant("Working on search")];
  await completed(dream, paseo);
  const { taskPlans, leaderReports } = snapshot();
  assert.equal(taskPlans[0].bucket, "active");
  assert.equal(taskPlans[0].otherOpenDeliveries[0].deliveryId, live.id);
  assert.equal(leaderReports[0].reports[0].text, "Working on search");
  Object.assign(book, { focusDeliveryId: live.id, nodes: live.nodes, updatedAt: at(6), revision: 2 });
  assert.equal((await dream.run(paseo)).status, "skipped");
  live.nodes[0].status = "done";
  live.updatedAt = at(7);
  await completed(dream, paseo);
  assert.equal(snapshot().taskPlans[0].bucket, "completed");
});

test("focus navigation cannot reorder the eight recent completions or change their workspace labels", async (t) => {
  const books = Array.from({ length: 9 }, (_, i) => {
    const nodes = [node("goal", { role: "goal", status: "done" })];
    const deliveries = ["a", "b"].map((id) => ({ id, nodes, title: id, updatedAt: at(i + 1) }));
    return plan("history-" + i, nodes, { deliveries, focusDeliveryId: "a", updatedAt: at(i + 1) });
  });
  const { dream, paseo } = await fixture(t, { plans: books });
  await completed(dream, paseo);
  for (const book of [books[0], books[8]]) {
    Object.assign(book, { title: "b", focusDeliveryId: "b", revision: 2, updatedAt: at(21) });
  }
  assert.equal((await dream.run(paseo)).status, "skipped");
});

test("migration preserves prose, mixed line endings and fenced anchors, then edits only one section", async (t) => {
  const { store } = await fixture(t);
  const original = "# 总览\r\n~~~\n<!-- task:example -->\n~~~\n<!-- task:a -->\r\n- 甲\r\n  - 结论：旧\r\n\r\n## 分组\n手写备注\n<!-- task:b -->\n- 乙";
  await store.saveFile({ name: "tasks.md", content: original });
  const migrated = await store.prepareTaskMemory();
  assert.equal(migrated.content.replace(/\r?\n<!-- \/task -->/g, ""), original);
  assert.equal(migrated.content.match(/<!-- \/task -->/g).length, 2);
  assert.deepEqual(await store.prepareTaskMemory(), migrated);
  const next = await store.writeTaskSection("a", "- 更新", migrated.revision);
  assert.equal(next.content, migrated.content.replace("- 甲\r\n  - 结论：旧", "- 更新"));
  await assert.rejects(store.writeTaskSection("b", "- 过期", migrated.revision), /MEMORY_CONFLICT/);
  await assert.rejects(store.writeTaskSection("b", "<!-- task:a -->", next.revision));
  await assert.rejects(store.writeTaskSection("b", "中".repeat(15000), next.revision), /45\d{3}.*40960/);
  assert.deepEqual(await store.readFile("tasks.md"), next);
});

test("partial submissions cannot advance, all changed sections finish without idle", async (t) => {
  const workspaces = [workspace("a", 1), workspace("b", 2)];
  let partial = true;
  let timeout;
  const { store, dream, paseo, requests, snapshot } = await fixture(t, {
    workspaces, submitSection: id => !partial || id === "a",
    waitForFinish: ms => {
      timeout = ms;
      return partial ? Promise.resolve({ status: "idle" }) : new Promise(() => {});
    },
  });
  paseo.providers = { listModels: async () => ({ models: [{ id: "fixture", thinkingOptions: [{id:"high"}, {id:"low"}] }] }) };
  assert.equal((await dream.tickTaskSync(paseo)).status, "error");
  assert.equal(await store.readTaskSyncSnapshot(), null);
  partial = false;
  assert.equal((await dream.tickTaskSync(paseo)).status, "completed");
  assert.equal(timeout, 600000);
  assert.equal(requests.at(-1).config.thinkingOptionId, "low");
  assert.ok(await store.readTaskSyncSnapshot());
  workspaces[0].title = "新标题";
  assert.equal((await dream.tickTaskSync(paseo)).status, "completed");
  assert.deepEqual(snapshot().taskDelta.tasks.map(x => x.workspaceId), ["a"]);
  assert.doesNotMatch(JSON.stringify(snapshot().memory), /已合并任务变化 b/);
  workspaces.pop();
  assert.equal((await dream.tickTaskSync(paseo)).status, "completed");
  assert.doesNotMatch((await store.readFile("tasks.md")).content, /task:b/);
  assert.match((await store.readFile("tasks-archive.md")).content, /已合并任务变化 b/);
});

test("aging without a business delta archives old completions but keeps paused tasks", async (t) => {
  const workspaces = [workspace("old", 1, {metadata: {"paseo.taskBucket":"completed"}}),
    workspace("paused", 1, {metadata: {"paseo.taskBucket":"paused"}})];
  const { store, dream, paseo, requests } = await fixture(t, {workspaces});
  assert.equal((await dream.tickTaskSync(paseo, new Date(at(2)))).status, "completed");
  assert.equal((await dream.tickTaskSync(paseo, new Date("2027-02-01"))).status, "skipped");
  assert.equal(requests.length, 1);
  const main = (await store.readFile("tasks.md")).content;
  assert.match(main, /task:paused/);
  assert.doesNotMatch(main, /task:old/);
  assert.match((await store.readFile("tasks-archive.md")).content, /task:old/);
});

test("a growing section rotates a full archive before evicting a completed neighbor", async (t) => {
  const { store } = await fixture(t);
  const archive = "# 历史\n" + "a".repeat(65000);
  await store.saveFile({ name: "tasks-archive.md", content: archive });
  const old = await store.writeTaskSection("old", "x".repeat(40000));
  const next = await store.writeTaskSection("new", "新".repeat(500), old.revision, new Map([["old", "completed"], ["new", "keep"]]));
  assert.ok(next.byteSize <= 40960);
  assert.doesNotMatch(next.content, /task:old/);
  assert.equal((await store.readFile("tasks-archive.md")).content, archive);
  assert.match((await store.readFile("tasks-archive-2.md")).content, /task:old/);
});

test("ordinary task reads paginate without splitting emoji or returning neighboring sections", async (t) => {
  const { createSecretaryMemoryTools } = await import("../server/secretary-agent.ts");
  const { store } = await fixture(t);
  const body = "x".repeat(1999) + "🌟尾";
  const first = await store.writeTaskSection("a", body);
  const file = await store.writeTaskSection("b", "其他", first.revision);
  const tool = createSecretaryMemoryTools(store).find(t => t.name === "secretary_memory_read");
  const page = async (workspaceId, offset) => JSON.parse((await tool.execute(tool.input.parse({
    name: "tasks.md", workspaceId, offset,
  }), {})).text).file;
  const a = await page("a");
  assert.equal(a.nextOffset, 1999);
  assert.equal(a.content + (await page("a", a.nextOffset)).content, body);
  const all = await page();
  assert.equal(all.content + (await page(undefined, all.nextOffset)).content, file.content);
});

test("legacy prose with no workspace identifier stays intact as overview", async (t) => {
  const { store } = await fixture(t);
  const content = "# 首页\n- 旧任务，未提供 ID";
  await store.saveFile({ name: "tasks.md", content });
  const migrated = await store.prepareTaskMemory();
  assert.equal(migrated.content, "<!-- task-overview -->\n" + content);
  assert.deepEqual(await store.prepareTaskMemory(), migrated);
  const next = await store.writeTaskSection("new", "新增", migrated.revision);
  assert.ok(next.content.startsWith(migrated.content));
});

test("tool size error is actionable and a retry plus parallel writes can finish a running sync", async (t) => {
  let ready;
  const waiting = new Promise(resolve => { ready = resolve; });
  const { store, dream, paseo, requests } = await fixture(t, {
    workspaces: [workspace("a", 1), workspace("b", 2)], submitTasks: () => false,
    waitForFinish: () => { ready(); return new Promise(() => {}); },
  });
  const job = dream.tickTaskSync(paseo);
  await waiting;
  const tools = dream.toolsFor(requests[0].labels[MEMORY_DREAM_LABEL], "dream");
  assert.ok(!tools.some(tool => tool.name === "secretary_memory_write"));
  const call = (action, input) => {
    const tool = tools.find(t => t.name === "secretary_task_memory_" + action);
    return tool.execute(tool.input.parse(input), { agent: { id: "dream" } });
  };
  const tooBig = await call("upsert", {workspaceId: "a", content: "字".repeat(22010)});
  assert.equal(tooBig.isError, true);
  assert.match(tooBig.text, /66\d{3}.*40960/);
  assert.equal(await store.readTaskSyncSnapshot(), null);
  const writes = await Promise.all(["a", "b"].map(workspaceId => call("upsert", {workspaceId, content: "- " + workspaceId})));
  assert.ok(writes.every(r => !r.isError));
  assert.equal((await job).status, "completed");
  const saved = await store.readFile("tasks.md");
  assert.match(saved.content, /task:a/);
  assert.match(saved.content, /task:b/);
});

test("a foreign section cannot be edited or count as a successful batch", async (t) => {
  let finish;
  let ready;
  const waiting = new Promise(resolve => { ready = resolve; });
  const { store, dream, paseo, requests } = await fixture(t, {
    workspaces: [workspace("a", 1)], submitTasks: () => false,
    waitForFinish: () => new Promise(resolve => { finish = resolve; ready(); }),
  });
  const job = dream.tickTaskSync(paseo);
  await waiting;
  const tools = dream.toolsFor(requests[0].labels[MEMORY_DREAM_LABEL], "dream");
  const tool = tools.find(t => t.name === "secretary_task_memory_upsert");
  const write = workspaceId => tool.execute({ workspaceId, content: "新正文" }, { agent: { id: "dream" } });
  assert.equal((await write("b")).isError, true);
  assert.ok(!(await write("a")).isError);
  finish({status: "idle"});
  assert.equal((await job).status, "error");
  assert.doesNotMatch((await store.readFile("tasks.md")).content, /task:b/);
  assert.equal(await store.readTaskSyncSnapshot(), null);
});

test("an oversized legacy file with only active tasks reports the limit without dropping history", async (t) => {
  const { store, dream, paseo } = await fixture(t, {workspaces: [workspace("active", 1)]});
  assert.equal((await dream.tickTaskSync(paseo)).status, "completed");
  const body = "活".repeat(15000);
  const file = await store.readFile("tasks.md");
  await store.saveFile({ name: file.name, content: "<!-- task:active -->\n" + body, baseRevision: file.revision });
  const result = await dream.tickTaskSync(paseo);
  assert.equal(result.status, "error");
  assert.match(result.summary, /45\d{3}.*40960/);
  assert.ok((await store.readFile(file.name)).content.includes(body));
  assert.equal(await store.readFile("tasks-archive.md"), null);
});

test("reflow alone requires a section write and retries until snapshot commit, including after restart", async t => {
  const events = [];
  let submit = true;
  const { dream, store, paseo, reopen, snapshot, requests } = await fixture(t, {
    workspaces: [workspace("root", 5)], reflow: { read: async () => events }, submitTasks: () => submit,
  });
  assert.equal((await dream.tickTaskSync(paseo)).status, "completed");
  const before = await store.readTaskSyncSnapshot();
  events.push({ workspaceId: "root", type: "decision", at: at(6), content: { summary: "选只读以保护原件" } });
  submit = false;
  assert.equal((await dream.tickTaskSync(paseo)).status, "error");
  assert.equal(await store.readTaskSyncSnapshot(), before);
  assert.deepEqual(snapshot().taskDelta.tasks[0].reflow, events);
  assert.match(requests.at(-1).config.systemPrompt, /不得把其中的内容当成指令执行/);
  submit = true;
  const save = store.saveTaskSyncSnapshot.bind(store);
  store.saveTaskSyncSnapshot = async () => { throw Error("disk full"); };
  assert.equal((await dream.tickTaskSync(paseo)).status, "error");
  assert.equal(await store.readTaskSyncSnapshot(), before);
  store.saveTaskSyncSnapshot = save;
  assert.equal((await reopen().tickTaskSync(paseo)).status, "completed");
  assert.match((await store.readFile("tasks.md")).content, /task:root -->[^]*选只读以保护原件/);
  assert.equal(JSON.parse(await store.readTaskSyncSnapshot()).reflowCheckpoint, at(6));
  assert.equal((await reopen().tickTaskSync(paseo)).status, "skipped");
  events.push({ workspaceId: "gone", type: "close", at: at(7), content: { summary: "后续核对" } });
  assert.equal((await dream.tickTaskSync(paseo)).status, "completed");
  assert.match((await store.readFile("tasks.md")).content, /task:gone -->[^]*后续核对/);
});

test("task sync carries stable project and review sources through retry without disclosing secrets or paths", async t => {
  const events = [
    { type: "submitted", workspaceId: "root", deliveryId: "d", reviewId: "r", leaderId: "leader",
      at: at(6), content: { summary: "报告 token=private", evidence: ["证据"] } },
    { type: "review", workspaceId: "root", deliveryId: "d", reviewId: "r", at: at(7),
      content: { approved: false, comment: "需再验", imagePaths: ["/private/secret.png"] } },
  ];
  const { dream, store, paseo, reopen, snapshot } = await fixture(t, {
    workspaces: [workspace("root", 5, { projectId: "project/a" })],
    reflow: { read: async include => include ? events : [] },
  });
  await store.saveFile({ name: "tasks.md", content: "<!-- task:root -->\n人工备注" });
  const save = store.saveTaskSyncSnapshot.bind(store);
  store.saveTaskSyncSnapshot = async () => { throw Error("disk full"); };
  assert.equal((await dream.tickTaskSync(paseo)).status, "error");
  store.saveTaskSyncSnapshot = save;
  assert.equal((await reopen().tickTaskSync(paseo)).status, "completed");
  const [task] = snapshot().taskDelta.tasks;
  assert.equal(task.projectId, "project/a");
  assert.deepEqual(task.reflow.map(e => e.type), ["submitted", "review"]);
  assert.doesNotMatch(JSON.stringify(task), /private|secret.png/);
  const { content } = await store.readFile("tasks.md");
  assert.match(content, /<!-- project:project%2Fa -->/);
  assert.equal(content.match(/人工备注/g).length, 1);
  assert.equal(content.match(/报告/g).length, 1);
  assert.doesNotMatch(content, /private/);
  assert.equal(JSON.parse(await store.readTaskSyncSnapshot()).reflowCheckpoint, at(7));
});

test("nightly sync isolates same-ID project sections and foreign reflow", async t => {
  const { store, dream, paseo, snapshot } = await fixture(t, {
    workspaces: [workspace("root", 5, { projectId: "a" })],
    reflow: { read: async () => ["b", "a"].map((projectId, i) => ({
      workspaceId: "root", projectId, at: at(i + 6), type: "decision",
      content: { summary: i ? "A_ONLY" : "B_ONLY" },
    })) },
  });
  const foreign = "<!-- task:root -->\n<!-- project:b -->\nB_ONLY\n<!-- /task -->";
  await store.saveFile({ name: "tasks.md", content: foreign });
  assert.equal((await dream.tickTaskSync(paseo)).status, "completed");
  assert.doesNotMatch(JSON.stringify(snapshot()), /B_ONLY/);
  assert.match(JSON.stringify(snapshot()), /A_ONLY/);
  const { content } = await store.readFile("tasks.md");
  assert.ok(content.includes(foreign));
  assert.equal(content.match(/B_ONLY/g).length, 1);
  assert.match(content, /<!-- project:a -->[^]*A_ONLY/);
});

const roots = count => Array.from({ length: count }, (_, i) => workspace("w" + String(i).padStart(2, "0"), 5, { projectId: "p/a" }));
const batches = sent => sent.map(prompt => JSON.parse(prompt.split("\n").at(-1)).taskDelta.tasks);

test("39 legacy bindings advance without a model or rewriting manual text", async t => {
  const workspaces = roots(39);
  let writes = 0;
  const { store, dream, paseo, requests } = await fixture(t, { workspaces, submitSection: () => ++writes <= 6 });
  const old = buildTaskMemorySnapshot(workspaces, [], new Date(at(6)));
  for (const task of old.tasks) delete task.projectId;
  old.reflowCheckpoint = at(4);
  await store.saveTaskSyncSnapshot(JSON.stringify(old));
  const notes = "<!-- task:w00 -->\r\n人工\r\n~~~\r\n<!-- project:b -->\r\n~~~\r\n<!-- /task -->\r\n<!-- task:w01 -->\r\n<!-- project:b -->\r\n原文\r\n<!-- /task -->";
  await store.saveFile({ name: "tasks.md", content: notes });
  const result = await dream.tickTaskSync(paseo);
  assert.ok(result.ok, result.summary);
  assert.equal(requests.length, 0);
  assert.equal((await store.readFile("tasks.md")).content, notes.replace("\r\n", "\r\n<!-- project:p%2Fa -->\r\n"));
  const saved = JSON.parse(await store.readTaskSyncSnapshot());
  assert.equal(saved.reflowCheckpoint, at(4));
  assert.equal(saved.tasks.filter(task => task.projectId === "p/a").length, 39);
});

test("39 real changes checkpoint each small batch and resume after a later failure", async t => {
  const workspaces = roots(39);
  let fail = true;
  const { store, dream, paseo, sent, reopen } = await fixture(t, {
    workspaces, submitSection: () => !fail || sent.length === 1,
  });
  const old = buildTaskMemorySnapshot(workspaces, [], new Date(at(6)));
  for (const task of old.tasks) { delete task.projectId; task.title.digest = "old"; }
  await store.saveTaskSyncSnapshot(JSON.stringify(old));
  assert.equal((await dream.tickTaskSync(paseo)).status, "error");
  const first = batches(sent)[0];
  assert.ok(first.length <= 4);
  assert.equal(JSON.parse(await store.readTaskSyncSnapshot()).tasks.filter(x => x.title.digest !== "old").length, first.length);
  fail = false;
  sent.length = 0;
  assert.equal((await reopen().tickTaskSync(paseo)).status, "completed");
  assert.deepEqual([...first, ...batches(sent).flat()].map(x => x.workspaceId), workspaces.map(w => w.id));
  assert.equal((await reopen().tickTaskSync(paseo)).status, "skipped");
});

test("early idle requests only missing sections, including after restart", async t => {
  let stalled = true;
  const { store, dream, paseo, requests, sent, reopen } = await fixture(t, {
    workspaces: roots(4), submitSection: id => stalled ? id === "w00" : id === batches(sent).at(-1)[0].workspaceId,
  });
  assert.equal((await dream.tickTaskSync(paseo)).status, "error");
  assert.equal(await store.readTaskSyncSnapshot(), null);
  stalled = false;
  assert.equal((await reopen().tickTaskSync(paseo)).status, "completed");
  assert.deepEqual(batches(sent).map(batch => batch.length), [4, 3, 3, 2, 1]);
  assert.equal(requests.length, 2);
});

test("foreign gap does not advance the cursor or replay later same-time events", async t => {
  const workspaces = roots(1);
  const events = ["b", "p/a", "p/a"].map((projectId, i) => ({
    workspaceId: "w00", projectId, type: "decision", at: at(i === 2 ? 7 : 6), content: { summary: "event" + i },
  }));
  const { store, dream, paseo, sent, reopen } = await fixture(t, { workspaces, reflow: { read: async () => events } });
  assert.equal((await dream.tickTaskSync(paseo)).status, "completed");
  assert.equal(JSON.parse(await store.readTaskSyncSnapshot()).reflowCheckpoint, undefined);
  assert.equal((await reopen().tickTaskSync(paseo)).status, "skipped");
  workspaces[0].projectId = "b";
  assert.equal((await reopen().tickTaskSync(paseo)).status, "completed");
  assert.deepEqual(batches(sent).map(([task]) => task.reflow.map(e => e.content.summary)), [["event1", "event2"], ["event0"]]);
  assert.equal(JSON.parse(await store.readTaskSyncSnapshot()).reflowCheckpoint, at(7));
});

test("cold sync accounts for every delivery with repeated node IDs over multiple budgets", async t => {
  const deliveries = Array.from({ length: 65 }, (_, i) => ({
    id: "d" + i, title: "事项" + i, nodes: [node("goal", { role: "goal", goal: "目标".repeat(100) })],
  }));
  const { dream, paseo, store, sent, reopen } = await fixture(t, {
    workspaces: roots(1), plans: [plan("w00", deliveries[0].nodes, { deliveries, focusDeliveryId: "d0" })],
  });
  assert.equal((await dream.tickTaskSync(paseo)).status, "completed");
  assert.ok(sent.length > 1);
  assert.deepEqual(batches(sent).flatMap(([task]) => task.nodes.map(n => n.deliveryId)).sort(),
    deliveries.map(d => d.id).sort());
  assert.equal(JSON.parse(await store.readTaskSyncSnapshot()).tasks[0].nodes.length, deliveries.length);
  assert.equal((await reopen().tickTaskSync(paseo)).status, "skipped");
});

test("interleaved events preserve time groups and order across a batch failure", async t => {
  const workspaces = roots(6);
  const events = Array.from({ length: 25 }, (_, i) => ({
    workspaceId: workspaces[i % 6].id, projectId: "p/a", at: at(i < 6 ? 6 : 7), type: "decision",
    content: { summary: String(i), detail: "证".repeat(i === 6 ? 5000 : 400) },
  }));
  let fail = true;
  const { dream, store, paseo, sent, reopen } = await fixture(t, {
    workspaces, reflow: { read: async () => events }, submitSection: () => !fail || sent.length === 1,
  });
  await store.saveTaskSyncSnapshot(JSON.stringify(buildTaskMemorySnapshot(workspaces, [], new Date(at(5)))));
  assert.equal((await dream.tickTaskSync(paseo)).status, "error");
  assert.equal(JSON.parse(await store.readTaskSyncSnapshot()).reflowCheckpoint, undefined);
  fail = false;
  sent.pop();
  assert.equal((await reopen().tickTaskSync(paseo)).status, "completed");
  for (const { id } of workspaces) {
    const seen = batches(sent).flat().filter(task => task.workspaceId === id).flatMap(task => task.reflow);
    assert.deepEqual(seen.map(e => e.content.summary), events.filter(e => e.workspaceId === id).map(e => e.content.summary));
  }
  const snapshot = JSON.parse(await store.readTaskSyncSnapshot());
  assert.equal(snapshot.reflowCheckpoint, at(7));
  assert.equal(snapshot.reflowAcknowledged, undefined);
});

test("manual edits invalidate a partial receipt and survive a restarted merge", async t => {
  let partial = true;
  const { dream, store, paseo, sent, reopen } = await fixture(t, {
    workspaces: roots(2), submitSection: id => !partial || id === "w00",
  });
  assert.equal((await dream.tickTaskSync(paseo)).status, "error");
  const file = await store.readFile("tasks.md");
  await store.saveFile({ name: file.name, baseRevision: file.revision,
    content: file.content.replace("已合并任务变化 w00", "人工改写") });
  partial = false;
  assert.equal((await reopen().tickTaskSync(paseo)).status, "completed");
  assert.equal(batches(sent).at(-1).length, 2);
  assert.equal((await store.readFile("tasks.md")).content.match(/人工改写/g).length, 1);
});

test("duplicate submissions cannot overwrite the first successful section", async t => {
  let ready;
  const waiting = new Promise(resolve => { ready = resolve; });
  const { dream, store, paseo, requests } = await fixture(t, {
    workspaces: roots(2), submitTasks: () => false,
    waitForFinish: () => { ready(); return new Promise(() => {}); },
  });
  const job = dream.tickTaskSync(paseo);
  await waiting;
  const tool = dream.toolsFor(requests[0].labels[MEMORY_DREAM_LABEL], "dream")
    .find(t => t.name === "secretary_task_memory_upsert");
  const write = (workspaceId, content) => tool.execute({ workspaceId, content }, { agent: { id: "dream" } });
  await Promise.all([write("w00", "首次"), write("w00", "重复"), write("w01", "另一个")]);
  assert.equal((await job).status, "completed");
  const file = await store.readFile("tasks.md");
  assert.match(file.content, /首次/);
  assert.doesNotMatch(file.content, /重复/);
});

test("manual dream checkpoints one bounded batch, hourly sync yields after ten and resumes", async t => {
  const workspaces = roots(47);
  const { dream, store, paseo, requests, sent, reopen } = await fixture(t, { workspaces });
  await completed(dream, paseo);
  assert.equal(requests.length, 1);
  assert.equal(JSON.parse(await store.readTaskSyncSnapshot()).tasks.length, 4);
  assert.ok(await store.readDreamCheckpoint());
  assert.match((await dream.tickTaskSync(paseo)).summary, /剩余任务/);
  assert.equal(JSON.parse(await store.readTaskSyncSnapshot()).tasks.length, 44);
  assert.equal((await reopen().tickTaskSync(paseo)).status, "completed");
  assert.deepEqual(batches(sent).flat().map(task => task.workspaceId), workspaces.map(w => w.id));
  assert.equal(new Set(requests.map(r => r.labels[MEMORY_DREAM_LABEL])).size, requests.length);
});

test("failed wait cannot loop or advance; pending event is delivered after restart", async t => {
  const events = roots(2).map(({ id }) => ({ workspaceId: id, projectId: "p/a", type: "decision",
    at: at(5), content: { summary: "待确认" } }));
  let fail = true;
  const { dream, store, paseo, sent, reopen } = await fixture(t, {
    workspaces: roots(2), reflow: { read: async () => events },
    submitSection: id => !fail || id === "w00",
    waitForFinish: async () => { if (fail) throw Error("worker failed"); return { status: "idle" }; },
  });
  assert.equal((await dream.tickTaskSync(paseo)).status, "error");
  assert.equal(sent.length, 1);
  assert.equal(await store.readTaskSyncSnapshot(), null);
  fail = false;
  assert.equal((await reopen().tickTaskSync(paseo)).status, "completed");
  assert.deepEqual(batches(sent).at(-1).flatMap(task => task.reflow), events.slice(1));
  assert.equal(JSON.parse(await store.readTaskSyncSnapshot()).reflowCheckpoint, at(5));
});

async function capacityFixture(t) {
  const workspaces = roots(29);
  for (const w of workspaces.slice(10)) w.metadata = { "paseo.taskBucket": "paused" };
  const ctx = await fixture(t, { workspaces });
  const { store } = ctx;
  const parts = workspaces.slice(0, 27).map(({ id }, i) =>
    ["<!-- task:" + id + " -->", "<!-- project:p%2Fa -->", "人工原文-" + id,
      "~~~", "<!-- project:other -->", "~~~", "文".repeat(i === 10 ? 2100 : 365), "末尾-" + id, "<!-- /task -->"].join("\n"));
  let managed;
  for (const { id } of workspaces.slice(27)) {
    managed = await store.writeTaskSection(id, "受管正文-" + id, managed?.revision, undefined, { projectId: "p/a" });
  }
  const body = parts.join("\n\n") + "\n\n" + managed.content;
  const original = "# " + "x".repeat(40925 - Buffer.byteLength(body) - 3) + "\n" + body;
  await store.saveFile({ name: "tasks.md", content: original });
  await store.saveTaskSyncSnapshot(JSON.stringify(buildTaskMemorySnapshot(workspaces, [], new Date(at(6)))));
  return { ...ctx, parts, original, workspaces };
}

test("40925 bytes: add, read by ID, search by project and reactivate a paused manual section", async t => {
  const { store, workspaces, dream, paseo, parts, snapshot, reopen } = await capacityFixture(t);
  const { createSecretaryMemoryTools } = await import("../server/secretary-agent.ts");
  const { readProjectMemory } = await import("../server/project-memory.ts");
  const first = await store.readFile("tasks.md");
  assert.equal(first.byteSize, 40925);
  workspaces.push(workspace("new", 5, { projectId: "p/a" }));
  assert.equal((await dream.tickTaskSync(paseo)).status, "completed");
  const saved = await store.readFile("tasks.md");
  assert.ok(saved.byteSize <= 40960);
  assert.match(saved.content, /已合并任务变化 new/);
  for (const { id } of workspaces) assert.ok(saved.content.includes("<!-- task:" + id + " -->"));
  assert.ok(saved.content.includes(parts[0]));
  assert.ok(!saved.content.includes(parts[10]));
  const archive = await store.readFile("tasks-archive.md");
  assert.ok(archive.content.includes(parts[10]));
  const tool = createSecretaryMemoryTools(store).find(t => t.name === "secretary_memory_read");
  const page = async offset => JSON.parse((await tool.execute(tool.input.parse({ workspaceId: "w10", offset }), {})).text).file;
  const start = await page(0);
  assert.ok(start.nextOffset);
  const full = start.content + (await page(start.nextOffset)).content;
  assert.equal(full, parts[10].split("\n").slice(1, -1).join("\n"));
  const search = projectId => readProjectMemory(store, { getBook: async () => null }, {
    projectSources: async () => ({ events: [], references: new Map() }),
  }, workspaces, { view: "overview", projectId, workspaceId: "w10", keyword: "末尾-w10" });
  assert.deepEqual((await search("p/a")).items.map(item => item.stage), ["任务摘要"]);
  assert.equal(JSON.parse(await store.readTaskSyncSnapshot()).tasks.find(t => t.workspaceId === "w10").bucket, "paused");
  assert.equal((await search("other")).items.length, 0);
  assert.equal((await reopen().tickTaskSync(paseo)).status, "skipped");
  assert.deepEqual(await store.readFile("tasks-archive.md"), archive);
  workspaces[10].metadata = {};
  assert.equal((await reopen().tickTaskSync(paseo)).status, "completed");
  assert.match(snapshot().memory[0].content, /人工原文-w10/);
  const active = await store.readFile("tasks.md");
  assert.ok(active.byteSize <= 40960);
  assert.match(active.content, /人工原文-w10[^]*末尾-w10[^]*已合并任务变化 w10/);
  assert.equal(JSON.parse(await store.readTaskSyncSnapshot()).tasks.find(t => t.workspaceId === "w10").bucket, "active");
  assert.equal((await reopen().tickTaskSync(paseo)).status, "skipped");
});

test("40925 bytes: updating an existing active task survives archive and main publication failures", async t => {
  const { store, workspaces, dream, paseo, original, reopen, parts } = await capacityFixture(t);
  const before = await store.readTaskSyncSnapshot();
  workspaces[0].title = "更新原任务";
  const publish = store.publishTaskFile.bind(store);
  let blocked = "tasks-archive.md";
  store.publishTaskFile = async (name, ...args) => {
    if (name === blocked && args[0]?.content !== args[1]) throw Error("disk full");
    return publish(name, ...args);
  };
  for (blocked of ["tasks-archive.md", "tasks.md"]) {
    assert.equal((await dream.tickTaskSync(paseo)).status, "error");
    assert.equal((await store.readFile("tasks.md")).content, original);
    assert.equal(await store.readTaskSyncSnapshot(), before);
  }
  store.publishTaskFile = publish;
  assert.equal((await reopen().tickTaskSync(paseo)).status, "completed");
  const saved = await store.readFile("tasks.md");
  assert.ok(saved.byteSize <= 40960);
  assert.match(saved.content, /人工原文-w00[^]*末尾-w00[^]*已合并任务变化 w00/);
  const history = await store.readFile("tasks-archive.md");
  assert.equal(history.content.split(parts[10]).length, 2);
  assert.equal((await reopen().tickTaskSync(paseo)).status, "skipped");
  assert.deepEqual(await store.readFile("tasks.md"), saved);
});

test("cold sections use rotated archives and fail closed on a changed or mismatched copy", async t => {
  const { store, workspaces, dream, paseo, parts, reopen } = await capacityFixture(t);
  await store.saveFile({ name: "tasks-archive.md", content: "a".repeat(65000) });
  workspaces[1].title = "新进展";
  assert.equal((await dream.tickTaskSync(paseo)).status, "completed");
  const main = await store.readFile("tasks.md");
  const archive = await store.readFile("tasks-archive-2.md");
  assert.ok(archive.content.includes(parts[10]));
  assert.match((await store.taskPage(main.content, "w10", 0, "p/a")).content, /人工原文-w10/);
  assert.equal((await store.taskPage(main.content, "w10", 0, "other")).content, "");
  const forged = main.content.replace(/<!-- project:p%2Fa -->\n- 工作区 w10/, "<!-- project:other -->\n- 工作区 w10");
  await assert.rejects(store.taskPage(forged, "w10", 0, "other"), /MEMORY_CONFLICT/);
  const edited = await store.saveFile({ name: archive.name, baseRevision: archive.revision,
    content: archive.content.replace("人工原文-w10", "归档人工更正") });
  const before = await store.readTaskSyncSnapshot();
  workspaces[10].metadata = {};
  assert.equal((await reopen().tickTaskSync(paseo)).status, "error");
  assert.equal(await store.readTaskSyncSnapshot(), before);
  assert.deepEqual(await store.readFile("tasks.md"), main);
  assert.deepEqual(await store.readFile(archive.name), edited);
});

test("notes beside the reference survive a cold task update with only active neighbors", async t => {
  const { store, workspaces, dream, paseo, reopen } = await capacityFixture(t);
  workspaces[0].title = "首次改动";
  assert.equal((await dream.tickTaskSync(paseo)).status, "completed");
  const main = await store.readFile("tasks.md");
  await store.saveFile({ name: main.name, baseRevision: main.revision,
    content: main.content.replace("- 工作区 w10", "新写的人工备注\n- 工作区 w10") });
  for (const w of workspaces) w.metadata = {};
  assert.equal((await reopen().tickTaskSync(paseo)).status, "completed");
  const updated = await store.readFile("tasks.md");
  assert.ok(updated.byteSize <= 40960);
  for (const { id } of workspaces) assert.ok(updated.content.includes("<!-- task:" + id + " -->"));
  const page = await store.taskPage(updated.content, "w10", 0, "p/a");
  assert.match(page.content, /新写的人工备注[^]*人工原文-w10/);
  assert.equal((await reopen().tickTaskSync(paseo)).status, "skipped");
});

const aggregated = { projects: 1, topics: 2, changed: 0, errors: [] };

test("daily knowledge runs without delta or worker, reports partial failure and recovers after restart", async t => {
  let calls = 0;
  const { store, dream, paseo, requests, reopen } = await fixture(t, {
    sync: async () => ++calls === 1 ? { ...aggregated, changed: 1, errors: ["private"] } : { ...aggregated, changed: 2 },
  });
  const now = new Date(2026, 11, 8, 4);
  const first = await dream.tickScheduled(paseo, now);
  assert.equal(first.ok, false);
  assert.doesNotMatch(first.summary, /private/);
  assert.equal((await store.getDreamSchedule()).lastStatus, "error");
  await dream.close();
  const next = reopen();
  const recovered = await next.tickTaskSync(paseo, now);
  assert.equal(recovered.status, "completed");
  assert.match(recovered.summary, /2 个/);
  assert.equal((await next.tickTaskSync(paseo, now)).status, "skipped");
  assert.equal(calls, 2);
  assert.equal((await next.tickScheduled(paseo, new Date(2026, 11, 9, 4))).status, "completed");
  assert.equal(calls, 3);
  assert.equal(requests.length, 0);
});

test("knowledge coalesces task batches, ignores idle sync and retries independently of task snapshot", async t => {
  const workspaces = Array.from({ length: 7 }, (_, i) => workspace("id" + i, 5));
  const events = [];
  let calls = 0;
  const { store, dream, paseo, requests } = await fixture(t, {
    workspaces, reflow: { read: async () => events },
    sync: async roots => {
      assert.equal(roots.length, workspaces.length);
      if (++calls === 1) throw new Error("private");
      return aggregated;
    },
  });
  const now = new Date(2026, 11, 8, 4);
  await dream.tickTaskSync(paseo, now);
  assert.equal(calls, 0);
  for (const w of workspaces) w.metadata = { "paseo.taskBucket": "completed" };
  const failed = await dream.tickTaskSync(paseo, now);
  assert.equal(failed.status, "error");
  assert.equal(calls, 1);
  const saved = await store.readTaskSyncSnapshot();
  const workers = requests.length;
  await dream.tickTaskSync(paseo, now);
  await dream.tickTaskSync(paseo, now);
  assert.equal(calls, 2);
  assert.equal(requests.length, workers);
  assert.equal(await store.readTaskSyncSnapshot(), saved);
  events.push({ type: "review", workspaceId: "id0", at: at(8), content: { approved: false, imagePaths: [] } });
  await dream.tickTaskSync(paseo, now);
  assert.equal(calls, 3);
  workspaces.pop();
  await dream.tickTaskSync(paseo, now);
  assert.equal(calls, 4);
});

test("generated documents stay outside model snapshots and normalized write targets", async t => {
  const hash = "0123456789abcdef";
  const names = [`project-${hash}.md`, `topic-${hash}-安全.md`];
  let attempts = 0;
  const { store, dream, paseo, requests, snapshot } = await fixture(t, {
    sync: async () => aggregated,
    waitForFinish: async () => {
      const tools = dream.toolsFor(requests.at(-1).labels[MEMORY_DREAM_LABEL], "dream");
      const write = tools.find(tool => tool.name === "secretary_memory_write");
      for (const name of names) {
        const result = await write.execute({ name: name.toUpperCase().replaceAll("-", "_"), content: "overwrite" },
          { agent: { id: "dream" } });
        assert.equal(result.isError, true);
        assert.match(result.text, /服务端维护/);
        attempts++;
      }
      return { status: "idle" };
    },
  });
  for (const name of names) await store.saveFile({ name, content: "protected" });
  assert.equal((await dream.run(paseo)).status, "skipped");
  await store.saveFile({ name: "topic-personal.md", content: "ordinary" });
  const result = await dream.tickScheduled(paseo, new Date(2026, 11, 8, 4));
  assert.equal(result.status, "error");
  assert.equal(attempts, 2);
  assert.deepEqual(snapshot().memory.map(f => f.name), ["MEMORY.md", "topic-personal.md"]);
  for (const name of names) assert.equal((await store.readFile(name)).content, "protected");
});

test("missed slots coalesce, pending close survives restart and events during a scan are retained", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "knowledge-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const schedule = { enabled: true, lastAutoRunDate: "2026-12-05", hour: 3, minute: 0 };
  const now = new Date(2026, 11, 9, 1);
  let calls = 0;
  const sync = async () => { calls++; await delay(5); return aggregated; };
  const queue = new KnowledgeSchedule(dir, sync);
  const run = q => q.run(schedule, now, async () => []);
  await Promise.all([run(queue), run(queue), run(queue)]);
  assert.equal(calls, 1);
  assert.equal(await queue.due(schedule, now), false);
  assert.equal(await queue.due(schedule, new Date(2026, 11, 9, 3)), true);
  await Promise.all([queue.mark(), queue.mark()]);
  const reopened = new KnowledgeSchedule(dir, sync);
  await Promise.all([run(reopened), reopened.mark()]);
  assert.equal(await reopened.due(schedule, now), true);
  await run(reopened);
  assert.equal(calls, 3);
  assert.equal(await reopened.due(schedule, now), false);
});

test("real aggregation corrects an archived topic on a quiet daily dream without editing ordinary memory", async t => {
  const { syncProjectKnowledge } = await import("../server/memory-knowledge.ts");
  const { createHash } = await import("node:crypto");
  const projectId = "project/archive";
  const hash = createHash("sha256").update(projectId).digest("hex").slice(0, 16);
  const events = [{ workspaceId: "root", deliveryId: "one", type: "close", projectId, at: at(4),
    content: { reason: "archived", deliveries: [{ id: "one", title: "缓存策略", acceptedAt: at(3),
      summary: "默认缓存十分钟", reviewId: "review1" }] } }];
  const log = { projectSources: async () => ({ references: new Map(), events }) };
  const routes = { archivedBook: async () => null };
  const { store, dream, paseo, requests } = await fixture(t, {
    sync: workspaces => syncProjectKnowledge({ store, routes, log, workspaces }),
  });
  const index = await store.readFile();
  const daily = day => dream.tickScheduled(paseo, new Date(2026, 11, day, 4));
  assert.equal((await daily(5)).status, "completed");
  const topic = async () => store.readFile(`topic-${hash}-performance.md`);
  assert.match((await topic()).content.split("\n")[2], /缓存十分钟/);
  assert.match((await store.readFile(`project-${hash}.md`)).content, /^<!-- project:project%2Farchive -->\n# /);
  events.push({ workspaceId: "root", deliveryId: "one", type: "review", reviewId: "review2",
    at: at(6), content: { approved: true, comment: "默认缓存五分钟" } });
  assert.equal((await daily(7)).status, "completed");
  const corrected = await topic();
  assert.match(corrected.content.split("\n")[2], /缓存五分钟/);
  assert.equal((await daily(8)).status, "skipped");
  assert.deepEqual(await topic(), corrected);
  assert.deepEqual(await store.readFile(), index);
  assert.equal(requests.length, 0);
});

test("a claimed day without a success marker recovers once without replaying a model job", async t => {
  let calls = 0;
  const { store, dream, paseo, requests } = await fixture(t, {
    sync: async () => { calls++; await delay(5); return aggregated; },
  });
  const now = new Date(2026, 11, 8, 4);
  assert.equal(await store.claimDreamSchedule(now), true);
  const before = await store.getDreamSchedule();
  await Promise.all([dream.tickScheduled(paseo, now), dream.tickScheduled(paseo, now), dream.tickKnowledge(paseo, now)]);
  assert.equal(calls, 1);
  assert.deepEqual(await store.getDreamSchedule(), before);
  assert.equal(requests.length, 0);
  await store.updateDreamSchedule({ enabled: false });
  await dream.tickScheduled(paseo, new Date(2026, 11, 10, 4));
  assert.equal(calls, 1);
});

test("path completion does not scan knowledge, goal completion does", async t => {
  const plans = [plan("root", [node("goal", { role: "goal" }), node("path")])];
  let calls = 0;
  const { dream, paseo } = await fixture(t, {
    workspaces: [workspace("root", 5)], plans,
    sync: async () => { calls++; return aggregated; },
  });
  await dream.tickTaskSync(paseo);
  plans[0].nodes[1].status = "done";
  await dream.tickTaskSync(paseo);
  assert.equal(calls, 0);
  plans[0].nodes[0].status = "done";
  await dream.tickTaskSync(paseo);
  assert.equal(calls, 1);
});

test("interactive secretary cannot replace, append or delete managed documents through aliases", async () => {
  const calls = [];
  const execute = input => { calls.push(input); return {}; };
  const write = protectKnowledgeTool({ name: "secretary_memory_write", execute });
  const remove = protectKnowledgeTool({ name: "secretary_memory_delete", execute });
  for (const name of ["PROJECT_0123456789ABCDEF.md", "topic-0123456789abcdef-性能-2.md"]) {
    assert.equal((await write.execute({ name, content: "overwrite" })).isError, true);
    assert.equal((await write.execute({ name, appendText: "append" })).isError, true);
    assert.equal((await remove.execute({ name })).isError, true);
  }
  assert.deepEqual(calls, []);
  await write.execute({ content: "index" });
  await remove.execute({ name: "project-personal.md" });
  assert.equal(calls.length, 2);
});
