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
import type { PluginProjectSnapshot, PluginTheme } from "@getpaseo/plugin";
import {
  usePaseo,
  useProject,
  useProjects,
  useRpc,
  useSubscription,
  type PluginScreenProps,
  type ProjectRef,
  type Query,
} from "@getpaseo/plugin/client";
import * as PluginUi from "@getpaseo/plugin/client/ui";
import {
  readReportImageRpc,
  reviewGoalRpc,
  type ReportScreenshot,
} from "../shared/plan-contracts";
import {
  clearReadInboxRpc,
  deleteAgendaItemRpc,
  deleteMemoDocRpc,
  getMemoDocRpc,
  getSecretaryFeedRpc,
  getSecretaryModelCatalogRpc,
  listAgendaRpc,
  listMemoDocsRpc,
  markInboxReadRpc,
  promoteMemoTaskRpc,
  readMemoImageRpc,
  saveMemoDocRpc,
  saveMemoImageRpc,
  sendSecretaryMessageRpc,
  updateJevConfigRpc,
  updateSecretaryModelRpc,
  upsertAgendaItemRpc,
  watchAgendaSubscription,
  watchMemoDocsSubscription,
  type AgendaDocument,
  type AgendaBucket,
  type AgendaItem,
  type JevStatus,
  type LeaderRosterEntry,
  type MentionableLeader,
  type MemoDoc,
  type MemoDocSummary,
  type RoutingReceipt,
  type RunningLeader,
  type SecretaryChatMessage,
  type SecretaryCurrentModel,
  type SecretaryInboxItem,
  type SecretaryInboxKind,
  type SecretaryProfileOption,
  type SecretaryProviderOption,
} from "../shared/secretary-contracts";
import {
  getLastWorkspaceId,
  getSecretaryAgendaFocusSeq,
  getSecretaryFocusSeq,
  setSecretaryScreenActive,
  subscribeSecretaryNav,
} from "./secretary-nav-bridge";
import { ConfettiBurst } from "./confetti-burst";
import { filterLeaderMentions } from "./secretary-mentions";
import { TaskProgressMapView } from "./task-progress-map-view";
import { MemoWysiwygEditor, type MemoEditorHandle } from "./memo-wysiwyg-editor";
import { MemoryDrawer } from "./memory-drawer";

function ChatRichText({ text, agentId }: { text: string; agentId?: string | null }) {
  const scrollRef = useRef<View | null>(null);
  const syncHorizontalContainment = useCallback(() => {
    if (Platform.OS !== "web") return;
    const node = scrollRef.current as unknown as {
      scrollWidth: number;
      clientWidth: number;
      style: { overscrollBehaviorX: string };
    } | null;
    // Only trap gestures on actual horizontal overflow. Plain text must still
    // allow the user to initiate a page swipe from inside the message.
    if (node) {
      node.style.overscrollBehaviorX = node.scrollWidth > node.clientWidth ? "contain" : "auto";
    }
  }, []);
  useLayoutEffect(syncHorizontalContainment, [syncHorizontalContainment, text]);

  const RichMessageComp = (
    PluginUi as unknown as {
      RichMessage?: React.ComponentType<{ children: string; agentId?: string }>;
    }
  ).RichMessage;
  const MarkdownComp = (
    PluginUi as unknown as {
      Markdown?: React.ComponentType<{ children: string }>;
    }
  ).Markdown;

  const content = RichMessageComp ? (
    <RichMessageComp agentId={agentId ?? undefined}>{text}</RichMessageComp>
  ) : MarkdownComp ? (
    <MarkdownComp>{text}</MarkdownComp>
  ) : (
    <Text style={styles.fallbackText}>{text}</Text>
  );

  return (
    <View
      ref={scrollRef}
      onLayout={Platform.OS === "web" ? syncHorizontalContainment : undefined}
      style={[
        styles.richScrollWrap,
        {
          overflowX: "auto",
          overflowY: "visible",
          WebkitOverflowScrolling: "touch",
          touchAction: "pan-x pan-y",
        } as never,
      ]}
    >
      {content}
    </View>
  );
}

// Let nested horizontal scrollers consume gestures even at their edges.
const isolatedHorizontalScroll = Platform.OS === "web"
  ? ({ overscrollBehaviorX: "contain", touchAction: "pan-x" } as never)
  : undefined;

function ComposerToolbarLeft({ compact, children }: { compact: boolean; children: React.ReactNode }) {
  if (!compact) {
    return <View style={styles.nativeToolbarLeft}>{children}</View>;
  }
  return (
    <View style={styles.compactToolbarClip} testID="secretary-composer-toolbar">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        style={[styles.compactToolbarScroll, isolatedHorizontalScroll]}
        contentContainerStyle={styles.nativeToolbarLeftContent}
      >
        {children}
      </ScrollView>
    </View>
  );
}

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

function formatElapsedShort(iso: string | null): string {
  if (!iso) return "";
  try {
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (!Number.isFinite(diffSec)) return "";
    if (diffSec < 60) return `${diffSec}s`;
    const min = Math.floor(diffSec / 60);
    if (min < 60) return `${min}m`;
    return `${Math.floor(min / 60)}h${min % 60}m`;
  } catch {
    return "";
  }
}

function ThumbnailShot({
  shot,
  theme,
  onExpand,
}: {
  shot: ReportScreenshot;
  theme: PluginTheme;
  onExpand: (dataUrl: string, caption: string) => void;
}) {
  const readImage = useRpc(readReportImageRpc);
  const [dataUrl, setDataUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void readImage({ path: shot.path })
      .then((res) => {
        if (active) setDataUrl(res.dataUrl);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [readImage, shot.path]);

  return (
    <Pressable
      onPress={() => {
        if (dataUrl) onExpand(dataUrl, shot.caption);
      }}
      style={[
        styles.thumbCard,
        { backgroundColor: theme.colors.surface2, borderColor: theme.colors.border },
      ]}
    >
      {dataUrl ? (
        <Image source={{ uri: dataUrl }} resizeMode="cover" style={styles.thumbImg} />
      ) : (
        <View style={styles.thumbLoading}>
          <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
        </View>
      )}
    </Pressable>
  );
}

function ProjectChip({
  projectRef,
  theme,
  disabled,
  onPick,
}: {
  projectRef: ProjectRef;
  theme: PluginTheme;
  disabled: boolean;
  onPick: (project: PluginProjectSnapshot) => void;
}) {
  const project = useProject(projectRef);
  if (!project) return null;
  return (
    <Pressable
      disabled={disabled}
      onPress={() => onPick(project)}
      style={[
        styles.projectChip,
        {
          backgroundColor: theme.colors.surface0,
          borderColor: theme.colors.border,
          opacity: disabled ? 0.5 : 1,
        },
      ]}
    >
      <Text style={[styles.projectChipText, { color: theme.colors.foreground }]}>
        {project.displayName}
      </Text>
    </Pressable>
  );
}

function extractAgendaTimeBadge(
  title: string,
  now: Date,
): { label: string; urgent: boolean } | null {
  const m = title.match(
    /(明天|后天|今天|(?:本周|下周|周)[一二三四五六日天]?|\d{1,2}月\d{1,2}日)?\s*(上午|下午|晚上|今晚)?\s*(\d{1,2})\s*[:：点]\s*(\d{1,2})?/,
  );
  if (!m) return null;
  const dayWord = m[1] || "";
  const periodWord = m[2] || "";
  let hour = Number(m[3]);
  const minute = m[4] ? Number(m[4]) : 0;
  if (hour > 23 || minute > 59) return null;
  if ((periodWord === "下午" || periodWord === "晚上" || periodWord === "今晚") && hour < 12) {
    hour += 12;
  }
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  const label = dayWord && dayWord !== "今天" ? `${dayWord} ${hh}:${mm}` : `${hh}:${mm}`;
  if (dayWord && dayWord !== "今天" && dayWord !== "明天") return { label, urgent: false };
  const target = new Date(now);
  if (dayWord === "明天") target.setDate(target.getDate() + 1);
  target.setHours(hour, minute, 0, 0);
  const diffMin = (target.getTime() - now.getTime()) / 60000;
  return { label, urgent: diffMin >= -15 && diffMin <= 45 };
}

const AGENDA_COMPLETION_MS = 550;

function AgendaRowCollapse({ celebrating, children }: { celebrating: boolean; children: React.ReactNode }) {
  const height = useRef(0);
  const progress = useRef(new Animated.Value(0)).current;
  const [clip, setClip] = useState(false);
  useEffect(() => {
    progress.setValue(0);
    setClip(false);
    if (!celebrating) return;
    const clipTimer = setTimeout(() => setClip(true), 430);
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: AGENDA_COMPLETION_MS,
      easing: Easing.linear,
      useNativeDriver: false,
    });
    animation.start();
    return () => {
      clearTimeout(clipTimer);
      animation.stop();
    };
  }, [celebrating, progress]);
  return (
    <Animated.View style={celebrating ? {
      maxHeight: clip ? progress.interpolate({
        inputRange: [0, 0.78, 1],
        outputRange: [height.current, height.current, 0],
      }) : undefined,
      overflow: clip ? "hidden" : "visible",
      zIndex: 1,
    } : undefined}>
      <View
        style={styles.agendaMeasuredRow}
        onLayout={({ nativeEvent: { layout } }) => {
          if (!celebrating) height.current = layout.height;
        }}
      >
        {children}
      </View>
    </Animated.View>
  );
}

function LiveRadarDot({ color, size = 6 }: { color: string; size?: number }) {
  const opacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.25, duration: 750, useNativeDriver: false }),
        Animated.timing(opacity, { toValue: 1, duration: 750, useNativeDriver: false }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [opacity]);
  return (
    <Animated.View
      style={{
        width: size,
        height: size,
        borderRadius: 999,
        backgroundColor: color,
        opacity,
        flexShrink: 0,
      }}
    />
  );
}

const RUNNING_COLOR = "#2563eb";
const REVIEW_COLOR = "#d97706";

const ORBIT_SIZE = 16;
const ORBIT_CENTER = ORBIT_SIZE / 2;
const ORBIT_TRACK_RADIUS = 7;
const ORBIT_TRACK_WIDTH = 1;
const ORBIT_SATELLITE_RADIUS = ORBIT_TRACK_RADIUS - ORBIT_TRACK_WIDTH / 2;
const ORBIT_SATELLITE_SIZE = 3;

function OrbitalAgentRing({ count, color }: { count: number; color: string }) {
  const satelliteCount = Math.min(Math.max(count, 0), 7);
  const hasSatellites = satelliteCount > 0;
  const [rotation] = useState(() => new Animated.Value(0));
  const rotate = useMemo(() => rotation.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "360deg"],
  }), [rotation]);

  useEffect(() => {
    if (!hasSatellites) return;
    rotation.setValue(0);
    const loop = Animated.loop(
      Animated.timing(rotation, {
        toValue: 1,
        duration: 3200,
        easing: Easing.linear,
        useNativeDriver: Platform.OS !== "web",
        isInteraction: false,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [hasSatellites, rotation]);

  return (
    <View
      testID="secretary-leader-orbit"
      style={styles.rosterIndicator}
      accessibilityRole="image"
      accessibilityLabel={`${count} 个活跃 Worker`}
      pointerEvents="none"
    >
      <View testID="secretary-leader-orbit-outer" style={styles.orbitTrack} />
      <View style={[styles.orbitCore, { backgroundColor: color }]} />
      {hasSatellites ? (
        <Animated.View
          testID="secretary-leader-rotor"
          style={[StyleSheet.absoluteFillObject, { transform: [{ rotate }] }]}
        >
          {Array.from({ length: satelliteCount }, (_, i) => {
            const angle = (2 * Math.PI * i) / satelliteCount - Math.PI / 2;
            const offset = ORBIT_CENTER - ORBIT_SATELLITE_SIZE / 2;
            return (
              <View
                key={i}
                testID="secretary-leader-satellite"
                style={[
                  styles.orbitSatellite,
                  {
                    backgroundColor: color,
                    left: offset + ORBIT_SATELLITE_RADIUS * Math.cos(angle),
                    top: offset + ORBIT_SATELLITE_RADIUS * Math.sin(angle),
                  },
                ]}
              />
            );
          })}
        </Animated.View>
      ) : null}
    </View>
  );
}

function ShimmerProgressTrack({
  done,
  total,
  running,
  color,
  trackColor,
}: Pick<LeaderRosterEntry, "done" | "total"> & {
  running: boolean;
  color: string;
  trackColor: string;
}) {
  const [sweepWidth, setSweepWidth] = useState(0);
  const [sweep] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!running || sweepWidth <= 0) return;
    sweep.setValue(0);
    const loop = Animated.loop(
      Animated.timing(sweep, {
        toValue: 1,
        duration: 2200,
        easing: Easing.linear,
        useNativeDriver: Platform.OS !== "web",
        isInteraction: false,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [running, sweep, sweepWidth]);

  const progress = total > 0 ? Math.min((done / total) * 100, 100) : 0;
  const useFullTrack = running && progress === 0;
  const highlightWidth = Math.min(42, sweepWidth);
  return (
    <View
      testID="secretary-leader-track"
      style={[styles.rosterTrack, { backgroundColor: trackColor }]}
    >
      <View
        onLayout={
          running ? ({ nativeEvent: { layout } }) => setSweepWidth(layout.width) : undefined
        }
        style={[
          styles.rosterTrackFill,
          {
            width: useFullTrack ? "100%" : `${progress}%`,
            backgroundColor: useFullTrack ? "rgba(37, 99, 235, 0.24)" : color,
          },
        ]}
      >
        {running && sweepWidth > 0 ? (
          <Animated.View
            testID="secretary-leader-shimmer"
            pointerEvents="none"
            style={[
              styles.rosterShimmer,
              {
                width: highlightWidth,
                transform: [
                  {
                    translateX: sweep.interpolate({
                      inputRange: [0, 1],
                      outputRange: [-highlightWidth, sweepWidth],
                    }),
                  },
                ],
              },
            ]}
          >
            <View style={styles.rosterShimmerHighlight} />
          </Animated.View>
        ) : null}
      </View>
    </View>
  );
}

function rosterStateMeta(state: LeaderRosterEntry["liveState"], theme: PluginTheme) {
  switch (state) {
    case "needs_input":
      return { label: "待回复", color: "#ea580c", pulsing: true };
    case "running":
      return { label: "运行中", color: RUNNING_COLOR, pulsing: false };
    case "pending_review":
      return { label: "待验收", color: REVIEW_COLOR, pulsing: true };
    case "failed":
      return { label: "异常", color: theme.colors.statusDanger, pulsing: false };
    case "attention":
      return { label: "待查看", color: REVIEW_COLOR, pulsing: false };
    case "idle":
      return { label: null, color: theme.colors.statusSuccess, pulsing: false };
  }
}

function RightProgressMapPane({
  leaderRoster,
  activeEntry,
  runningLeaderCount,
  onSelectWsId,
  onOpenWorkspace,
  onReviewed,
  onClose,
  fullWidth,
  theme,
}: {
  leaderRoster: readonly LeaderRosterEntry[];
  activeEntry: LeaderRosterEntry | null;
  runningLeaderCount: number;
  onSelectWsId: (wsId: string) => void;
  onOpenWorkspace: (wsId: string) => void;
  onReviewed: () => void;
  onClose?: () => void;
  fullWidth: boolean;
  theme: PluginTheme;
}) {
  const [hoveredWsId, setHoveredWsId] = useState<string | null>(null);
  const activeRunning = activeEntry?.liveState === "running";
  const plan = activeEntry?.plan ?? null;

  return (
    <View
      testID="secretary-map-pane"
      {...(Platform.OS === "web" ? { dataSet: { selectedWorkspaceId: activeEntry?.workspaceId ?? "" } } : {})}
      style={[
        styles.rightPane,
        fullWidth && styles.fullWidthPane,
        fullWidth && { borderLeftWidth: 0 },
        { backgroundColor: theme.colors.surface0, borderLeftColor: theme.colors.border },
      ]}
    >
      {/* Right Pane Header */}
      <View style={[styles.rightPaneHeader, { borderBottomColor: theme.colors.border }]}>
        <View style={styles.rightPaneTitleRow}>
          <Text style={[styles.rightPaneTitle, { color: theme.colors.foreground }]}>进展图</Text>
          {runningLeaderCount > 0 ? (
            <View
              style={[
                styles.rightLiveBadge,
                { backgroundColor: "rgba(37, 99, 235, 0.08)" },
              ]}
            >
              <LiveRadarDot color="#2563eb" size={5} />
              <Text style={[styles.rightLiveBadgeText, { color: "#2563eb" }]}>
                {runningLeaderCount} 运行中
              </Text>
            </View>
          ) : null}
        </View>
        {onClose ? (
          <View style={styles.rightPaneHeaderActions}>
            <Pressable onPress={onClose} hitSlop={6}>
              <Text style={[styles.rightPaneClose, { color: theme.colors.foregroundMuted }]}>×</Text>
            </Pressable>
          </View>
        ) : null}
      </View>

      <ScrollView
        testID="secretary-leader-roster"
        style={[styles.rosterScroll, { borderBottomColor: theme.colors.border }]}
        contentContainerStyle={styles.rosterContent}
      >
        {leaderRoster.map((entry) => {
          const isSel = entry.workspaceId === activeEntry?.workspaceId;
          const isHov = hoveredWsId === entry.workspaceId;
          const running = entry.liveState === "running";
          const state = rosterStateMeta(entry.liveState, theme);
          const elapsed = running ? formatElapsedShort(entry.startedAt) : "";
          const label = running
            ? [entry.activityLabel || state.label, elapsed].filter(Boolean).join(" · ")
            : state.label;
          const barColor =
            running || entry.liveState === "failed" || entry.liveState === "pending_review"
              ? state.color
              : theme.colors.statusSuccess;
          const select = () => onSelectWsId(entry.workspaceId);
          return (
            <View
              key={entry.workspaceId}
              testID={`secretary-leader-row-${entry.workspaceId}`}
              {...(!fullWidth ? ({
                onMouseEnter: () => setHoveredWsId(entry.workspaceId),
                onMouseLeave: () =>
                  setHoveredWsId((prev) => (prev === entry.workspaceId ? null : prev)),
              } as object) : {})}
              style={[
                styles.rosterRow,
                {
                  backgroundColor: isSel
                    ? theme.colors.surface2
                    : isHov
                      ? theme.colors.surface1
                      : "transparent",
                },
              ]}
            >
              <View style={styles.rosterRowTop}>
                <Pressable
                  accessibilityRole="button"
                  {...(Platform.OS === "web" ? { dataSet: { leaderRosterWs: entry.workspaceId } } : {})}
                  accessibilityLabel={running
                    ? `${entry.workspaceTitle}，${entry.runningWorkerCount} 个活跃 Worker，${label}`
                    : undefined}
                  accessibilityState={{ selected: isSel }}
                  onPress={select}
                  style={styles.rosterRowMainBtn}
                >
                  {running ? (
                    <OrbitalAgentRing count={entry.runningWorkerCount} color={RUNNING_COLOR} />
                  ) : (
                    <View style={styles.rosterIndicator}>
                      {state.pulsing ? (
                        <LiveRadarDot color={state.color} />
                      ) : (
                        <View style={[styles.rosterStaticDot, { backgroundColor: state.color }]} />
                      )}
                    </View>
                  )}
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.rosterTitle,
                      {
                        color: theme.colors.foreground,
                        fontWeight: isSel ? "600" : "500",
                      },
                    ]}
                  >
                    {entry.workspaceTitle}
                  </Text>
                  <Text
                    testID={`secretary-leader-state-${entry.liveState}`}
                    numberOfLines={1}
                    style={[styles.rosterMeta, { color: state.color }]}
                  >
                    {label}
                  </Text>
                </Pressable>
                {isHov ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => onOpenWorkspace(entry.workspaceId)}
                    hitSlop={6}
                  >
                    <Text style={[styles.rosterJumpHover, { color: theme.colors.accent }]}>
                      原现场 →
                    </Text>
                  </Pressable>
                ) : entry.total > 0 ? (
                  <Pressable onPress={select}>
                    <Text
                      style={[
                        styles.rosterProgressText,
                        {
                          color: isSel ? theme.colors.foreground : theme.colors.foregroundMuted,
                        },
                      ]}
                    >
                      {entry.done}/{entry.total}
                    </Text>
                  </Pressable>
                ) : null}
                {fullWidth ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`打开「${entry.workspaceTitle}」原现场`}
                    onPress={() => onOpenWorkspace(entry.workspaceId)}
                    style={styles.rosterJumpTouch}
                  >
                    <Text style={[styles.rosterJumpHover, { color: theme.colors.accent }]}>→</Text>
                  </Pressable>
                ) : null}
              </View>

              <Pressable onPress={select}>
                <ShimmerProgressTrack
                  done={entry.done}
                  total={entry.total}
                  running={running}
                  color={barColor}
                  trackColor={theme.colors.surface1}
                />
              </Pressable>
            </View>
          );
        })}
      </ScrollView>

      {!activeEntry || !plan ? (
        <View style={styles.rightPaneEmpty}>
          <Text style={[styles.emptyDesc, { color: theme.colors.foregroundMuted }]}>
            {leaderRoster.length === 0
              ? "暂无 Leader 进展"
              : activeEntry && activeRunning
                ? `「${activeEntry.workspaceTitle}」正在推进中，尚未创建进展图节点`
                : "当前选中的 Leader 暂无进展图"}
          </Text>
        </View>
      ) : (
        <TaskProgressMapView
          key={activeEntry.workspaceId}
          plan={plan}
          theme={theme}
          liveActivityLabel={activeRunning ? activeEntry.activityLabel : undefined}
          onReviewed={onReviewed}
        />
      )}
    </View>
  );
}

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
    };

const secretaryPageModes = ["agenda", "feed", "map"] as const;
type SecretaryPageIndex = 0 | 1 | 2;
let handledAgendaFocusSeq = 0;

const clampMentionIndex = (index: number, count: number) => Math.max(0, Math.min(index, count - 1));

type FeedBounds = { top: number; bottom: number };
type FeedCard = FeedBounds & { workspaceId: string };
type FeedWebNode = {
  scrollTop: number;
  getBoundingClientRect: () => FeedBounds;
  querySelectorAll: (selector: string) => ArrayLike<{
    getAttribute: (name: string) => string | null;
    getBoundingClientRect: () => FeedBounds;
  }>;
  addEventListener: (type: string, handler: (event: unknown) => void, options?: { passive: boolean }) => void;
  removeEventListener: (type: string, handler: (event: unknown) => void) => void;
};
type FeedKeyboardEvent = {
  key: string;
  code: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  repeat?: boolean;
  target?: { isContentEditable?: boolean; closest?: (selector: string) => unknown };
  preventDefault: () => void;
  stopPropagation: () => void;
};

const LEADER_SCROLL_DEBOUNCE_MS = 120;
const FEED_SETTLE_MS = 180;

function closestFeedCard(cards: FeedCard[], { top, bottom }: FeedBounds) {
  const focus = top + (bottom - top) * 0.35;
  const visible = cards.filter((card) =>
    Math.min(card.bottom, bottom) - Math.max(card.top, top) >= Math.min(16, card.bottom - card.top),
  );
  const fullyVisible = visible.filter((card) => card.top >= top - 1 && card.bottom <= bottom + 1);
  // Long Leader reports can exceed the viewport, so use visible portions if none fits.
  const candidates = fullyVisible.length ? fullyVisible : visible;
  const distance = (card: FeedCard) => Math.max(card.top - focus, focus - card.bottom, 0);
  const centerDistance = (card: FeedCard) => Math.abs((card.top + card.bottom) / 2 - focus);
  return candidates.reduce<FeedCard | undefined>((best, card) =>
    !best || distance(card) < distance(best) ||
    (distance(card) === distance(best) && centerDistance(card) < centerDistance(best)) ? card : best,
  undefined);
}

function leaderShortcutDirection(event: FeedKeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.repeat) return 0;
  if (event.altKey && !event.metaKey && !event.ctrlKey) {
    if (event.code === "BracketLeft") return -1;
    if (event.code === "BracketRight") return 1;
  }
  if (event.altKey && (event.metaKey || event.ctrlKey)) {
    if (event.key === "ArrowUp") return -1;
    if (event.key === "ArrowDown") return 1;
  }
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
      event.target?.isContentEditable || event.target?.closest?.("input,textarea,select,[role='textbox']")) return 0;
  return event.key === "k" ? -1 : event.key === "j" ? 1 : 0;
}

function useLeaderFeedNavigation({
  scrollRef, orderedIds, chatVisible, paged, drawerOpen, shortcutsBlocked, selectWorkspace,
}: {
  scrollRef: React.RefObject<ScrollView | null>;
  orderedIds: readonly string[];
  chatVisible: boolean;
  paged: boolean;
  drawerOpen: boolean;
  shortcutsBlocked: boolean;
  selectWorkspace: (workspaceId: string) => void;
}) {
  const nativeCards = useRef(new Map<string, FeedBounds>());
  const nativeViewport = useRef({ scrollTop: 0, height: 0, columnTop: 0 });
  const pinned = useRef(false);
  const suppressedUntil = useRef(0);
  const pendingSpy = useRef<ReturnType<typeof setTimeout> | null>(null);
  const spyBlocked = useRef(false);
  const keyBlocked = useRef(false);
  const activeCard = useRef<string | null>(null);
  const [cardId, setCardId] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const highlightOpacity = useRef(new Animated.Value(0)).current;
  const highlightAnimation = useRef<ReturnType<typeof Animated.sequence> | null>(null);
  spyBlocked.current = !chatVisible || drawerOpen;
  keyBlocked.current = spyBlocked.current || shortcutsBlocked;

  const cancelSpy = useCallback(() => {
    if (pendingSpy.current !== null) clearTimeout(pendingSpy.current);
    pendingSpy.current = null;
  }, []);

  const lockProgrammaticScroll = useCallback((animated: boolean) => {
    cancelSpy();
    suppressedUntil.current = Date.now() + (animated ? 500 : FEED_SETTLE_MS);
  }, [cancelSpy]);

  const scrollToEnd = useCallback((animated: boolean) => {
    lockProgrammaticScroll(animated);
    scrollRef.current?.scrollToEnd({ animated });
  }, [lockProgrammaticScroll, scrollRef]);

  const interruptScroll = useCallback(() => {
    pinned.current = false;
    suppressedUntil.current = 0;
    activeCard.current = null;
  }, []);

  const selectFromMap = useCallback((workspaceId: string) => {
    pinned.current = true;
    activeCard.current = null;
    cancelSpy();
    selectWorkspace(workspaceId);
  }, [cancelSpy, selectWorkspace]);

  const getWebFeed = useCallback(() => Platform.OS === "web"
    ? scrollRef.current?.getScrollableNode() as unknown as FeedWebNode | undefined : undefined, [scrollRef]);

  const measureFeed = useCallback(() => {
    const web = getWebFeed();
    if (web?.querySelectorAll) {
      return {
        viewport: web.getBoundingClientRect(),
        scrollTop: web.scrollTop,
        cards: Array.from(web.querySelectorAll("[data-leader-card-ws]")).flatMap((node): FeedCard[] => {
          const workspaceId = node.getAttribute("data-leader-card-ws");
          const { top, bottom } = node.getBoundingClientRect();
          return workspaceId && bottom > top ? [{ workspaceId, top, bottom }] : [];
        }),
      };
    }
    const { scrollTop, height, columnTop } = nativeViewport.current;
    return {
      viewport: { top: 0, bottom: height },
      scrollTop,
      cards: orderedIds.flatMap((workspaceId): FeedCard[] => {
        const frame = nativeCards.current.get(workspaceId);
        return frame ? [{ workspaceId, top: frame.top + columnTop - scrollTop, bottom: frame.bottom + columnTop - scrollTop }] : [];
      }),
    };
  }, [getWebFeed, orderedIds]);

  const selectCard = useCallback((workspaceId: string) => {
    activeCard.current = workspaceId;
    setCardId(workspaceId);
    selectWorkspace(workspaceId);
  }, [selectWorkspace]);

  const onScroll = useCallback(({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    nativeViewport.current.scrollTop = nativeEvent.contentOffset.y;
    nativeViewport.current.height = nativeEvent.layoutMeasurement.height;
    if (Date.now() < suppressedUntil.current) {
      // Keep the lock alive through the end of smooth scrolling and wheel momentum.
      suppressedUntil.current = Math.max(suppressedUntil.current, Date.now() + FEED_SETTLE_MS);
      return;
    }
    if (pinned.current || spyBlocked.current) return;
    cancelSpy();
    pendingSpy.current = setTimeout(() => {
      pendingSpy.current = null;
      if (pinned.current || spyBlocked.current || Date.now() < suppressedUntil.current) return;
      const { cards, viewport } = measureFeed();
      if (viewport.bottom <= viewport.top) return;
      const card = closestFeedCard(cards, viewport);
      if (card) selectCard(card.workspaceId);
    }, LEADER_SCROLL_DEBOUNCE_MS);
  }, [cancelSpy, measureFeed, selectCard]);

  useEffect(() => {
    if (!chatVisible || drawerOpen) cancelSpy();
  }, [cancelSpy, chatVisible, drawerOpen]);

  useEffect(() => {
    if (Platform.OS === "web") return;
    const ids = new Set(orderedIds);
    for (const id of nativeCards.current.keys()) if (!ids.has(id)) nativeCards.current.delete(id);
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
    web.addEventListener("wheel", onWheel, { passive: true });
    web.addEventListener("touchstart", onTouchStart, { passive: true });
    web.addEventListener("touchmove", onTouchMove, { passive: true });
    return () => {
      web.removeEventListener("wheel", onWheel);
      web.removeEventListener("touchstart", onTouchStart);
      web.removeEventListener("touchmove", onTouchMove);
    };
  }, [chatVisible, getWebFeed, interruptScroll, paged]);

  useEffect(() => {
    if (Platform.OS !== "web" || shortcutsBlocked || !chatVisible || drawerOpen || orderedIds.length < 2) return;
    const browser = globalThis as unknown as {
      addEventListener?: (type: string, handler: (event: FeedKeyboardEvent) => void, capture: boolean) => void;
      removeEventListener?: (type: string, handler: (event: FeedKeyboardEvent) => void, capture: boolean) => void;
    };
    const onKeyDown = (event: FeedKeyboardEvent) => {
      if (keyBlocked.current) return;
      const direction = leaderShortcutDirection(event);
      if (!direction) return;
      const { cards, viewport, scrollTop } = measureFeed();
      if (cards.length < 2 || viewport.bottom <= viewport.top) return;
      const current = cards.findIndex((card) => card.workspaceId === activeCard.current);
      const visible = current < 0 ? closestFeedCard(cards, viewport) : undefined;
      const anchor = current >= 0 ? current : visible ? cards.indexOf(visible) : -1;
      const target = anchor >= 0 ? cards[(anchor + direction + cards.length) % cards.length]
        : direction > 0
          ? cards.find((card) => card.top >= viewport.bottom) ?? cards[0]
          : [...cards].reverse().find((card) => card.bottom <= viewport.top) ?? cards[cards.length - 1];
      event.preventDefault();
      event.stopPropagation();
      lockProgrammaticScroll(true);
      selectCard(target.workspaceId);
      scrollRef.current?.scrollTo({
        y: Math.max(0, scrollTop + (target.top + target.bottom - viewport.top - viewport.bottom) / 2),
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
    browser.addEventListener?.("keydown", onKeyDown, true);
    return () => browser.removeEventListener?.("keydown", onKeyDown, true);
  }, [chatVisible, drawerOpen, highlightOpacity, lockProgrammaticScroll, measureFeed, orderedIds.length, scrollRef, selectCard, shortcutsBlocked]);

  useEffect(() => () => {
    cancelSpy();
    highlightAnimation.current?.stop();
  }, [cancelSpy]);

  return {
    cardId, highlightId, highlightOpacity, onScroll, scrollToEnd, selectFromMap,
    onScrollBeginDrag: Platform.OS === "web" ? undefined : interruptScroll,
    setCardLayout: (workspaceId: string, y: number, height: number) => {
      if (Platform.OS !== "web") nativeCards.current.set(workspaceId, { top: y, bottom: y + height });
    },
    setColumnLayout: (y: number) => { nativeViewport.current.columnTop = y; },
  };
}

export function SecretaryScreen({ theme, navigation }: PluginScreenProps) {
  const { width: viewportWidth } = useWindowDimensions();
  const isCompact = viewportWidth < 640;
  const leaderSlate = useMemo(() => leaderSlatePalette(theme.colors.surface0), [theme.colors.surface0]);
  const useMobilePager = viewportWidth < 900;
  const useTabletSplit = viewportWidth >= 900 && viewportWidth < 1024;
  const paseo = usePaseo();
  const fetchAgenda = useRpc(listAgendaRpc);
  const upsertAgenda = useRpc(upsertAgendaItemRpc);
  const deleteAgenda = useRpc(deleteAgendaItemRpc);
  const listMemos = useRpc(listMemoDocsRpc);
  const getMemo = useRpc(getMemoDocRpc);
  const saveMemo = useRpc(saveMemoDocRpc);
  const saveMemoImage = useRpc(saveMemoImageRpc);
  const readMemoImage = useRpc(readMemoImageRpc);
  const readMemoImageByPath = useCallback(
    (relativePath: string) => readMemoImage({ relativePath }),
    [readMemoImage],
  );
  const deleteMemo = useRpc(deleteMemoDocRpc);
  const promoteMemo = useRpc(promoteMemoTaskRpc);
  const fetchFeed = useRpc(getSecretaryFeedRpc);
  const fetchModelCatalog = useRpc(getSecretaryModelCatalogRpc);
  const updateModelRpc = useRpc(updateSecretaryModelRpc);
  const sendMessageRpc = useRpc(sendSecretaryMessageRpc);
  const updateJevRpc = useRpc(updateJevConfigRpc);
  const reviewGoal = useRpc(reviewGoalRpc);
  const markReadRpc = useRpc(markInboxReadRpc);
  const clearReadRpc = useRpc(clearReadInboxRpc);
  const hostToast = PluginUi.useToast();

  const allProjectsQuery = useMemo(
    (): Query<PluginProjectSnapshot> & { groupBy?: undefined } => ({
      orderBy: (a, b) => a.displayName.localeCompare(b.displayName),
    }),
    [],
  );
  const projectRefs = useProjects(allProjectsQuery);
  const feedScrollRef = useRef<ScrollView | null>(null);
  const composerInputRef = useRef<TextInput | null>(null);
  const lastFocusSeqRef = useRef<number>(getSecretaryFocusSeq());

  const [mobilePageIndex, setMobilePageIndex] = useState<SecretaryPageIndex>(1);
  const [tabletView, setTabletView] = useState<"feed" | "map">("feed");
  const viewMode = useMobilePager
    ? secretaryPageModes[mobilePageIndex]
    : useTabletSplit ? tabletView : "feed";
  const [screenWidth, setScreenWidth] = useState(viewportWidth);
  const pageWidth = screenWidth || viewportWidth;
  const pagerRef = useRef<ScrollView | null>(null);
  const requestedMobilePage = useRef<SecretaryPageIndex>(1);
  const initialPagerOffset = useRef({ x: pageWidth, y: 0 });
  const pagerSettleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [leftAgendaOpen, setLeftAgendaOpen] = useState(true);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memoryButtonHovered, setMemoryButtonHovered] = useState(false);
  const [rightMapOpen, setRightMapOpen] = useState(true);
  const [selectedAgendaId, setSelectedAgendaId] = useState<string | null>(null);
  const [agendaDraftTitle, setAgendaDraftTitle] = useState("");
  const [agendaDraftNotes, setAgendaDraftNotes] = useState("");
  const [agendaDraftDue, setAgendaDraftDue] = useState("");
  const [savingAgendaEdit, setSavingAgendaEdit] = useState(false);
  const [showProcessed, setShowProcessed] = useState(false);
  const [focusedMapWsId, setFocusedMapWsId] = useState<string | null>(null);
  const [expandedReadWsIds, setExpandedReadWsIds] = useState<readonly string[]>([]);
  const [agenda, setAgenda] = useState<AgendaDocument | null>(null);
  const latestAgenda = useRef<AgendaDocument | null>(null);
  const latestAgendaUpsert = useRef(upsertAgenda);
  const reportBackgroundCompletionFailure = useRef((error: unknown) => {
    hostToast.show(error instanceof Error ? error.message : String(error), { variant: "error" });
  });
  const [agendaBucket, setAgendaBucket] = useState<AgendaBucket>("today");
  const [memoDocs, setMemoDocs] = useState<MemoDocSummary[] | null>(null);
  const memoWatchSequence = useRef(0);
  const [memoDocId, setMemoDocId] = useState<string | null>(null);
  const [memoDoc, setMemoDoc] = useState<MemoDoc | null>(null);
  const [memoLoadError, setMemoLoadError] = useState<string | null>(null);
  const [creatingMemo, setCreatingMemo] = useState(false);
  const missingMemoIds = useRef(new Set<string>());
  const memoNavigation = useRef(0);
  const memoEditor = useRef<MemoEditorHandle>(null);
  const memoFetchSequence = useRef(0);
  const agendaPaneWidth = useRef(new Animated.Value(264)).current;
  const [agendaClock, setAgendaClock] = useState(Date.now);
  const [todayDoneOpen, setTodayDoneOpen] = useState(false);
  const agendaBadgeScale = useRef(new Animated.Value(1)).current;
  const previousTodayDoneIds = useRef<Set<string> | null>(null);
  const [celebratingIds, setCelebratingIds] = useState<ReadonlySet<string>>(() => new Set());
  const completionTimers = useRef(new Map<string, ReturnType<typeof setTimeout> | null>());
  const agendaMounted = useRef(false);
  const [inboxItems, setInboxItems] = useState<readonly SecretaryInboxItem[]>([]);
  const [secretaryMessages, setSecretaryMessages] = useState<readonly SecretaryChatMessage[]>([]);
  const [secretaryAgentId, setSecretaryAgentId] = useState<string | null>(null);
  const [secretaryStatus, setSecretaryStatus] = useState<
    "not_started" | "idle" | "running" | "error"
  >("not_started");
  const [secretaryActivityLabel, setSecretaryActivityLabel] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<readonly RoutingReceipt[]>([]);
  const [leaderRoster, setLeaderRoster] = useState<readonly LeaderRosterEntry[]>([]);
  const [runningLeaders, setRunningLeaders] = useState<readonly RunningLeader[]>([]);
  const [mentionableLeaders, setMentionableLeaders] = useState<readonly MentionableLeader[]>([]);
  const [jevStatus, setJevStatus] = useState<JevStatus | null>(null);
  const [runningCount, setRunningCount] = useState(0);
  const [loadingFeed, setLoadingFeed] = useState(false);
  const feedRequestSequence = useRef(0);
  const appliedFeedSequence = useRef(0);
  const [lastWsId, setLastWsId] = useState<string | null>(() => getLastWorkspaceId());

  const [quoteTargetWsId, setQuoteTargetWsId] = useState<string | null>(null);
  const [composerText, setComposerText] = useState("");
  const [composerFocused, setComposerFocused] = useState(false);
  const [composerHeight, setComposerHeight] = useState(24);
  const [compactComposerHeight, setCompactComposerHeight] = useState(24);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [pastedImages, setPastedImages] = useState<
    readonly { id: string; dataUrl: string; data: string; mimeType: string }[]
  >([]);
  const [sending, setSending] = useState(false);

  const [jevEditorOpen, setJevEditorOpen] = useState(false);
  const [jevKeyDraft, setJevKeyDraft] = useState("");
  const [jevEndpointDraft, setJevEndpointDraft] = useState(
    "https://api.typesafe.ai/v1/systemone",
  );
  const [savingJev, setSavingJev] = useState(false);

  const [openComposerPopover, setOpenComposerPopover] = useState<
    "model" | "thinking" | "mode" | null
  >(null);
  const [modelSearch, setModelSearch] = useState("");
  const [currentModel, setCurrentModel] = useState<SecretaryCurrentModel | null>(null);
  const [modelProfiles, setModelProfiles] = useState<readonly SecretaryProfileOption[]>([]);
  const [modelProviders, setModelProviders] = useState<readonly SecretaryProviderOption[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [savingModel, setSavingModel] = useState(false);

  const [dispatchingItemId, setDispatchingItemId] = useState<string | null>(null);
  const [dispatchBusy, setDispatchBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ dataUrl: string; caption: string } | null>(null);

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

  const clearPagerSettle = useCallback(() => {
    if (pagerSettleTimer.current !== null) clearTimeout(pagerSettleTimer.current);
    pagerSettleTimer.current = null;
  }, []);

  useLayoutEffect(() => {
    if (!useMobilePager || !pagerRef.current) return;
    const pager = pagerRef.current;
    if (Platform.OS === "web") {
      // React Native Web adds snap targets around each child when pagingEnabled is set.
      const content = pager.getInnerViewNode() as {
        children: ArrayLike<{ style: { scrollSnapStop: string } }>;
      } | null;
      for (const page of Array.from(content?.children ?? [])) {
        page.style.scrollSnapStop = "always";
      }
    }
    // Set the offset before the first paint and restore it after width changes.
    pager.scrollTo({ x: requestedMobilePage.current * pageWidth, animated: false });
    setMobilePageIndex(requestedMobilePage.current);
    return clearPagerSettle;
  }, [clearPagerSettle, pageWidth, useMobilePager, viewportWidth]);

  const handlePagerScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset } = event.nativeEvent;
    clearPagerSettle();
    pagerSettleTimer.current = setTimeout(() => {
      pagerSettleTimer.current = null;
      // Commit only once the native snap or programmatic animation finishes.
      const page = Math.max(0, Math.min(2, Math.round(contentOffset.x / pageWidth))) as SecretaryPageIndex;
      requestedMobilePage.current = page;
      setMobilePageIndex(page);
      if (page !== 1) {
        composerInputRef.current?.blur();
        setOpenComposerPopover(null);
        setJevEditorOpen(false);
      }
    }, 120);
  }, [clearPagerSettle, pageWidth]);

  const scrollToMobilePage = useCallback((page: SecretaryPageIndex) => {
    clearPagerSettle();
    requestedMobilePage.current = page;
    pagerRef.current?.scrollTo({ x: page * pageWidth, animated: true });
  }, [clearPagerSettle, pageWidth]);

  const showAgenda = useCallback(() => {
    setLeftAgendaOpen(true);
    if (useMobilePager) scrollToMobilePage(0);
  }, [scrollToMobilePage, useMobilePager]);

  useEffect(() => {
    setSecretaryScreenActive(true);
    return () => setSecretaryScreenActive(false);
  }, []);

  useEffect(() => {
    void loadModelCatalog();
  }, [loadModelCatalog]);

  const didHandleInitialFocus = useRef(false);
  useEffect(() => {
    const syncNavigation = () => {
      setLastWsId(getLastWorkspaceId());
      const agendaSeq = getSecretaryAgendaFocusSeq();
      if (agendaSeq !== handledAgendaFocusSeq) {
        handledAgendaFocusSeq = agendaSeq;
        showAgenda();
        return;
      }
      const seq = getSecretaryFocusSeq();
      if (seq !== lastFocusSeqRef.current) {
        lastFocusSeqRef.current = seq;
        if (useMobilePager) scrollToMobilePage(1);
        else setTabletView("feed");
        focusComposer();
      }
    };
    if (!didHandleInitialFocus.current) {
      didHandleInitialFocus.current = true;
      if (getSecretaryAgendaFocusSeq() !== handledAgendaFocusSeq) syncNavigation();
      else if (!useMobilePager) focusComposer();
    }
    return subscribeSecretaryNav(syncNavigation);
  }, [focusComposer, scrollToMobilePage, showAgenda, useMobilePager]);

  // Rich chat images use delegated zoom. The separate map panel owns its
  // thumbnails and must receive their pointer events through to its lightbox.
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
      setLightbox({ dataUrl: src, caption: target.alt || "" });
    };
    el.addEventListener("click", onClick);
    return () => {
      el.removeEventListener?.("click", onClick);
    };
  }, [useMobilePager]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2800);
  }, []);

  const updateAgenda = useCallback((next: AgendaDocument) => {
    if (latestAgenda.current && next.revision < latestAgenda.current.revision) return;
    latestAgenda.current = next;
    setAgenda(next);
  }, []);

  useEffect(() => {
    latestAgendaUpsert.current = upsertAgenda;
    reportBackgroundCompletionFailure.current = (error) => {
      hostToast.show(error instanceof Error ? error.message : String(error), { variant: "error" });
    };
  }, [hostToast, upsertAgenda]);

  useEffect(() => {
    agendaMounted.current = true;
    const timers = completionTimers.current;
    return () => {
      agendaMounted.current = false;
      for (const [id, timer] of timers) {
        if (timer === null) continue;
        clearTimeout(timer);
        const item = latestAgenda.current?.items.find((entry) => entry.id === id);
        if (item && item.status !== "done" && item.bucket !== "memo") {
          void latestAgendaUpsert.current({ id, title: item.title, status: "done" })
            .catch((error: unknown) => reportBackgroundCompletionFailure.current(error));
        }
      }
      timers.clear();
    };
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const now = Date.now();
      setAgendaClock(now);
      timer = setTimeout(tick, 60_000 - (now % 60_000));
    };
    tick();
    return () => clearTimeout(timer);
  }, []);

  const emptySub = useMemo(() => ({}), []);
  useSubscription(
    watchAgendaSubscription,
    emptySub,
    useCallback((event: { agenda: AgendaDocument }) => {
      updateAgenda(event.agenda);
    }, [updateAgenda]),
  );
  const memoSubscription = useSubscription(
    watchMemoDocsSubscription,
    emptySub,
    useCallback(({ docs }: { docs: MemoDocSummary[] }) => {
      memoWatchSequence.current++;
      setMemoDocs(docs);
    }, []),
  );

  useEffect(() => {
    if (agendaBucket !== "memo") return;
    let active = true;
    const sequence = memoWatchSequence.current;
    void listMemos({}).then(({ docs }) => {
      if (active && sequence === memoWatchSequence.current) setMemoDocs(docs);
    }).catch((error: unknown) => {
      if (active && sequence === memoWatchSequence.current) showToast(String(error));
    });
    return () => { active = false; };
  }, [agendaBucket, listMemos, showToast]);

  const memoSummary = memoDocs?.find(({ id }) => id === memoDocId);
  useEffect(() => {
    if (!memoDocId) return;
    const sequence = ++memoFetchSequence.current;
    void getMemo({ id: memoDocId }).then(({ doc }) => {
      if (sequence !== memoFetchSequence.current) return;
      setMemoLoadError(doc ? null : "这篇备忘已不存在");
      if (doc) {
        missingMemoIds.current.delete(memoDocId);
        setMemoDoc((current) => current?.id === doc.id && current.updatedAt > doc.updatedAt ? current : doc);
      } else {
        missingMemoIds.current.add(memoDocId);
      }
    }).catch((error: unknown) => {
      if (sequence === memoFetchSequence.current) setMemoLoadError(String(error));
    });
    return () => { memoFetchSequence.current++; };
  }, [getMemo, memoDocId, memoSummary]);

  useEffect(() => {
    const target = memoDocId ? (viewportWidth < 1100 ? Math.min(480, viewportWidth - 360) : 520) : 264;
    const animation = Animated.timing(agendaPaneWidth, {
      toValue: Math.max(264, Math.min(target, screenWidth - 240)),
      duration: 200,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [agendaPaneWidth, memoDocId, screenWidth, viewportWidth]);

  const refreshFeed = useCallback(
    async (silent = false) => {
      const requestSequence = ++feedRequestSequence.current;
      if (!silent) setLoadingFeed(true);
      try {
        const [feedRes, agendaRes] = await Promise.all([
          fetchFeed({}),
          latestAgenda.current ? Promise.resolve(null) : fetchAgenda({}),
        ]);
        if (requestSequence < appliedFeedSequence.current) return;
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
        setRunningLeaders(feedRes.runningLeaders ?? []);
        setMentionableLeaders(feedRes.mentionableLeaders ?? []);
        setJevStatus(feedRes.jevStatus);
        setRunningCount(feedRes.runningCount);
        if (agendaRes) updateAgenda(agendaRes.agenda);
      } catch {
        // Ignore transient fetch errors
      } finally {
        if (!silent) setLoadingFeed(false);
      }
    },
    [fetchAgenda, fetchFeed, updateAgenda],
  );

  const runningRosterCount = useMemo(
    () => leaderRoster.filter((entry) => entry.liveState === "running").length,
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
    (workspaceId: string) => {
      navigation?.openWorkspace({ workspaceId });
    },
    [navigation],
  );

  const unreadCount = useMemo(
    () => inboxItems.filter((i) => i.unread).length,
    [inboxItems],
  );
  const readCount = useMemo(
    () => inboxItems.filter((i) => !i.unread).length,
    [inboxItems],
  );

  const inboxMapEntry = useMemo<LeaderRosterEntry | null>(() => {
    if (!focusedMapWsId || leaderRoster.some((entry) => entry.workspaceId === focusedMapWsId)) return null;
    const item = inboxItems.find((entry) => entry.workspaceId === focusedMapWsId);
    if (!item) return null;
    const nodes = item.plan?.nodes ?? [];
    return {
      workspaceId: item.workspaceId,
      workspaceTitle: item.workspaceTitle,
      liveState: item.kind,
      runningAgentCount: 0,
      runningWorkerCount: 0,
      activityLabel: null,
      startedAt: null,
      plan: item.plan,
      done: nodes.filter((node) => node.status === "done").length,
      total: nodes.length,
      updatedAt: item.updatedAt,
    };
  }, [focusedMapWsId, inboxItems, leaderRoster]);
  const activeMapEntry =
    leaderRoster.find((entry) => entry.workspaceId === focusedMapWsId) ??
    inboxMapEntry ??
    leaderRoster.find((entry) => entry.liveState === "running" && entry.plan) ??
    leaderRoster.find((entry) => entry.plan) ??
    leaderRoster[0] ?? null;
  const mapRoster = inboxMapEntry ? [...leaderRoster, inboxMapEntry] : leaderRoster;
  const rosterPlanIds = useMemo(
    () => new Set(leaderRoster.filter((entry) => entry.plan).map((entry) => entry.workspaceId)),
    [leaderRoster],
  );

  const showLeftAgenda = !useMobilePager && leftAgendaOpen;
  const showSplitMap = !useMobilePager && !useTabletSplit && rightMapOpen && mapRoster.length > 0 &&
    (!showLeftAgenda || !memoDocId || screenWidth >= 1240);
  // Scroll, shortcuts and map clicks share focusedMapWsId. A visible map also
  // has a rendered default selection before any of those interactions.
  const currentMentionWorkspaceId = showSplitMap || viewMode === "map"
    ? activeMapEntry?.workspaceId ?? null
    : focusedMapWsId;

  const quoteTarget = useMemo(() => {
    if (!quoteTargetWsId) return null;
    const fromMention = mentionableLeaders.find((m) => m.workspaceId === quoteTargetWsId);
    if (fromMention) return fromMention;
    const fromInbox = inboxItems.find((i) => i.workspaceId === quoteTargetWsId);
    if (fromInbox?.agentId) {
      return {
        workspaceId: fromInbox.workspaceId,
        workspaceTitle: fromInbox.workspaceTitle,
        agentId: fromInbox.agentId,
        running: false,
      };
    }
    return null;
  }, [inboxItems, mentionableLeaders, quoteTargetWsId]);

  // Detect active `@query` at the end of composerText for instant Leader @mention autocomplete
  const activeMentionMatch = useMemo(() => {
    const m = composerText.match(/(?:^|\s)@([^\s@]*)$/);
    return m ? { full: m[0], query: m[1] ?? "" } : null;
  }, [composerText]);

  const mentionQuery = activeMentionMatch?.query;
  const filteredMentions = useMemo(
    () => mentionQuery === undefined ? [] : filterLeaderMentions(mentionableLeaders, mentionQuery, currentMentionWorkspaceId),
    [currentMentionWorkspaceId, mentionQuery, mentionableLeaders],
  );
  const mentionIndex = clampMentionIndex(mentionIdx, filteredMentions.length);

  useLayoutEffect(() => {
    setMentionIdx(0);
  }, [currentMentionWorkspaceId, mentionQuery]);

  const handlePickMention = useCallback(
    (leader: MentionableLeader) => {
      setQuoteTargetWsId(leader.workspaceId);
      setComposerText((prev) => prev.replace(/(?:^|\s)@([^\s@]*)$/, (m) => (m.startsWith(" ") ? " " : "")).trimStart());
      setMentionIdx(0);
      focusComposer();
    },
    [focusComposer],
  );

  const mergedFeed = useMemo<MergedFeedEntry[]>(() => {
    const entries: MergedFeedEntry[] = [];
    for (const item of inboxItems) {
      if (!item.unread && !showProcessed) continue;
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
    entries.sort((a, b) => a.sortTime.localeCompare(b.sortTime));
    return entries;
  }, [inboxItems, receipts, secretaryMessages, showProcessed]);

  const leaderCardIds = useMemo(() => mergedFeed.flatMap((entry) =>
    entry.type === "leader" ? [entry.item.workspaceId] : []), [mergedFeed]);
  const {
    cardId: focusedFeedCardId, highlightId: highlightedLeaderId, highlightOpacity,
    onScroll: handleFeedScroll, onScrollBeginDrag: handleFeedScrollBeginDrag, scrollToEnd: scrollFeedToEnd,
    selectFromMap: selectMapLeader, setCardLayout, setColumnLayout,
  } = useLeaderFeedNavigation({
    scrollRef: feedScrollRef,
    orderedIds: leaderCardIds,
    chatVisible: viewMode === "feed",
    paged: useMobilePager,
    drawerOpen: memoryOpen,
    shortcutsBlocked: Boolean(openComposerPopover || jevEditorOpen || lightbox || (activeMentionMatch && filteredMentions.length)),
    selectWorkspace: setFocusedMapWsId,
  });

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void refreshFeed(false).then(() => {
      if (!cancelled) timer = setTimeout(() => scrollFeedToEnd(false), 120);
    });
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [refreshFeed, scrollFeedToEnd]);

  // Support Cmd+V / Ctrl+V image pasting anywhere on the Secretary screen (capture phase on window)
  useEffect(() => {
    if (memoryOpen) return;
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
      // Don't hijack pastes inside other inputs (e.g. agenda quick-add or Jev key input)
      const activeEl = win.document?.activeElement as
        | { tagName?: string; closest?: (selector: string) => unknown }
        | null
        | undefined;
      // Window capture runs before the editor's paste listener. Leave editor pastes to it.
      if (evt.target?.closest?.("[data-memo-rich-editor]") || activeEl?.closest?.("[data-memo-rich-editor]")) return;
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
      for (const { blob, mimeType } of imageBlobs) {
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = typeof reader.result === "string" ? reader.result : "";
          if (!dataUrl) return;
          void compressDataUrlIfNeeded(dataUrl, mimeType).then((compressed) => {
            if (!compressed.data) return;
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
  }, [memoryOpen, showToast]);

  const expandedReadSet = useMemo(() => new Set(expandedReadWsIds), [expandedReadWsIds]);

  const latestReplyableLeader = useMemo<SecretaryInboxItem | null>(() => {
    const replyable = inboxItems.filter((i) => i.unread && Boolean(i.agentId));
    if (replyable.length === 0) return null;
    const sorted = [...replyable].sort((a, b) =>
      (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
    );
    return sorted[0] ?? null;
  }, [inboxItems]);

  const handleToggleRead = useCallback(
    async (item: SecretaryInboxItem) => {
      const nextRead = item.unread;
      setInboxItems((prev) =>
        prev.map((it) =>
          it.workspaceId === item.workspaceId ? { ...it, unread: !nextRead } : it,
        ),
      );
      if (nextRead) {
        setExpandedReadWsIds((prev) => prev.filter((id) => id !== item.workspaceId));
        if (quoteTargetWsId === item.workspaceId) {
          setQuoteTargetWsId(null);
        }
      }
      try {
        await markReadRpc({
          workspaceId: item.workspaceId,
          read: nextRead,
          markerAt: nextRead ? item.updatedAt ?? new Date().toISOString() : null,
        });
      } catch {
        void refreshFeed(true);
      }
    },
    [markReadRpc, quoteTargetWsId, refreshFeed],
  );

  const handleMarkAllRead = useCallback(async () => {
    const unread = inboxItems.filter((i) => i.unread);
    if (unread.length === 0) return;
    setInboxItems((prev) => prev.map((it) => ({ ...it, unread: false })));
    setExpandedReadWsIds([]);
    setQuoteTargetWsId(null);
    await Promise.all(
      unread.map((it) =>
        markReadRpc({
          workspaceId: it.workspaceId,
          read: true,
          markerAt: it.updatedAt ?? new Date().toISOString(),
        }).catch(() => {}),
      ),
    );
    showToast("已全部折叠为已读");
  }, [inboxItems, markReadRpc, showToast]);

  const handleClearRead = useCallback(async () => {
    const readIds = inboxItems.filter((i) => !i.unread).map((i) => i.workspaceId);
    if (readIds.length === 0) return;
    try {
      await clearReadRpc({ workspaceIds: readIds });
      setExpandedReadWsIds([]);
      showToast(`已清空 ${readIds.length} 条已读记录`);
      await refreshFeed(true);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e));
    }
  }, [clearReadRpc, inboxItems, refreshFeed, showToast]);

  const handleRedirectToSecretary = useCallback(
    async (text: string) => {
      if (sending) return;
      setSending(true);
      try {
        await sendMessageRpc({ message: text, forceSecretary: true });
        showToast("已改发给 ✦ 秘书");
        await refreshFeed(true);
        setTimeout(() => scrollFeedToEnd(true), 80);
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
      } finally {
        setSending(false);
      }
    },
    [refreshFeed, scrollFeedToEnd, sendMessageRpc, sending, showToast],
  );

  const handleRedirectToLeader = useCallback(
    async (text: string, target: SecretaryInboxItem) => {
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
        });
        setExpandedReadWsIds((prev) => prev.filter((id) => id !== target.workspaceId));
        showToast(`已改发给「${target.workspaceTitle}」Leader`);
        await refreshFeed(true);
        setTimeout(() => scrollFeedToEnd(true), 80);
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
      } finally {
        setSending(false);
      }
    },
    [refreshFeed, scrollFeedToEnd, sendMessageRpc, sending, showToast],
  );

  const handleSend = useCallback(async () => {
    const clean = composerText.trim();
    const hasImages = pastedImages.length > 0;
    if ((!clean && !hasImages) || sending) return;
    setSending(true);
    try {
      const res = await sendMessageRpc({
        message: clean,
        images: hasImages
          ? pastedImages.map((img) => ({ data: img.data, mimeType: img.mimeType }))
          : undefined,
        explicitTarget:
          quoteTarget && quoteTarget.agentId
            ? {
                workspaceId: quoteTarget.workspaceId,
                agentId: quoteTarget.agentId,
                workspaceTitle: quoteTarget.workspaceTitle,
              }
            : null,
      });
      setComposerText("");
      setPastedImages([]);
      setQuoteTargetWsId(null);

      if (res.routedTo === "leader") {
        if (res.targetWorkspaceId) {
          const targetId = res.targetWorkspaceId;
          setExpandedReadWsIds((prev) => prev.filter((id) => id !== targetId));
        }
        const suffix =
          res.via === "jev" && res.confidence != null
            ? `（Jev ${Math.round(res.confidence * 100)}% · ${res.latencyMs ?? 0}ms）`
            : "（引用直发）";
        showToast(`已转发给「${res.targetTitle ?? "Leader"}」${suffix}`);
      } else if (res.jevError) {
        showToast("Jev 不可用，已自动交给 ✦ 秘书处理");
      } else {
        showToast(
          res.via === "jev"
            ? `已交给 ✦ 秘书（Jev · ${res.latencyMs ?? 0}ms）`
            : "已发给 ✦ 秘书",
        );
      }

      await refreshFeed(true);
      setTimeout(() => scrollFeedToEnd(true), 80);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  }, [composerText, pastedImages, quoteTarget, refreshFeed, scrollFeedToEnd, sendMessageRpc, sending, showToast]);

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

  const handleSaveJevKey = useCallback(async () => {
    const key = jevKeyDraft.trim();
    if (!key) return;
    setSavingJev(true);
    try {
      const res = await updateJevRpc({
        apiKey: key,
        endpoint: jevEndpointDraft.trim() || undefined,
      });
      setJevStatus(res.jevStatus);
      setJevKeyDraft("");
      setJevEditorOpen(false);
      showToast("Jev Key 已更新，下次发送立即生效");
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingJev(false);
    }
  }, [jevEndpointDraft, jevKeyDraft, showToast, updateJevRpc]);

  const handleReview = useCallback(
    async (item: SecretaryInboxItem, approved: boolean) => {
      if (!item.goalNodeId) return;
      setSending(true);
      try {
        await reviewGoal({
          workspaceId: item.workspaceId,
          nodeId: item.goalNodeId,
          approved,
          comment: approved ? "在秘书主屏确认验收通过" : "在秘书主屏打回修改",
        });
        await markReadRpc({
          workspaceId: item.workspaceId,
          read: true,
          markerAt: new Date().toISOString(),
        }).catch(() => {});
        showToast(
          approved ? `「${item.workspaceTitle}」已验收通过` : `「${item.workspaceTitle}」已打回修改`,
        );
        await refreshFeed(true);
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
      } finally {
        setSending(false);
      }
    },
    [markReadRpc, refreshFeed, reviewGoal, showToast],
  );

  const handleOpenAgendaItem = useCallback((item: AgendaItem) => {
    setSelectedAgendaId((prev) => {
      if (prev === item.id) return null;
      setAgendaDraftTitle(item.title);
      setAgendaDraftNotes(item.notes ?? "");
      setAgendaDraftDue(item.dueLabel ?? "");
      return item.id;
    });
    setDispatchingItemId((prev) => (prev && prev !== item.id ? null : prev));
  }, []);

  const handleSaveAgendaDetail = useCallback(
    async (
      item: AgendaItem,
      overrides?: { dueLabel?: string },
    ) => {
      const nextTitle = agendaDraftTitle.trim() || item.title;
      const nextNotes = agendaDraftNotes.trim();
      const nextDue = (overrides?.dueLabel ?? agendaDraftDue).trim();
      if (
        nextTitle === item.title &&
        nextNotes === (item.notes ?? "").trim() &&
        nextDue === item.dueLabel.trim()
      ) {
        return true;
      }
      setSavingAgendaEdit(true);
      try {
        const res = await upsertAgenda({
          id: item.id,
          title: nextTitle,
          notes: nextNotes,
          dueLabel: nextDue,
        });
        updateAgenda(res.agenda);
        return true;
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
        return false;
      } finally {
        setSavingAgendaEdit(false);
      }
    },
    [agendaDraftDue, agendaDraftNotes, agendaDraftTitle, showToast, updateAgenda, upsertAgenda],
  );

  const clearCelebration = (id: string) => {
    setCelebratingIds((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  };

  const celebrateAgendaDone = (item: AgendaItem) => {
    if (completionTimers.current.has(item.id)) return;
    setSelectedAgendaId((id) => (id === item.id ? null : id));
    setDispatchingItemId((id) => (id === item.id ? null : id));
    setCelebratingIds((current) => new Set(current).add(item.id));
    const timer = setTimeout(async () => {
      completionTimers.current.set(item.id, null);
      try {
        const current = latestAgenda.current?.items.find((entry) => entry.id === item.id);
        if (!current || current.status === "done" || current.bucket === "memo") return;
        const res = await latestAgendaUpsert.current({ id: item.id, title: current.title, status: "done" });
        if (agendaMounted.current) updateAgenda(res.agenda);
      } catch (e) {
        if (agendaMounted.current) showToast(e instanceof Error ? e.message : String(e));
        else reportBackgroundCompletionFailure.current(e);
      } finally {
        completionTimers.current.delete(item.id);
        if (agendaMounted.current) clearCelebration(item.id);
      }
    }, AGENDA_COMPLETION_MS);
    completionTimers.current.set(item.id, timer);
  };

  const closeMemo = async () => {
    try {
      await memoEditor.current?.flush();
      memoNavigation.current++;
      setMemoDocId(null);
      setMemoDoc(null);
      setMemoLoadError(null);
      return true;
    } catch {
      return false;
    }
  };

  const openMemo = (id: string, doc?: MemoDoc) => {
    memoNavigation.current++;
    setAgendaBucket("memo");
    setTodayDoneOpen(false);
    setMemoLoadError(null);
    setMemoDoc(doc ?? null);
    setMemoDocId(id);
  };

  const saveNewMemo = async (content: string) => {
    const result = await saveMemo({ content });
    if (result.status !== "saved") throw new Error("无法创建新备忘");
    return result.doc;
  };

  const createMemo = async () => {
    if (creatingMemo) return;
    const navigationVersion = memoNavigation.current;
    setCreatingMemo(true);
    try {
      const doc = await saveNewMemo("# 新备忘\n\n## 任务清单\n- [ ] ");
      if (agendaMounted.current && memoNavigation.current === navigationVersion) openMemo(doc.id, doc);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e));
    } finally {
      setCreatingMemo(false);
    }
  };

  const todayMemoTasks = useMemo(() => new Set(
    (agenda?.items ?? []).flatMap(({ status, bucket, memoRef }) =>
      status !== "done" && bucket === "today" && memoRef?.docId === memoDocId ? [memoRef.taskText] : [],
    ),
  ), [agenda, memoDocId]);

  const handleRestoreAgenda = useCallback(
    async (item: AgendaItem) => {
      try {
        const res = await upsertAgenda({ id: item.id, title: item.title, status: "todo" });
        updateAgenda(res.agenda);
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
      }
    },
    [showToast, updateAgenda, upsertAgenda],
  );

  const handleDeleteAgenda = useCallback(
    async (id: string) => {
      try {
        const res = await deleteAgenda({ id });
        updateAgenda(res.agenda);
      } catch {
        // Ignore
      }
    },
    [deleteAgenda, updateAgenda],
  );

  const handleDispatchToProject = useCallback(
    async (item: AgendaItem, project: PluginProjectSnapshot) => {
      setDispatchBusy(true);
      try {
        const created = await paseo.projects.ref(project.ref).createWorkspace({
          source: { kind: "directory", path: project.rootPath },
          title: item.title,
        });
        await upsertAgenda({
          id: item.id,
          title: item.title,
          kind: "agent",
          status: "in_progress",
          workspaceId: created.id,
        });
        setDispatchingItemId(null);
        showToast(`已为「${item.title}」创建任务工作区`);
        openWorkspaceById(created.id);
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
      } finally {
        setDispatchBusy(false);
      }
    },
    [openWorkspaceById, paseo, showToast, upsertAgenda],
  );

  const todayAgenda = useMemo(() => {
    const now = new Date(agendaClock);
    const runningIds = new Set(runningLeaders.map((leader) => leader.workspaceId));
    return (agenda?.items ?? [])
      .filter((item) => item.status !== "done" && item.bucket !== "memo")
      .map((item) => {
        const due = item.dueLabel.trim();
        const badge = extractAgendaTimeBadge(due || item.title, now);
        const timeDisplay = due || badge?.label || "";
        const timeUrgent = badge?.urgent ?? false;
        const linkedRunning = !!item.workspaceId && runningIds.has(item.workspaceId);
        const priority = timeUrgent ? 0 : timeDisplay ? 1 : linkedRunning ? 2 : 3;
        return { item, timeDisplay, timeUrgent, linkedRunning, priority };
      })
      .sort((a, b) => a.priority - b.priority || b.item.updatedAt.localeCompare(a.item.updatedAt));
  }, [agenda, agendaClock, runningLeaders]);

  const todayCount = todayAgenda.filter(({ item }) => !celebratingIds.has(item.id)).length;
  const todayDoneItems = useMemo(() => {
    const midnight = new Date(agendaClock);
    midnight.setHours(0, 0, 0, 0);
    const tomorrow = new Date(midnight);
    tomorrow.setDate(tomorrow.getDate() + 1);
    return (agenda?.items ?? [])
      .flatMap((item) => {
        if (item.bucket !== "today" || item.status !== "done" || !item.completedAt) return [];
        const time = Date.parse(item.completedAt);
        return time >= midnight.getTime() && time < tomorrow.getTime() ? [{ item, time }] : [];
      })
      .sort((a, b) => b.time - a.time);
  }, [agenda, agendaClock]);

  useEffect(() => {
    if (!agenda) return;
    const previous = previousTodayDoneIds.current;
    previousTodayDoneIds.current = new Set(todayDoneItems.map(({ item }) => item.id));
    if (todayDoneItems.length === 0) setTodayDoneOpen(false);
    if (!previous || !todayDoneItems.some(({ item }) => !previous.has(item.id))) return;
    agendaBadgeScale.stopAnimation();
    agendaBadgeScale.setValue(1);
    Animated.sequence([
      Animated.timing(agendaBadgeScale, { toValue: 1.16, duration: 105, useNativeDriver: false }),
      Animated.timing(agendaBadgeScale, { toValue: 1, duration: 145, useNativeDriver: false }),
    ]).start();
  }, [agenda, agendaBadgeScale, todayDoneItems]);

  const closeAgenda = async () => {
    if (memoDocId && !(await closeMemo())) return;
    memoNavigation.current++;
    setTodayDoneOpen(false);
    setLeftAgendaOpen(false);
  };
  const agendaPanel = (
    <Animated.View
      testID="secretary-agenda-pane"
      style={[
        useMobilePager
          ? styles.fullWidthPane
          : [styles.leftAgendaPane, { width: agendaPaneWidth }],
        { backgroundColor: theme.colors.surface0, borderRightColor: theme.colors.border },
      ]}
    >
      <View style={[styles.leftAgendaHeader, { borderBottomColor: theme.colors.border }]}>
        <View accessibilityRole="tablist" style={styles.leftAgendaTitleRow}>
          {([
            { bucket: "today", label: "今日", count: todayCount },
            { bucket: "memo", label: "备忘", count: memoDocs?.length ?? 0 },
          ] as const).map(({ bucket, label, count }) => {
            const selected = agendaBucket === bucket;
            return (
              <Pressable
                key={bucket}
                testID={`secretary-${bucket}-tab`}
                accessibilityRole="tab"
                accessibilityLabel={label}
                accessibilityState={{ selected }}
                aria-selected={selected}
                onPress={async () => {
                  if (selected) return;
                  if (memoDocId && !(await closeMemo())) return;
                  memoNavigation.current++;
                  setAgendaBucket(bucket);
                  setTodayDoneOpen(false);
                  setSelectedAgendaId(null);
                  setDispatchingItemId(null);
                }}
                style={[
                  styles.agendaTab,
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
                {count > 0 ? (
                  <Text style={[styles.leftAgendaCountText, { color: theme.colors.foregroundMuted }]}>
                    {count}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>
        <View style={styles.agendaHeaderActions}>
          {todayDoneItems.length > 0 ? (
            <Animated.View style={{ transform: [{ scale: agendaBadgeScale }] }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`今日战绩 ${todayDoneItems.length}`}
                accessibilityState={{ expanded: todayDoneOpen }}
                aria-expanded={todayDoneOpen}
                onPress={() => setTodayDoneOpen((open) => !open)}
                style={styles.agendaBadge}
              >
                <Text style={[styles.agendaBadgeText, { color: theme.colors.statusSuccess }]}>
                  ✓ {todayDoneItems.length}
                </Text>
              </Pressable>
            </Animated.View>
          ) : null}
          {!useMobilePager ? (
            <Pressable accessibilityRole="button" accessibilityLabel="关闭待办面板" onPress={closeAgenda} hitSlop={8}>
              <Text style={[styles.rightPaneClose, { color: theme.colors.foregroundMuted }]}>×</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {memoDocId ? (
        memoDoc?.id === memoDocId ? (
          <>
          {memoLoadError ? (
            <View style={styles.memoWarning}>
              <Text style={[styles.leftTodoMiniBtnText, { color: theme.colors.foregroundMuted }]}>{memoLoadError}</Text>
              {missingMemoIds.current.has(memoDocId) ? (
                <Pressable accessibilityRole="button" onPress={() => memoEditor.current?.recover()}>
                  <Text style={[styles.leftTodoMiniBtnText, { color: theme.colors.accent }]}>另存为新备忘</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
          <MemoWysiwygEditor
            key={memoDocId}
            ref={memoEditor}
            doc={memoDoc}
            theme={theme}
            todayTaskTexts={todayMemoTasks}
            onBack={() => { void closeMemo(); }}
            onError={showToast}
            onSaveImage={saveMemoImage}
            onReadImage={readMemoImageByPath}
            onPreviewImage={(dataUrl, caption) => setLightbox({ dataUrl, caption })}
            onSave={(content, baseRevision) => saveMemo({ id: memoDocId, content, baseRevision })}
            onSaveCopy={saveNewMemo}
            onOpenCopy={(copy) => {
              if (!agendaMounted.current) return;
              openMemo(copy.id, copy);
              showToast("草稿已另存，原备忘未被覆盖");
            }}
            onDelete={async () => {
              const navigationVersion = memoNavigation.current;
              await deleteMemo({ id: memoDocId });
              missingMemoIds.current.add(memoDocId);
              if (memoNavigation.current !== navigationVersion) return;
              memoNavigation.current++;
              setMemoDocId(null);
              setMemoDoc(null);
              setMemoLoadError(null);
            }}
            onPromote={async (taskText) => {
              const { agenda: next } = await promoteMemo({ docId: memoDocId, taskText });
              updateAgenda(next);
              showToast("已迁入今日待办");
            }}
          />
          </>
        ) : (
          <View style={styles.leftAgendaEmpty}>
            <Pressable accessibilityRole="button" onPress={() => { void closeMemo(); }}>
              <Text style={{ color: theme.colors.foreground }}>← 返回</Text>
            </Pressable>
            {memoLoadError ? (
              <Text style={{ color: theme.colors.foregroundMuted }}>{memoLoadError}</Text>
            ) : <ActivityIndicator color={theme.colors.foregroundMuted} />}
          </View>
        )
      ) : agendaBucket === "today" ? (
      <ScrollView
        key={agendaBucket}
        style={styles.leftAgendaScroll}
        contentContainerStyle={styles.leftAgendaScrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {todayAgenda.length === 0 ? (
          <View style={styles.leftAgendaEmpty}>
            <Text style={[styles.leftAgendaEmptyTitle, { color: theme.colors.foregroundMuted }]}>
              今日已清零
            </Text>
            <Text style={[styles.leftAgendaEmptyHint, { color: theme.colors.foregroundMuted }]}>
              直接告诉 ✦ 秘书帮你记事或记录小 Bug
            </Text>
          </View>
        ) : (
          todayAgenda.map(({ item, timeDisplay, timeUrgent, linkedRunning }) => {
            const pending = celebratingIds.has(item.id);
            const isExpanded = !pending && selectedAgendaId === item.id;
            const memoRef = item.memoRef;
            const memoTitle = memoRef
              ? memoDocs?.find(({ id }) => id === memoRef.docId)?.title || memoRef.docTitle || memoRef.docId
              : "";
            const isPicking = dispatchingItemId === item.id;
            const isDirty =
              isExpanded &&
              (agendaDraftTitle.trim() !== item.title ||
                agendaDraftNotes.trim() !== (item.notes ?? "").trim() ||
                agendaDraftDue.trim() !== (item.dueLabel ?? "").trim());
            return (
              <AgendaRowCollapse key={item.id} celebrating={pending}>
                <View
                  style={[
                    styles.leftTodoItemWrap,
                    isExpanded
                      ? [styles.agendaExpandedRow, {
                          backgroundColor: theme.colors.surface1,
                          borderColor: theme.colors.border,
                        }]
                      : null,
                  ]}
                >
                  <View style={styles.leftTodoRow}>
                    <Pressable
                      accessibilityRole="checkbox"
                      accessibilityLabel={`完成 ${item.title}`}
                      accessibilityState={{ checked: !!pending, disabled: !!pending }}
                      aria-checked={pending}
                      disabled={!!pending}
                      onPress={() => celebrateAgendaDone(item)}
                      hitSlop={6}
                      style={[
                        styles.leftTodoCircle,
                        {
                          borderColor: pending ? "#16a34a" : theme.colors.foregroundMuted,
                          backgroundColor: pending ? "#16a34a" : "transparent",
                        },
                      ]}
                    >
                      {pending ? (
                        <>
                          <Text style={[styles.leftTodoCheckmark, { color: "#fff" }]}>✓</Text>
                          <ConfettiBurst />
                        </>
                      ) : null}
                    </Pressable>
                    {isExpanded ? (
                      <View style={styles.leftTodoBody}>
                        <TextInput
                          value={agendaDraftTitle}
                          onChangeText={setAgendaDraftTitle}
                          onBlur={() => void handleSaveAgendaDetail(item)}
                          placeholder="待办标题"
                          placeholderTextColor={theme.colors.foregroundMuted}
                          style={[
                            styles.leftTodoEditTitle,
                            { color: theme.colors.foreground },
                          ]}
                        />
                        <TextInput
                          multiline
                          value={agendaDraftNotes}
                          onChangeText={setAgendaDraftNotes}
                          onBlur={() => void handleSaveAgendaDetail(item)}
                          placeholder="添加备注：小 Bug 详情、复现步骤、链接或背景…"
                          placeholderTextColor={theme.colors.foregroundMuted}
                          style={[
                            styles.leftTodoEditNotes,
                            {
                              color: theme.colors.foreground,
                              backgroundColor: theme.colors.surface0,
                              borderColor: theme.colors.border,
                            },
                          ]}
                        />
                        <View style={styles.leftTodoDueRow}>
                          <Text
                            style={[
                              styles.leftTodoDueIcon,
                              { color: theme.colors.foregroundMuted },
                            ]}
                          >
                            ◷
                          </Text>
                          <TextInput
                            value={agendaDraftDue}
                            onChangeText={setAgendaDraftDue}
                            onBlur={() => void handleSaveAgendaDetail(item)}
                            placeholder="时间（如 今天 15:50 / 明天）"
                            placeholderTextColor={theme.colors.foregroundMuted}
                            style={[
                              styles.leftTodoDueInput,
                              {
                                color: theme.colors.foreground,
                                borderBottomColor: theme.colors.border,
                              },
                            ]}
                          />
                          {agendaDraftDue ? (
                            <Pressable
                              onPress={() => {
                                setAgendaDraftDue("");
                                void handleSaveAgendaDetail(item, { dueLabel: "" });
                              }}
                              hitSlop={6}
                            >
                              <Text
                                style={[
                                  styles.leftTodoDueClear,
                                  { color: theme.colors.foregroundMuted },
                                ]}
                              >
                                ×
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>
                        <View style={styles.leftTodoQuickDueRow}>
                          {["今天", "明天", "本周"].map((preset) => (
                            <Pressable
                              key={preset}
                              onPress={() => {
                                setAgendaDraftDue(preset);
                                void handleSaveAgendaDetail(item, { dueLabel: preset });
                              }}
                              style={[
                                styles.leftTodoQuickChip,
                                {
                                  backgroundColor:
                                    agendaDraftDue === preset
                                      ? theme.colors.surface2
                                      : "transparent",
                                  borderColor: theme.colors.border,
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.leftTodoQuickChipText,
                                  { color: theme.colors.foregroundMuted },
                                ]}
                              >
                                {preset}
                              </Text>
                            </Pressable>
                          ))}
                          <Pressable
                            onPress={() => {
                              void handleSaveAgendaDetail(item).then((saved) => {
                                if (saved) setSelectedAgendaId((id) => (id === item.id ? null : id));
                              });
                            }}
                            style={[
                              styles.leftTodoQuickChip,
                              {
                                marginLeft: "auto",
                                backgroundColor: isDirty ? theme.colors.surface2 : theme.colors.surface0,
                                borderColor: theme.colors.border,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.leftTodoQuickChipText,
                                {
                                  color: isDirty
                                    ? theme.colors.foreground
                                    : theme.colors.foregroundMuted,
                                },
                              ]}
                            >
                              {savingAgendaEdit ? "保存中…" : isDirty ? "保存" : "收起"}
                            </Text>
                          </Pressable>
                        </View>
                      </View>
                    ) : (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={item.title}
                        disabled={!!pending}
                        onPress={() => handleOpenAgendaItem(item)}
                        style={[styles.leftTodoBody, pending && styles.agendaPending]}
                      >
                        <Text
                          style={[
                            styles.leftTodoTitle,
                            { color: theme.colors.foreground },
                            pending && styles.agendaStrike,
                          ]}
                        >
                          {item.title}
                        </Text>
                        {item.notes ? (
                          <Text
                            numberOfLines={2}
                            style={[
                              styles.leftTodoNotes,
                              { color: theme.colors.foregroundMuted },
                            ]}
                          >
                            {item.notes}
                          </Text>
                        ) : null}
                        {timeDisplay || item.workspaceId ? (
                          <View style={styles.leftTodoMetaRow}>
                            {timeDisplay ? (
                              <View
                                style={[
                                  styles.leftTodoTimePill,
                                  {
                                    backgroundColor: timeUrgent
                                      ? "rgba(217, 119, 6, 0.12)"
                                      : theme.colors.surface2,
                                  },
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.leftTodoTimeText,
                                    {
                                      color: timeUrgent
                                        ? "#d97706"
                                        : theme.colors.foregroundMuted,
                                    },
                                  ]}
                                >
                                  ◷ {timeDisplay}
                                </Text>
                              </View>
                            ) : null}
                            {item.workspaceId ? (
                              <Pressable
                                onPress={() => openWorkspaceById(item.workspaceId!)}
                                style={[
                                  styles.leftTodoLinkPill,
                                  { backgroundColor: theme.colors.surface2 },
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.leftTodoTimeText,
                                    {
                                      color: linkedRunning
                                        ? "#2563eb"
                                        : theme.colors.foregroundMuted,
                                    },
                                  ]}
                                >
                                  {linkedRunning ? "● 运行中" : "已派发 →"}
                                </Text>
                              </Pressable>
                            ) : null}
                          </View>
                        ) : null}
                      </Pressable>
                    )}
                  </View>
                  {memoRef ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`打开备忘 ${memoTitle}`}
                      disabled={pending}
                      onPress={() => openMemo(memoRef.docId)}
                      style={styles.agendaMemoRef}
                    >
                      <Text numberOfLines={1} style={[styles.leftTodoTimeText, { color: theme.colors.foregroundMuted }]}>
                        📄 {memoTitle}
                      </Text>
                    </Pressable>
                  ) : null}

                  {isExpanded ? (
                    <View style={styles.leftTodoActionBar}>
                      {item.workspaceId ? (
                        <Pressable
                          onPress={() => openWorkspaceById(item.workspaceId!)}
                          style={[
                            styles.leftTodoMiniBtn,
                            {
                              backgroundColor: theme.colors.surface0,
                              borderColor: theme.colors.border,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.leftTodoMiniBtnText,
                              { color: theme.colors.foreground },
                            ]}
                          >
                            进入任务 →
                          </Text>
                        </Pressable>
                      ) : (
                        <Pressable
                          onPress={() =>
                            setDispatchingItemId(isPicking ? null : item.id)
                          }
                          style={[
                            styles.leftTodoMiniBtn,
                            {
                              backgroundColor: isPicking
                                ? theme.colors.surface2
                                : theme.colors.surface0,
                              borderColor: theme.colors.border,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.leftTodoMiniBtnText,
                              {
                                color: theme.colors.foreground,
                              },
                            ]}
                          >
                            派给 Leader →
                          </Text>
                        </Pressable>
                      )}
                      <Pressable
                        onPress={() => {
                          setSelectedAgendaId(null);
                          void handleDeleteAgenda(item.id);
                        }}
                        style={styles.leftTodoDeleteBtn}
                      >
                        <Text
                          style={[
                            styles.leftTodoMiniBtnText,
                            { color: theme.colors.foregroundMuted },
                          ]}
                        >
                          删除
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}

                  {isExpanded && isPicking ? (
                    <View
                      style={[
                        styles.leftTodoDispatchBox,
                        { borderTopColor: theme.colors.border },
                      ]}
                    >
                      <Text
                        style={[
                          styles.leftTodoDispatchHint,
                          { color: theme.colors.foregroundMuted },
                        ]}
                      >
                        选择项目派发：
                      </Text>
                      <View style={styles.projectChipWrap}>
                        {projectRefs.map((ref) => (
                          <ProjectChip
                            key={ref.key}
                            projectRef={ref}
                            disabled={dispatchBusy}
                            theme={theme}
                            onPick={(proj) => void handleDispatchToProject(item, proj)}
                          />
                        ))}
                      </View>
                    </View>
                  ) : null}
                </View>
              </AgendaRowCollapse>
            );
          })
        )}
      </ScrollView>
      ) : (
        <ScrollView
          style={styles.leftAgendaScroll}
          contentContainerStyle={styles.leftAgendaScrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="新建文档"
            testID="secretary-memo-new"
            disabled={creatingMemo}
            onPress={() => { void createMemo(); }}
            style={styles.agendaMemoNew}
          >
            <Text style={[styles.leftTodoMiniBtnText, { color: theme.colors.foregroundMuted }]}>
              {creatingMemo ? "新建中…" : "+ 新建文档"}
            </Text>
          </Pressable>
          {memoDocs === null ? (
            memoSubscription.status === "error" ? (
              <Text style={{ color: theme.colors.foregroundMuted }}>{memoSubscription.error.message}</Text>
            ) : <ActivityIndicator color={theme.colors.foregroundMuted} />
          ) : memoDocs.length === 0 ? (
            <View style={styles.leftAgendaEmpty}>
              <Text style={[styles.leftAgendaEmptyTitle, { color: theme.colors.foregroundMuted }]}>暂无备忘</Text>
              <Text style={[styles.leftAgendaEmptyHint, { color: theme.colors.foregroundMuted }]}>
                把长期想法记在这里，和 ✦ 秘书一起维护。
              </Text>
            </View>
          ) : memoDocs.map((doc) => (
            <Pressable
              key={doc.id}
              accessibilityRole="button"
              accessibilityLabel={doc.title}
              testID={`secretary-memo-doc-${doc.id}`}
              onPress={() => openMemo(doc.id)}
              style={({ pressed }) => [
                styles.agendaMemoRow,
                { backgroundColor: pressed ? theme.colors.surface1 : "transparent" },
              ]}
            >
              <View style={styles.agendaMemoTitleRow}>
                <Text numberOfLines={1} style={[styles.agendaMemoTitle, { color: theme.colors.foreground }]}>
                  {doc.title}
                </Text>
                {doc.checklistTotal > 0 ? (
                  <Text style={[styles.leftAgendaCountText, { color: theme.colors.foregroundMuted }]}>
                    {doc.checklistDone}/{doc.checklistTotal}
                  </Text>
                ) : null}
              </View>
              {doc.preview ? (
                <Text numberOfLines={2} style={[styles.leftTodoNotes, { color: theme.colors.foregroundMuted }]}>
                  {doc.preview}
                </Text>
              ) : null}
            </Pressable>
          ))}
        </ScrollView>
      )}

      {todayDoneOpen && todayDoneItems.length > 0 ? (
        <View
          style={[
            styles.agendaDonePopover,
            { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border },
          ]}
        >
          <Text style={[styles.agendaDoneHeading, { color: theme.colors.foreground }]}>今日战绩</Text>
          <ScrollView style={styles.agendaDoneScroll} keyboardShouldPersistTaps="handled">
            {todayDoneItems.map(({ item, time }) => {
              const date = new Date(time);
              const label = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
              return (
                <View key={item.id} style={styles.agendaDoneRow}>
                  <Text numberOfLines={1} style={[styles.leftTodoDoneTitle, { color: theme.colors.foregroundMuted }]}>
                    {item.title}
                  </Text>
                  <Text style={[styles.leftAgendaCountText, { color: theme.colors.foregroundMuted }]}>{label}</Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`恢复 ${item.title}`}
                    onPress={() => void handleRestoreAgenda(item)}
                    style={styles.leftTodoDeleteBtn}
                  >
                    <Text style={[styles.leftTodoMiniBtnText, { color: theme.colors.foreground }]}>恢复</Text>
                  </Pressable>
                </View>
              );
            })}
          </ScrollView>
        </View>
      ) : null}
    </Animated.View>
  );

  const mapPanel = (
    <RightProgressMapPane
      leaderRoster={mapRoster}
      activeEntry={activeMapEntry}
      runningLeaderCount={runningRosterCount}
      onSelectWsId={selectMapLeader}
      onOpenWorkspace={openWorkspaceById}
      onReviewed={() => void refreshFeed(true)}
      onClose={useMobilePager ? undefined : useTabletSplit ? () => setTabletView("feed") : () => setRightMapOpen(false)}
      fullWidth={useMobilePager || useTabletSplit}
      theme={theme}
    />
  );

  const renderPanes = (chatPanel: React.ReactNode) => useMobilePager ? (
    <ScrollView
      ref={pagerRef}
      testID="secretary-mobile-pager"
      horizontal
      pagingEnabled
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
      contentOffset={initialPagerOffset.current}
      onScroll={handlePagerScroll}
      scrollEventThrottle={16}
      style={styles.mobilePager}
    >
      {[agendaPanel, chatPanel, mapPanel].map((panel, index) => (
        <View
          key={secretaryPageModes[index]}
          testID={`secretary-mobile-page-${index}`}
          style={[styles.mobilePagerPage, { width: pageWidth }]}
        >
          {panel}
        </View>
      ))}
    </ScrollView>
  ) : (
    <View style={styles.splitBody}>
      {showLeftAgenda ? agendaPanel : null}
      {chatPanel}
      {showSplitMap || viewMode === "map" ? mapPanel : null}
    </View>
  );

  const showOuterMemoryBar = useMobilePager || (useTabletSplit && viewMode === "map");
  const memoryButton = (
    <Pressable
      testID="secretary-memory-trigger"
      accessibilityRole="button"
      accessibilityLabel="秘书记忆"
      accessibilityState={{ expanded: memoryOpen }}
      onPress={() => setMemoryOpen(true)}
      onHoverIn={() => setMemoryButtonHovered(true)}
      onHoverOut={() => setMemoryButtonHovered(false)}
      style={({ pressed }) => [
        styles.memoryTrigger,
        { backgroundColor: memoryOpen || pressed || memoryButtonHovered ? theme.colors.surface2 : "transparent" },
      ]}
    >
      <PluginUi.Icon
        name="Brain"
        size={16}
        color={memoryOpen ? theme.colors.foreground : theme.colors.foregroundMuted}
      />
    </Pressable>
  );
  const unreadButton = unreadCount > 0 ? (
    <Pressable
      accessibilityRole="button"
      onPress={() => {
        if (useMobilePager && mobilePageIndex !== 1) scrollToMobilePage(1);
        if (useTabletSplit && viewMode === "map") setTabletView("feed");
        scrollFeedToEnd(true);
      }}
      style={({ pressed }) => [
        styles.flatToggleBtn,
        { backgroundColor: pressed ? theme.colors.surface2 : "transparent" },
      ]}
    >
      <Text numberOfLines={1} style={[styles.flatToggleText, { color: theme.colors.accent, fontWeight: "500" }]}>
        未处理 {unreadCount}
      </Text>
    </Pressable>
  ) : null;
  const currentLeaderCardIndex = focusedFeedCardId ? leaderCardIds.indexOf(focusedFeedCardId) : -1;
  const showLeaderShortcutHint = Platform.OS === "web" && !useMobilePager && !useTabletSplit && leaderCardIds.length > 1;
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
      onLayout={({ nativeEvent }) => setScreenWidth(nativeEvent.layout.width)}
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

      {showOuterMemoryBar ? (
        <View style={[styles.centerMiniTopBar, styles.outerMemoryBar]}>
          {unreadButton}
          {memoryButton}
        </View>
      ) : null}

      {renderPanes(
        <View
          testID="secretary-chat-pane"
          style={[styles.feedContainer, useTabletSplit && viewMode === "map" && styles.hiddenPane]}
        >
          {!showOuterMemoryBar ? (
            <View style={styles.centerMiniTopBar}>
              <View style={styles.centerMiniLeft}>
                {!showLeftAgenda ? (
                  <Pressable
                    accessibilityLabel="切换待办面板 (⌘⇧M)"
                    onPress={() => setLeftAgendaOpen(true)}
                    style={({ pressed }) => [
                      styles.flatToggleBtn,
                      { backgroundColor: pressed ? theme.colors.surface2 : "transparent" },
                    ]}
                  >
                    <Text style={[styles.flatToggleText, { color: theme.colors.foregroundMuted }]}>
                      待办{todayCount > 0 ? ` ${todayCount}` : ""}
                    </Text>
                  </Pressable>
                ) : null}
              </View>

              <View style={styles.centerMiniRight}>
                {showLeaderShortcutHint ? (
                  <Text
                    testID="secretary-leader-shortcut-hint"
                    accessibilityLabel="上一条或下一条 Leader 消息：Command 或 Control 加 Option 和上、下方向键"
                    numberOfLines={1}
                    style={[styles.leaderShortcutHint, { color: theme.colors.foregroundMuted }]}
                  >
                    {currentLeaderCardIndex >= 0 ? `${currentLeaderCardIndex + 1}/${leaderCardIds.length} · ` : ""}⌘⌥↑ ↓
                  </Text>
                ) : null}
                {unreadButton}
                {useTabletSplit || (!rightMapOpen && mapRoster.length > 0) ? (
                  <Pressable
                    onPress={() => {
                      if (useTabletSplit) setTabletView("map");
                      else setRightMapOpen(true);
                    }}
                    style={({ pressed }) => [
                      styles.flatToggleBtn,
                      { backgroundColor: pressed ? theme.colors.surface2 : "transparent" },
                    ]}
                  >
                    <Text style={[styles.flatToggleText, { color: theme.colors.foregroundMuted }]}>
                      进展图{runningRosterCount > 0 ? ` · ${runningRosterCount}` : ""}
                    </Text>
                  </Pressable>
                ) : null}
                {memoryButton}
              </View>
            </View>
          ) : null}

          <ScrollView
            ref={feedScrollRef}
            testID="secretary-chat-scroll"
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
                touchAction: useMobilePager ? "auto" : "pan-y",
                overscrollBehaviorX: useMobilePager ? "auto" : "contain",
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
                    {runningCount > 0
                      ? `后台有 ${runningCount} 个 Leader 正在推进中。你可以长期留在这里，直接在下方问秘书全局进度、记待办，或等各路 Leader 汇报自动汇聚过来。`
                      : "你可以把这里当作日常总控主屏：直接在下方跟秘书聊全局进度、记待办、派新任务；有 Leader 汇报时会自动汇聚到这里。"}
                  </Text>
                </View>
              ) : (
                mergedFeed.map((entry) => {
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
                          <Text style={[styles.receiptMeta, { color: theme.colors.foregroundMuted }]}>
                            ↳{" "}
                            {r.via === "jev"
                              ? `${isCompact ? "Jev →" : "Jev 自动路由至"}「${r.targetTitle}」${
                                  isCompact ? "" : "Leader"
                                }${
                                  r.confidence != null ? ` · ${Math.round(r.confidence * 100)}%` : ""
                                }${r.latencyMs != null ? ` · ${r.latencyMs}ms` : ""}`
                              : `直接回复「${r.targetTitle}」`}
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
                            <Text style={[styles.receiptMeta, { color: theme.colors.foregroundMuted }]}>
                              发给 ✦ 秘书{msg.timestamp ? ` · ${formatShortTime(msg.timestamp)}` : ""}
                            </Text>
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
                          <ChatRichText text={msg.text} agentId={secretaryAgentId} />
                        </View>
                      </View>
                    );
                  }

                  // Leader notification block
                  const item = entry.item;
                  const meta = inboxKindMeta(item.kind, theme, leaderSlate);
                  const isQuotingThis = quoteTargetWsId === item.workspaceId;
                  const timeStr = formatShortTime(item.updatedAt);
                  const isCollapsedRead = !item.unread && !expandedReadSet.has(item.workspaceId);

                  if (isCollapsedRead) {
                    const oneLinePreview = (
                      item.reportSummary ||
                      item.lastLeaderMessage ||
                      item.goalTitle ||
                      ""
                    )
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
                        !item.unread && styles.feedMessageRead,
                        {
                          backgroundColor: theme.colors.surface0,
                          borderColor: isQuotingThis ? theme.colors.accent : theme.colors.border,
                          borderLeftColor: isQuotingThis ? theme.colors.accent : leaderSlate.rail,
                        },
                      ]}
                    >
                      <View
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

                          {item.planProgress ? (
                            <Text style={[styles.senderMeta, { color: theme.colors.foregroundMuted }]}>
                              {item.planProgress}
                            </Text>
                          ) : null}

                          {timeStr ? (
                            <Text style={[styles.senderMeta, { color: theme.colors.foregroundMuted }]}>
                              {timeStr}
                            </Text>
                          ) : null}
                        </View>
                        <View style={styles.leaderHeaderActions}>
                          {item.plan || rosterPlanIds.has(item.workspaceId) ? (
                            <Pressable
                              accessibilityRole="button"
                              onPress={() => {
                                selectMapLeader(item.workspaceId);
                                if (useMobilePager) scrollToMobilePage(2);
                                else if (useTabletSplit) setTabletView("map");
                                else setRightMapOpen(true);
                              }}
                              style={[
                                styles.inlineActionBtn,
                                {
                                  backgroundColor:
                                    showSplitMap &&
                                    activeMapEntry?.workspaceId === item.workspaceId
                                      ? theme.colors.surface2
                                      : "transparent",
                                  borderColor:
                                    showSplitMap &&
                                    activeMapEntry?.workspaceId === item.workspaceId
                                      ? theme.colors.accent
                                      : theme.colors.border,
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.inlineActionText,
                                  { color: theme.colors.foregroundMuted },
                                ]}
                              >
                                进展图
                              </Text>
                            </Pressable>
                          ) : null}

                          {!item.unread ? (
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
                      </View>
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

                        {item.kind === "pending_review" ? (
                          <View style={[styles.reportPart, item.lastLeaderMessage && styles.reportBeforeReply]}>
                            {item.goalTitle ? (
                              <Text style={[styles.goalHeading, { color: theme.colors.foreground }]}>
                                ★ {item.goalTitle}
                              </Text>
                            ) : null}
                            {item.reportSummary ? (
                              <ChatRichText text={item.reportSummary} agentId={item.agentId} />
                            ) : null}
                            {item.reportScreenshots.length > 0 ? (
                              <View style={styles.thumbRow}>
                                {item.reportScreenshots.map((shot, i) => (
                                  <ThumbnailShot
                                    key={`${shot.path}-${i}`}
                                    shot={shot}
                                    theme={theme}
                                    onExpand={(dataUrl, caption) =>
                                      setLightbox({ dataUrl, caption })
                                    }
                                  />
                                ))}
                              </View>
                            ) : null}
                            {item.goalNodeId ? (
                              <View style={styles.reviewActionStrip}>
                                <Pressable
                                  disabled={sending}
                                  onPress={() => void handleReview(item, true)}
                                  style={[
                                    styles.approveBtn,
                                    {
                                      backgroundColor: theme.colors.statusSuccess,
                                      opacity: sending ? 0.6 : 1,
                                    },
                                  ]}
                                >
                                  <Text style={styles.approveBtnText}>✓ 验收通过</Text>
                                </Pressable>
                                <Pressable
                                  disabled={sending}
                                  onPress={() => void handleReview(item, false)}
                                  style={[styles.rejectBtn, { borderColor: theme.colors.border }]}
                                >
                                  <Text
                                    style={[
                                      styles.rejectBtnText,
                                      { color: theme.colors.statusDanger },
                                    ]}
                                  >
                                    打回修改
                                  </Text>
                                </Pressable>
                              </View>
                            ) : null}
                          </View>
                        ) : null}

                        {item.lastLeaderMessage ? (
                          <ChatRichText text={item.lastLeaderMessage} agentId={item.agentId} />
                        ) : null}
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

          {/* Inline Jev Key Editor */}
          {jevEditorOpen ? (
            <View
              style={[
                styles.jevEditorBox,
                { backgroundColor: theme.colors.surface1, borderTopColor: theme.colors.border },
              ]}
            >
              <View style={styles.centeredColumn}>
                <Text style={[styles.jevEditorTitle, { color: theme.colors.foreground }]}>
                  配置 Jev 策略路由（System One）
                </Text>
                {jevStatus?.lastError ? (
                  <Text style={[styles.jevErrorText, { color: theme.colors.statusDanger }]}>
                    上次调用错误：{jevStatus.lastError}
                  </Text>
                ) : null}
                <View style={styles.jevEditorRow}>
                  <TextInput
                    value={jevKeyDraft}
                    onChangeText={setJevKeyDraft}
                    placeholder="粘贴新的 API Key…"
                    placeholderTextColor={theme.colors.foregroundMuted}
                    secureTextEntry
                    style={[
                      styles.jevInput,
                      {
                        color: theme.colors.foreground,
                        backgroundColor: theme.colors.surface0,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  />
                  <TextInput
                    value={jevEndpointDraft}
                    onChangeText={setJevEndpointDraft}
                    placeholder="https://api.typesafe.ai/v1/systemone"
                    placeholderTextColor={theme.colors.foregroundMuted}
                    style={[
                      styles.jevInput,
                      {
                        color: theme.colors.foreground,
                        backgroundColor: theme.colors.surface0,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  />
                  <Pressable
                    disabled={savingJev || !jevKeyDraft.trim()}
                    onPress={() => void handleSaveJevKey()}
                    style={[
                      styles.jevSaveBtn,
                      {
                        backgroundColor: theme.colors.accent,
                        opacity: savingJev || !jevKeyDraft.trim() ? 0.5 : 1,
                      },
                    ]}
                  >
                    <Text style={[styles.sendBtnText, { color: theme.colors.accentForeground }]}>
                      保存
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setJevEditorOpen(false)}
                    style={[styles.inlineActionBtn, { borderColor: theme.colors.border }]}
                  >
                    <Text style={[styles.inlineActionText, { color: theme.colors.foregroundMuted }]}>
                      取消
                    </Text>
                  </Pressable>
                </View>
              </View>
            </View>
          ) : null}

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
                const composerPlaceholder = isCompact
                  ? quoteTarget
                    ? "发给该任务 Leader…"
                    : mentionableLeaders.length > 0
                      ? "给 ✦ 秘书发消息，@ 指定 Leader…"
                      : "给 ✦ 秘书发消息…"
                  : quoteTarget
                    ? `发给 @${quoteTarget.workspaceTitle}（支持粘贴图片，Enter 发送）…`
                    : "给 ✦ 秘书发消息，输入 @ 指定任务 Leader，支持 ⌘V 粘贴图片…";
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
                          borderColor: quoteTarget
                            ? theme.colors.accent
                            : composerFocused
                              ? theme.colors.foregroundMuted
                              : theme.colors.border,
                        },
                      ]}
                    >
                      {quoteTarget ? (
                        <View
                          style={[
                            styles.nativeQuoteBanner,
                            {
                              backgroundColor: theme.colors.surface2,
                              borderColor: theme.colors.border,
                            },
                          ]}
                        >
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.replyQuoteText,
                              { color: theme.colors.accent, flex: 1 },
                            ]}
                          >
                            @{quoteTarget.workspaceTitle}（直发给该任务 Leader）
                          </Text>
                          <Pressable onPress={() => setQuoteTargetWsId(null)} hitSlop={6}>
                            <Text
                              style={[
                                styles.cancelQuote,
                                { color: theme.colors.foregroundMuted },
                              ]}
                            >
                              ×
                            </Text>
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
                                  setLightbox({ dataUrl: img.dataUrl, caption: "粘贴图片预览" })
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
                        ref={composerInputRef}
                        autoFocus={!useMobilePager}
                        multiline
                        value={composerText}
                        onChangeText={(value) => {
                          if (isCompact) setOpenComposerPopover(null);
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
                              setJevEditorOpen(false);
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
                                setJevEditorOpen(false);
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
                                setJevEditorOpen(false);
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

                          <Pressable
                            accessibilityLabel={isCompact ? "Jev 路由配置" : undefined}
                            onPress={() => {
                              setOpenComposerPopover(null);
                              setJevEditorOpen((o) => !o);
                            }}
                            style={({ pressed }) => [
                              styles.nativeGhostTrigger,
                              isCompact && styles.compactGhostTrigger,
                              {
                                backgroundColor:
                                  jevEditorOpen || pressed
                                    ? theme.colors.surface2
                                    : "transparent",
                              },
                            ]}
                          >
                            <View
                              style={[
                                styles.jevDot,
                                {
                                  backgroundColor:
                                    jevStatus?.lastStatus === "error"
                                      ? "#b45309"
                                      : theme.colors.foregroundMuted,
                                },
                              ]}
                            />
                            <Text
                              numberOfLines={1}
                              style={[
                                styles.nativeThinkingLabel,
                                { color: theme.colors.foregroundMuted },
                              ]}
                            >
                              {isCompact
                                ? "Jev"
                                : jevStatus?.lastStatus === "error"
                                ? "Jev 异常"
                                : jevStatus?.configured
                                  ? jevStatus.lastLatencyMs != null
                                    ? `Jev ${jevStatus.lastLatencyMs}ms`
                                    : "Jev"
                                  : "配置 Jev"}
                            </Text>
                          </Pressable>
                        </ComposerToolbarLeft>

                        <View style={styles.nativeToolbarRight}>
                          <Pressable
                            testID="secretary-composer-send"
                            disabled={sending || (!composerText.trim() && pastedImages.length === 0)}
                            onPress={() => void handleSend()}
                            accessibilityLabel="发送"
                            style={({ pressed }) => [
                              styles.nativeSendDisc,
                              {
                                backgroundColor: theme.colors.accent,
                                opacity:
                                  sending || (!composerText.trim() && pastedImages.length === 0)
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
      )}

      {/* Clean Full-Screen Image Lightbox (zero nested Modal!) */}
      {lightbox ? (
        <Pressable
          onPress={() => setLightbox(null)}
          style={[
            styles.lightboxBackdrop,
            {
              position: "fixed",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              zIndex: 200,
            } as never,
          ]}
        >
          <View style={styles.lightboxInner}>
            <Image
              source={{ uri: lightbox.dataUrl }}
              resizeMode="contain"
              style={styles.lightboxImg}
            />
            {lightbox.caption ? (
              <Text style={styles.lightboxCaption}>{lightbox.caption}</Text>
            ) : null}
            <Text style={styles.lightboxHint}>点击任意处关闭</Text>
          </View>
        </Pressable>
      ) : null}
      <MemoryDrawer open={memoryOpen} theme={theme} onClose={() => setMemoryOpen(false)} />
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
  leaderHeaderActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
    marginLeft: "auto",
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
  reportPart: {
    gap: 10,
  },
  reportBeforeReply: {
    marginBottom: 12,
  },
  goalHeading: {
    fontSize: 14.5,
    fontWeight: "600",
  },
  fallbackText: {
    fontSize: 13.5,
    lineHeight: 21,
  },
  thumbRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  thumbCard: {
    width: 180,
    height: 112,
    borderRadius: 8,
    borderWidth: 1,
    overflow: "hidden",
  },
  thumbImg: {
    width: "100%",
    height: "100%",
  },
  thumbLoading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  reviewActionStrip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  approveBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 7,
  },
  approveBtnText: {
    color: "#ffffff",
    fontSize: 12.5,
    fontWeight: "600",
  },
  rejectBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 7,
    borderWidth: 1,
  },
  rejectBtnText: {
    fontSize: 12.5,
    fontWeight: "600",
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
  mobilePager: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    ...(Platform.OS === "web" ? ({
      scrollSnapType: "x mandatory",
      overscrollBehaviorX: "contain",
      WebkitOverflowScrolling: "touch",
    } as object) : {}),
  },
  mobilePagerPage: {
    height: "100%",
    flexShrink: 0,
    minHeight: 0,
    ...(Platform.OS === "web" ? ({
      scrollSnapAlign: "start",
      scrollSnapStop: "always",
    } as object) : {}),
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
  // ─── Right Dedicated Progress Map Split Pane ──────────────────────────────
  rightPane: {
    width: 356,
    borderLeftWidth: 1,
    minHeight: 0,
  },
  rightPaneHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rightPaneTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  rightPaneTitle: {
    fontSize: 13,
    fontWeight: "700",
  },
  rightPaneCount: {
    fontSize: 11.5,
  },
  rightPaneHeaderActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  rightPaneClose: {
    fontSize: 17,
    lineHeight: 17,
    paddingHorizontal: 2,
  },
  rightPaneTabs: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rightPaneTabPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3.5,
    borderRadius: 6,
    borderWidth: 1,
    maxWidth: 168,
  },
  rightPaneTabText: {
    fontSize: 11,
    fontWeight: "500",
  },
  rightPaneEmpty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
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
  agendaMemoRow: {
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 8,
    gap: 3,
    marginBottom: 2,
  },
  agendaMemoTitleRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 8,
  },
  agendaMemoTitle: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: "500",
  },
  agendaMemoNew: {
    alignSelf: "flex-start",
    paddingHorizontal: 8,
    paddingVertical: 8,
    marginBottom: 4,
  },
  agendaMemoRef: {
    alignSelf: "flex-start",
    marginLeft: 25,
    maxWidth: "88%",
  },
  memoWarning: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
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
  centerMiniTopBar: {
    height: 36,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  outerMemoryBar: {
    justifyContent: "flex-end",
    gap: 2,
  },
  memoryTrigger: {
    width: 32,
    height: 32,
    borderRadius: 7,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  centerMiniLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  centerUnreadBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  centerUnreadDot: {
    width: 6,
    height: 6,
    borderRadius: 999,
    backgroundColor: "#d97706",
  },
  centerUnreadText: {
    fontSize: 12,
    fontWeight: "600",
    color: "#b45309",
  },
  centerClearText: {
    fontSize: 12,
    fontWeight: "500",
  },
  centerMiniRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  leaderShortcutHint: {
    fontSize: 11,
    paddingHorizontal: 6,
  },
  rosterIndicator: {
    width: ORBIT_SIZE,
    height: ORBIT_SIZE,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  orbitTrack: {
    position: "absolute",
    width: ORBIT_TRACK_RADIUS * 2,
    height: ORBIT_TRACK_RADIUS * 2,
    left: ORBIT_CENTER - ORBIT_TRACK_RADIUS,
    top: ORBIT_CENTER - ORBIT_TRACK_RADIUS,
    borderRadius: ORBIT_TRACK_RADIUS,
    borderWidth: ORBIT_TRACK_WIDTH,
    borderColor: "rgba(59, 130, 246, 0.22)",
  },
  orbitCore: {
    width: 4,
    height: 4,
    borderRadius: 2,
  },
  orbitSatellite: {
    position: "absolute",
    width: ORBIT_SATELLITE_SIZE,
    height: ORBIT_SATELLITE_SIZE,
    borderRadius: ORBIT_SATELLITE_SIZE / 2,
  },
  rightLiveBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  rightLiveBadgeText: {
    fontSize: 11,
    fontWeight: "600",
  },
  rightRunningUnmapped: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    gap: 6,
  },
  rightLiveTickerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
  },
  rightLiveTickerBody: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  rightLiveTickerTitle: {
    fontSize: 12,
    fontWeight: "600",
  },
  rightLiveTickerMeta: {
    fontSize: 11,
  },
  rosterScroll: {
    flexGrow: 0,
    maxHeight: "48%",
    borderBottomWidth: 1,
  },
  rosterContent: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 3,
  },
  rosterRow: {
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 6,
    gap: 5,
  },
  rosterRowTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  rosterRowMainBtn: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  rosterStaticDot: {
    width: 6,
    height: 6,
    borderRadius: 999,
  },
  rosterTitle: {
    fontSize: 12.5,
    flexShrink: 1,
  },
  rosterMeta: {
    fontSize: 11,
    flex: 1,
    textAlign: "right",
  },
  rosterProgressText: {
    fontSize: 11,
    fontWeight: "600",
    flexShrink: 0,
    minWidth: 26,
    textAlign: "right",
  },
  rosterJumpHover: {
    fontSize: 11,
    fontWeight: "500",
    flexShrink: 0,
  },
  rosterJumpTouch: {
    minWidth: 32,
    minHeight: 32,
    flexShrink: 0,
    justifyContent: "center",
    alignItems: "center",
  },
  rosterTrack: {
    height: 2.5,
    borderRadius: 999,
    overflow: "hidden",
    marginLeft: 23,
  },
  rosterTrackFill: {
    height: "100%",
    borderRadius: 999,
    overflow: "hidden",
  },
  rosterShimmer: {
    height: "100%",
    borderRadius: 999,
    backgroundColor: "rgba(219, 234, 254, 0.28)",
    alignItems: "center",
    justifyContent: "center",
  },
  rosterShimmerHighlight: {
    height: "100%",
    width: "52%",
    borderRadius: 999,
    backgroundColor: "rgba(255, 255, 255, 0.28)",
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
