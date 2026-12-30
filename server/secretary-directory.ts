import type { PaseoAgent, PaseoApi, PaseoWorkspace } from "@getpaseo/client";
import {
  isActiveTaskBucket, readTaskBucketFromMetadata, SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE,
} from "../shared/secretary-contracts";

const PAGE_SIZE = 200;
export const TASK_PARENT_META_KEY = "paseo.taskParentWorkspaceId";

async function listAllEntries<Entry>(
  loadPage: (cursor?: string) => Promise<{
    entries: Entry[];
    pageInfo?: { hasMore: boolean; nextCursor: string | null };
  }>,
  getId: (entry: Entry) => string,
  checkDeadline?: () => void,
): Promise<Entry[]> {
  const entries = new Map<string, Entry>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    checkDeadline?.();
    const page = await loadPage(cursor);
    checkDeadline?.();
    for (const entry of page.entries) entries.set(getId(entry), entry);
    if (!page.pageInfo?.hasMore) break;
    const next = page.pageInfo.nextCursor;
    if (!next || seen.has(next)) throw new Error("Paseo returned an incomplete directory page.");
    cursor = next;
    seen.add(cursor);
  } while (cursor);
  return [...entries.values()];
}

export function listSecretaryWorkspaces(paseo: PaseoApi, checkDeadline?: () => void): Promise<PaseoWorkspace[]> {
  return listAllEntries(
    (cursor) => paseo.workspaces.list({
      // Activity or running/idle changes must not move a task across page boundaries.
      sort: [{ key: "project_id", direction: "asc" }],
      page: { limit: PAGE_SIZE, cursor },
    }),
    (workspace) => workspace.id,
    checkDeadline,
  );
}

export async function listSecretaryAgents(paseo: PaseoApi): Promise<PaseoAgent[]> {
  const entries = await listAllEntries(
    (cursor) => paseo.agents.list({ page: { limit: PAGE_SIZE, cursor } }),
    ({ agent }) => agent.id,
  );
  return entries.map(({ agent }) => agent);
}

export function isSecretaryLeader(agent: PaseoAgent): boolean {
  return Boolean(agent.workspaceId && !agent.internal && !agent.background &&
    !agent.labels?.["paseo.parent-agent-id"] && agent.labels?.[SECRETARY_ROLE_LABEL] !== SECRETARY_ROLE_VALUE);
}

export function selectSecretaryLeaders(agents: readonly PaseoAgent[]): Map<string, PaseoAgent> {
  const leaders = new Map<string, PaseoAgent>();
  for (const agent of agents) {
    if (!agent.workspaceId || !isSecretaryLeader(agent)) continue;
    const current = leaders.get(agent.workspaceId);
    if (!current || (agent.updatedAt ?? "") > (current.updatedAt ?? "")) {
      leaders.set(agent.workspaceId, agent);
    }
  }
  return leaders;
}

export function readTaskParentWorkspaceId(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const value = (metadata as Record<string, unknown>)[TASK_PARENT_META_KEY];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function isSecretaryRootWorkspace(workspace: PaseoWorkspace): boolean {
  return !workspace.background && !workspace.parentWorkspaceId && !readTaskParentWorkspaceId(workspace.metadata);
}

export function isActiveSecretaryWorkspace(workspace: PaseoWorkspace): boolean {
  const inactive = (value: unknown) => value === "paused" || value === "completed";
  // "autonomous" is an active bucket: it only changes grouping, never visibility. Legacy "priority" reads as active.
  return isSecretaryRootWorkspace(workspace) &&
    isActiveTaskBucket(readTaskBucketFromMetadata(workspace.metadata)) && !inactive(workspace.status);
}
