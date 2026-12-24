import React, { useCallback, useMemo } from "react";
import { View } from "react-native";
import { useWorkspaces, type PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { SecretaryScreen } from "./secretary-screen";

/** Secretary conversation sized for the left sidebar (single column, collapsed toolbar). */
export function SecretaryDock({ theme, navigation, visible }: Pick<PluginSidebarViewProps, "theme" | "navigation"> & { visible: boolean }) {
  const workspaceRefs = useWorkspaces(useMemo(() => ({}), []));
  const openWorkspace = useCallback(
    ({ workspaceId }: { workspaceId: string }) => {
      const ref = workspaceRefs.find((candidate) => candidate.id === workspaceId);
      if (ref) navigation.openWorkspace(ref);
    },
    [navigation, workspaceRefs],
  );
  const dockNavigation = useMemo(() => ({ openWorkspace }), [openWorkspace]);
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <SecretaryScreen theme={theme} navigation={dockNavigation} variant="dock" dockVisible={visible} />
    </View>
  );
}
