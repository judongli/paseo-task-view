import React, { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { SecretaryDock } from "./secretary-dock";
import { getDockTargetRequest, subscribeSecretaryNav } from "./secretary-nav-bridge";
import { loadSidebarMode, saveSidebarMode, type SidebarMode } from "./secretary-dock-logic";
import { TaskSidebarView, type TaskSidebarViewProps } from "./sidebar-view";

const SEGMENTS: ReadonlyArray<{ mode: SidebarMode; label: string }> = [
  { mode: "secretary", label: "✦ 秘书" },
  { mode: "tasks", label: "任务" },
];

/** Sidebar view: [✦ 秘书 | 任务] switch. Both children stay mounted; the inactive one is hidden. */
export function SidebarRoot(props: TaskSidebarViewProps) {
  const { theme } = props;
  const [mode, setMode] = useState<SidebarMode>(loadSidebarMode);
  const select = useCallback((next: SidebarMode) => {
    setMode(next);
    saveSidebarMode(next);
  }, []);
  // "@ 它说话" from the overview must reveal the Secretary even while the task list is showing.
  useEffect(() => {
    let handledSeq = getDockTargetRequest().seq;
    return subscribeSecretaryNav(() => {
      const { seq } = getDockTargetRequest();
      if (seq === handledSeq) return;
      handledSeq = seq;
      setMode("secretary");
    });
  }, []);
  return (
    <View style={[styles.root, { backgroundColor: theme.colors.surface0 }]}>
      <View style={[styles.switchRow, { borderBottomColor: theme.colors.border }]}>
        <View accessibilityRole="tablist" style={[styles.switch, { backgroundColor: theme.colors.surface1 }]}>
          {SEGMENTS.map(({ mode: segment, label }) => {
            const selected = mode === segment;
            return (
              <Pressable
                key={segment}
                testID={`sidebar-mode-${segment}`}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                onPress={() => select(segment)}
                style={[styles.segment, selected && { backgroundColor: theme.colors.surface2 }]}
              >
                <Text style={[styles.segmentText, {
                  color: selected ? theme.colors.foreground : theme.colors.foregroundMuted,
                  fontWeight: selected ? "600" : "400",
                }]}>
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      <View style={[styles.body, mode !== "secretary" && styles.hidden]}>
        <SecretaryDock theme={theme} navigation={props.navigation} visible={mode === "secretary"} />
      </View>
      <View style={[styles.body, mode !== "tasks" && styles.hidden]}>
        <TaskSidebarView {...props} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  switchRow: { padding: 8, borderBottomWidth: 1 },
  switch: { flexDirection: "row", borderRadius: 8, padding: 2, gap: 2 },
  segment: { flex: 1, height: 26, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  segmentText: { fontSize: 12 },
  body: { flex: 1, minHeight: 0 },
  hidden: { display: "none" },
});
