import assert from "node:assert/strict";
import { test } from "node:test";
import {
  loadNarrowHintDismissed, loadSidebarMode, parseSidebarMode, saveNarrowHintDismissed,
  saveSidebarMode, secretaryLayoutFlags, shouldShowNarrowHint,
} from "../client/secretary-dock-logic.ts";

const memoryStorage = () => {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
};

test("sidebar mode defaults to secretary and persists the choice", () => {
  const storage = memoryStorage();
  assert.equal(loadSidebarMode(storage), "secretary");
  saveSidebarMode("tasks", storage);
  assert.equal(loadSidebarMode(storage), "tasks");
  saveSidebarMode("secretary", storage);
  assert.equal(loadSidebarMode(storage), "secretary");
  assert.equal(parseSidebarMode("garbage"), "secretary");
});

test("storage failures never throw", () => {
  const broken = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
  assert.equal(loadSidebarMode(broken), "secretary");
  assert.doesNotThrow(() => saveSidebarMode("tasks", broken));
  assert.equal(loadNarrowHintDismissed(broken), false);
  assert.doesNotThrow(() => saveNarrowHintDismissed(broken));
  assert.equal(loadSidebarMode(null), "secretary");
});

test("narrow hint appears under 420px until dismissed, and not before measuring", () => {
  assert.equal(shouldShowNarrowHint(300, false), true);
  assert.equal(shouldShowNarrowHint(419, false), true);
  assert.equal(shouldShowNarrowHint(420, false), false);
  assert.equal(shouldShowNarrowHint(0, false), false);
  assert.equal(shouldShowNarrowHint(300, true), false);
  const storage = memoryStorage();
  assert.equal(loadNarrowHintDismissed(storage), false);
  saveNarrowHintDismissed(storage);
  assert.equal(loadNarrowHintDismissed(storage), true);
});

test("dock hides map, agenda split, pager and global shortcuts; screen keeps them", () => {
  const dock = secretaryLayoutFlags("dock");
  assert.deepEqual(dock, {
    allowMobilePager: false, allowTabletSplit: false, showLeftAgenda: false,
    showMap: false, globalShortcuts: false, collapsedToolbar: true,
  });
  const screen = secretaryLayoutFlags("screen");
  assert.equal(screen.showMap && screen.showLeftAgenda && screen.globalShortcuts, true);
  assert.equal(screen.collapsedToolbar, false);
});
