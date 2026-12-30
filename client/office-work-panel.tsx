import React, { useMemo, useState } from "react";
import { ActivityIndicator, Platform, processColor, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import type { OfficeState } from "../shared/office";
import { getLeaderOverviewRpc } from "../shared/overview-contracts";
import { officeAcceptanceListRpc } from "../shared/office-acceptance";
import { OfficeAcceptance } from "./office-acceptance";
import { itemKey, reportMatter } from "./office-acceptance-logic";
import { relativeTime } from "./overview-logic";
import { SecretaryPlansPanel } from "./secretary-plans-panel";
import { MemoryDrawer } from "./memory-drawer";
import { TodoDocView } from "./todo-doc-view";
import type { LeftPanelTab, WorkPanelSection } from "./office-stage-logic";
import { buildPendingMatters, type InviteDraftResult, type PendingMatter, type PendingMatterStatus } from "./office-work-panel-logic";

const WARM = {
  paper: "#fff8e6",
  paperCard: "#fffdf6",
  headerBg: "#f9edd0",
  tabTrack: "#efe0be",
  border: "#dec897",
  borderStrong: "#caa66e",
  wood: "#744023",
  ink: "#473625",
  inkMuted: "#7d6449",
  green: "#346448",
  greenDark: "#233f2c",
  greenText: "#fffde9",
  sageBg: "#deebc9",
  sageBorder: "#a5bc8f",
  sageInk: "#2b553b",
  amberBg: "#fbe7be",
  amberBorder: "#d6a45b",
  amberInk: "#7a4c14",
  dangerBg: "#f9dfd7",
  dangerBorder: "#d89682",
  dangerInk: "#8a2f1d",
  neutralBg: "#f2e7cf",
  neutralBorder: "#cfb98f",
  neutralInk: "#66513d",
} as const;

function badgeColors(status: PendingMatterStatus) {
  if (status === "pending_review") return { bg: WARM.sageBg, border: WARM.sageBorder, fg: WARM.sageInk };
  if (status === "waiting") return { bg: WARM.amberBg, border: WARM.amberBorder, fg: WARM.amberInk };
  if (status === "failed") return { bg: WARM.dangerBg, border: WARM.dangerBorder, fg: WARM.dangerInk };
  return { bg: WARM.neutralBg, border: WARM.neutralBorder, fg: WARM.neutralInk };
}

function ChatBubbleIcon({ color }: { color: string }) {
  return (
    <View pointerEvents="none" style={s.chatIconWrap}>
      <View style={[s.chatIconBody, { borderColor: color }]}>
        <View style={[s.chatIconDot, { backgroundColor: color }]} />
        <View style={[s.chatIconDot, { backgroundColor: color }]} />
      </View>
      <View style={[s.chatIconTail, { backgroundColor: color }]} />
    </View>
  );
}

function PanelChatButton({
  onPress,
  floating = false,
  presenting = false,
}: {
  onPress: () => void;
  floating?: boolean;
  presenting?: boolean;
}) {
  return (
    <Pressable
      testID="office-panel-chat"
      accessibilityRole="button"
      accessibilityLabel="打开秘书聊天"
      hitSlop={6}
      onPress={onPress}
      style={({ pressed }) => [
        floating
          ? [s.floatingChatBtn, { bottom: presenting ? 68 : 14 }]
          : s.headerIconBtn,
        pressed && s.pressed,
      ]}
    >
      <ChatBubbleIcon color={floating ? WARM.greenText : WARM.green} />
    </Pressable>
  );
}

type Props = {
  hostId: string;
  theme: PluginTheme;
  compact: boolean;
  panelOpen: boolean;
  chatOpen: boolean;
  tab: LeftPanelTab;
  section: WorkPanelSection;
  presenting: boolean;
  currentLeader: OfficeState["leader"];
  onSelectSection: (section: WorkPanelSection) => void;
  onClosePanel: () => void;
  onOpenChat: () => void;
  onInviteMatter: (matter: PendingMatter) => InviteDraftResult;
  materialContent: React.ReactNode;
};

export function OfficeWorkPanel({
  hostId,
  theme,
  compact,
  panelOpen,
  chatOpen,
  tab,
  section,
  presenting,
  currentLeader,
  onSelectSection,
  onClosePanel,
  onOpenChat,
  onInviteMatter,
  materialContent,
}: Props) {
  const [memoryOpen, setMemoryOpen] = useState(false);
  const getOverview = useRpc(getLeaderOverviewRpc);
  const [workMounted, setWorkMounted] = useState(false);
  if (panelOpen && tab === "work" && !workMounted) setWorkMounted(true);

  const [todoOpenCount, setTodoOpenCount] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: "ok" | "warn" } | null>(null);

  const overviewQuery = useQuery({
    enabled: panelOpen,
    queryKey: ["paseo-task-view", "office-work-overview", hostId],
    queryFn: () => getOverview({}),
    retry: false,
    refetchInterval: panelOpen && tab === "work" && section === "pending" ? 8000 : false,
  });

  const listAcceptance = useRpc(officeAcceptanceListRpc);
  const [meeting, setMeeting] = useState<string | null | undefined>();
  const acceptance = useQuery({
    enabled: panelOpen && tab === "work" && section === "pending" && meeting === undefined,
    queryKey: ["paseo-task-view", "office-acceptance", hostId],
    queryFn: () => listAcceptance({}),
    retry: false,
  });
  const items = acceptance.data?.items ?? [];
  const matters = useMemo(() => {
    const overview = buildPendingMatters(overviewQuery.data?.leaders ?? []);
    const missing = items.filter(i => !overview.some(m =>
      m.workspaceId === i.ref.workspaceId && m.thingId === i.ref.thingId));
    return [...missing.map(i => ({...reportMatter(i), statusLabel: i.thing.reviewStatus === "pending" ? "待验收" : "步骤核实"})), ...overview];
  }, [overviewQuery.data?.leaders, acceptance.data]);
  const rgb = processColor(theme.colors.surface0);
  const dark = typeof rgb === "number" &&
    (0.2126 * ((rgb >>> 16) & 255) + 0.7152 * ((rgb >>> 8) & 255) + 0.0722 * (rgb & 255)) < 128;
  const reviewCount = useMemo(
    () => matters.filter(m => m.status === "pending_review").length,
    [matters],
  );

  // Harmonize reused TodoDocView and SecretaryPlansPanel with the warm cream-paper frame.
  const warmTheme = useMemo<PluginTheme>(() => ({
    ...theme,
    colors: {
      ...theme.colors,
      surface0: WARM.paper,
      surface1: WARM.paperCard,
      surface2: WARM.tabTrack,
      foreground: WARM.ink,
      foregroundMuted: WARM.inkMuted,
      border: WARM.border,
      accent: WARM.green,
      accentForeground: WARM.greenText,
      statusSuccess: WARM.green,
      statusDanger: WARM.dangerInk,
    },
  }), [theme]);

  const handleInvite = (matter: PendingMatter) => {
    const result = onInviteMatter(matter);
    setNotice({
      text: result.notice,
      tone: result.status === "confirm_in_chat" || result.status === "already_present" ? "ok" : "warn",
    });
  };

  const workVisible = tab === "work";
  const materialVisible = tab === "material";
  const now = Date.now();

  return (
    <View testID="office-left-panel" style={s.root}>
      <MemoryDrawer open={memoryOpen} theme={warmTheme} onClose={() => setMemoryOpen(false)}
        context={currentLeader?.id ? { leaderId: currentLeader.id } : undefined} />
      {/* Mutually exclusive layers kept mounted to preserve drafts, lecture playback, and scroll */}
      <View style={s.stage}>
        {/* Layer 1: 工作面板 (single compact header row: 计划 / 待办 / 待处理 + optional chat icon + close) */}
        <View
          testID="office-work-panel"
          pointerEvents={workVisible ? "auto" : "none"}
          accessibilityElementsHidden={!workVisible}
          importantForAccessibility={workVisible ? "auto" : "no-hide-descendants"}
          style={workVisible ? s.visibleLayer : s.hiddenLayer}
        >
          <View style={[s.workHeader, compact && s.workHeaderCompact]}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={s.workTabsScroll}
              contentContainerStyle={s.workTabsRow}
            >
              <View style={s.workTabsGroup} accessibilityRole="tablist">
                <Pressable
                  testID="office-work-tab-plans"
                  accessibilityRole="tab"
                  accessibilityState={{ selected: section === "plans" }}
                  onPress={() => onSelectSection("plans")}
                  style={({ pressed }) => [
                    s.subTab,
                    compact && s.subTabCompact,
                    section === "plans" && s.subTabActive,
                    pressed && s.pressed,
                  ]}
                >
                  <Text numberOfLines={1} style={[s.subTabText, section === "plans" && s.subTabTextActive]}>
                    计划
                  </Text>
                </Pressable>
                <Pressable
                  testID="office-work-tab-todo"
                  accessibilityRole="tab"
                  accessibilityState={{ selected: section === "todo" }}
                  onPress={() => onSelectSection("todo")}
                  style={({ pressed }) => [
                    s.subTab,
                    compact && s.subTabCompact,
                    section === "todo" && s.subTabActive,
                    pressed && s.pressed,
                  ]}
                >
                  <Text numberOfLines={1} style={[s.subTabText, section === "todo" && s.subTabTextActive]}>
                    待办{todoOpenCount ? ` · ${todoOpenCount}` : ""}
                  </Text>
                </Pressable>
                <Pressable
                  testID="office-work-tab-pending"
                  accessibilityRole="tab"
                  accessibilityState={{ selected: section === "pending" }}
                  onPress={() => onSelectSection("pending")}
                  style={({ pressed }) => [
                    s.subTab,
                    compact && s.subTabCompact,
                    section === "pending" && s.subTabActive,
                    pressed && s.pressed,
                  ]}
                >
                  <Text numberOfLines={1} style={[s.subTabText, section === "pending" && s.subTabTextActive]}>
                    待处理{matters.length > 0 ? ` · ${matters.length}` : ""}
                  </Text>
                </Pressable>
              </View>
            </ScrollView>
            <View style={s.headerActions}>
              <Pressable testID="office-memory-trigger" accessibilityRole="button" accessibilityLabel="秘书记忆"
                onPress={() => setMemoryOpen(true)} style={({ pressed }) => [s.subTab, compact && s.subTabCompact, pressed && s.pressed]}>
                <Text style={s.subTabText}>记忆</Text>
              </Pressable>
              {workVisible && !chatOpen && <PanelChatButton onPress={onOpenChat} />}
              <Pressable
                testID="office-left-close"
                accessibilityRole="button"
                accessibilityLabel="关闭工作面板"
                hitSlop={8}
                onPress={onClosePanel}
                style={({ pressed }) => [s.closeBtn, pressed && s.pressed]}
              >
                <Text style={s.closeText}>×</Text>
              </Pressable>
            </View>
          </View>

          {notice && (
            <View
              testID="office-work-notice"
              style={[s.noticeBar, notice.tone === "warn" ? s.noticeWarn : s.noticeOk]}
            >
              <Text style={[s.noticeText, notice.tone === "warn" ? s.noticeWarnText : s.noticeOkText]}>
                {notice.text}
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="关闭提示" hitSlop={8} onPress={() => setNotice(null)}>
                <Text style={[s.noticeClose, notice.tone === "warn" ? s.noticeWarnText : s.noticeOkText]}>×</Text>
              </Pressable>
            </View>
          )}

          <View style={s.stage}>
            {/* Sub-pane A: 待我处理事项（含待验收） */}
            <View
              testID="office-work-pending"
              pointerEvents={section === "pending" ? "auto" : "none"}
              accessibilityElementsHidden={section !== "pending"}
              importantForAccessibility={section === "pending" ? "auto" : "no-hide-descendants"}
              style={section === "pending" ? s.visibleLayer : s.hiddenLayer}
            >
              {meeting !== undefined && <OfficeAcceptance key={hostId} initial={meeting} items={items}
                warnings={acceptance.data?.warnings ?? []} theme={dark ? theme : warmTheme}
                leaderId={currentLeader?.id} ask={handleInvite} close={() => setMeeting(undefined)}
                refresh={async () => {
                  void overviewQuery.refetch();
                  await acceptance.refetch({throwOnError:true});
                }}/>}
              <ScrollView style={[s.scroll, meeting !== undefined && {display:"none"}]} contentContainerStyle={[s.listContent, compact && s.listContentCompact]}>
                <View style={s.summaryRow}>
                  <Text style={s.summaryText}>
                    {matters.length > 0
                      ? `共 ${matters.length} 项待处理${reviewCount > 0 ? ` · 含 ${reviewCount} 项待验收` : ""}`
                      : "待我处理事项（含待验收）"}
                  </Text>
                  <Pressable
                    testID="office-work-refresh"
                    accessibilityRole="button"
                    accessibilityLabel="刷新待处理事项"
                    hitSlop={6}
                    onPress={() => {void overviewQuery.refetch(); void acceptance.refetch();}}
                    style={({ pressed }) => [s.refreshBtn, pressed && s.pressed]}
                  >
                    <Text style={s.refreshText}>{overviewQuery.isFetching ? "刷新中…" : "刷新"}</Text>
                  </Pressable>
                </View>

                {acceptance.isError ? <Text style={s.noticeWarnText}>验收清单读取失败，请刷新重试。</Text> :
                  acceptance.isLoading ? <Text style={s.mutedText}>正在读取验收报告…</Text> :
                  items.length > 0 && <View style={s.actionRow}>
                    <Pressable accessibilityRole="button" testID="office-acceptance-batch"
                      onPress={() => {setNotice(null);setMeeting(null);}} style={s.primaryBtn}>
                      <Text style={s.primaryBtnText}>批量验收 · {items.length}</Text>
                    </Pressable>
                    <Text style={s.metaText}>跨工作区 · 含步骤核实</Text>
                  </View>}
                {acceptance.data?.warnings.map((w,i) => <Text key={i} style={s.noticeWarnText}>{w}</Text>)}

                {overviewQuery.isLoading && !items.length && !overviewQuery.data ? (
                  <View style={s.centerBox}>
                    <ActivityIndicator color={WARM.green} />
                    <Text style={s.mutedText}>正在读取待处理事项…</Text>
                  </View>
                ) : overviewQuery.error && !items.length ? (
                  <View style={s.centerBox}>
                    <Text style={s.mutedText}>读取待处理事项失败</Text>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {void overviewQuery.refetch(); void acceptance.refetch();}}
                      style={({ pressed }) => [s.primaryBtn, pressed && s.pressed]}
                    >
                      <Text style={s.primaryBtnText}>重试</Text>
                    </Pressable>
                  </View>
                ) : matters.length === 0 ? (
                  <View style={s.centerBox}>
                    <Text style={s.emptyTitle}>暂无待处理或待验收事项</Text>
                    <Text style={s.mutedText}>
                      当有任务等你回复、提交验收或需要关注时，会自动出现在这里。
                    </Text>
                  </View>
                ) : (
                  matters.map(matter => {
                    const review = items.find(i => i.ref.workspaceId === matter.workspaceId && i.ref.thingId === matter.thingId);
                    const colors = badgeColors(matter.status);
                    const timeLabel = relativeTime(matter.updatedAt, now);
                    const alreadyHere = !!currentLeader && currentLeader.name.trim() === matter.ownerName;
                    return (
                      <View key={matter.id} testID={`office-matter-${matter.id}`} style={s.matterCard}>
                        <View style={s.matterHead}>
                          <View style={[s.statusBadge, { backgroundColor: colors.bg, borderColor: colors.border }]}>
                            <Text style={[s.statusBadgeText, { color: colors.fg }]}>{matter.statusLabel}</Text>
                          </View>
                          <Text numberOfLines={2} style={s.matterTitle}>{matter.title}</Text>
                        </View>

                        <View style={s.metaRow}>
                          {!!matter.ownerName && (
                            <Text numberOfLines={1} style={s.metaText}>
                              负责人 · {matter.ownerName}
                            </Text>
                          )}
                          {matter.progress && (
                            <Text style={s.metaText}>
                              进度 {matter.progress.done}/{matter.progress.total}
                            </Text>
                          )}
                          {!!timeLabel && <Text style={s.metaText}>{timeLabel}</Text>}
                        </View>

                        {!!matter.detail && (
                          <Text numberOfLines={3} style={s.matterDetail}>{matter.detail}</Text>
                        )}

                        {review && !acceptance.isError ? (
                          <View style={s.actionRow}>
                            <Pressable testID={`office-review-${matter.id}`} accessibilityRole="button"
                              onPress={() => {setNotice(null);setMeeting(itemKey(review.ref));}} style={s.primaryBtn}>
                              <Text style={s.primaryBtnText}>进入验收会</Text>
                            </Pressable>
                          </View>
                        ) : matter.hasUniqueOwner && (
                          <View style={s.actionRow}>
                            <Pressable
                              testID={`office-invite-${matter.id}`}
                              accessibilityRole="button"
                              accessibilityLabel={alreadyHere ? `将事项填入与 ${matter.ownerName} 的对话` : `请 ${matter.ownerName} 的负责人来办公室`}
                              onPress={() => handleInvite(matter)}
                              style={({ pressed }) => [
                                alreadyHere ? s.secondaryBtn : s.primaryBtn,
                                pressed && s.pressed,
                              ]}
                            >
                              <Text style={alreadyHere ? s.secondaryBtnText : s.primaryBtnText}>
                                {alreadyHere ? "已在办公室 · 附事项沟通" : "请负责人来办公室"}
                              </Text>
                            </Pressable>
                          </View>
                        )}
                      </View>
                    );
                  })
                )}
              </ScrollView>
            </View>

            {/* Sub-pane B: 待办 (TodoDocView) */}
            <View
              testID="office-work-todo"
              pointerEvents={section === "todo" ? "auto" : "none"}
              accessibilityElementsHidden={section !== "todo"}
              importantForAccessibility={section === "todo" ? "auto" : "no-hide-descendants"}
              style={section === "todo" ? s.visibleLayer : s.hiddenLayer}
            >
              {workMounted && (
                <TodoDocView theme={warmTheme} onOpenCountChange={setTodoOpenCount} />
              )}
            </View>

            {/* Sub-pane C: 秘书计划 (SecretaryPlansPanel) */}
            <View
              testID="office-work-plans"
              pointerEvents={section === "plans" ? "auto" : "none"}
              accessibilityElementsHidden={section !== "plans"}
              importantForAccessibility={section === "plans" ? "auto" : "no-hide-descendants"}
              style={section === "plans" ? s.visibleLayer : s.hiddenLayer}
            >
              {workMounted && <SecretaryPlansPanel theme={warmTheme} />}
            </View>
          </View>
        </View>

        {/* Layer 2: 工作台（材料与讲解，直接复用 Board 标题与关闭，无双标题） */}
        <View
          testID="office-material-panel"
          pointerEvents={materialVisible ? "auto" : "none"}
          accessibilityElementsHidden={!materialVisible}
          importantForAccessibility={materialVisible ? "auto" : "no-hide-descendants"}
          style={materialVisible ? s.visibleLayer : s.hiddenLayer}
        >
          {materialContent ? (
            materialContent
          ) : (
            <View style={s.emptyBoard}>
              <Text style={s.emptyTitle}>暂无讲解材料</Text>
              <Text style={s.mutedText}>
                当秘书或负责人在对话中展示方案、文档或图表时，工作台会自动打开并同步讲解。
              </Text>
              <Pressable
                testID="office-board-empty-close"
                accessibilityRole="button"
                accessibilityLabel="关闭工作台"
                onPress={onClosePanel}
                style={({ pressed }) => [s.secondaryBtn, pressed && s.pressed]}
              >
                <Text style={s.secondaryBtnText}>关闭</Text>
              </Pressable>
            </View>
          )}
          {materialVisible && !chatOpen && (
            <PanelChatButton floating presenting={presenting} onPress={onOpenChat} />
          )}
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  root: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    backgroundColor: WARM.paper,
  },
  workHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    backgroundColor: WARM.headerBg,
    borderBottomWidth: 1,
    borderColor: WARM.border,
  },
  workHeaderCompact: {
    paddingHorizontal: 7,
    paddingVertical: 4,
    gap: 4,
  },
  workTabsScroll: {
    flex: 1,
    minWidth: 0,
  },
  workTabsRow: {
    alignItems: "center",
  },
  workTabsGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  headerIconBtn: {
    width: 28,
    height: 28,
    borderRadius: 7,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: WARM.paperCard,
    borderWidth: 1,
    borderColor: WARM.borderStrong,
  },
  floatingChatBtn: {
    position: "absolute",
    right: 14,
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: WARM.green,
    borderWidth: 1,
    borderColor: WARM.greenDark,
    shadowColor: "#233f2c",
    shadowOpacity: 0.3,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 4,
    elevation: 4,
    zIndex: 10,
  },
  chatIconWrap: {
    width: 16,
    height: 15,
    alignItems: "center",
    justifyContent: "flex-start",
  },
  chatIconBody: {
    width: 15,
    height: 11,
    borderRadius: 4,
    borderWidth: 1.6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 2.5,
  },
  chatIconDot: {
    width: 2.2,
    height: 2.2,
    borderRadius: 1.1,
  },
  chatIconTail: {
    width: 4,
    height: 3,
    borderBottomLeftRadius: 1,
    borderBottomRightRadius: 2,
    alignSelf: "flex-start",
    marginLeft: 3,
    marginTop: -1,
  },
  closeBtn: {
    width: 28,
    height: 28,
    borderRadius: 7,
    alignItems: "center",
    justifyContent: "center",
  },
  closeText: {
    fontSize: 19,
    lineHeight: 21,
    color: WARM.inkMuted,
    fontWeight: "600",
  },
  stage: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    position: "relative",
  },
  visibleLayer: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  hiddenLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    opacity: 0,
    zIndex: -1,
    ...Platform.select({ web: { visibility: "hidden" } as object }),
  },
  subTab: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 7,
    backgroundColor: WARM.paperCard,
    borderWidth: 1,
    borderColor: WARM.border,
  },
  subTabCompact: {
    paddingHorizontal: 7,
    paddingVertical: 3.5,
  },
  subTabActive: {
    backgroundColor: WARM.green,
    borderColor: WARM.greenDark,
  },
  subTabText: {
    fontSize: 12.5,
    fontWeight: "600",
    color: WARM.ink,
  },
  subTabTextActive: {
    color: WARM.greenText,
  },
  noticeBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderBottomWidth: 1,
  },
  noticeOk: {
    backgroundColor: WARM.sageBg,
    borderColor: WARM.sageBorder,
  },
  noticeWarn: {
    backgroundColor: WARM.amberBg,
    borderColor: WARM.amberBorder,
  },
  noticeText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "500",
  },
  noticeOkText: { color: WARM.sageInk },
  noticeWarnText: { color: WARM.amberInk },
  noticeClose: {
    fontSize: 16,
    fontWeight: "700",
    paddingHorizontal: 2,
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  listContent: {
    padding: 12,
    gap: 10,
    paddingBottom: 24,
  },
  listContentCompact: {
    padding: 9,
    gap: 8,
    paddingBottom: 20,
  },
  summaryRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 2,
  },
  summaryText: {
    fontSize: 12,
    fontWeight: "600",
    color: WARM.inkMuted,
    flexShrink: 1,
  },
  refreshBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: WARM.border,
    backgroundColor: WARM.paperCard,
  },
  refreshText: {
    fontSize: 12,
    fontWeight: "600",
    color: WARM.green,
  },
  matterCard: {
    backgroundColor: WARM.paperCard,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: WARM.borderStrong,
    padding: 11,
    gap: 7,
  },
  matterHead: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 7,
  },
  statusBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    marginTop: 1,
  },
  statusBadgeText: {
    fontSize: 11.5,
    fontWeight: "700",
  },
  matterTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 13.5,
    lineHeight: 19,
    fontWeight: "600",
    color: WARM.ink,
  },
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  metaText: {
    fontSize: 12,
    color: WARM.inkMuted,
  },
  matterDetail: {
    fontSize: 12.5,
    lineHeight: 18,
    color: WARM.ink,
  },
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    paddingTop: 2,
    gap: 8,
  },
  primaryBtn: {
    backgroundColor: WARM.green,
    borderWidth: 1,
    borderColor: WARM.greenDark,
    borderRadius: 8,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  primaryBtnText: {
    color: WARM.greenText,
    fontSize: 12.5,
    fontWeight: "600",
  },
  secondaryBtn: {
    backgroundColor: WARM.sageBg,
    borderWidth: 1,
    borderColor: WARM.sageBorder,
    borderRadius: 8,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  secondaryBtnText: {
    color: WARM.sageInk,
    fontSize: 12.5,
    fontWeight: "600",
  },
  centerBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 36,
    paddingHorizontal: 20,
    gap: 10,
  },
  emptyBoard: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    gap: 10,
    backgroundColor: WARM.paper,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: "600",
    color: WARM.ink,
    textAlign: "center",
  },
  mutedText: {
    fontSize: 12.5,
    lineHeight: 19,
    color: WARM.inkMuted,
    textAlign: "center",
  },
  pressed: {
    opacity: 0.8,
  },
});
