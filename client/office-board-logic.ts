import type { OfficeAction } from "../shared/office";
import { parseMemoMarkdown, parseInlineMarkdown, type InlineToken } from "./memo-markdown";

// Polls can rebuild the same point with its inherited Markdown.
export function hasNewExplanation(held: OfficeAction | undefined, latest: OfficeAction) {
  if (!held || latest.kind === "hide") return false;
  return (
    held.kind !== latest.kind ||
    held.title !== latest.title ||
    held.markdown !== latest.markdown ||
    held.anchor !== latest.anchor ||
    held.label !== latest.label ||
    held.x !== latest.x ||
    held.y !== latest.y ||
    held.mark !== latest.mark ||
    JSON.stringify(held.steps) !== JSON.stringify(latest.steps)
  );
}

export type BoardBlock = {
  kind: "heading" | "body" | "code" | "image" | "video" | "html" | "diff" | "table" | "divider" | "quote";
  text: string;
  source: string;
  level?: number;
  rows?: string[][];
  uri?: string;
  // Several images on one line: a side-by-side / slider comparison block.
  shots?: { alt: string; uri: string }[];
  // A ```html fence: inline source, or src=media:<ref> for a registered file.
  html?: { source: string; src?: string };
  diff?: DiffRow[];
};

export type DiffRow = { type: "file" | "hunk" | "add" | "del" | "ctx"; text: string; oldNo?: number; newNo?: number };

// Hunk counts decide where a hunk ends, so "--- x" inside a hunk is a deleted line, not a header.
export function parseDiff(source: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldNo = 0, newNo = 0, remOld = 0, remNew = 0;
  for (const line of source.replace(/\n$/, "").split(/\r?\n/)) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      [oldNo, newNo] = [Number(hunk[1]), Number(hunk[3])];
      [remOld, remNew] = [hunk[2] === undefined ? 1 : Number(hunk[2]), hunk[4] === undefined ? 1 : Number(hunk[4])];
      rows.push({ type: "hunk", text: line });
    } else if ((remOld > 0 || remNew > 0) && /^[-+ ]/.test(line)) {
      const sign = line[0], text = line.slice(1);
      if (sign === "+") { rows.push({ type: "add", text, newNo: newNo++ }); remNew--; }
      else if (sign === "-") { rows.push({ type: "del", text, oldNo: oldNo++ }); remOld--; }
      else { rows.push({ type: "ctx", text, oldNo: oldNo++, newNo: newNo++ }); remOld--; remNew--; }
    } else if ((remOld > 0 || remNew > 0) && line === "") {
      rows.push({ type: "ctx", text: "", oldNo: oldNo++, newNo: newNo++ }); remOld--; remNew--;
    } else rows.push({ type: "file", text: line });
  }
  return rows;
}

export function diffRowIndex(rows: DiffRow[], line: number, old: boolean) {
  return rows.findIndex((r) => (old ? r.oldNo : r.newNo) === line);
}

const ARROW = /\s*(?:<?-{2,}>|={2,}>|-\.+->|-{3,})\s*(?:\|[^|]*\|\s*)?/;
const NODE = /^([A-Za-z_][\w-]*)\s*(?:\[\[?"?(.*?)"?\]?\]|\(\(?\[?"?(.*?)"?\]?\)?\)|\{"?(.*?)"?\})?$/;

// Only the plain `A --> B` subset of flowchart. Returns node labels in flow order, or
// undefined for anything else (subgraphs, styles, other diagram types) so it stays code.
export function mermaidFlow(source: string): string[] | undefined {
  const lines = source.split(/\r?\n/).map((l) => l.trim().replace(/;$/, "")).filter((l) => l && !l.startsWith("%%"));
  if (!/^(?:graph|flowchart)\s+(?:TD|TB|BT|LR|RL)$/i.test(lines.shift() ?? "")) return;
  const labels = new Map<string, string>();
  const edges: [string, string][] = [];
  for (const line of lines) {
    const ids = line.split(ARROW).map((part) => {
      const m = NODE.exec(part.trim());
      if (!m) return undefined;
      const label = m[2] ?? m[3] ?? m[4];
      if (label !== undefined || !labels.has(m[1])) labels.set(m[1], label?.trim() || labels.get(m[1]) || m[1]);
      return m[1];
    });
    if (ids.some((id) => id === undefined)) return;
    ids.forEach((id, i) => i && edges.push([ids[i - 1]!, id!]));
  }
  if (!labels.size) return;
  const incoming = new Map([...labels.keys()].map((id) => [id, 0]));
  for (const [, to] of edges) incoming.set(to, incoming.get(to)! + 1);
  const order: string[] = [];
  const queue = [...labels.keys()].filter((id) => !incoming.get(id));
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const [from, to] of edges) {
      if (from !== id) continue;
      incoming.set(to, incoming.get(to)! - 1);
      if (!incoming.get(to)) queue.push(to);
    }
  }
  for (const id of labels.keys()) if (!order.includes(id)) order.push(id);
  return order.map((id) => labels.get(id)!);
}

const HTML_FENCE = /^\s*(?:`{3,}|~{3,})html\b(.*)$/i;

export function clockText(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
}

export function isVideoUri(uri: string) {
  return /^media:[a-f0-9]{16}\.(?:mp4|mov|webm)$/.test(uri);
}

function clock(text: string) {
  return text.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
}

// `name#selector` points inside a demo; `name@0:12` or `name@0:12-0:20` points into a video.
export function blockRef(anchor?: string): { name: string; selector?: string; from?: number; to?: number; line?: number; old?: boolean } | undefined {
  const text = anchor?.trim() ?? "";
  const pick = /^([^#@]+)#(.+)$/.exec(text);
  if (pick) return { name: pick[1].trim(), selector: pick[2].trim() };
  const line = /^([^#@:]+):(-?)L(\d+)$/.exec(text);
  if (line) return { name: line[1].trim(), line: Number(line[3]), ...(line[2] ? { old: true } : {}) };
  const time = /^([^#@]+)@(\d+(?::\d{1,2}){0,2})(?:-(\d+(?::\d{1,2}){0,2}))?$/.exec(text);
  if (time) return { name: time[1].trim(), from: clock(time[2]), ...(time[3] ? { to: clock(time[3]) } : {}) };
}

const SHOT = /!\[((?:\\.|[^\]\\])*)\]\(([^)\s]+)\)/g;
const SHOT_LINE = /^\s*(?:!\[(?:\\.|[^\]\\])*\]\([^)\s]+\)\s*){2,}$/;

export function isMediaUri(uri: string) {
  return /^media:(?:[a-f0-9]{16}(?:\.(?:mp4|mov|webm|html))?|missing)$/.test(uri);
}

// Annotation sits toward the open side of the image so it never leaves the frame.
export function spotlight(p: { x: number; y: number }) {
  return { ...p, side: p.x > 0.5 ? ("left" as const) : ("right" as const), below: p.y <= 0.5 };
}

export function inlineText(tokens: InlineToken[]): string {
  return tokens
    .map((t) =>
      "children" in t && t.children ? inlineText(t.children) : t.type === "link" ? t.label : t.text
    )
    .join("");
}

function cells(line: string) {
  const raw = line.trim().replace(/^\||\|$/g, "");
  const parts = [""];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "\\" && raw[i + 1] === "|") {
      parts[parts.length - 1] += "|";
      i++;
    } else if (raw[i] === "|") parts.push("");
    else parts[parts.length - 1] += raw[i];
  }
  return parts.map((s) => s.trim());
}

export function boardBlocks(markdown: string) {
  let key = 0;
  const lines = parseMemoMarkdown(markdown, () => key++);
  const result: BoardBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const source = line.prefix + line.text;
    const fence = line.kind === "code" ? HTML_FENCE.exec(line.prefix) : null;
    const lang = line.kind === "code" ? /^\s*(?:`{3,}|~{3,})(diff|mermaid)\b(.*)$/i.exec(line.prefix) : null;
    const flow = lang?.[1].toLowerCase() === "mermaid" ? mermaidFlow(line.text) : undefined;
    if (lang?.[1].toLowerCase() === "diff") {
      const id = /\bid=([\w-]+)/.exec(lang[2])?.[1];
      const ordinal = result.filter((b) => b.kind === "diff").length + 1;
      result.push({ kind: "diff", text: id ?? `diff${ordinal}`, source: "", diff: parseDiff(line.text) });
    } else if (flow) {
      const id = /\bid=([\w-]+)/.exec(lang![2])?.[1];
      const ordinal = result.filter((b) => b.uri?.startsWith("office:flow?")).length + 1;
      result.push({ kind: "image", text: id ?? `flow${ordinal}`, source: id ?? `flow${ordinal}`, uri: "office:flow?" + flow.slice(0, 32).map(encodeURIComponent).join("|") });
    } else if (fence) {
      const id = /\bid=([\w-]+)/.exec(fence[1])?.[1];
      const src = /\bsrc=(\S+)/.exec(fence[1])?.[1];
      const ordinal = result.filter((b) => b.kind === "html").length + 1;
      result.push({ kind: "html", text: id ?? `html${ordinal}`, source: "", html: { source: line.text.replace(/\n$/, ""), src } });
    } else if (line.kind === "image" && isVideoUri(line.src)) {
      result.push({ kind: "video", text: line.alt || "录屏", source: "", uri: line.src });
    } else if (line.kind === "image") {
      result.push({
        kind: "image",
        text: line.alt || "插图",
        source: line.alt,
        uri: line.src,
      });
    } else if (line.kind === "plain" && SHOT_LINE.test(source)) {
      const shots = Array.from(source.matchAll(SHOT), (m) => ({ alt: m[1] || "插图", uri: m[2] }));
      result.push({ kind: "image", text: shots.map((s) => s.alt).join(" | "), source: "", uri: shots[0].uri, shots });
    } else if (line.kind === "code" || line.kind === "literal") {
      result.push({ kind: "code", text: line.text, source: line.text });
    } else if (line.kind === "divider") {
      result.push({ kind: "divider", text: "", source: "" });
    } else if (
      line.kind === "plain" &&
      source.includes("|") &&
      lines[i + 1]?.kind === "plain" &&
      lines[i + 1].text.includes("|") &&
      cells(lines[i + 1].text).every((v) => /^:?-{2,}:?$/.test(v))
    ) {
      const rows = [cells(source)];
      i++;
      while (lines[i + 1]?.kind === "plain" && lines[i + 1].text.includes("|"))
        rows.push(cells(lines[++i].text));
      result.push({
        kind: "table",
        rows,
        text: rows.map((r) => r.join(" · ")).join("\n"),
        source: rows.flat().join(" | "),
      });
    } else if (source.trim()) {
      const h = /^ {0,3}(#{1,6})\s+(.+)$/.exec(source);
      result.push({
        kind: h ? "heading" : line.kind === "quote" ? "quote" : "body",
        level: h?.[1].length,
        source,
        text: h?.[2] ?? (line.kind === "quote" ? line.text : source.replace(/^\s*[-*+]\s+/, "• ")),
      });
    }
  }
  return result;
}

export function locate(blocks: BoardBlock[], anchor?: string) {
  const needle = anchor?.trim();
  if (!needle) return -1;
  // `name#selector` / `name@time` name a demo or video; a miss falls through to plain text.
  const ref = blockRef(needle);
  if (ref) {
    const want = ref.selector !== undefined ? "html" : ref.line !== undefined ? "diff" : "video";
    const hit = blocks.findIndex((b) => b.kind === want && b.text === ref.name);
    if (hit >= 0) return hit;
  }
  const images = blocks.flatMap((b, i) =>
    (b.kind === "image" || b.kind === "video") && (b.text === needle || b.shots?.some((s) => s.alt === needle)) ? [i] : []
  );
  if (images.length) return images.length === 1 ? images[0] : -1;
  let found = -1;
  for (const [i, b] of blocks.entries()) {
    const source =
      b.kind === "image" || b.kind === "video" || b.kind === "html"
        ? b.uri?.startsWith("office:flow?")
          ? diagram(b.uri, blocks)
              .map((n) => n.label)
              .join("\n")
          : ""
        : b.source.includes(needle) || b.kind === "code"
        ? b.source
        : inlineText(parseInlineMarkdown(b.text));
    const at = source.indexOf(needle);
    if (at < 0) continue;
    if (found >= 0 || source.indexOf(needle, at + 1) >= 0) return -1;
    found = i;
  }
  return found;
}

export function safeRaster(uri: string) {
  return (
    uri.length <= 16000 &&
    /^data:image\/(?:png;base64,iVBORw0KGgo|jpeg;base64,\/9j\/|gif;base64,R0lGOD[dl]h|webp;base64,UklGR[a-zA-Z0-9+/]{6}XRUJQ)[A-Za-z0-9+/]+={0,2}$/.test(
      uri
    )
  );
}

export function diagram(uri: string, blocks: BoardBlock[]) {
  if (uri === "office:toc") {
    const headings = blocks.flatMap((b, index) =>
      b.kind === "heading" ? [{ label: inlineText(parseInlineMarkdown(b.text)), index }] : []
    );
    const chapters = headings.filter((h) => blocks[h.index].level !== 1);
    if (chapters.length) return chapters;
    if (headings.length > 1) return headings;
    const items = blocks.flatMap((b, index) =>
      b.kind === "body" && /^(?:•|\d+\.) /.test(b.text)
        ? [{ label: b.text.replace(/^(?:•|\d+\.) /, ""), index }]
        : []
    );
    if (items.length) return items;
    return ["打开目录", "选择章节", "定位正文", "返回目录"].map((label) => ({
      label,
      index: -1,
    }));
  }
  if (!uri.startsWith("office:flow?")) return [];
  return uri
    .slice(12)
    .split("|")
    .map((s) => {
      try {
        return decodeURIComponent(s).trim();
      } catch {
        return s.trim();
      }
    })
    .filter(Boolean)
    .slice(0, 32)
    .map((label) => ({ label, index: -1 }));
}

// Image-relative point for the spotlight; inside a compare strip it lands in the named shot's tile.
export function spotAt(block: BoardBlock, action: OfficeAction) {
  if (action.x == null || action.y == null) return;
  const n = block.shots?.length ?? 1;
  const k = Math.max(0, block.shots?.findIndex((s) => s.alt === action.anchor?.trim()) ?? 0);
  return { x: (k + unit(action.x)) / n, y: unit(action.y) };
}

// A rect measured inside a sandboxed demo, shifted into board coordinates.
export function innerBox(frame: Box, rect?: Box): Box {
  return rect ? { x: frame.x + rect.x, y: frame.y + rect.y, width: rect.width, height: rect.height } : frame;
}

export const unit = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5);
export type Point = { x: number; y: number };

export function reference(
  blocks: BoardBlock[],
  index: number,
  title: string,
  selected: string,
  point?: Point
) {
  const block = blocks[index];
  const heading = blocks
    .slice(0, index)
    .reverse()
    .find((b) => b.kind === "heading");
  const path = Array.from(new Set([title, heading?.text].filter(Boolean))).join(" › ");
  const position = point
    ? `图「${block.text.slice(0, 300)}」 (x=${unit(point.x).toFixed(3)}, y=${unit(point.y).toFixed(
        3
      )}，左上为原点)`
    : "";
  const context = blocks
    .slice(Math.max(0, index - 1), index + 2)
    .map((b) => {
      const start = Math.max(0, b.text.indexOf(selected) - 80);
      return b.text.slice(start, start + 220);
    })
    .join(" / ");
  return [
    path.slice(0, 360),
    position,
    selected && `「${selected.slice(0, 2400)}」`,
    `第 ${index + 1} 段附近 · ${context}`,
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 4000);
}

export type Box = Point & { width: number; height: number };

export function tableTarget(rows: string[][], anchor?: string) {
  if (!anchor) return;
  const needle = inlineText(parseInlineMarkdown(anchor));
  for (const [row, cells] of rows.entries()) {
    const col = cells.findIndex(
      (cell) => cell.includes(anchor) || (needle && inlineText(parseInlineMarkdown(cell)).includes(needle))
    );
    if (col >= 0) return { row, col };
  }
}

export function figureTarget(block: BoardBlock, blocks: BoardBlock[], action: OfficeAction, frame: Box): Box {
  let box = frame;
  const nodes = diagram(block.uri ?? "", blocks);
  const anchor = action.anchor?.trim();
  // Compare shots sit side by side; x,y address the named shot, not the whole strip.
  const shot = block.shots?.findIndex((s) => s.alt === anchor) ?? -1;
  if (block.shots && shot >= 0) {
    const w = box.width / block.shots.length;
    box = { ...box, x: box.x + shot * w, width: w };
  }
  const index = anchor && anchor !== block.text ? nodes.findIndex((n) => n.label.includes(anchor)) : -1;
  const x = unit(action.x ?? 0.5);
  const y = unit(action.y ?? 0.5);
  if (nodes.length && (index >= 0 || action.y != null)) {
    const row = index >= 0 ? index : Math.min(nodes.length - 1, Math.floor(y * nodes.length));
    const height = (box.height - 2) / nodes.length;
    const toc = block.uri === "office:toc";
    const split = toc ? box.width * 0.45 : box.width;
    const right = toc && x >= 0.45;
    return {
      x: box.x + (right ? split : 0) + 3,
      y: box.y + 3 + row * height,
      width: (right ? box.width - split : split) - 6,
      height: height - 4,
    };
  }
  if (action.x == null && action.y == null) return box;
  return {
    x: box.x + box.width * x,
    y: box.y + box.height * y,
    width: 0,
    height: 0,
  };
}

// Nested Text is virtual on native. Use the actual line breaks and measured
// line width, weighting CJK glyphs when estimating a substring's advance.
export function phraseBox(lines: (Box & { text: string })[], text: string, needle: string) {
  const start = text.indexOf(needle);
  if (start < 0 || !needle) return;
  const advance = (s: string) => Array.from(s).reduce((sum, ch) => sum + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
  let offset = 0;
  for (const line of lines) {
    const at = text.indexOf(line.text, offset);
    if (at < 0) continue;
    offset = at + line.text.length;
    if (start >= offset || start < at) continue;
    const scale = line.width / Math.max(1, advance(line.text));
    return {
      x: line.x + scale * advance(text.slice(at, start)),
      y: line.y,
      height: line.height,
      width: scale * advance(text.slice(start, Math.min(offset, start + needle.length))),
    };
  }
}

export function cursorPlacement(box: Box, width: number, lane: number) {
  const clamp = (x: number, w: number) => Math.max(0, Math.min(width - w, x));
  // When there's another line or diagram above the target, point in
  // from the left gutter instead of painting over that content.
  const side = box.width > 0 && box.y - lane > 16;
  const tip = side ? Math.min(box.x, 24) : clamp(box.x + Math.min(24, box.width / 2), 1);
  const left = tip > width / 2;
  const nameWidth = Math.min(214, Math.max(0, (left ? tip : width - tip) - 33));
  return {
    tip,
    side,
    left,
    nameWidth,
    nameX: clamp(left ? tip - nameWidth - 23 : tip + 23, nameWidth),
    nameY: Math.max(0, lane - 29),
    arrowY: Math.max(0, side ? box.y + Math.min(26, box.height / 2) - 13 : box.y - 26),
  };
}

// A full-height figure needs a separate strip so even a centered target stays clear.
export function narrationInset(height: number, target?: Box) {
  if (!target || height - target.height >= 148) return 0;
  return Math.min(182, Math.max(74, height * 0.38 + 34), height * 0.65);
}

type NarrationFrame = {
  left: number; top?: number; bottom?: number; width: number; maxHeight: number; tip?: Point;
};

// Coordinates are local to the visible board, independent of document length.
export function narrationPlacement(width: number, height: number, text: string, target?: Box): NarrationFrame {
  const edge = Math.min(8, width / 8, height / 8);
  const gap = Math.min(26, Math.max(8, height * 0.65 - edge - 40));
  const clamp = (n: number, max: number) => Math.max(edge, Math.min(n, max));
  const available = Math.max(1, width - edge * 2);
  const preferred = Math.min(available, 420, Math.max(76,
    32 + Array.from(text.slice(0, 60)).reduce((n, c) => n + (/[ -~]/.test(c) ? 10 : 16), 0)));
  const cap = Math.min(148, Math.max(42, height * 0.38), height - edge * 2);
  const dock = { left: (width - preferred) / 2, top: edge, width: preferred, maxHeight: cap };
  if (!target || target.y > height || target.y + target.height < 0 ||
      target.x > width || target.x + target.width < 0) return dock;
  const x = Math.max(0, Math.min(width, target.x + target.width / 2));
  const y = Math.max(0, Math.min(height, target.y + target.height / 2));
  const above = target.y - edge - gap;
  const below = height - edge - gap - target.y - target.height;
  const left = target.x - edge - gap;
  const right = width - edge - gap - target.x - target.width;
  const side = Math.max(left, right);
  if (side >= Math.min(preferred, 220) && (side >= preferred || Math.max(above, below) < 82)) {
    const w = Math.min(side, preferred);
    const tip = left > right ? target.x : target.x + target.width;
    const distance = Math.min(80, gap + side - w);
    return { width: w, maxHeight: cap, left: left > right ? tip - distance - w : tip + distance,
      top: clamp(y - cap * 0.75, height - edge - cap), tip: { x: tip, y } };
  }
  const room = Math.max(above, below);
  if (room < 40) return { ...dock, maxHeight: Math.max(1, target.y - edge - 2) };
  const maxHeight = Math.min(cap, room);
  const up = above > below;
  const tip = up ? target.y : target.y + target.height;
  const distance = Math.min(78, gap + room - maxHeight);
  return { width: preferred, maxHeight,
    left: clamp(x < width / 2 ? x + 52 : x - preferred - 52, width - preferred - edge),
    ...(up ? { bottom: height - tip + distance } : { top: tip + distance }),
    tip: { x, y: tip } };
}

export function boardCue(action: OfficeAction, stepId?: string) {
  const { kind, markdown, title, anchor, label, x, y, mark } = action;
  return JSON.stringify([kind, markdown, title, anchor, label, x, y, mark, stepId]);
}

// A reply can rearm playback without moving the board. Only deduplicate the local scroll stop.
export function interruptBoard(stopped: { current: boolean }, pausePlayer?: () => void) {
  pausePlayer?.();
  if (stopped.current) return false;
  stopped.current = true;
  return true;
}
