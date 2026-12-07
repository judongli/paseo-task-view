import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import {
  computePlanLayers,
  readReportImageRpc,
  reviewGoalRpc,
  summarizePlanProgress,
  toggleCriterionRpc,
  type AcceptanceCriterion,
  type PlanNode,
  type ReportScreenshot,
  type TaskPlan,
} from "../shared/plan-contracts";
import type { NativeWorktreePanelKind } from "./layout-bridge";

const RUNNING_COLOR = "#2563eb";
const REVIEW_COLOR = "#b45309";
const REVIEW_TINT = "rgba(217, 119, 6, 0.07)";
const REVIEW_BORDER = "rgba(217, 119, 6, 0.45)";

function nodeVisualMeta(node: PlanNode, theme: PluginTheme) {
  const goal = node.role === "goal";
  const { border, foregroundMuted, surface0, surface1, statusDanger, statusSuccess, statusWarning } =
    theme.colors;
  switch (node.status) {
    case "done":
      return {
        icon: goal ? "★" : "✓",
        label: goal ? "已达成" : "已验收",
        color: statusSuccess,
        bg: surface1,
        border,
      };
    case "in_progress":
      return {
        icon: "●",
        label: "执行中",
        color: RUNNING_COLOR,
        bg: surface0,
        border: "rgba(37, 99, 235, 0.45)",
      };
    case "pending_review":
      return {
        icon: "★",
        label: "待验收",
        color: REVIEW_COLOR,
        bg: REVIEW_TINT,
        border: REVIEW_BORDER,
      };
    case "failed":
      return {
        icon: "×",
        label: "未通过",
        color: statusDanger,
        bg: "rgba(220, 38, 38, 0.06)",
        border: "rgba(220, 38, 38, 0.4)",
      };
    case "needs_reverify":
      return { icon: "⚠", label: "需复验", color: statusWarning, bg: surface0, border };
    case "planned":
      return {
        icon: goal ? "☆" : "○",
        label: goal ? "待抵达" : "规划中",
        color: foregroundMuted,
        bg: surface0,
        border,
      };
  }
}

function RunningDot() {
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.25,
          duration: 750,
          useNativeDriver: Platform.OS !== "web",
          isInteraction: false,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 750,
          useNativeDriver: Platform.OS !== "web",
          isInteraction: false,
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [opacity]);
  return <Animated.View style={[styles.runningDot, { opacity }]} />;
}

type OpenLightbox = (dataUrl: string, caption: string) => void;
type OpenWorktree = (targetWorkspaceId: string, kind: NativeWorktreePanelKind) => void;

function ReportThumbnail({ shot, theme, onOpen }: {
  shot: ReportScreenshot;
  theme: PluginTheme;
  onOpen: OpenLightbox;
}) {
  const readImage = useRpc(readReportImageRpc);
  const image = useQuery({
    queryKey: ["progress-map-report-image", shot.path],
    queryFn: () => readImage({ path: shot.path }),
    retry: false,
    gcTime: 60_000,
  });
  const { colors } = theme;

  return (
    <View style={[styles.shotCard, { backgroundColor: colors.surface0, borderColor: colors.border }]}>
      {image.data ? (
        <Pressable
          testID="task-progress-map-thumbnail"
          accessibilityRole="button"
          accessibilityLabel={shot.caption ? `放大截图：${shot.caption}` : "放大截图"}
          onPress={() => {
            if (image.data) onOpen(image.data.dataUrl, shot.caption);
          }}
        >
          <Image
            source={{ uri: image.data.dataUrl }}
            resizeMode="contain"
            style={[styles.shotImage, { backgroundColor: colors.surface2 }]}
          />
        </Pressable>
      ) : image.isError ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => void image.refetch()}
          style={[styles.shotPlaceholder, { backgroundColor: colors.surface2 }]}
        >
          <Text style={[styles.bodyText, { color: colors.statusDanger }]}>
            截图加载失败 · 点击重试
          </Text>
        </Pressable>
      ) : (
        <View style={[styles.shotPlaceholder, { backgroundColor: colors.surface2 }]}>
          <ActivityIndicator size="small" color={colors.foregroundMuted} />
        </View>
      )}
      {shot.caption ? (
        <Text style={[styles.caption, { color: colors.foregroundMuted }]}>{shot.caption}</Text>
      ) : null}
    </View>
  );
}

function DetailAction({ label, onPress, color, borderColor, backgroundColor, disabled, testID }: {
  label: string;
  onPress: () => void;
  color: string;
  borderColor: string;
  backgroundColor?: string;
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={[styles.actionButton, { borderColor, backgroundColor, opacity: disabled ? 0.55 : 1 }]}
    >
      <Text style={[styles.detailTitle, { color }]}>{label}</Text>
    </Pressable>
  );
}

function NodeDetail({
  node,
  theme,
  dependencyTitles,
  onClose,
  onOpenLightbox,
  onOpenWorktree,
  onSendToLeader,
  busy,
  beginMutation,
  endMutation,
  onToggle,
  onReview,
}: {
  node: PlanNode;
  theme: PluginTheme;
  dependencyTitles: string[];
  onClose: () => void;
  onOpenLightbox: OpenLightbox;
  onOpenWorktree?: OpenWorktree;
  onSendToLeader?: (text: string) => void;
  busy: boolean;
  beginMutation: () => boolean;
  endMutation: () => void;
  onToggle: (node: PlanNode, criterion: AcceptanceCriterion) => Promise<void>;
  onReview: (node: PlanNode, approved: boolean, comment?: string) => Promise<void>;
}) {
  const [rejecting, setRejecting] = useState(false);
  const [rejectionComment, setRejectionComment] = useState("");
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const { colors } = theme;
  const meta = nodeVisualMeta(node, theme);
  const isGoal = node.role === "goal";
  const canReview = isGoal && node.status === "pending_review";
  const reportSummary = node.report?.summary.trim();
  const screenshots = node.report?.screenshots ?? [];
  const passed = node.acceptanceCriteria.filter((criterion) => criterion.passed).length;
  const branchWorkspaceId = node.workspaceId;

  async function run(action: () => Promise<void>, success?: string) {
    if (!beginMutation()) return;
    setNotice(null);
    try {
      await action();
      if (success) setNotice({ error: false, text: success });
    } catch (error) {
      setNotice({ error: true, text: error instanceof Error ? error.message : String(error) });
    } finally {
      endMutation();
    }
  }

  return (
    <View
      testID={`task-progress-map-detail-${node.id}`}
      style={[styles.detailCard, { backgroundColor: colors.surface1, borderColor: colors.border }]}
    >
      <View style={styles.detailHeader}>
        <Text style={[styles.detailTitle, styles.flex, { color: colors.foreground }]}>
          {isGoal ? "★ " : ""}{node.title}
        </Text>
        <Text style={[styles.caption, { color: meta.color }]}>{meta.label}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="收起节点详情"
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          hitSlop={6}
          onPress={onClose}
        >
          <Text style={[styles.closeDetail, { color: colors.foregroundMuted }]}>×</Text>
        </Pressable>
      </View>

      {node.goal.trim() ? (
        <Text style={[styles.bodyText, { color: colors.foregroundMuted }]}>目标：{node.goal}</Text>
      ) : null}
      {node.method.trim() ? (
        <Text style={[styles.bodyText, { color: colors.foregroundMuted }]}>方案：{node.method}</Text>
      ) : null}
      {dependencyTitles.length > 0 ? (
        <Text style={[styles.bodyText, { color: colors.foregroundMuted }]}>
          前置节点：{dependencyTitles.join("、")}
        </Text>
      ) : null}
      {node.branch || branchWorkspaceId ? (
        <View style={styles.actionRow}>
          <Text style={[styles.bodyText, { color: colors.foregroundMuted }]}>⎇ {node.branch || "工作树"}</Text>
          {branchWorkspaceId && onOpenWorktree
            ? ([["files", "文件"], ["changes", "更改"], ["diff", "Diff"]] as const).map(([kind, label]) => (
                <Pressable accessibilityRole="button" key={kind} onPress={() => onOpenWorktree(branchWorkspaceId, kind)}>
                  <Text style={[styles.caption, { color: colors.accent }]}>{label}</Text>
                </Pressable>
              ))
            : null}
        </View>
      ) : null}
      {node.failureReason ? (
        <Text style={[styles.bodyText, { color: colors.statusDanger }]}>原因：{node.failureReason}</Text>
      ) : null}
      {node.verificationSummary && node.verificationSummary.trim() !== reportSummary ? (
        <Text style={[styles.bodyText, { color: colors.foreground }]}>验证：{node.verificationSummary}</Text>
      ) : null}

      {reportSummary || screenshots.length > 0 || canReview ? (
        <View testID="task-progress-map-report" style={[styles.detailSection, { borderTopColor: colors.border }]}>
          <View style={styles.detailHeader}>
            <Text style={[styles.detailTitle, styles.flex, { color: colors.foreground }]}>验收报告</Text>
            {screenshots.length > 0 ? (
              <Text style={[styles.caption, { color: colors.foregroundMuted }]}>
                {screenshots.length} 张截图 · 点击放大
              </Text>
            ) : null}
          </View>
          {reportSummary || (canReview && !node.verificationSummary && screenshots.length === 0) ? (
            <Text style={[styles.bodyText, { color: colors.foreground }]}>
              {reportSummary || "暂无报告摘要"}
            </Text>
          ) : null}
          {screenshots.length > 0 ? (
            <View style={styles.screenshotList}>
              {screenshots.map((shot, index) => (
                <ReportThumbnail key={`${shot.path}-${index}`} shot={shot} theme={theme} onOpen={onOpenLightbox} />
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      <View style={[styles.detailSection, { borderTopColor: colors.border }]}>
        <View style={styles.detailHeader}>
          <Text style={[styles.detailTitle, styles.flex, { color: colors.foreground }]}>验收条件</Text>
          <Text style={[styles.caption, { color: colors.foregroundMuted }]}>
            {passed}/{node.acceptanceCriteria.length}
          </Text>
        </View>
        {node.acceptanceCriteria.length === 0 ? (
          <Text style={[styles.bodyText, { color: colors.foregroundMuted }]}>暂无验收条件</Text>
        ) : (
          node.acceptanceCriteria.map((criterion) => {
            const manual = criterion.kind === "manual";
            const body = (
              <>
                <Text style={[styles.nodeIcon, { color: criterion.passed ? colors.statusSuccess : colors.foregroundMuted }]}>
                  {criterion.passed ? "✓" : manual ? "□" : "○"}
                </Text>
                <View style={styles.criterionBody}>
                  <Text style={[styles.bodyText, { color: colors.foreground }]}>{criterion.text}</Text>
                  {criterion.evidence ? (
                    <Text style={[styles.caption, { color: colors.foregroundMuted }]}>{criterion.evidence}</Text>
                  ) : manual && !criterion.passed ? (
                    <Text style={[styles.caption, { color: colors.foregroundMuted }]}>手动确认</Text>
                  ) : null}
                </View>
              </>
            );
            return manual ? (
              <Pressable
                key={criterion.id}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: criterion.passed, disabled: busy }}
                aria-checked={criterion.passed}
                disabled={busy}
                onPress={() => void run(() => onToggle(node, criterion))}
                style={styles.criterionRow}
              >
                {body}
              </Pressable>
            ) : (
              <View key={criterion.id} style={styles.criterionRow}>{body}</View>
            );
          })
        )}
      </View>

      {canReview ? (
        <View testID="task-progress-map-review" style={[styles.detailSection, { borderTopColor: colors.border }]}>
          {rejecting ? (
            <>
              <TextInput
                accessibilityLabel="打回意见"
                placeholder="填写打回意见（选填）"
                placeholderTextColor={colors.foregroundMuted}
                style={[styles.commentInput, { backgroundColor: colors.surface0, color: colors.foreground, borderColor: colors.border }]}
                value={rejectionComment}
                onChangeText={setRejectionComment}
                editable={!busy}
                multiline
              />
              <View style={styles.actionRow}>
                <DetailAction
                  label="确认打回"
                  testID="task-progress-map-confirm-reject"
                  color={colors.statusDanger}
                  borderColor={colors.border}
                  disabled={busy}
                  onPress={() => void run(async () => {
                    await onReview(node, false, rejectionComment.trim() || undefined);
                    setRejecting(false);
                    setRejectionComment("");
                  }, "已打回修改")}
                />
                <DetailAction
                  label="取消"
                  color={colors.foregroundMuted}
                  borderColor={colors.border}
                  disabled={busy}
                  onPress={() => setRejecting(false)}
                />
              </View>
            </>
          ) : (
            <View style={styles.actionRow}>
              <DetailAction
                label="✓ 验收通过"
                testID="task-progress-map-approve"
                color={colors.statusSuccess}
                backgroundColor={colors.surface0}
                borderColor={colors.border}
                disabled={busy}
                onPress={() => void run(() => onReview(node, true), "已验收通过")}
              />
              <DetailAction
                label="打回修改"
                testID="task-progress-map-reject"
                color={colors.statusDanger}
                borderColor={colors.border}
                disabled={busy}
                onPress={() => setRejecting(true)}
              />
            </View>
          )}
        </View>
      ) : null}

      {notice ? (
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.bodyText, { color: notice.error ? colors.statusDanger : colors.statusSuccess }]}
        >
          {notice.text}
        </Text>
      ) : null}

      {onSendToLeader ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => onSendToLeader(`关于进展图节点「${node.title}」（id: ${node.id}）：`)}
        >
          <Text style={[styles.caption, { color: colors.accent }]}>发给 Leader 讨论</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export interface TaskProgressMapViewProps {
  plan: TaskPlan;
  theme: PluginTheme;
  showHeaderSummary?: boolean;
  liveActivityLabel?: string | null;
  onOpenLightbox?: OpenLightbox;
  onReviewed?: () => void;
  onPlanChange?: (plan: TaskPlan) => void;
  onOpenWorktree?: OpenWorktree;
  onSendToLeader?: (text: string) => void;
  headerActions?: React.ReactNode;
}

export function TaskProgressMapView(props: TaskProgressMapViewProps) {
  return <TaskProgressMapContent key={props.plan.taskRootWorkspaceId} {...props} />;
}

function TaskProgressMapContent({
  plan,
  theme,
  showHeaderSummary = true,
  liveActivityLabel,
  onOpenLightbox,
  onReviewed,
  onPlanChange,
  onOpenWorktree,
  onSendToLeader,
  headerActions,
}: TaskProgressMapViewProps) {
  const toggleCriterion = useRpc(toggleCriterionRpc);
  const reviewGoal = useRpc(reviewGoalRpc);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [updatedPlan, setUpdatedPlan] = useState<TaskPlan | null>(null);
  const [lightbox, setLightbox] = useState<{ dataUrl: string; caption: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const currentPlan = updatedPlan && updatedPlan.revision > plan.revision ? updatedPlan : plan;
  const { nodes } = currentPlan;
  const layers = useMemo(() => computePlanLayers(nodes), [nodes]);
  const progress = useMemo(() => summarizePlanProgress(nodes), [nodes]);
  const nodeTitles = useMemo(() => new Map(nodes.map((node) => [node.id, node.title])), [nodes]);
  const goals = nodes.filter((node) => node.role === "goal");
  const goal =
    goals.find((node) => node.status === "pending_review") ??
    goals.find((node) => node.status !== "done") ??
    goals[0];
  const percentage = progress.total > 0 ? (progress.done / progress.total) * 100 : 0;
  const { colors } = theme;

  function applyPlan(next: TaskPlan) {
    setUpdatedPlan((previous) => previous && previous.revision > next.revision ? previous : next);
    onPlanChange?.(next);
  }

  function beginMutation() {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    return true;
  }

  function endMutation() {
    busyRef.current = false;
    setBusy(false);
  }

  const openLightbox: OpenLightbox = onOpenLightbox ?? ((dataUrl, caption) => setLightbox({ dataUrl, caption }));

  return (
    <View testID="task-progress-map" style={styles.flex}>
      {showHeaderSummary ? (
        <View style={[styles.headerSummary, { borderBottomColor: colors.border }]}>
          <View style={styles.detailHeader}>
            <Text numberOfLines={1} style={[styles.goalSummary, styles.flex, { color: colors.foreground }]}>
              {goal ? `★ ${goal.title}` : currentPlan.title.trim() || "任务进展图"}
            </Text>
            {headerActions}
          </View>
          {progress.total > 0 ? (
            <View style={styles.progressRow}>
              <View
                accessibilityRole="progressbar"
                accessibilityValue={{ min: 0, max: progress.total, now: progress.done }}
                style={[styles.progressTrack, { backgroundColor: colors.surface2 }]}
              >
                <View
                  style={[
                    styles.progressFill,
                    {
                      width: `${percentage}%`,
                      backgroundColor: progress.pendingReview > 0
                        ? REVIEW_COLOR
                        : progress.inProgress > 0
                          ? RUNNING_COLOR
                          : colors.statusSuccess,
                    },
                  ]}
                />
              </View>
              <Text style={[styles.caption, { color: colors.foregroundMuted }]}>
                {progress.done}/{progress.total}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
      <ScrollView style={styles.flex} contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        {layers.length === 0 ? (
          <View style={styles.empty}>
            <Text style={[styles.detailTitle, { color: colors.foreground }]}>暂无进展图节点</Text>
            {onSendToLeader ? (
              <DetailAction
                label="和 Leader 立下目标"
                color={colors.accent}
                borderColor={colors.border}
                onPress={() => onSendToLeader("请先用 task_map_upsert_nodes 立下最终目标节点（role: 'goal'），再补充通往目标的路径节点（role: 'path'）。")}
              />
            ) : null}
          </View>
        ) : (
          <View style={styles.dag}>
            {layers.map((layer, index) => {
              const selected = layer.nodes.find((node) => node.id === selectedNodeId);
              return (
                <React.Fragment key={layer.layerIndex}>
                  {index > 0 ? (
                    <Text accessibilityElementsHidden style={[styles.arrow, { color: colors.foregroundMuted }]}>↓</Text>
                  ) : null}
                  <View style={styles.dagRow}>
                    {layer.nodes.map((node) => {
                      const meta = nodeVisualMeta(node, theme);
                      const isSelected = selectedNodeId === node.id;
                      const subtitle = node.status === "in_progress"
                        ? liveActivityLabel
                        : node.role === "goal" && node.status === "pending_review"
                          ? "待验收 · 查看报告"
                          : null;
                      return (
                        <Pressable
                          key={node.id}
                          testID={`task-progress-map-node-${node.id}`}
                          accessibilityRole="button"
                          accessibilityLabel={node.title}
                          accessibilityHint={meta.label}
                          accessibilityState={{ expanded: isSelected, disabled: busy }}
                          aria-expanded={isSelected}
                          disabled={busy}
                          onPress={() => setSelectedNodeId((previous) => previous === node.id ? null : node.id)}
                          style={[
                            styles.dagNode,
                            { backgroundColor: meta.bg, borderColor: isSelected ? colors.foreground : meta.border },
                          ]}
                        >
                          {node.status === "in_progress" ? (
                            <RunningDot />
                          ) : (
                            <Text style={[styles.nodeIcon, { color: meta.color }]}>{meta.icon}</Text>
                          )}
                          <View style={styles.nodeText}>
                            <Text numberOfLines={2} style={[styles.nodeTitle, { color: colors.foreground }]}>{node.title}</Text>
                            {subtitle ? (
                              <Text
                                numberOfLines={1}
                                style={[styles.caption, { color: node.status === "pending_review" ? meta.color : colors.foregroundMuted }]}
                              >
                                {subtitle}
                              </Text>
                            ) : null}
                          </View>
                        </Pressable>
                      );
                    })}
                  </View>
                  {selected ? (
                    <NodeDetail
                      key={selected.id}
                      node={selected}
                      theme={theme}
                      dependencyTitles={selected.dependsOn.map((id) => nodeTitles.get(id) ?? id)}
                      onClose={() => setSelectedNodeId(null)}
                      onOpenLightbox={openLightbox}
                      onOpenWorktree={onOpenWorktree}
                      onSendToLeader={onSendToLeader}
                      busy={busy}
                      beginMutation={beginMutation}
                      endMutation={endMutation}
                      onToggle={async (node, criterion) => {
                        const result = await toggleCriterion({
                          workspaceId: currentPlan.taskRootWorkspaceId,
                          nodeId: node.id,
                          criterionId: criterion.id,
                          passed: !criterion.passed,
                        });
                        applyPlan(result.plan);
                        if (node.role === "goal" && result.plan.nodes.find((entry) => entry.id === node.id)?.status !== node.status) {
                          onReviewed?.();
                        }
                      }}
                      onReview={async (node, approved, comment) => {
                        const result = await reviewGoal({
                          workspaceId: currentPlan.taskRootWorkspaceId,
                          nodeId: node.id,
                          approved,
                          comment,
                        });
                        applyPlan(result.plan);
                        onReviewed?.();
                        if (!approved) {
                          onSendToLeader?.(`目标「${node.title}」验收打回，需要继续修改：${comment ?? ""}`);
                        }
                      }}
                    />
                  ) : null}
                </React.Fragment>
              );
            })}
          </View>
        )}
      </ScrollView>

      {!onOpenLightbox && lightbox ? (
        <Modal transparent animationType="fade" visible onRequestClose={() => setLightbox(null)}>
          <Pressable
            testID="task-progress-map-lightbox"
            accessibilityRole="button"
            accessibilityLabel="关闭截图"
            onPress={() => setLightbox(null)}
            style={styles.lightboxBackdrop}
          >
            <Image source={{ uri: lightbox.dataUrl }} resizeMode="contain" style={styles.lightboxImage} />
            {lightbox.caption ? <Text style={styles.lightboxText}>{lightbox.caption}</Text> : null}
            <Text style={styles.lightboxText}>点击任意处关闭</Text>
          </Pressable>
        </Modal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  headerSummary: { paddingHorizontal: 14, paddingVertical: 9, gap: 6, borderBottomWidth: 1 },
  goalSummary: { fontSize: 12, fontWeight: "600" },
  progressRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  progressTrack: { flex: 1, height: 3, borderRadius: 3, overflow: "hidden" },
  progressFill: { height: "100%", borderRadius: 3 },
  scrollContent: { paddingHorizontal: 14, paddingVertical: 12 },
  empty: { alignItems: "flex-start", gap: 8 },
  dag: { alignItems: "center", gap: 6 },
  arrow: { fontSize: 12, opacity: 0.55 },
  dagRow: { width: "100%", flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 6 },
  dagNode: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    flexGrow: 1,
    flexBasis: 140,
    maxWidth: "100%",
  },
  runningDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: RUNNING_COLOR, flexShrink: 0 },
  nodeIcon: { fontSize: 11, fontWeight: "700", flexShrink: 0 },
  nodeText: { flex: 1, minWidth: 0, gap: 2 },
  nodeTitle: { fontSize: 11.5, fontWeight: "500", lineHeight: 15, flexShrink: 1 },
  caption: { fontSize: 10.5, lineHeight: 14 },
  bodyText: { fontSize: 11.5, lineHeight: 17 },
  detailCard: { width: "100%", borderRadius: 8, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 8, gap: 6 },
  detailHeader: { flexDirection: "row", alignItems: "center", gap: 8 },
  detailTitle: { fontSize: 12, lineHeight: 17, fontWeight: "600" },
  closeDetail: { fontSize: 14, fontWeight: "600" },
  detailSection: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 6, gap: 5 },
  criterionRow: { flexDirection: "row", alignItems: "flex-start", paddingVertical: 2, gap: 6 },
  criterionBody: { flex: 1, minWidth: 0, gap: 2 },
  actionRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  actionButton: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 },
  commentInput: { borderRadius: 6, borderWidth: 1, minHeight: 56, padding: 7, fontSize: 12, textAlignVertical: "top" },
  screenshotList: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  shotCard: { flexGrow: 1, flexBasis: 125, maxWidth: "100%", borderRadius: 6, borderWidth: 1, padding: 4, gap: 3 },
  shotImage: { width: "100%", height: 86, borderRadius: 4 },
  shotPlaceholder: { height: 86, alignItems: "center", justifyContent: "center", padding: 4, borderRadius: 4 },
  lightboxBackdrop: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: "rgba(0,0,0,0.9)" },
  lightboxImage: { width: "92%", height: "82%" },
  lightboxText: { color: "#ffffff", fontSize: 13, textAlign: "center" },
});
