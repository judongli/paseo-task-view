import type {
  SecretaryCurrentModel,
  SecretaryProfileOption,
  SecretaryProviderOption,
} from "../shared/secretary-contracts";
import type { OfficeEntry, OfficeState } from "../shared/office";
import { leaderSpriteIndex } from "./office-stage-logic";

export type SecretaryModelPopoverKind = "model" | "thinking" | "mode" | null;

export interface SecretaryModelSelection {
  provider: string;
  model?: string | null;
  modeId?: string | null;
  thinkingOptionId?: string | null;
  profileName?: string | null;
}

export function resolveSecretaryModelState({
  currentModel,
  profiles,
  providers,
  search,
}: {
  currentModel: SecretaryCurrentModel | null;
  profiles: readonly SecretaryProfileOption[];
  providers: readonly SecretaryProviderOption[];
  search: string;
}) {
  const activeProvider =
    providers.find((p) => p.id === currentModel?.provider) ?? null;
  const activeModel =
    activeProvider?.models.find((m) => m.id === currentModel?.model) ?? null;
  const thinkingOptions = activeModel?.thinkingOptions ?? [];
  const modeOptions = activeProvider?.modes ?? [];
  const activeThinkingLabel =
    thinkingOptions.find((t) => t.id === currentModel?.thinkingOptionId)?.label ??
    currentModel?.thinkingOptionId ??
    null;
  const activeModeLabel =
    modeOptions.find((m) => m.id === currentModel?.modeId)?.label ??
    currentModel?.modeId ??
    null;
  const activeModelDisplay = currentModel
    ? currentModel.profileName
      ? currentModel.profileName
      : activeModel?.label || currentModel.model || currentModel.provider
    : "选择模型";

  const q = search.trim().toLowerCase();
  const filteredProfiles = profiles.filter((prof) => {
    if (!q) return true;
    return (
      prof.name.toLowerCase().includes(q) ||
      prof.provider.toLowerCase().includes(q) ||
      (prof.model ?? "").toLowerCase().includes(q)
    );
  });
  const filteredProviders = providers
    .filter((p) => p.available)
    .map((p) => ({
      ...p,
      models: p.models.filter((m) => {
        if (!q) return true;
        return (
          m.label.toLowerCase().includes(q) ||
          m.id.toLowerCase().includes(q) ||
          p.label.toLowerCase().includes(q)
        );
      }),
    }))
    .filter((p) => p.models.length > 0 || (!q && p.available));

  return {
    activeProvider,
    activeModel,
    thinkingOptions,
    modeOptions,
    activeThinkingLabel,
    activeModeLabel,
    activeModelDisplay,
    filteredProfiles,
    filteredProviders,
  };
}

export type OfficeModelAccess = {
  editable: boolean;
  targetName: string;
  reason: "secretary" | "secretary-mention" | "leader-readonly";
};

/**
 * Only allow editing the secretary's real model config when the current message
 * is actually addressed to the secretary (either alone with secretary or via `@秘书`).
 * When addressing an invited leader, lock secretary model edits so the user never
 * changes the wrong agent's model by mistake.
 */
export function resolveOfficeModelAccess({
  leader,
  target,
}: {
  leader: OfficeState["leader"];
  target: string;
}): OfficeModelAccess {
  if (!leader) {
    return { editable: true, targetName: "秘书", reason: "secretary" };
  }
  if (target === "secretary") {
    return { editable: true, targetName: "秘书", reason: "secretary-mention" };
  }
  return { editable: false, targetName: leader.name, reason: "leader-readonly" };
}

export function resolveOfficeModelPopover(
  popover: SecretaryModelPopoverKind,
  editable: boolean,
): SecretaryModelPopoverKind {
  return editable ? popover : null;
}

export type OfficeAvatarSpec = {
  spriteIndex: number;
  backgroundColor: string;
  borderColor: string;
  label: string;
};

export function resolveOfficeAvatar({
  role,
  entryName,
  leader,
  cast,
}: {
  role: OfficeEntry["role"];
  entryName: string;
  leader: OfficeState["leader"];
  cast?: ReadonlyMap<string, number>;
}): OfficeAvatarSpec {
  if (role === "user") {
    return {
      spriteIndex: 0,
      backgroundColor: "#ffdfad",
      borderColor: "#c1b484",
      label: "我",
    };
  }
  if (role === "secretary") {
    return {
      spriteIndex: 1,
      backgroundColor: "#e2ebc8",
      borderColor: "#c1b484",
      label: entryName || "秘书",
    };
  }
  const spriteKey = leader && leader.name === entryName ? leader.id : entryName || "leader";
  return {
    spriteIndex: leaderSpriteIndex(spriteKey, cast),
    backgroundColor: "#edd7a9",
    borderColor: "#b98c55",
    label: entryName || "负责人",
  };
}

export function resolveOfficeComposerLayout({
  panelWidth,
  compact,
}: {
  panelWidth: number;
  compact: boolean;
}) {
  const isCompact = compact || (panelWidth > 0 && panelWidth < 460);
  return {
    isCompact,
    avatarSize: isCompact ? 28 : 34,
    minInputHeight: isCompact ? 24 : 40,
    maxInputHeight: isCompact ? 112 : 160,
  };
}

export type ModelPopoverLayout = {
  mode: "anchored" | "overlay";
  maxHeight: number;
  scrollHandoffInside: boolean;
};

/**
 * Constrain the model/thinking/mode popover to the actual panel height so its
 * top search bar, options list, handoff action, and close button are never
 * clipped in short or dual-panel mobile layouts.
 */
export function resolveModelPopoverLayout({
  panelHeight,
  footerHeight,
  isCompact,
}: {
  panelHeight: number;
  footerHeight: number;
  isCompact: boolean;
}): ModelPopoverLayout {
  if (panelHeight <= 0) {
    return {
      mode: "anchored",
      maxHeight: isCompact ? 320 : 400,
      scrollHandoffInside: isCompact,
    };
  }
  const availableAbove = Math.max(0, panelHeight - footerHeight - 16);
  const overlayMax = Math.max(140, panelHeight - 16);
  if (availableAbove < 280) {
    return {
      mode: "overlay",
      maxHeight: overlayMax,
      scrollHandoffInside: overlayMax < 360,
    };
  }
  const anchoredMax = Math.min(420, availableAbove);
  return {
    mode: "anchored",
    maxHeight: anchoredMax,
    scrollHandoffInside: anchoredMax < 360,
  };
}

export function resolveOfficeSpeakerMeta(
  role: OfficeEntry["role"],
  entryName: string,
): { name: string; roleBadge: string | null } {
  const fallback = role === "secretary" ? "秘书" : role === "leader" ? "负责人" : "我";
  const name = entryName.trim() || fallback;
  if (role === "secretary") {
    return { name, roleBadge: name === "秘书" ? null : "秘书" };
  }
  if (role === "leader") {
    return { name, roleBadge: name === "负责人" ? null : "负责人" };
  }
  return { name, roleBadge: null };
}
