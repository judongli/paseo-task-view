// Pure pixel-art assets and responsive placement math for the secretary's
// pixel thought bubble ("plans / schedule" entry) and narrow dual-panel safety.

export const PLAN_BUBBLE_ART_WIDTH = 24;
export const PLAN_BUBBLE_ART_HEIGHT = 25;

// 24x25 transparent pixel-art thought bubbles:
// - Pixel staircase outline (#43251f)
// - Warm cream paper fill (#fff8e6 default, #fff1c2 hover/focus)
// - Dark green mini schedule/calendar icon (#23533d / #357355 / #82b893), no numbers
// - Two stepped pixel tail dots pointing down-left toward the secretary's head
export const planBubbleArt = {
  normal: {
    uri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAZCAYAAAArK+5dAAAAqElEQVR42mNgwAKcVeX/k4MZCAGYwv//fpKF8VqEYvCPZ+RhJIuwG45Do3KwLVFiyBjFElwWgAwB4aYdk+FsbGJkWYBuICFMlgX//34jClNkgWlxKBjjYxNnAbZIpKoPcFiA7lJc4oPXBzSzgJSkSlw+ILd4ICYnwyx5dW01VTDeAo8Si0gutqleHwwIoKnrkCshmliCHOE09QXVDadpioDlappbQi2zAKCUSybdb0ziAAAAAElFTkSuQmCC",
  },
  hover: {
    uri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAZCAYAAAArK+5dAAAAqElEQVR42mNgwAKcVeX/k4MZCAGYwv9/P5CF8VqEYvDHQ+RhJIuwG45Do3KwLVFiyBjFElwWgAwB4aYdk+FsbGJkWYBuICFMlgX//34jClNkgWlxKBjjYxNnAbZIpKoPcFiA7lJc4oPXBzSzgJSkSlw+ILd4ICYnwyx5dqyOKhhvgUeJRSQX21SvDwYE0NR1yJUQTSxBjnCa+oLqhtM0RcByNc0toZZZAADvLLaYBJEAAAAAAElFTkSuQmCC",
  },
} as const;

export type PlanBubbleHitSlop = {
  top: number;
  right: number;
  bottom: number;
  left: number;
};

export type PlanBubbleLayout = {
  left: number;
  top: number;
  width: number;
  height: number;
  floatAmplitude: number;
  hitSlop: PlanBubbleHitSlop;
  badgeTop: number;
};

export function planBubbleLayout({
  sceneWidth,
  sceneHeight,
  badgeFont,
  narrow,
}: {
  sceneWidth: number;
  sceneHeight: number;
  badgeFont: number;
  narrow: boolean;
}): PlanBubbleLayout {
  // Match the scene's 300x175 pixel coordinate system (1 art px = 1 unit).
  const unit = sceneWidth / 300;
  const width = Math.max(PLAN_BUBBLE_ART_WIDTH, Math.round(PLAN_BUBBLE_ART_WIDTH * unit));
  const height = Math.max(PLAN_BUBBLE_ART_HEIGHT, Math.round(PLAN_BUBBLE_ART_HEIGHT * unit));

  const secLeft = sceneWidth * 0.54;
  const secTop = sceneHeight * 0.2;
  const personW = sceneWidth * 0.21333;
  const personH = sceneHeight * 0.48;

  // NameBadge sits at `bottom: "104%"` above the secretary box.
  const badgePadY = Math.max(2, Math.round(badgeFont * 0.24));
  const badgeHeight = Math.ceil(badgeFont * 1.35) + badgePadY * 2 + 4;
  const badgeTop = secTop - personH * 0.04 - badgeHeight;

  const gap = Math.max(4, Math.round(unit * 2.5));
  // Slight offset to the upper-right of the secretary's head so the two bottom-left
  // tail dots point down toward her head while staying well clear of any standing guest.
  const centerX = secLeft + personW * 0.64;
  const left = Math.round(centerX - width / 2);
  const top = Math.round(badgeTop - gap - height);

  const minTarget = narrow ? 44 : 38;
  const padX = Math.max(6, Math.ceil((minTarget - width) / 2));
  const padTop = Math.max(6, Math.ceil((minTarget - height) / 2));
  // Keep bottom hitSlop strictly above the secretary's nameplate to avoid stealing taps.
  const padBottom = Math.max(2, Math.min(gap - 1, Math.ceil((minTarget - height) / 2)));

  const floatAmplitude = Math.max(2, Math.min(4, Math.round(unit * 1.4)));

  return {
    left,
    top,
    width,
    height,
    floatAmplitude,
    hitSlop: { top: padTop, right: padX, bottom: padBottom, left: padX },
    badgeTop,
  };
}

export type PanelBox = { left: number; top: number; width: number; height: number };

// Safeguard narrow dual-panel vertical stacking on unusually short viewports
// (e.g. landscape phones < 400px tall) so neither panel overlaps the other or clips below the viewport.
export function clampDualPanels(
  boardStyle: PanelBox,
  chatStyle: PanelBox,
  viewportHeight: number,
  narrow: boolean,
  boardOpen: boolean,
  chatOpen: boolean,
): { boardStyle: PanelBox; chatStyle: PanelBox } {
  if (!narrow || !boardOpen || !chatOpen || viewportHeight <= 0) {
    return { boardStyle, chatStyle };
  }
  const bottomLimit = viewportHeight - 3;
  if (chatStyle.top + chatStyle.height <= bottomLimit) {
    return { boardStyle, chatStyle };
  }
  const top = Math.min(boardStyle.top, 45);
  const gap = 4;
  const available = Math.max(120, bottomLimit - top - gap);
  const topH = Math.floor(available / 2);
  const bottomH = available - topH;
  return {
    boardStyle: { ...boardStyle, top, height: topH },
    chatStyle: { ...chatStyle, top: top + topH + gap, height: bottomH },
  };
}
