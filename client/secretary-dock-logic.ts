// Pure helpers for the sidebar "dock" mode of the Secretary (no React / RN imports).

export type SidebarMode = "secretary" | "tasks";
export type SecretaryVariant = "screen" | "dock";

export const SIDEBAR_MODE_KEY = "paseo-task-view.sidebar-mode";
export const NARROW_HINT_KEY = "paseo-task-view.dock-narrow-hint-dismissed";
export const NARROW_DOCK_WIDTH = 420;

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function parseSidebarMode(raw: string | null | undefined): SidebarMode {
  return raw === "tasks" ? "tasks" : "secretary";
}

function defaultStorage(): KeyValueStorage | null {
  try {
    return (globalThis as { localStorage?: KeyValueStorage }).localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadSidebarMode(storage: KeyValueStorage | null = defaultStorage()): SidebarMode {
  try {
    return parseSidebarMode(storage?.getItem(SIDEBAR_MODE_KEY));
  } catch {
    return "secretary";
  }
}

export function saveSidebarMode(mode: SidebarMode, storage: KeyValueStorage | null = defaultStorage()): void {
  try {
    storage?.setItem(SIDEBAR_MODE_KEY, mode);
  } catch {
    // Persistence is best-effort.
  }
}

export function loadNarrowHintDismissed(storage: KeyValueStorage | null = defaultStorage()): boolean {
  try {
    return storage?.getItem(NARROW_HINT_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveNarrowHintDismissed(storage: KeyValueStorage | null = defaultStorage()): void {
  try {
    storage?.setItem(NARROW_HINT_KEY, "1");
  } catch {
    // Best-effort.
  }
}

/** Show the "widen the sidebar" hint only once a real width is measured and it is narrow. */
export function shouldShowNarrowHint(width: number, dismissed: boolean): boolean {
  return !dismissed && Number.isFinite(width) && width > 0 && width < NARROW_DOCK_WIDTH;
}

export interface SecretaryLayoutFlags {
  readonly allowMobilePager: boolean;
  readonly allowTabletSplit: boolean;
  readonly showLeftAgenda: boolean;
  readonly showMap: boolean;
  readonly globalShortcuts: boolean;
  readonly collapsedToolbar: boolean;
}

/** Which blocks of the Secretary screen each variant renders. */
export function secretaryLayoutFlags(variant: SecretaryVariant): SecretaryLayoutFlags {
  const full = variant === "screen";
  return {
    allowMobilePager: full,
    allowTabletSplit: full,
    showLeftAgenda: full,
    showMap: full,
    globalShortcuts: full,
    collapsedToolbar: !full,
  };
}
