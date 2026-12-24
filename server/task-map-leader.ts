import type { PaseoApi, PaseoWorkspace } from "@getpaseo/client";
import {
  readTaskMapMetadata,
  TASK_MAP_META_KEY,
  type TaskMapMetadata,
} from "../shared/task-map-contracts";
import {
  listSecretaryAgents,
  listSecretaryWorkspaces,
  readTaskParentWorkspaceId,
  selectSecretaryLeaders,
} from "./secretary-directory";

/** Same sub-workspace exclusion the Leader open hook uses. */
export function isLeaderWorkspace(workspace: PaseoWorkspace | null | undefined): boolean {
  return !workspace || !(workspace.parentWorkspaceId || readTaskParentWorkspaceId(workspace.metadata));
}

export interface TaskMapAgentFacts {
  id: string;
  workspaceId: string | null;
  background: boolean;
  parentAgentId: string | null;
  metadata?: unknown;
}

/**
 * The metadata patch that makes an agent's task-map key correct, or null when it already is.
 * Leaders get `{ agentId, workspaceId }`; any other agent holding a stale key gets `null` (remove).
 */
export function taskMapMetadataPatch(
  agent: TaskMapAgentFacts,
  workspace: PaseoWorkspace | null | undefined,
  isLeader: boolean,
): Record<string, TaskMapMetadata | null> | null {
  const current = readTaskMapMetadata(agent.metadata);
  const hasKey = Boolean(agent.metadata && typeof agent.metadata === "object" && TASK_MAP_META_KEY in agent.metadata);
  if (isLeader && agent.workspaceId && isLeaderWorkspace(workspace)) {
    const next = { agentId: agent.id, workspaceId: agent.workspaceId };
    if (current && current.agentId === next.agentId && current.workspaceId === next.workspaceId) return null;
    return { [TASK_MAP_META_KEY]: next };
  }
  return hasKey ? { [TASK_MAP_META_KEY]: null } : null;
}

/** A new top-level foreground agent in a task root workspace. Labels are not in hook payloads. */
export function looksLikeLeader(agent: TaskMapAgentFacts): boolean {
  return Boolean(agent.workspaceId) && !agent.background && !agent.parentAgentId;
}

export async function syncTaskMapMetadata(paseo: PaseoApi, agent: TaskMapAgentFacts): Promise<boolean> {
  const workspace = agent.workspaceId
    ? await paseo.workspaces.ref(agent.workspaceId).refresh().catch(() => null)
    : null;
  const patch = taskMapMetadataPatch(agent, workspace, looksLikeLeader(agent));
  if (!patch) return false;
  await paseo.agents.ref(agent.id).setMetadata(patch);
  return true;
}

/**
 * Stamps running Leaders and clears stale keys elsewhere. Only Leaders are written to; any other
 * agent is touched only to remove a key this plugin once wrote.
 */
export async function backfillTaskMapLeaders(paseo: PaseoApi): Promise<number> {
  const [agents, workspaces] = await Promise.all([listSecretaryAgents(paseo), listSecretaryWorkspaces(paseo)]);
  const workspaceById = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
  const leaderIds = new Set([...selectSecretaryLeaders(agents).values()].map((agent) => agent.id));
  let written = 0;
  for (const agent of agents) {
    const patch = taskMapMetadataPatch(
      agent as unknown as TaskMapAgentFacts,
      agent.workspaceId ? workspaceById.get(agent.workspaceId) : null,
      leaderIds.has(agent.id),
    );
    if (!patch) continue;
    await paseo.agents.ref(agent.id).setMetadata(patch);
    written += 1;
  }
  return written;
}
