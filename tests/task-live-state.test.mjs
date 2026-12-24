import assert from "node:assert/strict";
import { test } from "node:test";
import { isActiveSecretaryWorkspace } from "../server/secretary-directory.ts";
import {
  compareLeaderRosterEntries,
  isActiveTaskBucket,
  readTaskBucketFromMetadata,
  TASK_BUCKET_META_KEY,
  isPendingTaskState,
  pendingWorkspaceIds,
  leaderMessageUnread,
  isTaskAgentRunning,
  reconcileTaskState,
  resolveTaskLiveState,
  resolveTaskRunningState,
  taskStatePriority,
} from "../shared/secretary-contracts.ts";

test("sidebar and roster rank every actionable task ahead of running and idle tasks", () => {
  const states = ["idle", "running", "attention", "failed", "pending_review", "needs_input"];
  const ranked = states.sort((a, b) => taskStatePriority[a] - taskStatePriority[b]);
  assert.deepEqual(ranked, ["needs_input", "pending_review", "failed", "attention", "running", "idle"]);
  assert.deepEqual(ranked.filter(isPendingTaskState), ["needs_input", "pending_review", "failed", "attention"]);
});

test("read markers clear attention but never dismiss a live question, review or failure", () => {
  for (const running of [false, true]) {
    for (const state of ["attention", "idle", "running"]) {
      assert.equal(reconcileTaskState(state, running, true), "attention");
      assert.equal(reconcileTaskState(state, running, false), running ? "running" : "idle");
    }
    for (const state of ["needs_input", "pending_review", "failed"]) {
      assert.equal(reconcileTaskState(state, running, false), state);
      assert.equal(reconcileTaskState(state, running, true), state);
    }
  }
});

test("questions outrank pending reviews and failures even when a Leader is running", () => {
  const active = { rawStatus: "running", isRunning: true, leader: { status: "running" } };
  const summary = { pendingReview: 1, failed: 1 };
  assert.equal(resolveTaskLiveState({ ...active, summary, rawStatus: "needs_input" }), "needs_input");
  assert.equal(resolveTaskLiveState({ ...active, summary }), "pending_review");
  assert.equal(resolveTaskLiveState({ ...active, summary: { failed: 1 } }), "failed");
});

const workspaceSignals = [
  { rawStatus: "running", childWsRunning: false },
  { rawStatus: "idle", childWsRunning: true },
  { rawStatus: "running", childWsRunning: true },
];

for (const { rawStatus, childWsRunning } of workspaceSignals) {
  const signal = `root=${rawStatus}, childRunning=${childWsRunning}`;

  test(`stale workspace signals do not override an idle/closed family (${signal})`, () => {
    const statuses = ["idle", "closed"];
    const runningAgentCount = statuses.filter(isTaskAgentRunning).length;
    const isRunning = resolveTaskRunningState({ rawStatus, childWsRunning, hasFamilyAgents: true, runningAgentCount });

    assert.equal(isRunning, false);
    assert.equal(resolveTaskLiveState({ rawStatus, isRunning, leader: { status: "idle" } }), "idle");
    assert.equal(resolveTaskLiveState({ rawStatus, isRunning, leader: { status: "closed" } }), "idle");
  });

  test(`an empty family can use workspace signals (${signal})`, () => {
    const isRunning = resolveTaskRunningState({ rawStatus, childWsRunning, hasFamilyAgents: false, runningAgentCount: 0 });

    assert.equal(isRunning, true);
    assert.equal(resolveTaskLiveState({ rawStatus, isRunning }), "running");
  });
}

test("an empty family with no workspace signal stays idle", () => {
  assert.equal(resolveTaskRunningState({ rawStatus: "idle", childWsRunning: false, hasFamilyAgents: false, runningAgentCount: 0 }), false);
});

for (const status of ["running", "initializing"]) {
  for (const role of ["Leader", "Worker"]) {
    test(`a ${status} ${role} keeps its family running when workspaces are idle`, () => {
      const rawStatus = "idle";
      const leader = { status: role === "Leader" ? status : "idle" };
      const workers = [role === "Worker" ? status : "closed"];
      const runningAgentCount = Number(isTaskAgentRunning(leader.status)) + workers.filter(isTaskAgentRunning).length;
      const isRunning = resolveTaskRunningState({ rawStatus, childWsRunning: false, hasFamilyAgents: true, runningAgentCount });

      assert.equal(runningAgentCount, 1);
      assert.equal(isRunning, true);
      assert.equal(resolveTaskLiveState({ rawStatus, isRunning, leader }), "running");
    });
  }
}

test("stale root running status leaves review, failure and attention visible", () => {
  const base = { rawStatus: "running", isRunning: false };

  assert.equal(resolveTaskLiveState({ ...base, summary: { goalStatus: "done", pendingReview: 1 } }), "pending_review");
  assert.equal(resolveTaskLiveState({ ...base, summary: { goalStatus: "pending_review" } }), "pending_review");
  assert.equal(resolveTaskLiveState({ ...base, leader: { status: "error" } }), "failed");
  assert.equal(resolveTaskLiveState({ ...base, summary: { failed: 1 } }), "failed");
  assert.equal(resolveTaskLiveState({ ...base, leader: { requiresAttention: true } }), "attention");
  assert.equal(resolveTaskLiveState({ ...base, leader: { attentionReason: "permission" } }), "needs_input");
});

test("background work does not outrank a stopped Leader's actionable states", () => {
  const base = { rawStatus: "running", isRunning: true, leader: { status: "idle" } };
  assert.equal(resolveTaskLiveState({ ...base, summary: { pendingReview: 1 } }), "pending_review");
  assert.equal(resolveTaskLiveState({ ...base, summary: { failed: 1 } }), "failed");
  assert.equal(resolveTaskLiveState({ ...base, leader: { ...base.leader, requiresAttention: true } }), "attention");
  assert.equal(resolveTaskLiveState({ ...base, leader: { ...base.leader, attentionReason: "permission" } }), "needs_input");
  assert.equal(resolveTaskLiveState({ ...base, leader: { status: "running", requiresAttention: true } }), "running");
});

test("chat feed pending set follows read state and questions, never task states", () => {
  const cards = ["pending_review", "failed", "needs_input", "attention", "idle", "running"]
    .map((kind, workspaceId) => ({
      workspaceId, kind, unread: workspaceId === 3,
      questionCards: workspaceId === 2 ? [{}] : [],
    }));
  // Unread cards and cards with open question cards stay in the chat flow;
  // the task's own live state never pins a read card there.
  assert.deepEqual([...pendingWorkspaceIds(cards)], [2, 3]);
  // Reading every card collapses them all from the default chat flow,
  // even for pending_review / failed / needs_input tasks.
  const read = cards.map((card) => ({ ...card, unread: false }));
  assert.deepEqual([...pendingWorkspaceIds(read)], [2]);
  // Once the question is answered the card leaves the flow too.
  const resolved = read.map((card) => ({ ...card, questionCards: [] }));
  assert.deepEqual([...pendingWorkspaceIds(resolved)], []);
});

test("a read pending_review card hides from the chat feed but stays on the boards", () => {
  const card = { workspaceId: 0, kind: "pending_review", unread: false, questionCards: [] };
  // Middle-column chat flow: read + no open questions -> collapsed into 已读.
  assert.deepEqual([...pendingWorkspaceIds([card])], []);
  assert.deepEqual([...pendingWorkspaceIds([{ ...card, unread: true }])], [0]);
  // Sidebar and progress map keep the actionable state after reading.
  assert.equal(reconcileTaskState("pending_review", false, false), "pending_review");
  assert.equal(reconcileTaskState("failed", false, false), "failed");
  assert.equal(isPendingTaskState("pending_review"), true);
  assert.equal(isPendingTaskState("failed"), true);
  // Reading only clears the attention signal.
  assert.equal(reconcileTaskState("attention", false, false), "idle");
});

test("read timestamps compare instants across timezone offsets", () => {
  assert.equal(leaderMessageUnread(false, "2026-01-01T10:00:00+08:00", "2026-01-01T02:00:00Z"), false);
});

test("task bucket metadata reads four states and treats missing or unknown as active", () => {
  const read = (value) => readTaskBucketFromMetadata({ [TASK_BUCKET_META_KEY]: value });
  assert.equal(TASK_BUCKET_META_KEY, "paseo.taskBucket");
  assert.equal(read("autonomous"), "autonomous");
  assert.equal(read("priority"), "active", "legacy stored value reads as active, never autonomous");
  assert.equal(read("paused"), "paused");
  assert.equal(read("completed"), "completed");
  assert.equal(read(null), "active");
  assert.equal(read("bogus"), "active");
  assert.equal(readTaskBucketFromMetadata(undefined), "active");
  assert.equal(readTaskBucketFromMetadata({}), "active");
  assert.deepEqual(["autonomous", "active", "paused", "completed"].filter(isActiveTaskBucket), ["autonomous", "active"]);
});

test("roster order puts normal entries first, then state rank, then recency; autonomous goes last", () => {
  const entry = (id, autonomous, liveState, updatedAt) => ({ id, autonomous, liveState, updatedAt });
  const ids = (list) => [...list].sort(compareLeaderRosterEntries).map((e) => e.id);
  assert.deepEqual(ids([
    entry("auto-needs-input", true, "needs_input", "2026-01-09"),
    entry("normal-idle", false, "idle", "2026-01-01"),
    entry("normal-input", false, "needs_input", "2026-01-03"),
  ]), ["normal-input", "normal-idle", "auto-needs-input"]);
  assert.deepEqual(ids([
    entry("auto-running", true, "running", "2026-01-05"),
    entry("auto-review", true, "pending_review", "2026-01-01"),
    entry("auto-old-run", true, "running", "2026-01-02"),
    entry("auto-no-time", true, "running", null),
  ]), ["auto-review", "auto-running", "auto-old-run", "auto-no-time"]);
});

test("autonomous and legacy priority workspaces stay active for the secretary directory", () => {
  const workspace = (metadata, status = "idle") => ({ id: "w", metadata, status, background: false, parentWorkspaceId: null });
  assert.equal(isActiveSecretaryWorkspace(workspace({ [TASK_BUCKET_META_KEY]: "autonomous" })), true);
  assert.equal(isActiveSecretaryWorkspace(workspace({ [TASK_BUCKET_META_KEY]: "priority" })), true);
  assert.equal(isActiveSecretaryWorkspace(workspace({ [TASK_BUCKET_META_KEY]: null })), true);
  assert.equal(isActiveSecretaryWorkspace(workspace({ [TASK_BUCKET_META_KEY]: "paused" })), false);
  assert.equal(isActiveSecretaryWorkspace(workspace({ [TASK_BUCKET_META_KEY]: "completed" })), false);
  assert.equal(isActiveSecretaryWorkspace(workspace({ [TASK_BUCKET_META_KEY]: "priority" }, "paused")), false);
});
