import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import type { PluginAgentSnapshot, PluginTheme, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import {
  useAgents,
  useComposers,
  usePaseo,
  useRpc,
  useSubscription,
  useWorkspace,
  useWorkspaces,
  type PluginWorkspacePanelProps,
  type Query,
} from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { getPlanRpc, watchPlanSubscription, type TaskPlan } from "../shared/plan-contracts";
import { SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } from "../shared/secretary-contracts";
import {
  openNativeWorktreeInPlace,
  useSafeWorkspaceLayout,
  type NativeWorktreePanelKind,
} from "./layout-bridge";
import { readTaskParentId } from "./task-tree";
import { TaskProgressMapView } from "./task-progress-map-view";

function isForegroundTaskAgent(agent: PluginAgentSnapshot) {
  return !agent.background && agent.labels[SECRETARY_ROLE_LABEL] !== SECRETARY_ROLE_VALUE;
}

function describeActivity(item: unknown): string | null {
  if (!item || typeof item !== "object") return null;
  const entry = item as { type?: string; name?: string; toolName?: string; tool?: string };
  switch (entry.type) {
    case "tool_call":
    case "tool_use":
    case "tool": {
      const name = String(entry.name ?? entry.toolName ?? entry.tool ?? "").toLowerCase();
      if (/shell|command|bash/.test(name)) return "正在执行命令";
      if (/edit|write/.test(name)) return "正在修改文件";
      if (/read|grep|search/.test(name)) return "正在查阅代码";
      if (/create_agent|send_agent/.test(name)) return "正在协调 Worker";
      if (name.includes("task_map")) return "正在更新进展图";
      return name ? `正在调用 ${name.slice(0, 22)}` : "正在调用工具";
    }
    case "reasoning":
    case "thought":
      return "思考中";
    case "assistant_message":
    case "assistant":
      return "正在输出回复";
    default:
      return null;
  }
}

/** Read live membership from Paseo's cache and request only the current agent's timeline tail. */
function useLiveActivity(plan: TaskPlan, hostId: string): string | null {
  const paseo = usePaseo();
  const rootId = plan.taskRootWorkspaceId;
  const workspaceStatus = useWorkspace(rootId, (workspace) => workspace.status);
  const activeNodes = useMemo(
    () => plan.nodes.filter((node) => node.status === "in_progress"),
    [plan.nodes],
  );
  const trackedWorkspaceIds = useMemo(() => {
    const ids = new Set([rootId]);
    for (const node of activeNodes) {
      if (node.workspaceId) ids.add(node.workspaceId);
    }
    return ids;
  }, [activeNodes, rootId]);
  const trackedAgentIds = useMemo(
    () => new Set(activeNodes.map((node) => node.workerAgentId)),
    [activeNodes],
  );

  const childQuery = useMemo<Query<PluginWorkspaceSnapshot> & { groupBy?: undefined }>(() => ({
    hosts: [hostId],
    where: (workspace) => !workspace.background && workspace.id !== rootId &&
      (trackedWorkspaceIds.has(workspace.id) ||
        workspace.parentWorkspace?.id === rootId ||
        readTaskParentId(workspace.metadata) === rootId),
  }), [hostId, rootId, trackedWorkspaceIds]);
  const childRefs = useWorkspaces(childQuery);
  const familyIds = useMemo(
    () => new Set([...trackedWorkspaceIds, ...childRefs.map((workspace) => workspace.id)]),
    [childRefs, trackedWorkspaceIds],
  );
  const leaderQuery = useMemo<Query<PluginAgentSnapshot> & { groupBy?: undefined }>(() => ({
    hosts: [hostId],
    where: (agent) => agent.workspaceId === rootId && isForegroundTaskAgent(agent) &&
      !agent.parentAgentId && !agent.labels["paseo.parent-agent-id"],
    orderBy: ["updatedAt", "desc"],
  }), [hostId, rootId]);
  const runningQuery = useMemo<Query<PluginAgentSnapshot> & { groupBy?: undefined }>(() => ({
    hosts: [hostId],
    where: (agent) => isForegroundTaskAgent(agent) &&
      (agent.status === "running" || agent.status === "initializing") &&
      (familyIds.has(agent.workspaceId) || trackedAgentIds.has(agent.id)),
    orderBy: ["updatedAt", "desc"],
  }), [familyIds, hostId, trackedAgentIds]);

  const [leader] = useAgents(leaderQuery);
  const runningAgents = useAgents(runningQuery);
  const leaderRunning = leader && runningAgents.some((agent) => agent.id === leader.id);
  const workers = runningAgents.filter((agent) => agent.id !== leader?.id);
  const trackedAgent = leaderRunning ? leader : workers[0];
  const timeline = useQuery({
    queryKey: ["progress-map-live-activity", hostId, trackedAgent?.id],
    queryFn: async () => {
      if (!trackedAgent) return null;
      const result = await paseo.agents.ref(trackedAgent).timeline.refetch({ direction: "tail", limit: 3 });
      return [...result.entries].reverse().map((entry) => describeActivity(entry.item)).find(Boolean) ?? null;
    },
    enabled: activeNodes.length > 0 && Boolean(trackedAgent),
    refetchInterval: 2_500,
    retry: false,
    staleTime: 1_000,
  });

  if (activeNodes.length === 0) return null;
  const activity = timeline.data ?? "执行中";
  if (leaderRunning) return activity;
  if (workers.length > 1) return `${workers.length} 个 Worker · ${activity}`;
  if (workers.length === 1) return `Worker · ${activity}`;
  return workspaceStatus === "running" ? "执行中" : null;
}

function HeaderAction({ title, onPress, theme }: { title: string; onPress: () => void; theme: PluginTheme }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} hitSlop={4} style={[
      styles.headerAction,
      { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
    ]}>
      <Text style={[styles.headerActionText, { color: theme.colors.foregroundMuted }]}>{title}</Text>
    </Pressable>
  );
}

export function ProgressMapPanel(props: PluginWorkspacePanelProps) {
  return <WorkspaceProgressMap key={`${props.host.id}:${props.workspaceId}`} {...props} />;
}

function WorkspaceProgressMap({ workspaceId, theme, host }: PluginWorkspacePanelProps) {
  const getPlan = useRpc(getPlanRpc);
  const layout = useSafeWorkspaceLayout(workspaceId);
  const composerSelector = useMemo(() => ({ focused: true as const }), []);
  const composers = useComposers(composerSelector);
  const [plan, setPlan] = useState<TaskPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const acceptPlan = useCallback((next: TaskPlan) => {
    setPlan((previous) => previous && previous.revision > next.revision ? previous : next);
    setLoading(false);
    setError(null);
  }, []);

  const refreshPlan = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await getPlan({ workspaceId });
      acceptPlan(result.plan);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      setLoading(false);
    }
  }, [acceptPlan, getPlan, workspaceId]);

  useEffect(() => { void refreshPlan(); }, [refreshPlan]);

  const watchInput = useMemo(() => ({ workspaceId }), [workspaceId]);
  useSubscription(
    watchPlanSubscription,
    watchInput,
    useCallback((event: { plan: TaskPlan }) => acceptPlan(event.plan), [acceptPlan]),
  );

  const openBeside = useCallback(() => {
    if (!layout) return;
    setActionError(null);
    try {
      layout.open(
        { panelId: "paseo-task-view/task-map", params: {} },
        { placement: { type: "beside" }, intent: "reveal" },
      );
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  }, [layout]);

  const openWorktree = useCallback((targetWorkspaceId: string, kind: NativeWorktreePanelKind) => {
    if (!layout) return;
    setActionError(null);
    const result = openNativeWorktreeInPlace({
      layout,
      hostWorkspaceId: workspaceId,
      targetWorkspaceId,
      kind,
    });
    if (!result.ok) setActionError(result.error);
  }, [layout, workspaceId]);

  const sendToLeader = useCallback((prompt: string) => {
    const composer = composers[0];
    if (!composer) {
      setActionError("未找到当前对话输入框");
      return;
    }
    setActionError(null);
    composer.insertText(prompt);
    void composer.focus().catch(() => {});
  }, [composers]);

  const headerActions = (
    <View style={styles.actions}>
      {layout ? <HeaderAction title="分屏" theme={theme} onPress={openBeside} /> : null}
      <HeaderAction title="刷新" theme={theme} onPress={() => void refreshPlan()} />
    </View>
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.surface0 }]}>
      {plan && (actionError || error) ? (
        <Text accessibilityLiveRegion="polite" style={[styles.errorText, { color: theme.colors.statusDanger }]}>
          {actionError || error}
        </Text>
      ) : null}
      {plan ? (
        <LoadedProgressMap
          hostId={host.id}
          plan={plan}
          theme={theme}
          headerActions={headerActions}
          onPlanChange={acceptPlan}
          onOpenWorktree={layout ? openWorktree : undefined}
          onSendToLeader={sendToLeader}
        />
      ) : (
        <View style={styles.empty}>
          {loading ? <ActivityIndicator color={theme.colors.accent} /> : (
            <>
              <Text style={[styles.smallText, { color: theme.colors.statusDanger }]}>{error}</Text>
              {headerActions}
            </>
          )}
        </View>
      )}
    </View>
  );
}

type LoadedMapProps = Pick<React.ComponentProps<typeof TaskProgressMapView>,
  "plan" | "theme" | "headerActions" | "onPlanChange" | "onOpenWorktree" | "onSendToLeader"
> & { hostId: string };

function LoadedProgressMap({ hostId, ...props }: LoadedMapProps) {
  const liveActivityLabel = useLiveActivity(props.plan, hostId);
  return <TaskProgressMapView {...props} liveActivityLabel={liveActivityLabel} />;
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  actions: { flexDirection: "row", alignItems: "center", gap: 5 },
  headerAction: { paddingHorizontal: 7, paddingVertical: 3, borderRadius: 5, borderWidth: 1 },
  headerActionText: { fontSize: 11, fontWeight: "500" },
  smallText: { fontSize: 11, lineHeight: 16 },
  errorText: { fontSize: 11, lineHeight: 16, paddingHorizontal: 14, paddingVertical: 6 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 6, padding: 14 },
});
