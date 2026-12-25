const MAX_BLOCK = 48_000;
const MAX_TOKENS = 12_000;
const MAX_DEPTH = 60;
const MAX_STEPS = 24_000;
const MAX_COLLECTION = 600;
const MAX_TEXT = 48_000;
const MAX_RENDER_VALUES = 5_000;
const MAX_RENDER_TEXT = 96_000;

export type GenUiSegment =
  | { kind: "markdown"; text: string }
  | { kind: "ui"; source: string; raw: string }
  | { kind: "app"; source: string; raw: string };

export function splitMarkdownAndUiBlocks(content: string): GenUiSegment[] {
  const segments: GenUiSegment[] = [];
  let markdownStart = 0;
  let lineStart = 0;
  let fence: { marker: string; start: number; body: number; kind: "ui" | "app" | null } | undefined;
  for (const line of content.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const next = lineStart + line.length;
    const match = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/.exec(line);
    if (match) {
      const [, marker, tail] = match;
      if (fence) {
        if (marker[0] === fence.marker[0] && marker.length >= fence.marker.length && !tail.trim()) {
          const source = content.slice(fence.body, lineStart);
          if (fence.kind && (fence.kind !== "app" || source.trim())) {
            if (fence.start > markdownStart) {
              segments.push({ kind: "markdown", text: content.slice(markdownStart, fence.start) });
            }
            segments.push({
              kind: fence.kind,
              source,
              raw: content.slice(fence.start, next),
            });
            markdownStart = next;
          }
          fence = undefined;
        }
      } else if (marker[0] !== "`" || !tail.includes("`")) {
        const language = tail.trim().toLowerCase();
        const kind = language === "app" ? "app" : language === "ui" || language === "genui" ? "ui" : null;
        fence = { marker, start: lineStart, body: next, kind };
      }
    }
    lineStart = next;
  }
  if (markdownStart < content.length) segments.push({ kind: "markdown", text: content.slice(markdownStart) });
  return segments;
}

export const splitGenUi = splitMarkdownAndUiBlocks;

/**
 * A finished message whose last ui/app fence never closes would make the host
 * RichMessage show "Building" forever. Relabel that one fence as plain text so
 * it renders as a source code block.
 */
export function neutralizeUnfinishedBlocks(content: string): string {
  let lineStart = 0;
  let open: { marker: string; start: number; end: number; kind: boolean } | undefined;
  for (const line of content.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const match = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/.exec(line);
    if (match) {
      const [whole, marker, tail] = match;
      if (open) {
        if (marker[0] === open.marker[0] && marker.length >= open.marker.length && !tail.trim()) open = undefined;
      } else if (marker[0] !== "`" || !tail.includes("`")) {
        const language = tail.trim().toLowerCase();
        open = {
          marker,
          start: lineStart + whole.length - tail.length,
          end: lineStart + whole.length,
          kind: language === "app" || language === "ui" || language === "genui",
        };
      }
    }
    lineStart += line.length;
  }
  if (!open?.kind) return content;
  return content.slice(0, open.start) + "text" + content.slice(open.end);
}

type Scalar = string | number | boolean | null;
export type GenUiRecord = { [key: string]: GenUiValue };
export type GenUiValue = Scalar | GenUiValue[] | GenUiRecord | GenUiNode | GenUiBinding;
export interface GenUiNode {
  kind: "component";
  name: string;
  args: GenUiValue[];
  named: GenUiRecord;
}
export interface GenUiBinding {
  kind: "binding";
  name: string;
  value: GenUiValue;
}

type Expr =
  | { type: "literal"; value: Scalar }
  | { type: "name"; name: string }
  | { type: "template"; parts: (string | Expr)[] }
  | { type: "array"; values: Expr[] }
  | { type: "object"; entries: [string, Expr][] }
  | { type: "spread"; value: Expr }
  | { type: "unary"; op: string; value: Expr }
  | { type: "binary"; op: string; lhs: Expr; rhs: Expr }
  | { type: "conditional"; test: Expr; yes: Expr; no: Expr }
  | { type: "access"; base: Expr; key: Expr; optional: boolean }
  | { type: "call"; callee: Expr; args: Expr[]; named: [string, Expr][] }
  | { type: "lambda"; params: string[]; body: Expr };
type Statement = { name?: string; expression: Expr };
export interface GenUiProgram { readonly statements: readonly Statement[] }
export type GenUiResult =
  | { ok: true; program: GenUiProgram; nodes: GenUiNode[]; state: GenUiRecord }
  | { ok: false; error: string };

type Token = { kind: "name" | "number" | "text" | "template" | "symbol" | "end"; value: string; line: number };

class GenUiError extends Error {}

function fail(message: string): never { throw new GenUiError(message); }
const nameStart = /[A-Za-z_$]/;
const nameRest = /[A-Za-z0-9_$]/;
const reservedKeys = new Set(["__proto__", "prototype", "constructor"]);
function safeKey(key: string): string {
  if (reservedKeys.has(key)) fail("Unsupported property name.");
  return key;
}

function escapeCharacter(source: string, cursor: number): { value: string; length: number } {
  const code = source[cursor];
  const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v" };
  if (code === "u") {
    const hex = source.slice(cursor + 1, cursor + 5);
    if (!/^[0-9a-f]{4}$/i.test(hex)) fail("Invalid Unicode escape.");
    return { value: String.fromCharCode(parseInt(hex, 16)), length: 5 };
  }
  if (code === undefined) fail("Unfinished string escape.");
  return { value: Object.hasOwn(escapes, code) ? escapes[code] : code, length: 1 };
}

// Find a complete literal without treating quotes inside interpolation as its end.
function scanQuote(source: string, start: number, depth = 0): number {
  if (depth >= MAX_DEPTH) fail("The expression is nested too deeply.");
  const quote = source[start];
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === "\\") { i++; continue; }
    if (source[i] === quote) return i;
    if (quote === "`" && source[i] === "$" && source[i + 1] === "{") {
      i = scanInterpolation(source, i + 2, depth + 1);
      continue;
    }
    if (quote !== "`" && /[\r\n]/.test(source[i])) fail("A quoted string cannot span lines.");
  }
  return fail("Unterminated string.");
}

function scanInterpolation(source: string, start: number, depth: number): number {
  if (depth >= MAX_DEPTH) fail("The expression is nested too deeply.");
  let level = 1;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === "`") { i = scanQuote(source, i, depth + 1); continue; }
    if (ch === "{") level++;
    if (ch === "}" && --level === 0) return i;
  }
  return fail("Unterminated template interpolation.");
}

function lex(source: string): Token[] {
  if (source.length > MAX_BLOCK) fail("The UI block is too large.");
  const tokens: Token[] = [];
  let line = 1;
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) { if (ch === "\n") line++; i++; continue; }
    if (source.startsWith("//", i)) {
      const end = source.indexOf("\n", i);
      i = end === -1 ? source.length : end;
      continue;
    }
    if (tokens.length >= MAX_TOKENS) fail("The UI block has too many tokens.");
    if (ch === '"' || ch === "'" || ch === "`") {
      const startLine = line;
      const end = scanQuote(source, i);
      const raw = source.slice(i + 1, end);
      line += raw.split("\n").length - 1;
      let value = raw;
      if (ch !== "`") {
        value = "";
        for (let at = 0; at < raw.length; at++) {
          if (raw[at] !== "\\") { value += raw[at]; continue; }
          const decoded = escapeCharacter(raw, at + 1);
          value += decoded.value;
          at += decoded.length;
        }
      }
      tokens.push({ kind: ch === "`" ? "template" : "text", value, line: startLine });
      i = end + 1;
    } else if (nameStart.test(ch)) {
      const start = i++;
      while (i < source.length && nameRest.test(source[i])) i++;
      tokens.push({ kind: "name", value: source.slice(start, i), line });
    } else if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(source[i + 1] ?? ""))) {
      const match = /^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(source.slice(i));
      if (!match) fail("Invalid number.");
      tokens.push({ kind: "number", value: match[0], line });
      i += match[0].length;
    } else {
      const multi = ["===", "!==", "...", "**", "&&", "||", "??", "?.", "<=", ">=", "==", "!=", "=>"]
        .find((symbol) => source.startsWith(symbol, i));
      const value = multi ?? ch;
      if (!multi && !"(){}[]+-*/%:,.?=<>!;".includes(ch)) fail(`Unexpected character on line ${line}.`);
      tokens.push({ kind: "symbol", value, line });
      i += value.length;
    }
  }
  tokens.push({ kind: "end", value: "", line });
  return tokens;
}

const precedence: Record<string, number> = {
  "??": 1, "||": 1, "&&": 2, "==": 3, "!=": 3, "===": 3, "!==": 3,
  "<": 4, ">": 4, "<=": 4, ">=": 4, "+": 5, "-": 5, "*": 6, "/": 6, "%": 6, "**": 7,
};

class Parser {
  private index = 0;
  private depth = 0;
  private readonly tokens: Token[];

  constructor(source: string, private readonly templateDepth = 0) {
    this.tokens = lex(source);
  }

  private current(): Token { return this.tokens[this.index]; }
  private next(): Token { return this.tokens[this.index++]; }
  private is(value: string): boolean {
    const token = this.current();
    return (token.kind === "symbol" || token.kind === "name") && token.value === value;
  }
  private eat(value: string): boolean {
    if (!this.is(value)) return false;
    this.next();
    return true;
  }
  private require(value: string) {
    if (!this.eat(value)) fail(`Expected "${value}" on line ${this.current().line}.`);
  }

  program(): GenUiProgram {
    const statements: Statement[] = [];
    while (this.current().kind !== "end") {
      if (this.eat(";")) continue;
      let name: string | undefined;
      if (this.current().kind === "name" && this.tokens[this.index + 1]?.value === "=") {
        name = safeKey(this.next().value);
        this.next();
      }
      statements.push({ name, expression: this.expression() });
      const current = this.current();
      if (this.eat(";")) continue;
      if (current.kind !== "end" && current.line === this.tokens[this.index - 1].line) {
        fail(`Expected a new line after the statement on line ${current.line}.`);
      }
    }
    return { statements };
  }

  private expression(min = 0): Expr {
    if (++this.depth > MAX_DEPTH) fail("The expression is nested too deeply.");
    try {
      let lhs = this.prefix();
      while (true) {
        const token = this.current();
        const level = token.kind === "symbol" ? precedence[token.value] : undefined;
        if (level === undefined || level < min) break;
        const op = this.next().value;
        lhs = { type: "binary", op, lhs, rhs: this.expression(level + (op === "**" ? 0 : 1)) };
      }
      if (min === 0 && this.eat("?")) {
        const yes = this.expression();
        this.require(":");
        lhs = { type: "conditional", test: lhs, yes, no: this.expression() };
      }
      return lhs;
    } finally { this.depth--; }
  }

  private prefix(): Expr {
    if (["!", "+", "-"].some((op) => this.is(op))) {
      return { type: "unary", op: this.next().value, value: this.expression(8) };
    }
    let value = this.primary();
    while (true) {
      if (this.eat("(")) {
        const args: Expr[] = [];
        const named: [string, Expr][] = [];
        this.list(")", () => {
          if (this.current().kind === "name" && this.tokens[this.index + 1]?.value === ":") {
            const key = safeKey(this.next().value);
            this.require(":");
            named.push([key, this.expression()]);
          } else {
            if (named.length) fail("Positional arguments must precede named arguments.");
            args.push(this.listValue());
          }
        });
        value = { type: "call", callee: value, args, named };
      } else {
        const optional = this.eat("?.");
        if (this.eat("[")) {
          const key = this.expression();
          this.require("]");
          value = { type: "access", base: value, key, optional };
        } else if (optional || this.eat(".")) {
          const name = this.next();
          if (name.kind !== "name") fail(`Expected a property name on line ${name.line}.`);
          value = { type: "access", base: value, key: { type: "literal", value: safeKey(name.value) }, optional };
        } else { return value; }
      }
    }
  }

  private list(end: string, part: () => void) {
    if (this.eat(end)) return;
    for (let i = 0; i < MAX_COLLECTION; i++) {
      part();
      if (this.eat(end)) return;
      this.require(",");
      if (this.eat(end)) return;
    }
    fail("The collection is too large.");
  }

  private listValue(): Expr {
    return this.eat("...") ? { type: "spread", value: this.expression() } : this.expression();
  }

  private primary(): Expr {
    const token = this.current();
    if (token.kind === "number" || token.kind === "text") {
      this.next();
      return { type: "literal", value: token.kind === "number" ? bounded(Number(token.value)) : token.value };
    }
    if (token.kind === "template") {
      this.next();
      if (this.templateDepth >= MAX_DEPTH) fail("The template is nested too deeply.");
      const parts: (string | Expr)[] = [];
      const raw = token.value;
      let text = "";
      for (let i = 0; i < raw.length; i++) {
        if (raw[i] === "\\") {
          const decoded = escapeCharacter(raw, i + 1);
          text += decoded.value;
          i += decoded.length;
        } else if (raw[i] === "$" && raw[i + 1] === "{") {
          parts.push(text);
          text = "";
          const end = scanInterpolation(raw, i + 2, this.templateDepth);
          const parser = new Parser(raw.slice(i + 2, end), this.templateDepth + 1);
          const expression = parser.expression();
          if (parser.current().kind !== "end") fail("Unexpected template expression.");
          parts.push(expression);
          i = end;
        } else { text += raw[i]; }
      }
      parts.push(text);
      return { type: "template", parts };
    }
    if (token.kind === "name") {
      const name = this.next().value;
      if (name === "true" || name === "false" || name === "null" || name === "undefined") {
        return { type: "literal", value: name === "true" ? true : name === "false" ? false : null };
      }
      if (this.eat("=>")) return { type: "lambda", params: [safeKey(name)], body: this.expression() };
      return { type: "name", name: safeKey(name) };
    }
    if (this.eat("(")) {
      const start = this.index;
      const params: string[] = [];
      while (this.current().kind === "name") {
        params.push(safeKey(this.next().value));
        if (!this.eat(",")) break;
      }
      if (this.eat(")") && this.eat("=>")) {
        return { type: "lambda", params, body: this.expression() };
      }
      this.index = start;
      const expression = this.expression();
      this.require(")");
      return expression;
    }
    if (this.eat("[")) {
      const values: Expr[] = [];
      this.list("]", () => values.push(this.listValue()));
      return { type: "array", values };
    }
    if (this.eat("{")) {
      const entries: [string, Expr][] = [];
      this.list("}", () => {
        if (this.eat("...")) {
          entries.push(["", { type: "spread", value: this.expression() }]);
          return;
        }
        const key = this.next();
        if (key.kind !== "name" && key.kind !== "text" && key.kind !== "number") fail("Invalid object key.");
        const name = safeKey(key.value);
        if (this.eat(":")) entries.push([name, this.expression()]);
        else if (key.kind === "name") entries.push([name, { type: "name", name }]);
        else fail("Object keys need values.");
      });
      return { type: "object", entries };
    }
    return fail(`Expected an expression on line ${token.line}.`);
  }
}

type Closure = { expr: Extract<Expr, { type: "lambda" }>; env: Map<string, Evaluated> };
type Evaluated = GenUiValue | Closure;
const controlNames = new Set([
  "Slider", "Stepper", "Toggle", "Choice", "Radio", "Select", "Checklist", "Input", "TextInput",
  "TextArea", "OptionCards",
]);
const componentNames = new Set([
  ...controlNames, "Card", "Stack", "Row", "Grid", "Divider", "Text", "Callout", "Badge", "Metric",
  "Table", "List", "Steps", "KeyValue", "Details", "Tabs", "Code", "Draft", "Snippet", "Form",
  "Button", "FollowUps", "Tree", "Section", "Findings", "Plan", "Decision", "Status", "Alert",
  "Timeline", "Progress", "Kv", "Board", "Acceptance", "Json", "Send", "Chart", "Other",
]);
const childrenIndex = new Map([
  ["Card", 1], ["Section", 1], ["Details", 1], ["Tabs", 1],
  ["Row", 0], ["Stack", 0], ["Grid", 0], ["Form", 0], ["Table", 1],
]);

// Unknown widgets are inert. Don't resolve names, run callbacks or expand
// collections inside a widget whose argument semantics we don't know.
function placeholder(name: string, expr: Extract<Expr, { type: "call" }>): GenUiNode {
  function preview(part: Expr) {
    if (part.type === "literal") return String(part.value).slice(0, 48);
    if (part.type === "array") return `[${part.values.length} 项]`;
    if (part.type === "object") return `{${part.entries.length} 项}`;
    return "…";
  }
  const named = record();
  for (const [key, part] of expr.named.slice(0, 2)) named[key] = preview(part);
  return { kind: "component", name, args: expr.args.slice(0, 3).map(preview), named };
}

function record(): GenUiRecord { return Object.create(null) as GenUiRecord; }
function isClosure(value: Evaluated): value is Closure { return !!value && closureObjects.has(value as object); }
const closureObjects = new WeakSet<object>();
function publicValue(value: Evaluated): GenUiValue {
  if (isClosure(value)) return fail("A function must be called before it can be displayed.");
  return value;
}
function objectValue(value: GenUiValue): value is GenUiRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function isNode(value: GenUiValue): value is GenUiNode {
  return objectValue(value) && value.kind === "component" && typeof value.name === "string" &&
    Array.isArray(value.args) && objectValue(value.named);
}
function bounded<T extends GenUiValue>(value: T): T {
  if (typeof value === "number" && !Number.isFinite(value)) fail("Expected a finite number.");
  if (typeof value === "string" && value.length > MAX_TEXT) fail("The generated text is too long.");
  if (Array.isArray(value) && value.length > MAX_COLLECTION) fail("The collection is too large.");
  return value;
}
// Count an alias every time the renderer would visit it. Graphs with few
// distinct objects can still expand into an unbounded number of rendered rows.
function validatePublicGraph(input: unknown): void {
  let values = 0;
  let textLength = 0;
  function visit(value: unknown, depth: number) {
    if (++values > MAX_RENDER_VALUES || depth > MAX_DEPTH) fail("The rendered UI is too complex.");
    if (typeof value === "string") {
      textLength += value.length;
      bounded(value);
      if (textLength > MAX_RENDER_TEXT) fail("The rendered UI includes too much text.");
    } else if (typeof value === "number") bounded(value);
    else if (value !== null && typeof value === "object") {
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== null && prototype !== Object.prototype && !(Array.isArray(value) && prototype === Array.prototype)) {
        fail("Unsupported UI value.");
      }
      const keys = Object.keys(value);
      if (keys.length > MAX_COLLECTION || (Array.isArray(value) && value.length > MAX_COLLECTION)) {
        fail("The collection is too large.");
      }
      for (const key of keys) {
        safeKey(key);
        textLength += key.length;
        if (textLength > MAX_RENDER_TEXT) fail("The rendered UI includes too much text.");
        const property = Object.getOwnPropertyDescriptor(value, key);
        if (!property || !("value" in property)) fail("Unsupported UI property.");
        visit(property.value, depth + 1);
      }
    } else if (value !== null && typeof value !== "boolean") fail("Unsupported UI value.");
  }
  visit(input, 0);
}

function joinText(parts: string[], separator: string): string {
  const size = parts.reduce((total, part) => total + part.length, 0) + Math.max(0, parts.length - 1) * separator.length;
  if (size > MAX_TEXT) fail("The generated text is too long.");
  return parts.join(separator);
}
function scalarString(value: GenUiValue): string {
  if (value !== null && typeof value === "object") return fail("Expected a text, number, or boolean value.");
  return String(value);
}
function num(value: GenUiValue): number {
  if (typeof value !== "number") return fail("Expected a number.");
  return value;
}
function integer(value: GenUiValue | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  return Math.trunc(num(value));
}

function getProperty(base: GenUiValue, keyValue: GenUiValue, optional: boolean): GenUiValue {
  const key = safeKey(scalarString(keyValue));
  if (base === null) return optional ? null : fail("Cannot read a property of null.");
  if (typeof base === "string" || Array.isArray(base)) {
    if (key === "length") return base.length;
    if (/^(0|[1-9]\d*)$/.test(key)) return base[Number(key)] ?? null;
    return null;
  }
  return objectValue(base) && Object.hasOwn(base, key) ? base[key] : null;
}

function optArg(args: GenUiValue[], index: number, fallback: string): string {
  return args[index] === undefined ? fallback : scalarString(args[index]);
}

function safeMath(name: string, args: GenUiValue[]): GenUiValue {
  const values = args.map(num);
  switch (name) {
    case "abs": return Math.abs(values[0]);
    case "ceil": return Math.ceil(values[0]);
    case "floor": return Math.floor(values[0]);
    case "round": return Math.round(values[0]);
    case "trunc": return Math.trunc(values[0]);
    case "sqrt": return Math.sqrt(values[0]);
    case "min": return Math.min(...values);
    case "max": return Math.max(...values);
    case "pow": return Math.pow(values[0], values[1]);
    default: return fail("This Math method is not supported.");
  }
}

function safeBuiltin(name: string, args: GenUiValue[]): GenUiValue {
  switch (name) {
    case "Math": return fail("Call a supported Math method.");
    case "Number": return Number(scalarString(args[0] ?? 0));
    case "String": return scalarString(args.length ? args[0] : "");
    case "Boolean": return Boolean(args[0]);
    case "sum": {
      if (!Array.isArray(args[0])) return fail("sum expects an array.");
      return args[0].reduce<number>((total, amount) => total + num(amount), 0);
    }
    case "round":
    case "fmt": {
      const amount = num(args[0]);
      const decimals = integer(args[1], name === "fmt" ? 2 : 0);
      if (decimals < 0 || decimals > 12) return fail("Decimal precision must be between 0 and 12.");
      return name === "fmt" ? amount.toFixed(decimals) : Number(amount.toFixed(decimals));
    }
    default: return fail(`Unsupported function "${name}".`);
  }
}

function binary(op: string, lhs: GenUiValue, rhs: GenUiValue): GenUiValue {
  switch (op) {
    case "+": return typeof lhs === "string" || typeof rhs === "string"
      ? joinText([scalarString(lhs), scalarString(rhs)], "") : num(lhs) + num(rhs);
    case "-": return num(lhs) - num(rhs);
    case "*": return num(lhs) * num(rhs);
    case "/": return num(lhs) / num(rhs);
    case "%": return num(lhs) % num(rhs);
    case "**": return num(lhs) ** num(rhs);
    case "==":
    case "===": return lhs === rhs;
    case "!=":
    case "!==": return lhs !== rhs;
    case "<": return typeof lhs === "string" && typeof rhs === "string" ? lhs < rhs : num(lhs) < num(rhs);
    case ">": return typeof lhs === "string" && typeof rhs === "string" ? lhs > rhs : num(lhs) > num(rhs);
    case "<=": return typeof lhs === "string" && typeof rhs === "string" ? lhs <= rhs : num(lhs) <= num(rhs);
    case ">=": return typeof lhs === "string" && typeof rhs === "string" ? lhs >= rhs : num(lhs) >= num(rhs);
    default: return fail("This operator is not supported.");
  }
}

class Evaluator {
  private budget = MAX_STEPS;
  private depth = 0;
  readonly state = record();
  constructor(private readonly overrides: Readonly<GenUiRecord>) {}

  render(program: GenUiProgram): GenUiNode[] {
    const nodes: GenUiNode[] = [];
    const env = new Map<string, Evaluated>();
    for (const { name, expression } of program.statements) {
      if (name && env.has(name)) fail(`"${name}" is already defined.`);
      if (name?.startsWith("$")) {
        const override = Object.getOwnPropertyDescriptor(this.overrides, name);
        const initial = publicValue(this.evaluate(expression, env));
        const next = override && "value" in override ? override.value as GenUiValue : initial;
        env.set(name, next);
        this.state[name] = next;
        continue;
      }
      const value = this.evaluate(expression, env, true);
      if (name) env.set(name, value);
      else if (isNode(publicValue(value))) nodes.push(publicValue(value) as GenUiNode);
      else if (value !== null && value !== false) fail("A top-level expression must be a component.");
      if (nodes.length > MAX_COLLECTION) fail("The UI block renders too many components.");
    }
    return nodes;
  }

  private evaluate(expr: Expr, env: Map<string, Evaluated>, displaySlot = false): Evaluated {
    if (--this.budget < 0 || ++this.depth > MAX_DEPTH) fail("The UI expression is too complex.");
    try {
      switch (expr.type) {
        case "literal": return bounded(expr.value);
        case "name": return env.has(expr.name) ? env.get(expr.name)! : fail(`Unknown name "${expr.name}".`);
        case "template": return joinText(expr.parts.map((part) => typeof part === "string" ? part : scalarString(publicValue(this.evaluate(part, env)))), "");
        case "array": {
          const values: GenUiValue[] = [];
          for (const part of expr.values) {
            if (part.type !== "spread") values.push(publicValue(this.evaluate(part, env, displaySlot)));
            else {
              const value = publicValue(this.evaluate(part.value, env, displaySlot));
              if (!Array.isArray(value)) fail("Array spread requires an array.");
              values.push(...value);
            }
            bounded(values);
          }
          return values;
        }
        case "object": {
          const result = record();
          for (const [key, part] of expr.entries) {
            if (part.type === "spread") {
              const value = publicValue(this.evaluate(part.value, env));
              if (!objectValue(value)) fail("Object spread requires an object.");
              for (const [k, v] of Object.entries(value)) result[safeKey(k)] = v;
            } else result[key] = publicValue(this.evaluate(part, env));
            if (Object.keys(result).length > MAX_COLLECTION) fail("The object has too many entries.");
          }
          return result;
        }
        case "unary": {
          const value = publicValue(this.evaluate(expr.value, env));
          return expr.op === "!" ? !value : bounded(expr.op === "-" ? -num(value) : num(value));
        }
        case "binary": {
          const lhs = publicValue(this.evaluate(expr.lhs, env));
          if (expr.op === "&&") return lhs ? this.evaluate(expr.rhs, env) : lhs;
          if (expr.op === "||") return lhs ? lhs : this.evaluate(expr.rhs, env);
          if (expr.op === "??") return lhs ?? this.evaluate(expr.rhs, env);
          return bounded(binary(expr.op, lhs, publicValue(this.evaluate(expr.rhs, env))));
        }
        case "conditional": return this.evaluate(publicValue(this.evaluate(expr.test, env)) ? expr.yes : expr.no, env, displaySlot);
        case "access": {
          const base = publicValue(this.evaluate(expr.base, env));
          if (expr.optional && base === null) return null;
          return getProperty(base, publicValue(this.evaluate(expr.key, env)), expr.optional);
        }
        case "lambda": {
          const closure = { expr, env: new Map(env) };
          closureObjects.add(closure);
          return closure;
        }
        case "call": return this.call(expr, env, displaySlot);
        case "spread": return fail("Spread is only supported in a collection or call.");
      }
    } finally { this.depth--; }
  }

  private call(expr: Extract<Expr, { type: "call" }>, env: Map<string, Evaluated>, displaySlot: boolean): Evaluated {
    const component = expr.callee.type === "name" && componentNames.has(expr.callee.name) && !env.has(expr.callee.name)
      ? expr.callee.name : null;
    if (displaySlot && !component && expr.callee.type === "name" && !env.has(expr.callee.name) &&
        /^[A-Z]/.test(expr.callee.name) && !["Math", "String", "Number", "Boolean"].includes(expr.callee.name)) {
      return placeholder(expr.callee.name, expr);
    }
    const childIndex = component ? childrenIndex.get(component) : undefined;
    const values: Evaluated[] = [];
    for (const part of expr.args) {
      if (part.type === "spread") {
        const list = publicValue(this.evaluate(part.value, env));
        if (!Array.isArray(list)) fail("Call spread requires an array.");
        values.push(...list);
      } else {
        const value = this.evaluate(part, env, childIndex === values.length);
        if (component && controlNames.has(component) && values.length === 0 &&
            part.type === "name" && Object.hasOwn(this.state, part.name)) {
          values.push({ kind: "binding", name: part.name, value: publicValue(value) });
        } else values.push(value);
      }
      if (values.length > MAX_COLLECTION) fail("The call has too many arguments.");
    }
    if (component) {
      const named = record();
      for (const [key, value] of expr.named) {
        const children = childIndex !== undefined && (key === "children" || (component === "Table" && key === "rows"));
        named[key] = publicValue(this.evaluate(value, env, children));
      }
      return { kind: "component", name: component, args: values.map(publicValue), named };
    }
    if (expr.named.length) fail("Named arguments are only supported for components.");
    if (expr.callee.type === "name" && !env.has(expr.callee.name)) {
      return bounded(safeBuiltin(expr.callee.name, values.map(publicValue)));
    }
    if (expr.callee.type === "access") {
      const { base, key, optional } = expr.callee;
      const name = safeKey(scalarString(publicValue(this.evaluate(key, env))));
      if (base.type === "name" && !env.has(base.name)) {
        if (base.name === "Math") return bounded(safeMath(name, values.map(publicValue)));
        if (base.name === "JSON" && name === "stringify") {
          const value = publicValue(values[0] ?? null);
          validatePublicGraph(value);
          return bounded(JSON.stringify(value));
        }
        if (base.name === "Object" && (name === "keys" || name === "entries")) {
          const value = publicValue(values[0] ?? null);
          if (!objectValue(value) && !Array.isArray(value)) return fail("Expected an object.");
          return bounded(name === "keys" ? Object.keys(value) : Object.entries(value));
        }
      }
      const target = publicValue(this.evaluate(base, env));
      if (optional && target === null) return null;
      return bounded(this.method(target, name, values));
    }
    return fail("Custom functions are only supported as list callbacks.");
  }

  private invoke(closure: Closure, args: Evaluated[]): Evaluated {
    const env = new Map(closure.env);
    closure.expr.params.forEach((param, index) => env.set(param, args[index] ?? null));
    return this.evaluate(closure.expr.body, env);
  }

  private method(target: GenUiValue, name: string, values: Evaluated[]): GenUiValue {
    if (Array.isArray(target)) {
      if (["map", "filter", "find", "some", "every", "flatMap", "reduce"].includes(name)) {
        const callback = values[0] ?? null;
        if (!isClosure(callback)) return fail(`${name} expects a named or inline function.`);
        const run = (item: GenUiValue, index: number) => publicValue(this.invoke(callback, [item, index, target]));
        switch (name) {
          case "map": return target.map(run);
          case "filter": return target.filter(run);
          case "find": return target.find(run) ?? null;
          case "some": return target.some(run);
          case "every": return target.every(run);
          case "flatMap": {
            const result: GenUiValue[] = [];
            target.forEach((item, index) => {
              const value = run(item, index);
              if (Array.isArray(value)) result.push(...value);
              else result.push(value);
              bounded(result);
            });
            return result;
          }
          case "reduce": {
            if (target.length === 0 && values.length < 2) return fail("Cannot reduce an empty list without an initial value.");
            let result = values.length >= 2 ? values[1] : target[0];
            for (let i = values.length >= 2 ? 0 : 1; i < target.length; i++) {
              result = this.invoke(callback, [result, target[i], i, target]);
            }
            return publicValue(result);
          }
        }
      }
      const args = values.map(publicValue);
      switch (name) {
        case "slice": return target.slice(integer(args[0], 0), integer(args[1], target.length));
        case "at": return target.at(integer(args[0], 0)) ?? null;
        case "includes": return target.includes(args[0]);
        case "indexOf": return target.indexOf(args[0]);
        case "join": return joinText(target.map(scalarString), optArg(args, 0, ","));
        case "concat": {
          const length = args.reduce<number>((size, value) => size + (Array.isArray(value) ? value.length : 1), target.length);
          if (length > MAX_COLLECTION) return fail("The collection is too large.");
          return target.concat(...args);
        }
        case "reverse": return [...target].reverse();
      }
    }
    if (typeof target === "string") {
      const args = values.map(publicValue);
      switch (name) {
        case "trim": return target.trim();
        case "toLowerCase": return target.toLowerCase();
        case "toUpperCase": return target.toUpperCase();
        case "includes": return target.includes(optArg(args, 0, ""));
        case "startsWith": return target.startsWith(optArg(args, 0, ""));
        case "endsWith": return target.endsWith(optArg(args, 0, ""));
        case "slice": return target.slice(integer(args[0], 0), integer(args[1], target.length));
        case "split": return target.split(optArg(args, 0, ""), Math.min(integer(args[1], MAX_COLLECTION + 1), MAX_COLLECTION + 1));
        case "replace": return target.replace(optArg(args, 0, ""), () => optArg(args, 1, ""));
        case "replaceAll": {
          const needle = optArg(args, 0, "");
          const replacement = optArg(args, 1, "");
          if (needle === "" && replacement.length * (target.length + 1) + target.length > MAX_TEXT) {
            return fail("The generated text is too long.");
          }
          let added = 0;
          return target.replaceAll(needle, () => {
            added += Math.max(0, replacement.length - needle.length);
            if (target.length + added > MAX_TEXT) fail("The generated text is too long.");
            return replacement;
          });
        }
      }
    }
    return fail(`Unsupported method "${name}".`);
  }
}

function errorResult(error: unknown): GenUiResult {
  return { ok: false, error: error instanceof GenUiError ? error.message : "The UI block could not be evaluated." };
}

export function evaluateGenUi(program: GenUiProgram, stateOverrides: Readonly<GenUiRecord> = {}): GenUiResult {
  try {
    validatePublicGraph(stateOverrides);
    const evaluator = new Evaluator(stateOverrides);
    const nodes = evaluator.render(program);
    validatePublicGraph({ nodes, state: evaluator.state });
    return { ok: true, nodes, program, state: evaluator.state };
  } catch (error) { return errorResult(error); }
}

export function parseGenUi(source: string): GenUiResult {
  try {
    return evaluateGenUi(new Parser(source).program());
  } catch (error) { return errorResult(error); }
}
