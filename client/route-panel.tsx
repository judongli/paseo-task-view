import React, { useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { PlanNode } from "../shared/plan-contracts";
import {
  defaultFocusThing,
  type LedgerStatus,
  type RouteBook,
  type Step,
  type Thing,
} from "../shared/route-contracts";
import { projectGoal, projectStep } from "../shared/route-projection";
import { DetailsFold, ReportLightbox, ReportMarkdown, type LightboxItem } from "./acceptance-report";
import { NodeDetail, REVIEW_COLOR } from "./node-detail";
import { buildLedger, decisionSections, type LedgerRow } from "./route-ledger";
import type { DecisionSection } from "./route-ledger";
import { RouteTimeline } from "./route-steps";
import { splitNotDoing } from "./report-text";

export interface RoutePanelProps {
  book: RouteBook;
  theme: PluginTheme;
  liveActivityLabel?: string | null;
  headerActions?: React.ReactNode;
  /** Height follows content and the panel does not scroll itself (hosted inside another scroller). */
  embedded?: boolean;
}

function statusColor(status: LedgerStatus, theme: PluginTheme): string {
  const { colors } = theme;
  switch (status) {
    case "advancing": return colors.accent;
    case "waiting": return colors.statusWarning;
    case "pending_review": return REVIEW_COLOR;
    default: return colors.foregroundMuted;
  }
}

function StatusChip({ label, color }: { label: string; color: string }) {
  return (
    <View style={[styles.chip, { backgroundColor: `${color}24` }]}>
      <Text style={[styles.chipText, { color }]}>{label}</Text>
    </View>
  );
}

function LedgerItem({ row, selected, theme, onSelect }: {
  row: LedgerRow;
  selected: boolean;
  theme: PluginTheme;
  onSelect: () => void;
}) {
  const { colors } = theme;
  const tone = statusColor(row.status, theme);
  const off = row.status === "paused" || row.status === "ended";
  const sub = [row.closeNote ?? row.progress, row.idleDays !== null ? `${row.idleDays} 天未动` : null]
    .filter(Boolean).join(" · ");
  return (
    <Pressable
      testID={`route-ledger-row-${row.id}`}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onSelect}
      style={[
        styles.ledgerRow,
        { borderLeftColor: selected ? colors.accent : "transparent", backgroundColor: selected ? colors.surface2 : "transparent" },
      ]}
    >
      <View style={styles.ledgerTop}>
        <Text
          numberOfLines={2}
          style={[styles.ledgerTitle, styles.flex, { color: off ? colors.foregroundMuted : colors.foreground },
            row.closeNote && row.status === "ended" && row.closeNote !== "已验收" && styles.struck]}
        >
          {row.title}
        </Text>
        <StatusChip label={row.status === "ended" && row.closeNote ? "结束" : row.statusLabel} color={tone} />
      </View>
      {row.status === "waiting" && row.waitingNote ? (
        <Text numberOfLines={2} style={[styles.ledgerSub, { color: colors.statusWarning, fontWeight: "600" }]}>
          等你：{row.waitingNote}
        </Text>
      ) : null}
      {sub ? (
        <Text numberOfLines={1} style={[styles.ledgerSub, { color: row.idleDays !== null && !off ? colors.statusWarning : colors.foregroundMuted }]}>
          {sub}
        </Text>
      ) : null}
    </Pressable>
  );
}

function Shelf({ label, rows, open, onToggle, theme, children }: {
  label: string;
  rows: LedgerRow[];
  open: boolean;
  onToggle: () => void;
  theme: PluginTheme;
  children: React.ReactNode;
}) {
  if (!rows.length) return null;
  return (
    <View>
      <Pressable
        testID={`route-shelf-${label}`}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={onToggle}
        style={styles.shelfHead}
      >
        <Text style={[styles.caption, { color: theme.colors.foregroundMuted }]}>
          {label} {rows.length} {open ? "▴" : "▾"}
        </Text>
      </Pressable>
      {open ? children : null}
    </View>
  );
}

function stepNode(thing: Thing, step: Step): PlanNode {
  const index = thing.steps.findIndex((entry) => entry.id === step.id);
  // Handoff, decisions and "waiting" are shown by the step row itself.
  return { ...projectStep(thing, step, index), goal: "", method: "", notes: null, waitingOnUser: null };
}

function goalNode(thing: Thing): PlanNode {
  // Goal and method sit at the top of the route; the report only carries criteria and evidence.
  return { ...projectGoal(thing), goal: "", method: "", notes: null };
}

export function RoutePanel(props: RoutePanelProps) {
  return <RoutePanelContent key={props.book.taskRootWorkspaceId} {...props} />;
}

function PanelBody({ embedded, children }: { embedded?: boolean; children: React.ReactNode }) {
  if (embedded) return <View style={styles.scroll}>{children}</View>;
  return (
    <ScrollView style={styles.flex} contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
}

function RoutePanelContent({ book, theme, liveActivityLabel, headerActions, embedded }: RoutePanelProps) {
  const { colors } = theme;
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [shelves, setShelves] = useState({ paused: false, ended: false });
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [methodOpen, setMethodOpen] = useState(false);
  const [lightbox, setLightbox] = useState<{ items: LightboxItem[]; index: number } | null>(null);

  const ledger = useMemo(() => buildLedger(book), [book]);
  const selected = book.things.find((thing) => thing.id === pickedId) ?? defaultFocusThing(book);
  const waitingCount = ledger.live.filter((row) => row.status === "waiting").length;
  const reviewCount = ledger.live.filter((row) => row.status === "pending_review").length;

  function select(thingId: string) {
    setPickedId(thingId);
    setExpanded(new Set());
    setMethodOpen(false);
  }

  const toggleStep = (stepId: string) =>
    setExpanded((previous) => {
      const next = new Set(previous);
      if (!next.delete(stepId)) next.add(stepId);
      return next;
    });

  const openLightbox = (items: LightboxItem[], index: number) => setLightbox({ items, index });

  const detailFor = (thing: Thing, node: PlanNode, decisions?: DecisionSection[]) => (
    <NodeDetail
      key={JSON.stringify([thing.id, node.id, node.reviewId])}
      node={node}
      decisions={decisions}
      embedded
      theme={theme}
      dependencyTitles={[]}
      onClose={() => {}}
      onOpenLightbox={openLightbox}
    />
  );

  const renderRows = (rows: LedgerRow[]) =>
    rows.map((row) => (
      <LedgerItem
        key={row.id}
        row={row}
        theme={theme}
        selected={selected?.id === row.id}
        onSelect={() => select(row.id)}
      />
    ));

  const hasThings = book.things.length > 0;
  const summaryBits = [
    waitingCount ? `等你 ${waitingCount}` : null,
    reviewCount ? `待验收 ${reviewCount}` : null,
    ledger.live.length - waitingCount - reviewCount > 0 ? `在推进 ${ledger.live.length - waitingCount - reviewCount}` : null,
  ].filter(Boolean);

  return (
    <View testID="task-progress-map" style={[embedded ? styles.embedded : styles.flex, { backgroundColor: colors.surface0 }]}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <View style={styles.flex}>
          <Text style={[styles.headerTitle, { color: colors.foreground }]}>进展图</Text>
          {summaryBits.length ? (
            <Text style={[styles.caption, { color: waitingCount || reviewCount ? colors.statusWarning : colors.foregroundMuted }]}>
              {summaryBits.join(" · ")}
            </Text>
          ) : null}
        </View>
        {headerActions}
      </View>

      {!hasThings ? (
        <View style={styles.empty}>
          <Text style={[styles.emptyTitle, { color: colors.foreground }]}>暂无进展记录</Text>
          <Text style={[styles.emptyDesc, { color: colors.foregroundMuted }]}>
            这里会展示目标、步骤、进度和验收报告。
          </Text>
        </View>
      ) : (
        <PanelBody embedded={embedded}>
          <View testID="route-ledger" style={styles.ledger}>
            {renderRows(ledger.live)}
            {!ledger.live.length ? (
              <Text style={[styles.caption, styles.ledgerEmpty, { color: colors.foregroundMuted }]}>现在没有在推进的事</Text>
            ) : null}
            <Shelf label="暂缓" rows={ledger.paused} open={shelves.paused} theme={theme}
              onToggle={() => setShelves((s) => ({ ...s, paused: !s.paused }))}>
              {renderRows(ledger.paused)}
            </Shelf>
            <Shelf label="结束" rows={ledger.ended} open={shelves.ended} theme={theme}
              onToggle={() => setShelves((s) => ({ ...s, ended: !s.ended }))}>
              {renderRows(ledger.ended)}
            </Shelf>
          </View>

          {selected ? (
            <RouteOfThing
              thing={selected}
              theme={theme}
              liveActivityLabel={liveActivityLabel}
              expanded={expanded}
              onToggleStep={toggleStep}
              methodOpen={methodOpen}
              onToggleMethod={() => setMethodOpen((open) => !open)}
              renderStepDetail={(step) => detailFor(selected, stepNode(selected, step))}
              foldNode={goalNode(selected)}
              onOpenLightbox={openLightbox}
              renderReport={() => detailFor(selected, goalNode(selected), decisionSections(selected))}
            />
          ) : null}
        </PanelBody>
      )}

      {lightbox ? (
        <Modal transparent animationType="fade" visible onRequestClose={() => setLightbox(null)}>
          <ReportLightbox
            items={lightbox.items}
            index={lightbox.index}
            onIndex={(index) => setLightbox({ items: lightbox.items, index })}
            onClose={() => setLightbox(null)}
          />
        </Modal>
      ) : null}
    </View>
  );
}

function RouteOfThing({
  thing, theme, liveActivityLabel, expanded, onToggleStep, methodOpen, onToggleMethod,
  renderStepDetail, renderReport, foldNode, onOpenLightbox,
}: {
  thing: Thing;
  theme: PluginTheme;
  liveActivityLabel?: string | null;
  expanded: ReadonlySet<string>;
  onToggleStep: (stepId: string) => void;
  methodOpen: boolean;
  onToggleMethod: () => void;
  renderStepDetail: (step: Step) => React.ReactNode;
  renderReport: () => React.ReactNode;
  foldNode: PlanNode;
  onOpenLightbox: (items: LightboxItem[], index: number) => void;
}) {
  const { colors } = theme;
  const split = useMemo(() => splitNotDoing(thing.method), [thing.method]);
  const hasMethod = Boolean(split.plan.trim() || split.notDoing.length);
  const hasReport = thing.reviewStatus !== "none" || Boolean(thing.report || thing.verificationSummary);
  const showDetail = hasReport || thing.preview || thing.acceptanceCriteria.length > 0;
  const reportTitle = thing.reviewStatus === "pending" ? "待验收 · 验收报告"
    : thing.reviewStatus === "accepted" ? "已验收 · 验收报告"
    : hasReport ? "验收报告" : "验收条件与预览";
  const decisions = useMemo(() => decisionSections(thing), [thing]);
  const closedNote = thing.closedAt && thing.closeReason !== "paused" ? "已收起" : null;
  return (
    <View testID={`route-of-${thing.id}`} style={[styles.route, { borderTopColor: colors.border }]}>
      <View style={styles.routeHead}>
        <Text style={[styles.routeTitle, styles.flex, { color: colors.foreground }]}>{thing.title}</Text>
      </View>
      {closedNote ? <Text style={[styles.caption, { color: colors.foregroundMuted }]}>{closedNote}</Text> : null}

      <View testID="route-goal" style={styles.block}>
        <Text style={[styles.label, { color: colors.foregroundMuted }]}>★ 目标</Text>
        <Text style={[styles.goal, { color: colors.foreground }]}>{thing.goal.trim() || "（未写目标）"}</Text>
        {hasMethod ? (
          <>
            <Pressable testID="route-method-toggle" accessibilityRole="button" accessibilityState={{ expanded: methodOpen }} onPress={onToggleMethod}>
              <Text style={[styles.caption, { color: colors.accent }]}>方案{split.notDoing.length ? "与不做" : ""} {methodOpen ? "▴" : "▾"}</Text>
            </Pressable>
            {methodOpen ? (
              <View testID="route-method" style={styles.method}>
                {split.plan.trim() ? <ReportMarkdown text={split.plan} theme={theme} /> : null}
                {split.notDoing.length ? (
                  <Text style={[styles.body, { color: colors.foregroundMuted }]}>明确不做：{split.notDoing.join("；")}</Text>
                ) : null}
              </View>
            ) : null}
          </>
        ) : null}
      </View>

      {thing.summary.trim() ? (
        <View testID="route-summary" style={[styles.summary, { borderLeftColor: colors.accent }]}>
          <Text style={[styles.label, { color: colors.foregroundMuted }]}>现在怎样</Text>
          <Text style={[styles.summaryText, { color: colors.foreground }]}>{thing.summary.trim()}</Text>
        </View>
      ) : null}

      {thing.steps.length ? (
        <RouteTimeline
          thing={thing}
          theme={theme}
          liveActivityLabel={liveActivityLabel}
          expanded={expanded}
          onToggle={onToggleStep}
          renderDetail={renderStepDetail}
        />
      ) : (
        <Text style={[styles.caption, { color: colors.foregroundMuted }]}>这件事还没有排路线</Text>
      )}

      {showDetail ? (
        <View testID="route-report" style={[styles.report, { borderColor: colors.border, backgroundColor: colors.surface0 }]}>
          <Text style={[styles.label, { color: thing.reviewStatus === "pending" ? REVIEW_COLOR : colors.foregroundMuted }]}>
            {reportTitle}
          </Text>
          {thing.reviewStatus === "pending" ? (
            <Text style={[styles.body, { color: colors.foregroundMuted }]}>在办公室验收会核对</Text>
          ) : null}
          {renderReport()}
        </View>
      ) : decisions.length ? (
        <DetailsFold
          node={foldNode}
          dependencyTitles={[]}
          summaryRest=""
          leftovers={null}
          briefShown
          decisions={decisions}
          theme={theme}
          onOpenLightbox={onOpenLightbox}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  embedded: { minWidth: 0 },
  header: {
    flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 9, borderBottomWidth: 1,
  },
  headerTitle: { fontSize: 13.5, fontWeight: "700" },
  caption: { fontSize: 11.5, lineHeight: 16 },
  body: { fontSize: 12.5, lineHeight: 18 },
  scroll: { paddingBottom: 32 },
  ledger: { paddingHorizontal: 6, paddingVertical: 6, gap: 1 },
  ledgerRow: { borderLeftWidth: 3, borderRadius: 6, paddingLeft: 8, paddingRight: 8, paddingVertical: 7, gap: 2 },
  ledgerTop: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  ledgerTitle: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  ledgerSub: { fontSize: 11.5, lineHeight: 16 },
  ledgerEmpty: { paddingHorizontal: 11, paddingVertical: 6 },
  struck: { textDecorationLine: "line-through" },
  chip: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 10, flexShrink: 0 },
  chipText: { fontSize: 10.5, fontWeight: "700" },
  shelfHead: { paddingHorizontal: 11, paddingVertical: 7 },
  route: { borderTopWidth: 1, marginTop: 6, paddingHorizontal: 14, paddingTop: 14, gap: 14 },
  routeHead: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  routeTitle: { fontSize: 15, lineHeight: 21, fontWeight: "700" },
  block: { gap: 4 },
  label: { fontSize: 11, fontWeight: "700", letterSpacing: 0.5 },
  goal: { fontSize: 13.5, lineHeight: 20, fontWeight: "600" },
  method: { gap: 4, paddingTop: 2 },
  summary: { borderLeftWidth: 3, paddingLeft: 10, paddingVertical: 2, gap: 2 },
  summaryText: { fontSize: 13, lineHeight: 19 },
  report: { borderWidth: 1, borderRadius: 10, padding: 10, gap: 8 },
  empty: { paddingVertical: 28, paddingHorizontal: 14, alignItems: "center", gap: 10 },
  emptyTitle: { fontSize: 14, fontWeight: "600", textAlign: "center" },
  emptyDesc: { fontSize: 12, lineHeight: 18, textAlign: "center" },
});
