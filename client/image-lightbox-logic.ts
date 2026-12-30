export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 8;
export const ZOOM_STEP = 1.25;

export type LightboxImage = { dataUrl: string; caption: string };
export type LightboxState = { images: readonly LightboxImage[]; index: number };

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** Wheel up (negative deltaY) zooms in; one notch is a ZOOM_STEP. */
export function zoomFromWheel(zoom: number, deltaY: number): number {
  if (!deltaY) return zoom;
  return clampZoom(deltaY < 0 ? zoom * ZOOM_STEP : zoom / ZOOM_STEP);
}

export function stepIndex(index: number, count: number, delta: number): number {
  if (count <= 0) return 0;
  return (((index + delta) % count) + count) % count;
}

export type LightboxKeyAction = "close" | "prev" | "next" | "zoomIn" | "zoomOut" | "reset" | null;
export function lightboxKeyAction(key: string): LightboxKeyAction {
  switch (key) {
    case "Escape": return "close";
    case "ArrowLeft": return "prev";
    case "ArrowRight": return "next";
    case "+": case "=": return "zoomIn";
    case "-": case "_": return "zoomOut";
    case "0": return "reset";
    default: return null;
  }
}

export function singleImage(dataUrl: string, caption: string): LightboxState {
  return { images: [{ dataUrl, caption }], index: 0 };
}

/** Gallery of every image currently rendered in a feed, opened at the clicked one. */
export function galleryFromSources(sources: readonly { src: string; alt: string }[], clickedSrc: string): LightboxState {
  const images = sources.filter(({ src }) => src).map(({ src, alt }) => ({ dataUrl: src, caption: alt }));
  const index = images.findIndex(({ dataUrl }) => dataUrl === clickedSrc);
  if (index < 0) return singleImage(clickedSrc, "");
  return { images, index };
}

type PointerPoint = { pointerId: number; clientX: number; clientY: number };

// Browsers can still send click after a captured drag. Remember the entire
// gesture, including excursions that end back at the starting point.
export function createLightboxGesture() {
  let start: PointerPoint | null = null;
  let blocked = false;

  function interrupt() {
    start = null;
    blocked = true;
  }

  function move({ pointerId, clientX, clientY }: PointerPoint) {
    if (!start || start.pointerId !== pointerId) return null;
    const x = clientX - start.clientX;
    const y = clientY - start.clientY;
    if (Math.hypot(x, y) > 6) blocked = true;
    return blocked ? { x, y } : null;
  }

  return {
    down({ pointerId, clientX, clientY }: PointerPoint) {
      if (start && start.pointerId !== pointerId) return interrupt();
      start = { pointerId, clientX, clientY };
      blocked = false;
    },
    move,
    up(point: PointerPoint) {
      if (start?.pointerId !== point.pointerId) return;
      move(point);
      start = null;
    },
    cancel(pointerId: number) {
      if (start?.pointerId === pointerId) interrupt();
    },
    interrupt,
    canClick: () => !blocked && !start,
  };
}
