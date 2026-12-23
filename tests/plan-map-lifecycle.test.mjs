import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildLeaderSystemPrompt, createPlanAgentTools } from "../server/plan-agent-tools.ts";
import { TaskPlanStore } from "../server/plan-store.ts";
import {
  createDeliveryInputSchema,
  findReadyNodeIds,
  focusDeliveryRpc,
  reviewGoalRpc,
  upsertNodeInputSchema,
} from "../shared/plan-contracts.ts";

const rootId = "task-root";
const goalId = "first-release";
const prerequisiteId = "first-release-check";
const goal = {
  id: goalId, title: "First release", role: "goal", goal: "Publish the release preview",
  acceptanceCriteria: [
    { id: "auto", kind: "auto", text: "Regression tests pass" },
    { id: "manual", kind: "manual", text: "Review the preview" },
  ],
};
const nextGoal = { ...goal, id: "next-release", title: "Follow-up release" };
const delivery = {
  title: goal.title, summary: "First release preview", goal: goal.goal, acceptanceCriteria: goal.acceptanceCriteria,
};
const auto = { id: "auto", passed: true, evidence: "12 regression tests passed." };
const manual = { id: "manual", passed: false, evidence: "Open the release page to inspect the preview." };
const submission = {
  nodeId: goalId,
  criteriaResults: [auto, manual],
  report: { summary: "The release preview is available." },
};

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
  const get = async (deliveryId) => {
    const result = await invoke("task_map_get", { deliveryId });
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
  const { plan, gaps } = await store.submitReview(rootId, submission);
  assert.deepEqual(gaps, []);
  const node = plan.nodes.find(({ id }) => id === goalId);
  assert.equal(node.status, "pending_review");
  assert.ok(node.reviewId);
  return node.reviewId;
}

async function acceptGoal(store) {
  await createInitialMap(store, { withPrerequisite: true });
  const pathResult = await store.verifyNode(rootId, {
    nodeId: prerequisiteId,
    verificationSummary: "All checks passed.",
    verifiedBy: "agent",
  });
  assert.equal(pathResult.node.status, "done");
  const reviewId = await submitGoal(store);
  const accepted = await store.reviewGoal(rootId, {
    nodeId: goalId,
    reviewId,
    approved: true,
    comment: "Approved by the user",
  });
  assert.equal(accepted.nodes.find(({ id }) => id === goalId).status, "done");
  return accepted;
}

function deliveryById(plan, id) {
  const item = plan.deliveries.find((entry) => entry.id === id);
  assert.ok(item, "expected a matching delivery");
  return item;
}

test("creating a delivery while review is pending keeps only a summary of history in the focused view", async (t) => {
  const { store, directory, invoke, get } = await fixture(t);
  const empty = await get();
  assert.equal(empty.focusDeliveryId, null);
  assert.deepEqual(empty.deliveries, []);
  const initial = await createInitialMap(store);
  const first = initial.focusDeliveryId;
  const reviewId = await submitGoal(store);
  const previous = await store.getPlan(rootId);
  const request = {
    ...delivery, title: "Independent release", summary: "A separate request",
    paths: [{ id: "build", title: "Build" }, { id: "test", title: "Check build", dependsOn: ["build"] }],
  };
  const result = await invoke("task_map_create_delivery", request);
  assert.notEqual(result.isError, true, result.text);
  const { deliveryId, goalId: newGoalId, readyNodeIds } = result.structuredContent;
  assert.ok(deliveryId);
  assert.notEqual(deliveryId, first);
  assert.equal(newGoalId, "goal");
  assert.deepEqual(readyNodeIds, ["build"]);

  const current = await get();
  assert.equal(current.focusDeliveryId, deliveryId);
  assert.equal(current.title, request.title);
  assert.equal(current.summary, request.summary);
  assert.equal(current.revision, previous.revision + 1);
  assert.deepEqual(current.nodes.map(({ id }) => id).sort(), ["build", "goal", "test"]);
  assert.deepEqual(current.nodes.find(({ role }) => role === "goal").dependsOn, ["test"]);
  assert.deepEqual(current.readyNodeIds, ["build"]);
  assert.equal(current.deliveries.length, 2);
  const waiting = deliveryById(current, first);
  assert.equal(waiting.goalStatus, "pending_review");
  assert.equal(waiting.pendingReviewCount, 1);
  assert.equal(deliveryById(current, deliveryId).pendingReviewCount, 0);
  assert.ok(current.deliveries.every((entry) => !("nodes" in entry)));
  assert.ok(!JSON.stringify(current).includes(reviewId));
  const preview = await get(first);
  assert.equal(preview.deliveryId, first);
  assert.equal(preview.focusDeliveryId, deliveryId);
  assert.equal(preview.nodes[0].reviewId, reviewId);
  assert.equal((await get()).revision, current.revision);

  const reloaded = new TaskPlanStore(directory);
  const [summary] = await reloaded.listPlanSummaries();
  assert.equal(summary.pendingReview, 1);
  assert.equal(summary.goalStatus, "planned");
  assert.equal(summary.total, current.nodes.length);
  const persisted = await reloaded.getPlan(rootId);
  assert.equal(persisted.focusDeliveryId, deliveryId);
  assert.deepEqual(deliveryById(persisted, first), deliveryById(previous, first));
  const rpc = { workspaceId: rootId, deliveryId: first };
  assert.deepEqual(focusDeliveryRpc.input.parse(rpc), rpc);
  const updates = [];
  const unsubscribe = reloaded.subscribe(rootId, (plan) => updates.push(plan));
  const focused = await reloaded.focusDelivery(rootId, first);
  await reloaded.focusDelivery(rootId, first);
  unsubscribe();
  assert.deepEqual(updates, [focused]);
  assert.equal(focused.focusDeliveryId, first);
  assert.equal(focused.revision, persisted.revision + 1);
  assert.equal(focused.title, previous.title);
  assert.equal(focused.summary, previous.summary);
  assert.deepEqual(focused.nodes, previous.nodes);
  assert.deepEqual((await new TaskPlanStore(directory).getPlan(rootId)), focused);
});

test("delivery creation validates its goal, parent and local DAG before changing focus or history", async (t) => {
  const { store, directory } = await fixture(t);
  const before = await createInitialMap(store, { withPrerequisite: true });
  for (const invalid of [{ goal: " " }, { acceptanceCriteria: [] }, { paths: [goal] }]) {
    assert.equal(createDeliveryInputSchema.safeParse({ ...delivery, ...invalid }).success, false);
  }
  const build = { id: "build", title: "Build" };
  for (const invalid of [
    { goal: " " }, { acceptanceCriteria: [] }, { parentDeliveryId: "unknown" },
    { paths: [{ ...build, dependsOn: [prerequisiteId] }] },
    { paths: [{ ...build, dependsOn: ["test"] }, { id: "test", title: "Check", dependsOn: ["build"] }] },
    { paths: [goal] }, { paths: [build, build] },
  ]) {
    await assert.rejects(store.createDelivery(rootId, { ...delivery, ...invalid }));
  }
  await assert.rejects(store.focusDelivery(rootId, "unknown"));
  await assert.rejects(store.upsertNodes(rootId, { deliveryId: "unknown", nodes: [build] }));
  assert.deepEqual(await store.getPlan(rootId), before);
  assert.deepEqual(await new TaskPlanStore(directory).getPlan(rootId), before);
});

test("a small follow-up links an accepted delivery without inheriting any execution nodes", async (t) => {
  const { store, get, invoke } = await fixture(t);
  const accepted = await acceptGoal(store);
  const parentDeliveryId = accepted.focusDeliveryId;
  const result = await invoke("task_map_create_delivery", {
    ...delivery, title: "Small correction", parentDeliveryId,
  });
  assert.notEqual(result.isError, true, result.text);
  const plan = await get();
  assert.equal(deliveryById(plan, plan.focusDeliveryId).parentDeliveryId, parentDeliveryId);
  assert.equal(deliveryById(plan, parentDeliveryId).goalStatus, "done");
  assert.equal(plan.nodes.length, 1);
  assert.equal(plan.nodes[0].role, "goal");
  assert.deepEqual(plan.nodes[0].dependsOn, []);
  assert.deepEqual(plan.readyNodeIds, []);
  assert.deepEqual(deliveryById(await store.getPlan(rootId), parentDeliveryId), deliveryById(accepted, parentDeliveryId));
});

test("same-ID paths and goals in different deliveries remain isolated during background work and review", async (t) => {
  const { store, invoke, directory } = await fixture(t);
  const request = { ...delivery, paths: [{ id: "check", title: "Verify" }] };
  const first = (await store.createDelivery(rootId, request)).focusDeliveryId;
  const focused = await store.createDelivery(rootId, { ...request, title: "Independent release" });
  const second = focused.focusDeliveryId;
  const check = { deliveryId: first, nodeId: "check" };
  const started = await invoke("task_map_start_node", check);
  assert.notEqual(started.isError, true, started.text);
  const verified = await invoke("task_map_verify_node", { ...check, verificationSummary: "Passed" });
  assert.notEqual(verified.isError, true, verified.text);
  const submitted = await invoke("task_map_submit_review", { ...submission, deliveryId: first, nodeId: "goal" });
  assert.notEqual(submitted.isError, true, submitted.text);
  const firstReview = submitted.structuredContent.reviewId;
  assert.ok(firstReview);
  const waiting = await store.getPlan(rootId);
  assert.equal(waiting.focusDeliveryId, second);
  assert.deepEqual(waiting.nodes, focused.nodes);
  assert.equal(deliveryById(waiting, first).nodes.find((n) => n.role === "goal").reviewId, firstReview);

  await store.verifyNode(rootId, { nodeId: "check", verificationSummary: "Also passed" });
  const { plan, gaps } = await store.submitReview(rootId, { ...submission, nodeId: "goal" });
  assert.deepEqual(gaps, []);
  const secondReview = plan.nodes.find((node) => node.role === "goal").reviewId;
  assert.notEqual(firstReview, secondReview);
  const approval = { deliveryId: first, nodeId: "goal", reviewId: firstReview, approved: true };
  await assert.rejects(store.reviewGoal(rootId, { ...approval, deliveryId: second }));
  const approved = await store.reviewGoal(rootId, approval);
  assert.equal(approved.focusDeliveryId, second);
  assert.deepEqual(approved.nodes, plan.nodes);
  assert.equal(deliveryById(approved, first).nodes.find((n) => n.role === "goal").status, "done");

  await store.focusDelivery(rootId, first);
  const rejected = await store.reviewGoal(rootId, {
    deliveryId: second, nodeId: "goal", reviewId: secondReview, approved: false, comment: "Revise the preview",
  });
  assert.equal(rejected.focusDeliveryId, first);
  assert.deepEqual(rejected.nodes, deliveryById(approved, first).nodes);
  assert.equal(deliveryById(rejected, second).nodes.find((n) => n.role === "goal").status, "failed");
  assert.deepEqual(await new TaskPlanStore(directory).getPlan(rootId), rejected);
});

test("concurrent edits and path removal are scoped to a delivery even across focus changes", async (t) => {
  const { store, invoke, get } = await fixture(t);
  const first = (await store.createDelivery(rootId, delivery)).focusDeliveryId;
  const current = await store.createDelivery(rootId, { ...delivery, title: "Second" });
  const second = current.focusDeliveryId;
  const patch = (deliveryId, title) => ({ deliveryId, nodes: [{ id: "same", title }] });
  const [a, b] = await Promise.all([
    invoke("task_map_upsert_nodes", patch(first, "First path")),
    invoke("task_map_upsert_nodes", patch(second, "Second path")),
    store.focusDelivery(rootId, first),
  ]);
  assert.notEqual(a.isError, true, a.text);
  assert.notEqual(b.isError, true, b.text);
  assert.equal((await get()).revision, current.revision + 3);
  assert.equal((await get()).nodes.find((node) => node.id === "same").title, "First path");
  assert.equal((await get(second)).nodes.find((node) => node.id === "same").title, "Second path");
  const result = await invoke("task_map_remove_nodes", { deliveryId: second, nodeIds: ["same"] });
  assert.notEqual(result.isError, true, result.text);
  assert.deepEqual((await get()).readyNodeIds, ["same"]);
  assert.deepEqual((await get(second)).readyNodeIds, []);
});

test("task_map_get distinguishes no goal, agent submission and actual user approval", async (t) => {
  const { store, get } = await fixture(t);
  assert.deepEqual((await get()).goalState, { goalId: null, status: null, acceptedByUser: false });

  await createInitialMap(store);
  const reviewId = await submitGoal(store);
  assert.deepEqual((await get()).goalState, { goalId, status: "pending_review", acceptedByUser: false });

  await store.reviewGoal(rootId, { nodeId: goalId, reviewId, approved: true });
  assert.deepEqual((await get()).goalState, { goalId, status: "done", acceptedByUser: true });
});

test("new work invalidates the pending review without replacing the delivery goal", async (t) => {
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
  assert.ok(!currentGoal.reviewId);
  assert.deepEqual(currentGoal.dependsOn, ["regression"]);
  assert.deepEqual(updated.nodes.find(({ id }) => id === "regression").dependsOn, ["bugfix"]);

  const prematureReview = await invoke("task_map_submit_review", submission);
  assert.equal(prematureReview.isError, true);
  assert.deepEqual(prematureReview.structuredContent.gaps.map((gap) => gap.nodeId).sort(), ["bugfix", "regression"]);
  assert.equal((await get()).goalState.status, "planned");

  const partial = await invoke("task_map_remove_nodes", { nodeIds: [goalId] });
  assert.equal(partial.isError, true, partial.text);
  const clear = await invoke("task_map_remove_nodes", { nodeIds: updated.nodes.map((node) => node.id) });
  assert.equal(clear.isError, true, clear.text);
  assert.equal((await get()).goalState.goalId, goalId);

  const removed = await invoke("task_map_remove_nodes", { nodeIds: ["regression"] });
  assert.notEqual(removed.isError, true, removed.text);
  assert.deepEqual((await get()).nodes.map((node) => node.id).sort(), ["bugfix", goalId]);
});

test("the accepted history cannot be reopened through ordinary tool mutations", async (t) => {
  const { store, invoke } = await fixture(t);
  const accepted = await acceptGoal(store);

  for (const [toolName, input] of [
    ["task_map_start_node", { nodeId: goalId, force: true }],
    ["task_map_submit_review", submission],
    ["task_map_verify_node", { nodeId: goalId, report: { summary: "A stale submission" } }],
    ["task_map_upsert_nodes", { nodes: [{ ...goal, title: "A replacement request" }] }],
    ["task_map_upsert_nodes", { nodes: [{ id: "bugfix", title: "A separate concern" }] }],
  ]) {
    const result = await invoke(toolName, input);
    assert.equal(result.isError, true, result.text);
  }
  assert.deepEqual(await store.getPlan(rootId), accepted);

  const focused = await store.createDelivery(rootId, delivery);
  const restarted = await invoke("task_map_start_node", {
    deliveryId: accepted.focusDeliveryId, nodeId: prerequisiteId, force: true,
  });
  assert.equal(restarted.isError, true, restarted.text);
  assert.deepEqual(await store.getPlan(rootId), focused);
});

test("only an explicit submission can enter review, and only the user can accept", async (t) => {
  const { store, get } = await fixture(t);
  await store.upsertNodes(rootId, {
    nodes: [{
      ...goal,
      acceptanceCriteria: [{ id: "manual", kind: "manual", text: "Confirm the release" }],
    }],
  });
  for (const status of ["pending_review", "done"]) {
    await assert.rejects(store.updateNodeStatus(rootId, { nodeId: goalId, status }));
  }
  for (const passed of [true, false]) {
    await store.toggleCriterion(rootId, { nodeId: goalId, criterionId: "manual", passed });
    assert.ok(!["pending_review", "done"].includes((await get()).goalState.status));
  }
  await assert.rejects(store.reviewGoal(rootId, { nodeId: goalId, approved: true }));

  const { plan, gaps } = await store.submitReview(rootId, { ...submission, criteriaResults: [manual] });
  assert.deepEqual(gaps, []);
  await store.toggleCriterion(rootId, { nodeId: goalId, criterionId: "manual", reviewId: plan.nodes[0].reviewId, passed: true });
  assert.deepEqual((await get()).goalState, { goalId, status: "pending_review", acceptedByUser: false });
  await store.reviewGoal(rootId, { nodeId: goalId, reviewId: plan.nodes[0].reviewId, approved: true });
  assert.deepEqual((await get()).goalState, { goalId, status: "done", acceptedByUser: true });
});

test("the four-sentence Leader prompt covers alignment, delegation, delivery and review", () => {
  const prompt = buildLeaderSystemPrompt([
    { name: "Sample Worker", provider: "codex", model: "gpt-sample", notes: "sample" },
  ]);
  const [protocol] = prompt.split("\n\n");
  assert.equal(protocol.match(/。/g)?.length, 4);
  assert.match(protocol, /目标.*验收标准/);
  assert.match(protocol, /Paseo.*Worker/);
  assert.match(protocol, /task_map_create_delivery/);
  assert.match(protocol, /parentDeliveryId/);
  assert.match(protocol, /证据.*task_map_submit_review/);
  assert.match(prompt, /盯到闭环.*Worker 回报.*未闭环事项.*已获授权且不受阻的先推进/);
  assert.match(prompt, /还差什么.*下一步.*用户做什么.*只追问剩下的未决项.*别把建议或沉默当成同意.*暂缓.*别再催/);
  assert.match(prompt, /每次回复末尾都写「待你处理」.*连续漏答.*什么事、已做到哪、已知依据.*请你做什么.*重列选项、利弊和建议.*重附成果预览.*验证证据.*验收要点.*卡点和步骤.*宁可重复.*别把推测当事实.*别添新门槛/);
  assert.match(prompt, /leader_message_secretary/);
  assert.match(prompt, /方案模板.*目标.*效果预览.*做法.*验收标准.*不做/);
  assert.match(prompt, /验收报告模板.*一句话结论.*真实.*逐条.*遗留问题/);
  assert.doesNotMatch(prompt, /请提醒用户|dependsOn|pending_review|resetMap|acceptedByUser|acceptedAsGoal/);
  assert.match(prompt, /list_profiles/);
  assert.match(prompt, /严禁对 .*\/tmp.*\/private\/tmp.*\/var\/folders.*调用 .*create_workspace\(isolation: "local", path: .*不得.*独立 workspace 路径派发 Worker/);
  assert.match(prompt, /当前项目下.*isolation: "worktree"/);
  assert.match(prompt, /复用当前 workspace 派发 Worker.*prompt.*读写限定在该临时目录内/);
  assert.doesNotMatch(prompt, /gpt-sample/);
  assert.doesNotMatch(prompt, /Sample Worker/);
});

test("changing a submitted goal's criteria requires a fresh review", async (t) => {
  const { store, get, upsert } = await fixture(t);
  await createInitialMap(store);
  const reviewId = await submitGoal(store);

  assert.notEqual((await upsert({ nodes: [goal] })).isError, true);
  assert.equal((await get()).goalState.status, "pending_review");

  assert.notEqual((await upsert({ nodes: [{
    ...goal,
    acceptanceCriteria: [{ id: "new-check", kind: "auto", text: "Check the new requirement" }],
  }] })).isError, true);
  const current = await get();
  assert.deepEqual(current.goalState, { goalId, status: "planned", acceptedByUser: false });
  assert.equal((await store.getPlan(rootId)).nodes.find(({ id }) => id === goalId).report, null);
  assert.ok(!current.nodes[0].reviewId);
  await assert.rejects(store.reviewGoal(rootId, { nodeId: goalId, reviewId, approved: true }));
});

test("the ready queue contains paths only, even after the last path finishes", async (t) => {
  const { store, get, invoke } = await fixture(t);
  const plan = await createInitialMap(store, { withPrerequisite: true });
  assert.deepEqual(findReadyNodeIds(plan.nodes), [prerequisiteId]);
  const result = await invoke("task_map_verify_node", {
    nodeId: prerequisiteId, verificationSummary: "Checks passed",
  });
  assert.notEqual(result.isError, true, result.text);
  assert.doesNotMatch(result.text, /已抵达目标|请提醒用户/);
  assert.deepEqual((await get()).readyNodeIds, []);
  await assert.rejects(store.startNode(rootId, { nodeId: goalId, force: true }), /路径/);
  for (const status of ["planned", "failed", "needs_reverify"]) {
    assert.deepEqual(findReadyNodeIds([{ ...goal, status, dependsOn: [] }]), []);
  }
});

test("verifyNode cannot submit a goal and a checkbox cannot verify an automatic check", async (t) => {
  const { store, invoke } = await fixture(t);
  const before = await createInitialMap(store);
  for (const verifiedBy of ["agent", "user"]) {
    await assert.rejects(store.verifyNode(rootId, { ...submission, verifiedBy }), /task_map_submit_review/);
  }
  const result = await invoke("task_map_verify_node", submission);
  assert.equal(result.isError, true);
  assert.match(result.text, /task_map_submit_review/);
  await assert.rejects(store.toggleCriterion(rootId, { nodeId: goalId, criterionId: auto.id, passed: true }));
  assert.deepEqual(await store.getPlan(rootId), before);
});

test("submitReview collects all missing prerequisites, checks, previews and report gaps atomically", async (t) => {
  const { directory, store, invoke } = await fixture(t);
  const before = await createInitialMap(store, { withPrerequisite: true });
  const result = await invoke("task_map_submit_review", {
    nodeId: goalId,
    criteriaResults: [],
    report: { summary: "  ", screenshots: [{ path: path.join(directory, "missing.png") }] },
  });
  assert.equal(result.isError, true, result.text);
  const { gaps } = result.structuredContent;
  assert.deepEqual(gaps.map(({ code }) => code).sort(), ["auto", "manual", "screenshot", "summary", "unfinished_path"]);
  assert.equal(gaps.find(({ code }) => code === "unfinished_path").nodeId, prerequisiteId);
  for (const code of ["auto", "manual"]) {
    assert.equal(gaps.find((gap) => gap.code === code).criterionId, code);
  }
  assert.ok(gaps.every(({ message }) => message.trim().length > 0));
  assert.deepEqual(await new TaskPlanStore(directory).getPlan(rootId), before);
});

test("each submission gate independently blocks review without updating the plan", async (t) => {
  const { directory, store } = await fixture(t);
  const before = await createInitialMap(store);
  for (const [code, changes] of [
    ["auto", { criteriaResults: [{ ...auto, passed: false }, manual] }],
    ["auto", { criteriaResults: [{ ...auto, evidence: " " }, manual] }],
    ["manual", { criteriaResults: [auto, { ...manual, evidence: "\n" }] }],
    ["manual", { criteriaResults: [auto] }],
    ["invalid_result", { criteriaResults: [auto, manual, auto] }],
    ["invalid_result", { criteriaResults: [auto, manual, { ...auto, id: "unknown" }] }],
    ["summary", { report: { summary: "\t" } }],
    ["screenshot", { report: { ...submission.report, screenshots: [{ path: path.join(directory, "missing.png") }] } }],
  ]) {
    const { plan, gaps } = await store.submitReview(rootId, { ...submission, ...changes });
    assert.deepEqual(gaps.map((gap) => gap.code), [code]);
    assert.deepEqual(plan, before);
    assert.deepEqual(await store.getPlan(rootId), before);
  }
});

test("explicit review persists evidence, keeps manual checks pending and reports neutrally", async (t) => {
  const { directory, store, invoke } = await fixture(t);
  await createInitialMap(store);
  const screenshot = { path: path.join(directory, "preview.gif"), caption: "Release preview" };
  await writeFile(screenshot.path, Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"));
  const result = await invoke("task_map_submit_review", {
    ...submission,
    criteriaResults: [auto, { ...manual, passed: true }],
    report: { ...submission.report, screenshots: [screenshot] },
  });
  assert.notEqual(result.isError, true, result.text);
  assert.doesNotMatch(result.text, /请提醒用户|请.*验收通过/);
  const { reviewId, evidenceCount, screenshotCount } = result.structuredContent;
  assert.ok(reviewId);
  assert.equal(evidenceCount, 2);
  assert.equal(screenshotCount, 1);
  const reloaded = new TaskPlanStore(directory);
  const [pending] = (await reloaded.getPlan(rootId)).nodes;
  assert.equal(pending.reviewId, reviewId);
  assert.equal(pending.status, "pending_review");
  assert.deepEqual(pending.report.screenshots, [{ ...screenshot, criterionIds: [], focus: null }]);
  const [checked, preview] = pending.acceptanceCriteria;
  assert.equal(checked.passed, true);
  assert.equal(checked.verifiedBy, "agent");
  assert.equal(checked.evidence, auto.evidence);
  assert.equal(preview.passed, false);
  assert.equal(preview.evidence, manual.evidence);
  const [accepted] = (await reloaded.reviewGoal(rootId, { nodeId: goalId, reviewId, approved: true })).nodes;
  assert.equal(accepted.status, "done");
  assert.deepEqual(accepted.acceptanceCriteria[0], checked);
  assert.equal(accepted.acceptanceCriteria[1].verifiedBy, "user");
  assert.equal(accepted.acceptanceCriteria[1].passed, true);
  assert.equal(accepted.acceptanceCriteria[1].evidence, manual.evidence);
});

test("resubmission invalidates stale approvals and rejections", async (t) => {
  const { store } = await fixture(t);
  await createInitialMap(store);
  const first = await submitGoal(store);
  const rpcInput = { workspaceId: rootId, nodeId: goalId, approved: true };
  assert.equal(reviewGoalRpc.input.safeParse(rpcInput).success, false);
  assert.equal(reviewGoalRpc.input.safeParse({ ...rpcInput, reviewId: first }).success, true);
  await store.reviewGoal(rootId, { nodeId: goalId, reviewId: first, approved: false });
  const { gaps } = await store.submitReview(rootId, { ...submission, criteriaResults: [] });
  assert.deepEqual(gaps.map(({ code }) => code).sort(), ["auto", "manual"]);
  const second = await submitGoal(store);
  assert.notEqual(second, first);
  const pending = await store.getPlan(rootId);
  for (const reviewId of [undefined, first]) {
    await assert.rejects(store.toggleCriterion(rootId, { nodeId: goalId, criterionId: manual.id, reviewId, passed: true }));
    for (const approved of [true, false]) {
      await assert.rejects(store.reviewGoal(rootId, { nodeId: goalId, reviewId, approved }));
    }
  }
  assert.deepEqual(await store.getPlan(rootId), pending);
  await store.reviewGoal(rootId, { nodeId: goalId, reviewId: second, approved: true });
});

test("changing evidence or removing a completed path invalidates the pending submission", async (t) => {
  const { store } = await fixture(t);
  await createInitialMap(store, { withPrerequisite: true });
  await store.verifyNode(rootId, { nodeId: prerequisiteId, verificationSummary: "Initial results" });
  const first = await submitGoal(store);
  const updated = await store.verifyNode(rootId, { nodeId: prerequisiteId, verificationSummary: "Revised results" });
  assert.equal(updated.plan.nodes.find((node) => node.id === goalId).reviewId, null);
  await assert.rejects(store.reviewGoal(rootId, { nodeId: goalId, reviewId: first, approved: true }));
  const second = await submitGoal(store);
  const removed = await store.removeNodes(rootId, [prerequisiteId]);
  assert.equal(removed.nodes[0].reviewId, null);
  await assert.rejects(store.reviewGoal(rootId, { nodeId: goalId, reviewId: second, approved: true }));
});

test("approval refuses persisted review data with failed or unsubstantiated auto checks", async (t) => {
  const { directory, store } = await fixture(t);
  await createInitialMap(store);
  const reviewId = await submitGoal(store);
  const pending = await store.getPlan(rootId);
  for (const change of [{ passed: false }, { evidence: "  " }]) {
    const invalid = structuredClone(pending);
    Object.assign(deliveryById(invalid, pending.focusDeliveryId).nodes[0].acceptanceCriteria[0], change);
    await writeFile(path.join(directory, rootId + ".json"), JSON.stringify(invalid));
    const reloaded = new TaskPlanStore(directory);
    await assert.rejects(reloaded.reviewGoal(rootId, { nodeId: goalId, reviewId, approved: true }));
    assert.equal((await reloaded.getPlan(rootId)).nodes[0].acceptanceCriteria[1].passed, false);
  }
});

test("goal definitions require intent and at least one criterion, including direct store writes", async (t) => {
  const { store } = await fixture(t);
  for (const changes of [{ goal: undefined }, { goal: " " }, { acceptanceCriteria: undefined }, { acceptanceCriteria: [] }]) {
    const incomplete = { ...goal, ...changes };
    assert.equal(upsertNodeInputSchema.safeParse(incomplete).success, false);
    await assert.rejects(store.upsertNodes(rootId, { nodes: [incomplete] }));
  }
  assert.equal((await store.getPlan(rootId)).revision, 0);
  await createInitialMap(store);
  for (const changes of [{ goal: " " }, { acceptanceCriteria: [] }]) {
    await assert.rejects(store.upsertNodes(rootId, { nodes: [{ id: goalId, title: goal.title, ...changes }] }));
  }
});

test("legacy goals without intent, criteria or a review ID still load but cannot be approved", async (t) => {
  const { directory, store } = await fixture(t);
  const timestamp = "2025-01-01T00:00:00.000Z";
  const legacy = {
    taskRootWorkspaceId: rootId, updatedAt: timestamp, revision: 9,
    nodes: [{ id: goalId, title: goal.title, role: "goal", status: "pending_review", createdAt: timestamp, updatedAt: timestamp }],
  };
  await writeFile(path.join(directory, rootId + ".json"), JSON.stringify(legacy));
  const plan = await store.getPlan(rootId);
  assert.equal(plan.revision, 9);
  assert.equal(plan.nodes[0].title, goal.title);
  assert.equal(plan.nodes[0].status, "planned");
  await assert.rejects(store.reviewGoal(rootId, { nodeId: goalId, approved: true }));
  const { gaps } = await store.submitReview(rootId, { ...submission, criteriaResults: [] });
  assert.ok(gaps.some(({ code }) => code === "goal"));
});

test("a flat map migrates once, preserving rolled-over release history, dependencies and evidence", async (t) => {
  const { directory, store } = await fixture(t);
  const timestamp = "2025-01-01T00:00:00.000Z";
  const dates = { createdAt: timestamp, updatedAt: timestamp };
  const previous = {
    id: "published", title: "Published release", role: "path", acceptedAsGoal: true, status: "done",
    dependsOn: [prerequisiteId], report: { summary: "Preview approved.", screenshots: [] }, ...dates,
  };
  const legacy = {
    taskRootWorkspaceId: rootId, updatedAt: timestamp, revision: 18, title: "Legacy", summary: "Previous work",
    nodes: [
      { id: prerequisiteId, title: "Original checks", role: "path", status: "done", ...dates },
      previous,
      { ...goal, dependsOn: [previous.id], ...dates },
    ],
  };
  const filename = path.join(directory, rootId + ".json");
  await writeFile(filename, JSON.stringify(legacy));
  const plan = await store.getPlan(rootId);
  assert.equal(plan.deliveries.length, 1);
  assert.equal(await readFile(filename, "utf8"), JSON.stringify(legacy));
  assert.equal(plan.focusDeliveryId, plan.deliveries[0].id);
  assert.equal(plan.title, legacy.title);
  assert.equal(plan.summary, legacy.summary);
  assert.equal(plan.revision, legacy.revision);
  assert.equal(plan.nodes.length, 3);
  const historical = plan.nodes.find((node) => node.id === previous.id);
  assert.equal(historical.status, "done");
  assert.equal(historical.sealed, true);
  assert.ok(!("acceptedAsGoal" in historical));
  assert.deepEqual(historical.report, previous.report);
  assert.deepEqual(historical.dependsOn, previous.dependsOn);
  for (const nodeId of [previous.id, prerequisiteId]) {
    await assert.rejects(store.startNode(rootId, { nodeId, force: true }));
    await assert.rejects(store.removeNodes(rootId, [nodeId]));
  }
  const next = await store.createDelivery(rootId, delivery);
  assert.equal(next.deliveries.length, 2);
  assert.deepEqual(deliveryById(next, plan.focusDeliveryId).nodes, plan.nodes);
  const persisted = JSON.parse(await readFile(filename, "utf8"));
  assert.equal(persisted.deliveries.length, 2);
  assert.ok(!("nodes" in persisted));
  assert.deepEqual(await new TaskPlanStore(directory).getPlan(rootId), next);
});

test("the retired reset option cannot erase a delivery or replace its goal", async (t) => {
  const { store, invoke } = await fixture(t);
  const before = await createInitialMap(store);
  const result = await invoke("task_map_upsert_nodes", { resetMap: true, nodes: [nextGoal] });
  assert.equal(result.isError, true);
  assert.deepEqual(await store.getPlan(rootId), before);
});

test("goal preview survives reload and edits, and changing it invalidates review", async (t) => {
  const { directory, invoke, get, upsert, store } = await fixture(t);
  const shot = { path: path.join(directory, "preview.gif"), caption: "通知" };
  await writeFile(shot.path, Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"));
  const preview = { summary: "构建失败", screenshots: [shot] };
  const method = "发送通知，不做重试";
  await invoke("task_map_create_delivery", { ...delivery, preview, method });
  const saved = (await new TaskPlanStore(directory).getPlan(rootId)).nodes[0];
  const expectedPreview = {
    ...preview,
    screenshots: [{ ...shot, criterionIds: [], focus: null }],
  };
  assert.deepEqual(saved.preview, expectedPreview);
  assert.equal(saved.method, method);
  const patch = { id: "goal", title: delivery.title };
  await upsert({ nodes: [{ ...patch, notes: "note" }] });
  assert.deepEqual((await get()).nodes[0].preview, expectedPreview);
  await store.submitReview(rootId, { ...submission, nodeId: "goal" });
  assert.equal((await get()).goalState.status, "pending_review");
  await upsert({ nodes: [{ ...patch, preview: { summary: "发布失败" } }] });
  const updated = (await get()).nodes[0];
  assert.equal(updated.preview.summary, "发布失败");
  assert.equal(updated.reviewId, null);
  assert.equal(updated.report, null);
  assert.equal(updated.status, "planned");
  await assert.rejects(store.upsertNodes(rootId, { nodes: [{ ...patch, preview: { screenshots: [{ path: shot.path + ".png" }] } }] }), /不存在/);
});

test("preview requires content, belongs only to a goal and can be explicitly cleared", async (t) => {
  const { store, get } = await fixture(t);
  assert.equal(createDeliveryInputSchema.safeParse({ ...delivery, preview: { summary: " " } }).success, false);
  const preview = { summary: "样例输出", screenshots: [] };
  await store.createDelivery(rootId, { ...delivery, preview });
  await assert.rejects(store.upsertNodes(rootId, { nodes: [{ id: "path", title: "Path", preview }] }), /只有目标/);
  await store.upsertNodes(rootId, { nodes: [{ id: "goal", title: delivery.title, preview: null }] });
  assert.equal((await get()).nodes[0].preview, undefined);
});
