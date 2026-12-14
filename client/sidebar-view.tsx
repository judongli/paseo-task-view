import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { PluginAgentSnapshot, PluginTheme, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import {
  useAgent,
  useAgents,
  usePaseo,
  useSubscription,
  useWorkspace,
  useWorkspaces,
  type PluginSidebarViewProps,
  type Query,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import {
  watchAllPlanSummariesSubscription,
  type TaskPlanSummary,
} from "../shared/plan-contracts";
import {
  isTaskAgentRunning,
  resolveTaskLiveState,
  resolveTaskRunningState,
  SECRETARY_ROLE_LABEL,
  SECRETARY_ROLE_VALUE,
  type LeaderRosterLiveState,
} from "../shared/secretary-contracts";
import type { PluginWorkspaceLayoutHandle } from "./layout-bridge";
import {
  getLastWorkspaceId,
  registerReturnToWorkspaceHandler,
  rememberLastWorkspaceId,
  toggleSecretaryScreen,
} from "./secretary-nav-bridge";
import { readTaskParentId } from "./task-tree";

const TASK_BUCKET_META_KEY = "paseo.taskBucket";
type TaskBucket = "active" | "paused" | "completed";

function readTaskBucket(ws: PluginWorkspaceSnapshot): TaskBucket {
  const val = ws.metadata?.[TASK_BUCKET_META_KEY];
  if (val === "paused") return "paused";
  if (val === "completed") return "completed";
  return "active";
}

interface TaskLiveState {
  readonly category: "pending" | "running" | "idle";
  readonly badgeLabel: string | null;
  readonly color: string;
  readonly badgeBg: string;
  readonly badgeText: string;
  readonly pulsing: boolean;
  readonly isPendingReview: boolean;
}

function styleTaskLiveState(liveState: LeaderRosterLiveState, theme: PluginTheme): TaskLiveState {
  if (liveState === "needs_input") {
    return {
      category: "pending",
      badgeLabel: "待回复",
      color: "#ea580c",
      badgeBg: "#ea580c",
      badgeText: "#ffffff",
      pulsing: true,
      isPendingReview: false,
    };
  }
  if (liveState === "running") {
    return {
      category: "running",
      badgeLabel: "运行中",
      color: "#2563eb",
      badgeBg: "#2563eb",
      badgeText: "#ffffff",
      pulsing: true,
      isPendingReview: false,
    };
  }
  if (liveState === "pending_review") {
    return {
      category: "pending",
      badgeLabel: "待验收",
      color: "#d97706",
      badgeBg: "#d97706",
      badgeText: "#ffffff",
      pulsing: true,
      isPendingReview: true,
    };
  }
  if (liveState === "failed") {
    return {
      category: "pending",
      badgeLabel: "异常",
      color: theme.colors.statusDanger,
      badgeBg: theme.colors.statusDanger,
      badgeText: "#ffffff",
      pulsing: false,
      isPendingReview: false,
    };
  }
  if (liveState === "attention") {
    return {
      category: "pending",
      badgeLabel: "待查看",
      color: "#d97706",
      badgeBg: "rgba(217, 119, 6, 0.14)",
      badgeText: "#b45309",
      pulsing: true,
      isPendingReview: false,
    };
  }
  return {
    category: "idle",
    badgeLabel: null,
    color: theme.colors.statusSuccess,
    badgeBg: "transparent",
    badgeText: theme.colors.foregroundMuted,
    pulsing: false,
    isPendingReview: false,
  };
}

function quickPriority(ws: PluginWorkspaceSnapshot, planSummary?: TaskPlanSummary): number {
  if (ws.indicator === "needs_input") return 0;
  if (ws.indicator === "running") return 4;
  if (planSummary?.goalStatus === "pending_review" || (planSummary?.pendingReview ?? 0) > 0) return 1;
  if (ws.indicator === "failed" || (planSummary?.failed ?? 0) > 0) return 2;
  if (ws.indicator === "attention") return 3;
  return 5;
}

function isWorkspacePending(ws: PluginWorkspaceSnapshot, planSummary?: TaskPlanSummary): boolean {
  if (ws.indicator === "needs_input") return true;
  if (ws.indicator === "running") return false;
  return (
    ws.indicator === "failed" ||
    ws.indicator === "attention" ||
    planSummary?.goalStatus === "pending_review" || (planSummary?.pendingReview ?? 0) > 0 ||
    (planSummary?.failed ?? 0) > 0
  );
}

function workspaceKey(hostId: string, workspaceId: string): string {
  return JSON.stringify([hostId, workspaceId]);
}

const childWorkspacesByParentQuery = {
  groupBy: (ws: PluginWorkspaceSnapshot) => {
    const parentId = ws.parentWorkspace?.id || readTaskParentId(ws.metadata);
    return parentId ? workspaceKey(ws.hostId, parentId) : [];
  },
};

const runningWorkspacesQuery = {
  where: (ws: PluginWorkspaceSnapshot) => !ws.background && ws.status === "running",
};

function isForegroundTaskAgent(agent: PluginAgentSnapshot): boolean {
  return !agent.background && agent.labels[SECRETARY_ROLE_LABEL] !== SECRETARY_ROLE_VALUE;
}

function selectLeaderState(agent: PluginAgentSnapshot) {
  const { status, attentionReason, requiresAttention } = agent;
  return { status, attentionReason, requiresAttention };
}

function PulseDot({ color, size = 7 }: { color: string; size?: number }) {
  const opacity = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.25, duration: 820, useNativeDriver: false }),
        Animated.timing(opacity, { toValue: 1, duration: 820, useNativeDriver: false }),
      ]),
    );
    anim.start();
    return () => anim.stop();
  }, [opacity]);

  return (
    <Animated.View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: color,
        opacity,
      }}
    />
  );
}

interface TaskRowProps {
  workspaceRef: WorkspaceRef;
  activeWorkspaceId: string | null;
  childrenByParent: ReadonlyMap<string, readonly WorkspaceRef[]>;
  runningWorkspaceKeys: ReadonlySet<string>;
  search: string;
  planSummary?: TaskPlanSummary;
  theme: PluginTheme;
  onOpenWorkspace: (ref: WorkspaceRef) => void;
  onOpenProgressMap: (hostWorkspaceId: string, ref: WorkspaceRef) => void;
}

function TaskRow({
  workspaceRef,
  activeWorkspaceId,
  childrenByParent,
  runningWorkspaceKeys,
  search,
  planSummary,
  theme,
  onOpenWorkspace,
  onOpenProgressMap,
}: TaskRowProps) {
  const paseo = usePaseo();
  const ws = useWorkspace(workspaceRef);
  const { id: rootId, hostId } = workspaceRef;

  const childQuery = useMemo(
    (): Query<PluginWorkspaceSnapshot> & { groupBy?: undefined } => ({
      where: (candidate) =>
        !candidate.background &&
        candidate.id !== rootId &&
        (candidate.parentWorkspace?.id === rootId ||
          readTaskParentId(candidate.metadata) === rootId),
    }),
    [rootId],
  );
  const childRefs = useWorkspaces(childQuery);

  const familyIds = useMemo(() => {
    const ids = new Set([rootId]);
    for (const id of ids) {
      for (const child of childrenByParent.get(workspaceKey(hostId, id)) ?? []) {
        ids.add(child.id);
      }
    }
    return ids;
  }, [childrenByParent, hostId, rootId]);

  const leaderQuery = useMemo<Query<PluginAgentSnapshot> & { groupBy?: undefined }>(
    () => ({
      hosts: [hostId],
      where: (agent) =>
        agent.workspaceId === rootId &&
        isForegroundTaskAgent(agent) &&
        !agent.labels["paseo.parent-agent-id"],
      orderBy: ["updatedAt", "desc"],
    }),
    [hostId, rootId],
  );
  const leaderRefs = useAgents(leaderQuery);
  const leader = useAgent(leaderRefs[0] ?? "", selectLeaderState);

  const isFamilyAgent = useCallback(
    (agent: PluginAgentSnapshot) =>
      isForegroundTaskAgent(agent) && familyIds.has(agent.workspaceId),
    [familyIds],
  );
  const familyAgentsQuery = useMemo(
    (): Query<PluginAgentSnapshot> & { groupBy?: undefined } => ({
      hosts: [hostId],
      where: isFamilyAgent,
    }),
    [hostId, isFamilyAgent],
  );
  const familyAgents = useAgents(familyAgentsQuery);
  const runningFamilyAgentsQuery = useMemo(
    (): Query<PluginAgentSnapshot> & { groupBy?: undefined } => ({
      hosts: [hostId],
      where: (agent) => isFamilyAgent(agent) && isTaskAgentRunning(agent.status),
    }),
    [hostId, isFamilyAgent],
  );
  const runningFamilyAgents = useAgents(runningFamilyAgentsQuery);
  const childWorkspaceRunning = useMemo(() => {
    for (const id of familyIds) {
      if (id !== rootId && runningWorkspaceKeys.has(workspaceKey(hostId, id))) return true;
    }
    return false;
  }, [familyIds, runningWorkspaceKeys, hostId, rootId]);

  const [hovered, setHovered] = useState(false);
  const [editing, setEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const [busy, setBusy] = useState(false);

  const isSelected =
    activeWorkspaceId === rootId || childRefs.some((c) => c.id === activeWorkspaceId);

  const handleStartRename = useCallback(() => {
    if (!ws) return;
    setConfirmingArchive(false);
    setTitleDraft(ws.title?.trim() || ws.name || ws.projectDisplayName);
    setEditing(true);
  }, [ws]);

  const handleCommitRename = useCallback(async () => {
    if (!ws) return;
    const clean = titleDraft.trim();
    setEditing(false);
    if (!clean || clean === (ws.title?.trim() || ws.name)) return;
    setBusy(true);
    try {
      await paseo.workspaces.ref(ws.ref).setTitle(clean);
    } catch {
      // Ignore rename error
    } finally {
      setBusy(false);
    }
  }, [paseo, titleDraft, ws]);

  const handleSetBucket = useCallback(
    async (nextBucket: TaskBucket) => {
      if (!ws) return;
      setConfirmingArchive(false);
      setBusy(true);
      try {
        await paseo.workspaces.ref(ws.ref).setMetadata({
          [TASK_BUCKET_META_KEY]: nextBucket === "active" ? null : nextBucket,
        });
      } catch {
        // Ignore metadata error
      } finally {
        setBusy(false);
      }
    },
    [paseo, ws],
  );

  const handleArchive = useCallback(async () => {
    if (!ws) return;
    setBusy(true);
    try {
      if (childRefs.length > 0) {
        await Promise.all(childRefs.map((c) => paseo.workspaces.ref(c).archive().catch(() => {})));
      }
      await paseo.workspaces.ref(ws.ref).archive();
    } catch {
      // Ignore archive error
    } finally {
      setBusy(false);
      setConfirmingArchive(false);
    }
  }, [childRefs, paseo, ws]);

  if (!ws) return null;

  const query = search.trim().toLowerCase();
  if (query) {
    const haystack = [
      ws.title,
      ws.name,
      ws.projectDisplayName,
      ws.branch,
      ws.directory,
      planSummary?.title,
      planSummary?.goalTitle,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (!haystack.includes(query)) return null;
  }

  const bucket = readTaskBucket(ws);
  const completed = bucket === "completed";
  const paused = bucket === "paused";
  const isActiveBucket = bucket === "active";
  const liveState = resolveTaskLiveState({
    rawStatus: ws.status,
    leader,
    isRunning: resolveTaskRunningState({
      rawStatus: ws.status,
      childWsRunning: childWorkspaceRunning,
      hasFamilyAgents: familyAgents.length > 0,
      runningAgentCount: runningFamilyAgents.length,
    }),
    summary: planSummary,
  });
  const state = styleTaskLiveState(liveState, theme);
  const label = ws.title?.trim() || ws.name || ws.projectDisplayName;
  const adds = ws.diffStat?.additions ?? 0;
  const dels = ws.diffStat?.deletions ?? 0;
  const hasDiff = adds > 0 || dels > 0;
  const branchCount = childRefs.length + 1;
  const showInlineActions = !editing && (hovered || isSelected || confirmingArchive);

  return (
    <View testID={`task-sidebar-row-${rootId}`}>
      <View
        // RN Web Pressable hover is exclusive: entering a nested Pressable ends its parent's hover.
        {...(Platform.OS === "web" ? {
          onMouseEnter: () => setHovered(true),
          onMouseLeave: () => setHovered(false),
        } : {})}
        style={[
          styles.taskCard,
          {
            backgroundColor: isSelected
              ? theme.colors.surface2
              : hovered
                ? theme.colors.surface1
                : "transparent",
            borderColor:
              isActiveBucket && state.category === "pending"
                ? state.color
                : isSelected
                  ? theme.colors.border
                  : "transparent",
            opacity: busy || Boolean(ws.archivingAt) ? 0.55 : isActiveBucket ? 1 : 0.78,
          },
        ]}
      >
        {!editing ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected: isSelected }}
            onPress={() => onOpenWorkspace(ws.ref)}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
        {/* Passive content lets the base press target cover the full card, including metadata and gaps. */}
        <View pointerEvents="box-none" style={styles.taskTopRow}>
          <View pointerEvents={editing ? "box-none" : "none"} style={styles.taskTitleArea}>
            {completed ? (
              <Text style={[styles.completedCheck, { color: theme.colors.statusSuccess }]}>✓</Text>
            ) : paused ? (
              <Text style={[styles.completedCheck, { color: theme.colors.foregroundMuted }]}>⏸</Text>
            ) : state.pulsing ? (
              <PulseDot color={state.color} size={7} />
            ) : (
              <View
                testID={isActiveBucket && liveState === "idle" ? "task-sidebar-state-idle" : undefined}
                style={[styles.statusDot, { backgroundColor: state.color }]}
              />
            )}

            {editing ? (
              <TextInput
                value={titleDraft}
                onChangeText={setTitleDraft}
                autoFocus
                onSubmitEditing={() => void handleCommitRename()}
                onBlur={() => void handleCommitRename()}
                style={[
                  styles.inlineRenameInput,
                  {
                    color: theme.colors.foreground,
                    backgroundColor: theme.colors.surface0,
                    borderColor: theme.colors.accent,
                  },
                ]}
              />
            ) : (
              <Text
                testID="task-sidebar-title"
                numberOfLines={1}
                style={[
                  styles.taskTitle,
                  {
                    color: theme.colors.foreground,
                    fontWeight:
                      isSelected || (isActiveBucket && state.category === "pending") ? "600" : "500",
                  },
                ]}
              >
                {label}
              </Text>
            )}
          </View>

          {!editing && isActiveBucket && state.badgeLabel ? (
            <Pressable
              testID={`task-sidebar-state-${liveState}`}
              onPress={() => {
                if (state.isPendingReview) {
                  onOpenProgressMap(rootId, ws.ref);
                } else {
                  onOpenWorkspace(ws.ref);
                }
              }}
              style={[styles.stateBadge, { backgroundColor: state.badgeBg }]}
            >
              <Text style={[styles.stateBadgeText, { color: state.badgeText }]}>
                {state.badgeLabel}
              </Text>
            </Pressable>
          ) : null}

          {showInlineActions ? (
            <View pointerEvents="box-none" style={styles.inlineActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="重命名"
                onPress={handleStartRename}
                hitSlop={4}
                style={[styles.iconBtn, { backgroundColor: theme.colors.surface0 }]}
              >
                <Text style={[styles.iconBtnText, { color: theme.colors.foregroundMuted }]}>✎</Text>
              </Pressable>
              {isActiveBucket ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="暂停"
                  onPress={() => void handleSetBucket("paused")}
                  hitSlop={4}
                  style={[styles.iconBtn, { backgroundColor: theme.colors.surface0 }]}
                >
                  <Text style={[styles.iconBtnText, { color: theme.colors.foregroundMuted }]}>
                    ⏸
                  </Text>
                </Pressable>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={paused ? "恢复" : "移回进行中"}
                  onPress={() => void handleSetBucket("active")}
                  hitSlop={4}
                  style={[styles.iconBtn, { backgroundColor: theme.colors.surface0 }]}
                >
                  <Text style={[styles.iconBtnText, { color: theme.colors.accent }]}>
                    {paused ? "▶" : "↩"}
                  </Text>
                </Pressable>
              )}
              {!completed ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="完成"
                  onPress={() => void handleSetBucket("completed")}
                  hitSlop={4}
                  style={[styles.iconBtn, { backgroundColor: theme.colors.surface0 }]}
                >
                  <Text style={[styles.iconBtnText, { color: theme.colors.statusSuccess }]}>✓</Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="归档"
                onPress={() => setConfirmingArchive((prev) => !prev)}
                hitSlop={4}
                style={[styles.iconBtn, { backgroundColor: theme.colors.surface0 }]}
              >
                <Text style={[styles.iconBtnText, { color: theme.colors.foregroundMuted }]}>⌫</Text>
              </Pressable>
            </View>
          ) : null}
        </View>

        <View pointerEvents="none" style={styles.taskMetaRow}>
          <Text
            numberOfLines={1}
            style={[styles.taskMetaText, { color: theme.colors.foregroundMuted }]}
          >
            {ws.projectDisplayName}
            {ws.branch ? ` · ${ws.branch}` : ""}
            {branchCount > 1 ? ` · ${branchCount} 分支` : ""}
          </Text>

          {hasDiff ? (
            <Text style={styles.diffMini}>
              <Text style={{ color: theme.colors.statusSuccess }}>+{adds}</Text>{" "}
              <Text style={{ color: theme.colors.statusDanger }}>-{dels}</Text>
            </Text>
          ) : null}
        </View>

        {confirmingArchive ? (
          <View style={[styles.inlineArchiveBar, { borderTopColor: theme.colors.border }]}>
            <Text style={[styles.inlineArchiveText, { color: theme.colors.foregroundMuted }]}>
              {childRefs.length > 0 ? `归档含 ${childRefs.length} 个子分支？` : "归档到历史？"}
            </Text>
            <View style={styles.inlineArchiveBtns}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setConfirmingArchive(false)}
                style={[styles.tinyBtn, { borderColor: theme.colors.border }]}
              >
                <Text style={[styles.tinyBtnText, { color: theme.colors.foregroundMuted }]}>
                  取消
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => void handleArchive()}
                style={[styles.tinyBtn, { backgroundColor: theme.colors.statusDanger, borderColor: theme.colors.statusDanger }]}
              >
                <Text style={[styles.tinyBtnText, { color: "#ffffff" }]}>归档</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </View>
    </View>
  );
}

export interface TaskSidebarViewProps extends PluginSidebarViewProps {
  getWorkspaceLayout: (workspaceId: string) => PluginWorkspaceLayoutHandle | null;
}

export function TaskSidebarView({
  active,
  navigation,
  dismiss,
  theme,
  getWorkspaceLayout,
}: TaskSidebarViewProps) {
  const [search, setSearch] = useState("");
  const [pausedExpanded, setPausedExpanded] = useState(false);
  const [completedExpanded, setCompletedExpanded] = useState(false);
  const [planSummaries, setPlanSummaries] = useState<readonly TaskPlanSummary[]>([]);

  const activeWorkspaceId = active.workspace?.id ?? null;

  useEffect(() => {
    if (activeWorkspaceId) {
      rememberLastWorkspaceId(activeWorkspaceId);
    }
  }, [activeWorkspaceId]);

  const emptySubInput = useMemo(() => ({}), []);
  useSubscription(
    watchAllPlanSummariesSubscription,
    emptySubInput,
    useCallback((event: { summaries: TaskPlanSummary[] }) => {
      setPlanSummaries(event.summaries);
    }, []),
  );

  const summaryByRoot = useMemo(
    () => new Map(planSummaries.map((s) => [s.taskRootWorkspaceId, s])),
    [planSummaries],
  );

  const isRootTask = useCallback(
    (ws: PluginWorkspaceSnapshot) =>
      !ws.background && !ws.parentWorkspace && readTaskParentId(ws.metadata) === null,
    [],
  );

  const sortTasks = useCallback(
    (a: PluginWorkspaceSnapshot, b: PluginWorkspaceSnapshot) => {
      const rankDiff =
        quickPriority(a, summaryByRoot.get(a.id)) - quickPriority(b, summaryByRoot.get(b.id));
      if (rankDiff !== 0) return rankDiff;
      const aTime = a.lastPromptAt ?? a.createdAt ?? "";
      const bTime = b.lastPromptAt ?? b.createdAt ?? "";
      return bTime.localeCompare(aTime);
    },
    [summaryByRoot],
  );

  // Group 1: Pending (needs human attention — active tasks only)
  const pendingQuery = useMemo(
    (): Query<PluginWorkspaceSnapshot> & { groupBy?: undefined } => ({
      where: (ws) =>
        isRootTask(ws) &&
        readTaskBucket(ws) === "active" &&
        isWorkspacePending(ws, summaryByRoot.get(ws.id)),
      orderBy: sortTasks,
    }),
    [isRootTask, sortTasks, summaryByRoot],
  );

  // Group 2: Active / In-Progress (running or quiet, active bucket only)
  const activeQuery = useMemo(
    (): Query<PluginWorkspaceSnapshot> & { groupBy?: undefined } => ({
      where: (ws) =>
        isRootTask(ws) &&
        readTaskBucket(ws) === "active" &&
        !isWorkspacePending(ws, summaryByRoot.get(ws.id)),
      orderBy: sortTasks,
    }),
    [isRootTask, sortTasks, summaryByRoot],
  );

  // Group 3: Paused (shelved for later, collapsed by default)
  const pausedQuery = useMemo(
    (): Query<PluginWorkspaceSnapshot> & { groupBy?: undefined } => ({
      where: (ws) => isRootTask(ws) && readTaskBucket(ws) === "paused",
      orderBy: (a, b) => {
        const aTime = a.lastPromptAt ?? a.createdAt ?? "";
        const bTime = b.lastPromptAt ?? b.createdAt ?? "";
        return bTime.localeCompare(aTime);
      },
    }),
    [isRootTask],
  );

  // Group 4: Completed (collapsed by default so completed tasks don't distract)
  const completedQuery = useMemo(
    (): Query<PluginWorkspaceSnapshot> & { groupBy?: undefined } => ({
      where: (ws) => isRootTask(ws) && readTaskBucket(ws) === "completed",
      orderBy: (a, b) => {
        const aTime = a.lastPromptAt ?? a.createdAt ?? "";
        const bTime = b.lastPromptAt ?? b.createdAt ?? "";
        return bTime.localeCompare(aTime);
      },
    }),
    [isRootTask],
  );

  const pendingRefs = useWorkspaces(pendingQuery);
  const activeRefs = useWorkspaces(activeQuery);
  const pausedRefs = useWorkspaces(pausedQuery);
  const completedRefs = useWorkspaces(completedQuery);
  const childWorkspaceGroups = useWorkspaces(childWorkspacesByParentQuery);
  const runningWorkspaces = useWorkspaces(runningWorkspacesQuery);
  const childrenByParent = useMemo(
    () => new Map(childWorkspaceGroups.map(({ key, items }) => [key, items])),
    [childWorkspaceGroups],
  );
  const runningWorkspaceKeys = useMemo(
    () => new Set(runningWorkspaces.map(({ hostId, id }) => workspaceKey(hostId, id))),
    [runningWorkspaces],
  );

  const workspaceRefById = useMemo(() => {
    const map = new Map<string, WorkspaceRef>();
    for (const r of [...pendingRefs, ...activeRefs, ...pausedRefs, ...completedRefs]) {
      map.set(r.id, r);
    }
    return map;
  }, [activeRefs, completedRefs, pausedRefs, pendingRefs]);

  const handleOpenWorkspace = useCallback(
    (ref: WorkspaceRef) => {
      navigation.openWorkspace(ref);
      dismiss();
    },
    [dismiss, navigation],
  );

  const handleOpenProgressMap = useCallback(
    (hostWorkspaceId: string, ref: WorkspaceRef) => {
      navigation.openWorkspace(ref);
      dismiss();
      setTimeout(() => {
        const targetLayout = getWorkspaceLayout(hostWorkspaceId);
        if (!targetLayout) return;
        try {
          targetLayout.open(
            { panelId: "paseo-task-view/task-map", params: {} },
            { placement: { type: "explorer" }, intent: "reveal" },
          );
        } catch {
          // Ignore if layout not hydrated yet
        }
      }, 120);
    },
    [dismiss, getWorkspaceLayout, navigation],
  );

  const handleOpenWorkspaceById = useCallback(
    (workspaceId: string, openMap = false) => {
      const existingRef = workspaceRefById.get(workspaceId);
      const fallbackHostId = active.workspace?.hostId ?? pendingRefs[0]?.hostId ?? activeRefs[0]?.hostId ?? "";
      const ref: WorkspaceRef = existingRef ?? {
        kind: "workspace",
        key: `${fallbackHostId}:${workspaceId}`,
        hostId: fallbackHostId,
        id: workspaceId,
      };
      if (openMap) {
        handleOpenProgressMap(workspaceId, ref);
      } else {
        handleOpenWorkspace(ref);
      }
    },
    [active.workspace?.hostId, activeRefs, handleOpenProgressMap, handleOpenWorkspace, pendingRefs, workspaceRefById],
  );

  const handleJumpNextPending = useCallback(() => {
    if (pendingRefs.length === 0) return;
    const currentIdx = pendingRefs.findIndex((r) => r.id === activeWorkspaceId);
    const nextRef = pendingRefs[(currentIdx + 1) % pendingRefs.length];
    const summary = summaryByRoot.get(nextRef.id);
    if (summary?.goalStatus === "pending_review" || (summary?.pendingReview ?? 0) > 0) {
      handleOpenProgressMap(nextRef.id, nextRef);
    } else {
      handleOpenWorkspace(nextRef);
    }
  }, [activeWorkspaceId, handleOpenProgressMap, handleOpenWorkspace, pendingRefs, summaryByRoot]);

  // Register return-to-last-workspace handler for Cmd+M two-way toggle
  useEffect(() => {
    registerReturnToWorkspaceHandler(() => {
      const targetId = getLastWorkspaceId();
      if (!targetId) return false;
      const ref = workspaceRefById.get(targetId);
      if (!ref) return false;
      navigation.openWorkspace(ref);
      dismiss();
      return true;
    });
    return () => {
      registerReturnToWorkspaceHandler(null);
    };
  }, [dismiss, navigation, workspaceRefById]);

  // Global capture-phase keyboard listener on Web/Electron so Cmd+M / Option+M instantly toggles
  // between the full-page ✦ 秘书 screen and the last active task workspace.
  useEffect(() => {
    const win =
      typeof globalThis !== "undefined"
        ? (globalThis as unknown as {
            addEventListener?: (type: string, fn: (e: unknown) => void, opts?: unknown) => void;
            removeEventListener?: (type: string, fn: (e: unknown) => void, opts?: unknown) => void;
          })
        : null;
    if (!win?.addEventListener || !win?.removeEventListener) return;
    const onKeyDown = (rawEvent: unknown) => {
      const event = rawEvent as {
        key?: string;
        code?: string;
        metaKey?: boolean;
        ctrlKey?: boolean;
        shiftKey?: boolean;
        altKey?: boolean;
        preventDefault?: () => void;
        stopPropagation?: () => void;
      };
      const mod = Boolean(event.metaKey || event.ctrlKey);
      if (mod && event.shiftKey && (event.code === "BracketRight" || event.key === "]" || event.key === "}")) {
        event.preventDefault?.();
        event.stopPropagation?.();
        handleJumpNextPending();
      }
    };
    win.addEventListener("keydown", onKeyDown, true);
    return () => {
      win.removeEventListener?.("keydown", onKeyDown, true);
    };
  }, [dismiss, handleJumpNextPending]);

  const totalCount = pendingRefs.length + activeRefs.length + pausedRefs.length + completedRefs.length;

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.surface0 }]}>
      <View style={styles.searchWrap}>
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="搜索任务..."
          placeholderTextColor={theme.colors.foregroundMuted}
          style={[
            styles.searchInput,
            {
              color: theme.colors.foreground,
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
            },
          ]}
        />
      </View>

      <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
        {totalCount === 0 ? (
          <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
            暂无任务，点击上方「+ 新建工作区」开始
          </Text>
        ) : (
          <>
            {/* Group 1: 待处理 (only appears when tasks need your attention) */}
            {pendingRefs.length > 0 ? (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Text style={[styles.sectionTitle, { color: "#d97706" }]}>
                    待处理 · {pendingRefs.length}
                  </Text>
                </View>
                {pendingRefs.map((ref) => (
                  <TaskRow
                    key={ref.key}
                    workspaceRef={ref}
                    activeWorkspaceId={activeWorkspaceId}
                    childrenByParent={childrenByParent}
                    runningWorkspaceKeys={runningWorkspaceKeys}
                    search={search}
                    planSummary={summaryByRoot.get(ref.id)}
                    theme={theme}
                    onOpenWorkspace={handleOpenWorkspace}
                    onOpenProgressMap={handleOpenProgressMap}
                  />
                ))}
              </View>
            ) : null}

            {/* Group 2: 进行中 */}
            {activeRefs.length > 0 ? (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Text style={[styles.sectionTitle, { color: theme.colors.foregroundMuted }]}>
                    进行中 · {activeRefs.length}
                  </Text>
                </View>
                {activeRefs.map((ref) => (
                  <TaskRow
                    key={ref.key}
                    workspaceRef={ref}
                    activeWorkspaceId={activeWorkspaceId}
                    childrenByParent={childrenByParent}
                    runningWorkspaceKeys={runningWorkspaceKeys}
                    search={search}
                    planSummary={summaryByRoot.get(ref.id)}
                    theme={theme}
                    onOpenWorkspace={handleOpenWorkspace}
                    onOpenProgressMap={handleOpenProgressMap}
                  />
                ))}
              </View>
            ) : null}

            {/* Group 3: 已暂停 (collapsed by default) */}
            {pausedRefs.length > 0 ? (
              <View style={[styles.section, styles.completedSection, { borderTopColor: theme.colors.border }]}>
                <Pressable
                  onPress={() => setPausedExpanded((prev) => !prev)}
                  style={styles.sectionHeaderPressable}
                >
                  <Text style={[styles.sectionTitle, { color: theme.colors.foregroundMuted }]}>
                    {pausedExpanded ? "▾" : "▸"} 已暂停 · {pausedRefs.length}
                  </Text>
                </Pressable>
                {pausedExpanded
                  ? pausedRefs.map((ref) => (
                      <TaskRow
                        key={ref.key}
                        workspaceRef={ref}
                        activeWorkspaceId={activeWorkspaceId}
                        childrenByParent={childrenByParent}
                        runningWorkspaceKeys={runningWorkspaceKeys}
                        search={search}
                        planSummary={summaryByRoot.get(ref.id)}
                        theme={theme}
                        onOpenWorkspace={handleOpenWorkspace}
                        onOpenProgressMap={handleOpenProgressMap}
                      />
                    ))
                  : null}
              </View>
            ) : null}

            {/* Group 4: 已完成 (collapsed by default so completed tasks don't distract) */}
            {completedRefs.length > 0 ? (
              <View style={[styles.section, styles.completedSection, { borderTopColor: theme.colors.border }]}>
                <Pressable
                  onPress={() => setCompletedExpanded((prev) => !prev)}
                  style={styles.sectionHeaderPressable}
                >
                  <Text style={[styles.sectionTitle, { color: theme.colors.foregroundMuted }]}>
                    {completedExpanded ? "▾" : "▸"} 已完成 · {completedRefs.length}
                  </Text>
                </Pressable>
                {completedExpanded
                  ? completedRefs.map((ref) => (
                      <TaskRow
                        key={ref.key}
                        workspaceRef={ref}
                        activeWorkspaceId={activeWorkspaceId}
                        childrenByParent={childrenByParent}
                        runningWorkspaceKeys={runningWorkspaceKeys}
                        search={search}
                        planSummary={summaryByRoot.get(ref.id)}
                        theme={theme}
                        onOpenWorkspace={handleOpenWorkspace}
                        onOpenProgressMap={handleOpenProgressMap}
                      />
                    ))
                  : null}
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  secretaryBarWrap: {
    paddingHorizontal: 10,
    paddingTop: 8,
  },
  secretaryTrigger: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
  },
  secretaryTriggerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  secretaryTriggerTitle: {
    fontSize: 12.5,
    fontWeight: "600",
  },
  secretaryBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 999,
    backgroundColor: "#d97706",
  },
  secretaryBadgeText: {
    color: "#ffffff",
    fontSize: 10,
    fontWeight: "600",
  },
  shortcutHint: {
    fontSize: 11,
    fontWeight: "500",
  },
  searchWrap: {
    paddingHorizontal: 10,
    paddingTop: 8,
    paddingBottom: 6,
  },
  searchInput: {
    fontSize: 12,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
  },
  list: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: 8,
    paddingBottom: 16,
    gap: 10,
  },
  emptyText: {
    fontSize: 12,
    textAlign: "center",
    paddingVertical: 28,
  },
  section: {
    gap: 3,
  },
  completedSection: {
    marginTop: 4,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  sectionHeader: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  sectionHeaderPressable: {
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: "600",
  },
  taskCard: {
    paddingHorizontal: 9,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    gap: 4,
  },
  taskTopRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 20,
  },
  taskTitleArea: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    flexShrink: 0,
  },
  completedCheck: {
    fontSize: 11,
    fontWeight: "700",
    width: 11,
    textAlign: "center",
  },
  taskTitle: {
    flex: 1,
    fontSize: 12.5,
  },
  inlineRenameInput: {
    flex: 1,
    fontSize: 12.5,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    borderWidth: 1,
  },
  stateBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    borderRadius: 4,
  },
  stateBadgeText: {
    fontSize: 9.5,
    fontWeight: "600",
  },
  inlineActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  iconBtn: {
    width: 20,
    height: 20,
    borderRadius: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  iconBtnText: {
    fontSize: 11,
    fontWeight: "600",
  },
  taskMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 13,
    gap: 6,
  },
  taskMetaText: {
    flex: 1,
    fontSize: 11,
  },
  diffMini: {
    fontSize: 10.5,
    fontWeight: "500",
  },
  inlineArchiveBar: {
    marginTop: 4,
    paddingTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  inlineArchiveText: {
    fontSize: 11,
    flex: 1,
  },
  inlineArchiveBtns: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  tinyBtn: {
    paddingHorizontal: 7,
    paddingVertical: 2.5,
    borderRadius: 4,
    borderWidth: 1,
  },
  tinyBtnText: {
    fontSize: 10.5,
    fontWeight: "500",
  },
});
