import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampZoom, galleryFromSources, lightboxKeyAction, stepIndex, zoomFromWheel, MAX_ZOOM, MIN_ZOOM,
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
