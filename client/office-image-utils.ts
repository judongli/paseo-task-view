export const OFFICE_IMAGE_ALLOWED_MIMES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;

export type OfficeImageMimeType = (typeof OFFICE_IMAGE_ALLOWED_MIMES)[number];
export type OfficeInputImageMimeType =
  | OfficeImageMimeType
  | "image/heic"
  | "image/heif";

export interface OfficeImageAttachment {
  data: string;
  mimeType: string;
}

export const OFFICE_IMAGE_MAX_COUNT = 6;
export const OFFICE_IMAGE_MAX_SINGLE_BYTES = 2 * 1024 * 1024; // 2 MiB
export const OFFICE_IMAGE_MAX_TOTAL_BYTES = 4 * 1024 * 1024; // 4 MiB
export const OFFICE_IMAGE_COMPRESS_THRESHOLD_BYTES = 512 * 1024; // 512 KiB
export const OFFICE_IMAGE_HTML_CHUNK_CHARS = 128 * 1024; // 128 KiB per postMessage chunk
export const OFFICE_IMAGE_FRAME_BUSY_TIMEOUT_MS = 20_000;
export const OFFICE_IMAGE_MAX_SINGLE_BASE64_CHARS =
  Math.ceil(OFFICE_IMAGE_MAX_SINGLE_BYTES / 3) * 4;
export const OFFICE_IMAGE_MAX_CHUNKS =
  Math.ceil(OFFICE_IMAGE_MAX_SINGLE_BASE64_CHARS / OFFICE_IMAGE_HTML_CHUNK_CHARS) + 2;

export const OFFICE_IMAGE_HEIC_DECODE_ERROR =
  "当前设备无法解码 HEIC/HEIF 图片，请改选 JPEG 或 PNG 格式。";
export const OFFICE_IMAGE_BRIDGE_TIMEOUT_ERROR =
  "图片处理超时或连接中断，请重新选择。";

const ALLOWED_MIME_SET = new Set<string>(OFFICE_IMAGE_ALLOWED_MIMES);
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export interface BlobLike {
  size: number;
  type?: string;
  name?: string;
}

export interface ClipboardItemLike {
  kind?: string;
  type?: string;
  getAsFile?: () => BlobLike | null;
}

export interface ClipboardLike {
  items?: ArrayLike<ClipboardItemLike> | null;
  files?: ArrayLike<BlobLike> | null;
}

export interface PasteEventLike {
  target?: unknown;
  defaultPrevented?: boolean;
  clipboardData?: ClipboardLike | null;
  preventDefault?: () => void;
}

export interface FileReaderLike {
  result: string | ArrayBuffer | null;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  readAsDataURL(blob: BlobLike): void;
  abort?: () => void;
}

export interface CanvasContextLike {
  drawImage(img: unknown, x: number, y: number, w: number, h: number): void;
}

export interface CanvasLike {
  width: number;
  height: number;
  getContext(kind: "2d"): CanvasContextLike | null;
  toDataURL(mime: string, quality?: number): string;
}

export interface ImageElementLike {
  onload: (() => void) | null;
  onerror: (() => void) | null;
  src: string;
  naturalWidth: number;
  naturalHeight: number;
}

export interface WebImageEnv {
  createCanvas?: () => CanvasLike | null;
  createImage?: () => ImageElementLike | null;
}

export function normalizeImageMimeType(
  mime?: string | null,
  fileName?: string | null,
): OfficeImageMimeType | null {
  const rawMime = typeof mime === "string" ? mime.trim().toLowerCase() : "";
  const candidate =
    rawMime && rawMime !== "application/octet-stream"
      ? rawMime
      : inferMimeFromFileName(fileName);
  switch (candidate) {
    case "image/png":
      return "image/png";
    case "image/jpg":
    case "image/jpeg":
      return "image/jpeg";
    case "image/webp":
      return "image/webp";
    case "image/gif":
      return "image/gif";
    default:
      return null;
  }
}

export function isHeicMimeType(mime?: string | null): boolean {
  const raw = typeof mime === "string" ? mime.trim().toLowerCase() : "";
  return (
    raw === "image/heic" ||
    raw === "image/heif" ||
    raw === "image/heic-sequence" ||
    raw === "image/heif-sequence"
  );
}

export function normalizeInputImageMimeType(
  mime?: string | null,
  fileName?: string | null,
): OfficeInputImageMimeType | null {
  const direct = normalizeImageMimeType(mime, fileName);
  if (direct) return direct;
  const rawMime = typeof mime === "string" ? mime.trim().toLowerCase() : "";
  const candidate =
    rawMime && rawMime !== "application/octet-stream"
      ? rawMime
      : inferMimeFromFileName(fileName);
  if (candidate === "image/heic" || candidate === "image/heic-sequence") {
    return "image/heic";
  }
  if (candidate === "image/heif" || candidate === "image/heif-sequence") {
    return "image/heif";
  }
  return null;
}

function inferMimeFromFileName(fileName?: string | null): string {
  if (typeof fileName !== "string") return "";
  const dot = fileName.lastIndexOf(".");
  if (dot < 0) return "";
  const ext = fileName.slice(dot + 1).trim().toLowerCase();
  if (!ext) return "";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  if (ext === "heic") return "image/heic";
  if (ext === "heif") return "image/heif";
  return "";
}

export function stripDataUrlPrefix(input: string): {
  data: string;
  mimeType: OfficeImageMimeType | null;
} {
  const trimmed = input.trim();
  const match = /^data:([^;,]+);base64,([\s\S]*)$/i.exec(trimmed);
  if (match) {
    return {
      mimeType: normalizeImageMimeType(match[1]),
      data: match[2].replace(/\s+/g, ""),
    };
  }
  return {
    mimeType: null,
    data: trimmed.replace(/\s+/g, ""),
  };
}

export function isValidBase64(data: string): boolean {
  if (!data || data.length % 4 !== 0) return false;
  return BASE64_RE.test(data);
}

export function estimateDecodedBase64Bytes(data: string): number {
  if (!data) return 0;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

export function totalDecodedImageBytes(
  images: readonly OfficeImageAttachment[],
): number {
  let total = 0;
  for (const img of images) {
    total += estimateDecodedBase64Bytes(img.data);
  }
  return total;
}

export function formatMiB(bytes: number): string {
  const mib = bytes / (1024 * 1024);
  return Number.isInteger(mib) ? `${mib} MB` : `${mib.toFixed(1)} MB`;
}

export function validateAndMergeOfficeImages(
  existing: readonly OfficeImageAttachment[],
  incoming: readonly OfficeImageAttachment[],
): {
  images: OfficeImageAttachment[];
  added: number;
  error: string | null;
} {
  const merged: OfficeImageAttachment[] = existing.map((item) => ({
    data: item.data,
    mimeType: item.mimeType,
  }));
  let usedBytes = totalDecodedImageBytes(merged);
  let added = 0;
  let error: string | null = null;

  for (const raw of incoming) {
    if (merged.length >= OFFICE_IMAGE_MAX_COUNT) {
      error = `最多可附 ${OFFICE_IMAGE_MAX_COUNT} 张图片。`;
      break;
    }
    const stripped = stripDataUrlPrefix(raw.data);
    const mimeType =
      normalizeImageMimeType(raw.mimeType) ?? stripped.mimeType;
    if (!mimeType || !ALLOWED_MIME_SET.has(mimeType)) {
      error = "仅支持 PNG、JPEG、WebP 和 GIF 图片。";
      continue;
    }
    if (!isValidBase64(stripped.data)) {
      error = "图片数据无效，请重试。";
      continue;
    }
    const decodedBytes = estimateDecodedBase64Bytes(stripped.data);
    if (decodedBytes <= 0) {
      error = "图片内容为空，请重新选择。";
      continue;
    }
    if (decodedBytes > OFFICE_IMAGE_MAX_SINGLE_BYTES) {
      error = `单张图片不能超过 ${formatMiB(OFFICE_IMAGE_MAX_SINGLE_BYTES)}。`;
      continue;
    }
    if (usedBytes + decodedBytes > OFFICE_IMAGE_MAX_TOTAL_BYTES) {
      error = `图片总大小不能超过 ${formatMiB(OFFICE_IMAGE_MAX_TOTAL_BYTES)}。`;
      continue;
    }
    merged.push({ data: stripped.data, mimeType });
    usedBytes += decodedBytes;
    added += 1;
  }

  return { images: merged, added, error };
}

type NodeLike = {
  contains?: (other: unknown) => boolean;
  closest?: (selector: string) => unknown;
  tagName?: string;
  isContentEditable?: boolean;
};

function isInsideRichEditor(node: unknown): boolean {
  const candidate = node as NodeLike | null | undefined;
  return Boolean(candidate?.closest?.("[data-memo-rich-editor]"));
}

function nodeMatchesInput(inputNode: NodeLike, candidate: unknown): boolean {
  if (!candidate) return false;
  if (candidate === inputNode) return true;
  if (typeof inputNode.contains === "function") {
    try {
      return inputNode.contains(candidate);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Only accept paste events when the bound composer TextInput is focused.
 * Prevents hijacking pastes in other inputs, rich editors, or unrelated panels.
 */
export function isInputFocusedForPaste(
  inputNode: unknown,
  eventTarget: unknown,
  doc?: { activeElement?: unknown; body?: unknown } | null,
  win?: unknown,
): boolean {
  if (!inputNode) return false;
  const input = inputNode as NodeLike;
  const activeElement = doc?.activeElement ?? null;

  if (isInsideRichEditor(eventTarget) || isInsideRichEditor(activeElement)) {
    return false;
  }

  // Must actually be focused via activeElement when document is present.
  if (doc) {
    if (!activeElement || !nodeMatchesInput(input, activeElement)) {
      return false;
    }
  }

  if (
    !eventTarget ||
    eventTarget === win ||
    eventTarget === doc ||
    eventTarget === doc?.body
  ) {
    return doc ? nodeMatchesInput(input, activeElement) : false;
  }

  return nodeMatchesInput(input, eventTarget);
}

export interface ExtractedImageFile {
  file: BlobLike;
  mimeType: OfficeInputImageMimeType;
}

export function extractClipboardImageFiles(
  clipboard: ClipboardLike | null | undefined,
): { files: ExtractedImageFile[]; unsupported: boolean } {
  const files: ExtractedImageFile[] = [];
  let unsupported = false;
  if (!clipboard) return { files, unsupported };

  const pushFile = (file: BlobLike, hint?: string) => {
    const mimeType =
      normalizeInputImageMimeType(file.type, file.name) ??
      normalizeInputImageMimeType(hint, file.name);
    if (mimeType) {
      files.push({ file, mimeType });
    } else if (/^image\//i.test(file.type || hint || "")) {
      unsupported = true;
    }
  };

  const items = clipboard.items;
  if (items && items.length > 0) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || item.kind !== "file") continue;
      let file: BlobLike | null | undefined;
      try {
        file = item.getAsFile?.();
      } catch {
        continue;
      }
      if (file) {
        pushFile(file, item.type);
      } else if (/^image\//i.test(item.type || "")) {
        unsupported = true;
      }
    }
  }

  // Browsers commonly expose the same files through both `items` and `files`.
  if (files.length === 0 && clipboard.files && clipboard.files.length > 0) {
    for (let i = 0; i < clipboard.files.length; i++) {
      const file = clipboard.files[i];
      if (file) pushFile(file);
    }
  }

  return { files, unsupported };
}

export function extractFileListImages(
  fileList: ArrayLike<BlobLike> | null | undefined,
): { files: ExtractedImageFile[]; unsupported: boolean } {
  const files: ExtractedImageFile[] = [];
  let unsupported = false;
  if (!fileList || fileList.length === 0) return { files, unsupported };

  for (let i = 0; i < fileList.length; i++) {
    const file = fileList[i];
    if (!file) continue;
    const mimeType = normalizeInputImageMimeType(file.type, file.name);
    if (mimeType) {
      files.push({ file, mimeType });
    } else {
      unsupported = true;
    }
  }

  return { files, unsupported };
}

export function readBlobAsDataUrl(
  blob: BlobLike,
  makeReader: () => FileReaderLike,
): Promise<string | null> {
  return new Promise((resolve) => {
    let reader: FileReaderLike;
    try {
      reader = makeReader();
    } catch {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    reader.onload = () => {
      finish(typeof reader.result === "string" ? reader.result : null);
    };
    reader.onerror = () => finish(null);
    reader.onabort = () => finish(null);
    try {
      reader.readAsDataURL(blob);
    } catch {
      finish(null);
    }
  });
}

const COMPRESSION_ATTEMPTS: readonly { maxDim: number; quality: number }[] = [
  { maxDim: 1600, quality: 0.86 },
  { maxDim: 1280, quality: 0.78 },
  { maxDim: 1024, quality: 0.68 },
  { maxDim: 800, quality: 0.56 },
];

export type CompressedImageResult = OfficeImageAttachment & { error?: string };

export async function compressImageIfNeeded(
  params: {
    data: string;
    mimeType: OfficeInputImageMimeType;
    maxSingleBytes?: number;
    remainingTotalBytes?: number;
  },
  env?: WebImageEnv,
): Promise<CompressedImageResult> {
  const stripped = stripDataUrlPrefix(params.data);
  const rawData = stripped.data;
  const mimeType = params.mimeType;
  const isHeic = isHeicMimeType(mimeType);
  const maxSingle = params.maxSingleBytes ?? OFFICE_IMAGE_MAX_SINGLE_BYTES;
  const maxTarget =
    params.remainingTotalBytes !== undefined
      ? Math.min(maxSingle, params.remainingTotalBytes)
      : maxSingle;

  const decodedBytes = estimateDecodedBase64Bytes(rawData);
  const needsCompress =
    isHeic ||
    decodedBytes > maxTarget ||
    (mimeType !== "image/gif" &&
      decodedBytes > OFFICE_IMAGE_COMPRESS_THRESHOLD_BYTES);

  if (!rawData) {
    return isHeic
      ? { data: "", mimeType: "image/jpeg", error: OFFICE_IMAGE_HEIC_DECODE_ERROR }
      : { data: "", mimeType };
  }

  if (!needsCompress) {
    return { data: rawData, mimeType };
  }

  if (!env?.createCanvas || !env?.createImage) {
    return isHeic
      ? { data: "", mimeType: "image/jpeg", error: OFFICE_IMAGE_HEIC_DECODE_ERROR }
      : { data: rawData, mimeType };
  }

  const dataUrl = `data:${mimeType};base64,${rawData}`;
  return new Promise<CompressedImageResult>((resolve) => {
    try {
      const img = env.createImage?.();
      if (!img) {
        resolve(
          isHeic
            ? { data: "", mimeType: "image/jpeg", error: OFFICE_IMAGE_HEIC_DECODE_ERROR }
            : { data: rawData, mimeType },
        );
        return;
      }
      img.onload = () => {
        try {
          const naturalW = Math.max(1, img.naturalWidth || 1);
          const naturalH = Math.max(1, img.naturalHeight || 1);
          let best: OfficeImageAttachment | null = isHeic
            ? null
            : { data: rawData, mimeType };
          let bestBytes = isHeic ? Number.POSITIVE_INFINITY : decodedBytes;

          for (const step of COMPRESSION_ATTEMPTS) {
            const scale = Math.min(1, step.maxDim / Math.max(naturalW, naturalH));
            const w = Math.max(1, Math.round(naturalW * scale));
            const h = Math.max(1, Math.round(naturalH * scale));
            const canvas = env.createCanvas?.();
            if (!canvas) break;
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext("2d");
            if (!ctx) break;
            ctx.drawImage(img, 0, 0, w, h);
            const outUrl = canvas.toDataURL("image/jpeg", step.quality);
            const outStripped = stripDataUrlPrefix(outUrl);
            if (!outStripped.data || !isValidBase64(outStripped.data)) continue;
            const outBytes = estimateDecodedBase64Bytes(outStripped.data);
            if (!best || outBytes < bestBytes) {
              best = { data: outStripped.data, mimeType: "image/jpeg" };
              bestBytes = outBytes;
            }
            if (bestBytes <= maxTarget) {
              break;
            }
          }

          if (!best) {
            resolve({
              data: "",
              mimeType: "image/jpeg",
              error: OFFICE_IMAGE_HEIC_DECODE_ERROR,
            });
            return;
          }
          resolve(best);
        } catch {
          resolve(
            isHeic
              ? { data: "", mimeType: "image/jpeg", error: OFFICE_IMAGE_HEIC_DECODE_ERROR }
              : { data: rawData, mimeType },
          );
        }
      };
      img.onerror = () =>
        resolve(
          isHeic
            ? { data: "", mimeType: "image/jpeg", error: OFFICE_IMAGE_HEIC_DECODE_ERROR }
            : { data: rawData, mimeType },
        );
      img.src = dataUrl;
    } catch {
      resolve(
        isHeic
          ? { data: "", mimeType: "image/jpeg", error: OFFICE_IMAGE_HEIC_DECODE_ERROR }
          : { data: rawData, mimeType },
      );
    }
  });
}

/**
 * Detect whether an external `images` prop update represents a draft clear or
 * draft switch (rather than our own `onChange` or a single-image removal in the
 * same draft).
 */
export function isExternalDraftReset(
  previous: readonly OfficeImageAttachment[],
  next: readonly OfficeImageAttachment[],
  lastEmitted: readonly OfficeImageAttachment[] | null,
): boolean {
  if (next === lastEmitted) return false;
  if (previous.length > 0 && next.length === 0) return true;
  if (previous.length > 0 && next.length > 0) {
    const prevSet = new Set(
      previous.map((img) => `${img.mimeType}:${img.data.slice(0, 64)}:${img.data.length}`),
    );
    const hasOverlap = next.some((img) =>
      prevSet.has(`${img.mimeType}:${img.data.slice(0, 64)}:${img.data.length}`),
    );
    if (!hasOverlap) return true;
  }
  return false;
}

/**
 * FNV-1a 32-bit checksum used to verify chunked postMessage image transfers.
 */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export type NativeFrameMessage =
  | { kind: "office-img:busy"; token: string; busy: boolean }
  | {
      kind: "office-img:start";
      token: string;
      batchId: string;
      index: number;
      mimeType: string;
      totalChunks: number;
      totalChars: number;
    }
  | {
      kind: "office-img:chunk";
      token: string;
      batchId: string;
      index: number;
      seq: number;
      data: string;
    }
  | {
      kind: "office-img:end";
      token: string;
      batchId: string;
      index: number;
      checksum: number;
    }
  | { kind: "office-img:error"; token: string; message: string };

interface PendingTransfer {
  mimeType: OfficeImageMimeType;
  totalChunks: number;
  totalChars: number;
  chunks: (string | undefined)[];
  receivedCount: number;
}

export interface ChunkedReceiverCallbacks {
  onImage: (image: OfficeImageAttachment) => void;
  onError: (message: string) => void;
  onBusyChange: (busy: boolean) => void;
}

export interface ChunkedReceiverOptions {
  busyTimeoutMs?: number;
}

export function createChunkedImageReceiver(
  expectedToken: string,
  callbacks: ChunkedReceiverCallbacks,
  options?: ChunkedReceiverOptions,
) {
  const transfers = new Map<string, PendingTransfer>();
  const activeBatches = new Set<string>();
  const revokedBatches = new Set<string>();
  const busyTimeoutMs = options?.busyTimeoutMs ?? OFFICE_IMAGE_FRAME_BUSY_TIMEOUT_MS;
  let isBusy = false;
  let watchdog: ReturnType<typeof setTimeout> | null = null;

  function transferKey(batchId: string, index: number): string {
    return `${batchId}:${index}`;
  }

  function clearWatchdog() {
    if (watchdog !== null) {
      clearTimeout(watchdog);
      watchdog = null;
    }
  }

  function revokeActiveTransfers() {
    for (const batchId of activeBatches) {
      revokedBatches.add(batchId);
    }
    activeBatches.clear();
    transfers.clear();
    if (revokedBatches.size > 64) {
      const oldest = revokedBatches.values().next().value;
      if (oldest !== undefined) revokedBatches.delete(oldest);
    }
  }

  function armWatchdog() {
    clearWatchdog();
    if (!isBusy || busyTimeoutMs <= 0) return;
    watchdog = setTimeout(() => {
      watchdog = null;
      if (!isBusy) return;
      isBusy = false;
      revokeActiveTransfers();
      callbacks.onBusyChange(false);
      callbacks.onError(OFFICE_IMAGE_BRIDGE_TIMEOUT_ERROR);
    }, busyTimeoutMs);
  }

  function setBusy(next: boolean) {
    if (next) {
      const changed = !isBusy;
      isBusy = true;
      armWatchdog();
      if (changed) callbacks.onBusyChange(true);
    } else {
      clearWatchdog();
      if (isBusy) {
        isBusy = false;
        callbacks.onBusyChange(false);
      }
    }
  }

  function reset() {
    clearWatchdog();
    isBusy = false;
    revokeActiveTransfers();
  }

  function handleMessage(raw: unknown): boolean {
    if (!raw || typeof raw !== "object") return false;
    const msg = raw as Record<string, unknown>;
    if (msg.token !== expectedToken) return false;
    const kind = msg.kind;
    if (typeof kind !== "string") return false;

    if (kind === "office-img:busy") {
      if (typeof msg.busy !== "boolean") return false;
      setBusy(msg.busy);
      return true;
    }

    if (kind === "office-img:error") {
      if (isBusy) armWatchdog();
      const message =
        typeof msg.message === "string" && msg.message.trim()
          ? msg.message.trim().slice(0, 200)
          : "读取图片失败，请重试。";
      callbacks.onError(message);
      return true;
    }

    if (kind === "office-img:start") {
      if (isBusy) armWatchdog();
      const batchId = msg.batchId;
      const index = msg.index;
      const totalChunks = msg.totalChunks;
      const totalChars = msg.totalChars;
      const mimeType =
        typeof msg.mimeType === "string"
          ? normalizeImageMimeType(msg.mimeType)
          : null;

      if (
        typeof batchId !== "string" ||
        !batchId ||
        batchId.length > 64 ||
        typeof index !== "number" ||
        !Number.isInteger(index) ||
        index < 0 ||
        index >= OFFICE_IMAGE_MAX_COUNT
      ) {
        callbacks.onError("图片传输参数无效。");
        return true;
      }
      if (revokedBatches.has(batchId)) {
        return true;
      }
      activeBatches.add(batchId);
      if (!mimeType) {
        callbacks.onError("仅支持 PNG、JPEG、WebP 和 GIF 图片。");
        return true;
      }
      if (
        typeof totalChunks !== "number" ||
        !Number.isInteger(totalChunks) ||
        totalChunks < 1 ||
        totalChunks > OFFICE_IMAGE_MAX_CHUNKS ||
        typeof totalChars !== "number" ||
        !Number.isInteger(totalChars) ||
        totalChars < 1 ||
        totalChars > OFFICE_IMAGE_MAX_SINGLE_BASE64_CHARS
      ) {
        callbacks.onError(
          `单张图片不能超过 ${formatMiB(OFFICE_IMAGE_MAX_SINGLE_BYTES)}。`,
        );
        return true;
      }
      const key = transferKey(batchId, index);
      if (!transfers.has(key) && transfers.size >= OFFICE_IMAGE_MAX_COUNT) {
        callbacks.onError(`最多可附 ${OFFICE_IMAGE_MAX_COUNT} 张图片。`);
        return true;
      }
      transfers.set(key, {
        mimeType,
        totalChunks,
        totalChars,
        chunks: new Array<string | undefined>(totalChunks),
        receivedCount: 0,
      });
      return true;
    }

    if (kind === "office-img:chunk") {
      if (isBusy) armWatchdog();
      const batchId = msg.batchId;
      const index = msg.index;
      const seq = msg.seq;
      const data = msg.data;
      if (
        typeof batchId !== "string" ||
        typeof index !== "number" ||
        !Number.isInteger(index) ||
        typeof seq !== "number" ||
        !Number.isInteger(seq) ||
        typeof data !== "string"
      ) {
        return true;
      }
      const key = transferKey(batchId, index);
      const pending = transfers.get(key);
      if (!pending) return true;
      if (
        seq < 0 ||
        seq >= pending.totalChunks ||
        data.length > OFFICE_IMAGE_HTML_CHUNK_CHARS
      ) {
        transfers.delete(key);
        callbacks.onError("图片分片校验失败，请重新选择。");
        return true;
      }
      if (pending.chunks[seq] === undefined) {
        pending.receivedCount += 1;
      }
      pending.chunks[seq] = data;
      return true;
    }

    if (kind === "office-img:end") {
      if (isBusy) armWatchdog();
      const batchId = msg.batchId;
      const index = msg.index;
      const checksum = msg.checksum;
      if (
        typeof batchId !== "string" ||
        typeof index !== "number" ||
        !Number.isInteger(index) ||
        typeof checksum !== "number" ||
        !Number.isInteger(checksum)
      ) {
        return true;
      }
      const key = transferKey(batchId, index);
      const pending = transfers.get(key);
      transfers.delete(key);
      if (!pending) return true;
      if (pending.receivedCount !== pending.totalChunks) {
        callbacks.onError("图片分片不完整，请重新选择。");
        return true;
      }
      const joined = pending.chunks.join("");
      if (
        joined.length !== pending.totalChars ||
        fnv1a32(joined) !== (checksum >>> 0) ||
        !isValidBase64(joined)
      ) {
        callbacks.onError("图片校验失败，请重新选择。");
        return true;
      }
      if (estimateDecodedBase64Bytes(joined) > OFFICE_IMAGE_MAX_SINGLE_BYTES) {
        callbacks.onError(
          `单张图片不能超过 ${formatMiB(OFFICE_IMAGE_MAX_SINGLE_BYTES)}。`,
        );
        return true;
      }
      callbacks.onImage({ data: joined, mimeType: pending.mimeType });
      return true;
    }

    return false;
  }

  return {
    handleMessage,
    reset,
    pendingCount: () => transfers.size,
  };
}

/**
 * Build the self-contained, CSP-safe embedded HTML for Paseo 0.20.2's `HtmlFrame`
 * on iOS/Android. Uses a fixed-size compact `+` trigger styled with the Office
 * warm parchment/wood/forest-green palette, transcodes decodable HEIC/HEIF to
 * JPEG (or reports a clear JPEG prompt when unsupported), compresses oversized
 * images via `<canvas>` before sending, and transfers base64 payloads in bounded
 * chunks (up to 128 KiB) via `window.parent.postMessage`.
 */
export function buildNativePickerHtml(options: {
  token: string;
  disabled?: boolean;
  size?: number;
  chunkChars?: number;
}): string {
  const size = Math.max(24, Math.min(44, Math.round(options.size ?? 28)));
  const chunkChars = Math.max(
    1024,
    Math.min(
      OFFICE_IMAGE_HTML_CHUNK_CHARS,
      Math.round(options.chunkChars ?? OFFICE_IMAGE_HTML_CHUNK_CHARS),
    ),
  );
  const tokenJson = JSON.stringify(options.token).replaceAll("<", "\\u003c");
  const heicErrJson = JSON.stringify(OFFICE_IMAGE_HEIC_DECODE_ERROR).replaceAll(
    "<",
    "\\u003c",
  );
  const disabledAttr = options.disabled ? " disabled" : "";
  const disabledClass = options.disabled ? " is-disabled" : "";

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0;width:${size}px;height:${size}px;overflow:hidden;background:transparent;-webkit-tap-highlight-color:transparent}
label{display:flex;align-items:center;justify-content:center;width:${size}px;height:${size}px;border-radius:8px;border:1px solid #d6bf90;background:#f5ebd2;color:#346448;font:700 18px/1 -apple-system,system-ui,sans-serif;cursor:pointer;user-select:none;-webkit-user-select:none;transition:background .12s ease,border-color .12s ease}
label:active{background:#e5ecd3;border-color:#a5bc8f;transform:translateY(1px)}
label.is-disabled{opacity:.45;cursor:default;pointer-events:none}
input{position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0}
</style>
</head>
<body>
<label id="pick" class="${disabledClass.trim()}" aria-label="添加图片" title="添加图片">+<input id="file" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/heic,image/heif,.heic,.heif,image/*" multiple${disabledAttr}></label>
<script>
(() => {
  "use strict";
  const TOKEN = ${tokenJson};
  const HEIC_ERR = ${heicErrJson};
  const MAX_COUNT = ${OFFICE_IMAGE_MAX_COUNT};
  const MAX_SINGLE = ${OFFICE_IMAGE_MAX_SINGLE_BYTES};
  const THRESHOLD = ${OFFICE_IMAGE_COMPRESS_THRESHOLD_BYTES};
  const CHUNK_CHARS = ${chunkChars};
  const OP_TIMEOUT_MS = 12000;
  const ALLOWED = new Set(["image/png","image/jpeg","image/webp","image/gif"]);
  const HEIC_SET = new Set(["image/heic","image/heif","image/heic-sequence","image/heif-sequence"]);
  const STEPS = [
    { maxDim: 1600, quality: 0.86 },
    { maxDim: 1280, quality: 0.78 },
    { maxDim: 1024, quality: 0.68 },
    { maxDim: 800, quality: 0.56 }
  ];
  const post = (msg) => {
    try { window.parent.postMessage(msg, "*"); } catch {}
  };
  const fnv1a32 = (s) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  };
  const normInputMime = (type, name) => {
    const t = String(type || "").trim().toLowerCase();
    if (t === "image/jpg") return "image/jpeg";
    if (ALLOWED.has(t)) return t;
    if (HEIC_SET.has(t)) return t.includes("heif") ? "image/heif" : "image/heic";
    const ext = String(name || "").split(".").pop().toLowerCase();
    if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
    if (ext === "png") return "image/png";
    if (ext === "webp") return "image/webp";
    if (ext === "gif") return "image/gif";
    if (ext === "heic") return "image/heic";
    if (ext === "heif") return "image/heif";
    return null;
  };
  const decodedBytes = (b64) => {
    const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
  };
  const readDataUrl = (file) => new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v); };
    const timer = setTimeout(() => finish(null), OP_TIMEOUT_MS);
    try {
      const r = new FileReader();
      r.onload = () => finish(typeof r.result === "string" ? r.result : null);
      r.onerror = () => finish(null);
      r.onabort = () => finish(null);
      r.readAsDataURL(file);
    } catch { finish(null); }
  });
  const encodeBitmapToJpeg = (source, nw, nh, isHeic, raw, origMime, origBytes) => {
    let best = isHeic ? null : { data: raw, mimeType: origMime };
    let bestBytes = isHeic ? Infinity : origBytes;
    for (const step of STEPS) {
      const scale = Math.min(1, step.maxDim / Math.max(nw, nh));
      const w = Math.max(1, Math.round(nw * scale));
      const h = Math.max(1, Math.round(nh * scale));
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d");
      if (!ctx) break;
      ctx.drawImage(source, 0, 0, w, h);
      const out = c.toDataURL("image/jpeg", step.quality);
      const idx = out.indexOf(",");
      const b64 = idx >= 0 ? out.slice(idx + 1).replace(/\\s+/g, "") : "";
      if (!b64) continue;
      const ob = decodedBytes(b64);
      if (!best || ob < bestBytes) {
        best = { data: b64, mimeType: "image/jpeg" };
        bestBytes = ob;
      }
      if (bestBytes <= MAX_SINGLE) break;
    }
    return best;
  };
  const loadImageEl = (dataUrl) => new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v); };
    const timer = setTimeout(() => finish(null), OP_TIMEOUT_MS);
    try {
      const img = new Image();
      img.onload = () => finish(img);
      img.onerror = () => finish(null);
      img.src = dataUrl;
    } catch { finish(null); }
  });
  const compressOrTranscode = async (file, dataUrl, mimeType) => {
    const isHeic = mimeType === "image/heic" || mimeType === "image/heif";
    const comma = dataUrl.indexOf(",");
    const raw = comma >= 0 ? dataUrl.slice(comma + 1).replace(/\\s+/g, "") : "";
    const bytes = decodedBytes(raw);
    if (!isHeic && (!raw || (bytes <= MAX_SINGLE && (mimeType === "image/gif" || bytes <= THRESHOLD)))) {
      return { data: raw, mimeType };
    }
    const img = await loadImageEl(dataUrl);
    if (img) {
      try {
        const res = encodeBitmapToJpeg(img, Math.max(1, img.naturalWidth || 1), Math.max(1, img.naturalHeight || 1), isHeic, raw, mimeType, bytes);
        if (res) return res;
      } catch {}
    }
    if (isHeic && typeof createImageBitmap === "function") {
      try {
        const bmp = await createImageBitmap(file);
        try {
          const res = encodeBitmapToJpeg(bmp, Math.max(1, bmp.width || 1), Math.max(1, bmp.height || 1), true, raw, mimeType, bytes);
          if (res) return res;
        } finally {
          if (typeof bmp.close === "function") bmp.close();
        }
      } catch {}
    }
    if (isHeic) return { data: "", mimeType: "image/jpeg", error: HEIC_ERR };
    return { data: raw, mimeType };
  };
  let seqBatch = 0;
  const input = document.getElementById("file");
  if (!input) return;
  input.addEventListener("change", async () => {
    const list = input.files ? Array.from(input.files) : [];
    input.value = "";
    if (!list.length) return;
    post({ kind: "office-img:busy", token: TOKEN, busy: true });
    const batchId = "b" + (++seqBatch) + "_" + Date.now();
    try {
      let sent = 0;
      for (const file of list) {
        if (sent >= MAX_COUNT) {
          post({ kind: "office-img:error", token: TOKEN, message: "最多可附 " + MAX_COUNT + " 张图片。" });
          break;
        }
        const mime = normInputMime(file.type, file.name);
        if (!mime) {
          post({ kind: "office-img:error", token: TOKEN, message: "仅支持 PNG、JPEG、WebP 和 GIF 图片。" });
          continue;
        }
        const url = await readDataUrl(file);
        if (!url) {
          post({ kind: "office-img:error", token: TOKEN, message: "读取图片失败，请重试。" });
          continue;
        }
        const processed = await compressOrTranscode(file, url, mime);
        if (processed.error) {
          post({ kind: "office-img:error", token: TOKEN, message: processed.error });
          continue;
        }
        if (!processed.data || decodedBytes(processed.data) > MAX_SINGLE) {
          post({ kind: "office-img:error", token: TOKEN, message: "单张图片不能超过 2 MB。" });
          continue;
        }
        const totalChars = processed.data.length;
        const totalChunks = Math.ceil(totalChars / CHUNK_CHARS);
        const idx = sent++;
        post({
          kind: "office-img:start",
          token: TOKEN,
          batchId,
          index: idx,
          mimeType: processed.mimeType,
          totalChunks,
          totalChars
        });
        for (let seq = 0; seq < totalChunks; seq++) {
          const slice = processed.data.slice(seq * CHUNK_CHARS, (seq + 1) * CHUNK_CHARS);
          post({
            kind: "office-img:chunk",
            token: TOKEN,
            batchId,
            index: idx,
            seq,
            data: slice
          });
        }
        post({
          kind: "office-img:end",
          token: TOKEN,
          batchId,
          index: idx,
          checksum: fnv1a32(processed.data)
        });
      }
    } finally {
      post({ kind: "office-img:busy", token: TOKEN, busy: false });
    }
  });
})();
</script>
</body>
</html>`;
}
