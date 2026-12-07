import React, { useEffect } from "react";
import type {
  PluginClientContext,
  PluginSidebarItemProps,
  PluginSidebarViewProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { mountExplorerBranchSwitchers } from "./client/explorer-branch-switcher";
import { getWorkspaceLayoutFromClient } from "./client/layout-bridge";
import { ProgressMapPanel } from "./client/progress-map-panel";
import {
  openSecretaryAgenda,
  registerSecretaryScreenOpener,
  setSecretaryScreenActive,
  toggleSecretaryScreen,
} from "./client/secretary-nav-bridge";
import { SecretaryScreen } from "./client/secretary-screen";
import { TaskSidebarView } from "./client/sidebar-view";

function SecretarySidebarHeaderItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const isActive = currentScreen?.screenId === "secretary";

  useEffect(() => {
    registerSecretaryScreenOpener(openScreen);
    return () => {
      registerSecretaryScreenOpener(null);
    };
  }, [openScreen]);

  useEffect(() => {
    setSecretaryScreenActive(isActive);
  }, [isActive]);

  useEffect(() => {
    const win =
      typeof globalThis !== "undefined"
        ? (globalThis as unknown as {
            addEventListener?: (t: string, fn: (e: unknown) => void, capture?: boolean) => void;
            removeEventListener?: (t: string, fn: (e: unknown) => void, capture?: boolean) => void;
          })
        : null;
    if (!win?.addEventListener || !win?.removeEventListener) return;
    const onKeyDown = (rawEvent: unknown) => {
      const event = rawEvent as {
        key?: string;
        code?: string;
        metaKey?: boolean;
        ctrlKey?: boolean;
        shiftKey?: boolean;
        altKey?: boolean;
        preventDefault?: () => void;
        stopPropagation?: () => void;
      };
      const mod = Boolean(event.metaKey || event.ctrlKey);
      const isM = event.code === "KeyM" || (event.key ?? "").toLowerCase() === "m";
      // Cmd+Shift+M (or Ctrl+Shift+M / Option+Shift+M): jump straight to Secretary Agenda & focus quick-add
      if ((mod && event.shiftKey && !event.altKey && isM) || (event.altKey && event.shiftKey && !mod && isM)) {
        event.preventDefault?.();
        event.stopPropagation?.();
        openSecretaryAgenda();
        return;
      }
      if ((mod && !event.shiftKey && !event.altKey && isM) || (event.altKey && !mod && !event.shiftKey && isM)) {
        event.preventDefault?.();
        event.stopPropagation?.();
        toggleSecretaryScreen();
      }
    };
    win.addEventListener("keydown", onKeyDown, true);
    return () => {
      win.removeEventListener?.("keydown", onKeyDown, true);
    };
  }, []);

  return (
    <SidebarRow
      icon="Sparkles"
      label="✦ 秘书"
      active={isActive}
      onPress={() => {
        if (isActive) {
          toggleSecretaryScreen();
        } else {
          openScreen({ screenId: "secretary" });
        }
      }}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  const getWorkspaceLayout = (workspaceId: string) =>
    getWorkspaceLayoutFromClient(client, workspaceId);

  const SidebarViewWrapper = (props: PluginSidebarViewProps) => (
    <TaskSidebarView {...props} getWorkspaceLayout={getWorkspaceLayout} />
  );

  // 0) First-class full-page Secretary Screen + native sidebar header entry + Cmd+K command
  const removeSecretaryScreen = client.addScreen({
    id: "secretary",
    title: "✦ 秘书",
    Component: SecretaryScreen,
  });

  const removeSecretaryHeaderItem = client.addSidebarHeaderItem({
    id: "secretary-nav",
    title: "✦ 秘书",
    Component: SecretarySidebarHeaderItem,
  });

  const removeSecretaryCmd = client.addCommandCenterItem({
    id: "open-secretary",
    title: "打开 ✦ 秘书 (⌘M)",
    icon: "Sparkles",
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "secretary" });
    },
  });

  const removeSecretaryAgendaCmd = client.addCommandCenterItem({
    id: "open-secretary-agenda",
    title: "打开 ✦ 秘书待办 (⌘⇧M)",
    icon: "CheckSquare",
    context: "global",
    onSelect() {
      openSecretaryAgenda();
    },
  });

  // 1) Left sidebar: Task Management view
  const removeSidebarView = client.addSidebarView({
    id: "task-view",
    title: "任务视图",
    description: "按任务分组展示 Leader、分支/工作树与子 Worker，并直接联动右侧原生文件与更改面板",
    Component: SidebarViewWrapper,
  });

  // 2) Right Explorer: Peer tab alongside "文件" and "更改" (also supports main split pane)
  const removeProgressMapPanel = client.addWorkspacePanel({
    id: "task-map",
    title: "进展图",
    icon: "Workflow",
    locations: ["explorer", "workspace"],
    Component: ProgressMapPanel,
  });

  const removeProgressMapCmd = client.addCommandCenterItem({
    id: "open-task-progress-map",
    title: "打开任务进展图",
    icon: "Workflow",
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel("task-map", { location: "explorer" });
    },
  });

  // 3) Right Explorer: Native toolbar branch dropdown next to `修改时间 ▾` (Files) and `工作区差异 ▾` (Changes)
  const removeBranchSwitchers = mountExplorerBranchSwitchers(client);

  // 4) Automatically seat the "进展图" tab alongside "文件" and "更改" in Explorer (non-intrusive background open)
  let disposed = false;
  const ensuredTabWorkspaces = new Set<string>();
  const ensureProgressMapTab = (workspaceId: string) => {
    if (disposed || ensuredTabWorkspaces.has(workspaceId)) return;
    const layout = getWorkspaceLayout(workspaceId);
    if (!layout) return;
    try {
      const state = layout.get();
      const alreadyOpen = state.tabs.some(
        (t) => t.panelId === "paseo-task-view/task-map",
      );
      if (!alreadyOpen) {
        layout.open(
          { panelId: "paseo-task-view/task-map", params: {} },
          { placement: { type: "explorer" }, intent: "background" },
        );
      }
      ensuredTabWorkspaces.add(workspaceId);
    } catch {
      // Workspace layout may not be hydrated yet; retry once shortly.
      setTimeout(() => {
        if (!disposed && !ensuredTabWorkspaces.has(workspaceId)) {
          const retryLayout = getWorkspaceLayout(workspaceId);
          if (!retryLayout) return;
          try {
            const state = retryLayout.get();
            if (!state.tabs.some((t) => t.panelId === "paseo-task-view/task-map")) {
              retryLayout.open(
                { panelId: "paseo-task-view/task-map", params: {} },
                { placement: { type: "explorer" }, intent: "background" },
              );
            }
            ensuredTabWorkspaces.add(workspaceId);
          } catch {
            // Ignore if workspace is unavailable
          }
        }
      }, 800);
    }
  };

  void client.paseo.workspaces
    .list()
    .then((res) => {
      for (const ws of res.entries) {
        if (!ws.background) ensureProgressMapTab(ws.id);
      }
    })
    .catch(() => {});

  const unsubWorkspaces = client.paseo.workspaces.subscribe((update) => {
    if (update.kind === "upsert" && !update.workspace.background) {
      ensureProgressMapTab(update.workspace.id);
    } else if (update.kind === "remove") {
      ensuredTabWorkspaces.delete(update.id);
    }
  });

  return () => {
    disposed = true;
    unsubWorkspaces();
    removeBranchSwitchers();
    removeProgressMapCmd();
    removeProgressMapPanel();
    removeSidebarView();
    removeSecretaryAgendaCmd();
    removeSecretaryCmd();
    removeSecretaryHeaderItem();
    removeSecretaryScreen();
  };
}
