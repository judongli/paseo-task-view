import React, { useEffect, useRef, useState } from "react";
import { Animated, Image, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { AcceptanceCriterion, PlanNode, PlanNodeStatus, ReviewImage } from "../shared/plan-contracts";
import type { NativeWorktreePanelKind } from "./layout-bridge";
import {
  CriteriaList, DetailsFold, ReportTitle, ShotPlace, VerdictBar, criterionStatus,
  reportLeftovers, type OpenLightbox,
} from "./acceptance-report";
import type { DecisionSection } from "./route-ledger";
import { initPick, pickFigure, selectRow, stageView } from "./report-pick";
import { inferHeadline } from "./report-text";
import { useReviewImagePaste } from "./review-image-paste";

export const RUNNING_COLOR = "#2563eb";
export const REVIEW_COLOR = "#d97706";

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

export function getNodeStatusStyle(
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
export function PulseDot({ color, size = 6 }: { color: string; size?: number }) {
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


export type OpenWorktree = (targetWorkspaceId: string, kind: NativeWorktreePanelKind) => void;

export function DetailAction({ label, onPress, color, borderColor, backgroundColor, disabled, testID, variant }: {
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

export function NodeDetail({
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
  decisions,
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
  decisions?: DecisionSection[];
}) {
  const [rejecting, setRejecting] = useState(false);
  const paste = useReviewImagePaste(rejecting && !busy);
  const [rejectionComment, setRejectionComment] = useState("");
  const [rejectNonce, setRejectNonce] = useState(0);
  const rejectAreaRef = useRef<View>(null);
  const rejectInputRef = useRef<TextInput>(null);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const { colors } = theme;
  const isGoal = node.role === "goal";
  const status = getNodeStatusStyle(node.status, theme, isGoal);
  const canReview = isGoal && node.status === "pending_review" && Boolean(node.reviewId);
  const reportSummary = node.report?.summary.trim() || (isGoal ? node.verificationSummary?.trim() : null);
  const screenshots = node.report?.screenshots ?? [];
  const preview = isGoal ? node.preview : undefined;
  const hasReport = Boolean(node.report || reportSummary || screenshots.length || canReview);
  const reviewing = canReview || Boolean(node.report);
  const statuses = node.acceptanceCriteria.map((criterion) => criterionStatus(criterion, reviewing));
  const branchWorkspaceId = node.workspaceId;
  const waiting = statuses.map((state) => state === "wait");
  const [pick, setPick] = useState(() => initPick(node.acceptanceCriteria, waiting, screenshots));
  useEffect(() => setPick(initPick(node.acceptanceCriteria, waiting, screenshots)), [node.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const stage = stageView(pick, node.acceptanceCriteria, screenshots);

  useEffect(() => {
    if (!rejecting) return;
    const area = rejectAreaRef.current as unknown as { scrollIntoView?(o: object): void } | null;
    area?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    rejectInputRef.current?.focus();
  }, [rejecting, rejectNonce]);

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
        <ReportTitle node={node} embedded={embedded} theme={theme} />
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

        {hasReport ? (
          <View testID="task-progress-map-report" style={styles.detailSection}>
            <VerdictBar
              summary={reportSummary || (canReview ? "暂无报告摘要" : "")}
              statuses={statuses}
              leftoverCount={reportLeftovers(node.report)?.length ?? null}
              theme={theme}
            />
          </View>
        ) : null}

        <ShotPlace
          shots={screenshots}
          shown={pick.shown}
          indexes={stage.indexes}
          pick={pick.pick}
          noShot={stage.noShot}
          theme={theme}
          onPick={(n) => setPick((state) => pickFigure(state, n, node.acceptanceCriteria, screenshots))}
          onOpen={onOpenLightbox}
        />

        {node.acceptanceCriteria.length === 0 ? (
          <Text style={[styles.bodyText, { color: colors.foregroundMuted }]}>暂无验收条件</Text>
        ) : (
          <CriteriaList
            node={node}
            theme={theme}
            statuses={statuses}
            shots={screenshots}
            selected={pick.selected}
            onSelect={(index) => setPick((state) => selectRow(state, index, node.acceptanceCriteria, screenshots))}
            busy={busy}
            canConfirm={(criterion) => criterion.kind === "manual" && !sealed && (!isGoal || canReview)}
            canReject={canReview}
            onConfirm={(criterion) => void run(() => onToggle(node, criterion))}
            onReject={(criterion, index) => {
              const prefix = `【验收项 ${index + 1}：${criterion.text}】有问题：`;
              setRejectionComment((current) => current.trim() ? `${current.trim()}\n${prefix}` : prefix);
              setRejecting(true);
              setRejectNonce((n) => n + 1);
            }}
          />
        )}

        <DetailsFold
          key={`${node.id}-${hasReport}`}
          node={node}
          dependencyTitles={dependencyTitles}
          summaryRest={reportSummary ? inferHeadline(reportSummary).rest : ""}
          preview={preview}
          leftovers={hasReport ? reportLeftovers(node.report) : null}
          defaultOpen={!hasReport}
          briefShown
          decisions={decisions}
          theme={theme}
          onOpenLightbox={onOpenLightbox}
        />

        {canReview ? (
          <View ref={rejectAreaRef} testID="task-progress-map-review"
            style={[styles.detailSection, styles.stickyActions, { backgroundColor: colors.surface0, borderTopColor: colors.border }]}>
            {rejecting ? (
              <View ref={paste.areaRef} collapsable={false} style={styles.detailSection}>
                <TextInput
                  ref={rejectInputRef}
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
                            <Pressable accessibilityRole="button" accessibilityLabel={caption} onPress={() => onOpenLightbox([{ dataUrl: uri, caption }], 0)}>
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


const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  embeddedContent: { paddingHorizontal: 12, paddingVertical: 12, gap: 12 },
  caption: { fontSize: 11.5, lineHeight: 16 },
  bodyText: { fontSize: 12, lineHeight: 18 },
  // "clip" keeps the rounded corners without making the card a scroll container, so the sticky action bar anchors to the real scroller.
  detailCard: { width: "100%", borderRadius: 8, borderWidth: 1, overflow: "clip" } as object,
  detailTopBar: {
    flexDirection: "row", alignItems: "center", gap: 8,
    paddingHorizontal: 14, minHeight: 38, borderBottomWidth: 1,
  },
  detailStatusRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  detailStatusText: { fontSize: 12, fontWeight: "600" },
  detailContent: { paddingHorizontal: 16, paddingVertical: 18, gap: 20 },
  closeDetail: { fontSize: 16, fontWeight: "600" },
  detailSection: { gap: 8 },
  stickyActions: { position: "sticky", bottom: 0, zIndex: 2, paddingVertical: 8, borderTopWidth: 1 } as object,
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
});
