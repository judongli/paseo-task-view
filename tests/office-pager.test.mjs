import assert from "node:assert/strict";
import { test } from "node:test";
import { clampOffset, dragAxis, paneVisibility, wheelDelta } from "../client/office-pager-logic.ts";

test("vertical and diagonal gestures stay with the inner scroll view", () => {
  const pending = dragAxis("pending", -4, 3);
  assert.equal(pending, "pending");
  const vertical = dragAxis(pending, -4, 10);
  assert.equal(vertical, "pass");
  assert.equal(dragAxis(vertical, -160, 22), "pass");
  assert.equal(dragAxis(pending, -40, 31), "pass");
});

test("horizontal drags can start in either direction and stop at any offset", () => {
  for (const dx of [-8, 8]) {
    const axis = dragAxis("pending", dx, 2);
    assert.equal(axis, "page");
    assert.equal(dragAxis(axis, -dx, 30), "page");
    assert.equal(clampOffset(160 - dx, 320), 160 - dx);
  }
  assert.equal(clampOffset(-1, 320), 0);
  assert.equal(clampOffset(321, 320), 320);
  assert.equal(clampOffset(60, 1440), 60);
  assert.equal(clampOffset(319.5, 320), 319.5);
});

test("trackpad deltas accumulate and reverse without stealing vertical or nested scrolling", () => {
  let offset = 0;
  for (const dx of [0.5, 10, 76, -12]) {
    offset = clampOffset(offset + wheelDelta(dx, 0, false), 320);
  }
  assert.equal(offset, 74.5);
  assert.equal(wheelDelta(5, 20, false), 0);
  assert.equal(wheelDelta(-40, 31, false), 0);
  assert.equal(wheelDelta(100, 0, true), 0);
});

test("chat stays available until fully hidden and the room activates at first exposure", () => {
  const left = { chat: true, room: false };
  assert.deepEqual(paneVisibility(0, 0), left);
  assert.deepEqual(paneVisibility(0, 320), left);
  for (const x of [0.5, 160, 319.5]) {
    assert.deepEqual(paneVisibility(x, 320), { chat: true, room: true });
  }
  assert.deepEqual(paneVisibility(320, 320), { chat: false, room: true });
});
