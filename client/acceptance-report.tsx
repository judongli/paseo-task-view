import React, { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from "react-native";
import type { LayoutChangeEvent } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { readReportImageRpc, type AcceptanceCriterion, type PlanNode, type ReportScreenshot } from "../shared/plan-contracts";
import {
  clampFocus, computeFocusViewport, placeImage, stageSizeFor, type FocusRect, type PixelRect,
} from "./report-focus";
import {
  countStatuses, criterionStatus, inferHeadline, parseReportBlocks,
  splitNotDoing, type CriterionStatus,
} from "./report-text";
import type { DecisionSection } from "./route-ledger";
import { parseInlineMarkdown as parseInlineText, type InlineToken } from "./memo-markdown";

const FOCUS_RING_OUTSET = 3;
const FOCUS_RING_WIDTH = 2;
const AMBER = "#d97706";
const MONO = "ui-monospace, Menlo, monospace";

export interface LightboxItem { path?: string; dataUrl?: string; caption: string }
export type OpenLightbox = (items: LightboxItem[], index: number) => void;

// Fields added by the contract upgrade; read defensively so old plans keep rendering.
type ShotExtras = { criterionIds?: string[]; focus?: FocusRect | null };
type CriterionExtras = { description?: string; howToVerify?: string[] };
const shotExtras = (shot: ReportScreenshot): ShotExtras => shot as ReportScreenshot & ShotExtras;
const criterionExtras = (c: AcceptanceCriterion): CriterionExtras => c as AcceptanceCriterion & CriterionExtras;

export function useReportImage(path: string) {
  const readImage = useRpc(readReportImageRpc);
  return useQuery({
    queryKey: ["progress-map-report-image", path],
    queryFn: () => readImage({ path }),
    retry: false,
    gcTime: 60_000,
  });
}

// ── Markdown ────────────────────────────────────────────────────────────

function Inline({ tokens, theme }: { tokens: InlineToken[]; theme: PluginTheme }) {
  const { colors } = theme;
  return (
    <>
      {tokens.map((token, i) => {
        if (token.type === "code") {
          return <Text key={i} style={[styles.code, { backgroundColor: colors.surface2, color: colors.foreground }]}>{token.text}</Text>;
        }
        if (token.type === "text") return <Text key={i}>{token.text}</Text>;
        const label = token.type === "link" ? token.label : token.text;
        const children = "children" in token ? token.children : undefined;
        const inner = children ? <Inline tokens={children} theme={theme} /> : label;
        const style = token.type === "bold" ? styles.bold
          : token.type === "italic" ? styles.italic : token.type === "strike" ? styles.strike : undefined;
        return <Text key={i} style={style}>{inner}</Text>;
      })}
    </>
  );
}

export function ReportMarkdown({ text, theme, color, size = 13 }: {
  text: string; theme: PluginTheme; color?: string; size?: number;
}) {
  const blocks = useMemo(() => parseReportBlocks(text), [text]);
  const { colors } = theme;
  const textStyle = { color: color ?? colors.foreground, fontSize: size, lineHeight: size * 1.55 };
  return (
    <View style={styles.mdRoot}>
      {blocks.map((block, i) => block.kind === "p" ? (
        <Text key={i} style={textStyle}><Inline tokens={parseInlineText(block.text)} theme={theme} /></Text>
      ) : (
        <View key={i} style={styles.mdList}>
          {block.items.map((item, j) => (
            <View key={j} style={styles.mdItem}>
              <Text style={[textStyle, styles.mdMarker, { color: colors.accent }]}>
                {block.kind === "ol" ? `${j + 1}.` : "•"}
              </Text>
              <Text style={[textStyle, styles.flex]}><Inline tokens={parseInlineText(item)} theme={theme} /></Text>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

// ── Title + collapsible details ─────────────────────────────────────────

export function ReportTitle({ node, embedded, theme }: { node: PlanNode; embedded: boolean; theme: PluginTheme }) {
  if (embedded) return null;
  return <Text style={[styles.title, { color: theme.colors.foreground }]}>{node.title}</Text>;
}

/** Everything that used to be a wall of text, folded away by default. */
export function DetailsFold({ node, dependencyTitles, summaryRest, preview, leftovers, theme, onOpenLightbox, defaultOpen = false, briefShown = false, decisions }: {
  node: PlanNode;
  dependencyTitles: string[];
  summaryRest: string;
  preview?: { summary: string; screenshots: ReportScreenshot[] };
  leftovers: string[] | null | undefined;
  theme: PluginTheme;
  onOpenLightbox: OpenLightbox;
  defaultOpen?: boolean;
  /** The step's goal and method already sit in the node brief above; don't repeat them here. */
  briefShown?: boolean;
  /** Decision log grouped by step; folded in here instead of cluttering the route trunk. */
  decisions?: DecisionSection[];
}) {
  const { colors } = theme;
  const [open, setOpen] = useState(defaultOpen);
  const split = useMemo(() => splitNotDoing(node.method), [node.method]);
  return (
    <View testID="report-details" style={[styles.fold, { borderColor: colors.border }]}>
      <Pressable
        testID="report-details-toggle"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
        style={styles.foldHead}
      >
        <Text style={[styles.label, styles.flex, { color: colors.foregroundMuted }]}>细节 · 方案、不做、前置、遗留{decisions?.length ? "、决定" : ""}</Text>
        <Text style={[styles.small, { color: colors.foregroundMuted }]}>{open ? "收起 ▴" : "展开 ▾"}</Text>
      </Pressable>
      {open ? (
        <View style={styles.foldBody}>
          {!briefShown && node.goal.trim() ? <Text style={[styles.goal, { color: colors.foreground }]}>{node.goal}</Text> : null}
          {!briefShown && split.plan.trim() ? (
            <View style={[styles.planBox, { backgroundColor: colors.surface1, borderColor: colors.border }]}>
              <Text style={[styles.label, { color: colors.foregroundMuted }]}>方案</Text>
              <ReportMarkdown text={split.plan} theme={theme} />
            </View>
          ) : null}
          {!briefShown && split.notDoing.length > 0 ? (
            <View testID="report-not-doing" style={[styles.notDoing, { borderColor: AMBER, backgroundColor: `${AMBER}1a` }]}>
              <Text style={[styles.notDoingTitle, { color: AMBER }]}>明确不做</Text>
              {split.notDoing.map((item, i) => (
                <Text key={i} style={[styles.notDoingItem, { color: colors.foreground }]}>
                  <Text style={{ color: AMBER, fontWeight: "800" }}>✕ </Text>{item}
                </Text>
              ))}
            </View>
          ) : null}
          {dependencyTitles.length > 0 ? (
            <View style={styles.chips}>
              <Text style={[styles.small, { color: colors.foregroundMuted }]}>前置节点</Text>
              {dependencyTitles.map((title) => (
                <View key={title} style={[styles.chip, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
                  <Text style={[styles.small, { color: colors.foreground }]}>{title}</Text>
                </View>
              ))}
            </View>
          ) : null}
          {summaryRest ? (
            <View>
              <Text style={[styles.label, { color: colors.foregroundMuted }]}>报告补充</Text>
              <ReportMarkdown text={summaryRest} theme={theme} color={colors.foregroundMuted} size={12.5} />
            </View>
          ) : null}
          {preview && (preview.summary.trim() || preview.screenshots.length > 0) ? (
            <View testID="task-progress-map-preview">
              <Text style={[styles.label, { color: colors.foregroundMuted }]}>方案预览</Text>
              {preview.summary.trim() ? <ReportMarkdown text={preview.summary} theme={theme} /> : null}
              <ShotCarousel shots={preview.screenshots} theme={theme} onOpen={onOpenLightbox} />
            </View>
          ) : null}
          <Leftovers items={leftovers} theme={theme} />
          {decisions?.length ? (
            <View testID="report-decisions" style={styles.decisionLog}>
              <Text style={[styles.label, { color: colors.foregroundMuted }]}>
                决定记录（{decisions.reduce((n, g) => n + g.lines.length, 0)}）
              </Text>
              {decisions.map((group) => (
                <View key={group.key} style={styles.decisionGroup}>
                  <Text style={[styles.small, { color: colors.foregroundMuted, fontWeight: "700" }]}>{group.heading}</Text>
                  {group.lines.map((line, i) => (
                    <View key={i} style={[styles.decisionLine, { borderLeftColor: colors.accent, backgroundColor: colors.surface1 }]}>
                      <Text style={[styles.small, { color: colors.foreground, fontSize: 12.5, lineHeight: 18 }]}>{line}</Text>
                    </View>
                  ))}
                </View>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

// ── Verdict bar ─────────────────────────────────────────────────────────

const STATUS_LABEL: Record<CriterionStatus, string> = {
  pass: "通过", wait: "待人工确认", fail: "未通过", todo: "待验证",
};

function statusColor(status: CriterionStatus, theme: PluginTheme): string {
  const { colors } = theme;
  return status === "pass" ? colors.statusSuccess
    : status === "wait" ? AMBER : status === "fail" ? colors.statusDanger : colors.foregroundMuted;
}

function Tag({ label, color }: { label: string; color: string }) {
  return (
    <View style={[styles.tag, { backgroundColor: `${color}22` }]}>
      <Text style={[styles.tagText, { color }]}>{label}</Text>
    </View>
  );
}

export function VerdictBar({ summary, statuses, leftoverCount, theme }: {
  /** headline only; the rest of the summary lives in the details fold */
  summary: string; statuses: CriterionStatus[]; leftoverCount: number | null; theme: PluginTheme;
}) {
  const { colors } = theme;
  const { headline } = useMemo(() => inferHeadline(summary), [summary]);
  const counts = countStatuses(statuses);
  const total = statuses.length || 1;
  const tone = counts.fail > 0 ? colors.statusDanger : counts.wait > 0 ? AMBER
    : counts.pass === statuses.length && statuses.length > 0 ? colors.statusSuccess : colors.foregroundMuted;
  const fallback = counts.fail > 0 ? "有验收项未通过"
    : counts.wait > 0 ? `${counts.wait} 项待你确认` : statuses.length ? "全部验收项已通过" : "暂无结论";
  return (
    <View testID="report-verdict" style={[styles.verdict, { borderColor: tone, backgroundColor: `${tone}14` }]}>
      <Text style={[styles.headline, { color: colors.foreground }]}>{headline || fallback}</Text>
      <View style={styles.chips}>
        {counts.pass > 0 ? <Tag label={`${counts.pass} 通过`} color={colors.statusSuccess} /> : null}
        {counts.wait > 0 ? <Tag label={`${counts.wait} 待人工确认`} color={AMBER} /> : null}
        {counts.fail > 0 ? <Tag label={`${counts.fail} 未通过`} color={colors.statusDanger} /> : null}
        {counts.todo > 0 ? <Tag label={`${counts.todo} 待验证`} color={colors.foregroundMuted} /> : null}
        {leftoverCount !== null && leftoverCount > 0 ? <Tag label={`${leftoverCount} 个遗留`} color={AMBER} /> : null}
      </View>
      <View style={[styles.progress, { backgroundColor: colors.border }]}>
        <View style={{ flex: counts.pass / total, backgroundColor: colors.statusSuccess }} />
        <View style={{ flex: counts.wait / total, backgroundColor: AMBER }} />
        <View style={{ flex: counts.fail / total, backgroundColor: colors.statusDanger }} />
        <View style={{ flex: counts.todo / total }} />
      </View>
    </View>
  );
}

// ── Screenshot stage with focus crop ────────────────────────────────────

export function ShotStage({ shot, theme, onOpen }: {
  shot: ReportScreenshot; theme: PluginTheme; onOpen: () => void;
}) {
  const { colors } = theme;
  const image = useReportImage(shot.path);
  const uri = image.data?.dataUrl;
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [sizeFailed, setSizeFailed] = useState(false);
  const [width, setWidth] = useState(0);
  const [showFull, setShowFull] = useState(false);
  const focus = clampFocus(shotExtras(shot).focus ?? null);

  useEffect(() => {
    if (!uri) return;
    let live = true;
    setSize(null);
    Image.getSize(uri, (w, h) => { if (live) setSize({ w, h }); }, () => { if (live) setSizeFailed(true); });
    return () => { live = false; };
  }, [uri]);

  const stage = stageSizeFor(width || 320);
  const fullView: PixelRect | null = size ? { x: 0, y: 0, w: size.w, h: size.h } : null;
  const smartView: PixelRect | null = size
    ? computeFocusViewport({ imgW: size.w, imgH: size.h, focus, stageAspect: stage.aspect, stageCssWidth: stage.width })
    : null;
  // The smart view is "cropped" when it shows less than the whole image (focus zoom or top slice).
  const cropped = Boolean(size && smartView && (smartView.w < size.w - 1 || smartView.h < size.h - 1));
  const view = showFull ? fullView : smartView;
  const place = size && view ? placeImage(size.w, size.h, view, stage.width, stage.height) : null;
  // The fade hint is only for a tall image sliced from the top; a focus view has its own ring + toggle.
  const cutBelow = Boolean(size && view && !focus && !showFull && view.y + view.h < size.h - 1);
  const letterboxBg = `${colors.accent}14`;

  return (
    <View style={[styles.stageFrame, { borderColor: colors.border }]}>
    <View
      testID="report-shot-stage"
      onLayout={(e: LayoutChangeEvent) => setWidth(Math.floor(e.nativeEvent.layout.width))}
      style={[styles.stage, { height: stage.height, backgroundColor: letterboxBg }]}
    >
      {uri && (place || sizeFailed) ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={shot.caption ? `放大截图：${shot.caption}` : "放大截图"}
          onPress={onOpen}
          style={styles.stageFill}
        >
          <Image
            testID="report-shot-image"
            source={{ uri }}
            resizeMode={place ? "stretch" : "contain"}
            style={place
              ? { position: "absolute", left: place.left, top: place.top, width: place.width, height: place.height,
                  borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border }
              : styles.stageFill}
          />
        </Pressable>
      ) : image.isError ? (
        <Pressable accessibilityRole="button" onPress={() => void image.refetch()} style={styles.stageCenter}>
          <Text style={[styles.small, { color: colors.statusDanger }]}>截图加载失败 · 点击重试</Text>
        </Pressable>
      ) : (
        <View style={styles.stageCenter}><ActivityIndicator size="small" color={colors.foregroundMuted} /></View>
      )}
      {focus && place ? (
        <View
          pointerEvents="none"
          testID="report-shot-focus-ring"
          style={{
            position: "absolute",
            left: place.left + focus.x * place.width - FOCUS_RING_OUTSET,
            top: place.top + focus.y * place.height - FOCUS_RING_OUTSET,
            width: focus.w * place.width + 2 * FOCUS_RING_OUTSET,
            height: focus.h * place.height + 2 * FOCUS_RING_OUTSET,
            borderWidth: FOCUS_RING_WIDTH,
            borderColor: colors.accent,
            borderRadius: 6,
            // very light dimming everywhere except inside the ring
            boxShadow: "0 0 0 9999px rgba(0,0,0,0.07)",
          } as object}
        />
      ) : null}
      {cutBelow ? (
        <View pointerEvents="none" testID="report-shot-fade" style={[styles.stageFade, {
          backgroundImage: `linear-gradient(to bottom, transparent, ${colors.surface0})`,
        } as object]}>
          <Text style={[styles.small, { color: colors.foregroundMuted }]}>下方还有内容 · 点「看全图」</Text>
        </View>
      ) : null}
      {size && (cropped || showFull) ? (
        <Pressable
          testID="report-shot-toggle"
          accessibilityRole="button"
          onPress={() => setShowFull((v) => !v)}
          style={[styles.stageToggle, { backgroundColor: "rgba(0,0,0,0.62)" }]}
        >
          <Text style={styles.stageToggleText}>{showFull ? (focus ? "看关键区域" : "看顶部") : "看全图"}</Text>
        </Pressable>
      ) : null}
    </View>
    </View>
  );
}

/** One stage + 图1/图2 switcher + caption. */
export function ShotCarousel({ shots, theme, onOpen }: {
  shots: ReportScreenshot[]; theme: PluginTheme; onOpen: OpenLightbox;
}) {
  const { colors } = theme;
  const [index, setIndex] = useState(0);
  const current = shots[Math.min(index, shots.length - 1)];
  if (!current) return null;
  const items = shots.map(({ path, caption }) => ({ path, caption }));
  return (
    <View style={styles.carousel}>
      {shots.length > 1 ? (
        <View style={styles.chips}>
          {shots.map((shot, i) => {
            const active = i === Math.min(index, shots.length - 1);
            return (
              <Pressable
                key={`${shot.path}-${i}`}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => setIndex(i)}
                style={[styles.chip, {
                  borderColor: active ? colors.accent : colors.border,
                  backgroundColor: active ? `${colors.accent}22` : colors.surface1,
                }]}
              >
                <Text style={[styles.small, { color: active ? colors.accent : colors.foregroundMuted, fontWeight: "700" }]}>图{i + 1}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      <ShotStage key={current.path} shot={current} theme={theme} onOpen={() => onOpen(items, Math.min(index, shots.length - 1))} />
      <Text style={[styles.small, { color: current.caption ? colors.foregroundMuted : colors.border }]}>
        {current.caption || "（未写图注）"}
      </Text>
    </View>
  );
}

// ── Fixed figure place ──────────────────────────────────────────────────

/**
 * One stage that never moves: shows the selected criterion's figure (zoomed to its focus, ringed),
 * a reserved row for the 图1 / 图2 switch (or the "no figure" note) and a reserved caption line,
 * so changing the selection never shifts the layout.
 */
export function ShotPlace({ shots, shown, indexes, pick, noShot, theme, onPick, onOpen }: {
  shots: ReportScreenshot[]; shown: number | null; indexes: number[]; pick: number; noShot: boolean;
  theme: PluginTheme; onPick: (pick: number) => void; onOpen: OpenLightbox;
}) {
  const { colors } = theme;
  const shot = shown === null ? undefined : shots[shown];
  if (!shot || shown === null) return null;
  const items = shots.map(({ path, caption }) => ({ path, caption }));
  return (
    <View testID="report-shot-place" style={styles.place}>
      <ShotStage key={shot.path} shot={shot} theme={theme} onOpen={() => onOpen(items, shown)} />
      <View style={styles.placeRow}>
        {noShot ? (
          <Text testID="report-no-shot" style={[styles.small, { color: colors.foregroundMuted, opacity: 0.7 }]}>这条没有截图</Text>
        ) : indexes.length > 1 ? indexes.map((shotIndex, n) => {
          const active = n === Math.min(pick, indexes.length - 1);
          return (
            <Pressable
              key={shotIndex}
              testID={`report-figure-${n}`}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => onPick(n)}
              style={[styles.chip, {
                borderColor: active ? colors.accent : colors.border,
                backgroundColor: active ? `${colors.accent}22` : colors.surface1,
              }]}
            >
              <Text style={[styles.small, { color: active ? colors.accent : colors.foregroundMuted, fontWeight: "700" }]}>图{n + 1}</Text>
            </Pressable>
          );
        }) : null}
      </View>
      <Text testID="report-shot-caption" numberOfLines={1} style={[styles.small, styles.placeCaption, { color: colors.foregroundMuted }]}>
        {shot.caption || "（未写图注）"}
      </Text>
    </View>
  );
}

// ── Criteria: one compact row each ──────────────────────────────────────

interface CriteriaListProps {
  node: PlanNode;
  theme: PluginTheme;
  statuses: CriterionStatus[];
  shots: ReportScreenshot[];
  /** the selected row: its figure is on the stage and it is the one expanded */
  selected: number | null;
  onSelect: (index: number) => void;
  canConfirm: (criterion: AcceptanceCriterion) => boolean;
  canReject: boolean;
  busy: boolean;
  onConfirm: (criterion: AcceptanceCriterion) => void;
  onReject: (criterion: AcceptanceCriterion, index: number) => void;
}

export function CriteriaList(props: CriteriaListProps) {
  const { node, theme, statuses, shots, busy, selected } = props;
  const { colors } = theme;
  const criteria = node.acceptanceCriteria;
  return (
    <View style={[styles.criteria, { borderColor: colors.border }]}>
      {criteria.map((criterion, index) => {
        const status = statuses[index];
        const color = statusColor(status, theme);
        const expanded = selected === index;
        const lit = expanded;
        const extras = criterionExtras(criterion);
        const count = shots.filter((s) => shotExtras(s).criterionIds?.includes(criterion.id)).length;
        const confirmable = props.canConfirm(criterion);
        const steps = (extras.howToVerify ?? []).filter((s) => s.trim());
        return (
          <View key={criterion.id} testID={`report-criterion-${index}`}
            style={[styles.criterion, index > 0 && { borderTopWidth: 1, borderTopColor: colors.border },
              (expanded || lit) && { backgroundColor: colors.surface1 },
              { borderLeftWidth: 3, borderLeftColor: lit ? colors.accent : "transparent" }]}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              onPress={() => props.onSelect(index)}
              style={styles.criterionHead}
            >
              <View style={[styles.dot, { backgroundColor: status === "todo" ? colors.surface2 : color }]}>
                <Text style={[styles.dotText, { color: status === "todo" ? colors.foregroundMuted : "#fff" }]}>{index + 1}</Text>
              </View>
              <Text
                testID={lit ? "report-criterion-selected" : undefined}
                numberOfLines={expanded ? undefined : 1}
                style={[styles.criterionTitle, styles.flex, { color: colors.foreground, fontWeight: lit ? "800" : "500" }]}
              >
                {criterion.text}
              </Text>
              {count > 0 ? <Text style={[styles.small, { color: colors.foregroundMuted }]}>📷 {count}</Text> : null}
              <Tag label={STATUS_LABEL[status]} color={color} />
            </Pressable>
            {expanded ? (
              <View style={styles.criterionBody}>
                {extras.description ? <Text style={[styles.body, { color: colors.foreground }]}>{extras.description}</Text> : null}
                <View>
                  <Text style={[styles.label, { color: colors.foregroundMuted }]}>怎么验的</Text>
                  <Text style={[styles.body, { color: criterion.evidence ? colors.foreground : colors.foregroundMuted }]}>
                    {criterion.evidence || "未提供证据"}
                  </Text>
                </View>
                {status === "wait" && confirmable ? (
                  <View testID="report-you-verify" style={[styles.youVerify, { borderColor: AMBER, backgroundColor: `${AMBER}14` }]}>
                    <Text style={[styles.label, { color: AMBER }]}>你来验</Text>
                    {steps.length > 0 ? (
                      <ReportMarkdown text={steps.map((s, i) => `${i + 1}. ${s}`).join("\n")} theme={theme} size={12.5} />
                    ) : (
                      <Text style={[styles.small, { color: colors.foregroundMuted }]}>请按上面的说明亲自核对。</Text>
                    )}
                    <View style={styles.chips}>
                      <Pressable
                        testID="report-criterion-ok"
                        accessibilityRole="button"
                        disabled={busy}
                        onPress={() => props.onConfirm(criterion)}
                        style={[styles.btn, { backgroundColor: colors.statusSuccess, borderColor: colors.statusSuccess, opacity: busy ? 0.55 : 1 }]}
                      >
                        <Text style={[styles.btnText, { color: "#fff" }]}>✓ 没问题</Text>
                      </Pressable>
                      {props.canReject ? (
                        <Pressable
                          testID="report-criterion-bad"
                          accessibilityRole="button"
                          disabled={busy}
                          onPress={() => props.onReject(criterion, index)}
                          style={[styles.btn, { borderColor: colors.statusDanger, opacity: busy ? 0.55 : 1 }]}
                        >
                          <Text style={[styles.btnText, { color: colors.statusDanger }]}>✕ 有问题，打回</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                ) : status === "pass" && criterion.kind === "manual" && confirmable ? (
                  <Pressable accessibilityRole="button" disabled={busy} onPress={() => props.onConfirm(criterion)}>
                    <Text style={[styles.small, { color: colors.accent }]}>撤销确认</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

// ── Leftovers ───────────────────────────────────────────────────────────

export function Leftovers({ items, theme }: { items: string[] | null | undefined; theme: PluginTheme }) {
  const { colors } = theme;
  if (items === null) return null; // no report at all
  return (
    <View testID="report-leftovers" style={styles.leftovers}>
      <Text style={[styles.label, { color: colors.foregroundMuted }]}>遗留问题</Text>
      {items === undefined ? (
        <Text style={[styles.small, { color: colors.foregroundMuted }]}>未单独列出，见上方摘要</Text>
      ) : items.length === 0 ? (
        <Text style={[styles.body, { color: colors.statusSuccess }]}>✓ 无遗留</Text>
      ) : items.map((item, i) => (
        <Text key={i} style={[styles.body, { color: colors.foreground }]}>
          <Text style={{ color: AMBER, fontWeight: "800" }}>! </Text>{item}
        </Text>
      ))}
    </View>
  );
}

/** null = no report; undefined = report that never listed leftovers (legacy); [] = explicitly none. */
export const reportLeftovers = (report: { leftovers?: string[] } | null | undefined): string[] | null | undefined =>
  report ? report.leftovers : null;

export { criterionStatus };

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  mdRoot: { gap: 3, minWidth: 0 },
  mdList: { gap: 2 },
  mdItem: { flexDirection: "row", gap: 6, minWidth: 0 },
  mdMarker: { width: 18, fontWeight: "700" },
  bold: { fontWeight: "700" },
  italic: { fontStyle: "italic" },
  strike: { textDecorationLine: "line-through" },
  code: { fontFamily: MONO, fontSize: 12, borderRadius: 4, paddingHorizontal: 3 },
  hero: { gap: 9, minWidth: 0 },
  title: { fontSize: 15, fontWeight: "700" },
  goal: { fontSize: 15, fontWeight: "700", lineHeight: 22 },
  planBox: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, gap: 4 },
  label: { fontSize: 11, fontWeight: "700", letterSpacing: 0.5 },
  notDoing: { borderWidth: 1, borderStyle: "dashed", borderRadius: 10, paddingHorizontal: 11, paddingVertical: 7, gap: 3 },
  notDoingTitle: { fontSize: 12, fontWeight: "700" },
  notDoingItem: { fontSize: 12.5, lineHeight: 18 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" },
  chip: { borderWidth: 1, borderRadius: 99, paddingHorizontal: 10, paddingVertical: 1 },
  small: { fontSize: 12, lineHeight: 17 },
  tag: { borderRadius: 99, paddingHorizontal: 8, paddingVertical: 1 },
  tagText: { fontSize: 11.5, fontWeight: "700" },
  verdict: { borderWidth: 1, borderRadius: 10, padding: 11, gap: 7 },
  headline: { fontSize: 15, fontWeight: "700", lineHeight: 21 },
  progress: { height: 4, borderRadius: 2, overflow: "hidden", flexDirection: "row", maxWidth: 260 },
  stageFrame: { width: "100%", borderWidth: 1, borderRadius: 8, overflow: "hidden" },
  stage: { width: "100%", overflow: "hidden" },
  stageFade: { position: "absolute", left: 0, right: 0, bottom: 0, height: 44, justifyContent: "flex-end", alignItems: "center", paddingBottom: 4 },
  stageFill: { position: "absolute", left: 0, top: 0, right: 0, bottom: 0 },
  stageCenter: { flex: 1, alignItems: "center", justifyContent: "center" },
  stageToggle: { position: "absolute", top: 6, right: 6, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  stageToggleText: { color: "#fff", fontSize: 11.5, fontWeight: "600" },
  carousel: { gap: 6, minWidth: 0 },
  criteria: { borderWidth: 1, borderRadius: 10, overflow: "hidden" },
  criterion: { paddingHorizontal: 10, paddingVertical: 7 },
  criterionHead: { flexDirection: "row", gap: 8, alignItems: "center" },
  place: { gap: 4, minWidth: 0 },
  placeRow: { minHeight: 26, flexDirection: "row", alignItems: "center", gap: 6 },
  placeCaption: { height: 18 },
  fold: { borderWidth: 1, borderRadius: 10 },
  foldHead: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 11, paddingVertical: 8 },
  decisionLog: { gap: 8 },
  decisionGroup: { gap: 3 },
  decisionLine: { borderLeftWidth: 3, paddingLeft: 8, paddingRight: 6, paddingVertical: 3, borderRadius: 3 },
  foldBody: { paddingHorizontal: 11, paddingBottom: 11, gap: 9, minWidth: 0 },
  criterionTitleRow: { flexDirection: "row", gap: 7, alignItems: "flex-start", flexWrap: "wrap" },
  criterionTitle: { fontSize: 13, lineHeight: 19 },
  dot: { width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", marginTop: 1 },
  dotText: { fontSize: 11.5, fontWeight: "700" },
  criterionBody: { paddingLeft: 31, paddingTop: 8, gap: 9, minWidth: 0 },
  body: { fontSize: 13, lineHeight: 19 },
  youVerify: { borderWidth: 1, borderRadius: 9, padding: 10, gap: 7 },
  btn: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 5 },
  btnText: { fontSize: 12.5, fontWeight: "700" },
  leftovers: { gap: 4 },
});

// ── Lightbox ────────────────────────────────────────────────────────────

const keyTarget = globalThis as unknown as {
  addEventListener?(type: "keydown", listener: (event: { key?: string }) => void): void;
  removeEventListener?(type: "keydown", listener: (event: { key?: string }) => void): void;
};

function LightboxImage({ item }: { item: LightboxItem }) {
  const loaded = useReportImage(item.path ?? "");
  const uri = item.dataUrl ?? loaded.data?.dataUrl;
  if (uri) return <Image source={{ uri }} resizeMode="contain" style={lightboxStyles.image} />;
  if (!item.dataUrl && loaded.isError) return <Text style={lightboxStyles.text}>截图加载失败</Text>;
  return <ActivityIndicator color="#fff" />;
}

export function ReportLightbox({ items, index, onIndex, onClose }: {
  items: LightboxItem[]; index: number; onIndex: (next: number) => void; onClose: () => void;
}) {
  const count = items.length;
  const item = items[Math.min(index, count - 1)];
  useEffect(() => {
    const listener = (event: { key?: string }) => {
      if (event.key === "Escape") onClose();
      else if (event.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      else if (event.key === "ArrowRight" && index < count - 1) onIndex(index + 1);
    };
    keyTarget.addEventListener?.("keydown", listener);
    return () => keyTarget.removeEventListener?.("keydown", listener);
  }, [index, count, onIndex, onClose]);
  if (!item) return null;
  return (
    <Pressable
      testID="task-progress-map-lightbox"
      accessibilityRole="button"
      accessibilityLabel="关闭截图"
      onPress={onClose}
      style={lightboxStyles.backdrop}
    >
      <View style={lightboxStyles.row}>
        {count > 1 ? (
          <Pressable testID="lightbox-prev" accessibilityRole="button" accessibilityLabel="上一张" disabled={index === 0}
            onPress={(e) => { e.stopPropagation(); onIndex(index - 1); }}
            style={[lightboxStyles.arrow, { opacity: index === 0 ? 0.25 : 1 }]}>
            <Text style={lightboxStyles.arrowText}>‹</Text>
          </Pressable>
        ) : null}
        <View style={lightboxStyles.imageBox}><LightboxImage key={item.path ?? item.dataUrl} item={item} /></View>
        {count > 1 ? (
          <Pressable testID="lightbox-next" accessibilityRole="button" accessibilityLabel="下一张" disabled={index >= count - 1}
            onPress={(e) => { e.stopPropagation(); onIndex(index + 1); }}
            style={[lightboxStyles.arrow, { opacity: index >= count - 1 ? 0.25 : 1 }]}>
            <Text style={lightboxStyles.arrowText}>›</Text>
          </Pressable>
        ) : null}
      </View>
      {item.caption ? <Text style={lightboxStyles.text}>{item.caption}</Text> : null}
      <Text style={lightboxStyles.text}>
        {count > 1 ? `${index + 1} / ${count} · ← → 切换 · ` : ""}Esc 或点击空白处关闭
      </Text>
    </Pressable>
  );
}

const lightboxStyles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 24, backgroundColor: "rgba(0, 0, 0, 0.82)" },
  row: { flexDirection: "row", alignItems: "center", width: "100%", maxWidth: 1240, height: "82%", maxHeight: 620, gap: 8 },
  imageBox: { flex: 1, height: "100%", alignItems: "center", justifyContent: "center" },
  image: { width: "100%", height: "100%" },
  arrow: { width: 40, height: 64, alignItems: "center", justifyContent: "center" },
  arrowText: { color: "#fff", fontSize: 40, lineHeight: 44 },
  text: { color: "#ffffff", fontSize: 13, textAlign: "center" },
});
