export type TaskBucket = "active" | "paused" | "completed";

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
  return { "paseo.taskBucket": bucket === "active" ? null : bucket };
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
