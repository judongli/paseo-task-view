import React, { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import type { PluginAgentSnapshot, PluginTheme, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import {
  useAgents,
  useComposers,
  usePaseo,
  useWorkspace,
  useWorkspaces,
  type PluginWorkspacePanelProps,
  type Query,
} from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import type { RouteBook } from "../shared/route-contracts";
import { SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } from "../shared/secretary-contracts";
import {
  useSafeWorkspaceLayout,
} from "./layout-bridge";
import { readTaskParentId } from "./task-tree";
import { RoutePanel, type RoutePanelProps } from "./route-panel";
import { useRouteBook } from "./use-route-book";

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
function useLiveActivity(book: RouteBook, hostId: string): string | null {
  const paseo = usePaseo();
  const rootId = book.taskRootWorkspaceId;
  const workspaceStatus = useWorkspace(rootId, (workspace) => workspace.status);
  const doingSteps = useMemo(
    () => book.things.filter((thing) => !thing.closedAt).flatMap((thing) =>
      thing.steps.filter((step) => step.status === "doing")),
    [book.things],
  );
  const trackedWorkspaceIds = useMemo(() => new Set([rootId]), [rootId]);
  const trackedAgentIds = useMemo(
    () => new Set(doingSteps.flatMap((step) => step.assignments.map((a) => a.workerAgentId)).filter((id): id is string => Boolean(id))),
    [doingSteps],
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
    enabled: doingSteps.length > 0 && Boolean(trackedAgent),
    refetchInterval: 2_500,
    retry: false,
    staleTime: 1_000,
  });

  if (doingSteps.length === 0) return null;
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
  const layout = useSafeWorkspaceLayout(workspaceId);
  const composerSelector = useMemo(() => ({ focused: true as const }), []);
  const composers = useComposers(composerSelector);
  const { book, loading, error, refresh, accept } = useRouteBook(workspaceId);
  const [actionError, setActionError] = useState<string | null>(null);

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
      <HeaderAction title="刷新" theme={theme} onPress={() => void refresh()} />
    </View>
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.surface0 }]}>
      {book && (actionError || error) ? (
        <Text accessibilityLiveRegion="polite" style={[styles.errorText, { color: theme.colors.statusDanger }]}>
          {actionError || error}
        </Text>
      ) : null}
      {book ? (
        <LoadedProgressMap
          hostId={host.id}
          book={book}
          theme={theme}
          headerActions={headerActions}
          onBookChange={accept}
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

type LoadedMapProps = Pick<RoutePanelProps, "book" | "theme" | "headerActions" | "onBookChange" | "onSendToLeader"> & {
  hostId: string;
};

function LoadedProgressMap({ hostId, ...props }: LoadedMapProps) {
  const liveActivityLabel = useLiveActivity(props.book, hostId);
  return <RoutePanel {...props} liveActivityLabel={liveActivityLabel} />;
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
