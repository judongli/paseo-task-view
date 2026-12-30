import { isHorizontalGesture } from "./leader-card-gesture";

export type DragAxis = "pending" | "page" | "pass";

export function dragAxis(axis: DragAxis, dx: number, dy: number): DragAxis {
  if (axis !== "pending" || Math.max(Math.abs(dx), Math.abs(dy)) < 8) return axis;
  return isHorizontalGesture(dx, dy) ? "page" : "pass";
}

export function clampOffset(x: number, width: number) {
  return Math.max(0, Math.min(x, width));
}

export function wheelDelta(dx: number, dy: number, owned: boolean) {
  return !owned && isHorizontalGesture(dx, dy) ? dx : 0;
}

export function paneVisibility(x: number, width: number) {
  return { chat: !width || x < width, room: width > 0 && x > 0 };
}
