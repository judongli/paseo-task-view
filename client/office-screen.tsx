import React, { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { replaceEqualDeep, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { officeGetRpc, officeSendRpc, officeStopRpc, officeSendNowRpc, officeRecoverRpc, officeDismissFailedRpc, type OfficeState, type OfficeEntry } from "../shared/office";
import { officeVoiceRpc } from "../shared/office-voice";
import { Narration, OfficePlayer, useScript } from "./office-player";
import { OfficeBoard } from "./office-board";
import { OfficeChatPanel } from "./office-chat-panel";
import { OfficePager } from "./office-pager";
import { OfficeStage } from "./office-stage";
import {
  closeOfficeBoard, initialOfficeLeftState, openOfficeChatForReference, openOfficeMaterial,
  openOfficePlans, openOfficeWork, selectOfficeWorkSection, syncOfficeLeftState,
  toggleOfficeChat, type OfficeLeftState, type WorkPanelSection,
} from "./office-stage-logic";
import { OfficeWorkPanel } from "./office-work-panel";
import { buildOfficeInviteDraft, type PendingMatter } from "./office-work-panel-logic";
import {
  advancePlayer, answerAfter, canSendOfficeMessage, emptyDraft, hasDraftContent, isHistoryPoint, lectureSummary, lectureReference, lectureProgress, openMaterialPlayer, preparation, officeMaterials, officeMessage,
  readingTime, remainingReading, recoverableDraft, shouldClearDraftAfterSend, stepAction, syncPlayer, withDraftImages, type Player, type OfficeDraft, type OfficeImage,
} from "./office-logic";
import { createSubmission, officeOutbox, officeQueue, officeRequest, recoveredOfficeDraft, type Submission } from "./office-outbox";

const Board = memo(OfficeBoard);
const Stage = memo(OfficeStage);
const WorkPanel = memo(OfficeWorkPanel);
const ChatPanel = memo(OfficeChatPanel);
const positions = new Map<string, Player>();
const drafts = new Map<string, OfficeDraft>();
const sentDrafts = new Map<string, Submission>();
const noEntries: OfficeEntry[] = [];

export function resolveComposerError({
  queryError,
  state,
  restore,
}: {
  queryError: Error | null | undefined;
  state: OfficeState | undefined;
  restore: OfficeDraft | undefined;
}): string | undefined {
  if (queryError?.message) return queryError.message;
  const stateError = state?.error;
  if (!stateError) return undefined;
  if (restore) return stateError;
  if (state.failed?.some((item) => item.error === stateError)) return undefined;
  for (let i = state.entries.length - 1; i >= 0; i--) {
    const entry = state.entries[i];
    if (entry.role !== "system") break;
    if (entry.text === stateError || entry.text.endsWith("\n" + stateError)) {
      return undefined;
    }
  }
  return stateError;
}

export function OfficeScreen({ theme, host, layout, navigation }: PluginScreenProps) {
  return (
    <OfficePager rememberPosition key={host.id} hostId={host.id} theme={theme} navigation={navigation}>
      {(openRoom, meta) => (
        <Meeting
          hostId={host.id}
          theme={theme}
          compact={layout.compact}
          openRoom={openRoom}
          cast={meta.cast}
          stageVisible={meta.visible}
        />
      )}
    </OfficePager>
  );
}

function Meeting({ hostId, theme, compact, openRoom, cast, stageVisible }: {
  hostId: string; theme: PluginTheme; compact: boolean; openRoom: () => void;
  cast: ReadonlyMap<string, number>; stageVisible: boolean;
}) {
  const c = theme.colors;
  const window = useWindowDimensions();
  const [stageSize, setStageSize] = useState({ width: window.width, height: window.height });
  const get = useRpc(officeGetRpc);
  const send = useRpc(officeSendRpc);
  const dismissFailed = useRpc(officeDismissFailedRpc);
  const recover = useRpc(officeRecoverRpc);
  const stop = useRpc(officeStopRpc);
  const sendNowRpc = useRpc(officeSendNowRpc);
  const synthesize = useRpc(officeVoiceRpc);
  const cache = useQueryClient();
  const queryKey = useMemo(() => ["paseo-task-view", "office", hostId] as const, [hostId]);
  const box = officeOutbox(hostId);
  const local = useSyncExternalStore(box.subscribe, box.get);
  const sending = local.some(item => !item.error);
  const query = useQuery({
    queryKey, queryFn: () => box.snapshots.request(() => officeRequest(get({}))),
    structuralSharing: (old, next) => replaceEqualDeep(old,
      box.snapshots.choose(old as OfficeState | undefined, next as OfficeState)), retry: false,
    refetchInterval: q => q.state.data?.queue?.length || q.state.data?.busy || q.state.data?.preparing ? 1200 : 3000,
    notifyOnChangeProps: ["data", "error", "isFetchedAfterMount"],
  });
  const state = query.data;
  useEffect(() => {
    if (state) box.reconcile(state);
  }, [state, box]);
  const queue = useMemo(() => officeQueue(state, local), [state, local]);
  const leader = state?.leader ?? null;
  const entries = state?.entries ?? noEntries;
  const materials = useMemo(() => officeMaterials(entries), [entries]);
  const [saved, setPlayer] = useState<Player | undefined>(() => positions.get(hostId));
  // Both cached data and the first server snapshot can be old on remount.
  const initialized = useRef(false);
  useEffect(() => {
    if (query.isFetchedAfterMount && !query.error) initialized.current = true;
  }, [query.isFetchedAfterMount, query.error]);
  const player = state ? syncPlayer(saved, leader?.id, materials, initialized.current) : saved;
  if (state && player !== saved) setPlayer(player);
  useEffect(() => {
    if (player) positions.set(hostId, { ...player, fresh: false, livePoint: false, mode: player.mode === "ended" ? "ended" : "manual", question: undefined });
  }, [hostId, player]);
  const source = player?.open && materials.sources.get(player.open);
  const document = source ? materials.history.get(source) : undefined;
  const steps = document?.steps;
  const index = player?.index ?? 0;
  const step = steps?.[index];
  const visible = player?.open ? materials.history.get(player.open) : undefined;
  const action = useMemo(() => visible && step && visible === document ? stepAction(visible, step) : visible,
    [visible, document, step]);
  const activeActionId = action ? player?.open : undefined;
  const [leftState, setLeftState] = useState<OfficeLeftState>(initialOfficeLeftState);
  const syncedLeft = syncOfficeLeftState(leftState, activeActionId, !!state);
  if (syncedLeft !== leftState) setLeftState(syncedLeft);
  const panels = syncedLeft.panels;
  const [boardKey, setBoardKey] = useState(0);
  const playerOpenRef = useRef<string | undefined>(player?.open);
  playerOpenRef.current = player?.open;
  const open = useCallback((id?: string) => {
    if (id) {
      if (playerOpenRef.current !== id) setBoardKey(key => key + 1);
      setLeftState(prev => openOfficeMaterial(prev, id));
    } else {
      setLeftState(closeOfficeBoard);
    }
    setPlayer(prev => openMaterialPlayer(prev, id));
  }, []);
  const close = useCallback(() => open(), [open]);
  const hold = useCallback(() => {
    setPlayer(prev => prev?.mode === "auto" ? { ...prev, mode: "held", question: undefined } : prev);
  }, []);
  const [draft, setDraft] = useState(() => drafts.get(hostId) ?? emptyDraft);
  const [stopError, setStopError] = useState("");
  const [stopping, setStopping] = useState<string>();
  const stopLock = useRef<string | undefined>(undefined);
  const [sendNowError, setSendNowError] = useState("");
  const [sendingNow, setSendingNow] = useState<string>();
  const sendNowLock = useRef<string | undefined>(undefined);
  const inputRef = useRef<TextInput>(null);
  const scroll = useRef<ScrollView>(null);
  const following = useRef(true);
  const gesture = useRef<{ start: number; until: number } | null>(null);
  const [away, setAway] = useState(false);
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const raf = useRef<number | undefined>(undefined);
  const followLatest = useCallback(() => {
    if (!following.current) return;
    const align = () => {
      if (!following.current) return;
      if (Platform.OS === "web") {
        const node = scroll.current?.getScrollableNode?.() as { scrollTop: number; scrollHeight: number } | undefined;
        if (node) { node.scrollTop = node.scrollHeight; return; }
      }
      scroll.current?.scrollToEnd({ animated: false });
    };
    if (Platform.OS === "web" && typeof requestAnimationFrame === "function") {
      if (raf.current === undefined) {
        raf.current = requestAnimationFrame(() => {
          raf.current = undefined;
          align();
        });
      }
    } else {
      align();
    }
    clearTimeout(settle.current);
    settle.current = setTimeout(align, 60);
  }, []);
  const handleStreamReconcile = useCallback(() => {
    void query.refetch();
  }, [query.refetch]);
  useEffect(() => () => {
    if (raf.current !== undefined && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(raf.current);
      raf.current = undefined;
    }
    clearTimeout(settle.current);
  }, []);
  useEffect(() => {
    if (!panels.chatOpen) return;
    followLatest();
    return () => clearTimeout(settle.current);
  }, [followLatest, entries, !!action, panels.boardOpen, panels.chatOpen, stageSize.width, boardKey]);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    type GestureEvent = { deltaY?: number; ctrlKey?: boolean; key?: string; target?: unknown; isTrusted?: boolean };
    const node = scroll.current?.getScrollableNode?.() as {
      scrollTop: number;
      addEventListener(type: string, listener: (e: GestureEvent) => void, options: { passive: boolean }): void;
      removeEventListener(type: string, listener: (e: GestureEvent) => void): void;
    } | undefined;
    if (!node?.addEventListener) return;
    function arm(e: GestureEvent) {
      if (!node || e.isTrusted === false || e.ctrlKey || (e.deltaY != null && e.deltaY >= 0)) return;
      if (e.key && !["PageUp", "ArrowUp", "Home"].includes(e.key)) return;
      gesture.current = { start: node.scrollTop, until: Date.now() + 400 };
    }
    const pointer = (e: GestureEvent) => { if (e.target === node) arm(e); };
    const listeners = { wheel: arm, touchmove: arm, keydown: arm, pointerdown: pointer };
    for (const [type, fn] of Object.entries(listeners)) node.addEventListener(type, fn, { passive: true });
    return () => {
      for (const [type, fn] of Object.entries(listeners)) node.removeEventListener(type, fn);
    };
  }, []);
  const jump = useCallback(() => {
    gesture.current = null;
    following.current = true;
    setAway(false);
    followLatest();
  }, [followLatest]);

  const recipient = leader?.id ?? "secretary";
  const historyPoint = !!player && !!source && isHistoryPoint(player, source);
  const context = historyPoint ? `答疑定位 · ${visible?.anchor || visible?.label || visible?.title || "材料"}` :
    lectureReference(document, index);
  const progress = lectureProgress(player, materials);
  const { changed, input } = officeMessage(draft, leader, context, progress);
  const busy = !!state?.pendingRound || !!state?.busy;
  const attempted = useRef<string | undefined>(undefined);
  const pending = useRef<string | undefined>(undefined);
  const [request, setRequest] = useState<string>();
  useEffect(() => {
    if (!state || !player || sending || state.queue?.length || hasDraftContent(draft)) return;
    const input = preparation(state, player, attempted.current);
    if (!input) return;
    const id = input.prepare;
    attempted.current = pending.current = id;
    setRequest(id);
    // A background acknowledgement can arrive after a question or a newer GET.
    // Never write that snapshot into the meeting cache.
    void (async () => {
      try {
        await send(input);
      } catch {
        // Delivery is uncertain. Reconcile once without resending.
      }
      if (pending.current !== id) return;
      await query.refetch();
      if (pending.current === id) {
        pending.current = undefined;
        setRequest(undefined);
      }
    })();
  }, [state, player, sending, draft, send, query.refetch]);
  const preparingId = state?.preparing ?? (request && entries.at(-1)?.id === request &&
    materials.history.get(request)?.more ? request : undefined);
  const preparing = !!source && preparingId === source;
  const answer = answerAfter(entries, player?.question);
  const answerClock = useRef<{ id: string; work: number } | null>(null);
  const waiting = !!player?.question && !answer;
  const playing = !!step && player?.mode === "auto" && !player.question;
  const reading = !!answer && player?.mode === "auto";
  const status = playing ? (preparing ? "后续备讲中" : "讲解中") : reading ? "读完回复后自动继续" :
    waiting ? "等待回答" : player?.mode === "ended" ? "讲解完毕" : "已暂停";
  useEffect(() => {
    if (!player || !source || !steps) return;
    if (waiting && !busy && state?.error) { hold(); return; }
    if (!reading || !answer) { answerClock.current = null; return; }
    if (answerClock.current?.id !== answer.id) {
      answerClock.current = { id: answer.id, work: readingTime(lectureSummary(answer.text, answer.action?.steps)) };
    }
    const clock = answerClock.current;
    const start = Date.now();
    const timer = setTimeout(() => setPlayer(prev => prev === player ? advancePlayer(player, source, steps.length) : prev),
      clock.work / player.speed);
    return () => {
      clearTimeout(timer);
      clock.work = remainingReading(clock.work, Date.now() - start, player.speed);
    };
  }, [player, source, steps, waiting, busy, state?.error, hold, reading, answer]);
  const [imageBusy, setReadingImages] = useState(false);
  const imageRecipient = useRef<string | undefined>(undefined);
  const edits = useRef(0);
  const setImageBusy = useCallback((value: boolean) => {
    if (value) edits.current++;
    imageRecipient.current = value ? recipient : undefined;
    setReadingImages(value);
  }, [recipient]);
  const invalid = input.text.length > 8000 || (input.reference?.length ?? 0) > 4000;
  const disabled = !canSendOfficeMessage({
    hasState: !!state,
    busy,
    imageBusy,
    changed,
    invalid,
    text: input.text,
    images: input.images,
  });
  const update = useCallback((next: OfficeDraft) => {
    edits.current++;
    if (!hasDraftContent(next)) {
      drafts.delete(hostId);
      setDraft(emptyDraft);
    } else {
      drafts.set(hostId, next);
      setDraft(next);
    }
  }, [hostId]);
  const edit = useCallback((text: string) => {
    hold();
    const current = drafts.get(hostId) ?? emptyDraft;
    update({ ...current, text, recipient: current.recipient ?? imageRecipient.current ?? recipient });
  }, [hostId, recipient, hold, update]);
  const updateImages = useCallback((images: OfficeImage[]) => {
    hold();
    const current = drafts.get(hostId) ?? emptyDraft;
    update(withDraftImages(current, images, imageRecipient.current ?? recipient));
  }, [hostId, recipient, hold, update]);
  const reference = useCallback((value: string) => {
    hold();
    const current = drafts.get(hostId) ?? emptyDraft;
    update({ ...current, reference: value, recipient: current.recipient ?? imageRecipient.current ?? recipient });
    setLeftState(openOfficeChatForReference);
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [hostId, recipient, update, hold]);

  const [recovering, setRecovering] = useState<string>();
  const [recoveryError, setRecoveryError] = useState("");
  const recoveryLock = useRef(false);
  useEffect(() => () => { edits.current++; }, []);
  const restoreFailed = useCallback(async (clientId: string) => {
    if (recoveryLock.current || (!box.restored.has(clientId) && (drafts.has(hostId) || imageRecipient.current))) return;
    const version = edits.current;
    recoveryLock.current = true;
    setRecovering(clientId);
    setRecoveryError("");
    try {
      const next = await box.restore(clientId, () => recover({ clientId }), original => {
        if (edits.current !== version || drafts.has(hostId) || imageRecipient.current) return false;
        hold();
        update(recoveredOfficeDraft(original, cache.getQueryData<OfficeState>(queryKey)?.leader ?? null));
        inputRef.current?.focus();
        return true;
      }, () => dismissFailed({ clientId }));
      cache.setQueryData(queryKey, next);
    } catch (cause) {
      const prefix = box.restored.has(clientId) ? "已取回，清理失败记录时出错：" : "取回失败：";
      setRecoveryError(prefix + (cause instanceof Error ? cause.message : String(cause)));
    } finally {
      recoveryLock.current = false;
      setRecovering(undefined);
    }
  }, [box, hostId, recover, hold, update, cache, queryKey, dismissFailed]);

  const lastQuestion = useRef<Submission | undefined>(undefined);
  const deliver = useCallback((item: Submission) => {
    void box.deliver(item, send, next => cache.setQueryData(queryKey, next), () => void query.refetch());
  }, [box, send, cache, queryKey, query.refetch]);

  const submitStateRef = useRef({ disabled, draft, input, proposalId: state?.proposalId });
  submitStateRef.current = { disabled, draft, input, proposalId: state?.proposalId };
  const submit = useCallback(() => {
    const current = submitStateRef.current;
    if (current.disabled || imageRecipient.current || !shouldClearDraftAfterSend(drafts.get(hostId), current.draft)) return;
    const item = createSubmission(current.draft, current.input, current.proposalId);
    hold();
    pending.current = undefined;
    setRequest(undefined);
    sentDrafts.set(hostId, item);
    lastQuestion.current = item;
    update(emptyDraft);
    jump();
    inputRef.current?.focus();
    void deliver(item);
  }, [hostId, hold, update, jump, deliver]);

  // An acknowledgement may contain only a queue row. Wait for the actual user
  // entry before resuming a paused lecture or offering recovery for a failed turn.
  useEffect(() => {
    const item = lastQuestion.current;
    if (!item || !state || state.queue?.some(row => row.clientId === item.clientId)) return;
    const sent = entries.findLast(entry => entry.role === "user");
    if (!sent || sent.clientId !== item.clientId) return;
    lastQuestion.current = undefined;
    if (state.failed?.some(row => row.clientId === item.clientId) || (!busy && state.error)) return;
    const progress = item.input.progress;
    if (progress && step && !drafts.has(hostId) && source === progress.source && index === progress.index) {
      setPlayer(prev => prev?.mode === "held" && prev.open === player?.open && prev.index === index
        ? { ...prev, mode: "auto", question: sent.id } : prev);
    }
  }, [entries, state, busy, hostId, index, source, step, player]);

  const pendingRoundRef = useRef<string | undefined>(state?.pendingRound);
  pendingRoundRef.current = state?.pendingRound;
  useEffect(() => {
    setStopError("");
  }, [state?.pendingRound]);
  const stopRound = useCallback(async () => {
    const round = pendingRoundRef.current;
    if (!round || stopLock.current === round) return;
    stopLock.current = round;
    setStopping(round);
    setStopError("");
    hold();
    try {
      const next = await box.snapshots.request(() => officeRequest(stop({ round })));
      cache.setQueryData(queryKey, next);
    } catch (cause) {
      if (stopLock.current === round) {
        const isTimeout = cause instanceof Error && cause.message === "请求超时";
        setStopError(isTimeout ? "停止等待请求超时，正在刷新状态，请稍候。" : "未能确认停止等待，正在刷新状态，请稍后重试。");
        void query.refetch();
      }
    } finally {
      if (stopLock.current === round) {
        stopLock.current = undefined;
        setStopping(undefined);
      }
    }
  }, [hold, box, stop, cache, queryKey, query.refetch]);

  // Only server-queued rows can be sent now; the draft in the composer is never touched.
  const sendNow = useCallback(async (clientId: string) => {
    if (sendNowLock.current) return;
    sendNowLock.current = clientId;
    setSendingNow(clientId);
    setSendNowError("");
    try {
      const next = await box.snapshots.request(() => officeRequest(sendNowRpc({ clientId })));
      cache.setQueryData(queryKey, next);
    } catch (cause) {
      const timeout = cause instanceof Error && cause.message === "请求超时";
      setSendNowError(timeout
        ? "立即发送请求超时，正在刷新状态，请确认后再试。"
        : `立即发送失败：${cause instanceof Error ? cause.message : String(cause)}`);
      void query.refetch();
    } finally {
      sendNowLock.current = undefined;
      setSendingNow(undefined);
    }
  }, [box, sendNowRpc, cache, queryKey, query.refetch]);

  const lastSent = sentDrafts.get(hostId);
  const lastUser = useMemo(() => entries.findLast(entry => entry.role === "user"), [entries]);
  const restore = state?.failed === undefined && lastSent && lastUser?.clientId === lastSent.clientId && !imageBusy
    ? recoverableDraft(state, draft, { id: lastUser.id, draft: lastSent.draft }) : undefined;
  const error = useMemo(
    () => resolveComposerError({ queryError: query.error, state, restore }),
    [query.error, state, restore],
  );
  const name = leader?.name ?? "秘书";
  const toSecretary = input.target === "secretary";
  const lastMaterial = materials.latest && materials.history.has(materials.latest) ? materials.latest : undefined;
  const script = useScript();
  const onRead = useCallback(() => {
    following.current = false;
    setAway(true);
    hold();
  }, [hold]);
  const narration = useMemo(() => step && visible === document ? {
    text: step.text, content: <Narration script={script} text={step.text} onPause={hold} />,
  } : undefined, [step, visible, document, script, hold]);
  const presentationLeaderName = useMemo(
    () => (source ? entries.find(e => e.id === source)?.name ?? name : name),
    [source, entries, name],
  );
  const stepId = step ? JSON.stringify([source, index]) : undefined;
  const presenting = !!step;
  const controls = useMemo(
    () =>
      player && source && steps && step ? (
        <OfficePlayer
          synthesize={synthesize}
          key={`player-${boardKey}`}
          theme={theme}
          source={source}
          steps={steps}
          player={player}
          status={status}
          playing={playing}
          preparing={preparing}
          change={setPlayer}
          script={script}
        />
      ) : null,
    [synthesize, boardKey, theme, source, steps, step, player, status, playing, preparing, script],
  );
  const openWork = useCallback(() => {
    hold();
    setLeftState(openOfficeWork);
  }, [hold]);
  const openChat = useCallback(() => {
    setLeftState(openOfficeChatForReference);
  }, []);
  const toggleChat = useCallback(() => {
    setLeftState(toggleOfficeChat);
  }, []);
  const openPlans = useCallback(() => {
    hold();
    setLeftState(openOfficePlans);
  }, [hold]);
  const selectWorkSection = useCallback((section: WorkPanelSection) => {
    setLeftState(prev => selectOfficeWorkSection(prev, section));
  }, []);
  const closeLeftPanel = useCallback(() => {
    hold();
    setLeftState(closeOfficeBoard);
  }, [hold]);
  const inviteMatter = useCallback((matter: PendingMatter) => {
    const current = drafts.get(hostId) ?? emptyDraft;
    const result = buildOfficeInviteDraft(matter, current, leader);
    if (result.status === "confirm_in_chat" || result.status === "already_present") {
      hold();
      update(result.draft);
      setLeftState(openOfficeChatForReference);
      setTimeout(() => inputRef.current?.focus(), 0);
    } else if (result.status === "draft_exists") {
      setLeftState(openOfficeChatForReference);
    }
    return result;
  }, [hostId, leader, hold, update]);
  const handleOpenRoom = useCallback(() => {
    inputRef.current?.blur();
    openRoom();
  }, [openRoom]);
  const dismissActionError = useCallback(() => {
    setStopError("");
    setRecoveryError("");
    setSendNowError("");
  }, []);
  const discardFailed = useCallback((id: string) => {
    box.remove(id);
  }, [box]);
  const restoreLocalFailed = useCallback((item: Submission) => {
    if (drafts.has(hostId) || imageRecipient.current) return;
    hold();
    update({
      ...item.draft,
      reference: item.input.reference,
      recovered: { proposalId: item.input.proposalId, reference: item.input.reference },
    });
    box.remove(item.clientId);
    inputRef.current?.focus();
  }, [hostId, hold, update, box]);

  const materialContent = useMemo(
    () =>
      action ? (
        <View key="board" style={s.fill}>
          <Board
            key={`board-${boardKey}`}
            theme={theme}
            action={action}
            onClose={close}
            onReference={reference}
            narration={narration}
            leaderName={presentationLeaderName}
            stepId={stepId}
            presenting={presenting}
            playing={playing}
            onPause={hold}
          />
          {controls}
        </View>
      ) : null,
    [action, boardKey, theme, close, reference, narration, presentationLeaderName, stepId, presenting, playing, hold, controls],
  );

  const workCompact = compact || stageSize.width < 760;
  const leftPanel = useMemo(
    () => (
      <WorkPanel
        hostId={hostId}
        theme={theme}
        compact={workCompact}
        panelOpen={panels.boardOpen}
        chatOpen={panels.chatOpen}
        tab={syncedLeft.tab}
        section={syncedLeft.section}
        presenting={presenting}
        currentLeader={leader}
        onSelectSection={selectWorkSection}
        onClosePanel={closeLeftPanel}
        onOpenChat={openChat}
        onInviteMatter={inviteMatter}
        materialContent={materialContent}
      />
    ),
    [
      hostId,
      theme,
      workCompact,
      panels.boardOpen,
      panels.chatOpen,
      syncedLeft.tab,
      syncedLeft.section,
      presenting,
      leader,
      selectWorkSection,
      closeLeftPanel,
      openChat,
      inviteMatter,
      materialContent,
    ],
  );

  const rightPanel = (
    <ChatPanel
      theme={theme}
      compact={compact}
      chatOpen={panels.chatOpen}
      boardOpen={panels.boardOpen}
      materialOpen={panels.boardOpen && syncedLeft.tab === "material"}
      state={state}
      queryError={query.error}
      leader={leader}
      cast={cast}
      entries={entries}
      onStreamReconcile={handleStreamReconcile}
      materialsHistory={materials.history}
      source={source}
      historyPoint={historyPoint}
      index={index}
      lastMaterial={lastMaterial}
      name={name}
      sending={sending}
      busy={busy}
      preparingId={preparingId}
      draft={draft}
      recipient={recipient}
      toSecretary={toSecretary}
      changed={changed}
      invalid={invalid}
      disabled={disabled}
      error={error}
      queue={queue}
      stopping={!!stopping && stopping === state?.pendingRound}
      actionError={recoveryError || stopError || sendNowError}
      sendingNow={sendingNow}
      onSendNow={sendNow}
      onDismissActionError={dismissActionError}
      restored={box.restored}
      recovering={recovering}
      onRecover={restoreFailed}
      onStop={stopRound}
      onRetry={deliver}
      onDiscard={discardFailed}
      onRestoreFailed={restoreLocalFailed}
      restore={restore}
      away={away}
      scrollRef={scroll}
      inputRef={inputRef}
      followingRef={following}
      gestureRef={gesture}
      onFollowLatest={followLatest}
      onSetAway={setAway}
      onJump={jump}
      onOpenMaterial={open}
      onOpenWork={openWork}
      onToggleChat={toggleChat}
      onRead={onRead}
      onHold={hold}
      onUpdateDraft={update}
      onImagesChange={updateImages}
      onImageBusyChange={setImageBusy}
      onEdit={edit}
      onSubmit={submit}
      onRefetch={query.refetch}
    />
  );

  return (
    <View
      onLayout={e => {
        const { width, height: h } = e.nativeEvent.layout;
        if (width > 0 && h > 0) setStageSize(prev => prev.width === width && prev.height === h ? prev : { width, height: h });
      }}
      style={s.fill}
    >
      <Stage
        hostId={hostId}
        confirmed={query.isFetchedAfterMount && !query.error}
        width={stageSize.width}
        height={stageSize.height}
        leader={leader}
        hydrated={!!state}
        cast={cast}
        visible={stageVisible}
        boardOpen={panels.boardOpen}
        chatOpen={panels.chatOpen}
        onOpenWork={openWork}
        onToggleChat={toggleChat}
        onOpenPlans={openPlans}
        onOpenRoom={handleOpenRoom}
        leftPanel={leftPanel}
        rightPanel={rightPanel}
      />
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1, minWidth: 0, minHeight: 0 },
  flex: { flex: 1 },
  shrink: { flexShrink: 1 },
  board: { minWidth: 0, minHeight: 0, overflow: "hidden" },
  roomButton: { borderRadius: 12, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 4 },
  header: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 18, height: 46, borderBottomWidth: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  small: { fontSize: 12, lineHeight: 17 },
  name: { fontSize: 13.5, fontWeight: "600", flexShrink: 1 },
  body: { fontSize: 13.5, lineHeight: 20 },
  feed: { padding: 18, flexGrow: 1 },
  column: { width: "100%", maxWidth: 820, alignSelf: "center", gap: 10 },
  welcome: { gap: 8, paddingTop: 36 },
  emptyBoard: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, paddingHorizontal: 28 },
  title: { fontSize: 20, fontWeight: "600" },
  turn: { paddingVertical: 4, gap: 7 },
  bubble: { alignSelf: "flex-end", maxWidth: "82%", paddingHorizontal: 14, paddingVertical: 9, borderRadius: 14, borderWidth: 1 },
  system: { textAlign: "center", fontSize: 12, lineHeight: 18 },
  avatar: { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  answer: { marginLeft: 32, minWidth: 0 },
  material: { alignSelf: "flex-start", marginLeft: 32, paddingVertical: 7, paddingHorizontal: 10, borderWidth: 1, borderRadius: 8 },
  jump: { alignSelf: "center", padding: 5 },
  footer: { paddingHorizontal: 18, paddingTop: 6, paddingBottom: 16 },
  card: { borderRadius: 16, borderWidth: 1, paddingTop: 14, paddingBottom: 10, paddingHorizontal: 16, gap: 10 },
  input: { fontSize: 14, lineHeight: 20, textAlignVertical: "top", padding: 0, borderWidth: 0,
    ...Platform.select({ web: { outlineStyle: "none", resize: "none" } as object }) },
  send: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
});
