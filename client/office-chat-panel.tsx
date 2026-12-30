import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { OfficeAction, OfficeEntry, OfficeState } from "../shared/office";
import type { OfficeStreamPreview } from "../shared/office-stream";
import { folder, sprout } from "./office-stage-art";
import { officeSpriteArt } from "./office-sprite-art";
import { OfficeImageInput } from "./office-image-input";
import {
  composerShortcut,
  followChat,
  lectureSummary,
  removeDraftImage,
  type OfficeDraft,
  type OfficeImage,
} from "./office-logic";
import type { officeQueue, Submission } from "./office-outbox";
import { ChatRichText } from "./chat-rich-text";
import {
  resolveModelPopoverLayout,
  resolveOfficeAvatar,
  resolveOfficeComposerLayout,
  resolveOfficeModelAccess,
  resolveOfficeSpeakerMeta,
} from "./secretary-model-logic";
import {
  ComposerToolbarLeft,
  SecretaryModelPopovers,
  SecretaryModelTriggers,
  useSecretaryModelConfig,
  type SecretaryModelPalette,
} from "./secretary-model-picker";
import { useOfficeStream } from "./use-office-stream";

const pixels = Platform.OS === "web" ? ({ imageRendering: "pixelated" } as const) : {};

export const OFFICE_CHAT_PALETTE = {
  paperBg: "#fff8e6",
  headerBg: "#fff5da",
  cardBg: "#fffdf6",
  woodTrim: "#f2b969",
  woodBorder: "#dec897",
  woodStrongBorder: "#caa66e",
  woodFocusBorder: "#739360",
  ink: "#473625",
  inkMuted: "#876e50",
  statusOnline: "#599862",
  statusBusy: "#d69a38",
  statusText: "#477054",
  userBubbleBg: "#dcebcf",
  userBubbleBorder: "#b8cd9e",
  userBubbleInk: "#293e27",
  replyBubbleBg: "#fffdf6",
  replyBubbleBorder: "#e3d2af",
  buttonBg: "#346448",
  buttonShadow: "#233f2c",
  buttonInk: "#fffde9",
  chipBg: "#f5ebd2",
  chipBorder: "#d6bf90",
  sageChipBg: "#e5ecd3",
  sageChipBorder: "#a5bc8f",
  sageInk: "#30593e",
  dangerInk: "#9f3626",
  dangerBg: "#fdeee9",
  dangerBorder: "#e4b2a5",
} as const;

const OFFICE_MODEL_PALETTE: SecretaryModelPalette = {
  popoverBg: "#fff9e9",
  popoverBorder: "#caa66e",
  rowHoverBg: "#f2e5c6",
  triggerActiveBg: "#f0e3c3",
  foreground: OFFICE_CHAT_PALETTE.ink,
  foregroundMuted: OFFICE_CHAT_PALETTE.inkMuted,
  accent: OFFICE_CHAT_PALETTE.buttonBg,
  handoffBg: "#f5ebd2",
  handoffBorder: "#d6bf90",
};

function createWarmChatTheme(base: PluginTheme): PluginTheme {
  return {
    ...base,
    colors: {
      ...base.colors,
      surface0: OFFICE_CHAT_PALETTE.paperBg,
      surface1: OFFICE_CHAT_PALETTE.cardBg,
      surface2: OFFICE_CHAT_PALETTE.chipBg,
      border: OFFICE_CHAT_PALETTE.woodBorder,
      foreground: OFFICE_CHAT_PALETTE.ink,
      foregroundMuted: OFFICE_CHAT_PALETTE.inkMuted,
      accent: OFFICE_CHAT_PALETTE.buttonBg,
      accentForeground: OFFICE_CHAT_PALETTE.buttonInk,
    },
  };
}

export const OfficePixelAvatar = memo(function OfficePixelAvatar({
  spriteIndex,
  backgroundColor,
  borderColor,
  size,
}: {
  spriteIndex: number;
  backgroundColor: string;
  borderColor: string;
  size: number;
}) {
  const secretaryAvatarArt = spriteIndex === 1
    ? (require("./office-secretary-art") as typeof import("./office-secretary-art")).secretaryAvatarArt
    : null;
  const uri = officeSpriteArt[spriteIndex % officeSpriteArt.length];
  return (
    <View
      pointerEvents="none"
      style={[
        s.avatarFrame,
        {
          width: size,
          height: size,
          borderRadius: Math.max(8, Math.round(size * 0.28)),
          backgroundColor,
          borderColor,
        },
      ]}
    >
      {secretaryAvatarArt ? (
        <Image
          accessible={false}
          source={{ uri: secretaryAvatarArt.uri }}
          resizeMode="cover"
          fadeDuration={0}
          style={{ width: size, height: size }}
        />
      ) : (
        <Image
          accessible={false}
          source={{ uri }}
          resizeMode="stretch"
          fadeDuration={0}
          style={{
            ...pixels,
            position: "absolute",
            width: size * 6.5,
            height: size * 1.3,
            left: -size * 0.14,
            top: -size * 0.04,
          }}
        />
      )}
    </View>
  );
});

export const OfficeTurn = memo(function OfficeTurn({
  entry,
  warmTheme,
  leader,
  cast,
  avatarSize,
  material,
  current,
  onOpen,
  onRead,
}: {
  entry: OfficeEntry;
  warmTheme: PluginTheme;
  leader: OfficeState["leader"];
  cast?: ReadonlyMap<string, number>;
  avatarSize: number;
  material?: string;
  current?: number;
  onRead: () => void;
  onOpen: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const steps = entry.action?.steps;
  const summary = useMemo(() => lectureSummary(entry.text, steps), [entry.text, steps]);
  const avatar = useMemo(
    () => resolveOfficeAvatar({ role: entry.role, entryName: entry.name, leader, cast }),
    [entry.role, entry.name, leader, cast],
  );
  const speaker = useMemo(
    () =>
      entry.role === "secretary" || entry.role === "leader"
        ? resolveOfficeSpeakerMeta(entry.role, entry.name)
        : null,
    [entry.role, entry.name],
  );

  if (entry.role === "system") {
    return (
      <View style={s.systemWrap}>
        <Text selectable style={s.system}>
          {entry.text}
        </Text>
      </View>
    );
  }

  if (entry.role === "user") {
    const imageCount = entry.imageCount ?? 0;
    const hasText = entry.text.trim().length > 0;
    return (
      <View style={s.turn}>
        <View style={s.userRow}>
          <View style={s.userContent}>
            <Text style={s.userLabel}>我</Text>
            <View style={s.userBubble}>
              {imageCount > 0 && (
                <View
                  testID={`office-entry-images-${entry.id}`}
                  style={[s.imageCountBadge, hasText && s.imageCountBadgeSpaced]}
                >
                  <Text style={s.imageCountText}>{`🖼 ${imageCount} 张图片`}</Text>
                </View>
              )}
              {hasText && (
                <Text selectable style={s.userText}>
                  {entry.text}
                </Text>
              )}
            </View>
          </View>
          <OfficePixelAvatar
            spriteIndex={avatar.spriteIndex}
            backgroundColor={avatar.backgroundColor}
            borderColor={avatar.borderColor}
            size={avatarSize}
          />
        </View>
      </View>
    );
  }

  const resolvedSpeaker = speaker ?? resolveOfficeSpeakerMeta(entry.role, entry.name);
  return (
    <View style={s.turn}>
      <View style={s.replyRow}>
        <OfficePixelAvatar
          spriteIndex={avatar.spriteIndex}
          backgroundColor={avatar.backgroundColor}
          borderColor={avatar.borderColor}
          size={avatarSize}
        />
        <View style={s.replyContent}>
          <View style={s.speakerMeta}>
            <Text numberOfLines={1} ellipsizeMode="tail" style={s.speakerName}>
              {resolvedSpeaker.name}
            </Text>
            {resolvedSpeaker.roleBadge ? (
              <Text style={s.speakerRole}>{resolvedSpeaker.roleBadge}</Text>
            ) : null}
          </View>
          {(!!summary || !!steps?.length) && (
            <View style={s.replyBubble}>
              {!!summary && (
                <ChatRichText
                  text={summary}
                  theme={warmTheme}
                  scopePrefix="office"
                />
              )}
              {!!steps?.length && (
                <View style={[s.transcriptBox, !!summary && s.transcriptDivider]}>
                  <Pressable
                    testID={"office-transcript-" + entry.id}
                    accessibilityRole="button"
                    accessibilityState={{ expanded }}
                    onPress={() => {
                      if (!expanded) onRead();
                      setExpanded(!expanded);
                    }}
                  >
                    <Text style={s.transcriptToggle}>
                      {expanded
                        ? "收起讲稿 ▴"
                        : current === undefined
                          ? "展开讲稿 · " + steps.length + " 段 ▾"
                          : `第 ${current + 1} 段 · 后续已备 ${steps.length - current - 1} 段 ▾`}
                    </Text>
                  </Pressable>
                  {expanded &&
                    steps.map((step, i) => (
                      <Text
                        key={i}
                        selectable
                        style={[
                          s.transcriptStep,
                          current === i && s.transcriptStepCurrent,
                        ]}
                      >
                        {current === i
                          ? "当前 "
                          : current !== undefined && i > current
                            ? "已备 "
                            : ""}
                        {i + 1}. {step.text}
                      </Text>
                    ))}
                </View>
              )}
            </View>
          )}
          {material && (
            <Pressable
              testID={"office-material-" + entry.id}
              accessibilityRole="button"
              onPress={() => onOpen(entry.id)}
              style={({ pressed }) => [s.material, pressed && s.materialPressed]}
            >
              <Text numberOfLines={2} style={s.materialText}>
                ▤  {material}  ↗
              </Text>
            </Pressable>
          )}
        </View>
      </View>
    </View>
  );
});

const OfficeStreamTurn = memo(function OfficeStreamTurn({
  preview,
  leader,
  cast,
  avatarSize,
}: {
  preview: OfficeStreamPreview;
  leader: OfficeState["leader"];
  cast?: ReadonlyMap<string, number>;
  avatarSize: number;
}) {
  const avatar = useMemo(
    () => resolveOfficeAvatar({ role: preview.role, entryName: preview.name, leader, cast }),
    [preview.role, preview.name, leader, cast],
  );
  const speaker = useMemo(
    () => resolveOfficeSpeakerMeta(preview.role, preview.name),
    [preview.role, preview.name],
  );
  return (
    <View testID="office-stream-preview" style={s.turn}>
      <View style={s.replyRow}>
        <OfficePixelAvatar
          spriteIndex={avatar.spriteIndex}
          backgroundColor={avatar.backgroundColor}
          borderColor={avatar.borderColor}
          size={avatarSize}
        />
        <View style={s.replyContent}>
          <View style={s.speakerMeta}>
            <Text numberOfLines={1} ellipsizeMode="tail" style={s.speakerName}>
              {speaker.name}
            </Text>
            {speaker.roleBadge ? (
              <Text style={s.speakerRole}>{speaker.roleBadge}</Text>
            ) : null}
            <View style={s.streamBadge}>
              <Text style={s.streamBadgeText}>实时回复</Text>
            </View>
          </View>
          <View style={[s.replyBubble, s.streamBubble]}>
            {!!preview.toolStatus && (
              <Text testID="office-stream-tool" style={s.toastText}>
                {({ running: "正在调用工具…", completed: "工具调用完成", failed: "工具调用失败",
                  canceled: "工具调用已取消" })[preview.toolStatus]}
              </Text>
            )}
            {!!preview.text && <Text selectable style={s.streamPreviewText}>{preview.text}</Text>}
          </View>
        </View>
      </View>
    </View>
  );
});

const OfficeEntriesList = memo(function OfficeEntriesList({
  entries,
  materialsHistory,
  warmTheme,
  leader,
  cast,
  avatarSize,
  source,
  historyPoint,
  index,
  onOpenMaterial,
  onRead,
}: {
  entries: readonly OfficeEntry[];
  materialsHistory: ReadonlyMap<string, OfficeAction>;
  warmTheme: PluginTheme;
  leader: OfficeState["leader"];
  cast?: ReadonlyMap<string, number>;
  avatarSize: number;
  source: string | undefined;
  historyPoint: boolean;
  index: number;
  onOpenMaterial: (id: string) => void;
  onRead: () => void;
}) {
  return (
    <>
      {entries.map((entry) => {
        const doc = materialsHistory.get(entry.id);
        return (
          <OfficeTurn
            key={entry.id}
            entry={entry}
            warmTheme={warmTheme}
            leader={leader}
            cast={cast}
            avatarSize={avatarSize}
            onOpen={onOpenMaterial}
            onRead={onRead}
            current={source === entry.id && !historyPoint ? index : undefined}
            material={doc && (doc.label || doc.title || doc.anchor || "查看材料")}
          />
        );
      })}
    </>
  );
});

const OfficeLiveStream = memo(function OfficeLiveStream({
  busy,
  pendingRound,
  chatOpen,
  leader,
  cast,
  avatarSize,
  onReconcile,
  onFollowLatest,
}: {
  busy: boolean;
  pendingRound?: string;
  chatOpen: boolean;
  leader: OfficeState["leader"];
  cast?: ReadonlyMap<string, number>;
  avatarSize: number;
  onReconcile: () => void;
  onFollowLatest: () => void;
}) {
  const preview = useOfficeStream({ busy, pendingRound, onReconcile });
  useEffect(() => {
    if (!chatOpen || !preview) return;
    onFollowLatest();
  }, [chatOpen, preview?.text, preview?.toolStatus, onFollowLatest]);
  if (!busy || !preview || (!preview.text && !preview.toolStatus)) return null;
  return (
    <OfficeStreamTurn
      preview={preview}
      leader={leader}
      cast={cast}
      avatarSize={avatarSize}
    />
  );
});

const OfficeChatHeader = memo(function OfficeChatHeader({
  isCompact,
  leader,
  name,
  activeStatus,
  statusColor,
  showingMaterial,
  lastMaterial,
  onOpenWork,
  onOpenMaterial,
  onToggleChat,
}: {
  isCompact: boolean;
  leader: OfficeState["leader"];
  name: string;
  activeStatus: string;
  statusColor: string;
  showingMaterial: boolean;
  lastMaterial: string | undefined;
  onOpenWork?: () => void;
  onOpenMaterial: (id: string) => void;
  onToggleChat: () => void;
}) {
  return (
    <View style={[s.header, isCompact && s.headerCompact]}>
      {onOpenWork && (
        <Pressable
          testID="office-chat-folder"
          accessibilityRole="button"
          accessibilityLabel="打开工作面板"
          hitSlop={6}
          onPress={onOpenWork}
          style={({ pressed }) => [s.folderBtn, pressed && s.folderBtnPressed]}
        >
          <Image
            accessible={false}
            source={folder}
            resizeMode="stretch"
            fadeDuration={0}
            style={{
              ...pixels,
              width: isCompact ? 16 : 18,
              height: isCompact ? 12 : 13,
            }}
          />
        </Pressable>
      )}
      <Image
        accessible={false}
        source={sprout}
        resizeMode="stretch"
        fadeDuration={0}
        style={{
          ...pixels,
          width: isCompact ? 18 : 20,
          height: isCompact ? 20 : 22,
          flexShrink: 0,
        }}
      />
      <View style={s.headerTitleWrap}>
        {leader ? (
          <View style={s.headerTitleRow}>
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[s.headerTitle, s.headerTitleShrink, isCompact && s.headerTitleCompact]}
            >
              {name}
            </Text>
            <Text style={[s.headerTitleSuffix, isCompact && s.headerTitleCompact]}>
              {" · 负责人"}
            </Text>
          </View>
        ) : (
          <Text
            numberOfLines={1}
            ellipsizeMode="tail"
            style={[s.headerTitle, isCompact && s.headerTitleCompact]}
          >
            办公室聊天
          </Text>
        )}
        {!!activeStatus && (
          <View style={s.statusInline}>
            <View style={[s.dot, { backgroundColor: statusColor }]} />
            <Text numberOfLines={1} style={s.statusLabel}>
              {activeStatus}
            </Text>
          </View>
        )}
      </View>
      <View style={s.headerActions}>
        {!showingMaterial && lastMaterial && (
          <Pressable
            testID="office-open-material"
            accessibilityRole="button"
            hitSlop={6}
            onPress={() => onOpenMaterial(lastMaterial)}
            style={({ pressed }) => [s.headerPill, pressed && s.headerPillPressed]}
          >
            <Text style={s.headerPillText}>查看材料 ↗</Text>
          </Pressable>
        )}
        <Pressable
          testID="office-chat-close"
          accessibilityRole="button"
          accessibilityLabel="收起聊天"
          hitSlop={6}
          onPress={onToggleChat}
          style={({ pressed }) => [s.closeBtn, pressed && s.closeBtnPressed]}
        >
          <Text style={s.closeGlyph}>×</Text>
        </Pressable>
      </View>
    </View>
  );
});

export interface OfficeChatPanelProps {
  theme: PluginTheme;
  compact: boolean;
  chatOpen: boolean;
  boardOpen: boolean;
  materialOpen?: boolean;
  state: OfficeState | undefined;
  queryError: Error | null;
  leader: OfficeState["leader"];
  cast?: ReadonlyMap<string, number>;
  entries: readonly OfficeEntry[];
  streamingPreview?: OfficeStreamPreview | null;
  onStreamReconcile?: () => void;
  materialsHistory: ReadonlyMap<string, OfficeAction>;
  source: string | undefined;
  historyPoint: boolean;
  index: number;
  lastMaterial: string | undefined;
  name: string;
  sending: boolean;
  busy: boolean;
  preparingId: string | undefined;
  draft: OfficeDraft;
  recipient: string;
  toSecretary: boolean;
  changed: boolean;
  invalid: boolean;
  disabled: boolean;
  error: string | undefined;
  queue: ReturnType<typeof officeQueue>;
  stopping: boolean;
  actionError: string;
  restored: ReadonlySet<string>;
  recovering?: string;
  onRecover: (clientId: string) => void;
  onDismissActionError: () => void;
  onStop: () => void;
  sendingNow?: string;
  onSendNow?: (clientId: string) => void;
  onRetry: (item: Submission) => void;
  onRestoreFailed: (item: Submission) => void;
  onDiscard: (id: string) => void;
  restore: OfficeDraft | undefined;
  away: boolean;
  scrollRef: React.RefObject<ScrollView | null>;
  inputRef: React.RefObject<TextInput | null>;
  followingRef: React.MutableRefObject<boolean>;
  gestureRef: React.MutableRefObject<{ start: number; until: number } | null>;
  onFollowLatest: () => void;
  onSetAway: (away: boolean) => void;
  onJump: () => void;
  onOpenMaterial: (id: string) => void;
  onOpenWork?: () => void;
  onToggleChat: () => void;
  onRead: () => void;
  onHold: () => void;
  onUpdateDraft: (next: OfficeDraft) => void;
  onImagesChange?: (images: OfficeImage[]) => void;
  onImageBusyChange?: (busy: boolean) => void;
  onEdit: (text: string) => void;
  onSubmit: () => void;
  onRefetch: () => Promise<unknown>;
}

export function OfficeChatPanel({
  theme,
  compact,
  chatOpen,
  boardOpen,
  materialOpen,
  state,
  queryError,
  leader,
  cast,
  entries,
  streamingPreview,
  onStreamReconcile,
  materialsHistory,
  source,
  historyPoint,
  index,
  lastMaterial,
  name,
  sending,
  busy,
  preparingId,
  draft,
  recipient,
  toSecretary,
  changed,
  invalid,
  disabled,
  error,
  queue,
  stopping,
  actionError,
  restored,
  recovering,
  onRecover,
  onDismissActionError,
  onStop,
  sendingNow,
  onSendNow,
  onRetry,
  onRestoreFailed,
  onDiscard,
  restore,
  away,
  scrollRef,
  inputRef,
  followingRef,
  gestureRef,
  onFollowLatest,
  onSetAway,
  onJump,
  onOpenMaterial,
  onOpenWork,
  onToggleChat,
  onRead,
  onHold,
  onUpdateDraft,
  onImagesChange,
  onImageBusyChange,
  onEdit,
  onSubmit,
  onRefetch,
}: OfficeChatPanelProps) {
  const [panelWidth, setPanelWidth] = useState(0);
  const [panelHeight, setPanelHeight] = useState(0);
  const [footerHeight, setFooterHeight] = useState(110);
  const [focused, setFocused] = useState(false);
  const [toast, setToast] = useState("");
  const [imageError, setImageError] = useState("");
  const [imageBusy, setImageBusy] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const layout = useMemo(
    () => resolveOfficeComposerLayout({ panelWidth, compact }),
    [panelWidth, compact],
  );
  const popoverLayout = useMemo(
    () =>
      resolveModelPopoverLayout({
        panelHeight,
        footerHeight,
        isCompact: layout.isCompact,
      }),
    [panelHeight, footerHeight, layout.isCompact],
  );
  const [height, setHeight] = useState(layout.minInputHeight);
  useEffect(() => {
    if (!draft.text) setHeight(layout.minInputHeight);
  }, [draft.text, layout.minInputHeight]);

  const warmTheme = useMemo(() => createWarmChatTheme(theme), [theme]);

  const modelAccess = useMemo(
    () =>
      resolveOfficeModelAccess({
        leader,
        target: toSecretary ? "secretary" : leader?.id ?? "secretary",
      }),
    [leader, toSecretary],
  );

  const showToast = useCallback((message: string) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 3500);
  }, []);

  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const modelConfig = useSecretaryModelConfig({
    enabled: chatOpen,
    editable: modelAccess.editable,
    onFeedback: showToast,
    onUpdated: () => {
      void onRefetch();
      inputRef.current?.focus();
    },
  });

  const handleScroll = useCallback(
    ({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
      const gap = e.contentSize.height - e.contentOffset.y - e.layoutMeasurement.height;
      const start =
        gestureRef.current && gestureRef.current.until >= Date.now()
          ? gestureRef.current.start
          : undefined;
      const next = followChat(followingRef.current, gap, e.contentOffset.y, start);
      if (next !== followingRef.current) {
        followingRef.current = next;
        onSetAway(!next);
      }
    },
    [followingRef, gestureRef, onSetAway],
  );

  const activeStatus = queryError
    ? "连接中断"
    : !state
      ? "连接中"
      : sending
        ? "发送中"
        : busy
          ? "处理中"
          : preparingId
            ? "备讲中"
            : "";

  const statusColor = busy
    ? OFFICE_CHAT_PALETTE.statusBusy
    : state && !queryError
      ? OFFICE_CHAT_PALETTE.statusOnline
      : OFFICE_CHAT_PALETTE.inkMuted;

  const draftImages = draft.images ?? [];
  const sendDisabled = disabled || imageBusy;
  const hasDraft = !!(draft.text || draft.reference || draftImages.length || imageBusy);
  const showStop = !!state?.pendingRound && !hasDraft;
  const [showStopHelp, setShowStopHelp] = useState(false);
  useEffect(() => {
    if (!showStop) setShowStopHelp(false);
  }, [showStop]);
  const enqueue = busy || sending || !!state?.queue?.length;
  const [showFailures, setShowFailures] = useState(false);
  const failed = state?.failed ?? [];
  const showingMaterial = materialOpen ?? boardOpen;

  const handleImageBusyChange = useCallback(
    (nextBusy: boolean) => {
      setImageBusy(nextBusy);
      onImageBusyChange?.(nextBusy);
    },
    [onImageBusyChange],
  );

  const handleImageError = useCallback((message: string) => {
    setImageError(message || "");
  }, []);

  const handleImagesChange = useCallback(
    (nextImages: OfficeImage[]) => {
      if (onImagesChange) {
        onImagesChange(nextImages);
        return;
      }
      onHold();
      onUpdateDraft({
        ...draft,
        images: nextImages.length ? nextImages : undefined,
        recipient: draft.recipient ?? (nextImages.length ? recipient : undefined),
      });
    },
    [onImagesChange, onHold, onUpdateDraft, draft, recipient],
  );

  const handleRemoveImage = useCallback(
    (removeIndex: number) => {
      if (onImagesChange) {
        onImagesChange(draftImages.filter((_, i) => i !== removeIndex));
        return;
      }
      onHold();
      onUpdateDraft(removeDraftImage(draft, removeIndex));
    },
    [onImagesChange, draftImages, onHold, onUpdateDraft, draft],
  );

  const handleSubmit = useCallback(() => {
    if (sendDisabled) return;
    setImageError("");
    onSubmit();
  }, [sendDisabled, onSubmit]);

  return (
    <View
      key="chat"
      style={s.root}
      onLayout={(e) => {
        const w = Math.round(e.nativeEvent.layout.width);
        const h = Math.round(e.nativeEvent.layout.height);
        if (w > 0 && w !== panelWidth) setPanelWidth(w);
        if (h > 0 && h !== panelHeight) setPanelHeight(h);
      }}
    >
      {/* Subtle warm wood inner trim */}
      <View pointerEvents="none" style={s.woodTopTrim} />

      {/* Compact Single-line Warm Header */}
      <OfficeChatHeader
        isCompact={layout.isCompact}
        leader={leader}
        name={name}
        activeStatus={activeStatus}
        statusColor={statusColor}
        showingMaterial={showingMaterial}
        lastMaterial={lastMaterial}
        onOpenWork={onOpenWork}
        onOpenMaterial={onOpenMaterial}
        onToggleChat={onToggleChat}
      />

      {/* Message Feed (never switches participant on scroll) */}
      <ScrollView
        testID="office-chat"
        ref={scrollRef}
        style={s.fill}
        contentContainerStyle={[s.feed, layout.isCompact && s.feedCompact]}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        onLayout={onFollowLatest}
        onContentSizeChange={onFollowLatest}
        onScrollBeginDrag={({ nativeEvent: e }) => {
          gestureRef.current = { start: e.contentOffset.y, until: Infinity };
        }}
        onScrollEndDrag={() => {
          gestureRef.current = null;
        }}
        onScroll={handleScroll}
      >
        <View style={s.column}>
          {state && !entries.length && (
            <View style={[s.welcome, layout.isCompact && s.welcomeCompact]}>
              <Text numberOfLines={2} ellipsizeMode="tail" style={s.welcomeTitle}>
                {leader ? `${name} 已到场` : "今天想聊哪件事？"}
              </Text>
              <Text style={s.welcomeBody}>
                {leader
                  ? "直接发给负责人，或用 @秘书 单独问一句。"
                  : "直接告诉秘书，或说「请登录改版的负责人来」。"}
              </Text>
            </View>
          )}
          <OfficeEntriesList
            entries={entries}
            materialsHistory={materialsHistory}
            warmTheme={warmTheme}
            leader={leader}
            cast={cast}
            avatarSize={layout.avatarSize}
            source={source}
            historyPoint={historyPoint}
            index={index}
            onOpenMaterial={onOpenMaterial}
            onRead={onRead}
          />
          {streamingPreview !== undefined ? (
            busy && streamingPreview && (!!streamingPreview.text || !!streamingPreview.toolStatus) ? (
              <OfficeStreamTurn
                preview={streamingPreview}
                leader={leader}
                cast={cast}
                avatarSize={layout.avatarSize}
              />
            ) : null
          ) : onStreamReconcile ? (
            <OfficeLiveStream
              busy={busy}
              pendingRound={state?.pendingRound}
              chatOpen={chatOpen}
              leader={leader}
              cast={cast}
              avatarSize={layout.avatarSize}
              onReconcile={onStreamReconcile}
              onFollowLatest={onFollowLatest}
            />
          ) : null}
        </View>
      </ScrollView>

      {away && (
        <Pressable
          testID="office-chat-latest"
          onPress={onJump}
          accessibilityRole="button"
          style={({ pressed }) => [s.jump, pressed && { opacity: 0.85 }]}
        >
          <Text style={s.jumpText}>↓ 回到最新</Text>
        </Pressable>
      )}

      {/* Warm Composer Footer aligned with Workspace Multi-line Composer */}
      <View
        style={[s.footer, layout.isCompact && s.footerCompact]}
        onLayout={(e) => {
          const h = Math.round(e.nativeEvent.layout.height);
          if (h > 0 && h !== footerHeight) setFooterHeight(h);
        }}
      >
        <View style={[s.column, s.composerAnchor]}>
          {onSendNow && queue.some(row => !row.local) && (
            <Text testID="office-queue-note" style={s.queueNote}>
              立即发送会结束本轮等待，并可能中断收件人当前回复。
            </Text>
          )}
          {queue.length > 0 && (
            <ScrollView
              testID="office-queue"
              style={{ maxHeight: layout.isCompact ? 104 : 146 }}
              contentContainerStyle={{ gap: 4 }}
              keyboardShouldPersistTaps="handled"
              nestedScrollEnabled
            >
              {queue.map(({ clientId, target, text, imageCount, local }, i) => {
                const label = target === "secretary" ? "秘书" : target === leader?.id ? name : target;
                const failed = !!local?.error;
                return (
                  <View key={clientId} style={failed ? s.errorBar : s.queueRow}>
                    <View style={{ flex: 1 }}>
                      <Text numberOfLines={1} style={s.toastText}>
                        {failed ? "发送未确认" : local ? "提交中" : "待发"} {i + 1} · {label}
                        {imageCount > 0 ? ` · ${imageCount} 张图片` : ""}{text ? ` · ${text}` : ""}
                      </Text>
                      {failed && <Text selectable numberOfLines={2} style={s.queueError}>{local.error}</Text>}
                    </View>
                    {!local && onSendNow && (
                      <Pressable
                        testID={`office-send-now-${clientId}`}
                        accessibilityRole="button"
                        accessibilityLabel={`立即发送第 ${i + 1} 条待发消息给${label}`}
                        disabled={!!sendingNow}
                        onPress={() => onSendNow(clientId)}
                      >
                        <Text style={[s.errorAction, !!sendingNow && { opacity: 0.5 }]}>
                          {sendingNow === clientId ? "发送中…" : "立即发送"}
                        </Text>
                      </Pressable>
                    )}
                    {local && failed && (
                      <>
                        <Pressable accessibilityRole="button" onPress={() => onRetry(local)}>
                          <Text style={s.errorAction}>重试</Text>
                        </Pressable>
                        {!draft.text && !draft.reference && !draftImages.length && !imageBusy && (
                          <Pressable accessibilityRole="button" onPress={() => onRestoreFailed(local)}>
                            <Text style={s.errorAction}>取回编辑</Text>
                          </Pressable>
                        )}
                        <Pressable accessibilityRole="button" accessibilityLabel="移除本地失败记录"
                          onPress={() => onDiscard(clientId)}>
                          <Text style={s.errorAction}>移除</Text>
                        </Pressable>
                      </>
                    )}
                  </View>
                );
              })}
            </ScrollView>
          )}
          {failed.length > 0 && (
            <>
              <Pressable accessibilityRole="button" onPress={() => setShowFailures(value => !value)}>
                <Text style={s.queueError}>
                  {failed.length} 条投递异常 · {showFailures ? "收起" : "查看并取回"}{showFailures && hasDraft ? "（请先处理当前草稿）" : ""}
                </Text>
              </Pressable>
              {showFailures && (
                <ScrollView testID="office-failed" style={{ maxHeight: 104 }}
                  keyboardShouldPersistTaps="handled" nestedScrollEnabled>
                  {failed.map(item => (
                    <View key={item.clientId} style={s.errorBar}>
                      <View style={{ flex: 1 }}>
                        <Text numberOfLines={1} style={s.toastText}>
                        {item.target === "secretary" ? "秘书" : item.target === leader?.id ? name : item.target}
                        {item.imageCount ? ` · ${item.imageCount} 张图片` : ""} · {item.text}
                        </Text>
                        <Text selectable style={s.queueError}>{item.error}</Text>
                      </View>
                      <Pressable accessibilityRole="button" disabled={!!recovering || (hasDraft && !restored.has(item.clientId))}
                        onPress={() => onRecover(item.clientId)}>
                        <Text style={[s.errorAction, (!!recovering || (hasDraft && !restored.has(item.clientId))) && { opacity: 0.5 }]}>
                          {recovering === item.clientId ? "处理中…" : restored.has(item.clientId) ? "重试清理" : "取回编辑"}
                        </Text>
                      </Pressable>
                    </View>
                  ))}
                </ScrollView>
              )}
            </>
          )}
          {showStop && showStopHelp && (
            <View testID="office-stop-hint" style={s.stopHintBox}>
              <Text style={s.stopHintText}>
                点击「停止等待」后，此条回复不再显示，后台任务可能继续运行。
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭停止等待说明"
                hitSlop={6}
                onPress={() => setShowStopHelp(false)}
              >
                <Text style={s.stopHintClose}>知道了</Text>
              </Pressable>
            </View>
          )}
          {!!actionError && (
            <View style={s.errorBar}>
              <Text selectable style={s.errorText}>{actionError}</Text>
              <Pressable accessibilityRole="button" onPress={onDismissActionError}>
                <Text style={s.errorAction}>关闭</Text>
              </Pressable>
            </View>
          )}
          {!!toast && (
            <View testID="office-model-toast" style={s.toastBar}>
              <Text numberOfLines={2} style={s.toastText}>
                {toast}
              </Text>
            </View>
          )}
          {!!imageError && (
            <View testID="office-image-error" style={s.errorBar}>
              <Text selectable numberOfLines={2} style={s.errorText}>
                {imageError}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭图片提示"
                hitSlop={6}
                onPress={() => setImageError("")}
              >
                <Text style={s.errorAction}>关闭</Text>
              </Pressable>
            </View>
          )}
          {!!error && (
            <View style={s.errorBar}>
              <Text selectable numberOfLines={3} style={s.errorText}>
                {error}
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  if (queryError) void onRefetch();
                  else if (restore) {
                    onHold();
                    onUpdateDraft(restore);
                    inputRef.current?.focus();
                  } else {
                    inputRef.current?.focus();
                  }
                }}
              >
                <Text style={s.errorAction}>
                  {queryError
                      ? "重新连接"
                      : restore
                        ? "恢复重试"
                        : "继续编辑"}
                </Text>
              </Pressable>
            </View>
          )}
          {changed && (
            <Pressable
              accessibilityRole="button"
              onPress={() => onUpdateDraft({ ...draft, recipient })}
              style={s.changedBanner}
            >
              <Text numberOfLines={2} ellipsizeMode="tail" style={s.changedText}>
                在场人员已变更，点此确认改发给 {name}
              </Text>
            </Pressable>
          )}

          {/* Floating Secretary Model Popovers (anchored mode when tall enough) */}
          {modelAccess.editable && popoverLayout.mode === "anchored" && (
            <SecretaryModelPopovers
              config={modelConfig}
              palette={OFFICE_MODEL_PALETTE}
              isCompact={layout.isCompact}
              mode="anchored"
              maxHeight={popoverLayout.maxHeight}
              scrollHandoffInside={popoverLayout.scrollHandoffInside}
              testIDPrefix="office-secretary"
            />
          )}

          <View
            style={[
              s.composerCard,
              layout.isCompact && s.composerCardCompact,
              focused && s.composerCardFocused,
            ]}
          >
            {!!draft.reference && (
              <View style={s.referenceChip}>
                <Text numberOfLines={2} style={s.referenceText}>
                  引用 · {draft.reference}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="移除引用"
                  hitSlop={6}
                  onPress={() => onUpdateDraft({ ...draft, reference: undefined })}
                >
                  <Text style={s.referenceRemove}>×</Text>
                </Pressable>
              </View>
            )}

            {draftImages.length > 0 && (
              <View testID="office-image-preview-list" style={s.imageStrip}>
                {draftImages.map((img, i) => (
                  <View
                    key={`${i}-${img.mimeType}-${img.data.slice(0, 16)}`}
                    style={s.imageThumbWrap}
                  >
                    <Image
                      testID={`office-image-thumb-${i}`}
                      source={{ uri: `data:${img.mimeType};base64,${img.data}` }}
                      resizeMode="cover"
                      style={s.imageThumb}
                    />
                    <Pressable
                      testID={`office-image-remove-${i}`}
                      accessibilityRole="button"
                      accessibilityLabel={`移除第 ${i + 1} 张图片`}
                      hitSlop={4}
                      onPress={() => handleRemoveImage(i)}
                      style={({ pressed }) => [
                        s.imageRemoveBtn,
                        pressed && { opacity: 0.8 },
                      ]}
                    >
                      <Text style={s.imageRemoveGlyph}>×</Text>
                    </Pressable>
                  </View>
                ))}
              </View>
            )}

            <TextInput
              ref={inputRef}
              testID="office-composer-input"
              multiline
              value={draft.text}
              onChangeText={(value) => {
                if (layout.isCompact && modelConfig.openPopover) {
                  modelConfig.setOpenPopover(null);
                }
                onEdit(value);
              }}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              placeholder={
                leader
                  ? toSecretary
                    ? "单独问秘书…"
                    : `和 ${name} 聊聊，或点 @秘书 单独问一句…`
                  : "问秘书，或请任务负责人来…"
              }
              placeholderTextColor={OFFICE_CHAT_PALETTE.inkMuted}
              onContentSizeChange={(e) =>
                setHeight(
                  Math.max(
                    layout.minInputHeight,
                    Math.min(
                      layout.maxInputHeight,
                      Math.ceil(e.nativeEvent.contentSize.height),
                    ),
                  ),
                )
              }
              onKeyPress={(event) => {
                const key = event.nativeEvent as {
                  key: string;
                  metaKey?: boolean;
                  ctrlKey?: boolean;
                  altKey?: boolean;
                  shiftKey?: boolean;
                  isComposing?: boolean;
                  keyCode?: number;
                };
                if (composerShortcut(key)) return;
                if (key.isComposing || key.keyCode === 229 || key.key?.length === 1) onHold();
                if (key.key === "Escape") {
                  if (modelConfig.openPopover) {
                    modelConfig.setOpenPopover(null);
                    return;
                  }
                  if (draft.reference) {
                    onUpdateDraft({ ...draft, reference: undefined });
                    return;
                  }
                }
                if (
                  Platform.OS === "web" &&
                  key.key === "Enter" &&
                  !key.shiftKey &&
                  !key.isComposing &&
                  key.keyCode !== 229
                ) {
                  event.preventDefault();
                  void handleSubmit();
                }
              }}
              style={[s.input, { height }]}
            />

            {/* Bottom Toolbar aligned with Workspace Composer */}
            <View style={s.toolbarRow}>
              <OfficeImageInput
                inputRef={inputRef}
                images={draftImages}
                onChange={handleImagesChange}
                disabled={!state}
                onError={handleImageError}
                onBusyChange={handleImageBusyChange}
              />
              <ComposerToolbarLeft
                compact={layout.isCompact}
                testID="office-composer-toolbar"
              >
                {modelAccess.editable ? (
                  <SecretaryModelTriggers
                    config={modelConfig}
                    palette={OFFICE_MODEL_PALETTE}
                    isCompact={layout.isCompact}
                    testIDPrefix="office-secretary"
                  />
                ) : (
                  <View
                    testID="office-leader-model-lock"
                    style={[s.leaderLockPill, layout.isCompact && s.leaderLockPillCompact]}
                  >
                    <Text numberOfLines={1} ellipsizeMode="tail" style={s.leaderLockText}>
                      {layout.isCompact ? `发给 ${name} · 独立模型` : `发给 ${name} · 负责人独立模型`}
                    </Text>
                  </View>
                )}
                {invalid ? (
                  <Text numberOfLines={1} style={s.warnText}>
                    正文限 8000 字，引用限 4000 字
                  </Text>
                ) : changed ? (
                  <Text numberOfLines={1} style={s.warnText}>
                    待确认收件人
                  </Text>
                ) : null}
              </ComposerToolbarLeft>

              <View style={s.toolbarRight}>
                {!!leader && (
                  <Pressable
                    testID="office-secretary"
                    accessibilityRole="button"
                    hitSlop={6}
                    onPress={() => {
                      onEdit(
                        toSecretary
                          ? draft.text.trimStart().slice(3).trimStart()
                          : "@秘书 " + draft.text,
                      );
                      inputRef.current?.focus();
                    }}
                    style={({ pressed }) => [
                      s.mentionBtn,
                      toSecretary && s.mentionBtnActive,
                      pressed && { opacity: 0.85 },
                    ]}
                  >
                    <Text style={[s.mentionText, toSecretary && s.mentionTextActive]}>
                      {toSecretary ? "取消 @秘书" : "@秘书"}
                    </Text>
                  </Pressable>
                )}

                {showStop ? (
                  <View style={s.stopGroup}>
                    <Pressable
                      testID="office-stop-help"
                      accessibilityRole="button"
                      accessibilityLabel="停止等待说明"
                      accessibilityHint="了解点击停止等待后的行为"
                      accessibilityState={{ expanded: showStopHelp }}
                      hitSlop={6}
                      onPress={() => setShowStopHelp((v) => !v)}
                      style={({ pressed }) => [
                        s.stopHelpBtn,
                        showStopHelp && s.stopHelpBtnActive,
                        pressed && { opacity: 0.8 },
                      ]}
                    >
                      <Text style={s.stopHelpText}>?</Text>
                    </Pressable>
                    <Pressable
                      testID="office-stop"
                      accessibilityRole="button"
                      accessibilityLabel="停止等待，点击后此条回复不再显示，后台任务可能继续"
                      accessibilityHint="点击后此条回复不再显示，后台任务可能继续"
                      disabled={stopping}
                      onPress={onStop}
                      style={({ pressed }) => [
                        s.sendBtn,
                        layout.isCompact && s.sendBtnStopCompact,
                        stopping && s.sendBtnDisabled,
                        pressed && !stopping && s.sendBtnPressed,
                      ]}
                    >
                      <Text style={[s.sendText, layout.isCompact && s.sendTextCompact]}>
                        {stopping ? "…" : "■ 停止等待"}
                      </Text>
                    </Pressable>
                  </View>
                ) : (
                  <Pressable
                    testID="office-send"
                    accessibilityRole="button"
                    accessibilityLabel={enqueue ? "排队发送" : "发送"}
                    disabled={sendDisabled}
                    onPress={() => void handleSubmit()}
                    style={({ pressed }) => [
                      s.sendBtn,
                      layout.isCompact && s.sendBtnCompact,
                      sendDisabled && s.sendBtnDisabled,
                      pressed && !sendDisabled && s.sendBtnPressed,
                    ]}
                  >
                    {imageBusy ? (
                      <ActivityIndicator size="small" color={OFFICE_CHAT_PALETTE.buttonInk} />
                    ) : (
                      <Text style={s.sendText}>{layout.isCompact ? "↑" : enqueue ? "排队 ↑" : "发送 ↑"}</Text>
                    )}
                  </Pressable>
                )}
              </View>
            </View>
          </View>
        </View>
      </View>

      {/* In-panel overlay popover for short / dual-panel screens so top search & close are never clipped */}
      {modelAccess.editable && popoverLayout.mode === "overlay" && (
        <SecretaryModelPopovers
          config={modelConfig}
          palette={OFFICE_MODEL_PALETTE}
          isCompact={layout.isCompact}
          mode="overlay"
          maxHeight={popoverLayout.maxHeight}
          scrollHandoffInside={popoverLayout.scrollHandoffInside}
          testIDPrefix="office-secretary"
        />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    backgroundColor: OFFICE_CHAT_PALETTE.paperBg,
  },
  fill: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  woodTopTrim: {
    height: 3,
    backgroundColor: OFFICE_CHAT_PALETTE.woodTrim,
    opacity: 0.85,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 40,
    paddingHorizontal: 14,
    backgroundColor: OFFICE_CHAT_PALETTE.headerBg,
    borderBottomWidth: 1,
    borderBottomColor: OFFICE_CHAT_PALETTE.woodBorder,
  },
  headerCompact: {
    gap: 6,
    height: 36,
    paddingHorizontal: 10,
  },
  folderBtn: {
    width: 26,
    height: 26,
    borderRadius: 6,
    backgroundColor: OFFICE_CHAT_PALETTE.chipBg,
    borderWidth: 1,
    borderColor: OFFICE_CHAT_PALETTE.chipBorder,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  folderBtnPressed: {
    backgroundColor: OFFICE_CHAT_PALETTE.sageChipBg,
    borderColor: OFFICE_CHAT_PALETTE.sageChipBorder,
  },
  sprout: {
    width: 20,
    height: 22,
    flexShrink: 0,
  },
  sproutCompact: {
    width: 18,
    height: 20,
    flexShrink: 0,
  },
  headerTitleWrap: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  headerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    minWidth: 0,
    flexShrink: 1,
  },
  headerTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: OFFICE_CHAT_PALETTE.ink,
    lineHeight: 19,
  },
  headerTitleShrink: {
    flexShrink: 1,
    minWidth: 0,
  },
  headerTitleSuffix: {
    fontSize: 14,
    fontWeight: "700",
    color: OFFICE_CHAT_PALETTE.ink,
    lineHeight: 19,
    flexShrink: 0,
  },
  headerTitleCompact: {
    fontSize: 13.5,
    lineHeight: 18,
  },
  statusInline: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
    backgroundColor: OFFICE_CHAT_PALETTE.chipBg,
    borderColor: OFFICE_CHAT_PALETTE.chipBorder,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  statusLabel: {
    fontSize: 11.5,
    color: OFFICE_CHAT_PALETTE.statusText,
    lineHeight: 15,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  headerPill: {
    backgroundColor: OFFICE_CHAT_PALETTE.sageChipBg,
    borderWidth: 1,
    borderColor: OFFICE_CHAT_PALETTE.sageChipBorder,
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  headerPillPressed: {
    opacity: 0.8,
  },
  headerPillText: {
    fontSize: 12,
    fontWeight: "600",
    color: OFFICE_CHAT_PALETTE.sageInk,
  },
  closeBtn: {
    width: 26,
    height: 26,
    borderRadius: 7,
    alignItems: "center",
    justifyContent: "center",
  },
  closeBtnPressed: {
    backgroundColor: OFFICE_CHAT_PALETTE.chipBg,
  },
  closeGlyph: {
    fontSize: 20,
    lineHeight: 22,
    color: OFFICE_CHAT_PALETTE.inkMuted,
  },
  feed: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexGrow: 1,
  },
  feedCompact: {
    paddingHorizontal: 10,
    paddingVertical: 10,
  },
  column: {
    width: "100%",
    maxWidth: 780,
    alignSelf: "center",
    gap: 12,
  },
  welcome: {
    gap: 6,
    paddingTop: 28,
    paddingHorizontal: 6,
  },
  welcomeCompact: {
    paddingTop: 16,
  },
  welcomeTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: OFFICE_CHAT_PALETTE.ink,
  },
  welcomeBody: {
    fontSize: 13.5,
    lineHeight: 20,
    color: OFFICE_CHAT_PALETTE.inkMuted,
  },
  turn: {
    gap: 6,
  },
  avatarFrame: {
    overflow: "hidden",
    borderWidth: 1,
    flexShrink: 0,
  },
  userRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "flex-end",
    gap: 9,
  },
  userContent: {
    maxWidth: "82%",
    alignItems: "flex-end",
    gap: 3,
  },
  userLabel: {
    fontSize: 11.5,
    fontWeight: "600",
    color: OFFICE_CHAT_PALETTE.inkMuted,
    marginRight: 2,
  },
  userBubble: {
    backgroundColor: OFFICE_CHAT_PALETTE.userBubbleBg,
    borderColor: OFFICE_CHAT_PALETTE.userBubbleBorder,
    borderWidth: 1,
    borderRadius: 14,
    borderTopRightRadius: 4,
    paddingHorizontal: 13,
    paddingVertical: 8,
  },
  userText: {
    fontSize: 13.5,
    lineHeight: 20,
    color: OFFICE_CHAT_PALETTE.userBubbleInk,
  },
  imageCountBadge: {
    alignSelf: "flex-start",
    backgroundColor: "#cde0bc",
    borderColor: OFFICE_CHAT_PALETTE.sageChipBorder,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  imageCountBadgeSpaced: {
    marginBottom: 5,
  },
  imageCountText: {
    fontSize: 11.5,
    fontWeight: "600",
    color: OFFICE_CHAT_PALETTE.sageInk,
    lineHeight: 16,
  },
  replyRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 9,
  },
  replyContent: {
    flex: 1,
    minWidth: 0,
    maxWidth: "86%",
    gap: 5,
  },
  speakerMeta: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 6,
    marginLeft: 2,
    minWidth: 0,
    maxWidth: "100%",
  },
  speakerName: {
    fontSize: 12.5,
    fontWeight: "700",
    color: OFFICE_CHAT_PALETTE.ink,
    flexShrink: 1,
    minWidth: 0,
  },
  speakerRole: {
    fontSize: 11,
    color: OFFICE_CHAT_PALETTE.inkMuted,
    flexShrink: 0,
  },
  replyBubble: {
    backgroundColor: OFFICE_CHAT_PALETTE.replyBubbleBg,
    borderColor: OFFICE_CHAT_PALETTE.replyBubbleBorder,
    borderWidth: 1,
    borderRadius: 14,
    borderTopLeftRadius: 4,
    paddingHorizontal: 13,
    paddingVertical: 9,
    minWidth: 0,
  },
  streamBadge: {
    backgroundColor: OFFICE_CHAT_PALETTE.sageChipBg,
    borderColor: OFFICE_CHAT_PALETTE.sageChipBorder,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 1,
    flexShrink: 0,
  },
  streamBadgeText: {
    fontSize: 10.5,
    fontWeight: "600",
    color: OFFICE_CHAT_PALETTE.sageInk,
    lineHeight: 14,
  },
  streamBubble: {
    borderColor: OFFICE_CHAT_PALETTE.woodStrongBorder,
  },
  streamPreviewText: {
    fontSize: 13.5,
    lineHeight: 20,
    color: OFFICE_CHAT_PALETTE.ink,
  },
  transcriptBox: {
    gap: 6,
  },
  transcriptDivider: {
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: OFFICE_CHAT_PALETTE.woodBorder,
  },
  transcriptToggle: {
    fontSize: 12,
    fontWeight: "600",
    color: OFFICE_CHAT_PALETTE.buttonBg,
  },
  transcriptStep: {
    fontSize: 13,
    lineHeight: 19,
    color: OFFICE_CHAT_PALETTE.ink,
  },
  transcriptStepCurrent: {
    color: OFFICE_CHAT_PALETTE.buttonBg,
    fontWeight: "600",
  },
  material: {
    alignSelf: "flex-start",
    backgroundColor: OFFICE_CHAT_PALETTE.chipBg,
    borderColor: OFFICE_CHAT_PALETTE.chipBorder,
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 10,
  },
  materialPressed: {
    backgroundColor: OFFICE_CHAT_PALETTE.sageChipBg,
    borderColor: OFFICE_CHAT_PALETTE.sageChipBorder,
  },
  materialText: {
    fontSize: 12,
    fontWeight: "600",
    color: OFFICE_CHAT_PALETTE.sageInk,
  },
  systemWrap: {
    alignItems: "center",
    paddingVertical: 2,
  },
  system: {
    textAlign: "center",
    fontSize: 11.5,
    lineHeight: 17,
    color: OFFICE_CHAT_PALETTE.inkMuted,
    backgroundColor: OFFICE_CHAT_PALETTE.chipBg,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    overflow: "hidden",
  },
  jump: {
    alignSelf: "center",
    backgroundColor: OFFICE_CHAT_PALETTE.cardBg,
    borderWidth: 1,
    borderColor: OFFICE_CHAT_PALETTE.woodStrongBorder,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
    marginBottom: 4,
  },
  jumpText: {
    fontSize: 12,
    fontWeight: "600",
    color: OFFICE_CHAT_PALETTE.buttonBg,
  },
  footer: {
    paddingHorizontal: 14,
    paddingTop: 6,
    paddingBottom: 12,
    backgroundColor: OFFICE_CHAT_PALETTE.paperBg,
    borderTopWidth: 1,
    borderTopColor: OFFICE_CHAT_PALETTE.woodBorder,
  },
  footerCompact: {
    paddingHorizontal: 10,
    paddingTop: 5,
    paddingBottom: 8,
  },
  composerAnchor: {
    position: "relative",
    overflow: "visible",
    gap: 6,
  },
  queueRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: OFFICE_CHAT_PALETTE.sageChipBg,
  },
  queueNote: { color: OFFICE_CHAT_PALETTE.inkMuted, fontSize: 11, lineHeight: 15 },
  queueError: { color: OFFICE_CHAT_PALETTE.dangerInk, fontSize: 12, lineHeight: 16 },
  toastBar: {
    backgroundColor: OFFICE_CHAT_PALETTE.sageChipBg,
    borderColor: OFFICE_CHAT_PALETTE.sageChipBorder,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  toastText: {
    fontSize: 12,
    color: OFFICE_CHAT_PALETTE.sageInk,
    fontWeight: "500",
  },
  errorBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    backgroundColor: OFFICE_CHAT_PALETTE.dangerBg,
    borderColor: OFFICE_CHAT_PALETTE.dangerBorder,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    color: OFFICE_CHAT_PALETTE.dangerInk,
  },
  errorAction: {
    fontSize: 12,
    fontWeight: "700",
    color: OFFICE_CHAT_PALETTE.buttonBg,
  },
  changedBanner: {
    backgroundColor: OFFICE_CHAT_PALETTE.chipBg,
    borderColor: OFFICE_CHAT_PALETTE.woodStrongBorder,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  changedText: {
    fontSize: 12,
    fontWeight: "600",
    color: OFFICE_CHAT_PALETTE.buttonBg,
  },
  composerCard: {
    backgroundColor: OFFICE_CHAT_PALETTE.cardBg,
    borderColor: OFFICE_CHAT_PALETTE.woodStrongBorder,
    borderWidth: 1.5,
    borderRadius: 14,
    paddingTop: 10,
    paddingBottom: 8,
    paddingHorizontal: 12,
    gap: 8,
  },
  composerCardCompact: {
    paddingTop: 8,
    paddingBottom: 7,
    paddingHorizontal: 10,
    gap: 6,
  },
  composerCardFocused: {
    borderColor: OFFICE_CHAT_PALETTE.woodFocusBorder,
  },
  referenceChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: OFFICE_CHAT_PALETTE.chipBg,
    borderColor: OFFICE_CHAT_PALETTE.chipBorder,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  referenceText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
    color: OFFICE_CHAT_PALETTE.ink,
  },
  referenceRemove: {
    fontSize: 15,
    fontWeight: "600",
    color: OFFICE_CHAT_PALETTE.inkMuted,
  },
  imageStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingTop: 2,
  },
  imageThumbWrap: {
    position: "relative",
    width: 56,
    height: 56,
  },
  imageThumb: {
    width: 56,
    height: 56,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: OFFICE_CHAT_PALETTE.woodStrongBorder,
    backgroundColor: OFFICE_CHAT_PALETTE.chipBg,
  },
  imageRemoveBtn: {
    position: "absolute",
    top: -5,
    right: -5,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: OFFICE_CHAT_PALETTE.cardBg,
    borderWidth: 1,
    borderColor: OFFICE_CHAT_PALETTE.woodStrongBorder,
    alignItems: "center",
    justifyContent: "center",
  },
  imageRemoveGlyph: {
    fontSize: 12,
    lineHeight: 14,
    fontWeight: "700",
    color: OFFICE_CHAT_PALETTE.ink,
  },
  input: {
    fontSize: 14,
    lineHeight: 20,
    color: OFFICE_CHAT_PALETTE.ink,
    textAlignVertical: "top",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    ...(Platform.OS === "web"
      ? ({ outlineStyle: "none", resize: "none" } as object)
      : {}),
  },
  toolbarRow: {
    minHeight: 30,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  toolbarRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  leaderLockPill: {
    backgroundColor: OFFICE_CHAT_PALETTE.chipBg,
    borderColor: OFFICE_CHAT_PALETTE.chipBorder,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    maxWidth: "100%",
    flexShrink: 1,
    minWidth: 0,
  },
  leaderLockPillCompact: {
    maxWidth: 185,
  },
  leaderLockText: {
    fontSize: 11.5,
    color: OFFICE_CHAT_PALETTE.inkMuted,
    fontWeight: "500",
    flexShrink: 1,
  },
  warnText: {
    fontSize: 11.5,
    color: OFFICE_CHAT_PALETTE.dangerInk,
    marginLeft: 4,
  },
  mentionBtn: {
    backgroundColor: OFFICE_CHAT_PALETTE.chipBg,
    borderColor: OFFICE_CHAT_PALETTE.chipBorder,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  mentionBtnActive: {
    backgroundColor: OFFICE_CHAT_PALETTE.sageChipBg,
    borderColor: OFFICE_CHAT_PALETTE.sageChipBorder,
  },
  mentionText: {
    fontSize: 12,
    fontWeight: "600",
    color: OFFICE_CHAT_PALETTE.ink,
  },
  mentionTextActive: {
    color: OFFICE_CHAT_PALETTE.sageInk,
  },
  sendBtn: {
    backgroundColor: OFFICE_CHAT_PALETTE.buttonBg,
    borderColor: OFFICE_CHAT_PALETTE.buttonShadow,
    borderWidth: 1,
    borderBottomWidth: 3,
    borderRadius: 9,
    paddingHorizontal: 13,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
  },
  sendBtnCompact: {
    width: 30,
    paddingHorizontal: 0,
    borderRadius: 9,
  },
  sendBtnStopCompact: {
    paddingHorizontal: 9,
    borderRadius: 9,
  },
  sendBtnDisabled: {
    opacity: 0.45,
  },
  sendBtnPressed: {
    opacity: 0.88,
  },
  sendText: {
    color: OFFICE_CHAT_PALETTE.buttonInk,
    fontSize: 13,
    fontWeight: "700",
  },
  sendTextCompact: {
    fontSize: 12,
  },
  stopGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  stopHelpBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: OFFICE_CHAT_PALETTE.chipBg,
    borderColor: OFFICE_CHAT_PALETTE.chipBorder,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  stopHelpBtnActive: {
    backgroundColor: OFFICE_CHAT_PALETTE.sageChipBg,
    borderColor: OFFICE_CHAT_PALETTE.sageChipBorder,
  },
  stopHelpText: {
    fontSize: 12,
    fontWeight: "700",
    color: OFFICE_CHAT_PALETTE.inkMuted,
    lineHeight: 14,
  },
  stopHintBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    backgroundColor: OFFICE_CHAT_PALETTE.chipBg,
    borderColor: OFFICE_CHAT_PALETTE.chipBorder,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  stopHintText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    color: OFFICE_CHAT_PALETTE.inkMuted,
  },
  stopHintClose: {
    fontSize: 12,
    fontWeight: "600",
    color: OFFICE_CHAT_PALETTE.sageInk,
  },
});
