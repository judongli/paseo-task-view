import type { PluginOpenScreenInput } from "@getpaseo/plugin/client";

type Listener = () => void;

export const OVERVIEW_SCREEN_ID = "overview";

let openScreenFn: ((input: PluginOpenScreenInput) => void) | null = null;
let returnToLastWorkspaceFn: (() => boolean) | null = null;
let lastWorkspaceId: string | null = null;
let isSecretaryActive = false;
let focusRequestSeq = 0;
let agendaFocusSeq = 0;
let isOverviewActive = false;
let dockTargetSeq = 0;
let dockTargetWorkspaceId: string | null = null;
const listeners = new Set<Listener>();

function emit() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function registerSecretaryScreenOpener(
  fn: ((input: PluginOpenScreenInput) => void) | null,
) {
  openScreenFn = fn;
}

export function registerReturnToWorkspaceHandler(fn: (() => boolean) | null) {
  returnToLastWorkspaceFn = fn;
}

export function setSecretaryScreenActive(active: boolean) {
  if (isSecretaryActive === active) return;
  isSecretaryActive = active;
  emit();
}

export function getSecretaryScreenActive(): boolean {
  return isSecretaryActive;
}

export function rememberLastWorkspaceId(workspaceId: string | null) {
  if (workspaceId) {
    lastWorkspaceId = workspaceId;
    emit();
  }
}

export function getLastWorkspaceId(): string | null {
  return lastWorkspaceId;
}

export function getSecretaryFocusSeq(): number {
  return focusRequestSeq;
}

export function getSecretaryAgendaFocusSeq(): number {
  return agendaFocusSeq;
}

export function openSecretaryScreen(): boolean {
  if (!openScreenFn) return false;
  focusRequestSeq++;
  openScreenFn({ screenId: "secretary" });
  emit();
  return true;
}

export function openSecretaryAgenda(): boolean {
  if (!openScreenFn) return false;
  agendaFocusSeq++;
  if (!isSecretaryActive) {
    openScreenFn({ screenId: "secretary" });
  }
  emit();
  return true;
}

export function setOverviewScreenActive(active: boolean) {
  if (isOverviewActive === active) return;
  isOverviewActive = active;
  emit();
}

export function getOverviewScreenActive(): boolean {
  return isOverviewActive;
}

/** ⌘M: open the Leader overview, or return to the last workspace when it is already open. */
export function toggleOverviewScreen(): boolean {
  if (isOverviewActive) return returnToLastWorkspaceFn ? returnToLastWorkspaceFn() : false;
  if (!openScreenFn) return false;
  openScreenFn({ screenId: OVERVIEW_SCREEN_ID });
  return true;
}

/** Ask the sidebar Secretary dock to aim its composer at a Leader (like typing "@Leader"). */
export function requestDockTarget(workspaceId: string) {
  dockTargetWorkspaceId = workspaceId;
  dockTargetSeq++;
  emit();
}

export function getDockTargetRequest(): { seq: number; workspaceId: string | null } {
  return { seq: dockTargetSeq, workspaceId: dockTargetWorkspaceId };
}

export function toggleSecretaryScreen(): boolean {
  if (isSecretaryActive) {
    if (returnToLastWorkspaceFn && returnToLastWorkspaceFn()) {
      return true;
    }
    return false;
  }
  return openSecretaryScreen();
}

export function subscribeSecretaryNav(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

type WorkspaceLayoutResolver = (workspaceId: string) => import("./layout-bridge").PluginWorkspaceLayoutHandle | null;
let workspaceLayoutResolver: WorkspaceLayoutResolver | null = null;

export function registerWorkspaceLayoutResolver(fn: WorkspaceLayoutResolver | null) {
  workspaceLayoutResolver = fn;
}

export function resolveWorkspaceLayout(workspaceId: string) {
  return workspaceLayoutResolver?.(workspaceId) ?? null;
}
