import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateGenUi, parseGenUi, splitMarkdownAndUiBlocks } from "../client/genui-parser.ts";
import { measureGenUiTable, sizeGenUiTable } from "../client/genui-table-layout.ts";

test("splits UI and GenUI fences without interpreting examples inside normal code", () => {
  const markdown = [
    "Before the card",
    "",
    "````ts",
    "const sample = '```ui';",
    "```ui",
    'Text("example code")',
    "```",
    "````",
    "",
  ].join("\n") + "\n";
  const source = markdown +
    '```ui\nCard("Status", [Text("Ready")])\n```\n' +
    '\nRead the next section.\n\n' +
    '```json\n{"language":"ui"}\n```\n\n' +
    '```genui\nText("More")\n```\n';
  const segments = splitMarkdownAndUiBlocks(source);
  assert.deepEqual(segments.map(({ kind }) => kind), ["markdown", "ui", "markdown", "ui"]);
  assert.equal(segments[0].text, markdown);
  assert.equal(segments[1].source.trim(), 'Card("Status", [Text("Ready")])');
  assert.match(segments[2].text, /```json\n\{"language":"ui"\}\n```/);
  assert.equal(segments[3].source.trim(), 'Text("More")');
  const unfinished = '```ui\nText("Draft")';
  assert.deepEqual(splitMarkdownAndUiBlocks(unfinished), [{ kind: "markdown", text: unfinished }]);
});

test("parses a real-world card with multiline steps, tone and follow-up actions", () => {
  const result = parseGenUi(String.raw`heading = 'Delivery update'
Card(heading, [
  Callout("Ready to review\nSee the \"notes\" below.", tone: "info", title: "Status"),
  Steps([
    {title: "Gather feedback", detail: "Confirm scope", status: "done"},
    {"title": "Prepare demo", "status": "current",},
  ]),
  FollowUps(["Show details", "What changed?"]),
])`);
  assert.equal(result.ok, true, result.error);
  const [card] = result.nodes;
  assert.equal(card.name, "Card");
  assert.equal(card.args[0], "Delivery update");
  const [callout, steps, followups] = card.args[1];
  assert.equal(callout.named.tone, "info");
  assert.equal(callout.args[0], 'Ready to review\nSee the "notes" below.');
  assert.equal(steps.args[0][1].status, "current");
  assert.deepEqual(followups.args[0], ["Show details", "What changed?"]);
});

test("parses table and form bindings and re-evaluates from explicit state", () => {
  const result = parseGenUi(`$q1_fields = "first"
$notes = ""
rows = [["A", "Baseline"], ["B", "Expanded"]]
prompt = "Selected: " + ($q1_fields === "first" ? "First" : "Second")
Card("Review scope", [
  Table(["Option", "Scope"], rows),
  Form([
    Choice($q1_fields, ["first", "second"], label: "Data scope"),
    TextArea($notes, {label: "Notes", placeholder: "Anything else?"}),
  ], submit: "Send answers"),
  Text(prompt),
  Button("Confirm", Send(prompt), variant: "primary"),
])`);
  assert.equal(result.ok, true, result.error);
  const getChildren = ({ nodes }) => nodes[0].args[1];
  const [table, form, text, button] = getChildren(result);
  assert.deepEqual(table.args[1], [["A", "Baseline"], ["B", "Expanded"]]);
  assert.equal(form.named.submit, "Send answers");
  assert.deepEqual(form.args[0][0].args[0], { kind: "binding", name: "$q1_fields", value: "first" });
  assert.equal(form.args[0][1].args[1].placeholder, "Anything else?");
  assert.equal(text.args[0], "Selected: First");
  assert.equal(button.named.variant, "primary");

  const updated = evaluateGenUi(result.program, { ...result.state, $q1_fields: "second", $notes: "Review setup" });
  assert.equal(updated.ok, true, updated.error);
  assert.equal(getChildren(updated)[1].args[0][1].args[0].value, "Review setup");
  assert.equal(getChildren(updated)[2].args[0], "Selected: Second");
});

test("unsupported or malformed expressions fail within bounded time without executing host code", () => {
  const invalid = [
    'Card("Incomplete", [Text("missing close")',
    'Text(globalThis.location.href)',
    'Text((() => "could execute")())',
    'Text(Object.constructor("return 1")())',
    'Text({__proto__: {value: true}})',
    'Button("Unsafe", OpenUrl("https://example.com"))',
    `Text(${"(".repeat(5_000)}true${")".repeat(5_000)})`,
    `Text("${"x".repeat(200_000)}")`,
  ];
  for (const source of invalid) {
    assert.equal(parseGenUi(source).ok, false, source.length > 100 ? "large input" : source);
  }
});

test("bounds expansion of aliased values and generated strings", () => {
  const aliases = ['a0 = [Text("leaf")]'];
  for (let i = 1; i <= 18; i++) aliases.push(`a${i} = [a${i - 1}, a${i - 1}]`);
  assert.equal(parseGenUi([...aliases, "Card('Large', a18)"].join("\n")).ok, false);
  assert.equal(parseGenUi([...aliases, "Text(JSON.stringify(a18))"].join("\n")).ok, false);

  const text = ['s0 = "0123456789"'];
  for (let i = 1; i <= 14; i++) text.push(`s${i} = s${i - 1} + s${i - 1}`);
  assert.equal(parseGenUi([...text, "Text(s14)"].join("\n")).ok, false);

  const parsed = parseGenUi('$notes = ""\nText($notes)');
  assert.equal(parsed.ok, true, parsed.error);
  assert.equal(evaluateGenUi(parsed.program, { $notes: "x".repeat(120_000) }).ok, false);
});

test("tables fill a wide card, weight text columns, and scroll only below their minimum width", () => {
  const status = { kind: "component", name: "Badge", args: ["待验收"], named: {} };
  const columns = measureGenUiTable(
    ["方案", "说明", "状态"],
    [["路径一", "使用一段较长的文字说明需求的背景与验收条件，避免把描述列挤成许多短行。", status]],
  );
  const wide = sizeGenUiTable(columns, 640);
  assert.equal(wide.width, 640);
  assert.equal(wide.widths.reduce((total, width) => total + width), 640);
  assert.equal(wide.overflows, false);
  assert.ok(wide.widths[1] > wide.widths[2] * 2);
  assert.ok(wide.widths[2] >= columns[2].minimum);
  assert.equal(sizeGenUiTable(columns, 300).overflows, false);

  const narrow = sizeGenUiTable(columns, 220);
  assert.equal(narrow.overflows, true);
  assert.deepEqual(narrow.widths, columns.map(({ minimum }) => minimum));
  assert.ok(narrow.width > 220);
  assert.equal(sizeGenUiTable(measureGenUiTable(["编号", "状态", "分类", "备注", "来源", "完成"], []), 320).overflows, true);
});

test("renders nested Tree and requested widgets without unavailable placeholders", () => {
  // Use isolated host primitives to check the real component output without native or DOM dependencies.
  const program = async () => {
    const assert = (await import("node:assert/strict")).default;
    const { mock } = await import("bun:test");
    const React = require("react");
    mock.module("react", () => ({
      ...React,
      useMemo: (run) => run(),
      useRef: (value) => ({ current: value }),
      useState: (value) => [typeof value === "function" ? value() : value, () => {}],
    }));
    mock.module("react-native", () => ({
      Pressable: "Pressable", ScrollView: "ScrollView", Switch: "Switch", Text: "Text",
      TextInput: "TextInput", View: "View", StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
    }));
    const { InlineGenUiBlock } = await import("./client/inline-genui-block.tsx");
    const source = `Card("Structured examples", [
      Tabs(["Overview"], [Text("Tab body")]),
      Code("Examples only"),
      Divider(),
      Section("Section title", [Text("Section body")]),
      Tree([{label:"Root node", children:[{label:"Child node", note:"Branch note", badge:"Review"}]}]),
      Findings([{title:"Finding title", severity:"medium"}]),
      Plan([{title:"Plan title"}]),
      Decision([{name:"Decision option", scores:[4]}], ["Quality"]),
      Status([{name:"Status name", status:"on-track"}]),
      Alert("Alert body"),
      Timeline([{time:"Today", title:"Timeline title"}]),
      Progress(45, 100, label:"Progress label"),
      Kv([["Key name","Key value"]]),
      Board([{title:"Board item", status:"Ready"}], ["Ready"]),
      Acceptance([{name:"Acceptance name", status:"passed"}]),
      Acceptance([{name:"Sparse checks", cells:{covered:"passed"}}], ["Absent column", "covered"]),
      Json({sample:"Json value"}),
    ])`;
    const colors = {
      surface0: "#fff", surface1: "#f8f8f8", surface2: "#eee", border: "#ccc",
      foreground: "#111", foregroundMuted: "#444", accent: "#258", accentForeground: "#fff",
      statusSuccess: "#262", statusWarning: "#840", statusDanger: "#822",
    };
    const text = [];
    const ids = [];
    const walk = (node) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (typeof node === "string" || typeof node === "number") { text.push(String(node)); return; }
      if (!React.isValidElement(node)) return;
      if (typeof node.type === "function") return walk(node.type(node.props));
      if (node.props.testID) ids.push(node.props.testID);
      walk(node.props.children);
    };
    walk(React.createElement(InlineGenUiBlock, { source, theme: { colors } }));
    assert.ok(ids.includes("genui-tree"));
    assert.equal(ids.filter((id) => id === "genui-tree-node").length, 2);
    const output = text.join(" ");
    for (const label of ["Tab body", "Examples only", "Section body", "Root node", "Child node",
      "Branch note", "Review", "Finding title", "Plan title", "Decision option", "Status name",
      "Alert body", "Timeline title", "Progress label", "Key value", "Board item", "Acceptance name", "Json value"]) {
      assert.ok(output.includes(label), `Missing rendered text: ${label}`);
    }
    assert.ok(output.includes("covered"));
    assert.ok(!output.includes("Absent column"));
    assert.doesNotMatch(output, /unavailable|Card\(/);
  };
  const result = spawnSync(process.execPath, ["-e", `await (${program.toString()})();`], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("parses a nested Tree inside Section and preserves existing Tabs, Code, and Divider", () => {
  const result = parseGenUi(`tree = [
  {label: "Project", badge: "Ready", children: [
    {label: "Application", note: "Source", children: ["index.ts", {label: "assets/", children: ["icon.svg"]}]},
  ]},
]
Section("Project overview", [
  Tabs(["Structure", "Example"], [
    Tree(tree),
    Stack([Code("bun test", language: "shell"), Divider()]),
  ]),
])`);
  assert.equal(result.ok, true, result.error);
  const [section] = result.nodes;
  const [tabs] = section.args[1];
  const [tree, stack] = tabs.args[1];
  const [code, divider] = stack.args[0];
  assert.deepEqual([section.name, tabs.name, tree.name, code.name, divider.name], [
    "Section", "Tabs", "Tree", "Code", "Divider",
  ]);
  const [project] = tree.args[0];
  assert.equal(project.badge, "Ready");
  assert.equal(project.children[0].note, "Source");
  assert.deepEqual(project.children[0].children[1].children, ["icon.svg"]);
  assert.equal(code.named.language, "shell");
});

test("preserves native status card arguments and distinct alias names", () => {
  const result = parseGenUi(`Card("Launch readiness", [
  Findings([{severity: "medium", title: "Check the build", file: "src/release.ts", line: 42, status: "open"}], title: "Review"),
  Plan([{title: "Verify artifacts", detail: "Inspect the manifest", files: ["manifest.json"], estimate: "10m"}]),
  Decision([{name: "Canary", scores: [4, 5], pros: ["Limited rollout"]}], ["Confidence", "Speed"]),
  Status([{name: "QA", status: "at-risk", progress: 65, owner: "Test team"}]),
  Alert("Watch the rollout", tone: "warn", title: "Heads up"),
  Timeline([{time: "09:00", title: "Build complete", tone: "good"}]),
  Progress(3, 5, label: "Checks", tone: "info"),
  Kv({"Channel": "Preview"}),
  KeyValue([["Environment", "Demo"]]),
  Callout("Artifacts ready", tone: "good"),
  Board([{title: "Publish guide", status: "In progress"}], ["In progress", "Done"]),
  Acceptance([{name: "Build", cells: {CI: {status: "passed", evidence: "Signed"}}}], ["CI"]),
  Json({release: {version: "1.0.0", ready: true}}, "Release data"),
])`);
  assert.equal(result.ok, true, result.error);
  const nodes = result.nodes[0].args[1];
  assert.deepEqual(nodes.map(({ name }) => name), [
    "Findings", "Plan", "Decision", "Status", "Alert", "Timeline", "Progress", "Kv", "KeyValue", "Callout",
    "Board", "Acceptance", "Json",
  ]);
  assert.equal(nodes[0].args[0][0].line, 42);
  assert.equal(nodes[0].named.title, "Review");
  assert.deepEqual(nodes[2].args[0][0].scores, [4, 5]);
  assert.equal(nodes[3].args[0][0].progress, 65);
  assert.equal(nodes[4].named.tone, "warn");
  assert.deepEqual(nodes[6].args, [3, 5]);
  assert.equal(nodes[6].named.label, "Checks");
  assert.equal(nodes[7].args[0].Channel, "Preview");
  assert.deepEqual(nodes[10].args[1], ["In progress", "Done"]);
  assert.equal(nodes[11].args[0][0].cells.CI.evidence, "Signed");
  assert.equal(nodes[12].args[0].release.ready, true);
});

test("rejects malformed and oversized new components and keeps file and navigation calls unavailable", () => {
  const deepTree = `Tree([${'{label:"branch",children:['.repeat(100)}"leaf"${"]}".repeat(100)}])`;
  const board = `Board([${'{title:"item",status:"Open"},'.repeat(601)}])`;
  const aliases = ['leaf = [{label: "Leaf"}]'];
  for (let i = 0; i < 16; i++) {
    const source = i === 0 ? "leaf" : `branch${i - 1}`;
    aliases.push(`branch${i} = [{label: "Branch", children: [${source}, ${source}]}]`);
  }
  for (const source of [
    'Tree([{label: "Branch", children: [}])',
    'Findings(Load("/tmp/review.json"))',
    'Json(Load("/tmp/data.json"))',
    'Alert("Unsafe", OpenUrl("https://example.org"))',
    'Board([{title: "Bad", __proto__: {danger: true}}])',
    deepTree,
    board,
    [...aliases, "Tree(branch15)"].join("\n"),
  ]) {
    const result = parseGenUi(source);
    assert.equal(result.ok, false);
    assert.equal(typeof result.error, "string");
  }
});
