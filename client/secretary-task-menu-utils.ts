import { TASK_BUCKET_META_KEY, type TaskBucket } from "../shared/secretary-contracts";

export type { TaskBucket };

export function clampMenu(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
) {
  const margin = 6;
  return {
    left: Math.max(margin, Math.min(x, viewportWidth - width - margin)),
    top: Math.max(margin, Math.min(y, viewportHeight - height - margin)),
  };
}

export function bucketMetadata(bucket: TaskBucket) {
  // "active" is stored as null so historical workspaces stay valid.
  return { [TASK_BUCKET_META_KEY]: bucket === "active" ? null : bucket };
}

export function cleanRename(draft: string, original: string): string | null {
  const clean = draft.trim();
  return clean && clean !== original.trim() ? clean : null;
}

export function archiveStep(confirming: boolean, childCount: number) {
  if (!confirming) return { label: "归档任务", shouldArchive: false };
  return {
    label: childCount > 0 ? `确认归档？（含 ${childCount} 个子工作区）` : "确认归档？",
    shouldArchive: true,
  };
}

/**
 * Closes the menu first and defers the follow-up action to a macrotask so React
 * passive effects (e.g. RN Web's ModalFocusTrap cleanup restoring focus to the
 * trigger button) finish before the rename input mounts and claims focus.
 */
export function closeThenDefer(
  onClose: () => void,
  action: () => void,
  schedule: (fn: () => void) => unknown = (fn) => setTimeout(fn, 0),
): void {
  onClose();
  schedule(action);
}
