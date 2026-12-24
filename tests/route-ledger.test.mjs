import assert from "node:assert/strict";
import { test } from "node:test";
import { buildLedger, closeNote, groupDecisions, progressText, thingIdleDays, decisionLine, decisionSections } from "../client/route-ledger.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-23T12:00:00Z");
const iso = (daysAgo) => new Date(NOW - daysAgo * DAY).toISOString();
const step = (id, status, extra = {}) => ({ id, title: `步骤${id}`, status, waitingOnUser: null, ...extra });
const thing = (id, extra = {}) => ({
  id, title: `事${id}`, steps: [step("a", "done"), step("b", "todo")], decisions: [],
  reviewStatus: "none", updatedAt: iso(0), createdAt: iso(5), ...extra,
});

test("ledger puts waiting and pending-review first, then advancing", () => {
  const ledger = buildLedger({ things: [
    thing("adv", { updatedAt: iso(0) }),
    thing("rev", { reviewStatus: "pending", updatedAt: iso(1) }),
    thing("wait", { steps: [step("a", "doing", { waitingOnUser: "拍板" })], updatedAt: iso(2) }),
  ] }, NOW);
  assert.deepEqual(ledger.live.map((row) => row.id), ["wait", "rev", "adv"]);
  assert.equal(ledger.live[0].waitingNote, "拍板");
});

test("paused and ended things leave the live list with their reasons", () => {
  const ledger = buildLedger({ things: [
    thing("p", { closedAt: iso(1), closeReason: "paused" }),
    thing("s", { closedAt: iso(1), closeReason: "superseded", supersededBy: "n" }),
    thing("n"),
    thing("d", { closedAt: iso(1), closeReason: "dropped" }),
    thing("ok", { reviewStatus: "accepted" }),
  ] }, NOW);
  assert.deepEqual(ledger.live.map((row) => row.id), ["n"]);
  assert.deepEqual(ledger.paused.map((row) => row.id), ["p"]);
  const notes = Object.fromEntries(ledger.ended.map((row) => [row.id, row.closeNote]));
  assert.deepEqual(notes, { s: "被「事n」取代", d: "不做了", ok: "已验收" });
});

test("closeNote falls back when the replacement is unknown", () => {
  const t = thing("s", { closedAt: iso(1), closeReason: "superseded" });
  assert.equal(closeNote(t, new Map()), "已被取代");
});

test("progress text names the current step, or says the route is walked", () => {
  assert.equal(progressText(thing("x")), "第 2/2 步 · 步骤b");
  assert.equal(progressText(thing("x", { steps: [step("a", "done")] })), "1 步已走完");
  assert.equal(progressText(thing("x", { steps: [] })), null);
});

test("idle days only count for live things untouched 3+ days", () => {
  assert.equal(thingIdleDays(thing("x", { updatedAt: iso(2) }), NOW), null);
  assert.equal(thingIdleDays(thing("x", { updatedAt: iso(4) }), NOW), 4);
  assert.equal(thingIdleDays(thing("x", { updatedAt: iso(9), closedAt: iso(9), closeReason: "paused" }), NOW), null);
  assert.equal(thingIdleDays(thing("x", { updatedAt: iso(9), reviewStatus: "accepted" }), NOW), null);
});

test("decisions attach to their step; unknown or missing steps are loose", () => {
  const t = thing("x", { decisions: [
    { at: "2026-12-20T10:00:00", text: "挂步骤", stepId: "b" },
    { at: "2026-12-20T10:00:00", text: "没挂" },
    { at: "2026-12-20T10:00:00", text: "旧步骤", stepId: "gone" },
  ] });
  const { byStep, loose } = groupDecisions(t);
  assert.deepEqual(byStep.get("b").map((d) => d.text), ["挂步骤"]);
  assert.deepEqual(loose.map((d) => d.text), ["没挂", "旧步骤"]);
  assert.equal(decisionLine(t.decisions[0]), "12/20 定：挂步骤");
});

test("decision sections follow route order, sort by time, and park loose ones last", () => {
  const t = thing("x", { steps: [step("a", "done"), step("b", "todo")], decisions: [
    { at: "2026-12-21T10:00:00", text: "b晚", stepId: "b" },
    { at: "2026-12-20T10:00:00", text: "没挂" },
    { at: "2026-12-19T10:00:00", text: "b早", stepId: "b" },
    { at: "2026-12-18T10:00:00", text: "a1", stepId: "a" },
  ] });
  const sections = decisionSections(t);
  assert.deepEqual(sections.map((s) => s.heading), ["第 1 步 · 步骤a", "第 2 步 · 步骤b", "未归步骤"]);
  assert.deepEqual(sections[1].lines, ["12/19 定：b早", "12/21 定：b晚"]);
  assert.deepEqual(decisionSections(thing("y")), []);
});

test("decisionLine drops a date prefix the writer already typed", () => {
  for (const text of ["12/23 定：推进", "12/23 定:推进", " 1/5 定： 推进"]) {
    assert.equal(decisionLine({ at: "2026-12-23T10:00:00", text }), "12/23 定：推进");
  }
  assert.equal(decisionLine({ at: "2026-12-23T10:00:00", text: "定了就这样" }), "12/23 定：定了就这样");
});
