import type { TargetGroup } from "../shared/task-contracts";

export function targetGroupLabel(group: TargetGroup): string {
  switch (group) {
    case "current":
      return "当前";
    case "subagent":
      return "子任务";
    case "manual":
      return "已添加";
  }
}

export function shortenPath(fullPath: string): string {
  const parts = fullPath.split("/").filter(Boolean);
  if (parts.length >= 2 && (parts[0] === "Users" || parts[0] === "home")) {
    return `~/${parts.slice(2).join("/")}`;
  }
  return fullPath;
}

export function formatBytes(size: number | null): string {
  if (size == null) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
