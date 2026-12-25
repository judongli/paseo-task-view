import React from "react";
import { registerTaskMapComposer } from "./client/task-map-composer-item";
import type { PluginClientContext, PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { mountExplorerBranchSwitchers } from "./client/explorer-branch-switcher";
import { getWorkspaceLayoutFromClient } from "./client/layout-bridge";
import { MemoPanel } from "./client/memo-panel";
import { ProgressMapPanel } from "./client/progress-map-panel";
import { LeaderOverviewScreen } from "./client/leader-overview-screen";
import {
  OVERVIEW_SCREEN_ID,
  registerSecretaryScreenOpener,
  registerWorkspaceLayoutResolver,
  toggleOverviewScreen,
} from "./client/secretary-nav-bridge";
import { SidebarRoot } from "./client/sidebar-root";

const EXPLORER_PANEL_IDS = ["task-map", "task-memos"] as const;

/** ⌘M (also Ctrl/Option+M): open the Leader overview, or return to the last workspace. */
function installOverviewShortcut(): () => void {
  const win = globalThis as unknown as {
    addEventListener?: (t: string, fn: (e: unknown) => void, capture?: boolean) => void;
    removeEventListener?: (t: string, fn: (e: unknown) => void, capture?: boolean) => void;
  };
  if (!win.addEventListener || !win.removeEventListener) return () => {};
  const onKeyDown = (rawEvent: unknown) => {
    const event = rawEvent as {
      key?: string; code?: string; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean;
      preventDefault?: () => void; stopPropagation?: () => void;
    };
    const isM = event.code === "KeyM" || (event.key ?? "").toLowerCase() === "m";
    const mod = Boolean(event.metaKey || event.ctrlKey);
    if (!isM || event.shiftKey || !(mod !== Boolean(event.altKey))) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    toggleOverviewScreen();
  };
  win.addEventListener("keydown", onKeyDown, true);
  return () => win.removeEventListener?.("keydown", onKeyDown, true);
}

export default function contribute(client: PluginClientContext) {
  const removeTaskMapComposer = registerTaskMapComposer(client);
  const getWorkspaceLayout = (workspaceId: string) =>
    getWorkspaceLayoutFromClient(client, workspaceId);
  registerWorkspaceLayoutResolver(getWorkspaceLayout);

  const SidebarViewWrapper = (props: PluginSidebarViewProps) => (
    <SidebarRoot {...props} getWorkspaceLayout={getWorkspaceLayout} />
  );

  // 0) Full-page Leader overview, reachable only through ⌘M (no sidebar entry, no Cmd+K item).
  registerSecretaryScreenOpener((input) => client.openScreen(input));
  const removeOverviewShortcut = installOverviewShortcut();
  const removeOverviewScreen = client.addScreen({
    id: OVERVIEW_SCREEN_ID,
    title: "◫ 总览",
    Component: LeaderOverviewScreen,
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
    disposed = true;
    unsubWorkspaces();
    for (const id of new Set([...retryTimers.keys(), ...waitingLayouts.keys()])) stopWaitingForLayout(id);
    removeBranchSwitchers();
    removeMemoCmd();
    removeMemoPanel();
    removeProgressMapCmd();
    removeProgressMapPanel();
    removeSidebarView();
    removeOverviewScreen();
    registerWorkspaceLayoutResolver(null);
    removeOverviewShortcut();
    registerSecretaryScreenOpener(null);
  };
}
