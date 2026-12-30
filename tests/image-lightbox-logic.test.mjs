import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampZoom, createLightboxGesture, galleryFromSources, lightboxKeyAction, stepIndex, zoomFromWheel, MAX_ZOOM, MIN_ZOOM,
} from "../client/image-lightbox-logic.ts";

test("zoom is clamped and driven by wheel direction", () => {
  assert.equal(clampZoom(100), MAX_ZOOM);
  assert.equal(clampZoom(0.01), MIN_ZOOM);
  assert.equal(clampZoom(NaN), 1);
  assert.ok(zoomFromWheel(1, -100) > 1);
  assert.ok(zoomFromWheel(1, 100) < 1);
  assert.equal(zoomFromWheel(2, 0), 2);
});

test("index wraps in both directions", () => {
  assert.equal(stepIndex(0, 3, -1), 2);
  assert.equal(stepIndex(2, 3, 1), 0);
  assert.equal(stepIndex(0, 0, 1), 0);
});

test("keyboard shortcuts map to lightbox actions", () => {
  assert.equal(lightboxKeyAction("Escape"), "close");
  assert.equal(lightboxKeyAction("ArrowLeft"), "prev");
  assert.equal(lightboxKeyAction("ArrowRight"), "next");
  assert.equal(lightboxKeyAction("+"), "zoomIn");
  assert.equal(lightboxKeyAction("a"), null);
});

test("a feed gallery opens at the clicked image", () => {
  const state = galleryFromSources([{ src: "a", alt: "A" }, { src: "b", alt: "B" }, { src: "", alt: "" }], "b");
  assert.equal(state.images.length, 2);
  assert.equal(state.index, 1);
  assert.equal(galleryFromSources([], "x").images.length, 1);
});

const start = { pointerId: 1, clientX: 20, clientY: 30 };
const far = { ...start, clientX: 40, clientY: 15 };

test("a tap tolerates small movements and normal capture loss after release", () => {
  const gesture = createLightboxGesture();
  const nearby = { ...start, clientX: 22, clientY: 31 };
  gesture.down(start);
  assert.equal(gesture.move(nearby), null);
  gesture.up(nearby);
  gesture.cancel(start.pointerId);
  assert.equal(gesture.canClick(), true);
});

test("dragging back to the origin suppresses the click but leaves the next tap usable", () => {
  const gesture = createLightboxGesture();
  gesture.down(start);
  assert.deepEqual(gesture.move(far), { x: 20, y: -15 });
  gesture.move(start);
  gesture.up(start);
  assert.equal(gesture.canClick(), false);
  gesture.down(start);
  gesture.up(start);
  assert.equal(gesture.canClick(), true);
});

test("release far from the start suppresses a click even without pointermove", () => {
  const gesture = createLightboxGesture();
  gesture.down(start);
  gesture.up(far);
  assert.equal(gesture.canClick(), false);
});

test("multiple fingers cannot accidentally dismiss the preview", () => {
  const gesture = createLightboxGesture();
  const second = { ...far, pointerId: 2 };
  gesture.down(start);
  gesture.down(second);
  gesture.up(second);
  gesture.up(start);
  assert.equal(gesture.canClick(), false);
});

test("pointer cancellation and zoom during a press suppress the resulting click", () => {
  for (const stop of [g => g.cancel(start.pointerId), g => g.interrupt()]) {
    const gesture = createLightboxGesture();
    gesture.down(start);
    stop(gesture);
    gesture.up(start);
    assert.equal(gesture.canClick(), false);
    gesture.down(start);
    gesture.up(start);
    assert.equal(gesture.canClick(), true);
  }
});
