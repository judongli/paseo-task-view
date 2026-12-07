import type { PluginOpenScreenInput } from "@getpaseo/plugin/client";

type Listener = () => void;

let openScreenFn: ((input: PluginOpenScreenInput) => void) | null = null;
let returnToLastWorkspaceFn: (() => boolean) | null = null;
let lastWorkspaceId: string | null = null;
let isSecretaryActive = false;
let focusRequestSeq = 0;
let agendaFocusSeq = 0;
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
