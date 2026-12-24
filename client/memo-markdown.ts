export type LineEnding = "" | "\n" | "\r\n" | "\r";
type TextKind = "plain" | "literal" | "h1" | "h2" | "h3" | "task" | "list" | "quote" | "divider";

type BlockFields = {
  key: number;
  prefix: string;
  text: string;
  ending: LineEnding;
};

type TextBlock = BlockFields & { kind: TextKind; indent?: number };
type OrderedBlock = BlockFields & { kind: "ordered"; indent: number; order: number };
type ImageBlock = BlockFields & {
  kind: "image";
  src: string;
  alt: string;
  original?: { line: string; alt: string; src: string };
};
type CodeBlock = BlockFields & {
  kind: "code";
  fence: { marker: string; openingEnding: LineEnding; closing: string; bodyEnding: LineEnding };
};

export type MemoBlock = TextBlock | OrderedBlock | ImageBlock | CodeBlock;

/** Task memory stores stable IDs as standalone comments, not visible prose. */
export function isTaskMemoryAnchor(block: MemoBlock): boolean {
  return block.kind === "plain" && /^ {0,3}<!--[ \t]+task:[a-zA-Z0-9_-]+[ \t]+-->[ \t]*$/.test(block.text);
}

export type InlineToken =
  | { type: "text" | "code"; text: string }
  | { type: "bold" | "italic" | "strike"; text: string; children?: InlineToken[] }
  | { type: "link"; label: string; url: string; children?: InlineToken[] };

const escapablePunctuation = /[!-/:-@\[-`{-~]/;
const asciiWord = /[A-Za-z0-9]/;

function isEscaped(text: string, index: number): boolean {
  let count = 0;
  while (index > 0 && text[--index] === "\\") count++;
  return count % 2 === 1;
}

function endOfRun(text: string, index: number): number {
  const char = text[index];
  let end = index + 1;
  while (text[end] === char) end++;
  return end;
}

function findClosingRun(text: string, start: number, char: string, width: number): number {
  let index = start;
  while (index < text.length) {
    const candidate = text[index];
    if (char !== "`" && candidate === "`" && !isEscaped(text, index)) {
      const runEnd = endOfRun(text, index);
      const runWidth = runEnd - index;
      const codeClose = findClosingRun(text, runEnd, "`", runWidth);
      index = codeClose < 0 ? runEnd : codeClose + runWidth;
      continue;
    }
    if (char !== "`" && candidate === "[") {
      const link = linkAt(text, index);
      if (link) {
        index = link.end;
        continue;
      }
    }
    if (candidate !== char) {
      index++;
      continue;
    }
    const end = endOfRun(text, index);
    if (end - index === width && index > start && (char === "`" || (
      !isEscaped(text, index)
      && !/\s/.test(text[index - 1])
      && !(char === "_" && asciiWord.test(text[index - 1]) && asciiWord.test(text[end] ?? ""))
    ))) return index;
    index = end;
  }
  return -1;
}

function balancedEnd(text: string, start: number, open: string, close: string): number {
  let depth = 1;
  for (let index = start + 1; index < text.length; index++) {
    if (text[index] === "\\" && escapablePunctuation.test(text[index + 1] ?? "")) {
      index++;
    } else if (text[index] === open) {
      depth++;
    } else if (text[index] === close && --depth === 0) {
      return index;
    }
  }
  return -1;
}

function linkAt(text: string, index: number) {
  if (isEscaped(text, index) || (text[index - 1] === "!" && !isEscaped(text, index - 1))) return null;
  const labelEnd = balancedEnd(text, index, "[", "]");
  if (labelEnd <= index + 1 || text[labelEnd + 1] !== "(") return null;
  const urlEnd = balancedEnd(text, labelEnd + 1, "(", ")");
  if (urlEnd <= labelEnd + 2) return null;
  const url = text.slice(labelEnd + 2, urlEnd);
  if (/\s/.test(url)) return null;
  return { label: text.slice(index + 1, labelEnd), url, end: urlEnd + 1 };
}

export function parseInlineMarkdown(text: string): InlineToken[] {
  return parseInline(text, true, 0);
}

function parseInline(text: string, allowLinks: boolean, depth: number): InlineToken[] {
  const tokens: InlineToken[] = [];
  let pending = "";
  const flush = () => {
    if (pending) tokens.push({ type: "text", text: pending });
    pending = "";
  };
  const nested = (raw: string, links: boolean): { children?: InlineToken[] } => {
    // Scan the raw source once. Never re-parse the cooked text of escaped markers or inline code.
    if (depth >= 16 || !/[\\[*_~`]/.test(raw)) return {};
    const children = parseInline(raw, links, depth + 1);
    return children.length === 1 && children[0].type === "text" && children[0].text === raw ? {} : { children };
  };

  for (let index = 0; index < text.length;) {
    const char = text[index];
    if (char === "\\" && escapablePunctuation.test(text[index + 1] ?? "")) {
      pending += text[index + 1];
      index += 2;
      continue;
    }

    if (allowLinks && char === "[") {
      const link = linkAt(text, index);
      if (link) {
        flush();
        tokens.push({ type: "link", label: link.label, url: link.url, ...nested(link.label, false) });
        index = link.end;
        continue;
      }
    }

    if (char === "*" || char === "_" || char === "~" || char === "`") {
      const end = endOfRun(text, index);
      const width = end - index;
      const type = char === "`" ? "code"
        : char === "~" && width === 2 ? "strike"
        : (char === "*" || char === "_") && width === 2 ? "bold"
        : (char === "*" || char === "_") && width === 1 ? "italic"
        : null;
      const canOpen = type === "code" || (end < text.length && !/\s/.test(text[end])
        && !(char === "_" && asciiWord.test(text[index - 1] ?? "") && asciiWord.test(text[end])));
      const close = type && canOpen ? findClosingRun(text, end, char, width) : -1;
      if (type && close !== -1) {
        flush();
        const body = text.slice(end, close);
        if (type === "code") {
          const padded = body.startsWith(" ") && body.endsWith(" ") && body.trim();
          tokens.push({ type, text: padded ? body.slice(1, -1) : body });
        } else {
          tokens.push({ type, text: body, ...nested(body, allowLinks) });
        }
        index = close + width;
      } else {
        // Treat an unclosed run as one literal so ** is never reinterpreted as *.
        pending += text.slice(index, end);
        index = end;
      }
      continue;
    }

    pending += char;
    index++;
  }
  flush();
  return tokens;
}

export function plainBlock(key: number, text = "", ending: LineEnding = ""): TextBlock {
  return { key, kind: "plain", prefix: "", text, ending };
}

export function imageBlock(key: number, src: string, alt = "", ending: LineEnding = ""): ImageBlock {
  return { ...plainBlock(key, "", ending), kind: "image", src, alt };
}

export function codeBlock(key: number, text = "", ending: LineEnding = ""): CodeBlock {
  const marker = "```";
  return {
    key, kind: "code", prefix: marker, text, ending,
    fence: { marker, openingEnding: ending || "\n", closing: marker, bodyEnding: "" },
  };
}

export const MAX_LIST_INDENT = 6;

function listIndent(whitespace: string): number {
  return Math.min(MAX_LIST_INDENT, Math.floor(whitespace.replace(/\t/g, "  ").length / 2));
}

export function isListBlock(
  block: MemoBlock,
): block is Extract<MemoBlock, { kind: "ordered" | "list" | "task" }> {
  return block.kind === "ordered" || block.kind === "list" || block.kind === "task";
}

export function setBlockIndent(block: MemoBlock, nextIndent: number): MemoBlock {
  if (!isListBlock(block)) return block;
  const indent = Math.max(0, Math.min(MAX_LIST_INDENT, nextIndent));
  const prefix = block.prefix.replace(/^[ \t]*/, "  ".repeat(indent));
  return { ...block, indent, prefix };
}

export function renumberOrderedLists(blocks: MemoBlock[]): MemoBlock[] {
  const counters = new Map<number, number>();
  let changed = false;
  const next = blocks.map((block) => {
    if (block.kind === "ordered") {
      const indent = block.indent ?? 0;
      for (const depth of Array.from(counters.keys())) {
        if (depth > indent) counters.delete(depth);
      }
      const order = (counters.get(indent) ?? 0) + 1;
      counters.set(indent, order);
      const prefix = block.prefix.replace(/\d+(?=\.)/, String(order));
      if (order === block.order && prefix === block.prefix) return block;
      changed = true;
      return { ...block, order, prefix };
    }
    if (block.kind === "list" || block.kind === "task") {
      const indent = block.indent ?? 0;
      for (const depth of Array.from(counters.keys())) {
        if (depth >= indent) counters.delete(depth);
      }
      return block;
    }
    counters.clear();
    return block;
  });
  return changed ? next : blocks;
}

export function indentListBlock(
  blocks: MemoBlock[],
  index: number,
  delta: 1 | -1,
): MemoBlock[] | null {
  if (index < 0 || index >= blocks.length) return null;
  const block = blocks[index];
  if (!isListBlock(block)) return null;
  const currentIndent = "indent" in block ? (block.indent ?? 0) : 0;
  let nextIndent: number;
  if (delta > 0) {
    const prev = index > 0 ? blocks[index - 1] : null;
    const maxAllowed =
      prev && isListBlock(prev)
        ? Math.min(MAX_LIST_INDENT, (("indent" in prev ? (prev.indent ?? 0) : 0) + 1))
        : Math.min(MAX_LIST_INDENT, 1);
    nextIndent = Math.min(maxAllowed, currentIndent + 1);
  } else {
    nextIndent = Math.max(0, currentIndent - 1);
  }
  if (nextIndent === currentIndent) return null;
  const updated = [...blocks];
  updated[index] = setBlockIndent(block, nextIndent);
  return renumberOrderedLists(updated);
}

export function applySourceTabIndent(
  content: string,
  selection: { start: number; end: number },
  outdent: boolean,
): { text: string; selection: { start: number; end: number } } {
  const start = Math.max(0, Math.min(content.length, selection.start));
  const end = Math.max(start, Math.min(content.length, selection.end));
  const lineStart = content.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const lineEndIdx = content.indexOf("\n", end);
  const lineEnd = lineEndIdx === -1 ? content.length : lineEndIdx;

  const slice = content.slice(lineStart, lineEnd);
  const lines = slice.split("\n");
  let firstDelta = 0;
  let totalDelta = 0;
  const nextLines = lines.map((line, i) => {
    if (!outdent) {
      if (i === 0) firstDelta = 2;
      totalDelta += 2;
      return `  ${line}`;
    }
    const removed = line.startsWith("  ") ? 2 : line.startsWith("\t") || line.startsWith(" ") ? 1 : 0;
    if (i === 0) firstDelta = -removed;
    totalDelta -= removed;
    return line.slice(removed);
  });

  const nextText = content.slice(0, lineStart) + nextLines.join("\n") + content.slice(lineEnd);
  const nextStart = Math.max(lineStart, start + firstDelta);
  const nextEnd = Math.max(nextStart, end + totalDelta);
  return { text: nextText, selection: { start: nextStart, end: nextEnd } };
}

function parseBlock(key: number, raw: string, ending: LineEnding): MemoBlock {
  const image = /^\s*!\[((?:\\.|[^\]\\])*)\]\(([^)\s]+)\)\s*$/.exec(raw);
  if (image) {
    const [, rawAlt, src] = image;
    const alt = rawAlt.replace(/\\([!-/:-@\[-`{-~])/g, "$1");
    return { ...imageBlock(key, src, alt, ending), original: { line: raw, alt, src } };
  }
  if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(raw)) return { key, kind: "divider", prefix: raw, text: "", ending };
  const task = /^(([ \t]*)-[ \t]*\[[ xX]\][ \t]+)([\s\S]*)$/.exec(raw);
  if (task) return { key, kind: "task", prefix: task[1], indent: listIndent(task[2]), text: task[3], ending };
  const heading = /^( {0,3}(#{1,3})[ \t]+)(.*)$/.exec(raw);
  if (heading) {
    const kind = heading[2] === "#" ? "h1" : heading[2] === "##" ? "h2" : "h3";
    return { key, kind, prefix: heading[1], text: heading[3], ending };
  }
  const ordered = /^((\s*)(\d+)\.\s+)([\s\S]*)$/.exec(raw);
  if (ordered) {
    return { key, kind: "ordered", prefix: ordered[1], indent: listIndent(ordered[2]), order: Number(ordered[3]), text: ordered[4], ending };
  }
  const list = /^(([ \t]*)[-*+][ \t]+)([\s\S]*)$/.exec(raw);
  if (list) return { key, kind: "list", prefix: list[1], indent: listIndent(list[2]), text: list[3], ending };
  const quote = /^( {0,3}>[ \t]?)(.*)$/.exec(raw);
  if (quote) return { key, kind: "quote", prefix: quote[1], text: quote[2], ending };
  return plainBlock(key, raw, ending);
}

const fencePattern = /^ {0,3}(`{3,}|~{3,})(.*)$/;

export function parseMemoMarkdown(content: string, nextKey: () => number): MemoBlock[] {
  const parts = content.split(/(\r\n|\r|\n)/);
  const blocks: MemoBlock[] = [];
  for (let index = 0; index < parts.length; index += 2) {
    const raw = parts[index];
    const ending = (parts[index + 1] ?? "") as LineEnding;
    const key = nextKey();
    const marker = fencePattern.exec(raw);
    if (!marker || (marker[1][0] === "`" && marker[2].includes("`"))) {
      blocks.push(parseBlock(key, raw, ending));
      continue;
    }

    let close = index + 2;
    for (; close < parts.length; close += 2) {
      const candidate = fencePattern.exec(parts[close]);
      if (candidate && candidate[1].startsWith(marker[1]) && !candidate[2].trim()) break;
    }
    if (close >= parts.length) {
      // An unfinished fence must not change meaning or gain a closing marker on save.
      for (let line = index; line < parts.length; line += 2) {
        const lineEnding = (parts[line + 1] ?? "") as LineEnding;
        blocks.push({ ...plainBlock(line === index ? key : nextKey(), parts[line], lineEnding), kind: "literal" });
      }
      break;
    }
    const body = parts.slice(index + 2, close);
    const bodyEnding = (body.pop() ?? "") as LineEnding;
    blocks.push({
      key, kind: "code", prefix: raw, text: body.join(""), ending: (parts[close + 1] ?? "") as LineEnding,
      fence: { marker: marker[1], openingEnding: ending, closing: parts[close], bodyEnding },
    });
    index = close;
  }
  return blocks;
}

export function serializeMemoMarkdown(blocks: MemoBlock[]): string {
  return blocks.map((block) => {
    const { prefix, text, ending } = block;
    if (block.kind === "image") {
      const { original, alt, src } = block;
      if (original && alt === original.alt && src === original.src) return original.line + ending;
      const escapedAlt = alt.replace(/\r\n|\r|\n/g, " ").replace(/[\\\[\]]/g, "\\$&");
      return `![${escapedAlt}](${src})${ending}`;
    }
    if (block.kind === "code") {
      const { marker, openingEnding, closing, bodyEnding } = block.fence;
      // Increase the outer fence if a newly edited body could close it early.
      let fenceLength = marker.length;
      for (const line of text.split(/\r\n|\r|\n/)) {
        const candidate = fencePattern.exec(line);
        if (candidate && candidate[1][0] === marker[0] && !candidate[2].trim()) {
          fenceLength = Math.max(fenceLength, candidate[1].length + 1);
        }
      }
      const widen = (line: string) => fenceLength === marker.length ? line
        : line.replace(/`{3,}|~{3,}/, (run) => run.length >= fenceLength ? run : marker[0].repeat(fenceLength));
      return widen(prefix) + openingEnding + text + (bodyEnding || (text ? openingEnding : "")) + widen(closing) + ending;
    }
    return prefix + text + ending;
  }).join("");
}

export function applyBlockShortcut(block: MemoBlock, text: string): MemoBlock {
  if (block.kind === "list" && /^\[[ xX]\] /.test(text)) {
    return { ...block, kind: "task", prefix: block.prefix + text.slice(0, 4), text: text.slice(4) };
  }
  if (block.kind !== "plain") return { ...block, text };
  if (text.startsWith("[] ")) return { ...block, kind: "task", prefix: "- [ ] ", indent: 0, text: text.slice(3) };
  if (/^\s*(?:[#>*_-]|\d)/.test(text)) return parseBlock(block.key, text, block.ending);
  return { ...block, text };
}

export function isChecked(block: MemoBlock): boolean {
  return block.kind === "task" && /\[[xX]\]/.test(block.prefix);
}

export function setChecked(block: MemoBlock, checked: boolean): MemoBlock {
  return { ...block, prefix: block.prefix.replace(/\[[ xX]\]/, checked ? "[x]" : "[ ]") };
}

export function normalizeMemoTask(text: string): string {
  return text.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}
