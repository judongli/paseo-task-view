import type { OfficeTeam } from "../shared/office-teams";

export const spriteCount = 50;

export function deskMembers(team: OfficeTeam) {
  const members = [{ id: team.id, active: team.active }];
  const seated = new Set([team.id]);
  for (const { id, active, unavailable } of team.workers) {
    if (unavailable || seated.has(id)) continue;
    seated.add(id);
    members.push({ id, active });
  }
  return members;
}

function preferredSprite(id: string) {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619) >>> 0;
  return hash % spriteCount;
}

// Reserve returning members before seating newcomers. Sorting makes collisions
// deterministic even when team order or a worker's activity changes.
export function assignCast(teams: readonly OfficeTeam[], previous?: ReadonlyMap<string, number>) {
  const ids = [...new Set(teams.flatMap(team => deskMembers(team).map(member => member.id)))].sort();
  const cast = new Map<string, number>();
  const taken = new Set<number>();
  const capacity = Math.max(spriteCount, ids.length);
  for (const id of ids) {
    const index = previous?.get(id);
    if (index !== undefined && index < capacity && !taken.has(index)) {
      cast.set(id, index);
      taken.add(index);
    }
  }

  // Fill base sprites before introducing accessories. A returning member
  // whose accessory slot disappeared can still keep the same face.
  let overflow = spriteCount;
  for (const id of ids) {
    if (cast.has(id)) continue;
    let index = (previous?.get(id) ?? preferredSprite(id)) % spriteCount;
    let attempts = 0;
    while (taken.has(index) && attempts < spriteCount) {
      index = (index + 1) % spriteCount;
      attempts++;
    }
    if (attempts === spriteCount) {
      while (taken.has(overflow)) overflow++;
      index = overflow++;
    }
    cast.set(id, index);
    taken.add(index);
  }
  return cast;
}
