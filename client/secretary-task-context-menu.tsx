import React, { useEffect, useMemo, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from "react-native";
import type { PluginTheme, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { usePaseo, useWorkspace, useWorkspaces, type Query, type WorkspaceRef } from "@getpaseo/plugin/client";
import { readTaskBucketFromMetadata } from "../shared/secretary-contracts";
import { readTaskParentId } from "./task-tree";
import { archiveStep, bucketMetadata, clampMenu, cleanRename, closeThenDefer, type TaskBucket } from "./secretary-task-menu-utils";

type WebEvent = { key?: string; target: unknown; stopPropagation(): void };
const browser = globalThis as unknown as {
  addEventListener(type: string, listener: (event: WebEvent) => void, capture: boolean): void;
  removeEventListener(type: string, listener: (event: WebEvent) => void, capture: boolean): void;
};

function useEscape(onClose: () => void) {
  useEffect(() => {
    const key = (event: WebEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    browser.addEventListener("keydown", key, true);
    return () => browser.removeEventListener("keydown", key, true);
  }, [onClose]);
}

export type MenuTarget = { id: string; x: number; y: number; ref?: WorkspaceRef };

/** Anchor for a menu opened from a "···" press; falls back to the origin when the platform gives no point. */
export function pressPoint(event: unknown): { x: number; y: number } {
  const { nativeEvent: native, currentTarget } = event as {
    nativeEvent?: { clientX?: number; clientY?: number; pageX?: number; pageY?: number; target?: unknown };
    currentTarget?: unknown;
  };
  const x = native?.clientX ?? native?.pageX ?? 0;
  const y = native?.clientY ?? native?.pageY ?? 0;
  if (x !== 0 || y !== 0) return { x, y };
  // Keyboard activation has no pointer: anchor below the button instead.
  for (const node of [currentTarget, native?.target]) {
    const rect = (node as { getBoundingClientRect?: () => { right: number; bottom: number } } | null)
      ?.getBoundingClientRect?.();
    if (rect) return { x: rect.right, y: rect.bottom };
  }
  return { x, y };
}

function workspaceTitle(ws: PluginWorkspaceSnapshot) {
  return ws.title?.trim() || ws.name || ws.projectDisplayName;
}

export function TaskTitle({ id, fallback, selected, theme }: {
  id: string; fallback: string; selected: boolean; theme: PluginTheme;
}) {
  const title = useWorkspace(id, workspaceTitle);
  return (
    <Text numberOfLines={1} style={{
      fontSize: 12.5, flexShrink: 1, color: theme.colors.foreground, fontWeight: selected ? "600" : "500",
    }}>
      {title || fallback}
    </Text>
  );
}

export function TaskRenameInput({ workspace, theme, onFinish, onError }: {
  workspace: PluginWorkspaceSnapshot; theme: PluginTheme; onFinish: () => void; onError: (message: string) => void;
}) {
  const paseo = usePaseo();
  const original = workspaceTitle(workspace);
  const draft = useRef(original);
  const finished = useRef(false);
  const inputRef = useRef<TextInput>(null);
  function finish(cancel = false) {
    // Enter and Escape can also cause blur when the input unmounts.
    if (finished.current) return;
    finished.current = true;
    onFinish();
    const clean = cleanRename(draft.current, original);
    if (!cancel && clean) {
      void paseo.workspaces.ref(workspace.ref).setTitle(clean).catch(() => onError("重命名失败"));
    }
  }
  useEscape(() => finish(true));
  useEffect(() => {
    const node = inputRef.current as (TextInput & { select?: () => void }) | null;
    node?.focus?.();
    node?.select?.();
  }, []);
  return (
    <TextInput
      ref={inputRef}
      testID="secretary-task-rename"
      accessibilityLabel="重命名任务"
      autoFocus
      selectTextOnFocus
      defaultValue={original}
      onChangeText={(value) => { draft.current = value; }}
      onSubmitEditing={() => finish()}
      onBlur={() => finish()}
      style={{
        flex: 5, minWidth: 0, fontSize: 12.5, paddingHorizontal: 4, paddingVertical: 1,
        color: theme.colors.foreground, backgroundColor: theme.colors.surface0,
        borderWidth: 1, borderRadius: 4, borderColor: theme.colors.accent,
      }}
    />
  );
}

const activeBuckets = [["active", "处理中"], ["autonomous", "Leader 自主执行"]] as const;
const inactiveBuckets = [["paused", "已暂停"], ["completed", "已完成"]] as const;

export function SecretaryTaskContextMenu({ target, theme, showOpenWorkspace = true, onClose, onRename, onOpen, onError }: {
  target: MenuTarget;
  theme: PluginTheme;
  showOpenWorkspace?: boolean;
  onClose: () => void;
  onRename: (workspace: PluginWorkspaceSnapshot) => void;
  onOpen: (id: string) => void;
  onError: (message: string) => void;
}) {
  const paseo = usePaseo();
  const ws = useWorkspace(target.ref ?? target.id);
  const query = useMemo((): Query<PluginWorkspaceSnapshot> & { groupBy?: undefined } => ({
    ...(target.ref ? { hosts: [target.ref.hostId] } : {}),
    where: (candidate) => !candidate.background && candidate.id !== target.id &&
      (candidate.parentWorkspace?.id === target.id || readTaskParentId(candidate.metadata) === target.id),
  }), [target.id, target.ref]);
  const children = useWorkspaces(query);
  const [confirming, setConfirming] = useState(false);
  const archive = archiveStep(confirming, children.length);
  const { width, height } = useWindowDimensions();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const position = clampMenu(target.x, target.y, size.width, size.height, width, height);
  const menu = useRef<View>(null);
  useEscape(onClose);
  useEffect(() => {
    const outside = (event: WebEvent) => {
      const node = menu.current as unknown as { contains(target: unknown): boolean } | null;
      if (!node?.contains(event.target)) onClose();
    };
    browser.addEventListener("pointerdown", outside, true);
    return () => {
      browser.removeEventListener("pointerdown", outside, true);
    };
  }, [onClose]);

  if (!ws) return null;
  const current = readTaskBucketFromMetadata(ws.metadata);
  const root = paseo.workspaces.ref(ws.ref);
  const setBucket = (bucket: TaskBucket) => {
    onClose();
    if (bucket !== current) {
      void root.setMetadata(bucketMetadata(bucket)).catch(() => onError("调整任务状态失败"));
    }
  };
  async function handleArchive() {
    if (!archive.shouldArchive) {
      setConfirming(true);
      return;
    }
    onClose();
    try {
      const results = await Promise.allSettled(children.map((child) => paseo.workspaces.ref(child).archive()));
      const failed = results.filter((result) => result.status === "rejected").length;
      if (failed) {
        onError(`有 ${failed} 个子工作区归档失败，父任务已保留，请重试。`);
        return;
      }
      await root.archive();
    } catch {
      onError("归档任务失败");
    }
  }
  const { colors } = theme;
  const divider = <View style={{ height: 1, margin: 4, backgroundColor: colors.border }} />;
  function item(label: string, action: () => void, checked?: boolean, danger = false) {
    return (
      <Pressable
        key={label}
        accessibilityRole="menuitem"
        aria-checked={checked}
        onPress={action}
        style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => ({
          flexDirection: "row", alignItems: "center", minHeight: 30, paddingHorizontal: 10,
          borderRadius: 5, backgroundColor: hovered || pressed ? colors.surface2 : "transparent",
        })}
      >
        <Text style={{ flex: 1, fontSize: 13, color: danger ? colors.statusDanger : colors.foreground }}>{label}</Text>
        {checked && <Text style={{ color: colors.foreground, fontWeight: "600" }}>✓</Text>}
      </Pressable>
    );
  }
  const content = (
    <View
      ref={menu}
      testID="secretary-task-context-menu"
      accessibilityRole="menu"
      onLayout={({ nativeEvent: { layout } }) => setSize({ width: layout.width, height: layout.height })}
      style={{
        position: "fixed", ...position, zIndex: 300, opacity: size.height ? 1 : 0,
        width: Math.min(confirming && children.length ? 256 : 192, width - 12), maxHeight: height - 12,
        padding: 4, borderRadius: 10, borderWidth: 1, borderColor: colors.border,
        backgroundColor: colors.surface0, boxShadow: "0 5px 20px rgba(0,0,0,0.22)",
      } as never}
    >
      <ScrollView>
        {item("重命名", () => closeThenDefer(onClose, () => onRename(ws)))}
        {showOpenWorkspace && item("进入任务工作区", () => { onClose(); onOpen(ws.id); })}
        {divider}
        {activeBuckets.map(([bucket, label]) => item(label, () => setBucket(bucket), current === bucket))}
        {divider}
        {inactiveBuckets.map(([bucket, label]) => item(label, () => setBucket(bucket), current === bucket))}
        {divider}
        {item(archive.label, handleArchive, undefined, true)}
      </ScrollView>
    </View>
  );
  // RN Web's Modal portals to document.body, so sidebar overflow or stacking
  // contexts cannot clip the fixed-position menu.
  return Platform.OS === "web" ? (
    <Modal transparent visible animationType="none" onRequestClose={onClose}>
      {content}
    </Modal>
  ) : content;
}
