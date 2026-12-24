import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { COMPONENTS } from "paseo-plugin-genui/shared/core/catalog";
import { compileStandard, evaluateStandard } from "../client/genui-standard-parser.ts";

const gallery = new URL("../node_modules/paseo-plugin-genui/gallery/", import.meta.url);
const example = (name) => readFileSync(new URL(name, gallery), "utf8");

function compile(source, label = source) {
  const program = compileStandard(source);
  assert.ok(program, "Failed to compile " + label);
  return program;
}

function allNodes(value) {
  if (!value || typeof value !== "object") return [];
  if (value.kind === "node") return [value, ...allNodes(value.props)];
  return Object.values(value).flatMap(allNodes);
}

test("every installed gallery example compiles and evaluates across the standard component catalog", () => {
  const files = readdirSync(gallery).filter((name) => name.endsWith(".ui"));
  const names = Object.keys(COMPONENTS);
  assert.equal(names.length, 88);
  for (const name of names) assert.ok(files.includes(name + ".ui"), name);
  for (const file of files) {
    const source = example(file);
    const roots = evaluateStandard(compile(source, file));
    assert.ok(roots.length > 0, file);
    assert.ok(roots.every((root) => root.kind === "node" && root.type && root.props), file);
    const nodes = allNodes(roots);
    assert.ok(!nodes.some((node) => node.type === "Error" || node.type === "Loading"), file);
    if (!source.includes("Load(")) {
      const component = file.split(/[-.]/)[0];
      assert.ok(nodes.some((node) => node.type === component), "Missing component in " + file);
    }
  }
});

test("standard charts keep specialized series and diagrams keep nested interactive detail nodes", () => {
  const widget = (filename) => evaluateStandard(compile(example(filename), filename))[0].props.children[0];
  const scatter = widget("Chart-scatter.ui");
  assert.equal(scatter.type, "Chart");
  assert.equal(scatter.props.type, "scatter");
  assert.equal(scatter.props.labels[0], 12);
  assert.equal(scatter.props.series.Edge[1], 64);
  assert.equal(scatter.props.unit, "ms");
  const heatmap = widget("Chart-heatmap.ui");
  assert.equal(heatmap.props.type, "heatmap");
  assert.equal(heatmap.props.series.Sat.at(-1), null);
  const diagram = widget("Diagram.ui");
  assert.match(diagram.props.mermaid, /flowchart LR/);
  assert.deepEqual(diagram.props.details.chain.map((node) => node.type), ["Text", "Callout"]);
  assert.equal(diagram.props.details.chain[1].props.tone, "warn");
});

test("named predicates, sorting, destructuring and aggregation recompute against explicit state", () => {
  const program = compile(`$rows = [{name:"A", score:42}, {name:"C",score:83}, {name:"B", score:77}]
$limit = 50
grade = row => row.score >= $limit
passed = $rows.filter(grade).sort((a,b) => b.score-a.score)
Card("Results", [
  Text(passed.map(({name, score}) => name + ":" + score).join(", ")),
  Metric("Average", fmt(sum(passed.map(r => r.score)) / passed.length, 1))
])`);
  function scores(overrides) {
    const [text, average] = evaluateStandard(program, overrides)[0].props.children;
    return [text.props.text, average.props.value];
  }
  assert.deepEqual(scores(), ["C:83, B:77", "80.0"]);
  assert.deepEqual(scores({ limit: 80 }), ["C:83", "83.0"]);
  assert.deepEqual(scores({ limit: 0 }), ["C:83, B:77, A:42", "67.3"]);
});

test("editing the standard EditableTable recomputes every dependent metric without mutating defaults", () => {
  const program = compile(example("EditableTable.ui"));
  function bill(overrides) {
    const [table, stepper, totals] = evaluateStandard(program, overrides)[0].props.children;
    assert.equal(table.type, "EditableTable");
    assert.equal(table.props.value.kind, "binding");
    assert.equal(table.props.value.name, "items");
    assert.equal(table.props.columns[1].type, "number");
    assert.equal(table.props.columns[2].type, "boolean");
    assert.equal(stepper.props.value.name, "people");
    return totals.props.children.map(({ props }) => props.value);
  }
  const original = bill();
  assert.deepEqual(original, ["$65.00", "$18.67", "$9.00"]);
  const items = [{ item: "A", price: 20, shared: true }, { item: "B", price: 7, shared: false }];
  assert.deepEqual(bill({ items, people: 2 }), ["$27.00", "$10.00", "$7.00"]);
  assert.deepEqual(bill({ items }), ["$27.00", "$6.67", "$7.00"]);
  assert.deepEqual(bill(), original);
});

test("unknown widgets and unavailable Load data become local placeholders without replacing siblings", () => {
  const program = compile(`Card("Mixed", [
    Text("Before"),
    Row([FutureWidget("summary", variant: "x"), Text("Middle")]),
    Json(Load("data/unavailable.json")),
    Badge("After", "good"),
  ])`);
  const [card] = evaluateStandard(program);
  assert.equal(card.type, "Card");
  const [before, row, missing, after] = card.props.children;
  assert.equal(before.props.text, "Before");
  assert.equal(row.type, "Row");
  const [unknown, middle] = row.props.children;
  assert.equal(unknown.type, "Text");
  assert.match(unknown.props.text, /FutureWidget.*summary.*variant.*x/s);
  assert.equal(middle.props.text, "Middle");
  assert.equal(missing.type, "Text");
  assert.match(missing.props.text, /Load.*data\/unavailable\.json/s);
  assert.equal(after.type, "Badge");
  assert.equal(after.props.text, "After");
});

test("bare missing data and unknown display calls stay inert at their own position", () => {
  const [card] = evaluateStandard(compile(`Card("Review", [
    Text("First"), Load("$BB_THREAD_STORAGE/missing.csv"),
    Stack(children: [future_component("[link](https://example.com)", Send("never")), Badge("Last")]),
  ])`));
  const [first, missing, stack] = card.props.children;
  assert.equal(first.props.text, "First");
  assert.equal(missing.props.placeholder, true);
  assert.match(missing.props.text, /Load.*missing.csv/);
  const [future, last] = stack.props.children;
  assert.equal(future.props.placeholder, true);
  assert.match(future.props.text, /future_component/);
  assert.doesNotMatch(future.props.text, /never/);
  assert.equal(last.props.text, "Last");
});

test("chart options and duplicate named tone coexist with standard bindings and legacy aliases", () => {
  const program = compile(`$n = 2
Section("Status", [
  Metric("Count", $n, "daily", "bad", tone: "good"),
  Chart("bar", ["A"], [$n], "ms", height: 260, title: "Time"),
  Slider($n, 0, 10, label: "Value"),
  Kv({mode:"daily"})
])`);
  const [metric, chart, slider, pairs] = evaluateStandard(program, { n: 5 })[0].props.children;
  assert.equal(metric.props.tone, "good");
  assert.equal(chart.props.height, 260);
  assert.equal(chart.props.title, "Time");
  assert.equal(chart.props.unit, "ms");
  assert.deepEqual(chart.props.series, [5]);
  assert.equal(slider.props.value.value, 5);
  assert.equal(pairs.type, "KeyValue");
});

test("standard interpreter preserves action order and bounds expansion before serialization", () => {
  const [button] = evaluateStandard(compile(`$n = 1
Button("Next", [Set($n, 2), Queue("Review"), Copy("A"), OpenUrl("https://example.com"), Send("Next")])`));
  assert.deepEqual(button.props.action.map(a => a.type), ["set", "queue", "copy", "openUrl", "send"]);
  const unsafe = evaluateStandard(compile('Button("Invalid", OpenUrl("javascript:alert(1)"))'));
  assert.ok(!allNodes(unsafe).some(node => node.props.action));
  const expressions = ['a0 = [Text("leaf")]'];
  for (let i = 1; i <= 18; i++) expressions.push(`a${i} = [a${i - 1}, a${i - 1}]`);
  assert.equal(compileStandard([...expressions, "Text(JSON.stringify(a18))"].join("\n")), null);
});

test("a missing data source used by a mapped child cannot hide its parent", () => {
  const [card] = evaluateStandard(compile(`data = Load("missing.json")
Card("Review", [Text("Before"), data.map(row => Text(row.name)), Badge("After")])`));
  const [before, missing, after] = card.props.children;
  assert.equal(before.props.text, "Before");
  assert.equal(missing.props.placeholder, true);
  assert.equal(after.props.text, "After");
});
