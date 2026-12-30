import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import {
  getSecretaryModelCatalogRpc,
  handoffSecretarySessionRpc,
  updateSecretaryModelRpc,
  type SecretaryCurrentModel,
  type SecretaryProfileOption,
  type SecretaryProviderOption,
} from "../shared/secretary-contracts";
import {
  resolveOfficeModelPopover,
  resolveSecretaryModelState,
  type SecretaryModelPopoverKind,
  type SecretaryModelSelection,
} from "./secretary-model-logic";

// Let nested horizontal scrollers consume gestures even at their edges.
export const isolatedHorizontalScroll =
  Platform.OS === "web"
    ? ({ overscrollBehaviorX: "contain", touchAction: "pan-x" } as never)
    : undefined;

export function ComposerToolbarLeft({
  compact,
  testID = "secretary-composer-toolbar",
  children,
}: {
  compact: boolean;
  testID?: string;
  children: React.ReactNode;
}) {
  if (!compact) {
    return <View style={styles.nativeToolbarLeft}>{children}</View>;
  }
  return (
    <View style={styles.compactToolbarClip} testID={testID}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        style={[styles.compactToolbarScroll, isolatedHorizontalScroll]}
        contentContainerStyle={styles.nativeToolbarLeftContent}
      >
        {children}
      </ScrollView>
    </View>
  );
}

export interface SecretaryModelPalette {
  popoverBg: string;
  popoverBorder: string;
  rowHoverBg: string;
  triggerActiveBg: string;
  foreground: string;
  foregroundMuted: string;
  accent: string;
  handoffBg: string;
  handoffBorder: string;
}

export function defaultModelPalette(theme: PluginTheme): SecretaryModelPalette {
  return {
    popoverBg: theme.colors.surface0,
    popoverBorder: theme.colors.border,
    rowHoverBg: theme.colors.surface1,
    triggerActiveBg: theme.colors.surface2,
    foreground: theme.colors.foreground,
    foregroundMuted: theme.colors.foregroundMuted,
    accent: theme.colors.accent,
    handoffBg: theme.colors.surface2,
    handoffBorder: theme.colors.border,
  };
}

export function useSecretaryModelConfig({
  enabled = true,
  editable = true,
  onFeedback,
  onUpdated,
}: {
  enabled?: boolean;
  editable?: boolean;
  onFeedback?: (message: string) => void;
  onUpdated?: () => void;
}) {
  const fetchModelCatalog = useRpc(getSecretaryModelCatalogRpc);
  const updateModelRpc = useRpc(updateSecretaryModelRpc);
  const handoffSessionRpc = useRpc(handoffSecretarySessionRpc);

  const [openPopover, setOpenPopoverState] = useState<SecretaryModelPopoverKind>(null);
  const [modelSearch, setModelSearch] = useState("");
  const [currentModel, setCurrentModel] = useState<SecretaryCurrentModel | null>(null);
  const [profiles, setProfiles] = useState<readonly SecretaryProfileOption[]>([]);
  const [providers, setProviders] = useState<readonly SecretaryProviderOption[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [savingModel, setSavingModel] = useState(false);
  const [handoffing, setHandoffing] = useState(false);

  const loadCatalog = useCallback(async () => {
    setLoadingModels(true);
    try {
      const res = await fetchModelCatalog({});
      setCurrentModel(res.current);
      setProfiles(res.profiles);
      setProviders(res.providers);
    } catch {
      // Non-fatal: catalog will be retried when popover opens.
    } finally {
      setLoadingModels(false);
    }
  }, [fetchModelCatalog]);

  useEffect(() => {
    if (!enabled) return;
    void loadCatalog();
  }, [enabled, loadCatalog]);

  useEffect(() => {
    if (!editable) {
      setOpenPopoverState(null);
      setModelSearch("");
    }
  }, [editable]);

  const effectivePopover = resolveOfficeModelPopover(openPopover, editable);

  const setOpenPopover = useCallback(
    (next: SecretaryModelPopoverKind | ((prev: SecretaryModelPopoverKind) => SecretaryModelPopoverKind)) => {
      if (!editable) {
        setOpenPopoverState(null);
        return;
      }
      setOpenPopoverState((prev) => {
        const resolvedNext = typeof next === "function" ? next(prev) : next;
        if (resolvedNext === "model") void loadCatalog();
        return resolvedNext;
      });
    },
    [editable, loadCatalog],
  );

  const selectModel = useCallback(
    async (selection: SecretaryModelSelection) => {
      if (!editable || savingModel) return;
      setSavingModel(true);
      try {
        const res = await updateModelRpc({
          provider: selection.provider,
          model: selection.model ?? null,
          modeId: selection.modeId ?? null,
          thinkingOptionId: selection.thinkingOptionId ?? null,
          profileName: selection.profileName ?? null,
        });
        setCurrentModel(res.current);
        setOpenPopoverState(null);
        setModelSearch("");
        const label =
          res.current.profileName ||
          (res.current.model ? `${res.current.provider}/${res.current.model}` : res.current.provider);
        onFeedback?.(
          res.recreated
            ? `秘书已切换至 ${label}（新会话已就绪）`
            : `秘书模型已切换至 ${label}`,
        );
        onUpdated?.();
      } catch (e) {
        onFeedback?.(e instanceof Error ? e.message : String(e));
      } finally {
        setSavingModel(false);
      }
    },
    [editable, onFeedback, onUpdated, savingModel, updateModelRpc],
  );

  const handoffSession = useCallback(async () => {
    if (!editable || handoffing || savingModel) return;
    setHandoffing(true);
    try {
      const res = await handoffSessionRpc({});
      setOpenPopoverState(null);
      onUpdated?.();
      onFeedback?.(`✦ 已压缩交接至新会话（v${res.promptVersion}）`);
    } catch (e) {
      onFeedback?.(e instanceof Error ? e.message : String(e));
    } finally {
      setHandoffing(false);
    }
  }, [editable, handoffSessionRpc, handoffing, onFeedback, onUpdated, savingModel]);

  const resolved = useMemo(
    () =>
      resolveSecretaryModelState({
        currentModel,
        profiles,
        providers,
        search: modelSearch,
      }),
    [currentModel, profiles, providers, modelSearch],
  );

  return {
    currentModel,
    profiles,
    providers,
    loadingModels,
    savingModel,
    handoffing,
    openPopover: effectivePopover,
    setOpenPopover,
    modelSearch,
    setModelSearch,
    loadCatalog,
    selectModel,
    handoffSession,
    resolved,
  };
}

export type SecretaryModelConfigHandle = ReturnType<typeof useSecretaryModelConfig>;

export function SecretaryModelPopovers({
  config,
  palette,
  isCompact,
  showHandoff = true,
  testIDPrefix = "secretary",
  mode = "anchored",
  maxHeight,
  scrollHandoffInside = false,
}: {
  config: SecretaryModelConfigHandle;
  palette: SecretaryModelPalette;
  isCompact: boolean;
  showHandoff?: boolean;
  testIDPrefix?: string;
  mode?: "anchored" | "overlay";
  maxHeight?: number;
  scrollHandoffInside?: boolean;
}) {
  const {
    currentModel,
    providers,
    loadingModels,
    savingModel,
    handoffing,
    openPopover,
    setOpenPopover,
    modelSearch,
    setModelSearch,
    selectModel,
    handoffSession,
    resolved,
  } = config;
  const { thinkingOptions, modeOptions, filteredProfiles, filteredProviders } = resolved;

  if (!openPopover) return null;

  const isOverlay = mode === "overlay";
  const closePopover = () => setOpenPopover(null);

  const handoffSection = showHandoff ? (
    <View
      style={[styles.popoverFooterSection, { borderTopColor: palette.popoverBorder }]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="压缩并交接新会话"
        accessibilityState={{ disabled: handoffing || savingModel, busy: handoffing }}
        testID={`${testIDPrefix}-handoff-btn`}
        disabled={handoffing || savingModel}
        onPress={() => void handoffSession()}
        style={({ pressed }) => [
          styles.popoverHandoffBtn,
          {
            backgroundColor: palette.handoffBg,
            borderColor: palette.handoffBorder,
            opacity: handoffing || savingModel ? 0.65 : pressed ? 0.82 : 1,
          },
        ]}
      >
        <Text style={[styles.popoverHandoffBtnTitle, { color: palette.foreground }]}>
          {handoffing ? "正在压缩交接…" : "压缩并交接新会话"}
        </Text>
        <Text style={[styles.popoverHandoffBtnSub, { color: palette.foregroundMuted }]}>
          提炼近期对话摘要并换用最新提示词，待办/随记/长期记忆全部保留
        </Text>
      </Pressable>
    </View>
  ) : null;

  const wrapOverlay = (node: React.ReactNode) =>
    isOverlay ? (
      <View style={styles.overlayLayer}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭弹层"
          onPress={closePopover}
          style={styles.overlayBackdrop}
        />
        {node}
      </View>
    ) : (
      node
    );

  if (openPopover === "model") {
    return wrapOverlay(
      <View
        testID={`${testIDPrefix}-model-popover`}
        style={[
          isOverlay ? styles.overlayPopover : styles.floatingPopover,
          !isOverlay && (isCompact ? styles.compactPopoverWidth : styles.modelPopoverWidth),
          maxHeight ? { maxHeight } : null,
          {
            backgroundColor: palette.popoverBg,
            borderColor: palette.popoverBorder,
          },
        ]}
      >
        <View style={[styles.popoverSearchRow, { borderBottomColor: palette.popoverBorder }]}>
          <Text style={[styles.popoverSearchIcon, { color: palette.foregroundMuted }]}>⌕</Text>
          <TextInput
            value={modelSearch}
            onChangeText={setModelSearch}
            placeholder="搜索模型..."
            placeholderTextColor={palette.foregroundMuted}
            style={[styles.popoverSearchInput, { color: palette.foreground }]}
          />
          {modelSearch ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="清空搜索"
              onPress={() => setModelSearch("")}
              hitSlop={6}
            >
              <Text style={[styles.popoverCloseText, { color: palette.foregroundMuted }]}>⌫</Text>
            </Pressable>
          ) : null}
          <Pressable
            testID={`${testIDPrefix}-popover-close`}
            accessibilityRole="button"
            accessibilityLabel="关闭模型选择"
            onPress={closePopover}
            hitSlop={6}
            style={styles.popoverCloseBtn}
          >
            <Text style={[styles.popoverCloseText, { color: palette.foregroundMuted }]}>×</Text>
          </Pressable>
        </View>

        {loadingModels && providers.length === 0 ? (
          <View style={styles.popoverLoadingRow}>
            <ActivityIndicator size="small" color={palette.accent} />
            <Text style={[styles.popoverMutedText, { color: palette.foregroundMuted }]}>
              加载模型列表…
            </Text>
          </View>
        ) : (
          <ScrollView
            style={styles.popoverScroll}
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {filteredProfiles.length > 0 ? (
              <View style={styles.popoverGroup}>
                <Text style={[styles.popoverGroupHeader, { color: palette.foreground }]}>
                  智能体配置文件
                </Text>
                {filteredProfiles.map((prof) => {
                  const isSelected = currentModel?.profileName === prof.name;
                  return (
                    <Pressable
                      key={`prof-${prof.name}`}
                      disabled={savingModel}
                      onPress={() =>
                        void selectModel({
                          provider: prof.provider,
                          model: prof.model,
                          modeId: prof.modeId,
                          thinkingOptionId: prof.thinkingOptionId,
                          profileName: prof.name,
                        })
                      }
                      style={({ pressed }) => [
                        styles.popoverRow,
                        {
                          backgroundColor:
                            isSelected || pressed ? palette.rowHoverBg : "transparent",
                        },
                      ]}
                    >
                      <Text style={[styles.popoverGlyph, { color: palette.foregroundMuted }]}>
                        ✦
                      </Text>
                      <View style={styles.popoverRowMain}>
                        <Text
                          numberOfLines={1}
                          style={[styles.popoverRowTitle, { color: palette.foreground }]}
                        >
                          {prof.name}
                        </Text>
                        <Text
                          numberOfLines={1}
                          style={[styles.popoverRowSub, { color: palette.foregroundMuted }]}
                        >
                          {prof.model ? `${prof.provider}/${prof.model}` : prof.provider}
                        </Text>
                      </View>
                      {isSelected ? (
                        <Text style={[styles.popoverCheck, { color: palette.accent }]}>✓</Text>
                      ) : null}
                    </Pressable>
                  );
                })}
              </View>
            ) : null}

            {filteredProviders.map((prov, pIdx) => (
              <View
                key={prov.id}
                style={[
                  styles.popoverGroup,
                  pIdx > 0 || filteredProfiles.length > 0
                    ? { borderTopWidth: 1, borderTopColor: palette.popoverBorder }
                    : null,
                ]}
              >
                <Text style={[styles.popoverGroupHeader, { color: palette.foreground }]}>
                  {prov.label}
                </Text>
                {prov.models.length === 0 ? (
                  <Pressable
                    disabled={savingModel}
                    onPress={() =>
                      void selectModel({
                        provider: prov.id,
                        model: null,
                        profileName: null,
                      })
                    }
                    style={({ pressed }) => [
                      styles.popoverRow,
                      { backgroundColor: pressed ? palette.rowHoverBg : "transparent" },
                    ]}
                  >
                    <Text style={[styles.popoverGlyph, { color: palette.foregroundMuted }]}>
                      {prov.label.slice(0, 1).toUpperCase()}
                    </Text>
                    <Text style={[styles.popoverRowTitle, { color: palette.foreground }]}>
                      默认模型
                    </Text>
                  </Pressable>
                ) : (
                  prov.models.map((m) => {
                    const isSelected =
                      !currentModel?.profileName &&
                      currentModel?.provider === prov.id &&
                      currentModel?.model === m.id;
                    return (
                      <Pressable
                        key={`${prov.id}-${m.id}`}
                        disabled={savingModel}
                        onPress={() =>
                          void selectModel({
                            provider: prov.id,
                            model: m.id,
                            modeId:
                              currentModel?.provider === prov.id
                                ? currentModel?.modeId
                                : prov.modes[0]?.id ?? null,
                            thinkingOptionId:
                              m.thinkingOptions.find(
                                (t) => t.id === currentModel?.thinkingOptionId,
                              )?.id ??
                              m.thinkingOptions[0]?.id ??
                              null,
                            profileName: null,
                          })
                        }
                        style={({ pressed }) => [
                          styles.popoverRow,
                          {
                            backgroundColor:
                              isSelected || pressed ? palette.rowHoverBg : "transparent",
                          },
                        ]}
                      >
                        <Text style={[styles.popoverGlyph, { color: palette.foregroundMuted }]}>
                          {prov.label.slice(0, 1).toUpperCase()}
                        </Text>
                        <View style={styles.popoverRowMain}>
                          <Text
                            numberOfLines={1}
                            style={[styles.popoverRowTitle, { color: palette.foreground }]}
                          >
                            {m.label}
                          </Text>
                          {m.id !== m.label ? (
                            <Text
                              numberOfLines={1}
                              style={[styles.popoverRowSub, { color: palette.foregroundMuted }]}
                            >
                              {m.id}
                            </Text>
                          ) : null}
                        </View>
                        {isSelected ? (
                          <Text style={[styles.popoverCheck, { color: palette.accent }]}>✓</Text>
                        ) : null}
                      </Pressable>
                    );
                  })
                )}
              </View>
            ))}

            {scrollHandoffInside ? handoffSection : null}
          </ScrollView>
        )}

        {!scrollHandoffInside ? handoffSection : null}
      </View>,
    );
  }

  if (openPopover === "thinking" && thinkingOptions.length > 0 && currentModel) {
    return wrapOverlay(
      <View
        testID={`${testIDPrefix}-thinking-popover`}
        style={[
          isOverlay ? styles.overlayPopover : styles.floatingPopover,
          !isOverlay &&
            (isCompact
              ? [styles.compactPopoverWidth, styles.smallPopoverPadding]
              : [styles.smallPopoverWidth, { left: 100 }]),
          maxHeight ? { maxHeight } : null,
          {
            backgroundColor: palette.popoverBg,
            borderColor: palette.popoverBorder,
          },
        ]}
      >
        <View style={[styles.popoverHeaderRow, { borderBottomColor: palette.popoverBorder }]}>
          <Text
            style={[
              styles.popoverGroupHeader,
              styles.popoverHeaderTitle,
              { color: palette.foregroundMuted, fontSize: 12 },
            ]}
          >
            思考深度
          </Text>
          <Pressable
            testID={`${testIDPrefix}-popover-close`}
            accessibilityRole="button"
            accessibilityLabel="关闭思考深度"
            onPress={closePopover}
            hitSlop={6}
            style={styles.popoverCloseBtn}
          >
            <Text style={[styles.popoverCloseText, { color: palette.foregroundMuted }]}>×</Text>
          </Pressable>
        </View>
        <ScrollView style={styles.popoverScroll} nestedScrollEnabled showsVerticalScrollIndicator={false}>
          {thinkingOptions.map((opt) => {
            const isSelected = currentModel.thinkingOptionId === opt.id;
            return (
              <Pressable
                key={opt.id}
                disabled={savingModel}
                onPress={() =>
                  void selectModel({
                    provider: currentModel.provider,
                    model: currentModel.model,
                    modeId: currentModel.modeId,
                    thinkingOptionId: opt.id,
                    profileName: currentModel.profileName,
                  })
                }
                style={({ pressed }) => [
                  styles.popoverRow,
                  {
                    backgroundColor:
                      isSelected || pressed ? palette.rowHoverBg : "transparent",
                  },
                ]}
              >
                <Text
                  style={[styles.popoverRowTitle, { color: palette.foreground, flex: 1 }]}
                >
                  {opt.label}
                </Text>
                {isSelected ? (
                  <Text style={[styles.popoverCheck, { color: palette.accent }]}>✓</Text>
                ) : null}
              </Pressable>
            );
          })}
        </ScrollView>
      </View>,
    );
  }

  if (openPopover === "mode" && modeOptions.length > 0 && currentModel) {
    return wrapOverlay(
      <View
        testID={`${testIDPrefix}-mode-popover`}
        style={[
          isOverlay ? styles.overlayPopover : styles.floatingPopover,
          !isOverlay &&
            (isCompact
              ? [styles.compactPopoverWidth, styles.smallPopoverPadding]
              : [styles.smallPopoverWidth, { left: 180 }]),
          maxHeight ? { maxHeight } : null,
          {
            backgroundColor: palette.popoverBg,
            borderColor: palette.popoverBorder,
          },
        ]}
      >
        <View style={[styles.popoverHeaderRow, { borderBottomColor: palette.popoverBorder }]}>
          <Text
            style={[
              styles.popoverGroupHeader,
              styles.popoverHeaderTitle,
              { color: palette.foregroundMuted, fontSize: 12 },
            ]}
          >
            运行模式
          </Text>
          <Pressable
            testID={`${testIDPrefix}-popover-close`}
            accessibilityRole="button"
            accessibilityLabel="关闭运行模式"
            onPress={closePopover}
            hitSlop={6}
            style={styles.popoverCloseBtn}
          >
            <Text style={[styles.popoverCloseText, { color: palette.foregroundMuted }]}>×</Text>
          </Pressable>
        </View>
        <ScrollView style={styles.popoverScroll} nestedScrollEnabled showsVerticalScrollIndicator={false}>
          {modeOptions.map((m) => {
            const isSelected = currentModel.modeId === m.id;
            return (
              <Pressable
                key={m.id}
                disabled={savingModel}
                onPress={() =>
                  void selectModel({
                    provider: currentModel.provider,
                    model: currentModel.model,
                    modeId: m.id,
                    thinkingOptionId: currentModel.thinkingOptionId,
                    profileName: currentModel.profileName,
                  })
                }
                style={({ pressed }) => [
                  styles.popoverRow,
                  {
                    backgroundColor:
                      isSelected || pressed ? palette.rowHoverBg : "transparent",
                  },
                ]}
              >
                <Text
                  style={[styles.popoverRowTitle, { color: palette.foreground, flex: 1 }]}
                >
                  {m.label}
                </Text>
                {isSelected ? (
                  <Text style={[styles.popoverCheck, { color: palette.accent }]}>✓</Text>
                ) : null}
              </Pressable>
            );
          })}
        </ScrollView>
      </View>,
    );
  }

  return null;
}

export function SecretaryModelTriggers({
  config,
  palette,
  isCompact,
  testIDPrefix = "secretary",
}: {
  config: SecretaryModelConfigHandle;
  palette: SecretaryModelPalette;
  isCompact: boolean;
  testIDPrefix?: string;
}) {
  const { openPopover, setOpenPopover, savingModel, resolved } = config;
  const {
    thinkingOptions,
    modeOptions,
    activeThinkingLabel,
    activeModeLabel,
    activeModelDisplay,
  } = resolved;

  return (
    <>
      <Pressable
        testID={`${testIDPrefix}-model-trigger`}
        accessibilityRole="button"
        accessibilityLabel="选择秘书模型"
        disabled={savingModel}
        onPress={() => setOpenPopover((prev) => (prev === "model" ? null : "model"))}
        style={({ pressed }) => [
          styles.nativeGhostTrigger,
          isCompact && styles.compactGhostTrigger,
          {
            backgroundColor:
              openPopover === "model" || pressed ? palette.triggerActiveBg : "transparent",
          },
        ]}
      >
        <Text
          numberOfLines={1}
          style={[styles.nativeModelLabel, { color: palette.foreground }]}
        >
          {activeModelDisplay}
        </Text>
        <Text style={[styles.nativeChevron, { color: palette.foregroundMuted }]}>⌄</Text>
      </Pressable>

      {thinkingOptions.length > 0 ? (
        <Pressable
          testID={`${testIDPrefix}-thinking-trigger`}
          accessibilityRole="button"
          accessibilityLabel="选择思考深度"
          disabled={savingModel}
          onPress={() => setOpenPopover((prev) => (prev === "thinking" ? null : "thinking"))}
          style={({ pressed }) => [
            styles.nativeGhostTrigger,
            isCompact && styles.compactGhostTrigger,
            {
              backgroundColor:
                openPopover === "thinking" || pressed
                  ? palette.triggerActiveBg
                  : "transparent",
            },
          ]}
        >
          <Text
            numberOfLines={1}
            style={[styles.nativeThinkingLabel, { color: palette.foregroundMuted }]}
          >
            {activeThinkingLabel || thinkingOptions[0]?.label}
          </Text>
          <Text style={[styles.nativeChevron, { color: palette.foregroundMuted }]}>⌄</Text>
        </Pressable>
      ) : null}

      {modeOptions.length > 0 ? (
        <Pressable
          testID={`${testIDPrefix}-mode-trigger`}
          accessibilityRole="button"
          accessibilityLabel="选择运行模式"
          disabled={savingModel}
          onPress={() => setOpenPopover((prev) => (prev === "mode" ? null : "mode"))}
          style={({ pressed }) => [
            styles.nativeGhostTrigger,
            isCompact && styles.compactGhostTrigger,
            {
              backgroundColor:
                openPopover === "mode" || pressed ? palette.triggerActiveBg : "transparent",
            },
          ]}
        >
          <Text
            numberOfLines={1}
            style={[styles.nativeThinkingLabel, { color: palette.foregroundMuted }]}
          >
            {activeModeLabel || modeOptions[0]?.label}
          </Text>
          <Text style={[styles.nativeChevron, { color: palette.foregroundMuted }]}>⌄</Text>
        </Pressable>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  nativeToolbarLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginLeft: -4,
  },
  compactToolbarClip: {
    flex: 1,
    minWidth: 0,
    height: 28,
    marginRight: 6,
    overflow: "hidden",
  },
  compactToolbarScroll: {
    flex: 1,
    minWidth: 0,
  },
  nativeToolbarLeftContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  nativeGhostTrigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 28,
    paddingHorizontal: 8,
    borderRadius: 8,
    maxWidth: 190,
  },
  compactGhostTrigger: {
    paddingHorizontal: 6,
    maxWidth: 150,
  },
  nativeModelLabel: {
    fontSize: 12.5,
    fontWeight: "600",
    flexShrink: 1,
  },
  nativeThinkingLabel: {
    fontSize: 12,
    flexShrink: 1,
  },
  nativeChevron: {
    fontSize: 10,
    marginTop: 1,
  },
  overlayLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 90,
    padding: 8,
    justifyContent: "flex-end",
  },
  overlayBackdrop: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(71, 54, 37, 0.24)",
  },
  overlayPopover: {
    width: "100%",
    borderRadius: 12,
    borderWidth: 1.5,
    zIndex: 91,
    overflow: "hidden",
    ...(Platform.OS === "web"
      ? ({ boxShadow: "0 8px 24px rgba(89, 53, 27, 0.28)" } as object)
      : {
          shadowColor: "#59351b",
          shadowOpacity: 0.28,
          shadowOffset: { width: 0, height: 6 },
          shadowRadius: 12,
          elevation: 10,
        }),
  },
  floatingPopover: {
    position: "absolute",
    bottom: "100%",
    left: 0,
    marginBottom: 8,
    borderRadius: 12,
    borderWidth: 1.5,
    zIndex: 80,
    overflow: "hidden",
    ...(Platform.OS === "web"
      ? ({ boxShadow: "0 8px 24px rgba(89, 53, 27, 0.22)" } as object)
      : {
          shadowColor: "#59351b",
          shadowOpacity: 0.22,
          shadowOffset: { width: 0, height: 6 },
          shadowRadius: 12,
          elevation: 8,
        }),
  },
  modelPopoverWidth: {
    width: 320,
    maxWidth: "100%",
  },
  compactPopoverWidth: {
    left: 0,
    right: 0,
    width: undefined,
  },
  smallPopoverWidth: {
    minWidth: 156,
    maxWidth: 230,
    paddingBottom: 4,
  },
  smallPopoverPadding: {
    paddingBottom: 4,
  },
  popoverHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 12,
    paddingRight: 8,
    minHeight: 34,
    borderBottomWidth: 1,
    flexShrink: 0,
  },
  popoverHeaderTitle: {
    paddingHorizontal: 0,
    paddingTop: 0,
    paddingBottom: 0,
  },
  popoverSearchRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 12,
    paddingRight: 8,
    height: 38,
    borderBottomWidth: 1,
    gap: 6,
    flexShrink: 0,
  },
  popoverSearchIcon: {
    fontSize: 15,
  },
  popoverSearchInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    paddingVertical: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    ...(Platform.OS === "web"
      ? ({ outline: "none", outlineStyle: "none", boxShadow: "none" } as object)
      : {}),
  },
  popoverCloseBtn: {
    width: 24,
    height: 24,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  popoverCloseText: {
    fontSize: 16,
    lineHeight: 18,
    fontWeight: "600",
  },
  popoverLoadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 12,
  },
  popoverMutedText: {
    fontSize: 12.5,
  },
  popoverScroll: {
    flexShrink: 1,
    minHeight: 0,
  },
  popoverGroup: {
    paddingVertical: 4,
  },
  popoverGroupHeader: {
    fontSize: 12,
    fontWeight: "700",
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 4,
  },
  popoverRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 7,
    gap: 8,
  },
  popoverGlyph: {
    width: 16,
    textAlign: "center",
    fontSize: 12,
    fontWeight: "700",
    flexShrink: 0,
  },
  popoverRowMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "baseline",
    gap: 6,
  },
  popoverRowTitle: {
    fontSize: 13,
    fontWeight: "500",
    flexShrink: 0,
  },
  popoverRowSub: {
    fontSize: 11.5,
    flexShrink: 1,
  },
  popoverCheck: {
    fontSize: 13,
    fontWeight: "700",
    flexShrink: 0,
  },
  popoverFooterSection: {
    borderTopWidth: 1,
    marginTop: 4,
    paddingTop: 6,
    paddingHorizontal: 8,
    paddingBottom: 6,
  },
  popoverHandoffBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 2,
  },
  popoverHandoffBtnTitle: {
    fontSize: 12,
    fontWeight: "600",
  },
  popoverHandoffBtnSub: {
    fontSize: 11,
    lineHeight: 15,
  },
});
