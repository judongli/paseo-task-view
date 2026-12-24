import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

async function exerciseFeed() {
  const { default: contribute } = await import("../index.server.ts");
  const {
    getSecretaryFeedRpc, getSecretaryTaskStatesRpc, isPendingTaskState, pendingWorkspaceIds,
    listSecretaryInboxRpc, markInboxReadRpc, clearReadInboxRpc,
  } = await import("../shared/secretary-contracts.ts");
  const handlers = new Map();
  const cleanup = contribute({
    handle(rpc, handler) { handlers.set(rpc.name, handler); },
    addHook() { return () => {}; },
  });
  const at = (minute) => new Date(Date.UTC(2026, 0, 1, 12, minute)).toISOString();
  const root = {
    id: "release", title: "Prepare release", projectDisplayName: "Example",
    metadata: {}, status: "running", createdAt: at(0),
  };
  const child = { ...root, id: "checks", parentWorkspaceId: root.id };
  const leader = {
    id: "leader", workspaceId: root.id, status: "idle", updatedAt: at(2),
    requiresAttention: false, attentionTimestamp: null, lastUserMessageAt: at(1),
  };
  const worker = {
    id: "worker", workspaceId: child.id, status: "running", updatedAt: at(3),
    labels: { "paseo.parent-agent-id": leader.id },
  };
  const reply = (minute, text) => ({ timestamp: at(minute), item: { type: "assistant_message", text } });
  const timeline = [{ timestamp: at(1), item: { type: "user_message", text: "Check the release" } }];
  const paseo = {
    workspaces: { list: async () => ({ entries: [root, child] }) },
    agents: {
      list: async () => ({ entries: [{ agent: leader }, { agent: worker }] }),
      ref: (id) => ({
        timeline: {
          refetch: async () => ({ entries: id === leader.id ? timeline : [reply(3, "Worker output")] }),
        },
      }),
    },
  };
  async function call(rpc, input = {}) {
    const handler = handlers.get(rpc.name);
    assert.equal(typeof handler, "function", rpc.name);
    return rpc.output.parse(await handler(rpc.input.parse(input), { paseo }));
  }
  const feed = () => call(getSecretaryFeedRpc);
  const markRead = (markerAt) => call(markInboxReadRpc, { workspaceId: root.id, read: true, markerAt });

  async function checkSurfaces(liveState, unread, runningWorkerCount) {
    // Query the sidebar first: it cannot depend on opening the Secretary screen.
    const { states } = await call(getSecretaryTaskStatesRpc);
    const current = await feed();
    const expected = {
      workspaceId: root.id, liveState, runningWorkerCount,
      runningAgentCount: runningWorkerCount + Number(["running", "initializing"].includes(leader.status)),
    };
    assert.deepEqual(states, [expected], "sidebar state");
    assert.equal(current.leaderRoster.length, 1);
    for (const [key, value] of Object.entries(expected)) {
      assert.equal(current.leaderRoster[0][key], value, "roster " + key);
    }
    assert.equal(current.runningCount, Number(expected.runningAgentCount > 0));
    const pendingCount = (rows) => rows.filter((row) => isPendingTaskState(row.liveState)).length;
    assert.equal(pendingCount(states), Number(isPendingTaskState(liveState)), "sidebar pending count");
    // The chat feed header counts unread messages and open question cards only.
    // It decouples from the sidebar pending count once a card is read: a read
    // card of a failed/pending_review task hides from the feed while the
    // boards keep the actionable state.
    const headerCount = pendingWorkspaceIds(current.inboxItems).size;
    assert.equal(headerCount, Number(unread === true), "header pending count follows inbox unread");
    assert.equal(pendingCount(current.leaderRoster), Number(isPendingTaskState(liveState)), "roster pending count");
    if (unread === null) assert.deepEqual(current.inboxItems, [], "cleared card stays hidden");
    else {
      assert.equal(current.inboxItems.length, 1);
      assert.equal(current.inboxItems[0].unread, unread, "inbox read status");
    }
    return current;
  }

  try {
    assert.deepEqual((await feed()).inboxItems, [], "worker activity alone is not a Leader reply");
    timeline.push(reply(2, "Checks are under way"));
    const preview = await call(listSecretaryInboxRpc, { preview: true });
    assert.equal(preview.items[0].unread, true);
    worker.status = root.status = child.status = "idle";
    const stopped = await call(listSecretaryInboxRpc, { preview: true, watching: [root.id] });
    assert.equal(stopped.items[0].unread, true, "Worker completion is not a read event");
    worker.status = root.status = child.status = "running";
    const previewTimeline = timeline.splice(0);
    assert.deepEqual((await feed()).inboxItems, [], "sidebar previews never persist a feed card");
    timeline.push(...previewTimeline);
    const first = await checkSurfaces("attention", true, 1);
    assert.match(first.leaderRoster[0].activityLabel, /Worker/);
    assert.equal(first.inboxItems.length, 1, "an idle Leader can reply while a Worker is running");
    const [card] = first.inboxItems;
    assert.equal(card.workspaceId, root.id);
    assert.equal(card.agentId, leader.id);
    assert.equal(card.lastLeaderMessage, "Checks are under way");
    assert.equal(card.updatedAt, at(2));
    assert.equal(card.unread, true);

    await markRead(card.updatedAt);
    leader.updatedAt = at(4);
    worker.updatedAt = at(5);
    await checkSurfaces("running", false, 1);
    assert.equal((await call(listSecretaryInboxRpc)).items[0].unread, false);
    leader.requiresAttention = true;
    root.status = "attention";
    root.statusEnteredAt = at(5);
    const old = timeline.splice(0);
    const flaggedFallback = (await checkSurfaces("running", false, 1)).inboxItems[0];
    assert.equal(flaggedFallback.lastLeaderMessage, card.lastLeaderMessage);
    assert.equal(flaggedFallback.unread, false, "workspace status changes cannot revive a saved reply");
    timeline.push(...old);
    assert.equal((await feed()).inboxItems[0].unread, false);
    leader.requiresAttention = false;
    root.status = "running";
    await call(clearReadInboxRpc, { workspaceIds: [root.id] });
    assert.deepEqual((await feed()).inboxItems, [], "cleared messages stay cleared");

    timeline.push(reply(6, "The first check passed"));
    leader.updatedAt = at(6);
    worker.background = true;
    const background = await checkSurfaces("attention", true, 1);
    worker.background = false;
    const [second] = background.inboxItems;
    assert.equal(second.lastLeaderMessage, "The first check passed");
    assert.equal(second.updatedAt, at(6));
    assert.equal(second.unread, true);

    // A temporarily unavailable timeline should restore the saved reply even
    // while the workspace is still running a Worker.
    const savedTimeline = timeline.splice(0);
    const fallback = await checkSurfaces("attention", true, 1);
    assert.equal(fallback.inboxItems[0].lastLeaderMessage, second.lastLeaderMessage);
    assert.equal(fallback.inboxItems[0].unread, true);

    // The workspace may still report running after both agents stop.
    worker.status = "idle";
    const restored = await checkSurfaces("attention", true, 0);
    assert.equal(restored.inboxItems[0].lastLeaderMessage, second.lastLeaderMessage);
    assert.equal(restored.inboxItems[0].unread, true);
    timeline.push(...savedTimeline, reply(7, "Still streaming"));
    leader.updatedAt = at(7);
    for (const workerStatus of ["idle", "running"]) {
      worker.status = workerStatus;
      for (const status of ["running", "initializing"]) {
        leader.status = status;
        await checkSurfaces("running", false, Number(workerStatus === "running"));
      }
    }

    leader.status = "idle";
    leader.requiresAttention = true;
    leader.attentionTimestamp = at(7);
    const flagged = await checkSurfaces("attention", true, 1);
    const [attention] = flagged.inboxItems;
    assert.equal(attention.unread, true);
    assert.equal(attention.updatedAt, at(7));
    await markRead(attention.updatedAt);
    // The daemon can retain both attention signals long after a card was read.
    root.status = "attention";
    await checkSurfaces("running", false, 1);
    worker.status = child.status = "idle";
    await checkSurfaces("idle", false, 0);
    await call(markInboxReadRpc, { workspaceId: root.id, read: false });
    await checkSurfaces("attention", true, 0);
    await markRead(at(7));
    await checkSurfaces("idle", false, 0);
    await call(clearReadInboxRpc, { workspaceIds: [root.id] });
    await checkSurfaces("idle", null, 0);

    // An explicit later attention event and a new assistant message must
    // independently revive a read card even when the other clock stalls.
    leader.attentionTimestamp = at(8);
    const renewed = await checkSurfaces("attention", true, 0);
    assert.equal(renewed.inboxItems[0].updatedAt, at(8));
    await markRead(at(8));
    await checkSurfaces("idle", false, 0);
    timeline.push(reply(9, "The remaining checks passed"));
    leader.updatedAt = at(9);
    const latest = await checkSurfaces("attention", true, 0);
    assert.equal(latest.inboxItems[0].updatedAt, at(9));
    leader.lastUserMessageAt = at(10);
    timeline.push({ timestamp: at(10), item: { type: "user_message", text: "Thanks" } });
    await checkSurfaces("idle", false, 0);
    // A deliberate mark-unread after replying survives the old user timestamp.
    await call(markInboxReadRpc, { workspaceId: root.id, read: false });
    await checkSurfaces("attention", true, 0);
    await checkSurfaces("attention", true, 0);
    await markRead(at(9));
    await checkSurfaces("idle", false, 0);
    worker.status = child.status = "running";
    await checkSurfaces("running", false, 1);
    leader.pendingPermissions = [{
      kind: "question", id: "release-question",
      input: { questions: [{ header: "Release", question: "Proceed?", options: [{ label: "Yes" }] }] },
    }];
    const asking = await checkSurfaces("needs_input", true, 1);
    const [question] = asking.inboxItems;
    assert.equal(question.kind, "needs_input");
    assert.equal(question.unreadReply, false, "an open question is independent of the read reply");
    assert.equal(question.questionCards[0].requestId, "release-question");
    assert.equal(question.unread, true, "an unanswered question needs attention even after the reply was read");
    leader.pendingPermissions = [];
    const resolved = await checkSurfaces("running", false, 1);
    assert.ok(!resolved.inboxItems[0].questionCards?.length);
    root.status = "failed";
    root.statusEnteredAt = at(11);
    await checkSurfaces("failed", true, 1);
    await markRead(at(11));
    // Reading the failed task's card drops it from the chat feed header
    // (unread === false) while the sidebar/roster keep the failed state.
    await checkSurfaces("failed", false, 1);
    // A read failed card now belongs to the 已读 list, so 清空已读 clears it
    // even though the task itself stays failed on the boards.
    assert.equal((await call(clearReadInboxRpc, { workspaceIds: [root.id] })).clearedCount, 1);
    leader.status = "running";
    root.status = "needs_input";
    await checkSurfaces("needs_input", false, 1);
    leader.status = "idle";
    root.status = "attention";
    await checkSurfaces("running", false, 1);
  } finally {
    await cleanup();
  }
}

// Import the real plugin only after the child process has an isolated home.
if (process.argv[2] === "--isolated-worker-feed") {
  await exerciseFeed();
} else {
  test("Secretary inbox tracks completed Leader replies independently of running Workers", async (t) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "secretary-worker-unread-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--isolated-worker-feed"], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
  });
}
