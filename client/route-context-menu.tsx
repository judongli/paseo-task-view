import React, { useEffect, useRef, useState } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { ThingCloseReason } from "../shared/route-contracts";
import { clampMenu } from "./secretary-task-menu-utils";

export interface RouteMenuTarget {
  thingId: string;
  /** Putting away is offered for open things; restoring for closed ones. */
  closed: boolean;
  x: number;
  y: number;
}

export type RouteMenuAction = { reopen: true } | { reason: ThingCloseReason };

type BrowserEvent = { key?: string; target: unknown; stopPropagation(): void };
const webWindow = globalThis as unknown as {
  addEventListener?(type: string, listener: (event: BrowserEvent) => void, capture: boolean): void;
  removeEventListener?(type: string, listener: (event: BrowserEvent) => void, capture: boolean): void;
};

export function RouteContextMenu({ target, theme, busy, onClose, onAction }: {
  target: RouteMenuTarget;
  theme: PluginTheme;
  busy: boolean;
  onClose: () => void;
  onAction: (thingId: string, action: RouteMenuAction) => void;
}) {
  const { width, height } = useWindowDimensions();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const position = clampMenu(target.x, target.y, size.width, size.height, width, height);
  const menuRef = useRef<View>(null);

  useEffect(() => {
    const onKeyDown = (event: BrowserEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (event: BrowserEvent) => {
      const node = menuRef.current as unknown as { contains?(el: unknown): boolean } | null;
      if (!node?.contains?.(event.target)) onClose();
    };
    webWindow.addEventListener?.("keydown", onKeyDown, true);
    webWindow.addEventListener?.("pointerdown", onPointerDown, true);
    return () => {
      webWindow.removeEventListener?.("keydown", onKeyDown, true);
      webWindow.removeEventListener?.("pointerdown", onPointerDown, true);
    };
  }, [onClose]);

  const { colors } = theme;
  const items: Array<{ id: string; label: string; danger?: boolean; action: RouteMenuAction }> = target.closed
    ? [{ id: "reopen", label: "恢复", action: { reopen: true } }]
    : [
        { id: "pause", label: "暂缓", action: { reason: "paused" } },
        { id: "drop", label: "不做了", danger: true, action: { reason: "dropped" } },
      ];
  return (
    <View
      ref={menuRef}
      testID="route-context-menu"
      accessibilityRole="menu"
      onLayout={({ nativeEvent: { layout } }) => setSize({ width: layout.width, height: layout.height })}
      style={{
        position: "fixed",
        ...position,
        zIndex: 320,
        opacity: size.height ? 1 : 0,
        minWidth: 132,
        padding: 4,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface0,
        boxShadow: "0 5px 20px rgba(0,0,0,0.22)",
      } as never}
    >
      {items.map((item) => (
        <Pressable
          key={item.id}
          testID={`route-menu-${item.id}`}
          accessibilityRole="menuitem"
          disabled={busy}
          onPress={() => {
            onClose();
            onAction(target.thingId, item.action);
          }}
          style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => ({
            minHeight: 30,
            justifyContent: "center",
            paddingHorizontal: 10,
            borderRadius: 6,
            opacity: busy ? 0.55 : 1,
            backgroundColor: hovered || pressed ? colors.surface2 : "transparent",
          })}
        >
          <Text style={{ fontSize: 13, color: item.danger ? colors.statusDanger : colors.foreground }}>{item.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}
