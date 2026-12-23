import assert from "node:assert/strict";
import test from "node:test";
import { defaultSelection, initPick, pickFigure, selectRow, shotIndexesFor, stageView } from "../client/report-pick.ts";

const criteria = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
const shots = [
  { criterionIds: ["a"] }, { criterionIds: ["b", "c"] }, { criterionIds: [] }, { criterionIds: ["b"] },
];

test("figures of a criterion keep report order", () => {
  assert.deepEqual(shotIndexesFor(shots, "b"), [1, 3]);
  assert.deepEqual(shotIndexesFor(shots, "d"), []);
});

test("default row: first waiting, else first with a figure, else none", () => {
  assert.equal(defaultSelection(criteria, [false, false, true, true], shots), 2);
  assert.equal(defaultSelection(criteria, [false, false, false, false], shots), 0);
  assert.equal(defaultSelection([{ id: "x" }, { id: "b" }], [false, false], shots), 1);
  assert.equal(defaultSelection(criteria, [false, false, false, false], []), null);
  assert.equal(defaultSelection(criteria, [false, true], [{ criterionIds: [] }]), 1);
});

test("init shows the selected row's first figure", () => {
  assert.deepEqual(initPick(criteria, [false, true, false, false], shots), { selected: 1, pick: 0, shown: 1 });
  assert.deepEqual(initPick(criteria, [false, false, false, false], []), { selected: null, pick: 0, shown: null });
});

test("selecting a row swaps the stage to its first figure and resets the 图N switch", () => {
  let s = initPick(criteria, [false, true, false, false], shots);
  s = pickFigure(s, 1, criteria, shots);
  assert.equal(s.shown, 3);
  s = selectRow(s, 0, criteria, shots);
  assert.deepEqual(s, { selected: 0, pick: 0, shown: 0 });
  s = selectRow(s, 1, criteria, shots);
  assert.deepEqual(s, { selected: 1, pick: 0, shown: 1 });
});

test("a row without figures keeps the previous figure and flags noShot", () => {
  let s = initPick(criteria, [false, false, false, false], shots); // row 0 → figure 0
  s = selectRow(s, 3, criteria, shots);                              // d has none
  assert.equal(s.selected, 3);
  assert.equal(s.shown, 0);
  assert.deepEqual(stageView(s, criteria, shots), { indexes: [], noShot: true });
  s = selectRow(s, 1, criteria, shots);
  assert.deepEqual(stageView(s, criteria, shots), { indexes: [1, 3], noShot: false });
});

test("selecting the selected row again, or an out-of-range row, changes nothing", () => {
  const s = initPick(criteria, [false, true, false, false], shots);
  assert.equal(selectRow(s, 1, criteria, shots), s);
  assert.equal(selectRow(s, 9, criteria, shots), s);
});

test("pick index is clamped to the figures that exist", () => {
  const s = pickFigure(initPick(criteria, [false, true, false, false], shots), 7, criteria, shots);
  assert.equal(s.shown, 3);
  assert.equal(pickFigure(s, -3, criteria, shots).shown, 1);
});

test("no screenshots: nothing is shown and nothing is flagged", () => {
  const s = initPick(criteria, [false, true, false, false], []);
  assert.deepEqual(s, { selected: 1, pick: 0, shown: null });
  assert.deepEqual(stageView(s, criteria, []), { indexes: [], noShot: false });
  assert.equal(selectRow(s, 2, criteria, []).shown, null);
});
