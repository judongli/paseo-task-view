import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { Step, Thing } from "../shared/route-contracts";
import { PulseDot } from "./node-detail";
import { assignmentLabel, decisionLine, groupDecisions } from "./route-ledger";

const DOT = 14;

function StepDot({ status, theme }: { status: Step["status"]; theme: PluginTheme }) {
  const { colors } = theme;
  if (status === "doing") {
    return (
      <View style={[styles.dot, { borderColor: colors.accent, backgroundColor: colors.surface0 }]}>
        <PulseDot color={colors.accent} size={6} />
      </View>
    );
  }
  const filled = status === "done" ? colors.statusSuccess : status === "failed" ? colors.statusDanger : null;
  return (
    <View
      style={[
        styles.dot,
        { borderColor: filled ?? colors.foregroundMuted, backgroundColor: filled ?? colors.surface0 },
        !filled && { borderStyle: "dashed" },
      ]}
    >
      {filled ? <Text style={styles.dotMark}>{status === "done" ? "✓" : "✕"}</Text> : null}
    </View>
  );
}

function DecisionLines({ lines, theme }: { lines: string[]; theme: PluginTheme }) {
  if (!lines.length) return null;
  return (
    <View style={styles.decisions}>
      {lines.map((line, index) => (
        <View key={index} style={[styles.decision, { borderLeftColor: theme.colors.accent, backgroundColor: theme.colors.surface1 }]}>
          <Text style={[styles.body, { color: theme.colors.foreground }]}>{line}</Text>
        </View>
      ))}
    </View>
  );
}

function StepRow({ step, index, last, decisions, expanded, live, theme, onToggle, children }: {
  step: Step;
  index: number;
  last: boolean;
  decisions: string[];
  expanded: boolean;
  live: string | null | undefined;
  theme: PluginTheme;
  onToggle: () => void;
  children?: React.ReactNode;
}) {
  const { colors } = theme;
  const doing = step.status === "doing";
  const todo = step.status === "todo";
  const detailable = step.status === "done" || step.status === "failed" || step.acceptanceCriteria.length > 0 || Boolean(step.verification);
  const railColor = step.status === "done" ? colors.statusSuccess : colors.border;
  return (
    <View testID={`route-step-${step.id}`} style={styles.row}>
      <View style={styles.rail}>
        <StepDot status={step.status} theme={theme} />
        {!last ? <View style={[styles.line, { backgroundColor: railColor }]} /> : null}
      </View>
      <View style={[styles.content, last && styles.contentLast]}>
        <Pressable
          testID={`route-step-toggle-${step.id}`}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          disabled={!detailable}
          onPress={onToggle}
          style={styles.head}
        >
          <View style={styles.flex}>
            <Text style={[styles.title, { color: todo ? colors.foregroundMuted : colors.foreground }, doing && styles.titleDoing]}>
              <Text style={{ color: colors.foregroundMuted, fontWeight: "500" }}>{index + 1}  </Text>
              {step.title}
            </Text>
            {step.handoff.trim() ? (
              <Text style={[styles.handoff, { color: colors.foregroundMuted }]}>交出 → {step.handoff.trim()}</Text>
            ) : null}
            {step.acceptanceCriteria.length ? (
              <Text numberOfLines={expanded ? undefined : 2} style={[styles.handoff, { color: colors.foregroundMuted }]}>
                怎么验：{step.acceptanceCriteria.map((c) => `${c.passed ? "✓ " : ""}${c.text}`).join(" · ")}
              </Text>
            ) : null}
          </View>
          {detailable ? <Text style={[styles.chevron, { color: colors.foregroundMuted }]}>{expanded ? "⌄" : "›"}</Text> : null}
        </Pressable>
        {doing && live ? (
          <Text numberOfLines={1} style={[styles.small, { color: colors.accent }]}>{live}</Text>
        ) : null}
        {step.status === "failed" && step.failureReason && !expanded ? (
          <Text style={[styles.body, { color: colors.statusDanger }]}>未通过：{step.failureReason}</Text>
        ) : null}
        <DecisionLines lines={decisions} theme={theme} />
        {step.waitingOnUser?.trim() ? (
          <View
            testID={`route-step-waiting-${step.id}`}
            style={[styles.waiting, { borderColor: colors.statusWarning, backgroundColor: `${colors.statusWarning}1f` }]}
          >
            <Text style={[styles.waitingLabel, { color: colors.statusWarning }]}>等你</Text>
            <Text style={[styles.body, { color: colors.foreground, fontWeight: "600" }]}>{step.waitingOnUser.trim()}</Text>
          </View>
        ) : null}
        {step.assignments.length ? (
          <View style={styles.assignments}>
            {step.assignments.map((assignment, i) => (
              <View key={`${assignment.title}-${i}`} style={styles.assignment}>
                <Text numberOfLines={1} style={[styles.small, styles.flex, { color: colors.foreground }]}>
                  <Text style={{ color: colors.foregroundMuted }}>分工 · </Text>{assignment.title}
                </Text>
                <Text style={[styles.small, {
                  color: assignment.status === "done" ? colors.statusSuccess
                    : assignment.status === "doing" ? colors.accent
                    : assignment.status === "failed" ? colors.statusDanger : colors.foregroundMuted,
                }]}>
                  {assignmentLabel(assignment.status)}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        {expanded ? <View style={styles.detail}>{children}</View> : null}
      </View>
    </View>
  );
}

/** The vertical footprints of one thing: each step with what it hands over, what was decided, what waits on the user. */
export function RouteTimeline({ thing, theme, liveActivityLabel, expanded, onToggle, renderDetail }: {
  thing: Thing;
  theme: PluginTheme;
  liveActivityLabel?: string | null;
  expanded: ReadonlySet<string>;
  onToggle: (stepId: string) => void;
  renderDetail: (step: Step, index: number) => React.ReactNode;
}) {
  const { colors } = theme;
  const { byStep, loose } = useMemo(() => groupDecisions(thing), [thing]);
  return (
    <View testID="route-timeline">
      {thing.steps.map((step, index) => (
        <StepRow
          key={step.id}
          step={step}
          index={index}
          last={index === thing.steps.length - 1}
          decisions={(byStep.get(step.id) ?? []).map(decisionLine)}
          expanded={expanded.has(step.id) !== (step.status === "doing")}
          live={liveActivityLabel}
          theme={theme}
          onToggle={() => onToggle(step.id)}
        >
          {renderDetail(step, index)}
        </StepRow>
      ))}
      {loose.length ? (
        <View testID="route-loose-decisions" style={styles.loose}>
          <Text style={[styles.looseLabel, { color: colors.foregroundMuted }]}>其他决定</Text>
          <DecisionLines lines={loose.map(decisionLine)} theme={theme} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  row: { flexDirection: "row", gap: 10 },
  rail: { width: DOT, alignItems: "center", paddingTop: 2 },
  line: { width: 2, flex: 1, marginTop: 3, borderRadius: 1 },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  dotMark: { color: "#ffffff", fontSize: 8, fontWeight: "800", lineHeight: 10 },
  content: { flex: 1, minWidth: 0, gap: 6, paddingBottom: 16 },
  contentLast: { paddingBottom: 4 },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  title: { fontSize: 13, lineHeight: 19, fontWeight: "600" },
  titleDoing: { fontWeight: "700" },
  handoff: { fontSize: 12.5, lineHeight: 18, marginTop: 1 },
  chevron: { fontSize: 14, lineHeight: 19 },
  body: { fontSize: 12.5, lineHeight: 18 },
  small: { fontSize: 11.5, lineHeight: 16 },
  decisions: { gap: 3 },
  decision: { borderLeftWidth: 3, paddingLeft: 8, paddingRight: 6, paddingVertical: 3, borderRadius: 3 },
  waiting: { borderWidth: 1, borderRadius: 9, paddingHorizontal: 10, paddingVertical: 7, gap: 2 },
  waitingLabel: { fontSize: 11, fontWeight: "700", letterSpacing: 0.5 },
  assignments: { gap: 2 },
  assignment: { flexDirection: "row", alignItems: "center", gap: 8 },
  detail: { paddingTop: 2 },
  loose: { gap: 5, paddingTop: 6 },
  looseLabel: { fontSize: 11, fontWeight: "700", letterSpacing: 0.5 },
});
