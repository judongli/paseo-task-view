import type { PluginOpenScreenInput } from "@getpaseo/plugin/client";

type Listener = () => void;

export const SECRETARY_SCREEN_ID = "secretary";

let openScreenFn: ((input: PluginOpenScreenInput) => void) | null = null;
let returnToLastWorkspaceFn: (() => boolean) | null = null;
let lastWorkspaceId: string | null = null;
let isSecretaryActive = false;
let focusRequestSeq = 0;
let agendaFocusSeq = 0;
let pendingTarget: string | null = null;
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
  if (!fn) {
    pendingTarget = null;
    lastWorkspaceId = null;
    returnToLastWorkspaceFn = null;
    isSecretaryActive = false;
    listeners.clear();
  }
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

function showSecretary(target: string | null, agenda = false): boolean {
  if (!openScreenFn) return false;
  // Publish before navigation so a synchronous mount can consume the request.
  pendingTarget = target;
  if (agenda) agendaFocusSeq++;
  else focusRequestSeq++;
  if (!isSecretaryActive) {
    try {
      openScreenFn({ screenId: SECRETARY_SCREEN_ID });
    } catch (error) {
      pendingTarget = null;
      throw error;
    }
  }
  emit();
  return true;
}

export function openSecretaryScreen(): boolean {
  return showSecretary(null);
}

export function openSecretaryAgenda(): boolean {
  return showSecretary(null, true);
}

export function requestDockTarget(workspaceId: string): boolean {
  if (!workspaceId.trim() || !openScreenFn) return false;
  return showSecretary(workspaceId);
}

/** Read on screen mount and on navigation notifications. Never persisted in the URL. */
export function consumeSecretaryTarget(): string | null {
  const target = pendingTarget;
  pendingTarget = null;
  return target;
}

export function returnToWorkspace(): boolean {
  return returnToLastWorkspaceFn?.() ?? false;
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
