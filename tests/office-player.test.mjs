import assert from "node:assert/strict";
import { test } from "node:test";
import {
  advancePlayer, answerAfter, composerShortcut, followChat, isHistoryPoint, remainingReading, lectureReference, movePlayer, officeMaterials,
  officeMessage, lectureProgress, preparation, readingTime, scriptOffset, selectMaterial, stepAction, syncPlayer,
} from "../client/office-logic.ts";

const steps = ["开场", "说明", "结论"].map(text => ({ text, anchor: text }));
const show = { kind: "show", title: "路线", markdown: "# 路线", steps, x: 1, y: 1, label: "旧", mark: "circle" };
const point = { kind: "point", anchor: "说明", mark: "underline" };
const docs = (...actions) => officeMaterials(actions.map((action, i) => ({ id: String(i), action })));
const empty = syncPlayer(undefined, "a", docs());
const live = syncPlayer(empty, "a", docs(show));

test("cold snapshot, explicit reopen and polling stay paused, a new show starts even after close", () => {
  const cold = syncPlayer(undefined, "a", docs(show));
  assert.equal(cold.mode, "manual");
  assert.equal(live.mode, "auto");
  const closed = selectMaterial({ ...live, open: undefined });
  assert.equal(syncPlayer(closed, "a", docs(show, undefined)), closed);
  const next = syncPlayer(closed, "a", docs(show, show));
  assert.equal(next.mode, "auto");
  const old = selectMaterial({ ...next, open: "0" });
  assert.equal(syncPlayer(old, "a", docs(show, show)), old);
  assert.equal(old.mode, "manual");
  assert.equal(syncPlayer(old, "a", docs(show, show, show)).mode, "auto");
});

test("step clears stale coordinates and marker, preserves zero, full source and script", () => {
  const action = stepAction(show, { ...steps[1], x: 0 });
  assert.equal(action.x, 0);
  assert.equal(action.y, undefined);
  assert.equal(action.mark, undefined);
  assert.equal(action.label, undefined);
  assert.equal(action.anchor, "说明");
  assert.equal(action.steps, steps);
  assert.equal(action.markdown, show.markdown);
});

test("a point answer keeps cursor, returns to that step once and respects manual pause and departure", () => {
  const second = { ...advancePlayer(live, "0", 3), question: "q" };
  const detour = syncPlayer(second, "a", docs(show, point));
  assert.equal(detour.open, "1");
  assert.equal(detour.question, "q");
  assert.equal(detour.index, 1);
  const resumed = advancePlayer(detour, "0", 3);
  assert.equal(resumed.question, undefined);
  assert.equal(resumed.open, "0");
  assert.equal(resumed.index, 1);
  assert.equal(syncPlayer(resumed, "a", docs(show, point)), resumed);
  const last = advancePlayer(resumed, "0", 3);
  assert.equal(last.index, 2);
  assert.equal(advancePlayer(last, "0", 3).mode, "ended");
  const paused = syncPlayer({ ...second, mode: "manual", question: undefined }, "a", docs(show, point));
  assert.equal(advancePlayer(paused, "0", 3), paused);
  assert.equal(movePlayer(paused, "0", 1, true).mode, "auto");
  const left = syncPlayer(detour, undefined, docs(show, point, { kind: "hide" }));
  assert.equal(left.open, undefined);
  assert.equal(left.question, undefined);
});

test("both recipients get interruption and selection, only the next matching reply counts", () => {
  for (const role of ["secretary", "leader"]) {
    const { input } = officeMessage({ text: role === "secretary" ? "@秘书 为什么" : "为什么", reference: "图中左侧" },
      { id: "a" }, lectureReference(show, 1));
    assert.equal(input.target, role === "secretary" ? role : "a");
    assert.equal(input.text, "为什么");
    assert.match(input.reference, /第 2\/3 段.*说明\n图中左侧/);
    const entries = [{ role, id: "old" }, { role: "user", id: "q" }];
    assert.equal(answerAfter(entries, "q"), undefined);
    assert.equal(answerAfter([...entries, { role, id: "new" }], "q").id, "new");
    assert.equal(answerAfter([...entries, { role: "user" }, { role }], "q"), undefined);
  }
});

test("silent timing counts the current bubble, English words, pauses and speed", () => {
  assert.ok(readingTime("好") >= 1000 && readingTime("好") < 2000);
  assert.ok(readingTime("先看这里") < readingTime("先看这里，再看那里"));
  assert.ok(readingTime("先看这里。") > readingTime("先看这里"));
  assert.equal(readingTime("先看这里"), readingTime("先 看 这 里"));
  assert.ok(readingTime("Hello world, how are you?") > readingTime("Hello world"));
  assert.ok(readingTime("Hello world") < readingTime("你好世界你好世界你好"));
  assert.ok(readingTime("讲解".repeat(50)) > 20000);
  assert.equal(readingTime("好", 2), readingTime("好") / 2);
});

test("script scrolls independently from first to last line with reading margins", () => {
  assert.equal(scriptOffset(0.05, 440, 88), 0);
  assert.equal(scriptOffset(0.5, 440, 88), 176);
  assert.equal(scriptOffset(0.95, 440, 88), 352);
  assert.equal(scriptOffset(1, 44, 88), 0);
});

test("a full board selection leaves room for the interrupted step", () => {
  const { input } = officeMessage({ text: "说明一下", reference: "选".repeat(4000) }, null, lectureReference(show, 1));
  assert.equal(input.reference.length, 4000);
  assert.match(input.reference, /第 2\/3 段.*说明\n选/);
});

test("chat stays at latest on initial load and reflow, only upward gestures detach it", () => {
  assert.equal(followChat(true, 520, 0), true);
  assert.equal(followChat(true, 200, 320), true);
  assert.equal(followChat(true, 200, 320, 310), true);
  assert.equal(followChat(true, 200, 320, 360), false);
  assert.equal(followChat(false, 300, 320), false);
  assert.equal(followChat(false, 2, 618), true);
});

test("historical points offer replay without claiming step one, live detours keep their cursor", () => {
  const materials = docs(show, point);
  const cold = syncPlayer(undefined, "a", materials);
  assert.equal(isHistoryPoint(cold, "0"), true);
  const detour = syncPlayer({ ...live, index: 1, question: "q" }, "a", materials);
  assert.equal(isHistoryPoint(detour, "0"), false);
  const reopened = selectMaterial(detour);
  assert.equal(isHistoryPoint(reopened, "0"), true);
  const replay = movePlayer(reopened, "0", 0, true);
  assert.equal(isHistoryPoint(replay, "0"), false);
  assert.equal(replay.mode, "auto");
});

test("command shortcuts bypass composer interruption", () => {
  assert.equal(composerShortcut({ metaKey: true, key: "a" }), true);
  assert.equal(composerShortcut({ ctrlKey: true, key: "c" }), true);
  assert.equal(composerShortcut({ shiftKey: true, key: "A" }), false);
});

test("answer clock accounts for each speed without restarting the reading period", () => {
  const work = remainingReading(10000, 2000, 1.5);
  assert.equal(work / 2, 3500);
  assert.equal(remainingReading(work, 1000, 2) / 1.25, 4000);
  assert.equal(remainingReading(work, 4000, 2), 0);
});

test("a single unanchored step clears board marks and quotes only the narration", () => {
  const step = { text: "自由开场", x: 0, y: 1, mark: "circle" };
  const talk = { ...show, anchor: "旧位置", steps: [step] };
  const action = stepAction(talk, step);
  for (const key of ["anchor", "label", "mark", "x", "y"]) assert.equal(action[key], undefined);
  assert.equal(lectureReference(talk, 0), "讲解《路线》第 1/1 段：自由开场");
  const player = syncPlayer(empty, "a", docs(talk));
  assert.equal(player.mode, "auto");
  assert.equal(advancePlayer(player, "0", 1).mode, "ended");
});

test("a long talk resumes the interrupted free-form step and reaches the final anchor", () => {
  const script = Array(1000).fill({ text: "继续说明" });
  script[998] = { text: "长段".repeat(5000) };
  script[999] = steps[2];
  const talk = { ...show, steps: script };
  const player = movePlayer(syncPlayer(empty, "a", docs(talk)), "0", 998);
  const paused = { ...player, mode: "held" };
  assert.equal(advancePlayer(paused, "0", script.length), paused);
  const resumed = movePlayer(paused, "0", paused.index, true);
  assert.equal(resumed.index, 998);
  const current = stepAction(talk, script[resumed.index]);
  assert.equal(current.steps[resumed.index].text, script[998].text);
  assert.equal(current.anchor, undefined);
  assert.match(lectureReference(talk, resumed.index), /第 999\/1000 段：长段/);
  const last = advancePlayer(resumed, "0", script.length);
  assert.equal(lectureReference(talk, last.index), "讲解《路线》第 1000/1000 段（结论）：结论");
  assert.equal(advancePlayer(last, "0", script.length).mode, "ended");
});

const opening = { ...show, more: true, steps: steps.slice(0, 1) };
const room = { leader: { id: "a", name: "甲" }, busy: false,
  entries: [{ id: "0", role: "leader", action: opening }] };

test("only a fresh autoplay requests the current leader once, never history, reload or an aside", () => {
  const materials = docs(opening);
  const start = syncPlayer(empty, "a", materials);
  const request = preparation(room, start);
  assert.deepEqual(request, { text: "继续备讲", target: "a", prepare: "0" });
  assert.equal(preparation(room, start, request.prepare), undefined);
  for (const player of [syncPlayer(undefined, "a", materials), syncPlayer(empty, "a", materials, false),
    movePlayer(selectMaterial(start), "0", 0, true), { ...start, mode: "manual" }, { ...start, question: "q" }]) {
    assert.equal(preparation(room, player), undefined);
  }
  for (const change of [{ busy: true }, { preparing: "0" }, { leader: null }, { leader: { id: "b" } },
    { entries: [...room.entries, { id: "q", role: "user" }] },
    { entries: [{ ...room.entries[0], role: "secretary" }] },
    { entries: [{ ...room.entries[0], action: show }] }]) {
    assert.equal(preparation({ ...room, ...change }, start), undefined);
  }
});

test("last step waits in place until append, failure finishes and manual pause wins", () => {
  const start = syncPlayer(empty, "a", docs(opening));
  assert.equal(advancePlayer(start, "0", 1, true), start);
  assert.equal(advancePlayer(start, "0", 1, false).mode, "ended");
  const appended = syncPlayer(start, "a", docs(show));
  assert.equal(appended, start);
  assert.equal(advancePlayer(appended, "0", 3).index, 1);
  const paused = { ...start, mode: "manual" };
  assert.equal(syncPlayer(paused, "a", docs(show)), paused);
  assert.equal(advancePlayer(paused, "0", 3), paused);
});

test("progress follows the show through live points and switches at the first answer step", () => {
  const detour = syncPlayer({ ...live, index: 1, question: "q" }, "a", docs(show, point));
  const progress = lectureProgress(detour, docs(show, point));
  assert.deepEqual(progress, { source: "0", index: 1 });
  for (const text of ["为什么", "@秘书 记录"]) {
    assert.deepEqual(officeMessage({ text }, room.leader, undefined, progress).input.progress, progress);
  }
  const replacement = docs(show, point, { ...show, steps: [{ text: "先答疑" }, ...steps] });
  const next = syncPlayer(detour, "a", replacement);
  assert.equal(next.question, undefined);
  assert.equal(next.mode, "auto");
  assert.deepEqual(lectureProgress(next, replacement), { source: "2", index: 0 });
  assert.equal(lectureProgress(selectMaterial({ ...next, open: "0" }), replacement), undefined);
  assert.equal(lectureProgress(selectMaterial(detour), docs(show, point)), undefined);
});
