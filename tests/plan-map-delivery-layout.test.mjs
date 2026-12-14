import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deliverySections,
  deliveryTracks,
  expansionKey,
  historyKeyFor,
  isDeliveryExpanded,
  laneWidthFor,
  nextReviewAnchor,
} from "../client/delivery-layout.ts";

function delivery(id, status, day, paths = []) {
  const createdAt = new Date(Date.UTC(2026, 0, day)).toISOString();
  return {
    id, title: "Delivery " + id, createdAt, updatedAt: createdAt,
    nodes: [
      ...paths.map((state, index) => ({ id: String(index), role: "path", status: state })),
      { id: "goal", role: "goal", status },
    ],
  };
}

test("delivery sections group reviews first and accepted deliveries last, newest first with stable ties", () => {
  const input = Object.freeze([
    delivery("old-done", "done", 8),
    delivery("old-review", "pending_review", 1),
    delivery("new-done", "done", 9),
    delivery("active", "in_progress", 5),
    delivery("failed", "failed", 5),
    { ...delivery("old-open", "planned", 3), updatedAt: "2026-12-01T00:00:00Z" },
    delivery("new-review", "pending_review", 2),
    delivery("new-open", "needs_reverify", 6),
  ]);
  assert.deepEqual(deliverySections(input).map(({ delivery }) => delivery.id), [
    "new-review", "old-review", "new-open", "active", "failed", "old-open", "new-done", "old-done",
  ]);
});

test("section progress and parent labels stay local to each delivery", () => {
  const child = { ...delivery("fix", "planned", 2, ["done", "in_progress"]), parentDeliveryId: "release" };
  const parent = delivery("release", "done", 1, ["done"]);
  const [active, accepted] = deliverySections([child, parent]);
  assert.deepEqual(active, {
    delivery: child, status: "in_progress", parentTitle: parent.title, done: 1, total: 3,
  });
  assert.deepEqual(accepted, { delivery: parent, status: "done", parentTitle: null, done: 2, total: 2 });
  assert.equal(deliverySections([child])[0].parentTitle, null);
});

test("path blockers take priority over running work, but only the goal can request or finish review", () => {
  for (const [paths, expected] of [
    [["failed", "in_progress", "needs_reverify"], "failed"],
    [["in_progress", "needs_reverify"], "needs_reverify"],
    [["in_progress"], "in_progress"],
    [["pending_review"], "planned"],
    [["done"], "planned"],
  ]) {
    assert.equal(deliverySections([delivery("work", "planned", 1, paths)])[0].status, expected);
  }
  assert.equal(deliverySections([{ ...delivery("draft", "planned", 1), nodes: [] }])[0].status, "planned");
});

test("only accepted sections start collapsed and either default can be overridden", () => {
  for (const status of ["planned", "in_progress", "needs_reverify", "failed", "pending_review", "done"]) {
    assert.equal(isDeliveryExpanded(status), status !== "done");
    assert.equal(isDeliveryExpanded(status, true), true);
    assert.equal(isDeliveryExpanded(status, false), false);
  }
});

test("review anchor cycles through pending sections and recovers if a previous review disappears", () => {
  const old = delivery("old", "pending_review", 1);
  const recent = delivery("recent", "pending_review", 2);
  const open = delivery("open", "in_progress", 3);
  const sections = deliverySections([old, open, recent]);
  assert.equal(nextReviewAnchor(sections), "recent");
  assert.equal(nextReviewAnchor(sections, "recent"), "old");
  assert.equal(nextReviewAnchor(sections, "old"), "recent");
  assert.equal(nextReviewAnchor(sections, "removed"), "recent");
  assert.equal(nextReviewAnchor(deliverySections([old]), "old"), "old");
  assert.equal(nextReviewAnchor(deliverySections([open])), null);
  assert.equal(nextReviewAnchor([]), null);
});

test("expansion choices expire on resubmission or acceptance", () => {
  const item = delivery("work", "pending_review", 1);
  const key = () => expansionKey(deliverySections([item])[0]);
  item.nodes[0].reviewId = "initial";
  const overrides = new Map([[key(), false]]);
  item.nodes[0].reviewId = "revised";
  assert.equal(isDeliveryExpanded("pending_review", overrides.get(key())), true);
  overrides.set(key(), true);
  item.nodes[0].status = "done";
  assert.equal(isDeliveryExpanded("done", overrides.get(key())), false);
});

function child(id, parentDeliveryId, day, status = "planned") {
  return { ...delivery(id, status, day), parentDeliveryId };
}

test("lanes keep the minimum width before measurement, without visible tracks and on narrow panels", () => {
  assert.equal(laneWidthFor(0, 1), 304);
  assert.equal(laneWidthFor(Number.NaN, 2), 304);
  assert.equal(laneWidthFor(1440, 0), 304);
  assert.equal(laneWidthFor(290, 1), 304);
  assert.equal(laneWidthFor(635, 2), 304);
  assert.equal(laneWidthFor(636, 2), 304);
});

test("a single continuation chain fills the panel and expanded history shares the available width", () => {
  const { active, history } = deliveryTracks([
    delivery("release", "done", 1),
    child("fix", "release", 2, "in_progress"),
    delivery("archive-a", "done", 3),
    delivery("archive-b", "done", 4),
  ]);
  assert.equal(laneWidthFor(1240, active.length), 1224);
  assert.equal(laneWidthFor(1240, active.length + history.length), 400);
});

test("two lanes share the space after side padding and a single gap, preserving fractional widths", () => {
  assert.equal(laneWidthFor(828, 2), 400);
  assert.equal(laneWidthFor(829.5, 2), 400.75);
  assert.equal(laneWidthFor(3840, 2), 1906);
  assert.equal(laneWidthFor(3840, 1), 3824);
});

function trackIds(tracks) {
  return tracks.map(({ id, sections }) => {
    assert.equal(id, sections[0].delivery.id);
    return sections.map(({ delivery }) => delivery.id);
  });
}

test("independent roots occupy separate tracks and a continuation stays below its accepted ancestors", () => {
  assert.deepEqual(deliveryTracks([]), { active: [], history: [] });
  const items = Object.freeze([
    child("revision", "fix", 8, "in_progress"),
    delivery("parallel", "failed", 4),
    child("fix", "release", 3, "done"),
    delivery("release", "done", 1),
  ]);
  const { active, history } = deliveryTracks(items);
  assert.deepEqual(trackIds(active), [["parallel"], ["release", "fix", "revision"]]);
  assert.deepEqual(history, []);
  assert.deepEqual(active[1].sections.map(({ status }) => isDeliveryExpanded(status)), [false, false, true]);
  assert.equal(active[1].sections[2].parentTitle, "Delivery fix");
});

test("only the earliest child continues a parent track, with stable ties and parent labels on branches", () => {
  const input = [
    child("later", "release", 5, "pending_review"),
    child("first", "release", 2, "done"),
    child("tie", "release", 2),
    child("patch", "later", 6),
    delivery("release", "done", 1),
    child("feature", "first", 7),
  ];
  const { active, history } = deliveryTracks(input);
  assert.deepEqual(trackIds(active), [["later", "patch"], ["tie"], ["release", "first", "feature"]]);
  assert.equal(active[0].sections[0].parentTitle, "Delivery release");
  assert.equal(active[1].sections[0].parentTitle, "Delivery release");
  assert.deepEqual(history, []);
});

test("review tracks lead by root creation time, with stable ties and anchors in visual order", () => {
  const { active } = deliveryTracks([
    delivery("open", "planned", 12),
    delivery("active", "in_progress", 12),
    child("recent-review", "old-root", 10, "pending_review"),
    delivery("old-root", "done", 1),
    child("follow-up", "review", 4, "pending_review"),
    delivery("review", "pending_review", 3),
    delivery("tied-review", "pending_review", 3),
  ]);
  assert.deepEqual(trackIds(active), [
    ["review", "follow-up"], ["tied-review"], ["old-root", "recent-review"], ["open"], ["active"],
  ]);
  const sections = active.flatMap((track) => track.sections);
  assert.equal(nextReviewAnchor(sections), "review");
  assert.equal(nextReviewAnchor(sections, "review"), "follow-up");
  assert.equal(nextReviewAnchor(sections, "follow-up"), "tied-review");
  assert.equal(nextReviewAnchor(sections, "tied-review"), "recent-review");
  assert.equal(nextReviewAnchor(sections, "recent-review"), "review");
});

test("history contains only completely accepted tracks, and a new continuation returns its track to active", () => {
  const input = [
    delivery("older", "done", 1),
    delivery("newer", "done", 2),
    child("accepted", "older", 3, "done"),
    delivery("pending", "pending_review", 4),
    child("done-child", "pending", 5, "done"),
  ];
  const before = deliveryTracks(input);
  assert.deepEqual(trackIds(before.history), [["newer"], ["older", "accepted"]]);
  assert.deepEqual(trackIds(before.active), [["pending", "done-child"]]);
  const after = deliveryTracks([...input, child("revision", "accepted", 6)]);
  assert.deepEqual(trackIds(after.history), [["newer"]]);
  assert.deepEqual(trackIds(after.active), [["pending", "done-child"], ["older", "accepted", "revision"]]);
});

test("orphans, self-links and disjoint cycles preserve each delivery once without mutating the input", () => {
  const input = [
    child("b", "a", 2), child("c", "b", 3), child("a", "c", 1),
    child("orphan", "unknown", 4), child("self", "self", 5),
    child("d", "e", 6, "done"), child("e", "d", 7, "done"),
    child("branch", "a", 8),
  ].map(Object.freeze);
  const { active, history } = deliveryTracks(input);
  assert.deepEqual(trackIds(active), [["branch"], ["self"], ["orphan"], ["a", "b", "c"]]);
  assert.deepEqual(trackIds(history), [["d", "e"]]);
  assert.equal(active[0].sections[0].parentTitle, "Delivery a");
  for (const track of [...active.slice(1), ...history]) assert.equal(track.sections[0].parentTitle, null);
});

test("long continuation chains are walked iteratively, including when supplied newest first", () => {
  const count = 15000;
  const items = Array.from({ length: count }, (_, i) => child(String(i), i ? String(i - 1) : null, i + 1));
  const { active } = deliveryTracks(items.reverse());
  assert.equal(active.length, 1);
  assert.equal(active[0].id, "0");
  assert.equal(active[0].sections.length, count);
  assert.equal(active[0].sections.at(-1).delivery.id, String(count - 1));
});

test("accepting a follow-up on the same root invalidates an earlier open history shelf", () => {
  const original = delivery("root", "done", 1);
  const opened = historyKeyFor(deliveryTracks([original]).history);
  const ongoing = child("follow-up", original.id, 2, "in_progress");
  assert.equal(deliveryTracks([original, ongoing]).history.length, 0);
  const completed = child("follow-up", original.id, 2, "done");
  const archived = deliveryTracks([original, completed]).history;
  assert.equal(archived[0].id, original.id);
  assert.notEqual(historyKeyFor(archived), opened);
});
