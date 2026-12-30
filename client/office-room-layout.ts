// Coordinates in the 960 × 540 reference frame.
export const desks = [
  { x: 297, bottom: 136, plaque: 249 },
  { x: 683, bottom: 136, plaque: 249 },
  { x: 295, bottom: 373, plaque: 483 },
  { x: 677, bottom: 373, plaque: 483 },
] as const;

function undocked(width: number, windowWidth: number) {
  // The host exposes no dock flag. A docked sidebar reserves at least 200px.
  return width > 480 && windowWidth >= width && windowWidth - width < 200;
}

function roomScale(width: number, compact: boolean) {
  if (!compact) return width >= 850 ? width / 960 : Math.max(0.94, width / 390);
  // Interpolate between the phone, the reduced single-column view and the
  // two-column view. Keep body text at 12px until the desktop scale catches up.
  const middle = (662 / 390) * 0.75;
  if (width <= 662) return middle + (480 / 390 - middle) * (662 - width) / (662 - 480);
  if (width < 850) return 1 + (middle - 1) * (850 - width) / (850 - 662);
  return Math.max(1, width / 960 * 0.75);
}

// Two columns form a zone, with a shared backdrop and a cat in the aisle.
export function roomFrames(width: number, count: number, windowWidth = 0) {
  const compact = undocked(width, windowWidth);
  const scale = roomScale(width, compact);
  const wide = compact ? width >= 780 * scale : width >= 850;
  // Restore the outer 100/80px of scenery only as space becomes available.
  const reveal = compact ? Math.min(1, Math.max(0, (width - 850) / (960 - 850))) : Number(wide);
  const columns = wide && count === 2 ? 2 : Math.ceil(count / 2);
  const frames = [];
  let edge = 0;
  for (let i = 0; width > 0 && i < columns; i++) {
    const flip = i % 4 >= 2;
    const wing = (i % 2) ^ Number(flip);
    const first = i === 0, last = i === columns - 1;
    const margin = Math.max(100, 295 - width / scale / 2);
    const from = first ? margin * (1 - reveal) : 100;
    const to = last ? (wide ? 880 + 80 * reveal : 980 - margin) : 880;
    const start = i % 2 ? 490 : from;
    const end = i % 2 ? to : last && !wide ? 590 - margin : 490;
    const origin = compact && columns === 1 ? desks[0].x - (end-start)/2 : flip ? 980 - end : start;
    const slots = [wing, wing + 2];
    const indices = wide && i < 2 ? [i, i + 2] : [2*i, 2*i+1];
    const seats = indices.flatMap((index, j) => index < count ? [{ index, slot: slots[j] }] : []);
    const height = (count === 2 ? (wide ? 274 : 612) : 540) * scale;
    frames.push({ left: edge * scale, width: (end-start)*scale, height, origin, scale, flip, seats });
    edge += end-start;
  }
  return frames;
}

export function roomLayout(width: number, count: number, windowWidth = 0) {
  const frames = roomFrames(width, count, windowWidth);
  const last = frames.at(-1);
  const span = last ? last.left + last.width : 0;
  const offset = Math.max(0, width-span)/2;
  const compact = undocked(width, windowWidth);
  const zones = frames.filter((_, i) => i%2 === 0).map((first, index) => {
    const second = frames[2*index+1];
    const solo = !second && first.seats.length === 1;
    // An isolated column has no aisle. Give the cat its own spot on the floor.
    const single = frames.length === 1;
    const catX = offset + first.left + (second ? first.width : single || solo ? first.width/2 : 0);
    const catY = solo ? 390 : single ? 567 : count === 2 ? 235 : 329;
    const before = compact && index === 0 ? offset : 0;
    const after = compact && (second ?? first) === last ? offset : 0;
    return { first, second, catX, catY, before, after, span: first.width + (second?.width ?? 0) };
  });
  return { frames, zones, width: Math.max(width, span), compact };
}

export function progressLines(team: { previous: string; current: string; acceptance: string; next: string }) {
  return [
    ["上一步", team.previous.trim() || "—"],
    ["当前", team.current.trim() || "待更新"],
    ["验收", team.acceptance.trim() || "待明确"],
    ["下一步", team.next.trim() || "—"],
  ];
}
