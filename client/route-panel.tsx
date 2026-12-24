import React, { useCallback, useMemo, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import type { AcceptanceCriterion, PlanNode, ReviewImage } from "../shared/plan-contracts";
import {
  closeThingRpc,
  defaultFocusThing,
  focusThingRpc,
  reviewThingRpc,
  toggleStepCriterionRpc,
  type LedgerStatus,
  type RouteBook,
  type Step,
  type Thing,
} from "../shared/route-contracts";
import { PROJECTED_GOAL_ID, projectGoal, projectStep } from "../shared/route-projection";
import { DetailsFold, ReportLightbox, ReportMarkdown, type LightboxItem } from "./acceptance-report";
import { DetailAction, NodeDetail, REVIEW_COLOR } from "./node-detail";
import { RouteContextMenu, type RouteMenuAction, type RouteMenuTarget } from "./route-context-menu";
import { buildLedger, decisionSections, type LedgerRow } from "./route-ledger";
import type { DecisionSection } from "./route-ledger";
import { RouteTimeline } from "./route-steps";
import { splitNotDoing } from "./report-text";

export interface RoutePanelProps {
  book: RouteBook;
  theme: PluginTheme;
  liveActivityLabel?: string | null;
  onReviewed?: () => void;
  onBookChange?: (book: RouteBook) => void;
  onSendToLeader?: (text: string) => void;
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

function LedgerItem({ row, selected, theme, onSelect, onMenu }: {
  row: LedgerRow;
  selected: boolean;
  theme: PluginTheme;
  onSelect: () => void;
  onMenu: (event: React.MouseEvent) => void;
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
      {...(Platform.OS === "web" ? { onContextMenu: onMenu } : {})}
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

function useBookActions(workspaceId: string, onBookChange?: (book: RouteBook) => void) {
  const focusThing = useRpc(focusThingRpc);
  const closeThing = useRpc(closeThingRpc);
  const toggleCriterion = useRpc(toggleStepCriterionRpc);
  const reviewThing = useRpc(reviewThingRpc);
  return useMemo(() => ({
    focus: (thingId: string) => focusThing({ workspaceId, thingId }).then((r) => onBookChange?.(r.book)),
    close: (thingId: string, action: RouteMenuAction) =>
      closeThing({ workspaceId, thingId, ...action }).then((r) => onBookChange?.(r.book)),
    toggle: (input: Omit<Parameters<typeof toggleCriterion>[0], "workspaceId">) =>
      toggleCriterion({ workspaceId, ...input }).then((r) => onBookChange?.(r.book)),
    review: (input: Omit<Parameters<typeof reviewThing>[0], "workspaceId">) =>
      reviewThing({ workspaceId, ...input }).then((r) => {
        onBookChange?.(r.book);
        return r.deliveryWarning;
      }),
  }), [closeThing, focusThing, onBookChange, reviewThing, toggleCriterion, workspaceId]);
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

function RoutePanelContent({ book, theme, liveActivityLabel, onReviewed, onBookChange, onSendToLeader, headerActions, embedded }: RoutePanelProps) {
  const { colors } = theme;
  const actions = useBookActions(book.taskRootWorkspaceId, onBookChange);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [shelves, setShelves] = useState({ paused: false, ended: false });
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [methodOpen, setMethodOpen] = useState(false);
  const [lightbox, setLightbox] = useState<{ items: LightboxItem[]; index: number } | null>(null);
  const [menu, setMenu] = useState<RouteMenuTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = React.useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | undefined>();

  const ledger = useMemo(() => buildLedger(book), [book]);
  const selected = book.things.find((thing) => thing.id === pickedId) ?? defaultFocusThing(book);
  const waitingCount = ledger.live.filter((row) => row.status === "waiting").length;
  const reviewCount = ledger.live.filter((row) => row.status === "pending_review").length;

  const beginMutation = useCallback(() => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    return true;
  }, []);
  const endMutation = useCallback(() => {
    busyRef.current = false;
    setBusy(false);
  }, []);

  function select(thingId: string) {
    setPickedId(thingId);
    setExpanded(new Set());
    setMethodOpen(false);
    setWarning(undefined);
    void actions.focus(thingId).catch(() => {});
  }

  function openMenu(event: React.MouseEvent, thing: Thing) {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ thingId: thing.id, closed: Boolean(thing.closedAt), x: event.clientX, y: event.clientY });
  }

  async function runClose(thingId: string, action: RouteMenuAction) {
    if (!beginMutation()) return;
    setError(null);
    try {
      await actions.close(thingId, action);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      endMutation();
    }
  }

  const toggleStep = (stepId: string) =>
    setExpanded((previous) => {
      const next = new Set(previous);
      if (!next.delete(stepId)) next.add(stepId);
      return next;
    });

  const openLightbox = (items: LightboxItem[], index: number) => setLightbox({ items, index });
  const discuss = selected && onSendToLeader
    ? (message: string) => onSendToLeader(`事「${selected.title}」（thingId: ${selected.id}） · ${message}`)
    : onSendToLeader;

  const detailFor = (thing: Thing, node: PlanNode, sealed: boolean, embedded: boolean, decisions?: DecisionSection[]) => (
    <NodeDetail
      key={JSON.stringify([thing.id, node.id, node.reviewId])}
      node={node}
      decisions={decisions}
      embedded={embedded}
      theme={theme}
      dependencyTitles={[]}
      onClose={() => {}}
      onOpenLightbox={openLightbox}
      onSendToLeader={discuss}
      sealed={sealed}
      busy={busy}
      beginMutation={beginMutation}
      endMutation={endMutation}
      onToggle={async (target: PlanNode, criterion: AcceptanceCriterion) => {
        await actions.toggle({
          thingId: thing.id,
          nodeId: target.id,
          criterionId: criterion.id,
          reviewId: target.id === PROJECTED_GOAL_ID ? target.reviewId ?? undefined : undefined,
          passed: !criterion.passed,
        });
      }}
      onReview={async (target: PlanNode, approved: boolean, comment?: string, images?: ReviewImage[]) => {
        if (!target.reviewId) throw new Error("验收报告已失效，请查看最新报告。");
        const deliveryWarning = await actions.review({
          thingId: thing.id, reviewId: target.reviewId, approved, comment, images,
        });
        setWarning(deliveryWarning);
        onReviewed?.();
        if (!approved && !images?.length) discuss?.(`「${thing.title}」验收打回，需要继续修改：${comment ?? ""}`);
      }}
    />
  );

  const renderRows = (rows: LedgerRow[]) =>
    rows.map((row) => {
      const thing = book.things.find((entry) => entry.id === row.id)!;
      return (
        <LedgerItem
          key={row.id}
          row={row}
          theme={theme}
          selected={selected?.id === row.id}
          onSelect={() => select(row.id)}
          onMenu={(event) => openMenu(event, thing)}
        />
      );
    });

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
      {error ? <Text accessibilityLiveRegion="polite" style={[styles.error, { color: colors.statusDanger }]}>{error}</Text> : null}

      {!hasThings ? (
        <View style={styles.empty}>
          <Text style={[styles.emptyTitle, { color: colors.foreground }]}>先立一个目标，再排出路线</Text>
          <Text style={[styles.emptyDesc, { color: colors.foregroundMuted }]}>
            和 Leader 约定目标、每一步交出什么、怎么验之后，这里会列出台账和路线。
          </Text>
          {onSendToLeader ? (
            <DetailAction
              label="和 Leader 立下目标"
              variant="cta"
              color={colors.accentForeground}
              borderColor={colors.accent}
              backgroundColor={colors.accent}
              onPress={() => onSendToLeader("我们先聊清楚这次要达成什么、路线怎么走、每步怎么验，再把它记到进展图里。")}
            />
          ) : null}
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
              warning={warning}
              busy={busy}
              onMenu={(event) => openMenu(event, selected)}
              renderStepDetail={(step) => detailFor(selected, stepNode(selected, step), step.status === "done", true)}
              foldNode={goalNode(selected)}
              onOpenLightbox={openLightbox}
              renderReport={() => detailFor(selected, goalNode(selected), selected.reviewStatus === "accepted", true, decisionSections(selected))}
            />
          ) : null}
        </PanelBody>
      )}

      {menu ? (
        <RouteContextMenu
          target={menu}
          theme={theme}
          busy={busy}
          onClose={() => setMenu(null)}
          onAction={(thingId, action) => void runClose(thingId, action)}
        />
      ) : null}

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
  warning, busy, onMenu, renderStepDetail, renderReport, foldNode, onOpenLightbox,
}: {
  thing: Thing;
  theme: PluginTheme;
  liveActivityLabel?: string | null;
  expanded: ReadonlySet<string>;
  onToggleStep: (stepId: string) => void;
  methodOpen: boolean;
  onToggleMethod: () => void;
  warning?: string;
  busy: boolean;
  onMenu: (event: React.MouseEvent) => void;
  renderStepDetail: (step: Step) => React.ReactNode;
  renderReport: () => React.ReactNode;
  foldNode: PlanNode;
  onOpenLightbox: (items: LightboxItem[], index: number) => void;
}) {
  const { colors } = theme;
  const split = useMemo(() => splitNotDoing(thing.method), [thing.method]);
  const hasMethod = Boolean(split.plan.trim() || split.notDoing.length);
  const showReport = thing.reviewStatus !== "none" || Boolean(thing.report);
  const decisions = useMemo(() => decisionSections(thing), [thing]);
  const closedNote = thing.closedAt && thing.closeReason !== "paused" ? "已收起" : null;
  return (
    <View testID={`route-of-${thing.id}`} style={[styles.route, { borderTopColor: colors.border }]}>
      <View style={styles.routeHead}>
        <Text style={[styles.routeTitle, styles.flex, { color: colors.foreground }]}>{thing.title}</Text>
        <Pressable
          testID="route-menu-button"
          accessibilityRole="button"
          accessibilityLabel="更多操作"
          disabled={busy || thing.reviewStatus === "accepted"}
          onPress={(event) => onMenu(event as unknown as React.MouseEvent)}
          hitSlop={6}
          style={[styles.menuButton, { opacity: thing.reviewStatus === "accepted" ? 0 : 1 }]}
        >
          <Text style={[styles.menuDots, { color: colors.foregroundMuted }]}>⋯</Text>
        </Pressable>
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

      {showReport ? (
        <View testID="route-report" style={[styles.report, { borderColor: colors.border, backgroundColor: colors.surface0 }]}>
          <Text style={[styles.label, { color: thing.reviewStatus === "pending" ? REVIEW_COLOR : colors.foregroundMuted }]}>
            {thing.reviewStatus === "pending" ? "待验收 · 验收报告" : thing.reviewStatus === "accepted" ? "已验收 · 验收报告" : "验收报告"}
          </Text>
          {warning && thing.reviewStatus === "rejected" ? (
            <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.statusDanger }]}>{warning}</Text>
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
  error: { fontSize: 11.5, lineHeight: 16, paddingHorizontal: 12, paddingVertical: 6 },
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
  menuButton: { paddingHorizontal: 6 },
  menuDots: { fontSize: 18, lineHeight: 20, fontWeight: "700" },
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
