import { SecretaryPlansPanel } from "./secretary-plans-panel";
import { hasDraft, ScreenDrafts, screenDrafts, screenRecipient, type ScreenDraft } from "./secretary-screen-drafts";
import { publishTaskStates } from "./task-states";
import {
  INITIAL_REPLY_TARGET_STATE,
  afterSend,
  dismissToSecretary,
  pinLeader,
  reconcileReplyTarget,
  resolveReplyTarget,
  type ReplyTargetState,
} from "./secretary-reply-target";
import {
  createOptimisticSendEntry,
  determinePendingMode,
  failOptimisticSendEntry,
  getPendingStatusLabel,
  reconcileOptimisticSends,
  settleOptimisticSendEntry,
  type OptimisticSendEntry,
} from "./secretary-optimistic-send";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Easing,
  Image,
  Platform,
  Pressable,
  processColor,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import type { PluginTheme, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import {
  usePaseo,
  useRpc,
  useSubscription,
  useWorkspaces,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import { readTaskParentId } from "./task-tree";
import { ChatRichText } from "./chat-rich-text";
import { ComposerToolbarLeft, isolatedHorizontalScroll } from "./secretary-model-picker";
import {
  clearReadInboxRpc,
  getSecretaryFeedRpc,
  getSecretaryModelCatalogRpc,
  handoffSecretarySessionRpc,
  markInboxReadRpc,
  respondSecretaryQuestionRpc,
  sendSecretaryMessageRpc,
  updateSecretaryModelRpc,
  pendingWorkspaceIds,
  reconcileTaskState,
  compareLeaderRosterEntries,
  readTaskBucketFromMetadata,
  watchSecretaryQuestions,
  type TaskBucket,
  type LeaderRosterEntry,
  type MentionableLeader,
  type MemoDocSummary,
  type RoutingReceipt,
  type SecretaryChatMessage,
  type SecretaryCurrentModel,
  type SecretaryInboxItem,
  type SecretaryInboxKind,
  type SecretaryProfileOption,
  type SecretaryProviderOption,
} from "../shared/secretary-contracts";
import { SecretaryDockToolbar } from "./secretary-dock-toolbar";
import type { SecretaryVariant } from "./secretary-dock-logic";
import {
  consumeSecretaryTarget,
  getSecretaryAgendaFocusSeq,
  getSecretaryFocusSeq,
  getSecretaryScreenActive,
  resolveWorkspaceLayout,
  setSecretaryScreenActive,
  subscribeSecretaryNav,
} from "./secretary-nav-bridge";
import { filterLeaderMentions } from "./secretary-mentions";
import {
  closestFeedCard,
  computeLeaderJumpScrollTop,
  isFeedAtBottom,
  visibleAutoReplyCardId,
  leaderShortcutDirection,
  type FeedBounds,
  type FeedCard,
  type FeedGeometry,
  type FeedKeyboardEvent,
} from "./secretary-scroll-spy";
import { MemoLibraryView, type MemoLibraryHandle } from "./memo-library-view";
import { TodoDocView, type TodoDocHandle } from "./todo-doc-view";
import { MemoryDrawer } from "./memory-drawer";
import {
  DEFAULT_WIDTHS, fitWidths, parseWidths, resetSide, resizeSide, serializeWidths,
  type LayoutOptions, type Side, type Widths,
} from "./secretary-layout-widths";
import { SecretaryQuestionCard } from "./secretary-question-card";
import { TaskRouteView } from "./task-route-view";
import { LeaderTurnView } from "./leader-turn-view";
import { openFilePreview } from "./open-file-preview";
import { ImageLightbox } from "./image-lightbox";
import { galleryFromSources, singleImage, type LightboxState } from "./image-lightbox-logic";

const SECRETARY_MARK_BACKGROUND = "#236044";
const SECRETARY_MARK_FOREGROUND = "#ffffff";

// Read the selected Paseo theme, which can differ from the system color scheme.
function leaderSlatePalette(surface: string) {
  const rgb = processColor(surface);
  const dark = typeof rgb === "number" &&
    (0.2126 * ((rgb >>> 16) & 255) + 0.7152 * ((rgb >>> 8) & 255) + 0.0722 * (rgb & 255)) < 128;
  return dark ? {
    header: "rgba(96, 165, 250, 0.08)",
    border: "#3f5268",
    mark: "#2e3c49",
    rail: "#7d9cbe",
    text: "#b5cbe3",
  } : {
    header: "rgba(59, 130, 246, 0.05)",
    border: "#dbe5ef",
    mark: "#e9eff5",
    rail: "#91a9c2",
    text: "#395875",
  };
}

function routePillPalette(theme: PluginTheme) {
  const rgb = processColor(theme.colors.surface0);
  const dark = typeof rgb === "number" &&
    (0.2126 * ((rgb >>> 16) & 255) + 0.7152 * ((rgb >>> 8) & 255) + 0.0722 * (rgb & 255)) < 128;
  return {
    bg: theme.colors.surface2,
    border: theme.colors.border,
    pendingDot: theme.colors.accent,
    arrow: theme.colors.accent,
    mutedText: theme.colors.foregroundMuted,
    strongText: theme.colors.foreground,
    errorBg: theme.colors.surface2,
    errorBorder: dark ? "rgba(248, 113, 113, 0.36)" : "rgba(220, 38, 38, 0.28)",
    errorText: theme.colors.statusDanger,
  };
}

function RoutePulseDot({ color }: { color: string }) {
  const pulse = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 0.3,
          duration: 560,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: false,
        }),
        Animated.timing(pulse, {
          toValue: 1,
          duration: 560,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: false,
        }),
      ]),
    );
    anim.start();
    return () => anim.stop();
  }, [pulse]);
  return (
    <Animated.View
      style={[
        styles.routePulseDot,
        { backgroundColor: color, opacity: pulse },
      ]}
    />
  );
}

function inboxKindMeta(kind: SecretaryInboxKind, theme: PluginTheme, slate: ReturnType<typeof leaderSlatePalette>) {
  switch (kind) {
    case "pending_review":
      return { label: "待验收", tint: theme.colors.statusSuccess };
    case "needs_input":
      return { label: "待回复", tint: theme.colors.accent };
    case "failed":
      return { label: "异常", tint: theme.colors.statusDanger };
    case "attention":
      return { label: "新进展", tint: slate.rail };
  }
}

function formatShortTime(iso: string | null): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  } catch {
    return "";
  }
}

// The server prioritizes user-facing states even when a Worker is still active.
function rosterIsRunning(entry: LeaderRosterEntry) {
  return entry.runningAgentCount > 0 || entry.runningWorkerCount > 0 || entry.liveState === "running";
}

const rootBucketQuery = {
  where: (ws: PluginWorkspaceSnapshot) =>
    !ws.background && !ws.parentWorkspace && readTaskParentId(ws.metadata) === null,
  groupBy: (ws: PluginWorkspaceSnapshot) => readTaskBucketFromMetadata(ws.metadata),
};

type MergedFeedEntry =
  | {
      type: "leader";
      key: string;
      sortTime: string;
      item: SecretaryInboxItem;
    }
  | {
      type: "secretary";
      key: string;
      sortTime: string;
      message: SecretaryChatMessage;
    }
  | {
      type: "receipt";
      key: string;
      sortTime: string;
      receipt: RoutingReceipt;
    }
  | {
      type: "optimistic";
      key: string;
      sortTime: string;
      entry: OptimisticSendEntry;
    };

let handledAgendaFocusSeq = 0;

const clampMentionIndex = (index: number, count: number) => Math.max(0, Math.min(index, count - 1));

type FeedWebNode = {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  clientWidth: number;
  getBoundingClientRect: () => FeedBounds & { left: number };
  querySelectorAll: (selector: string) => ArrayLike<{
    getAttribute: (name: string) => string | null;
    getBoundingClientRect: () => FeedBounds;
  }>;
  addEventListener: (type: string, handler: (event: unknown) => void, options?: { passive: boolean }) => void;
  removeEventListener: (type: string, handler: (event: unknown) => void) => void;
};
const LEADER_SCROLL_DEBOUNCE_MS = 120;
const FEED_SETTLE_MS = 180;

function useLeaderFeedNavigation({
  scrollRef, orderedIds, chatVisible, drawerOpen, shortcutsBlocked,
}: {
  scrollRef: React.RefObject<ScrollView | null>;
  orderedIds: readonly string[];
  chatVisible: boolean;
  drawerOpen: boolean;
  shortcutsBlocked: boolean;
}) {
  const nativeCards = useRef(new Map<string, FeedBounds>());
  const nativeViewport = useRef({ scrollTop: 0, height: 0, scrollHeight: 0, columnTop: 0 });
  const ids = useRef(orderedIds);
  ids.current = orderedIds;
  const followingEnd = useRef(true);
  const scrollingToEnd = useRef(false);
  const suppressedUntil = useRef(0);
  // Where our own instant jump to the end landed; lets onScroll tell its (late) scroll event
  // apart from the user's, when the feed has meanwhile grown from lazily rendered cards.
  const endJump = useRef<{ top: number; height: number } | null>(null);
  const pendingSpy = useRef<ReturnType<typeof setTimeout> | null>(null);
  const spyBlocked = useRef(false);
  const keyBlocked = useRef(false);
  const activeCard = useRef<string | null>(null);
  // Keep the last focused card for shortcuts even after the auto-@ leaves the viewport.
  const [cardId, setCardId] = useState<string | null>(null);
  const [visibleCardId, setVisibleCardId] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const highlightOpacity = useRef(new Animated.Value(0)).current;
  const highlightAnimation = useRef<ReturnType<typeof Animated.sequence> | null>(null);
  spyBlocked.current = !chatVisible || drawerOpen;
  keyBlocked.current = spyBlocked.current || shortcutsBlocked;

  const cancelSpy = useCallback(() => {
    if (pendingSpy.current !== null) clearTimeout(pendingSpy.current);
    pendingSpy.current = null;
  }, []);

  const getWebFeed = useCallback(() => Platform.OS === "web"
    ? scrollRef.current?.getScrollableNode() as unknown as FeedWebNode | undefined : undefined, [scrollRef]);

  const measureFeed = useCallback((): FeedGeometry => {
    const web = getWebFeed();
    if (web?.querySelectorAll) {
      // scrollHeight and clientHeight share the same rounding on fractional zoom.
      const { top } = web.getBoundingClientRect();
      return {
        viewport: { top, bottom: top + web.clientHeight },
        scrollHeight: web.scrollHeight,
        scrollTop: web.scrollTop,
        cards: Array.from(web.querySelectorAll("[data-leader-card-ws]")).flatMap((node): FeedCard[] => {
          const workspaceId = node.getAttribute("data-leader-card-ws");
          const { top, bottom } = node.getBoundingClientRect();
          return workspaceId && bottom > top ? [{ workspaceId, top, bottom }] : [];
        }),
      };
    }
    const { scrollTop, height, scrollHeight, columnTop } = nativeViewport.current;
    return {
      viewport: { top: 0, bottom: height },
      scrollTop, scrollHeight,
      cards: ids.current.flatMap((workspaceId): FeedCard[] => {
        const frame = nativeCards.current.get(workspaceId);
        return frame ? [{ workspaceId, top: frame.top + columnTop - scrollTop, bottom: frame.bottom + columnTop - scrollTop }] : [];
      }),
    };
  }, [getWebFeed]);

  const focusCard = useCallback((workspaceId: string) => {
    activeCard.current = workspaceId;
    setCardId(workspaceId);
  }, []);

  // Keyboard jump: the target card is the explicit focus even though the feed is mid-scroll.
  const selectCard = useCallback((workspaceId: string) => {
    focusCard(workspaceId);
    setVisibleCardId(workspaceId);
  }, [focusCard]);

  const syncCurrent = useCallback(() => {
    if (spyBlocked.current || Date.now() < suppressedUntil.current) return;
    const geometry = measureFeed();
    if (geometry.viewport.bottom <= geometry.viewport.top || geometry.scrollHeight <= 0) return;
    const current = closestFeedCard(geometry);
    setVisibleCardId(visibleAutoReplyCardId(geometry));
    followingEnd.current = isFeedAtBottom(geometry);
    if (current && current.workspaceId !== activeCard.current) focusCard(current.workspaceId);
  }, [focusCard, measureFeed]);

  const scheduleSpy = useCallback((delay = LEADER_SCROLL_DEBOUNCE_MS) => {
    cancelSpy();
    pendingSpy.current = setTimeout(() => {
      pendingSpy.current = null;
      scrollingToEnd.current = false;
      syncCurrent();
    }, delay);
  }, [cancelSpy, syncCurrent]);

  const scrollToEnd = useCallback((animated: boolean) => {
    cancelSpy();
    followingEnd.current = true;
    suppressedUntil.current = 0;
    scrollingToEnd.current = animated;
    scrollRef.current?.scrollToEnd({ animated });
    const web = animated ? undefined : getWebFeed();
    endJump.current = web ? { top: web.scrollTop, height: web.scrollHeight } : null;
    // A short feed or an already aligned viewport emits no scroll event.
    if (!animated && Platform.OS === "web") syncCurrent();
    scheduleSpy(animated ? 500 : FEED_SETTLE_MS);
  }, [cancelSpy, getWebFeed, scheduleSpy, scrollRef, syncCurrent]);

  const interruptScroll = useCallback(() => {
    suppressedUntil.current = 0;
    scrollingToEnd.current = false;
    activeCard.current = null;
    // A wheel gesture against the bottom edge also releases a manual pin.
    scheduleSpy();
  }, [scheduleSpy]);

  const onScroll = useCallback(({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, layoutMeasurement, contentSize } = nativeEvent;
    const scrollTop = contentOffset.y;
    const height = layoutMeasurement.height;
    const scrollHeight = contentSize.height;
    Object.assign(nativeViewport.current, { scrollTop, height, scrollHeight });
    if (spyBlocked.current || height <= 0) return;
    if (Date.now() < suppressedUntil.current) {
      // Shortcut navigation owns the focus through smooth-scroll momentum.
      suppressedUntil.current = Math.max(suppressedUntil.current, Date.now() + FEED_SETTLE_MS);
      return;
    }
    const jump = endJump.current;
    if (jump && scrollTop !== jump.top) endJump.current = null;
    else if (jump && followingEnd.current && scrollHeight > jump.height + 1) {
      // Not a user scroll: the feed grew after our jump to the end, so follow it again.
      scrollToEnd(false);
      return;
    }
    const bottom = isFeedAtBottom({ scrollTop, scrollHeight, viewport: { top: 0, bottom: height } });
    if (scrollingToEnd.current && !bottom) {
      scheduleSpy(FEED_SETTLE_MS);
      return;
    }
    scrollingToEnd.current = false;
    followingEnd.current = bottom;
    if (bottom || scrollTop <= 16) {
      cancelSpy();
      syncCurrent();
    } else scheduleSpy();
  }, [cancelSpy, scheduleSpy, scrollToEnd, syncCurrent]);

  // Follow new content only if the user was already reading the end. Deduplicate
  // layout notifications from multiple cards and ignore unchanged feed polls.
  const layoutTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const layoutChanged = useCallback(() => {
    if (layoutTimer.current !== null) return;
    layoutTimer.current = setTimeout(() => {
      layoutTimer.current = null;
      if (spyBlocked.current || Date.now() < suppressedUntil.current) return;
      // A changing card can move the destination during a smooth scroll.
      // Finish at the new bottom rather than settling at the old offset.
      if (followingEnd.current || scrollingToEnd.current) scrollToEnd(false);
      else scheduleSpy();
    }, 0);
  }, [scheduleSpy, scrollToEnd]);

  const cardOrder = JSON.stringify(orderedIds);
  useLayoutEffect(() => {
    if (!chatVisible || drawerOpen) {
      cancelSpy();
      return;
    }
    // A new reply can move an existing card to the end without changing the
    // feed height. Restore the previous bottom position before the next paint.
    if (Platform.OS === "web" && followingEnd.current && Date.now() >= suppressedUntil.current) {
      scrollToEnd(false);
    } else layoutChanged();
  }, [cancelSpy, cardOrder, chatVisible, drawerOpen, layoutChanged, scrollToEnd]);

  useEffect(() => {
    if (Platform.OS === "web") return;
    const currentIds = new Set(orderedIds);
    for (const id of nativeCards.current.keys()) if (!currentIds.has(id)) nativeCards.current.delete(id);
  }, [orderedIds]);

  useEffect(() => {
    if (!chatVisible) return;
    const web = getWebFeed();
    if (!web?.addEventListener) return;
    type TouchPoint = { clientX: number; clientY: number };
    type TouchEvent = { touches?: ArrayLike<TouchPoint>; isTrusted?: boolean };
    let touchStart: TouchPoint | undefined;
    const onWheel = (raw: unknown) => {
      const event = raw as { deltaY: number; deltaX: number; ctrlKey?: boolean; isTrusted?: boolean };
      if (!spyBlocked.current && event.isTrusted !== false && !event.ctrlKey &&
          event.deltaY && Math.abs(event.deltaY) >= Math.abs(event.deltaX)) interruptScroll();
    };
    const onTouchStart = (raw: unknown) => {
      const event = raw as TouchEvent;
      touchStart = event.isTrusted !== false && event.touches?.length === 1 ? event.touches[0] : undefined;
    };
    const onTouchMove = (raw: unknown) => {
      const event = raw as TouchEvent;
      const touch = event.touches?.length === 1 ? event.touches[0] : undefined;
      if (spyBlocked.current || event.isTrusted === false || !touchStart || !touch) return;
      const dx = Math.abs(touch.clientX - touchStart.clientX);
      const dy = Math.abs(touch.clientY - touchStart.clientY);
      if (dy > 6 && dy > dx) {
        touchStart = undefined;
        interruptScroll();
      }
    };
    const onPointerDown = (raw: unknown) => {
      const event = raw as { clientX: number; target: unknown; isTrusted?: boolean };
      if (event.target !== web || event.isTrusted === false) return;
      const rect = web.getBoundingClientRect();
      if (event.clientX >= rect.left + web.clientWidth) interruptScroll();
    };
    const onScrollKey = (raw: unknown) => {
      const event = raw as FeedKeyboardEvent;
      if (spyBlocked.current || event.defaultPrevented || event.isComposing || event.altKey ||
          event.target?.isContentEditable || event.target?.closest?.("input,textarea,select,[role='textbox']")) return;
      if (["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown"].includes(event.key) ||
          (event.key === " " && event.target === web)) interruptScroll();
    };
    web.addEventListener("keydown", onScrollKey);
    web.addEventListener("pointerdown", onPointerDown, { passive: true });
    web.addEventListener("wheel", onWheel, { passive: true });
    web.addEventListener("touchstart", onTouchStart, { passive: true });
    web.addEventListener("touchmove", onTouchMove, { passive: true });
    return () => {
      web.removeEventListener("keydown", onScrollKey);
      web.removeEventListener("pointerdown", onPointerDown);
      web.removeEventListener("wheel", onWheel);
      web.removeEventListener("touchstart", onTouchStart);
      web.removeEventListener("touchmove", onTouchMove);
    };
  }, [chatVisible, getWebFeed, interruptScroll]);

  useEffect(() => {
    if (Platform.OS !== "web" || shortcutsBlocked || !chatVisible || drawerOpen || orderedIds.length === 0) return;
    const browser = globalThis as unknown as {
      addEventListener?: (
        type: string,
        handler: (event: FeedKeyboardEvent) => void,
        options: { capture: boolean } | boolean,
      ) => void;
      removeEventListener?: (
        type: string,
        handler: (event: FeedKeyboardEvent) => void,
        capture: boolean,
      ) => void;
    };
    const onKeyDown = (event: FeedKeyboardEvent) => {
      if (keyBlocked.current) return;
      const direction = leaderShortcutDirection(event);
      if (!direction) return;
      const geometry = measureFeed();
      const { cards, viewport, scrollTop } = geometry;
      if (cards.length === 0 || viewport.bottom <= viewport.top) return;
      const current = cards.findIndex((card) => card.workspaceId === activeCard.current);
      const visible = current < 0 ? closestFeedCard(geometry) : undefined;
      const anchor = current >= 0 ? current : visible ? cards.indexOf(visible) : -1;
      const target = anchor >= 0 ? cards[(anchor + direction + cards.length) % cards.length]
        : direction > 0
          ? cards.find((card) => card.top >= viewport.bottom) ?? cards[0]
          : [...cards].reverse().find((card) => card.bottom <= viewport.top) ?? cards[cards.length - 1];
      event.preventDefault();
      event.stopPropagation();
      cancelSpy();
      scrollingToEnd.current = false;
      followingEnd.current = false;
      suppressedUntil.current = Date.now() + 500;
      selectCard(target.workspaceId);
      scrollRef.current?.scrollTo({
        y: computeLeaderJumpScrollTop(scrollTop, target.top, viewport.top),
        animated: true,
      });
      highlightAnimation.current?.stop();
      highlightOpacity.setValue(1);
      setHighlightId(target.workspaceId);
      const animation = Animated.sequence([
        Animated.delay(220),
        Animated.timing(highlightOpacity, { toValue: 0, duration: 980, useNativeDriver: true }),
      ]);
      highlightAnimation.current = animation;
      animation.start(({ finished }) => {
        if (finished && highlightAnimation.current === animation) setHighlightId(null);
      });
    };
    browser.addEventListener?.("keydown", onKeyDown, { capture: true });
    return () => browser.removeEventListener?.("keydown", onKeyDown, true);
  }, [cancelSpy, chatVisible, drawerOpen, highlightOpacity, measureFeed, orderedIds.length, scrollRef, selectCard, shortcutsBlocked]);

  useEffect(() => () => {
    cancelSpy();
    if (layoutTimer.current !== null) clearTimeout(layoutTimer.current);
    layoutTimer.current = null;
    highlightAnimation.current?.stop();
  }, [cancelSpy]);

  return {
    cardId, visibleCardId, highlightId, highlightOpacity, onScroll, scrollToEnd, syncCurrent,
    setViewportHeight: (height: number) => {
      nativeViewport.current.height = height;
      layoutChanged();
    },
    setContentSize: (_width: number, height: number) => {
      nativeViewport.current.scrollHeight = height;
      layoutChanged();
    },
    onScrollBeginDrag: Platform.OS === "web" ? undefined : interruptScroll,
    setCardLayout: (workspaceId: string, y: number, height: number) => {
      if (Platform.OS !== "web") nativeCards.current.set(workspaceId, { top: y, bottom: y + height });
      layoutChanged();
    },
    setColumnLayout: (y: number) => { nativeViewport.current.columnTop = y; },
  };
}

const WIDTHS_KEY = "paseo-task-view.secretary.widths.v1";
const webHost = globalThis as unknown as {
  localStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  addEventListener(type: "blur", listener: () => void): void;
  removeEventListener(type: "blur", listener: () => void): void;
};

function loadPaneWidths() {
  if (Platform.OS !== "web") return DEFAULT_WIDTHS;
  try {
    return parseWidths(webHost.localStorage?.getItem(WIDTHS_KEY) ?? null);
  } catch {
    return DEFAULT_WIDTHS;
  }
}

function PaneDivider({ side, width, accent, onResize, onReset, onCancel }: {
  side: Side;
  width: number;
  accent: string;
  onResize: (requested: number, commit: boolean) => void;
  onReset: () => void;
  onCancel: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointer: number; x: number; width: number; moved: boolean } | null>(null);
  const direction = side === "left" ? 1 : -1;
  const stop = useCallback(() => {
    drag.current = null;
    setDragging(false);
    onCancel();
  }, [onCancel]);
  useEffect(() => onCancel, [onCancel]);
  useEffect(() => {
    if (!dragging) return;
    webHost.addEventListener("blur", stop);
    return () => webHost.removeEventListener("blur", stop);
  }, [dragging, stop]);

  function move(event: React.PointerEvent, commit: boolean) {
    const start = drag.current;
    if (!start || start.pointer !== event.pointerId) return;
    const delta = event.clientX - start.x;
    if (start.moved || Math.abs(delta) >= 2) {
      start.moved = true;
      onResize(start.width + direction * delta, commit);
    }
    if (commit) stop();
  }

  return (
    <>
      <div
        data-testid={`secretary-divider-${side}`}
        role="separator"
        aria-orientation="vertical"
        aria-label="调整待办与计划宽度"
        aria-valuemin={side === "left" ? 200 : 280}
        aria-valuemax={side === "left" ? 640 : 960}
        aria-valuenow={Math.round(width)}
        aria-valuetext={`${Math.round(width)} 像素`}
        title="拖动调整宽度，双击恢复默认"
        tabIndex={0}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary) return;
          event.preventDefault();
          const handle = event.currentTarget as unknown as { setPointerCapture(id: number): void };
          handle.setPointerCapture(event.pointerId);
          drag.current = { pointer: event.pointerId, x: event.clientX, width, moved: false };
          setDragging(true);
        }}
        onPointerMove={(event) => move(event, false)}
        onPointerUp={(event) => move(event, true)}
        onPointerCancel={stop}
        onLostPointerCapture={stop}
        onDoubleClick={onReset}
        onKeyDown={(event) => {
          if (event.key === "Enter") onReset();
          else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            onResize(width + direction * (event.key === "ArrowLeft" ? -16 : 16), true);
          }
        }}
        style={{
          position: "absolute", [side]: width - 4, top: 0, bottom: 0, width: 8, zIndex: 5,
          cursor: "col-resize", touchAction: "none", userSelect: "none",
        }}
      >
        <div style={{
          marginLeft: 3, width: 2, height: "100%", background: accent,
          opacity: dragging ? 1 : hovered ? 0.7 : 0, transition: "opacity 120ms ease",
        }} />
      </div>
      {/* Keep the pointer over the host even when crossing an app iframe. */}
      {dragging && <div style={{ position: "fixed", inset: 0, zIndex: 4, cursor: "col-resize", userSelect: "none" }} />}
    </>
  );
}

export type SecretaryScreenProps = Pick<PluginScreenProps, "theme"> & {
  readonly navigation?: Pick<NonNullable<PluginScreenProps["navigation"]>, "openWorkspace">;
  /** "dock" = narrow single-column mode embedded in the left sidebar. */
  readonly variant?: SecretaryVariant;
  readonly onOpenRoom?: () => void;
  /** Dock only: false while the sidebar shows the task list (disables ⌥↑↓). */
  readonly dockVisible?: boolean;
};

export function SecretaryScreen({ theme, navigation, onOpenRoom, variant = "screen", dockVisible = true }: SecretaryScreenProps) {
  const isDock = variant === "dock";
  // The dock yields ⌥↑↓ to the full-screen Secretary whenever that page is open.
  const [fullScreenOpen, setFullScreenOpen] = useState(getSecretaryScreenActive);
  useEffect(() => {
    if (!isDock) return;
    const sync = () => setFullScreenOpen(getSecretaryScreenActive());
    sync();
    return subscribeSecretaryNav(sync);
  }, [isDock]);
  const dockShortcutsBlocked = isDock && (fullScreenOpen || !dockVisible);
  const { width: viewportWidth } = useWindowDimensions();
  const [screenWidth, setScreenWidth] = useState(viewportWidth);
  const [preferredWidths, setPreferredWidths] = useState(loadPaneWidths);
  const [previewWidths, setPreviewWidths] = useState<Widths | null>(null);
  const cancelResize = useCallback(() => setPreviewWidths(null), []);
  const isCompact = Math.min(screenWidth, viewportWidth) < 640;
  const leaderSlate = useMemo(() => leaderSlatePalette(theme.colors.surface0), [theme.colors.surface0]);
  const routePills = useMemo(() => routePillPalette(theme), [theme]);
  // The host sidebar can leave less room than the viewport breakpoints suggest.
  const singlePane = isDock || isCompact;
  const paseo = usePaseo();
  const fetchFeed = useRpc(getSecretaryFeedRpc);
  const respondQuestion = useRpc(respondSecretaryQuestionRpc);
  const fetchModelCatalog = useRpc(getSecretaryModelCatalogRpc);
  const updateModelRpc = useRpc(updateSecretaryModelRpc);
  const handoffSessionRpc = useRpc(handoffSecretarySessionRpc);
  const sendMessageRpc = useRpc(sendSecretaryMessageRpc);
  const markReadRpc = useRpc(markInboxReadRpc);
  const clearReadRpc = useRpc(clearReadInboxRpc);
  const feedScrollRef = useRef<ScrollView | null>(null);
  const composerInputRef = useRef<TextInput | null>(null);
  const lastFocusSeqRef = useRef<number>(getSecretaryFocusSeq());

  const [mobileAgendaOpen, setMobileAgendaOpen] = useState(false);
  const [leftAgendaOpen, setLeftAgendaOpen] = useState(true);
  const showLeftAgenda = singlePane ? mobileAgendaOpen : leftAgendaOpen;
  const chatVisible = !singlePane || !mobileAgendaOpen;
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [showProcessed, setShowProcessed] = useState(false);
  const [expandedReadWsIds, setExpandedReadWsIds] = useState<readonly string[]>([]);
  const [leftTab, setLeftTab] = useState<"todo" | "notes">("todo");
  const [todoOpenCount, setTodoOpenCount] = useState(0);
  const todoDocRef = useRef<TodoDocHandle>(null);
  const [memoDocs, setMemoDocs] = useState<MemoDocSummary[] | null>(null);
  const [memoEditing, setMemoEditing] = useState(false);
  const memoLibrary = useRef<MemoLibraryHandle>(null);
  const [serverInboxItems, setInboxItems] = useState<readonly SecretaryInboxItem[]>([]);
  const [secretaryMessages, setSecretaryMessages] = useState<readonly SecretaryChatMessage[]>([]);
  const [secretaryAgentId, setSecretaryAgentId] = useState<string | null>(null);
  const [secretaryStatus, setSecretaryStatus] = useState<
    "not_started" | "idle" | "running" | "error"
  >("not_started");
  const [secretaryActivityLabel, setSecretaryActivityLabel] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<readonly RoutingReceipt[]>([]);
  const [serverRoster, setLeaderRoster] = useState<readonly LeaderRosterEntry[]>([]);
  const [mentionableLeaders, setMentionableLeaders] = useState<readonly MentionableLeader[]>([]);
  const readWrites = useRef(0);
  const bucketGroups = useWorkspaces(rootBucketQuery);
  const bucketById = useMemo(
    () => new Map(bucketGroups.flatMap(({ key, items }) => items.map((ref) => [ref.id, key as TaskBucket] as const))),
    [bucketGroups],
  );
  // Hide a task the moment it is paused or completed, not on the next poll.
  const inboxItems = useMemo(
    () => serverInboxItems.filter((item) => {
      const bucket = bucketById.get(item.workspaceId);
      return bucket !== "paused" && bucket !== "completed";
    }),
    [serverInboxItems, bucketById],
  );
  const leaderRoster = useMemo(() => {
    const unread = new Set(inboxItems.filter(i => i.unread).map(i => i.workspaceId));
    // Live workspace metadata beats the polled roster after a bucket change.
    return serverRoster.flatMap(entry => {
      const bucket = bucketById.get(entry.workspaceId);
      if (bucket === "paused" || bucket === "completed") return [];
      return [{
        ...entry,
        autonomous: bucket ? bucket === "autonomous" : entry.autonomous,
        liveState: reconcileTaskState(entry.liveState, rosterIsRunning(entry), unread.has(entry.workspaceId)),
      }];
    }).sort(compareLeaderRosterEntries);
  }, [serverRoster, inboxItems, bucketById]);
  useEffect(() => { publishTaskStates(leaderRoster); }, [leaderRoster]);
  const [loadingFeed, setLoadingFeed] = useState(false);
  const feedRequestSequence = useRef(0);
  const appliedFeedSequence = useRef(0);
  const [drafts] = useState(() => isDock ? new ScreenDrafts() : screenDrafts(paseo));
  const [replyTargetState, setReplyTargetState] = useState<ReplyTargetState>(() =>
    drafts.current.workspaceId ? pinLeader(drafts.current.workspaceId) : INITIAL_REPLY_TARGET_STATE);
  const [restoredSecretary, setRestoredSecretary] = useState(() =>
    hasDraft(drafts.current) && !drafts.current.workspaceId);
  const [composerText, setComposerText] = useState(() => drafts.current.text);
  const [composerFocused, setComposerFocused] = useState(false);
  const [composerHeight, setComposerHeight] = useState(24);
  const [compactComposerHeight, setCompactComposerHeight] = useState(24);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [pastedImages, setPastedImages] = useState(() => drafts.current.images);
  const [sending, setSending] = useState(false);
  const inlineSendInFlight = useRef(false);
  const [optimisticSends, setOptimisticSends] = useState<readonly OptimisticSendEntry[]>([]);
  const optimisticSeqRef = useRef(0);


  const [openComposerPopover, setOpenComposerPopover] = useState<
    "model" | "thinking" | "mode" | null
  >(null);
  const [modelSearch, setModelSearch] = useState("");
  const [currentModel, setCurrentModel] = useState<SecretaryCurrentModel | null>(null);
  const [modelProfiles, setModelProfiles] = useState<readonly SecretaryProfileOption[]>([]);
  const [modelProviders, setModelProviders] = useState<readonly SecretaryProviderOption[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [savingModel, setSavingModel] = useState(false);
  const [handoffing, setHandoffing] = useState(false);

  const [toast, setToast] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);
  const openLightbox = useCallback((dataUrl: string, caption: string) => setLightbox(singleImage(dataUrl, caption)), []);

  const focusComposer = useCallback(() => {
    const attempt = () => {
      try {
        const node = composerInputRef.current as unknown as {
          focus?: (options?: { preventScroll: boolean }) => void;
          style?: { setProperty?: (k: string, v: string, p?: string) => void };
        } | null;
        node?.style?.setProperty?.("outline", "none", "important");
        node?.style?.setProperty?.("box-shadow", "none", "important");
        if (Platform.OS === "web") node?.focus?.({ preventScroll: true });
        else node?.focus?.();
      } catch {
        // Ignore if unmounted
      }
    };
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(attempt);
    }
    setTimeout(attempt, 60);
  }, []);

  const loadModelCatalog = useCallback(async () => {
    setLoadingModels(true);
    try {
      const res = await fetchModelCatalog({});
      setCurrentModel(res.current);
      setModelProfiles(res.profiles);
      setModelProviders(res.providers);
    } catch {
      // Ignore transient catalog fetch errors
    } finally {
      setLoadingModels(false);
    }
  }, [fetchModelCatalog]);

  const showAgenda = useCallback(() => {
    if (singlePane) {
      composerInputRef.current?.blur();
      setOpenComposerPopover(null);
      setMobileAgendaOpen(true);
    } else {
      setLeftAgendaOpen(true);
    }
  }, [singlePane]);

  useEffect(() => {
    if (isDock) return;
    setSecretaryScreenActive(true);
    return () => setSecretaryScreenActive(false);
  }, [isDock]);

  useEffect(() => {
    void loadModelCatalog();
  }, [loadModelCatalog]);

  // Delegate image zoom to the chat feed.
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const el = feedScrollRef.current?.getScrollableNode() as {
      addEventListener?: (t: string, fn: (e: unknown) => void) => void;
      removeEventListener?: (t: string, fn: (e: unknown) => void) => void;
    } | null;
    if (!el?.addEventListener) return;
    const onClick = (e: unknown) => {
      const target = (
        e as {
          target?: {
            tagName?: string;
            getAttribute?: (k: string) => string | null;
            src?: string;
            alt?: string;
          };
        }
      )?.target;
      if (!target || target.tagName !== "IMG") return;
      const src = target.src || target.getAttribute?.("src");
      if (!src) return;
      (e as { stopPropagation?: () => void }).stopPropagation?.();
      const all = Array.from(
        (el as unknown as { querySelectorAll(selector: string): ArrayLike<{ src?: string; alt?: string }> })
          .querySelectorAll("img"),
      ).map((img) => ({ src: img.src ?? "", alt: img.alt ?? "" }));
      setLightbox(galleryFromSources(all, src));
    };
    el.addEventListener("click", onClick);
    return () => {
      el.removeEventListener?.("click", onClick);
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2800);
  }, []);

  const emptySub = useMemo(() => ({}), []);
  const refreshFeed = useCallback(
    async (silent = false) => {
      const requestSequence = ++feedRequestSequence.current;
      if (!silent) setLoadingFeed(true);
      try {
        const feedRes = await fetchFeed({});
        if (readWrites.current || requestSequence < appliedFeedSequence.current) return;
        appliedFeedSequence.current = requestSequence;
        setInboxItems((prev) => {
          const prevUnreadIds = new Set(prev.filter((i) => i.unread).map((i) => i.workspaceId));
          const newlyReadIds = feedRes.inboxItems
            .filter((i) => !i.unread && prevUnreadIds.has(i.workspaceId))
            .map((i) => i.workspaceId);
          if (newlyReadIds.length > 0) {
            setExpandedReadWsIds((cur) => cur.filter((id) => !newlyReadIds.includes(id)));
          }
          return feedRes.inboxItems;
        });
        setSecretaryMessages(feedRes.secretaryMessages);
        setSecretaryAgentId(feedRes.secretaryAgentId);
        setSecretaryStatus(feedRes.secretaryStatus);
        setSecretaryActivityLabel(feedRes.secretaryActivityLabel ?? null);
        setReceipts(feedRes.receipts);
        setLeaderRoster(feedRes.leaderRoster);
        setMentionableLeaders(feedRes.mentionableLeaders ?? []);
      } catch {
        // Ignore transient fetch errors
      } finally {
        if (!silent) setLoadingFeed(false);
      }
    },
    [fetchFeed],
  );

  useSubscription(
    watchSecretaryQuestions,
    emptySub,
    useCallback(() => { void refreshFeed(true); }, [refreshFeed]),
  );

  const reviewWorkspaces = useMemo(() => new Set(
    leaderRoster.filter(entry => entry.plan || entry.liveState === "pending_review").map(entry => entry.workspaceId),
  ), [leaderRoster]);
  const [reviewWorkspaceId, setReviewWorkspaceId] = useState<string | null>(null);
  const runningRosterCount = useMemo(
    () => leaderRoster.filter(rosterIsRunning).length,
    [leaderRoster],
  );
  useEffect(() => {
    const intervalMs =
      secretaryStatus === "running"
        ? 800
        : runningRosterCount > 0
          ? 2500
          : 5000;
    const timer = setInterval(() => {
      void refreshFeed(true);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [refreshFeed, runningRosterCount, secretaryStatus]);

  const openWorkspaceById = useCallback(
    (workspaceId: string | null | undefined) => {
      if (!workspaceId) return;
      navigation?.openWorkspace({ workspaceId });
    },
    [navigation],
  );

  const pendingIds = useMemo(() => pendingWorkspaceIds(inboxItems), [inboxItems]);
  const unreadCount = pendingIds.size;
  const readIds = useMemo(() => inboxItems.filter(i => !pendingIds.has(i.workspaceId)).map(i => i.workspaceId),
    [inboxItems, pendingIds]);
  const readCount = readIds.length;

  const layoutOptions: LayoutOptions = {
    width: screenWidth, showLeft: showLeftAgenda && !singlePane, showRight: false,
    memoWidth: memoEditing && showLeftAgenda ? (viewportWidth < 1100 ? 480 : 520) : 0,
  };
  const paneWidths = fitWidths(previewWidths ?? preferredWidths, layoutOptions);
  function updateWidths(next: Widths, commit: boolean) {
    if (!commit) {
      setPreviewWidths(next);
      return;
    }
    setPreferredWidths(next);
    try {
      webHost.localStorage?.setItem(WIDTHS_KEY, serializeWidths(next));
    } catch {
      // Storage can be blocked. Keep the in-memory layout for this screen.
    }
  }
  const divider = (side: Side) => Platform.OS === "web" ? (
    <PaneDivider
      side={side}
      width={paneWidths[side]}
      accent={theme.colors.accent}
      onResize={(requested, commit) => updateWidths(resizeSide(preferredWidths, side, requested, layoutOptions), commit)}
      onReset={() => updateWidths(resetSide(preferredWidths, side), true)}
      onCancel={cancelResize}
    />
  ) : null;
  // Detect active `@query` at the end of composerText for instant Leader @mention autocomplete
  const activeMentionMatch = useMemo(() => {
    const m = composerText.match(/(?:^|\s)@([^\s@]*)$/);
    return m ? { full: m[0], query: m[1] ?? "" } : null;
  }, [composerText]);

  const handlePickMention = useCallback(
    (leader: MentionableLeader) => {
      setReplyTargetState(pinLeader(leader.workspaceId));
      setComposerText((prev) => prev.replace(/(?:^|\s)@([^\s@]*)$/, (m) => (m.startsWith(" ") ? " " : "")).trimStart());
      setMentionIdx(0);
      focusComposer();
    },
    [focusComposer],
  );

  const visibleOptimisticSends = useMemo(
    () =>
      reconcileOptimisticSends(
        optimisticSends,
        showProcessed ? receipts : [],
        secretaryMessages,
      ),
    [optimisticSends, receipts, secretaryMessages, showProcessed],
  );

  useEffect(() => {
    if (visibleOptimisticSends.length !== optimisticSends.length) {
      setOptimisticSends(visibleOptimisticSends);
    }
  }, [optimisticSends.length, visibleOptimisticSends]);

  const mergedFeed = useMemo<MergedFeedEntry[]>(() => {
    const entries: MergedFeedEntry[] = [];
    for (const item of inboxItems) {
      if (!pendingIds.has(item.workspaceId) && !showProcessed) continue;
      entries.push({
        type: "leader",
        key: `leader:${item.workspaceId}`,
        sortTime: item.updatedAt ?? "1970-01-01T00:00:00.000Z",
        item,
      });
    }
    for (const msg of secretaryMessages) {
      entries.push({
        type: "secretary",
        key: `sec:${msg.id}`,
        sortTime: msg.timestamp ?? "1970-01-01T00:00:00.001Z",
        message: msg,
      });
    }
    if (showProcessed) {
      for (const rcpt of receipts) {
        entries.push({
          type: "receipt",
          key: `rcpt:${rcpt.id}`,
          sortTime: rcpt.createdAt,
          receipt: rcpt,
        });
      }
    }
    for (const opt of visibleOptimisticSends) {
      entries.push({
        type: "optimistic",
        key: `opt:${opt.id}`,
        sortTime: opt.createdAt,
        entry: opt,
      });
    }
    // The chat opens at the bottom. A live question may have no recent text timestamp.
    const pending = (entry: MergedFeedEntry) => Number(entry.type === "leader" && !!entry.item.questionCards?.length);
    entries.sort((a, b) => pending(a) - pending(b) || a.sortTime.localeCompare(b.sortTime));
    return entries;
  }, [inboxItems, pendingIds, receipts, secretaryMessages, showProcessed, visibleOptimisticSends]);

  const leaderCardIds = useMemo(() => mergedFeed.flatMap((entry) =>
    entry.type === "leader" ? [entry.item.workspaceId] : []), [mergedFeed]);
  const {
    cardId: focusedFeedCardId, visibleCardId, highlightId: highlightedLeaderId, highlightOpacity,
    onScroll: handleFeedScroll, onScrollBeginDrag: handleFeedScrollBeginDrag, scrollToEnd: scrollFeedToEnd,
    setCardLayout, setColumnLayout, syncCurrent: syncCurrentLeader,
    setViewportHeight, setContentSize,
  } = useLeaderFeedNavigation({
    scrollRef: feedScrollRef,
    orderedIds: leaderCardIds,
    chatVisible,
    drawerOpen: memoryOpen,
    shortcutsBlocked: Boolean(dockShortcutsBlocked || openComposerPopover || lightbox || activeMentionMatch),
  });

  const currentMentionWorkspaceId = focusedFeedCardId;
  const mentionQuery = activeMentionMatch?.query;
  const filteredMentions = useMemo(
    () => mentionQuery === undefined ? [] : filterLeaderMentions(mentionableLeaders, mentionQuery, currentMentionWorkspaceId),
    [currentMentionWorkspaceId, mentionQuery, mentionableLeaders],
  );
  const mentionIndex = clampMentionIndex(mentionIdx, filteredMentions.length);
  useLayoutEffect(() => {
    setMentionIdx(0);
  }, [currentMentionWorkspaceId, mentionQuery]);

  const replyableIds = useMemo(() => {
    const ids = new Set<string>();
    for (const m of mentionableLeaders) if (m.agentId) ids.add(m.workspaceId);
    for (const i of inboxItems) if (i.agentId) ids.add(i.workspaceId);
    // Keep explicit pins through initial loading and roster changes. Sending
    // still requires an actual agent from the current roster or inbox.
    if (replyTargetState.pinnedWorkspaceId) ids.add(replyTargetState.pinnedWorkspaceId);
    return ids;
  }, [inboxItems, mentionableLeaders, replyTargetState.pinnedWorkspaceId]);
  const replyTargetCtx = useMemo(
    () => ({ focusedCardId: !restoredSecretary && chatVisible ? visibleCardId : null, replyableIds }),
    [visibleCardId, replyableIds, chatVisible, restoredSecretary],
  );
  const resolvedReplyTarget = resolveReplyTarget(replyTargetState, replyTargetCtx);
  const quoteTargetWsId = resolvedReplyTarget.kind === "leader" ? resolvedReplyTarget.workspaceId : null;
  const quoteTarget = useMemo(
    () => screenRecipient(quoteTargetWsId, mentionableLeaders, inboxItems),
    [inboxItems, mentionableLeaders, quoteTargetWsId],
  );
  const targetUnavailable = !!quoteTargetWsId && !quoteTarget?.agentId;
  const pendingNavigation = useRef<string | null>(null);
  useLayoutEffect(() => {
    // Offscreen pages clear scroll focus. Keep the last visible draft recipient.
    if (!chatVisible && !replyTargetState.pinnedWorkspaceId) return;
    if (pendingNavigation.current && pendingNavigation.current !== quoteTargetWsId) return;
    drafts.save({ workspaceId: quoteTargetWsId, text: composerText, images: pastedImages });
    pendingNavigation.current = null;
  }, [composerText, drafts, pastedImages, quoteTargetWsId, replyTargetState, chatVisible]);

  const draftGeneration = useRef(0);
  const loadDraft = useCallback((draft: ScreenDraft) => {
    draftGeneration.current++;
    setComposerText(draft.text);
    setPastedImages(draft.images);
    setRestoredSecretary(!draft.workspaceId && hasDraft(draft));
    setReplyTargetState(draft.workspaceId ? pinLeader(draft.workspaceId) : INITIAL_REPLY_TARGET_STATE);
  }, []);

  const didHandleInitialFocus = useRef(false);
  useLayoutEffect(() => {
    // Defer navigation until the drawer closes through its editor flush guard.
    if (isDock || memoryOpen) return;
    const syncNavigation = () => {
      const target = consumeSecretaryTarget();
      const agendaSeq = getSecretaryAgendaFocusSeq();
      const seq = getSecretaryFocusSeq();
      const focusRequested = seq !== lastFocusSeqRef.current;
      lastFocusSeqRef.current = seq;
      const agendaRequested = agendaSeq !== handledAgendaFocusSeq;
      handledAgendaFocusSeq = agendaSeq;
      if (target) {
        pendingNavigation.current = target;
        loadDraft(drafts.switchTo(target));
        setOpenComposerPopover(null);
      } else if (agendaRequested) {
        showAgenda();
        return;
      }
      if (target || focusRequested) {
        setMobileAgendaOpen(false);
        focusComposer();
      } else if (!didHandleInitialFocus.current && !singlePane) {
        focusComposer();
      }
    };
    const unsubscribe = subscribeSecretaryNav(syncNavigation);
    syncNavigation();
    didHandleInitialFocus.current = true;
    return unsubscribe;
  }, [drafts, focusComposer, isDock, loadDraft, memoryOpen, showAgenda, singlePane]);

  // A previous render can still reconcile while a navigation pin is being applied.
  useEffect(() => {
    setReplyTargetState(prev => prev.mode === "leader_pinned" ? prev : reconcileReplyTarget(prev, replyTargetCtx));
  }, [replyTargetCtx]);

  const handleDismissReplyTarget = useCallback(() => {
    setReplyTargetState((prev) => dismissToSecretary(prev, replyTargetCtx));
  }, [replyTargetCtx]);


  useEffect(() => {
    void refreshFeed(false);
  }, [refreshFeed]);

  // Support Cmd+V / Ctrl+V image pasting anywhere on the Secretary screen (capture phase on window)
  useEffect(() => {
    if (memoryOpen || !chatVisible) return;
    const win =
      typeof globalThis !== "undefined"
        ? (globalThis as unknown as {
            addEventListener?: (t: string, fn: (e: unknown) => void, capture?: boolean) => void;
            removeEventListener?: (t: string, fn: (e: unknown) => void, capture?: boolean) => void;
            document?: {
              activeElement?: unknown;
              createElement?: (tag: string) => {
                width: number;
                height: number;
                getContext: (kind: string) => { drawImage: (img: unknown, x: number, y: number, w: number, h: number) => void } | null;
                toDataURL: (mime: string, quality?: number) => string;
              };
            };
            Image?: new () => {
              onload: (() => void) | null;
              onerror: (() => void) | null;
              src: string;
              naturalWidth: number;
              naturalHeight: number;
            };
          })
        : null;
    if (!win?.addEventListener || !win?.removeEventListener) return;

    const compressDataUrlIfNeeded = (
      dataUrl: string,
      mimeType: string,
    ): Promise<{ dataUrl: string; data: string; mimeType: string }> => {
      const commaIdx = dataUrl.indexOf(",");
      const rawBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : "";
      // Keep small images (< 700KB base64) untouched
      if (!rawBase64 || rawBase64.length < 700_000 || !win.document?.createElement || !win.Image) {
        return Promise.resolve({ dataUrl, data: rawBase64, mimeType });
      }
      const ImageCtor = win.Image;
      const createElement = win.document.createElement.bind(win.document);
      return new Promise((resolve) => {
        try {
          const img = new ImageCtor();
          img.onload = () => {
            try {
              const maxDim = 1600;
              const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
              const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
              const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
              const canvas = createElement("canvas");
              canvas.width = w;
              canvas.height = h;
              const ctx = canvas.getContext("2d");
              if (!ctx) {
                resolve({ dataUrl, data: rawBase64, mimeType });
                return;
              }
              ctx.drawImage(img, 0, 0, w, h);
              const outMime = "image/jpeg";
              const outUrl = canvas.toDataURL(outMime, 0.86);
              const idx = outUrl.indexOf(",");
              resolve({
                dataUrl: outUrl,
                data: idx >= 0 ? outUrl.slice(idx + 1) : rawBase64,
                mimeType: outMime,
              });
            } catch {
              resolve({ dataUrl, data: rawBase64, mimeType });
            }
          };
          img.onerror = () => resolve({ dataUrl, data: rawBase64, mimeType });
          img.src = dataUrl;
        } catch {
          resolve({ dataUrl, data: rawBase64, mimeType });
        }
      });
    };

    const onPaste = (rawEvt: unknown) => {
      const evt = rawEvt as {
        target?: { closest?: (selector: string) => unknown } | null;
        clipboardData?: {
          items?: ArrayLike<{ kind?: string; type?: string; getAsFile?: () => Blob | null }>;
          files?: ArrayLike<Blob & { type?: string; name?: string }>;
        };
        preventDefault?: () => void;
      };
      // Don't hijack pastes inside other inputs (e.g. agenda quick-add)
      const activeEl = win.document?.activeElement as
        | { tagName?: string; closest?: (selector: string) => unknown }
        | null
        | undefined;
      // Window capture runs before the editor's paste listener. Leave editor pastes to it.
      if (evt.target?.closest?.("[data-memo-rich-editor]") || activeEl?.closest?.("[data-memo-rich-editor]")) return;
      // The dock handles pastes only while its own composer is focused, so it never races the full-screen page.
      if (isDock && activeEl !== (composerInputRef.current as unknown)) return;
      const isOtherInput =
        activeEl &&
        activeEl !== composerInputRef.current &&
        (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA");
      if (isOtherInput) return;

      const items = evt.clipboardData?.items;
      const imageBlobs: { blob: Blob; mimeType: string }[] = [];
      if (items) {
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (item && item.kind === "file") {
            const f = item.getAsFile?.();
            const mt = item.type || (f as { type?: string } | null)?.type || "";
            const name = (f as { name?: string } | null)?.name || "";
            const inferredMime =
              mt.startsWith("image/")
                ? mt
                : /\.(png|jpe?g|webp|gif)$/i.test(name)
                  ? `image/${name.split(".").pop()!.toLowerCase().replace("jpg", "jpeg")}`
                  : "";
            if (f && inferredMime) {
              imageBlobs.push({ blob: f, mimeType: inferredMime });
            }
          }
        }
      }
      if (imageBlobs.length === 0 && evt.clipboardData?.files) {
        const files = evt.clipboardData.files;
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          const mt = f?.type || "";
          const name = f?.name || "";
          const inferredMime =
            mt.startsWith("image/")
              ? mt
              : /\.(png|jpe?g|webp|gif)$/i.test(name)
                ? `image/${name.split(".").pop()!.toLowerCase().replace("jpg", "jpeg")}`
                : "";
          if (f && inferredMime) {
            imageBlobs.push({ blob: f, mimeType: inferredMime });
          }
        }
      }
      if (imageBlobs.length === 0) return;

      evt.preventDefault?.();
      const generation = draftGeneration.current;
      for (const { blob, mimeType } of imageBlobs) {
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = typeof reader.result === "string" ? reader.result : "";
          if (!dataUrl) return;
          void compressDataUrlIfNeeded(dataUrl, mimeType).then((compressed) => {
            if (!compressed.data || generation !== draftGeneration.current) return;
            setPastedImages((prev) =>
              prev.length >= 6
                ? prev
                : [
                    ...prev,
                    {
                      id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                      dataUrl: compressed.dataUrl,
                      data: compressed.data,
                      mimeType: compressed.mimeType,
                    },
                  ],
            );
          });
        };
        reader.onerror = () => {
          showToast("读取剪贴板图片失败");
        };
        reader.readAsDataURL(blob);
      }
    };

    win.addEventListener("paste", onPaste, true);
    return () => {
      win.removeEventListener?.("paste", onPaste, true);
    };
  }, [isDock, memoryOpen, showToast, chatVisible]);

  const expandedReadSet = useMemo(() => new Set(expandedReadWsIds), [expandedReadWsIds]);

  const latestReplyableLeader = useMemo<SecretaryInboxItem | null>(() => {
    const replyable = inboxItems.filter((i) => i.unread && !i.questionCards?.length && Boolean(i.agentId));
    if (replyable.length === 0) return null;
    const sorted = [...replyable].sort((a, b) =>
      (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
    );
    return sorted[0] ?? null;
  }, [inboxItems]);

  const finishReadWrite = useCallback(async () => {
    // Discard polls started before the write was acknowledged, including subscription echoes.
    appliedFeedSequence.current = ++feedRequestSequence.current;
    if (--readWrites.current === 0) await refreshFeed(true);
  }, [refreshFeed]);

  const handleToggleRead = useCallback(
    async (item: SecretaryInboxItem) => {
      readWrites.current++;
      const nextRead = item.unread;
      setInboxItems((prev) =>
        prev.map((it) =>
          it.workspaceId === item.workspaceId ? { ...it, unread: !nextRead } : it,
        ),
      );
      if (nextRead) {
        setExpandedReadWsIds((prev) => prev.filter((id) => id !== item.workspaceId));
      }
      try {
        await markReadRpc({
          workspaceId: item.workspaceId,
          read: nextRead,
          markerAt: nextRead ? item.updatedAt ?? new Date().toISOString() : null,
        });
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error));
      } finally {
        await finishReadWrite();
      }
    },
    [markReadRpc, finishReadWrite, showToast],
  );

  const handleMarkAllRead = useCallback(async () => {
    const unread = inboxItems.filter((i) => i.unread && !i.questionCards?.length);
    if (unread.length === 0) return;
    readWrites.current++;
    setInboxItems((prev) => prev.map((it) => it.questionCards?.length ? it : { ...it, unread: false }));
    setExpandedReadWsIds([]);
    const results = await Promise.allSettled(
      unread.map((it) =>
        markReadRpc({
          workspaceId: it.workspaceId,
          read: true,
          markerAt: it.updatedAt ?? new Date().toISOString(),
        }),
      ),
    );
    await finishReadWrite();
    showToast(results.some(r => r.status === "rejected") ? "部分消息未能标为已读" : "已全部折叠为已读");
  }, [inboxItems, markReadRpc, finishReadWrite, showToast]);

  const handleClearRead = useCallback(async () => {
    if (readIds.length === 0) return;
    try {
      const { clearedCount } = await clearReadRpc({ workspaceIds: readIds });
      setExpandedReadWsIds([]);
      showToast(`已清空 ${clearedCount} 条已读记录`);
      await refreshFeed(true);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e));
    }
  }, [clearReadRpc, readIds, refreshFeed, showToast]);

  const handleRedirectToSecretary = useCallback(
    async (text: string, redirect = true) => {
      if (sending) return;
      setSending(true);
      try {
        await sendMessageRpc({ message: text, forceSecretary: true, isRedirect: true });
        showToast(redirect ? "已改发给 ✦ 秘书" : "已发给 ✦ 秘书");
        await refreshFeed(true);
        setTimeout(() => scrollFeedToEnd(true), 80);
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
        if (!redirect) throw e;
      } finally {
        setSending(false);
      }
    },
    [refreshFeed, scrollFeedToEnd, sendMessageRpc, sending, showToast],
  );

  const handleRedirectToLeader = useCallback(
    async (text: string, target: SecretaryInboxItem, redirect = true) => {
      if (sending || !target.agentId) return;
      setSending(true);
      try {
        await sendMessageRpc({
          message: text,
          explicitTarget: {
            workspaceId: target.workspaceId,
            agentId: target.agentId,
            workspaceTitle: target.workspaceTitle,
          },
          isRedirect: true,
        });
        setExpandedReadWsIds((prev) => prev.filter((id) => id !== target.workspaceId));
        showToast(`${redirect ? "已改发" : "已发"}给「${target.workspaceTitle}」Leader`);
        await refreshFeed(true);
        setTimeout(() => scrollFeedToEnd(true), 80);
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
        if (!redirect) throw e;
      } finally {
        setSending(false);
      }
    },
    [refreshFeed, scrollFeedToEnd, sendMessageRpc, sending, showToast],
  );

  const handleInlineSend = useCallback(async (text: string, target?: SecretaryInboxItem) => {
    const message = text.trim();
    if (!message || message.length > 32_000) {
      const error = new Error(message ? "回复过长，请缩短后重试。" : "回复不能为空。");
      showToast(error.message);
      throw error;
    }
    if (sending || inlineSendInFlight.current || (target && !target.agentId)) {
      throw new Error("暂时无法发送，请稍后重试。");
    }
    inlineSendInFlight.current = true;
    try {
      if (target) await handleRedirectToLeader(message, target, false);
      else await handleRedirectToSecretary(message, false);
    } finally {
      inlineSendInFlight.current = false;
    }
  }, [handleRedirectToLeader, handleRedirectToSecretary, sending, showToast]);

  const runOptimisticSend = useCallback(
    async (entry: OptimisticSendEntry) => {
      try {
        const res = await sendMessageRpc({
          message: entry.rawText,
          images:
            entry.images.length > 0
              ? entry.images.map((img) => ({ data: img.data, mimeType: img.mimeType }))
              : undefined,
          explicitTarget: entry.explicitTarget,
        });

        setOptimisticSends((prev) =>
          prev.map((item) => (item.id === entry.id ? settleOptimisticSendEntry(item, res) : item)),
        );

        if (res.routedTo === "leader" && res.targetWorkspaceId) {
          const targetId = res.targetWorkspaceId;
          setExpandedReadWsIds((prev) => prev.filter((id) => id !== targetId));
        }

        await refreshFeed(true);
        setTimeout(() => scrollFeedToEnd(true), 80);
      } catch (e) {
        const errMsg = e instanceof Error ? e.message : String(e);
        setOptimisticSends((prev) =>
          prev.map((item) => (item.id === entry.id ? failOptimisticSendEntry(item, errMsg) : item)),
        );
        showToast(errMsg);
      }
    },
    [refreshFeed, scrollFeedToEnd, sendMessageRpc, showToast],
  );

  const handleSend = useCallback(async () => {
    if (targetUnavailable || pendingNavigation.current) return;
    const clean = composerText.trim();
    const imagesSnapshot = [...pastedImages];
    const hasImages = imagesSnapshot.length > 0;
    if (!clean && !hasImages) return;

    const id = `opt-${Date.now()}-${++optimisticSeqRef.current}`;
    const entry = createOptimisticSendEntry({
      id,
      createdAt: new Date().toISOString(),
      rawText: clean,
      images: imagesSnapshot,
      explicitTarget: quoteTarget,
    });

    // 0ms optimistic UI: clear composer and append bubble immediately BEFORE awaiting RPC
    draftGeneration.current++;
    setRestoredSecretary(false);
    setComposerText("");
    setPastedImages([]);
    setReplyTargetState((prev) => afterSend(prev));
    setOptimisticSends((prev) => [...prev, entry]);
    setTimeout(() => scrollFeedToEnd(true), 16);

    await runOptimisticSend(entry);
  }, [composerText, pastedImages, quoteTarget, runOptimisticSend, scrollFeedToEnd, targetUnavailable]);

  const handleRetryOptimisticSend = useCallback(
    async (entry: OptimisticSendEntry) => {
      const mode = determinePendingMode({ explicitTarget: entry.explicitTarget });
      const retrying: OptimisticSendEntry = {
        ...entry,
        phase: {
          kind: "pending",
          mode,
          targetTitle: entry.explicitTarget?.workspaceTitle ?? null,
        },
      };
      setOptimisticSends((prev) =>
        prev.map((item) => (item.id === entry.id ? retrying : item)),
      );
      await runOptimisticSend(retrying);
    },
    [runOptimisticSend],
  );

  const handleRestoreOptimisticDraft = useCallback((entry: OptimisticSendEntry) => {
    setOptimisticSends((prev) => prev.filter((item) => item.id !== entry.id));
    const workspaceId = entry.explicitTarget?.workspaceId ?? null;
    const draft = drafts.switchTo(workspaceId);
    loadDraft({
      workspaceId,
      text: [draft.text, entry.rawText].filter(Boolean).join("\n"),
      images: [...draft.images, ...entry.images],
    });
  }, [drafts, loadDraft]);

  const handleSelectSecretaryModel = useCallback(
    async (selection: {
      provider: string;
      model?: string | null;
      modeId?: string | null;
      thinkingOptionId?: string | null;
      profileName?: string | null;
    }) => {
      if (savingModel) return;
      setSavingModel(true);
      try {
        const res = await updateModelRpc({
          provider: selection.provider,
          model: selection.model ?? null,
          modeId: selection.modeId ?? null,
          thinkingOptionId: selection.thinkingOptionId ?? null,
          profileName: selection.profileName ?? null,
        });
        setCurrentModel(res.current);
        setOpenComposerPopover(null);
        setModelSearch("");
        const label =
          res.current.profileName ||
          (res.current.model ? `${res.current.provider}/${res.current.model}` : res.current.provider);
        showToast(
          res.recreated
            ? `秘书已切换至 ${label}（新会话已就绪）`
            : `秘书模型已切换至 ${label}`,
        );
        focusComposer();
        void refreshFeed(true);
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
      } finally {
        setSavingModel(false);
      }
    },
    [focusComposer, refreshFeed, savingModel, showToast, updateModelRpc],
  );

  const handleHandoffSecretarySession = useCallback(async () => {
    if (handoffing || savingModel) return;
    setHandoffing(true);
    try {
      const res = await handoffSessionRpc({});
      setOpenComposerPopover(null);
      await refreshFeed(true);
      showToast(`✦ 已压缩交接至新会话（v${res.promptVersion}）`);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e));
    } finally {
      setHandoffing(false);
    }
  }, [handoffSessionRpc, handoffing, refreshFeed, savingModel, showToast]);


  const closeAgenda = () => {
    if (singlePane) setMobileAgendaOpen(false);
    else setLeftAgendaOpen(false);
  };
  const selectLeftTab = async (tab: typeof leftTab) => {
    if (leftTab === tab) return;
    if (leftTab === "todo" && !((await todoDocRef.current?.flush()) ?? true)) return;
    if (leftTab === "notes" && !((await memoLibrary.current?.close()) ?? true)) return;
    setLeftTab(tab);
  };
  const plansVisible = leftTab === "todo" && showLeftAgenda && !lightbox && !memoryOpen && (!isDock || dockVisible);
  const compactTabs = (singlePane ? screenWidth : paneWidths.left) < 260;
  const agendaPanel = (
    <View
      testID="secretary-agenda-pane"
      style={[
        singlePane
          ? styles.fullWidthPane
          : [styles.leftAgendaPane, { width: paneWidths.left }],
        { backgroundColor: theme.colors.surface0, borderRightColor: theme.colors.border },
        !showLeftAgenda && styles.hiddenPane,
      ]}
    >
      <View style={[styles.leftAgendaHeader, { borderBottomColor: theme.colors.border }]}>
        <View accessibilityRole="tablist" style={styles.leftAgendaTitleRow}>
          {([
            { tab: "todo", label: "待办与计划", count: todoOpenCount },
            { tab: "notes", label: "随记", count: memoDocs?.length ?? 0 },
          ] as const).map(({ tab, label, count }) => {
            const selected = leftTab === tab;
            return (
              <Pressable
                key={tab}
                testID={`secretary-${tab}-tab`}
                accessibilityRole="tab"
                accessibilityLabel={label}
                accessibilityState={{ selected }}
                aria-selected={selected}
                onPress={() => void selectLeftTab(tab)}
                style={[
                  styles.agendaTab,
                  compactTabs && { paddingHorizontal: 4 },
                  { backgroundColor: selected ? theme.colors.surface2 : "transparent" },
                ]}
              >
                <Text style={[
                  styles.leftAgendaHeading,
                  {
                    color: selected ? theme.colors.foreground : theme.colors.foregroundMuted,
                    fontWeight: selected ? "600" : "400",
                  },
                ]}>
                  {label}
                </Text>
                {!compactTabs && count > 0 ? (
                  <Text style={[styles.leftAgendaCountText, { color: theme.colors.foregroundMuted }]}>
                    {count > 99 ? "99+" : count}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>
        <View style={styles.agendaHeaderActions}>
          {singlePane && <Pressable testID="secretary-agenda-memory" accessibilityRole="button" accessibilityLabel="秘书记忆"
            onPress={() => setMemoryOpen(true)} style={{ padding: 5 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>记忆</Text>
          </Pressable>}
          <Pressable
            testID={singlePane ? "secretary-back-to-chat" : "secretary-close-agenda"}
            accessibilityRole="button"
            accessibilityLabel={singlePane ? "返回会话" : "收起待办与计划"}
            onPress={closeAgenda}
            hitSlop={8}
          >
            <Text style={[styles.leftAgendaHeading, { color: theme.colors.foregroundMuted }]}>
              {singlePane ? "‹ 会话" : "×"}
            </Text>
          </Pressable>
        </View>
      </View>

      <View style={[styles.memoLibrarySlot, leftTab !== "todo" && styles.hiddenPane]}>
        <TodoDocView
          ref={todoDocRef}
          theme={theme}
          onOpenCountChange={setTodoOpenCount}
          onOpenCopyInNotes={(copy) => {
            setLeftTab("notes");
            memoLibrary.current?.open(copy.id);
          }}
          onPreviewImage={openLightbox}
        />
      </View>
      {plansVisible ? (
        <View testID="secretary-work-plans" style={[styles.plansSection, { borderTopColor: theme.colors.border }]}>
          <Text accessibilityRole="header" style={[styles.plansHeading, { color: theme.colors.foreground }]}>工作计划</Text>
          <SecretaryPlansPanel theme={theme} />
        </View>
      ) : null}
      <View style={[styles.memoLibrarySlot, leftTab !== "notes" && styles.hiddenPane]}>
        <MemoLibraryView
          ref={memoLibrary}
          theme={theme}
          onDocumentsChange={setMemoDocs}
          onEditingChange={setMemoEditing}
          onPreviewImage={openLightbox}
        />
      </View>
    </View>
  );

  const historyActions = readCount > 0 ? (
    <>
      <Pressable accessibilityRole="button" onPress={() => setShowProcessed(value => !value)} style={styles.flatToggleBtn}>
        <Text style={[styles.flatToggleText, { color: theme.colors.foregroundMuted }]}>
          {showProcessed ? "隐藏已读" : "查看已读"}
        </Text>
      </Pressable>
      {showProcessed ? (
        <Pressable accessibilityRole="button" onPress={() => void handleClearRead()} style={styles.flatToggleBtn}>
          <Text style={[styles.flatToggleText, { color: theme.colors.foregroundMuted }]}>清空已读</Text>
        </Pressable>
      ) : null}
    </>
  ) : null;
  const currentLeaderCardIndex = focusedFeedCardId ? leaderCardIds.indexOf(focusedFeedCardId) : -1;
  const leaderCardData = (workspaceId: string) => Platform.OS === "web" ? {
    dataSet: {
      leaderCardWs: workspaceId,
      leaderCardHighlighted: highlightedLeaderId === workspaceId ? "true" : "false",
    },
  } : {};
  const leaderCardHighlight = (workspaceId: string, expanded = false) => highlightedLeaderId === workspaceId ? (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.leaderCardHighlight,
        expanded && styles.expandedLeaderCardHighlight,
        { borderColor: theme.colors.statusSuccess, opacity: highlightOpacity },
      ]}
    />
  ) : null;

  return (
    <View
      onLayout={({ nativeEvent }) => {
        setScreenWidth(nativeEvent.layout.width);
      }}
      style={[styles.screenRoot, { backgroundColor: theme.colors.surface0 }]}
    >
      {/* Toast notification only when needed — zero full-width stacked header bars! */}

      {toast ? (
        <View
          style={[
            styles.toastBar,
            { backgroundColor: theme.colors.surface2, borderBottomColor: theme.colors.border },
          ]}
        >
          <View style={styles.centeredColumn}>
            <Text style={[styles.toastText, { color: theme.colors.statusSuccess }]}>✓ {toast}</Text>
          </View>
        </View>
      ) : null}

      <View style={styles.splitBody}>
        {agendaPanel}
        <View
          testID="secretary-chat-pane"
          style={[styles.feedContainer, !chatVisible && styles.hiddenPane]}
        >
          <SecretaryDockToolbar
            theme={theme}
            agendaOpen={showLeftAgenda}
            onToggleAgenda={showLeftAgenda ? closeAgenda : showAgenda}
            onOpenRoom={onOpenRoom}
            todoOpenCount={todoOpenCount}
            unreadCount={unreadCount}
            onScrollToUnread={() => scrollFeedToEnd(true)}
            historyActions={historyActions}
            onOpenMemory={() => setMemoryOpen(true)}
            shortcutHint={
              dockShortcutsBlocked || leaderCardIds.length === 0
                ? null
                : currentLeaderCardIndex >= 0
                  ? `${currentLeaderCardIndex + 1}/${leaderCardIds.length} · ⌥↑↓ 上一条/下一条 Leader`
                  : "⌥↑↓ 上一条/下一条 Leader"
            }
          />

          <ScrollView
            ref={feedScrollRef}
            testID="secretary-chat-scroll"
            onLayout={event => setViewportHeight(event.nativeEvent.layout.height)}
            onContentSizeChange={setContentSize}
            onScroll={handleFeedScroll}
            onScrollBeginDrag={handleFeedScrollBeginDrag}
            scrollEventThrottle={16}
            style={[
              styles.fullScroll,
              {
                WebkitOverflowScrolling: "touch",
                // The nested feed owns vertical scroll, but must leave horizontal panning
                // available to the native pager when a gesture starts inside the feed.
                overscrollBehaviorY: "contain",
                // Reordering a Leader must not let browser anchoring impersonate user scrolling.
                overflowAnchor: "none",
                touchAction: "auto",
                overscrollBehaviorX: "auto",
              } as never,
            ]}
            contentContainerStyle={styles.scrollContentCenter}
            keyboardShouldPersistTaps="handled"
          >
            <View style={styles.centeredColumn} onLayout={({ nativeEvent }) => setColumnLayout(nativeEvent.layout.y)}>
              {loadingFeed && mergedFeed.length === 0 ? (
                <View style={styles.emptyCenter}>
                  <ActivityIndicator color={theme.colors.accent} />
                </View>
              ) : mergedFeed.length === 0 ? (
                <View style={styles.emptyCenter}>
                  <Text style={[styles.emptyTitle, { color: theme.colors.foreground }]}>
                    {readCount > 0 ? "✓ 未读通知已清零" : "✦ 秘书已就绪"}
                  </Text>
                  <Text style={[styles.emptyDesc, { color: theme.colors.foregroundMuted }]}>
                    {runningRosterCount > 0
                      ? `后台有 ${runningRosterCount} 个 Leader 正在推进中。你可以长期留在这里，直接在下方问秘书全局进度、记待办，或等各路 Leader 汇报自动汇聚过来。`
                      : "你可以把这里当作日常总控主屏：直接在下方跟秘书聊全局进度、记待办、派新任务；有 Leader 汇报时会自动汇聚到这里。"}
                  </Text>
                </View>
              ) : (
                mergedFeed.map((entry) => {
                  if (entry.type === "optimistic") {
                    const opt = entry.entry;
                    const phase = opt.phase;
                    return (
                      <View key={entry.key} style={styles.userTurnWrap} testID="optimistic-user-turn">
                        <View
                          style={[
                            styles.userBubble,
                            {
                              backgroundColor: theme.colors.surface2,
                              borderColor: theme.colors.border,
                            },
                          ]}
                        >
                          {opt.images.length > 0 ? (
                            <View style={styles.optimisticThumbRow}>
                              {opt.images.map((img) => (
                                <Image
                                  key={img.id}
                                  source={{ uri: img.dataUrl }}
                                  style={[styles.optimisticThumb, { borderColor: theme.colors.border }]}
                                />
                              ))}
                            </View>
                          ) : null}
                          <Text style={[styles.userBubbleText, { color: theme.colors.foreground }]}>
                            {opt.displayText}
                          </Text>
                        </View>

                        <View style={styles.receiptMetaRow}>
                          {phase.kind === "pending" ? (
                            <View
                              testID="route-pill-pending"
                              style={[
                                styles.routePill,
                                {
                                  backgroundColor: routePills.bg,
                                  borderColor: routePills.border,
                                },
                              ]}
                            >
                              <RoutePulseDot color={routePills.pendingDot} />
                              <Text style={[styles.routePillMutedText, { color: routePills.mutedText }]}>
                                {getPendingStatusLabel(phase)}
                              </Text>
                            </View>
                          ) : phase.kind === "failed" ? (
                            <>
                              <View
                                testID="route-pill-failed"
                                style={[
                                  styles.routePill,
                                  {
                                    backgroundColor: routePills.errorBg,
                                    borderColor: routePills.errorBorder,
                                  },
                                ]}
                              >
                                <Text
                                  style={[styles.routePillText, { color: routePills.errorText }]}
                                  numberOfLines={1}
                                >
                                  ✕ 发送失败：{phase.error}
                                </Text>
                              </View>
                              <Pressable
                                accessibilityRole="button"
                                testID="route-retry-btn"
                                onPress={() => void handleRetryOptimisticSend(opt)}
                                hitSlop={4}
                              >
                                <Text style={[styles.redirectLink, { color: theme.colors.accent }]}>
                                  重发
                                </Text>
                              </Pressable>
                              <Pressable
                                accessibilityRole="button"
                                testID="route-restore-btn"
                                onPress={() => handleRestoreOptimisticDraft(opt)}
                                hitSlop={4}
                              >
                                <Text style={[styles.redirectLink, { color: theme.colors.foregroundMuted }]}>
                                  收回编辑框
                                </Text>
                              </Pressable>
                            </>
                          ) : phase.routedTo === "leader" ? (
                            <>
                              <Pressable
                                accessibilityRole="button"
                                testID="route-pill-leader"
                                onPress={() => openWorkspaceById(phase.targetWorkspaceId)}
                                style={({ pressed }) => [
                                  styles.routePill,
                                  {
                                    backgroundColor: routePills.bg,
                                    borderColor: routePills.border,
                                    opacity: pressed ? 0.8 : 1,
                                  },
                                ]}
                              >
                                <Text style={[styles.routePillText, { color: routePills.strongText }]}>
                                  <Text style={{ color: routePills.arrow }}>↗ </Text>
                                  <Text style={[styles.routePillMutedText, { color: routePills.mutedText }]}>
                                    {phase.via === "quote" ? "直发" : "已转给"}
                                  </Text>
                                  {`「${phase.targetTitle ?? "Leader"}」`}
                                </Text>
                              </Pressable>
                              <Text style={[styles.receiptMeta, { color: theme.colors.foregroundMuted }]}>
                                {phase.via === "jev"
                                  ? `Jev${
                                      phase.confidence != null
                                        ? ` ${Math.round(phase.confidence * 100)}%`
                                        : ""
                                    }${phase.latencyMs != null ? ` · ${phase.latencyMs}ms` : ""}`
                                  : "引用直发"}
                                {opt.createdAt ? ` · ${formatShortTime(opt.createdAt)}` : ""}
                              </Text>
                              {phase.via === "jev" ? (
                                <Pressable
                                  disabled={sending}
                                  onPress={() => void handleRedirectToSecretary(opt.rawText || opt.displayText)}
                                  hitSlop={4}
                                >
                                  <Text style={[styles.redirectLink, { color: theme.colors.foregroundMuted }]}>
                                    改发给秘书
                                  </Text>
                                </Pressable>
                              ) : null}
                            </>
                          ) : (
                            <>
                              <View
                                testID="route-pill-secretary"
                                style={[
                                  styles.routePill,
                                  {
                                    backgroundColor: routePills.bg,
                                    borderColor: routePills.border,
                                  },
                                ]}
                              >
                                <Text style={[styles.routePillMutedText, { color: routePills.mutedText }]}>
                                  ✦ 发给{" "}
                                  <Text style={[styles.routePillText, { color: routePills.strongText }]}>
                                    秘书
                                  </Text>
                                </Text>
                              </View>
                              <Text style={[styles.receiptMeta, { color: theme.colors.foregroundMuted }]}>
                                {phase.via === "jev" && phase.latencyMs != null
                                  ? `Jev · ${phase.latencyMs}ms · `
                                  : ""}
                                {opt.createdAt ? formatShortTime(opt.createdAt) : ""}
                              </Text>
                              {latestReplyableLeader ? (
                                <Pressable
                                  disabled={sending}
                                  onPress={() =>
                                    void handleRedirectToLeader(
                                      opt.rawText || opt.displayText,
                                      latestReplyableLeader,
                                    )
                                  }
                                  hitSlop={4}
                                >
                                  <Text style={[styles.redirectLink, { color: theme.colors.foregroundMuted }]}>
                                    改发给「{latestReplyableLeader.workspaceTitle}」
                                  </Text>
                                </Pressable>
                              ) : null}
                            </>
                          )}
                        </View>
                      </View>
                    );
                  }

                  if (entry.type === "receipt") {
                    const r = entry.receipt;
                    return (
                      <View key={entry.key} style={styles.userTurnWrap}>
                        <View
                          style={[
                            styles.userBubble,
                            {
                              backgroundColor: theme.colors.surface2,
                              borderColor: theme.colors.border,
                            },
                          ]}
                        >
                          <Text style={[styles.userBubbleText, { color: theme.colors.foreground }]}>
                            {r.text}
                          </Text>
                        </View>
                        <View style={styles.receiptMetaRow}>
                          <Pressable
                            accessibilityRole="button"
                            testID="route-pill-leader"
                            onPress={() => openWorkspaceById(r.targetWorkspaceId)}
                            style={({ pressed }) => [
                              styles.routePill,
                              {
                                backgroundColor: routePills.bg,
                                borderColor: routePills.border,
                                opacity: pressed ? 0.8 : 1,
                              },
                            ]}
                          >
                            <Text style={[styles.routePillText, { color: routePills.strongText }]}>
                              <Text style={{ color: routePills.arrow }}>↗ </Text>
                              <Text style={[styles.routePillMutedText, { color: routePills.mutedText }]}>
                                {r.via === "jev" ? "已转给" : "直发"}
                              </Text>
                              {`「${r.targetTitle}」`}
                            </Text>
                          </Pressable>
                          <Text style={[styles.receiptMeta, { color: theme.colors.foregroundMuted }]}>
                            {r.via === "jev"
                              ? `Jev${
                                  r.confidence != null ? ` ${Math.round(r.confidence * 100)}%` : ""
                                }${r.latencyMs != null ? ` · ${r.latencyMs}ms` : ""}`
                              : "引用直发"}
                            {r.createdAt ? ` · ${formatShortTime(r.createdAt)}` : ""}
                          </Text>
                          {r.via === "jev" ? (
                            <Pressable
                              disabled={sending}
                              onPress={() => void handleRedirectToSecretary(r.text)}
                              hitSlop={4}
                            >
                              <Text style={[styles.redirectLink, { color: theme.colors.foregroundMuted }]}>
                                改发给秘书
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>
                      </View>
                    );
                  }

                  if (entry.type === "secretary") {
                    const msg = entry.message;
                    if (msg.role === "user") {
                      return (
                        <View key={entry.key} style={styles.userTurnWrap}>
                          <View
                            style={[
                              styles.userBubble,
                              {
                                backgroundColor: theme.colors.surface2,
                                borderColor: theme.colors.border,
                              },
                            ]}
                          >
                            <Text style={[styles.userBubbleText, { color: theme.colors.foreground }]}>
                              {msg.text}
                            </Text>
                          </View>
                          <View style={styles.receiptMetaRow}>
                            <View
                              testID="route-pill-secretary"
                              style={[
                                styles.routePill,
                                {
                                  backgroundColor: routePills.bg,
                                  borderColor: routePills.border,
                                },
                              ]}
                            >
                              <Text style={[styles.routePillMutedText, { color: routePills.mutedText }]}>
                                ✦ 发给{" "}
                                <Text style={[styles.routePillText, { color: routePills.strongText }]}>
                                  秘书
                                </Text>
                              </Text>
                            </View>
                            {msg.timestamp ? (
                              <Text style={[styles.receiptMeta, { color: theme.colors.foregroundMuted }]}>
                                {formatShortTime(msg.timestamp)}
                              </Text>
                            ) : null}
                            {latestReplyableLeader ? (
                              <Pressable
                                disabled={sending}
                                onPress={() =>
                                  void handleRedirectToLeader(msg.text, latestReplyableLeader)
                                }
                                hitSlop={4}
                              >
                                <Text style={[styles.redirectLink, { color: theme.colors.foregroundMuted }]}>
                                  改发给「{latestReplyableLeader.workspaceTitle}」
                                </Text>
                              </Pressable>
                            ) : null}
                          </View>
                        </View>
                      );
                    }
                    return (
                      <View key={entry.key} style={styles.feedMessageBlock} testID="secretary-flow-message">
                        <View style={styles.msgSenderRow}>
                          <View style={styles.msgSenderLeft}>
                            <View
                              style={[
                                styles.avatarDot,
                                {
                                  backgroundColor: SECRETARY_MARK_BACKGROUND,
                                  borderColor: SECRETARY_MARK_BACKGROUND,
                                },
                              ]}
                            >
                              <Text style={[styles.avatarChar, { color: SECRETARY_MARK_FOREGROUND }]}>
                                ✦
                              </Text>
                            </View>
                            <Text style={[styles.senderName, { color: theme.colors.foreground }]}>
                              秘书
                            </Text>
                            {msg.timestamp ? (
                              <Text style={[styles.senderMeta, { color: theme.colors.foregroundMuted }]}>
                                {formatShortTime(msg.timestamp)}
                              </Text>
                            ) : null}
                          </View>
                        </View>
                        <View style={styles.secretaryMessageBody}>
                          <ChatRichText
                            text={msg.text}
                            agentId={secretaryAgentId}
                            theme={theme}
                            onSend={sending ? undefined : handleInlineSend}
                          />
                        </View>
                      </View>
                    );
                  }

                  // Leader notification block
                  const item = entry.item;
                  const meta = inboxKindMeta(item.kind, theme, leaderSlate);
                  const canReview = item.kind === "pending_review" || !!item.plan || reviewWorkspaces.has(item.workspaceId);
                  const reviewing = reviewWorkspaceId === item.workspaceId;
                  const isQuotingThis = replyTargetState.mode === "leader_pinned" && replyTargetState.pinnedWorkspaceId === item.workspaceId;
                  const timeStr = formatShortTime(item.updatedAt);
                  const hasQuestions = !!item.questionCards?.length;
                  const isCollapsedRead = !pendingIds.has(item.workspaceId) && !expandedReadSet.has(item.workspaceId);
                  const leaderReply = item.lastLeaderMessage?.trim() ? item.lastLeaderMessage : null;

                  if (isCollapsedRead) {
                    const oneLinePreview = (leaderReply ?? "")
                      .replace(/```[\s\S]*?```/g, "[卡片]")
                      .replace(/\s+/g, " ")
                      .trim();

                    return (
                      <View
                        key={entry.key}
                        {...leaderCardData(item.workspaceId)}
                        onLayout={({ nativeEvent: { layout } }) => setCardLayout(item.workspaceId, layout.y, layout.height)}
                        style={[
                          styles.collapsedReadRow,
                          {
                            backgroundColor: theme.colors.surface1,
                            borderColor: theme.colors.border,
                          },
                        ]}
                      >
                        <Pressable
                          onPress={() =>
                            setExpandedReadWsIds((prev) => [...prev, item.workspaceId])
                          }
                          style={styles.collapsedReadMain}
                        >
                          <Text style={[styles.collapsedCheck, { color: theme.colors.statusSuccess }]}>
                            ✓
                          </Text>
                          <Text
                            numberOfLines={1}
                            style={[styles.collapsedTitle, { color: theme.colors.foreground }]}
                          >
                            {item.workspaceTitle}
                          </Text>
                          <Text style={[styles.collapsedMeta, { color: theme.colors.foregroundMuted }]}>
                            已读{timeStr ? ` · ${timeStr}` : ""}
                          </Text>
                          {oneLinePreview ? (
                            <Text
                              numberOfLines={1}
                              style={[styles.collapsedSnippet, { color: theme.colors.foregroundMuted }]}
                            >
                              {oneLinePreview}
                            </Text>
                          ) : null}
                        </Pressable>

                        <View style={styles.msgSenderActions}>
                          <Pressable
                            onPress={() =>
                              setExpandedReadWsIds((prev) => [...prev, item.workspaceId])
                            }
                            style={[styles.inlineActionBtn, { borderColor: theme.colors.border }]}
                          >
                            <Text
                              style={[
                                styles.inlineActionText,
                                { color: theme.colors.foregroundMuted },
                              ]}
                            >
                              展开
                            </Text>
                          </Pressable>
                          <Pressable
                            onPress={() => openWorkspaceById(item.workspaceId)}
                            style={[styles.inlineActionBtn, { borderColor: theme.colors.border }]}
                          >
                            <Text style={[styles.inlineActionText, { color: theme.colors.accent }]}>
                              原现场 →
                            </Text>
                          </Pressable>
                        </View>
                        {leaderCardHighlight(item.workspaceId)}
                      </View>
                    );
                  }

                  return (
                    <View
                      key={entry.key}
                      {...leaderCardData(item.workspaceId)}
                      onLayout={({ nativeEvent: { layout } }) => setCardLayout(item.workspaceId, layout.y, layout.height)}
                      style={[
                        styles.leaderMessageCard,
                        !item.unread && !hasQuestions && styles.feedMessageRead,
                        {
                          backgroundColor: theme.colors.surface0,
                          borderColor: isQuotingThis ? theme.colors.accent : theme.colors.border,
                          borderLeftColor: isQuotingThis ? theme.colors.accent : leaderSlate.rail,
                        },
                      ]}
                    >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`打开工作区 ${item.workspaceTitle}`}
                        onPress={() => openWorkspaceById(item.workspaceId)}
                        testID="secretary-leader-header"
                        style={[
                          styles.leaderHeader,
                          { backgroundColor: leaderSlate.header, borderBottomColor: leaderSlate.border },
                        ]}
                      >
                        <View style={styles.leaderIdentity}>
                          <View
                            style={[
                              styles.leaderAvatar,
                              { backgroundColor: leaderSlate.mark, borderColor: leaderSlate.border },
                            ]}
                          >
                            <Text style={[styles.leaderAvatarChar, { color: leaderSlate.text }]}>
                              {item.workspaceTitle.slice(0, 1).toUpperCase()}
                            </Text>
                          </View>

                          <Text
                            numberOfLines={1}
                            style={[styles.senderName, styles.leaderName, { color: theme.colors.foreground }]}
                          >
                            {item.workspaceTitle}
                          </Text>

                          <View
                            style={[
                              styles.kindPill,
                              { borderColor: item.kind === "attention" ? leaderSlate.border : theme.colors.border },
                            ]}
                          >
                            <View
                              pointerEvents="none"
                              style={[styles.kindPillTint, { backgroundColor: meta.tint }]}
                            />
                            <Text
                              style={[
                                styles.kindPillText,
                                { color: item.kind === "attention" ? leaderSlate.text : theme.colors.foreground },
                              ]}
                            >
                              {meta.label}
                            </Text>
                          </View>

                          {timeStr ? (
                            <Text style={[styles.senderMeta, { color: theme.colors.foregroundMuted }]}>
                              {timeStr}
                            </Text>
                          ) : null}
                        </View>
                      </Pressable>
                      {item.lastUserMessage || leaderReply ? (
                        <View style={styles.leaderMessageBody}>
                          {item.lastUserMessage ? (
                            <View
                              style={[
                                styles.quoteAnchor,
                                {
                                  backgroundColor: theme.colors.surface2,
                                  borderLeftColor: theme.colors.statusSuccess,
                                },
                              ]}
                            >
                              <Text
                                numberOfLines={4}
                                style={[styles.quoteAnchorText, { color: theme.colors.foreground }]}
                              >
                                <Text style={styles.quoteAnchorLabel}>你：</Text>{item.lastUserMessage}
                              </Text>
                            </View>
                          ) : null}

                          {leaderReply ? (
                            <LeaderTurnView
                              item={item}
                              theme={theme}
                              onPreviewImage={openLightbox}
                              onLinkPress={(href) => openFilePreview(
                                href,
                                { id: item.workspaceId, directory: item.workspaceDirectory },
                                { layoutFor: resolveWorkspaceLayout, openWorkspace: openWorkspaceById },
                              )}
                              renderText={(text) => (
                                <ChatRichText
                                  text={text}
                                  agentId={item.agentId}
                                  theme={theme}
                                  onSend={item.agentId && !sending ? (reply) => handleInlineSend(reply, item) : undefined}
                                />
                              )}
                            />
                          ) : null}
                        </View>
                      ) : null}

                      {item.questionCards?.map(card => (
                        <SecretaryQuestionCard
                          key={JSON.stringify([card.agentId, card.requestId, card.version])}
                          card={card}
                          theme={theme}
                          onRespond={async (answers) => {
                            try {
                              await respondQuestion({
                                workspaceId: item.workspaceId, agentId: card.agentId,
                                requestId: card.requestId, version: card.version, answers,
                              });
                            } finally {
                              await refreshFeed(true);
                            }
                          }}
                        />
                      ))}

                      {/* Load the read-only map only while its report is expanded. */}
                      {reviewing ? (
                        <TaskRouteView
                          embedded
                          workspaceId={item.workspaceId}
                          theme={theme}
                        />
                      ) : null}
                      <View
                        testID="secretary-leader-footer"
                        style={[styles.leaderFooter, { borderTopColor: leaderSlate.border }]}
                      >
                        {item.planProgress ? (
                          <Text style={[styles.senderMeta, styles.leaderFooterProgress, { color: theme.colors.foregroundMuted }]}>
                            {item.planProgress}
                          </Text>
                        ) : null}

                        {canReview || reviewing ? (
                          <Pressable
                            testID="secretary-review-toggle"
                            accessibilityRole="button"
                            accessibilityState={{ expanded: reviewing }}
                            onPress={() => setReviewWorkspaceId(reviewing ? null : item.workspaceId)}
                            style={[styles.inlineActionBtn, { borderColor: theme.colors.border }]}
                          >
                            <Text style={[styles.inlineActionText, { color: theme.colors.accent }]}>
                              {reviewing ? "收起报告" : "验收报告"}
                            </Text>
                          </Pressable>
                        ) : null}

                        {!pendingIds.has(item.workspaceId) ? (
                          <Pressable
                            accessibilityRole="button"
                            onPress={() =>
                              setExpandedReadWsIds((prev) =>
                                prev.filter((id) => id !== item.workspaceId),
                              )
                            }
                            style={[styles.inlineActionBtn, { borderColor: theme.colors.border }]}
                          >
                            <Text
                              style={[
                                styles.inlineActionText,
                                { color: theme.colors.foregroundMuted },
                              ]}
                            >
                              收起
                            </Text>
                          </Pressable>
                        ) : null}

                        {!hasQuestions || leaderReply ? (
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => void handleToggleRead(item)}
                            style={[styles.inlineActionBtn, { borderColor: theme.colors.border }]}
                          >
                            <Text
                              style={[
                                styles.inlineActionText,
                                { color: theme.colors.foregroundMuted },
                              ]}
                            >
                              {item.unread ? "已读" : "标未读"}
                            </Text>
                          </Pressable>
                        ) : null}

                        <Pressable
                          accessibilityRole="button"
                          onPress={() => openWorkspaceById(item.workspaceId)}
                          style={styles.leaderSourceAction}
                        >
                          <Text style={[styles.inlineActionText, { color: leaderSlate.text }]}>
                            原现场 →
                          </Text>
                        </Pressable>
                      </View>
                      {leaderCardHighlight(item.workspaceId, true)}
                    </View>
                  );
                })
              )}

              {secretaryStatus === "running" ? (
                <View style={styles.thinkingRow}>
                  <ActivityIndicator size="small" color={theme.colors.accent} />
                  <Text style={[styles.thinkingText, { color: theme.colors.foregroundMuted }]}>
                    ✦ 秘书 · {secretaryActivityLabel || "正在思考回复…"}
                  </Text>
                </View>
              ) : null}
            </View>
          </ScrollView>

          {/* Native Paseo-style Floating Bottom Composer */}
          <View style={styles.nativeComposerOuter}>
            <View style={[styles.centeredColumn, styles.nativeComposerAnchor]}>
              {(() => {
                const activeProviderObj =
                  modelProviders.find((p) => p.id === currentModel?.provider) ?? null;
                const activeModelObj =
                  activeProviderObj?.models.find((m) => m.id === currentModel?.model) ?? null;
                const thinkingOptions = activeModelObj?.thinkingOptions ?? [];
                const modeOptions = activeProviderObj?.modes ?? [];
                const activeThinkingLabel =
                  thinkingOptions.find((t) => t.id === currentModel?.thinkingOptionId)?.label ??
                  currentModel?.thinkingOptionId ??
                  null;
                const activeModeLabel =
                  modeOptions.find((m) => m.id === currentModel?.modeId)?.label ??
                  currentModel?.modeId ??
                  null;
                const activeModelDisplay = currentModel
                  ? currentModel.profileName
                    ? currentModel.profileName
                    : activeModelObj?.label || currentModel.model || currentModel.provider
                  : "选择模型";
                const composerPlaceholder = targetUnavailable ? "等待 Leader 可用后发送…" : quoteTarget
                  ? isCompact
                    ? `回复「${quoteTarget.workspaceTitle}」…`
                    : `回复「${quoteTarget.workspaceTitle}」，按 Esc 切回秘书，支持 ⌘V 粘贴图片...`
                  : isCompact
                    ? "给 ✦ 秘书发消息，@ 指定 Leader…"
                    : "给 ✦ 秘书发消息，输入 @ 指定 Leader，支持 ⌘V 粘贴图片...";
                const composerMeasureText = composerText || composerPlaceholder;

                const q = modelSearch.trim().toLowerCase();
                const filteredProfiles = modelProfiles.filter((prof) => {
                  if (!q) return true;
                  return (
                    prof.name.toLowerCase().includes(q) ||
                    prof.provider.toLowerCase().includes(q) ||
                    (prof.model ?? "").toLowerCase().includes(q)
                  );
                });
                const filteredProviders = modelProviders
                  .filter((p) => p.available)
                  .map((p) => ({
                    ...p,
                    models: p.models.filter((m) => {
                      if (!q) return true;
                      return (
                        m.label.toLowerCase().includes(q) ||
                        m.id.toLowerCase().includes(q) ||
                        p.label.toLowerCase().includes(q)
                      );
                    }),
                  }))
                  .filter((p) => p.models.length > 0 || (!q && p.available));

                return (
                  <>
                    {/* Floating Paseo-style Popover anchored above bottom-left triggers */}
                    {openComposerPopover === "model" ? (
                      <View
                        testID="secretary-model-popover"
                        style={[
                          styles.floatingPopover,
                          isCompact ? styles.compactPopoverWidth : styles.modelPopoverWidth,
                          {
                            backgroundColor: theme.colors.surface0,
                            borderColor: theme.colors.border,
                          },
                        ]}
                      >
                        {/* Search bar matching Paseo native "搜索模型..." */}
                        <View
                          style={[
                            styles.popoverSearchRow,
                            { borderBottomColor: theme.colors.border },
                          ]}
                        >
                          <Text
                            style={[
                              styles.popoverSearchIcon,
                              { color: theme.colors.foregroundMuted },
                            ]}
                          >
                            ⌕
                          </Text>
                          <TextInput
                            value={modelSearch}
                            onChangeText={setModelSearch}
                            placeholder="搜索模型..."
                            placeholderTextColor={theme.colors.foregroundMuted}
                            style={[
                              styles.popoverSearchInput,
                              { color: theme.colors.foreground },
                            ]}
                          />
                          {modelSearch ? (
                            <Pressable onPress={() => setModelSearch("")} hitSlop={6}>
                              <Text
                                style={[
                                  styles.popoverCloseText,
                                  { color: theme.colors.foregroundMuted },
                                ]}
                              >
                                ×
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>

                        {loadingModels && modelProviders.length === 0 ? (
                          <View style={styles.popoverLoadingRow}>
                            <ActivityIndicator size="small" color={theme.colors.accent} />
                            <Text
                              style={[
                                styles.popoverMutedText,
                                { color: theme.colors.foregroundMuted },
                              ]}
                            >
                              加载模型列表…
                            </Text>
                          </View>
                        ) : (
                          <ScrollView
                            style={styles.popoverScroll}
                            nestedScrollEnabled
                            showsVerticalScrollIndicator={false}
                          >
                            {filteredProfiles.length > 0 ? (
                              <View style={styles.popoverGroup}>
                                <Text
                                  style={[
                                    styles.popoverGroupHeader,
                                    { color: theme.colors.foreground },
                                  ]}
                                >
                                  智能体配置文件
                                </Text>
                                {filteredProfiles.map((prof) => {
                                  const isSelected = currentModel?.profileName === prof.name;
                                  return (
                                    <Pressable
                                      key={`prof-${prof.name}`}
                                      disabled={savingModel}
                                      onPress={() =>
                                        void handleSelectSecretaryModel({
                                          provider: prof.provider,
                                          model: prof.model,
                                          modeId: prof.modeId,
                                          thinkingOptionId: prof.thinkingOptionId,
                                          profileName: prof.name,
                                        })
                                      }
                                      style={({ pressed }) => [
                                        styles.popoverRow,
                                        {
                                          backgroundColor:
                                            isSelected || pressed
                                              ? theme.colors.surface1
                                              : "transparent",
                                        },
                                      ]}
                                    >
                                      <Text
                                        style={[
                                          styles.popoverGlyph,
                                          { color: theme.colors.foregroundMuted },
                                        ]}
                                      >
                                        ✦
                                      </Text>
                                      <View style={styles.popoverRowMain}>
                                        <Text
                                          numberOfLines={1}
                                          style={[
                                            styles.popoverRowTitle,
                                            { color: theme.colors.foreground },
                                          ]}
                                        >
                                          {prof.name}
                                        </Text>
                                        <Text
                                          numberOfLines={1}
                                          style={[
                                            styles.popoverRowSub,
                                            { color: theme.colors.foregroundMuted },
                                          ]}
                                        >
                                          {prof.model
                                            ? `${prof.provider}/${prof.model}`
                                            : prof.provider}
                                        </Text>
                                      </View>
                                      {isSelected ? (
                                        <Text
                                          style={[
                                            styles.popoverCheck,
                                            { color: theme.colors.foregroundMuted },
                                          ]}
                                        >
                                          ✓
                                        </Text>
                                      ) : null}
                                    </Pressable>
                                  );
                                })}
                              </View>
                            ) : null}

                            {filteredProviders.map((prov, pIdx) => (
                              <View
                                key={prov.id}
                                style={[
                                  styles.popoverGroup,
                                  (pIdx > 0 || filteredProfiles.length > 0)
                                    ? {
                                        borderTopWidth: 1,
                                        borderTopColor: theme.colors.border,
                                      }
                                    : null,
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.popoverGroupHeader,
                                    { color: theme.colors.foreground },
                                  ]}
                                >
                                  {prov.label}
                                </Text>
                                {prov.models.length === 0 ? (
                                  <Pressable
                                    disabled={savingModel}
                                    onPress={() =>
                                      void handleSelectSecretaryModel({
                                        provider: prov.id,
                                        model: null,
                                        profileName: null,
                                      })
                                    }
                                    style={({ pressed }) => [
                                      styles.popoverRow,
                                      {
                                        backgroundColor: pressed
                                          ? theme.colors.surface1
                                          : "transparent",
                                      },
                                    ]}
                                  >
                                    <Text
                                      style={[
                                        styles.popoverGlyph,
                                        { color: theme.colors.foregroundMuted },
                                      ]}
                                    >
                                      {prov.label.slice(0, 1).toUpperCase()}
                                    </Text>
                                    <Text
                                      style={[
                                        styles.popoverRowTitle,
                                        { color: theme.colors.foreground },
                                      ]}
                                    >
                                      默认模型
                                    </Text>
                                  </Pressable>
                                ) : (
                                  prov.models.map((m) => {
                                    const isSelected =
                                      !currentModel?.profileName &&
                                      currentModel?.provider === prov.id &&
                                      currentModel?.model === m.id;
                                    return (
                                      <Pressable
                                        key={`${prov.id}-${m.id}`}
                                        disabled={savingModel}
                                        onPress={() =>
                                          void handleSelectSecretaryModel({
                                            provider: prov.id,
                                            model: m.id,
                                            modeId:
                                              currentModel?.provider === prov.id
                                                ? currentModel?.modeId
                                                : prov.modes[0]?.id ?? null,
                                            thinkingOptionId:
                                              m.thinkingOptions.find(
                                                (t) => t.id === currentModel?.thinkingOptionId,
                                              )?.id ??
                                              m.thinkingOptions[0]?.id ??
                                              null,
                                            profileName: null,
                                          })
                                        }
                                        style={({ pressed }) => [
                                          styles.popoverRow,
                                          {
                                            backgroundColor:
                                              isSelected || pressed
                                                ? theme.colors.surface1
                                                : "transparent",
                                          },
                                        ]}
                                      >
                                        <Text
                                          style={[
                                            styles.popoverGlyph,
                                            { color: theme.colors.foregroundMuted },
                                          ]}
                                        >
                                          {prov.label.slice(0, 1).toUpperCase()}
                                        </Text>
                                        <View style={styles.popoverRowMain}>
                                          <Text
                                            numberOfLines={1}
                                            style={[
                                              styles.popoverRowTitle,
                                              { color: theme.colors.foreground },
                                            ]}
                                          >
                                            {m.label}
                                          </Text>
                                          {m.id !== m.label ? (
                                            <Text
                                              numberOfLines={1}
                                              style={[
                                                styles.popoverRowSub,
                                                { color: theme.colors.foregroundMuted },
                                              ]}
                                            >
                                              {m.id}
                                            </Text>
                                          ) : null}
                                        </View>
                                        {isSelected ? (
                                          <Text
                                            style={[
                                              styles.popoverCheck,
                                              { color: theme.colors.foregroundMuted },
                                            ]}
                                          >
                                            ✓
                                          </Text>
                                        ) : null}
                                      </Pressable>
                                    );
                                  })
                                )}
                              </View>
                            ))}
                          </ScrollView>
                        )}
                        <View
                          style={[
                            styles.popoverFooterSection,
                            { borderTopColor: theme.colors.border },
                          ]}
                        >
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="压缩并交接新会话"
                            accessibilityState={{ disabled: handoffing || savingModel, busy: handoffing }}
                            testID="secretary-handoff-btn"
                            disabled={handoffing || savingModel}
                            onPress={() => void handleHandoffSecretarySession()}
                            style={({ pressed }) => [
                              styles.popoverHandoffBtn,
                              {
                                backgroundColor: theme.colors.surface2,
                                borderColor: theme.colors.border,
                                opacity: handoffing || savingModel ? 0.65 : pressed ? 0.82 : 1,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.popoverHandoffBtnTitle,
                                { color: theme.colors.foreground },
                              ]}
                            >
                              {handoffing ? "正在压缩交接…" : "压缩并交接新会话"}
                            </Text>
                            <Text
                              style={[
                                styles.popoverHandoffBtnSub,
                                { color: theme.colors.foregroundMuted },
                              ]}
                            >
                              提炼近期对话摘要并换用最新提示词，待办/随记/长期记忆全部保留
                            </Text>
                          </Pressable>
                        </View>
                      </View>
                    ) : null}

                    {openComposerPopover === "thinking" && thinkingOptions.length > 0 ? (
                      <View
                        testID="secretary-thinking-popover"
                        style={[
                          styles.floatingPopover,
                          isCompact
                            ? [styles.compactPopoverWidth, styles.smallPopoverPadding]
                            : [styles.smallPopoverWidth, { left: 120 }],
                          {
                            backgroundColor: theme.colors.surface0,
                            borderColor: theme.colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.popoverGroupHeader,
                            { color: theme.colors.foregroundMuted, fontSize: 12 },
                          ]}
                        >
                          思考深度
                        </Text>
                        {thinkingOptions.map((opt) => {
                          const isSelected = currentModel?.thinkingOptionId === opt.id;
                          return (
                            <Pressable
                              key={opt.id}
                              disabled={savingModel}
                              onPress={() =>
                                void handleSelectSecretaryModel({
                                  provider: currentModel!.provider,
                                  model: currentModel!.model,
                                  modeId: currentModel!.modeId,
                                  thinkingOptionId: opt.id,
                                  profileName: currentModel!.profileName,
                                })
                              }
                              style={({ pressed }) => [
                                styles.popoverRow,
                                {
                                  backgroundColor:
                                    isSelected || pressed
                                      ? theme.colors.surface1
                                      : "transparent",
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.popoverRowTitle,
                                  { color: theme.colors.foreground, flex: 1 },
                                ]}
                              >
                                {opt.label}
                              </Text>
                              {isSelected ? (
                                <Text
                                  style={[
                                    styles.popoverCheck,
                                    { color: theme.colors.foregroundMuted },
                                  ]}
                                >
                                  ✓
                                </Text>
                              ) : null}
                            </Pressable>
                          );
                        })}
                      </View>
                    ) : null}

                    {openComposerPopover === "mode" && modeOptions.length > 0 ? (
                      <View
                        testID="secretary-mode-popover"
                        style={[
                          styles.floatingPopover,
                          isCompact
                            ? [styles.compactPopoverWidth, styles.smallPopoverPadding]
                            : [styles.smallPopoverWidth, { left: 210 }],
                          {
                            backgroundColor: theme.colors.surface0,
                            borderColor: theme.colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.popoverGroupHeader,
                            { color: theme.colors.foregroundMuted, fontSize: 12 },
                          ]}
                        >
                          运行模式
                        </Text>
                        {modeOptions.map((m) => {
                          const isSelected = currentModel?.modeId === m.id;
                          return (
                            <Pressable
                              key={m.id}
                              disabled={savingModel}
                              onPress={() =>
                                void handleSelectSecretaryModel({
                                  provider: currentModel!.provider,
                                  model: currentModel!.model,
                                  modeId: m.id,
                                  thinkingOptionId: currentModel!.thinkingOptionId,
                                  profileName: currentModel!.profileName,
                                })
                              }
                              style={({ pressed }) => [
                                styles.popoverRow,
                                {
                                  backgroundColor:
                                    isSelected || pressed
                                      ? theme.colors.surface1
                                      : "transparent",
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.popoverRowTitle,
                                  { color: theme.colors.foreground, flex: 1 },
                                ]}
                              >
                                {m.label}
                              </Text>
                              {isSelected ? (
                                <Text
                                  style={[
                                    styles.popoverCheck,
                                    { color: theme.colors.foregroundMuted },
                                  ]}
                                >
                                  ✓
                                </Text>
                              ) : null}
                            </Pressable>
                          );
                        })}
                      </View>
                    ) : null}

                    {/* @Mention Leader Autocomplete Popover (Paseo native floating style) */}
                    {(!isCompact || !openComposerPopover) &&
                    activeMentionMatch && filteredMentions.length > 0 ? (
                      <View
                        testID="secretary-mention-popover"
                        style={[
                          styles.floatingPopover,
                          isCompact ? styles.compactPopoverWidth : styles.modelPopoverWidth,
                          {
                            backgroundColor: theme.colors.surface0,
                            borderColor: theme.colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.popoverGroupHeader,
                            { color: theme.colors.foregroundMuted, fontSize: 12 },
                          ]}
                        >
                          @ 指定任务 Leader 直发
                        </Text>
                        <ScrollView style={styles.mentionScroll} nestedScrollEnabled>
                          {filteredMentions.map((leader, idx) => {
                            const isActive = idx === mentionIndex;
                            return (
                              <Pressable
                                key={leader.workspaceId}
                                testID={`secretary-mention-option-${leader.workspaceId}`}
                                accessibilityRole="button"
                                accessibilityState={{ selected: isActive }}
                                onPress={() => handlePickMention(leader)}
                                style={({ pressed }) => [
                                  styles.popoverRow,
                                  {
                                    backgroundColor:
                                      isActive || pressed ? theme.colors.surface1 : "transparent",
                                  },
                                ]}
                              >
                                <View
                                  style={[
                                    styles.mentionDot,
                                    {
                                      backgroundColor: leader.running
                                        ? "#2563eb"
                                        : theme.colors.border,
                                    },
                                  ]}
                                />
                                <Text
                                  numberOfLines={1}
                                  style={[
                                    styles.popoverRowTitle,
                                    { color: theme.colors.foreground, flex: 1 },
                                  ]}
                                >
                                  @{leader.workspaceTitle}
                                </Text>
                                {idx === 0 && leader.workspaceId === currentMentionWorkspaceId ? (
                                  <Text style={[styles.popoverRowSub, { color: theme.colors.foregroundMuted }]}>
                                    当前
                                  </Text>
                                ) : null}
                                {leader.running ? (
                                  <Text style={[styles.popoverRowSub, { color: "#2563eb" }]}>
                                    运行中
                                  </Text>
                                ) : null}
                              </Pressable>
                            );
                          })}
                        </ScrollView>
                      </View>
                    ) : null}

                    {/* Floating Composer Card matching Paseo's exact native geometry */}
                    <View
                      testID="secretary-composer"
                      style={[
                        styles.nativeComposerCard,
                        {
                          backgroundColor: theme.colors.surface1,
                          borderColor: composerFocused
                            ? theme.colors.foregroundMuted
                            : theme.colors.border,
                        },
                      ]}
                    >
                      {drafts.previous && !composerText && !pastedImages.length ? (
                        <Pressable accessibilityRole="button" onPress={() => {
                          loadDraft(drafts.restore());
                          focusComposer();
                        }} style={styles.flatToggleBtn}>
                          <Text style={[styles.flatToggleText, { color: theme.colors.accent }]}>恢复上一份草稿</Text>
                        </Pressable>
                      ) : null}
                      {quoteTargetWsId ? (
                        <View
                          testID="secretary-reply-target"
                          style={[
                            styles.replyTargetChip,
                            {
                              backgroundColor: theme.colors.surface2,
                              borderColor: theme.colors.border,
                            },
                          ]}
                        >
                          <Text style={[styles.replyTargetAt, { color: theme.colors.foregroundMuted }]}>@</Text>
                          <Text
                            numberOfLines={1}
                            style={[styles.replyTargetTitle, { color: theme.colors.foreground }]}
                          >
                            {quoteTarget?.workspaceTitle ?? "Leader 暂不可用，等待连接或取消 @"}
                          </Text>
                          <Pressable
                            testID="secretary-reply-target-dismiss"
                            accessibilityLabel="切回发给 ✦ 秘书（Esc）"
                            {...({ title: "切回发给 ✦ 秘书（Esc）" } as object)}
                            onPress={handleDismissReplyTarget}
                            hitSlop={6}
                          >
                            <Text style={[styles.replyTargetClose, { color: theme.colors.foregroundMuted }]}>×</Text>
                          </Pressable>
                        </View>
                      ) : null}

                      {pastedImages.length > 0 ? (
                        <ScrollView
                          horizontal
                          showsHorizontalScrollIndicator={false}
                          style={isolatedHorizontalScroll}
                          contentContainerStyle={styles.pastedImageTray}
                        >
                          {pastedImages.map((img) => (
                            <View
                              key={img.id}
                              style={[
                                styles.pastedThumbWrap,
                                { borderColor: theme.colors.border },
                              ]}
                            >
                              <Pressable
                                onPress={() =>
                                  openLightbox(img.dataUrl, "粘贴图片预览")
                                }
                              >
                                <Image
                                  source={{ uri: img.dataUrl }}
                                  style={styles.pastedThumbImg}
                                  resizeMode="cover"
                                />
                              </Pressable>
                              <Pressable
                                onPress={() =>
                                  setPastedImages((prev) => prev.filter((x) => x.id !== img.id))
                                }
                                style={styles.pastedThumbRemove}
                                hitSlop={4}
                              >
                                <Text style={styles.pastedThumbRemoveText}>×</Text>
                              </Pressable>
                            </View>
                          ))}
                        </ScrollView>
                      ) : null}

                      {isCompact ? (
                        // Measure wrapping independently of the field's current height so it
                        // also expands for a scaled placeholder and shrinks after deletion.
                        <Text
                          aria-hidden
                          importantForAccessibility="no-hide-descendants"
                          pointerEvents="none"
                          style={[styles.nativeComposerTypography, styles.compactComposerMeasure]}
                          onLayout={({ nativeEvent }) => {
                            setCompactComposerHeight(
                              Math.max(24, Math.min(140, Math.ceil(nativeEvent.layout.height) + 4)),
                            );
                          }}
                        >
                          {composerMeasureText.endsWith("\n")
                            ? `${composerMeasureText}\u200b`
                            : composerMeasureText}
                        </Text>
                      ) : null}
                      <TextInput
                        testID="secretary-composer-input"
                        {...(Platform.OS === "web" ? { dataSet: { secretaryComposer: "true" } } : {})}
                        ref={composerInputRef}
                        autoFocus={!singlePane}
                        multiline
                        value={composerText}
                        onChangeText={(value) => {
                          if (isCompact) setOpenComposerPopover(null);
                          if (value.endsWith("@")) syncCurrentLeader();
                          setComposerText(value);
                        }}
                        onFocus={() => setComposerFocused(true)}
                        onBlur={() => setComposerFocused(false)}
                        onContentSizeChange={isCompact ? undefined : (e) => {
                          const nextH = Math.max(
                            24,
                            Math.min(160, Math.ceil(e.nativeEvent.contentSize.height)),
                          );
                          setComposerHeight(nextH);
                        }}
                        onKeyPress={(e) => {
                          const ne = e.nativeEvent as unknown as {
                            key?: string;
                            shiftKey?: boolean;
                            isComposing?: boolean;
                            preventDefault?: () => void;
                          };
                          if (activeMentionMatch && filteredMentions.length > 0) {
                            if (ne.key === "ArrowDown") {
                              (e as unknown as { preventDefault?: () => void }).preventDefault?.();
                              ne.preventDefault?.();
                              setMentionIdx((index) =>
                                (clampMentionIndex(index, filteredMentions.length) + 1) % filteredMentions.length,
                              );
                              return;
                            }
                            if (ne.key === "ArrowUp") {
                              (e as unknown as { preventDefault?: () => void }).preventDefault?.();
                              ne.preventDefault?.();
                              setMentionIdx((index) =>
                                (clampMentionIndex(index, filteredMentions.length) - 1 + filteredMentions.length) % filteredMentions.length,
                              );
                              return;
                            }
                            if ((ne.key === "Enter" || ne.key === "Tab") && !ne.isComposing) {
                              (e as unknown as { preventDefault?: () => void }).preventDefault?.();
                              ne.preventDefault?.();
                              const picked = filteredMentions[mentionIndex];
                              if (picked) handlePickMention(picked);
                              return;
                            }
                            if (ne.key === "Escape") {
                              setComposerText((prev) =>
                                prev.replace(/(?:^|\s)@([^\s@]*)$/, ""),
                              );
                              return;
                            }
                          }
                          if (ne.key === "Escape" && !composerText && quoteTargetWsId) {
                            handleDismissReplyTarget();
                            return;
                          }
                          if (ne.key === "Enter" && !ne.shiftKey && !ne.isComposing) {
                            (e as unknown as { preventDefault?: () => void }).preventDefault?.();
                            ne.preventDefault?.();
                            void handleSend();
                          }
                        }}
                        placeholder={composerPlaceholder}
                        placeholderTextColor={theme.colors.foregroundMuted}
                        style={[
                          styles.nativeComposerTextInput,
                          styles.nativeComposerTypography,
                          isCompact && styles.compactComposerInput,
                          {
                            color: theme.colors.foreground,
                            height: isCompact ? compactComposerHeight : composerHeight,
                          },
                        ]}
                      />

                      {/* Native Bottom Toolbar Row inside the card */}
                      <View style={[styles.nativeToolbarRow, isCompact && styles.compactToolbarRow]}>
                        <ComposerToolbarLeft compact={isCompact}>
                          <Pressable
                            onPress={() => {
                              setOpenComposerPopover((prev) => {
                                const next = prev === "model" ? null : "model";
                                if (next) void loadModelCatalog();
                                return next;
                              });
                            }}
                            style={({ pressed }) => [
                              styles.nativeGhostTrigger,
                              isCompact && styles.compactGhostTrigger,
                              {
                                backgroundColor:
                                  openComposerPopover === "model" || pressed
                                    ? theme.colors.surface2
                                    : "transparent",
                              },
                            ]}
                          >
                            <Text
                              numberOfLines={1}
                              style={[
                                styles.nativeModelLabel,
                                { color: theme.colors.foreground },
                              ]}
                            >
                              {activeModelDisplay}
                            </Text>
                            <Text
                              style={[
                                styles.nativeChevron,
                                { color: theme.colors.foregroundMuted },
                              ]}
                            >
                              ⌄
                            </Text>
                          </Pressable>

                          {thinkingOptions.length > 0 ? (
                            <Pressable
                              onPress={() => {
                                setOpenComposerPopover((prev) =>
                                  prev === "thinking" ? null : "thinking",
                                );
                              }}
                              style={({ pressed }) => [
                                styles.nativeGhostTrigger,
                                isCompact && styles.compactGhostTrigger,
                                {
                                  backgroundColor:
                                    openComposerPopover === "thinking" || pressed
                                      ? theme.colors.surface2
                                      : "transparent",
                                },
                              ]}
                            >
                              <Text
                                numberOfLines={1}
                                style={[
                                  styles.nativeThinkingLabel,
                                  { color: theme.colors.foregroundMuted },
                                ]}
                              >
                                {activeThinkingLabel || thinkingOptions[0]?.label}
                              </Text>
                              <Text
                                style={[
                                  styles.nativeChevron,
                                  { color: theme.colors.foregroundMuted },
                                ]}
                              >
                                ⌄
                              </Text>
                            </Pressable>
                          ) : null}

                          {modeOptions.length > 0 ? (
                            <Pressable
                              onPress={() => {
                                setOpenComposerPopover((prev) =>
                                  prev === "mode" ? null : "mode",
                                );
                              }}
                              style={({ pressed }) => [
                                styles.nativeGhostTrigger,
                                isCompact && styles.compactGhostTrigger,
                                {
                                  backgroundColor:
                                    openComposerPopover === "mode" || pressed
                                      ? theme.colors.surface2
                                      : "transparent",
                                },
                              ]}
                            >
                              <Text
                                numberOfLines={1}
                                style={[
                                  styles.nativeThinkingLabel,
                                  { color: theme.colors.foregroundMuted },
                                ]}
                              >
                                {activeModeLabel || modeOptions[0]?.label}
                              </Text>
                              <Text
                                style={[
                                  styles.nativeChevron,
                                  { color: theme.colors.foregroundMuted },
                                ]}
                              >
                                ⌄
                              </Text>
                            </Pressable>
                          ) : null}
                        </ComposerToolbarLeft>

                        <View style={styles.nativeToolbarRight}>
                          <Pressable
                            testID="secretary-composer-send"
                            disabled={targetUnavailable || sending || (!composerText.trim() && pastedImages.length === 0)}
                            onPress={() => void handleSend()}
                            accessibilityLabel="发送"
                            style={({ pressed }) => [
                              styles.nativeSendDisc,
                              {
                                backgroundColor: theme.colors.accent,
                                opacity:
                                  targetUnavailable || sending || (!composerText.trim() && pastedImages.length === 0)
                                    ? 0.32
                                    : pressed
                                      ? 0.75
                                      : 1,
                              },
                            ]}
                          >
                            {sending ? (
                              <ActivityIndicator
                                size="small"
                                color={theme.colors.accentForeground}
                              />
                            ) : (
                              <Text
                                style={[
                                  styles.nativeSendArrow,
                                  { color: theme.colors.accentForeground },
                                ]}
                              >
                                ↑
                              </Text>
                            )}
                          </Pressable>
                        </View>
                      </View>
                    </View>
                  </>
                );
              })()}
            </View>
          </View>
        </View>
        {showLeftAgenda && !singlePane && divider("left")}
      </View>

      {lightbox ? (
        <ImageLightbox state={lightbox} onChange={setLightbox} onClose={() => setLightbox(null)} />
      ) : null}
      <MemoryDrawer open={memoryOpen} theme={theme}
        context={replyTargetState.mode === "leader_pinned" && replyTargetState.pinnedWorkspaceId
          ? { workspaceId: replyTargetState.pinnedWorkspaceId }
          : reviewWorkspaceId ? { workspaceId: reviewWorkspaceId } : undefined} onClose={() => setMemoryOpen(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  screenRoot: {
    flex: 1,
    minHeight: 0,
  },
  centeredColumn: {
    width: "100%",
    maxWidth: 820,
    alignSelf: "center",
    gap: 10,
  },
  header: {
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  headerInner: {
    width: "100%",
    maxWidth: 820,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minWidth: 0,
    flexShrink: 1,
  },
  headerTitle: {
    fontSize: 15,
    fontWeight: "700",
  },
  headerMeta: {
    fontSize: 12,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    flexShrink: 0,
  },
  headerBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    borderWidth: 1,
  },
  headerBtnText: {
    fontSize: 12,
    fontWeight: "500",
  },
  toastBar: {
    paddingHorizontal: 18,
    paddingVertical: 7,
    borderBottomWidth: 1,
  },
  heartbeatBar: {
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  heartbeatInner: {
    width: "100%",
    maxWidth: 1180,
    alignSelf: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  heartbeatPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 4.5,
    borderRadius: 16,
    borderWidth: 1,
    maxWidth: 340,
  },
  heartbeatPillMain: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 1,
    minWidth: 0,
  },
  heartbeatDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: "#2563eb",
    flexShrink: 0,
  },
  heartbeatTitle: {
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 1,
  },
  heartbeatActivity: {
    fontSize: 11.5,
    flexShrink: 1,
  },
  heartbeatJump: {
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 0,
  },
  toastText: {
    fontSize: 12,
    fontWeight: "500",
  },
  splitBody: {
    flex: 1,
    minHeight: 0,
    flexDirection: "row",
  },
  feedContainer: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
  },
  fullScroll: {
    flex: 1,
    minHeight: 0,
  },
  scrollContentCenter: {
    paddingHorizontal: 18,
    paddingVertical: 18,
  },
  feedMessageBlock: {
    paddingVertical: 4,
    gap: 7,
  },
  feedMessageRead: {
    opacity: 0.85,
  },
  leaderCardHighlight: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 10,
    borderWidth: 1.5,
  },
  secretaryMessageBody: {
    marginLeft: 32,
    minWidth: 0,
  },
  expandedLeaderCardHighlight: {
    borderRadius: 12,
    borderLeftWidth: 2.5,
  },
  leaderMessageCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderLeftWidth: 2.5,
    overflow: "hidden",
  },
  leaderHeader: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 10,
    rowGap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderBottomWidth: 1,
  },
  leaderIdentity: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 215,
    minWidth: 0,
  },
  leaderName: {
    minWidth: 0,
  },
  leaderAvatar: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  leaderMessageBody: {
    paddingHorizontal: 13,
    paddingVertical: 12,
  },
  richScrollWrap: {
    width: "100%",
  },
  leaderFooter: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
    marginHorizontal: 13,
    paddingVertical: 7,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  leaderFooterProgress: {
    marginRight: "auto",
    maxWidth: "100%",
  },
  leaderSourceAction: {
    justifyContent: "center",
    paddingHorizontal: 3,
    paddingVertical: 5,
  },
  userTurnWrap: {
    alignItems: "flex-end",
    paddingVertical: 4,
    gap: 4,
  },
  userBubble: {
    maxWidth: "82%",
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 14,
    borderWidth: 1,
  },
  userBubbleText: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  receiptMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    flexWrap: "wrap",
    maxWidth: "100%",
    gap: 8,
    paddingHorizontal: 4,
    marginTop: 2,
  },
  routePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
    maxWidth: "100%",
  },
  routePillText: {
    fontSize: 11.5,
    fontWeight: "600",
    lineHeight: 16,
    flexShrink: 1,
  },
  routePillMutedText: {
    fontSize: 11.5,
    fontWeight: "500",
    lineHeight: 16,
    flexShrink: 1,
  },
  routePulseDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    flexShrink: 0,
  },
  optimisticThumbRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginBottom: 6,
  },
  optimisticThumb: {
    width: 44,
    height: 44,
    borderRadius: 6,
    borderWidth: 1,
  },
  receiptMeta: {
    fontSize: 11,
    flexShrink: 1,
  },
  redirectLink: {
    fontSize: 11,
    fontWeight: "600",
    flexShrink: 0,
  },
  collapsedReadRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  collapsedReadMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
  },
  collapsedCheck: {
    fontSize: 12,
    fontWeight: "700",
  },
  collapsedTitle: {
    fontSize: 12.5,
    fontWeight: "600",
    flexShrink: 0,
  },
  collapsedMeta: {
    fontSize: 11,
    flexShrink: 0,
  },
  collapsedSnippet: {
    flex: 1,
    fontSize: 12,
  },
  thinkingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 10,
    paddingLeft: 4,
  },
  thinkingText: {
    fontSize: 12.5,
  },
  msgSenderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  msgSenderLeft: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
  },
  avatarDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  avatarChar: {
    fontSize: 11,
    fontWeight: "700",
  },
  leaderAvatarChar: {
    fontSize: 11,
    fontWeight: "600",
  },
  senderName: {
    fontSize: 13.5,
    fontWeight: "600",
    flexShrink: 1,
  },
  kindPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
    overflow: "hidden",
    flexShrink: 0,
  },
  kindPillTint: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0.12,
  },
  kindPillText: {
    fontSize: 10,
    fontWeight: "600",
  },
  senderMeta: {
    fontSize: 11.5,
  },
  msgSenderActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  inlineActionBtn: {
    paddingHorizontal: 9,
    paddingVertical: 3.5,
    borderRadius: 6,
    borderWidth: 1,
  },
  inlineActionText: {
    fontSize: 11.5,
    fontWeight: "500",
  },
  quoteAnchor: {
    borderLeftWidth: 3,
    borderRadius: 8,
    paddingHorizontal: 11,
    paddingVertical: 8,
    marginBottom: 10,
  },
  quoteAnchorText: {
    fontSize: 13,
    lineHeight: 19,
  },
  quoteAnchorLabel: {
    fontWeight: "700",
  },
  fallbackText: {
    fontSize: 13.5,
    lineHeight: 21,
  },
  jevEditorBox: {
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderTopWidth: 1,
  },
  jevEditorTitle: {
    fontSize: 12,
    fontWeight: "600",
  },
  jevErrorText: {
    fontSize: 11.5,
  },
  jevEditorRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  jevInput: {
    flex: 1,
    fontSize: 12.5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 7,
    borderWidth: 1,
  },
  jevSaveBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 7,
  },
  composerBar: {
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderTopWidth: 1,
  },
  replyQuoteRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  quoteChipRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flex: 1,
    gap: 8,
  },
  replyQuoteText: {
    fontSize: 11.5,
    fontWeight: "600",
    flexShrink: 1,
  },
  cancelQuote: {
    fontSize: 11.5,
  },
  jevStatusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  jevDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    flexShrink: 0,
  },
  replyQuoteHint: {
    fontSize: 11.5,
    flexShrink: 1,
  },
  composerInputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  composerInput: {
    flex: 1,
    fontSize: 14,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 20,
    borderWidth: 1,
  },
  sendBtn: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 20,
  },
  sendBtnText: {
    fontSize: 13,
    fontWeight: "600",
  },
  fullWidthPane: {
    width: "100%",
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  hiddenPane: {
    display: "none",
  },
  removeX: {
    fontSize: 16,
    lineHeight: 16,
    paddingHorizontal: 4,
  },
  projectChipWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  projectChip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
  },
  projectChipText: {
    fontSize: 12,
    fontWeight: "500",
  },
  emptyCenter: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 72,
    paddingHorizontal: 24,
    gap: 10,
  },
  emptyTitle: {
    fontSize: 15.5,
    fontWeight: "600",
  },
  emptyDesc: {
    fontSize: 13.5,
    lineHeight: 21,
    textAlign: "center",
    maxWidth: 480,
  },
  lightboxBackdrop: {
    backgroundColor: "rgba(0, 0, 0, 0.84)",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  lightboxInner: {
    width: "100%",
    maxWidth: 1120,
    alignItems: "center",
    gap: 10,
  },
  lightboxImg: {
    width: "100%",
    height: 620,
  },
  lightboxCaption: {
    color: "#ffffff",
    fontSize: 13,
    textAlign: "center",
  },
  lightboxHint: {
    color: "rgba(255, 255, 255, 0.65)",
    fontSize: 11.5,
  },
  composerMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    flexWrap: "wrap",
  },
  modelPillBtn: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
    maxWidth: 260,
  },
  modelPillText: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  modelPickerBox: {
    borderRadius: 10,
    borderWidth: 1,
    padding: 10,
    gap: 10,
    marginBottom: 8,
  },
  modelPickerHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  modelPickerTitle: {
    fontSize: 12,
    fontWeight: "700",
  },
  modelPickerLoading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 6,
  },
  modelSection: {
    gap: 6,
  },
  modelSectionLabel: {
    fontSize: 11,
    fontWeight: "600",
  },
  modelChipWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  modelOptionChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  modelOptionChipText: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  providerTabRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  providerTabBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  providerTabText: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  modelListScroll: {
    maxHeight: 170,
  },
  modelListContent: {
    gap: 4,
  },
  modelListRow: {
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 6,
  },
  modelListMainBtn: {
    paddingVertical: 1,
  },
  modelListItem: {
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  modelListItemText: {
    fontSize: 12,
  },
  modelThinkingRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 5,
  },
  thinkingChip: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
  },
  thinkingChipText: {
    fontSize: 10.5,
    fontWeight: "600",
  },
  nativeComposerOuter: {
    paddingHorizontal: 18,
    paddingTop: 6,
    paddingBottom: 16,
  },
  nativeComposerCard: {
    borderRadius: 16,
    borderWidth: 1,
    paddingTop: 14,
    paddingBottom: 10,
    paddingHorizontal: 16,
    gap: 10,
  },
  replyTargetChip: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    height: 22,
    maxWidth: "100%",
    borderRadius: 6,
    borderWidth: 1,
    paddingHorizontal: 7,
    gap: 4,
  },
  replyTargetAt: { fontSize: 12, lineHeight: 16 },
  replyTargetTitle: { fontSize: 12, lineHeight: 16, fontWeight: "500", flexShrink: 1, maxWidth: 260 },
  replyTargetClose: { fontSize: 14, lineHeight: 16, marginLeft: 2 },
  nativeQuoteBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
    gap: 8,
  },
  nativeComposerTextInput: {
    width: "100%",
    paddingVertical: 0,
    paddingHorizontal: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    ...({
      outline: "none",
      outlineStyle: "none",
      outlineWidth: 0,
      outlineColor: "transparent",
      boxShadow: "none",
      resize: "none",
    } as object),
  },
  nativeComposerTypography: {
    fontSize: 14,
    lineHeight: 20,
  },
  compactComposerMeasure: {
    position: "absolute",
    top: 0,
    left: 17,
    right: 17,
    opacity: 0,
  },
  compactComposerInput: {
    minHeight: 24,
    maxHeight: 140,
    textAlignVertical: "top",
  },
  nativeToolbarRow: {
    minHeight: 30,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  nativeToolbarLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginLeft: -6,
  },
  compactToolbarRow: {
    gap: 0,
  },
  compactToolbarClip: {
    flex: 1,
    minWidth: 0,
    height: 30,
    marginRight: 8,
    overflow: "hidden",
  },
  compactToolbarScroll: {
    flex: 1,
    minWidth: 0,
  },
  nativeToolbarLeftContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  nativeToolbarRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  nativeGhostTrigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    height: 28,
    paddingHorizontal: 8,
    borderRadius: 8,
    maxWidth: 220,
  },
  compactGhostTrigger: {
    paddingHorizontal: 6,
  },
  nativeModelLabel: {
    fontSize: 12.5,
    fontWeight: "500",
  },
  nativeThinkingLabel: {
    fontSize: 12,
  },
  nativeChevron: {
    fontSize: 10,
    marginTop: 1,
  },
  nativeSendDisc: {
    width: 30,
    height: 30,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  nativeSendArrow: {
    fontSize: 16,
    fontWeight: "700",
    lineHeight: 18,
  },
  nativeComposerAnchor: {
    position: "relative",
    overflow: "visible",
  },
  floatingPopover: {
    position: "absolute",
    bottom: "100%",
    left: 0,
    marginBottom: 8,
    borderRadius: 12,
    borderWidth: 1,
    zIndex: 80,
    overflow: "hidden",
    ...({ boxShadow: "0 8px 28px rgba(0, 0, 0, 0.12)" } as object),
  },
  modelPopoverWidth: {
    width: 340,
    maxWidth: "100%",
  },
  compactPopoverWidth: {
    left: 0,
    right: 0,
    width: undefined,
  },
  smallPopoverWidth: {
    minWidth: 160,
    maxWidth: 240,
    paddingBottom: 4,
  },
  smallPopoverPadding: {
    paddingBottom: 4,
  },
  popoverSearchRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    height: 40,
    borderBottomWidth: 1,
    gap: 8,
  },
  popoverSearchIcon: {
    fontSize: 15,
  },
  popoverSearchInput: {
    flex: 1,
    fontSize: 13.5,
    paddingVertical: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    ...({ outline: "none", outlineStyle: "none", boxShadow: "none" } as object),
  },
  popoverCloseText: {
    fontSize: 15,
    fontWeight: "600",
  },
  popoverLoadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 14,
  },
  popoverMutedText: {
    fontSize: 12.5,
  },
  popoverScroll: {
    maxHeight: 330,
  },
  popoverGroup: {
    paddingVertical: 4,
  },
  popoverGroupHeader: {
    fontSize: 12.5,
    fontWeight: "600",
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 4,
  },
  popoverRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 8,
    gap: 9,
  },
  popoverGlyph: {
    width: 16,
    textAlign: "center",
    fontSize: 12,
    fontWeight: "700",
    flexShrink: 0,
  },
  popoverRowMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "baseline",
    gap: 6,
  },
  popoverRowTitle: {
    fontSize: 13.5,
    fontWeight: "500",
    flexShrink: 0,
  },
  popoverRowSub: {
    fontSize: 12,
    flexShrink: 1,
  },
  popoverCheck: {
    fontSize: 13,
    fontWeight: "600",
    flexShrink: 0,
  },
  popoverFooterSection: {
    borderTopWidth: 1,
    marginTop: 6,
    paddingTop: 8,
    paddingHorizontal: 8,
    paddingBottom: 6,
  },
  popoverHandoffBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 3,
  },
  popoverHandoffBtnTitle: {
    fontSize: 12,
    fontWeight: "600",
  },
  popoverHandoffBtnSub: {
    fontSize: 11,
    lineHeight: 15,
  },
  leftAgendaPane: {
    flexShrink: 0,
    borderRightWidth: 1,
    minHeight: 0,
  },
  leftAgendaHeader: {
    height: 44,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  leftAgendaTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  agendaTab: {
    flexDirection: "row",
    alignItems: "baseline",
    paddingHorizontal: 8,
    paddingVertical: 4,
    gap: 4,
    borderRadius: 5,
  },
  leftAgendaHeading: {
    fontSize: 13,
  },
  leftAgendaCountText: {
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
  agendaHeaderActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  agendaBadge: {
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
    backgroundColor: "rgba(34, 197, 94, 0.1)",
  },
  agendaBadgeText: {
    fontSize: 11,
    fontWeight: "600",
  },
  agendaDonePopover: {
    position: "absolute",
    top: 42,
    right: 8,
    left: 8,
    maxWidth: 340,
    borderWidth: 1,
    borderRadius: 12,
    zIndex: 80,
    paddingVertical: 5,
    elevation: 4,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.12,
    shadowRadius: 14,
  },
  agendaDoneHeading: {
    fontSize: 12,
    fontWeight: "600",
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  agendaDoneScroll: {
    maxHeight: 252,
  },
  agendaDoneRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  leftAgendaScroll: {
    flex: 1,
    minHeight: 0,
  },
  leftAgendaScrollContent: {
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  leftAgendaEmpty: {
    paddingHorizontal: 10,
    paddingVertical: 28,
    alignItems: "center",
    gap: 6,
  },
  leftAgendaEmptyTitle: {
    fontSize: 13,
    fontWeight: "600",
  },
  leftAgendaEmptyHint: {
    fontSize: 11.5,
    textAlign: "center",
    lineHeight: 17,
    opacity: 0.8,
  },
  leftTodoItemWrap: {
    paddingHorizontal: 8,
    paddingVertical: 7,
    gap: 6,
  },
  agendaMeasuredRow: {
    paddingBottom: 2,
  },
  agendaExpandedRow: {
    borderRadius: 10,
    borderWidth: 1,
    marginVertical: 3,
  },
  memoLibrarySlot: { flex: 1, minHeight: 0 },
  plansSection: { flex: 0.85, minHeight: 0, borderTopWidth: 1 },
  plansHeading: { paddingHorizontal: 14, paddingTop: 12, fontSize: 13, fontWeight: "600" },
  agendaMemoRef: {
    alignSelf: "flex-start",
    marginLeft: 25,
    maxWidth: "88%",
  },
  agendaPending: {
    opacity: 0.55,
  },
  agendaStrike: {
    textDecorationLine: "line-through",
  },
  leftTodoRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 9,
  },
  leftTodoCircle: {
    width: 16,
    height: 16,
    borderRadius: 999,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
    flexShrink: 0,
  },
  leftTodoCheckmark: {
    fontSize: 10,
    fontWeight: "700",
    lineHeight: 12,
  },
  leftTodoBody: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  leftTodoTitle: {
    fontSize: 13,
    lineHeight: 18.5,
    fontWeight: "500",
  },
  leftTodoNotes: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  leftTodoMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 5,
    marginTop: 2,
  },
  leftTodoTimePill: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 5,
  },
  leftTodoLinkPill: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 5,
  },
  leftTodoTimeText: {
    fontSize: 10.5,
    fontWeight: "600",
  },
  leftTodoActionBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 25,
    gap: 8,
  },
  leftTodoMiniBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  leftTodoMiniBtnText: {
    fontSize: 11,
    fontWeight: "600",
  },
  leftTodoDeleteBtn: {
    paddingHorizontal: 6,
    paddingVertical: 3,
  },
  leftTodoDispatchBox: {
    marginLeft: 25,
    paddingTop: 6,
    borderTopWidth: 1,
    gap: 6,
  },
  leftTodoDispatchHint: {
    fontSize: 11,
  },
  leftTodoDoneTitle: {
    flex: 1,
    fontSize: 12.5,
    textDecorationLine: "line-through",
  },
  leftTodoEditTitle: {
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 18,
    paddingVertical: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    ...({ outline: "none", outlineStyle: "none", boxShadow: "none" } as object),
  },
  leftTodoEditNotes: {
    fontSize: 12,
    lineHeight: 17,
    minHeight: 54,
    maxHeight: 120,
    borderRadius: 7,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 6,
    marginTop: 4,
    textAlignVertical: "top",
    ...({ outline: "none", outlineStyle: "none", boxShadow: "none", resize: "none" } as object),
  },
  leftTodoDueRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginTop: 4,
  },
  leftTodoDueIcon: {
    fontSize: 12,
  },
  leftTodoDueInput: {
    flex: 1,
    fontSize: 11.5,
    paddingVertical: 2,
    borderBottomWidth: 1,
    backgroundColor: "transparent",
    ...({ outline: "none", outlineStyle: "none", boxShadow: "none" } as object),
  },
  leftTodoDueClear: {
    fontSize: 13,
    fontWeight: "600",
    paddingHorizontal: 3,
  },
  leftTodoQuickDueRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 4,
  },
  leftTodoQuickChip: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: 1,
  },
  leftTodoQuickChipText: {
    fontSize: 10.5,
    fontWeight: "600",
  },
  flatTopBar: {
    height: 40,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  flatTopLeftScroll: {
    flex: 1,
    minWidth: 0,
  },
  flatTopLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  flatStatusText: {
    fontSize: 12,
    fontWeight: "500",
  },
  flatRunningChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 26,
    paddingHorizontal: 9,
    borderRadius: 6,
    maxWidth: 260,
  },
  flatRunningDot: {
    width: 6,
    height: 6,
    borderRadius: 999,
    flexShrink: 0,
  },
  flatRunningTitle: {
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 1,
  },
  flatRunningMeta: {
    fontSize: 11.5,
    flexShrink: 1,
  },
  flatRunningJump: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  flatTopRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  flatToggleBtn: {
    height: 26,
    paddingHorizontal: 8,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  flatToggleText: {
    fontSize: 12,
  },
  mentionScroll: {
    maxHeight: 220,
    paddingBottom: 4,
  },
  mentionDot: {
    width: 6,
    height: 6,
    borderRadius: 999,
    flexShrink: 0,
  },
  pastedImageTray: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingBottom: 2,
  },
  pastedThumbWrap: {
    width: 54,
    height: 54,
    borderRadius: 8,
    borderWidth: 1,
    overflow: "hidden",
    position: "relative",
  },
  pastedThumbImg: {
    width: 54,
    height: 54,
  },
  pastedThumbRemove: {
    position: "absolute",
    top: 2,
    right: 2,
    width: 16,
    height: 16,
    borderRadius: 999,
    backgroundColor: "rgba(0,0,0,0.65)",
    alignItems: "center",
    justifyContent: "center",
  },
  pastedThumbRemoveText: {
    color: "#ffffff",
    fontSize: 11,
    fontWeight: "700",
    lineHeight: 13,
  },
});
