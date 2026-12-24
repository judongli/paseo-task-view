import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  loadNarrowHintDismissed,
  saveNarrowHintDismissed,
  shouldShowNarrowHint,
} from "./secretary-dock-logic";

const DRAWER_HEIGHT_RATIO = 0.45;
const DRAWER_MIN_HEIGHT = 160;

export interface SecretaryDockToolbarProps {
  readonly theme: PluginTheme;
  readonly width: number;
  /** Height of the whole dock; the todo drawer takes ~45% of it. */
  readonly height: number;
  readonly todoOpenCount: number;
  readonly unreadCount: number;
  readonly onScrollToUnread: () => void;
  /** Existing 查看已读 / 隐藏已读 / 清空已读 buttons (null when nothing is read). */
  readonly historyActions: React.ReactNode;
  readonly onOpenMemory: () => void;
  /** "⌥↑↓ 上一条/下一条 Leader" hint; null when the shortcut is inactive. */
  readonly shortcutHint: string | null;
  /** The existing agenda panel (待办/随记 tabs); kept mounted while collapsed. */
  readonly agendaPanel: React.ReactNode;
}

/** Collapsed toolbar for the sidebar dock: 待办 drawer on the left, 未处理 + ⋯ on the right. */
export function SecretaryDockToolbar({
  theme, width, height, todoOpenCount, unreadCount, onScrollToUnread, historyActions, onOpenMemory, shortcutHint, agendaPanel,
}: SecretaryDockToolbarProps) {
  const [todoOpen, setTodoOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [hintDismissed, setHintDismissed] = useState(loadNarrowHintDismissed);
  const muted = theme.colors.foregroundMuted;
  const drawerHeight = Math.max(DRAWER_MIN_HEIGHT, Math.round(height * DRAWER_HEIGHT_RATIO));
  const btn = (pressed: boolean, active = false) => [
    styles.btn,
    { backgroundColor: active || pressed ? theme.colors.surface2 : "transparent" },
  ];

  return (
    <View testID="secretary-dock-toolbar" style={{ borderBottomColor: theme.colors.border, borderBottomWidth: 1 }}>
      {shouldShowNarrowHint(width, hintDismissed) ? (
        <View testID="secretary-dock-narrow-hint" style={[styles.hint, { backgroundColor: theme.colors.surface1 }]}>
          <Text style={[styles.hintText, { color: muted }]} numberOfLines={1}>把侧栏拖宽一些，聊天更舒服</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭提示"
            hitSlop={8}
            onPress={() => {
              saveNarrowHintDismissed();
              setHintDismissed(true);
            }}
          >
            <Text style={[styles.hintText, { color: muted }]}>×</Text>
          </Pressable>
        </View>
      ) : null}
      <View style={styles.row}>
        <Pressable
          testID="secretary-dock-todo-toggle"
          accessibilityRole="button"
          accessibilityState={{ expanded: todoOpen }}
          onPress={() => setTodoOpen((v) => !v)}
          style={({ pressed }) => btn(pressed, todoOpen)}
        >
          <Text style={[styles.btnText, { color: todoOpen ? theme.colors.foreground : muted }]}>
            待办{todoOpenCount > 0 ? ` ${todoOpenCount}` : ""} {todoOpen ? "▴" : "▾"}
          </Text>
        </Pressable>
        <View style={styles.right}>
          {unreadCount > 0 ? (
            <Pressable accessibilityRole="button" onPress={onScrollToUnread} style={({ pressed }) => btn(pressed)}>
              <Text style={[styles.btnText, { color: theme.colors.accent, fontWeight: "500" }]}>
                未处理 {unreadCount}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            testID="secretary-dock-more-toggle"
            accessibilityRole="button"
            accessibilityLabel="更多"
            accessibilityState={{ expanded: moreOpen }}
            onPress={() => setMoreOpen((v) => !v)}
            style={({ pressed }) => btn(pressed, moreOpen)}
          >
            <Text style={[styles.btnText, { color: moreOpen ? theme.colors.foreground : muted }]}>⋯</Text>
          </Pressable>
        </View>
      </View>
      {moreOpen ? (
        <View testID="secretary-dock-more-row" style={styles.moreRow}>
          {historyActions}
          <Pressable
            testID="secretary-memory-trigger"
            accessibilityRole="button"
            accessibilityLabel="秘书记忆"
            onPress={onOpenMemory}
            style={({ pressed }) => btn(pressed)}
          >
            <Text style={[styles.btnText, { color: muted }]}>🧠 记忆</Text>
          </Pressable>
          {shortcutHint ? (
            <Text testID="secretary-dock-shortcut-hint" style={[styles.btnText, styles.shortcut, { color: muted }]}>
              {shortcutHint}
            </Text>
          ) : null}
        </View>
      ) : null}
      <View
        testID="secretary-dock-todo-drawer"
        style={todoOpen ? { height: drawerHeight, borderTopColor: theme.colors.border, borderTopWidth: 1 } : styles.hidden}
      >
        {agendaPanel}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { height: 36, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  right: { flexDirection: "row", alignItems: "center", gap: 4 },
  moreRow: { paddingHorizontal: 8, paddingBottom: 6, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 },
  btn: { height: 26, paddingHorizontal: 8, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  btnText: { fontSize: 12 },
  shortcut: { paddingHorizontal: 8 },
  hint: { paddingHorizontal: 12, paddingVertical: 6, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  hintText: { fontSize: 12, flexShrink: 1 },
  hidden: { display: "none" },
});
