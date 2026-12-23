import assert from "node:assert/strict";
import test from "node:test";
import {
  countStatuses, criterionStatus, defaultOpenIndex, inferHeadline, normalizeReportText,
  parseReportBlocks, splitNotDoing,
} from "../client/report-text.ts";

test("literal \\n becomes a real line break", () => {
  assert.equal(normalizeReportText("a\\nb\r\nc"), "a\nb\nc");
});

test("blocks: ordered / unordered lists and paragraphs", () => {
  const blocks = parseReportBlocks("先做三件事：\\n1. 读 `a.ts`\\n2. 改 **b**\\n- 备注一\\n- 备注二");
  assert.deepEqual(blocks.map((b) => b.kind), ["p", "ol", "ul"]);
  assert.deepEqual(blocks[1].items, ["读 `a.ts`", "改 **b**"]);
  assert.deepEqual(blocks[2].items, ["备注一", "备注二"]);
});

test("inline numbering on one line is split only when sequential from 1", () => {
  const blocks = parseReportBlocks("方案：1. 先加字段。2. 再改前端。3. 补测试");
  assert.deepEqual(blocks.map((b) => b.kind), ["p", "ol"]);
  assert.equal(blocks[1].items.length, 3);
  assert.deepEqual(parseReportBlocks("版本 2. 3 是新的").map((b) => b.kind), ["p"]);
});

test("splitNotDoing extracts the trailing clause", () => {
  const r = splitNotDoing("1. 做 A\n2. 做 B\n明确不做：不改状态机，不引入新依赖。");
  assert.equal(r.plan, "1. 做 A\n2. 做 B");
  assert.deepEqual(r.notDoing, ["不改状态机", "不引入新依赖"]);
  const lit = splitNotDoing("做 A。明确不做：不改 X；不改 Y");
  assert.deepEqual(lit.notDoing, ["不改 X", "不改 Y"]);
  assert.equal(lit.plan, "做 A。");
});

test("splitNotDoing keeps the original text when nothing can be split", () => {
  assert.deepEqual(splitNotDoing("只有方案，没有排除项"), { plan: "只有方案，没有排除项", notDoing: [] });
  assert.deepEqual(splitNotDoing("方案。明确不做："), { plan: "方案。明确不做：", notDoing: [] });
});

test("splitNotDoing handles bold markers and literal \\n", () => {
  const r = splitNotDoing("做 A\\n**明确不做**：不做 B");
  assert.deepEqual(r.notDoing, ["不做 B"]);
  assert.equal(r.plan, "做 A");
});

test("headline is the first sentence", () => {
  assert.deepEqual(inferHeadline("全部通过，可验收。另有一项待确认。遗留：无"), {
    headline: "全部通过，可验收", rest: "另有一项待确认。遗留：无",
  });
  assert.deepEqual(inferHeadline("没有句号"), { headline: "没有句号", rest: "" });
  assert.deepEqual(inferHeadline("第一行\\n第二行"), { headline: "第一行", rest: "第二行" });
  assert.deepEqual(inferHeadline("  "), { headline: "", rest: "" });
  assert.equal(inferHeadline("好了！继续").headline, "好了！");
});

test("criterion status and default open index", () => {
  assert.equal(criterionStatus({ passed: true, kind: "auto" }, true), "pass");
  assert.equal(criterionStatus({ passed: false, kind: "manual" }, true), "wait");
  assert.equal(criterionStatus({ passed: false, kind: "auto" }, true), "fail");
  assert.equal(criterionStatus({ passed: false, kind: "auto" }, false), "todo");
  assert.deepEqual(countStatuses(["pass", "wait", "pass", "fail"]), { pass: 2, wait: 1, fail: 1, todo: 0 });
  assert.equal(defaultOpenIndex(["pass", "fail", "wait"]), 2);
  assert.equal(defaultOpenIndex(["pass", "pass"]), 0);
});

test("splitNotDoing prefers a standalone heading and ignores mid-sentence mentions", () => {
  const r = splitNotDoing("## 做法\n1. 先把「明确不做：xx」单独成块\n## 明确不做\n- 不改状态机\n- 不加新依赖");
  assert.deepEqual(r.notDoing, ["不改状态机", "不加新依赖"]);
  assert.equal(r.plan, "## 做法\n1. 先把「明确不做：xx」单独成块");
});
