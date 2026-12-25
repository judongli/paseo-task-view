import assert from "node:assert/strict";
import { test } from "node:test";
import {
  countByStatus, flattenGroups, groupLeaders, headlineThing, leaderStatus, moveSelection,
  relativeTime, resolveSelection, stepProgress, tileSteps, waitingNote,
} from "../client/overview-logic.ts";
import { digestOpenThings } from "../shared/overview-contracts.ts";

const thing = (over = {}) => ({ id: "t", title: "事", status: "advancing", summary: "", waiting: [], steps: [], ...over });
const leader = (id, over = {}, things = [thing()]) => ({
  entry: { workspaceId: id, workspaceTitle: id, liveState: "idle", runningAgentCount: 0, runningWorkerCount: 0,
    activityLabel: null, startedAt: null, done: 0, total: 0, updatedAt: null, autonomous: false, ...over },
  things, focusThingId: things[0]?.id ?? null,
});

test("status: waiting beats review beats running beats idle", () => {
  assert.equal(leaderStatus(leader("a", { liveState: "needs_input" })), "waiting");
  assert.equal(leaderStatus(leader("a", { liveState: "running" }, [thing({ status: "waiting", waiting: ["x"] })])), "waiting");
  assert.equal(leaderStatus(leader("a", { liveState: "running" }, [thing({ status: "pending_review" })])), "pending_review");
  assert.equal(leaderStatus(leader("a", { liveState: "failed" })), "waiting");
  assert.equal(leaderStatus(leader("a", { liveState: "running" })), "advancing");
  assert.equal(leaderStatus(leader("a", { runningAgentCount: 1 })), "advancing");
  assert.equal(leaderStatus(leader("a")), "idle");
});

test("groups follow fixed order, newest first, and empty groups vanish", () => {
  const ls = [
    leader("idle1"),
    leader("run-old", { liveState: "running", updatedAt: "2026-01-01T00:00:00Z" }),
    leader("run-new", { liveState: "running", updatedAt: "2026-02-01T00:00:00Z" }),
    leader("wait", { liveState: "needs_input" }),
  ];
  const groups = groupLeaders(ls);
  assert.deepEqual(groups.map((g) => g.status), ["waiting", "advancing", "idle"]);
  assert.deepEqual(flattenGroups(groups).map((l) => l.entry.workspaceId), ["wait", "run-new", "run-old", "idle1"]);
  assert.deepEqual(countByStatus(ls), { waiting: 1, pending_review: 0, advancing: 2, idle: 1 });
});

test("default selection is the first 等你, kept while it still exists", () => {
  const groups = groupLeaders([leader("idle1"), leader("wait", { liveState: "needs_input" })]);
  assert.equal(resolveSelection(groups, null), "wait");
  assert.equal(resolveSelection(groups, "idle1"), "idle1");
  assert.equal(resolveSelection(groups, "gone"), "wait");
  assert.equal(resolveSelection([], null), null);
});

test("arrow keys walk the flat list and stop at both ends", () => {
  const groups = groupLeaders([leader("idle1"), leader("wait", { liveState: "needs_input" }), leader("run", { liveState: "running" })]);
  assert.equal(moveSelection(groups, "wait", 1), "run");
  assert.equal(moveSelection(groups, "run", 1), "idle1");
  assert.equal(moveSelection(groups, "idle1", 1), "idle1");
  assert.equal(moveSelection(groups, "wait", -1), "wait");
  assert.equal(moveSelection(groups, null, 1), "wait");
  assert.equal(moveSelection([], null, 1), null);
});

test("tile shows first 4 steps and counts the rest", () => {
  assert.deepEqual(tileSteps([1, 2, 3]), { shown: [1, 2, 3], hidden: 0 });
  assert.deepEqual(tileSteps([1, 2, 3, 4, 5, 6, 7]), { shown: [1, 2, 3, 4], hidden: 3 });
});

test("headline prefers the waiting thing and exposes its note", () => {
  const l = leader("a", {}, [thing({ id: "1" }), thing({ id: "2", status: "waiting", waiting: ["哪个群？"] })]);
  assert.equal(headlineThing(l).id, "2");
  assert.equal(waitingNote(headlineThing(l)), "哪个群？");
  assert.equal(waitingNote(thing()), null);
  assert.equal(headlineThing(leader("b", {}, [])), null);
});

test("progress uses the headline thing's steps, falling back to roster counts", () => {
  const t = thing({ steps: [{ title: "a", status: "done" }, { title: "b", status: "todo" }] });
  assert.deepEqual(stepProgress(t, { done: 9, total: 9 }), { done: 1, total: 2 });
  assert.deepEqual(stepProgress(null, { done: 3, total: 5 }), { done: 3, total: 5 });
});

test("relative time buckets", () => {
  const now = Date.parse("2026-03-01T12:00:00Z");
  assert.equal(relativeTime("2026-03-01T11:59:40Z", now), "刚刚");
  assert.equal(relativeTime("2026-03-01T11:48:00Z", now), "12 分钟前");
  assert.equal(relativeTime("2026-03-01T09:00:00Z", now), "3 小时前");
  assert.equal(relativeTime("2026-02-27T12:00:00Z", now), "2 天前");
  assert.equal(relativeTime(null, now), "");
});

test("digest keeps open things only and picks the focused one", () => {
  const raw = (id, over = {}) => ({ id, title: id, summary: "s", steps: [{ title: "x", status: "done" }], reviewStatus: "none", ...over });
  const book = { focusThingId: "b", things: [raw("a"), raw("b"), raw("c", { closedAt: "x", closeReason: "dropped" }), raw("d", { reviewStatus: "accepted" })] };
  const d = digestOpenThings(book);
  assert.deepEqual(d.things.map((t) => t.id), ["a", "b"]);
  assert.equal(d.focusThingId, "b");
  assert.equal(digestOpenThings({ things: [], focusThingId: null }).focusThingId, null);
});
