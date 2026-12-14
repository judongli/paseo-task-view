import assert from "node:assert/strict";
import { test } from "node:test";
import { listSecretaryWorkspaces } from "../server/secretary-directory.ts";
import {
  buildTaskMemorySnapshot,
  diffTaskMemory,
  TASK_MEMORY_DELTA_BUDGET,
  taskMemorySnapshotSchema,
} from "../server/task-memory-diff.ts";

const now = new Date("2026-06-15T12:00:00Z");
const recent = "2026-06-12T12:00:00Z";
const old = "2026-04-10T12:00:00Z";
const bucket = (value) => ({ "paseo.taskBucket": value });
const workspace = (id = "wks_example", overrides = {}) => ({
  id,
  name: id,
  title: "Improve draft export",
  projectDisplayName: "Sample workspace",
  gitRuntime: { currentBranch: "draft-export" },
  status: "idle",
  createdAt: recent,
  activityAt: recent,
  ...overrides,
});
const node = (id = "export", overrides = {}) => ({
  id,
  title: "Export a draft",
  role: "path",
  status: "planned",
  goal: "Provide a downloadable draft",
  verificationSummary: null,
  report: null,
  updatedAt: recent,
  ...overrides,
});
const plan = (nodes, taskRootWorkspaceId = "wks_example", overrides = {}) => ({
  taskRootWorkspaceId,
  nodes,
  updatedAt: recent,
  ...overrides,
});
const snapshot = (workspaces, plans = [], date = now) => buildTaskMemorySnapshot(workspaces, plans, date);

test("workspace enumeration uses stable pagination and rejects an incomplete listing", async () => {
  const requests = [];
  const paseo = { workspaces: { list: async (request) => {
    requests.push(request);
    return request.page.cursor
      ? { entries: [workspace("wks_second")], pageInfo: { hasMore: false, nextCursor: null } }
      : { entries: [workspace("wks_first")], pageInfo: { hasMore: true, nextCursor: "page-two" } };
  } } };
  assert.deepEqual((await listSecretaryWorkspaces(paseo)).map(({ id }) => id), ["wks_first", "wks_second"]);
  assert.deepEqual(requests.map(({ sort }) => sort), Array(2).fill([{ key: "project_id", direction: "asc" }]));
  paseo.workspaces.list = async () => ({ entries: [], pageInfo: { hasMore: true, nextCursor: "repeated" } });
  await assert.rejects(listSecretaryWorkspaces(paseo), /incomplete directory page/);
});

test("cold baseline shows all unfinished roots and recent completions only", () => {
  const eligible = [
    workspace("wks_active"),
    workspace("wks_paused", { metadata: bucket("paused") }),
    workspace("wks_recent", { metadata: bucket("completed") }),
  ];
  const cold = snapshot([
    ...eligible,
    workspace("wks_old", { metadata: bucket("completed"), activityAt: old, createdAt: old }),
    workspace("wks_background", { background: true }),
    workspace("wks_child", { parentWorkspaceId: "wks_active" }),
    workspace("wks_tagged_child", { metadata: { "paseo.taskParentWorkspaceId": "wks_active" } }),
  ], [plan([node()], "wks_active")]);
  const delta = diffTaskMemory(null, cold);
  assert.equal(delta.hasChanges, true);
  assert.equal(delta.baseline, true);
  assert.deepEqual(delta.tasks.map(({ workspaceId }) => workspaceId), eligible.map(({ id }) => id));
  assert.equal(delta.tasks[0].change, "baseline");
  assert.equal(delta.tasks[0].nodes[0].change, "added");
  assert.deepEqual(delta.nextSnapshot.tasks.map(({ workspaceId }) => workspaceId), [
    "wks_active", "wks_old", "wks_paused", "wks_recent",
  ]);
  assert.deepEqual(taskMemorySnapshotSchema.parse(JSON.parse(JSON.stringify(delta.nextSnapshot))), cold);
});

test("task creation, title changes, grouping transitions, disappearance and archival are exact", () => {
  const active = snapshot([workspace()]);
  const created = diffTaskMemory(snapshot([]), active);
  assert.equal(created.hasChanges, true);
  assert.deepEqual(created.tasks[0], {
    workspaceId: "wks_example", change: "added", title: "Improve draft export",
    project: "Sample workspace", branch: "draft-export", oldBucket: null, newBucket: "active", nodes: [],
  });

  const paused = snapshot([workspace("wks_example", { title: "Improve document export", metadata: bucket("paused") })]);
  const pause = diffTaskMemory(active, paused);
  assert.equal(pause.tasks[0].previousTitle, "Improve draft export");
  assert.equal(pause.tasks[0].title, "Improve document export");
  assert.deepEqual([pause.tasks[0].oldBucket, pause.tasks[0].newBucket], ["active", "paused"]);

  const completed = snapshot([workspace("wks_example", { title: "Improve document export", metadata: bucket("completed") })]);
  assert.deepEqual(diffTaskMemory(paused, completed).tasks.map(({ oldBucket, newBucket }) => [oldBucket, newBucket]), [
    ["paused", "completed"],
  ]);
  assert.equal(diffTaskMemory(completed, active).tasks[0].newBucket, "active");

  const removed = diffTaskMemory(completed, snapshot([]));
  assert.equal(removed.tasks[0].change, "removed");
  assert.equal(removed.tasks[0].oldBucket, "completed");
  assert.equal(removed.tasks[0].newBucket, null);
  assert.deepEqual(removed.nextSnapshot.tasks, []);
});

test("node adds, removals, statuses and each substantive text change appear in the delta", () => {
  const original = node("path", { status: "in_progress" });
  const previous = snapshot([workspace()], [plan([original, node("removed")])]);
  const accepted = node("path", {
    title: "Export a document",
    status: "done",
    goal: "Export without losing text",
    verificationSummary: "Reopened the exported file successfully.",
    report: { summary: "All export checks passed." },
  });
  const current = snapshot([workspace()], [plan([node("added"), accepted])]);
  const delta = diffTaskMemory(previous, current);
  assert.equal(delta.hasChanges, true);
  assert.deepEqual(delta.tasks[0].nodes.map(({ nodeId, change }) => [nodeId, change]), [
    ["added", "added"], ["path", "updated"], ["removed", "removed"],
  ]);
  const change = delta.tasks[0].nodes[1];
  assert.equal(change.previousTitle, original.title);
  assert.equal(change.title, accepted.title);
  assert.deepEqual([change.oldStatus, change.newStatus], ["in_progress", "done"]);
  assert.deepEqual(change.changedFields, ["title", "goal", "verificationSummary", "reportSummary"]);
  assert.equal(change.goal, accepted.goal);
  assert.equal(change.verificationSummary, accepted.verificationSummary);
  assert.equal(change.reportSummary, accepted.report.summary);
  assert.deepEqual(delta.nextSnapshot, current);
});

test("running/idle, timestamps, display metadata, node order and untracked fields do not wake the worker", () => {
  const before = snapshot([workspace("wks_example", { status: "running" })], [plan([node("a"), node("b")])]);
  const after = snapshot([workspace("wks_example", {
    status: "idle",
    archivingAt: now.toISOString(),
    statusEnteredAt: now.toISOString(),
    updatedAt: now.toISOString(),
    activityAt: now.toISOString(),
    projectDisplayName: "Renamed project label",
    gitRuntime: { currentBranch: "checked-out-branch" },
  })], [plan([
    node("b", { updatedAt: now.toISOString(), method: "Different method" }),
    node("a", { updatedAt: now.toISOString(), notes: "Untracked notes", dependsOn: ["b"] }),
  ], "wks_example", { updatedAt: now.toISOString(), revision: 15 })]);
  assert.equal(diffTaskMemory(before, after).hasChanges, false);
  assert.equal(diffTaskMemory(snapshot([workspace()]), snapshot([workspace("wks_example", { updatedAt: recent })])).hasChanges, false);
});

test("the baseline recency window never turns aging into a task removal", () => {
  const completed = workspace("wks_completed", { metadata: bucket("completed") });
  const coldStart = diffTaskMemory(null, snapshot([completed], [plan([
    node("goal", { role: "goal", status: "done" }),
  ], "wks_completed")]));
  assert.equal(coldStart.tasks[0].completedAt, new Date(recent).toISOString());
  const baseline = coldStart.nextSnapshot;
  const aged = snapshot([completed], [plan([
    node("goal", { role: "goal", status: "done", updatedAt: old }),
  ], "wks_completed")], new Date("2026-09-15T12:00:00Z"));
  assert.equal(diffTaskMemory(baseline, aged).hasChanges, false);
  assert.equal(diffTaskMemory(baseline, snapshot([])).tasks[0].change, "removed");
});

test("long and stripped content stays out of the payload without suppressing summary changes", () => {
  const long = "Descriptive text ".repeat(120);
  const fenced = "\n\n```console\nRAW_LOG_LINE\n```\n\ndiff --git a/a b/a\n@@ -1 +1 @@\n-RAW_DIFF_LINE";
  const previous = snapshot([workspace()], [plan([node("path", { verificationSummary: long + "before" + fenced })])]);
  const current = snapshot([workspace()], [plan([node("path", { verificationSummary: long + "after" + fenced })])]);
  const delta = diffTaskMemory(previous, current);
  assert.equal(delta.hasChanges, true);
  assert.deepEqual(delta.tasks[0].nodes[0].changedFields, ["verificationSummary"]);
  assert.equal(delta.tasks[0].nodes[0].verificationSummary.length, 260);
  const stripped = diffTaskMemory(null, snapshot([workspace()], [plan([node("path", { verificationSummary: "Checks passed." + fenced })])]));
  assert.equal(stripped.tasks[0].nodes[0].verificationSummary, "Checks passed.");
});

test("one large root and later tasks converge over bounded batches without losing any node", () => {
  const nodes = Array.from({ length: 60 }, (_, index) => node(`item-${index}`, {
    goal: "Goal ".repeat(60),
    verificationSummary: "Verification summary ".repeat(50),
    report: { summary: "Report summary ".repeat(50) },
  }));
  const current = snapshot([workspace(), workspace("wks_final")], [plan(nodes)]);
  let previous = snapshot([]);
  const submitted = [];
  let submittedFinal = false;
  for (let iteration = 0; iteration < 20; iteration++) {
    const { tasks, baseline, hasChanges, nextSnapshot } = diffTaskMemory(previous, current);
    assert.ok(JSON.stringify({ baseline, tasks }).length <= TASK_MEMORY_DELTA_BUDGET);
    if (!hasChanges) break;
    submitted.push(...tasks.flatMap((task) => task.nodes.map(({ nodeId }) => nodeId)));
    submittedFinal ||= tasks.some(({ workspaceId }) => workspaceId === "wks_final");
    assert.notDeepEqual(previous, nextSnapshot);
    previous = nextSnapshot;
  }
  assert.equal(submittedFinal, true);
  assert.deepEqual(submitted.sort(), nodes.map(({ id }) => id).sort());
  assert.deepEqual(previous, current);
});

test("a real-sized cold baseline covers all roots within budget and detects later edits to unsampled nodes", () => {
  const workspaces = Array.from({ length: 15 }, (_, i) => workspace(`wks_${i}`));
  const plans = workspaces.map(({ id }) => plan(Array.from({ length: 8 }, (_, i) => node(`item-${i}`, {
    role: i === 0 ? "goal" : "path",
    title: "A specific node title ".repeat(6),
    status: i < 5 ? "done" : "in_progress",
    goal: "A substantial goal ".repeat(15),
    verificationSummary: "A substantial acceptance summary ".repeat(15),
  })), id));
  const current = snapshot(workspaces, plans);
  const { tasks, baseline, nextSnapshot } = diffTaskMemory(null, current);
  assert.equal(tasks.length, workspaces.length);
  assert.ok(JSON.stringify({ baseline, tasks }).length <= TASK_MEMORY_DELTA_BUDGET);
  assert.ok(tasks.every(({ nodeStatusCounts }) => nodeStatusCounts.done === 5 && nodeStatusCounts.in_progress === 3));
  assert.ok(tasks.some(({ nodes }) => nodes[0]?.nodeId === "item-0"));
  assert.deepEqual(nextSnapshot, current);
  assert.equal(diffTaskMemory(nextSnapshot, current).hasChanges, false);

  plans[0].nodes[7].verificationSummary = "Unsampled acceptance edit.";
  const delta = diffTaskMemory(nextSnapshot, snapshot(workspaces, plans));
  assert.equal(delta.tasks.length, 1);
  assert.deepEqual(delta.tasks[0].nodes.map(({ nodeId, verificationSummary }) => [nodeId, verificationSummary]), [
    ["item-7", "Unsampled acceptance edit."],
  ]);
});

test("when root summaries overflow the budget, only unsubmitted roots continue as baseline", () => {
  const workspaces = Array.from({ length: 80 }, (_, i) => workspace(`wks_${i}`));
  const current = snapshot(workspaces);
  const first = diffTaskMemory(null, current);
  assert.ok(first.nextSnapshot.pendingBaseline.length > 0);
  assert.equal(taskMemorySnapshotSchema.safeParse({ ...first.nextSnapshot, version: 1 }).success, false);
  const second = diffTaskMemory(first.nextSnapshot, current);
  assert.equal(second.baseline, true);
  assert.deepEqual(second.tasks.map(({ workspaceId }) => workspaceId), first.nextSnapshot.pendingBaseline);
  assert.deepEqual(second.nextSnapshot, current);
  assert.equal(diffTaskMemory(second.nextSnapshot, current).hasChanges, false);
});

test("delivery-scoped node keys preserve legacy baselines and ignore focus-only switches", () => {
  const first = node("goal", { role: "goal", status: "pending_review" });
  const second = node("goal", { role: "goal", status: "in_progress" });
  const original = snapshot([workspace()], [plan([first])]);
  const multi = (focusDeliveryId, previous = first) => snapshot([workspace()], [
    plan([focusDeliveryId === "legacy" ? previous : second], "wks_example", {
      focusDeliveryId,
      deliveries: [{ id: "legacy", nodes: [previous] }, { id: "next", nodes: [second] }],
    }),
  ]);
  const added = diffTaskMemory(original, multi("next"));
  assert.deepEqual(added.tasks[0].nodes.map((n) => [n.deliveryId, n.nodeId, n.change]), [["next", "goal", "added"]]);
  const restored = taskMemorySnapshotSchema.parse(JSON.parse(JSON.stringify(added.nextSnapshot)));
  assert.equal(diffTaskMemory(restored, multi("legacy")).hasChanges, false);
  const approved = multi("next", { ...first, status: "done" });
  const change = diffTaskMemory(restored, approved);
  assert.deepEqual(change.tasks[0].nodes.map((n) => [n.deliveryId, n.oldStatus, n.newStatus]), [["legacy", "pending_review", "done"]]);
  assert.equal(diffTaskMemory(change.nextSnapshot, approved).hasChanges, false);
});
