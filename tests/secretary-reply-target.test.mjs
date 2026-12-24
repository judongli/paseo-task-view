import assert from "node:assert/strict";
import { test } from "node:test";
import {
  INITIAL_REPLY_TARGET_STATE as init,
  afterSend,
  dismissToSecretary,
  pinLeader,
  reconcileReplyTarget,
  resolveReplyTarget,
} from "../client/secretary-reply-target.ts";

const ids = new Set(["a", "b", "c"]);
const ctx = (focusedCardId, replyableIds = ids) => ({ focusedCardId, replyableIds });

test("auto follows the focused Leader card", () => {
  assert.deepEqual(resolveReplyTarget(init, ctx("a")), { kind: "leader", workspaceId: "a" });
  assert.deepEqual(resolveReplyTarget(init, ctx("b")), { kind: "leader", workspaceId: "b" });
});

test("no visible / non-replyable card resolves to the Secretary", () => {
  assert.deepEqual(resolveReplyTarget(init, ctx(null)), { kind: "secretary" });
  assert.deepEqual(resolveReplyTarget(init, ctx("zzz")), { kind: "secretary" });
  assert.deepEqual(resolveReplyTarget(init, ctx("a", new Set())), { kind: "secretary" });
});

test("dismiss locks the Secretary and the same card cannot steal it back", () => {
  const s = dismissToSecretary(init, ctx("a"));
  assert.equal(s.mode, "secretary_pinned");
  assert.equal(s.dismissedCardId, "a");
  assert.deepEqual(resolveReplyTarget(s, ctx("a")), { kind: "secretary" });
  assert.deepEqual(resolveReplyTarget(s, ctx("a")), { kind: "secretary" });
  // sending keeps the lock for multi-turn chat with the Secretary
  assert.equal(afterSend(s), s);
});

test("focusing a different Leader card releases the Secretary lock", () => {
  const s = dismissToSecretary(init, ctx("a"));
  assert.deepEqual(resolveReplyTarget(s, ctx("b")), { kind: "leader", workspaceId: "b" });
  assert.equal(reconcileReplyTarget(s, ctx("b")).mode, "auto");
  // after release, returning to "a" follows it again
  assert.deepEqual(resolveReplyTarget(reconcileReplyTarget(s, ctx("b")), ctx("a")), {
    kind: "leader",
    workspaceId: "a",
  });
});

test("dismiss is a no-op when already on the Secretary", () => {
  assert.equal(dismissToSecretary(init, ctx(null)), init);
});

test("@ pin overrides scrolling and converges to auto after send", () => {
  const s = pinLeader("c");
  assert.deepEqual(resolveReplyTarget(s, ctx("a")), { kind: "leader", workspaceId: "c" });
  assert.deepEqual(resolveReplyTarget(s, ctx(null)), { kind: "leader", workspaceId: "c" });
  const after = afterSend(s);
  assert.equal(after.mode, "auto");
  assert.deepEqual(resolveReplyTarget(after, ctx("a")), { kind: "leader", workspaceId: "a" });
  assert.deepEqual(resolveReplyTarget(after, ctx(null)), { kind: "secretary" });
});

test("pinned Leader that disappears (marked read) falls back to following focus", () => {
  const s = pinLeader("c");
  const gone = new Set(["a", "b"]);
  assert.deepEqual(resolveReplyTarget(s, ctx("a", gone)), { kind: "leader", workspaceId: "a" });
  assert.deepEqual(resolveReplyTarget(s, ctx(null, gone)), { kind: "secretary" });
});

test("a pin can replace a Secretary lock", () => {
  const locked = dismissToSecretary(init, ctx("a"));
  assert.notEqual(locked.mode, "auto");
  assert.deepEqual(resolveReplyTarget(pinLeader("a"), ctx("a")), { kind: "leader", workspaceId: "a" });
});

test("auto @ clears as soon as no Leader card is visible", () => {
  assert.deepEqual(resolveReplyTarget(init, ctx("a")), { kind: "leader", workspaceId: "a" });
  assert.deepEqual(resolveReplyTarget(init, ctx(null)), { kind: "secretary" });
});

test("manual @ survives scrolling to a screen with no Leader card", () => {
  const s = pinLeader("a");
  assert.deepEqual(resolveReplyTarget(s, ctx(null)), { kind: "leader", workspaceId: "a" });
  assert.equal(reconcileReplyTarget(s, ctx(null)), s);
});

test("Secretary lock releases to auto once no Leader card is visible, then follows again", () => {
  const locked = dismissToSecretary(init, ctx("a"));
  const released = reconcileReplyTarget(locked, ctx(null));
  assert.equal(released.mode, "auto");
  assert.deepEqual(resolveReplyTarget(released, ctx(null)), { kind: "secretary" });
  assert.deepEqual(resolveReplyTarget(released, ctx("b")), { kind: "leader", workspaceId: "b" });
});
