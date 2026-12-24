import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { ActivityIndicator, Image, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import {
  getTodoDocRpc,
  readMemoImageRpc,
  saveMemoDocRpc,
  saveMemoImageRpc,
  saveTodoDocRpc,
  watchTodoDocSubscription,
  type MemoDoc,
} from "../shared/secretary-contracts";
import { MemoWysiwygEditor, type MemoEditorHandle, type MemoEditorSaveState } from "./memo-wysiwyg-editor";

const EMPTY_INPUT = {};

export type TodoDocHandle = {
  flush(): Promise<boolean>;
};

type Props = {
  theme: PluginTheme;
  onOpenCountChange?: (openCount: number) => void;
  onOpenCopyInNotes?: (doc: MemoDoc) => void;
  onModifiedChange?: (modified: boolean) => void;
  onPreviewImage?: (dataUrl: string, alt: string) => void;
};

export const TodoDocView = forwardRef<TodoDocHandle, Props>(function TodoDocView(
  { theme, onOpenCountChange, onOpenCopyInNotes, onModifiedChange, onPreviewImage },
  ref,
) {
  const colors = theme.colors;
  const toast = useToast();
  const getTodo = useRpc(getTodoDocRpc);
  const saveTodo = useRpc(saveTodoDocRpc);
  const saveCopyMemo = useRpc(saveMemoDocRpc);
  const saveImage = useRpc(saveMemoImageRpc);
  const readImage = useRpc(readMemoImageRpc);

  const [doc, setDoc] = useState<MemoDoc | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [preview, setPreview] = useState<{ dataUrl: string; alt: string } | null>(null);
  const editor = useRef<MemoEditorHandle>(null);
  const alive = useRef(false);
  const modified = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const acceptDoc = useCallback((next: MemoDoc) => {
    setLoadError(false);
    setDoc((current) =>
      current && current.revision === next.revision && current.updatedAt >= next.updatedAt
        ? current
        : next,
    );
  }, []);

  useEffect(() => {
    let active = true;
    setLoadError(false);
    void getTodo(EMPTY_INPUT)
      .then(({ doc: next }) => {
        if (active && alive.current) acceptDoc(next);
      })
      .catch(() => {
        if (active && alive.current) setLoadError(true);
      });
    return () => {
      active = false;
    };
  }, [acceptDoc, getTodo, reloadSeq]);

  useSubscription(watchTodoDocSubscription, EMPTY_INPUT, ({ doc: next }) => {
    if (alive.current) acceptDoc(next);
  });

  useEffect(() => {
    if (!doc) return;
    onOpenCountChange?.(Math.max(0, doc.checklistTotal - doc.checklistDone));
  }, [doc, onOpenCountChange]);

  const saveStateChanged = useCallback(
    (state: MemoEditorSaveState) => {
      const next = state !== "saved";
      if (modified.current !== next) {
        modified.current = next;
        onModifiedChange?.(next);
      }
    },
    [onModifiedChange],
  );

  const flush = useCallback(async (): Promise<boolean> => {
    try {
      await editor.current?.flush();
      return true;
    } catch {
      return false;
    }
  }, []);

  useImperativeHandle(ref, () => ({ flush }), [flush]);

  const readTodoImage = useCallback(
    (relativePath: string) => readImage({ relativePath }),
    [readImage],
  );

  const saveCopyToNotes = useCallback(
    async (content: string) => {
      const result = await saveCopyMemo({ content });
      if (result.status !== "saved") throw new Error("无法另存到随记");
      return result.doc;
    },
    [saveCopyMemo],
  );

  return (
    <View testID="todo-doc-view" style={[styles.panel, { backgroundColor: colors.surface0 }]}>
      {doc ? (
        <MemoWysiwygEditor
          ref={editor}
          doc={doc}
          theme={theme}
          onError={(message) => toast.show(message, { variant: "error" })}
          onSaveStateChange={saveStateChanged}
          onSaveImage={saveImage}
          onReadImage={readTodoImage}
          onPreviewImage={onPreviewImage ?? ((dataUrl, alt) => setPreview({ dataUrl, alt }))}
          onSave={async (content, baseRevision) => {
            const result = await saveTodo({ content, baseRevision });
            if (alive.current && result.status === "saved") {
              acceptDoc(result.doc);
            }
            return result;
          }}
          onSaveCopy={saveCopyToNotes}
          onOpenCopy={(copy) => {
            if (!alive.current) return;
            toast.show("草稿已另存到随记，原待办未被覆盖", { variant: "success" });
            onOpenCopyInNotes?.(copy);
          }}
        />
      ) : loadError ? (
        <View style={styles.empty}>
          <Text accessibilityRole="alert" style={[styles.emptyHint, { color: colors.foregroundMuted }]}>
            无法读取待办文档
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => setReloadSeq((n) => n + 1)}
          >
            <Text style={[styles.retryText, { color: colors.accent }]}>重试</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.empty}>
          <ActivityIndicator accessibilityLabel="读取待办文档中" color={colors.foregroundMuted} />
        </View>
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
              accessibilityLabel={preview.alt || "待办图片"}
              source={{ uri: preview.dataUrl }}
              resizeMode="contain"
              style={styles.previewImage}
            />
            {!!preview.alt && (
              <Text style={[styles.emptyHint, { color: colors.foreground }]}>{preview.alt}</Text>
            )}
            <Text style={[styles.emptyHint, { color: colors.foregroundMuted }]}>点击关闭</Text>
          </Pressable>
        </Modal>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  panel: { flex: 1, minWidth: 0, minHeight: 0 },
  empty: { flex: 1, paddingHorizontal: 16, paddingVertical: 32, alignItems: "center", justifyContent: "center", gap: 8 },
  emptyHint: { fontSize: 12, textAlign: "center", lineHeight: 18 },
  retryText: { fontSize: 12, fontWeight: "600" },
  preview: { flex: 1, alignItems: "center", justifyContent: "center", padding: 20, gap: 10 },
  previewImage: { width: "100%", height: "80%" },
});
