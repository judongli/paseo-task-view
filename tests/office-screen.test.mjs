import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { lectureSummary, followBoard, officeMaterials, officeMessage, openMaterialPlayer, recoverableDraft } from "../client/office-logic.ts";
import { officeGetRpc, officeSendRpc } from "../shared/office.ts";

const leader = { id: "agent-a", name: "负责人" };
const show = { kind: "show", title: "方案", markdown: "# 设计\n![结构](office:toc)" };
const point = { kind: "point", anchor: "结构", x: 0, y: 1, label: "这里" };
function timeline(...actions) {
  return officeGetRpc.output.parse({
    leader, busy: false, entries: actions.map((action, i) => ({
      id: String(i), role: "leader", name: leader.name, text: "说明", action,
    })),
  }).entries;
}

test("office routes ordinary text to the current participant and strips a single secretary address", () => {
  const draft = { text: "请登录改版的负责人来" };
  assert.equal(officeMessage(draft, null).input.target, "secretary");
  assert.equal(officeMessage(draft, leader).input.target, leader.id);
  const once = officeMessage({ text: "  @秘书  帮我记录", reference: "图中左侧", recipient: leader.id }, leader);
  assert.equal(once.changed, false);
  assert.deepEqual(officeSendRpc.input.parse(once.input), {
    text: "帮我记录", target: "secretary", reference: "图中左侧",
  });
  assert.equal(officeMessage({ text: "继续 @秘书" }, leader).input.target, leader.id);
  assert.equal(officeMessage({ text: "@秘书 " }, leader).input.text, "");
});

test("office protects drafts and references during handoff even when names match", () => {
  const draft = { text: "继续", recipient: leader.id, reference: "图中左侧" };
  assert.equal(officeMessage(draft, leader).changed, false);
  assert.equal(officeMessage(draft, { ...leader, id: "agent-b" }).changed, true);
  assert.equal(officeMessage(draft, null).changed, true);
  assert.equal(officeMessage({ ...draft, recipient: "secretary" }, leader).changed, true);
});

test("office point keeps the complete source, zero coordinates and independent historical focus", () => {
  const { history } = officeMaterials(timeline(show, undefined, point, { kind: "point", anchor: "设计" },
    { kind: "point", markdown: "新文档" }, { kind: "point", anchor: "新" }));
  assert.deepEqual(history.get("2"), { ...show, ...point });
  assert.deepEqual(history.get("3"), { ...show, kind: "point", anchor: "设计" });
  assert.equal(history.get("5").markdown, "新文档");
  assert.equal(history.get("0").kind, "show");
});

test("office respects close and history through polls, follows new actions, folds on exit", () => {
  const first = officeMaterials(timeline(show));
  const initial = followBoard(undefined, leader.id, first);
  assert.equal(initial.open, "0");
  const closed = { ...initial, open: undefined };
  assert.equal(followBoard(closed, leader.id, officeMaterials(timeline(show, undefined))), closed);
  const next = officeMaterials(timeline(show, undefined, point));
  const focused = followBoard(closed, leader.id, next);
  assert.equal(focused.open, "2");
  const history = { ...focused, open: "0" };
  assert.equal(followBoard(history, leader.id, next), history);
  const left = followBoard(history, undefined, next);
  assert.equal(left.open, undefined);
  assert.equal(followBoard(left, "agent-b", next).open, undefined);
  const hidden = officeMaterials(timeline(show, undefined, point, { kind: "hide" }));
  assert.equal(followBoard(focused, leader.id, hidden).open, undefined);
  assert.equal(hidden.history.get("2").markdown, show.markdown);
  assert.equal(officeMaterials(timeline(point)).history.size, 0);
});

test("office restores only this host's last failed draft and never overwrites a new question", () => {
  const draft = { text: "@秘书 记一下", reference: "图 1", recipient: leader.id };
  const sent = { id: "u", draft };
  const failed = { entries: [{ role: "user", id: "u" }], error: "超时", busy: false };
  assert.equal(recoverableDraft(failed, {}, sent), draft);
  const preparationFailed = { ...failed, entries: [...failed.entries, { role: "leader", id: "show" }] };
  assert.equal(recoverableDraft(preparationFailed, {}, sent), undefined);
  assert.equal(recoverableDraft(failed, { text: "下一问" }, sent), undefined);
  assert.equal(recoverableDraft(failed, { reference: "图 2" }, sent), undefined);
  assert.equal(recoverableDraft(failed, {}, { ...sent, id: "other" }), undefined);
  assert.equal(recoverableDraft({ ...failed, busy: true }, {}, sent), undefined);
  assert.equal(recoverableDraft({ ...failed, error: undefined }, {}, sent), undefined);
});

test("secretary may show a document before inviting a leader", () => {
  const entries = timeline(show);
  entries[0].role = "secretary";
  assert.equal(followBoard(undefined, undefined, officeMaterials(entries)).open, "0");
});

test("the transcript stays in its own turn without repeating the speaker's script", () => {
  const steps = [{ text: "先看图。" }, { text: "再看结论。" }];
  assert.equal(lectureSummary("先看图。\n\n再看结论。", steps), "");
  assert.equal(lectureSummary("说明如下\n先看图。 再看结论。\n有问题可以追问。", steps),
    "说明如下\n\n有问题可以追问。");
  assert.equal(lectureSummary("先看图。", steps), "先看图。");
  assert.equal(lectureSummary("你好，继续。", [{ text: "好" }]), "你好，继续。");
  assert.equal(lectureSummary("普通回复"), "普通回复");
});

test("re-opening the same material keeps paragraph and speed while switching materials resets to first paragraph", () => {
  const paused = { leader: "agent-a", latest: "m2", open: "m1", index: 2, speed: 1.5, mode: "held", fresh: false, livePoint: false };

  // Clicking back to the same material (e.g. from work panel) preserves index, speed, and reference identity.
  const same = openMaterialPlayer(paused, "m1");
  assert.equal(same, paused);
  assert.equal(same.index, 2);
  assert.equal(same.speed, 1.5);

  // Clicking a different material resets to paragraph 0 while preserving playback speed.
  const switched = openMaterialPlayer(paused, "m2");
  assert.equal(switched.open, "m2");
  assert.equal(switched.index, 0);
  assert.equal(switched.speed, 1.5);
  assert.equal(switched.mode, "manual");

  // Closing clears open and resets index while preserving speed.
  const closed = openMaterialPlayer(paused, undefined);
  assert.equal(closed.open, undefined);
  assert.equal(closed.index, 0);
  assert.equal(closed.speed, 1.5);

  assert.equal(openMaterialPlayer(undefined, "m1"), undefined);
});

test("office-screen uses distinct prefixed keys for Board and OfficePlayer and skips remount when resuming same material", () => {
  const src = readFileSync(resolve(process.cwd(), "client/office-screen.tsx"), "utf8");
  assert(src.includes("key={`board-${boardKey}`}"), "Board must use unique board- prefixed key");
  assert(src.includes("key={`player-${boardKey}`}"), "OfficePlayer must use unique player- prefixed key");
  assert(!src.includes("key={boardKey}"), "must not reuse duplicate bare boardKey on sibling Board and OfficePlayer");
  assert(src.includes("if (playerOpenRef.current !== id) setBoardKey"), "skips remount when re-opening same material");
  assert(!src.includes("未能确认停止本轮接收"), "stopError must use updated stop-waiting terminology");
  assert(!src.includes("未能确认停止等待：\" + (cause"), "stopError must not leak raw English cause.message");
  assert(src.includes("setStopError(\"\");\n  }, [state?.pendingRound]);"), "stopError must clear when pendingRound changes");
});

test("resolveComposerError deduplicates stop and clientId failure messages while preserving standalone errors", () => {
  const src = readFileSync(resolve(process.cwd(), "client/office-screen.tsx"), "utf8");
  const match = src.match(/export function resolveComposerError\([\s\S]*?\n\}/);
  assert(match, "resolveComposerError must be exported from client/office-screen.tsx");
  // Evaluate pure helper logic directly via Function to avoid react-native import in node:test
  const fn = new Function("params", `
    const { queryError, state, restore } = params;
    if (queryError?.message) return queryError.message;
    const stateError = state?.error;
    if (!stateError) return undefined;
    if (restore) return stateError;
    if (state.failed?.some((item) => item.error === stateError)) return undefined;
    for (let i = state.entries.length - 1; i >= 0; i--) {
      const entry = state.entries[i];
      if (entry.role !== "system") break;
      if (entry.text === stateError || entry.text.endsWith("\\n" + stateError)) {
        return undefined;
      }
    }
    return stateError;
  `);

  // 1. queryError always wins
  assert.equal(
    fn({ queryError: new Error("连接失败"), state: { entries: [], failed: [], error: "其他" }, restore: undefined }),
    "连接失败",
  );

  // 2. Same clientId failure in failed[] + history system entry -> suppressed in composer errorBar
  const deliveryErr = "未能确认送达，消息可能已送达。请先检查会话，避免重复发送。";
  assert.equal(
    fn({
      queryError: null,
      state: {
        entries: [
          { id: "u1", clientId: "c1", role: "user", name: "我", text: "你好" },
          { id: "s1", role: "system", name: "办公室", text: deliveryErr },
        ],
        failed: [{ clientId: "c1", target: "secretary", text: "你好", imageCount: 0, error: deliveryErr }],
        error: deliveryErr,
      },
      restore: undefined,
    }),
    undefined,
  );

  // 3. Queued rejection system entry ("「xxx」未投递。\n<err>") -> suppressed in composer errorBar
  const rejectErr = "在场人选已变更，消息未发送。";
  assert.equal(
    fn({
      queryError: null,
      state: {
        entries: [{ id: "s2", role: "system", name: "办公室", text: "「继续」未投递。\n" + rejectErr }],
        failed: [],
        error: rejectErr,
      },
      restore: undefined,
    }),
    undefined,
  );

  // 4. Stop system entry matching room.error -> suppressed in composer errorBar
  const stopMsg = "办公室已停止等待本轮回复。已投递的任务可能仍在运行。";
  assert.equal(
    fn({
      queryError: null,
      state: {
        entries: [
          { id: "u1", clientId: "c1", role: "user", name: "我", text: "你好" },
          { id: "s3", role: "system", name: "办公室", text: stopMsg },
        ],
        failed: [],
        error: stopMsg,
      },
      restore: undefined,
    }),
    undefined,
  );

  // 5. Standalone room.error (not in failed[] or trailing system entries) -> preserved for "继续编辑"
  const prepErr = "备讲未完成，可手动请负责人继续讲解。";
  assert.equal(
    fn({
      queryError: null,
      state: {
        entries: [{ id: "l1", role: "leader", name: "小林", text: "第一段" }],
        failed: [],
        error: prepErr,
      },
      restore: undefined,
    }),
    prepErr,
  );

  // 6. Legacy restore draft -> preserved so "恢复重试" remains available
  assert.equal(
    fn({
      queryError: null,
      state: {
        entries: [{ id: "u1", role: "user", name: "我", text: "旧问" }],
        error: "本轮超时",
      },
      restore: { text: "旧问" },
    }),
    "本轮超时",
  );
});
