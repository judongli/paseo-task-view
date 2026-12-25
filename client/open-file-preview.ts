import { resolveFileLink, type FileLinkTarget } from "./file-link";

type Layout = {
  open(target: { panelId: string; params?: Record<string, string | number> }): unknown;
};

export type OpenFilePreviewDeps = {
  layoutFor: (workspaceId: string) => Layout | null;
  openWorkspace: (workspaceId: string) => void;
};

/**
 * Opens a Markdown file link in Paseo's own file preview for the Leader's workspace.
 * Returns false when the link is an ordinary URL or the host cannot open panels.
 */
export function openFilePreview(
  href: string,
  workspace: { id: string; directory?: string | null },
  deps: OpenFilePreviewDeps,
): boolean {
  const target: FileLinkTarget | null = resolveFileLink(href, workspace.directory);
  if (!target) return false;
  const layout = deps.layoutFor(workspace.id);
  if (!layout) return false;
  try {
    layout.open({
      panelId: "paseo/file",
      params: { path: target.path, ...(target.lineStart ? { lineStart: target.lineStart } : {}) },
    });
  } catch {
    return false;
  }
  deps.openWorkspace(workspace.id);
  return true;
}
