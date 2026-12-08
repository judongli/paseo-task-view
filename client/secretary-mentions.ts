import type { MentionableLeader } from "../shared/secretary-contracts";

export function filterLeaderMentions(
  leaders: readonly MentionableLeader[],
  query: string,
  currentWorkspaceId: string | null,
): MentionableLeader[] {
  const keyword = query.trim().toLowerCase();
  const matches = leaders.filter((leader) => leader.workspaceTitle.toLowerCase().includes(keyword));
  const currentIndex = matches.findIndex((leader) => leader.workspaceId === currentWorkspaceId);
  if (currentIndex <= 0) return matches;
  return [matches[currentIndex], ...matches.slice(0, currentIndex), ...matches.slice(currentIndex + 1)];
}
