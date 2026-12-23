// Pure geometry for the "key area" view of a report screenshot.
// All rects are in source-image pixels unless noted.

export interface FocusRect { x: number; y: number; w: number; h: number }
export interface PixelRect { x: number; y: number; w: number; h: number }

export const FOCUS_PADDING_RATIO = 0.15;
export const FOCUS_MIN_PADDING_CSS_PX = 24;
export const FOCUS_MIN_WIDTH_RATIO = 0.35;
/** Screenshots are never magnified beyond this many CSS px per source px. */
export const MAX_CSS_SCALE = 1.25;
/** Without a focus, an image within this aspect ratio of the stage is shown whole (contain). */
export const ASPECT_TOLERANCE = 1.25;
export const DEFAULT_STAGE_CSS_WIDTH = 400;
export const STAGE_MAX_HEIGHT = 360;
export const STAGE_BASE_ASPECT = 1.6;

export interface FocusViewportInput {
  imgW: number;
  imgH: number;
  focus: FocusRect | null | undefined;
  /** stage width / stage height */
  stageAspect: number;
  /** stage width in CSS px; used for the 24px padding and the 1.25x magnification cap. */
  stageCssWidth?: number;
}

const fullImage = (imgW: number, imgH: number): PixelRect => ({ x: 0, y: 0, w: imgW, h: imgH });

/** Clamp a normalised focus rect into the 0-1 square. Returns null if nothing is left. */
export function clampFocus(focus: FocusRect | null | undefined): FocusRect | null {
  if (!focus) return null;
  const { x, y, w, h } = focus;
  if (![x, y, w, h].every(Number.isFinite)) return null;
  const x0 = Math.max(0, Math.min(x, x + w));
  const y0 = Math.max(0, Math.min(y, y + h));
  const x1 = Math.min(1, Math.max(x, x + w));
  const y1 = Math.min(1, Math.max(y, y + h));
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** No focus: whole image if its shape is close to the stage, else a width-filling slice from the top. */
function unfocusedViewport(imgW: number, imgH: number, stageAspect: number): PixelRect {
  const ratio = imgW / imgH / stageAspect;
  if (ratio >= 1 / ASPECT_TOLERANCE) return fullImage(imgW, imgH); // similar, or wider: contain
  return { x: 0, y: 0, w: imgW, h: Math.min(imgH, imgW / stageAspect) };
}

/**
 * Which rect of the original image the stage should show.
 * - invalid / missing focus: whole image, or the top slice of a tall image.
 * - valid focus: padded, stage-shaped, at least 35% of the image width and never magnified past
 *   MAX_CSS_SCALE; clamped into the image (extra room is left as letterbox), and it ALWAYS contains the focus.
 */
export function computeFocusViewport(input: FocusViewportInput): PixelRect {
  const { imgW, imgH } = input;
  const stageAspect = input.stageAspect > 0 && Number.isFinite(input.stageAspect) ? input.stageAspect : STAGE_BASE_ASPECT;
  if (!(imgW > 0 && imgH > 0)) return fullImage(imgW, imgH);
  const focus = clampFocus(input.focus);
  if (!focus) return unfocusedViewport(imgW, imgH, stageAspect);

  const stageCssWidth = Math.max(input.stageCssWidth ?? DEFAULT_STAGE_CSS_WIDTH, 2 * FOCUS_MIN_PADDING_CSS_PX + 1);
  const fw = focus.w * imgW;
  const fh = focus.h * imgH;
  const cx = (focus.x + focus.w / 2) * imgW;
  const cy = (focus.y + focus.h / 2) * imgH;

  // Padding: 15% of focus size per side, at least 24 CSS px at the final scale.
  let w = fw;
  let h = fh;
  for (let i = 0; i < 4; i++) {
    const minPad = (FOCUS_MIN_PADDING_CSS_PX * Math.max(w, h * stageAspect)) / stageCssWidth;
    w = fw + 2 * Math.max(fw * FOCUS_PADDING_RATIO, minPad);
    h = fh + 2 * Math.max(fh * FOCUS_PADDING_RATIO, minPad);
    if (w / h < stageAspect) w = h * stageAspect; // grow to stage aspect, never shrink
    else h = w / stageAspect;
  }
  // Anti-blur: the stricter of 35% of image width and the 1.25x magnification cap.
  const minW = Math.max(imgW * FOCUS_MIN_WIDTH_RATIO, stageCssWidth / MAX_CSS_SCALE);
  if (w < minW) {
    w = minW;
    h = w / stageAspect;
  }

  // Never exceed the image; the unused part of the stage becomes letterbox. Focus stays inside.
  w = Math.min(w, imgW);
  h = Math.min(h, imgH);
  const x = Math.min(Math.max(cx - w / 2, 0), imgW - w);
  const y = Math.min(Math.max(cy - h / 2, 0), imgH - h);
  return { x, y, w, h };
}

/** Stage size for a given available width: aspect 1.6 but never taller than STAGE_MAX_HEIGHT. */
export function stageSizeFor(width: number): { width: number; height: number; aspect: number } {
  const safe = Math.max(width, 1);
  const height = Math.min(STAGE_MAX_HEIGHT, safe / STAGE_BASE_ASPECT);
  return { width: safe, height, aspect: safe / height };
}

export interface StagePlacement { left: number; top: number; width: number; height: number; scale: number }

/**
 * Where to place the full-size image inside the stage so `view` is shown (contain, centred).
 * Scale never exceeds maxScale, so small images are not blown up.
 */
export function placeImage(
  imgW: number, imgH: number, view: PixelRect, stageW: number, stageH: number, maxScale = MAX_CSS_SCALE,
): StagePlacement {
  const scale = Math.min(stageW / view.w, stageH / view.h, maxScale);
  return {
    width: imgW * scale,
    height: imgH * scale,
    left: (stageW - view.w * scale) / 2 - view.x * scale,
    top: (stageH - view.h * scale) / 2 - view.y * scale,
    scale,
  };
}
