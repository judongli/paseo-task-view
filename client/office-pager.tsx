import React, { useLayoutEffect, useRef, useState } from "react";
import { Animated, Platform, ScrollView, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { officePosition } from "./office-position";
import { OfficeDetail } from "./office-detail";
import { OfficeRoom, useRoom } from "./office-room";
import { clampOffset, dragAxis, paneVisibility, wheelDelta, type DragAxis } from "./office-pager-logic";
import { isHorizontalScroller } from "./leader-card-gesture";

export type PagerMeta = {
  cast: ReadonlyMap<string, number>;
  visible: boolean;
};

type Props = {
  theme: PluginTheme;
  hostId: string;
  rememberPosition?: boolean;
  navigation?: PluginScreenProps["navigation"];
  children: (open: () => void, meta: PagerMeta) => React.ReactNode;
};

export function OfficePager(props: Props) {
  return Platform.OS === "web" ? <WebPager {...props} /> : <NativePager {...props} />;
}

function useStrip(hostId: string, navigation: Props["navigation"], rememberPosition?: boolean) {
  const [position] = useState(() => officePosition(rememberPosition ? hostId : undefined));
  const [width, setWidth] = useState(0);
  const [section, setSection] = useState(0);
  const [shift] = useState(() => new Animated.Value(0));
  const [visible, setVisible] = useState(() => paneVisibility(0, 0));
  const room = useRoom(hostId, visible.room, width, navigation);
  const progress = useRef(0);
  const [restored, setRestored] = useState(!position.waiting);
  // A complete cached layout is usable before the background refetch.
  // Only a confirmed layout may invalidate a saved offset.
  const [resetRoom, setResetRoom] = useState(false);
  const ready = (restored && !position.provisional && !position.verticalPending) || position.canRestore(width, room.layout.width,
    !room.loading && !!room.teams?.length, room.layoutConfirmed);
  const [fallback, setFallback] = useState(false);
  useLayoutEffect(() => {
    if (!position.waiting || ready || room.loading || !width) return;
    // A host may have no subscribed leaders. Keep the camera pending but
    // leave navigation usable if the index stays empty after fetching.
    const timer = setTimeout(() => setFallback(true), 3000);
    return () => clearTimeout(timer);
  }, [position, ready, room.loading, width]);
  const hidden = !restored && position.waiting && !fallback && !room.error;
  useLayoutEffect(() => {
    const fraction = position.restore(width, room.layout.width, ready, room.layoutConfirmed);
    if (fraction !== undefined) {
      if (fraction === 0) setResetRoom(true);
      progress.current = fraction;
      setRestored(true);
    }
  }, [position, width, room.layout.width, ready, room.layoutConfirmed]);
  const report = React.useCallback((fraction: number) => {
    position.observe(fraction);
    progress.current = fraction;
    setSection(Math.floor(fraction));
    shift.setValue(Math.max(0, fraction - 1) * width);
    const next = paneVisibility(fraction, 1);
    setVisible(prev => prev.chat === next.chat && prev.room === next.room ? prev : next);
  }, [shift, width, position]);
  const overlay = room.content && <OfficeDetail onClose={() => room.setDetail(undefined)}>{room.content}</OfficeDetail>;
  return { visible, report, ready, resetRoom, hidden, position, width, setWidth, shift, room, progress, overlay, section };
}

function NativePager({ theme, hostId, navigation, rememberPosition, children }: Props) {
  const { visible, report, ready, resetRoom, hidden, position, width, setWidth, shift, room, progress, overlay, section } = useStrip(hostId, navigation, rememberPosition);
  const scroll = useRef<ScrollView>(null);
  const navigate = (x: number) => {
    position.move(progress.current);
    scroll.current?.scrollTo({ x, animated: true });
  };
  const limit = room.layout.width;
  const syncScroll = React.useCallback(() => {
    if (!width || position.waiting) return;
    const x = clampOffset(progress.current * width, limit);
    scroll.current?.scrollTo({ x, animated: false });
    report(x / width);
  }, [width, limit, progress, report, position]);
  useLayoutEffect(syncScroll, [syncScroll, ready]);
  return <View pointerEvents={hidden ? "none" : "auto"} style={{ flex: 1, opacity: hidden ? 0 : 1 }} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
    <ScrollView horizontal directionalLockEnabled bounces={false} nestedScrollEnabled
      pointerEvents={overlay ? "none" : "auto"} accessibilityElementsHidden={!!overlay}
      importantForAccessibility={overlay ? "no-hide-descendants" : "auto"}
      style={{ flex: 1 }} ref={scroll} showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      onContentSizeChange={syncScroll}
      onScrollBeginDrag={() => position.move(progress.current)}
      scrollEventThrottle={16}
      onScroll={({ nativeEvent: e }) => { if (width && !position.waiting && !position.invalidated) report(clampOffset(e.contentOffset.x, limit) / width); }}>
      <View style={{ width }} accessibilityElementsHidden={!visible.chat}
        importantForAccessibility={visible.chat ? "auto" : "no-hide-descendants"}>
        {children(() => navigate(width), { cast: room.cast, visible: visible.chat })}
      </View>
      <View style={{ width: limit }} accessibilityElementsHidden={!visible.room}
        importantForAccessibility={visible.room ? "auto" : "no-hide-descendants"}>
        <OfficeRoom key={resetRoom ? "reset" : "room"} {...{ theme, room, width, shift, section, position, ready }} visible={visible.room} onBack={() => navigate(0)} />
      </View>
    </ScrollView>
    {overlay}
  </View>;
}

// The plugin also builds without DOM typings.
interface Element {
  parentElement: Element | null;
  scrollWidth: number;
  clientWidth: number;
  childNodes: ArrayLike<{ nodeType: number }>;
  style: Record<string, string>;
  getBoundingClientRect(): { left: number; right: number };
  matches(selector: string): boolean;
  closest(selector: string): Element | null;
  setPointerCapture(id: number): void;
  addEventListener(type: string, handler: (e: never) => void, options?: { passive: boolean }): void;
  removeEventListener(type: string, handler: (e: never) => void): void;
}
interface Pointer {
  preventDefault(): void;
  target: Element;
  pointerId: number;
  pointerType: string;
  clientX: number;
  clientY: number;
  button: number;
  isPrimary: boolean;
}
interface Wheel {
  target: Element;
  deltaX: number;
  deltaY: number;
  ctrlKey: boolean;
  preventDefault(): void;
}
declare const window: {
  getComputedStyle(el: Element): { overflowX: string };
  requestAnimationFrame(fn: (time: number) => void): number;
  cancelAnimationFrame(id: number): void;
};

function innerOwns(target: Element, root: Element) {
  if (target.closest("textarea,input,[contenteditable=true]")) return true;
  for (let el: Element | null = target; el && el !== root; el = el.parentElement) {
    if (isHorizontalScroller({
      scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, overflowX: window.getComputedStyle(el).overflowX,
    })) return true;
  }
  return false;
}

function WebPager({ theme, hostId, navigation, rememberPosition, children }: Props) {
  const { visible, report, ready, resetRoom, hidden, position, width, setWidth, shift, room, progress, overlay, section } = useStrip(hostId, navigation, rememberPosition);
  const limit = width ? room.layout.width / width : 1;
  const viewport = useRef<Element>(null);
  const track = useRef<Element>(null);
  const navigate = useRef<(target: number) => void>(() => {});
  useLayoutEffect(() => {
    const root = viewport.current, strip = track.current;
    if (!root || !strip || !width) return;
    // A fraction of the viewport keeps the same split through resizes.
    let frame = 0;
    let drag: { id: number; x: number; y: number; start: number; axis: DragAxis } | undefined;
    const show = (next: number) => {
      const offset = clampOffset(next, limit);
      strip.style.transform = `translateX(${-width * offset}px)`;
      report(offset);
    };
    if (!position.waiting) show(progress.current);
    if (overlay) return;
    const stop = () => window.cancelAnimationFrame(frame);
    navigate.current = target => {
      stop();
      position.move(progress.current);
      const from = progress.current;
      let start: number | undefined;
      const tick = (time: number) => {
        start ??= time;
        const t = Math.min(1, (time - start) / 260);
        show(target + (from - target) * (1 - t) ** 3);
        if (t < 1) frame = window.requestAnimationFrame(tick);
      };
      frame = window.requestAnimationFrame(tick);
    };
    const onWheel = (e: Wheel) => {
      if (e.ctrlKey || drag || !e.deltaX || !root.clientWidth) return;
      const dx = wheelDelta(e.deltaX, e.deltaY, innerOwns(e.target, root));
      if (!dx) return;
      e.preventDefault();
      stop();
      position.move(progress.current);
      show(progress.current + dx / root.clientWidth);
    };
    const cancel = () => { drag = undefined; };
    const down = (e: Pointer) => {
      cancel();
      if (!e.isPrimary || e.button !== 0 || innerOwns(e.target, root)) return;
      if (e.pointerType === "mouse") {
        // Text selection keeps priority. Dragging from empty space should not
        // accidentally start selecting the transcript as it moves past.
        if (e.target.closest("button,a,[role=button]") ||
            Array.from(e.target.childNodes).some(node => node.nodeType === 3)) return;
        e.preventDefault();
      }
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, start: progress.current, axis: "pending" };
    };
    const move = (e: Pointer) => {
      if (!drag || drag.id !== e.pointerId) return;
      const dx = e.clientX - drag.x;
      drag.axis = dragAxis(drag.axis, dx, e.clientY - drag.y);
      if (drag.axis !== "page" || !root.clientWidth) return;
      root.setPointerCapture(e.pointerId);
      stop();
      position.move(progress.current);
      show(drag.start - dx / root.clientWidth);
    };
    const up = (e: Pointer) => {
      if (drag?.id === e.pointerId) cancel();
    };
    // A touch starts with implicit capture on the child. Its lostpointercapture
    // bubbles when we take over, so only cancel on a loss from our own root.
    const lost = (e: Pointer) => { if (e.target === root) cancel(); };
    const leave = () => { if (drag?.axis !== "page") cancel(); };
    const focusin = ({ target }: { target: Element }) => {
      if (!width || !target.matches(":focus-visible") || !target.closest('[data-testid="office-room"]')) return;
      const bounds = root.getBoundingClientRect(), item = target.getBoundingClientRect();
      const dx = Math.min(0, item.left - bounds.left) || Math.max(0, item.right - bounds.right);
      if (dx) {
        stop();
        position.move(progress.current);
        show(progress.current + dx / width);
      }
    };
    const events = { focusin, wheel: onWheel, pointerdown: down, pointermove: move, pointerup: up, pointercancel: cancel, lostpointercapture: lost, pointerleave: leave };
    for (const [type, handler] of Object.entries(events)) root.addEventListener(type, handler, { passive: type !== "wheel" && type !== "pointerdown" });
    return () => {
      stop();
      for (const [type, handler] of Object.entries(events)) root.removeEventListener(type, handler);
    };
  }, [report, width, limit, progress, position, ready, !!overlay]);

  return <View pointerEvents={hidden ? "none" : "auto"} style={{ flex: 1, minWidth: 0, minHeight: 0, opacity: hidden ? 0 : 1 }} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
    <div ref={viewport} inert={!!overlay} style={{ display: "flex", flex: 1, minHeight: 0, minWidth: 0, overflow: "clip", touchAction: "pan-y pinch-zoom" }}>
      <div ref={track} style={{ display: "flex", flexShrink: 0, width: width + room.layout.width }}>
        <div inert={!visible.chat} style={{ ...page, width }}>{children(() => navigate.current(1), { cast: room.cast, visible: visible.chat })}</div>
        <div inert={!visible.room} style={{ ...page, width: room.layout.width }}>
          <OfficeRoom key={resetRoom ? "reset" : "room"} {...{ theme, room, width, shift, section, position, ready }} visible={visible.room} onBack={() => navigate.current(0)} />
        </div>
      </div>
    </div>
    {overlay}
  </View>;
}

const page = { display: "flex", flexDirection: "column", minWidth: 0 } as const;
