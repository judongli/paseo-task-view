import assert from "node:assert/strict";
import test from "node:test";
import { clampFocus, computeFocusViewport, MAX_CSS_SCALE, placeImage, stageSizeFor } from "../client/report-focus.ts";

const EPS = 1e-6;
const inside = (v, w, h) => v.x >= -EPS && v.y >= -EPS && v.x + v.w <= w + EPS && v.y + v.h <= h + EPS;
function assertContains(view, focus, imgW, imgH, label) {
  const f = clampFocus(focus);
  assert.ok(inside(view, imgW, imgH), `${label}: inside image ${JSON.stringify(view)}`);
  if (!f) return;
  assert.ok(view.x <= f.x * imgW + EPS, `${label}: left ${JSON.stringify(view)}`);
  assert.ok(view.y <= f.y * imgH + EPS, `${label}: top`);
  assert.ok(view.x + view.w >= (f.x + f.w) * imgW - EPS, `${label}: right`);
  assert.ok(view.y + view.h >= (f.y + f.h) * imgH - EPS, `${label}: bottom`);
}

const IMG = { imgW: 1440, imgH: 900 };

const FULL = { x: 0, y: 0, w: 1440, h: 900 };

test("no focus + similar aspect shows the whole image (contain)", () => {
  assert.deepEqual(computeFocusViewport({ ...IMG, focus: null, stageAspect: 1.6 }), FULL);
  // 1440x900 = 1.6; within ±25% of stage aspect 2.0 → still whole
  assert.deepEqual(computeFocusViewport({ ...IMG, focus: null, stageAspect: 2.0 }), FULL);
});

test("no focus + much taller image shows a width-filling slice from the top", () => {
  const v = computeFocusViewport({ imgW: 1440, imgH: 1878, focus: null, stageAspect: 1.6 });
  assert.deepEqual(v, { x: 0, y: 0, w: 1440, h: 900 });
  const narrow = computeFocusViewport({ imgW: 400, imgH: 2000, focus: undefined, stageAspect: 2.5 });
  assert.ok(Math.abs(narrow.h - 160) < 1e-9 && narrow.w === 400 && narrow.y === 0);
});

test("no focus + much wider image stays whole (contain)", () => {
  assert.deepEqual(computeFocusViewport({ imgW: 3000, imgH: 600, focus: null, stageAspect: 1.6 }), { x: 0, y: 0, w: 3000, h: 600 });
});

test("invalid focus takes the no-focus path", () => {
  for (const bad of [{ x: 2, y: 2, w: 0.1, h: 0.1 }, { x: 0.5, y: 0.5, w: 0, h: 0.1 }, { x: NaN, y: 0, w: 1, h: 1 }]) {
    assert.deepEqual(computeFocusViewport({ imgW: 1440, imgH: 1878, focus: bad, stageAspect: 1.6 }), { x: 0, y: 0, w: 1440, h: 900 });
    assert.deepEqual(computeFocusViewport({ ...IMG, focus: bad, stageAspect: 1.6 }), FULL);
  }
});

test("typical focus gets padding, stage aspect and stays inside", () => {
  const focus = { x: 0.4, y: 0.4, w: 0.2, h: 0.1 };
  const v = computeFocusViewport({ ...IMG, focus, stageAspect: 1.6 });
  assertContains(v, focus, 1440, 900, "typical");
  assert.ok(Math.abs(v.w / v.h - 1.6) < 1e-6);
  assert.ok(v.w >= 1440 * 0.35 - EPS);
  // 15% padding on each side
  assert.ok(v.x <= 0.4 * 1440 - 0.15 * 0.2 * 1440 + EPS);
});

test("minimum width: tiny target is not zoomed beyond 35% of image width", () => {
  const focus = { x: 0.5, y: 0.5, w: 0.01, h: 0.01 };
  const v = computeFocusViewport({ ...IMG, focus, stageAspect: 1.6 });
  assertContains(v, focus, 1440, 900, "tiny");
  assert.ok(v.w >= 1440 * 0.35 - EPS);
});

test("corner targets are shifted back inside the image", () => {
  for (const focus of [
    { x: 0, y: 0, w: 0.05, h: 0.05 },
    { x: 0.95, y: 0.95, w: 0.05, h: 0.05 },
    { x: 0.97, y: 0, w: 0.03, h: 0.2 },
    { x: 0, y: 0.9, w: 0.3, h: 0.1 },
  ]) {
    const v = computeFocusViewport({ ...IMG, focus, stageAspect: 1.6 });
    assertContains(v, focus, 1440, 900, JSON.stringify(focus));
  }
});

test("focus larger than the padded stage view is clamped to the image, not reset to full", () => {
  const wide = { x: 0.1, y: 0.45, w: 0.8, h: 0.05 };
  const v = computeFocusViewport({ ...IMG, focus: wide, stageAspect: 1.6 });
  assertContains(v, wide, 1440, 900, "wide");
  const tall = { x: 0.45, y: 0, w: 0.05, h: 1 };
  const t = computeFocusViewport({ ...IMG, focus: tall, stageAspect: 1.6 });
  assertContains(t, tall, 1440, 900, "tall");
  assert.equal(t.h, 900); // full height kept, extra stage width becomes letterbox
  const all = { x: 0, y: 0, w: 1, h: 1 };
  assert.deepEqual(computeFocusViewport({ ...IMG, focus: all, stageAspect: 1.6 }), FULL);
});

test("out-of-bounds focus is clamped and still contained", () => {
  const over = { x: -0.2, y: 0.8, w: 0.5, h: 0.5 };
  assertContains(computeFocusViewport({ ...IMG, focus: over, stageAspect: 1.6 }), over, 1440, 900, "over");
});

test("anti-blur: view width >= stage width / 1.25 for small images too", () => {
  // 600px-wide panel screenshot in a 400px stage: 35% = 210, but 400/1.25 = 320 is stricter
  const focus = { x: 0.4, y: 0.4, w: 0.05, h: 0.05 };
  const v = computeFocusViewport({ imgW: 600, imgH: 900, focus, stageAspect: 1.6, stageCssWidth: 400 });
  assert.ok(v.w >= 320 - EPS);
  assertContains(v, focus, 600, 900, "small");
  // image narrower than stage/1.25: whole width, and placement never magnifies past 1.25
  const tiny = computeFocusViewport({ imgW: 300, imgH: 500, focus, stageAspect: 1.6, stageCssWidth: 400 });
  assert.equal(tiny.w, 300);
  const p = placeImage(300, 500, tiny, 400, 250);
  assert.ok(p.scale <= MAX_CSS_SCALE + EPS);
});

test("invariant holds over a sweep of sizes, aspects and image shapes", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  let zoomed = 0;
  for (let i = 0; i < 4000; i++) {
    const imgW = 200 + Math.floor(rnd() * 3000);
    const imgH = 200 + Math.floor(rnd() * 3000);
    const aspect = 0.5 + rnd() * 3;
    const fw = Math.max(0.005, rnd() ** 2);
    const fh = Math.max(0.005, rnd() ** 2);
    const focus = { x: rnd() * 1.2 - 0.1, y: rnd() * 1.2 - 0.1, w: fw, h: fh };
    const stageCssWidth = 280 + rnd() * 900;
    const v = computeFocusViewport({ imgW, imgH, focus, stageAspect: aspect, stageCssWidth });
    assertContains(v, focus, imgW, imgH, `case ${i}`);
    assert.ok(v.w >= Math.min(imgW, Math.max(imgW * 0.35, stageCssWidth / MAX_CSS_SCALE)) - EPS, "anti-blur width");
    const place = placeImage(imgW, imgH, v, stageCssWidth, stageCssWidth / aspect);
    assert.ok(place.scale <= MAX_CSS_SCALE + EPS, "never magnified past 1.25x");
    if (v.w < imgW - 1 && v.h < imgH - 1) {
      zoomed++;
      assert.ok(Math.abs(v.w / v.h - aspect) < 1e-6, "fully zoomed views match stage aspect");
    }

  }
  assert.ok(zoomed > 500, "sweep exercises the zoomed path");
});

test("24 CSS px minimum padding at the final scale", () => {
  const focus = { x: 0.3, y: 0.3, w: 0.02, h: 0.02 };
  const stageW = 400;
  const v = computeFocusViewport({ ...IMG, focus, stageAspect: 1.6, stageCssWidth: stageW });
  const scale = stageW / v.w;
  const padLeft = (focus.x * 1440 - v.x) * scale;
  assert.ok(padLeft >= 24 - 1e-6, `padLeft ${padLeft}`);
});

test("stageSizeFor caps height and placeImage fills the stage with the view", () => {
  assert.ok(stageSizeFor(1200).height <= 360);
  assert.ok(Math.abs(stageSizeFor(400).height - 250) < 1e-9);
  const stage = stageSizeFor(400);
  const view = { x: 100, y: 50, w: 640, h: 400 };
  const p = placeImage(1440, 900, view, stage.width, stage.height);
  const scale = stage.width / view.w;
  assert.ok(Math.abs(p.width - 1440 * scale) < 1e-6);
  assert.ok(Math.abs(p.left + view.x * scale) < 1e-6);
  // full image contain letterboxes inside the stage
  const full = placeImage(1440, 900, { x: 0, y: 0, w: 1440, h: 900 }, 900, 360);
  assert.ok(full.height <= 360 + 1e-6 && full.left >= 0);
  assert.ok(placeImage(200, 100, { x: 0, y: 0, w: 200, h: 100 }, 900, 360).scale <= MAX_CSS_SCALE + EPS);
});
