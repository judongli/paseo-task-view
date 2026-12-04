import type {
  PluginButtonMenuEntry,
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import {
  addExplorerToolbarButtonFromClient,
  getWorkspaceLayoutFromClient,
} from "./layout-bridge";
import {
  collectTaskBranches,
  type TaskAgentRecord,
  type TaskWorkspaceRecord,
} from "./task-tree";

function toWorkspaceRecord(ws: {
  id: string;
  projectId: string;
  projectDisplayName: string;
  workspaceDirectory?: string | null;
  gitRuntime?: { currentBranch?: string | null } | null;
  title?: string | null;
  name?: string | null;
  background?: boolean;
  parentWorkspaceId?: string | null;
  metadata?: Record<string, unknown> | null;
  diffStat?: { additions?: number; deletions?: number } | null;
}): TaskWorkspaceRecord {
  return {
    id: ws.id,
    projectId: ws.projectId,
    projectDisplayName: ws.projectDisplayName,
    directory: ws.workspaceDirectory ?? null,
    branch: ws.gitRuntime?.currentBranch ?? null,
    title: ws.title ?? null,
    name: ws.name ?? null,
    background: ws.background ?? false,
    parentWorkspaceId: ws.parentWorkspaceId ?? null,
    metadata: ws.metadata ?? null,
    additions: ws.diffStat?.additions ?? 0,
    deletions: ws.diffStat?.deletions ?? 0,
  };
}

/**
 * Mounts a native Explorer toolbar branch/worktree dropdown right next to `修改时间 ▾` (Files)
 * and `工作区差异 ▾` (Changes) for every workspace. Options are strictly scoped to the workspaces
 * and branches belonging to the current task.
 */
export function mountExplorerBranchSwitchers(client: PluginClientContext): () => void {
  let disposed = false;
  const workspacesById = new Map<string, TaskWorkspaceRecord>();
  const agentsById = new Map<string, TaskAgentRecord>();
  const registrations = new Map<
    string,
    { button: PluginButtonRegistration; unsubLayout: () => void }
  >();

  let scheduled = false;
  const scheduleSync = () => {
    if (disposed || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (!disposed) syncAll();
    });
  };

  const syncWorkspace = (workspaceId: string) => {
    const ws = workspacesById.get(workspaceId);
    if (!ws || ws.background) {
      const existing = registrations.get(workspaceId);
      if (existing) {
        existing.unsubLayout();
        existing.button.remove();
        registrations.delete(workspaceId);
      }
      return;
    }

    const layout = getWorkspaceLayoutFromClient(client, workspaceId);
    const branches = collectTaskBranches({
      hostWorkspaceId: workspaceId,
      workspaces: [...workspacesById.values()],
      agents: [...agentsById.values()],
    });
    const currentTargetId = layout?.get().explorer.targetWorkspaceId ?? null;
    const effectiveId =
      currentTargetId && branches.some((b) => b.workspaceId === currentTargetId)
        ? currentTargetId
        : workspaceId;

    // If the currently targeted worktree disappeared from the task, reset cleanly to host.
    if (currentTargetId && effectiveId === workspaceId) {
      layout?.explorer.setTargetWorkspace?.(null);
    }

    const activeBranch =
      branches.find((b) => b.workspaceId === effectiveId) ??
      branches.find((b) => b.isHost) ??
      branches[0];

    const items: PluginButtonMenuEntry[] = branches.map((option, index) => ({
      kind: "item",
      id: `branch-${index}-${option.workspaceId.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}`,
      title: option.menuTitle,
      icon: option.workspaceId === effectiveId ? "Check" : "GitBranch",
      behavior: {
        kind: "action",
        onPress() {
          const liveLayout = getWorkspaceLayoutFromClient(client, workspaceId);
          liveLayout?.explorer.setTargetWorkspace?.(option.isHost ? null : option.workspaceId);
        },
      },
    }));

    const buttonPatch = {
      title: "切换当前任务内的分支",
      label: activeBranch?.shortLabel ?? ws.branch ?? ws.projectDisplayName,
      icon: "GitBranch" as const,
      visible: branches.length > 0,
      behavior: {
        kind: "menu" as const,
        items,
      },
    };

    const existing = registrations.get(workspaceId);
    if (existing) {
      existing.button.update(buttonPatch);
      return;
    }

    const reg = addExplorerToolbarButtonFromClient(client, {
      id: "task-branch-switcher",
      workspaceId,
      panel: "all",
      button: buttonPatch,
    });
    if (!reg) return;

    const unsubLayout = layout ? layout.subscribe(scheduleSync) : () => {};
    registrations.set(workspaceId, { button: reg, unsubLayout });
  };

  const syncAll = () => {
    // Clean up removed workspaces
    for (const id of [...registrations.keys()]) {
      if (!workspacesById.has(id)) {
        const entry = registrations.get(id);
        entry?.unsubLayout();
        entry?.button.remove();
        registrations.delete(id);
      }
    }
    for (const id of workspacesById.keys()) {
      syncWorkspace(id);
    }
  };

  const refreshAgents = () => {
    void client.paseo.agents
      .list()
      .then((res) => {
        if (disposed) return;
        agentsById.clear();
        for (const entry of res.entries) {
          const a = entry.agent;
          agentsById.set(a.id, {
            id: a.id,
            workspaceId: a.workspaceId ?? null,
            parentAgentId: a.labels?.["paseo.parent-agent-id"] ?? null,
          });
        }
        scheduleSync();
      })
      .catch(() => {});
  };

  void client.paseo.workspaces
    .list()
    .then((res) => {
      if (disposed) return;
      workspacesById.clear();
      for (const ws of res.entries) {
        workspacesById.set(ws.id, toWorkspaceRecord(ws));
      }
      scheduleSync();
    })
    .catch(() => {});

  refreshAgents();

  const unsubWorkspaces = client.paseo.workspaces.subscribe((update) => {
    if (disposed) return;
    if (update.kind === "upsert") {
      workspacesById.set(update.workspace.id, toWorkspaceRecord(update.workspace));
      scheduleSync();
    } else if (update.kind === "remove") {
      workspacesById.delete(update.id);
      scheduleSync();
    }
  });

  // Periodically refresh agent lineage in case a Leader spawns a Worker in an existing workspace
  const agentPoll = setInterval(refreshAgents, 8000);

  return () => {
    disposed = true;
    clearInterval(agentPoll);
    unsubWorkspaces();
    for (const entry of registrations.values()) {
      entry.unsubLayout();
      entry.button.remove();
    }
    registrations.clear();
  };
}
