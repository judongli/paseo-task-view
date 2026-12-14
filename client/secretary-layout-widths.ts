export type Widths = { left: number; right: number };
export type Side = keyof Widths;
export type LayoutOptions = {
  width: number;
  showLeft: boolean;
  showRight: boolean;
  memoWidth: number;
};

export const DEFAULT_WIDTHS: Widths = { left: 264, right: 356 };
const MIN: Widths = { left: 200, right: 280 };
const MAX: Widths = { left: 640, right: 960 };
const MIN_CHAT = 320;

function bound(side: Side, value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(MIN[side], Math.min(MAX[side], Math.round(value)))
    : DEFAULT_WIDTHS[side];
}

function normalize(value: Partial<Widths> | null): Widths {
  return { left: bound("left", value?.left), right: bound("right", value?.right) };
}

export function parseWidths(value: string | null): Widths {
  try {
    return normalize(value ? JSON.parse(value) : null);
  } catch {
    return { ...DEFAULT_WIDTHS };
  }
}

export function serializeWidths(widths: Widths): string {
  return JSON.stringify(normalize(widths));
}

export function resetSide(preferred: Widths, side: Side): Widths {
  return { ...preferred, [side]: DEFAULT_WIDTHS[side] };
}

function available(width: number) {
  return Number.isFinite(width) ? Math.max(0, Math.floor(width) - MIN_CHAT) : 0;
}

// Keep the saved preference separate from the transient editor and viewport constraints.
export function fitWidths(preferred: Widths, options: LayoutOptions): Widths {
  const { width, showLeft, showRight, memoWidth } = options;
  const budget = available(width);
  const minLeft = showLeft ? MIN.left : 0;
  const minRight = showRight ? MIN.right : 0;
  if (budget < minLeft + minRight) {
    const left = Math.round(budget * minLeft / (minLeft + minRight));
    return { left, right: budget - left };
  }

  const floorLeft = showLeft ? Math.min(bound("left", memoWidth), budget - minRight) : 0;
  const left = showLeft ? Math.max(floorLeft, bound("left", preferred.left)) : 0;
  const right = showRight ? bound("right", preferred.right) : 0;
  if (left + right <= budget) return { left, right };

  // Shrink only the space above each minimum, rounding once so the total never overflows.
  const spare = budget - floorLeft - minRight;
  const extra = left - floorLeft + right - minRight;
  const fittedLeft = floorLeft + Math.round(spare * (left - floorLeft) / extra);
  return { left: fittedLeft, right: budget - fittedLeft };
}

export function resizeSide(preferred: Widths, side: Side, requested: number, options: LayoutOptions): Widths {
  if (!Number.isFinite(requested) || !(side === "left" ? options.showLeft : options.showRight)) {
    return preferred;
  }
  const current = fitWidths(preferred, options);
  const other = side === "left" ? "right" : "left";
  const limit = available(options.width) - current[other];
  const minimum = side === "left" ? bound("left", options.memoWidth) : MIN.right;
  const next = Math.min(limit, Math.max(minimum, bound(side, requested)));
  if (next === current[side] || next < MIN[side]) return preferred;

  // Anchor the opposite divider even when both preferences were constrained.
  // Never save an automatic memo expansion or overwrite a hidden pane.
  const result = { ...preferred, [side]: next };
  if (current[other] >= MIN[other] && current[other] < preferred[other]) {
    result[other] = current[other];
  }
  return result;
}
