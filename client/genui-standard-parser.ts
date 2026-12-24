import type { CallExpr, Expr, Program } from "paseo-plugin-genui/shared/core/ast";
import { ACTIONS, FUNCTIONS, LIMITS } from "paseo-plugin-genui/shared/core/catalog";
import { DiagnosticList } from "paseo-plugin-genui/shared/core/diagnostics";
import { evaluate, initialState } from "paseo-plugin-genui/shared/core/evaluate";
import { tokenize } from "paseo-plugin-genui/shared/core/lexer";
import { parse } from "paseo-plugin-genui/shared/core/parser";
import type { UiNode, UiState, Value } from "paseo-plugin-genui/shared/core/types";
import { COMPONENT_SPECS, validate } from "paseo-plugin-genui/shared/core/validate";

function limit(): never {
  throw new RangeError("UI content exceeds the inline rendering limits");
}

function placeholder(call: CallExpr, options: WidgetOptions): CallExpr {
  const brief = (arg: Expr) => arg.type === "literal" ? String(arg.value).slice(0, 48) : "…";
  const parts = [...call.args.map(brief), ...call.named.map(arg => arg.name + ": " + brief(arg.value))];
  const title = call.name === "Load" ? "未附数据 · Load" : "暂不支持 · " + call.name;
  const text = [title, parts.join(", ").slice(0, 100)].filter(Boolean).join(" · ");
  options.set(`${call.pos.line}:${call.pos.column}`, { placeholder: true });
  return { ...call, name: "Text", args: [{ type: "literal", value: text, pos: call.pos }], named: [] };
}

function metric(call: CallExpr): CallExpr {
  const params = COMPONENT_SPECS.get("Metric")!.params;
  const args = [...call.args];
  const named = new Map(call.named.map(arg => [arg.name, arg]));
  for (const [name, arg] of named) {
    const index = params.findIndex(param => param.name === name);
    if (index >= 0 && index < args.length) {
      args[index] = arg.value;
      named.delete(name);
    }
  }
  return { ...call, args, named: [...named.values()] };
}

const aliases = new Map([
  ["Section", "Card"], ["Kv", "KeyValue"], ["Alert", "Callout"], ["TextInput", "Input"],
]);

type WidgetOptions = Map<string, Record<string, Value>>;
const widgetOptions = new WeakMap<Program, WidgetOptions>();

// Preserve inline chart presentation options without changing the shared catalog.
function chart(call: CallExpr, widgets: WidgetOptions): CallExpr {
  const options: Record<string, Value> = {};
  const named = call.named.filter(({ name, value }) => {
    if (value.type !== "literal") return true;
    if (name === "title" && typeof value.value === "string") options.title = value.value;
    else if (name === "height" && typeof value.value === "number") options.height = value.value;
    else return true;
    return false;
  });
  if (named.length !== call.named.length) widgets.set(`${call.pos.line}:${call.pos.column}`, options);
  return { ...call, named };
}

// Discard unknown widgets before validation. Their arguments never become executable expressions.
type SpecContext = { names: Set<string>; widgets: WidgetOptions; hasLoads: boolean };
function normalize(expr: Expr, context: SpecContext, depth = 0, displaySlot = false): Expr {
  const { names, widgets } = context;
  if (depth > 60) limit();
  const visit = (arg: Expr) => normalize(arg, context, depth + 1);
  const child = (arg: Expr): Expr => {
    const value = normalize(arg, context, depth + 1, true);
    // Computed children can reference a missing file through a named value.
    // Give those expressions a local component boundary before the parent
    // flattens its child list. Ordinary component calls already isolate errors.
    if (context.hasLoads && (value.type === "method" || value.type === "ident" || value.type === "index"
      || value.type === "member" || value.type === "binary")) {
      return { type: "call", name: "Stack", args: [value], named: [], pos: arg.pos };
    }
    return value;
  };
  switch (expr.type) {
    case "call": {
      let call = expr;
      if (!names.has(expr.name)) {
        const alias = aliases.get(expr.name);
        if (alias) call = { ...expr, name: alias };
        else if ((displaySlot && expr.name === "Load") ||
          (!COMPONENT_SPECS.has(expr.name) && !Object.hasOwn(ACTIONS, expr.name) &&
           !Object.hasOwn(FUNCTIONS, expr.name) && (displaySlot || /^[A-Z]/.test(expr.name)))) {
          return placeholder(expr, widgets);
        }
      }
      if (call.name === "Metric") call = metric(call);
      if (call.name === "Chart") call = chart(call, widgets);
      const params = COMPONENT_SPECS.get(call.name)?.params;
      return {
        ...call,
        args: call.args.map((arg, i) => params?.[i]?.kind === "nodes" ? child(arg) : visit(arg)),
        named: call.named.map(a => ({ ...a, value: a.name === "children" ? child(a.value) : visit(a.value) })),
      };
    }
    case "method":
      return { ...expr, object: visit(expr.object), args: expr.args.map(visit), named: expr.named.map(a => ({ ...a, value: visit(a.value) })) };
    case "list":
      if (expr.items.length > 600) limit();
      return { ...expr, items: expr.items.map(displaySlot ? child : visit) };
    case "object":
      return { ...expr, entries: expr.entries.map(e => ({ ...e, key: e.key && typeof e.key === "object" ? visit(e.key) : e.key, value: visit(e.value) })) };
    case "spread": return { ...expr, value: visit(expr.value) };
    case "unary": return { ...expr, operand: visit(expr.operand) };
    case "binary": return { ...expr, left: visit(expr.left), right: visit(expr.right) };
    case "conditional": return { ...expr, test: visit(expr.test), then: (displaySlot ? child : visit)(expr.then), else: (displaySlot ? child : visit)(expr.else) };
    case "member": return { ...expr, object: visit(expr.object) };
    case "index": return { ...expr, object: visit(expr.object), index: visit(expr.index) };
    case "arrow": return { ...expr, body: visit(expr.body) };
    case "let": return { ...expr, value: visit(expr.value), body: visit(expr.body) };
    case "template": return { ...expr, parts: expr.parts.map(visit) };
    default: return expr;
  }
}

// The interpreter caches named values, but flattening children and JSON serialization
// walk every reference. Charge the expanded tree before either operation can run.
function boundExpansion(program: Program, overrides: UiState = {}) {
  const states = new Map(program.states.map(s => [s.name, s.value]));
  const sizes = new Map<string, number>();
  let remaining = 24_000;
  const weight = (value: Value): number => {
    if (typeof value === "string") return value.length + 1;
    if (!value || typeof value !== "object") return 1;
    return 1 + Object.entries(value).reduce((n, [key, child]) => n + key.length + weight(child), 0);
  };
  for (const [name, value] of Object.entries(overrides)) sizes.set(name, weight(value));

  function visit(expr: Expr, locals = new Map<string, number>(), depth = 0): number {
    if (depth > 60 || --remaining < 0) limit();
    const next = (value: Expr) => visit(value, locals, depth + 1);
    const sum = (args: readonly Expr[]) => args.reduce((n, arg) => n + next(arg), 0);
    const invoke = (fn: Expr, args: number[]) => {
      if (fn.type !== "arrow") return next(fn);
      const params = new Map(locals);
      fn.params.forEach((name, i) => params.set(name, args[i] ?? 1));
      return visit(fn.body, params, depth + 1);
    };
    let size = 1;
    switch (expr.type) {
      case "literal": return weight(expr.value);
      case "state": {
        const ref = states.get(expr.name);
        return sizes.get(expr.name) ?? (ref ? visit(ref, new Map(), depth + 1) : 1);
      }
      case "ident": {
        const ref = program.named.get(expr.name)?.value;
        return locals.get(expr.name) ?? (ref ? visit(ref, new Map(), depth + 1) : 1);
      }
      case "let": size += visit(expr.body, new Map(locals).set(expr.name, next(expr.value)), depth + 1); break;
      case "arrow": size += next(expr.body); break;
      case "method": {
        const receiver = next(expr.object);
        const arg = expr.args[0];
        const fn = arg?.type === "ident" ? program.named.get(arg.name)?.value : arg;
        if (expr.name === "reduce") {
          // Structural accumulation can double the tree on every iteration.
          if (fn?.type !== "arrow" || !(fn.body.type === "binary" && !["||", "&&", "??"].includes(fn.body.op)
            || fn.body.type === "unary" || fn.body.type === "literal")) limit();
        }
        if (expr.name === "map" || expr.name === "flatMap") {
          // Multiply by the receiver's total weight, with one unit for the current item.
          size += receiver * (fn?.type === "arrow" ? invoke(fn, [1, 1]) : 1);
        } else if (expr.name === "repeat" || expr.name === "padStart" || expr.name === "padEnd") {
          const count = arg?.type === "literal" && typeof arg.value === "number" ? Math.abs(arg.value) : 48_000;
          size += expr.name === "repeat" ? receiver * count : receiver + count;
        } else if (expr.name === "replaceAll" || expr.name === "join") {
          size += receiver * (1 + sum(expr.args));
        } else {
          size += receiver + sum(expr.args);
        }
        break;
      }
      case "call": {
        const fn = program.named.get(expr.name)?.value;
        size += fn?.type === "arrow" ? invoke(fn, expr.args.map(next)) : sum(expr.args);
        for (const arg of expr.named) size += next(arg.value);
        break;
      }
      case "list": size += sum(expr.items); break;
      case "object":
        for (const e of expr.entries) size += (typeof e.key === "string" ? e.key.length : e.key ? next(e.key) : 0) + next(e.value);
        break;
      case "spread": size += next(expr.value); break;
      case "unary": size += next(expr.operand); break;
      case "binary": size += next(expr.left) + next(expr.right); break;
      case "conditional": size += next(expr.test) + next(expr.then) + next(expr.else); break;
      case "member": size += next(expr.object); break;
      case "index": size += next(expr.object) + next(expr.index); break;
      case "template": size += sum(expr.parts) + expr.quasis.join("").length; break;
    }
    if (size > 96_000) limit();
    return size;
  }
  for (const state of program.states) visit(state.value);
  for (const root of program.roots) visit(root);
}

export function compileStandard(source: string): Program | null {
  if (source.length > LIMITS.sourceChars) return null;
  try {
    const diagnostics = new DiagnosticList();
    const tokens = tokenize(source, diagnostics);
    if (tokens.length > 12_000 || diagnostics.hasErrors) return null;
    const statements = parse(tokens, diagnostics);
    if (diagnostics.hasErrors) return null;
    const names = new Set(statements.flatMap(s => s.kind === "named" ? [s.name] : []));
    const widgets: WidgetOptions = new Map();
    const context = { names, widgets, hasLoads: tokens.some(token => token.t === "ident" && token.value === "Load") };
    const program = validate(statements.map(s => ({ ...s, value: normalize(s.value, context) })), diagnostics);
    if (diagnostics.hasErrors) return null;
    boundExpansion(program);
    if (widgets.size) widgetOptions.set(program, widgets);
    return program;
  } catch {
    return null;
  }
}

function boundedValue(value: Value, widgets?: WidgetOptions): Value {
  let remaining = 5_000;
  let chars = 96_000;
  function visit(item: Value, depth: number): Value {
    if (--remaining < 0 || depth > 60) limit();
    if (typeof item === "string" && (item.length > 48_000 || (chars -= item.length) < 0)) limit();
    if (!item || typeof item !== "object") return item;
    if (Array.isArray(item)) {
      if (item.length > 600) limit();
      return item.map(child => visit(child, depth + 1));
    }
    if ("kind" in item && item.kind === "node") {
      const node = item as UiNode;
      if (widgets && (node.type === "Chart" || node.type === "Text")) {
        const options = widgets.get(node.key.split(/[@#]/, 1)[0]);
        if (options) item = { ...node, props: { ...node.props, ...options } };
      }
      if (node.type === "Loading" || node.type === "Error") {
        const text = node.type === "Loading" ? `此处暂无法加载文件 Load(${String(node.props.path).slice(0, 120)})。` : "这部分内容暂时无法显示。";
        return { kind: "node", type: "Text", key: node.key, props: { text, placeholder: true } };
      }
    }
    return Object.fromEntries(Object.entries(item).map(([key, child]) => [key, visit(child, depth + 1)]));
  }
  return visit(value, 0);
}

export function evaluateStandard(program: Program, overrides: UiState = {}): UiNode[] {
  const state = boundedValue({ ...initialState(program), ...overrides }) as UiState;
  if (program.states.length) boundExpansion(program, state);
  const { roots, diagnostics } = evaluate(program, state);
  if (diagnostics.some(d => /longer than|limited to|evaluation steps|more than|too deep/.test(d.message))) limit();
  return boundedValue(roots, widgetOptions.get(program)) as UiNode[];
}
