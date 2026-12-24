import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createOptimisticSendEntry,
  determinePendingMode,
  failOptimisticSendEntry,
  formatOptimisticDisplayText,
  getPendingStatusLabel,
  reconcileOptimisticSends,
  settleOptimisticSendEntry,
} from "../client/secretary-optimistic-send.ts";

test("determinePendingMode and getPendingStatusLabel cover both deterministic pending states", () => {
  const explicitTarget = { workspaceId: "ws-1", agentId: "ag-1", workspaceTitle: "Webhook 重试" };

  assert.equal(determinePendingMode({ explicitTarget }), "explicit");
  assert.equal(
    getPendingStatusLabel({ kind: "pending", mode: "explicit", targetTitle: "Webhook 重试" }),
    "正在发给「Webhook 重试」…",
  );
  assert.equal(determinePendingMode({ explicitTarget: null }), "secretary");
  assert.equal(
    getPendingStatusLabel({ kind: "pending", mode: "secretary", targetTitle: null }),
    "正在发给 ✦ 秘书…",
  );
});

test("formatOptimisticDisplayText formats text and image attachment counts consistently", () => {
  assert.equal(formatOptimisticDisplayText("  选方案 B  ", 0), "选方案 B");
  assert.equal(formatOptimisticDisplayText("看这张图", 2), "看这张图 [2 张图片]");
  assert.equal(formatOptimisticDisplayText("", 1), "[图片]");
  assert.equal(formatOptimisticDisplayText("   ", 3), "[3 张图片]");
});

test("create, settle (leader/secretary), and fail transitions preserve draft data for retry", () => {
  const created = createOptimisticSendEntry({
    id: "opt-1",
    createdAt: "2026-12-17T05:00:00.000Z",
    rawText: "选方案 B 吧",
    images: [],
    explicitTarget: null,
  });
  assert.equal(created.phase.kind, "pending");
  assert.equal(created.phase.mode, "secretary");

  const deliveredLeader = settleOptimisticSendEntry(created, {
    routedTo: "leader",
    via: "quote",
    targetWorkspaceId: "ws-webhook",
    targetTitle: "Webhook 重试",
    confidence: 0.99,
    latencyMs: 560,
    jevError: null,
  });
  assert.equal(deliveredLeader.phase.kind, "delivered");
  assert.equal(deliveredLeader.phase.routedTo, "leader");
  assert.equal(deliveredLeader.phase.targetWorkspaceId, "ws-webhook");
  assert.equal(deliveredLeader.phase.confidence, 0.99);

  const deliveredSecretary = settleOptimisticSendEntry(created, {
    routedTo: "secretary",
    via: "quote",
    targetWorkspaceId: null,
    targetTitle: null,
    confidence: 0.98,
    latencyMs: 510,
    jevError: null,
  });
  assert.equal(deliveredSecretary.phase.kind, "delivered");
  assert.equal(deliveredSecretary.phase.routedTo, "secretary");

  const failed = failOptimisticSendEntry(created, "网络超时");
  assert.equal(failed.phase.kind, "failed");
  assert.equal(failed.phase.error, "网络超时");
  assert.equal(failed.rawText, "选方案 B 吧");
});

test("reconcileOptimisticSends deduplicates delivered items cleanly without flicker or double bubbles", () => {
  const t0 = "2026-12-17T05:00:00.000Z";
  const pendingEntry = createOptimisticSendEntry({
    id: "opt-pending",
    createdAt: t0,
    rawText: "正在路上",
    images: [],
    explicitTarget: null,
  });
  const failedEntry = failOptimisticSendEntry(
    createOptimisticSendEntry({
      id: "opt-failed",
      createdAt: t0,
      rawText: "失败的消息",
      images: [],
      explicitTarget: null,
    }),
    "HTTP 500",
  );
  const deliveredLeader = settleOptimisticSendEntry(
    createOptimisticSendEntry({
      id: "opt-leader",
      createdAt: t0,
      rawText: "选方案 B 吧",
      images: [],
      explicitTarget: null,
    }),
    {
      routedTo: "leader",
      via: "quote",
      targetWorkspaceId: "ws-webhook",
      targetTitle: "Webhook 重试",
      confidence: 0.99,
      latencyMs: 560,
      jevError: null,
    },
  );
  const deliveredSec = settleOptimisticSendEntry(
    createOptimisticSendEntry({
      id: "opt-sec",
      createdAt: t0,
      rawText: "帮我记个待办",
      images: [],
      explicitTarget: null,
    }),
    {
      routedTo: "secretary",
      via: "quote",
      targetWorkspaceId: null,
      targetTitle: null,
      confidence: 0.99,
      latencyMs: 510,
      jevError: null,
    },
  );

  // 1. Before server feed catches up (or when showProcessed is false): all 4 stay visible (no flicker!)
  const beforeFeed = reconcileOptimisticSends(
    [pendingEntry, failedEntry, deliveredLeader, deliveredSec],
    [],
    [],
  );
  assert.deepEqual(
    beforeFeed.map((e) => e.id),
    ["opt-pending", "opt-failed", "opt-leader", "opt-sec"],
  );

  // 2. Stale older receipt / assistant message must NOT falsely remove new optimistic items
  const withStale = reconcileOptimisticSends(
    [deliveredLeader, deliveredSec],
    [{ text: "选方案 B 吧", targetWorkspaceId: "ws-webhook", createdAt: "2026-12-17T04:50:00.000Z" }],
    [{ role: "assistant", text: "帮我记个待办", timestamp: "2026-12-17T05:00:01.000Z" }],
  );
  assert.deepEqual(
    withStale.map((e) => e.id),
    ["opt-leader", "opt-sec"],
  );

  // 3. Matching fresh receipt + fresh user secretary message remove both delivered optimistic items (0 duplicates)
  const afterFeed = reconcileOptimisticSends(
    [pendingEntry, failedEntry, deliveredLeader, deliveredSec],
    [{ text: "选方案 B 吧", targetWorkspaceId: "ws-webhook", createdAt: "2026-12-17T05:00:01.000Z" }],
    [{ role: "user", text: "帮我记个待办", timestamp: "2026-12-17T05:00:01.000Z" }],
  );
  assert.deepEqual(
    afterFeed.map((e) => e.id),
    ["opt-pending", "opt-failed"],
  );

  // 4. Duplicate back-to-back sends consume each real receipt at most once
  const dupLeader2 = { ...deliveredLeader, id: "opt-leader-2" };
  const partialDedup = reconcileOptimisticSends(
    [deliveredLeader, dupLeader2],
    [{ text: "选方案 B 吧", targetWorkspaceId: "ws-webhook", createdAt: "2026-12-17T05:00:01.000Z" }],
    [],
  );
  assert.equal(partialDedup.length, 1);
  assert.equal(partialDedup[0].id, "opt-leader-2");
});
