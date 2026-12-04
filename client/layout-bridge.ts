import type {
  PluginButton,
  PluginButtonRegistration,
} from "@getpaseo/plugin/client";
import * as PluginClient from "@getpaseo/plugin/client";

export interface PluginPanelTargetParams {
  readonly [key: string]: string | number;
}

export interface PluginLayoutTab {
  readonly id: string;
  readonly paneId: string | null;
  readonly panelId: string;
  readonly params: PluginPanelTargetParams;
  readonly title: string;
  readonly modified: boolean;
}

export interface PluginWorkspaceLayoutState {
  readonly tabs: readonly PluginLayoutTab[];
  readonly focusedPaneId: string | null;
  readonly focusedTabId: string | null;
  readonly explorer: {
    readonly visible: boolean;
    readonly targetWorkspaceId?: string | null;
  };
}

export type PluginTabPlacement =
  | { type: "focused" }
  | { type: "pane"; paneId: string }
  | { type: "beside" }
  | { type: "explorer" };

export interface PluginWorkspaceLayoutHandle {
  readonly workspaceId: string;
  open(
    target: { panelId: string; params?: PluginPanelTargetParams },
    options?: { placement?: PluginTabPlacement; intent?: "reveal" | "background" | "new" },
  ): { readonly tabId: string; readonly paneId: string | null };
  focus(tabId: string): void;
  close(tabId: string): void;
  get(): PluginWorkspaceLayoutState;
  subscribe(listener: () => void): () => void;
  readonly explorer: {
    show(): void;
    hide(): void;
    toggle(): void;
    setTargetWorkspace?: (workspaceId: string | null) => void;
  };
}

export interface ExplorerToolbarButtonContribution {
  id: string;
  workspaceId: string;
  panel?: "files" | "changes" | "all";
  button: PluginButton;
}

type UseWorkspaceLayoutFn = (workspaceId: string) => PluginWorkspaceLayoutHandle;

function resolveUseWorkspaceLayout(): UseWorkspaceLayoutFn | null {
  const candidate = (PluginClient as Record<string, unknown>).useWorkspaceLayout;
  return typeof candidate === "function" ? (candidate as UseWorkspaceLayoutFn) : null;
}

export function useSafeWorkspaceLayout(
  workspaceId: string | null | undefined,
): PluginWorkspaceLayoutHandle | null {
  const hook = resolveUseWorkspaceLayout();
  if (!hook) return null;
  const safeId = workspaceId && workspaceId.trim().length > 0 ? workspaceId : "__unselected__";
  try {
    const handle = hook(safeId);
    return workspaceId && workspaceId.trim().length > 0 ? handle : null;
  } catch {
    return null;
  }
}

export function getWorkspaceLayoutFromClient(
  client: unknown,
  workspaceId: string,
): PluginWorkspaceLayoutHandle | null {
  if (!client || typeof client !== "object") return null;
  const fn = (client as Record<string, unknown>).workspaceLayout;
  if (typeof fn !== "function") return null;
  try {
    return (fn as (id: string) => PluginWorkspaceLayoutHandle)(workspaceId);
  } catch {
    return null;
  }
}

export function addExplorerToolbarButtonFromClient(
  client: unknown,
  contribution: ExplorerToolbarButtonContribution,
): PluginButtonRegistration | null {
  if (!client || typeof client !== "object") return null;
  const fn = (client as Record<string, unknown>).addExplorerToolbarButton;
  if (typeof fn !== "function") return null;
  try {
    return (fn as (input: ExplorerToolbarButtonContribution) => PluginButtonRegistration)(
      contribution,
    );
  } catch (err) {
    console.warn("[paseo-task-view] addExplorerToolbarButton failed:", err);
    return null;
  }
}

export type NativeWorktreePanelKind = "files" | "changes" | "diff";

/**
 * Switches the host workspace's native Explorer (`文件` / `更改`) in place to `targetWorkspaceId`
 * (or opens native Split/Unified `paseo/diff` for `targetWorkspaceId`).
 */
export function openNativeWorktreeInPlace(input: {
  layout: PluginWorkspaceLayoutHandle;
  hostWorkspaceId: string;
  targetWorkspaceId: string;
  kind: NativeWorktreePanelKind;
}): { ok: true } | { ok: false; error: string } {
  const { layout, hostWorkspaceId, targetWorkspaceId, kind } = input;
  const isHost = targetWorkspaceId === hostWorkspaceId;
  try {
    if (kind === "diff") {
      layout.open(
        {
          panelId: "paseo/diff",
          params: isHost ? {} : { workspaceId: targetWorkspaceId },
        },
        { placement: { type: "beside" }, intent: "reveal" },
      );
      return { ok: true };
    }

    if (typeof layout.explorer.setTargetWorkspace === "function") {
      layout.explorer.setTargetWorkspace(isHost ? null : targetWorkspaceId);
      layout.open(
        { panelId: kind === "files" ? "paseo/files" : "paseo/changes", params: {} },
        { placement: { type: "explorer" }, intent: "reveal" },
      );
      layout.explorer.show();
      return { ok: true };
    }

    // Fallback when running against a host without in-place explorer target support
    layout.open(
      {
        panelId: kind === "files" ? "paseo/files" : "paseo/changes",
        params: isHost ? {} : { workspaceId: targetWorkspaceId },
      },
      { placement: { type: "explorer" }, intent: "reveal" },
    );
    layout.explorer.show();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
