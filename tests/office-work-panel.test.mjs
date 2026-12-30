import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  closeOfficeBoard,
  initialOfficeLeftState,
  openOfficeChatForReference,
  openOfficeMaterial,
  openOfficePlans,
  openOfficeWork,
  selectOfficeWorkSection,
  syncOfficeLeftState,
} from "../client/office-stage-logic.ts";
import {
  buildOfficeInviteDraft,
  buildPendingMatters,
  formatMatterReference,
} from "../client/office-work-panel-logic.ts";
import { emptyDraft } from "../client/office-logic.ts";

function makeLeader(overrides = {}) {
  return {
    entry: {
      workspaceId: "ws-1",
      workspaceTitle: "登录改版",
      liveState: "idle",
      runningAgentCount: 0,
      runningWorkerCount: 0,
      activityLabel: null,
      startedAt: null,
      done: 0,
      total: 0,
      updatedAt: "2026-12-28T10:00:00.000Z",
      autonomous: false,
      ...(overrides.entry ?? {}),
    },
    things: overrides.things ?? [],
    focusThingId: overrides.focusThingId ?? null,
  };
}

test("folder always opens work panel, bubble opens plans, and independent work close never auto-reopens", () => {
  assert.equal(initialOfficeLeftState.section, "plans");
  let state = syncOfficeLeftState(initialOfficeLeftState, undefined, true);
  assert.equal(state.panels.boardOpen, false);
  assert.equal(state.tab, "work");

  // Folder / chat-folder opens work panel directly.
  state = openOfficeWork(state);
  assert.equal(state.panels.boardOpen, true);
  assert.equal(state.tab, "work");
  assert.equal(state.section, "plans");
  state = selectOfficeWorkSection(state, "pending");
  assert.equal(openOfficeWork(state), state);
  assert.equal(state.section, "pending");

  // Closing work panel independently keeps it closed across polls.
  state = closeOfficeBoard(state);
  assert.equal(state.panels.boardOpen, false);
  assert.equal(syncOfficeLeftState(state, undefined, true), state);
  state = openOfficeWork(state);
  assert.equal(state.panels.boardOpen, true);
  assert.equal(state.section, "plans");

  // Even if an old action id is still tracked, closing work panel independently does not auto-reopen it.
  const withActionClosed = closeOfficeBoard({
    panels: { boardOpen: true, chatOpen: true, lastActionId: "show-old", synced: true },
    tab: "work",
    section: "todo",
    restoreWorkOnEnd: false,
  });
  assert.equal(withActionClosed.panels.boardOpen, false);
  assert.equal(withActionClosed.panels.lastActionId, "show-old");
  assert.equal(syncOfficeLeftState(withActionClosed, "show-old", true), withActionClosed);

  // Secretary bubble calls onOpenPlans -> opens work panel directly on plans section.
  state = openOfficePlans(withActionClosed);
  assert.equal(state.panels.boardOpen, true);
  assert.equal(state.tab, "work");
  assert.equal(state.section, "plans");
});

test("presentation or material card enters workbench and restores prior work panel on end or close", () => {
  let state = syncOfficeLeftState(initialOfficeLeftState, undefined, true);
  state = openOfficeWork(state);
  state = selectOfficeWorkSection(state, "todo");
  assert.equal(state.tab, "work");
  assert.equal(state.section, "todo");

  // New lecture arrives -> auto-switches to material and remembers restoreWorkOnEnd.
  state = syncOfficeLeftState(state, "show-1", true);
  assert.equal(state.panels.boardOpen, true);
  assert.equal(state.tab, "material");
  assert.equal(state.section, "todo");
  assert.equal(state.restoreWorkOnEnd, true);

  // Follow-up point event keeps restoreWorkOnEnd intact.
  state = syncOfficeLeftState(state, "point-2", true);
  assert.equal(state.tab, "material");
  assert.equal(state.restoreWorkOnEnd, true);

  // Lecture ends -> restores original work panel and todo section.
  state = syncOfficeLeftState(state, undefined, true);
  assert.equal(state.panels.boardOpen, true);
  assert.equal(state.tab, "work");
  assert.equal(state.section, "todo");
  assert.equal(state.restoreWorkOnEnd, false);

  // Clicking a material card while work panel is open -> enters workbench and remembers restoreWorkOnEnd.
  state = openOfficeMaterial(state, "show-card");
  assert.equal(state.panels.boardOpen, true);
  assert.equal(state.tab, "material");
  assert.equal(state.restoreWorkOnEnd, true);

  // Closing the Board -> restores the previously open work panel instead of folding closed.
  state = closeOfficeBoard(state);
  assert.equal(state.panels.boardOpen, true);
  assert.equal(state.tab, "work");
  assert.equal(state.section, "todo");
  assert.equal(state.restoreWorkOnEnd, false);

  // Now closing work panel independently folds closed and stays closed.
  state = closeOfficeBoard(state);
  assert.equal(state.panels.boardOpen, false);
  assert.equal(syncOfficeLeftState(state, undefined, true), state);
});

test("material starting from closed state folds cleanly on end or close", () => {
  // Case 1: closed -> lecture starts -> lecture ends -> folds closed.
  let state = syncOfficeLeftState(initialOfficeLeftState, undefined, true);
  state = syncOfficeLeftState(state, "show-1", true);
  assert.equal(state.panels.boardOpen, true);
  assert.equal(state.tab, "material");
  assert.equal(state.restoreWorkOnEnd, false);

  state = syncOfficeLeftState(state, undefined, true);
  assert.equal(state.panels.boardOpen, false);

  // Case 2: closed -> material card opened -> Board closed -> folds closed.
  state = openOfficeMaterial(state, "show-3");
  assert.equal(state.tab, "material");
  assert.equal(state.restoreWorkOnEnd, false);
  state = openOfficeChatForReference(state);
  assert.equal(state.panels.chatOpen, true);
  state = closeOfficeBoard(state);
  assert.equal(state.panels.boardOpen, false);
  assert.equal(state.restoreWorkOnEnd, false);
});

test("office-work-panel enforces mutually exclusive layers, single-row work header, no double material header, and conditional chat button", () => {
  const src = readFileSync(resolve(process.cwd(), "client/office-work-panel.tsx"), "utf8");
  assert(!src.includes("office-left-tab-work"), "must not render mutual work/material tab");
  assert(!src.includes("office-left-tab-material"), "must not render mutual work/material tab");
  assert(!src.includes("office-material-empty-to-work"), "must not render jump button between material and work");
  assert(src.includes('testID="office-panel-chat"'), "provides small chat icon button testID");
  assert(src.includes("workVisible && !chatOpen"), "shows chat icon in work panel only when chat is closed");
  assert(src.includes("materialVisible && !chatOpen"), "shows chat icon in material workbench only when chat is closed");
  assert.deepEqual(
    Array.from(src.matchAll(/testID="office-work-tab-([^"]+)"/g), match => match[1]),
    ["plans", "todo", "pending"],
  );
  for (const id of [
    "office-left-panel",
    "office-work-panel",
    "office-left-close",
    "office-material-panel",
  ]) {
    assert(src.includes(`testID="${id}"`), `keeps testID ${id}`);
  }
});

test("buildPendingMatters extracts pending_review, waiting, and fallback actionable leaders with accurate unique-owner detection", () => {
  const leaders = [
    makeLeader({
      entry: { workspaceId: "ws-review", workspaceTitle: "支付对账", liveState: "pending_review", updatedAt: "2026-12-28T11:00:00.000Z" },
      things: [
        {
          id: "t-1",
          title: "补齐异常单回放验收",
          status: "pending_review",
          summary: "已附 3 组真实对账截图，请验收。",
          waiting: [],
          steps: [{ title: "实现", status: "done" }, { title: "验收", status: "active" }],
        },
        {
          id: "t-2",
          title: "后台巡检脚本",
          status: "advancing",
          summary: "推进中",
          waiting: [],
          steps: [],
        },
      ],
    }),
    makeLeader({
      entry: { workspaceId: "ws-wait", workspaceTitle: "登录改版", liveState: "needs_input", updatedAt: "2026-12-28T12:00:00.000Z" },
      things: [
        {
          id: "t-3",
          title: "确认扫码登录超时策略",
          status: "waiting",
          summary: "等待确认",
          waiting: ["超时后是否自动刷新二维码？"],
          steps: [],
        },
      ],
    }),
    // Two leaders sharing the same workspaceTitle -> neither has a unique owner.
    makeLeader({
      entry: { workspaceId: "ws-dup-1", workspaceTitle: "同名任务", liveState: "failed", activityLabel: "构建失败", updatedAt: "2026-12-28T09:00:00.000Z" },
    }),
    makeLeader({
      entry: { workspaceId: "ws-dup-2", workspaceTitle: "同名任务", liveState: "idle", updatedAt: "2026-12-28T08:00:00.000Z" },
    }),
    // Advancing / idle leader with no actionable things -> excluded.
    makeLeader({
      entry: { workspaceId: "ws-ok", workspaceTitle: "正常推进", liveState: "running", updatedAt: "2026-12-28T12:30:00.000Z" },
      things: [{ id: "t-ok", title: "进行中", status: "advancing", summary: "ok", waiting: [], steps: [] }],
    }),
  ];

  const matters = buildPendingMatters(leaders);
  assert.equal(matters.length, 3);

  // pending_review sorted first, then waiting, then failed.
  assert.equal(matters[0].status, "pending_review");
  assert.equal(matters[0].statusLabel, "待验收");
  assert.equal(matters[0].title, "补齐异常单回放验收");
  assert.equal(matters[0].ownerName, "支付对账");
  assert.equal(matters[0].hasUniqueOwner, true);
  assert.deepEqual(matters[0].progress, { done: 1, total: 2 });

  assert.equal(matters[1].status, "waiting");
  assert.equal(matters[1].detail, "超时后是否自动刷新二维码？");
  assert.equal(matters[1].hasUniqueOwner, true);

  assert.equal(matters[2].status, "failed");
  assert.equal(matters[2].ownerName, "同名任务");
  assert.equal(matters[2].hasUniqueOwner, false);
});

test("buildOfficeInviteDraft carries item info, matches office directInvite phrasing, and never overwrites existing drafts", () => {
  const uniqueMatter = {
    id: "ws-review:t-1",
    workspaceId: "ws-review",
    thingId: "t-1",
    ownerName: "支付对账",
    hasUniqueOwner: true,
    title: "补齐异常单回放验收",
    status: "pending_review",
    statusLabel: "待验收",
    detail: "已附 3 组真实对账截图，请验收。",
    updatedAt: "2026-12-28T11:00:00.000Z",
  };

  // 1. Empty draft, no leader in office -> fills invite draft for confirmation with item reference.
  const res1 = buildOfficeInviteDraft(uniqueMatter, emptyDraft, null);
  assert.equal(res1.status, "confirm_in_chat");
  assert.equal(res1.draft.text, "请 支付对账 的负责人来办公室");
  assert.equal(res1.draft.recipient, "secretary");
  assert.equal(res1.draft.reference, formatMatterReference(uniqueMatter));
  assert.match(res1.draft.reference ?? "", /补齐异常单回放验收（待验收）/);
  // Verify phrasing matches server/office.ts directInvite regex.
  const directInvitePattern = /^(?:请|邀请|叫|让|麻烦请|帮我请)\s*(.+?)\s*(?:的)?(?:负责人|Leader|leader)\s*(?:来|过来|进来|参加|讲解|讲讲|介绍|汇报|$)/u;
  const match = directInvitePattern.exec(res1.draft.text);
  assert.equal(match?.[1]?.trim(), "支付对账");

  // 2. Existing draft text -> MUST NOT overwrite.
  const res2 = buildOfficeInviteDraft(uniqueMatter, { text: "我正在写一段未发完的话" }, null);
  assert.equal(res2.status, "draft_exists");

  // 3. Existing draft reference -> MUST NOT overwrite.
  const res3 = buildOfficeInviteDraft(uniqueMatter, { text: "", reference: "已有引用" }, null);
  assert.equal(res3.status, "draft_exists");

  // 3b. Existing draft images -> MUST NOT overwrite.
  const res3b = buildOfficeInviteDraft(uniqueMatter, { text: "", images: [{ id: "img-1" }] }, null);
  assert.equal(res3b.status, "draft_exists");

  // 4. Different leader currently in office -> blocks invalid invite and asks user to let current leader leave first.
  const res4 = buildOfficeInviteDraft(uniqueMatter, emptyDraft, { id: "leader-other", name: "登录改版" });
  assert.equal(res4.status, "other_leader_present");
  assert.equal("draft" in res4, false);
  assert.match(res4.notice, /登录改版.*离场/);

  // 5. Same leader already in office -> attaches item reference without re-inviting.
  const res5 = buildOfficeInviteDraft(uniqueMatter, emptyDraft, { id: "leader-pay", name: "支付对账" });
  assert.equal(res5.status, "already_present");
  assert.equal(res5.draft.text, "");
  assert.equal(res5.draft.recipient, "leader-pay");
  assert.match(res5.draft.reference ?? "", /补齐异常单回放验收/);

  // 6. Non-unique owner -> refuses to generate invite draft.
  const res6 = buildOfficeInviteDraft({ ...uniqueMatter, hasUniqueOwner: false }, emptyDraft, null);
  assert.equal(res6.status, "no_unique_owner");

  // 7. Workspace names ending with "的" still match server/office.ts directInvite exactly.
  for (const trailingDeName of ["登录页面的", "我的", "的"]) {
    const res = buildOfficeInviteDraft({ ...uniqueMatter, ownerName: trailingDeName }, emptyDraft, null);
    assert.equal(res.status, "confirm_in_chat");
    assert.equal(res.draft.text, `请 ${trailingDeName} 负责人来办公室`);
    const m = directInvitePattern.exec(res.draft.text);
    assert.equal(m?.[1]?.trim(), trailingDeName);
  }
});
