import React, { useCallback, useEffect, useRef, useState } from "react";
import { Animated, Platform, Pressable, StyleSheet, View, type LayoutChangeEvent, type ViewStyle } from "react-native";
import {
  isHorizontalScroller, wheelStep,
  type CardFace, type ScrollerMetrics, type WheelState,
} from "./leader-card-gesture";

export type { CardFace };

const FLIP_MS = 300;
const SETTLE_MS = FLIP_MS + 40;
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

/** What the flip needs from the surrounding message feed. */
export interface LeaderFeedHandle {
  /** Pause follow-to-bottom and scroll spying for this long. */
  suspend: (ms: number) => void;
  /** The web feed scroller, used to restore the reading position. */
  getScroller: () => { scrollTop: number } | undefined;
}

export interface LeaderCardFlipProps {
  /** When false the card behaves as a plain container. */
  flippable: boolean;
  feed: LeaderFeedHandle;
  /** Card header; receives the current face and a function that flips to the other one. */
  renderHeader: (face: CardFace, toggle: () => void) => React.ReactNode;
  /** Lazily mounted on the first flip, then kept. */
  renderMap: () => React.ReactNode;
  /** The message face. */
  children: React.ReactNode;
}

/** Two small dots showing which face is up; tapping them flips the card. */
export function FaceDots({ face, active, idle, onToggle }: { face: CardFace; active: string; idle: string; onToggle: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={face === "msg" ? "查看进展图" : "回到消息"}
      hitSlop={10}
      onPress={(e) => { e.stopPropagation?.(); onToggle(); }}
      style={[styles.dots, Platform.OS === "web" ? ({ cursor: "pointer" } as never) : null]}
    >
      <View style={[styles.dot, face === "msg" ? { backgroundColor: active, width: 14 } : { backgroundColor: idle }]} />
      <View style={[styles.dot, face === "map" ? { backgroundColor: active, width: 14 } : { backgroundColor: idle }]} />
    </Pressable>
  );
}

export function LeaderCardFlip(props: LeaderCardFlipProps) {
  return Platform.OS === "web" ? <WebFlip {...props} /> : <NativeFlip {...props} />;
}

// ---------------------------------------------------------------- web

// The plugin tsconfig has no DOM lib, so describe just the web surface used here.
interface WebEvent { target: unknown; cancelable?: boolean; preventDefault: () => void }
interface WebWheel extends WebEvent { deltaX: number; deltaY: number; ctrlKey: boolean }
interface El {
  style: Record<string, string>;
  offsetHeight: number;
  offsetWidth: number;
  scrollWidth: number;
  clientWidth: number;
  parentElement: El | null;
  addEventListener: (type: string, handler: (e: never) => void, options?: { passive: boolean }) => void;
  removeEventListener: (type: string, handler: (e: never) => void) => void;
}
declare const window: { getComputedStyle: (el: El) => { overflowX: string } };
declare const performance: { now: () => number };
declare function requestAnimationFrame(cb: () => void): number;
declare class ResizeObserver {
  constructor(cb: () => void);
  observe(el: El): void;
  disconnect(): void;
}

function innerScrollerOwns(target: unknown, root: El): boolean {
  for (let el = target as El | null; el && el !== root; el = el.parentElement) {
    const m: ScrollerMetrics = {
      scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
      overflowX: window.getComputedStyle(el).overflowX,
    };
    if (isHorizontalScroller(m)) return true;
  }
  return false;
}

const setIdle = (el: El | null, idle: boolean) => {
  if (!el) return;
  el.style.maxHeight = idle ? "0" : "";
  el.style.overflow = idle ? "hidden" : "";
  el.style.visibility = idle ? "hidden" : "";
};

function WebFlip({ flippable, feed, renderHeader, renderMap, children }: LeaderCardFlipProps) {
  const rootRef = useRef<El>(null);
  const viewportRef = useRef<El>(null);
  const trackRef = useRef<El>(null);
  const msgRef = useRef<El>(null);
  const mapRef = useRef<El>(null);
  const [face, setFaceState] = useState<CardFace>("msg");
  const [mapMounted, setMapMounted] = useState(false);
  const live = useRef({ face: "msg" as CardFace, flippable, feed, savedScroll: 0, timer: null as ReturnType<typeof setTimeout> | null, setFace: (_: CardFace) => {} });
  live.current.flippable = flippable;
  live.current.feed = feed;

  const toggle = useCallback(() => live.current.setFace(live.current.face === "map" ? "msg" : "map"), []);

  useEffect(() => {
    const root = rootRef.current, viewport = viewportRef.current, track = trackRef.current;
    const msg = msgRef.current, map = mapRef.current;
    if (!root || !viewport || !track || !msg || !map) return;
    const st = live.current;
    const faceEl = (f: CardFace) => (f === "map" ? map : msg);
    const rest = (f: CardFace) => `translateX(${f === "map" ? -50 : 0}%)`;
    const clearTimer = () => { if (st.timer) clearTimeout(st.timer); st.timer = null; };
    const lock = () => { viewport.style.height = `${viewport.offsetHeight}px`; };
    const wake = () => { setIdle(msg, false); setIdle(map, false); };

    // Release the fixed height and collapse the hidden face so it stops contributing to the height.
    const settle = (f: CardFace) => {
      clearTimer();
      st.timer = setTimeout(() => {
        st.timer = null;
        setIdle(faceEl(f === "map" ? "msg" : "map"), true);
        viewport.style.height = "";
        if (f === "msg") {
          const scroller = st.feed.getScroller();
          if (scroller) scroller.scrollTop = st.savedScroll;
        }
      }, SETTLE_MS);
    };

    // The map loads asynchronously; keep the target height in step while the height is still locked.
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      if (st.face === "map" && viewport.style.height) viewport.style.height = `${map.offsetHeight}px`;
    }) : null;
    ro?.observe(map);

    const setFace = (next: CardFace) => {
      if (next === st.face) {
        // Short drag: snap back, then collapse the face we peeked at.
        track.style.transition = `transform ${FLIP_MS}ms ${EASE}`;
        track.style.transform = rest(st.face);
        settle(st.face);
        return;
      }
      st.feed.suspend(SETTLE_MS + 200);
      if (next === "map") st.savedScroll = st.feed.getScroller()?.scrollTop ?? 0;
      lock();
      wake();
      void viewport.offsetHeight;
      st.face = next;
      setFaceState(next);
      track.style.transition = `transform ${FLIP_MS}ms ${EASE}`;
      track.style.transform = rest(next);
      requestAnimationFrame(() => { viewport.style.height = `${faceEl(next).offsetHeight}px`; });
      settle(next);
    };

    // ---- trackpad ----
    let wheel: WheelState | null = null;
    const onWheel = (e: WebWheel) => {
      if (!st.flippable || e.ctrlKey) return;
      const { state, action } = wheelStep(wheel, {
        deltaX: e.deltaX, deltaY: e.deltaY, now: performance.now(),
        innerOwns: () => innerScrollerOwns(e.target, root),
      }, st.face);
      wheel = state;
      if (action === "ignore") return;
      e.preventDefault();
      setMapMounted(true);
      if (action === "flip-map") setFace("map");
      else if (action === "flip-msg") setFace("msg");
    };
    root.addEventListener("wheel", onWheel, { passive: false });

    st.setFace = (next) => { setMapMounted(true); setFace(next); };

    return () => {
      clearTimer();
      ro?.disconnect();
      root.removeEventListener("wheel", onWheel);
    };
  }, []);

  return (
    <div ref={rootRef} data-leader-card-flip={face} data-flippable={String(flippable)} style={webStyles.root}>
      {renderHeader(face, toggle)}
      <div ref={viewportRef} style={webStyles.viewport}>
        <div ref={trackRef} style={webStyles.track}>
          <div ref={msgRef} style={webStyles.face}>{children}</div>
          <div ref={mapRef} style={webStyles.mapFace} aria-hidden={face !== "map"}>
            {mapMounted ? renderMap() : null}
          </div>
        </div>
      </div>
    </div>
  );
}

type CssProps = Record<string, string | number>;
const webStyles: Record<string, CssProps> = {
  root: { minWidth: 0 },
  viewport: { overflow: "hidden", transition: `height ${FLIP_MS}ms ${EASE}` },
  track: { display: "flex", width: "200%", willChange: "transform", alignItems: "flex-start" },
  face: { width: "50%", flexShrink: 0, minWidth: 0 },
  // Starts collapsed: the hidden face never takes part in the card height until a flip begins.
  mapFace: { width: "50%", flexShrink: 0, minWidth: 0, maxHeight: 0, overflow: "hidden", visibility: "hidden" },
};

// ---------------------------------------------------------------- native

function NativeFlip({ flippable, feed, renderHeader, renderMap, children }: LeaderCardFlipProps) {
  const [face, setFaceState] = useState<CardFace>("msg");
  const [mapMounted, setMapMounted] = useState(false);
  const [moving, setMoving] = useState(false);
  const width = useRef(0);
  const heights = useRef({ msg: 0, map: 0 });
  const slide = useRef(new Animated.Value(0)).current; // 0 = messages, 1 = map
  const height = useRef(new Animated.Value(0)).current;
  const live = useRef({ face: "msg" as CardFace, flippable, feed, locked: false });
  live.current.flippable = flippable;
  live.current.feed = feed;

  const settle = useCallback((f: CardFace) => {
    live.current.locked = false;
    setMoving(false);
    live.current.feed.suspend(SETTLE_MS + 200);
    slide.setValue(f === "map" ? 1 : 0);
  }, [slide]);

  const goTo = useCallback((next: CardFace) => {
    const st = live.current;
    st.feed.suspend(SETTLE_MS + 400);
    height.setValue(heights.current[st.face]);
    st.locked = true;
    setMoving(true);
    st.face = next;
    setFaceState(next);
    // Heights of the faces are measured while both are unconstrained (`moving`), one frame later.
    requestAnimationFrame(() => {
      Animated.parallel([
        Animated.timing(slide, { toValue: next === "map" ? 1 : 0, duration: FLIP_MS, useNativeDriver: false }),
        Animated.timing(height, { toValue: heights.current[next] || heights.current[st.face], duration: FLIP_MS, useNativeDriver: false }),
      ]).start(() => settle(next));
    });
  }, [height, settle, slide]);

  const toggle = useCallback(() => {
    const st = live.current;
    if (st.locked) return;
    setMapMounted(true);
    goTo(st.face === "map" ? "msg" : "map");
  }, [goTo]);

  const onFaceLayout = (f: CardFace) => (e: LayoutChangeEvent) => {
    if (e.nativeEvent.layout.height > 0) heights.current[f] = e.nativeEvent.layout.height;
  };

  const translateX = Animated.multiply(slide, -width.current || 0);
  const locked: ViewStyle | null = moving ? { height } : null;
  const collapsed = (f: CardFace): ViewStyle | null => (!moving && face !== f ? styles.collapsed : null);

  return (
    <View>
      {renderHeader(face, toggle)}
      <Animated.View
        style={[styles.viewport, locked]}
        onLayout={(e: LayoutChangeEvent) => { width.current = e.nativeEvent.layout.width; }}
      >
        <Animated.View style={[styles.track, { transform: [{ translateX }] }]}>
          <View style={[styles.face, collapsed("msg")]} onLayout={onFaceLayout("msg")}>{children}</View>
          <View style={[styles.face, collapsed("map")]} onLayout={onFaceLayout("map")}>
            {mapMounted ? renderMap() : null}
          </View>
        </Animated.View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  dots: { flexDirection: "row", alignItems: "center", gap: 4, marginLeft: "auto" },
  dot: { width: 6, height: 6, borderRadius: 3 },
  viewport: { overflow: "hidden" },
  track: { flexDirection: "row", width: "200%", alignItems: "flex-start" },
  face: { width: "50%", flexShrink: 0 },
  collapsed: { maxHeight: 0, overflow: "hidden" },
});
