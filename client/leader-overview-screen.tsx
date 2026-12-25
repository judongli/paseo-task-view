import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { LeaderRow, LeaderTile, LiveDot, StatusChip, overviewColor } from "./leader-overview-parts";
import {
  countByStatus, flattenGroups, groupLeaders, leaderStatus, moveSelection, OVERVIEW_LABEL, OVERVIEW_ORDER,
  relativeTime, resolveSelection, type OverviewLayout,
} from "./overview-logic";
import { requestDockTarget, setOverviewScreenActive } from "./secretary-nav-bridge";
import { TaskRouteView } from "./task-route-view";
import { useLeaderOverview } from "./use-leader-overview";
import type { OverviewLeader } from "../shared/overview-contracts";

const LAYOUTS: ReadonlyArray<{ id: OverviewLayout; label: string }> = [
  { id: "split", label: "列表 + 进展图" },
  { id: "grid", label: "全部铺开" },
];

interface KeyEventLike {
  key?: string;
  target?: { tagName?: string; isContentEditable?: boolean } | null;
  metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean;
  preventDefault?: () => void;
}

function isTypingTarget(target: KeyEventLike["target"]): boolean {
  const tag = target?.tagName?.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || Boolean(target?.isContentEditable);
}

/** ↑↓ switch Leader; ignored while typing anywhere (e.g. the dock composer). */
function useOverviewKeys(enabled: boolean, onMove: (delta: 1 | -1) => void) {
  useEffect(() => {
    if (!enabled || Platform.OS !== "web") return;
    const host = globalThis as unknown as {
      addEventListener?: (t: string, fn: (e: KeyEventLike) => void) => void;
      removeEventListener?: (t: string, fn: (e: KeyEventLike) => void) => void;
    };
    if (!host.addEventListener) return;
    const onKey = (event: KeyEventLike) => {
      if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault?.();
        onMove(event.key === "ArrowDown" ? 1 : -1);
      }
    };
    host.addEventListener("keydown", onKey);
    return () => host.removeEventListener?.("keydown", onKey);
  }, [enabled, onMove]);
}

function TopBar({ leaders, layout, onLayout, theme }: {
  leaders: readonly OverviewLeader[];
  layout: OverviewLayout;
  onLayout: (layout: OverviewLayout) => void;
  theme: PluginTheme;
}) {
  const { colors } = theme;
  const counts = countByStatus(leaders);
  return (
    <View style={[styles.bar, { borderBottomColor: colors.border, backgroundColor: colors.surface0 }]}>
      <Text style={[styles.title, { color: colors.foreground }]}>Leader 总览</Text>
      <View style={styles.counts}>
        {OVERVIEW_ORDER.filter((status) => counts[status] > 0).map((status) => {
          const color = overviewColor(status, theme);
          return (
            <View key={status} style={[styles.count, { backgroundColor: `${color}24` }]}>
              <Text style={[styles.countText, { color }]}>{OVERVIEW_LABEL[status]} {counts[status]}</Text>
            </View>
          );
        })}
      </View>
      <View style={styles.flex} />
      <Text style={[styles.hint, { color: colors.foregroundMuted }]}>↑↓ 切换</Text>
      <View accessibilityRole="tablist" style={[styles.seg, { backgroundColor: colors.surface1 }]}>
        {LAYOUTS.map(({ id, label }) => {
          const on = layout === id;
          return (
            <Pressable
              key={id}
              testID={`overview-layout-${id}`}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              onPress={() => onLayout(id)}
              style={[styles.segBtn, on && { backgroundColor: colors.surface2 }]}
            >
              <Text style={[styles.segText, { color: on ? colors.foreground : colors.foregroundMuted, fontWeight: on ? "600" : "400" }]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function ActionButton({ label, primary, onPress, theme, testID }: {
  label: string; primary?: boolean; onPress: () => void; theme: PluginTheme; testID: string;
}) {
  const { colors } = theme;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.btn,
        { borderColor: primary ? colors.accent : colors.border, backgroundColor: primary ? colors.accent : colors.surface0, opacity: pressed ? 0.8 : 1 },
      ]}
    >
      <Text style={[styles.btnText, { color: primary ? colors.accentForeground : colors.foreground }]}>{label}</Text>
    </Pressable>
  );
}

function DetailHeader({ leader, theme, now, onAt, onGo }: {
  leader: OverviewLeader; theme: PluginTheme; now: number; onAt: () => void; onGo: () => void;
}) {
  const { colors } = theme;
  const { entry } = leader;
  const meta = [`更新于 ${relativeTime(entry.updatedAt, now) || "—"}`, `${leader.things.length} 件事`].join(" · ");
  return (
    <View style={[styles.dHead, { borderBottomColor: colors.border, backgroundColor: colors.surface0 }]}>
      <View style={styles.dRow}>
        <Text numberOfLines={1} style={[styles.dTitle, { color: colors.foreground }]}>{entry.workspaceTitle}</Text>
        <StatusChip status={leaderStatus(leader)} theme={theme} />
        {entry.runningAgentCount > 0 ? <LiveDot theme={theme} /> : null}
        {entry.activityLabel ? <Text numberOfLines={1} style={[styles.meta, { color: colors.foregroundMuted }]}>{entry.activityLabel}</Text> : null}
        <View style={styles.flex} />
        <ActionButton testID="overview-at" label="@ 它说话" onPress={onAt} theme={theme} />
        <ActionButton testID="overview-go" label="去现场 →" primary onPress={onGo} theme={theme} />
      </View>
      <Text style={[styles.meta, { color: colors.foregroundMuted }]}>{meta}</Text>
    </View>
  );
}

function CenterNote({ theme, loading, text, danger }: { theme: PluginTheme; loading?: boolean; text?: string; danger?: boolean }) {
  return (
    <View style={styles.center}>
      {loading ? <ActivityIndicator color={theme.colors.accent} /> : (
        <Text style={{ fontSize: 12, color: danger ? theme.colors.statusDanger : theme.colors.foregroundMuted }}>{text}</Text>
      )}
    </View>
  );
}

export function LeaderOverviewScreen({ theme, navigation }: Pick<PluginScreenProps, "theme" | "navigation">) {
  const { colors } = theme;
  const { leaders, loading, error } = useLeaderOverview();
  const [layout, setLayout] = useState<OverviewLayout>("split");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setOverviewScreenActive(true);
    return () => setOverviewScreenActive(false);
  }, []);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const groups = useMemo(() => groupLeaders(leaders), [leaders]);
  const activeId = resolveSelection(groups, selectedId);
  const selected = flattenGroups(groups).find((l) => l.entry.workspaceId === activeId) ?? null;

  const move = useCallback((delta: 1 | -1) => setSelectedId(moveSelection(groups, activeId, delta)), [groups, activeId]);
  const goToSite = useCallback(() => {
    if (activeId) navigation?.openWorkspace({ workspaceId: activeId });
  }, [activeId, navigation]);
  useOverviewKeys(layout === "split", move);

  const openTile = useCallback((workspaceId: string) => {
    setSelectedId(workspaceId);
    setLayout("split");
  }, []);

  let body: React.ReactNode;
  if (!leaders.length && loading) body = <CenterNote theme={theme} loading />;
  else if (!leaders.length && error) body = <CenterNote theme={theme} danger text={`加载失败：${error}`} />;
  else if (!leaders.length) body = <CenterNote theme={theme} text="还没有 Leader。让秘书派一件事，它就会出现在这里。" />;
  else if (layout === "grid") {
    body = (
      <ScrollView contentContainerStyle={styles.grid} testID="overview-grid">
        {flattenGroups(groups).map((leader) => (
          <View key={leader.entry.workspaceId} style={styles.tileCell}>
            <LeaderTile leader={leader} status={leaderStatus(leader)} theme={theme} onOpen={() => openTile(leader.entry.workspaceId)} />
          </View>
        ))}
      </ScrollView>
    );
  } else {
    body = (
      <View style={styles.split}>
        <ScrollView style={[styles.roster, { borderRightColor: colors.border }]} contentContainerStyle={styles.rosterContent} testID="overview-roster">
          {groups.map((group) => (
            <View key={group.status}>
              <Text style={[styles.group, { color: colors.foregroundMuted }]}>{OVERVIEW_LABEL[group.status]} · {group.leaders.length}</Text>
              {group.leaders.map((leader) => (
                <LeaderRow
                  key={leader.entry.workspaceId}
                  leader={leader}
                  status={group.status}
                  selected={leader.entry.workspaceId === activeId}
                  theme={theme}
                  now={now}
                  onSelect={() => setSelectedId(leader.entry.workspaceId)}
                />
              ))}
            </View>
          ))}
        </ScrollView>
        <View style={styles.detail}>
          {selected ? (
            <>
              <DetailHeader
                leader={selected}
                theme={theme}
                now={now}
                onAt={() => requestDockTarget(selected.entry.workspaceId)}
                onGo={goToSite}
              />
              <TaskRouteView key={selected.entry.workspaceId} workspaceId={selected.entry.workspaceId} theme={theme} />
            </>
          ) : null}
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.surface1 }]}>
      <TopBar leaders={leaders} layout={layout} onLayout={setLayout} theme={theme} />
      {body}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  flex: { flex: 1 },
  bar: { height: 48, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 18, borderBottomWidth: 1 },
  title: { fontSize: 15, fontWeight: "700" },
  counts: { flexDirection: "row", gap: 6 },
  count: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 1 },
  countText: { fontSize: 11, fontWeight: "600" },
  hint: { fontSize: 11 },
  seg: { flexDirection: "row", borderRadius: 7, padding: 2 },
  segBtn: { borderRadius: 5, paddingHorizontal: 10, paddingVertical: 3 },
  segText: { fontSize: 12 },
  split: { flex: 1, minHeight: 0, flexDirection: "row" },
  roster: { width: 300, flexGrow: 0, flexShrink: 0, borderRightWidth: 1 },
  rosterContent: { paddingHorizontal: 10, paddingTop: 4, paddingBottom: 24 },
  group: { fontSize: 11, paddingTop: 10, paddingBottom: 4, paddingHorizontal: 4 },
  detail: { flex: 1, minWidth: 0, minHeight: 0 },
  dHead: { paddingHorizontal: 28, paddingTop: 14, paddingBottom: 10, borderBottomWidth: 1, gap: 2 },
  dRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  dTitle: { fontSize: 18, fontWeight: "700", flexShrink: 1 },
  meta: { fontSize: 12 },
  btn: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 4 },
  btnText: { fontSize: 12, fontWeight: "500" },
  grid: { flexDirection: "row", flexWrap: "wrap", padding: 12, alignContent: "flex-start" },
  tileCell: { width: "33.333%", minWidth: 320, flexGrow: 1, padding: 6 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 40 },
});
