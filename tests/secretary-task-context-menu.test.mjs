import assert from "node:assert/strict";
import { test } from "node:test";
import {
  archiveStep,
  bucketMetadata,
  clampMenu,
  cleanRename,
  closeThenDefer,
} from "../client/secretary-task-menu-utils.ts";

test("menu follows the cursor and keeps a six-pixel viewport inset", () => {
  const position = (x, y) => clampMenu(x, y, 200, 240, 800, 600);
  assert.deepEqual(position(110, 90), { left: 110, top: 90 });
  assert.deepEqual(position(-2, 0), { left: 6, top: 6 });
  assert.deepEqual(position(799, 590), { left: 594, top: 354 });
  assert.deepEqual(position(799, 90), { left: 594, top: 90 });
  assert.deepEqual(clampMenu(60, 80, 200, 240, 160, 180), { left: 6, top: 6 });
});

test("bucket changes use the sidebar key and clear it for active tasks", () => {
  assert.deepEqual(bucketMetadata("autonomous"), { "paseo.taskBucket": "autonomous" });
  assert.deepEqual(bucketMetadata("active"), { "paseo.taskBucket": null });
  assert.deepEqual(bucketMetadata("paused"), { "paseo.taskBucket": "paused" });
  assert.deepEqual(bucketMetadata("completed"), { "paseo.taskBucket": "completed" });
});

test("only the confirmation click archives and the prompt includes affected children", () => {
  for (const count of [0, 3]) {
    assert.deepEqual(archiveStep(false, count), { label: "归档任务", shouldArchive: false });
    assert.deepEqual(archiveStep(true, count), {
      label: count === 0 ? "确认归档？" : "确认归档？（含 3 个子工作区）",
      shouldArchive: true,
    });
  }
});

test("rename trims input and skips empty or unchanged titles", () => {
  assert.equal(cleanRename("", "原名"), null);
  assert.equal(cleanRename("  \t", "原名"), null);
  assert.equal(cleanRename(" 原名 ", "原名 "), null);
  assert.equal(cleanRename("  新任务 A  ", "原名"), "新任务 A");
});

test("closeThenDefer closes synchronously and defers follow-up past microtasks", async () => {
  const events = [];
  await new Promise((resolve) => {
    closeThenDefer(
      () => {
        events.push("close");
        queueMicrotask(() => events.push("microtask-after-close"));
      },
      () => {
        events.push("rename");
        resolve();
      },
    );
    events.push("sync-after-call");
  });
  assert.deepEqual(events, ["close", "sync-after-call", "microtask-after-close", "rename"]);
});

test("closeThenDefer passes the follow-up action to a custom scheduler after closing", () => {
  const events = [];
  let queued = null;
  closeThenDefer(
    () => events.push("close"),
    () => events.push("rename"),
    (fn) => {
      events.push("schedule");
      queued = fn;
    },
  );
  assert.deepEqual(events, ["close", "schedule"]);
  assert.equal(typeof queued, "function");
  queued();
  assert.deepEqual(events, ["close", "schedule", "rename"]);
});
