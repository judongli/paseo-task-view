import { test } from "node:test";
import assert from "node:assert/strict";
import {
  boardBlocks, boardCue, interruptBoard,
  narrationInset, narrationPlacement,
  cursorPlacement,
  figureTarget,
  phraseBox,
  tableTarget,
  diagram,
  hasNewExplanation,
  locate,
  reference,
  safeRaster, isMediaUri, spotlight, spotAt, isVideoUri, blockRef, innerBox, clockText, parseDiff, diffRowIndex, mermaidFlow,
  unit,
} from "../client/office-board-logic.ts";

test("paused board flags changed presentations, ignoring unchanged polls and clearing on resume", () => {
  const held = { kind: "point", markdown: "![图](office:toc)", anchor: "图", x: 0, y: 1 };
  assert.equal(hasNewExplanation(held, { ...held }), false);
  assert.equal(hasNewExplanation(held, { kind: "hide" }), false);
  for (const change of [
    { kind: "show" },
    { markdown: "# 新文档" },
    { title: "新标题" },
    { anchor: "其他位置" },
    { label: "看这里" },
    { x: 0.5 },
    { y: 0 },
  ]) {
    const latest = { ...held, ...change };
    assert.equal(hasNewExplanation(held, latest), true);
    assert.equal(hasNewExplanation(undefined, latest), false);
  }
});

test("Markdown keeps code literal, table escapes, headings and unique locations", () => {
  const blocks = boardBlocks(
    [
      "# 文档",
      "#### 正文",
      "**重要** 数据",
      "",
      "| 值 | 列 |",
      "| :--- | ---: |",
      "| a\\|b | 23 |",
      "~~~ts",
      "![例子](office:toc)",
      "~~~",
    ].join("\r\n")
  );
  assert.deepEqual(
    blocks.map((b) => b.kind),
    ["heading", "heading", "body", "table", "code"]
  );
  assert.equal(blocks[3].rows[1][0], "a|b");
  assert.equal(locate(blocks, "重要"), 2);
  assert.equal(locate(blocks, "23"), 3);
  assert.equal(locate(blocks, "例子"), 4);
  assert.equal(locate(blocks, "文"), -1);
  assert.equal(locate(boardBlocks("重复重复"), "重复"), -1);
  assert.equal(locate(blocks, "不存在"), -1);
});

test("TOC maps actual chapters or list entries and flows retain encoded node labels", () => {
  const blocks = boardBlocks("# 说明\n![目录结构](office:toc)\n## 选任务\n内容\n## 看结果");
  assert.equal(locate(blocks, "目录结构"), 1);
  assert.deepEqual(diagram("office:toc", blocks), [
    { label: "选任务", index: 2 },
    { label: "看结果", index: 4 },
  ]);
  assert.equal(diagram("office:toc", boardBlocks("- 第一项\n- 第二项"))[1].index, 1);
  assert.deepEqual(
    diagram("office:flow?A|B%20C|%E7%BB%93%E6%9D%9F", []).map((n) => n.label),
    ["A", "B C", "结束"]
  );
  assert.deepEqual(diagram("https://example.com", []), []);
});

test("only bounded inline raster sources with matching headers are passed to Image", () => {
  assert.ok(
    safeRaster(
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    )
  );
  assert.ok(safeRaster("data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2Q=="));
  for (const uri of [
    "file:///tmp/a.jpg",
    "javascript:alert(1)",
    "https://example.com/a.png",
    "data:image/svg+xml;base64,PHN2Zz4=",
    "data:image/png;base64,PHN2Zz4=",
    "data:image/png;base64,iVBORw0KGgo" + "a".repeat(16000),
  ])
    assert.equal(safeRaster(uri), false);
});

test("references keep scoped context, actual zero coordinates and omit image payloads", () => {
  const blocks = boardBlocks(
    "## 导航\n左侧目录\n![目录结构](data:image/png;base64,iVBORw0KGgoAAA)\n右侧正文"
  );
  const ref = reference(blocks, 2, "方案", "第二节", { x: 0, y: 1 });
  for (const phrase of ["方案", "导航", "目录结构", "第二节", "左侧目录", "右侧正文", "x=0.000", "y=1.000"])
    assert.ok(ref.includes(phrase));
  assert.ok(!ref.includes("base64"));
  assert.ok(reference(blocks, 1, "资料", "长".repeat(8000)).length <= 4000);
  assert.deepEqual([-1, 0, 0.25, 1, 3, NaN].map(unit), [0, 0, 0.25, 1, 1, 0.5]);
});

test("visible anchors resolve formatted phrases, cells and decoded flow nodes unambiguously", () => {
  const blocks = boardBlocks(
    "先**看**结论\n| 项目 | 结果 |\n|---|---|\n| 一 | **已完成** |\n![流程](office:flow?开始|检查%20API|结束)"
  );
  assert.equal(locate(blocks, "先看结论"), 0);
  assert.equal(locate(blocks, "已完成"), 1);
  assert.deepEqual(tableTarget(blocks[1].rows, "已完成"), { row: 1, col: 1 });
  assert.equal(locate(blocks, "检查 API"), 2);
  assert.equal(locate(boardBlocks("检查\n![流程](office:flow?开始|检查)"), "检查"), -1);
  const frame = { x: 12, y: 100, width: 300, height: 170 };
  const node = figureTarget(blocks[2], blocks, { anchor: "检查 API" }, frame);
  assert.deepEqual(node, { x: 15, y: 159, width: 294, height: 52 });
  assert.equal(figureTarget(blocks[2], blocks, { anchor: "流程", y: 1 }, frame).y, 215);
  assert.deepEqual(figureTarget({ uri: "data:" }, [], { x: 0, y: 1 }, frame), {
    x: 12,
    y: 270,
    width: 0,
    height: 0,
  });
});

test("native phrase uses measured line breaks and cursor leaves a clear lane above the exact cell", () => {
  assert.deepEqual(
    phraseBox(
      [
        { text: "上一行", x: 0, y: 0, width: 60, height: 24 },
        { text: "A阶段", x: 2, y: 24, width: 50, height: 24 },
      ],
      "上一行A阶段",
      "阶段"
    ),
    { x: 12, y: 24, width: 40, height: 24 }
  );
  for (const width of [240, 310, 726]) {
    for (const x of [0, width / 2, width - 110]) {
      const box = { x, y: 248, width: 110, height: 39 };
      const c = cursorPlacement(box, width, box.y);
      assert.ok(c.nameX >= 0 && c.nameX + c.nameWidth <= width);
      assert.ok(c.nameY >= box.y - 34 && c.nameY + 23 < box.y);
      assert.ok(c.arrowY >= box.y - 34 && c.arrowY + 26 === box.y);
      assert.ok(c.left ? c.nameX + c.nameWidth <= c.tip - 20 : c.nameX >= c.tip + 20);
    }
  }
  assert.ok(cursorPlacement({ x: 70, y: 180, width: 40, height: 20 }, 310, 100).side);
});

test("legacy paused polling compares new marks and steps by value", () => {
  const action = { kind: "show", anchor: "说明", steps: [{ anchor: "说明", text: "第一段" }] };
  assert.equal(hasNewExplanation(action, JSON.parse(JSON.stringify(action))), false);
  assert.equal(hasNewExplanation(action, { ...action, mark: "underline" }), true);
  assert.equal(hasNewExplanation(action, { ...action, steps: [] }), true);
});

test("caption fits narrow and wide boards and clears visible phrases, points and tall figures", () => {
  for (const width of [190, 320, 420, 860]) for (const height of [110, 168, 360, 680]) {
    for (const w of [0, 60, width - 12]) for (const h of [0, 24, height * 2]) {
      const inset = narrationInset(height, { x: 0, y: 0, width: w, height: h });
      for (const x of [0, (width - w) / 2, width - w]) {
        for (const y of [inset, (height + inset) / 2, height - 1]) {
          const box = { x, y, width: w, height: Math.min(h, height - y) };
          for (const text of ["输入框", "长段落".repeat(2000)]) {
            const f = narrationPlacement(width, height, text, box);
            const top = f.top ?? height - f.bottom - f.maxHeight;
            assert.ok(f.left >= 0 && f.left + f.width <= width);
            assert.ok(top >= 0 && top + f.maxHeight <= height && f.maxHeight >= 38);
            assert.ok(f.left + f.width <= x || f.left >= x + w ||
              top + f.maxHeight <= y || top >= y + box.height);
            assert.ok(f.tip);
            assert.ok(f.tip.x >= x && f.tip.x <= x + w);
            assert.ok(f.tip.y >= y && f.tip.y <= y + box.height);
          }
        }
      }
    }
  }
});

test("unanchored or scrolled-away narration stays centered without a stale arrow", () => {
  const free = narrationPlacement(320, 200, "开场");
  assert.equal(free.tip, undefined);
  assert.equal(free.left + free.width / 2, 160);
  assert.equal(narrationPlacement(320, 200, "长".repeat(600)).top, free.top);
  assert.deepEqual(narrationPlacement(320, 200, "开场", { x: 10, y: -35, width: 50, height: 20 }), free);
});

test("manual next releases the interrupted cue even for identical adjacent marks", () => {
  const action = { kind: "show", markdown: "目标", anchor: "目标", mark: "circle" };
  const interrupted = boardCue(action, '["doc",0]');
  assert.equal(boardCue({ ...action }, '["doc",0]'), interrupted);
  assert.notEqual(boardCue(action, '["doc",1]'), interrupted);
});

test("scrolling during a same-location reply cancels resume even if board scrolling already stopped", () => {
  const stopped = { current: false };
  let mode = "auto";
  const pause = () => { if (mode === "auto") mode = "held"; };
  assert.equal(interruptBoard(stopped, pause), true);
  assert.equal(mode, "held");
  mode = "auto"; // A follow-up starts the reply clock, with no new board cue.
  assert.equal(interruptBoard(stopped, pause), false);
  assert.equal(mode, "held");
});

test("one line of several images is one compare block; anchors can name either shot", () => {
  const blocks = boardBlocks(["# 对比", "![前](media:aaaaaaaaaaaaaaaa) ![后](media:bbbbbbbbbbbbbbbb)", "说明文字"].join("\n"));
  assert.deepEqual(blocks.map((b) => b.kind), ["heading", "image", "body"]);
  assert.deepEqual(blocks[1].shots, [
    { alt: "前", uri: "media:aaaaaaaaaaaaaaaa" },
    { alt: "后", uri: "media:bbbbbbbbbbbbbbbb" },
  ]);
  assert.equal(locate(blocks, "前"), 1);
  assert.equal(locate(blocks, "后"), 1);
  assert.equal(boardBlocks("![单](media:aaaaaaaaaaaaaaaa)")[0].shots, undefined);
});

test("media uris bypass the inline data-url limit but only for well-formed ids", () => {
  assert.equal(isMediaUri("media:0123456789abcdef"), true);
  assert.equal(isMediaUri("media:missing"), true);
  assert.equal(isMediaUri("media:../x"), false);
  assert.equal(isMediaUri("https://x/y.png"), false);
});

test("spotlight placement clamps the annotation inside the image", () => {
  assert.deepEqual(spotlight({ x: 0.1, y: 0.1 }), { x: 0.1, y: 0.1, side: "right", below: true });
  assert.deepEqual(spotlight({ x: 0.9, y: 0.9 }), { x: 0.9, y: 0.9, side: "left", below: false });
});

test("pointing inside a compare block lands in the named shot's tile", () => {
  const blocks = boardBlocks("![前](media:aaaaaaaaaaaaaaaa) ![后](media:bbbbbbbbbbbbbbbb)");
  const frame = { x: 10, y: 20, width: 400, height: 100 };
  const t = figureTarget(blocks[0], blocks, { kind: "point", anchor: "后", x: 0.5, y: 0.25 }, frame);
  assert.deepEqual(t, { x: 10 + 200 + 100, y: 20 + 25, width: 0, height: 0 });
  assert.deepEqual(figureTarget(blocks[0], blocks, { kind: "point", anchor: "前" }, frame), { x: 10, y: 20, width: 200, height: 100 });
});

test("spotlight position maps into the named compare tile and stays absent without coordinates", () => {
  const blocks = boardBlocks("![前](media:aaaaaaaaaaaaaaaa) ![后](media:bbbbbbbbbbbbbbbb)");
  assert.deepEqual(spotAt(blocks[0], { kind: "point", anchor: "后", x: 0.5, y: 0.25 }), { x: 0.75, y: 0.25 });
  assert.deepEqual(spotAt(blocks[0], { kind: "point", anchor: "前", x: 1, y: 0 }), { x: 0.5, y: 0 });
  assert.equal(spotAt(blocks[0], { kind: "point", anchor: "前" }), undefined);
});

test("html fences become named demo blocks; videos are their own block kind", () => {
  const blocks = boardBlocks([
    "```html id=login", "<button id=go>Go</button>", "```",
    "```html src=media:0123456789abcdef.html", "```",
    "```ts", "const x = 1", "```",
    "![录屏](media:0123456789abcdef.mp4)",
  ].join("\n"));
  assert.deepEqual(blocks.map((b) => b.kind), ["html", "html", "code", "video"]);
  assert.deepEqual([blocks[0].text, blocks[0].html], ["login", { source: "<button id=go>Go</button>", src: undefined }]);
  assert.deepEqual([blocks[1].text, blocks[1].html.src], ["html2", "media:0123456789abcdef.html"]);
  assert.equal(blocks[3].text, "录屏");
  assert.equal(isVideoUri("media:0123456789abcdef.mp4"), true);
  assert.equal(isVideoUri("media:0123456789abcdef"), false);
  assert.equal(isMediaUri("media:0123456789abcdef.mp4"), true);
});

test("block anchors: name#selector reaches a demo, name@time reaches a video, else plain text rules", () => {
  assert.deepEqual(blockRef("login#.btn > span"), { name: "login", selector: ".btn > span" });
  assert.deepEqual(blockRef("录屏@0:12"), { name: "录屏", from: 12 });
  assert.deepEqual(blockRef("录屏@1:02:03-1:02:10"), { name: "录屏", from: 3723, to: 3730 });
  assert.deepEqual(blockRef("录屏@12-20"), { name: "录屏", from: 12, to: 20 });
  assert.equal(blockRef("普通短语"), undefined);
  assert.equal(blockRef("录屏@later"), undefined);
  const blocks = boardBlocks([
    "# 页", "```html id=login", "<i id=a>x</i>", "```", "文字里提到 login", "![录屏](media:0123456789abcdef.mp4)", "![图](media:0123456789abcdef)",
  ].join("\n"));
  assert.equal(locate(blocks, "login#.btn"), 1);
  assert.equal(locate(blocks, "html1#.btn"), -1);
  assert.equal(locate(blocks, "录屏@0:12"), 3);
  assert.equal(locate(blocks, "录屏"), 3);
  assert.equal(locate(blocks, "登录#nothing"), -1);
  assert.equal(locate(boardBlocks("```html\n<b>x</b>\n```\n文"), "html1#b"), 0);
});

test("a selector rect inside a demo frame becomes a board box", () => {
  assert.deepEqual(innerBox({ x: 10, y: 20, width: 400, height: 300 }, { x: 5, y: 6, width: 50, height: 20 }), { x: 15, y: 26, width: 50, height: 20 });
  assert.deepEqual(innerBox({ x: 10, y: 20, width: 400, height: 300 }, undefined), { x: 10, y: 20, width: 400, height: 300 });
});

test("clock text matches the anchor syntax", () => {
  assert.equal(clockText(12), "0:12");
  assert.equal(clockText(3723), "1:02:03");
});

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts", "index 1..2 100644", "--- a/src/a.ts", "+++ b/src/a.ts",
  "@@ -10,3 +10,4 @@ fn", " keep", "-old line", "+new line", "+added", " tail",
  "@@ -40 +41 @@", "--- not a header", "+++ also body",
].join("\n");

test("unified diff rows carry old/new line numbers and survive header-looking body lines", () => {
  const rows = parseDiff(DIFF);
  assert.deepEqual(rows.slice(0, 5).map((r) => r.type), ["file", "file", "file", "file", "hunk"]);
  const body = rows.slice(5).map((r) => [r.type, r.oldNo, r.newNo]);
  assert.deepEqual(body, [
    ["ctx", 10, 10], ["del", 11, undefined], ["add", undefined, 11], ["add", undefined, 12], ["ctx", 12, 13],
    ["hunk", undefined, undefined], ["del", 40, undefined], ["add", undefined, 41],
  ]);
  assert.equal(rows.at(-2).text, "-- not a header");
  assert.equal(diffRowIndex(rows, 12, false), 8);
  assert.equal(diffRowIndex(rows, 11, true), 6);
  assert.equal(diffRowIndex(rows, 999, false), -1);
});

test("diff fences are named blocks; name:L42 and name:-L10 point at lines", () => {
  const blocks = boardBlocks(["```diff id=fix", DIFF, "```", "```diff", "+x", "```"].join("\n"));
  assert.deepEqual(blocks.map((b) => [b.kind, b.text]), [["diff", "fix"], ["diff", "diff2"]]);
  assert.equal(blocks[0].diff.length, 13);
  assert.deepEqual(blockRef("fix:L42"), { name: "fix", line: 42 });
  assert.deepEqual(blockRef("fix:-L10"), { name: "fix", line: 10, old: true });
  assert.equal(locate(blocks, "fix:L41"), 0);
  assert.equal(locate(blocks, "diff2:-L1"), 1);
  assert.equal(locate(blocks, "nope:L1"), -1);
});

test("simple mermaid flowcharts reuse the office:flow figure; anything fancier stays code", () => {
  const blocks = boardBlocks([
    "```mermaid id=pipeline", "graph TD", "  A[提交代码] --> B(构建) -->|通过| C{发布?}", "  B --> D[修复]", "  C --> E[上线]", "```",
    "```mermaid", "sequenceDiagram", "A->>B: hi", "```",
    "```mermaid", "graph LR", "subgraph x", "A-->B", "end", "```",
  ].join("\n"));
  assert.deepEqual(blocks.map((b) => b.kind), ["image", "code", "code"]);
  assert.equal(blocks[0].text, "pipeline");
  assert.deepEqual(diagram(blocks[0].uri, blocks).map((n) => n.label), ["提交代码", "构建", "发布?", "修复", "上线"]);
  assert.equal(locate(blocks, "构建"), 0);
  assert.equal(locate(blocks, "pipeline"), 0);
  assert.deepEqual(mermaidFlow("flowchart LR\nA-->B\nB-->A"), ["A", "B"]);
  assert.equal(mermaidFlow("pie title x"), undefined);
});
