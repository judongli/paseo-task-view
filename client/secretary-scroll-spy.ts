export type FeedBounds = { top: number; bottom: number };
export type FeedCard = FeedBounds & { workspaceId: string };
export type FeedGeometry = {
  cards: readonly FeedCard[];
  viewport: FeedBounds;
  scrollTop: number;
  scrollHeight: number;
};

const TOP_THRESHOLD = 16;
const BOTTOM_THRESHOLD = 24;

export function isFeedAtBottom({ viewport, scrollTop, scrollHeight }: Omit<FeedGeometry, "cards">): boolean {
  const height = viewport.bottom - viewport.top;
  if (height <= 0) return false;
  const range = scrollHeight - height;
  if (range <= 0) return true;

  // Clamp overscroll before comparing distances when both edge zones overlap.
  const fromTop = Math.max(0, Math.min(scrollTop, range));
  const fromBottom = range - fromTop;
  return fromBottom <= BOTTOM_THRESHOLD && (fromTop > TOP_THRESHOLD || fromBottom <= fromTop);
}

export function closestFeedCard(geometry: FeedGeometry): FeedCard | null {
  const { cards, viewport, scrollTop } = geometry;
  const atBottom = isFeedAtBottom(geometry);
  const atTop = !atBottom && scrollTop <= TOP_THRESHOLD;
  const center = (viewport.top + viewport.bottom) / 2;
  let best: FeedCard | null = null;
  let bestScore = -Infinity;
  let bestDistance = Infinity;

  // Cards are already in viewport coordinates on both web and native.
  for (const card of cards) {
    const top = Math.max(card.top, viewport.top);
    const bottom = Math.min(card.bottom, viewport.bottom);
    const visible = bottom - top;
    if (!(visible > 0)) continue;
    const score = atBottom ? card.bottom : atTop ? -card.top : visible;
    const distance = Math.abs((top + bottom) / 2 - center);
    if (score > bestScore || (score === bestScore && distance < bestDistance)) {
      best = card;
      bestScore = score;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Width of the "near-bottom transition band" (px above the bottom edge). Just outside the
 * bottom zone the card lowest on screen wins, so a short last card under a tall one is still
 * selectable after scrolling up only a little.
 */
export const NEAR_BOTTOM_THRESHOLD = 140;
/** The band never exceeds this share of the viewport, so a small dock does not live inside it. */
export const NEAR_BOTTOM_VIEWPORT_RATIO = 0.3;

export function nearBottomBand(viewportHeight: number): number {
  return Math.min(NEAR_BOTTOM_THRESHOLD, viewportHeight * NEAR_BOTTOM_VIEWPORT_RATIO);
}

export function distanceFromBottom({ viewport, scrollTop, scrollHeight }: Omit<FeedGeometry, "cards">): number {
  const range = scrollHeight - (viewport.bottom - viewport.top);
  if (range <= 0) return 0;
  return range - Math.max(0, Math.min(scrollTop, range));
}

function lowestVisibleFeedCard({ cards, viewport }: FeedGeometry): FeedCard | null {
  const center = (viewport.top + viewport.bottom) / 2;
  let best: FeedCard | null = null;
  let bestDistance = Infinity;
  for (const card of cards) {
    const top = Math.max(card.top, viewport.top);
    const bottom = Math.min(card.bottom, viewport.bottom);
    if (!(bottom - top > 0)) continue;
    const distance = Math.abs((top + bottom) / 2 - center);
    if (!best || card.bottom > best.bottom || (card.bottom === best.bottom && distance < bestDistance)) {
      best = card;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Leader card the composer should auto-@.
 *  - bottom zone: the Secretary (the user is most likely continuing that chat)
 *  - near-bottom band: the lowest visible card
 *  - elsewhere: the card closest to the reading position
 */
export function visibleAutoReplyCardId(geometry: FeedGeometry): string | null {
  if (isFeedAtBottom(geometry)) return null;
  const nearBottom =
    distanceFromBottom(geometry) <= nearBottomBand(geometry.viewport.bottom - geometry.viewport.top) && geometry.scrollTop > TOP_THRESHOLD;
  const card = nearBottom ? lowestVisibleFeedCard(geometry) : closestFeedCard(geometry);
  return card?.workspaceId ?? null;
}

export type FeedKeyboardTarget = {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
};

export type FeedKeyboardEvent = {
  key: string;
  code: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  repeat?: boolean;
  target?: FeedKeyboardTarget | null;
  preventDefault: () => void;
  stopPropagation: () => void;
};

export function isEditableKeyboardTarget(target?: FeedKeyboardTarget | null): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  if (target.closest?.("input,textarea,select,[role='textbox']")) return true;
  const tag = target.tagName?.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select";
}

export function isSecretaryComposerTarget(target?: FeedKeyboardTarget | null): boolean {
  return Boolean(target?.closest?.('[data-secretary-composer="true"]'));
}

export function leaderShortcutDirection(event: FeedKeyboardEvent): -1 | 0 | 1 {
  if (event.defaultPrevented || event.isComposing || event.repeat) return 0;
  // ⌥[ / ⌥]
  if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
    if (event.code === "BracketLeft") return -1;
    if (event.code === "BracketRight") return 1;
  }
  const editable = isEditableKeyboardTarget(event.target);
  const inComposer = isSecretaryComposerTarget(event.target);
  // ⌥↑ / ⌥↓ — allowed outside editable inputs AND inside the bottom Secretary composer;
  // strictly yields inside other editors (Todo/Notes Markdown editors, search inputs, etc.)
  if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && (!editable || inComposer)) {
    if (event.key === "ArrowUp") return -1;
    if (event.key === "ArrowDown") return 1;
  }
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || editable) return 0;
  return event.key === "k" ? -1 : event.key === "j" ? 1 : 0;
}

export function computeLeaderJumpScrollTop(
  scrollTop: number,
  cardTop: number,
  viewportTop: number,
  topPadding = 12,
): number {
  return Math.max(0, scrollTop + (cardTop - viewportTop) - topPadding);
}
