import assert from "node:assert/strict";
import { test } from "node:test";
import { createOfficeStreamReceiver } from "../client/use-office-stream.ts";
import { resolveVisibleOfficeStreamPreview } from "../shared/office-stream.ts";

function receiver() {
  let preview = null;
  let refreshes = 0;
  const state = { busy: true, pendingRound: "a", onReconcile: () => refreshes++ };
  const subscribe = () => createOfficeStreamReceiver(fn => { preview = fn(preview); }, () => state);
  return {
    state,
    subscribe,
    get visible() { return resolveVisibleOfficeStreamPreview(preview, state); },
    get refreshes() { return refreshes; },
  };
}

const base = { round: "a", agentId: "alice", role: "leader", name: "Alice" };

test("late snapshots, duplicate deltas and old terminal frames cannot replace a newer round", () => {
  const chat = receiver();
  const emit = chat.subscribe();
  emit({ ...base, kind: "snapshot", seq: 1, text: "first" });
  assert.equal(chat.visible.text, "first");
  emit({ ...base, round: "b", kind: "snapshot", seq: 5, text: "second" });
  emit({ ...base, round: "b", kind: "delta", seq: 6, delta: "!" });
  emit({ ...base, round: "b", kind: "delta", seq: 6, delta: "!" });
  emit({ ...base, kind: "snapshot", seq: 2, text: "old" });
  emit({ ...base, kind: "clear", seq: 3 });
  emit({ kind: "idle", seq: 4 });
  assert.equal(chat.visible, null);
  assert.equal(chat.refreshes, 1);
  chat.state.pendingRound = "b";
  assert.equal(chat.visible.text, "second!");
});

test("finish and errors reconcile while submissions are pending and reconnect restarts sequence", () => {
  const chat = receiver();
  const emit = chat.subscribe();
  emit({ ...base, kind: "snapshot", seq: 11, text: "working" });
  emit({ ...base, kind: "done", seq: 12 });
  assert.equal(chat.refreshes, 1);
  assert.equal(chat.visible.text, "working");
  const reconnect = chat.subscribe();
  reconnect({ ...base, kind: "snapshot", seq: 1, text: "reconnected" });
  assert.equal(chat.visible.text, "reconnected");
  reconnect({ ...base, kind: "error", seq: 2 });
  assert.equal(chat.visible, null);
  assert.equal(chat.refreshes, 2);
});

test("a stop or replacement without a done frame still reconciles", () => {
  const chat = receiver();
  const emit = chat.subscribe();
  emit({ ...base, kind: "snapshot", text: "working" });
  emit({ ...base, kind: "clear", reason: "replaced" });
  assert.equal(chat.visible, null);
  assert.equal(chat.refreshes, 1);
});

test("tool-only progress is visible in its round and clears on reply or completion", () => {
  const chat = receiver();
  const emit = chat.subscribe();
  emit({ ...base, kind: "snapshot", text: "", toolStatus: "running" });
  assert.equal(chat.visible.toolStatus, "running");
  assert.equal(chat.visible.text, "");
  emit({ ...base, kind: "done" });
  assert.equal(chat.visible, null);
  emit({ ...base, kind: "snapshot", text: "first" });
  emit({ ...base, kind: "snapshot", toolStatus: "completed" });
  assert.equal(chat.visible.text, "first");
  assert.equal(chat.visible.toolStatus, "completed");
  emit({ ...base, kind: "delta", delta: "!" });
  assert.equal(chat.visible.text, "first!");
  assert.equal(chat.visible.toolStatus, undefined);
  emit({ ...base, kind: "snapshot", toolStatus: "canceled" });
  emit({ ...base, kind: "done" });
  assert.equal(chat.visible.text, "first!");
  assert.equal(chat.visible.toolStatus, undefined);
});
