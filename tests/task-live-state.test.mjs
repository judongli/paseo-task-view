import assert from "node:assert/strict";
import { test } from "node:test";
import { isTaskAgentRunning, resolveTaskLiveState, resolveTaskRunningState } from "../shared/secretary-contracts.ts";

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
