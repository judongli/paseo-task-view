import { useMemo } from "react";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useAgents } from "@getpaseo/plugin/client";
import type { OfficeRoot } from "../shared/office-teams";
import { isTaskAgentRunning, SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } from "../shared/secretary-contracts";

// Project the host's existing subscription. The daemon list filter has no workspaceIds.
export function officeAgentQuery(hostId: string, roots?: readonly OfficeRoot[]) {
  const families = new Map<string, string>();
  for (const root of roots ?? []) {
    for (const id of root.familyIds) families.set(id, root.workspaceId);
  }
  return {
    hosts: [hostId],
    where: (a: PluginAgentSnapshot) => families.has(a.workspaceId) && a.status !== "closed" &&
      a.id !== "secretary" && a.labels[SECRETARY_ROLE_LABEL] !== SECRETARY_ROLE_VALUE,
    orderBy: ["updatedAt", "desc"] as const,
    groupBy(a: PluginAgentSnapshot) {
      const root = families.get(a.workspaceId);
      const parent = a.parentAgentId || a.labels["paseo.parent-agent-id"];
      const keys: string[] = [];
      if (root === a.workspaceId && !a.background && !parent) keys.push("leader:" + root);
      if ((!a.background || parent) && isTaskAgentRunning(a.status)) keys.push("worker:" + root);
      return keys;
    },
  };
}

export function officeAgentIndex(groups: readonly {key: string; items: readonly {id: string}[]}[]) {
  const members = new Map(groups.map(g => [g.key, g.items]));
  const index = new Map<string, {leaderId: string; workerIds: string[]}>();
  for (const {key, items} of groups) {
    if (!key.startsWith("leader:") || !items.length) continue;
    const root = key.slice("leader:".length);
    const leaderId = items[0].id;
    const workerIds = (members.get("worker:" + root) ?? []).map(a => a.id).filter(id => id !== leaderId).sort();
    index.set(root, { leaderId, workerIds });
  }
  return index;
}

export function useOfficeAgentIndex(hostId: string, roots?: readonly OfficeRoot[]) {
  const query = useMemo(() => officeAgentQuery(hostId, roots), [hostId, roots]);
  const groups = useAgents(query);
  return useMemo(() => officeAgentIndex(groups), [groups]);
}
