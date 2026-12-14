import { summarizePlanProgress, type Delivery, type PlanNodeStatus } from "../shared/plan-contracts";

export const LANE_GAP = 12;
export const TRACK_PADDING = 8;
const MIN_LANE_WIDTH = 304;

export function laneWidthFor(panelWidth: number, visibleCount: number): number {
  if (visibleCount < 1 || !Number.isFinite(panelWidth)) return MIN_LANE_WIDTH;
  const available = panelWidth - 2 * TRACK_PADDING - (visibleCount - 1) * LANE_GAP;
  return Math.max(MIN_LANE_WIDTH, available / visibleCount);
}

function sectionPriority(status: PlanNodeStatus) {
  if (status === "pending_review") return 0;
  if (status === "done") return 2;
  return 1;
}

function describeDeliveries(deliveries: readonly Delivery[]) {
  const titles = new Map(deliveries.map(({ id, title }) => [id, title]));
  return deliveries.map((delivery) => {
    const progress = summarizePlanProgress(delivery.nodes);
    let status: PlanNodeStatus = delivery.nodes.find((node) => node.role === "goal")?.status ?? "planned";
    // Only the goal can make a delivery reviewable or complete.
    if (status !== "pending_review" && status !== "done") {
      if (progress.failed) status = "failed";
      else if (progress.needsReverify) status = "needs_reverify";
      else if (progress.inProgress) status = "in_progress";
    }
    return {
      delivery,
      status,
      parentTitle: delivery.parentDeliveryId ? titles.get(delivery.parentDeliveryId) ?? null : null,
      done: progress.done,
      total: progress.total,
    };
  });
}

export function deliverySections(deliveries: readonly Delivery[]) {
  return describeDeliveries(deliveries).sort((a, b) =>
    sectionPriority(a.status) - sectionPriority(b.status) ||
    Date.parse(b.delivery.createdAt) - Date.parse(a.delivery.createdAt)
  );
}

export interface DeliveryTrack {
  id: string;
  sections: ReturnType<typeof deliverySections>;
}

export function deliveryTracks(deliveries: readonly Delivery[]): {
  active: DeliveryTrack[];
  history: DeliveryTrack[];
} {
  const sections = describeDeliveries(deliveries);
  type Section = typeof sections[number];
  const byId = new Map(sections.map((section) => [section.delivery.id, section]));
  const continuation = new Map<Section, Section>();
  const created = (section: Section) => Date.parse(section.delivery.createdAt);

  // Only the earliest direct child continues a column. Other children start
  // columns with a parent label, independent of their current review status.
  for (const section of sections) {
    const parentId = section.delivery.parentDeliveryId;
    const parent = parentId && byId.get(parentId);
    if (!parent || parent === section) {
      section.parentTitle = null;
      continue;
    }
    const first = continuation.get(parent);
    if (!first || created(section) < created(first)) continuation.set(parent, section);
  }

  const children = new Set(continuation.values());
  const visited = new Set<Section>();
  const tracks: DeliveryTrack[] = [];
  const appendTrack = (root: Section) => {
    const track: DeliveryTrack = { id: root.delivery.id, sections: [] };
    let current: Section | undefined = root;
    while (current && !visited.has(current)) {
      visited.add(current);
      track.sections.push(current);
      current = continuation.get(current);
    }
    tracks.push(track);
  };
  for (const section of sections) {
    if (!children.has(section)) appendTrack(section);
  }
  // With at most one predecessor and successor, only isolated cycles remain.
  // Open each at its oldest member without changing the stored links.
  if (visited.size !== sections.length) {
    const cycles = sections.filter((section) => !visited.has(section)).sort((a, b) => created(a) - created(b));
    for (const section of cycles) {
      if (visited.has(section)) continue;
      section.parentTitle = null;
      appendTrack(section);
    }
  }

  const pending: DeliveryTrack[] = [];
  const open: DeliveryTrack[] = [];
  const history: DeliveryTrack[] = [];
  for (const track of tracks) {
    if (track.sections.every(({ status }) => status === "done")) history.push(track);
    else if (track.sections.some(({ status }) => status === "pending_review")) pending.push(track);
    else open.push(track);
  }
  const newestRootFirst = (a: DeliveryTrack, b: DeliveryTrack) => created(b.sections[0]) - created(a.sections[0]);
  return {
    active: [...pending.sort(newestRootFirst), ...open.sort(newestRootFirst)],
    history: history.sort(newestRootFirst),
  };
}

// Completing a continuation can return the same root to history. Include the
// chain membership so reopening that root never restores an old shelf state.
export function historyKeyFor(tracks: readonly DeliveryTrack[]): string {
  return JSON.stringify(tracks.map(({ sections }) => sections.map(({ delivery }) => delivery.id)));
}

// A fresh review and a newly accepted delivery must each use their own default.
export function expansionKey({ delivery, status }: ReturnType<typeof deliverySections>[number]): string {
  const revision = status === "pending_review" ? delivery.nodes.find((node) => node.role === "goal")?.reviewId : null;
  return JSON.stringify([delivery.id, sectionPriority(status), revision]);
}

export function isDeliveryExpanded(status: PlanNodeStatus, override?: boolean): boolean {
  return override ?? status !== "done";
}

export function nextReviewAnchor(
  sections: ReturnType<typeof deliverySections>,
  previousId?: string | null,
): string | null {
  const pending = sections.filter(({ status }) => status === "pending_review");
  if (!pending.length) return null;
  const previous = pending.findIndex(({ delivery }) => delivery.id === previousId);
  return pending[(previous + 1) % pending.length].delivery.id;
}
