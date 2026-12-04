import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  useComposers,
  useRpc,
  useSubscription,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import {
  computePlanLayers,
  findReadyNodeIds,
  getPlanRpc,
  readReportImageRpc,
  reviewGoalRpc,
  summarizePlanProgress,
  toggleCriterionRpc,
  watchPlanSubscription,
  type PlanNode,
  type PlanNodeStatus,
  type ReportScreenshot,
  type TaskPlan,
} from "../shared/plan-contracts";
import {
  openNativeWorktreeInPlace,
  useSafeWorkspaceLayout,
  type NativeWorktreePanelKind,
} from "./layout-bridge";

interface NodeStatusStyle {
  label: string;
  symbol: string;
  accentColor: string;
  borderColor: string;
  badgeBg: string;
  badgeText: string;
  dashed: boolean;
  pulsing: boolean;
}

function getNodeStatusStyle(
  status: PlanNodeStatus,
  theme: PluginTheme,
  isGoal: boolean,
): NodeStatusStyle {
  switch (status) {
    case "planned":
      return {
        label: isGoal ? "待抵达" : "规划中",
        symbol: "○",
        accentColor: theme.colors.foregroundMuted,
        borderColor: theme.colors.border,
        badgeBg: theme.colors.surface2,
        badgeText: theme.colors.foregroundMuted,
        dashed: true,
        pulsing: false,
      };
    case "in_progress":
      return {
        label: "执行中",
        symbol: "●",
        accentColor: "#2563eb",
        borderColor: "#2563eb",
        badgeBg: "#2563eb",
        badgeText: "#ffffff",
        dashed: false,
        pulsing: true,
      };
    case "pending_review":
      return {
        label: "待验收",
        symbol: "●",
        accentColor: "#d97706",
        borderColor: "#d97706",
        badgeBg: "#d97706",
        badgeText: "#ffffff",
        dashed: false,
        pulsing: true,
      };
    case "done":
      return {
        label: isGoal ? "已达成" : "已验收",
        symbol: "✓",
        accentColor: theme.colors.statusSuccess,
        borderColor: theme.colors.statusSuccess,
        badgeBg: theme.colors.statusSuccess,
        badgeText: "#ffffff",
        dashed: false,
        pulsing: false,
      };
    case "needs_reverify":
      return {
        label: "需复验",
        symbol: "⚠",
        accentColor: theme.colors.statusWarning,
        borderColor: theme.colors.statusWarning,
        badgeBg: theme.colors.statusWarning,
        badgeText: "#111111",
        dashed: true,
        pulsing: false,
      };
    case "failed":
      return {
        label: "未通过",
        symbol: "✕",
        accentColor: theme.colors.statusDanger,
        borderColor: theme.colors.statusDanger,
        badgeBg: theme.colors.statusDanger,
        badgeText: "#ffffff",
        dashed: false,
        pulsing: false,
      };
  }
}

/** Subtle breathing dot for live running (`in_progress`) and ready-to-review (`pending_review`) states. */
function PulseDot({ color, size = 6 }: { color: string; size?: number }) {
  const opacity = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.28,
          duration: 850,
          useNativeDriver: false,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 850,
          useNativeDriver: false,
        }),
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

function ReportScreenshotCard({
  shot,
  theme,
  onExpand,
}: {
  shot: ReportScreenshot;
  theme: PluginTheme;
  onExpand: (dataUrl: string, caption: string) => void;
}) {
  const readImage = useRpc(readReportImageRpc);
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setDataUrl(null);
    setErr(null);
    void readImage({ path: shot.path })
      .then((res) => {
        if (active) setDataUrl(res.dataUrl);
      })
      .catch((e) => {
        if (active) setErr(e instanceof Error ? e.message : String(e));
      });
    return () => {
      active = false;
    };
  }, [readImage, shot.path]);

  return (
    <View
      style={[
        styles.shotCard,
        { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
      ]}
    >
      {dataUrl ? (
        <Pressable onPress={() => onExpand(dataUrl, shot.caption)}>
          <Image
            source={{ uri: dataUrl }}
            resizeMode="contain"
            style={[styles.shotImage, { backgroundColor: theme.colors.surface2 }]}
          />
        </Pressable>
      ) : err ? (
        <View style={[styles.shotPlaceholder, { backgroundColor: theme.colors.surface2 }]}>
          <Text style={[styles.mutedHint, { color: theme.colors.statusDanger }]}>
            截图加载失败：{err}
          </Text>
        </View>
      ) : (
        <View style={[styles.shotPlaceholder, { backgroundColor: theme.colors.surface2 }]}>
          <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
        </View>
      )}
      {shot.caption ? (
        <Text style={[styles.shotCaption, { color: theme.colors.foregroundMuted }]}>
          {shot.caption}
        </Text>
      ) : null}
    </View>
  );
}

interface NodeDetailProps {
  node: PlanNode;
  theme: PluginTheme;
  showBackHeader: boolean;
  onBack: () => void;
  onToggleCriterion: (node: PlanNode, criterionId: string, nextPassed: boolean) => void;
  onReviewGoal: (node: PlanNode, approved: boolean) => void;
  onOpenWorktree: (targetWorkspaceId: string, kind: NativeWorktreePanelKind) => void;
  onSendToLeader: (text: string) => void;
}

/**
 * Clean, distraction-free Node Detail View:
 *  - Path nodes: shows automated verification evidence (no manual gating required)
 *  - Goal node: highlights final human acceptance with one-click Approve / Reject,
 *    and once accepted, invites extending a new Goal from this path.
 */
function NodeDetailView({
  node,
  theme,
  showBackHeader,
  onBack,
  onToggleCriterion,
  onReviewGoal,
  onOpenWorktree,
  onSendToLeader,
}: NodeDetailProps) {
  const isGoal = node.role === "goal";
  const st = getNodeStatusStyle(node.status, theme, isGoal);
  const passedCount = node.acceptanceCriteria.filter((c) => c.passed).length;
  const description = node.method.trim() || node.goal.trim();
  const reportSummary = node.report?.summary?.trim() || node.verificationSummary?.trim() || "";
  const reportScreenshots = node.report?.screenshots ?? [];
  const hasReport = Boolean(reportSummary || reportScreenshots.length > 0);
  const [lightbox, setLightbox] = useState<{ dataUrl: string; caption: string } | null>(null);

  return (
    <View style={[styles.detailContainer, { backgroundColor: theme.colors.surface0 }]}>
      <Modal
        visible={lightbox !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setLightbox(null)}
      >
        <Pressable style={styles.lightboxBackdrop} onPress={() => setLightbox(null)}>
          <View style={styles.lightboxInner}>
            {lightbox ? (
              <>
                <Image
                  source={{ uri: lightbox.dataUrl }}
                  resizeMode="contain"
                  style={styles.lightboxImage}
                />
                {lightbox.caption ? (
                  <Text style={styles.lightboxCaption}>{lightbox.caption}</Text>
                ) : null}
              </>
            ) : null}
            <Text style={styles.lightboxHint}>点击任意处关闭</Text>
          </View>
        </Pressable>
      </Modal>

      <View style={[styles.detailTopBar, { borderBottomColor: theme.colors.border }]}>
        {showBackHeader ? (
          <Pressable onPress={onBack} style={styles.backBtn}>
            <Text style={[styles.backBtnText, { color: theme.colors.foregroundMuted }]}>
              ← 返回进展图
            </Text>
          </Pressable>
        ) : (
          <Text style={[styles.backBtnText, { color: theme.colors.foregroundMuted }]}>
            {isGoal ? "★ 最终目标" : "节点详情"}
          </Text>
        )}
        <View style={styles.detailStatusRow}>
          {st.pulsing ? (
            <PulseDot color={st.accentColor} size={7} />
          ) : (
            <Text style={[styles.detailStatusSymbol, { color: st.accentColor }]}>{st.symbol}</Text>
          )}
          <Text style={[styles.detailStatusLabel, { color: st.accentColor }]}>{st.label}</Text>
        </View>
      </View>

      <ScrollView style={styles.detailScroll} contentContainerStyle={styles.detailContent}>
        <View style={styles.detailHero}>
          {isGoal ? (
            <Text style={[styles.detailRoleTag, { color: theme.colors.accent }]}>
              ★ 当前最终目标
            </Text>
          ) : null}

          <Text style={[styles.detailTitle, { color: theme.colors.foreground }]}>{node.title}</Text>

          {description ? (
            <Text style={[styles.detailSummary, { color: theme.colors.foregroundMuted }]}>
              {description}
            </Text>
          ) : null}

          {node.failureReason ? (
            <Text style={[styles.failureLine, { color: theme.colors.statusDanger }]}>
              未通过：{node.failureReason}
            </Text>
          ) : null}
        </View>

        {/* Acceptance Report (summary + real screenshots) */}
        {hasReport && (isGoal || reportScreenshots.length > 0) ? (
          <View style={styles.detailBlock}>
            <View style={styles.sectionHeaderRow}>
              <Text style={[styles.detailLabel, { color: theme.colors.foregroundMuted }]}>
                验收报告
              </Text>
              {reportScreenshots.length > 0 ? (
                <Text style={[styles.sectionCount, { color: theme.colors.foregroundMuted }]}>
                  {reportScreenshots.length} 张截图 · 点击放大
                </Text>
              ) : null}
            </View>

            {reportSummary ? (
              <View
                style={[
                  styles.reportSummaryBox,
                  {
                    backgroundColor: theme.colors.surface1,
                    borderColor:
                      isGoal && node.status === "pending_review" ? "#d97706" : theme.colors.border,
                  },
                ]}
              >
                <Text style={[styles.reportSummaryText, { color: theme.colors.foreground }]}>
                  {reportSummary}
                </Text>
              </View>
            ) : null}

            {reportScreenshots.length > 0 ? (
              <View style={styles.shotList}>
                {reportScreenshots.map((shot, i) => (
                  <ReportScreenshotCard
                    key={`${shot.path}-${i}`}
                    shot={shot}
                    theme={theme}
                    onExpand={(dataUrl, caption) => setLightbox({ dataUrl, caption })}
                  />
                ))}
              </View>
            ) : null}
          </View>
        ) : null}

        <View style={styles.detailBlock}>
          <View style={styles.sectionHeaderRow}>
            <Text style={[styles.detailLabel, { color: theme.colors.foregroundMuted }]}>
              {isGoal ? "验收清单" : "自动验收记录"}
            </Text>
            <Text style={[styles.sectionCount, { color: theme.colors.foregroundMuted }]}>
              {passedCount}/{node.acceptanceCriteria.length}
            </Text>
          </View>

          {node.acceptanceCriteria.length === 0 ? (
            <Text style={[styles.mutedHint, { color: theme.colors.foregroundMuted }]}>
              暂无验收条件
            </Text>
          ) : (
            <View style={styles.criteriaGroup}>
              {node.acceptanceCriteria.map((criterion) => {
                const isManualWaiting =
                  isGoal && criterion.kind === "manual" && !criterion.passed;
                return (
                  <View
                    key={criterion.id}
                    style={[styles.criterionItem, { borderBottomColor: theme.colors.border }]}
                  >
                    <Pressable
                      onPress={() => onToggleCriterion(node, criterion.id, !criterion.passed)}
                      style={styles.criterionRow}
                    >
                      <View
                        style={[
                          styles.checkbox,
                          {
                            borderColor: criterion.passed
                              ? theme.colors.statusSuccess
                              : isManualWaiting
                                ? "#d97706"
                                : theme.colors.border,
                            backgroundColor: criterion.passed
                              ? theme.colors.statusSuccess
                              : "transparent",
                          },
                        ]}
                      >
                        <Text style={styles.checkboxMark}>{criterion.passed ? "✓" : ""}</Text>
                      </View>
                      <View style={styles.criterionBody}>
                        <Text
                          style={[
                            styles.criterionText,
                            {
                              color: theme.colors.foreground,
                              opacity: criterion.passed ? 0.72 : 1,
                            },
                          ]}
                        >
                          {criterion.text}
                        </Text>
                        {isManualWaiting ? (
                          <Text style={[styles.manualHint, { color: "#d97706" }]}>
                            需你确认 · 点此勾选
                          </Text>
                        ) : null}
                      </View>
                    </Pressable>

                    {criterion.evidence ? (
                      <Text
                        numberOfLines={3}
                        style={[styles.evidenceLine, { color: theme.colors.foregroundMuted }]}
                      >
                        {criterion.evidence}
                      </Text>
                    ) : null}
                  </View>
                );
              })}
            </View>
          )}
        </View>

        {/* Primary human acceptance actions on the Goal node */}
        {isGoal && node.status === "pending_review" ? (
          <View style={styles.goalActionRow}>
            <Pressable
              onPress={() => onReviewGoal(node, true)}
              style={[styles.approveBtn, { backgroundColor: theme.colors.statusSuccess }]}
            >
              <Text style={styles.approveBtnText}>✓ 验收通过</Text>
            </Pressable>
            <Pressable
              onPress={() => onReviewGoal(node, false)}
              style={[styles.rejectBtn, { borderColor: theme.colors.border }]}
            >
              <Text style={[styles.rejectBtnText, { color: theme.colors.statusDanger }]}>
                打回修改
              </Text>
            </Pressable>
          </View>
        ) : null}

        <View style={[styles.detailFooter, { borderTopColor: theme.colors.border }]}>
          {node.workspaceId ? (
            <View style={styles.branchShortcutRow}>
              <Text
                numberOfLines={1}
                style={[styles.branchNameLabel, { color: theme.colors.foregroundMuted }]}
              >
                ⎇ {node.branch || "工作树"}
              </Text>
              <View style={styles.linkGroup}>
                <Pressable onPress={() => onOpenWorktree(node.workspaceId!, "files")}>
                  <Text style={[styles.linkBtnText, { color: theme.colors.foreground }]}>文件</Text>
                </Pressable>
                <Pressable onPress={() => onOpenWorktree(node.workspaceId!, "changes")}>
                  <Text style={[styles.linkBtnText, { color: theme.colors.foreground }]}>更改</Text>
                </Pressable>
                <Pressable onPress={() => onOpenWorktree(node.workspaceId!, "diff")}>
                  <Text style={[styles.linkBtnText, { color: theme.colors.foreground }]}>Diff</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          <Pressable
            onPress={() =>
              onSendToLeader(`关于进展图节点「${node.title}」（id: ${node.id}）：`)
            }
            style={[styles.discussBtn, { borderColor: theme.colors.border }]}
          >
            <Text style={[styles.discussBtnText, { color: theme.colors.foreground }]}>
              发给 Leader 讨论
            </Text>
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}

export function ProgressMapPanel({ workspaceId, theme }: PluginWorkspacePanelProps) {
  const getPlan = useRpc(getPlanRpc);
  const toggleCriterion = useRpc(toggleCriterionRpc);
  const reviewGoal = useRpc(reviewGoalRpc);
  const layout = useSafeWorkspaceLayout(workspaceId);
  const composerSelector = useMemo(() => ({ focused: true as const }), []);
  const composers = useComposers(composerSelector);

  const [panelWidth, setPanelWidth] = useState(360);
  const [plan, setPlan] = useState<TaskPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const isWide = panelWidth >= 620;

  const handleLayout = useCallback((e: LayoutChangeEvent) => {
    setPanelWidth(e.nativeEvent.layout.width);
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2600);
  }, []);

  const refreshPlan = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getPlan({ workspaceId });
      setPlan(res.plan);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [getPlan, workspaceId]);

  useEffect(() => {
    void refreshPlan();
  }, [refreshPlan]);

  const watchInput = useMemo(() => ({ workspaceId }), [workspaceId]);
  const subState = useSubscription(
    watchPlanSubscription,
    watchInput,
    useCallback((event: { plan: TaskPlan }) => {
      setPlan(event.plan);
      setLoading(false);
      setError(null);
    }, []),
  );

  const nodes = plan?.nodes ?? [];
  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const layers = useMemo(() => computePlanLayers(nodes), [nodes]);
  const readySet = useMemo(() => new Set(findReadyNodeIds(nodes)), [nodes]);
  const progress = useMemo(() => summarizePlanProgress(nodes), [nodes]);

  const selectedNode: PlanNode | null = selectedNodeId
    ? (nodeById.get(selectedNodeId) ?? null)
    : null;

  const handleOpenBeside = useCallback(() => {
    if (!layout) return;
    try {
      layout.open(
        { panelId: "paseo-task-view/task-map", params: {} },
        { placement: { type: "beside" }, intent: "reveal" },
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  }, [layout, showToast]);

  const handleOpenWorktree = useCallback(
    (targetWorkspaceId: string, kind: NativeWorktreePanelKind) => {
      if (!layout) {
        showToast("当前宿主不支持切换原生面板");
        return;
      }
      const res = openNativeWorktreeInPlace({
        layout,
        hostWorkspaceId: workspaceId,
        targetWorkspaceId,
        kind,
      });
      if (!res.ok) showToast(res.error);
    },
    [layout, showToast, workspaceId],
  );

  const handleSendToLeader = useCallback(
    (promptText: string) => {
      const targetComposer = composers[0];
      if (!targetComposer) {
        showToast("未找到当前对话输入框");
        return;
      }
      targetComposer.insertText(promptText);
      void targetComposer.focus().catch(() => {});
    },
    [composers, showToast],
  );

  const handleToggleCriterion = useCallback(
    async (node: PlanNode, criterionId: string, nextPassed: boolean) => {
      try {
        const res = await toggleCriterion({
          workspaceId,
          nodeId: node.id,
          criterionId,
          passed: nextPassed,
        });
        setPlan(res.plan);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [showToast, toggleCriterion, workspaceId],
  );

  const handleReviewGoal = useCallback(
    async (node: PlanNode, approved: boolean) => {
      try {
        const res = await reviewGoal({
          workspaceId,
          nodeId: node.id,
          approved,
          comment: approved ? "用户已确认验收通过" : "用户打回修改",
        });
        setPlan(res.plan);
        if (approved) {
          showToast(`目标「${node.title}」已验收通过`);
        } else {
          handleSendToLeader(`目标「${node.title}」验收打回，需要继续修改：`);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [handleSendToLeader, reviewGoal, showToast, workspaceId],
  );

  // Full-height clean detail page when clicking a node in narrow Explorer
  if (selectedNode && !isWide) {
    return (
      <View onLayout={handleLayout} style={styles.container}>
        <NodeDetailView
          node={selectedNode}
          theme={theme}
          showBackHeader
          onBack={() => setSelectedNodeId(null)}
          onToggleCriterion={(n, cId, passed) => void handleToggleCriterion(n, cId, passed)}
          onReviewGoal={(n, approved) => void handleReviewGoal(n, approved)}
          onOpenWorktree={handleOpenWorktree}
          onSendToLeader={handleSendToLeader}
        />
      </View>
    );
  }

  const pct = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <View
      onLayout={handleLayout}
      style={[styles.container, { backgroundColor: theme.colors.surface0 }]}
    >
      {/* Top Toolbar */}
      <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
        <View style={styles.headerLeft}>
          <Text numberOfLines={1} style={[styles.headerTitle, { color: theme.colors.foreground }]}>
            {plan?.title?.trim() || "任务进展图"}
          </Text>
          {progress.total > 0 ? (
            <View
              style={[
                styles.progressBadge,
                { backgroundColor: theme.colors.surface2, borderColor: theme.colors.border },
              ]}
            >
              <Text style={[styles.progressBadgeText, { color: theme.colors.foreground }]}>
                {progress.done}/{progress.total} ({pct}%)
              </Text>
            </View>
          ) : null}
          {subState.status === "live" ? (
            <View style={[styles.liveDot, { backgroundColor: theme.colors.statusSuccess }]} />
          ) : null}
        </View>

        <View style={styles.headerActions}>
          {!isWide ? (
            <Pressable
              onPress={handleOpenBeside}
              style={[
                styles.headerBtn,
                { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
              ]}
            >
              <Text style={[styles.headerBtnText, { color: theme.colors.foregroundMuted }]}>
                分屏
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={() => void refreshPlan()}
            style={[
              styles.headerBtn,
              { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
            ]}
          >
            <Text style={[styles.headerBtnText, { color: theme.colors.foregroundMuted }]}>刷新</Text>
          </Pressable>
        </View>
      </View>

      {/* Hairline progress bar */}
      {progress.total > 0 ? (
        <View style={[styles.progressTrack, { backgroundColor: theme.colors.surface2 }]}>
          <View
            style={[
              styles.progressFill,
              {
                backgroundColor:
                  progress.pendingReview > 0 ? "#d97706" : theme.colors.statusSuccess,
                width: `${pct}%`,
              },
            ]}
          />
        </View>
      ) : null}

      {toast ? (
        <View
          style={[
            styles.toastBar,
            { backgroundColor: theme.colors.surface2, borderBottomColor: theme.colors.border },
          ]}
        >
          <Text style={[styles.toastText, { color: theme.colors.foreground }]}>{toast}</Text>
        </View>
      ) : null}

      <View style={isWide ? styles.wideBody : styles.narrowBody}>
        {/* Pure Node Flowchart: Path nodes flow toward the unique Goal beacon */}
        <ScrollView style={styles.canvas} contentContainerStyle={styles.canvasContent}>
          {loading && !plan ? (
            <View style={styles.centerBox}>
              <ActivityIndicator color={theme.colors.accent} />
            </View>
          ) : error ? (
            <View style={styles.centerBox}>
              <Text style={[styles.errorText, { color: theme.colors.statusDanger }]}>{error}</Text>
            </View>
          ) : layers.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={[styles.emptyTitle, { color: theme.colors.foreground }]}>
                先立一个目标，再让路径向它蔓延
              </Text>
              <Text style={[styles.emptyDesc, { color: theme.colors.foregroundMuted }]}>
                和 Leader 聊清目标后，进展图会自动长出通往终点的路径。路径节点全自动执行验证，抵达终点后再交由你验收。
              </Text>
              <Pressable
                onPress={() =>
                  handleSendToLeader(
                    "请先用 task_map_upsert_nodes 立下我们的最终目标节点（role: 'goal'），再随讨论把实现路径节点（role: 'path'）逐步蔓延连接到目标。",
                  )
                }
                style={[styles.ctaBtn, { backgroundColor: theme.colors.accent }]}
              >
                <Text style={[styles.ctaBtnText, { color: theme.colors.accentForeground }]}>
                  和 Leader 立下目标
                </Text>
              </Pressable>
            </View>
          ) : (
            layers.map((layer, idx) => (
              <View key={layer.layerIndex} style={styles.layerBlock}>
                {idx > 0 ? (
                  <View style={styles.layerConnector}>
                    <View
                      style={[styles.connectorLine, { backgroundColor: theme.colors.border }]}
                    />
                    <Text style={[styles.connectorArrow, { color: theme.colors.foregroundMuted }]}>
                      ▼
                    </Text>
                  </View>
                ) : null}

                <View style={styles.layerRow}>
                  {layer.nodes.map((node) => {
                    const isGoal = node.role === "goal";
                    const st = getNodeStatusStyle(node.status, theme, isGoal);
                    const isSelected = node.id === selectedNodeId;
                    const isReady = readySet.has(node.id);
                    const passedCount = node.acceptanceCriteria.filter((c) => c.passed).length;
                    const totalCriteria = node.acceptanceCriteria.length;

                    return (
                      <Pressable
                        key={node.id}
                        onPress={() =>
                          setSelectedNodeId((prev) => (prev === node.id ? null : node.id))
                        }
                        style={[
                          styles.nodeCard,
                          isGoal ? styles.goalCard : null,
                          {
                            backgroundColor: isSelected
                              ? theme.colors.surface2
                              : theme.colors.surface1,
                            borderColor: isSelected ? theme.colors.accent : st.borderColor,
                            borderStyle: st.dashed ? "dashed" : "solid",
                            borderWidth: isSelected || isGoal || node.status === "in_progress" || node.status === "pending_review" ? 2 : 1.5,
                          },
                        ]}
                      >
                        <View style={styles.nodeTopRow}>
                          {isGoal ? (
                            <View
                              style={[
                                styles.goalBadge,
                                {
                                  backgroundColor: theme.colors.surface2,
                                  borderColor: theme.colors.border,
                                },
                              ]}
                            >
                              <Text style={[styles.goalBadgeText, { color: theme.colors.foreground }]}>
                                ★ 目标
                              </Text>
                            </View>
                          ) : null}

                          <View style={[styles.statusPill, { backgroundColor: st.badgeBg }]}>
                            {st.pulsing ? (
                              <PulseDot color={st.badgeText} size={5} />
                            ) : (
                              <Text style={[styles.statusPillText, { color: st.badgeText }]}>
                                {st.symbol}
                              </Text>
                            )}
                            <Text style={[styles.statusPillText, { color: st.badgeText }]}>
                              {st.label}
                            </Text>
                          </View>

                          {isReady && node.status === "planned" && !isGoal ? (
                            <View
                              style={[styles.readyTag, { borderColor: theme.colors.accent }]}
                            >
                              <Text style={[styles.readyTagText, { color: theme.colors.accent }]}>
                                可执行
                              </Text>
                            </View>
                          ) : null}

                          {totalCriteria > 0 ? (
                            <Text
                              style={[
                                styles.criteriaCount,
                                {
                                  color:
                                    passedCount === totalCriteria
                                      ? theme.colors.statusSuccess
                                      : theme.colors.foregroundMuted,
                                },
                              ]}
                            >
                              {passedCount}/{totalCriteria}
                            </Text>
                          ) : null}
                        </View>

                        <Text
                          numberOfLines={2}
                          style={[
                            styles.nodeTitle,
                            isGoal ? styles.goalTitle : null,
                            { color: theme.colors.foreground },
                          ]}
                        >
                          {node.title}
                        </Text>

                        {node.branch ? (
                          <Text
                            numberOfLines={1}
                            style={[styles.branchLine, { color: theme.colors.foregroundMuted }]}
                          >
                            ⎇ {node.branch}
                          </Text>
                        ) : null}

                        {isGoal && node.status === "pending_review" ? (
                          <Text style={[styles.reviewPromptLine, { color: "#d97706" }]}>
                            已抵达终点 · 点此验收 →
                          </Text>
                        ) : null}
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ))
          )}
        </ScrollView>

        {/* Clean detail side pane in wide split view */}
        {isWide && selectedNode ? (
          <View style={[styles.wideDetailPane, { borderLeftColor: theme.colors.border }]}>
            <NodeDetailView
              node={selectedNode}
              theme={theme}
              showBackHeader={false}
              onBack={() => setSelectedNodeId(null)}
              onToggleCriterion={(n, cId, passed) => void handleToggleCriterion(n, cId, passed)}
              onReviewGoal={(n, approved) => void handleReviewGoal(n, approved)}
              onOpenWorktree={handleOpenWorktree}
              onSendToLeader={handleSendToLeader}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderBottomWidth: 1,
    gap: 8,
  },
  headerLeft: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
  },
  headerTitle: {
    fontSize: 13,
    fontWeight: "600",
    flexShrink: 1,
  },
  progressBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
  },
  progressBadgeText: {
    fontSize: 10,
    fontWeight: "600",
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  headerBtn: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 5,
    borderWidth: 1,
  },
  headerBtnText: {
    fontSize: 11,
    fontWeight: "500",
  },
  progressTrack: {
    height: 3,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
  },
  toastBar: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderBottomWidth: 1,
  },
  toastText: {
    fontSize: 11,
  },
  narrowBody: {
    flex: 1,
  },
  wideBody: {
    flex: 1,
    flexDirection: "row",
  },
  wideDetailPane: {
    width: 320,
    borderLeftWidth: 1,
  },
  canvas: {
    flex: 1,
  },
  canvasContent: {
    padding: 10,
    paddingBottom: 24,
    gap: 4,
  },
  centerBox: {
    paddingVertical: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  errorText: {
    fontSize: 12,
    textAlign: "center",
  },
  emptyBox: {
    paddingVertical: 28,
    paddingHorizontal: 14,
    alignItems: "center",
    gap: 10,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: "600",
    textAlign: "center",
  },
  emptyDesc: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: "center",
  },
  ctaBtn: {
    marginTop: 4,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  ctaBtnText: {
    fontSize: 12,
    fontWeight: "600",
  },
  layerBlock: {
    gap: 4,
  },
  layerConnector: {
    alignItems: "center",
    paddingVertical: 3,
  },
  connectorLine: {
    width: 1.5,
    height: 14,
  },
  connectorArrow: {
    fontSize: 9,
    lineHeight: 10,
  },
  layerRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  nodeCard: {
    flexGrow: 1,
    flexBasis: 145,
    minWidth: 135,
    borderRadius: 8,
    paddingHorizontal: 11,
    paddingVertical: 10,
    gap: 7,
  },
  goalCard: {
    flexBasis: "100%",
    borderRadius: 10,
    paddingHorizontal: 13,
    paddingVertical: 12,
    gap: 8,
  },
  nodeTopRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 5,
  },
  goalBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    borderWidth: 1,
  },
  goalBadgeText: {
    fontSize: 10,
    fontWeight: "700",
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  statusPillText: {
    fontSize: 10,
    fontWeight: "600",
  },
  readyTag: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    borderWidth: 1,
  },
  readyTagText: {
    fontSize: 9,
    fontWeight: "600",
  },
  criteriaCount: {
    marginLeft: "auto",
    fontSize: 10,
    fontWeight: "600",
  },
  nodeTitle: {
    fontSize: 12.5,
    fontWeight: "600",
    lineHeight: 18,
  },
  goalTitle: {
    fontSize: 13.5,
    lineHeight: 19,
  },
  branchLine: {
    fontSize: 11,
  },
  reviewPromptLine: {
    fontSize: 11,
    fontWeight: "600",
  },
  // ─── Clean Minimal Detail Page ────────────────────────────────────────────
  detailContainer: {
    flex: 1,
  },
  detailTopBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    height: 38,
    borderBottomWidth: 1,
  },
  backBtn: {
    paddingVertical: 4,
  },
  backBtnText: {
    fontSize: 12,
    fontWeight: "500",
  },
  detailStatusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  detailStatusSymbol: {
    fontSize: 12,
    fontWeight: "700",
  },
  detailStatusLabel: {
    fontSize: 12,
    fontWeight: "600",
  },
  detailScroll: {
    flex: 1,
  },
  detailContent: {
    paddingHorizontal: 16,
    paddingVertical: 18,
    gap: 20,
  },
  detailHero: {
    gap: 8,
  },
  detailRoleTag: {
    fontSize: 11,
    fontWeight: "600",
  },
  detailTitle: {
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
  },
  detailSummary: {
    fontSize: 12.5,
    lineHeight: 20,
  },
  reportSummaryBox: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
  },
  reportSummaryText: {
    fontSize: 12.5,
    lineHeight: 19,
  },
  shotList: {
    gap: 10,
  },
  shotCard: {
    borderRadius: 8,
    borderWidth: 1,
    overflow: "hidden",
  },
  shotImage: {
    width: "100%",
    aspectRatio: 16 / 10,
  },
  shotPlaceholder: {
    width: "100%",
    height: 120,
    alignItems: "center",
    justifyContent: "center",
    padding: 10,
  },
  shotCaption: {
    fontSize: 11.5,
    lineHeight: 16,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  lightboxBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.82)",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  lightboxInner: {
    width: "100%",
    maxWidth: 1120,
    alignItems: "center",
    gap: 10,
  },
  lightboxImage: {
    width: "100%",
    height: 620,
  },
  lightboxCaption: {
    color: "#ffffff",
    fontSize: 13,
    textAlign: "center",
  },
  lightboxHint: {
    color: "rgba(255, 255, 255, 0.65)",
    fontSize: 11.5,
  },
  failureLine: {
    fontSize: 12,
    lineHeight: 18,
  },
  detailBlock: {
    gap: 8,
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  detailLabel: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  sectionCount: {
    fontSize: 11.5,
  },
  mutedHint: {
    fontSize: 12,
  },
  criteriaGroup: {
    gap: 2,
  },
  criterionItem: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  criterionRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  checkbox: {
    width: 16,
    height: 16,
    borderRadius: 4,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
    flexShrink: 0,
  },
  checkboxMark: {
    color: "#ffffff",
    fontSize: 10,
    fontWeight: "700",
  },
  criterionBody: {
    flex: 1,
    gap: 3,
  },
  criterionText: {
    fontSize: 13,
    lineHeight: 19,
  },
  manualHint: {
    fontSize: 11,
    fontWeight: "600",
  },
  evidenceLine: {
    fontSize: 11.5,
    lineHeight: 17,
    paddingLeft: 26,
  },
  goalActionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  approveBtn: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 9,
    borderRadius: 8,
  },
  approveBtnText: {
    color: "#ffffff",
    fontSize: 12.5,
    fontWeight: "600",
  },
  rejectBtn: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 8,
    borderWidth: 1,
  },
  rejectBtnText: {
    fontSize: 12.5,
    fontWeight: "600",
  },
  detailFooter: {
    paddingTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  branchShortcutRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  branchNameLabel: {
    flex: 1,
    fontSize: 11.5,
  },
  linkGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  linkBtnText: {
    fontSize: 12,
    fontWeight: "500",
  },
  discussBtn: {
    alignItems: "center",
    paddingVertical: 8,
    borderRadius: 7,
    borderWidth: 1,
  },
  discussBtnText: {
    fontSize: 12,
    fontWeight: "500",
  },
});
