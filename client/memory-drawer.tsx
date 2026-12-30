import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Easing,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import {
  secretaryMemoryDeleteRpc,
  secretaryMemoryDreamConfigGetRpc,
  secretaryMemoryDreamConfigSetRpc,
  secretaryMemoryDreamRpc,
  secretaryMemoryListRpc,
  secretaryMemoryReadRpc,
  secretaryMemorySaveRpc,
  type SecretaryMemoryDreamResult,
  type SecretaryMemoryDreamSchedule,
  type SecretaryMemoryFile,
  type SecretaryMemoryFileSummary,
} from "../shared/secretary-contracts";
import { MemoryBrowser } from "./memory-browser";
import type { MemoryContext } from "../shared/project-memory";
import { MemoWysiwygEditor, type MemoEditorHandle, type MemoEditorSaveState } from "./memo-wysiwyg-editor";

const INDEX_NAME = "MEMORY.md";
const DRAWER_WIDTH = 520;
const FULL_WIDTH_BREAKPOINT = 900;
const DREAM_POLL_MS = 1500;
const DREAM_SCHEDULE_REFRESH_MS = 60_000;
const SAVE_LABEL: Record<MemoEditorSaveState, string> = {
  saved: "已保存",
  saving: "保存中…",
  error: "保存失败",
  conflict: "版本冲突",
};

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function formatClock(hour: number, minute: number) {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function formatLastDream(schedule: SecretaryMemoryDreamSchedule) {
  if (!schedule.lastRunAt) return "尚未整理";
  const lastRun = new Date(schedule.lastRunAt);
  if (!Number.isFinite(lastRun.getTime())) return "尚未整理";
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const date = lastRun.toDateString();
  const day = date === today.toDateString() ? "今日"
    : date === yesterday.toDateString() ? "昨日"
    : `${lastRun.getMonth() + 1}月${lastRun.getDate()}日`;
  const status = schedule.lastStatus === "error" ? "整理失败"
    : schedule.lastStatus === "skipped" ? "无新改动"
    : schedule.lastStatus === "completed" ? "已整理" : "";
  return `上次：${day} ${formatClock(lastRun.getHours(), lastRun.getMinutes())}${status ? ` · ${status}` : ""}`;
}

type DrawerProps = {
  open?: boolean;
  context?: MemoryContext;
  theme: PluginTheme;
  onClose: () => void;
};

type DrawerActionProps = {
  theme: PluginTheme;
  label: string;
  icon?: string;
  text?: string;
  disabled?: boolean;
  danger?: boolean;
  loading?: boolean;
  onPress: () => void;
};

function DrawerAction({ theme, label, icon, text, disabled, danger, loading, onPress }: DrawerActionProps) {
  const { colors } = theme;
  const color = danger ? colors.statusDanger : colors.foregroundMuted;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy: loading }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={text ? 0 : 3}
      style={(state) => {
        const { pressed, hovered } = state as typeof state & { hovered?: boolean };
        return [
          styles.action,
          text ? styles.textAction : styles.iconAction,
          (pressed || hovered || loading) && { backgroundColor: colors.surface2 },
          disabled && !loading && { opacity: 0.55 },
        ];
      }}
    >
      {loading ? <ActivityIndicator size="small" color={color} /> : icon ? <Icon name={icon} size={16} color={color} /> : null}
      {text ? <Text style={[styles.actionText, { color }]} numberOfLines={1}>{text}</Text> : null}
    </Pressable>
  );
}

export function MemoryDrawer({ open = true, theme, context, onClose }: DrawerProps) {
  const [managing, setManaging] = useState(false);
  const filesOpen = open && managing;
  useEffect(() => { if (!open) setManaging(false); }, [open]);
  const { colors } = theme;
  const { width } = useWindowDimensions();
  const compact = width < FULL_WIDTH_BREAKPOINT;
  const panelWidth = compact ? width : DRAWER_WIDTH;
  const progress = useRef(new Animated.Value(0)).current;
  const list = useRpc(secretaryMemoryListRpc);
  const read = useRpc(secretaryMemoryReadRpc);
  const save = useRpc(secretaryMemorySaveRpc);
  const remove = useRpc(secretaryMemoryDeleteRpc);
  const dream = useRpc(secretaryMemoryDreamRpc);
  const getDreamSchedule = useRpc(secretaryMemoryDreamConfigGetRpc);
  const setDreamSchedule = useRpc(secretaryMemoryDreamConfigSetRpc);

  const editor = useRef<MemoEditorHandle>(null);
  const alive = useRef(false);
  const visible = useRef(open);
  const busyRef = useRef(false);
  const scheduleRequest = useRef(0);
  const updatingSchedule = useRef(false);
  const selection = useRef({ name: INDEX_NAME, epoch: 0 });
  const [files, setFiles] = useState<SecretaryMemoryFileSummary[]>([]);
  const [file, setFile] = useState<SecretaryMemoryFile | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saveState, setSaveState] = useState<MemoEditorSaveState>("saved");
  const [showCreate, setShowCreate] = useState(false);
  const [topicName, setTopicName] = useState("");
  const [focusNew, setFocusNew] = useState("");
  const [confirmDelete, setConfirmDelete] = useState("");
  const [editorKey, setEditorKey] = useState(0);
  const [dreamRunning, setDreamRunning] = useState(false);
  const [polling, setPolling] = useState(false);
  const [dreamNotice, setDreamNotice] = useState<SecretaryMemoryDreamResult | null>(null);
  const [schedule, setSchedule] = useState<SecretaryMemoryDreamSchedule | null>(null);
  const [schedulePending, setSchedulePending] = useState(false);
  const [scheduleError, setScheduleError] = useState("");
  const doc = useMemo(() => file ? { ...file, id: file.name } : null, [file]);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => { visible.current = open; }, [open]);

  const selectSnapshot = useCallback((next: SecretaryMemoryFile) => {
    selection.current = { name: next.name, epoch: selection.current.epoch + 1 };
    setFile(next);
    setEditorKey((key) => key + 1);
    setSaveState("saved");
  }, []);

  const refreshFiles = useCallback(async () => {
    const { files: next } = await list({});
    if (alive.current) setFiles(next);
    return next;
  }, [list]);

  const refreshSchedule = useCallback(async () => {
    if (updatingSchedule.current) return;
    const request = ++scheduleRequest.current;
    try {
      const { schedule: next } = await getDreamSchedule({});
      if (!alive.current || request !== scheduleRequest.current) return;
      setSchedule(next);
      setScheduleError("");
    } catch {
      if (alive.current && request === scheduleRequest.current) setScheduleError("整理计划暂不可用");
    }
  }, [getDreamSchedule]);

  useEffect(() => {
    if (!filesOpen) return;
    void refreshSchedule();
    const refresh = setInterval(() => void refreshSchedule(), DREAM_SCHEDULE_REFRESH_MS);
    return () => clearInterval(refresh);
  }, [filesOpen, refreshSchedule]);

  const toggleSchedule = async () => {
    if (!schedule || updatingSchedule.current) return;
    updatingSchedule.current = true;
    ++scheduleRequest.current;
    setSchedulePending(true);
    setScheduleError("");
    try {
      const { schedule: next } = await setDreamSchedule({ enabled: !schedule.enabled });
      if (alive.current) setSchedule(next);
    } catch {
      if (alive.current) setScheduleError("自动整理设置未保存");
    } finally {
      updatingSchedule.current = false;
      if (alive.current) setSchedulePending(false);
    }
  };

  useEffect(() => {
    if (!filesOpen) return;
    let current = true;
    setLoading(true);
    setError("");
    setFile(null);
    setFiles([]);
    setFocusNew("");
    setConfirmDelete("");
    selection.current = { name: INDEX_NAME, epoch: selection.current.epoch + 1 };
    void Promise.allSettled([list({}), read({})]).then(([listing, reading]) => {
      if (!current) return;
      if (listing.status === "fulfilled") setFiles(listing.value.files);
      if (reading.status === "fulfilled") selectSnapshot(reading.value.file);
      if (reading.status === "rejected") setError(errorMessage(reading.reason, "无法读取记忆索引。"));
      else if (listing.status === "rejected") setError(errorMessage(listing.reason, "无法读取记忆文件列表。"));
      setLoading(false);
    });
    return () => { current = false; };
  }, [filesOpen, list, read, selectSnapshot]);

  const animate = useCallback((toValue: number) => Animated.timing(progress, {
    toValue,
    duration: toValue ? 210 : 150,
    easing: toValue ? Easing.out(Easing.cubic) : Easing.in(Easing.quad),
    useNativeDriver: Platform.OS !== "web",
  }), [progress]);

  useEffect(() => {
    if (!open) return;
    progress.setValue(0);
    const motion = animate(1);
    motion.start();
    return () => motion.stop();
  }, [animate, open, progress]);

  const runExclusive = useCallback(async (action: () => Promise<void>, flush = true) => {
    if (busyRef.current || !visible.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      if (flush) await editor.current?.flush();
      if (alive.current) await action();
    } catch (cause) {
      if (alive.current) setError(errorMessage(cause, "操作失败，请重试。"));
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }, []);

  const requestClose = useCallback(() => {
    void runExclusive(async () => {
      await new Promise<void>((resolve) => animate(0).start(() => resolve()));
      if (alive.current) onClose();
    });
  }, [animate, onClose, runExclusive]);

  const selectFile = useCallback((name: string, discardDraft = false) => {
    if (name === selection.current.name && file && !discardDraft) return;
    void runExclusive(async () => {
      const { file: next } = await read({ name }).catch((cause: unknown) => {
        if (discardDraft && name !== INDEX_NAME && errorMessage(cause, "").includes("MEMORY_NOT_FOUND")) return read({});
        throw cause;
      });
      if (!alive.current) return;
      if (discardDraft) editor.current?.discard();
      setFocusNew("");
      setConfirmDelete("");
      selectSnapshot(next);
    }, !discardDraft);
  }, [file, read, runExclusive, selectSnapshot]);

  const createTopic = () => {
    const raw = topicName.trim();
    if (!raw) {
      setError("请输入主题文件名。");
      return;
    }
    const name = /\.md$/i.test(raw) ? raw : `${raw}.md`;
    if (name.toLowerCase() === "memory.md") {
      setError("MEMORY.md 是常驻索引，请换一个主题文件名。");
      return;
    }
    void runExclusive(async () => {
      let next: SecretaryMemoryFile;
      try {
        ({ file: next } = await save({ name, content: "", createOnly: true }));
      } catch (cause) {
        if (errorMessage(cause, "").includes("MEMORY_CONFLICT")) throw new Error("该主题已存在，请换一个文件名。");
        throw cause;
      }
      if (!alive.current) return;
      setFiles((current) => [...current.filter((entry) => entry.name !== next.name), next]);
      setTopicName("");
      setShowCreate(false);
      setConfirmDelete("");
      setFocusNew(next.name);
      selectSnapshot(next);
      void refreshFiles().catch(() => {});
    });
  };

  const deleteTopic = (name: string) => {
    if (name === INDEX_NAME) return;
    void runExclusive(async () => {
      await remove({ name });
      if (!alive.current) return;
      setFiles((current) => current.filter((entry) => entry.name !== name));
      setConfirmDelete("");
      setFocusNew("");
      setFile(null);
      selection.current = { name: INDEX_NAME, epoch: selection.current.epoch + 1 };
      const { file: next } = await read({});
      if (alive.current) selectSnapshot(next);
      void refreshFiles().catch(() => {});
    });
  };

  const reportDreamResult = useCallback(async (result: SecretaryMemoryDreamResult) => {
    if (!alive.current) return;
    setDreamNotice(result);
    setPolling(false);
    setDreamRunning(false);
    if (!visible.current) return;
    void refreshSchedule();
    const { name, epoch } = selection.current;
    // A newer prop snapshot goes through the editor's own lossless deferred
    // refresh. It never remounts or replaces an unsaved draft.
    const [listing, reading] = await Promise.allSettled([list({}), read({ name })]);
    if (!alive.current || !visible.current) return;
    if (listing.status === "fulfilled") setFiles(listing.value.files);
    if (reading.status === "fulfilled" && selection.current.epoch === epoch) {
      setFile((current) => current?.name === name ? reading.value.file : current);
    }
  }, [list, read, refreshSchedule]);

  const failDream = useCallback((cause: unknown) => {
    if (!alive.current) return;
    setPolling(false);
    setDreamRunning(false);
    setDreamNotice({ ok: false, status: "error", summary: errorMessage(cause, "无法获取整理结果，请重试。") });
  }, []);

  const startDream = () => {
    void runExclusive(async () => {
      setDreamRunning(true);
      setDreamNotice(null);
      try {
        const result = await dream({});
        if (!alive.current) return;
        if (result.status === "started") {
          setDreamNotice(result);
          setPolling(true);
        } else {
          await reportDreamResult(result);
        }
      } catch (cause) {
        failDream(cause);
      }
    });
  };

  useEffect(() => {
    if (!polling) return;
    let canceled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await dream({ poll: true });
        if (canceled) return;
        if (result.status === "started") {
          timer = setTimeout(poll, DREAM_POLL_MS);
        } else {
          await reportDreamResult(result);
        }
      } catch (cause) {
        if (!canceled) failDream(cause);
      }
    };
    timer = setTimeout(poll, DREAM_POLL_MS);
    return () => { canceled = true; clearTimeout(timer); };
  }, [dream, failDream, polling, reportDreamResult]);

  const saveCurrent = useCallback(async (name: string, content: string, baseRevision: string) => {
    try {
      const { file: next } = await save({ name, content, baseRevision });
      if (alive.current) {
        setFiles((current) => {
          const existing = current.findIndex((entry) => entry.name === name);
          if (existing < 0) return [...current, next];
          return current.map((entry) => entry.name === name ? next : entry);
        });
      }
      return { status: "saved" as const, doc: { ...next, id: next.name } };
    } catch (cause) {
      if (!errorMessage(cause, "").includes("MEMORY_CONFLICT")) throw cause;
      const { file: latest } = await read({ name }).catch(() => ({ file: null }));
      return { status: "conflict" as const, doc: latest ? { ...latest, id: latest.name } : null };
    }
  }, [read, save]);

  const chips = [INDEX_NAME, ...files.filter((entry) => !entry.isIndex)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((entry) => entry.name)];
  const scheduleLabel = schedule ? `每日自动整理 ${formatClock(schedule.hour, schedule.minute)}` : "每日自动整理";
  const lastDreamLabel = scheduleError || (schedule ? formatLastDream(schedule) : "读取中…");

  return (
    <Modal
      accessibilityLabel="秘书记忆抽屉"
      transparent
      visible={open}
      animationType="none"
      onRequestClose={requestClose}
      presentationStyle="overFullScreen"
    >
      <View style={styles.overlay}>
        <Animated.View
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.foreground, opacity: progress.interpolate({
            inputRange: [0, 1], outputRange: [0, 0.16],
          }) }]}
        >
          <Pressable accessible={false} onPress={requestClose} style={styles.fill} />
        </Animated.View>
        <Animated.View
          testID="secretary-memory-drawer"
          accessibilityViewIsModal
          style={[
            styles.drawer,
            {
              width: compact ? "100%" : DRAWER_WIDTH,
              backgroundColor: colors.surface0,
              borderLeftWidth: compact ? 0 : StyleSheet.hairlineWidth,
              borderLeftColor: colors.border,
              transform: [{
                translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [panelWidth, 0] }),
              }],
            },
          ]}
        >
          <SafeAreaView style={styles.fill}>
            {open && <MemoryBrowser theme={theme} context={context} hidden={managing}
              onManage={() => setManaging(true)} onClose={requestClose} />}
            {filesOpen && <>
            <View style={[styles.header, { borderBottomColor: colors.border }]}>
              <View style={styles.headerLead}>
                <DrawerAction theme={theme} label="返回记忆浏览" text="‹ 返回" disabled={busy}
                  onPress={() => void runExclusive(async () => setManaging(false))} />
                {file ? <Text accessibilityLiveRegion="polite" numberOfLines={1} style={[
                  styles.status,
                  { color: saveState === "conflict" || saveState === "error" ? colors.statusWarning : colors.foregroundMuted },
                ]}>{SAVE_LABEL[saveState]}</Text> : null}
              </View>
              <View style={styles.headerActions}>
                <DrawerAction
                  label="整理记忆"
                  icon="Sparkles"
                  text={dreamRunning ? "整理中…" : "整理记忆"}
                  loading={dreamRunning}
                  disabled={busy || loading || dreamRunning}
                  theme={theme}
                  onPress={startDream}
                />
                <DrawerAction label="关闭记忆抽屉" icon="X" disabled={busy} theme={theme} onPress={requestClose} />
              </View>
            </View>
            {dreamNotice ? (
              <View style={[styles.notice, { backgroundColor: colors.surface1, borderColor: colors.border }]}>
                <Icon name={dreamNotice.ok ? "Sparkles" : "CircleAlert"} color={dreamNotice.ok ? colors.foregroundMuted : colors.statusWarning} size={14} />
                <Text accessibilityLiveRegion="polite" style={[styles.noticeText, { color: colors.foreground }]}>{dreamNotice.summary}</Text>
              </View>
            ) : null}
            <View style={[styles.tabArea, { borderBottomColor: colors.border }]}>
              <ScrollView
                horizontal
                keyboardShouldPersistTaps="handled"
                showsHorizontalScrollIndicator={false}
                style={styles.tabScroll}
                contentContainerStyle={styles.tabs}
              >
                {chips.map((name) => {
                  const selected = (file?.name ?? INDEX_NAME) === name;
                  return (
                    <Pressable
                      key={name}
                      accessibilityLabel={name}
                      accessibilityRole="button"
                      accessibilityState={{ selected, disabled: busy || loading }}
                      disabled={busy || loading}
                      onPress={() => selectFile(name)}
                      style={(state) => {
                        const { pressed, hovered } = state as typeof state & { hovered?: boolean };
                        return [styles.chip, {
                          borderColor: colors.border,
                          backgroundColor: selected || pressed || hovered ? colors.surface2 : colors.surface0,
                        }];
                      }}
                    >
                      {name === INDEX_NAME ? <Icon name="Pin" size={12} color={colors.foregroundMuted} /> : null}
                      <Text style={[styles.chipText, { color: selected ? colors.foreground : colors.foregroundMuted }]} numberOfLines={1}>{name}</Text>
                      {name === INDEX_NAME ? <Text style={[styles.indexBadge, { color: colors.foregroundMuted }]}>常驻索引</Text> : null}
                    </Pressable>
                  );
                })}
                <DrawerAction theme={theme} label="新建主题" icon="Plus" text="新建主题" disabled={busy || loading} onPress={() => setShowCreate((value) => !value)} />
              </ScrollView>
              {showCreate ? (
                <View style={styles.createRow}>
                  <TextInput
                    autoFocus
                    autoCorrect={false}
                    autoCapitalize="none"
                    editable={!busy}
                    accessibilityLabel="主题文件名"
                    placeholder="主题文件名（.md）"
                    placeholderTextColor={colors.foregroundMuted}
                    returnKeyType="done"
                    onSubmitEditing={createTopic}
                    onChangeText={setTopicName}
                    maxLength={240}
                    value={topicName}
                    style={[styles.topicInput, { color: colors.foreground, borderColor: colors.border, backgroundColor: colors.surface1 }]}
                  />
                  <DrawerAction theme={theme} label="创建主题" text="创建" icon="Check" disabled={busy || !topicName.trim()} onPress={createTopic} />
                  <DrawerAction theme={theme} label="取消创建" icon="X" disabled={busy} onPress={() => setShowCreate(false)} />
                </View>
              ) : null}
            </View>
            {error ? (
              <View style={[styles.notice, { backgroundColor: colors.surface1, borderColor: colors.border }]}>
                <Icon name="CircleAlert" color={colors.statusWarning} size={14} />
                <Text accessibilityLiveRegion="polite" style={[styles.noticeText, { color: colors.foreground }]}>{error}</Text>
                {saveState === "conflict" && file ? (
                  <DrawerAction theme={theme} label="放弃草稿并读取最新" text="放弃草稿并刷新" disabled={busy} onPress={() => selectFile(file.name, true)} />
                ) : null}
              </View>
            ) : null}
            <View style={styles.body}>
              {loading ? <ActivityIndicator style={styles.center} color={colors.foregroundMuted} /> : doc ? (
                <MemoWysiwygEditor
                  key={editorKey}
                  ref={editor}
                  variant="memory"
                  autoFocus={focusNew === doc.name}
                  readOnly={busy}
                  doc={doc}
                  theme={theme}
                  onSave={(content, baseRevision) => saveCurrent(doc.name, content, baseRevision)}
                  onError={setError}
                  onSaveStateChange={setSaveState}
                />
              ) : (
                <View style={styles.center}>
                  <DrawerAction theme={theme} label="重新读取记忆" text="重新读取" icon="RefreshCw" disabled={busy} onPress={() => selectFile(INDEX_NAME)} />
                </View>
              )}
            </View>
            <View style={[styles.footer, { borderTopColor: colors.border, backgroundColor: colors.surface1 }]}>
              {file && !file.isIndex ? (
                <View style={styles.topicActions}>
                  {confirmDelete === file.name ? (
                    <>
                      <Text style={[styles.deleteText, { color: colors.foreground }]} numberOfLines={1}>删除 {file.name}？</Text>
                      <DrawerAction theme={theme} label="取消删除" text="取消" disabled={busy} onPress={() => setConfirmDelete("")} />
                      <DrawerAction theme={theme} label="确认删除主题" text="确认删除" danger disabled={busy} onPress={() => deleteTopic(file.name)} />
                    </>
                  ) : (
                    <DrawerAction theme={theme} label="删除主题" text="删除主题" icon="Trash2" disabled={busy} onPress={() => setConfirmDelete(file.name)} />
                  )}
                </View>
              ) : null}
              <View style={styles.scheduleRow}>
                <Pressable
                  testID="secretary-memory-auto-dream-toggle"
                  accessibilityRole="switch"
                  accessibilityLabel={scheduleLabel}
                  accessibilityState={{ checked: schedule?.enabled ?? false, disabled: !schedule || schedulePending, busy: schedulePending }}
                  aria-checked={schedule?.enabled ?? false}
                  aria-disabled={!schedule || schedulePending}
                  disabled={!schedule || schedulePending}
                  onPress={() => void toggleSchedule()}
                  style={({ pressed }) => [styles.scheduleToggle, { opacity: pressed || schedulePending ? 0.65 : 1 }]}
                >
                  <View style={[styles.scheduleTrack, {
                    backgroundColor: schedule?.enabled ? colors.accent : colors.surface2,
                    borderColor: schedule?.enabled ? colors.accent : colors.border,
                    alignItems: schedule?.enabled ? "flex-end" : "flex-start",
                  }]}>
                    <View style={[styles.scheduleThumb, {
                      backgroundColor: schedule?.enabled ? colors.accentForeground : colors.foregroundMuted,
                    }]} />
                  </View>
                  <Text numberOfLines={1} style={[styles.scheduleText, { color: colors.foregroundMuted }]}>{scheduleLabel}</Text>
                </Pressable>
                <Text
                  testID="secretary-memory-last-dream"
                  accessibilityLiveRegion="polite"
                  accessibilityLabel={!scheduleError && schedule?.lastSummary ? `${lastDreamLabel}。${schedule.lastSummary}` : undefined}
                  numberOfLines={1}
                  style={[styles.lastDream, { color: scheduleError ? colors.statusWarning : colors.foregroundMuted }]}
                >
                  {lastDreamLabel}
                </Text>
              </View>
              <Text style={[styles.footerNote, { color: colors.foregroundMuted }]}>持久化记忆（含 tasks.md 任务脉络），秘书按需读取。随时手改或删除。</Text>
            </View>
            </>}
          </SafeAreaView>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  overlay: { flex: 1, flexDirection: "row", justifyContent: "flex-end" },
  drawer: { height: "100%", flexShrink: 0 },
  header: {
    minHeight: 56, paddingHorizontal: 14, flexDirection: "row", justifyContent: "space-between",
    alignItems: "center", gap: 8, borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerLead: { flexDirection: "row", alignItems: "baseline", gap: 8, flex: 1, minWidth: 0 },
  title: { fontSize: 16, fontWeight: "700", flexShrink: 1 },
  status: { fontSize: 11, flexShrink: 1 },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 },
  action: { flexDirection: "row", alignItems: "center", justifyContent: "center", borderRadius: 7, minHeight: 32, gap: 5 },
  textAction: { paddingHorizontal: 8 },
  iconAction: { width: 32 },
  actionText: { fontSize: 12, fontWeight: "600" },
  tabArea: { borderBottomWidth: StyleSheet.hairlineWidth },
  tabScroll: { flexGrow: 0 },
  tabs: { paddingHorizontal: 14, paddingVertical: 8, alignItems: "center", gap: 7 },
  chip: { flexDirection: "row", alignItems: "center", justifyContent: "center", minHeight: 29, maxWidth: 195, paddingHorizontal: 9, gap: 5, borderWidth: StyleSheet.hairlineWidth, borderRadius: 15 },
  chipText: { fontSize: 12, fontWeight: "600", flexShrink: 1 },
  indexBadge: { fontSize: 10 },
  createRow: { flexDirection: "row", paddingHorizontal: 14, paddingBottom: 8, gap: 5, alignItems: "center" },
  topicInput: { flex: 1, minWidth: 0, paddingHorizontal: 9, paddingVertical: 6, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth, fontSize: 13 },
  notice: { marginHorizontal: 14, marginTop: 8, paddingHorizontal: 9, paddingVertical: 5, minHeight: 32, borderWidth: StyleSheet.hairlineWidth, borderRadius: 7, flexDirection: "row", alignItems: "center", gap: 6 },
  noticeText: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 17 },
  body: { flex: 1, minHeight: 0 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, paddingVertical: 8, gap: 4 },
  topicActions: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 3 },
  deleteText: { flex: 1, fontSize: 12 },
  scheduleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  scheduleToggle: { flexDirection: "row", alignItems: "center", minHeight: 32, gap: 6, flexShrink: 0 },
  scheduleTrack: { width: 28, height: 16, padding: 2, borderWidth: 1, borderRadius: 8, justifyContent: "center" },
  scheduleThumb: { width: 10, height: 10, borderRadius: 5 },
  scheduleText: { fontSize: 11 },
  lastDream: { flex: 1, minWidth: 0, fontSize: 10, textAlign: "right" },
  footerNote: { fontSize: 11, lineHeight: 16, textAlign: "center" },
});
