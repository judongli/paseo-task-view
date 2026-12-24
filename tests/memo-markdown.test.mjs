import assert from "node:assert/strict";
import test from "node:test";
import {
  applyBlockShortcut,
  applySourceTabIndent,
  codeBlock,
  imageBlock,
  indentListBlock,
  isTaskMemoryAnchor,
  MAX_LIST_INDENT,
  parseInlineMarkdown,
  parseMemoMarkdown,
  plainBlock,
  renumberOrderedLists,
  serializeMemoMarkdown,
} from "../client/memo-markdown.ts";

function parse(content) {
  let key = 0;
  return parseMemoMarkdown(content, () => ++key);
}

test("task memory anchors can be hidden in preview without changing Markdown bytes", () => {
  const lines = [
    "# Tasks",
    "<!-- task:wks_example-01 -->",
    "- Current task",
    "<!-- ordinary comment -->",
    "Example <!-- task:wks_inline -->",
    "    <!-- task:wks_indented -->",
    "```md",
    "<!-- task:wks_example_in_code -->",
    "```",
    "",
  ];
  const content = lines.join("\r\n");
  const blocks = parse(content);
  assert.deepEqual(blocks.filter(isTaskMemoryAnchor).map((block) => block.text), [lines[1]]);
  assert.equal(serializeMemoMarkdown(blocks), content);
  assert.equal(serializeMemoMarkdown(blocks.map((block) =>
    block.text === "Current task" ? { ...block, text: "Edited task" } : block,
  )), content.replace("Current task", "Edited task"));
});

test("parses standalone images without changing surrounding Markdown", () => {
  const content = '## Memo\r\n\t![Diagram\\]](assets/item.png)  \r\nSee ![inline](https://example.com/photo.png)\n\n';
  const blocks = parse(content);
  assert.deepEqual(blocks.map((block) => block.kind), ["h2", "image", "plain", "plain", "plain"]);
  assert.equal(blocks[1].alt, 'Diagram]');
  assert.equal(blocks[1].src, 'assets/item.png');
  assert.equal(serializeMemoMarkdown(blocks), content);
});

test("emits a standard local link and safely round-trips a changed caption", () => {
  const block = imageBlock(1, "assets/item.png", String.raw`A [diagram]\v2`);
  const markdown = serializeMemoMarkdown([block]);
  assert.equal(markdown, String.raw`![A \[diagram\]\\v2](assets/item.png)`);
  assert.equal(parse(markdown)[0].alt, block.alt);
});

test("keeps fenced code in a single editable block and preserves its delimiters and line endings", () => {
  const content = "Start\r\n  ~~~md\r\n![not an image](assets/item.png)\n# code heading\r\n ~~~~~  \r\n\r\n```\n\n```";
  const blocks = parse(content);
  assert.deepEqual(blocks.map((block) => block.kind), ["plain", "code", "plain", "code"]);
  assert.equal(blocks[1].text, "![not an image](assets/item.png)\n# code heading");
  assert.equal(blocks[3].text, "");
  assert.equal(serializeMemoMarkdown(blocks), content);
});

test("new code fences grow when the body contains a competing close fence", () => {
  const text = "a\n```\nb";
  const markdown = serializeMemoMarkdown([codeBlock(1, text)]);
  assert.equal(markdown, "````\n" + text + "\n````");
  assert.equal(parse(markdown)[0].text, text);
});

test("unclosed fences remain literal and are preserved byte for byte", () => {
  const content = "# Heading\n```md\r\n![not an image](assets/item.png)\r\n";
  const blocks = parse(content);
  assert.deepEqual(blocks.map((block) => [block.key, block.kind]), [[1, "h1"], [2, "literal"], [3, "literal"], [4, "literal"]]);
  assert.equal(serializeMemoMarkdown(blocks), content);
});

test("recognizes inline formats in mixed Chinese and English without losing surrounding text", () => {
  const markdown = "**需求驱动**：先系统梳理 Page Object (PO)，在_正文_中用 `PO`，再看[参考](https://example.com/wiki/Page_(object))。__重点__、*斜体*、~~旧方案~~";
  assert.deepEqual(parseInlineMarkdown(markdown), [
    { type: "bold", text: "需求驱动" },
    { type: "text", text: "：先系统梳理 Page Object (PO)，在" },
    { type: "italic", text: "正文" },
    { type: "text", text: "中用 " },
    { type: "code", text: "PO" },
    { type: "text", text: "，再看" },
    { type: "link", label: "参考", url: "https://example.com/wiki/Page_(object)" },
    { type: "text", text: "。" },
    { type: "bold", text: "重点" },
    { type: "text", text: "、" },
    { type: "italic", text: "斜体" },
    { type: "text", text: "、" },
    { type: "strike", text: "旧方案" },
  ]);
});

test("keeps unclosed delimiters and links literal without discarding following text", () => {
  const markdown = "Page Object (PO) **未闭合 *未闭合 `代码 [失效](https://example.com";
  assert.deepEqual(parseInlineMarkdown(markdown), [{ type: "text", text: markdown }]);
  assert.deepEqual(parseInlineMarkdown("**未闭合，*有效* foo_bar_baz"), [
    { type: "text", text: "**未闭合，" },
    { type: "italic", text: "有效" },
    { type: "text", text: " foo_bar_baz" },
  ]);
});

test("keeps raw markers inside code spans and honors escaped Markdown punctuation", () => {
  assert.deepEqual(parseInlineMarkdown("`` `PO` **raw** `` \\*literal\\*"), [
    { type: "code", text: "`PO` **raw**" },
    { type: "text", text: " *literal*" },
  ]);
});

test("parses compound inline formatting without interpreting escaped or code text twice", () => {
  assert.deepEqual(parseInlineMarkdown("**使用 `PO`** [**参考**](https://example.com)"), [
    { type: "bold", text: "使用 `PO`", children: [{ type: "text", text: "使用 " }, { type: "code", text: "PO" }] },
    { type: "text", text: " " },
    { type: "link", label: "**参考**", url: "https://example.com", children: [{ type: "bold", text: "参考" }] },
  ]);
  assert.deepEqual(parseInlineMarkdown("**\\*字面星号\\* `**`**"), [
    {
      type: "bold",
      text: "\\*字面星号\\* `**`",
      children: [{ type: "text", text: "*字面星号* " }, { type: "code", text: "**" }],
    },
  ]);
});

test("preserves ordered markers, divider variants, indentation, and mixed line endings exactly", () => {
  const markdown = "## 核心方向\r\n- **需求驱动**：先系统梳理\n  - 子项 `PO`\r    - [X] 子任务\r\n1. 有序项\n  07.  子有序项\r\n    42. 最深层\n ---  \r\n***\r___\n";
  const blocks = parse(markdown);
  assert.deepEqual(blocks.map(({ kind, indent, order }) => [kind, indent ?? null, order ?? null]), [
    ["h2", null, null], ["list", 0, null], ["list", 1, null], ["task", 2, null],
    ["ordered", 0, 1], ["ordered", 1, 7], ["ordered", 2, 42],
    ["divider", null, null], ["divider", null, null], ["divider", null, null], ["plain", null, null],
  ]);
  assert.equal(blocks[2].text, "子项 `PO`");
  assert.equal(serializeMemoMarkdown(blocks), markdown);
  blocks[5].text = "已修改";
  assert.equal(serializeMemoMarkdown(blocks), markdown.replace("子有序项", "已修改"));
});

test("recognizes ordered lists, dividers and nested tasks as live shortcuts", () => {
  const block = plainBlock(1);
  const ordered = applyBlockShortcut(block, "  6. ");
  assert.equal(ordered.kind, "ordered");
  assert.equal(ordered.indent, 1);
  assert.equal(ordered.order, 6);
  assert.equal(applyBlockShortcut(block, "---").kind, "divider");
  const list = applyBlockShortcut(block, "    - ");
  const task = applyBlockShortcut(list, "[ ] 子任务");
  assert.equal(task.kind, "task");
  assert.equal(task.indent, 2);
  assert.equal(serializeMemoMarkdown([task]), "    - [ ] 子任务");
});

test("supports multi-level list indentation up to MAX_LIST_INDENT with lossless round-trip", () => {
  const md = [
    "1. 第一级",
    "  1. 第二级",
    "    - 第三级",
    "      * 第四级",
    "        - [ ] 第五级",
    "          - [x] 第六级",
    "            - 第七级（6层缩进）",
  ].join("\n");
  const blocks = parse(md);
  assert.deepEqual(
    blocks.map((b) => b.indent),
    [0, 1, 2, 3, 4, 5, MAX_LIST_INDENT],
  );
  assert.equal(serializeMemoMarkdown(blocks), md);
});

test("indentListBlock handles Tab indent, Shift+Tab outdent, and nested ordered renumbering", () => {
  const md = "1. 第一项\n2. 第二项\n3. 第三项\n4. 第四项";
  const blocks = parse(md);

  // Tab on item 3 ("3. 第三项") -> becomes "  1. 第三项" under item 2, item 4 becomes "3. 第四项"
  const indented = indentListBlock(blocks, 2, 1);
  assert.ok(indented);
  assert.equal(
    serializeMemoMarkdown(indented),
    "1. 第一项\n2. 第二项\n  1. 第三项\n3. 第四项",
  );

  // Pressing Tab again on item 3 cannot exceed prev.indent + 1 (stays at indent 1 -> returns null)
  assert.equal(indentListBlock(indented, 2, 1), null);

  // Shift+Tab on item 3 -> restores back to "3. 第三项" and "4. 第四项"
  const outdented = indentListBlock(indented, 2, -1);
  assert.ok(outdented);
  assert.equal(serializeMemoMarkdown(outdented), md);

  // Task items indent & outdent cleanly while preserving checked state
  const tasks = parse("- [ ] 父任务\n- [x] 子任务");
  const nestedTask = indentListBlock(tasks, 1, 1);
  assert.ok(nestedTask);
  assert.equal(serializeMemoMarkdown(nestedTask), "- [ ] 父任务\n  - [x] 子任务");
  const backTask = indentListBlock(nestedTask, 1, -1);
  assert.ok(backTask);
  assert.equal(serializeMemoMarkdown(backTask), "- [ ] 父任务\n- [x] 子任务");
});

test("applySourceTabIndent indents and outdents single or multiple selected lines in source mode", () => {
  const src = "1. A\n2. B\n3. C";
  // Indent single line ("2. B")
  const r1 = applySourceTabIndent(src, { start: 6, end: 6 }, false);
  assert.equal(r1.text, "1. A\n  2. B\n3. C");
  assert.deepEqual(r1.selection, { start: 8, end: 8 });

  // Outdent back
  const r2 = applySourceTabIndent(r1.text, r1.selection, true);
  assert.equal(r2.text, src);
  assert.deepEqual(r2.selection, { start: 6, end: 6 });

  // Multi-line selection across lines 2 and 3
  const r3 = applySourceTabIndent(src, { start: 5, end: 14 }, false);
  assert.equal(r3.text, "1. A\n  2. B\n  3. C");
  assert.equal(renumberOrderedLists(parse(r3.text))[1].order, 1);
  assert.equal(renumberOrderedLists(parse(r3.text))[2].order, 2);
});
