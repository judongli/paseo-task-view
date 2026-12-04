export const TASK_PARENT_META_KEY = "paseo.taskParentWorkspaceId";

export interface TaskWorkspaceRecord {
  readonly id: string;
  readonly projectId: string;
  readonly projectDisplayName: string;
  readonly directory: string | null;
  readonly branch: string | null;
  readonly title: string | null;
  readonly name: string | null;
  readonly background: boolean;
  readonly parentWorkspaceId: string | null;
  readonly metadata: Readonly<Record<string, unknown>> | null | undefined;
  readonly additions: number;
  readonly deletions: number;
}

export interface TaskAgentRecord {
  readonly id: string;
  readonly workspaceId: string | null;
  readonly parentAgentId: string | null;
}

export function readTaskParentId(
  metadata: Readonly<Record<string, unknown>> | null | undefined,
): string | null {
  if (!metadata) return null;
  const value = metadata[TASK_PARENT_META_KEY];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function resolveParentWorkspaceId(ws: TaskWorkspaceRecord): string | null {
  return readTaskParentId(ws.metadata) ?? ws.parentWorkspaceId ?? null;
}

export interface TaskBranchOption {
  readonly workspaceId: string;
  readonly isHost: boolean;
  readonly isRoot: boolean;
  readonly shortLabel: string;
  readonly menuTitle: string;
  readonly branch: string | null;
  readonly projectDisplayName: string;
  readonly additions: number;
  readonly deletions: number;
}

function formatShortLabel(ws: TaskWorkspaceRecord, hostProjectId: string | null): string {
  const branch = ws.branch?.trim();
  const project = ws.projectDisplayName.trim();
  const title = ws.title?.trim() || ws.name?.trim();
  if (hostProjectId && ws.projectId === hostProjectId) {
    return branch || title || project || ws.id;
  }
  if (branch && project) {
    return `${project} · ${branch}`;
  }
  return project || branch || title || ws.id;
}

/**
 * Single source of truth for which workspaces/branches belong to a task.
 * Merges:
 *  1) explicit `metadata["paseo.taskParentWorkspaceId"]`
 *  2) native `workspace.parentWorkspaceId`
 *  3) native `agent.parentAgentId` chain
 */
export function collectTaskBranches(input: {
  hostWorkspaceId: string;
  workspaces: readonly TaskWorkspaceRecord[];
  agents: readonly TaskAgentRecord[];
}): TaskBranchOption[] {
  const { hostWorkspaceId, workspaces, agents } = input;
  const wsById = new Map(workspaces.map((w) => [w.id, w]));
  const hostWs = wsById.get(hostWorkspaceId);
  if (!hostWs) return [];

  const agentById = new Map(agents.map((a) => [a.id, a]));
  const familyWsIds = new Set<string>([hostWorkspaceId]);
  const familyAgentIds = new Set<string>();

  // 1) Walk up workspace parent pointers to find the task root
  let rootWorkspaceId = hostWorkspaceId;
  const upGuard = new Set<string>([hostWorkspaceId]);
  while (true) {
    const cur = wsById.get(rootWorkspaceId);
    const parentId = cur ? resolveParentWorkspaceId(cur) : null;
    if (!parentId || upGuard.has(parentId) || !wsById.has(parentId)) break;
    upGuard.add(parentId);
    rootWorkspaceId = parentId;
    familyWsIds.add(parentId);
  }

  // 2) Walk up agent lineage from any workspace in the chain
  for (const agent of agents) {
    if (!agent.workspaceId || !familyWsIds.has(agent.workspaceId)) continue;
    familyAgentIds.add(agent.id);
    let cur = agent.parentAgentId;
    const guard = new Set<string>();
    while (cur && !guard.has(cur) && agentById.has(cur)) {
      guard.add(cur);
      familyAgentIds.add(cur);
      const parent = agentById.get(cur);
      if (parent?.workspaceId && wsById.has(parent.workspaceId)) {
        familyWsIds.add(parent.workspaceId);
      }
      cur = parent?.parentAgentId ?? null;
    }
  }

  // 3) BFS downwards across workspaces and agents
  let changed = true;
  while (changed) {
    changed = false;
    for (const agent of agents) {
      if (agent.parentAgentId && familyAgentIds.has(agent.parentAgentId) && !familyAgentIds.has(agent.id)) {
        familyAgentIds.add(agent.id);
        if (agent.workspaceId && wsById.has(agent.workspaceId)) {
          familyWsIds.add(agent.workspaceId);
        }
        changed = true;
      }
    }
    for (const ws of workspaces) {
      const parentId = resolveParentWorkspaceId(ws);
      if (parentId && familyWsIds.has(parentId) && !familyWsIds.has(ws.id)) {
        familyWsIds.add(ws.id);
        changed = true;
      }
    }
  }

  const members = [...familyWsIds]
    .map((id) => wsById.get(id))
    .filter((ws): ws is TaskWorkspaceRecord => Boolean(ws && (!ws.background || ws.id === hostWorkspaceId)))
    .sort((a, b) => {
      if (a.id === hostWorkspaceId) return -1;
      if (b.id === hostWorkspaceId) return 1;
      if (a.id === rootWorkspaceId) return -1;
      if (b.id === rootWorkspaceId) return 1;
      return formatShortLabel(a, hostWs.projectId).localeCompare(
        formatShortLabel(b, hostWs.projectId),
      );
    });

  return members.map((ws) => {
    const shortLabel = formatShortLabel(ws, hostWs.projectId);
    const hasDiff = ws.additions > 0 || ws.deletions > 0;
    const diffSuffix = hasDiff ? ` (+${ws.additions} -${ws.deletions})` : "";
    const hostSuffix = ws.id === hostWorkspaceId ? " · 当前" : "";
    return {
      workspaceId: ws.id,
      isHost: ws.id === hostWorkspaceId,
      isRoot: ws.id === rootWorkspaceId,
      shortLabel,
      menuTitle: `${shortLabel}${hostSuffix}${diffSuffix}`,
      branch: ws.branch,
      projectDisplayName: ws.projectDisplayName,
      additions: ws.additions,
      deletions: ws.deletions,
    };
  });
}
