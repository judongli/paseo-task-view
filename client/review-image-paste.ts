import { useLayoutEffect, useRef, useState } from "react";
import type { View } from "react-native";
import {
  MAX_REVIEW_IMAGE_BYTES,
  MAX_REVIEW_IMAGES,
  MAX_REVIEW_TOTAL_BYTES,
  type ReviewImage,
} from "../shared/plan-contracts";

type Image = ReviewImage & { id: string };
type PasteFile = Blob & { name?: string };
type Clipboard = {
  items?: ArrayLike<{ kind: string; type?: string; getAsFile?(): PasteFile | null }>;
  files?: ArrayLike<PasteFile>;
};
type PasteEvent = {
  target?: unknown;
  defaultPrevented?: boolean;
  clipboardData?: Clipboard | null;
  preventDefault(): void;
};
type Area = { contains(node: unknown): boolean };
const browser = globalThis as unknown as {
  document?: { activeElement?: unknown; body?: unknown };
  addEventListener?(name: string, handler: (event: PasteEvent) => void, capture: boolean): void;
  removeEventListener?(name: string, handler: (event: PasteEvent) => void, capture: boolean): void;
};

export function isReviewPasteTarget(area: Area | null, target: unknown, doc = browser.document) {
  if (!area?.contains) return false;
  // Some hosts dispatch paste on the window or document instead of the textarea.
  if (!target || target === browser || target === doc || target === doc?.body) {
    return Boolean(doc?.activeElement && area.contains(doc.activeElement));
  }
  return area.contains(target);
}

function imageType(file: PasteFile, hint?: string): ReviewImage["mimeType"] | null {
  const type = [file.type, hint].find((value) => value && value !== "application/octet-stream");
  const suffix = file.name?.split(".").at(-1)?.toLowerCase();
  switch (type?.toLowerCase() || (file.name?.includes(".") ? "image/" + suffix : "")) {
    case "image/png": return "image/png";
    case "image/jpg":
    case "image/jpeg": return "image/jpeg";
    case "image/webp": return "image/webp";
    case "image/gif": return "image/gif";
    default: return null;
  }
}

export function reviewPasteFiles(clipboard: Clipboard) {
  const files: { file: PasteFile; mimeType: ReviewImage["mimeType"] }[] = [];
  let unsupported = false;
  function add(file: PasteFile, hint?: string) {
    const mimeType = imageType(file, hint);
    if (mimeType) files.push({ file, mimeType });
    else if (/^image\//i.test(file.type || hint || "")) unsupported = true;
  }
  for (const item of Array.from(clipboard.items ?? [])) {
    if (item.kind !== "file") continue;
    let file;
    try {
      file = item.getAsFile?.();
    } catch {
      continue;
    }
    if (file) add(file, item.type);
  }
  // Browsers commonly expose the same files through both collections.
  if (!files.length) for (const file of Array.from(clipboard.files ?? [])) add(file);
  return { files, unsupported };
}

type Snapshot = { images: Image[]; reading: boolean; error: string | null };
type Slot = { size: number; reader: FileReader } | { size: number; image: Image };

// Reserve slots before starting reads so rapid pastes share one budget and
// asynchronous completion preserves clipboard order.
export function createReviewPasteQueue(update: (state: Snapshot) => void, makeReader = () => new FileReader()) {
  const slots = new Map<string, Slot>();
  let sequence = 0;
  let error: string | null = null;

  function publish() {
    const images: Image[] = [];
    for (const slot of slots.values()) if ("image" in slot) images.push(slot.image);
    update({ images, reading: images.length < slots.size, error });
  }

  function remove(id: string) {
    const slot = slots.get(id);
    slots.delete(id);
    if (slot && "reader" in slot) slot.reader.abort();
  }

  function paste(clipboard: Clipboard) {
    const { files, unsupported } = reviewPasteFiles(clipboard);
    if (!files.length && !unsupported) return false;
    error = unsupported ? "仅支持 PNG、JPEG、WebP 和 GIF 图片。" : null;
    for (const { file, mimeType } of files) {
      if (slots.size >= MAX_REVIEW_IMAGES) {
        error = `最多可附 ${MAX_REVIEW_IMAGES} 张图片。`;
        break;
      }
      if (!file.size || file.size > MAX_REVIEW_IMAGE_BYTES) {
        error = `图片不能为空，单张不能超过 ${MAX_REVIEW_IMAGE_BYTES / 1024 / 1024} MB。`;
        continue;
      }
      const used = Array.from(slots.values()).reduce((sum, slot) => sum + slot.size, 0);
      if (used + file.size > MAX_REVIEW_TOTAL_BYTES) {
        error = `图片总大小不能超过 ${MAX_REVIEW_TOTAL_BYTES / 1024 / 1024} MB。`;
        continue;
      }
      const id = String(++sequence);
      const reader = makeReader();
      slots.set(id, { reader, size: file.size });
      const finish = (data?: string) => {
        const slot = slots.get(id);
        if (!slot || !("reader" in slot)) return;
        if (data) slots.set(id, { size: file.size, image: { id, mimeType, data } });
        else {
          slots.delete(id);
          error = "读取剪贴板图片失败，请重新粘贴。";
        }
        publish();
      };
      reader.onload = () => finish(typeof reader.result === "string" ? reader.result.split(",", 2)[1] : undefined);
      reader.onerror = reader.onabort = () => finish();
      try {
        reader.readAsDataURL(file);
      } catch {
        finish();
      }
    }
    publish();
    return true;
  }

  return {
    paste,
    publish,
    remove(id: string) { remove(id); error = null; publish(); },
    clear() { for (const id of slots.keys()) remove(id); error = null; publish(); },
    cancelReads() {
      for (const [id, slot] of slots) if ("reader" in slot) remove(id);
    },
  };
}

export function useReviewImagePaste(enabled: boolean) {
  const areaRef = useRef<View>(null);
  const [state, setState] = useState<Snapshot>({ images: [], reading: false, error: null });
  const [queue] = useState(() => createReviewPasteQueue(setState));
  // Busy state is shared across lanes. Only unmount or explicit discard cancels pending reads.
  useLayoutEffect(() => () => queue.cancelReads(), [queue]);
  useLayoutEffect(() => {
    if (!enabled || !browser.addEventListener || !browser.removeEventListener || typeof FileReader === "undefined") return;
    queue.publish();
    const onPaste = (event: PasteEvent) => {
      if (event.defaultPrevented || !event.clipboardData) return;
      if (!isReviewPasteTarget(areaRef.current as unknown as Area | null, event.target)) return;
      if (queue.paste(event.clipboardData)) event.preventDefault();
    };
    browser.addEventListener("paste", onPaste, true);
    return () => {
      browser.removeEventListener?.("paste", onPaste, true);
    };
  }, [enabled, queue]);
  return { areaRef, ...state, reading: enabled && state.reading, remove: queue.remove, clear: queue.clear };
}
