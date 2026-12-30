import React from "react";
import { OfficeVoiceSettings } from "./client/office-voice-settings";
import { registerTaskMapComposer } from "./client/task-map-composer-item";
import { Pressable, Text, View } from "react-native";
import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { useWorkspaces, type PluginClientContext, type PluginScreenProps, type PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { mountExplorerBranchSwitchers } from "./client/explorer-branch-switcher";
import { getWorkspaceLayoutFromClient } from "./client/layout-bridge";
import { MemoPanel } from "./client/memo-panel";
import { ProgressMapPanel } from "./client/progress-map-panel";
import { SecretaryScreen } from "./client/secretary-screen";
import {
  SECRETARY_SCREEN_ID,
  getLastWorkspaceId,
  openSecretaryScreen,
  returnToWorkspace,
  subscribeSecretaryNav,
  registerSecretaryScreenOpener,
  registerWorkspaceLayoutResolver,
} from "./client/secretary-nav-bridge";
import { OfficePager } from "./client/office-pager";
import { OfficeScreen } from "./client/office-screen";
import { SidebarRoot } from "./client/sidebar-root";

const OFFICE_SCREEN_ID = "office";
const EXPLORER_PANEL_IDS = ["task-map", "task-memos"] as const;

function installOfficeShortcut(openOffice: () => void): () => void {
  const win = globalThis as unknown as {
    addEventListener?: (t: string, fn: (e: unknown) => void, capture?: boolean) => void;
    removeEventListener?: (t: string, fn: (e: unknown) => void, capture?: boolean) => void;
  };
  if (!win.addEventListener || !win.removeEventListener) return () => {};
  const onKeyDown = (rawEvent: unknown) => {
    const event = rawEvent as {
      repeat?: boolean; isComposing?: boolean; defaultPrevented?: boolean;
      key?: string; code?: string; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean;
      preventDefault?: () => void; stopPropagation?: () => void;
    };
    const isM = event.code === "KeyM" || (event.key ?? "").toLowerCase() === "m";
    const mod = Boolean(event.metaKey || event.ctrlKey);
    if (!isM || !mod || event.shiftKey || event.altKey || event.isComposing || event.defaultPrevented) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    if (!event.repeat) openOffice();
  };
  win.addEventListener("keydown", onKeyDown, true);
  return () => win.removeEventListener?.("keydown", onKeyDown, true);
}

const foregroundWorkspaces = {
  where: (ws: PluginWorkspaceSnapshot) => !ws.background,
};

function SecretaryPage({ theme, navigation, host }: PluginScreenProps) {
  const refs = useWorkspaces(foregroundWorkspaces);
  const fallbackId = refs.find(ref => ref.hostId === host.id)?.id;
  const lastId = React.useSyncExternalStore(subscribeSecretaryNav, getLastWorkspaceId);
  const goBack = () => {
    if (returnToWorkspace()) return;
    // Child workspaces and dismissed sidebars may have no sidebar ref.
    const workspaceId = lastId ?? fallbackId;
    if (workspaceId) navigation?.openWorkspace({ workspaceId });
  };

  return (
    <OfficePager key={host.id} hostId={host.id} theme={theme} navigation={navigation}>
      {openRoom => (
        <View style={{ flex: 1, minHeight: 0, minWidth: 0, backgroundColor: theme.colors.surface0 }}>
          {(lastId || (navigation && fallbackId)) && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="返回工作区"
              onPress={goBack}
              hitSlop={6}
              style={{ alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 5 }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>← 工作区</Text>
            </Pressable>
          )}
          <SecretaryScreen theme={theme} navigation={navigation} onOpenRoom={openRoom} />
        </View>
      )}
    </OfficePager>
  );
}

export default function contribute(client: PluginClientContext) {
  const removeTaskMapComposer = registerTaskMapComposer(client);
  const removeVoiceSettings = client.addSettingsScreen?.({
    id: "office-voice",
    title: "办公室讲解",
    icon: "Volume2",
    Component: OfficeVoiceSettings,
  });
  const getWorkspaceLayout = (workspaceId: string) =>
    getWorkspaceLayoutFromClient(client, workspaceId);
  registerWorkspaceLayoutResolver(getWorkspaceLayout);

  const openOffice = () => client.openScreen({ screenId: OFFICE_SCREEN_ID });
  const SidebarViewWrapper = (props: PluginSidebarViewProps) => (
    <SidebarRoot {...props} openOffice={openOffice} getWorkspaceLayout={getWorkspaceLayout} />
  );

  registerSecretaryScreenOpener((input) => client.openScreen(input));
  const removeOfficeShortcut = installOfficeShortcut(openOffice);
  const removeSecretaryScreen = client.addScreen({
    id: SECRETARY_SCREEN_ID,
    title: "✦ 秘书",
    Component: SecretaryPage,
  });
  const removeSecretaryCommand = client.addCommandCenterItem({
    id: "open-secretary",
    title: "打开秘书",
    keywords: ["secretary", "助手"],
    icon: "MessagesSquare",
    context: "global",
    onSelect() {
      openSecretaryScreen();
    },
  });

  const removeOfficeScreen = client.addScreen({
    id: OFFICE_SCREEN_ID,
    title: "办公室",
    Component: OfficeScreen,
  });
  const removeOfficeCommand = client.addCommandCenterItem({
    id: "open-office",
    title: "打开办公室",
    keywords: ["office", "负责人", "会议"],
    icon: "MessagesSquare",
    context: "global",
    onSelect: openOffice,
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
  const removeMemoPanel = client.addWorkspacePanel({
    id: "task-memos",
    title: "备忘",
    icon: "FileText",
    locations: ["explorer"],
    Component: MemoPanel,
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
  const removeMemoCmd = client.addCommandCenterItem({
    id: "open-task-memos",
    title: "打开工作区备忘",
    icon: "FileText",
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel("task-memos", { location: "explorer" });
    },
  });

  // 3) Right Explorer: Native toolbar branch dropdown next to `修改时间 ▾` (Files) and `工作区差异 ▾` (Changes)
  const removeBranchSwitchers = mountExplorerBranchSwitchers(client);

  // Seat both tabs in each foreground workspace without opening or focusing Explorer.
  let disposed = false;
  const supportsWorkspaceLayout = typeof (client as { workspaceLayout?: unknown }).workspaceLayout === "function";
  const ensuredTabWorkspaces = new Set<string>();
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const waitingLayouts = new Map<string, () => void>();
  const stopWaitingForLayout = (workspaceId: string) => {
    const timer = retryTimers.get(workspaceId);
    if (timer !== undefined) clearTimeout(timer);
    retryTimers.delete(workspaceId);
    waitingLayouts.get(workspaceId)?.();
    waitingLayouts.delete(workspaceId);
  };
  const ensureExplorerTabs = (workspaceId: string, attempt = 0) => {
    if (!supportsWorkspaceLayout || disposed || ensuredTabWorkspaces.has(workspaceId) || retryTimers.has(workspaceId)) return;
    const layout = getWorkspaceLayout(workspaceId);
    try {
      if (!layout) throw new Error("Workspace layout is unavailable");
      const opened = new Set(layout.get().tabs.map(({ panelId }) => panelId));
      for (const id of EXPLORER_PANEL_IDS) {
        const panelId = `paseo-task-view/${id}`;
        if (opened.has(panelId)) continue;
        layout.open(
          { panelId, params: {} },
          { placement: { type: "explorer" }, intent: "background" },
        );
      }
      ensuredTabWorkspaces.add(workspaceId);
      stopWaitingForLayout(workspaceId);
    } catch {
      const retry = (delay: number) => {
        if (disposed || retryTimers.has(workspaceId)) return;
        retryTimers.set(workspaceId, setTimeout(() => {
          retryTimers.delete(workspaceId);
          ensureExplorerTabs(workspaceId, attempt + 1);
        }, delay));
      };
      // Layout hydration is local and may complete without a daemon update.
      if (layout && !waitingLayouts.has(workspaceId)) {
        waitingLayouts.set(workspaceId, layout.subscribe(() => retry(0)));
      }
      if (attempt < 3) retry(400 * 2 ** attempt);
    }
  };

  const unsubWorkspaces = client.paseo.workspaces.subscribe((update) => {
    if (update.kind === "upsert" && !update.workspace.background) {
      ensureExplorerTabs(update.workspace.id);
    } else if (update.kind === "remove") {
      ensuredTabWorkspaces.delete(update.id);
      stopWaitingForLayout(update.id);
    }
  });

  const seatExistingTabs = async () => {
    const cursors = new Set<string>();
    let cursor: string | undefined;
    while (!disposed) {
      const { entries, pageInfo } = await client.paseo.workspaces.list({
        sort: [{ key: "project_id", direction: "asc" }],
        page: { limit: 200, cursor },
      });
      for (let offset = 0; !disposed && offset < entries.length; offset += 12) {
        if (offset > 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
        for (const workspace of entries.slice(offset, offset + 12)) {
          if (!workspace.background) ensureExplorerTabs(workspace.id);
        }
      }
      const next = pageInfo?.nextCursor;
      if (!pageInfo?.hasMore || !next || cursors.has(next)) return;
      cursors.add(next);
      cursor = next;
    }
  };
  if (supportsWorkspaceLayout) void seatExistingTabs().catch(() => {});

  return () => {
    removeTaskMapComposer();
    removeVoiceSettings?.();
    disposed = true;
    unsubWorkspaces();
    for (const id of new Set([...retryTimers.keys(), ...waitingLayouts.keys()])) stopWaitingForLayout(id);
    removeBranchSwitchers();
    removeMemoCmd();
    removeMemoPanel();
    removeProgressMapCmd();
    removeProgressMapPanel();
    removeSidebarView();
    removeOfficeCommand();
    removeOfficeScreen();
    removeSecretaryCommand();
    removeSecretaryScreen();
    registerWorkspaceLayoutResolver(null);
    removeOfficeShortcut();
    registerSecretaryScreenOpener(null);
  };
}
