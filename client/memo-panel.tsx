import { useCallback } from "react";
import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { MemoLibraryView } from "./memo-library-view";

export function MemoPanel({ host, workspaceId, tab, theme }: PluginWorkspacePanelProps) {
  const onModifiedChange = useCallback((modified: boolean) => tab.setModified(modified), [tab]);
  return (
    <MemoLibraryView
      key={`${host.id}:${workspaceId}`}
      theme={theme}
      onModifiedChange={onModifiedChange}
    />
  );
}
