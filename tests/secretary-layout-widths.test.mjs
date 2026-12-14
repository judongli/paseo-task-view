import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_WIDTHS, fitWidths, parseWidths, resetSide, resizeSide, serializeWidths,
} from "../client/secretary-layout-widths.ts";

const desktop = { width: 2000, showLeft: true, showRight: true, memoWidth: 0 };

test("uses the existing defaults and restores preferences after temporary shrinkage", () => {
  assert.deepEqual(fitWidths(DEFAULT_WIDTHS, desktop), { left: 264, right: 356 });
  const preferred = { left: 400, right: 680 };
  assert.deepEqual(fitWidths(preferred, { ...desktop, width: 1100 }), { left: 300, right: 480 });
  assert.deepEqual(fitWidths(preferred, desktop), { left: 400, right: 680 });
});

test("drags clamp on both edges and preserve the opposite divider", () => {
  for (const [side, low, high] of [["left", 200, 640], ["right", 280, 960]]) {
    assert.deepEqual(resizeSide(DEFAULT_WIDTHS, side, -100, desktop), { ...DEFAULT_WIDTHS, [side]: low });
    assert.deepEqual(resizeSide(DEFAULT_WIDTHS, side, 5000, desktop), { ...DEFAULT_WIDTHS, [side]: high });
    assert.deepEqual(resizeSide(DEFAULT_WIDTHS, side, NaN, desktop), DEFAULT_WIDTHS);
  }
  const small = { ...desktop, width: 1024 };
  assert.equal(resizeSide(DEFAULT_WIDTHS, "left", 640, small).left, 348);
  assert.equal(resizeSide(DEFAULT_WIDTHS, "right", 960, small).right, 440);
  const preferred = { left: 400, right: 680 };
  const resized = resizeSide(preferred, "right", 300, small);
  assert.equal(fitWidths(resized, small).left, fitWidths(preferred, small).left);
  assert.equal(fitWidths(resized, small).right, 300);
});

test("reserves chat space even with a fractional or very narrow container", () => {
  for (const width of [0, 150, 320, 390, 600.5, 799.9, 800, 801, 900, 1000, 1300, 1920]) {
    for (const showLeft of [false, true]) for (const showRight of [false, true]) {
      for (const memoWidth of [0, 480, 520]) {
        const options = { width, showLeft, showRight, memoWidth };
        const { left, right } = fitWidths({ left: 640, right: 960 }, options);
        assert.ok(left >= 0 && right >= 0 && width - left - right >= Math.min(320, width));
        if (!showLeft) assert.equal(left, 0);
        if (!showRight) assert.equal(right, 0);
        if (width >= 800 && showLeft) assert.ok(left >= 200);
        if (width >= 800 && showRight) assert.ok(right >= 280);
      }
    }
  }
});

test("hidden panes leave the budget free without losing their saved width", () => {
  const options = { ...desktop, showRight: false, width: 960 };
  assert.deepEqual(resizeSide(DEFAULT_WIDTHS, "right", 800, options), DEFAULT_WIDTHS);
  const preferred = resizeSide(DEFAULT_WIDTHS, "left", 640, options);
  assert.deepEqual(fitWidths(preferred, options), { left: 640, right: 0 });
  assert.deepEqual(preferred, { left: 640, right: 356 });
});

test("memo editing expands temporarily, respects a wider preference, and leaves chat usable", () => {
  const editing = { ...desktop, memoWidth: 520 };
  assert.equal(fitWidths(DEFAULT_WIDTHS, editing).left, 520);
  assert.equal(fitWidths({ left: 600, right: 356 }, editing).left, 600);
  const preferred = resizeSide(DEFAULT_WIDTHS, "right", 720, editing);
  assert.deepEqual(fitWidths(preferred, desktop), { left: 264, right: 720 });
  assert.deepEqual(fitWidths(preferred, { ...editing, width: 1070 }), { left: 470, right: 280 });
  assert.deepEqual(resizeSide(DEFAULT_WIDTHS, "left", 240, editing), DEFAULT_WIDTHS);
});

test("storage parsing tolerates missing, corrupt, oversized and partially invalid fields", () => {
  for (const input of [null, "", "null", "{", "0", "true", "[]", '{"left":"600","right":false}']) {
    assert.deepEqual(parseWidths(input), DEFAULT_WIDTHS);
  }
  assert.deepEqual(parseWidths('{"left":-20,"right":1400}'), { left: 200, right: 960 });
  assert.deepEqual(parseWidths('{"left":1e999,"right":501.6}'), { left: 264, right: 502 });
  assert.deepEqual(parseWidths(serializeWidths({ left: Infinity, right: 750 })), { left: 264, right: 750 });
  const preferred = { left: 512, right: 816 };
  assert.deepEqual(parseWidths(serializeWidths(preferred)), preferred);
});

test("double-click reset restores only the selected side", () => {
  const preferred = { left: 600, right: 780 };
  assert.deepEqual(resetSide(preferred, "left"), { left: 264, right: 780 });
  assert.deepEqual(resetSide(preferred, "right"), { left: 600, right: 356 });
  assert.deepEqual(preferred, { left: 600, right: 780 });
});
