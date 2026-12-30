import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";

export interface SecretaryDockToolbarProps {
  readonly theme: PluginTheme;
  readonly agendaOpen: boolean;
  readonly onToggleAgenda: () => void;
  readonly onOpenRoom?: () => void;
  readonly todoOpenCount: number;
  readonly unreadCount: number;
  readonly onScrollToUnread: () => void;
  /** Existing 查看已读 / 隐藏已读 / 清空已读 buttons (null when nothing is read). */
  readonly historyActions: React.ReactNode;
  readonly onOpenMemory: () => void;
  /** "⌥↑↓ 上一条/下一条 Leader" hint; null when the shortcut is inactive. */
  readonly shortcutHint: string | null;
}

export function SecretaryDockToolbar({
  theme, agendaOpen, onToggleAgenda, onOpenRoom, todoOpenCount, unreadCount,
  onScrollToUnread, historyActions, onOpenMemory, shortcutHint,
}: SecretaryDockToolbarProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const muted = theme.colors.foregroundMuted;
  const btn = (pressed: boolean, active = false) => [
    styles.btn,
    { backgroundColor: active || pressed ? theme.colors.surface2 : "transparent" },
  ];

  return (
    <View testID="secretary-dock-toolbar" style={{ borderBottomColor: theme.colors.border, borderBottomWidth: 1 }}>
      <View style={styles.row}>
        <Pressable
          testID="secretary-dock-todo-toggle"
          accessibilityRole="button"
          accessibilityState={{ expanded: agendaOpen }}
          accessibilityLabel="待办与计划"
          onPress={onToggleAgenda}
          style={({ pressed }) => btn(pressed, agendaOpen)}
        >
          <Text style={[styles.btnText, { color: agendaOpen ? theme.colors.foreground : muted }]}>
            待办与计划{todoOpenCount > 0 ? ` ${todoOpenCount > 99 ? "99+" : todoOpenCount}` : ""}
          </Text>
        </Pressable>
        <Pressable
          testID="secretary-memory-trigger"
          accessibilityRole="button"
          accessibilityLabel="秘书记忆"
          onPress={onOpenMemory}
          style={({ pressed }) => btn(pressed)}
        >
          <Text style={[styles.btnText, { color: muted }]}>记忆</Text>
        </Pressable>
        {onOpenRoom ? (
          <Pressable
            testID="secretary-open-room"
            accessibilityRole="button"
            accessibilityLabel="像素办公室"
            onPress={onOpenRoom}
            style={({ pressed }) => btn(pressed)}
          >
            <Text style={[styles.btnText, { color: muted }]}>像素办公室 →</Text>
          </Pressable>
        ) : null}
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
          {shortcutHint ? (
            <Text testID="secretary-dock-shortcut-hint" style={[styles.btnText, styles.shortcut, { color: muted }]}>
              {shortcutHint}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 36, paddingHorizontal: 6, flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 2 },
  right: { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 4 },
  moreRow: { paddingHorizontal: 8, paddingBottom: 6, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 },
  btn: { height: 30, paddingHorizontal: 5, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  btnText: { fontSize: 12 },
  shortcut: { paddingHorizontal: 8 },
});
