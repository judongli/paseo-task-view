import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { PluginTheme, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import {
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
  isActiveTaskBucket,
  isPendingTaskState,
  leaderRosterLiveStateSchema,
  readTaskBucketFromMetadata,
  resolveTaskLiveState,
  taskStatePriority,
  type LeaderRosterLiveState,
} from "../shared/secretary-contracts";
import type { PluginWorkspaceLayoutHandle } from "./layout-bridge";
import {
  getLastWorkspaceId,
  registerReturnToWorkspaceHandler,
  rememberLastWorkspaceId,
} from "./secretary-nav-bridge";
import { useTaskStates } from "./task-states";
import { readTaskParentId } from "./task-tree";
import { pressPoint, SecretaryTaskContextMenu, TaskRenameInput, type MenuTarget } from "./secretary-task-context-menu";

interface TaskLiveState {
  readonly badgeLabel: string | null;
  readonly color: string;
  readonly badgeBg: string;
  readonly badgeText: string;
  readonly pulsing: boolean;
}

function styleTaskLiveState(liveState: LeaderRosterLiveState, theme: PluginTheme): TaskLiveState {
  if (liveState === "needs_input") {
    return {
      badgeLabel: "待回复",
      color: "#ea580c",
      badgeBg: "#ea580c",
      badgeText: "#ffffff",
      pulsing: true,
    };
  }
  if (liveState === "running") {
    return {
      badgeLabel: "运行中",
      color: "#2563eb",
      badgeBg: "#2563eb",
      badgeText: "#ffffff",
      pulsing: true,
    };
  }
  if (liveState === "pending_review") {
    return {
      badgeLabel: "待验收",
      color: "#d97706",
      badgeBg: "#d97706",
      badgeText: "#ffffff",
      pulsing: true,
    };
  }
  if (liveState === "failed") {
    return {
      badgeLabel: "异常",
      color: theme.colors.statusDanger,
      badgeBg: theme.colors.statusDanger,
      badgeText: "#ffffff",
      pulsing: false,
    };
  }
  if (liveState === "attention") {
    return {
      badgeLabel: "待查看",
      color: "#d97706",
      badgeBg: "rgba(217, 119, 6, 0.14)",
      badgeText: "#b45309",
      pulsing: true,
    };
  }
  return {
    badgeLabel: null,
    color: theme.colors.statusSuccess,
    badgeBg: "transparent",
    badgeText: theme.colors.foregroundMuted,
    pulsing: false,
  };
}

const AUTONOMOUS_GROUP_PREFIX = "autonomous:";

const orderedTaskStates = [...leaderRosterLiveStateSchema.options].sort(
  (a, b) => taskStatePriority[a] - taskStatePriority[b],
);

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
  liveState: LeaderRosterLiveState;
  search: string;
  planSummary?: TaskPlanSummary;
  theme: PluginTheme;
  renaming: boolean;
  onOpenWorkspace: (ref: WorkspaceRef) => void;
  onOpenTaskState: (ref: WorkspaceRef) => void;
  onOpenMenu: (target: MenuTarget) => void;
  onFinishRename: () => void;
  onError: (message: string) => void;
}

function TaskRow({
  workspaceRef,
  activeWorkspaceId,
  liveState,
  search,
  planSummary,
  theme,
  renaming,
  onOpenWorkspace,
  onOpenTaskState,
  onOpenMenu,
  onFinishRename,
  onError,
}: TaskRowProps) {
  const ws = useWorkspace(workspaceRef);
  const { id: rootId, hostId } = workspaceRef;

  const childQuery = useMemo(
    (): Query<PluginWorkspaceSnapshot> & { groupBy?: undefined } => ({
      hosts: [hostId],
      where: (candidate) =>
        !candidate.background &&
        candidate.id !== rootId &&
        (candidate.parentWorkspace?.id === rootId ||
          readTaskParentId(candidate.metadata) === rootId),
    }),
    [hostId, rootId],
  );
  const childRefs = useWorkspaces(childQuery);

  const [hovered, setHovered] = useState(false);

  const isSelected =
    activeWorkspaceId === rootId || childRefs.some((c) => c.id === activeWorkspaceId);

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

  const bucket = readTaskBucketFromMetadata(ws.metadata);
  const completed = bucket === "completed";
  const paused = bucket === "paused";
  const isActiveBucket = isActiveTaskBucket(bucket);
  const pending = isActiveBucket && isPendingTaskState(liveState);
  const state = styleTaskLiveState(liveState, theme);
  const label = ws.title?.trim() || ws.name || ws.projectDisplayName;
  const adds = ws.diffStat?.additions ?? 0;
  const dels = ws.diffStat?.deletions ?? 0;
  const hasDiff = adds > 0 || dels > 0;
  const branchCount = childRefs.length + 1;
  // Touch has no hover, so native platforms always show the entry point.
  const showMenuButton = !renaming && (Platform.OS !== "web" || hovered || isSelected);

  return (
    <View testID={`task-sidebar-row-${rootId}`}>
      <View
        // RN Web Pressable hover is exclusive: entering a nested Pressable ends its parent's hover.
        {...(Platform.OS === "web" ? {
          onMouseEnter: () => setHovered(true),
          onMouseLeave: () => setHovered(false),
          ...(renaming ? {} : {
            onContextMenu: (event: React.MouseEvent) => {
              event.preventDefault();
              event.stopPropagation();
              onOpenMenu({ id: rootId, ref: workspaceRef, x: event.clientX, y: event.clientY });
            },
          }),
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
              pending
                ? state.color
                : isSelected
                  ? theme.colors.border
                  : "transparent",
            opacity: Boolean(ws.archivingAt) ? 0.55 : isActiveBucket ? 1 : 0.78,
          },
        ]}
      >
        {!renaming ? (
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
          <View pointerEvents={renaming ? "box-none" : "none"} style={styles.taskTitleArea}>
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

            {renaming ? (
              <TaskRenameInput workspace={ws} theme={theme} onFinish={onFinishRename} onError={onError} />
            ) : (
              <Text
                testID="task-sidebar-title"
                numberOfLines={1}
                style={[
                  styles.taskTitle,
                  {
                    color: theme.colors.foreground,
                    fontWeight:
                      isSelected || pending ? "600" : "500",
                  },
                ]}
              >
                {label}
              </Text>
            )}
          </View>

          {!renaming && isActiveBucket && state.badgeLabel ? (
            <Pressable
              testID={`task-sidebar-state-${liveState}`}
              onPress={() => onOpenTaskState(ws.ref)}
              style={[styles.stateBadge, { backgroundColor: state.badgeBg }]}
            >
              <Text style={[styles.stateBadgeText, { color: state.badgeText }]}>
                {state.badgeLabel}
              </Text>
            </Pressable>
          ) : null}

          {showMenuButton ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`「${label}」任务菜单`}
              testID={`task-sidebar-menu-${rootId}`}
              onPress={(event) => onOpenMenu({ id: rootId, ref: workspaceRef, ...pressPoint(event) })}
              hitSlop={6}
              style={styles.menuBtn}
            >
              <Text style={[styles.iconBtnText, { color: theme.colors.foregroundMuted }]}>···</Text>
            </Pressable>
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
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  const finishRename = useCallback(() => setRenamingId(null), []);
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

  const taskStates = useTaskStates();
  // Group by the exact state used by the row and keyboard navigation. A
  // workspace indicator is only a fallback while the server has no entry.
  const rootQuery = useMemo(() => ({
    where: (ws: PluginWorkspaceSnapshot) =>
      !ws.background && !ws.parentWorkspace && readTaskParentId(ws.metadata) === null,
    groupBy: (ws: PluginWorkspaceSnapshot) => {
      const bucket = readTaskBucketFromMetadata(ws.metadata);
      if (bucket === "paused" || bucket === "completed") return bucket;
      const state = taskStates.get(ws.id) ?? resolveTaskLiveState({
        rawStatus: ws.indicator,
        isRunning: ws.indicator === "running",
        summary: summaryByRoot.get(ws.id),
      });
      // Autonomous tasks keep their live state but live in their own section.
      return bucket === "autonomous" ? `${AUTONOMOUS_GROUP_PREFIX}${state}` : state;
    },
    orderBy: (a: PluginWorkspaceSnapshot, b: PluginWorkspaceSnapshot) =>
      (b.lastPromptAt ?? b.createdAt ?? "").localeCompare(a.lastPromptAt ?? a.createdAt ?? ""),
  }), [taskStates, summaryByRoot]);
  const groups = useWorkspaces(rootQuery);
  const { autonomousRefs, pendingRefs, activeRefs, pausedRefs, completedRefs, stateByKey, workspaceRefById } = useMemo(() => {
    const byGroup = new Map(groups.map(({ key, items }) => [key, items]));
    const autonomousRefs: WorkspaceRef[] = [];
    const pendingRefs: WorkspaceRef[] = [];
    const activeRefs: WorkspaceRef[] = [];
    const stateByKey = new Map<string, LeaderRosterLiveState>();
    for (const state of orderedTaskStates) {
      for (const ref of byGroup.get(`${AUTONOMOUS_GROUP_PREFIX}${state}`) ?? []) {
        autonomousRefs.push(ref);
        stateByKey.set(ref.key, state);
      }
      const section = isPendingTaskState(state) ? pendingRefs : activeRefs;
      for (const ref of byGroup.get(state) ?? []) {
        section.push(ref);
        stateByKey.set(ref.key, state);
      }
    }
    const pausedRefs = byGroup.get("paused") ?? [];
    const completedRefs = byGroup.get("completed") ?? [];
    const workspaceRefById = new Map<string, WorkspaceRef>();
    for (const { items } of groups) {
      for (const ref of items) workspaceRefById.set(ref.id, ref);
    }
    return { autonomousRefs, pendingRefs, activeRefs, pausedRefs, completedRefs, stateByKey, workspaceRefById };
  }, [groups]);
  // Cmd+Shift+] order follows the sidebar: ordinary pending tasks, then pending autonomous tasks.
  const navigationRefs = useMemo(
    () => [
      ...pendingRefs,
      ...autonomousRefs.filter((ref) => isPendingTaskState(stateByKey.get(ref.key) ?? "idle")),
    ],
    [pendingRefs, autonomousRefs, stateByKey],
  );

  const handleOpenWorkspace = useCallback(
    (ref: WorkspaceRef) => {
      navigation.openWorkspace(ref);
      dismiss();
    },
    [dismiss, navigation],
  );

  const handleOpenTaskState = useCallback(
    (ref: WorkspaceRef) => {
      handleOpenWorkspace(ref);
      if (stateByKey.get(ref.key) !== "pending_review") return;
      setTimeout(() => {
        const targetLayout = getWorkspaceLayout(ref.id);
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
    [getWorkspaceLayout, handleOpenWorkspace, stateByKey],
  );

  const handleJumpNextPending = useCallback(() => {
    if (navigationRefs.length === 0) return;
    const currentIdx = navigationRefs.findIndex((r) => r.id === activeWorkspaceId);
    const nextRef = navigationRefs[(currentIdx + 1) % navigationRefs.length];
    handleOpenTaskState(nextRef);
  }, [activeWorkspaceId, handleOpenTaskState, navigationRefs]);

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

  // Cmd/Ctrl+Shift+] cycles through pending rows in their displayed order.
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
  }, [handleJumpNextPending]);

  const renderRow = (ref: WorkspaceRef) => (
    <TaskRow
      key={ref.key}
      workspaceRef={ref}
      activeWorkspaceId={activeWorkspaceId}
      liveState={stateByKey.get(ref.key) ?? "idle"}
      search={search}
      planSummary={summaryByRoot.get(ref.id)}
      theme={theme}
      renaming={renamingId === ref.id}
      onOpenWorkspace={handleOpenWorkspace}
      onOpenTaskState={handleOpenTaskState}
      onOpenMenu={setMenu}
      onFinishRename={finishRename}
      onError={setNotice}
    />
  );

  const totalCount = autonomousRefs.length + pendingRefs.length + activeRefs.length + pausedRefs.length + completedRefs.length;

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

      <ScrollView
        style={styles.list}
        contentContainerStyle={styles.listContent}
        onScroll={menu ? closeMenu : undefined}
      >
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
                {pendingRefs.map(renderRow)}
              </View>
            ) : null}

            {/* Group 2: 处理 */}
            {activeRefs.length > 0 ? (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Text style={[styles.sectionTitle, { color: theme.colors.foregroundMuted }]}>
                    处理 · {activeRefs.length}
                  </Text>
                </View>
                {activeRefs.map(renderRow)}
              </View>
            ) : null}

            {autonomousRefs.length > 0 && pendingRefs.length + activeRefs.length > 0 ? (
              <View style={[styles.groupDivider, { backgroundColor: theme.colors.border }]} />
            ) : null}

            {/* Leader 自主执行 (user-marked; keeps live state, neutral styling) */}
            {autonomousRefs.length > 0 ? (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Text
                    testID="task-sidebar-autonomous-title"
                    style={[styles.sectionTitle, { color: theme.colors.foreground, fontWeight: "700" }]}
                  >
                    Leader 自主执行 · {autonomousRefs.length}
                  </Text>
                </View>
                {autonomousRefs.map(renderRow)}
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
                  ? pausedRefs.map(renderRow)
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
                  ? completedRefs.map(renderRow)
                  : null}
              </View>
            ) : null}
          </>
        )}
      </ScrollView>

      {notice ? (
        <Text style={[styles.emptyText, { color: theme.colors.statusDanger }]}>{notice}</Text>
      ) : null}

      {menu && workspaceRefById.has(menu.id) ? (
        <SecretaryTaskContextMenu
          key={`menu-${menu.id}`}
          target={menu}
          theme={theme}
          showOpenWorkspace={false}
          onClose={closeMenu}
          onRename={(workspace) => setRenamingId(workspace.id)}
          onOpen={(id) => {
            const ref = workspaceRefById.get(id);
            if (ref) handleOpenWorkspace(ref);
          }}
          onError={setNotice}
        />
      ) : null}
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
  stateBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    borderRadius: 4,
  },
  stateBadgeText: {
    fontSize: 9.5,
    fontWeight: "600",
  },
  menuBtn: {
    flexShrink: 0,
    paddingHorizontal: 3,
  },
  groupDivider: {
    height: 1,
    marginHorizontal: 10,
    marginVertical: 4,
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
});
