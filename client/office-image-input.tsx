import React, { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentType } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type TextInput,
} from "react-native";
import * as PluginUi from "@getpaseo/plugin/client/ui";
import {
  OFFICE_IMAGE_MAX_COUNT,
  OFFICE_IMAGE_MAX_SINGLE_BYTES,
  OFFICE_IMAGE_MAX_TOTAL_BYTES,
  buildNativePickerHtml,
  compressImageIfNeeded,
  createChunkedImageReceiver,
  extractClipboardImageFiles,
  extractFileListImages,
  isExternalDraftReset,
  isInputFocusedForPaste,
  readBlobAsDataUrl,
  stripDataUrlPrefix,
  totalDecodedImageBytes,
  validateAndMergeOfficeImages,
  type BlobLike,
  type CanvasLike,
  type ExtractedImageFile,
  type FileReaderLike,
  type ImageElementLike,
  type OfficeImageAttachment,
  type PasteEventLike,
  type WebImageEnv,
} from "./office-image-utils";

export interface OfficeImageInputProps {
  inputRef: React.RefObject<TextInput | null>;
  images: { data: string; mimeType: string }[];
  onChange: (images: { data: string; mimeType: string }[]) => void;
  disabled: boolean;
  onError: (message: string) => void;
  onBusyChange: (busy: boolean) => void;
}

interface HostHtmlFrameProps {
  html: string;
  height?: number | "fill";
  autoHeight?: { min: number; max: number } | false;
  scrollEnabled?: boolean;
  onMessage?: (message: unknown) => void;
  onError?: (error: { type?: string; message?: string }) => void;
}

interface FileInputElementLike {
  type: string;
  accept: string;
  multiple: boolean;
  value: string;
  files: ArrayLike<BlobLike> | null;
  onchange: (() => void) | null;
  click(): void;
}

interface BrowserGlobalsLike {
  document?: {
    activeElement?: unknown;
    body?: unknown;
    createElement?: (tag: string) => unknown;
  };
  FileReader?: new () => FileReaderLike;
  Image?: new () => ImageElementLike;
  addEventListener?: (
    type: string,
    listener: (event: PasteEventLike) => void,
    capture?: boolean,
  ) => void;
  removeEventListener?: (
    type: string,
    listener: (event: PasteEventLike) => void,
    capture?: boolean,
  ) => void;
}

const PICK_BUTTON_SIZE = 28;
const UNSUPPORTED_HOST_MESSAGE =
  "当前 Paseo 版本暂不支持移动端选图，请升级至 0.20.2 或在桌面端粘贴/选择图片。";

const PALETTE = {
  chipBg: "#f5ebd2",
  chipBorder: "#d6bf90",
  chipHoverBg: "#ede0be",
  sageBg: "#e5ecd3",
  sageBorder: "#a5bc8f",
  accent: "#346448",
  accentPressed: "#233f2c",
  inkMuted: "#876e50",
} as const;

function getBrowserGlobals(): BrowserGlobalsLike {
  return (typeof globalThis !== "undefined" ? globalThis : {}) as unknown as BrowserGlobalsLike;
}

export function resolveHostHtmlFrame(
  uiModule: Record<string, unknown> = PluginUi as unknown as Record<string, unknown>,
): ComponentType<HostHtmlFrameProps> | null {
  const candidate = uiModule?.HtmlFrame;
  if (typeof candidate === "function") {
    return candidate as ComponentType<HostHtmlFrameProps>;
  }
  if (
    typeof candidate === "object" &&
    candidate !== null &&
    "$$typeof" in candidate
  ) {
    return candidate as ComponentType<HostHtmlFrameProps>;
  }
  return null;
}

function createWebImageEnv(browser: BrowserGlobalsLike): WebImageEnv {
  return {
    createCanvas: () => {
      const createElement = browser.document?.createElement;
      if (typeof createElement !== "function") return null;
      try {
        return createElement.call(browser.document, "canvas") as CanvasLike;
      } catch {
        return null;
      }
    },
    createImage: () => {
      if (typeof browser.Image !== "function") return null;
      try {
        return new browser.Image();
      } catch {
        return null;
      }
    },
  };
}

export function OfficeImageInput({
  inputRef,
  images,
  onChange,
  disabled,
  onError,
  onBusyChange,
}: OfficeImageInputProps) {
  const reactId = useId();
  const frameToken = useMemo(
    () => `office-img-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}-${Math.random().toString(36).slice(2, 10)}`,
    [reactId],
  );

  const [busy, setBusy] = useState(false);

  const mountedRef = useRef(true);
  const imagesRef = useRef<OfficeImageAttachment[]>(images);
  const prevImagesRef = useRef<OfficeImageAttachment[]>(images);
  const lastEmittedRef = useRef<OfficeImageAttachment[] | null>(null);
  const prevDisabledRef = useRef(disabled);
  const prevInputNodeRef = useRef<unknown>(inputRef.current);

  const onChangeRef = useRef(onChange);
  const onErrorRef = useRef(onError);
  const onBusyChangeRef = useRef(onBusyChange);
  const disabledRef = useRef(disabled);

  const epochRef = useRef(0);
  const inFlightRef = useRef(0);
  const frameBusyRef = useRef(false);
  const lastBusyRef = useRef(false);

  onChangeRef.current = onChange;
  onErrorRef.current = onError;
  onBusyChangeRef.current = onBusyChange;
  disabledRef.current = disabled;

  const syncBusy = useCallback((notify = onBusyChangeRef.current) => {
    const nextBusy = mountedRef.current && (inFlightRef.current > 0 || frameBusyRef.current);
    if (nextBusy !== lastBusyRef.current) {
      lastBusyRef.current = nextBusy;
      if (mountedRef.current) {
        setBusy(nextBusy);
      }
      notify(nextBusy);
    }
  }, []);

  const commitImages = useCallback(
    (incoming: readonly OfficeImageAttachment[], batchEpoch: number) => {
      if (!mountedRef.current || disabledRef.current || batchEpoch !== epochRef.current) {
        return;
      }
      if (incoming.length === 0) return;
      const result = validateAndMergeOfficeImages(imagesRef.current, incoming);
      if (result.added > 0) {
        imagesRef.current = result.images;
        lastEmittedRef.current = result.images;
        onChangeRef.current(result.images);
      }
      if (result.error) {
        onErrorRef.current(result.error);
      }
    },
    [],
  );

  const receiver = useMemo(
    () =>
      createChunkedImageReceiver(frameToken, {
        onImage: (img) => {
          commitImages([img], epochRef.current);
        },
        onError: (message) => {
          if (!mountedRef.current || disabledRef.current) return;
          onErrorRef.current(message);
        },
        onBusyChange: (next) => {
          if (!mountedRef.current) return;
          frameBusyRef.current = next && !disabledRef.current;
          syncBusy();
        },
      }),
    [commitImages, frameToken, syncBusy],
  );

  // Guard against external draft resets, send-lock transitions, or target swaps
  // while async reads/compressions are in flight.
  useEffect(() => {
    const draftReset = isExternalDraftReset(
      prevImagesRef.current,
      images,
      lastEmittedRef.current,
    );
    const becameDisabled = !prevDisabledRef.current && disabled;
    const inputSwapped =
      prevInputNodeRef.current !== null &&
      inputRef.current !== null &&
      prevInputNodeRef.current !== inputRef.current;

    prevImagesRef.current = images;
    imagesRef.current = images;
    prevDisabledRef.current = disabled;
    if (inputRef.current !== null) {
      prevInputNodeRef.current = inputRef.current;
    }

    if (draftReset || becameDisabled || inputSwapped) {
      epochRef.current += 1;
      inFlightRef.current = 0;
      frameBusyRef.current = false;
      receiver.reset();
      syncBusy();
    }
  }, [disabled, images, inputRef, receiver, syncBusy]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      epochRef.current += 1;
      inFlightRef.current = 0;
      frameBusyRef.current = false;
      receiver.reset();
      if (lastBusyRef.current) {
        lastBusyRef.current = false;
        onBusyChangeRef.current(false);
      }
    };
  }, [receiver]);

  const processExtractedFiles = useCallback(
    async (
      files: readonly ExtractedImageFile[],
      unsupported: boolean,
      sourceLabel: "paste" | "pick",
      onStart = onBusyChangeRef.current,
    ) => {
      if (disabledRef.current) return;
      if (files.length === 0) {
        if (unsupported) {
          onErrorRef.current("仅支持 PNG、JPEG、WebP 和 GIF 图片。");
        }
        return;
      }

      if (imagesRef.current.length >= OFFICE_IMAGE_MAX_COUNT) {
        onErrorRef.current(`最多可附 ${OFFICE_IMAGE_MAX_COUNT} 张图片。`);
        return;
      }

      const browser = getBrowserGlobals();
      const ReaderCtor = browser.FileReader;
      if (typeof ReaderCtor !== "function") {
        onErrorRef.current("当前环境不支持读取图片文件。");
        return;
      }

      const batchEpoch = epochRef.current;
      const webEnv = createWebImageEnv(browser);
      inFlightRef.current += 1;
      syncBusy(onStart);

      let batchError: string | null = unsupported
        ? "仅支持 PNG、JPEG、WebP 和 GIF 图片。"
        : null;

      try {
        for (const { file, mimeType } of files) {
          if (!mountedRef.current || disabledRef.current || batchEpoch !== epochRef.current) {
            return;
          }
          if (imagesRef.current.length >= OFFICE_IMAGE_MAX_COUNT) {
            batchError = `最多可附 ${OFFICE_IMAGE_MAX_COUNT} 张图片。`;
            break;
          }
          if (!file.size) {
            batchError = "图片内容为空，请重新选择。";
            continue;
          }
          const dataUrl = await readBlobAsDataUrl(file, () => new ReaderCtor());
          if (!mountedRef.current || disabledRef.current || batchEpoch !== epochRef.current) {
            return;
          }
          if (!dataUrl) {
            batchError =
              sourceLabel === "paste"
                ? "读取剪贴板图片失败，请重新粘贴。"
                : "读取图片失败，请重新选择。";
            continue;
          }

          const stripped = stripDataUrlPrefix(dataUrl);
          const remainingTotal = Math.max(
            0,
            OFFICE_IMAGE_MAX_TOTAL_BYTES - totalDecodedImageBytes(imagesRef.current),
          );
          const processed = await compressImageIfNeeded(
            {
              data: stripped.data,
              mimeType,
              maxSingleBytes: OFFICE_IMAGE_MAX_SINGLE_BYTES,
              remainingTotalBytes: remainingTotal,
            },
            webEnv,
          );

          if (!mountedRef.current || disabledRef.current || batchEpoch !== epochRef.current) {
            return;
          }
          if (processed.error) {
            batchError = processed.error;
            continue;
          }

          const merged = validateAndMergeOfficeImages(imagesRef.current, [processed]);
          if (merged.added > 0) {
            imagesRef.current = merged.images;
            lastEmittedRef.current = merged.images;
            onChangeRef.current(merged.images);
          }
          if (merged.error) {
            batchError = merged.error;
          }
        }

        if (
          batchError &&
          mountedRef.current &&
          !disabledRef.current &&
          batchEpoch === epochRef.current
        ) {
          onErrorRef.current(batchError);
        }
      } finally {
        if (batchEpoch === epochRef.current) {
          inFlightRef.current = Math.max(0, inFlightRef.current - 1);
          syncBusy();
        }
      }
    },
    [syncBusy],
  );

  // Desktop / Web clipboard image paste listener — active only when composer input is focused.
  useEffect(() => {
    if (disabled || Platform.OS !== "web") return;
    const browser = getBrowserGlobals();
    if (
      typeof browser.addEventListener !== "function" ||
      typeof browser.removeEventListener !== "function"
    ) {
      return;
    }

    const onPaste = (event: PasteEventLike) => {
      if (!event || event.defaultPrevented || !event.clipboardData) return;
      if (disabledRef.current) return;
      if (
        !isInputFocusedForPaste(
          inputRef.current,
          event.target,
          browser.document ?? null,
          browser,
        )
      ) {
        return;
      }

      const { files, unsupported } = extractClipboardImageFiles(event.clipboardData);
      // Normal text paste passes through untouched.
      if (files.length === 0 && !unsupported) return;

      event.preventDefault?.();
      void processExtractedFiles(files, unsupported, "paste");
    };

    browser.addEventListener("paste", onPaste, true);
    return () => {
      browser.removeEventListener?.("paste", onPaste, true);
    };
  }, [disabled, inputRef, processExtractedFiles]);

  const browser = getBrowserGlobals();
  const hasWebDocument =
    Platform.OS === "web" && typeof browser.document?.createElement === "function";
  const HostHtmlFrame = useMemo(() => resolveHostHtmlFrame(), []);

  const handleWebPickPress = useCallback(() => {
    if (disabledRef.current) return;
    if (imagesRef.current.length >= OFFICE_IMAGE_MAX_COUNT) {
      onErrorRef.current(`最多可附 ${OFFICE_IMAGE_MAX_COUNT} 张图片。`);
      return;
    }
    const currentBrowser = getBrowserGlobals();
    const createElement = currentBrowser.document?.createElement;
    if (typeof createElement !== "function") {
      onErrorRef.current(UNSUPPORTED_HOST_MESSAGE);
      return;
    }

    try {
      const input = createElement.call(
        currentBrowser.document,
        "input",
      ) as FileInputElementLike;
      input.type = "file";
      input.accept = "image/*";
      input.multiple = true;
      // The participant may change while the system picker is open. Bind the
      // read to the composer that opened it, without locking on dialog cancel.
      const onStart = onBusyChangeRef.current;
      const epoch = epochRef.current;
      input.onchange = () => {
        if (!mountedRef.current || epoch !== epochRef.current) return;
        const extracted = extractFileListImages(input.files);
        input.value = "";
        input.onchange = null;
        void processExtractedFiles(extracted.files, extracted.unsupported, "pick", onStart);
      };
      input.click();
    } catch {
      onErrorRef.current("打开图片选择器失败，请重试。");
    }
  }, [processExtractedFiles]);

  const handleUnsupportedPress = useCallback(() => {
    if (disabledRef.current) return;
    onErrorRef.current(UNSUPPORTED_HOST_MESSAGE);
  }, []);

  const nativePickerHtml = useMemo(
    () =>
      buildNativePickerHtml({
        token: frameToken,
        size: PICK_BUTTON_SIZE,
      }),
    [frameToken],
  );

  const handleFrameMessage = useCallback(
    (message: unknown) => {
      if (disabledRef.current) return;
      receiver.handleMessage(message);
    },
    [receiver],
  );

  const handleFrameError = useCallback(() => {
    if (!mountedRef.current || disabledRef.current) return;
    frameBusyRef.current = false;
    syncBusy();
    onErrorRef.current("移动端图片选择器加载失败，请重试。");
  }, [syncBusy]);

  // Native iOS / Android with Paseo 0.20.2+ HtmlFrame
  if (!hasWebDocument && HostHtmlFrame) {
    const isFull = images.length >= OFFICE_IMAGE_MAX_COUNT;
    const isLocked = disabled || isFull;
    return (
      <View
        testID="office-image-pick"
        accessibilityLabel="添加图片"
        style={[s.nativeWrap, isLocked && s.btnDisabled]}
      >
        <View
          pointerEvents={isLocked ? "none" : "auto"}
          style={s.nativeFrameBox}
        >
          <HostHtmlFrame
            html={nativePickerHtml}
            height={PICK_BUTTON_SIZE}
            autoHeight={false}
            scrollEnabled={false}
            onMessage={handleFrameMessage}
            onError={handleFrameError}
          />
        </View>
        {isFull && !disabled ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="已达图片上限"
            onPress={() => onErrorRef.current(`最多可附 ${OFFICE_IMAGE_MAX_COUNT} 张图片。`)}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
        {busy ? (
          <View pointerEvents="none" style={s.nativeBusyOverlay}>
            <ActivityIndicator size="small" color={PALETTE.accent} />
          </View>
        ) : null}
      </View>
    );
  }

  // Web system file input OR legacy native (< 0.20.2) graceful fallback
  return (
    <Pressable
      testID="office-image-pick"
      accessibilityRole="button"
      accessibilityLabel="添加图片"
      hitSlop={6}
      disabled={disabled}
      onPress={hasWebDocument ? handleWebPickPress : handleUnsupportedPress}
      style={({ pressed }) => [
        s.btn,
        images.length >= OFFICE_IMAGE_MAX_COUNT && !disabled && s.btnFull,
        disabled && s.btnDisabled,
        pressed && !disabled && s.btnPressed,
      ]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={PALETTE.accent} />
      ) : (
        <Text style={s.plusText}>+</Text>
      )}
    </Pressable>
  );
}

const s = StyleSheet.create({
  btn: {
    width: PICK_BUTTON_SIZE,
    height: PICK_BUTTON_SIZE,
    borderRadius: 8,
    backgroundColor: PALETTE.chipBg,
    borderColor: PALETTE.chipBorder,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  btnFull: {
    opacity: 0.65,
  },
  btnDisabled: {
    opacity: 0.45,
  },
  btnPressed: {
    backgroundColor: PALETTE.sageBg,
    borderColor: PALETTE.sageBorder,
  },
  plusText: {
    fontSize: 17,
    lineHeight: 20,
    fontWeight: "700",
    color: PALETTE.accent,
    marginTop: -1,
  },
  nativeWrap: {
    width: PICK_BUTTON_SIZE,
    height: PICK_BUTTON_SIZE,
    borderRadius: 8,
    overflow: "hidden",
    position: "relative",
    flexShrink: 0,
  },
  nativeFrameBox: {
    width: PICK_BUTTON_SIZE,
    height: PICK_BUTTON_SIZE,
    overflow: "hidden",
  },
  nativeBusyOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: PALETTE.chipBg,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: PALETTE.chipBorder,
  },
});
