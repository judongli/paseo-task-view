import type { GenUiNode, GenUiValue } from "./genui-parser";

type Column = { minimum: number; weight: number };

function component(value: GenUiValue | undefined): GenUiNode | null {
  return value && typeof value === "object" && !Array.isArray(value) &&
    value.kind === "component" && typeof value.name === "string" && Array.isArray(value.args) &&
    value.named !== null && typeof value.named === "object" && !Array.isArray(value.named)
    ? value as GenUiNode : null;
}

function cellLabel(value: GenUiValue | undefined): string {
  const node = component(value);
  const label = node ? node.args[0] ?? node.named.label ?? node.named.text : value;
  return typeof label === "string" || typeof label === "number" || typeof label === "boolean"
    ? String(label) : "";
}

// Approximate the longest line. CJK labels take more horizontal space than Latin text.
function textWidth(text: string): number {
  let longest = 0;
  let line = 0;
  for (const char of text.slice(0, 240)) {
    if (char === "\n") {
      longest = Math.max(longest, line);
      line = 0;
    } else {
      line += char === " " ? 4 : char.charCodeAt(0) < 0x2e80 ? 7 : 13;
    }
  }
  return Math.max(longest, line);
}

export function measureGenUiTable(headers: readonly GenUiValue[], rows: readonly (readonly GenUiValue[])[]): Column[] {
  const count = rows.reduce((max, row) => Math.max(max, row.length), headers.length);
  const metrics = Array.from({ length: count }, (_, index) => ({
    header: textWidth(cellLabel(headers[index])),
    body: 0,
    badge: 0,
  }));
  for (const row of rows) {
    row.forEach((cell, index) => {
      const metric = metrics[index];
      const width = textWidth(cellLabel(cell));
      if (component(cell)?.name === "Badge") metric.badge = Math.max(metric.badge, width + 14);
      else metric.body = Math.max(metric.body, width);
    });
  }
  return metrics.map(({ header, body, badge }) => {
    const compact = Math.max(header, body) <= 112;
    const minimum = compact
      ? Math.max(62, Math.min(148, Math.max(header, body, badge) + 20))
      : Math.max(108, Math.min(158, Math.max(header, badge) + 20));
    const weight = compact ? 0.6 + Math.max(header, body, badge) / 220
      : 1.2 + Math.min(Math.max(header, body), 380) / 120;
    return { minimum, weight };
  });
}

export function sizeGenUiTable(columns: readonly Column[], viewportWidth: number) {
  const minimumWidth = columns.reduce((total, { minimum }) => total + minimum, 0);
  const viewport = Number.isFinite(viewportWidth) ? Math.max(0, Math.floor(viewportWidth)) : 0;
  const width = Math.max(viewport, minimumWidth);
  const extra = width - minimumWidth;
  const totalWeight = columns.reduce((total, { weight }) => total + weight, 0);
  let cumWeight = 0;
  let allocated = 0;
  const widths = columns.map(({ minimum, weight }, index) => {
    cumWeight += weight;
    const next = index === columns.length - 1 ? extra : Math.floor(extra * cumWeight / totalWeight);
    const cellWidth = minimum + next - allocated;
    allocated = next;
    return cellWidth;
  });
  return { width, widths, overflows: viewport > 0 && minimumWidth > viewport };
}
