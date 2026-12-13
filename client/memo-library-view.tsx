import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import {
  deleteMemoDocRpc,
  getMemoDocRpc,
  listAgendaRpc,
  listMemoDocsRpc,
  promoteMemoTaskRpc,
  readMemoImageRpc,
  saveMemoDocRpc,
  saveMemoImageRpc,
  watchAgendaSubscription,
  watchMemoDocsSubscription,
  type AgendaDocument,
  type MemoDoc,
  type MemoDocSummary,
} from "../shared/secretary-contracts";
import { MemoWysiwygEditor, type MemoEditorHandle, type MemoEditorSaveState } from "./memo-wysiwyg-editor";

const EMPTY_INPUT = {};
const NEW_MEMO = "# 新备忘\n\n## 任务清单\n- [ ] ";

export type MemoLibraryHandle = {
  open(id: string): void;
  close(): Promise<boolean>;
};

type Props = {
  theme: PluginTheme;
  onEditingChange?: (editing: boolean) => void;
  onDocumentsChange?: (docs: MemoDocSummary[]) => void;
  onAgendaChange?: (agenda: AgendaDocument) => void;
  onModifiedChange?: (modified: boolean) => void;
  onPreviewImage?: (dataUrl: string, alt: string) => void;
};

export const MemoLibraryView = forwardRef<MemoLibraryHandle, Props>(function MemoLibraryView(
  { theme, onEditingChange, onDocumentsChange, onAgendaChange, onModifiedChange, onPreviewImage },
  ref,
) {
  const colors = theme.colors;
  const toast = useToast();
  const listMemos = useRpc(listMemoDocsRpc);
  const getMemo = useRpc(getMemoDocRpc);
  const saveMemo = useRpc(saveMemoDocRpc);
  const deleteMemo = useRpc(deleteMemoDocRpc);
  const promote = useRpc(promoteMemoTaskRpc);
  const saveImage = useRpc(saveMemoImageRpc);
  const readImage = useRpc(readMemoImageRpc);
  const listAgenda = useRpc(listAgendaRpc);

  const [docs, setDocs] = useState<MemoDocSummary[] | null>(null);
  const [agenda, setAgenda] = useState<AgendaDocument | null>(null);
  const [docId, setDocId] = useState<string | null>(null);
  const [doc, setDoc] = useState<MemoDoc | null>(null);
  const [listError, setListError] = useState(false);
  const [docError, setDocError] = useState<"missing" | "load" | null>(null);
  const [docRequest, retryDoc] = useState(0);
  const [creating, setCreating] = useState(false);
  const [preview, setPreview] = useState<{ dataUrl: string; alt: string } | null>(null);
  const editor = useRef<MemoEditorHandle>(null);
  const alive = useRef(false);
  const listSequence = useRef(0);
  const navigation = useRef(0);
  const navigationRequest = useRef(0);
  const creatingNow = useRef(false);
  const modified = useRef(false);

  const acceptAgenda = useCallback((next: AgendaDocument) => {
    setAgenda((current) => current && (
      current.revision > next.revision ||
      (current.revision === next.revision && current.updatedAt >= next.updatedAt)
    ) ? current : next);
  }, []);

  const refreshMemos = useCallback(async () => {
    const sequence = ++listSequence.current;
    setListError(false);
    try {
      const result = await listMemos(EMPTY_INPUT);
      if (alive.current && sequence === listSequence.current) setDocs(result.docs);
    } catch {
      if (alive.current && sequence === listSequence.current) setListError(true);
    }
  }, [listMemos]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      listSequence.current++;
      navigation.current++;
      navigationRequest.current++;
    };
  }, []);

  useEffect(() => {
    void refreshMemos();
  }, [refreshMemos]);

  useEffect(() => {
    let active = true;
    void listAgenda(EMPTY_INPUT).then(({ agenda: next }) => {
      if (active) acceptAgenda(next);
    }).catch(() => { /* The subscription can still supply the current agenda. */ });
    return () => { active = false; };
  }, [acceptAgenda, listAgenda]);

  const memoWatch = useSubscription(watchMemoDocsSubscription, EMPTY_INPUT, ({ docs: next }) => {
    if (!alive.current) return;
    listSequence.current++;
    setListError(false);
    setDocs(next);
  });
  useSubscription(watchAgendaSubscription, EMPTY_INPUT, ({ agenda: next }) => {
    if (alive.current) acceptAgenda(next);
  });

  const summary = docs?.find((entry) => entry.id === docId);
  useEffect(() => {
    if (!docId) return;
    let active = true;
    const currentNavigation = navigation.current;
    void getMemo({ id: docId }).then(({ doc: next }) => {
      if (!active || navigation.current !== currentNavigation) return;
      if (!next) {
        setDocError("missing");
        return;
      }
      setDocError(null);
      setDoc((current) => current?.id === next.id && current.updatedAt > next.updatedAt ? current : next);
    }).catch(() => {
      if (active && navigation.current === currentNavigation) setDocError("load");
    });
    return () => { active = false; };
  }, [docId, docRequest, getMemo, summary]);

  const todayTaskTexts = useMemo(() => new Set(
    (agenda?.items ?? []).flatMap(({ status, bucket, memoRef }) =>
      docId && status !== "done" && bucket === "today" && memoRef?.docId === docId ? [memoRef.taskText] : [],
    ),
  ), [agenda, docId]);

  const editing = docId !== null;
  useEffect(() => { onEditingChange?.(editing); }, [editing, onEditingChange]);
  useEffect(() => { if (docs) onDocumentsChange?.(docs); }, [docs, onDocumentsChange]);
  useEffect(() => { if (agenda) onAgendaChange?.(agenda); }, [agenda, onAgendaChange]);

  const saveStateChanged = useCallback((state: MemoEditorSaveState) => {
    const next = state !== "saved";
    if (modified.current !== next) {
      modified.current = next;
      onModifiedChange?.(next);
    }
  }, [onModifiedChange]);

  const select = useCallback((id: string | null, snapshot: MemoDoc | null = null) => {
    navigation.current++;
    navigationRequest.current++;
    saveStateChanged("saved");
    setDocId(id);
    setDoc(snapshot);
    setDocError(null);
    setPreview(null);
  }, [saveStateChanged]);

  const navigate = useCallback(async (id: string | null): Promise<boolean> => {
    const request = ++navigationRequest.current;
    try {
      await editor.current?.flush();
    } catch {
      return false;
    }
    if (!alive.current || navigationRequest.current !== request) return false;
    select(id);
    return true;
  }, [select]);

  const close = useCallback(() => navigate(null), [navigate]);
  const open = useCallback((id: string) => {
    if (id !== docId) void navigate(id);
  }, [docId, navigate]);
  useImperativeHandle(ref, () => ({ open, close }), [close, open]);

  const saveNewMemo = async (content: string) => {
    const result = await saveMemo({ content });
    if (result.status !== "saved") throw new Error("无法创建备忘");
    if (alive.current && memoWatch.status !== "live") void refreshMemos();
    return result.doc;
  };

  const createMemo = async () => {
    if (creatingNow.current) return;
    creatingNow.current = true;
    const request = ++navigationRequest.current;
    setCreating(true);
    try {
      const next = await saveNewMemo(NEW_MEMO);
      if (alive.current && navigationRequest.current === request) select(next.id, next);
    } catch {
      if (alive.current) toast.show("无法创建备忘，请重试", { variant: "error" });
    } finally {
      creatingNow.current = false;
      if (alive.current) setCreating(false);
    }
  };

  const readMemoImage = useCallback((relativePath: string) => readImage({ relativePath }), [readImage]);
  const activeDoc = doc?.id === docId ? doc : null;
  const docErrorText = docError === "missing" ? "这篇备忘已不存在" : "无法读取备忘";

  return (
    <View testID="memo-library-view" style={[styles.panel, { backgroundColor: colors.surface0 }]}>
      {docId && activeDoc ? (
        <>
          {docError && (
            <View style={styles.warning}>
              <Text accessibilityRole="alert" style={[styles.miniText, { color: colors.foregroundMuted }]}>{docErrorText}</Text>
              <Pressable
                accessibilityRole="button"
                onPress={docError === "missing" ? () => editor.current?.recover() : () => retryDoc((value) => value + 1)}
              >
                <Text style={[styles.miniText, { color: colors.accent }]}>
                  {docError === "missing" ? "另存为新备忘" : "重试"}
                </Text>
              </Pressable>
            </View>
          )}
          <MemoWysiwygEditor
            key={docId}
            ref={editor}
            doc={activeDoc}
            theme={theme}
            todayTaskTexts={todayTaskTexts}
            onBack={() => { void close(); }}
            onError={(message) => toast.show(message, { variant: "error" })}
            onSaveStateChange={saveStateChanged}
            onSaveImage={saveImage}
            onReadImage={readMemoImage}
            onPreviewImage={onPreviewImage ?? ((dataUrl, alt) => setPreview({ dataUrl, alt }))}
            onSave={async (content, baseRevision) => {
              const result = await saveMemo({ id: docId, content, baseRevision });
              if (alive.current && result.status === "saved") {
                const next = result.doc;
                setDoc((current) => current?.id === next.id && current.updatedAt <= next.updatedAt ? next : current);
                if (memoWatch.status !== "live") void refreshMemos();
              }
              return result;
            }}
            onSaveCopy={saveNewMemo}
            onOpenCopy={(copy) => {
              if (!alive.current) return;
              select(copy.id, copy);
              toast.show("草稿已另存，原备忘未被覆盖", { variant: "success" });
            }}
            onDelete={async () => {
              const current = navigation.current;
              await deleteMemo({ id: docId });
              if (!alive.current) return;
              if (navigation.current === current) select(null);
              if (memoWatch.status !== "live") void refreshMemos();
            }}
            onPromote={async (taskText) => {
              const { agenda: next } = await promote({ docId, taskText });
              if (!alive.current) return;
              acceptAgenda(next);
              toast.show("已迁入今日待办", { variant: "success" });
            }}
          />
        </>
      ) : docId ? (
        <View style={styles.empty}>
          <Pressable accessibilityRole="button" testID="memo-library-back" onPress={() => { void close(); }}>
            <Text style={{ color: colors.foreground }}>← 返回</Text>
          </Pressable>
          {docError ? (
            <>
              <Text accessibilityRole="alert" style={{ color: colors.foregroundMuted }}>{docErrorText}</Text>
              {docError === "load" && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => { setDocError(null); retryDoc((value) => value + 1); }}
                >
                  <Text style={[styles.miniText, { color: colors.accent }]}>重试</Text>
                </Pressable>
              )}
            </>
          ) : <ActivityIndicator accessibilityLabel="读取备忘中" color={colors.foregroundMuted} />}
        </View>
      ) : (
        <ScrollView
          testID="memo-library-list"
          style={styles.listScroll}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="新建文档"
            accessibilityState={{ disabled: creating, busy: creating }}
            testID="memo-library-new"
            disabled={creating}
            onPress={() => { void createMemo(); }}
            style={styles.newMemo}
          >
            <Text style={[styles.miniText, { color: colors.foregroundMuted }]}>{creating ? "新建中…" : "+ 新建文档"}</Text>
          </Pressable>
          {listError && (
            <View style={styles.empty}>
              <Text accessibilityRole="alert" style={{ color: colors.foregroundMuted }}>无法读取备忘列表</Text>
              <Pressable accessibilityRole="button" onPress={() => { void refreshMemos(); }}>
                <Text style={[styles.miniText, { color: colors.accent }]}>重试</Text>
              </Pressable>
            </View>
          )}
          {docs === null ? !listError && (
            <ActivityIndicator accessibilityLabel="读取备忘列表中" color={colors.foregroundMuted} />
          ) : docs.length === 0 ? !listError && (
            <View style={styles.empty}>
              <Text style={[styles.emptyTitle, { color: colors.foregroundMuted }]}>暂无备忘</Text>
              <Text style={[styles.emptyHint, { color: colors.foregroundMuted }]}>
                把长期想法记在这里，和 ✦ 秘书一起维护。
              </Text>
            </View>
          ) : docs.map((memo) => (
            <Pressable
              key={memo.id}
              accessibilityRole="button"
              accessibilityLabel={memo.title}
              testID="memo-library-open"
              onPress={() => open(memo.id)}
              style={({ pressed }) => [
                styles.row,
                { backgroundColor: pressed ? colors.surface1 : "transparent" },
              ]}
            >
              <View style={styles.rowTitle}>
                <Text numberOfLines={1} style={[styles.title, { color: colors.foreground }]}>{memo.title}</Text>
                {memo.checklistTotal > 0 && (
                  <Text style={[styles.count, { color: colors.foregroundMuted }]}>{memo.checklistDone}/{memo.checklistTotal}</Text>
                )}
              </View>
              {!!memo.preview && (
                <Text numberOfLines={2} style={[styles.notes, { color: colors.foregroundMuted }]}>{memo.preview}</Text>
              )}
            </Pressable>
          ))}
        </ScrollView>
      )}
      {preview && (
        <Modal visible transparent animationType="fade" onRequestClose={() => setPreview(null)}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭图片预览"
            onPress={() => setPreview(null)}
            style={[styles.preview, { backgroundColor: colors.surface0 }]}
          >
            <Image
              accessibilityLabel={preview.alt || "备忘图片"}
              source={{ uri: preview.dataUrl }}
              resizeMode="contain"
              style={styles.previewImage}
            />
            {!!preview.alt && <Text style={[styles.notes, { color: colors.foreground }]}>{preview.alt}</Text>}
            <Text style={[styles.notes, { color: colors.foregroundMuted }]}>点击关闭</Text>
          </Pressable>
        </Modal>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  panel: { flex: 1, minWidth: 0, minHeight: 0 },
  listScroll: { flex: 1, minHeight: 0 },
  list: { paddingHorizontal: 8, paddingVertical: 8 },
  newMemo: { alignSelf: "flex-start", paddingHorizontal: 8, paddingVertical: 8, marginBottom: 4 },
  miniText: { fontSize: 11, fontWeight: "600" },
  empty: { paddingHorizontal: 10, paddingVertical: 28, alignItems: "center", gap: 6 },
  emptyTitle: { fontSize: 13, fontWeight: "600" },
  emptyHint: { fontSize: 11.5, textAlign: "center", lineHeight: 17, opacity: 0.8 },
  row: { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 8, gap: 3, marginBottom: 2 },
  rowTitle: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 },
  title: { flexShrink: 1, fontSize: 13, fontWeight: "500" },
  count: { fontSize: 11, fontVariant: ["tabular-nums"] },
  notes: { fontSize: 11.5, lineHeight: 16 },
  warning: { flexDirection: "row", justifyContent: "space-between", gap: 8, paddingHorizontal: 16, paddingVertical: 8 },
  preview: { flex: 1, alignItems: "center", justifyContent: "center", padding: 20, gap: 10 },
  previewImage: { width: "100%", height: "80%" },
});
