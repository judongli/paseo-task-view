import assert from "node:assert/strict";
import { test } from "node:test";
import {
  closestFeedCard,
  computeLeaderJumpScrollTop,
  isFeedAtBottom,
  leaderShortcutDirection,
  visibleAutoReplyCardId,
  distanceFromBottom,
  nearBottomBand,
} from "../client/secretary-scroll-spy.ts";

const card = (workspaceId, top, bottom) => ({ workspaceId, top, bottom });
const feed = (cards, scrollTop, scrollHeight = 300, top = 0) => ({
  cards, scrollTop, scrollHeight, viewport: { top, bottom: top + 100 },
});

test("bottom follows the last 35% even when the previous report occupies 65%", () => {
  const previous = card("previous", -200, 65);
  const last = card("last", 65, 100);
  const cards = [last, previous, card("below", 100, 130)];
  for (const offset of [176, 200, 212]) {
    const geometry = feed(cards, offset);
    assert.equal(isFeedAtBottom(geometry), true);
    assert.equal(closestFeedCard(geometry), last);
  }
  assert.equal(isFeedAtBottom(feed(cards, 175.99)), false);
  assert.equal(closestFeedCard(feed(cards, 175.99)), previous);
});

test("top follows the first visible card, including bounce and the inclusive 16px boundary", () => {
  const first = card("first", -20, 5);
  const next = card("next", 10, 110);
  const cards = [next, card("above", -100, 0), first];
  for (const offset of [-30, 0, 16]) assert.equal(closestFeedCard(feed(cards, offset)), first);
  assert.equal(closestFeedCard(feed(cards, 16.01)), next);
});

test("short scroll ranges use the nearer edge, with bottom winning ties and single-screen feeds", () => {
  const first = card("first", 0, 60);
  const last = card("last", 65, 80);
  for (const [height, offset, bottom] of [
    [80, 0, true], [100, 0, true], [101, 0, false], [101, 1, true],
    [120, -2, false], [120, 9, false], [120, 10, true], [120, 11, true], [120, 20, true],
    [140, 16, false], [140, 17, true],
  ]) {
    const geometry = feed([first, last], offset, height);
    assert.equal(isFeedAtBottom(geometry), bottom);
    assert.equal(closestFeedCard(geometry), bottom ? last : first);
  }
});

test("web viewport offsets and native already-scrolled cards give the same result", () => {
  for (const top of [-40, 0, 223.5]) {
    const large = card("large", top - 500, top + 61);
    const small = card("small", top + 65, top + 95);
    const cards = [small, large];
    assert.equal(closestFeedCard(feed(cards, 100, 300, top)), large);
    assert.equal(closestFeedCard(feed(cards, 200, 300, top)), small);
  }
});

test("equal visible heights compare clipped centers and preserve input order on a tie", () => {
  const near = card("near", 25, 50);
  const far = card("far", -5, 25);
  assert.equal(closestFeedCard(feed([far, near], 100)), near);
  const right = card("right", 75, 400);
  assert.equal(closestFeedCard(feed([right, far], 100)), right);
});

test("empty, touching, inverted and off-screen rectangles have no visible card", () => {
  const cards = [card("above", -30, 0), card("below", 100, 110), card("empty", 60, 60), card("invalid", 80, 40)];
  for (const offset of [0, 100, 200]) {
    assert.equal(closestFeedCard(feed([], offset)), null);
    assert.equal(closestFeedCard(feed(cards, offset)), null);
  }
  const zero = { ...feed([card("only", 0, 10)], 0), viewport: { top: 0, bottom: 0 } };
  assert.equal(closestFeedCard(zero), null);
  assert.equal(isFeedAtBottom(zero), false);
});

const keyEvent = (overrides = {}) => ({
  key: "",
  code: "",
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  defaultPrevented: false,
  isComposing: false,
  repeat: false,
  target: null,
  preventDefault() {},
  stopPropagation() {},
  ...overrides,
});

test("leaderShortcutDirection maps Option+ArrowUp/Down outside editable inputs", () => {
  assert.equal(leaderShortcutDirection(keyEvent({ altKey: true, key: "ArrowUp", code: "ArrowUp" })), -1);
  assert.equal(leaderShortcutDirection(keyEvent({ altKey: true, key: "ArrowDown", code: "ArrowDown" })), 1);
});

test("leaderShortcutDirection allows Option+ArrowUp/Down inside Secretary composer while blocking j/k and other editors", () => {
  const composerTarget = {
    tagName: "TEXTAREA",
    closest: (s) =>
      s.includes("textarea") || s.includes('[data-secretary-composer="true"]') ? {} : null,
  };
  // Allowed in bottom Secretary composer
  assert.equal(leaderShortcutDirection(keyEvent({ altKey: true, key: "ArrowUp", target: composerTarget })), -1);
  assert.equal(leaderShortcutDirection(keyEvent({ altKey: true, key: "ArrowDown", target: composerTarget })), 1);
  // Still blocked during IME composition or with extra modifiers
  assert.equal(leaderShortcutDirection(keyEvent({ altKey: true, key: "ArrowUp", isComposing: true, target: composerTarget })), 0);
  assert.equal(leaderShortcutDirection(keyEvent({ altKey: true, shiftKey: true, key: "ArrowUp", target: composerTarget })), 0);
  // j / k must never hijack typing in Secretary composer
  assert.equal(leaderShortcutDirection(keyEvent({ key: "j", target: composerTarget })), 0);
  assert.equal(leaderShortcutDirection(keyEvent({ key: "k", target: composerTarget })), 0);
});

test("leaderShortcutDirection ignores Option+ArrowUp/Down inside other editable inputs and editors", () => {
  const editableTargets = [
    { tagName: "TEXTAREA", closest: (s) => (s.includes("textarea") ? {} : null) },
    { tagName: "INPUT", closest: (s) => (s.includes("input") ? {} : null) },
    { tagName: "SELECT" },
    { closest: (s) => (s.includes("[role='textbox']") ? {} : null) },
    { isContentEditable: true },
  ];
  for (const target of editableTargets) {
    assert.equal(leaderShortcutDirection(keyEvent({ altKey: true, key: "ArrowUp", target })), 0);
    assert.equal(leaderShortcutDirection(keyEvent({ altKey: true, key: "ArrowDown", target })), 0);
  }
});

test("leaderShortcutDirection rejects extra meta/ctrl/shift modifiers and preserves j/k and Option+[ / ]", () => {
  // Extra modifiers must not misfire
  assert.equal(leaderShortcutDirection(keyEvent({ altKey: true, metaKey: true, key: "ArrowUp" })), 0);
  assert.equal(leaderShortcutDirection(keyEvent({ altKey: true, ctrlKey: true, key: "ArrowDown" })), 0);
  assert.equal(leaderShortcutDirection(keyEvent({ altKey: true, shiftKey: true, key: "ArrowUp" })), 0);
  assert.equal(leaderShortcutDirection(keyEvent({ altKey: true, key: "ArrowUp", repeat: true })), 0);

  // Preserved Option+[ / Option+]
  assert.equal(leaderShortcutDirection(keyEvent({ altKey: true, code: "BracketLeft" })), -1);
  assert.equal(leaderShortcutDirection(keyEvent({ altKey: true, code: "BracketRight" })), 1);

  // Preserved j / k outside editable inputs
  assert.equal(leaderShortcutDirection(keyEvent({ key: "k" })), -1);
  assert.equal(leaderShortcutDirection(keyEvent({ key: "j" })), 1);
  assert.equal(leaderShortcutDirection(keyEvent({ key: "j", target: { tagName: "TEXTAREA" } })), 0);
});

test("computeLeaderJumpScrollTop aligns tall cards to viewport top with padding and clamps at 0", () => {
  // Tall card already partially scrolled past top (scrollTop=800, cardTop=-320, viewportTop=80)
  assert.equal(computeLeaderJumpScrollTop(800, -320, 80), 388);
  // Card below current viewport (scrollTop=200, cardTop=950, viewportTop=80)
  assert.equal(computeLeaderJumpScrollTop(200, 950, 80), 1058);
  // Card near very top of feed -> clamped to 0, never negative
  assert.equal(computeLeaderJumpScrollTop(0, 84, 80), 0);
  assert.equal(computeLeaderJumpScrollTop(5, 80, 80), 0);
  // Custom topPadding respected
  assert.equal(computeLeaderJumpScrollTop(500, 280, 80, 20), 680);
});

test("auto reply target is the Secretary at the bottom even with a Leader card in view", () => {
  const last = card("last", 65, 100);
  const cards = [last, card("previous", -200, 65)];
  const geometry = feed(cards, 200);
  assert.equal(isFeedAtBottom(geometry), true);
  assert.equal(closestFeedCard(geometry)?.workspaceId, "last");
  assert.equal(visibleAutoReplyCardId(geometry), null);
});

test("auto reply target follows the visible Leader card away from the bottom", () => {
  const cards = [card("a", 10, 60), card("b", 120, 200)];
  const geometry = feed(cards, 0, 600);
  assert.equal(isFeedAtBottom(geometry), false);
  assert.equal(visibleAutoReplyCardId(geometry), "a");
});

test("auto reply target is null away from the bottom when no Leader card is visible", () => {
  const geometry = feed([card("a", 150, 200)], 0, 600);
  assert.equal(isFeedAtBottom(geometry), false);
  assert.equal(visibleAutoReplyCardId(geometry), null);
});

// Viewport 500px (band = min(140, 150) = 140); content 1500px: tall 850px card then a 120px short card at the very end.
const tallThenShort = (fromBottom, viewportHeight = 500) => {
  const scrollHeight = 1500;
  const scrollTop = scrollHeight - viewportHeight - fromBottom;
  const cards = [card("tall", 500 - scrollTop, 1350 - scrollTop), card("short", 1380 - scrollTop, 1500 - scrollTop)];
  return { cards, scrollTop, scrollHeight, viewport: { top: 0, bottom: viewportHeight } };
};

test("near-bottom band picks the short last card instead of the tall one above", () => {
  assert.equal(distanceFromBottom(tallThenShort(40)), 40);
  assert.equal(nearBottomBand(500), 140);
  for (const fromBottom of [0, 20]) assert.equal(visibleAutoReplyCardId(tallThenShort(fromBottom)), null);
  // tall card fills most of the viewport, so closestFeedCard alone would pick it
  assert.equal(closestFeedCard(tallThenShort(100))?.workspaceId, "tall");
  for (const fromBottom of [40, 100]) {
    const geometry = tallThenShort(fromBottom);
    assert.equal(isFeedAtBottom(geometry), false);
    assert.equal(visibleAutoReplyCardId(geometry), "short", `fromBottom=${fromBottom}`);
  }
  // 140px up the short card is at the band edge; past it only the tall one is left
  assert.equal(visibleAutoReplyCardId(tallThenShort(200)), "tall");
});

test("near-bottom band scales with the viewport: a small dock returns to the Secretary sooner", () => {
  assert.equal(nearBottomBand(190), 57);
  assert.equal(nearBottomBand(1000), 140);
  // 190px dock: 80px from the bottom is outside the 57px band, so the closest card wins
  assert.equal(visibleAutoReplyCardId(tallThenShort(80, 190)), closestFeedCard(tallThenShort(80, 190))?.workspaceId);
  assert.equal(visibleAutoReplyCardId(tallThenShort(40, 190)), "short");
  assert.equal(visibleAutoReplyCardId(tallThenShort(20, 190)), null);
  // 900px page: 120px from the bottom still sits inside the (capped) 140px band
  assert.equal(distanceFromBottom(tallThenShort(120, 900)) <= nearBottomBand(900), true);
  assert.equal(visibleAutoReplyCardId(tallThenShort(60, 900)), "short");
});

test("auto reply target stays on the Secretary for a feed shorter than one screen", () => {
  const geometry = feed([card("a", 0, 40)], 0, 80);
  assert.equal(visibleAutoReplyCardId(geometry), null);
});

test("near-bottom band without a visible Leader card resolves to the Secretary", () => {
  const geometry = feed([card("a", -500, -300)], 860, 1000);
  assert.equal(distanceFromBottom(geometry), 40);
  assert.equal(visibleAutoReplyCardId(geometry), null);
});
