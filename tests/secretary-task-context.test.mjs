import { secretaryContext } from "./secretary-tool-context.mjs";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { RouteStore } from "../server/route-store.ts";
import { createSecretaryAgentTools } from "../server/secretary-agent.ts";

const at = (day) => `2026-12-${String(day).padStart(2, "0")}T00:00:00.000Z`;
const workspace = (id, fields = {}) => ({
  id, title: id, projectDisplayName: "Example project", status: "idle", activityAt: at(1), ...fields,
});
const overview = "secretary_tasks_overview";
const readPlan = "secretary_read_task_plan";

function setup({ workspaces, agents = [], planStore, summaries = [] }) {
  const reads = [];
  const workspaceLookups = [];
  const tools = createSecretaryAgentTools({
    getReadMarkers: async () => ({}),
    getSavedFeedItems: async () => ({}),
  }, planStore ?? { listPlanSummaries: async () => summaries }, {});
  const paseo = {
    workspaces: {
      list: async () => ({ entries: workspaces }),
      ref(id) {
        return { async refresh() {
          workspaceLookups.push(id);
          return workspaces.find((entry) => entry.id === id) ?? null;
        } };
      },
    },
    agents: {
      list: async () => ({ entries: agents.map((workspaceId) => ({
        agent: { id: `leader-${workspaceId}`, workspaceId },
      })) }),
      ref(id) {
        return { timeline: { async refetch() {
          reads.push(id);
          return { entries: [], hasOlder: false };
        } } };
      },
    },
  };
  return {
    reads,
    workspaceLookups,
    async call(name, input) {
      const tool = tools.find((candidate) => candidate.name === name);
      assert.ok(tool, `Missing registered tool: ${name}`);
      const result = await tool.execute(tool.input.parse(input), secretaryContext(paseo));
      assert.notEqual(result.isError, true, result.text);
      return JSON.parse(result.text);
    },
  };
}

test("overview keeps active context and appends only the 15 most recently updated inactive roots without timeline reads", async () => {
  const history = Array.from({ length: 18 }, (_, i) => workspace(`history-${i}`, {
    activityAt: at(i + 1),
    ...(i % 2 ? { metadata: { "paseo.taskBucket": "completed" } } : { status: "paused" }),
  }));
  const { call, reads } = setup({
    workspaces: [
      workspace("active"), ...history,
      workspace("child", { parentWorkspaceId: "active", status: "completed", activityAt: at(30) }),
      workspace("background", { background: true, status: "paused", activityAt: at(30) }),
    ],
    agents: ["active", ...history.map(({ id }) => id), "child", "background"],
    summaries: [{ taskRootWorkspaceId: "history-17", done: 3, total: 3, goalTitle: "Ship", goalStatus: "done" }],
  });
  const { count, tasks } = await call(overview, {});
  assert.equal(count, 16);
  assert.equal(tasks[0].bucket, "active");
  assert.equal(tasks[0].leaderAgentId, "leader-active");
  assert.deepEqual(tasks.slice(1).map(({ workspaceId }) => workspaceId), history.slice(-15).reverse().map(({ id }) => id));
  assert.deepEqual(tasks[1], {
    workspaceId: "history-17", title: "history-17", project: "Example project", status: "idle",
    bucket: "completed", planProgress: "3/3", goalTitle: "Ship", goalStatus: "done", updatedAt: at(18),
  });
  assert.equal(tasks[2].bucket, "paused");
  assert.deepEqual(reads, ["leader-active"]);
  assert.deepEqual(await call(overview, { includeCompleted: false }), { count: 1, tasks: [tasks[0]] });
  assert.deepEqual(reads, ["leader-active", "leader-active"]);
});

test("read plan resolves nested workspaces to the root and returns node verification without report screenshots or logs", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "secretary-task-context-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const report = `验收通过。${"细".repeat(1300)}不应返回的尾部`;
  await writeFile(path.join(dir, "root.json"), JSON.stringify({
    taskRootWorkspaceId: "root", revision: 7, updatedAt: at(3), focusThingId: "ship",
    things: [{
      id: "ship", title: "Ship the feature", summary: "Implement and verify", goal: "Publish the feature",
      createdAt: at(1), updatedAt: at(3),
      acceptanceCriteria: [{ id: "preview", kind: "manual", text: "Review the feature", evidence: "See the report preview" }],
      steps: [{
        id: "path", title: "Implement", handoff: "Expose the plan", status: "done", doneAt: at(2),
        verification: { summary: "Tests passed", evidence: "OMIT_RAW_LOG" },
        acceptanceCriteria: [{ id: "check", text: "Unit tests", evidence: "OMIT_RAW_LOG", passed: true }],
      }],
      decisions: [{ at: at(2), text: "OMIT_INTERNAL_NOTES", stepId: "path" }],
      reviewStatus: "pending", reviewId: "review-7",
      report: { summary: report, screenshots: [{ path: "/tmp/review.png", caption: "data:image/png;base64,OMIT_IMAGE" }] },
    }],
  }));
  const { call, reads, workspaceLookups } = setup({
    workspaces: [
      workspace("root", { status: "completed" }),
      workspace("child", { parentWorkspaceId: "root" }),
      workspace("nested", { background: true, metadata: { "paseo.taskParentWorkspaceId": "child" } }),
      workspace("empty"),
    ],
    planStore: new RouteStore(dir),
  });
  const result = await call(readPlan, { workspaceId: "root" });
  assert.deepEqual(await call(readPlan, { workspaceId: "nested" }), result);
  assert.equal(result.ok, true);
  assert.equal(result.workspaceId, "root");
  assert.equal(result.title, "Ship the feature");
  assert.equal(result.summary, "Implement and verify");
  assert.equal(result.revision, 7);
  assert.deepEqual(result.progress, {
    total: 2, done: 1, pendingReview: 1, inProgress: 0, planned: 0, failed: 0, needsReverify: 0,
  });
  assert.deepEqual(result.nodes[0], {
    id: "path", title: "Implement", role: "path", status: "done", branch: null,
    goal: "Expose the plan", method: "", verificationSummary: "Tests passed",
    reportSummary: "Tests passed", failureReason: null, dependsOn: [], updatedAt: at(2),
  });
  const goal = result.nodes[1];
  assert.equal(goal.role, "goal");
  assert.equal(goal.status, "pending_review");
  assert.deepEqual(goal.dependsOn, ["path"]);
  assert.ok(goal.reportSummary.startsWith("验收通过。"));
  assert.ok(goal.reportSummary.length >= 1190 && goal.reportSummary.length <= 1201);
  assert.doesNotMatch(JSON.stringify(result), /OMIT_|base64|review\.png|不应返回的尾部/);
  assert.deepEqual(await call(readPlan, { workspaceId: "empty" }), {
    ok: true, workspaceId: "empty", hasPlan: false, message: "该任务工作区暂无进展图。",
  });
  assert.deepEqual(reads, []);
  assert.deepEqual(workspaceLookups, ["root", "nested", "child", "root", "empty"]);
});

test("the Secretary can inspect a pending delivery without moving the working focus", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "secretary-deliveries-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new RouteStore(dir);
  const input = {
    title: "Export", goal: "Export to PDF", acceptanceCriteria: [{ id: "preview", text: "Check pages", kind: "manual" }],
    steps: [{ id: "render", title: "Pages render" }],
  };
  const { thing: first } = await store.createThing("root", input);
  await store.stepAction("root", { thingId: first.id, stepId: "render", action: "complete", summary: "Rendered" });
  const { gaps } = await store.submitReview("root", {
    thingId: first.id, criteriaResults: [{ id: "preview", passed: false, evidence: "Open the preview" }],
    report: { summary: "Two pages" },
  });
  assert.deepEqual(gaps, []);
  const { book: next } = await store.createThing("root", { ...input, title: "Print", parentThingId: first.id });
  const { call } = setup({ workspaces: [workspace("root")], planStore: store });
  const focused = await call(readPlan, { workspaceId: "root" });
  assert.equal(focused.title, "Print");
  assert.equal(focused.deliveries.find((entry) => entry.id === first.id).pendingReviewCount, 1);
  const earlier = await call(readPlan, { workspaceId: "root", deliveryId: first.id });
  assert.equal(earlier.nodes.at(-1).reportSummary, "Two pages");
  assert.equal(earlier.focusDeliveryId, next.focusThingId);
  assert.equal((await store.getBook("root")).revision, next.revision);
  assert.equal((await call(overview, {})).tasks[0].pendingReviewCount, 1);
});
