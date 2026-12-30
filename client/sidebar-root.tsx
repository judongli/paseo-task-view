import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { openSecretaryScreen, rememberLastWorkspaceId } from "./secretary-nav-bridge";
import { TaskSidebarView, type TaskSidebarViewProps } from "./sidebar-view";

export function SidebarRoot({ openOffice, ...props }: TaskSidebarViewProps & { openOffice: () => void }) {
  const { theme } = props;
  const openSecretary = () => {
    rememberLastWorkspaceId(props.active.workspace?.id ?? null);
    if (openSecretaryScreen()) props.dismiss();
  };
  return (
    <View style={[styles.root, { backgroundColor: theme.colors.surface0 }]}>
      <View style={[styles.actions, { borderBottomColor: theme.colors.border }]}>
        <Pressable
          testID="open-secretary"
          accessibilityRole="button"
          accessibilityLabel="打开秘书"
          onPress={openSecretary}
          style={({ pressed }) => [styles.secretary, { backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1 }]}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>✦ 秘书</Text>
        </Pressable>
        <Pressable
          testID="open-office"
          accessibilityRole="button"
          accessibilityLabel="打开办公室"
          onPress={openOffice}
          style={({ pressed }) => [styles.office, { backgroundColor: theme.colors.accent, opacity: pressed ? 0.75 : 1 }]}
        >
          <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" }}>办公室 ↗</Text>
        </Pressable>
      </View>
      <View style={styles.body}>
        <TaskSidebarView {...props} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  actions: { flexDirection: "row", gap: 6, padding: 8, borderBottomWidth: 1 },
  office: { borderRadius: 8, paddingHorizontal: 10, justifyContent: "center" },
  secretary: { flex: 1, height: 30, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  body: { flex: 1, minHeight: 0 },
});
