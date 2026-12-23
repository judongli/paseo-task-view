// Pure text helpers for the acceptance report: newline repair, tiny block markdown,
// "明确不做" extraction, headline inference and criterion status.

export type ReportBlock =
  | { kind: "p"; text: string }
  | { kind: "ol" | "ul"; items: string[] };

/** Agents often send JSON-escaped text; turn literal "\n" back into real line breaks. */
export function normalizeReportText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\\r\\n|\\n/g, "\n");
}

const ORDERED_LINE = /^\s*(\d{1,2})[.、)）]\s*(.*)$/;
const BULLET_LINE = /^\s*[-*•]\s+(.*)$/;

/** "1. a。2. b" on one line → separate lines, only when numbered 1,2,… in sequence. */
function splitInlineNumbering(line: string): string[] {
  const re = /(?:^|(?<=[。；;！？!?：:\s]))(\d{1,2})[.、)）]\s*(?=\S)/g;
  const hits: { index: number; end: number; n: number }[] = [];
  for (const m of line.matchAll(re)) hits.push({ index: m.index, end: m.index + m[0].length, n: Number(m[1]) });
  if (hits.length < 2 || hits[0].n !== 1 || !hits.every((h, i) => h.n === i + 1)) return [line];
  const head = line.slice(0, hits[0].index).trim();
  const items = hits.map((h, i) => `${h.n}. ${line.slice(h.end, hits[i + 1]?.index ?? line.length).trim()}`);
  return head ? [head, ...items] : items;
}

export function parseReportBlocks(raw: string): ReportBlock[] {
  const lines = normalizeReportText(raw).split("\n").flatMap(splitInlineNumbering);
  const blocks: ReportBlock[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const ordered = ORDERED_LINE.exec(line);
    const bullet = ordered ? null : BULLET_LINE.exec(line);
    const kind = ordered ? "ol" : bullet ? "ul" : null;
    if (kind) {
      const item = (ordered?.[2] ?? bullet?.[1] ?? "").trim();
      const last = blocks.at(-1);
      if (last && last.kind === kind) last.items.push(item);
      else blocks.push({ kind, items: [item] });
    } else {
      blocks.push({ kind: "p", text: line.trim() });
    }
  }
  return blocks;
}

// A marker is either its own line/heading ("## 明确不做", "- **明确不做**：…") or starts a sentence ("…。明确不做：…").
const NOT_DOING_LINE = /(?:^|\n)[ \t]*(?:#{1,6}[ \t]*|[-*•][ \t]+)?(?:\*\*)?明确不做(?:\*\*)?[ \t]*[:：]?[ \t]*(?:\*\*)?/g;
const NOT_DOING_INLINE = /(?:^|[。；;！!？?])[ \t]*(?:\*\*)?明确不做(?:\*\*)?[ \t]*[:：][ \t]*(?:\*\*)?/g;

export interface MethodSplit { plan: string; notDoing: string[] }

function lastMatch(text: string, re: RegExp): { cut: number; tailStart: number } | null {
  let found: { cut: number; tailStart: number } | null = null;
  for (const m of text.matchAll(re)) {
    const lead = /^[。；;！!？?]/.test(m[0]) ? 1 : 0; // a sentence's own punctuation stays in the plan
    found = { cut: m.index + lead, tailStart: m.index + m[0].length };
  }
  return found;
}

/** Pull a trailing "明确不做" clause out of method. Leaves the text alone if it cannot be split. */
export function splitNotDoing(method: string): MethodSplit {
  const text = normalizeReportText(method);
  const hit = lastMatch(text, NOT_DOING_LINE) ?? lastMatch(text, NOT_DOING_INLINE);
  if (!hit) return { plan: method, notDoing: [] };
  const items = text.slice(hit.tailStart)
    .split(/\n|[；;]|，(?=不)|。(?=\S)/)
    .map((s) => s.replace(/^\s*(?:[-*•]|\d{1,2}[.、)）])\s*/, "").replace(/[。.\s]+$/, "").trim())
    .filter((s) => s && !/^#{1,6}\s/.test(s));
  if (items.length === 0) return { plan: method, notDoing: [] };
  const plan = text.slice(0, hit.cut).trim();
  return { plan, notDoing: items };
}

export interface Headline { headline: string; rest: string }

/** headline = first sentence (。！？ or line break); the rest is supplementary. */
export function inferHeadline(summary: string): Headline {
  const text = normalizeReportText(summary).trim();
  if (!text) return { headline: "", rest: "" };
  const m = /[。！？!?\n]/.exec(text);
  if (!m) return { headline: text, rest: "" };
  const end = m.index + 1;
  const head = text.slice(0, end).trim().replace(/[。\n]+$/, "");
  return { headline: head, rest: text.slice(end).trim() };
}

export type CriterionStatus = "pass" | "wait" | "fail" | "todo";

export function criterionStatus(
  c: { passed: boolean; kind: "auto" | "manual" }, reviewing: boolean,
): CriterionStatus {
  if (c.passed) return "pass";
  if (c.kind === "manual") return "wait";
  return reviewing ? "fail" : "todo";
}

export interface StatusCounts { pass: number; wait: number; fail: number; todo: number }

export function countStatuses(statuses: CriterionStatus[]): StatusCounts {
  const counts: StatusCounts = { pass: 0, wait: 0, fail: 0, todo: 0 };
  for (const s of statuses) counts[s]++;
  return counts;
}

/** Index of the criterion to open first: first one needing the user, else first fail, else 0. */
export function defaultOpenIndex(statuses: CriterionStatus[]): number {
  const pick = statuses.findIndex((s) => s === "wait");
  if (pick >= 0) return pick;
  const fail = statuses.findIndex((s) => s === "fail");
  return fail >= 0 ? fail : 0;
}
