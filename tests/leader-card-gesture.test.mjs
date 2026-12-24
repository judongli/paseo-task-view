import assert from "node:assert/strict";
import { test } from "node:test";
import { isHorizontalGesture, isHorizontalScroller, wheelStep } from "../client/leader-card-gesture.ts";

const wheel = (state, deltaX, now, face = "msg", innerOwns = () => false, deltaY = 0) =>
  wheelStep(state, { deltaX, deltaY, now, innerOwns }, face);

test("horizontal needs more than 1.5x the vertical component", () => {
  assert.equal(isHorizontalGesture(16, 10), true);
  assert.equal(isHorizontalGesture(15, 10), false);
  assert.equal(isHorizontalGesture(-30, 10), true);
  assert.equal(isHorizontalGesture(0, 0), false);
});

test("wheel flips once after ~50px accumulated and ignores momentum", () => {
  let r = wheel(null, 20, 0);
  assert.equal(r.action, "swallow");
  r = wheel(r.state, 20, 16);
  assert.equal(r.action, "swallow");
  r = wheel(r.state, 20, 32);
  assert.equal(r.action, "flip-map");
  for (let t = 48; t < 500; t += 16) {
    r = wheel(r.state, 30, t, "map");
    assert.equal(r.action, "swallow", "momentum never flips again");
  }
});

test("a gap over 140ms starts a new gesture that can flip back", () => {
  let r = wheel(null, 60, 0);
  assert.equal(r.action, "flip-map");
  r = wheel(r.state, -60, 500, "map");
  assert.equal(r.action, "flip-msg");
});

test("wheel toward the face already shown does nothing but is swallowed", () => {
  const r = wheel(null, -80, 0, "msg");
  assert.equal(r.action, "swallow");
});

test("vertical wheel and inner-scroller gestures are not ours", () => {
  assert.equal(wheel(null, 5, 0, "msg", () => false, 40).action, "ignore");
  const owned = wheel(null, 80, 0, "msg", () => true);
  assert.equal(owned.action, "ignore");
  assert.equal(wheel(owned.state, 80, 16, "msg", () => false).action, "ignore", "owner decided at gesture start");
});

test("wheelStep does not mutate the previous state", () => {
  const first = wheel(null, 10, 0).state;
  const snapshot = { ...first };
  wheel(first, 10, 16);
  assert.deepEqual(first, snapshot);
});

test("inner horizontal scrollers own the gesture, scrolled to the end or not", () => {
  assert.equal(isHorizontalScroller({ scrollWidth: 900, clientWidth: 300, overflowX: "auto" }), true);
  assert.equal(isHorizontalScroller({ scrollWidth: 900, clientWidth: 300, overflowX: "hidden" }), false);
  assert.equal(isHorizontalScroller({ scrollWidth: 300, clientWidth: 300, overflowX: "auto" }), false);
  assert.equal(isHorizontalScroller({ scrollWidth: 900, clientWidth: 300, overflowX: "visible" }), false);
});
