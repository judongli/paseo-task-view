// OfficeScreen remounts on workspace navigation. Keep only the current session,
// independent of the workspace opened from a desk and of the Secretary pager.
type Position = { fraction: number; y: number };
const positions = new Map<string, Position>();

export function safeOffset(value: number, limit: number) {
  return Number.isFinite(value) && value >= 0 && value <= limit ? value : 0;
}

export function officePosition(hostId?: string) {
  const saved = hostId ? positions.get(hostId) : undefined;
  const current = { fraction: saved?.fraction ?? 0, y: saved?.y ?? 0 };
  let pendingX = current.fraction > 0;
  // Passive layout and native scroll events can reflect a temporary clamp.
  // Keep the cached camera authoritative until confirmation or user input.
  let provisional = false;
  let invalidated = false;
  let pendingY = current.y > 0;
  function save() {
    if (hostId) positions.set(hostId, current);
  }
  return {
    get waiting() { return pendingX; },
    get invalidated() { return invalidated; },
    get provisional() { return provisional; },
    get verticalPending() { return pendingY; },
    canRestore(width: number, span: number, populated: boolean, confirmed: boolean) {
      return width > 0 && (confirmed || (populated && current.fraction <= span / width));
    },
    restore(width: number, span: number, ready: boolean, confirmed = true) {
      if (!pendingX && !provisional) return;
      if (!ready || !(width > 0 && span >= width)) {
        if (provisional) pendingY = current.y > 0;
        return;
      }
      if (!confirmed && current.fraction > span / width) return;
      provisional = !confirmed;
      pendingX = false;
      current.fraction = safeOffset(current.fraction, span / width);
      if (!current.fraction) {
        invalidated = true;
        current.y = 0;
        pendingY = false;
      }
      save();
      return current.fraction;
    },
    observe(fraction: number) {
      if (pendingX || provisional || invalidated) return;
      current.fraction = fraction;
      save();
    },
    move(fraction: number) {
      invalidated = false;
      provisional = false;
      pendingX = false;
      current.fraction = fraction;
      save();
    },
    restoreY(height: number, content: number) {
      if (!pendingY || !(height > 0 && content > 0)) return;
      pendingY = false;
      current.y = safeOffset(current.y, content - height);
      save();
      return current.y;
    },
    scroll(y: number) {
      if (invalidated || pendingY || !Number.isFinite(y)) return;
      current.y = Math.max(0, y);
      save();
    },
  };
}

// The server identifies the arriving guest only. During departure leader is
// null or already the successor, so a departing sprite cannot be revalidated.
type Arrival = { id: string; progress: number };
export const arrivals = new Map<string, Arrival>();

export function resumeArrival(saved: Arrival | undefined, leaderId: string | undefined) {
  if (!saved || saved.id !== leaderId || !(saved.progress >= 0 && saved.progress < 1)) return;
  return saved.progress;
}
