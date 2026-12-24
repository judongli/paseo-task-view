import { useState, type ReactNode } from "react";
import * as Native from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { GenUiNode } from "./genui-parser";

type Colors = PluginTheme["colors"];
type Series = { name: string; values: (number | null)[] };
const { View, Text, ScrollView } = Native;
const MAX_SERIES = 8;
const MAX_POINTS = 120;

function text(value: unknown, limit = 80): string {
  return typeof value === "string" || typeof value === "number"
    ? String(value).slice(0, limit).replace(/\s+/g, " ").trim() : "";
}

function size(value: unknown, fallback: number, min: number, max: number) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}

export function buildGenUiChart({ args, named }: GenUiNode, width = 440) {
  const type = text(named.type ?? args[0] ?? "line").toLowerCase();
  if (!["line", "area", "bar", "pie", "funnel"].includes(type)) return null;
  const categories = named.labels ?? args[1];
  const raw = named.series ?? named.data ?? args[2];
  const entries = Array.isArray(raw) ? [[text(named.name) || "数值", raw] as const]
    : raw && typeof raw === "object" ? Object.entries(raw) : [];
  const series: Series[] = [];
  let truncated = false;
  for (const [name, values] of entries) {
    if (!Array.isArray(values)) continue;
    if (series.length === MAX_SERIES) { truncated = true; break; }
    const points = values.slice(0, MAX_POINTS).map((v) =>
      typeof v === "number" && Number.isFinite(v) ? v : null);
    if (points.every((v) => v === null)) continue;
    if (values.length > MAX_POINTS) truncated = true;
    series.push({ name: text(name) || `系列 ${series.length + 1}`, values: points });
  }
  if (!series.length) return null;
  const count = Math.max(...series.map((s) => s.values.length));
  const labels = Array.from({ length: count }, (_, i) =>
    text(Array.isArray(categories) ? categories[i] : null) || String(i + 1));
  const values = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  // Normalize before subtracting bounds so opposite finite extremes cannot overflow.
  const scale = Math.max(...values.map(Math.abs)) || 1;
  let min = Math.min(...values) / scale;
  let max = Math.max(...values) / scale;
  if (type === "bar" || min === max) {
    min = Math.min(0, min);
    max = Math.max(0, max);
    if (min === max) max = 1;
  }
  return {
    type, labels, series, min, max, scale, truncated,
    title: text(named.title), unit: text(named.unit ?? args[3], 12),
    width: size(width, 440, 240, 1600), height: size(named.height, 210, 160, 480),
  };
}
type Chart = NonNullable<ReturnType<typeof buildGenUiChart>>;

function format(value: number) {
  const absolute = Math.abs(value);
  if (absolute >= 1e6 || (absolute > 0 && absolute < 0.001)) return value.toExponential(2);
  return String(Number(value.toPrecision(6)));
}

function labelWidth(label: string) {
  let width = 0;
  for (const c of label) width += c.charCodeAt(0) > 255 ? 12 : 7;
  return width;
}

function shorten(label: string, width: number) {
  if (labelWidth(label) <= width) return label;
  let result = "";
  for (const c of label) {
    if (labelWidth(result + c) + 12 > width) break;
    result += c;
  }
  return result + "…";
}

function svgPlot(chart: Chart, colors: Colors, palette: string[]) {
  const { type, width, height, series, labels, unit, scale, min, max } = chart;
  const bars = type === "bar";
  const top = 22;
  const bottom = height - 37;
  const ticks = Array.from({ length: 5 }, (_, i) => {
    const value = Math.max(min, Math.min(max, min + (max - min) * i / 4)) * scale;
    return { y: bottom - (bottom - top) * i / 4, label: format(value) };
  });
  const left = Math.max(...ticks.map((t) => labelWidth(t.label))) + 14;
  const right = width - 26;
  const step = (right - left) / (bars ? labels.length : Math.max(1, labels.length - 1));
  const x = (i: number) => labels.length === 1 ? (left + right) / 2 : left + (i + (bars ? 0.5 : 0)) * step;
  const y = (value: number) => bottom - ((value / scale - min) / (max - min)) * (bottom - top);
  const zero = bars ? y(0) : bottom;
  const slots = Math.min(labels.length, 1 + Math.floor((right - left) / 60));
  const indices = Array.from({ length: slots }, (_, i) =>
    Math.round(i * (labels.length - 1) / Math.max(1, slots - 1)));
  const widthPerBar = Math.min(32, step * 0.78 / series.length);
  const marks: ReactNode[] = [];
  const lines: ReactNode[] = [];
  const fills: ReactNode[] = [];
  const annotations: ReactNode[] = [];
  const occupied: { x: number; y: number; half: number }[] = [];

  series.forEach(({ name, values }, s) => {
    const color = palette[s];
    // Preserve gaps in incomplete series instead of drawing invented connections.
    let segment: string[] = [];
    let start = 0;
    function flush(end: number) {
      if (segment.length >= 2) {
        const points = segment.join(" ");
        if (type === "area") fills.push(
          <polygon key={`${s}:${start}`} points={`${x(start)},${bottom} ${points} ${x(end)},${bottom}`} fill={color} fillOpacity={0.14} />,
        );
        lines.push(<polyline key={`${s}:${start}`} points={points} fill="none" stroke={color} strokeWidth={2.2} strokeLinejoin="round" />);
      }
      segment = [];
    }
    values.forEach((value, i) => {
      if (value === null) { flush(i - 1); return; }
      const key = `${s}:${i}`;
      const px = x(i) + (bars ? (s - (series.length - 1) / 2) * widthPerBar : 0);
      const py = y(value);
      const label = format(value) + unit;
      const tooltip = <title>{`${labels[i]} · ${name} · ${value}${unit}`}</title>;
      if (bars) {
        marks.push(
          <rect key={key} x={px - widthPerBar * 0.44} y={Math.min(py, zero)}
            width={widthPerBar * 0.88} height={Math.abs(zero - py)} rx={2} fill={color}>{tooltip}</rect>,
        );
      } else {
        if (!segment.length) start = i;
        segment.push(`${px},${py}`);
        marks.push(<circle key={key} cx={px} cy={py} r={step < 10 ? 2 : 3.5} fill={color} stroke={colors.surface0} strokeWidth={1}>{tooltip}</circle>);
      }
      const half = labelWidth(label) / 2;
      if (half * 2 > width - left - 4) return;
      const cx = Math.min(width - half - 2, Math.max(left + half, px));
      const offsets = bars ? [value < 0 ? 13 : -13] : [-13, 13];
      for (const dy of offsets) {
        const cy = py + dy;
        if (occupied.some((b) => Math.abs(cx - b.x) < half + b.half + 5 && Math.abs(cy - b.y) < 15)) continue;
        occupied.push({ x: cx, y: cy, half });
        annotations.push(
          <text key={key} x={cx} y={cy + 4} textAnchor="middle" fontWeight={600} fill={series.length > 1 ? color : colors.foreground}
            stroke={colors.surface0} strokeWidth={3} paintOrder="stroke" pointerEvents="none">{label}</text>,
        );
        break;
      }
    });
    flush(values.length - 1);
  });

  return (
    <svg role="img" aria-label={chart.title || series.map((s) => s.name).join("、")}
      viewBox={`0 0 ${width} ${height}`} width="100%" height={height} fontSize={11} fontFamily="system-ui, sans-serif">
      {ticks.map((tick, i) => (
        <g key={i}>
          <line x1={left} x2={width - 7} y1={tick.y} y2={tick.y} stroke={colors.border} strokeDasharray="3 3" />
          <text x={left - 8} y={tick.y + 4} textAnchor="end" fill={colors.foregroundMuted}>{tick.label}</text>
        </g>
      ))}
      <line x1={left} x2={width - 7} y1={zero} y2={zero} stroke={colors.foregroundMuted} strokeOpacity={0.55} />
      {indices.map((i) => (
        <g key={i}>
          <line x1={x(i)} x2={x(i)} y1={bottom} y2={bottom + 4} stroke={colors.border} />
          <text x={x(i)} y={height - 4} textAnchor="middle" fill={colors.foregroundMuted}>
            {shorten(labels[i], 48)}<title>{labels[i]}</title>
          </text>
        </g>
      ))}
      {fills}{lines}{marks}{annotations}
    </svg>
  );
}

function horizontalBars(chart: Chart, colors: Colors, palette: string[]) {
  const negative = chart.min < 0;
  return (
    <ScrollView testID="genui-chart-bars" style={{ maxHeight: chart.height }} nestedScrollEnabled>
      {chart.labels.map((label, index) => (
        <View key={index} style={{ gap: 4, paddingVertical: 5 }}>
          <Text numberOfLines={1} style={{ fontSize: 12, color: colors.foregroundMuted }}>{label}</Text>
          {chart.series.map(({ values, name }, s) => {
            const value = values[index];
            if (value == null) return null;
            const length = Math.abs(value / chart.scale) * (negative ? 50 : 100);
            return (
              <View key={s} accessibilityLabel={`${name} ${value}${chart.unit}`} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1, height: 7, borderRadius: 4, backgroundColor: colors.surface2 }}>
                  <View style={{ height: 7, width: `${length}%`, left: `${negative ? 50 - (value < 0 ? length : 0) : 0}%`,
                    borderRadius: 4, backgroundColor: palette[s] }} />
                </View>
                <Text style={{ fontSize: 12, color: colors.foreground }}>{format(value)}{chart.unit}</Text>
              </View>
            );
          })}
        </View>
      ))}
    </ScrollView>
  );
}

export function GenUiChart({ node, colors }: { node: GenUiNode; colors: Colors }) {
  const [width, setWidth] = useState(440);
  const chart = buildGenUiChart(node, width);
  if (!chart) return <Text style={{ color: colors.foregroundMuted }}>暂无可绘制的数据</Text>;
  const palette = [colors.statusSuccess, "#ea8627", "#10b981", "#a78bfa", "#ec4899", "#06b6d4", "#eab308", "#64748b"];
  return (
    <View testID="genui-chart" style={{ alignSelf: "stretch", minWidth: 0, gap: 7 }}
      onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}>
      {chart.title ? <Text style={{ fontSize: 14, fontWeight: "600", color: colors.foreground }}>{chart.title}</Text> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {chart.series.map((s, i) => (
          <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 5, maxWidth: "100%" }}>
            <View style={{ width: 9, height: 9, borderRadius: 3, backgroundColor: palette[i] }} />
            <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12, flexShrink: 1 }}>{s.name}</Text>
          </View>
        ))}
      </View>
      {Native.Platform?.OS === "web" && chart.type !== "pie" && chart.type !== "funnel"
        ? svgPlot(chart, colors, palette)
        : horizontalBars(chart, colors, palette)}
      {chart.truncated ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>数据较多，仅展示前 {MAX_SERIES} 个系列和每组前 {MAX_POINTS} 个数据点。</Text> : null}
    </View>
  );
}
