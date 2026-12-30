import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, Platform, Pressable, ScrollView, StyleSheet, Text, type TextStyle, useWindowDimensions, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { secretaryPlansRpc } from "../shared/secretary-plans";
import { watchPlans, type Timeline } from "./secretary-plan-timeline";

const WEB_PRE_WRAP = Platform.OS === "web"
  ? ({ whiteSpace: "pre-wrap", wordBreak: "break-word" } as unknown as TextStyle)
  : undefined;

export function SecretaryPlansPanel({ theme }: { theme: PluginTheme }) {
  // OfficePager keeps the Secretary mounted when it slides out of the viewport.
  const panel = useRef<View>(null);
  const [visible, setVisible] = useState(false);
  const { width, height } = useWindowDimensions();
  useEffect(() => {
    const node = panel.current;
    if (!node) return;
    type Entry = { intersectionRatio: number };
    const Observer = (globalThis as {
      IntersectionObserver?: new (cb: (entries: Entry[]) => void, options: { threshold: number }) => {
        observe(n: unknown): void;
        disconnect(): void;
      };
    }).IntersectionObserver;
    if (Observer) {
      const threshold = 0.001;
      const observer = new Observer(entries => {
        setVisible((entries.at(-1)?.intersectionRatio ?? 0) >= threshold);
      }, { threshold });
      observer.observe(node);
      return () => observer.disconnect();
    }
    // Native scroll offsets change without firing onLayout on the child.
    const measure = () => node.measureInWindow((x, y, w, h) => {
      setVisible(w > 0 && h > 0 && x < width && x + w > 0 && y < height && y + h > 0);
    });
    measure();
    const timer = setInterval(measure, 1500);
    return () => clearInterval(timer);
  }, [width, height]);

  return (
    <View style={styles.scroll} ref={panel} collapsable={false}>
      {visible ? <PlanContents theme={theme} /> : null}
    </View>
  );
}

function PlanContents({ theme }: { theme: PluginTheme }) {
  const read = useRpc(secretaryPlansRpc);
  const [active, setActive] = useState(() => !AppState.currentState || AppState.currentState === "active");
  const [attempt, setAttempt] = useState(0);
  const [timeline, setTimeline] = useState<Timeline | null>();
  useEffect(() => {
    const subscription = AppState.addEventListener("change", state => setActive(state === "active"));
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    if (active) return watchPlans(() => read({}), setTimeline);
  }, [active, attempt, read]);

  const { foregroundMuted, accent } = theme.colors;
  if (!timeline || !timeline.hasContent) {
    return (
      <View style={styles.center}>
        {timeline === undefined && <ActivityIndicator color={accent} />}
        <Text style={{ color: foregroundMuted }}>
          {timeline === undefined ? "正在加载工作计划…" : timeline === null ? "工作计划加载失败" : "暂无工作计划"}
        </Text>
        {timeline === null && (
          <Pressable accessibilityRole="button" hitSlop={8} onPress={() => {
            setTimeline(undefined);
            setAttempt(n => n + 1);
          }}>
            <Text style={{ color: accent }}>重试</Text>
          </Pressable>
        )}
      </View>
    );
  }
  return <SecretaryPlansBody theme={theme} timeline={timeline} />;
}

export function SecretaryPlansBody({
  theme,
  timeline,
}: {
  theme: PluginTheme;
  timeline: Timeline;
}) {
  const { surface1, foreground, foregroundMuted, accent, border, statusWarning } = theme.colors;
  const { groups, pending, followupCount } = timeline;
  const warn = statusWarning ?? accent;

  return (
    <ScrollView
      testID="secretary-plan-timeline"
      style={styles.scroll}
      contentContainerStyle={styles.body}
    >
      <View style={styles.container}>
        <View testID="secretary-followups" style={styles.section}>
          <View style={styles.sectionHeaderRow}>
            <Text style={[styles.sectionKicker, { color: foregroundMuted }]}>定时跟进</Text>
            {followupCount > 0 ? (
              <Text style={[styles.sectionCount, { color: foregroundMuted }]}>{followupCount} 项</Text>
            ) : null}
          </View>
          {followupCount === 0 ? (
            <Text style={[styles.label, { color: foregroundMuted }]}>暂无定时跟进</Text>
          ) : Array.from(groups, ([day, rows], groupIdx) => (
            <View key={day}>
              <Text style={[styles.date, groupIdx === 0 && styles.dateFirst, { color: foreground }]}>{day}</Text>
              {rows.map(row => (
                <View key={row.key} style={[styles.row, { borderLeftColor: border }]}>
                  <View style={[styles.dot, { backgroundColor: row.delay <= 0 ? foregroundMuted : accent }]} />
                  <Text style={[styles.heading, { color: row.delay <= 0 ? foregroundMuted : accent }]}>
                    {row.time}
                    {row.delay <= 0 ? " · 已到时，等待跟进" : ""}
                  </Text>
                  <Text selectable style={[styles.reason, WEB_PRE_WRAP, { color: foreground }]}>
                    {row.reason}
                  </Text>
                  {row.targetTitle || row.target ? (
                    <Text style={[styles.label, { color: foregroundMuted }]}>
                      关联任务 · {row.targetTitle?.trim() || "标题暂不可用"}
                    </Text>
                  ) : null}
                </View>
              ))}
            </View>
          ))}
        </View>

        {pending.length > 0 ? (
          <View testID="secretary-pending" style={styles.section}>
            <View style={styles.sectionHeaderRow}>
              <Text style={[styles.sectionKicker, { color: foregroundMuted }]}>等你处理 · {pending.length}</Text>
            </View>
            {pending.map(item => {
              const tone = item.kind === "decision" ? warn : accent;
              return (
                <View
                  key={item.key}
                  testID="secretary-pending-item"
                  style={[styles.card, { backgroundColor: surface1, borderColor: border, borderLeftColor: tone }]}
                >
                  <View style={styles.cardTop}>
                    <View style={[styles.pill, { borderColor: tone }]}>
                      <Text style={[styles.pillText, { color: tone }]}>
                        {item.kind === "decision" ? "待决策" : "待验收"}
                      </Text>
                    </View>
                    {item.reportedLabel ? (
                      <Text style={[styles.label, styles.time, { color: foregroundMuted }]}>
                        汇报于 {item.reportedLabel}
                      </Text>
                    ) : null}
                  </View>
                  <Text selectable style={[styles.cardTitle, WEB_PRE_WRAP, { color: foreground }]}>{item.title}</Text>
                  <Text selectable style={[styles.reason, WEB_PRE_WRAP, { color: foreground }]}>{item.summary}</Text>
                </View>
              );
            })}
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 20 },
  scroll: { flex: 1, minHeight: 0 },
  body: { paddingHorizontal: 14, paddingTop: 14, paddingBottom: 32 },
  container: { width: "100%", maxWidth: 720, alignSelf: "center", gap: 22 },
  section: { gap: 2 },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 6,
  },
  sectionKicker: { fontSize: 12, fontWeight: "600", lineHeight: 17 },
  sectionCount: { fontSize: 12, lineHeight: 17, fontVariant: ["tabular-nums"] },
  label: { fontSize: 12, lineHeight: 17 },
  time: { fontVariant: ["tabular-nums"], flexShrink: 1 },
  heading: { fontSize: 13, fontWeight: "600", lineHeight: 18, fontVariant: ["tabular-nums"] },
  date: { fontSize: 14, fontWeight: "600", marginTop: 14, marginBottom: 10 },
  dateFirst: { marginTop: 2 },
  row: { marginLeft: 4, borderLeftWidth: 1, paddingLeft: 13, paddingBottom: 14, gap: 4 },
  dot: { position: "absolute", left: -4.5, top: 5, width: 8, height: 8, borderRadius: 4 },
  reason: { fontSize: 14, lineHeight: 21 },
  card: {
    padding: 12,
    marginBottom: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderLeftWidth: 3,
    gap: 7,
  },
  cardTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  cardTitle: { fontSize: 15, fontWeight: "600", lineHeight: 21 },
  pill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, borderWidth: 1 },
  pillText: { fontSize: 11, fontWeight: "600", lineHeight: 15 },
});
