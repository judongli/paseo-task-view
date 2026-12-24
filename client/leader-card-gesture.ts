// Pure gesture logic for flipping a Leader card between its message face and its progress map.
// Mirrors prototype/card-swipe-flip.html; kept free of DOM/React so it can be unit tested.

export type CardFace = "msg" | "map";

export const AXIS_RATIO = 1.5;
export const WHEEL_FLIP_PX = 50;
export const WHEEL_GESTURE_GAP_MS = 140;

/** True when the horizontal component clearly dominates the vertical one. */
export function isHorizontalGesture(dx: number, dy: number): boolean {
  return Math.abs(dx) > Math.abs(dy) * AXIS_RATIO;
}

export interface ScrollerMetrics {
  scrollWidth: number;
  clientWidth: number;
  overflowX: string;
}

/**
 * An inner horizontal scroller (wide table, code block) owns the whole gesture whether it can
 * still scroll or is already at its end, so a swipe never flips the card half-way through reading it.
 */
export function isHorizontalScroller(m: ScrollerMetrics): boolean {
  if (m.overflowX === "hidden" || m.overflowX === "visible") return false;
  return m.scrollWidth > m.clientWidth + 1;
}

export function faceForDirection(dx: number): CardFace {
  // Fingers/trackpad moving left reveals the map (to the right of the messages).
  return dx < 0 ? "map" : "msg";
}

export interface WheelState {
  axis: "x" | "y";
  acc: number;
  fired: boolean;
  owned: boolean;
  last: number;
}

export interface WheelInput {
  deltaX: number;
  deltaY: number;
  now: number;
  /** Evaluated only at the start of a gesture. */
  innerOwns: () => boolean;
}

export type WheelAction = "ignore" | "swallow" | "flip-map" | "flip-msg";

/** Advance the trackpad state machine by one wheel event (does not mutate `prev`). */
export function wheelStep(
  prev: WheelState | null,
  input: WheelInput,
  face: CardFace,
): { state: WheelState; action: WheelAction } {
  const fresh = !prev || input.now - prev.last > WHEEL_GESTURE_GAP_MS;
  let state: WheelState;
  if (fresh) {
    const axis = isHorizontalGesture(input.deltaX, input.deltaY) ? "x" : "y";
    state = { axis, acc: 0, fired: false, owned: axis === "x" ? input.innerOwns() : false, last: input.now };
  } else {
    state = { ...prev!, last: input.now };
  }
  if (state.axis !== "x" || state.owned) return { state, action: "ignore" };
  // The gesture is ours: always swallow so the browser does not navigate back/forward.
  if (state.fired) return { state, action: "swallow" };
  const acc = state.acc + input.deltaX;
  const want = faceForDirection(-acc);
  if (Math.abs(acc) >= WHEEL_FLIP_PX && want !== face) {
    return { state: { ...state, acc, fired: true }, action: want === "map" ? "flip-map" : "flip-msg" };
  }
  return { state: { ...state, acc }, action: "swallow" };
}
