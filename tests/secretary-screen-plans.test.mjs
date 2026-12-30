import assert from "node:assert/strict";
import { test } from "node:test";
import { secretaryPlansRpc } from "../shared/secretary-plans.ts";
import { planTimeline, watchPlans } from "../client/secretary-plan-timeline.ts";
import { screenDrafts, screenRecipient } from "../client/secretary-screen-drafts.ts";
import {
  consumeSecretaryTarget, registerSecretaryScreenOpener, requestDockTarget,
  setSecretaryScreenActive, subscribeSecretaryNav,
} from "../client/secretary-nav-bridge.ts";

const now = new Date(2026, 11, 31, 23, 59).toISOString();
const plan = (key, delta) => ({
  key, reason: "核对交付时间", at: new Date(Date.parse(now) + delta).toISOString(),
});

test("groups by local calendar date, preserving the reason and task across a year boundary", () => {
  const next = { ...plan("next", 60000), targetTitle: "发布", target: { workspaceId: "a", thingId: "t" } };
  const plans = [next, plan("due", 0), plan("past", -60000), plan("later", 120000)];
  const timeline = planTimeline({ plans, now });
  assert.deepEqual([...timeline.groups.keys()], ["今天 · 12月31日", "明天 · 2027年1月1日"]);
  assert.deepEqual([...timeline.groups.values()].flat().map(row => row.key), ["past", "due", "next", "later"]);
  assert.equal(timeline.next.time, "00:00");
  assert.equal(timeline.next.targetTitle, next.targetTitle);
  assert.equal(timeline.next.reason, next.reason);
  assert.equal(timeline.next.delay, 60000);
  assert.equal(plans[0], next);
});

test("empty, waiting, and invalid timestamps are distinct", () => {
  assert.equal(planTimeline({ now, plans: [] }).groups.size, 0);
  const waiting = planTimeline({ now, plans: [plan("due", 0), plan("past", -1)] });
  assert.equal(waiting.next, undefined);
  assert.equal(waiting.groups.size, 1);
  assert.throws(() => planTimeline({ now, plans: [{ ...plan("bad", 0), at: "?" }] }));
});

test("closing the panel discards a late response; retry replaces a failed read", async () => {
  const updates = [];
  const update = value => updates.push(value);
  const read = async () => ({ now, plans: [] });
  const close = watchPlans(read, update);
  close();
  await Promise.resolve();
  assert.deepEqual(updates, []);
  const stop = watchPlans(async () => { throw new Error("offline"); }, update);
  await Promise.resolve();
  stop();
  assert.deepEqual(updates, [null]);
  const stopRetry = watchPlans(read, update);
  await Promise.resolve();
  stopRetry();
  assert.equal(updates[1].groups.size, 0);
});

test("a target is consumed once before mount or while subscribed", () => {
  const requests = [];
  registerSecretaryScreenOpener(() => {});
  const sync = () => {
    const target = consumeSecretaryTarget();
    if (target) requests.push(target);
  };
  let cleanup;
  try {
    requestDockTarget("a");
    cleanup = subscribeSecretaryNav(sync);
    sync();
    setSecretaryScreenActive(true);
    requestDockTarget("b");
    sync();
    assert.deepEqual(requests, ["a", "b"]);
  } finally {
    cleanup?.();
    registerSecretaryScreenOpener(null);
  }
});

test("a missing pinned Leader never matches a different active workspace", () => {
  const other = { workspaceId: "b", workspaceTitle: "B", agentId: "agentB" };
  const leader = { workspaceId: "a", workspaceTitle: "A", agentId: "agentA" };
  assert.equal(screenRecipient("a", [other], []), null);
  assert.equal(screenRecipient("a", [], [other]), null);
  assert.deepEqual(screenRecipient("a", [other], [leader]), leader);
  assert.deepEqual(screenRecipient("a", [leader], [other]), leader);
});

test("remount keeps unsent text and attachments isolated by session and recipient", () => {
  const session = {};
  const drafts = screenDrafts(session);
  const a = { workspaceId: "a", text: "A only", images: [{ id: "image" }] };
  drafts.save(a);
  assert.equal(screenDrafts(session).current, a);
  assert.equal(screenDrafts({}).current.text, "");
  assert.deepEqual(drafts.switchTo("b"), { workspaceId: "b", text: "", images: [] });
  drafts.save({ workspaceId: "b", text: "B only", images: [] });
  assert.equal(drafts.switchTo("a"), a);
  assert.equal(drafts.restore(), a);
  drafts.save({ workspaceId: "a", text: "", images: [] });
  assert.equal(screenDrafts(session).current.workspaceId, null);
  assert.equal(drafts.restore().text, "B only");
  assert.equal(drafts.previous, undefined);
});

test("legacy autonomous-work rows stay in the ordinary follow-up groups", () => {
  const legacy = { key: "__secretary_next_work__", reason: "旧自主巡检", at: new Date(Date.parse(now) + 30000).toISOString() };
  const other = plan("meeting-1", 90000);
  const timeline = planTimeline({ plans: [other, legacy], now, handbook: "# 旧手册" });
  assert.deepEqual([...timeline.groups.values()].flat().map(row => row.key), [legacy.key, "meeting-1"]);
  assert.equal(timeline.next?.key, legacy.key);
  assert.equal(timeline.followupCount, 2);
  assert.equal("handbook" in timeline, false);
});

test("pending reports sort newest first; pending alone counts as content", () => {
  const item = (key, kind, delta) => ({ key, kind, title: key, summary: "正文", reportedAt: new Date(Date.parse(now) + delta).toISOString() });
  const timeline = planTimeline({ plans: [], now, pending: [item("a", "decision", -60000), item("b", "acceptance", -1000), { ...item("c", "decision", 0), reportedAt: "?" }] });
  assert.deepEqual(timeline.pending.map(p => p.key), ["b", "a", "c"]);
  assert.equal(timeline.pending[2].reportedLabel, "");
  assert.equal(timeline.hasContent, true);
  assert.equal(planTimeline({ plans: [], now, pending: [] }).hasContent, false);
});

test("secretary.plans RPC output accepts optional pending and legacy handbook", () => {
  const base = { now, plans: [] };
  assert.deepEqual(secretaryPlansRpc.output.parse(base), base);
  const withHandbook = { now, plans: [], handbook: "# 秘书手册" };
  assert.deepEqual(secretaryPlansRpc.output.parse(withHandbook), withHandbook);
  const pending = { now, plans: [], pending: [{ key: "k", kind: "acceptance", title: "T", summary: "S", reportedAt: now, target: { workspaceId: "w", thingId: "t" } }] };
  assert.deepEqual(secretaryPlansRpc.output.parse(pending), pending);
  assert.equal(secretaryPlansRpc.output.safeParse({ ...base, pending: [{ ...pending.pending[0], kind: "other" }] }).success, false);
});
