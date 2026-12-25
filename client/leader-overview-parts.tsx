import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { OverviewLeader, OverviewThing } from "../shared/overview-contracts";
import { REVIEW_COLOR } from "./node-detail";
import {
  headlineThing, OVERVIEW_LABEL, relativeTime, stepProgress, tileSteps, waitingNote,
  type OverviewStatus,
} from "./overview-logic";

export function overviewColor(status: OverviewStatus, theme: PluginTheme): string {
  const { colors } = theme;
  switch (status) {
    case "waiting": return colors.statusWarning;
    case "pending_review": return REVIEW_COLOR;
    case "advancing": return colors.accent;
    default: return colors.foregroundMuted;
  }
}

export function StatusChip({ status, theme }: { status: OverviewStatus; theme: PluginTheme }) {
  const color = overviewColor(status, theme);
  return (
    <View style={[styles.chip, { backgroundColor: `${color}24` }]}>
      <Text style={[styles.chipText, { color }]}>{OVERVIEW_LABEL[status]}</Text>
    </View>
  );
}

export function LiveDot({ theme }: { theme: PluginTheme }) {
  return <View accessibilityLabel="有 Agent 在跑" style={[styles.live, { backgroundColor: theme.colors.statusSuccess }]} />;
}

export function LeaderRow({ leader, status, selected, theme, now, onSelect }: {
  leader: OverviewLeader;
  status: OverviewStatus;
  selected: boolean;
  theme: PluginTheme;
  now: number;
  onSelect: () => void;
}) {
  const { colors } = theme;
  const { entry } = leader;
  const thing = headlineThing(leader);
  const wait = waitingNote(thing);
  const { done, total } = stepProgress(thing, entry);
  const extra = leader.things.length > 1 ? ` · 另 ${leader.things.length - 1} 件` : "";
  const tone = overviewColor(status, theme);
  return (
    <Pressable
      testID={`overview-leader-${entry.workspaceId}`}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onSelect}
      style={[
        styles.row,
        {
          borderColor: selected ? colors.border : "transparent",
          borderLeftColor: selected ? colors.accent : "transparent",
          backgroundColor: selected ? colors.surface0 : "transparent",
        },
      ]}
    >
      <View style={styles.rowTop}>
        <Text numberOfLines={1} style={[styles.name, { color: colors.foreground }]}>{entry.workspaceTitle}</Text>
        <StatusChip status={status} theme={theme} />
      </View>
      {wait ? (
        <Text numberOfLines={2} style={[styles.sub, { color: colors.statusWarning, fontWeight: "600" }]}>等你：{wait}</Text>
      ) : thing ? (
        <Text numberOfLines={1} style={[styles.sub, { color: colors.foregroundMuted }]}>{thing.title}</Text>
      ) : null}
      <View style={styles.rowFoot}>
        {entry.runningAgentCount > 0 ? <LiveDot theme={theme} /> : null}
        <Text style={[styles.foot, { color: colors.foregroundMuted }]}>{done}/{total}{extra}</Text>
        <View style={[styles.track, { backgroundColor: colors.border }]}>
          <View style={{ height: 3, width: `${total ? (done / total) * 100 : 0}%`, backgroundColor: tone }} />
        </View>
        <Text numberOfLines={1} style={[styles.foot, { color: colors.foregroundMuted }]}>
          {entry.activityLabel ?? relativeTime(entry.updatedAt, now)}
        </Text>
      </View>
    </Pressable>
  );
}

function stepDotColor(status: string, theme: PluginTheme, current: boolean): string {
  const { colors } = theme;
  if (status === "done") return colors.statusSuccess;
  if (status === "failed") return colors.statusDanger;
  return current ? colors.accent : colors.border;
}

export function LeaderTile({ leader, status, theme, onOpen }: {
  leader: OverviewLeader;
  status: OverviewStatus;
  theme: PluginTheme;
  onOpen: () => void;
}) {
  const { colors } = theme;
  const thing: OverviewThing | null = headlineThing(leader);
  const wait = waitingNote(thing);
  const { shown, hidden } = tileSteps(thing?.steps ?? []);
  const currentIndex = (thing?.steps ?? []).findIndex((s) => s.status !== "done");
  const more = leader.things.length - 1;
  return (
    <Pressable
      testID={`overview-tile-${leader.entry.workspaceId}`}
      accessibilityRole="button"
      onPress={onOpen}
      style={[styles.tile, { backgroundColor: colors.surface0, borderColor: colors.border, borderTopColor: overviewColor(status, theme) }]}
    >
      <View style={styles.rowTop}>
        <Text numberOfLines={1} style={[styles.name, { color: colors.foreground }]}>{leader.entry.workspaceTitle}</Text>
        {leader.entry.runningAgentCount > 0 ? <LiveDot theme={theme} /> : null}
        <StatusChip status={status} theme={theme} />
      </View>
      {wait ? (
        <Text numberOfLines={2} style={[styles.sub, { color: colors.statusWarning, fontWeight: "600" }]}>等你：{wait}</Text>
      ) : thing ? (
        <Text numberOfLines={2} style={[styles.sub, { color: colors.foregroundMuted }]}>{thing.summary || thing.title}</Text>
      ) : (
        <Text style={[styles.sub, { color: colors.foregroundMuted }]}>还没有进行中的事</Text>
      )}
      <View style={styles.steps}>
        {shown.map((step, index) => (
          <View key={`${index}-${step.title}`} style={styles.stepRow}>
            <View style={[styles.stepDot, { backgroundColor: step.status === "done" ? stepDotColor("done", theme, false) : colors.surface0, borderColor: stepDotColor(step.status, theme, index === currentIndex) }]} />
            <Text numberOfLines={1} style={[styles.stepTitle, { color: step.status === "todo" && index !== currentIndex ? colors.foregroundMuted : colors.foreground }]}>
              {step.title}
            </Text>
          </View>
        ))}
        {hidden > 0 ? <Text style={[styles.more, { color: colors.foregroundMuted }]}>还有 {hidden} 步</Text> : null}
        {more > 0 ? <Text style={[styles.more, { color: colors.foregroundMuted }]}>另 {more} 件事</Text> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: { borderRadius: 4, paddingHorizontal: 6, paddingVertical: 1 },
  chipText: { fontSize: 10.5, fontWeight: "600" },
  live: { width: 6, height: 6, borderRadius: 3 },
  row: { borderWidth: 1, borderLeftWidth: 3, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, marginBottom: 2 },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flex: 1, minWidth: 0, fontSize: 13, fontWeight: "600" },
  sub: { fontSize: 12, lineHeight: 17, marginTop: 2 },
  rowFoot: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 6 },
  foot: { fontSize: 11 },
  track: { flex: 1, height: 3, borderRadius: 2, overflow: "hidden" },
  tile: { borderWidth: 1, borderTopWidth: 3, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 },
  steps: { marginTop: 8, gap: 5 },
  stepRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  stepDot: { width: 10, height: 10, borderRadius: 5, borderWidth: 2 },
  stepTitle: { flex: 1, fontSize: 12 },
  more: { fontSize: 11, paddingLeft: 18 },
});
