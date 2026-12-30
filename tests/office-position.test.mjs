import assert from "node:assert/strict";
import { test } from "node:test";
import { officePosition, resumeArrival } from "../client/office-position.ts";

test("office camera survives repeated trips to different workspaces without leaking into Secretary or another host", () => {
  const initial = officePosition("host-a");
  assert.equal(initial.waiting, false);
  initial.move(1530.25 / 390);
  initial.scroll(45);
  const secretary = officePosition();
  assert.equal(secretary.waiting, false);
  secretary.move(1);
  secretary.scroll(12);
  assert.equal(officePosition().waiting, false);
  assert.equal(officePosition("host-b").waiting, false);

  const first = officePosition("host-a");
  assert.equal(first.canRestore(390, 1995, true, false), true);
  assert.equal(first.restore(390, 1995, true) * 390, 1530.25);
  assert.equal(first.restoreY(600, 700), 45);
  first.move(2.125);
  first.scroll(65);
  const second = officePosition("host-a");
  assert.equal(second.restore(390, 1995, true), 2.125);
  assert.equal(second.restoreY(600, 700), 65);
  second.move(0);
  assert.equal(officePosition("host-a").waiting, false);
});

test("zero layout, empty cache, partial desks and early scroll events cannot consume restoration", () => {
  const original = officePosition("cold");
  original.move(3.25);
  original.scroll(57);
  const next = officePosition("cold");
  for (const [width, span, populated, confirmed] of [
    [0, 0, true, true], [390, 390, false, false], [390, 780, true, false],
  ]) {
    const ready = next.canRestore(width, span, populated, confirmed);
    assert.equal(ready, false);
    assert.equal(next.restore(width, span, ready), undefined);
    next.scroll(0);
  }
  assert.equal(next.restore(390, 1995, true), 3.25);
  assert.equal(next.restoreY(0, 600), undefined);
  assert.equal(next.restoreY(500, 0), undefined);
  assert.equal(next.restoreY(500, 600), 57);
  assert.equal(next.restoreY(500, 800), undefined);
  assert.equal(next.restore(390, 1995, true), undefined);
});

test("confirmed smaller room and invalid coordinates fall back safely", () => {
  for (const x of [3.1, Infinity]) {
    const original = officePosition("small");
    original.move(x);
    original.scroll(55);
    const next = officePosition("small");
    assert.equal(next.restore(390, 780, next.canRestore(390, 780, true, true)), 0);
    assert.equal(next.verticalPending, false);
  }
  const original = officePosition("short");
  original.scroll(101);
  assert.equal(officePosition("short").restoreY(500, 600), 0);
});

test("only a still arriving leader with the same identity resumes at the rendered walk progress", () => {
  const saved = { id: "leader", progress: 0.437 };
  assert.equal(resumeArrival(saved, "leader"), 0.437);
  assert.equal(resumeArrival(saved, "other"), undefined);
  assert.equal(resumeArrival(saved, undefined), undefined);
  for (const progress of [NaN, -1, 1, Infinity]) {
    assert.equal(resumeArrival({ ...saved, progress }, "leader"), undefined);
  }
});

function cachedCamera(host) {
  const saved = officePosition(host);
  saved.move(3.25);
  saved.scroll(45);
  const camera = officePosition(host);
  assert.equal(camera.restore(390, 1995, true, false), 3.25);
  camera.observe(3.25);
  assert.equal(camera.restoreY(500, 600), 45);
  return camera;
}

test("cached 8 desks → confirmed 2 → 8 resets both axes, including late native clamp events", () => {
  const camera = cachedCamera("shrink");
  assert.equal(camera.restore(390, 390, true, true), 0);
  camera.observe(1);
  camera.scroll(45);
  assert.equal(camera.restore(390, 1995, true, true), undefined);
  const next = officePosition("shrink");
  assert.equal(next.waiting, false);
  assert.equal(next.verticalPending, false);
  camera.move(0.5);
  assert.equal(officePosition("shrink").restore(390, 1995, true), 0.5);
});

test("temporary smaller layout and passive clamping preserve the cached camera until confirmation", () => {
  const camera = cachedCamera("transient");
  assert.equal(camera.restore(390, 390, false, false), undefined);
  camera.observe(1);
  camera.scroll(0);
  assert.equal(camera.restore(390, 1995, true, true), 3.25);
  assert.equal(camera.restoreY(500, 600), 45);
  assert.equal(camera.provisional, false);
});

test("explicit movement supersedes provisional camera before confirmation", () => {
  const camera = cachedCamera("gesture");
  camera.move(3.25);
  camera.observe(0.625);
  assert.equal(camera.restore(390, 390, true, true), undefined);
  const next = officePosition("gesture");
  assert.equal(next.restore(390, 390, true), 0.625);
  assert.equal(next.restoreY(500, 600), 45);
});
