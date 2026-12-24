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

// Keep the React and native host mocks in a separate Bun process.
async function withGenUiHost(run) {
  const assert = (await import("node:assert/strict")).default;
  const { mock } = await import("bun:test");
  const React = require("react");
  const Platform = { OS: "web" };
  const opened = [];
  let cursor = 0;
  const state = [];
  mock.module("react", () => ({
    ...React,
    useMemo: (build) => build(),
    useRef: (value) => ({ current: value }),
    // Replay the same static widget tree after its input handlers run.
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
      return [state[index], (next) => {
        state[index] = typeof next === "function" ? next(state[index]) : next;
      }];
    },
  }));
  mock.module("react-native", () => ({
    Platform, Linking: { openURL: async (url) => { opened.push(url); } },
    Pressable: "Pressable", ScrollView: "ScrollView", Switch: "Switch", Text: "Text",
    TextInput: "TextInput", View: "View", StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
  }));
  const { InlineGenUiBlock } = await import("./client/inline-genui-block.tsx");
  const colors = {
    surface0: "#fff", surface1: "#f8f8f8", surface2: "#eee", border: "#ccc",
    foreground: "#111", foregroundMuted: "#444", accent: "#258", accentForeground: "#fff",
    statusSuccess: "#262", statusWarning: "#840", statusDanger: "#822",
  };
  let previousSource;
  function render(source, onSend) {
    if (source !== previousSource) state.length = 0;
    previousSource = source;
    cursor = 0;
    const text = [];
    const nodes = [];
    const walk = (node) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (typeof node === "string" || typeof node === "number") { text.push(String(node)); return; }
      if (!React.isValidElement(node)) return;
      if (typeof node.type === "function") return walk(node.type(node.props));
      nodes.push(node);
      walk(node.props.children);
    };
    walk(React.createElement(InlineGenUiBlock, { source, theme: { colors }, onSend }));
    const ids = nodes.map(({ props }) => props.testID).filter(Boolean);
    const byId = (id) => nodes.find(({ props }) => props.testID === id)?.props;
    return { text, nodes, ids, byId };
  }
  await run({ assert, render, colors, Platform, opened });
}

function testRender(name, run) {
  test(name, () => {
    const result = spawnSync(process.execPath, ["-e", `await (${withGenUiHost.toString()})(${run.toString()});`], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
  });
}

testRender("renders nested Tree and requested widgets without unavailable placeholders", ({ assert, render }) => {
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
  const { ids, text } = render(source);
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

testRender("a real pass-rate chart preserves categories, fractional values, legend and annotated line", async ({ assert, render }) => {
  const { parseGenUi } = await import("./client/genui-parser.ts");
  const { buildGenUiChart } = await import("./client/genui-chart.tsx");
  const source = 'Chart("line", ["12-11", "12-12", "12-13", "12-14", "12-15"], {"用例通过率": [97.0,96.4,96.1,97.7,99.3]}, unit: "%")';
  const parsed = parseGenUi(source);
  assert.equal(parsed.ok, true, parsed.error);
  const chart = buildGenUiChart(parsed.nodes[0]);
  assert.equal(chart.type, "line");
  assert.equal(chart.unit, "%");
  assert.equal(chart.width, 440);
  assert.deepEqual(chart.labels, ["12-11", "12-12", "12-13", "12-14", "12-15"]);
  assert.deepEqual(chart.series, [{ name: "用例通过率", values: [97, 96.4, 96.1, 97.7, 99.3] }]);
  const { ids, text, nodes } = render(source);
  assert.ok(ids.includes("genui-chart"));
  assert.ok(text.includes("用例通过率"));
  assert.equal(nodes.filter((node) => node.type === "polyline").length, 1);
  const points = nodes.filter((node) => node.type === "circle").map(({ props }) => props);
  assert.equal(points.length, 5);
  assert.ok(points.every(({ cx, cy }, i) => Number.isFinite(cy) && (!i || cx > points[i - 1].cx)));
  assert.ok(points[2].cy > points[0].cy && points[0].cy > points[4].cy);
  const ticks = nodes.filter((node) => node.type === "text");
  for (const value of chart.series[0].values) {
    assert.ok(ticks.some(({ props }) => props.children === value + "%"), "Missing annotation " + value);
  }
});

testRender("charts distinguish grouped bars, area gaps and a flat numeric series", async ({ assert, render, Platform }) => {
  const { parseGenUi } = await import("./client/genui-parser.ts");
  const { buildGenUiChart } = await import("./client/genui-chart.tsx");
  function model(source) {
    const result = parseGenUi(source);
    assert.equal(result.ok, true, result.error);
    return buildGenUiChart(result.nodes[0], 620);
  }
  const bars = 'Chart("bar", ["A", "B"], {Before: [23, 18], After: [15, 12]}, "ms", title: "Latency", height: 260)';
  const chart = model(bars);
  assert.equal(chart.type, "bar");
  assert.equal(chart.title, "Latency");
  assert.equal(chart.unit, "ms");
  assert.equal(chart.width, 620);
  assert.equal(chart.height, 260);
  assert.deepEqual(chart.series, [{ name: "Before", values: [23, 18] }, { name: "After", values: [15, 12] }]);
  const grouped = render(bars);
  assert.equal(grouped.nodes.find((node) => node.type === "svg").props.height, 260);
  const rects = grouped.nodes.filter((node) => node.type === "rect");
  assert.equal(rects.length, 4);
  assert.equal(new Set(rects.map(({ props }) => props.fill)).size, 2);
  for (const label of ["Latency", "Before", "After"]) assert.ok(grouped.text.includes(label));

  const area = 'Chart(type: "area", labels: ["A","B","C","D","E"], series: [1,2,null,3,4], unit: "s")';
  assert.deepEqual(model(area).series[0].values, [1, 2, null, 3, 4]);
  const filled = render(area);
  assert.equal(filled.nodes.filter((node) => node.type === "polygon").length, 2);
  assert.equal(filled.nodes.filter((node) => node.type === "polyline").length, 2);
  assert.equal(filled.nodes.filter((node) => node.type === "circle").length, 4);
  assert.equal(model('Chart("line", [], [])'), null);
  assert.equal(model('Chart("bar", ["A"], [null])'), null);
  assert.equal(model('Chart("invalid", ["A"], [1])'), null);
  Platform.OS = "ios";
  const native = render(bars);
  assert.ok(native.ids.includes("genui-chart-bars"));
  assert.ok(!native.nodes.some((node) => node.type === "svg"));
  assert.ok(native.text.includes("23") && native.text.includes("ms"));
});

testRender("unknown widgets keep inert summaries without losing Card, Row or Stack siblings", async ({ assert, render }) => {
  const { parseGenUi } = await import("./client/genui-parser.ts");
  for (const container of ["Card", "Row", "Stack"]) {
    const content = '[Text("Earlier"), FutureWidget("summary", variant:"x"), Text("Later")]';
    const source = container === "Card" ? `Card("Example", ${content})` : `${container}(${content})`;
    const result = parseGenUi(source);
    assert.equal(result.ok, true, result.error);
    const children = result.nodes[0].args.at(-1);
    assert.deepEqual(children.map((node) => node.name), ["Text", "FutureWidget", "Text"]);
    assert.equal(children[1].args[0], "summary");
    assert.equal(children[1].named.variant, "x");
    const { ids, text } = render(source);
    assert.ok(ids.includes("genui-unknown"), container);
    assert.ok(!ids.includes("genui-fallback"));
    assert.match(text.join(" "), /Earlier.*FutureWidget.*summary.*variant.*x.*Later/s);
  }
});

testRender("Metric uses the fourth argument for tone and prefers named tone", ({ assert, render, colors }) => {
  const { nodes, text } = render(`Row([
    Metric("Passed", "99.3%", "Up", "good"),
    Metric("Duration", "320ms", "Over budget", "good", tone: "bad")
  ])`);
  const textColor = (value) => {
    const style = nodes.find((node) => node.type === "Text" && node.props.children === value)?.props.style;
    return Object.assign({}, ...[style].flat()).color;
  };
  for (const label of ["Passed", "99.3%", "Up", "Duration", "320ms", "Over budget"]) assert.ok(text.includes(label));
  assert.equal(textColor("99.3%"), colors.statusSuccess);
  assert.equal(textColor("320ms"), colors.statusDanger);
  assert.ok(!text.includes("good") && !text.includes("bad"));
});

test("Metric preserves positional note and tone separately from named overrides", () => {
  const parsed = parseGenUi('Metric("Latency", "240ms", "Under budget", "warn", tone: "good")');
  assert.equal(parsed.ok, true, parsed.error);
  const [metric] = parsed.nodes;
  assert.deepEqual(metric.args, ["Latency", "240ms", "Under budget", "warn"]);
  assert.equal(metric.named.tone, "good");
});

testRender("table strings and Text links open only HTTP(S) destinations on web and native", async ({ assert, render, Platform, opened }) => {
  const source = `Table(["Document", "Summary"], [
    ["[普通报告](http://example.com/report)", Text("[长报告](https://example.com/doc/1)")],
    ["[Unsafe](javascript:alert)", Text("[Local](file:///tmp/notes)")],
    ["[Data](data:text/plain,example)", Text("[Relative](//example.com)")],
  ])`;
  const expected = ["http://example.com/report", "https://example.com/doc/1"];
  const web = render(source);
  assert.ok(web.ids.includes("genui-table"));
  assert.deepEqual(web.nodes.filter(({ props }) => props.href).map(({ props }) => props.href), expected);
  assert.ok(web.text.includes("普通报告") && web.text.includes("长报告"));
  assert.deepEqual(opened, []);
  Platform.OS = "ios";
  const native = render(source);
  for (const { props } of native.nodes) {
    if (props.onPress) await props.onPress({ stopPropagation() {} });
  }
  assert.deepEqual(opened, expected);
});

testRender("Other displays a writable field and sends entered text instead of the placeholder", async ({ assert, render }) => {
  const source = 'Other("其他问题...")';
  const sent = [];
  const onSend = (value) => { sent.push(value); };
  const initial = render(source, onSend);
  const field = initial.byId("genui-other-input");
  assert.equal(field.placeholder, "其他问题...");
  assert.equal(initial.byId("genui-other-send").disabled, true);
  field.onChangeText("还有哪些遗漏？");
  const edited = render(source, onSend);
  assert.equal(edited.byId("genui-other-input").value, "还有哪些遗漏？");
  const send = edited.byId("genui-other-send");
  assert.ok(!send.disabled);
  assert.deepEqual(sent, []);
  send.onPress();
  await Promise.resolve();
  assert.deepEqual(sent, ["还有哪些遗漏？"]);
});
