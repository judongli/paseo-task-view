import React, { useEffect, useState } from "react";
import { Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { PlanNode, PlanNodeStatus } from "../shared/plan-contracts";
import {
  CriteriaList, DetailsFold, ReportTitle, ShotPlace, VerdictBar, criterionStatus,
  reportLeftovers, type OpenLightbox,
} from "./acceptance-report";
import type { DecisionSection } from "./route-ledger";
import { initPick, pickFigure, selectRow, stageView } from "./report-pick";
import { inferHeadline } from "./report-text";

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

export function NodeDetail({
  node,
  embedded,
  theme,
  dependencyTitles,
  onClose,
  onOpenLightbox,
  decisions,
}: {
  node: PlanNode;
  embedded: boolean;
  theme: PluginTheme;
  dependencyTitles: string[];
  onClose: () => void;
  onOpenLightbox: OpenLightbox;
  decisions?: DecisionSection[];
}) {
  const { colors } = theme;
  const isGoal = node.role === "goal";
  const status = getNodeStatusStyle(node.status, theme, isGoal);
  const pendingReview = isGoal && node.status === "pending_review";
  const reportSummary = node.report?.summary.trim() || (isGoal ? node.verificationSummary?.trim() : null);
  const screenshots = node.report?.screenshots ?? [];
  const preview = isGoal ? node.preview : undefined;
  const hasReport = Boolean(node.report || reportSummary || screenshots.length || pendingReview);
  const reviewing = pendingReview || Boolean(node.report);
  const statuses = node.acceptanceCriteria.map((criterion) => criterionStatus(criterion, reviewing));
  const branchWorkspaceId = node.workspaceId;
  const waiting = statuses.map((state) => state === "wait");
  const [pick, setPick] = useState(() => initPick(node.acceptanceCriteria, waiting, screenshots));
  useEffect(() => setPick(initPick(node.acceptanceCriteria, waiting, screenshots)), [node.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const stage = stageView(pick, node.acceptanceCriteria, screenshots);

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
              summary={reportSummary || (pendingReview ? "暂无报告摘要" : "")}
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
      </View>
    </View>
  );
}


const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  embeddedContent: { paddingHorizontal: 12, paddingVertical: 12, gap: 12 },
  caption: { fontSize: 11.5, lineHeight: 16 },
  bodyText: { fontSize: 12, lineHeight: 18 },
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
  actionRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
});
