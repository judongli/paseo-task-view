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
  acceptedHistoryIds,
  computePlanLayers,
  findReadyNodeIds,
  readReportImageRpc,
  reviewGoalRpc,
  summarizePlanProgress,
  toggleCriterionRpc,
  type AcceptanceCriterion,
  type PlanNode,
  type PlanNodeStatus,
  type ReportScreenshot,
  type ReviewImage,
  type TaskPlan,
} from "../shared/plan-contracts";
import {
  LANE_GAP, TRACK_PADDING, deliveryTracks, expansionKey, historyKeyFor,
  isDeliveryExpanded, laneWidthFor, nextReviewAnchor,
} from "./delivery-layout";
import type { NativeWorktreePanelKind } from "./layout-bridge";
import { useReviewImagePaste } from "./review-image-paste";

const RUNNING_COLOR = "#2563eb";
const REVIEW_COLOR = "#d97706";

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
        accentColor: RUNNING_COLOR,
        borderColor: RUNNING_COLOR,
        badgeBg: RUNNING_COLOR,
        badgeText: "#ffffff",
        dashed: false,
        pulsing: true,
      };
    case "pending_review":
      return {
        label: "待验收",
        symbol: "●",
        accentColor: REVIEW_COLOR,
        borderColor: REVIEW_COLOR,
        badgeBg: REVIEW_COLOR,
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

/** Original Leader cadence for running and pending-review state pills. */
function PulseDot({ color, size = 6 }: { color: string; size?: number }) {
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.28,
          duration: 850,
          useNativeDriver: Platform.OS !== "web",
          isInteraction: false,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 850,
          useNativeDriver: Platform.OS !== "web",
          isInteraction: false,
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [opacity]);
  return (
    <Animated.View
      aria-hidden
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color, opacity, flexShrink: 0 }}
    />
  );
}

function StatusPill({ status }: { status: NodeStatusStyle }) {
  return (
    <View style={[styles.statusPill, { backgroundColor: status.badgeBg }]}>
      {status.pulsing ? (
        <PulseDot color={status.badgeText} size={5} />
      ) : (
        <Text style={[styles.statusPillText, { color: status.badgeText }]}>{status.symbol}</Text>
      )}
      <Text style={[styles.statusPillText, { color: status.badgeText }]}>{status.label}</Text>
    </View>
  );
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
    <View style={[styles.shotCard, { backgroundColor: colors.surface1, borderColor: colors.border }]}>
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
        <Text style={[styles.shotCaption, { color: colors.foregroundMuted }]}>{shot.caption}</Text>
      ) : null}
    </View>
  );
}

function DetailAction({ label, onPress, color, borderColor, backgroundColor, disabled, testID, variant }: {
  label: string;
  onPress: () => void;
  color: string;
  borderColor: string;
  backgroundColor?: string;
  disabled?: boolean;
  testID?: string;
  variant?: "primary" | "cta";
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={[
        variant === "primary" ? styles.approveButton : variant === "cta" ? styles.ctaButton : styles.actionButton,
        { borderColor, backgroundColor, opacity: disabled ? 0.55 : 1 },
      ]}
    >
      <Text style={[styles.actionButtonText, { color }]}>{label}</Text>
    </Pressable>
  );
}

function NodeDetail({
  node,
  embedded,
  theme,
  dependencyTitles,
  onClose,
  onOpenLightbox,
  onOpenWorktree,
  onSendToLeader,
  sealed,
  busy,
  beginMutation,
  endMutation,
  onToggle,
  onReview,
}: {
  node: PlanNode;
  embedded: boolean;
  theme: PluginTheme;
  dependencyTitles: string[];
  onClose: () => void;
  onOpenLightbox: OpenLightbox;
  onOpenWorktree?: OpenWorktree;
  onSendToLeader?: (text: string) => void;
  sealed: boolean;
  busy: boolean;
  beginMutation: () => boolean;
  endMutation: () => void;
  onToggle: (node: PlanNode, criterion: AcceptanceCriterion) => Promise<void>;
  onReview: (node: PlanNode, approved: boolean, comment?: string, images?: ReviewImage[]) => Promise<void>;
}) {
  const [rejecting, setRejecting] = useState(false);
  const paste = useReviewImagePaste(rejecting && !busy);
  const [rejectionComment, setRejectionComment] = useState("");
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const { colors } = theme;
  const isGoal = node.role === "goal";
  const status = getNodeStatusStyle(node.status, theme, isGoal);
  const canReview = isGoal && node.status === "pending_review" && Boolean(node.reviewId);
  const reportSummary = node.report?.summary.trim() || (isGoal ? node.verificationSummary?.trim() : null);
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
      style={[styles.detailCard, { backgroundColor: colors.surface0, borderColor: colors.border }]}
    >
      {!embedded ? <View style={[styles.detailTopBar, { borderBottomColor: colors.border }]}>
        <Text style={[styles.caption, styles.flex, { color: colors.foregroundMuted }]}>
          {isGoal ? "★ 最终目标" : "节点详情"}
        </Text>
        <View style={styles.detailStatusRow}>
          {status.pulsing ? <PulseDot color={status.accentColor} size={7} /> : (
            <Text style={[styles.detailStatusText, { color: status.accentColor }]}>{status.symbol}</Text>
          )}
          <Text style={[styles.detailStatusText, { color: status.accentColor }]}>{status.label}</Text>
        </View>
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
      </View> : null}

      <View style={[styles.detailContent, embedded && styles.embeddedContent]}>
        <View style={styles.detailHero}>
          {!embedded ? <Text style={[styles.detailTitle, { color: colors.foreground }]}>{node.title}</Text> : null}
          {node.goal.trim() ? (
            <Text style={[styles.detailSummary, { color: colors.foregroundMuted }]}>目标：{node.goal}</Text>
          ) : null}
          {node.method.trim() ? (
            <Text style={[styles.detailSummary, { color: colors.foregroundMuted }]}>方案：{node.method}</Text>
          ) : null}
          {dependencyTitles.length > 0 ? (
            <Text style={[styles.bodyText, { color: colors.foregroundMuted }]}>
              前置节点：{dependencyTitles.join("、")}
            </Text>
          ) : null}
        </View>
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
          <View testID="task-progress-map-report" style={styles.detailSection}>
            <View style={styles.detailHeader}>
              <Text style={[styles.sectionLabel, styles.flex, { color: colors.foregroundMuted }]}>验收报告</Text>
              {screenshots.length > 0 ? (
                <Text style={[styles.caption, { color: colors.foregroundMuted }]}>
                  {screenshots.length} 张截图 · 点击放大
                </Text>
              ) : null}
            </View>
            {reportSummary || (canReview && !node.verificationSummary && screenshots.length === 0) ? (
              <View style={[styles.reportSummaryBox, {
                backgroundColor: colors.surface1,
                borderColor: canReview ? REVIEW_COLOR : colors.border,
              }]}>
                <Text style={[styles.reportSummaryText, { color: colors.foreground }]}>
                  {reportSummary || "暂无报告摘要"}
                </Text>
              </View>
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

        <View style={styles.detailSection}>
          <View style={styles.detailHeader}>
            <Text style={[styles.sectionLabel, styles.flex, { color: colors.foregroundMuted }]}>验收条件</Text>
            <Text style={[styles.caption, { color: colors.foregroundMuted }]}>
              {passed}/{node.acceptanceCriteria.length}
            </Text>
          </View>
          {node.acceptanceCriteria.length === 0 ? (
            <Text style={[styles.bodyText, { color: colors.foregroundMuted }]}>暂无验收条件</Text>
          ) : (
            <View style={styles.criteriaGroup}>
              {node.acceptanceCriteria.map((criterion) => {
                const manual = criterion.kind === "manual";
                const isManualWaiting = manual && !criterion.passed;
                const markColor = criterion.passed
                  ? colors.statusSuccess : isGoal && isManualWaiting ? REVIEW_COLOR : colors.border;
                const body = (
                  <>
                    <View style={[styles.checkbox, {
                      borderColor: markColor,
                      backgroundColor: criterion.passed ? colors.statusSuccess : "transparent",
                    }]}>
                      {criterion.passed ? <Text style={styles.checkboxMark}>✓</Text> : null}
                    </View>
                    <View style={styles.criterionBody}>
                      <Text style={[styles.criterionText, {
                        color: colors.foreground, opacity: criterion.passed ? 0.72 : 1,
                      }]}>{criterion.text}</Text>
                      {isManualWaiting && !sealed && (!isGoal || canReview) && !criterion.evidence ? (
                        <Text style={[styles.manualHint, { color: isGoal ? REVIEW_COLOR : colors.foregroundMuted }]}>
                          需你确认 · 点此勾选
                        </Text>
                      ) : null}
                    </View>
                  </>
                );
                return (
                  <View key={criterion.id} style={[styles.criterionItem, { borderBottomColor: colors.border }]}>
                    {manual && !sealed && (!isGoal || canReview) ? (
                      <Pressable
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
                      <View style={styles.criterionRow}>{body}</View>
                    )}
                    {criterion.evidence ? (
                      <Text style={[styles.evidenceLine, { color: colors.foregroundMuted }]}>{criterion.evidence}</Text>
                    ) : null}
                  </View>
                );
              })}
            </View>
          )}
        </View>

        {canReview ? (
          <View testID="task-progress-map-review" style={styles.detailSection}>
            {rejecting ? (
              <View ref={paste.areaRef} collapsable={false} style={styles.detailSection}>
                <TextInput
                  autoFocus
                  testID="task-progress-map-rejection-input"
                  accessibilityLabel="打回意见"
                  placeholder="填写打回意见（选填，支持 ⌘V 粘贴图片）"
                  placeholderTextColor={colors.foregroundMuted}
                  style={[styles.commentInput, { backgroundColor: colors.surface0, color: colors.foreground, borderColor: colors.border }]}
                  value={rejectionComment}
                  onChangeText={setRejectionComment}
                  editable={!busy}
                  multiline
                />
                {paste.images.length > 0 && (
                  <>
                    <View style={styles.actionRow}>
                      {paste.images.map(({ id, data, mimeType }, index) => {
                        const uri = `data:${mimeType};base64,${data}`;
                        const caption = `打回图片 ${index + 1}`;
                        return (
                          <View key={id} style={{ marginTop: 5 }}>
                            <Pressable accessibilityRole="button" accessibilityLabel={caption} onPress={() => onOpenLightbox(uri, caption)}>
                              <Image testID="task-progress-map-rejection-thumbnail" source={{ uri }}
                                style={[styles.feedbackImage, { borderColor: colors.border }]} />
                            </Pressable>
                            <Pressable testID="task-progress-map-rejection-remove" accessibilityRole="button"
                              accessibilityLabel={`移除${caption}`} disabled={busy} onPress={() => paste.remove(id)}
                              style={[styles.removeImage, { backgroundColor: colors.surface0, borderColor: colors.border }]}>
                              <Text style={{ color: colors.foreground, fontSize: 14, lineHeight: 16 }}>×</Text>
                            </Pressable>
                          </View>
                        );
                      })}
                    </View>
                    <Text style={[styles.caption, { color: colors.foregroundMuted }]}>
                      确认后将意见和 {paste.images.length} 张图片发给 Leader
                    </Text>
                  </>
                )}
                {paste.reading && <Text style={[styles.caption, { color: colors.foregroundMuted }]}>正在读取图片…</Text>}
                {paste.error && <Text accessibilityLiveRegion="polite" style={[styles.caption, { color: colors.statusDanger }]}>{paste.error}</Text>}
                <View style={styles.actionRow}>
                  <DetailAction
                    label="确认打回"
                    testID="task-progress-map-confirm-reject"
                    color={colors.statusDanger}
                    borderColor={colors.border}
                    disabled={busy || paste.reading}
                    onPress={() => void run(async () => {
                      const images = paste.images.map(({ data, mimeType }) => ({ data, mimeType }));
                      await onReview(node, false, rejectionComment.trim() || undefined, images.length ? images : undefined);
                      paste.clear();
                      setRejecting(false);
                      setRejectionComment("");
                    }, "已打回修改")}
                  />
                  <DetailAction
                    label="取消"
                    color={colors.foregroundMuted}
                    borderColor={colors.border}
                    disabled={busy}
                    onPress={() => {
                      paste.clear();
                      setRejectionComment("");
                      setRejecting(false);
                    }}
                  />
                </View>
              </View>
            ) : (
              <View style={styles.actionRow}>
                <DetailAction
                  label="✓ 验收通过"
                  testID="task-progress-map-approve"
                  variant="primary"
                  color="#ffffff"
                  backgroundColor={colors.statusSuccess}
                  borderColor={colors.statusSuccess}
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
            <View style={[styles.discussButton, { borderColor: colors.border }]}>
              <Text style={[styles.actionButtonText, { color: colors.foreground }]}>发给 Leader 讨论</Text>
            </View>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export interface TaskProgressMapViewProps {
  plan: TaskPlan;
  theme: PluginTheme;
  liveActivityLabel?: string | null;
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
  liveActivityLabel,
  onReviewed,
  onPlanChange,
  onOpenWorktree,
  onSendToLeader,
  headerActions,
}: TaskProgressMapViewProps) {
  const scroll = useRef<ScrollView>(null);
  const laneScrolls = useRef(new Map<string, ScrollView>());
  const offsets = useRef(new Map<string, number>());
  const [panelWidth, setPanelWidth] = useState(0);
  const [shownHistory, setShownHistory] = useState<string | null>(null);
  const lastReview = useRef<string | null>(null);
  const [anchor, setAnchor] = useState<{ id: string; lane: string; index: number } | null>(null);
  const [overrides, setOverrides] = useState(() => new Map<string, boolean>());
  const [updatedPlan, setUpdatedPlan] = useState<TaskPlan | null>(null);
  const [lightbox, setLightbox] = useState<{ dataUrl: string; caption: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const currentPlan = updatedPlan && updatedPlan.revision > plan.revision ? updatedPlan : plan;
  const { nodes, deliveries } = currentPlan;
  const multiple = deliveries.length > 1;
  const { active, history } = useMemo(() => deliveryTracks(deliveries), [deliveries]);
  const sections = active.flatMap((lane) => lane.sections);
  const pendingCount = sections.filter(({ status }) => status === "pending_review").length;
  // New completions go straight into storage even if history was previously open.
  const historyKey = historyKeyFor(history);
  const historyOpen = shownHistory === historyKey;
  const visibleTracks = historyOpen ? [...active, ...history] : active;
  const compact = panelWidth < 510;
  const laneWidth = laneWidthFor(panelWidth, visibleTracks.length);
  const progress = useMemo(() => summarizePlanProgress(nodes), [nodes]);
  const percentage = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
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

  useEffect(() => {
    if (!anchor) return;
    const frame = requestAnimationFrame(() => {
      scroll.current?.scrollTo({ x: anchor.index * (laneWidth + LANE_GAP), animated: true });
      laneScrolls.current.get(anchor.lane)?.scrollTo({ y: offsets.current.get(anchor.id) ?? 0, animated: true });
    });
    const timer = setTimeout(() => setAnchor(null), 1400);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [anchor, laneWidth]);

  function jumpToReview() {
    const id = nextReviewAnchor(sections, lastReview.current);
    const index = active.findIndex((lane) => lane.sections.some(({ delivery }) => delivery.id === id));
    const item = sections.find(({ delivery }) => delivery.id === id);
    if (!id || !item || index < 0) return;
    lastReview.current = id;
    setOverrides((previous) => new Map(previous).set(expansionKey(item), true));
    setAnchor({ id, lane: active[index].id, index });
  }

  function toggleHistory() {
    setAnchor(null);
    setShownHistory(historyOpen ? null : historyKey);
    if (!historyOpen) {
      const expandedWidth = laneWidthFor(panelWidth, active.length + history.length);
      requestAnimationFrame(() => scroll.current?.scrollTo({
        x: active.length * (expandedWidth + LANE_GAP), animated: true,
      }));
    }
  }

  const graphProps = {
    workspaceId: currentPlan.taskRootWorkspaceId,
    theme, onReviewed, onOpenWorktree, onSendToLeader, applyPlan, busy, beginMutation, endMutation,
    openLightbox: (dataUrl: string, caption: string) => setLightbox({ dataUrl, caption }),
  };
  const reviewBadge = pendingCount > 0 ? (
    <Pressable
      testID="task-progress-map-pending-reviews"
      accessibilityRole="button"
      onPress={jumpToReview}
      style={[styles.reviewBadge, { backgroundColor: "rgba(217,119,6,0.10)" }]}
    >
      <Text style={[styles.caption, { color: colors.statusWarning }]}>◉ 待你验收 {pendingCount}</Text>
    </Pressable>
  ) : null;
  const historyButton = history.length > 0 ? (
    <Pressable
      accessibilityRole="button"
      testID="task-progress-map-toggle-history"
      accessibilityState={{ expanded: historyOpen }}
      aria-expanded={historyOpen}
      onPress={toggleHistory}
      style={[styles.reviewBadge, { backgroundColor: historyOpen ? "rgba(34,160,94,0.14)" : colors.surface2 }]}
    >
      <Text style={[styles.caption, { color: colors.statusSuccess }]}>✓ 已验收 ({history.length}) {historyOpen ? "▴" : "▾"}</Text>
    </Pressable>
  ) : null;
  return (
    <View
      testID="task-progress-map"
      style={[styles.flex, { backgroundColor: colors.surface0 }]}
      onLayout={(event) => setPanelWidth(event.nativeEvent.layout.width)}
    >
      <View style={[styles.headerSummary, { borderBottomColor: colors.border }]}>
        <View style={styles.headerLeft}>
          <Text numberOfLines={1} style={[styles.headerTitle, { color: colors.foreground }]}>
            {multiple ? `${deliveries.length} 个交付` : currentPlan.title.trim() || "任务进展图"}
          </Text>
          {multiple ? (
            <>
              <Text style={[styles.caption, { color: colors.foregroundMuted }]}>· {active.length} 条活跃泳道</Text>
              {!compact ? reviewBadge : null}
            </>
          ) : progress.total > 0 ? (
            <View style={[styles.progressBadge, { backgroundColor: colors.surface2, borderColor: colors.border }]}>
              <Text style={[styles.progressBadgeText, { color: colors.foreground }]}>
                {progress.done}/{progress.total} ({percentage}%)
              </Text>
            </View>
          ) : null}
        </View>
        {multiple && !compact ? historyButton : null}
        {headerActions ? <View style={styles.headerActions}>{headerActions}</View> : null}
      </View>
      {multiple && compact && (reviewBadge || historyButton) ? (
        <View style={[styles.deliveryMeta, { borderBottomColor: colors.border }]}>
          {reviewBadge}
          <View style={styles.flex} />
          {historyButton}
        </View>
      ) : null}
      {!multiple && progress.total > 0 ? (
        <View
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: progress.total, now: progress.done }}
          style={[styles.progressTrack, { backgroundColor: colors.surface2 }]}
        >
          <View style={[styles.progressFill, {
            width: `${percentage}%`,
            backgroundColor: progress.pendingReview > 0 ? REVIEW_COLOR : colors.statusSuccess,
          }]} />
        </View>
      ) : null}
      {!multiple ? (
        <ScrollView style={styles.flex} contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
          <DeliveryGraph
            {...graphProps}
            stacked={false}
            title={currentPlan.title}
            deliveryId={currentPlan.focusDeliveryId ?? undefined}
            nodes={nodes}
            liveActivityLabel={liveActivityLabel}
          />
        </ScrollView>
      ) : !visibleTracks.length ? (
        <View style={styles.empty}>
          <Text style={[styles.emptyTitle, { color: colors.statusSuccess }]}>✓ 全部交付已验收</Text>
          <Text style={[styles.emptyDesc, { color: colors.foregroundMuted }]}>点击右上角「已验收」查看历史报告</Text>
        </View>
      ) : (
        <ScrollView
          horizontal
          ref={scroll}
          testID="task-progress-map-scroll"
          style={styles.flex}
          contentContainerStyle={styles.tracks}
          keyboardShouldPersistTaps="handled"
        >
          {visibleTracks.map((track, index) => {
            const archived = index >= active.length;
            return (
              <View
                key={track.id}
                testID={`task-progress-map-lane-${track.id}`}
                style={[
                  styles.lane,
                  { width: laneWidth },
                  archived && [styles.archivedLane, { borderColor: colors.border, backgroundColor: colors.surface1 }],
                ]}
              >
                <ScrollView
                  ref={(node) => {
                    if (node) laneScrolls.current.set(track.id, node);
                    else laneScrolls.current.delete(track.id);
                  }}
                  testID={`task-progress-map-lane-scroll-${track.id}`}
                  nestedScrollEnabled
                  style={styles.flex}
                  contentContainerStyle={styles.laneContent}
                  keyboardShouldPersistTaps="handled"
                >
                  {track.sections.map((item, position) => {
                    const { delivery, status, parentTitle, done, total } = item;
                    const { id } = delivery;
                    const key = archived ? `history:${id}` : expansionKey(item);
                    const title = delivery.title.trim() || "未命名交付";
                    const capsule = status === "done" && !archived;
                    const expanded = isDeliveryExpanded(status, overrides.get(key) ?? (archived ? true : undefined));
                    const highlight = status === "pending_review" && anchor?.id === id;
                    const { accentColor, label } = getNodeStatusStyle(status, theme, false);
                    return (
                      <View
                        key={id}
                        testID={`task-progress-map-delivery-${id}`}
                        onLayout={({ nativeEvent }) => offsets.current.set(id, nativeEvent.layout.y)}
                      >
                        {position > 0 ? (
                          <Text testID={`task-progress-map-continuation-${id}`} style={[styles.continuation, { color: colors.foregroundMuted }]}>
                            ↓ 延续
                          </Text>
                        ) : parentTitle ? (
                          <Text style={[styles.branchOrigin, { color: colors.foregroundMuted }]}>
                            ↳ 分支自 {parentTitle}
                          </Text>
                        ) : null}
                        <Pressable
                          testID={`task-progress-map-delivery-header-${id}`}
                          accessibilityRole="button"
                          accessibilityState={{ expanded }}
                          aria-expanded={expanded}
                          onPress={() => setOverrides((previous) => new Map(previous).set(key, !expanded))}
                          style={[
                            styles.sectionHeader,
                            capsule && styles.capsule,
                            highlight && styles.reviewHighlight,
                          ]}
                        >
                          {status === "done" ? (
                            <Text style={[styles.deliveryIcon, { color: colors.statusSuccess }]}>✓</Text>
                          ) : (
                            <View style={[styles.deliveryDot, { backgroundColor: accentColor }]} />
                          )}
                          <Text style={[styles.flex, styles.deliveryTitle, { color: capsule ? colors.statusSuccess : colors.foreground }]}>
                            {title}
                          </Text>
                          <View style={styles.deliveryIndicators}>
                            {!capsule && (
                              <>
                                <Text style={[styles.caption, { color: colors.foregroundMuted }]}>{done}/{total}</Text>
                                <Text style={[styles.caption, { color: accentColor }]}>{label}</Text>
                              </>
                            )}
                            <Text style={[styles.deliveryIcon, { color: capsule ? colors.statusSuccess : colors.foregroundMuted }]}>
                              {expanded ? "⌄" : "›"}
                            </Text>
                          </View>
                        </Pressable>
                        {expanded ? (
                          <View style={styles.graph}>
                            <DeliveryGraph
                              {...graphProps}
                              stacked
                              anchor={highlight ? anchor : undefined}
                              title={title}
                              deliveryId={id}
                              nodes={delivery.nodes}
                              liveActivityLabel={id === currentPlan.focusDeliveryId ? liveActivityLabel : null}
                            />
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </ScrollView>
              </View>
            );
          })}
        </ScrollView>
      )}

      {lightbox ? (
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

function DeliveryGraph({
  nodes, deliveryId, workspaceId, title, stacked, anchor, theme, liveActivityLabel,
  onReviewed, onOpenWorktree, onSendToLeader, openLightbox, applyPlan, busy, beginMutation, endMutation,
}: Omit<TaskProgressMapViewProps, "plan" | "onPlanChange" | "headerActions"> & {
  nodes: PlanNode[];
  deliveryId?: string;
  workspaceId: string;
  title: string;
  stacked: boolean;
  anchor?: { id: string };
  openLightbox: OpenLightbox;
  applyPlan: (next: TaskPlan) => void;
  busy: boolean;
  beginMutation: () => boolean;
  endMutation: () => void;
}) {
  const toggleCriterion = useRpc(toggleCriterionRpc);
  const reviewGoal = useRpc(reviewGoalRpc);
  const [deliveryWarning, setDeliveryWarning] = useState<string>();
  const { colors } = theme;
  const layers = useMemo(() => computePlanLayers(nodes), [nodes]);
  const nodeTitles = useMemo(() => new Map(nodes.map((node) => [node.id, node.title])), [nodes]);
  const readySet = useMemo(() => new Set(findReadyNodeIds(nodes)), [nodes]);
  const sealedIds = useMemo(() => acceptedHistoryIds(nodes), [nodes]);
  const goal = nodes.find((node) => node.role === "goal");
  const defaultNode = stacked && (goal?.status === "pending_review" || goal?.status === "done") ? goal.id : null;
  const discuss = stacked && onSendToLeader
    ? (message: string) => onSendToLeader(`交付「${title}」（deliveryId: ${deliveryId}） · ${message}`)
    : onSendToLeader;
  const [selectedNodeId, selectNode] = useState<string | null>(defaultNode);
  useEffect(() => {
    if (defaultNode) selectNode(defaultNode);
  }, [defaultNode, goal?.reviewId]);
  useEffect(() => {
    if (anchor) selectNode(defaultNode);
  }, [anchor, defaultNode]);

  return (
    <>
      {deliveryWarning && goal?.status === "failed" && (
        <Text accessibilityLiveRegion="polite" style={[styles.bodyText, { color: colors.statusDanger }]}>{deliveryWarning}</Text>
      )}
      {layers.length === 0 ? (
        <View style={styles.empty}>
          <Text style={[styles.emptyTitle, { color: colors.foreground }]}>先立一个目标，再让路径向它蔓延</Text>
          <Text style={[styles.emptyDesc, { color: colors.foregroundMuted }]}>
            和 Leader 约定目标与验收标准后，可以在这里查看执行进度。Leader 提交报告后，你可以查看证据并验收。
          </Text>
          {onSendToLeader ? (
            <DetailAction
              label="和 Leader 立下目标"
              variant="cta"
              color={colors.accentForeground}
              borderColor={colors.accent}
              backgroundColor={colors.accent}
              onPress={() => onSendToLeader("我们先聊清楚这次要达成什么、怎么算通过，再把目标和验收标准记到进展图里。")}
            />
          ) : null}
        </View>
      ) : (
        <>
          {layers.map((layer, index) => {
            const selected = layer.nodes.find((node) => node.id === selectedNodeId);
            return (
              <View key={layer.layerIndex} style={styles.layerBlock}>
                {index > 0 ? (
                  <View aria-hidden style={styles.layerConnector}>
                    <View style={[styles.connectorLine, { backgroundColor: colors.border }]} />
                    <Text style={[styles.connectorArrow, { color: colors.foregroundMuted }]}>▼</Text>
                  </View>
                ) : null}
                <View style={styles.layerRow}>
                  {layer.nodes.map((node) => {
                    const isGoal = node.role === "goal";
                    const status = getNodeStatusStyle(node.status, theme, isGoal);
                    const isSelected = selectedNodeId === node.id;
                    const passedCount = node.acceptanceCriteria.filter((criterion) => criterion.passed).length;
                    const totalCriteria = node.acceptanceCriteria.length;
                    return (
                      <Pressable
                        key={node.id}
                        testID={`task-progress-map-node-${node.id}`}
                        accessibilityRole="button"
                        accessibilityLabel={node.title}
                        accessibilityHint={status.label}
                        accessibilityState={{ expanded: isSelected, disabled: busy }}
                        aria-expanded={isSelected}
                        disabled={busy}
                        onPress={() => selectNode(isSelected ? null : node.id)}
                        style={[
                          styles.nodeCard,
                          stacked && !isGoal && styles.laneNode,
                          isGoal && styles.goalCard,
                          {
                            backgroundColor: isSelected ? colors.surface2 : colors.surface1,
                            borderColor: isSelected && !(stacked && isGoal) ? colors.accent : status.borderColor,
                            borderStyle: status.dashed ? "dashed" : "solid",
                            borderWidth: isSelected || isGoal || status.pulsing ? 2 : 1.5,
                          },
                        ]}
                      >
                        <View style={styles.nodeTopRow}>
                          {isGoal ? (
                            <View style={[styles.goalBadge, { backgroundColor: colors.surface2, borderColor: colors.border }]}>
                              <Text style={[styles.goalBadgeText, { color: colors.foreground }]}>★ 目标</Text>
                            </View>
                          ) : null}
                          <StatusPill status={status} />
                          {!stacked && node.status === "in_progress" && !liveActivityLabel ? (
                            <PulseDot color={RUNNING_COLOR} />
                          ) : null}
                          {!isGoal && node.status === "planned" && readySet.has(node.id) ? (
                            <View style={[styles.readyTag, { borderColor: colors.accent }]}>
                              <Text style={[styles.readyTagText, { color: colors.accent }]}>可执行</Text>
                            </View>
                          ) : null}
                          {totalCriteria > 0 ? (
                            <Text style={[styles.criteriaCount, {
                              color: passedCount === totalCriteria ? colors.statusSuccess : colors.foregroundMuted,
                            }]}>
                              {passedCount}/{totalCriteria}
                            </Text>
                          ) : null}
                        </View>
                        <Text numberOfLines={2} style={[styles.nodeTitle, isGoal && styles.goalTitle, { color: colors.foreground }]}>
                          {node.title}
                        </Text>
                        {node.branch ? (
                          <Text numberOfLines={1} style={[styles.branchLine, { color: colors.foregroundMuted }]}>
                            ⎇ {node.branch}
                          </Text>
                        ) : null}
                        {node.status === "in_progress" ? (
                          <View style={styles.activityRow}>
                            <PulseDot color={RUNNING_COLOR} />
                            <Text numberOfLines={1} style={[styles.branchLine, styles.flex, { color: colors.foregroundMuted }]}>
                              {liveActivityLabel ?? "正在执行…"}
                            </Text>
                          </View>
                        ) : null}
                        {isGoal && node.status === "pending_review" && node.reviewId && !isSelected ? (
                          <Text style={[styles.reviewPromptLine, { color: REVIEW_COLOR }]}>查看验收报告 →</Text>
                        ) : null}
                      </Pressable>
                    );
                  })}
                </View>
                {selected ? (
                  <NodeDetail
                    key={JSON.stringify([deliveryId, selected.id, selected.reviewId])}
                    node={selected}
                    embedded={stacked && selected.role === "goal"}
                    theme={theme}
                    dependencyTitles={selected.dependsOn.map((id) => nodeTitles.get(id) ?? id)}
                    onClose={() => selectNode(null)}
                    onOpenLightbox={openLightbox}
                    onOpenWorktree={onOpenWorktree}
                    onSendToLeader={discuss}
                    sealed={sealedIds.has(selected.id)}
                    busy={busy}
                    beginMutation={beginMutation}
                    endMutation={endMutation}
                    onToggle={async (node, criterion) => {
                      const result = await toggleCriterion({
                        workspaceId,
                        deliveryId,
                        nodeId: node.id,
                        criterionId: criterion.id,
                        reviewId: node.role === "goal" ? node.reviewId ?? undefined : undefined,
                        passed: !criterion.passed,
                      });
                      applyPlan(result.plan);
                    }}
                    onReview={async (node, approved, comment, images) => {
                      if (!node.reviewId) throw new Error("验收报告已失效，请查看最新报告。");
                      const result = await reviewGoal({
                        workspaceId,
                        deliveryId,
                        nodeId: node.id,
                        reviewId: node.reviewId,
                        approved,
                        comment,
                        images,
                      });
                      setDeliveryWarning(result.deliveryWarning);
                      applyPlan(result.plan);
                      onReviewed?.();
                      if (!approved && !images?.length) {
                        discuss?.(`目标「${node.title}」验收打回，需要继续修改：${comment ?? ""}`);
                      }
                    }}
                  />
                ) : null}
              </View>
            );
          })}
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  headerSummary: {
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
  tracks: { minWidth: "100%", flexGrow: 1, padding: TRACK_PADDING, gap: LANE_GAP, alignItems: "stretch" },
  lane: { minHeight: 0, flexShrink: 0 },
  laneContent: { paddingHorizontal: 4, paddingBottom: 24 },
  archivedLane: { borderWidth: 1, borderStyle: "dashed", borderRadius: 10, paddingHorizontal: 4 },
  sectionHeader: {
    minHeight: 36, flexDirection: "row", alignItems: "flex-start", gap: 7,
    paddingVertical: 7, paddingHorizontal: 5, borderRadius: 7,
  },
  capsule: { minHeight: 30, paddingVertical: 5, paddingHorizontal: 11, borderRadius: 16, backgroundColor: "rgba(34,160,94,0.12)" },
  reviewHighlight: { backgroundColor: "rgba(217,119,6,0.18)" },
  continuation: { fontSize: 11, lineHeight: 24, textAlign: "center" },
  branchOrigin: { fontSize: 11, lineHeight: 20, paddingHorizontal: 5 },
  graph: { paddingTop: 5, gap: 4 },
  embeddedContent: { paddingHorizontal: 12, paddingVertical: 12, gap: 12 },
  deliveryTitle: { fontSize: 13, fontWeight: "600", lineHeight: 20 },
  deliveryDot: { width: 7, height: 7, borderRadius: 4, marginTop: 6.5, flexShrink: 0 },
  deliveryIcon: { fontSize: 14, fontWeight: "600", lineHeight: 20, flexShrink: 0 },
  deliveryIndicators: { flexDirection: "row", alignItems: "center", flexShrink: 0, gap: 7, minHeight: 20 },
  deliveryMeta: {
    flexDirection: "row", alignItems: "center", gap: 8,
    paddingHorizontal: 10, paddingVertical: 5, borderBottomWidth: 1,
  },
  reviewBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 12 },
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
  headerActions: { flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 },
  progressTrack: { height: 3, overflow: "hidden" },
  progressFill: { height: "100%" },
  scrollContent: { padding: 10, paddingBottom: 24, gap: 4 },
  empty: { paddingVertical: 28, paddingHorizontal: 14, alignItems: "center", gap: 10 },
  emptyTitle: { fontSize: 14, fontWeight: "600", textAlign: "center" },
  emptyDesc: { fontSize: 12, lineHeight: 18, textAlign: "center" },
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
  laneNode: { flexBasis: 130, minWidth: 120, paddingHorizontal: 9 },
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
  activityRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  caption: { fontSize: 11.5, lineHeight: 16 },
  bodyText: { fontSize: 12, lineHeight: 18 },
  detailCard: { width: "100%", borderRadius: 8, borderWidth: 1, overflow: "hidden" },
  detailTopBar: {
    flexDirection: "row", alignItems: "center", gap: 8,
    paddingHorizontal: 14, minHeight: 38, borderBottomWidth: 1,
  },
  detailStatusRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  detailStatusText: { fontSize: 12, fontWeight: "600" },
  detailContent: { paddingHorizontal: 16, paddingVertical: 18, gap: 20 },
  detailHero: { gap: 8 },
  detailHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  detailTitle: { fontSize: 15, fontWeight: "600", lineHeight: 22 },
  detailSummary: { fontSize: 12.5, lineHeight: 20 },
  closeDetail: { fontSize: 16, fontWeight: "600" },
  detailSection: { gap: 8 },
  sectionLabel: { fontSize: 11.5, fontWeight: "600" },
  reportSummaryBox: { paddingHorizontal: 12, paddingVertical: 10, borderRadius: 8, borderWidth: 1 },
  reportSummaryText: { fontSize: 12.5, lineHeight: 19 },
  criteriaGroup: { gap: 2 },
  criterionItem: { paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, gap: 6 },
  criterionRow: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  checkbox: {
    width: 16, height: 16, borderRadius: 4, borderWidth: 1.5,
    alignItems: "center", justifyContent: "center", marginTop: 2, flexShrink: 0,
  },
  checkboxMark: { color: "#ffffff", fontSize: 10, fontWeight: "700" },
  criterionBody: { flex: 1, minWidth: 0, gap: 3 },
  criterionText: { fontSize: 13, lineHeight: 19 },
  manualHint: { fontSize: 11, fontWeight: "600" },
  evidenceLine: { fontSize: 11.5, lineHeight: 17, paddingLeft: 26 },
  actionRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  ctaButton: { marginTop: 4, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 },
  actionButton: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 8, borderWidth: 1 },
  approveButton: { flex: 1, alignItems: "center", paddingVertical: 9, borderRadius: 8 },
  actionButtonText: { fontSize: 12.5, fontWeight: "600" },
  discussButton: { alignItems: "center", paddingVertical: 8, borderRadius: 7, borderWidth: 1 },
  feedbackImage: { width: 54, height: 48, borderWidth: 1, borderRadius: 7 },
  removeImage: {
    position: "absolute", right: -5, top: -6, width: 20, height: 20, borderRadius: 10,
    borderWidth: 1, alignItems: "center", justifyContent: "center",
  },
  commentInput: { borderRadius: 8, borderWidth: 1, minHeight: 56, padding: 9, fontSize: 12.5, textAlignVertical: "top" },
  screenshotList: { gap: 10 },
  shotCard: { borderRadius: 8, borderWidth: 1, overflow: "hidden" },
  shotImage: { width: "100%", aspectRatio: 16 / 10 },
  shotPlaceholder: { width: "100%", height: 120, alignItems: "center", justifyContent: "center", padding: 10 },
  shotCaption: { fontSize: 11.5, lineHeight: 16, paddingHorizontal: 10, paddingVertical: 7 },
  lightboxBackdrop: {
    flex: 1, alignItems: "center", justifyContent: "center", gap: 10,
    padding: 24, backgroundColor: "rgba(0, 0, 0, 0.82)",
  },
  lightboxImage: { width: "100%", maxWidth: 1120, height: "82%", maxHeight: 620 },
  lightboxText: { color: "#ffffff", fontSize: 13, textAlign: "center" },
});
