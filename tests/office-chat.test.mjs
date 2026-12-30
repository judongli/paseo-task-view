import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  resolveModelPopoverLayout,
  resolveOfficeAvatar,
  resolveOfficeComposerLayout,
  resolveOfficeModelAccess,
  resolveOfficeModelPopover,
  resolveOfficeSpeakerMeta,
  resolveSecretaryModelState,
} from "../client/secretary-model-logic.ts";
import {
  composerShortcut,
  followChat,
  officeMessage,
  recoverableDraft,
} from "../client/office-logic.ts";

const providers = [
  {
    id: "claude",
    label: "Claude",
    available: true,
    models: [
      {
        id: "claude-sonnet-4",
        label: "Claude Sonnet 4",
        thinkingOptions: [
          { id: "low", label: "低" },
          { id: "high", label: "高" },
        ],
      },
    ],
    modes: [
      { id: "auto", label: "自动" },
      { id: "plan", label: "规划" },
    ],
  },
  {
    id: "offline",
    label: "Offline Provider",
    available: false,
    models: [{ id: "m1", label: "M1", thinkingOptions: [] }],
    modes: [],
  },
];

const profiles = [
  {
    name: "快速秘书",
    provider: "claude",
    model: "claude-sonnet-4",
    modeId: "auto",
    thinkingOptionId: "low",
  },
  {
    name: "深度分析",
    provider: "codex",
    model: "gpt-5",
    modeId: "plan",
    thinkingOptionId: "high",
  },
];

test("resolveSecretaryModelState resolves labels, options, and search filters", () => {
  const empty = resolveSecretaryModelState({
    currentModel: null,
    profiles,
    providers,
    search: "",
  });
  assert.equal(empty.activeModelDisplay, "选择模型");
  assert.equal(empty.filteredProviders.length, 1);
  assert.equal(empty.filteredProviders[0].id, "claude");

  const withProfile = resolveSecretaryModelState({
    currentModel: {
      provider: "claude",
      model: "claude-sonnet-4",
      modeId: "plan",
      thinkingOptionId: "high",
      profileName: "快速秘书",
    },
    profiles,
    providers,
    search: "",
  });
  assert.equal(withProfile.activeModelDisplay, "快速秘书");
  assert.equal(withProfile.activeThinkingLabel, "高");
  assert.equal(withProfile.activeModeLabel, "规划");
  assert.equal(withProfile.thinkingOptions.length, 2);
  assert.equal(withProfile.modeOptions.length, 2);

  const directModel = resolveSecretaryModelState({
    currentModel: {
      provider: "claude",
      model: "claude-sonnet-4",
      modeId: "auto",
      thinkingOptionId: "low",
      profileName: null,
    },
    profiles,
    providers,
    search: "sonnet",
  });
  assert.equal(directModel.activeModelDisplay, "Claude Sonnet 4");
  assert.equal(directModel.filteredProfiles.length, 1);
  assert.equal(directModel.filteredProviders.length, 1);
  assert.equal(directModel.filteredProviders[0].models.length, 1);

  const noMatch = resolveSecretaryModelState({
    currentModel: null,
    profiles,
    providers,
    search: "nonexistent-xyz",
  });
  assert.equal(noMatch.filteredProfiles.length, 0);
  assert.equal(noMatch.filteredProviders.length, 0);
});

test("office model config is editable only when addressing secretary and locked for leaders", () => {
  const leader = { id: "agent-leader-1", name: "小林" };

  // Alone with secretary -> editable
  const alone = resolveOfficeModelAccess({ leader: null, target: "secretary" });
  assert.deepEqual(alone, { editable: true, targetName: "秘书", reason: "secretary" });
  assert.equal(resolveOfficeModelPopover("model", alone.editable), "model");

  // Leader present, normal message -> locked & popover forced closed
  const toLeaderMsg = officeMessage({ text: "方案细节再讲一下" }, leader);
  assert.equal(toLeaderMsg.input.target, leader.id);
  const toLeader = resolveOfficeModelAccess({ leader, target: toLeaderMsg.input.target });
  assert.deepEqual(toLeader, { editable: false, targetName: "小林", reason: "leader-readonly" });
  assert.equal(resolveOfficeModelPopover("model", toLeader.editable), null);
  assert.equal(resolveOfficeModelPopover("thinking", toLeader.editable), null);
  assert.equal(resolveOfficeModelPopover("mode", toLeader.editable), null);

  // Leader present, explicit @秘书 -> editable
  const mentionMsg = officeMessage({ text: "@秘书 帮我切换深度模型" }, leader);
  assert.equal(mentionMsg.input.target, "secretary");
  const mentionAccess = resolveOfficeModelAccess({ leader, target: mentionMsg.input.target });
  assert.deepEqual(mentionAccess, { editable: true, targetName: "秘书", reason: "secretary-mention" });
  assert.equal(resolveOfficeModelPopover("thinking", mentionAccess.editable), "thinking");
});

test("resolveOfficeAvatar assigns distinct pixel sprites and warm backgrounds for user, secretary, and leaders", () => {
  const leader = { id: "ws-login", name: "林川" };
  const cast = new Map([["ws-login", 11]]);

  const user = resolveOfficeAvatar({ role: "user", entryName: "我", leader, cast });
  assert.equal(user.spriteIndex, 0);
  assert.equal(user.backgroundColor, "#ffdfad");

  const sec = resolveOfficeAvatar({ role: "secretary", entryName: "秘书", leader, cast });
  assert.equal(sec.spriteIndex, 1);
  assert.equal(sec.backgroundColor, "#e2ebc8");

  const activeLeader = resolveOfficeAvatar({ role: "leader", entryName: "林川", leader, cast });
  assert.equal(activeLeader.spriteIndex, 11);
  assert.equal(activeLeader.backgroundColor, "#edd7a9");

  // Historical leader after departure still gets deterministic non-boss/secretary sprite
  const pastLeader = resolveOfficeAvatar({ role: "leader", entryName: "阿遥", leader: null, cast });
  assert(pastLeader.spriteIndex >= 2, "leader sprite must not collide with boss (0) or secretary (1)");
  assert.equal(
    pastLeader.spriteIndex,
    resolveOfficeAvatar({ role: "leader", entryName: "阿遥", leader: null, cast }).spriteIndex,
  );
});

test("resolveOfficeComposerLayout adapts cleanly between mobile and desktop widths", () => {
  const mobile = resolveOfficeComposerLayout({ panelWidth: 360, compact: false });
  assert.equal(mobile.isCompact, true);
  assert.equal(mobile.avatarSize, 28);
  assert.equal(mobile.minInputHeight, 24);

  const forcedCompact = resolveOfficeComposerLayout({ panelWidth: 800, compact: true });
  assert.equal(forcedCompact.isCompact, true);

  const desktop = resolveOfficeComposerLayout({ panelWidth: 620, compact: false });
  assert.equal(desktop.isCompact, false);
  assert.equal(desktop.avatarSize, 34);
  assert.equal(desktop.minInputHeight, 40);
  assert.equal(desktop.maxInputHeight, 160);
});

test("office chat preserves scroll-follow, IME shortcut guard, and draft retry without switching recipient on scroll", () => {
  assert.equal(followChat(true, 0, 500, 600), true);
  assert.equal(followChat(true, 120, 400, 450), false);
  assert.equal(composerShortcut({ metaKey: true }), true);
  assert.equal(composerShortcut({ ctrlKey: false, altKey: false, metaKey: false }), false);

  const draft = { text: "@秘书 记一下", reference: "结构图 · 左侧", recipient: "leader-1" };
  const sent = { id: "u-1", draft };
  const failedState = { entries: [{ role: "user", id: "u-1" }], error: "发送超时", busy: false };
  assert.deepEqual(recoverableDraft(failedState, { text: "" }, sent), draft);
});

test("resolveModelPopoverLayout switches to bounded overlay on short or dual-panel mobile heights", () => {
  // Narrow dual-panel: panelHeight ~350, footer ~110 -> availableAbove ~224 (<280) => overlay inside panel
  const dualPhone = resolveModelPopoverLayout({ panelHeight: 350, footerHeight: 110, isCompact: true });
  assert.equal(dualPhone.mode, "overlay");
  assert.equal(dualPhone.maxHeight, 334);
  assert.equal(dualPhone.scrollHandoffInside, true);

  // Very short panel still clamps safely and scrolls handoff inside
  const tiny = resolveModelPopoverLayout({ panelHeight: 180, footerHeight: 100, isCompact: true });
  assert.equal(tiny.mode, "overlay");
  assert.equal(tiny.maxHeight, 164);
  assert.equal(tiny.scrollHandoffInside, true);

  // Tall desktop panel: panelHeight 760, footer 110 -> availableAbove 634 => anchored with cap 420
  const desktop = resolveModelPopoverLayout({ panelHeight: 760, footerHeight: 110, isCompact: false });
  assert.equal(desktop.mode, "anchored");
  assert.equal(desktop.maxHeight, 420);
  assert.equal(desktop.scrollHandoffInside, false);
});

test("resolveOfficeSpeakerMeta avoids duplicate role labels like '秘书 秘书'", () => {
  assert.deepEqual(resolveOfficeSpeakerMeta("secretary", "秘书"), { name: "秘书", roleBadge: null });
  assert.deepEqual(resolveOfficeSpeakerMeta("secretary", "小秘"), { name: "小秘", roleBadge: "秘书" });
  assert.deepEqual(resolveOfficeSpeakerMeta("leader", "负责人"), { name: "负责人", roleBadge: null });
  assert.deepEqual(resolveOfficeSpeakerMeta("leader", "超长任务负责人名称"), {
    name: "超长任务负责人名称",
    roleBadge: "负责人",
  });
});

test("office chat panel preserves all required testIDs and omits native attachments", () => {
  const source = readFileSync(new URL("../client/office-chat-panel.tsx", import.meta.url), "utf8");
  const pickerSource = readFileSync(new URL("../client/secretary-model-picker.tsx", import.meta.url), "utf8");
  for (const id of [
    "office-chat",
    "office-chat-close",
    "office-chat-latest",
    "office-open-material",
    "office-composer-input",
    "office-secretary",
    "office-send",
    "office-transcript-",
    "office-material-",
    "office-leader-model-lock",
    "office-composer-toolbar",
  ]) {
    assert(source.includes(id), `missing required testID: ${id}`);
  }
  assert(pickerSource.includes("-popover-close"), "model picker must provide an accessible close button");
  assert(!source.includes("pastedImages"), "office chat must not include native attachment paste state");
  assert(!source.includes("openFilePreview"), "office chat must not introduce unsupported attachment previews");
  assert(source.includes("■ 停止等待"), "stop button must be labeled '■ 停止等待'");
  assert(!source.includes("■ 停止接收"), "legacy '■ 停止接收' label must be removed");
  assert(!source.includes("仅停止本轮接收，后台可能继续"), "error-like persistent stop banner must be removed");
  assert(source.includes("office-stop-help"), "stop button must provide an accessible mobile-friendly help toggle");
  assert(source.includes("office-stop-hint"), "stop help must render an on-demand explanation");
  assert(source.includes("此条回复不再显示"), "stop explanation must clarify this reply will no longer be displayed");
  assert(source.includes("继续编辑"), "composer error bar must preserve '继续编辑' action");
});
