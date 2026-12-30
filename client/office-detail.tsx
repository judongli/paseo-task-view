import React, { useEffect, useLayoutEffect, useRef } from "react";
import { AccessibilityInfo, BackHandler, Platform, ScrollView, StyleSheet, Text, View } from "react-native";

type Props = { children: React.ReactNode; onClose: () => void };

function useTap() {
  const start = useRef<{ x: number; y: number } | null>(null);
  const cancel = () => { start.current = null; };
  const begin = (x: number, y: number) => { start.current = { x, y }; };
  const check = (x: number, y: number) => {
    const origin = start.current;
    if (origin && Math.hypot(x - origin.x, y - origin.y) >= 8) cancel();
    return !!start.current;
  };
  return { begin, check, cancel, isTap: () => !!start.current };
}

const shade = "rgba(19, 16, 24, 0.88)";
const ink = "#fff3d6";
type Focusable = { focus(options: { preventScroll: boolean }): void };
type Key = { key: string; preventDefault(): void; stopPropagation(): void };
declare const document: {
  activeElement: Focusable | null;
  addEventListener(type: "keydown", listener: (e: Key) => void, capture: boolean): void;
  removeEventListener(type: "keydown", listener: (e: Key) => void, capture: boolean): void;
};

function WebDetail({ children, onClose }: Props) {
  const tap = useTap();
  const back = useRef<HTMLButtonElement & Focusable>(null);
  useLayoutEffect(() => {
    const previous = document.activeElement;
    back.current?.focus({ preventScroll: true });
    // Wait until React has removed inert from the panorama.
    return () => queueMicrotask(() => previous?.focus({ preventScroll: true }));
  }, []);

  // Selecting text can move focus to the document body.
  useEffect(() => {
    const keydown = (e: Key) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === "Tab") {
        e.preventDefault();
        back.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("keydown", keydown, true);
    return () => document.removeEventListener("keydown", keydown, true);
  }, [onClose]);

  return <div role="dialog" aria-modal="true" aria-label="工位详情" data-testid="office-detail"
    style={{ position: "absolute", inset: 0, zIndex: 10, background: shade, overflowY: "auto",
      overscrollBehavior: "contain", cursor: "pointer", touchAction: "pan-y pinch-zoom" }}
    onPointerDown={e => e.isPrimary && e.button === 0 ? tap.begin(e.clientX, e.clientY) : tap.cancel()}
    onPointerMove={e => { if (e.buttons) tap.check(e.clientX, e.clientY); }}
    onPointerUp={e => { tap.check(e.clientX, e.clientY); }}
    onPointerCancel={tap.cancel} onContextMenu={tap.cancel} onScroll={tap.cancel} onWheel={tap.cancel}
    onClick={e => {
      // Consume the browser's click before unmounting. Keyboard and assistive
      // activation have no preceding pointer sequence.
      e.preventDefault();
      e.stopPropagation();
      if (e.detail === 0 || tap.isTap()) onClose();
      tap.cancel();
    }}>
    <button ref={back} type="button" style={{ position: "sticky", top: 0, zIndex: 1,
      width: "100%", textAlign: "left", border: 0, padding: "14px 16px", fontSize: 14,
      fontWeight: 600, background: "#211f28", color: ink, cursor: "pointer" }}>返回全景</button>
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", minHeight: "calc(100% - 48px)",
      justifyContent: "center", overflowWrap: "anywhere" }}>{children}</div>
  </div>;
}

function NativeDetail({ children, onClose }: Props) {
  const tap = useTap();
  const back = useRef<View>(null);
  useEffect(() => {
    if (back.current) AccessibilityInfo.sendAccessibilityEvent(back.current, "focus");
  }, []);
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { onClose(); return true; });
    return () => sub.remove();
  }, [onClose]);
  return <View testID="office-detail" accessibilityViewIsModal onAccessibilityEscape={onClose}
    style={[StyleSheet.absoluteFill, { zIndex: 10, backgroundColor: shade }]}
    onTouchStart={({ nativeEvent: e }) => e.touches.length === 1 ? tap.begin(e.pageX, e.pageY) : tap.cancel()}
    onTouchMove={({ nativeEvent: e }) => { tap.check(e.pageX, e.pageY); }}
    onTouchCancel={tap.cancel}
    onTouchEnd={({ nativeEvent: e }) => {
      if (!e.touches.length && tap.check(e.pageX, e.pageY)) onClose();
      tap.cancel();
    }}>
    <View ref={back} accessible accessibilityRole="button" accessibilityLabel="返回全景"
      accessibilityActions={[{ name: "activate" }]} onAccessibilityAction={onClose}
      style={{ padding: 14, backgroundColor: "#211f28" }}>
      <Text style={{ color: ink, fontWeight: "600" }}>返回全景</Text>
    </View>
    <ScrollView keyboardShouldPersistTaps="always" onScrollBeginDrag={tap.cancel} onScroll={tap.cancel}
      contentContainerStyle={{ flexGrow: 1, justifyContent: "center", alignItems: "center" }}>
      {children}
    </ScrollView>
  </View>;
}

export function OfficeDetail(props: Props) {
  return Platform.OS === "web" ? <WebDetail {...props} /> : <NativeDetail {...props} />;
}
