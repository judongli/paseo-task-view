import { allDeliveriesDone } from "../shared/plan-contracts.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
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
  workspaces = [], plans = [], docs = [], submitTasks = () => true,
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
            const writer = dreams.flatMap((coordinator) =>
              coordinator.toolsFor(request.labels[MEMORY_DREAM_LABEL], "dream"))[0];
            const current = await store.readFile("tasks.md");
            const write = await writer.execute(writer.input.parse({
              name: "tasks.md",
              content: `${current?.content ?? "# 任务与需求脉络"}\n\n- 已合并任务变化\n`,
              baseRevision: current?.revision,
            }), { agent: { id: "dream" } });
            assert.notEqual(write.isError, true, write.text);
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
    const coordinator = new MemoryDream(store, { planStore, memoStore });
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
  for (let i = 0; i < 10_000; i++) {
    const result = await dream.run(paseo, { poll: true });
    if (result.status === "started") {
      await nextTurn();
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
