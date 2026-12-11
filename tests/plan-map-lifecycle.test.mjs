import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildLeaderSystemPrompt, createPlanAgentTools } from "../server/plan-agent-tools.ts";
import { TaskPlanStore } from "../server/plan-store.ts";

const rootId = "task-root";
const goalId = "first-release";
const prerequisiteId = "first-release-check";
const goal = { id: goalId, title: "First release", role: "goal" };
const nextGoal = { id: "next-release", title: "Follow-up release", role: "goal" };

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "plan-map-lifecycle-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new TaskPlanStore(directory);
  const tools = new Map(createPlanAgentTools(store).map((tool) => [tool.name, tool]));
  const context = {
    agent: { id: "leader", workspaceId: "child-workspace" },
    paseo: {
      workspaces: {
        async list() {
          return { entries: [
            { id: rootId },
            { id: "child-workspace", parentWorkspaceId: rootId },
          ] };
        },
      },
    },
    signal: new AbortController().signal,
  };
  const invoke = async (name, input) => {
    const tool = tools.get(name);
    assert.ok(tool);
    return tool.execute(tool.input.parse(input), context);
  };
  const get = async () => {
    const result = await invoke("task_map_get", {});
    assert.notEqual(result.isError, true, result.text);
    return JSON.parse(result.text);
  };
  const upsert = (input) => invoke("task_map_upsert_nodes", input);
  return { directory, store, get, upsert, invoke };
}

async function createInitialMap(store, { withPrerequisite = false } = {}) {
  const prerequisite = { id: prerequisiteId, title: "Check the first release" };
  return store.upsertNodes(rootId, {
    title: "First map",
    summary: "The original request",
    nodes: withPrerequisite ? [prerequisite, { ...goal, dependsOn: [prerequisiteId] }] : [goal],
  });
}

async function submitGoal(store) {
  const submitted = await store.verifyNode(rootId, {
    nodeId: goalId,
    report: { summary: "The first release checks passed." },
    verifiedBy: "agent",
  });
  assert.equal(submitted.node.status, "pending_review");
  return submitted.plan;
}

async function acceptGoal(store) {
  await createInitialMap(store, { withPrerequisite: true });
  const pathResult = await store.verifyNode(rootId, {
    nodeId: prerequisiteId,
    verificationSummary: "All checks passed.",
    verifiedBy: "agent",
  });
  assert.equal(pathResult.node.status, "done");
  await submitGoal(store);
  const accepted = await store.reviewGoal(rootId, {
    nodeId: goalId,
    approved: true,
    comment: "Approved by the user",
  });
  assert.equal(accepted.nodes.find(({ id }) => id === goalId).status, "done");
  return accepted;
}

test("resetMap replaces an accepted map atomically, validates a clean DAG and increments its revision", async (t) => {
  const { directory, store, get, upsert } = await fixture(t);
  const accepted = await acceptGoal(store);
  const reset = {
    resetMap: true,
    title: "Independent map",
    summary: "A new, independent request",
  };

  const staleDependency = await upsert({
    ...reset,
    nodes: [{ ...nextGoal, dependsOn: [goalId] }],
  });
  assert.equal(staleDependency.isError, true, staleDependency.text);
  assert.match(staleDependency.text, /不存在/);

  const cyclic = await upsert({
    ...reset,
    nodes: [
      { ...nextGoal, dependsOn: ["new-path"] },
      { id: "new-path", title: "New implementation", dependsOn: [nextGoal.id] },
    ],
  });
  assert.equal(cyclic.isError, true, cyclic.text);
  assert.match(cyclic.text, /循环/);
  assert.deepEqual(await new TaskPlanStore(directory).getPlan(rootId), accepted);

  const result = await upsert({
    ...reset,
    nodes: [
      { ...nextGoal, dependsOn: ["new-path"] },
      { id: "new-path", title: "New implementation" },
    ],
  });
  assert.notEqual(result.isError, true, result.text);
  const fresh = await get();
  assert.equal(fresh.taskRootWorkspaceId, rootId);
  assert.equal(fresh.title, reset.title);
  assert.equal(fresh.summary, reset.summary);
  assert.equal(fresh.revision, accepted.revision + 1);
  assert.deepEqual(fresh.nodes.map(({ id, status }) => [id, status]).sort(), [
    ["new-path", "planned"],
    [nextGoal.id, "planned"],
  ]);
  assert.deepEqual(fresh.goalState, { goalId: nextGoal.id, status: "planned", acceptedByUser: false });
  assert.deepEqual((await new TaskPlanStore(directory).getPlan(rootId)).nodes, fresh.nodes);
});

for (const status of ["planned", "in_progress", "pending_review"]) {
  test(`resetMap rejects an unaccepted ${status} goal without changing its map`, async (t) => {
    const { store, get, upsert } = await fixture(t);
    await createInitialMap(store);
    if (status === "in_progress") await store.startNode(rootId, { nodeId: goalId });
    if (status === "pending_review") await submitGoal(store);
    const before = await store.getPlan(rootId);
    assert.deepEqual((await get()).goalState, { goalId, status, acceptedByUser: false });

    const result = await upsert({
      resetMap: true,
      title: "Replacement",
      summary: "An independent request",
      nodes: [nextGoal],
    });
    assert.equal(result.isError, true, result.text);
    assert.match(result.text, /尚未验收/);
    assert.match(result.text, /resetMap/);
    assert.deepEqual(await store.getPlan(rootId), before);
  });
}

test("a related follow-up rolls an accepted goal into a done prerequisite and preserves acceptance history", async (t) => {
  const { store, get, upsert } = await fixture(t);
  const accepted = await acceptGoal(store);
  const oldGoal = accepted.nodes.find(({ id }) => id === goalId);
  const result = await upsert({
    title: "Follow-up map",
    summary: "Build on the accepted first release",
    nodes: [nextGoal],
  });
  assert.notEqual(result.isError, true, result.text);

  const plan = await get();
  assert.equal(plan.title, "Follow-up map");
  assert.equal(plan.summary, "Build on the accepted first release");
  assert.equal(plan.revision, accepted.revision + 1);
  const retained = plan.nodes.find(({ id }) => id === goalId);
  assert.equal(retained.role, "path");
  assert.equal(retained.status, "done");
  assert.deepEqual(retained.report, oldGoal.report);
  assert.equal(retained.verificationSummary, oldGoal.verificationSummary);
  assert.deepEqual(retained.dependsOn, [prerequisiteId]);
  assert.deepEqual(plan.nodes.filter(({ role }) => role === "goal").map(({ id, dependsOn }) => [id, dependsOn]), [
    [nextGoal.id, [goalId]],
  ]);
  assert.deepEqual(plan.goalState, { goalId: nextGoal.id, status: "planned", acceptedByUser: false });
});

test("task_map_get distinguishes no goal, agent submission and actual user approval", async (t) => {
  const { store, get } = await fixture(t);
  assert.deepEqual((await get()).goalState, { goalId: null, status: null, acceptedByUser: false });

  await createInitialMap(store);
  await submitGoal(store);
  assert.deepEqual((await get()).goalState, { goalId, status: "pending_review", acceptedByUser: false });

  await store.reviewGoal(rootId, { nodeId: goalId, approved: true });
  assert.deepEqual((await get()).goalState, { goalId, status: "done", acceptedByUser: true });
});

test("an unaccepted goal stays current when new work arrives, with an explicit remove escape hatch", async (t) => {
  const { store, get, upsert, invoke } = await fixture(t);
  await createInitialMap(store);
  await submitGoal(store);

  const replaced = await upsert({ nodes: [nextGoal] });
  assert.equal(replaced.isError, true, replaced.text);
  const demoted = await upsert({ nodes: [{ ...goal, role: "path" }] });
  assert.equal(demoted.isError, true, demoted.text);
  const appended = await upsert({
    nodes: [
      { id: "bugfix", title: "Fix the reported bug" },
      { id: "regression", title: "Run regression checks", dependsOn: ["bugfix"] },
    ],
  });
  assert.notEqual(appended.isError, true, appended.text);
  const updated = await get();
  assert.deepEqual(updated.goalState, { goalId, status: "planned", acceptedByUser: false });
  const currentGoal = updated.nodes.find(({ id }) => id === goalId);
  assert.equal(currentGoal.title, goal.title);
  assert.deepEqual(currentGoal.dependsOn, ["regression"]);
  assert.deepEqual(updated.nodes.find(({ id }) => id === "regression").dependsOn, ["bugfix"]);

  const prematureReview = await invoke("task_map_verify_node", {
    nodeId: goalId,
    report: { summary: "Unfinished paths must prevent final review" },
  });
  assert.match(prematureReview.text, /尚未完成的路径/);
  assert.equal((await get()).goalState.status, "planned");

  const partial = await invoke("task_map_remove_nodes", { nodeIds: [goalId] });
  assert.equal(partial.isError, true, partial.text);
  assert.equal((await get()).goalState.goalId, goalId);

  const removed = await invoke("task_map_remove_nodes", { nodeIds: updated.nodes.map(({ id }) => id) });
  assert.notEqual(removed.isError, true, removed.text);
  assert.deepEqual((await get()).nodes, []);
  const fresh = await upsert({ resetMap: true, title: "New map", summary: "Explicitly replaced", nodes: [nextGoal] });
  assert.notEqual(fresh.isError, true, fresh.text);
});

test("the accepted history cannot be reopened through ordinary tool mutations", async (t) => {
  const { store, get, upsert, invoke } = await fixture(t);
  const accepted = await acceptGoal(store);

  for (const [toolName, input] of [
    ["task_map_start_node", { nodeId: goalId, force: true }],
    ["task_map_verify_node", { nodeId: goalId, report: { summary: "A stale submission" } }],
    ["task_map_upsert_nodes", { nodes: [{ ...goal, title: "A replacement request" }] }],
    ["task_map_upsert_nodes", { nodes: [{ id: "bugfix", title: "A separate concern" }] }],
  ]) {
    const result = await invoke(toolName, input);
    assert.equal(result.isError, true, result.text);
  }
  assert.deepEqual(await store.getPlan(rootId), accepted);

  const rolled = await upsert({ title: "Follow-up", summary: "Second release", nodes: [nextGoal] });
  assert.notEqual(rolled.isError, true, rolled.text);
  const frozen = await get();
  const restarted = await invoke("task_map_start_node", { nodeId: prerequisiteId, force: true });
  assert.equal(restarted.isError, true, restarted.text);
  assert.deepEqual((await get()).nodes, frozen.nodes);
});

test("checking a goal criterion or directly setting done does not replace formal user acceptance", async (t) => {
  const { store, get } = await fixture(t);
  await store.upsertNodes(rootId, {
    nodes: [{
      ...goal,
      acceptanceCriteria: [{ id: "manual", kind: "manual", text: "Confirm the release" }],
    }],
  });
  await assert.rejects(store.updateNodeStatus(rootId, { nodeId: goalId, status: "done" }));
  await assert.rejects(store.reviewGoal(rootId, { nodeId: goalId, approved: true }));

  await submitGoal(store);
  await store.toggleCriterion(rootId, { nodeId: goalId, criterionId: "manual", passed: true });
  assert.deepEqual((await get()).goalState, { goalId, status: "pending_review", acceptedByUser: false });
  await store.reviewGoal(rootId, { nodeId: goalId, approved: true });
  assert.deepEqual((await get()).goalState, { goalId, status: "done", acceptedByUser: true });
});

test("the Leader prompt gives explicit instructions for both sides of user acceptance", () => {
  const prompt = buildLeaderSystemPrompt([
    { name: "Sample Worker", provider: "codex", model: "gpt-sample", notes: "sample" },
  ]);
  assert.match(prompt, /task_map_get/);
  assert.match(prompt, /✓\s*验收通过/);
  assert.match(prompt, /goal\.status\s*===\s*["']done["']/);
  assert.match(prompt, /未验收[\s\S]*dependsOn/);
  assert.match(prompt, /有关联[\s\S]*role:\s*["']goal["']/);
  assert.match(prompt, /无关联[\s\S]*resetMap:\s*true/);
  assert.match(prompt, /list_profiles/);
  assert.doesNotMatch(prompt, /gpt-sample/);
  assert.doesNotMatch(prompt, /Sample Worker/);
});

test("changing a submitted goal's criteria requires a fresh review", async (t) => {
  const { store, get, upsert } = await fixture(t);
  await createInitialMap(store);
  await submitGoal(store);

  assert.notEqual((await upsert({ nodes: [goal] })).isError, true);
  assert.equal((await get()).goalState.status, "pending_review");

  assert.notEqual((await upsert({ nodes: [{
    ...goal,
    acceptanceCriteria: [{ id: "new-check", kind: "auto", text: "Check the new requirement" }],
  }] })).isError, true);
  const current = await get();
  assert.deepEqual(current.goalState, { goalId, status: "planned", acceptedByUser: false });
  assert.equal((await store.getPlan(rootId)).nodes.find(({ id }) => id === goalId).report, null);
  await assert.rejects(store.reviewGoal(rootId, { nodeId: goalId, approved: true }));
});
