import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { StyleProp, TextInputKeyPressEvent, TextStyle } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import * as PluginUi from "@getpaseo/plugin/client/ui";
import { memoImageMimeTypeSchema, type MemoDoc } from "../shared/secretary-contracts";
import {
  applyBlockShortcut,
  applySourceTabIndent,
  codeBlock,
  imageBlock,
  indentListBlock,
  isChecked,
  isListBlock,
  isTaskMemoryAnchor,
  normalizeMemoTask,
  parseInlineMarkdown,
  parseMemoMarkdown,
  plainBlock,
  renumberOrderedLists,
  serializeMemoMarkdown,
  setChecked,
  type InlineToken,
  type LineEnding,
  type MemoBlock,
} from "./memo-markdown";

export type MemoEditorHandle = {
  flush(): Promise<void>;
  recover(): void;
  discard(): void;
};

type EditorDocument = Pick<MemoDoc, "id" | "revision" | "content" | "updatedAt">;
type EditorSaveResult = { status: "saved"; doc: EditorDocument } | { status: "conflict"; doc: EditorDocument | null };
export type MemoEditorSaveState = "saved" | "saving" | "error" | "conflict";

type MemoEditorCommonProps = {
  doc: EditorDocument;
  theme: PluginTheme;
  onSave: (content: string, baseRevision: string) => Promise<EditorSaveResult>;
  onError: (message: string) => void;
  onSaveStateChange?: (state: MemoEditorSaveState) => void;
  readOnly?: boolean;
  autoFocus?: boolean;
};

type MemoSpecificProps = {
  variant?: "memo";
  onSaveCopy: (content: string) => Promise<MemoDoc>;
  onOpenCopy: (doc: MemoDoc) => void;
  onSaveImage: (input: { docId: string; data: string; mimeType: typeof memoImageMimeTypeSchema._output; alt?: string }) => Promise<{ relativePath: string; markdown: string }>;
  onReadImage: (relativePath: string) => Promise<{ dataUrl: string; mimeType: string } | null>;
  onPreviewImage: (dataUrl: string, alt: string) => void;
  onBack?: () => void;
  onDelete?: () => Promise<void>;
  onPromote?: (taskText: string) => Promise<void>;
  todayTaskTexts?: ReadonlySet<string>;
};

type MemoryEditorProps = {
  variant: "memory";
  onSaveCopy?: MemoSpecificProps["onSaveCopy"];
  onOpenCopy?: MemoSpecificProps["onOpenCopy"];
};

type MemoEditorProps = MemoEditorCommonProps & (MemoSpecificProps | MemoryEditorProps);

const onWeb = Platform.OS === "web";
const inputWebStyle = onWeb
  ? ({ outlineStyle: "none", outlineWidth: 0, boxShadow: "none", resize: "none" } as object)
  : undefined;
const blockWebStyle = onWeb ? ({ fieldSizing: "content" } as object) : undefined;
const formatScrollWebStyle = onWeb ? ({ scrollBehavior: "smooth", touchAction: "pan-x" } as object) : undefined;
// Paseo's global web UI font excludes surfaces marked as monospace.
const monoWebProps = onWeb ? { dataSet: { pmono: "true" } } : {};

type Selection = { start: number; end: number };
type WebInput = {
  selectionStart: number | null;
  selectionEnd: number | null;
  clientHeight: number;
  setSelectionRange: (start: number, end: number) => void;
};
type WebEvent = {
  target?: unknown;
  defaultPrevented?: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
  stopImmediatePropagation: () => void;
};
type WebKeyEvent = WebEvent & {
  key?: string; isComposing?: boolean; keyCode?: number;
  shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean;
};
type ClipboardTransfer = {
  files?: ArrayLike<File> | null;
  items?: ArrayLike<{ kind: string; type: string; getAsFile: () => File | null }> | null;
};
type WebView = {
  addEventListener: (type: string, listener: (event: unknown) => void, capture: boolean) => void;
  removeEventListener: (type: string, listener: (event: unknown) => void, capture: boolean) => void;
};
type FileInput = { click: () => void; files: ArrayLike<File> | null; value: string };
const formats = [
  { kind: "h1", icon: "Heading1", label: "一级标题", fallback: "H1", prefix: "# " },
  { kind: "h2", icon: "Heading2", label: "二级标题", fallback: "H2", prefix: "## " },
  { kind: "task", icon: "ListTodo", label: "任务清单", fallback: "☑︎", prefix: "- [ ] " },
  { kind: "list", icon: "List", label: "无序列表", fallback: "≡", prefix: "- " },
  { kind: "quote", icon: "Quote", label: "引用", fallback: "❝", prefix: "> " },
  { kind: "code", icon: "Code", label: "代码", fallback: "<>", prefix: "" },
] as const;
type Format = (typeof formats)[number];

const imageCache = new Map<string, string>();

function cacheImage(src: string, dataUrl: string) {
  imageCache.delete(src);
  imageCache.set(src, dataUrl);
  if (imageCache.size > 24) imageCache.delete(imageCache.keys().next().value!);
}

function imageMime(file: File, type = file.type): string {
  if (type.startsWith("image/")) return type === "image/jpg" ? "image/jpeg" : type;
  const extension = /\.(png|jpe?g|webp|gif)$/i.exec(file.name)?.[1].toLowerCase();
  return extension ? `image/${extension === "jpg" ? "jpeg" : extension}` : "";
}

function clipboardImages(transfer: ClipboardTransfer | undefined) {
  const items = Array.from(transfer?.items ?? []).flatMap((item) => {
    const file = item.kind === "file" ? item.getAsFile() : null;
    const mimeType = file ? imageMime(file, item.type || file.type) : "";
    return file && mimeType ? [{ file, mimeType }] : [];
  });
  if (items.length) return items;
  return Array.from(transfer?.files ?? []).flatMap((file) => {
    const mimeType = imageMime(file);
    return mimeType ? [{ file, mimeType }] : [];
  });
}

async function prepareImage(file: File, type: string) {
  const parsed = memoImageMimeTypeSchema.safeParse(type);
  if (!parsed.success) throw new Error("仅支持 PNG、JPEG、WebP 和 GIF 图片");
  let mimeType = parsed.data;
  let dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("读取图片失败"));
    };
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
  if (file.size > 700_000) {
    type DecodedImage = {
      src: string; naturalWidth: number; naturalHeight: number;
      onload: () => void; onerror: () => void;
    };
    const web = globalThis as unknown as {
      Image: new () => DecodedImage;
      document: { createElement: (tag: "canvas") => {
        width: number; height: number;
        getContext: (kind: "2d") => {
          fillStyle: string;
          fillRect: (x: number, y: number, w: number, h: number) => void;
          drawImage: (img: DecodedImage, x: number, y: number, w: number, h: number) => void;
        } | null;
        toDataURL: (type: string, quality: number) => string;
      } };
    };
    const image = await new Promise<DecodedImage>((resolve, reject) => {
      const img = new web.Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("无法解码图片"));
      img.src = `data:${mimeType};base64,${dataUrl.slice(dataUrl.indexOf(",") + 1)}`;
    });
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = web.document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法压缩图片");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    mimeType = "image/jpeg";
    dataUrl = canvas.toDataURL(mimeType, 0.86);
  }
  const data = dataUrl.slice(dataUrl.indexOf(",") + 1);
  if (!data) throw new Error("图片没有内容");
  return { data, dataUrl: `data:${mimeType};base64,${data}`, mimeType };
}

function preferredEnding(blocks: MemoBlock[]): LineEnding {
  return blocks.find((block) => block.ending)?.ending || "\n";
}

function insertAfter(blocks: MemoBlock[], index: number, inserted: MemoBlock): MemoBlock[] {
  const ending = preferredEnding(blocks);
  const next = [...blocks];
  if (index >= 0 && !next[index].ending) next[index] = { ...next[index], ending };
  next.splice(index + 1, 0, { ...inserted, ending: index + 1 < next.length ? ending : "" });
  return next;
}

function removeAt(blocks: MemoBlock[], index: number): MemoBlock[] {
  const next = [...blocks];
  const [removed] = next.splice(index, 1);
  // A trailing newline is represented by an empty final block. Inherit that
  // block's ending when deleting it, or it would reappear when Markdown reloads.
  if (index > 0 && index === next.length) next[index - 1] = { ...next[index - 1], ending: removed.ending };
  return next;
}

function blockText(block: MemoBlock): string {
  return block.kind === "image" ? block.alt : block.kind === "divider" ? block.prefix : block.text;
}

function continueList(block: MemoBlock, key: number, text: string, ending: LineEnding, offset: number): MemoBlock | null {
  if (block.kind === "ordered") {
    const order = block.order + offset;
    return { ...block, key, text, ending, order, prefix: block.prefix.replace(/\d+(?=\.)/, String(order)) };
  }
  if (block.kind === "task") return setChecked({ ...block, key, text, ending }, false);
  if (block.kind === "list" || block.kind === "literal") return { ...block, key, text, ending };
  return null;
}

function formatInlineCode(text: string, selection: Selection) {
  const selected = text.slice(selection.start, selection.end);
  const wrapped = /^(`+)([^`][\s\S]*?[^`]|[^`])\1$/.exec(selected);
  let replacement: string;
  if (wrapped && !wrapped[2].includes(wrapped[1])) {
    replacement = wrapped[2].startsWith(" ") && wrapped[2].endsWith(" ") && /[^ ]/.test(wrapped[2])
      ? wrapped[2].slice(1, -1) : wrapped[2];
  } else {
    const longest = Math.max(0, ...Array.from(selected.matchAll(/`+/g), (run) => run[0].length));
    const fence = "`".repeat(longest + 1);
    const pad = /^`|`$/.test(selected) || (selected.startsWith(" ") && selected.endsWith(" ") && /[^ ]/.test(selected)) ? " " : "";
    replacement = `${fence}${pad}${selected}${pad}${fence}`;
  }
  return {
    text: text.slice(0, selection.start) + replacement + text.slice(selection.end),
    selection: { start: selection.start, end: selection.start + replacement.length },
  };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

class MemoEditConflict extends Error {}

function asTextBlock(block: MemoBlock): MemoBlock {
  if (block.kind !== "image") return block;
  const text = serializeMemoMarkdown([{ ...block, ending: "" }]);
  return { ...plainBlock(block.key, text, block.ending), kind: "literal" };
}

const MemoEditor = forwardRef<MemoEditorHandle, MemoEditorProps>(function MemoEditor(props, ref) {
  const { doc, theme, onError, onOpenCopy, onSaveStateChange, readOnly, autoFocus } = props;
  const memo = props.variant === "memory" ? null : props;
  const colors = theme.colors;
  const sequence = useRef(0);
  const nextKey = useCallback(() => ++sequence.current, []);
  const memoryMode = !memo;
  const hideTaskAnchors = memoryMode && doc.id === "tasks.md";
  const isHiddenBlock = useCallback((block: MemoBlock) => hideTaskAnchors && isTaskMemoryAnchor(block), [hideTaskAnchors]);
  const parseDocument = useCallback((value: string) => {
    const parsed = parseMemoMarkdown(value, nextKey);
    return memoryMode ? parsed.map(asTextBlock) : parsed;
  }, [memoryMode, nextKey]);
  const [blocks, setBlocks] = useState(() => parseDocument(doc.content));
  const currentBlocks = useRef(blocks);
  const [content, setContent] = useState(doc.content);
  const [source, setSource] = useState(false);
  const inSource = useRef(false);
  const [activeBlockId, setActiveBlockId] = useState<number | null>(null);
  const activeBlock = useRef<number | null>(null);
  const [editingBlockId, setEditingBlockId] = useState<number | null>(null);
  const editingBlock = useRef<number | null>(null);
  const [saveState, setSaveState] = useState<MemoEditorSaveState>("saved");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const disabled = deleting || Boolean(readOnly);
  const [promoting, setPromoting] = useState<ReadonlySet<number>>(new Set());
  const draft = useRef(doc.content);
  const server = useRef(doc);
  const deferredDoc = useRef<EditorDocument | null>(null);
  const pendingSave = useRef<Promise<void> | null>(null);
  const pendingCopy = useRef<Promise<MemoDoc> | null>(null);
  const pendingImages = useRef<Promise<void>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  const editorView = useRef<View>(null);
  const fileInput = useRef<FileInput>(null);
  const fileAnchor = useRef<number | null>(null);
  const inputs = useRef(new Map<number, TextInput>());
  const selections = useRef(new Map<number, Selection>());
  const focusRequest = useRef<{ key: number; selection?: Selection } | null>(null);
  const requestedInitialFocus = useRef(false);
  const onSaveImage = memo?.onSaveImage;
  const callbacks = useRef({ onSave: props.onSave, onSaveCopy: props.onSaveCopy, onSaveImage, onError });
  const today = new Set(Array.from(memo?.todayTaskTexts ?? [], normalizeMemoTask));

  useLayoutEffect(() => {
    callbacks.current = { onSave: props.onSave, onSaveCopy: props.onSaveCopy, onSaveImage, onError };
  }, [props.onSave, props.onSaveCopy, onSaveImage, onError]);

  useEffect(() => {
    onSaveStateChange?.(saveState);
  }, [onSaveStateChange, saveState]);

  const activate = useCallback((key: number | null) => {
    activeBlock.current = key;
    if (mounted.current) setActiveBlockId(key);
  }, []);

  const setEditing = useCallback((key: number | null) => {
    editingBlock.current = key;
    if (mounted.current) setEditingBlockId(key);
  }, []);

  const acceptDoc = useCallback((snapshot: EditorDocument) => {
    server.current = snapshot;
    if (draft.current === snapshot.content) return;
    draft.current = snapshot.content;
    currentBlocks.current = parseDocument(snapshot.content);
    activate(null);
    setEditing(null);
    selections.current.clear();
    focusRequest.current = null;
    if (mounted.current) {
      setContent(snapshot.content);
      setBlocks(currentBlocks.current);
    }
  }, [activate, parseDocument, setEditing]);

  useEffect(() => {
    if (doc.updatedAt < server.current.updatedAt) return;
    if (pendingSave.current || draft.current !== server.current.content) {
      if (!deferredDoc.current || doc.updatedAt >= deferredDoc.current.updatedAt) {
        deferredDoc.current = doc;
      }
      return;
    }
    acceptDoc(doc);
  }, [doc, acceptDoc]);

  const flush = useCallback((): Promise<void> => {
    clearTimeout(timer.current);
    timer.current = undefined;
    if (pendingSave.current) return pendingSave.current;
    if (draft.current === server.current.content && !deferredDoc.current) {
      if (mounted.current) setSaveState("saved");
      return Promise.resolve();
    }

    const job = Promise.resolve().then(async () => {
      while (draft.current !== server.current.content) {
        const written = draft.current;
        const result = await callbacks.current.onSave(written, server.current.revision);
        if (result.status === "conflict") {
          if (memoryMode) {
            const reason = result.doc ? "记忆文件已被更新，未覆盖原文。" : "记忆文件已被删除。";
            throw new MemoEditConflict(reason + "当前草稿已保留。");
          }
          throw new MemoEditConflict(result.doc
            ? "备忘已被其他操作更新。原文已保留，请将草稿另存为新备忘。"
            : "备忘已删除，请将草稿另存为新备忘。");
        }
        const saved = result.doc;
        if (draft.current === written) acceptDoc(saved);
        else server.current = saved;
      }
      const remote = deferredDoc.current;
      deferredDoc.current = null;
      if (remote && remote.updatedAt > server.current.updatedAt) acceptDoc(remote);
      if (mounted.current) setSaveState("saved");
    }).catch((error: unknown) => {
      if (mounted.current) {
        setSaveState(error instanceof MemoEditConflict ? "conflict" : "error");
        callbacks.current.onError(errorMessage(error, memoryMode ? "记忆保存失败" : "备忘保存失败"));
      }
      throw error;
    }).finally(() => {
      pendingSave.current = null;
    });
    pendingSave.current = job;
    return job;
  }, [acceptDoc, memoryMode]);
  const flushPending = useCallback(async () => {
    await pendingImages.current;
    await flush();
  }, [flush]);
  const saveRecoveryCopy = useCallback(() => {
    const save = callbacks.current.onSaveCopy;
    if (!save) return Promise.reject(new Error("当前草稿无法自动另存。"));
    if (!pendingCopy.current) {
      pendingCopy.current = pendingImages.current
        .then(() => save(draft.current))
        .catch((error: unknown) => {
          pendingCopy.current = null;
          throw error;
        });
    }
    return pendingCopy.current;
  }, []);
  const recover = useCallback(() => {
    if (pendingCopy.current || !onOpenCopy || !callbacks.current.onSaveCopy) return;
    setDeleting(true);
    void saveRecoveryCopy().then(onOpenCopy).catch((error: unknown) => {
      if (mounted.current) onError(errorMessage(error, "草稿另存失败"));
    }).finally(() => {
      if (mounted.current) setDeleting(false);
    });
  }, [onError, onOpenCopy, saveRecoveryCopy]);
  const discard = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = undefined;
    const snapshot = deferredDoc.current ?? server.current;
    deferredDoc.current = null;
    acceptDoc(snapshot);
    if (mounted.current) setSaveState("saved");
  }, [acceptDoc]);
  useImperativeHandle(ref, () => ({ flush: flushPending, recover, discard }), [discard, flushPending, recover]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void flushPending().catch((error: unknown) => {
        // The screen can unmount without using its guarded Back action. Keep a
        // conflicting draft as a separate note rather than overwrite or drop it.
        if (error instanceof MemoEditConflict && callbacks.current.onSaveCopy) return saveRecoveryCopy().catch(() => {});
      });
    };
  }, [flushPending, saveRecoveryCopy]);

  useLayoutEffect(() => {
    if (!autoFocus || disabled || requestedInitialFocus.current) return;
    const first = currentBlocks.current.find((block) => !isHiddenBlock(block));
    if (!first) return;
    requestedInitialFocus.current = true;
    focusRequest.current = { key: first.key };
    activate(first.key);
    setEditing(first.key);
  }, [activate, autoFocus, disabled, isHiddenBlock, setEditing]);

  useLayoutEffect(() => {
    const request = focusRequest.current;
    if (!request) return;
    const input = inputs.current.get(request.key);
    if (!input) return;
    focusRequest.current = null;
    input.focus();
    if (request.selection) {
      const { start, end } = request.selection;
      if (onWeb) (input as unknown as WebInput).setSelectionRange?.(start, end);
      else input.setSelection?.(start, end);
      selections.current.set(request.key, request.selection);
    }
  }, [blocks, editingBlockId]);

  function changeContent(value: string) {
    if (value === draft.current) return;
    draft.current = value;
    if (mounted.current) {
      setContent(value);
      setSaveState("saving");
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush().catch(() => {}), 500);
  }

  function changeBlocks(next: MemoBlock[]) {
    if (memoryMode) next = next.map(asTextBlock);
    currentBlocks.current = next;
    if (mounted.current) setBlocks(next);
    changeContent(serializeMemoMarkdown(next));
  }

  function requestFocus(key: number, offset?: number | Selection) {
    focusRequest.current = { key, selection: typeof offset === "number" ? { start: offset, end: offset } : offset };
    activate(key);
    setEditing(key);
  }

  function startEditing(block: MemoBlock) {
    requestFocus(block.key, selections.current.get(block.key) ?? blockText(block).length);
  }

  function finishEditing(key: number) {
    const selection = blockSelection(key);
    if (selection) selections.current.set(key, selection);
    // A late blur from the old input must not cancel the incoming focus.
    if (editingBlock.current === key) setEditing(null);
  }

  function changeBlock(key: number, value: string) {
    const blocks = currentBlocks.current;
    const index = blocks.findIndex((block) => block.key === key);
    if (index < 0) return;
    const original = blocks[index];
    if (original.kind === "image") {
      replaceBlock(key, { ...original, alt: value });
      return;
    }
    if (original.kind === "code") {
      replaceBlock(key, { ...original, text: value });
      return;
    }
    const lines = value.split(/\r\n|\r|\n/);
    if (lines.length === 1) {
      const next = [...blocks];
      next[index] = applyBlockShortcut(original.kind === "divider" ? plainBlock(key, "", original.ending) : original, value);
      changeBlocks(next);
      return;
    }

    if (lines.length === 2 && lines[0] === "" && lines[1] === "" && isListBlock(original)) {
      const currentIndent = "indent" in original ? (original.indent ?? 0) : 0;
      if (currentIndent > 0) {
        const outdented = indentListBlock(blocks, index, -1);
        if (outdented) {
          requestFocus(key, 0);
          changeBlocks(outdented);
          return;
        }
      }
      const next = [...blocks];
      next[index] = plainBlock(key, "", original.ending);
      requestFocus(key, 0);
      changeBlocks(renumberOrderedLists(next));
      return;
    }

    const ending = original.ending || preferredEnding(blocks);
    const replacement = lines.map((line, lineIndex) => {
      const lineEnding = lineIndex === lines.length - 1 ? original.ending : ending;
      if (lineIndex === 0) return original.kind === "divider" && !line
        ? { ...original, ending: lineEnding }
        : applyBlockShortcut(original.kind === "divider" ? plainBlock(key, "", lineEnding) : { ...original, ending: lineEnding }, line);
      const newKey = nextKey();
      return continueList(original, newKey, line, lineEnding, lineIndex)
        ?? applyBlockShortcut(plainBlock(newKey, "", lineEnding), line);
    });
    // The newly focused block starts at the split point, ahead of any suffix.
    const rawOffset = blockSelection(key)?.start;
    const tail = replacement[replacement.length - 1];
    const lastLine = lines[lines.length - 1];
    const rawStart = value.length - lastLine.length;
    const newOffset = rawOffset === undefined ? blockText(tail).length
      : Math.max(0, Math.min(blockText(tail).length, rawOffset - rawStart - (lastLine.length - blockText(tail).length)));
    requestFocus(tail.key, newOffset);
    changeBlocks(renumberOrderedLists([...blocks.slice(0, index), ...replacement, ...blocks.slice(index + 1)]));
  }

  function replaceBlock(key: number, block: MemoBlock) {
    const next = [...currentBlocks.current];
    const index = next.findIndex((candidate) => candidate.key === key);
    if (index < 0) return;
    next[index] = block;
    changeBlocks(next);
  }

  function blockSelection(key: number): Selection | null {
    if (onWeb) {
      const input = inputs.current.get(key) as unknown as WebInput | undefined;
      if (typeof input?.selectionStart === "number" && typeof input.selectionEnd === "number") {
        return { start: input.selectionStart, end: input.selectionEnd };
      }
      return selections.current.get(key) ?? null;
    }
    return selections.current.get(key) ?? { start: 0, end: 0 };
  }

  function indentBlock(key: number, delta: 1 | -1) {
    const blocks = currentBlocks.current;
    const index = blocks.findIndex((block) => block.key === key);
    if (index < 0) return false;
    const block = blocks[index];
    if (!isListBlock(block)) return false;
    const selection = blockSelection(key);
    const next = indentListBlock(blocks, index, delta);
    if (next) {
      requestFocus(key, selection ?? blockText(block).length);
      changeBlocks(next);
    }
    return true;
  }

  function backspace(key: number) {
    const blocks = currentBlocks.current;
    const index = blocks.findIndex((block) => block.key === key);
    const selection = blockSelection(key);
    if (index < 0) return false;
    const block = blocks[index];
    if (block.kind === "image" || isHiddenBlock(block)) return false;
    if (block.kind !== "divider" && (selection?.start !== 0 || selection?.end !== 0)) return false;
    if (blocks.length === 1) {
      if (block.text || block.kind === "plain") return false;
      requestFocus(key, 0);
      replaceBlock(key, plainBlock(key, "", block.ending));
      return true;
    }

    const previous = blocks[index - 1];
    // Backspace may join lines, but must never rewrite invisible metadata.
    if (previous && isHiddenBlock(previous)) return false;
    if (block.text) {
      if (block.kind !== "plain" || !previous || previous.kind === "image" || previous.kind === "code" || previous.kind === "literal" || previous.kind === "divider") return false;
      const next = removeAt(blocks, index);
      next[index - 1] = { ...previous, text: previous.text + block.text, ending: block.ending };
      requestFocus(previous.key, previous.text.length);
      changeBlocks(next);
    } else {
      const focus = previous ?? blocks.slice(index + 1).find((candidate) => !isHiddenBlock(candidate));
      if (!focus) return false;
      requestFocus(focus.key, previous ? blockText(focus).length : 0);
      changeBlocks(removeAt(blocks, index));
    }
    return true;
  }

  function moveFocus(key: number, direction: -1 | 1, visualHeight?: number) {
    const blocks = currentBlocks.current;
    const index = blocks.findIndex((block) => block.key === key);
    const current = blocks[index];
    let targetIndex = index + direction;
    while (blocks[targetIndex] && isHiddenBlock(blocks[targetIndex])) targetIndex += direction;
    const target = blocks[targetIndex];
    const selection = blockSelection(key);
    if (!current || !target || !selection || selection.start !== selection.end) return false;
    const text = blockText(current);
    const before = text.slice(0, selection.start);
    const after = text.slice(selection.start);
    const awayFromEdge = direction < 0 ? /[\r\n]/.test(before) : /[\r\n]/.test(after);
    if (awayFromEdge) return false;
    if (visualHeight !== undefined) {
      const lineHeight = current.kind === "h1" ? 34 : current.kind === "h2" ? 28 : current.kind === "h3" ? 24 : 22;
      // Don't steal caret movement inside a visually wrapped input. At its
      // extreme caret positions the arrow can always leave the block.
      const logicalLines = text.split(/\r\n|\r|\n/).length;
      if (visualHeight > lineHeight * logicalLines + 1
        && (direction < 0 ? selection.start > 0 : selection.start < text.length)) return false;
    }
    const column = before.length - Math.max(before.lastIndexOf("\n"), before.lastIndexOf("\r")) - 1;
    const targetText = blockText(target);
    const targetLines = targetText.split(/\r\n|\r|\n/);
    const edge = direction < 0 ? targetLines[targetLines.length - 1] : targetLines[0];
    requestFocus(target.key, (direction < 0 ? targetText.length - edge.length : 0) + Math.min(column, edge.length));
    return true;
  }

  function chooseFormat(format: Format) {
    const blocks = currentBlocks.current;
    const index = blocks.findIndex((block) => block.key === activeBlock.current && !isHiddenBlock(block));
    const block = blocks[index];
    const text = block && block.kind !== "image" ? block.text : "";
    const key = block && block.kind !== "image" ? block.key : nextKey();
    const selection = blockSelection(key);
    if (format.kind === "code" && block && block.kind !== "code" && block.kind !== "image" && block.kind !== "divider" && selection && selection.start < selection.end) {
      const inline = formatInlineCode(text, selection);
      requestFocus(key, inline.selection);
      replaceBlock(key, { ...block, text: inline.text });
      return;
    }

    const ending = block?.ending ?? "";
    const target = block?.kind === format.kind ? "plain" : format.kind;
    const makeBlock = (lineKey: number, line: string, lineEnding: LineEnding): MemoBlock => {
      if (target === "code") return codeBlock(lineKey, line, lineEnding);
      if (target === "plain") return plainBlock(lineKey, line, lineEnding);
      const indent = block && "indent" in block ? block.indent ?? 0 : 0;
      if (target === "list" || target === "task") {
        return { key: lineKey, text: line, ending: lineEnding, kind: target, indent, prefix: "  ".repeat(indent) + format.prefix };
      }
      return { key: lineKey, text: line, ending: lineEnding, kind: target, prefix: format.prefix };
    };
    if (!block || block.kind === "image") {
      const inserted = makeBlock(key, "", "");
      const emptyDoc = blocks.length === 1 && blocks[0].kind === "plain" && !blocks[0].text && !blocks[0].ending;
      requestFocus(key, 0);
      changeBlocks(emptyDoc ? [inserted] : insertAfter(blocks, block ? index : blocks.length - 1, inserted));
      return;
    }

    const lines = target === "code" ? [text] : text.split(/\r\n|\r|\n/);
    const next = lines.map((line, i) => makeBlock(i === 0 ? key : nextKey(), line, i === lines.length - 1 ? ending : preferredEnding(blocks)));
    requestFocus(key, lines.length === 1 ? selection ?? text.length : next[0].text.length);
    changeBlocks([...blocks.slice(0, index), ...next, ...blocks.slice(index + 1)]);
  }

  function removeImage(key: number) {
    const blocks = currentBlocks.current;
    const index = blocks.findIndex((block) => block.key === key);
    if (index < 0) return;
    const next = blocks.length === 1 ? [plainBlock(nextKey())] : removeAt(blocks, index);
    const focus = index > 0 ? next[index - 1] : next[0];
    requestFocus(focus.key, index > 0 ? blockText(focus).length : 0);
    changeBlocks(next);
  }

  function addImages(images: { file: File; mimeType: string }[], anchor: number | null) {
    const saveImage = callbacks.current.onSaveImage;
    if (!saveImage || disabled || !images.length) return;
    pendingImages.current = pendingImages.current.then(async () => {
      let key = anchor;
      for (const { file, mimeType } of images) {
        try {
          const { data, dataUrl, mimeType: preparedMime } = await prepareImage(file, mimeType);
          const alt = file.name.replace(/\.[^.]+$/, "").replace(/[\r\n]/g, " ").trim() || "图片";
          const { relativePath } = await saveImage({ docId: doc.id, data, mimeType: preparedMime, alt });
          cacheImage(relativePath, dataUrl);
          const blocks = inSource.current ? parseMemoMarkdown(draft.current, nextKey) : currentBlocks.current;
          const index = blocks.findIndex((block) => block.key === key);
          const image = imageBlock(nextKey(), relativePath, alt);
          const emptyDoc = index < 0 && blocks.length === 1 && blocks[0].kind === "plain" && !blocks[0].text && !blocks[0].ending;
          changeBlocks(emptyDoc ? [image] : insertAfter(blocks, index < 0 ? blocks.length - 1 : index, image));
          key = image.key;
          await flush().catch(() => {});
        } catch (error) {
          if (mounted.current) callbacks.current.onError(errorMessage(error, "无法插入备忘图片"));
        }
      }
    });
  }

  const sourceInputRef = useRef<TextInput | null>(null);
  const webHandlers = useRef({ addImages, backspace, indentBlock, moveFocus, changeContent });
  useLayoutEffect(() => {
    webHandlers.current = { addImages, backspace, indentBlock, moveFocus, changeContent };
  });

  useEffect(() => {
    if (!onWeb || disabled) return;
    const view = editorView.current as unknown as WebView | null;
    if (!view?.addEventListener) return;
    const onKeyDown = (value: unknown) => {
      const event = value as WebKeyEvent;
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;

      if (source) {
        if (event.key !== "Tab") return;
        const srcInput = sourceInputRef.current as unknown as WebInput | null;
        if (!srcInput || srcInput !== event.target) return;
        const start = typeof srcInput.selectionStart === "number" ? srcInput.selectionStart : draft.current.length;
        const end = typeof srcInput.selectionEnd === "number" ? srcInput.selectionEnd : start;
        const result = applySourceTabIndent(draft.current, { start, end }, Boolean(event.shiftKey));
        event.preventDefault();
        event.stopPropagation();
        if (result.text !== draft.current) {
          webHandlers.current.changeContent(result.text);
        }
        requestAnimationFrame(() => {
          srcInput.setSelectionRange?.(result.selection.start, result.selection.end);
        });
        return;
      }

      const key = editingBlock.current;
      const input = key === null ? undefined : inputs.current.get(key);
      if (key === null || !input || input !== event.target) return;

      if (event.key === "Tab") {
        const handled = webHandlers.current.indentBlock(key, event.shiftKey ? -1 : 1);
        if (!handled) return;
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (event.shiftKey) return;
      const handled = event.key === "Backspace" ? webHandlers.current.backspace(key)
        : event.key === "ArrowUp" || event.key === "ArrowDown"
          ? webHandlers.current.moveFocus(key, event.key === "ArrowUp" ? -1 : 1, (input as unknown as WebInput).clientHeight)
          : false;
      if (!handled) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const onPaste = (value: unknown) => {
      if (source) return;
      const event = value as WebEvent & { clipboardData?: ClipboardTransfer };
      const images = clipboardImages(event.clipboardData);
      if (!images.length) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      webHandlers.current.addImages(images, activeBlock.current);
    };
    // RNW overwrites TextInput's onKeyDown with its own onKeyPress adapter.
    // Intercept block-boundary navigation and Tab indent before the browser handles the key.
    view.addEventListener("keydown", onKeyDown, true);
    if (!memoryMode) view.addEventListener("paste", onPaste, true);
    return () => {
      view.removeEventListener("keydown", onKeyDown, true);
      if (!memoryMode) view.removeEventListener("paste", onPaste, true);
    };
  }, [disabled, memoryMode, source]);

  function addTask() {
    const blocks = currentBlocks.current;
    const next = [...blocks];
    const tail = next[next.length - 1];
    if (tail.kind === "plain" && !tail.text) next.pop();
    else if (!tail.ending) {
      next[next.length - 1] = { ...tail, ending: preferredEnding(blocks) };
    }
    const task = applyBlockShortcut(plainBlock(nextKey()), "- [ ] ");
    requestFocus(task.key, 0);
    changeBlocks([...next, task]);
  }

  async function promote(block: MemoBlock) {
    if (!memo?.onPromote || promoting.has(block.key)) return;
    setPromoting((previous) => new Set([...previous, block.key]));
    try {
      if (!(await flush().then(() => true, () => false)) || !mounted.current) return;
      await memo.onPromote(block.text.trim());
    } catch (error) {
      if (mounted.current) onError(errorMessage(error, "无法迁入今日待办"));
    } finally {
      if (mounted.current) {
        setPromoting((previous) => {
          const next = new Set(previous);
          next.delete(block.key);
          return next;
        });
      }
    }
  }

  async function deleteDoc() {
    if (!memo?.onDelete) return;
    setDeleting(true);
    try {
      if (await flushPending().then(() => true, () => false)) await memo.onDelete();
    } catch (error) {
      if (mounted.current) onError(errorMessage(error, "随记删除失败"));
    } finally {
      if (mounted.current) setDeleting(false);
    }
  }

  const activeKind = blocks.find((block) => block.key === activeBlockId)?.kind;

  function bindInput(key: number, node: TextInput | null) {
    if (node) inputs.current.set(key, node);
    else inputs.current.delete(key);
  }

  function nativeBlockKey(event: TextInputKeyPressEvent, key: number) {
    const keyboard = event.nativeEvent as typeof event.nativeEvent & { isComposing?: boolean; keyCode?: number };
    if (disabled || onWeb || event.isDefaultPrevented?.() || keyboard.isComposing || keyboard.keyCode === 229) return;
    const handled = keyboard.key === "Backspace" ? backspace(key)
      : keyboard.key === "ArrowUp" || keyboard.key === "ArrowDown"
        ? moveFocus(key, keyboard.key === "ArrowUp" ? -1 : 1)
        : false;
    if (handled) event.preventDefault();
  }

  return (
    <View ref={editorView} testID="memo-wysiwyg-editor" {...(onWeb && !source ? { dataSet: { memoRichEditor: "true" } } : {})} style={[styles.editor, { backgroundColor: colors.surface0 }]}>
      <View testID="memo-editor-toolbar" style={[styles.toolbar, { borderBottomColor: colors.border }]}>
        {memo?.onBack && <>
          <ToolbarButton icon="ArrowLeft" fallback="←" label="返回列表" colors={colors} onPress={memo.onBack} disabled={disabled} />
          <View style={[styles.toolbarDivider, { backgroundColor: colors.border }]} />
        </>}
        {source ? <View style={styles.status} /> : (
          <ScrollView
            testID="memo-format-toolbar"
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="always"
            style={[styles.formatScroll, formatScrollWebStyle]}
            contentContainerStyle={styles.formatToolbar}
          >
            {formats.map((format) => (
              <ToolbarButton
                key={format.kind}
                icon={format.icon}
                fallback={format.fallback}
                label={format.label}
                colors={colors}
                active={activeKind === format.kind}
                preserveFocus
                disabled={disabled}
                onPress={() => chooseFormat(format)}
              />
            ))}
            {memo && <ToolbarButton
              icon="Image"
              fallback="▧"
              label="插入图片（支持 ⌘V 粘贴）"
              colors={colors}
              active={activeKind === "image"}
              preserveFocus
              disabled={disabled || !onWeb}
              onPress={() => {
                fileAnchor.current = activeBlock.current;
                fileInput.current?.click();
              }}
            />}
            {memo && onWeb && React.createElement("input", {
              ref: (node: FileInput | null) => { fileInput.current = node; },
              type: "file",
              accept: "image/*",
              multiple: true,
              hidden: true,
              onChange: (event: { currentTarget: FileInput }) => {
                const input = event.currentTarget;
                const images = Array.from(input.files ?? []).map((file) => ({ file, mimeType: imageMime(file) }));
                input.value = "";
                addImages(images, fileAnchor.current);
              },
            })}
          </ScrollView>
        )}
        <View style={styles.toolbarActions}>
          {memo && saveState === "saving" && (
            <Text accessibilityLiveRegion="polite" numberOfLines={1} style={[styles.saveStatus, { color: colors.foregroundMuted }]}>保存中…</Text>
          )}
          <ToolbarButton
            icon={source ? "Eye" : "FileCode"}
            fallback={source ? "◉" : "{ }"}
            label={source ? "所见即所得" : "源码"}
            colors={colors}
            active={source}
            disabled={disabled}
            onPress={() => {
              if (source) {
                currentBlocks.current = parseDocument(draft.current);
                setBlocks(currentBlocks.current);
              }
              focusRequest.current = null;
              selections.current.clear();
              activate(null);
              setEditing(null);
              inSource.current = !source;
              setSource(!source);
            }}
          />
          {memo?.onDelete && <ToolbarButton
            icon="Trash2"
            fallback="×"
            label="删除"
            colors={colors}
            disabled={disabled}
            onPress={() => setConfirmDelete(!confirmDelete)}
          />}
        </View>
      </View>
      {confirmDelete && memo?.onDelete && (
        <View style={[styles.confirm, { backgroundColor: colors.surface1 }]}>
          <Text style={[styles.status, styles.label, { color: colors.foreground }]}>确定删除这篇随记？此操作不可撤销。</Text>
          <EditorButton label="取消" color={colors.foregroundMuted} disabled={deleting} onPress={() => setConfirmDelete(false)} />
          <EditorButton label="确认删除" color={colors.statusDanger} disabled={deleting} onPress={() => void deleteDoc()} />
        </View>
      )}
      {source ? (
        <TextInput
          ref={sourceInputRef}
          accessibilityLabel="Markdown 源码"
          testID="memo-markdown-source"
          {...monoWebProps}
          multiline
          editable={!disabled}
          value={content}
          onChangeText={changeContent}
          autoCapitalize="none"
          autoCorrect={false}
          underlineColorAndroid="transparent"
          style={[styles.source, inputWebStyle, { color: colors.foreground }]}
        />
      ) : (
        <ScrollView style={styles.body} contentContainerStyle={styles.document} keyboardShouldPersistTaps="handled">
          {blocks.map((block) => isHiddenBlock(block) ? null : block.kind === "image" ? memo && (
            <MemoImage
              key={block.key}
              block={block}
              colors={colors}
              disabled={disabled}
              editing={editingBlockId === block.key}
              inputRef={(node) => bindInput(block.key, node)}
              onActivate={() => activate(block.key)}
              onEdit={() => startEditing(block)}
              onBlur={() => finishEditing(block.key)}
              onSelection={(selection) => selections.current.set(block.key, selection)}
              onCaption={(value) => changeBlock(block.key, value)}
              onReadImage={memo.onReadImage}
              onPreviewImage={memo.onPreviewImage}
              onRemove={() => removeImage(block.key)}
            />
          ) : (
            <MemoLine
              key={block.key}
              block={block}
              colors={colors}
              disabled={disabled}
              editing={editingBlockId === block.key}
              inToday={today.has(normalizeMemoTask(block.text))}
              promoting={promoting.has(block.key)}
              inputRef={(node) => bindInput(block.key, node)}
              onChange={(value) => changeBlock(block.key, value)}
              onActivate={() => activate(block.key)}
              onEdit={() => startEditing(block)}
              onBlur={() => finishEditing(block.key)}
              onSelection={(selection) => selections.current.set(block.key, selection)}
              onKeyPress={(event) => nativeBlockKey(event, block.key)}
              onToggle={() => {
                activate(block.key);
                replaceBlock(block.key, setChecked(block, !isChecked(block)));
              }}
              onPromote={memo?.onPromote ? () => void promote(block) : undefined}
            />
          ))}
          {memo && <View style={styles.addTask}>
            <EditorButton label="+ 添加任务" color={colors.foregroundMuted} disabled={disabled} onPress={addTask} />
          </View>}
        </ScrollView>
      )}
      {saveState === "error" && (
        <View style={styles.saveError}>
          <EditorButton label="保存失败 · 重试" color={colors.statusDanger} disabled={disabled} onPress={() => {
            setSaveState("saving");
            void flush().catch(() => {});
          }} />
        </View>
      )}
      {saveState === "conflict" && (
        <View style={styles.saveError}>
          {onOpenCopy && props.onSaveCopy
            ? <EditorButton label={memoryMode ? "记忆已变更 · 另存草稿" : "原备忘已变更 · 另存草稿"} color={colors.statusDanger} disabled={disabled} onPress={recover} />
            : <Text style={[styles.label, { color: colors.statusDanger }]}>原文件已变更，当前草稿未覆盖原文。</Text>}
        </View>
      )}
    </View>
  );
});

export const MemoWysiwygEditor = forwardRef<MemoEditorHandle, MemoEditorProps>(function MemoWysiwygEditor(props, ref) {
  return <MemoEditor key={props.doc.id} {...props} ref={ref} />;
});

type MemoLineProps = {
  block: MemoBlock;
  colors: PluginTheme["colors"];
  disabled: boolean;
  editing: boolean;
  inToday: boolean;
  promoting: boolean;
  inputRef: (input: TextInput | null) => void;
  onChange: (value: string) => void;
  onActivate: () => void;
  onEdit: () => void;
  onBlur: () => void;
  onSelection: (selection: Selection) => void;
  onKeyPress: (event: TextInputKeyPressEvent) => void;
  onToggle: () => void;
  onPromote?: () => void;
};

function InlineMarkdownText({ text, literal, checked, colors, style }: {
  text: string;
  literal?: boolean;
  checked?: boolean;
  colors: PluginTheme["colors"];
  style: StyleProp<TextStyle>;
}) {
  function render(tokens: InlineToken[], withinLink = false): React.ReactNode {
    return tokens.map((token, index) => {
      const children = "children" in token ? token.children : undefined;
      switch (token.type) {
        case "text": return <React.Fragment key={index}>{token.text}</React.Fragment>;
        case "bold": return <Text key={index} style={styles.inlineBold}>{children ? render(children, withinLink) : token.text}</Text>;
        case "italic": return <Text key={index} style={styles.inlineItalic}>{children ? render(children, withinLink) : token.text}</Text>;
        case "strike": return <Text key={index} style={styles.strike}>{children ? render(children, withinLink) : token.text}</Text>;
        case "code": return <Text key={index} {...monoWebProps} style={[styles.inlineCode, { backgroundColor: colors.surface2 }]}>{token.text}</Text>;
        case "link": {
          const { label, url } = token;
          const safe = !withinLink && /^https?:\/\//i.test(url);
          return (
            <Text
              key={index}
              accessibilityRole={safe ? "link" : undefined}
              {...(safe && onWeb ? { href: url, hrefAttrs: { target: "_blank", rel: "noopener noreferrer" } } : {})}
              onPress={safe ? (event) => {
                event.stopPropagation();
                if (!onWeb) void Linking.openURL(url).catch(() => {});
              } : undefined}
              style={[
                safe && (checked ? styles.checkedLink : styles.inlineLink),
                safe && { color: colors.accent },
              ]}
            >
              {children ? render(children, true) : label}
            </Text>
          );
        }
      }
    });
  }
  return <Text style={style}>{literal ? text : render(parseInlineMarkdown(text))}</Text>;
}

function MemoLine({ block, colors, disabled, editing, inToday, promoting, inputRef, onChange, onActivate, onEdit, onBlur, onSelection, onKeyPress, onToggle, onPromote }: MemoLineProps) {
  const [hovered, setHovered] = useState(false);
  const [actionFocused, setActionFocused] = useState(false);
  const [nativeHeight, setNativeHeight] = useState(0);
  const hasHover = onWeb;
  const checked = isChecked(block);
  const task = block.kind === "task";
  const divider = block.kind === "divider";
  const indent = "indent" in block ? block.indent ?? 0 : 0;
  const headingStyle = block.kind === "h1" ? styles.h1 : block.kind === "h2" ? styles.h2 : block.kind === "h3" ? styles.h3 : undefined;
  const actionVisible = !hasHover || hovered || actionFocused || promoting;
  const blockStyle = [
    styles.blockText,
    headingStyle,
    block.kind === "code" && styles.monospace,
    { color: checked || block.kind === "quote" ? colors.foregroundMuted : colors.foreground },
    checked && styles.checkedText,
  ];
  return (
    <View
      {...(hasHover ? { onMouseEnter: () => setHovered(true), onMouseLeave: () => setHovered(false) } : {})}
      testID={task ? "memo-task-line" : undefined}
      {...(onWeb ? { dataSet: { memoBlockKind: block.kind, memoBlockEditing: String(editing), ...(block.kind === "code" ? { pmono: "true" } : {}) } } : {})}
      style={[
        styles.line,
        headingStyle && styles.headingLine,
        block.kind === "quote" && [styles.quote, { borderLeftColor: colors.border }],
        block.kind === "code" && [styles.codeLine, { backgroundColor: colors.surface1 }],
        indent > 0 && { paddingLeft: indent * 20 },
      ]}
    >
      {task && (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel={block.text.trim() || "空白任务"}
          accessibilityState={{ checked, disabled }}
          aria-checked={checked}
          disabled={disabled}
          onPress={onToggle}
          onFocus={onActivate}
          hitSlop={4}
          style={[styles.checkbox, {
            borderColor: checked ? colors.statusSuccess : colors.foregroundMuted,
            backgroundColor: checked ? colors.statusSuccess : "transparent",
          }]}
        >
          {checked && <Text style={[styles.tick, { color: colors.surface0 }]}>✓</Text>}
        </Pressable>
      )}
      {block.kind === "list" && (
        <Text onPress={disabled ? undefined : onEdit} style={[styles.bullet, { color: colors.foregroundMuted }]}>
          {["•", "◦", "▪"][indent % 3]}
        </Text>
      )}
      {block.kind === "ordered" && <Text onPress={disabled ? undefined : onEdit} style={[styles.ordered, { color: colors.foregroundMuted }]}>{block.order}.</Text>}
      <View style={styles.lineBody}>
        {editing ? (
          <TextInput
            ref={inputRef}
            testID="memo-block-input"
            accessibilityLabel={divider ? "编辑分割线" : task ? "任务文本" : block.kind === "list" || block.kind === "ordered" ? "列表文本" : headingStyle ? "标题文本" : block.kind === "quote" ? "引用文本" : block.kind === "code" ? "代码文本" : "正文"}
            autoFocus
            multiline
            {...(onWeb ? { rows: 1 } : {})}
            scrollEnabled={false}
            value={blockText(block)}
            editable={!disabled}
            autoCapitalize={block.kind === "code" ? "none" : undefined}
            autoCorrect={block.kind === "code" ? false : undefined}
            underlineColorAndroid="transparent"
            onChangeText={onChange}
            onContentSizeChange={onWeb ? undefined : (event) => setNativeHeight(Math.ceil(event.nativeEvent.contentSize.height))}
            onFocus={onActivate}
            onBlur={onBlur}
            onSelectionChange={(event) => onSelection(event.nativeEvent.selection)}
            onKeyPress={onKeyPress}
            style={[
              blockStyle,
              styles.input,
              inputWebStyle,
              blockWebStyle,
              !onWeb && nativeHeight > 0 && { height: nativeHeight },
            ]}
          />
        ) : (
          <Pressable
            testID="memo-block-preview"
            accessibilityLabel={divider ? "分割线" : !block.text ? "空白行" : undefined}
            accessibilityRole={divider ? "button" : undefined}
            disabled={disabled}
            onPress={onEdit}
          >
            <InlineMarkdownText text={block.text} literal={block.kind === "code" || block.kind === "literal"} checked={checked} colors={colors} style={blockStyle} />
          </Pressable>
        )}
        {divider && !editing && <View pointerEvents="none" style={[styles.dividerRule, { backgroundColor: colors.border }]} />}
      </View>
      {onPromote && task && !checked && (inToday ? (
        <Text style={[styles.action, styles.label, { color: colors.foregroundMuted }]}>已在今日</Text>
      ) : block.text.trim() ? (
        <View pointerEvents={actionVisible ? "auto" : "none"} style={[styles.action, !actionVisible && styles.invisible]}>
          <EditorButton
            label={promoting ? "迁入中…" : "→ 今日"}
            color={colors.statusSuccess}
            disabled={disabled || promoting}
            onPress={onPromote}
            onFocusChange={(focused) => {
              setActionFocused(focused);
              if (focused) onActivate();
            }}
          />
        </View>
      ) : null)}
    </View>
  );
}

type ImageBlock = Extract<MemoBlock, { kind: "image" }>;

function MemoImage({ block, colors, disabled, editing, inputRef, onActivate, onEdit, onBlur, onSelection, onCaption, onReadImage, onPreviewImage, onRemove }: {
  block: ImageBlock;
  colors: PluginTheme["colors"];
  disabled: boolean;
  editing: boolean;
  inputRef: (input: TextInput | null) => void;
  onActivate: () => void;
  onEdit: () => void;
  onBlur: () => void;
  onSelection: (selection: Selection) => void;
  onCaption: (value: string) => void;
  onReadImage: MemoSpecificProps["onReadImage"];
  onPreviewImage: MemoSpecificProps["onPreviewImage"];
  onRemove: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [removeFocused, setRemoveFocused] = useState(false);
  const [resolved, setResolved] = useState<{ src: string; url: string | null } | null>(null);
  const local = block.src.startsWith("assets/");
  const direct = /^(?:https?:\/\/|data:image\/)/i.test(block.src);
  const cached = local ? imageCache.get(block.src) : undefined;
  const url = direct ? block.src : cached ?? (resolved?.src === block.src ? resolved.url : null);
  const isLoading = local && !url && resolved?.src !== block.src;

  useEffect(() => {
    const src = block.src;
    if (!local || imageCache.has(src)) return;
    let live = true;
    void onReadImage(src).then((result) => {
      if (!live) return;
      if (result) cacheImage(src, result.dataUrl);
      setResolved({ src, url: result?.dataUrl ?? null });
    }, () => {
      if (live) setResolved({ src, url: null });
    });
    return () => { live = false; };
  }, [block.src, local, onReadImage]);

  const removeVisible = !onWeb || hovered || removeFocused;
  return (
    <View
      testID="memo-image-block"
      {...(onWeb ? { onMouseEnter: () => setHovered(true), onMouseLeave: () => setHovered(false), dataSet: { memoBlockKind: "image" } } : {})}
      style={[styles.imageCard, { borderColor: colors.border, backgroundColor: colors.surface1 }]}
    >
      {url ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={block.alt ? `预览图片：${block.alt}` : "预览图片"}
          onFocus={onActivate}
          onPress={() => { onActivate(); onPreviewImage(url, block.alt); }}
          style={styles.imagePreview}
        >
          {onWeb ? React.createElement("img", {
            src: url, alt: block.alt,
            style: { display: "block", maxWidth: "100%", maxHeight: 280, width: "auto", height: "auto", borderRadius: 5 },
          }) : <Image accessibilityLabel={block.alt} source={{ uri: url }} resizeMode="contain" style={styles.nativeImage} />}
        </Pressable>
      ) : (
        <Text style={[styles.imagePlaceholder, styles.label, { color: colors.foregroundMuted }]}>
          {isLoading ? "正在加载图片…" : "图片无法预览"}
        </Text>
      )}
      <View pointerEvents={removeVisible ? "auto" : "none"} style={[styles.removeImage, !removeVisible && styles.invisible]}>
        <EditorButton label="×" accessibilityLabel="删除图片" color={colors.foreground} active activeColor={colors.surface2} disabled={disabled} onFocusChange={(focused) => {
          setRemoveFocused(focused);
          if (focused) onActivate();
        }} onPress={onRemove} />
      </View>
      {editing ? (
        <TextInput
          ref={inputRef}
          autoFocus
          accessibilityLabel="图片说明"
          editable={!disabled}
          value={block.alt}
          placeholder="添加图片说明…"
          placeholderTextColor={colors.foregroundMuted}
          underlineColorAndroid="transparent"
          onFocus={onActivate}
          onBlur={onBlur}
          onSelectionChange={(event) => onSelection(event.nativeEvent.selection)}
          onChangeText={onCaption}
          style={[styles.caption, inputWebStyle, { color: colors.foregroundMuted }]}
        />
      ) : (
        <Pressable accessibilityLabel="编辑图片说明" disabled={disabled} onPress={onEdit}>
          <InlineMarkdownText text={block.alt || "添加图片说明…"} colors={colors} style={[styles.caption, { color: colors.foregroundMuted }]} />
        </Pressable>
      )}
    </View>
  );
}

function ToolbarButton({ icon, fallback, label, colors, active, preserveFocus, disabled, onPress }: {
  icon: string;
  fallback: string;
  label: string;
  colors: PluginTheme["colors"];
  active?: boolean;
  preserveFocus?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const color = active ? colors.foreground : colors.foregroundMuted;
  // React Native Web filters out the title prop. Set it on the web host node.
  const setWebTitle = useCallback((node: View | null) => {
    (node as unknown as { setAttribute?: (name: string, value: string) => void } | null)?.setAttribute?.("title", label);
  }, [label]);
  return (
    <Pressable
      ref={onWeb ? setWebTitle : undefined}
      accessibilityRole="button"
      accessibilityLabel={label}
      {...(onWeb && active !== undefined ? { "aria-pressed": active } : {})}
      {...(onWeb && preserveFocus ? { onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault() } : {})}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.toolbarButton, active && { backgroundColor: colors.surface2 }, (pressed || disabled) && styles.dimmed]}
    >
      {PluginUi.Icon ? (
        <PluginUi.Icon name={icon} size={14} color={color} />
      ) : (
        <Text style={[styles.toolbarFallback, { color }]}>{fallback}</Text>
      )}
    </Pressable>
  );
}

function EditorButton({ label, accessibilityLabel, color, active, activeColor, disabled, onPress, onFocusChange }: {
  label: string;
  accessibilityLabel?: string;
  color: string;
  active?: boolean;
  activeColor?: string;
  disabled?: boolean;
  onPress: () => void;
  onFocusChange?: (focused: boolean) => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onPress={onPress}
      onFocus={onFocusChange ? () => onFocusChange(true) : undefined}
      onBlur={onFocusChange ? () => onFocusChange(false) : undefined}
      style={({ pressed }) => [styles.button, active && { backgroundColor: activeColor }, (pressed || disabled) && styles.dimmed]}
    >
      <Text style={[styles.label, { color }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  editor: { flex: 1, minHeight: 0, minWidth: 0 },
  toolbar: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, height: 40, flexShrink: 0, borderBottomWidth: StyleSheet.hairlineWidth },
  toolbarDivider: { width: 1, height: 14, flexShrink: 0 },
  toolbarButton: { width: 26, height: 26, flexShrink: 0, alignItems: "center", justifyContent: "center", borderRadius: 4 },
  toolbarFallback: { fontSize: 14, lineHeight: 16 },
  formatScroll: { flex: 1, minWidth: 0, alignSelf: "stretch" },
  formatToolbar: { flexDirection: "row", alignItems: "center", gap: 2 },
  toolbarActions: { flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 },
  saveStatus: { fontSize: 11, lineHeight: 16, marginRight: 4 },
  saveError: { alignSelf: "flex-start", marginHorizontal: 10, marginBottom: 4 },
  status: { flex: 1, minWidth: 0 },
  confirm: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingVertical: 6, gap: 4 },
  button: { paddingHorizontal: 6, paddingVertical: 5, borderRadius: 4 },
  label: { fontSize: 12, lineHeight: 16 },
  dimmed: { opacity: 0.55 },
  body: { flex: 1, minHeight: 0 },
  document: { paddingHorizontal: 18, paddingTop: 14, paddingBottom: 24 },
  line: { flexDirection: "row", alignItems: "flex-start", minHeight: 22, columnGap: 8, marginVertical: 1 },
  headingLine: { marginTop: 4, marginBottom: 3 },
  lineBody: { flex: 1, minWidth: 0 },
  blockText: { minHeight: 22, fontSize: 14, lineHeight: 22, padding: 0, margin: 0, includeFontPadding: false },
  input: { backgroundColor: "transparent", textAlignVertical: "top" },
  h1: { fontSize: 25, lineHeight: 34, minHeight: 34, fontWeight: "700" },
  h2: { fontSize: 19, lineHeight: 28, minHeight: 28, fontWeight: "700" },
  h3: { fontSize: 16, lineHeight: 24, minHeight: 24, fontWeight: "600" },
  quote: { borderLeftWidth: 2, paddingLeft: 10 },
  codeLine: { paddingHorizontal: 8, paddingVertical: 5, borderRadius: 4 },
  monospace: { fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }), fontSize: 13 },
  inlineCode: { fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }), borderRadius: 3 },
  inlineBold: { fontWeight: "700" },
  inlineItalic: { fontStyle: "italic" },
  strike: { textDecorationLine: "line-through" },
  inlineLink: { textDecorationLine: "underline" },
  checkedLink: { textDecorationLine: "underline line-through" },
  bullet: { width: 14, lineHeight: 22, textAlign: "center" },
  ordered: { minWidth: 18, lineHeight: 22, textAlign: "right", fontVariant: ["tabular-nums"] },
  dividerRule: { position: "absolute", top: 11, left: 0, right: 0, height: StyleSheet.hairlineWidth },
  checkbox: { width: 14, height: 14, marginTop: 4, borderRadius: 4, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  tick: { fontSize: 10, lineHeight: 12, fontWeight: "700" },
  checkedText: { textDecorationLine: "line-through", opacity: 0.7 },
  action: { minWidth: 58, alignItems: "flex-end", textAlign: "right", alignSelf: "center" },
  invisible: { opacity: 0 },
  imageCard: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, overflow: "hidden", padding: 6, marginVertical: 6 },
  imagePreview: { alignItems: "center", justifyContent: "center", borderRadius: 5, minHeight: 30 },
  imagePlaceholder: { padding: 16, textAlign: "center" },
  nativeImage: { width: "100%", height: 200, borderRadius: 5 },
  removeImage: { position: "absolute", top: 8, right: 8, zIndex: 1 },
  caption: { alignSelf: "stretch", minWidth: 0, borderWidth: 0, paddingHorizontal: 4, paddingVertical: 3, marginTop: 4, fontSize: 12, lineHeight: 16, textAlign: "center", backgroundColor: "transparent" },
  addTask: { alignSelf: "flex-start", marginTop: 8, marginLeft: -6 },
  source: { flex: 1, minHeight: 0, fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }), fontSize: 13, lineHeight: 21, paddingHorizontal: 18, paddingVertical: 14, backgroundColor: "transparent", textAlignVertical: "top" },
});
