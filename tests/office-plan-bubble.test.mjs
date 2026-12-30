import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  PLAN_BUBBLE_ART_HEIGHT,
  PLAN_BUBBLE_ART_WIDTH,
  clampDualPanels,
  planBubbleArt,
  planBubbleLayout,
} from "../client/office-plan-bubble-logic.ts";
import { stageGeometry } from "../client/office-stage-logic.ts";

function decodePngHeader(uri) {
  assert(uri.startsWith("data:image/png;base64,"), "must be inline PNG data URI");
  const bytes = Buffer.from(uri.slice("data:image/png;base64,".length), "base64");
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], "valid PNG signature");
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return { width, height, bytes };
}

test("plan bubble pixel art exports valid 24x25 inline PNGs for normal and hover states", () => {
  const normal = decodePngHeader(planBubbleArt.normal.uri);
  const hover = decodePngHeader(planBubbleArt.hover.uri);
  assert.equal(normal.width, PLAN_BUBBLE_ART_WIDTH);
  assert.equal(normal.height, PLAN_BUBBLE_ART_HEIGHT);
  assert.equal(hover.width, PLAN_BUBBLE_ART_WIDTH);
  assert.equal(hover.height, PLAN_BUBBLE_ART_HEIGHT);
  assert.notEqual(planBubbleArt.normal.uri, planBubbleArt.hover.uri, "hover variant should visually respond");
});

test("plan bubble matches scene pixel scale and never occludes characters, nameplates, buttons, or door when scene is visible", () => {
  const cases = [
    { name: "desktop-1440x900", w: 1440, h: 900 },
    { name: "laptop-1024x640", w: 1024, h: 640 },
    { name: "tablet-820x600", w: 820, h: 600 },
    { name: "mobile-portrait-390x844", w: 390, h: 844 },
    { name: "mobile-se-375x667", w: 375, h: 667 },
    { name: "mobile-landscape-667x375", w: 667, h: 375 },
    { name: "mobile-tiny-320x568", w: 320, h: 568 },
  ];

  for (const c of cases) {
    const g = stageGeometry(c.w, c.h, false, false);
    const badgeFont = Math.max(11, Math.min(15, Math.round(g.sceneWidth * 0.027)));
    const b = planBubbleLayout({
      sceneWidth: g.sceneWidth,
      sceneHeight: g.sceneHeight,
      badgeFont,
      narrow: g.narrow,
    });

    const unit = g.sceneWidth / 300;
    // Consistent pixel aspect ratio with scene art
    assert.equal(b.width, Math.max(PLAN_BUBBLE_ART_WIDTH, Math.round(PLAN_BUBBLE_ART_WIDTH * unit)), c.name);
    assert.equal(b.height, Math.max(PLAN_BUBBLE_ART_HEIGHT, Math.round(PLAN_BUBBLE_ART_HEIGHT * unit)), c.name);

    // Strictly above secretary nameplate (including bottom hitSlop)
    assert(b.top + b.height < b.badgeTop, `${c.name}: bubble must sit above secretary nameplate`);
    assert(b.top + b.height + b.hitSlop.bottom <= b.badgeTop, `${c.name}: bottom hitSlop must not overlap nameplate`);

    // Strictly above secretary sprite
    const secTop = g.sceneHeight * 0.2;
    assert(b.top + b.height < secTop, `${c.name}: bubble must not cover secretary sprite`);

    // Clear of boss nameplate ("我" at x ~ 0.19) and folder (x: 0.33..0.47)
    assert(b.left > g.sceneWidth * 0.47, `${c.name}: bubble must stay right of folder`);

    // Clear of standing guest nameplate (guest at x: 0.75..0.96, badge centered ~0.857)
    const guestCenterX = g.sceneWidth * (0.75 + 0.21333 / 2);
    assert(b.left + b.width < guestCenterX, `${c.name}: bubble must not crowd standing guest`);

    // Stage-space checks: clear of top nav bar and right door gate
    const stageTop = g.sceneTop + b.top;
    const stageLeft = g.sceneLeft + b.left;
    const stageRight = stageLeft + b.width;
    const navBottom = g.narrow ? 44 : 56;
    const gateLeft = c.w - Math.max(16, Math.min(34, c.w * 0.023)) / 2;
    assert(stageTop > navBottom, `${c.name}: bubble (${stageTop}) must stay below nav (${navBottom})`);
    assert(stageRight < gateLeft, `${c.name}: bubble must stay clear of right door gate`);

    // Comfortable tap target on narrow screens
    const tapW = b.width + b.hitSlop.left + b.hitSlop.right;
    const tapH = b.height + b.hitSlop.top + b.hitSlop.bottom;
    assert(tapW >= 38, `${c.name}: tap width (${tapW}) must be clickable`);
    assert(tapH >= 38, `${c.name}: tap height (${tapH}) must be clickable`);
  }
});

test("clampDualPanels preserves standard mobile stacking and prevents clipping on short narrow viewports", () => {
  // Standard portrait phone: board and chat stack cleanly with tight gap, below toolbar and inside viewport
  const phone = stageGeometry(390, 844, true, true);
  const phoneClamped = clampDualPanels(phone.boardStyle, phone.chatStyle, 844, phone.narrow, true, true);
  assert.deepEqual(phoneClamped.boardStyle, phone.boardStyle);
  assert.deepEqual(phoneClamped.chatStyle, phone.chatStyle);
  assert(phoneClamped.boardStyle.top >= phone.toolbarHeight, "board stays below narrow toolbar");
  assert(phoneClamped.boardStyle.top + phoneClamped.boardStyle.height < phoneClamped.chatStyle.top, "no overlap");
  assert(phoneClamped.chatStyle.top + phoneClamped.chatStyle.height <= 844 - 3, "fits inside portrait phone");

  // Short landscape phone (< 400px height): both panels fit inside viewport without overlap
  const shortPhone = stageGeometry(667, 350, true, true);
  const clamped = clampDualPanels(shortPhone.boardStyle, shortPhone.chatStyle, 350, shortPhone.narrow, true, true);
  assert(clamped.boardStyle.height >= 60, "board remains usable");
  assert(clamped.chatStyle.height >= 60, "chat remains usable");
  assert(clamped.boardStyle.top + clamped.boardStyle.height + 4 <= clamped.chatStyle.top, "non-overlapping gap");
  assert(clamped.chatStyle.top + clamped.chatStyle.height <= 350 - 3, "chat not clipped below viewport");

  // Even when a caller passes an overflowing box, clampDualPanels clamps it cleanly
  const overflowed = clampDualPanels(
    { left: 3, top: 45, width: 661, height: 220 },
    { left: 3, top: 269, width: 661, height: 220 },
    350,
    true,
    true,
    true,
  );
  assert(overflowed.boardStyle.top + overflowed.boardStyle.height + 4 <= overflowed.chatStyle.top);
  assert(overflowed.chatStyle.top + overflowed.chatStyle.height <= 350 - 3);

  // Desktop dual panels are untouched
  const wide = stageGeometry(1440, 900, true, true);
  const wideClamped = clampDualPanels(wide.boardStyle, wide.chatStyle, 900, wide.narrow, true, true);
  assert.deepEqual(wideClamped.boardStyle, wide.boardStyle);
  assert.deepEqual(wideClamped.chatStyle, wide.chatStyle);
});

test("office-stage and office-plan-bubble preserve testIDs, keyboard a11y, reduce-motion, and direct onOpenPlans wiring", () => {
  const stageSrc = readFileSync(resolve(process.cwd(), "client/office-stage.tsx"), "utf8");
  const bubbleSrc = readFileSync(resolve(process.cwd(), "client/office-plan-bubble.tsx"), "utf8");

  // Direct onOpenPlans prop wired into OfficePlanBubble
  assert(stageSrc.includes("onOpenPlans?: () => void"), "OfficeStage exposes onOpenPlans prop");
  assert(stageSrc.includes("onPress={onOpenPlans}"), "OfficeStage passes onOpenPlans directly to OfficePlanBubble");
  assert(stageSrc.includes("animated={visible && !reduceMotion}"), "OfficeStage respects visible & reduceMotion");

  // Bubble accessibility, testID, keyboard focus, and zero fabricated reminder counts
  assert(bubbleSrc.includes('testID="office-plan-bubble"'), "bubble exposes testID office-plan-bubble");
  assert(bubbleSrc.includes('accessibilityRole="button"'), "bubble is keyboard-accessible button");
  assert(bubbleSrc.includes("accessibilityLabel="), "bubble has accessibilityLabel");
  assert(bubbleSrc.includes("onFocus="), "bubble handles keyboard focus");
  assert(bubbleSrc.includes("onBlur="), "bubble handles keyboard blur");
  assert(bubbleSrc.includes("onPress?.()"), "bubble directly calls onPress");
  assert(!bubbleSrc.includes("<Text"), "bubble does not render fabricated text/badge counts");

  // All existing stage testIDs and interactions preserved (top-right nav removed; right door keeps office-room-open)
  for (const id of [
    "office-stage",
    "office-stage-folder",
    "office-stage-secretary",
    "office-stage-guest",
    "office-stage-board",
    "office-stage-chat",
    "office-stage-notice",
    "office-room-open",
  ]) {
    assert(stageSrc.includes(`testID="${id}"`), `preserves testID ${id}`);
  }
  assert(stageSrc.includes("onPress={onOpenWork}"), "preserves folder -> work panel");
  assert(stageSrc.includes("onPress={onToggleChat}"), "preserves secretary -> chat");
});
