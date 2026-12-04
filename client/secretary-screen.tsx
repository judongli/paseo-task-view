import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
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
  computePlanLayers,
  readReportImageRpc,
  reviewGoalRpc,
  summarizePlanProgress,
  type PlanNode,
  type ReportScreenshot,
  type TaskPlan,
} from "../shared/plan-contracts";
import {
  clearReadInboxRpc,
  deleteAgendaItemRpc,
  getSecretaryFeedRpc,
  listAgendaRpc,
  markInboxReadRpc,
  sendSecretaryMessageRpc,
  updateJevConfigRpc,
  upsertAgendaItemRpc,
  watchAgendaSubscription,
  type AgendaDocument,
  type AgendaItem,
  type JevStatus,
  type RoutingReceipt,
  type SecretaryChatMessage,
  type SecretaryInboxItem,
  type SecretaryInboxKind,
} from "../shared/secretary-contracts";
import {
  getLastWorkspaceId,
  setSecretaryScreenActive,
  subscribeSecretaryNav,
} from "./secretary-nav-bridge";

function ChatRichText({ text, agentId }: { text: string; agentId?: string | null }) {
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

function inboxKindMeta(kind: SecretaryInboxKind, theme: PluginTheme) {
  switch (kind) {
    case "pending_review":
      return { label: "待验收", bg: "#d97706", text: "#ffffff", dot: "#d97706" };
    case "needs_input":
      return { label: "待回复", bg: "#ea580c", text: "#ffffff", dot: "#ea580c" };
    case "failed":
      return {
        label: "异常",
        bg: theme.colors.statusDanger,
        text: "#ffffff",
        dot: theme.colors.statusDanger,
      };
    case "attention":
      return {
        label: "新进展",
        bg: "rgba(217, 119, 6, 0.14)",
        text: "#b45309",
        dot: "#d97706",
      };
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

function nodeVisualMeta(node: PlanNode, theme: PluginTheme) {
  if (node.status === "pending_review") {
    return { icon: "★", color: "#d97706", bg: "rgba(217, 119, 6, 0.12)", border: "#d97706" };
  }
  if (node.status === "done") {
    return {
      icon: node.role === "goal" ? "★" : "✓",
      color: theme.colors.statusSuccess,
      bg: "rgba(34, 197, 94, 0.08)",
      border: theme.colors.statusSuccess,
    };
  }
  if (node.status === "in_progress") {
    return { icon: "●", color: "#2563eb", bg: "rgba(37, 99, 235, 0.1)", border: "#2563eb" };
  }
  if (node.status === "failed") {
    return {
      icon: "×",
      color: theme.colors.statusDanger,
      bg: "rgba(239, 68, 68, 0.1)",
      border: theme.colors.statusDanger,
    };
  }
  return {
    icon: node.role === "goal" ? "☆" : "○",
    color: theme.colors.foregroundMuted,
    bg: theme.colors.surface0,
    border: theme.colors.border,
  };
}

function RightProgressMapPane({
  itemsWithPlans,
  focusedWsId,
  onSelectWsId,
  onOpenWorkspace,
  onClose,
  theme,
}: {
  itemsWithPlans: readonly SecretaryInboxItem[];
  focusedWsId: string | null;
  onSelectWsId: (wsId: string) => void;
  onOpenWorkspace: (wsId: string) => void;
  onClose: () => void;
  theme: PluginTheme;
}) {
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const activeItem = useMemo(() => {
    if (itemsWithPlans.length === 0) return null;
    return (
      itemsWithPlans.find((i) => i.workspaceId === focusedWsId) ?? itemsWithPlans[0] ?? null
    );
  }, [focusedWsId, itemsWithPlans]);

  const plan = activeItem?.plan ?? null;
  const progress = useMemo(
    () => (plan ? summarizePlanProgress(plan.nodes) : null),
    [plan],
  );
  const layers = useMemo(() => (plan ? computePlanLayers(plan.nodes) : []), [plan]);
  const goalNode = useMemo(
    () => plan?.nodes.find((n) => n.role === "goal") ?? null,
    [plan],
  );
  const selectedNode = useMemo(
    () =>
      selectedNodeId && plan
        ? plan.nodes.find((n) => n.id === selectedNodeId) ?? null
        : null,
    [plan, selectedNodeId],
  );

  // Reset node selection when switching task
  useEffect(() => {
    setSelectedNodeId(null);
  }, [activeItem?.workspaceId]);

  const pct = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <View
      style={[
        styles.rightPane,
        { backgroundColor: theme.colors.surface0, borderLeftColor: theme.colors.border },
      ]}
    >
      {/* Right Pane Header */}
      <View style={[styles.rightPaneHeader, { borderBottomColor: theme.colors.border }]}>
        <View style={styles.rightPaneTitleRow}>
          <Text style={[styles.rightPaneTitle, { color: theme.colors.foreground }]}>进展图</Text>
          {progress ? (
            <Text style={[styles.rightPaneCount, { color: theme.colors.foregroundMuted }]}>
              {progress.done}/{progress.total}
            </Text>
          ) : null}
        </View>
        <View style={styles.rightPaneHeaderActions}>
          {activeItem ? (
            <Pressable onPress={() => onOpenWorkspace(activeItem.workspaceId)} hitSlop={6}>
              <Text style={[styles.inlineMapToggle, { color: theme.colors.accent }]}>原现场 →</Text>
            </Pressable>
          ) : null}
          <Pressable onPress={onClose} hitSlop={6}>
            <Text style={[styles.rightPaneClose, { color: theme.colors.foregroundMuted }]}>×</Text>
          </Pressable>
        </View>
      </View>

      {/* Task Switcher Pills when multiple tasks have Progress Maps */}
      {itemsWithPlans.length > 1 ? (
        <View style={[styles.rightPaneTabs, { borderBottomColor: theme.colors.border }]}>
          {itemsWithPlans.map((it) => {
            const isSel = it.workspaceId === activeItem?.workspaceId;
            return (
              <Pressable
                key={it.workspaceId}
                onPress={() => onSelectWsId(it.workspaceId)}
                style={[
                  styles.rightPaneTabPill,
                  {
                    backgroundColor: isSel ? theme.colors.surface2 : theme.colors.surface1,
                    borderColor: isSel ? theme.colors.accent : theme.colors.border,
                  },
                ]}
              >
                <Text
                  numberOfLines={1}
                  style={[
                    styles.rightPaneTabText,
                    { color: isSel ? theme.colors.foreground : theme.colors.foregroundMuted },
                  ]}
                >
                  {it.workspaceTitle}
                  {it.planProgress ? ` ${it.planProgress}` : ""}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {!activeItem || !plan ? (
        <View style={styles.rightPaneEmpty}>
          <Text style={[styles.emptyDesc, { color: theme.colors.foregroundMuted }]}>
            当前消息流中的任务暂无进展图
          </Text>
        </View>
      ) : (
        <ScrollView style={styles.fullScroll} contentContainerStyle={styles.rightPaneScroll}>
          {/* Compact Task Summary Strip */}
          <View
            style={[
              styles.rightPaneSummary,
              { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
            ]}
          >
            <View style={styles.rightPaneSummaryTop}>
              <Text
                numberOfLines={1}
                style={[styles.rightPaneTaskName, { color: theme.colors.foreground }]}
              >
                {activeItem.workspaceTitle}
              </Text>
              <Text style={[styles.inlineMapCount, { color: theme.colors.foregroundMuted }]}>
                {pct}%
              </Text>
            </View>
            <View style={[styles.rightPaneTrack, { backgroundColor: theme.colors.surface2 }]}>
              <View
                style={[
                  styles.inlineMapFill,
                  {
                    width: `${pct}%`,
                    backgroundColor:
                      progress && progress.failed > 0
                        ? theme.colors.statusDanger
                        : goalNode?.status === "pending_review"
                          ? "#d97706"
                          : theme.colors.statusSuccess,
                  },
                ]}
              />
            </View>
            {goalNode ? (
              <Text style={[styles.rightPaneGoalText, { color: theme.colors.foregroundMuted }]}>
                ★ {goalNode.title}
              </Text>
            ) : null}
          </View>

          {/* Vertical Pure Node Flowchart (clean top-to-bottom DAG) */}
          <View style={styles.verticalDag}>
            {layers.map((layer, lIdx) => (
              <React.Fragment key={lIdx}>
                {lIdx > 0 ? (
                  <Text style={[styles.verticalDagArrow, { color: theme.colors.foregroundMuted }]}>
                    ↓
                  </Text>
                ) : null}
                <View style={styles.verticalDagRow}>
                  {layer.nodes.map((node) => {
                    const vm = nodeVisualMeta(node, theme);
                    const isSel = selectedNodeId === node.id;
                    return (
                      <Pressable
                        key={node.id}
                        onPress={() =>
                          setSelectedNodeId((prev) => (prev === node.id ? null : node.id))
                        }
                        style={[
                          styles.verticalDagNode,
                          {
                            backgroundColor: vm.bg,
                            borderColor: isSel ? theme.colors.accent : vm.border,
                          },
                        ]}
                      >
                        <Text style={[styles.inlineMapNodeIcon, { color: vm.color }]}>
                          {vm.icon}
                        </Text>
                        <Text
                          numberOfLines={2}
                          style={[styles.inlineMapNodeTitle, { color: theme.colors.foreground }]}
                        >
                          {node.title}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </React.Fragment>
            ))}
          </View>

          {selectedNode ? (
            <View
              style={[
                styles.inlineNodeDetail,
                { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
              ]}
            >
              <View style={styles.inlineNodeDetailHead}>
                <Text style={[styles.inlineNodeDetailTitle, { color: theme.colors.foreground }]}>
                  {selectedNode.role === "goal" ? "★ " : ""}
                  {selectedNode.title}
                </Text>
                <Pressable onPress={() => setSelectedNodeId(null)} hitSlop={6}>
                  <Text style={[styles.inlineMapToggle, { color: theme.colors.foregroundMuted }]}>
                    ×
                  </Text>
                </Pressable>
              </View>
              {selectedNode.goal ? (
                <Text style={[styles.inlineNodeDetailText, { color: theme.colors.foregroundMuted }]}>
                  目标：{selectedNode.goal}
                </Text>
              ) : null}
              {selectedNode.verificationSummary ? (
                <Text style={[styles.inlineNodeDetailText, { color: theme.colors.foreground }]}>
                  验证：{selectedNode.verificationSummary}
                </Text>
              ) : null}
              {selectedNode.failureReason ? (
                <Text style={[styles.inlineNodeDetailText, { color: theme.colors.statusDanger }]}>
                  原因：{selectedNode.failureReason}
                </Text>
              ) : null}
            </View>
          ) : null}
        </ScrollView>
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

export function SecretaryScreen({ theme, navigation }: PluginScreenProps) {
  const { width: viewportWidth } = useWindowDimensions();
  const isCompact = viewportWidth < 640;
  const canSplitMap = viewportWidth >= 1024;
  const paseo = usePaseo();
  const fetchAgenda = useRpc(listAgendaRpc);
  const upsertAgenda = useRpc(upsertAgendaItemRpc);
  const deleteAgenda = useRpc(deleteAgendaItemRpc);
  const fetchFeed = useRpc(getSecretaryFeedRpc);
  const sendMessageRpc = useRpc(sendSecretaryMessageRpc);
  const updateJevRpc = useRpc(updateJevConfigRpc);
  const reviewGoal = useRpc(reviewGoalRpc);
  const markReadRpc = useRpc(markInboxReadRpc);
  const clearReadRpc = useRpc(clearReadInboxRpc);

  const allProjectsQuery = useMemo(
    (): Query<PluginProjectSnapshot> & { groupBy?: undefined } => ({
      orderBy: (a, b) => a.displayName.localeCompare(b.displayName),
    }),
    [],
  );
  const projectRefs = useProjects(allProjectsQuery);
  const feedScrollRef = useRef<ScrollView | null>(null);
  const screenRootRef = useRef<View | null>(null);

  const [viewMode, setViewMode] = useState<"feed" | "agenda">("feed");
  const [rightMapOpen, setRightMapOpen] = useState(true);
  const [focusedMapWsId, setFocusedMapWsId] = useState<string | null>(null);
  const [expandedReadWsIds, setExpandedReadWsIds] = useState<readonly string[]>([]);
  const [agenda, setAgenda] = useState<AgendaDocument | null>(null);
  const [inboxItems, setInboxItems] = useState<readonly SecretaryInboxItem[]>([]);
  const [secretaryMessages, setSecretaryMessages] = useState<readonly SecretaryChatMessage[]>([]);
  const [secretaryAgentId, setSecretaryAgentId] = useState<string | null>(null);
  const [secretaryStatus, setSecretaryStatus] = useState<
    "not_started" | "idle" | "running" | "error"
  >("not_started");
  const [receipts, setReceipts] = useState<readonly RoutingReceipt[]>([]);
  const [jevStatus, setJevStatus] = useState<JevStatus | null>(null);
  const [runningCount, setRunningCount] = useState(0);
  const [loadingFeed, setLoadingFeed] = useState(false);
  const [lastWsId, setLastWsId] = useState<string | null>(() => getLastWorkspaceId());

  const [quoteTargetWsId, setQuoteTargetWsId] = useState<string | null>(null);
  const [composerText, setComposerText] = useState("");
  const [sending, setSending] = useState(false);

  const [jevEditorOpen, setJevEditorOpen] = useState(false);
  const [jevKeyDraft, setJevKeyDraft] = useState("");
  const [jevEndpointDraft, setJevEndpointDraft] = useState(
    "https://api.typesafe.ai/v1/systemone",
  );
  const [savingJev, setSavingJev] = useState(false);

  const [newAgendaTitle, setNewAgendaTitle] = useState("");
  const [dispatchingItemId, setDispatchingItemId] = useState<string | null>(null);
  const [dispatchBusy, setDispatchBusy] = useState(false);
  const [doneExpanded, setDoneExpanded] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ dataUrl: string; caption: string } | null>(null);

  // Track active status so Cmd+M knows to toggle back to the last workspace
  useEffect(() => {
    setSecretaryScreenActive(true);
    const unsub = subscribeSecretaryNav(() => {
      setLastWsId(getLastWorkspaceId());
    });
    return () => {
      setSecretaryScreenActive(false);
      unsub();
    };
  }, []);

  // Delegated click-to-zoom for any <img> inside the Secretary feed
  useEffect(() => {
    const el = screenRootRef.current as unknown as {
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
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2800);
  }, []);

  const emptySub = useMemo(() => ({}), []);
  useSubscription(
    watchAgendaSubscription,
    emptySub,
    useCallback((event: { agenda: AgendaDocument }) => {
      setAgenda(event.agenda);
    }, []),
  );

  const refreshFeed = useCallback(
    async (silent = false) => {
      if (!silent) setLoadingFeed(true);
      try {
        const [feedRes, agendaRes] = await Promise.all([
          fetchFeed({}),
          agenda ? Promise.resolve(null) : fetchAgenda({}),
        ]);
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
        setReceipts(feedRes.receipts);
        setJevStatus(feedRes.jevStatus);
        setRunningCount(feedRes.runningCount);
        if (agendaRes) setAgenda(agendaRes.agenda);
      } catch {
        // Ignore transient fetch errors
      } finally {
        if (!silent) setLoadingFeed(false);
      }
    },
    [agenda, fetchAgenda, fetchFeed],
  );

  // Initial load + gentle background refresh every 5s so new Leader notifications arrive live while staying on this screen
  useEffect(() => {
    void refreshFeed(false).then(() => {
      setTimeout(() => {
        feedScrollRef.current?.scrollToEnd({ animated: false });
      }, 120);
    });
  }, [refreshFeed]);

  useEffect(() => {
    const intervalMs = secretaryStatus === "running" ? 1500 : 5000;
    const timer = setInterval(() => {
      void refreshFeed(true);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [refreshFeed, secretaryStatus]);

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

  const itemsWithPlans = useMemo(() => {
    const withPlan = inboxItems.filter((i) => Boolean(i.plan && i.plan.nodes.length > 0));
    return [...withPlan].sort((a, b) => {
      if (a.unread !== b.unread) return a.unread ? -1 : 1;
      return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
    });
  }, [inboxItems]);

  const showSplitMap = canSplitMap && viewMode === "feed" && rightMapOpen && itemsWithPlans.length > 0;

  const quoteTarget: SecretaryInboxItem | null = useMemo(() => {
    if (!quoteTargetWsId) return null;
    return inboxItems.find((i) => i.workspaceId === quoteTargetWsId) ?? null;
  }, [inboxItems, quoteTargetWsId]);

  const expandedReadSet = useMemo(() => new Set(expandedReadWsIds), [expandedReadWsIds]);

  const latestReplyableLeader = useMemo<SecretaryInboxItem | null>(() => {
    const replyable = inboxItems.filter((i) => Boolean(i.agentId));
    if (replyable.length === 0) return null;
    const sorted = [...replyable].sort((a, b) => {
      if (a.unread !== b.unread) return a.unread ? -1 : 1;
      return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
    });
    return sorted[0] ?? null;
  }, [inboxItems]);

  const mergedFeed = useMemo<MergedFeedEntry[]>(() => {
    const entries: MergedFeedEntry[] = [];
    for (const item of inboxItems) {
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
    for (const rcpt of receipts) {
      entries.push({
        type: "receipt",
        key: `rcpt:${rcpt.id}`,
        sortTime: rcpt.createdAt,
        receipt: rcpt,
      });
    }
    entries.sort((a, b) => a.sortTime.localeCompare(b.sortTime));
    return entries;
  }, [inboxItems, receipts, secretaryMessages]);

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
        setTimeout(() => feedScrollRef.current?.scrollToEnd({ animated: true }), 80);
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
      } finally {
        setSending(false);
      }
    },
    [refreshFeed, sendMessageRpc, sending, showToast],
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
        setTimeout(() => feedScrollRef.current?.scrollToEnd({ animated: true }), 80);
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
      } finally {
        setSending(false);
      }
    },
    [refreshFeed, sendMessageRpc, sending, showToast],
  );

  const handleSend = useCallback(async () => {
    const clean = composerText.trim();
    if (!clean || sending) return;
    setSending(true);
    try {
      const res = await sendMessageRpc({
        message: clean,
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
      setTimeout(() => {
        feedScrollRef.current?.scrollToEnd({ animated: true });
      }, 80);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  }, [composerText, quoteTarget, refreshFeed, sendMessageRpc, sending, showToast]);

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

  const handleAddAgenda = useCallback(async () => {
    const clean = newAgendaTitle.trim();
    if (!clean) return;
    setNewAgendaTitle("");
    try {
      const res = await upsertAgenda({ title: clean, kind: "manual", status: "todo" });
      setAgenda(res.agenda);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e));
    }
  }, [newAgendaTitle, showToast, upsertAgenda]);

  const handleToggleAgendaDone = useCallback(
    async (item: AgendaItem) => {
      try {
        const nextStatus = item.status === "done" ? "todo" : "done";
        const res = await upsertAgenda({ id: item.id, title: item.title, status: nextStatus });
        setAgenda(res.agenda);
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e));
      }
    },
    [showToast, upsertAgenda],
  );

  const handleDeleteAgenda = useCallback(
    async (id: string) => {
      try {
        const res = await deleteAgenda({ id });
        setAgenda(res.agenda);
      } catch {
        // Ignore
      }
    },
    [deleteAgenda],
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

  const activeAgenda = useMemo(
    () => (agenda?.items ?? []).filter((i) => i.status !== "done"),
    [agenda],
  );
  const doneAgenda = useMemo(
    () => (agenda?.items ?? []).filter((i) => i.status === "done"),
    [agenda],
  );

  return (
    <View
      ref={screenRootRef}
      style={[styles.screenRoot, { backgroundColor: theme.colors.surface0 }]}
    >
      {/* Top Toolbar */}
      <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
        <View style={styles.headerInner}>
          <View style={styles.headerLeft}>
            <Text style={[styles.headerTitle, { color: theme.colors.foreground }]}>✦ 秘书</Text>
            <Text style={[styles.headerMeta, { color: theme.colors.foregroundMuted }]}>
              {unreadCount > 0 ? `${unreadCount} 未读` : "已清零"}
              {runningCount > 0 ? ` · ${runningCount} 运行中` : ""}
            </Text>
          </View>

          <View style={styles.headerRight}>
            {viewMode === "feed" && unreadCount > 0 ? (
              <Pressable
                onPress={() => void handleMarkAllRead()}
                style={[
                  styles.headerBtn,
                  { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
                ]}
              >
                <Text style={[styles.headerBtnText, { color: theme.colors.foregroundMuted }]}>
                  全部已读
                </Text>
              </Pressable>
            ) : null}

            {viewMode === "feed" && readCount > 0 ? (
              <Pressable
                onPress={() => void handleClearRead()}
                style={[
                  styles.headerBtn,
                  { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
                ]}
              >
                <Text style={[styles.headerBtnText, { color: theme.colors.foregroundMuted }]}>
                  清空已读({readCount})
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              onPress={() => setViewMode((m) => (m === "agenda" ? "feed" : "agenda"))}
              style={[
                styles.headerBtn,
                {
                  backgroundColor:
                    viewMode === "agenda" ? theme.colors.surface2 : theme.colors.surface1,
                  borderColor:
                    viewMode === "agenda" ? theme.colors.accent : theme.colors.border,
                },
              ]}
            >
              <Text
                style={[
                  styles.headerBtnText,
                  {
                    color:
                      viewMode === "agenda"
                        ? theme.colors.foreground
                        : theme.colors.foregroundMuted,
                  },
                ]}
              >
                {viewMode === "agenda" ? "← 返回对话流" : `待办(${activeAgenda.length})`}
              </Text>
            </Pressable>

            {canSplitMap && viewMode === "feed" && itemsWithPlans.length > 0 ? (
              <Pressable
                onPress={() => setRightMapOpen((o) => !o)}
                style={[
                  styles.headerBtn,
                  {
                    backgroundColor: rightMapOpen ? theme.colors.surface2 : theme.colors.surface1,
                    borderColor: rightMapOpen ? theme.colors.accent : theme.colors.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.headerBtnText,
                    { color: rightMapOpen ? theme.colors.foreground : theme.colors.foregroundMuted },
                  ]}
                >
                  进展图
                </Text>
              </Pressable>
            ) : null}

            {lastWsId && !isCompact ? (
              <Pressable
                onPress={() => openWorkspaceById(lastWsId)}
                style={[
                  styles.headerBtn,
                  { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
                ]}
              >
                <Text style={[styles.headerBtnText, { color: theme.colors.accent }]}>
                  切回任务 ⌘M
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>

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

      {viewMode === "agenda" ? (
        /* Personal Agenda View */
        <View style={styles.agendaView}>
          <ScrollView
            style={styles.fullScroll}
            contentContainerStyle={styles.scrollContentCenter}
            keyboardShouldPersistTaps="handled"
          >
            <View style={styles.centeredColumn}>
              <TextInput
                value={newAgendaTitle}
                onChangeText={setNewAgendaTitle}
                onSubmitEditing={() => void handleAddAgenda()}
                placeholder="+ 记一件待办（回车添加，支持纯人工事项或一键派给 Leader）"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={[
                  styles.agendaAddInput,
                  {
                    color: theme.colors.foreground,
                    backgroundColor: theme.colors.surface1,
                    borderColor: theme.colors.border,
                  },
                ]}
              />

              {activeAgenda.length === 0 ? (
                <View style={styles.emptyCenter}>
                  <Text style={[styles.emptyTitle, { color: theme.colors.foreground }]}>
                    暂无待办事项
                  </Text>
                  <Text style={[styles.emptyDesc, { color: theme.colors.foregroundMuted }]}>
                    在上方输入这周要做的事，或直接在对话流里告诉 ✦ 秘书帮你记待办。
                  </Text>
                </View>
              ) : (
                activeAgenda.map((item) => {
                  const isPicking = dispatchingItemId === item.id;
                  return (
                    <View
                      key={item.id}
                      style={[
                        styles.agendaRowCard,
                        {
                          backgroundColor: theme.colors.surface1,
                          borderColor: theme.colors.border,
                        },
                      ]}
                    >
                      <View style={styles.agendaRowMain}>
                        <Pressable
                          onPress={() => void handleToggleAgendaDone(item)}
                          style={[styles.checkbox, { borderColor: theme.colors.border }]}
                        />
                        <Pressable
                          onPress={() => {
                            if (item.workspaceId) openWorkspaceById(item.workspaceId);
                          }}
                          style={styles.agendaTitleWrap}
                        >
                          <Text style={[styles.agendaTitle, { color: theme.colors.foreground }]}>
                            {item.title}
                          </Text>
                        </Pressable>

                        {!item.workspaceId ? (
                          <Pressable
                            onPress={() =>
                              setDispatchingItemId((p) => (p === item.id ? null : item.id))
                            }
                            style={[
                              styles.dispatchBtn,
                              {
                                borderColor: theme.colors.border,
                                backgroundColor: theme.colors.surface0,
                              },
                            ]}
                          >
                            <Text style={[styles.dispatchBtnText, { color: theme.colors.accent }]}>
                              派 Leader
                            </Text>
                          </Pressable>
                        ) : (
                          <Pressable onPress={() => openWorkspaceById(item.workspaceId!)}>
                            <Text style={[styles.linkedTag, { color: theme.colors.accent }]}>
                              已派给 Leader →
                            </Text>
                          </Pressable>
                        )}

                        <Pressable onPress={() => void handleDeleteAgenda(item.id)} hitSlop={6}>
                          <Text style={[styles.removeX, { color: theme.colors.foregroundMuted }]}>
                            ×
                          </Text>
                        </Pressable>
                      </View>

                      {isPicking ? (
                        <View style={[styles.projectPicker, { borderTopColor: theme.colors.border }]}>
                          <Text
                            style={[styles.pickerHint, { color: theme.colors.foregroundMuted }]}
                          >
                            选择项目启动 Leader：
                          </Text>
                          <View style={styles.projectChipWrap}>
                            {projectRefs.map((ref) => (
                              <ProjectChip
                                key={ref.key}
                                projectRef={ref}
                                theme={theme}
                                disabled={dispatchBusy}
                                onPick={(proj) => void handleDispatchToProject(item, proj)}
                              />
                            ))}
                          </View>
                        </View>
                      ) : null}
                    </View>
                  );
                })
              )}

              {doneAgenda.length > 0 ? (
                <View style={[styles.doneSection, { borderTopColor: theme.colors.border }]}>
                  <Pressable onPress={() => setDoneExpanded((p) => !p)}>
                    <Text style={[styles.doneToggle, { color: theme.colors.foregroundMuted }]}>
                      {doneExpanded ? "▾" : "▸"} 已完成（{doneAgenda.length}）
                    </Text>
                  </Pressable>
                  {doneExpanded
                    ? doneAgenda.map((item) => (
                        <View key={item.id} style={styles.doneRow}>
                          <Pressable
                            onPress={() => void handleToggleAgendaDone(item)}
                            style={[
                              styles.checkbox,
                              {
                                borderColor: theme.colors.statusSuccess,
                                backgroundColor: theme.colors.statusSuccess,
                              },
                            ]}
                          >
                            <Text style={styles.checkboxMark}>✓</Text>
                          </Pressable>
                          <Text
                            style={[
                              styles.agendaTitle,
                              styles.doneTitle,
                              { color: theme.colors.foregroundMuted },
                            ]}
                          >
                            {item.title}
                          </Text>
                          <Pressable onPress={() => void handleDeleteAgenda(item.id)} hitSlop={6}>
                            <Text style={[styles.removeX, { color: theme.colors.foregroundMuted }]}>
                              ×
                            </Text>
                          </Pressable>
                        </View>
                      ))
                    : null}
                </View>
              ) : null}
            </View>
          </ScrollView>
        </View>
      ) : (
        /* Full-Page Split View: Left Chat Feed | Right Dedicated Progress Map Pane */
        <View style={styles.splitBody}>
        <View style={styles.feedContainer}>
          <ScrollView
            ref={feedScrollRef}
            style={[
              styles.fullScroll,
              {
                WebkitOverflowScrolling: "touch",
                overscrollBehavior: "contain",
                touchAction: "pan-y",
              } as never,
            ]}
            contentContainerStyle={styles.scrollContentCenter}
            keyboardShouldPersistTaps="handled"
          >
            <View style={styles.centeredColumn}>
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
                              <Text style={[styles.redirectLink, { color: theme.colors.accent }]}>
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
                                <Text style={[styles.redirectLink, { color: theme.colors.accent }]}>
                                  改发给「{latestReplyableLeader.workspaceTitle}」
                                </Text>
                              </Pressable>
                            ) : null}
                          </View>
                        </View>
                      );
                    }
                    return (
                      <View key={entry.key} style={styles.feedMessageBlock}>
                        <View style={styles.msgSenderRow}>
                          <View style={styles.msgSenderLeft}>
                            <View
                              style={[
                                styles.avatarDot,
                                {
                                  backgroundColor: theme.colors.accent,
                                  borderColor: theme.colors.accent,
                                },
                              ]}
                            >
                              <Text style={[styles.avatarChar, { color: theme.colors.accentForeground }]}>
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
                        <View
                          style={[
                            styles.messageCard,
                            {
                              backgroundColor: theme.colors.surface1,
                              borderColor: theme.colors.border,
                            },
                          ]}
                        >
                          <ChatRichText text={msg.text} agentId={secretaryAgentId} />
                        </View>
                      </View>
                    );
                  }

                  // Leader notification block
                  const item = entry.item;
                  const meta = inboxKindMeta(item.kind, theme);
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
                      </View>
                    );
                  }

                  return (
                    <View
                      key={entry.key}
                      style={[
                        styles.feedMessageBlock,
                        !item.unread ? styles.feedMessageRead : null,
                      ]}
                    >
                      <View style={styles.msgSenderRow}>
                        <View style={styles.msgSenderLeft}>
                          <View
                            style={[
                              styles.avatarDot,
                              {
                                backgroundColor: item.unread ? meta.dot : theme.colors.surface2,
                                borderColor: item.unread ? meta.dot : theme.colors.border,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.avatarChar,
                                { color: item.unread ? "#ffffff" : theme.colors.foregroundMuted },
                              ]}
                            >
                              {item.workspaceTitle.slice(0, 1).toUpperCase()}
                            </Text>
                          </View>

                          <Text
                            numberOfLines={1}
                            style={[styles.senderName, { color: theme.colors.foreground }]}
                          >
                            {item.workspaceTitle}
                          </Text>

                          <View style={[styles.kindPill, { backgroundColor: meta.bg }]}>
                            <Text style={[styles.kindPillText, { color: meta.text }]}>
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
                      </View>

                      <View
                        style={[
                          styles.messageCard,
                          {
                            backgroundColor: theme.colors.surface1,
                            borderColor: isQuotingThis ? theme.colors.accent : theme.colors.border,
                          },
                        ]}
                      >
                        {item.lastUserMessage ? (
                          <View
                            style={[
                              styles.quoteAnchor,
                              { borderLeftColor: theme.colors.border },
                            ]}
                          >
                            <Text
                              numberOfLines={2}
                              style={[styles.quoteAnchorText, { color: theme.colors.foregroundMuted }]}
                            >
                              你：{item.lastUserMessage}
                            </Text>
                          </View>
                        ) : null}

                        {item.kind === "pending_review" ? (
                          <View style={styles.reportPart}>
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

                      <View style={styles.bubbleFooter}>
                        {item.agentId ? (
                          <Pressable
                            onPress={() => {
                              setQuoteTargetWsId((prev) =>
                                prev === item.workspaceId ? null : item.workspaceId,
                              );
                              if (item.plan && item.plan.nodes.length > 0) {
                                setFocusedMapWsId(item.workspaceId);
                              }
                            }}
                            style={[
                              styles.inlineActionBtn,
                              {
                                backgroundColor: isQuotingThis
                                  ? theme.colors.surface2
                                  : "transparent",
                                borderColor: isQuotingThis
                                  ? theme.colors.accent
                                  : theme.colors.border,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.inlineActionText,
                                {
                                  color: isQuotingThis
                                    ? theme.colors.accent
                                    : theme.colors.foregroundMuted,
                                },
                              ]}
                            >
                              {isQuotingThis ? "已引用" : "回复"}
                            </Text>
                          </Pressable>
                        ) : null}

                        {item.plan && item.plan.nodes.length > 0 && canSplitMap ? (
                          <Pressable
                            onPress={() => {
                              setFocusedMapWsId(item.workspaceId);
                              setRightMapOpen(true);
                            }}
                            style={[
                              styles.inlineActionBtn,
                              {
                                backgroundColor:
                                  showSplitMap &&
                                  (focusedMapWsId ?? itemsWithPlans[0]?.workspaceId) ===
                                    item.workspaceId
                                    ? theme.colors.surface2
                                    : "transparent",
                                borderColor:
                                  showSplitMap &&
                                  (focusedMapWsId ?? itemsWithPlans[0]?.workspaceId) ===
                                    item.workspaceId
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
                              进展图{item.planProgress ? ` ${item.planProgress}` : ""}
                            </Text>
                          </Pressable>
                        ) : null}

                        {!item.unread ? (
                          <Pressable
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
                          onPress={() => openWorkspaceById(item.workspaceId)}
                          style={[styles.inlineActionBtn, { borderColor: theme.colors.border }]}
                        >
                          <Text style={[styles.inlineActionText, { color: theme.colors.accent }]}>
                            原现场 →
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  );
                })
              )}

              {secretaryStatus === "running" ? (
                <View style={styles.thinkingRow}>
                  <ActivityIndicator size="small" color={theme.colors.accent} />
                  <Text style={[styles.thinkingText, { color: theme.colors.foregroundMuted }]}>
                    ✦ 秘书正在思考回复…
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

          {/* Anchored Spacious Bottom Composer */}
          <View style={[styles.composerBar, { borderTopColor: theme.colors.border }]}>
            <View style={styles.centeredColumn}>
              <View style={styles.replyQuoteRow}>
                {quoteTarget ? (
                  <View style={styles.quoteChipRow}>
                    <Text style={[styles.replyQuoteText, { color: theme.colors.accent }]}>
                      ↳ 直接回复「{quoteTarget.workspaceTitle}」Leader（0 延迟直发）
                    </Text>
                    <Pressable onPress={() => setQuoteTargetWsId(null)} hitSlop={6}>
                      <Text style={[styles.cancelQuote, { color: theme.colors.foregroundMuted }]}>
                        × 取消引用
                      </Text>
                    </Pressable>
                  </View>
                ) : (
                  <Pressable
                    onPress={() => setJevEditorOpen((o) => !o)}
                    style={styles.jevStatusRow}
                  >
                    <View
                      style={[
                        styles.jevDot,
                        {
                          backgroundColor:
                            jevStatus?.lastStatus === "error"
                              ? "#d97706"
                              : jevStatus?.configured
                                ? theme.colors.statusSuccess
                                : theme.colors.foregroundMuted,
                        },
                      ]}
                    />
                    <Text
                      numberOfLines={1}
                      style={[styles.replyQuoteHint, { color: theme.colors.foregroundMuted }]}
                    >
                      {jevStatus?.lastStatus === "error"
                        ? "Jev 异常（自动兜底给秘书 · 点此换 Key）"
                        : jevStatus?.configured
                          ? isCompact
                            ? `⚡ Jev 自动路由${
                                jevStatus.lastLatencyMs != null
                                  ? ` · ${jevStatus.lastLatencyMs}ms`
                                  : "已就绪"
                              }`
                            : `⚡ Jev 策略路由已就绪${
                                jevStatus.lastLatencyMs != null
                                  ? ` · ${jevStatus.lastLatencyMs}ms`
                                  : ""
                              } · 自动区分回复 Leader 或找秘书`
                          : "未配置 Jev · 默认发给 ✦ 秘书（点此配置）"}
                    </Text>
                  </Pressable>
                )}
              </View>

              <View style={styles.composerInputRow}>
                <TextInput
                  value={composerText}
                  onChangeText={setComposerText}
                  onSubmitEditing={() => void handleSend()}
                  placeholder={
                    quoteTarget
                      ? `直接回复「${quoteTarget.workspaceTitle}」Leader（回车发送）…`
                      : "直接打字：自然回复某位 Leader，或让 ✦ 秘书查全局进度 / 记待办…"
                  }
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={[
                    styles.composerInput,
                    {
                      color: theme.colors.foreground,
                      backgroundColor: theme.colors.surface1,
                      borderColor: quoteTarget ? theme.colors.accent : theme.colors.border,
                    },
                  ]}
                />
                <Pressable
                  disabled={sending || !composerText.trim()}
                  onPress={() => void handleSend()}
                  style={[
                    styles.sendBtn,
                    {
                      backgroundColor: theme.colors.accent,
                      opacity: sending || !composerText.trim() ? 0.45 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.sendBtnText, { color: theme.colors.accentForeground }]}>
                    {sending ? "发送中" : "发送"}
                  </Text>
                </Pressable>
              </View>
            </View>
          </View>
        </View>

        {showSplitMap ? (
          <RightProgressMapPane
            itemsWithPlans={itemsWithPlans}
            focusedWsId={focusedMapWsId}
            onSelectWsId={setFocusedMapWsId}
            onOpenWorkspace={openWorkspaceById}
            onClose={() => setRightMapOpen(false)}
            theme={theme}
          />
        ) : null}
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
  messageCard: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 12,
    overflow: "hidden",
  },
  richScrollWrap: {
    width: "100%",
  },
  bubbleFooter: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 7,
    paddingLeft: 2,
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
  senderName: {
    fontSize: 13.5,
    fontWeight: "600",
    flexShrink: 1,
  },
  kindPill: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 4,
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
    borderLeftWidth: 2.5,
    paddingLeft: 10,
    paddingVertical: 2,
  },
  quoteAnchorText: {
    fontSize: 12,
    lineHeight: 17,
  },
  reportPart: {
    gap: 10,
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
  agendaView: {
    flex: 1,
    minHeight: 0,
  },
  agendaAddInput: {
    fontSize: 13.5,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  agendaRowCard: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 11,
    gap: 8,
  },
  agendaRowMain: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  checkbox: {
    width: 16,
    height: 16,
    borderRadius: 4,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  checkboxMark: {
    color: "#ffffff",
    fontSize: 10,
    fontWeight: "700",
  },
  agendaTitleWrap: {
    flex: 1,
  },
  agendaTitle: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  doneTitle: {
    textDecorationLine: "line-through",
    opacity: 0.7,
    flex: 1,
  },
  dispatchBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
  },
  dispatchBtnText: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  linkedTag: {
    fontSize: 12,
  },
  removeX: {
    fontSize: 16,
    lineHeight: 16,
    paddingHorizontal: 4,
  },
  projectPicker: {
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  pickerHint: {
    fontSize: 11.5,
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
  doneSection: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  doneToggle: {
    fontSize: 12,
    fontWeight: "600",
  },
  doneRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 6,
    paddingVertical: 4,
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
    paddingHorizontal: 8,
    paddingVertical: 3.5,
    borderRadius: 12,
    borderWidth: 1,
    maxWidth: 160,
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
  rightPaneScroll: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 12,
  },
  rightPaneSummary: {
    borderRadius: 9,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 9,
    gap: 6,
  },
  rightPaneSummaryTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  rightPaneTaskName: {
    fontSize: 12.5,
    fontWeight: "600",
    flex: 1,
  },
  rightPaneTrack: {
    width: "100%",
    height: 5,
    borderRadius: 3,
    overflow: "hidden",
  },
  rightPaneGoalText: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  verticalDag: {
    alignItems: "center",
    gap: 6,
  },
  verticalDagArrow: {
    fontSize: 12,
    opacity: 0.55,
  },
  verticalDagRow: {
    width: "100%",
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: 6,
  },
  verticalDagNode: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    flexGrow: 1,
    flexBasis: 140,
    maxWidth: "100%",
  },
  inlineMapFill: {
    height: "100%",
    borderRadius: 3,
  },
  inlineMapCount: {
    fontSize: 11.5,
    fontWeight: "600",
    flexShrink: 0,
  },
  inlineMapToggle: {
    fontSize: 11.5,
    fontWeight: "600",
    flexShrink: 0,
  },
  inlineMapNodeIcon: {
    fontSize: 11,
    fontWeight: "700",
    flexShrink: 0,
  },
  inlineMapNodeTitle: {
    fontSize: 11.5,
    fontWeight: "500",
    lineHeight: 15,
    flexShrink: 1,
  },
  inlineNodeDetail: {
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 4,
  },
  inlineNodeDetailHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  inlineNodeDetailTitle: {
    fontSize: 12,
    fontWeight: "600",
    flex: 1,
  },
  inlineNodeDetailText: {
    fontSize: 11.5,
    lineHeight: 17,
  },
});
