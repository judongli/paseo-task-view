import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildLeaderSystemPrompt, createPlanAgentTools } from "../server/plan-agent-tools.ts";
import { RouteStore } from "../server/route-store.ts";
import {
  allThingsDone,
  currentStepIndex,
  ledgerEntries,
  thingLedgerStatus,
} from "../shared/route-contracts.ts";

const rootId = "task-root";
const auto = { id: "auto", passed: true, evidence: "12 regression tests passed." };
const manual = { id: "manual", passed: false, evidence: "Open the release page to inspect the preview." };
const goalCriteria = [
  { id: "auto", kind: "auto", text: "Regression tests pass" },
  { id: "manual", kind: "manual", text: "Review the preview" },
];
const thingInput = {
  title: "First release",
  goal: "Publish the release preview",
  acceptanceCriteria: goalCriteria,
  steps: [
    { title: "Build the bundle", handoff: "A bundle", acceptanceCriteria: [{ id: "k1", text: "Bundle builds" }] },
    { title: "Verify the bundle", handoff: "A verdict" },
  ],
};
const submission = {
  criteriaResults: [auto, manual],
  report: { summary: "The release preview is available.", leftovers: [] },
};

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "route-lifecycle-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new RouteStore(directory);
  const tools = new Map(createPlanAgentTools(store).map((tool) => [tool.name, tool]));
  const context = {
    agent: { id: "leader", workspaceId: "child-workspace" },
    paseo: {
      workspaces: {
        async list() {
          return { entries: [{ id: rootId }, { id: "child-workspace", parentWorkspaceId: rootId }] };
        },
      },
    },
    signal: new AbortController().signal,
  };
  const invoke = async (name, input) => {
    const tool = tools.get(name);
    assert.ok(tool, name);
    return tool.execute(tool.input.parse(input), context);
  };
  const create = async (extra = {}) => (await store.createThing(rootId, { ...thingInput, ...extra })).thing;
  const book = () => store.getBook(rootId);
  const thingOf = async (id) => (await book()).things.find((thing) => thing.id === id);
  return { directory, store, tools, invoke, create, book, thingOf };
}

/** Completes every step of a thing with real evidence so it can be submitted. */
async function finishRoute(store, thing) {
  for (const step of thing.steps) {
    await store.stepAction(rootId, {
      thingId: thing.id,
      stepId: step.id,
      action: "complete",
      summary: `${step.title} done`,
      criteriaResults: step.acceptanceCriteria.map((c) => ({ id: c.id, passed: true, evidence: "checked" })),
    });
  }
}

async function submit(store, thing, extra = {}) {
  const result = await store.submitReview(rootId, { thingId: thing.id, ...submission, ...extra });
  assert.deepEqual(result.gaps, []);
  assert.equal(result.thing.reviewStatus, "pending");
  return result.thing.reviewId;
}

async function confirmManual(store, thing, reviewId) {
  const approval = { thingId: thing.id, reviewId, approved: true };
  const before = await store.getBook(rootId);
  await assert.rejects(store.reviewThing(rootId, approval), /人工项未确认/);
  assert.deepEqual(await store.getBook(rootId), before);
  await store.toggleCriterion(rootId, {
    deliveryId: thing.id, nodeId: "goal", criterionId: "manual", reviewId, passed: true,
  });
}

async function acceptThing(store, thing) {
  await finishRoute(store, thing);
  const reviewId = await submit(store, thing);
  await confirmManual(store, thing, reviewId);
  await store.reviewThing(rootId, { thingId: thing.id, reviewId, approved: true });
  return reviewId;
}

// ─── createThing ─────────────────────────────────────────────────────────────

test("createThing validates goal, criteria, steps, parent and unique step ids", async (t) => {
  const { store, book } = await fixture(t);
  await assert.rejects(store.createThing(rootId, { ...thingInput, goal: "  " }), /goal/);
  await assert.rejects(store.createThing(rootId, { ...thingInput, acceptanceCriteria: [] }), /验收标准/);
  await assert.rejects(store.createThing(rootId, { ...thingInput, steps: [] }), /步骤/);
  await assert.rejects(store.createThing(rootId, { ...thingInput, parentThingId: "ghost" }), /ghost/);
  await assert.rejects(
    store.createThing(rootId, { ...thingInput, steps: [{ id: "a", title: "A" }, { id: "a", title: "B" }] }),
    /步骤 ID 重复/,
  );
  assert.deepEqual((await book()).things, []);
});

test("createThing gives steps ordered auto ids and moves focus to the new thing", async (t) => {
  const { store, create } = await fixture(t);
  const first = await create();
  assert.deepEqual(first.steps.map((step) => step.id), ["s1", "s2"]);
  assert.deepEqual(first.steps.map((step) => step.title), ["Build the bundle", "Verify the bundle"]);
  assert.ok(first.steps.every((step) => step.status === "todo"));
  const mixed = await create({ steps: [{ id: "s2", title: "Explicit" }, { title: "Auto" }] });
  assert.deepEqual(mixed.steps.map((step) => step.id), ["s2", "s3"]);

  const book = await store.getBook(rootId);
  assert.equal(book.focusThingId, mixed.id);
  assert.equal(book.things.length, 2);
  assert.equal(first.acceptanceCriteria.length, 2);
  assert.equal(first.reviewStatus, "none");
});

test("createThing links an accepted parent and supersedes closes old things with supersededBy", async (t) => {
  const { store, create, thingOf } = await fixture(t);
  const old = await create({ title: "Old plan" });
  const bystander = await create({ title: "Bystander" });
  const next = await store.createThing(rootId, {
    ...thingInput, title: "New plan", parentThingId: bystander.id, supersedes: [old.id, "ghost", old.id],
  }, []);
  const replaced = await thingOf(old.id);
  assert.equal(replaced.closeReason, "superseded");
  assert.equal(replaced.supersededBy, next.thing.id);
  assert.ok(replaced.closedAt);
  assert.equal((await thingOf(bystander.id)).closedAt ?? null, null);
  assert.equal(next.thing.parentThingId, bystander.id);
});

test("supersedes with an unknown id warns without blocking creation", async (t) => {
  const { store } = await fixture(t);
  const warnings = [];
  const { thing } = await store.createThing(rootId, { ...thingInput, supersedes: ["ghost"] }, warnings);
  assert.ok(thing.id);
  assert.deepEqual(warnings, ["未找到要收起的事（thingId）：ghost"]);
});

// ─── planThing ───────────────────────────────────────────────────────────────

test("replanFrom keeps earlier footprints, replaces later steps and records a decision", async (t) => {
  const { store, create } = await fixture(t);
  const thing = await create({ steps: [{ title: "One" }, { title: "Two" }, { title: "Three" }] });
  await store.stepAction(rootId, { thingId: thing.id, stepId: "s1", action: "complete", summary: "one done" });
  const before = (await store.getBook(rootId)).things[0].steps[0];

  const { thing: replanned } = await store.planThing(rootId, {
    thingId: thing.id,
    replanFrom: "s2",
    reason: "api changed",
    steps: [{ title: "New A" }, { title: "New B" }],
  });
  assert.deepEqual(replanned.steps.map((step) => step.title), ["One", "New A", "New B"]);
  assert.deepEqual(replanned.steps[0], before);
  assert.equal(replanned.steps[0].status, "done");
  assert.ok(replanned.steps.slice(1).every((step) => step.status === "todo"));
  assert.equal(new Set(replanned.steps.map((step) => step.id)).size, 3);
  assert.equal(replanned.decisions.length, 1);
  assert.match(replanned.decisions[0].text, /^换做法：New A → New B.*（原因：api changed）$/);
  assert.equal(replanned.decisions[0].stepId, "s1");
});

test("replanFrom rejects id collisions with kept steps, unknown starts and missing steps", async (t) => {
  const { store, create, thingOf } = await fixture(t);
  const thing = await create({ steps: [{ title: "One" }, { title: "Two" }] });
  await assert.rejects(
    store.planThing(rootId, { thingId: thing.id, replanFrom: "s2", steps: [{ id: "s1", title: "Clash" }] }),
    /与此前保留的脚印重复/,
  );
  await assert.rejects(
    store.planThing(rootId, { thingId: thing.id, replanFrom: "nope", steps: [{ title: "X" }] }),
    /未找到要换路线的起点步骤/,
  );
  await assert.rejects(store.planThing(rootId, { thingId: thing.id, replanFrom: "s2" }), /replanFrom/);
  assert.deepEqual((await thingOf(thing.id)).steps.map((step) => step.title), ["One", "Two"]);
  assert.deepEqual((await thingOf(thing.id)).decisions, []);
});

test("plain steps upsert edits existing steps by id and appends new ones", async (t) => {
  const { store, create } = await fixture(t);
  const thing = await create({ steps: [{ title: "One" }, { title: "Two" }] });
  await store.stepAction(rootId, { thingId: thing.id, stepId: "s1", action: "start" });
  const { thing: updated } = await store.planThing(rootId, {
    thingId: thing.id,
    steps: [{ id: "s1", title: "One renamed", handoff: "handoff" }, { title: "Extra" }, { id: "late", title: "Late" }],
  });
  assert.deepEqual(updated.steps.map((step) => step.id), ["s1", "s2", "s4", "late"]);
  assert.deepEqual(updated.steps.map((step) => step.title), ["One renamed", "Two", "Extra", "Late"]);
  assert.equal(updated.steps[0].status, "doing");
  assert.equal(updated.steps[0].handoff, "handoff");
  await assert.rejects(
    store.planThing(rootId, { thingId: thing.id, steps: [{ id: "s1", title: "a" }, { id: "s1", title: "b" }] }),
    /重复/,
  );
});

test("planThing cannot leave a thing without acceptance criteria", async (t) => {
  const { store, create } = await fixture(t);
  const thing = await create();
  await assert.rejects(store.planThing(rootId, { thingId: thing.id, acceptanceCriteria: [] }), /至少需要一条验收标准/);
});

// ─── decide ──────────────────────────────────────────────────────────────────

test("decide records timeline entries with or without a step and rejects bad steps", async (t) => {
  const { store, create, thingOf } = await fixture(t);
  const thing = await create();
  await store.decide(rootId, { thingId: thing.id, text: "Use plan B" });
  await store.decide(rootId, { thingId: thing.id, text: "Ship Friday", stepId: "s2" });
  await assert.rejects(store.decide(rootId, { thingId: thing.id, text: "x", stepId: "ghost" }), /ghost/);
  await assert.rejects(store.decide(rootId, { thingId: thing.id, text: "  " }));
  const { decisions } = await thingOf(thing.id);
  assert.deepEqual(decisions.map((d) => [d.text, d.stepId ?? null]), [["Use plan B", null], ["Ship Friday", "s2"]]);
  assert.ok(decisions.every((d) => !Number.isNaN(Date.parse(d.at))));
});

// ─── stepAction ──────────────────────────────────────────────────────────────

test("start warns when earlier steps are unfinished and marks the step doing", async (t) => {
  const { store, create } = await fixture(t);
  const thing = await create();
  const ordered = await store.stepAction(rootId, { thingId: thing.id, stepId: "s1", action: "start" });
  assert.deepEqual(ordered.warnings, []);
  assert.equal(ordered.step.status, "doing");
  assert.ok(ordered.step.startedAt);

  const early = await store.stepAction(rootId, { thingId: thing.id, stepId: "s2", action: "start" });
  assert.equal(early.warnings.length, 1);
  assert.match(early.warnings[0], /前面还有 1 步没完成.*Build the bundle/);
  assert.equal(early.step.status, "doing");
});

test("complete needs a summary and criteria evidence to turn a step done", async (t) => {
  const { store, create } = await fixture(t);
  const thing = await create();
  await assert.rejects(store.stepAction(rootId, { thingId: thing.id, stepId: "s1", action: "complete" }), /summary/);

  const missing = await store.stepAction(rootId, { thingId: thing.id, stepId: "s1", action: "complete", summary: "built" });
  assert.equal(missing.step.status, "doing");
  assert.equal(missing.transitionedToDone, false);
  assert.deepEqual(missing.missingCriteria.map((c) => c.id), ["k1"]);

  const noEvidence = await store.stepAction(rootId, {
    thingId: thing.id, stepId: "s1", action: "complete", summary: "built",
    criteriaResults: [{ id: "k1", passed: true, evidence: " " }],
  });
  assert.equal(noEvidence.step.status, "doing");
  assert.deepEqual(noEvidence.missingCriteria.map((c) => c.id), ["k1"]);

  const done = await store.stepAction(rootId, {
    thingId: thing.id, stepId: "s1", action: "complete", summary: "built",
    evidence: "npm run build ok",
    criteriaResults: [{ id: "k1", passed: true, evidence: "build exit 0" }, { id: "ghost", passed: true }],
  });
  assert.equal(done.step.status, "done");
  assert.equal(done.transitionedToDone, true);
  assert.deepEqual(done.missingCriteria, []);
  assert.ok(done.step.doneAt);
  assert.equal(done.step.verification.summary, "built");
  assert.equal(done.step.verification.evidence, "npm run build ok");
  assert.equal(done.step.acceptanceCriteria[0].verifiedBy, "agent");
  assert.match(done.warnings.join("\n"), /ghost/);
});

test("a step without criteria completes on summary alone; passed:false fails the step", async (t) => {
  const { store, create } = await fixture(t);
  const thing = await create();
  const plain = await store.stepAction(rootId, { thingId: thing.id, stepId: "s2", action: "complete", summary: "ok" });
  assert.equal(plain.step.status, "done");

  const failed = await store.stepAction(rootId, {
    thingId: thing.id, stepId: "s1", action: "complete", summary: "tried",
    criteriaResults: [{ id: "k1", passed: false, evidence: "exit 1" }],
  });
  assert.equal(failed.step.status, "failed");
  assert.match(failed.step.failureReason, /验收未通过：Bundle builds/);
  assert.equal(failed.transitionedToDone, false);
});

test("fail records a reason and start clears it again", async (t) => {
  const { store, create } = await fixture(t);
  const thing = await create();
  const failed = await store.stepAction(rootId, { thingId: thing.id, stepId: "s1", action: "fail", reason: "worker crashed" });
  assert.equal(failed.step.status, "failed");
  assert.equal(failed.step.failureReason, "worker crashed");
  const retried = await store.stepAction(rootId, { thingId: thing.id, stepId: "s1", action: "start" });
  assert.equal(retried.step.status, "doing");
  assert.equal(retried.step.failureReason, null);
  await assert.rejects(store.stepAction(rootId, { thingId: thing.id, stepId: "ghost", action: "start" }), /ghost/);
});

test("assignments replace wholesale and follow the step's lifecycle", async (t) => {
  const { store, create } = await fixture(t);
  const thing = await create();
  const first = await store.stepAction(rootId, {
    thingId: thing.id, stepId: "s2", action: "start",
    assignments: [{ title: "Backend", workerAgentId: "w1" }, { title: "Frontend", workerAgentId: "w2" }],
  });
  assert.deepEqual(first.step.assignments.map((a) => [a.title, a.workerAgentId, a.status]), [
    ["Backend", "w1", "doing"], ["Frontend", "w2", "doing"],
  ]);
  const replaced = await store.stepAction(rootId, {
    thingId: thing.id, stepId: "s2", assignments: [{ title: "Frontend" }, { title: "Docs", status: "done" }],
  });
  assert.deepEqual(replaced.step.assignments.map((a) => [a.title, a.workerAgentId, a.status]), [
    ["Frontend", "w2", "doing"], ["Docs", null, "done"],
  ]);
  const done = await store.stepAction(rootId, { thingId: thing.id, stepId: "s2", action: "complete", summary: "all in" });
  assert.ok(done.step.assignments.every((a) => a.status === "done"));
});

test("waitingOnUser can be set, cleared and is cleared automatically when the step is done", async (t) => {
  const { store, create, thingOf } = await fixture(t);
  const thing = await create();
  await store.stepAction(rootId, { thingId: thing.id, stepId: "s2", waitingOnUser: "  pick a colour  " });
  assert.equal((await thingOf(thing.id)).steps[1].waitingOnUser, "pick a colour");
  assert.equal((await thingOf(thing.id)).steps[1].status, "todo");
  await store.stepAction(rootId, { thingId: thing.id, stepId: "s2", waitingOnUser: null });
  assert.equal((await thingOf(thing.id)).steps[1].waitingOnUser, null);

  await store.stepAction(rootId, { thingId: thing.id, stepId: "s2", waitingOnUser: "approve?" });
  const done = await store.stepAction(rootId, { thingId: thing.id, stepId: "s2", action: "complete", summary: "answered" });
  assert.equal(done.step.status, "done");
  assert.equal(done.step.waitingOnUser, null);
});

// ─── submitReview ────────────────────────────────────────────────────────────

test("submitReview collects every gap atomically without changing state", async (t) => {
  const { store, create, book, directory } = await fixture(t);
  const thing = await create();
  const before = await book();
  const { gaps, thing: unchanged } = await store.submitReview(rootId, {
    thingId: thing.id,
    criteriaResults: [],
    report: { summary: "  ", screenshots: [{ path: path.join(directory, "missing.png") }] },
  });
  assert.deepEqual(
    gaps.map(({ code }) => code).sort(),
    ["auto", "manual", "screenshot", "summary", "unfinished_path", "unfinished_path"],
  );
  assert.deepEqual(gaps.filter((g) => g.code === "unfinished_path").map((g) => g.nodeId), ["s1", "s2"]);
  for (const code of ["auto", "manual"]) assert.equal(gaps.find((g) => g.code === code).criterionId, code);
  assert.ok(gaps.every(({ message }) => message.trim().length > 0));
  assert.equal(unchanged.reviewStatus, "none");
  assert.deepEqual((await book()).things, before.things);
});

test("each submission gate independently blocks review without updating the book", async (t) => {
  const { store, create, book, directory } = await fixture(t);
  const thing = await create();
  await finishRoute(store, thing);
  const before = await book();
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
    const { gaps } = await store.submitReview(rootId, { thingId: thing.id, ...submission, ...changes });
    assert.deepEqual(gaps.map((gap) => gap.code), [code], code);
    assert.deepEqual((await book()).things, before.things);
  }
});

test("a complete submission goes pending with a reviewId, persists evidence and screenshots", async (t) => {
  const { store, create, directory, thingOf } = await fixture(t);
  const thing = await create();
  await finishRoute(store, thing);
  const screenshot = { path: path.join(directory, "preview.gif"), caption: "Release preview" };
  await writeFile(screenshot.path, Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"));
  const reviewId = await submit(store, thing, {
    report: { ...submission.report, screenshots: [screenshot], leftovers: ["none left"] },
  });
  const pending = await thingOf(thing.id);
  assert.equal(pending.reviewId, reviewId);
  assert.equal(pending.reviewAgentId, null);
  assert.equal(pending.verificationSummary, "The release preview is available.");
  assert.deepEqual(pending.report.screenshots, [{ ...screenshot, criterionIds: [], focus: null }]);
  assert.deepEqual(pending.report.leftovers, ["none left"]);
  const byId = Object.fromEntries(pending.acceptanceCriteria.map((c) => [c.id, c]));
  assert.equal(byId.auto.passed, true);
  assert.equal(byId.auto.verifiedBy, "agent");
  assert.equal(byId.manual.passed, false);
  assert.equal(byId.manual.evidence, manual.evidence);
  assert.equal(thingLedgerStatus(pending), "pending_review");
});

test("editing goal, criteria or steps while pending invalidates the review; summary edits do not", async (t) => {
  const { store, create, thingOf } = await fixture(t);
  const thing = await create();
  await finishRoute(store, thing);

  const reviewId = await submit(store, thing);
  await store.planThing(rootId, { thingId: thing.id, summary: "just a status note" });
  assert.equal((await thingOf(thing.id)).reviewId, reviewId);
  await store.decide(rootId, { thingId: thing.id, text: "a note" });
  assert.equal((await thingOf(thing.id)).reviewStatus, "pending");

  const edits = [
    { goal: "A different goal" },
    { acceptanceCriteria: [...goalCriteria, { id: "extra", kind: "manual", text: "One more" }] },
    { steps: [{ id: "s1", title: "Renamed step" }] },
    { steps: [{ title: "A brand new step" }] },
  ];
  for (const edit of edits) {
    await store.planThing(rootId, { thingId: thing.id, ...edit });
    const reset = await thingOf(thing.id);
    assert.equal(reset.reviewStatus, "none", JSON.stringify(edit));
    assert.equal(reset.reviewId, null);
    // Bring it back to submittable for the next round.
    for (const step of reset.steps.filter((s) => s.status !== "done")) {
      await store.stepAction(rootId, { thingId: thing.id, stepId: step.id, action: "complete", summary: "ok",
        criteriaResults: step.acceptanceCriteria.map((c) => ({ id: c.id, passed: true, evidence: "ok" })) });
    }
    const { gaps } = await store.submitReview(rootId, {
      thingId: thing.id, report: submission.report,
      criteriaResults: [auto, manual, ...(reset.acceptanceCriteria.some((c) => c.id === "extra")
        ? [{ id: "extra", passed: false, evidence: "check it" }] : [])],
    });
    assert.deepEqual(gaps, []);
  }
});

test("resubmitting replaces the reviewId and stale ids are rejected", async (t) => {
  const { store, create } = await fixture(t);
  const thing = await create();
  await finishRoute(store, thing);
  const first = await submit(store, thing);
  const second = await submit(store, thing);
  assert.notEqual(first, second);
  await assert.rejects(store.reviewThing(rootId, { thingId: thing.id, reviewId: first, approved: true }), /reviewId/);
  await assert.rejects(store.reviewThing(rootId, { thingId: thing.id, reviewId: first, approved: false }), /reviewId/);
  await assert.rejects(store.toggleCriterion(rootId, {
    deliveryId: thing.id, nodeId: "goal", criterionId: "manual", reviewId: first, passed: true,
  }), /reviewId/);
  await assert.rejects(store.toggleCriterion(rootId, {
    deliveryId: thing.id, nodeId: "goal", criterionId: "manual", passed: true,
  }), /reviewId/);
});

test("an unfinished step added after submission sends the thing back to not submitted", async (t) => {
  const { store, create, thingOf } = await fixture(t);
  const thing = await create();
  await finishRoute(store, thing);
  await submit(store, thing);
  await store.stepAction(rootId, { thingId: thing.id, stepId: "s2", action: "start" });
  assert.equal((await thingOf(thing.id)).reviewStatus, "none");
});

// ─── reviewThing / toggleCriterion ───────────────────────────────────────────

test("approve seals the thing; accepted things cannot be edited, closed, re-planned or re-submitted", async (t) => {
  const { store, create, thingOf } = await fixture(t);
  const thing = await create();
  await acceptThing(store, thing);
  const accepted = await thingOf(thing.id);
  assert.equal(accepted.reviewStatus, "accepted");
  assert.ok(accepted.acceptedAt);
  assert.equal(accepted.acceptanceCriteria.find((c) => c.id === "manual").verifiedBy, "user");
  assert.equal(thingLedgerStatus(accepted), "ended");

  await assert.rejects(store.planThing(rootId, { thingId: thing.id, goal: "again" }), /已经验收封板/);
  await assert.rejects(store.planThing(rootId, { thingId: thing.id, replanFrom: "s1", steps: [{ title: "x" }] }), /已经验收封板/);
  await assert.rejects(store.stepAction(rootId, { thingId: thing.id, stepId: "s1", action: "start" }), /已经验收封板/);
  await assert.rejects(store.closeThing(rootId, { thingId: thing.id, reason: "dropped" }), /已经验收/);
  await assert.rejects(store.submitReview(rootId, { thingId: thing.id, ...submission }), /已经验收封板/);
  await assert.rejects(store.reviewThing(rootId, { thingId: thing.id, reviewId: "x", approved: false }), /pending/);
  assert.deepEqual(await thingOf(thing.id), accepted);
});

test("reject keeps the thing open for rework; images are only allowed on reject", async (t) => {
  const { store, create, thingOf } = await fixture(t);
  const thing = await create();
  await finishRoute(store, thing);
  const reviewId = await submit(store, thing);
  await assert.rejects(
    store.reviewThing(rootId, { thingId: thing.id, reviewId, approved: true, images: [{ name: "a.png", mimeType: "image/png", data: "AA==" }] }),
    /不能附带打回图片/,
  );
  assert.equal((await thingOf(thing.id)).reviewStatus, "pending");

  await store.reviewThing(rootId, { thingId: thing.id, reviewId, approved: false, comment: "Colours are off" });
  const rejected = await thingOf(thing.id);
  assert.equal(rejected.reviewStatus, "rejected");
  assert.match(rejected.failureReason, /Colours are off/);
  assert.equal(thingLedgerStatus(rejected), "advancing");
  // A rejected review cannot be decided again with the same id.
  await assert.rejects(store.reviewThing(rootId, { thingId: thing.id, reviewId, approved: true }), /pending/);
  // The Leader can resubmit after reworking.
  assert.ok(await submit(store, thing));
});

test("approval refuses auto criteria without passing evidence in persisted data", async (t) => {
  const { store, create, directory, thingOf } = await fixture(t);
  const thing = await create();
  await finishRoute(store, thing);
  const reviewId = await submit(store, thing);
  // Corrupt the persisted file: the auto criterion lost its evidence.
  const file = path.join(directory, `${rootId}.json`);
  const raw = JSON.parse(await readFile(file, "utf8"));
  raw.things[0].acceptanceCriteria.find((c) => c.id === "auto").evidence = null;
  await writeFile(file, JSON.stringify(raw));
  const fresh = new RouteStore(directory);
  await assert.rejects(fresh.reviewThing(rootId, { thingId: thing.id, reviewId, approved: true }), /自动验收项未通过或缺少证据/);
  assert.equal((await fresh.getBook(rootId)).things[0].reviewStatus, "pending");
  assert.ok(await thingOf(thing.id));
});

test("toggleCriterion: goal manual only; step criteria complete or reopen the step", async (t) => {
  const { store, create, thingOf } = await fixture(t);
  const thing = await create();

  await assert.rejects(
    store.toggleCriterion(rootId, { deliveryId: thing.id, nodeId: "goal", criterionId: "auto", passed: true }),
    /task_map_submit_review/,
  );
  await assert.rejects(store.toggleCriterion(rootId, { deliveryId: thing.id, nodeId: "goal", criterionId: "zzz", passed: true }), /zzz/);
  await assert.rejects(store.toggleCriterion(rootId, { deliveryId: thing.id, nodeId: "ghost", criterionId: "k1", passed: true }), /ghost/);

  await store.toggleCriterion(rootId, { deliveryId: thing.id, nodeId: "goal", criterionId: "manual", passed: true });
  assert.equal((await thingOf(thing.id)).acceptanceCriteria.find((c) => c.id === "manual").passed, true);
  await store.toggleCriterion(rootId, { deliveryId: thing.id, nodeId: "goal", criterionId: "manual", passed: false });
  assert.equal((await thingOf(thing.id)).acceptanceCriteria.find((c) => c.id === "manual").passed, false);

  await store.toggleCriterion(rootId, { deliveryId: thing.id, nodeId: "s1", criterionId: "k1", passed: true, evidence: "looked fine" });
  const done = (await thingOf(thing.id)).steps[0];
  assert.equal(done.status, "done");
  assert.equal(done.acceptanceCriteria[0].verifiedBy, "user");
  assert.equal(done.acceptanceCriteria[0].evidence, "looked fine");
  await store.toggleCriterion(rootId, { deliveryId: thing.id, nodeId: "s1", criterionId: "k1", passed: false });
  assert.equal((await thingOf(thing.id)).steps[0].status, "doing");
});

test("a pending goal criterion can be ticked with the current reviewId", async (t) => {
  const { store, create, thingOf } = await fixture(t);
  const thing = await create();
  await finishRoute(store, thing);
  const reviewId = await submit(store, thing);
  await store.toggleCriterion(rootId, { deliveryId: thing.id, nodeId: "goal", criterionId: "manual", reviewId, passed: true });
  const ticked = await thingOf(thing.id);
  assert.equal(ticked.reviewStatus, "pending");
  assert.equal(ticked.reviewId, reviewId);
  assert.equal(ticked.acceptanceCriteria.find((c) => c.id === "manual").passed, true);
});

// ─── closeThing ──────────────────────────────────────────────────────────────

test("closeThing supports superseded, dropped and paused, and reopen restores", async (t) => {
  const { store, create, thingOf } = await fixture(t);
  const a = await create({ title: "A" });
  const b = await create({ title: "B" });

  await assert.rejects(store.closeThing(rootId, { thingId: a.id }), /reason/);
  await assert.rejects(store.closeThing(rootId, { thingId: a.id, reason: "superseded", supersededBy: "ghost" }), /ghost/);

  await store.closeThing(rootId, { thingId: a.id, reason: "superseded", supersededBy: b.id });
  assert.deepEqual(
    [(await thingOf(a.id)).closeReason, (await thingOf(a.id)).supersededBy],
    ["superseded", b.id],
  );
  await store.closeThing(rootId, { thingId: a.id, reopen: true });
  const reopened = await thingOf(a.id);
  assert.deepEqual([reopened.closedAt, reopened.closeReason, reopened.supersededBy], [null, null, null]);

  for (const reason of ["dropped", "paused"]) {
    const { thing } = await store.closeThing(rootId, { thingId: a.id, reason });
    assert.equal(thing.closeReason, reason);
    assert.equal(thing.supersededBy, null);
    assert.equal(thingLedgerStatus(thing), reason === "paused" ? "paused" : "ended");
    await store.closeThing(rootId, { thingId: a.id, reopen: true });
  }
  // Closed things cannot be submitted until restored.
  await store.closeThing(rootId, { thingId: a.id, reason: "paused" });
  await assert.rejects(store.submitReview(rootId, { thingId: a.id, ...submission }), /已被收起/);
});

test("closing moves focus off the closed thing and reopening only reclaims it from a closed focus", async (t) => {
  const { store, create } = await fixture(t);
  const a = await create({ title: "A" });
  const b = await create({ title: "B" });
  assert.equal((await store.getBook(rootId)).focusThingId, b.id);
  await store.closeThing(rootId, { thingId: b.id, reason: "dropped" });
  assert.equal((await store.getBook(rootId)).focusThingId, a.id);
  await store.closeThing(rootId, { thingId: b.id, reopen: true });
  assert.equal((await store.getBook(rootId)).focusThingId, a.id);
  await store.closeThing(rootId, { thingId: a.id, reason: "dropped" });
  await store.closeThing(rootId, { thingId: b.id, reason: "dropped" });
  await store.closeThing(rootId, { thingId: a.id, reopen: true });
  assert.equal((await store.getBook(rootId)).focusThingId, a.id);
  await assert.rejects(store.focusThing(rootId, "ghost"), /ghost/);
  await store.focusThing(rootId, b.id);
  assert.equal((await store.getBook(rootId)).focusThingId, b.id);
});

test("a paused unaccepted thing keeps allThingsDone false", async (t) => {
  const { store, create, book } = await fixture(t);
  const done = await create({ title: "Done" });
  const parked = await create({ title: "Parked" });
  await acceptThing(store, done);
  assert.equal(allThingsDone(await book()), false);

  await store.closeThing(rootId, { thingId: parked.id, reason: "dropped" });
  assert.equal(allThingsDone(await book()), true);
  await store.closeThing(rootId, { thingId: parked.id, reopen: true });
  await store.closeThing(rootId, { thingId: parked.id, reason: "paused" });
  // The only live thing is accepted, yet the paused unfinished one keeps the task open.
  assert.equal(allThingsDone(await book()), false);
  assert.equal(allThingsDone({ things: [] }), false);
});

// ─── ledger helpers ──────────────────────────────────────────────────────────

test("ledger status, entries and current step follow the route", async (t) => {
  const { store, create, thingOf, book } = await fixture(t);
  const thing = await create();
  assert.equal(currentStepIndex(thing), 0);
  assert.equal(thingLedgerStatus(thing), "advancing");

  await store.stepAction(rootId, { thingId: thing.id, stepId: "s1", action: "complete", summary: "ok",
    criteriaResults: [{ id: "k1", passed: true, evidence: "e" }] });
  assert.equal(currentStepIndex(await thingOf(thing.id)), 1);

  await store.stepAction(rootId, { thingId: thing.id, stepId: "s2", waitingOnUser: "choose a region" });
  let [entry] = ledgerEntries(await book());
  assert.equal(entry.status, "waiting");
  assert.equal(entry.statusLabel, "等你");
  assert.deepEqual(entry.waiting, ["choose a region"]);
  assert.deepEqual(entry.currentStep, { index: 2, id: "s2", title: "Verify the bundle" });
  assert.deepEqual([entry.stepCount, entry.doneSteps], [2, 1]);

  await store.stepAction(rootId, { thingId: thing.id, stepId: "s2", action: "complete", summary: "ok" });
  assert.equal(currentStepIndex(await thingOf(thing.id)), -1);
  [entry] = ledgerEntries(await book());
  assert.equal(entry.status, "advancing");
  assert.equal(entry.currentStep, null);

  await submit(store, await thingOf(thing.id));
  [entry] = ledgerEntries(await book());
  assert.deepEqual([entry.status, entry.reviewStatus], ["pending_review", "pending"]);
  await assert.rejects(store.closeThing(rootId, { thingId: thing.id, reason: "superseded" }), /办公室/);
  await assert.rejects(store.createThing(rootId, { ...thingInput, supersedes: [thing.id] }), /办公室/);
  await store.closeThing(rootId, { thingId: thing.id, reason: "paused" });
  assert.equal(ledgerEntries(await book())[0].status, "paused");
  assert.equal(ledgerEntries(await book())[0].closeReason, "paused");
});

// ─── persistence ─────────────────────────────────────────────────────────────

test("a fresh store reloads the same book from the given directory", async (t) => {
  const { store, create, directory } = await fixture(t);
  const thing = await create();
  await store.stepAction(rootId, { thingId: thing.id, stepId: "s1", action: "start" });
  await store.decide(rootId, { thingId: thing.id, text: "persist me" });
  const book = await store.getBook(rootId);

  assert.deepEqual(await readdir(directory), [`${rootId}.json`]);
  const reloaded = await new RouteStore(directory).getBook(rootId);
  assert.deepEqual(reloaded, book);
  assert.equal(reloaded.revision, 3);
  const empty = await new RouteStore(directory).getBook("other-root");
  assert.deepEqual(empty.things, []);
});

test("concurrent edits are serialized and all land", async (t) => {
  const { store, create, directory } = await fixture(t);
  const thing = await create();
  const texts = Array.from({ length: 8 }, (_, i) => `decision ${i}`);
  await Promise.all(texts.map((text) => store.decide(rootId, { thingId: thing.id, text })));
  const decisions = (await new RouteStore(directory).getBook(rootId)).things[0].decisions;
  assert.deepEqual(decisions.map((d) => d.text).sort(), [...texts].sort());
  assert.equal((await store.getBook(rootId)).revision, 1 + texts.length);
});

test("listPlanSummaries reads books from disk", async (t) => {
  const { create, directory } = await fixture(t);
  await create();
  const summaries = await new RouteStore(directory).listPlanSummaries();
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].taskRootWorkspaceId, rootId);
});

// ─── projection ──────────────────────────────────────────────────────────────

test("getPlan projects a thing to a delivery with a dependsOn chain and a goal node", async (t) => {
  const { store, create } = await fixture(t);
  const thing = await create();
  let plan = await store.getPlan(rootId);
  assert.equal(plan.deliveries.length, 1);
  const [delivery] = plan.deliveries;
  assert.equal(delivery.id, thing.id);
  assert.deepEqual(delivery.nodes.map((node) => node.id), ["s1", "s2", "goal"]);
  assert.deepEqual(delivery.nodes.map((node) => node.dependsOn), [[], ["s1"], ["s2"]]);
  const goal = delivery.nodes.at(-1);
  assert.equal(goal.role, "goal");
  assert.equal(goal.goal, thing.goal);
  assert.equal(goal.status, "planned");

  await finishRoute(store, thing);
  const reviewId = await submit(store, thing);
  plan = await store.getPlan(rootId);
  assert.equal(plan.deliveries[0].nodes.at(-1).status, "pending_review");
  assert.equal(plan.deliveries[0].nodes.at(-1).reviewId, reviewId);
  assert.ok(plan.deliveries[0].nodes.slice(0, 2).every((node) => node.status === "done"));

  await store.reviewThing(rootId, { thingId: thing.id, reviewId, approved: false });
  assert.equal((await store.getPlan(rootId)).deliveries[0].nodes.at(-1).status, "failed");
  const second = await submit(store, thing);
  await confirmManual(store, thing, second);
  await store.reviewThing(rootId, { thingId: thing.id, reviewId: second, approved: true });
  assert.equal((await store.getPlan(rootId)).deliveries[0].nodes.at(-1).status, "done");
});

// ─── tools ───────────────────────────────────────────────────────────────────

test("Leader tools drive a thing from creation to submission through the task root", async (t) => {
  const { invoke, store } = await fixture(t);
  assert.deepEqual(
    [...(await fixture(t)).tools.keys()].sort(),
    ["task_map_close", "task_map_create", "task_map_decide", "task_map_get", "task_map_plan", "task_map_step", "task_map_submit_review"],
  );

  const created = await invoke("task_map_create", thingInput);
  assert.notEqual(created.isError, true, created.text);
  const { thingId, stepIds } = created.structuredContent;
  assert.deepEqual(stepIds, ["s1", "s2"]);
  assert.equal((await store.getBook(rootId)).things.length, 1);

  const got = JSON.parse((await invoke("task_map_get", {})).text);
  assert.equal(got.thingId, thingId);
  assert.equal(got.ledger[0].statusLabel, "在推进");
  assert.deepEqual(got.thing.route.map((step) => [step.id, step.current]), [["s1", true], ["s2", false]]);

  const missing = await invoke("task_map_step", { thingId, stepId: "s1", action: "complete", summary: "built" });
  assert.notEqual(missing.isError, true);
  assert.match(missing.text, /doing/);
  const noSummary = await invoke("task_map_step", { thingId, stepId: "s1", action: "complete" });
  assert.equal(noSummary.isError, true);

  const gaps = await invoke("task_map_submit_review", { thingId, ...submission });
  assert.equal(gaps.isError, true);
  assert.ok(gaps.structuredContent.gaps.some((gap) => gap.code === "unfinished_path"));
  assert.equal((await store.getBook(rootId)).things[0].reviewStatus, "none");

  for (const step of ["s1", "s2"]) {
    await invoke("task_map_step", {
      thingId, stepId: step, action: "complete", summary: "ok",
      criteriaResults: step === "s1" ? [{ id: "k1", passed: true, evidence: "e" }] : [],
    });
  }
  const decided = await invoke("task_map_decide", { thingId, text: "go with B", stepId: "s2" });
  assert.notEqual(decided.isError, true, decided.text);
  const planned = await invoke("task_map_plan", { thingId, summary: "all steps walked" });
  assert.notEqual(planned.isError, true, planned.text);
  const submitted = await invoke("task_map_submit_review", { thingId, ...submission });
  assert.notEqual(submitted.isError, true, submitted.text);
  assert.ok(submitted.structuredContent.reviewId);

  const closed = await invoke("task_map_close", { thingId, reason: "paused" });
  assert.equal(closed.structuredContent.closeReason, "paused");
  const reopened = await invoke("task_map_close", { thingId, reopen: true });
  assert.equal(reopened.structuredContent.closed, false);
});

test("task_map_plan requires steps with replanFrom and create reports superseded things", async (t) => {
  const { invoke } = await fixture(t);
  const first = await invoke("task_map_create", thingInput);
  const { thingId } = first.structuredContent;
  const missingSteps = await invoke("task_map_plan", { thingId, replanFrom: "s1" });
  assert.equal(missingSteps.isError, true);
  assert.match(missingSteps.text, /replanFrom 需要同时给出新的路线 steps/);
  const second = await invoke("task_map_create", { ...thingInput, title: "Replacement", supersedes: [thingId] });
  assert.equal(second.structuredContent.supersededCount, 1);
  assert.match(second.text, /已同步收起 1 件被取代的旧事/);
  const bad = await invoke("task_map_create", { ...thingInput, parentThingId: "ghost" });
  assert.equal(bad.isError, true);
});

test("the compact Leader protocol covers the route book, map rules, five endings and asking rules", () => {
  const prompt = buildLeaderSystemPrompt([
    { name: "Sample Worker", provider: "codex", model: "gpt-sample", notes: "sample" },
  ]);
  const [protocol] = prompt.split("\n\n");
  assert.match(protocol, /目标.*验收标准/);
  assert.match(protocol, /Paseo.*Worker/);
  for (const name of [
    "task_map_create", "task_map_plan", "task_map_step", "task_map_decide", "task_map_submit_review", "task_map_close",
  ]) {
    assert.match(protocol, new RegExp(name));
  }
  for (const word of ["replanFrom", "supersedes", "parentThingId", "waitingOnUser", "handoff", "assignments"]) {
    assert.match(protocol, new RegExp(word));
  }
  // Consensus rules: the map is the shared ledger with the user.
  assert.match(protocol, /共识.*只看图.*目标.*到哪.*卡在谁.*怎么验.*按图推进/);
  assert.match(protocol, /步骤默认一条链.*结果句.*handoff.*验收点.*并行的活.*assignments.*不在路线上分叉/);
  assert.match(protocol, /task_map_step.*action=complete.*结论和证据/);
  assert.match(protocol, /task_map_decide.*挂到当时那一步.*图上没有的不算定/);
  assert.match(protocol, /summary.*现在怎样.*到哪了、在等谁/);
  // Special cases, one ending each.
  assert.match(protocol, /换做法、目标没变.*replanFrom.*脚印保留.*不新开/);
  assert.match(protocol, /目标变了.*新开一件.*supersedes/);
  assert.match(protocol, /不相干的需求各开一件事.*换话题不丢/);
  assert.match(protocol, /急活另开一件.*被打断的.*留在图上.*先放着才 paused/);
  assert.match(protocol, /reason=dropped/);
  assert.match(protocol, /五种结局.*提审.*waitingOnUser.*答完清掉.*supersedes.*superseded\/dropped\/paused.*没有「先不管」/);
  // Work follows the task and its authorization, without a dispatch mode.
  assert.doesNotMatch(prompt, /\b(?:execute|propose|research)\b/);
  assert.match(prompt, /老板的要求和任务需要选择工作方式.*有疑问及时沟通/);
  assert.match(prompt, /每轮对话.*Worker 回报.*回看进展图.*授权范围内持续推进/);
  assert.match(prompt, /授权内可逆的小取舍直接做/);
  assert.match(prompt, /方向性取舍.*不可逆或对外操作.*验收由老板决定.*明确授权.*未获授权不执行/);
  assert.match(prompt, /尊重暂缓决定.*已解决.*不再催/);
  assert.doesNotMatch(prompt, /待你处理|宁可重复/);
  // Templates and Worker selection sections stay.
  assert.match(prompt, /方案模板.*目标.*效果预览.*做法.*验收标准.*不做/);
  assert.match(prompt, /验收报告模板.*一句话结论.*真实.*逐条.*遗留问题/);
  assert.match(prompt, /### Worker 选型与调度规则/);
  assert.match(prompt, /list_profiles/);
  assert.match(prompt, /严禁对 .*\/tmp.*\/private\/tmp.*\/var\/folders.*调用 .*create_workspace\(isolation: "local", path: .*不得.*独立 workspace 路径派发 Worker/);
  assert.match(prompt, /当前项目下.*isolation: "worktree"/);
  assert.match(prompt, /复用当前 workspace 派发 Worker.*prompt.*读写限定在该临时目录内/);
  // The retired DAG vocabulary and tool names are gone.
  assert.doesNotMatch(
    prompt,
    /task_map_create_delivery|task_map_upsert_nodes|task_map_start_node|task_map_verify_node|task_map_archive_delivery|task_map_remove_nodes/,
  );
  assert.doesNotMatch(prompt, /请提醒用户|dependsOn|resetMap|acceptedByUser|acceptedAsGoal|parentDeliveryId|supersedesDeliveryIds/);
  assert.doesNotMatch(prompt, /gpt-sample/);
  assert.doesNotMatch(prompt, /Sample Worker/);
});
