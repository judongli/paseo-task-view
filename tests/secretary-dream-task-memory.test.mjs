import { allDeliveriesDone } from "../shared/plan-contracts.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { MEMORY_DREAM_LABEL, MemoryDream } from "../server/memory-dream.ts";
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
  workspaces = [], plans = [], docs = [], reflow, submitTasks = () => true, submitSection = () => true,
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
    const coordinator = new MemoryDream(store, { planStore, memoStore, reflow });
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
