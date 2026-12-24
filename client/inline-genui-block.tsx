import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { evaluateGenUi, parseGenUi, type GenUiNode, type GenUiValue } from "./genui-parser";
import { GenUiChart } from "./genui-chart";
import { measureGenUiTable, sizeGenUiTable } from "./genui-table-layout";

export type InlineGenUiBlockProps = {
  source: string;
  theme: PluginTheme;
  fallback?: ReactNode;
  onSend?: (message: string) => void | Promise<void>;
};

type Colors = PluginTheme["colors"];
type Binding = { kind: "binding"; name: string; value: GenUiValue };
type RenderContext = {
  colors: Colors;
  canSend: boolean;
  busy: boolean;
  set: (name: string, value: GenUiValue) => void;
  send: (message: string) => Promise<boolean>;
};

function record(value: unknown): Record<string, GenUiValue> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, GenUiValue>
    : {};
}

function options(value: unknown): Record<string, GenUiValue> {
  return isNode(value) || asBinding(value) ? {} : record(value);
}

function isNode(value: unknown): value is GenUiNode {
  const candidate = record(value);
  return candidate.kind === "component" && typeof candidate.name === "string" &&
    Array.isArray(candidate.args) && candidate.named !== null && typeof candidate.named === "object";
}

function asBinding(value: unknown): Binding | undefined {
  const candidate = record(value);
  return candidate.kind === "binding" && typeof candidate.name === "string" &&
    /^\$[A-Za-z_][A-Za-z0-9_]*$/.test(candidate.name)
    ? { kind: "binding", name: candidate.name, value: candidate.value }
    : undefined;
}

function list(value: unknown): GenUiValue[] {
  return Array.isArray(value) ? value : [];
}

function display(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(display).filter(Boolean).join(", ");
  return "";
}

function number(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function toneColor(colors: Colors, tone: GenUiValue): string {
  if (tone === "good") return colors.statusSuccess;
  if (tone === "warn") return colors.statusWarning;
  if (tone === "bad") return colors.statusDanger;
  if (tone === "info") return colors.accent;
  return colors.foregroundMuted;
}

function ActionButton({
  label, disabled, onPress, colors, primary = false, selected, testID, role = "button",
}: {
  label: string;
  disabled?: boolean;
  onPress: () => void;
  colors: Colors;
  primary?: boolean;
  selected?: boolean;
  testID?: string;
  role?: "button" | "radio" | "checkbox";
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityState={role === "button" ? { disabled, selected } : { disabled, checked: selected }}
      aria-checked={role === "button" ? undefined : selected}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.button,
        {
          borderColor: selected ? colors.accent : colors.border,
          backgroundColor: primary ? colors.accent : selected ? colors.surface2 : colors.surface0,
          opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
        },
      ]}
    >
      <Text style={[styles.buttonText, { color: primary ? colors.accentForeground : colors.foreground }]}>
        {label}
      </Text>
    </Pressable>
  );
}

function DetailsBox({ title, initiallyOpen, children, colors }: {
  title: string;
  initiallyOpen: boolean;
  children: ReactNode;
  colors: Colors;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <View style={styles.stack}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={styles.disclosure}
      >
        <Text style={[styles.heading, { color: colors.foreground }]}>{open ? "▾ " : "▸ "}{title}</Text>
      </Pressable>
      {open && children}
    </View>
  );
}

function TabsBox({ labels, panels, colors }: { labels: string[]; panels: ReactNode[]; colors: Colors }) {
  const [value, setValue] = useState(0);
  const current = Math.min(value, Math.max(0, labels.length - 1));
  return (
    <View style={styles.stack}>
      <View style={styles.wrap}>
        {labels.map((label, index) => (
          <ActionButton
            key={index}
            label={label}
            colors={colors}
            selected={index === current}
            onPress={() => setValue(index)}
          />
        ))}
      </View>
      {panels[current]}
    </View>
  );
}

function BoundedNumber({
  label, value, min, max, step, isSlider, set, colors,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  isSlider: boolean;
  set: (value: number) => void;
  colors: Colors;
}) {
  const width = useRef(0);
  const clamp = (next: number) => Math.min(max, Math.max(min, Number(next.toFixed(12))));
  const changeBy = (delta: number) => set(clamp(value + delta));
  const ratio = max > min ? (value - min) / (max - min) : 0;
  return (
    <View style={styles.stack} testID={isSlider ? "genui-slider" : "genui-stepper"}>
      {!!label && <Text style={[styles.label, { color: colors.foreground }]}>{label}</Text>}
      <View style={styles.numberControls}>
        <ActionButton label="−" colors={colors} disabled={value <= min} onPress={() => changeBy(-step)} />
        {isSlider && (
          <Pressable
            accessibilityRole="adjustable"
            accessibilityLabel={label || "Value"}
            accessibilityValue={{ min, max, now: value }}
            accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
            onAccessibilityAction={(event) => {
              if (event.nativeEvent.actionName === "increment") changeBy(step);
              if (event.nativeEvent.actionName === "decrement") changeBy(-step);
            }}
            onLayout={(event) => { width.current = event.nativeEvent.layout.width; }}
            onPress={(event) => {
              if (!width.current) return;
              const offset = event.nativeEvent.locationX / width.current;
              if (!Number.isFinite(offset)) return;
              set(clamp(min + Math.round(offset * (max - min) / step) * step));
            }}
            style={styles.sliderTarget}
          >
            <View pointerEvents="none" style={[styles.track, { backgroundColor: colors.surface2 }]}>
              <View style={[styles.trackFill, { backgroundColor: colors.accent, width: `${ratio * 100}%` }]} />
            </View>
          </Pressable>
        )}
        <Text style={[styles.numberValue, { color: colors.foreground }]}>{value}</Text>
        <ActionButton label="+" colors={colors} disabled={value >= max} onPress={() => changeBy(step)} />
      </View>
    </View>
  );
}

const inputNames = new Set([
  "Choice", "Radio", "Select", "Checklist", "OptionCards", "Input", "TextInput", "TextArea", "Slider", "Stepper", "Toggle",
]);

function isTextInput(name: string): boolean {
  return name === "Input" || name === "TextInput" || name === "TextArea";
}

function inputOptionsPosition(name: string): number {
  if (name === "Slider" || name === "Stepper") return 3;
  if (name === "Toggle" || isTextInput(name)) return 1;
  return 2;
}

function inputOptions(node: GenUiNode): Record<string, GenUiValue> {
  const position = inputOptionsPosition(node.name);
  return {
    ...(position === 3 ? options(node.args[1]) : {}),
    ...(position === 3 ? options(node.args[2]) : {}),
    ...options(node.args[position]),
    ...options(node.args[position + 1]),
    ...node.named,
  };
}

function inputLabel(node: GenUiNode): string {
  const position = node.name === "Slider" || node.name === "Stepper" ? 4 : inputOptionsPosition(node.name);
  return display(inputOptions(node).label ?? node.args[position]);
}

function choiceItems(node: GenUiNode) {
  return list(node.args[1] ?? inputOptions(node).options).flatMap((option) => {
    const item = record(option);
    const value = item.value ?? option;
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return [];
    return [{ value, label: display(item.label ?? item.title ?? value), detail: display(item.detail) }];
  });
}

function allowsMultiple(node: GenUiNode, value: GenUiValue): boolean {
  return node.name === "Checklist" || (node.name === "OptionCards" && Array.isArray(value));
}

function numberRange(node: GenUiNode, value: GenUiValue) {
  const { args, name } = node;
  const named = inputOptions(node);
  const limit = Number.MAX_SAFE_INTEGER;
  const bounded = (input: number) => Math.max(-limit, Math.min(limit, input));
  const min = bounded(number(named.min ?? args[1], 0));
  const max = Math.max(min, bounded(number(named.max ?? args[2], name === "Slider" ? 100 : limit)));
  const requestedStep = number(named.step ?? args[3], 1);
  const step = requestedStep > 0 ? Math.min(limit, Math.max(1e-12, requestedStep)) : 1;
  return { min, max, step, value: Math.min(max, Math.max(min, number(value, min))) };
}

function displayedValue(node: GenUiNode, value: GenUiValue): GenUiValue {
  if (isTextInput(node.name)) return display(value);
  if (node.name === "Toggle") return value === true;
  if (node.name === "Slider" || node.name === "Stepper") return numberRange(node, value).value;
  const valid = choiceItems(node).map((option) => option.value);
  if (allowsMultiple(node, value)) return valid.filter((option) => list(value).includes(option));
  return valid.find((option) => option === value) ?? null;
}

function formFields(children: unknown): { label: string; value: GenUiValue }[] {
  const fields: { label: string; value: GenUiValue }[] = [];
  const seen = new Set<string>();
  function visit(value: unknown) {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!isNode(value)) return;
    if (!inputNames.has(value.name)) {
      if (value.name === "Card" || value.name === "Section") visit(value.args[1] ?? value.named.children);
      if (value.name === "Row" || value.name === "Grid" || value.name === "Stack") visit(value.args[0] ?? value.named.children);
      return;
    }
    const binding = asBinding(value.args[0]);
    const label = inputLabel(value);
    if (binding && label && !seen.has(binding.name)) {
      seen.add(binding.name);
      fields.push({ label, value: displayedValue(value, binding.value) });
    }
  }
  visit(children);
  return fields;
}

function formAnswer(value: unknown): string {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return JSON.stringify(value);
  }
  return display(value);
}

function renderInput(node: GenUiNode, context: RenderContext): ReactNode {
  const { args, name } = node;
  const named = inputOptions(node);
  const { colors } = context;
  const binding = asBinding(args[0]);
  if (!binding) return <Text style={{ color: colors.foregroundMuted }}>Missing input state</Text>;
  const label = inputLabel(node);
  const setValue = (value: GenUiValue) => context.set(binding.name, value);
  const labelText = !!label && <Text style={[styles.label, { color: colors.foreground }]}>{label}</Text>;

  if (isTextInput(name)) {
    const multiline = name === "TextArea";
    return (
      <View style={styles.stack}>
        {labelText}
        <TextInput
          accessibilityLabel={label || binding.name.slice(1)}
          testID={multiline ? "genui-textarea" : "genui-input"}
          value={display(binding.value)}
          multiline={multiline}
          placeholder={display(named.placeholder ?? args[2]) || undefined}
          placeholderTextColor={colors.foregroundMuted}
          maxLength={4000}
          onChangeText={setValue}
          style={[
            styles.input,
            multiline && styles.multiline,
            { borderColor: colors.border, color: colors.foreground, backgroundColor: colors.surface0 },
          ]}
        />
      </View>
    );
  }

  if (name === "Toggle") {
    return (
      <View style={styles.toggleRow} testID="genui-toggle">
        {labelText}
        <Switch accessibilityLabel={label || binding.name.slice(1)} value={binding.value === true} onValueChange={setValue} />
      </View>
    );
  }

  if (name === "Slider" || name === "Stepper") {
    return (
      <BoundedNumber
        {...numberRange(node, binding.value)}
        label={label}
        isSlider={name === "Slider"}
        set={setValue}
        colors={colors}
      />
    );
  }

  const multiple = allowsMultiple(node, binding.value);
  const selected = multiple ? list(binding.value) : [binding.value];
  const options = choiceItems(node);
  return (
    <View style={styles.stack} testID="genui-choice">
      {labelText}
      <View style={name === "Choice" || name === "Select" ? styles.wrap : styles.stack}>
        {options.map((option, index) => {
          const checked = selected.includes(option.value);
          return (
            <View key={index} style={styles.option}>
              <ActionButton
                label={option.label}
                colors={colors}
                selected={checked}
                role={multiple ? "checkbox" : "radio"}
                onPress={() => {
                  if (!multiple) setValue(option.value);
                  else if (checked) setValue(selected.filter((entry) => entry !== option.value));
                  else setValue([...selected, option.value]);
                }}
              />
              {!!option.detail && <Text style={{ color: colors.foregroundMuted }}>{option.detail}</Text>}
            </View>
          );
        })}
      </View>
    </View>
  );
}

function buttonReply(label: string, action: GenUiValue | undefined): string {
  if (action === undefined) return label;
  if (isNode(action) && action.name === "Send" && action.args.length === 1 && typeof action.args[0] === "string") {
    return action.args[0];
  }
  return "";
}

export function webLink(value: string): string | null {
  if (!/^https?:\/\//i.test(value) || /[\s\\\u0000-\u001f]/.test(value)) return null;
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password ? value : null;
  } catch { return null; }
}

export function linkedText(content: string, colors: Colors): ReactNode {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of content.matchAll(/\[([^\[\]\n]+)\]\(([^()\s]+(?:\([^()\s]*\)[^()\s]*)*)\)/g)) {
    const [, label, target] = match;
    const url = webLink(target);
    if (match.index > cursor) parts.push(content.slice(cursor, match.index));
    const web = Platform.OS === "web";
    parts.push(url ? (
      <Text
        key={match.index}
        accessibilityRole="link"
        {...(web ? { href: url, hrefAttrs: { target: "_blank", rel: "noopener noreferrer" } } : {})}
        onPress={event => {
          event.stopPropagation();
          if (!web) void Linking.openURL(url).catch(() => {});
        }}
        style={{ color: colors.statusSuccess, textDecorationLine: "underline" }}
      >{label}</Text>
    ) : label);
    cursor = match.index + match[0].length;
  }
  if (!parts.length) return content;
  if (cursor < content.length) parts.push(content.slice(cursor));
  return parts;
}

export function OtherReply({ colors, placeholder, enabled, send }: {
  colors: Colors; placeholder: string; enabled: boolean; send: RenderContext["send"];
}) {
  const [value, setValue] = useState("");
  const submit = async () => {
    const message = value.trim();
    if (!enabled || !message) return;
    if (await send(message)) setValue(prev => prev === value ? "" : prev);
  };
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexGrow: 1, minWidth: 160, gap: 6 }}>
      <TextInput
        testID="genui-other-input"
        accessibilityLabel={placeholder}
        placeholder={placeholder}
        placeholderTextColor={colors.foregroundMuted}
        value={value}
        editable={enabled}
        maxLength={32000}
        onChangeText={setValue}
        onSubmitEditing={() => void submit()}
        returnKeyType="send"
        style={[styles.input, { flex: 1, minWidth: 0, color: colors.foreground, borderColor: colors.border, backgroundColor: colors.surface0 }]}
      />
      <ActionButton label="发送" primary colors={colors} testID="genui-other-send"
        disabled={!enabled || !value.trim()} onPress={() => void submit()} />
    </View>
  );
}

function renderValue(value: unknown, context: RenderContext, key: number | string = 0): ReactNode {
  const content = isNode(value) ? renderNode(value, context)
    : <Text selectable style={{ color: context.colors.foreground }}>{linkedText(display(value), context.colors)}</Text>;
  return <View key={key} style={styles.item}>{content}</View>;
}

function renderChildren(value: unknown, context: RenderContext): ReactNode[] {
  return (Array.isArray(value) ? value : value == null ? [] : [value])
    .map((child, index) => renderValue(child, context, index));
}

function summaryTone(value: unknown): GenUiValue {
  switch (display(value).toLowerCase()) {
    case "done": case "completed": case "success": case "fixed": case "on-track": case "accepted": case "passed":
      return "good";
    case "warn": case "warning": case "medium": case "at-risk":
      return "warn";
    case "error": case "danger": case "high": case "critical": case "blocked": case "off-track": case "rejected": case "failed":
      return "bad";
    case "info": case "current": case "in-progress": case "in_progress": case "running":
      return "info";
    case "good": case "bad": return display(value).toLowerCase();
    default: return "neutral";
  }
}

function SummaryBadge({ value, tone, context }: { value: unknown; tone?: unknown; context: RenderContext }) {
  const entry = options(value);
  if (isNode(value) && value.name === "Badge") return renderNode(value, context);
  const label = display(entry.label ?? entry.text ?? entry.title ?? value);
  if (!label) return null;
  const { colors } = context;
  return (
    <View style={[summaryStyles.chip, { backgroundColor: colors.surface2 }]}>
      <Text style={[summaryStyles.small, { color: toneColor(colors, summaryTone(entry.tone ?? tone ?? label)) }]}>
        {label}
      </Text>
    </View>
  );
}

function SummaryEntry({
  title, detail, badge, tone, marker, children, context,
}: {
  title: unknown;
  detail?: unknown;
  badge?: unknown;
  tone?: unknown;
  marker?: string;
  children?: ReactNode;
  context: RenderContext;
}) {
  const { colors } = context;
  return (
    <View style={summaryStyles.entry}>
      {!!marker && (
        <Text style={[summaryStyles.marker, { color: toneColor(colors, summaryTone(tone)) }]}>{marker}</Text>
      )}
      <View style={summaryStyles.content}>
        <View style={summaryStyles.entryHeader}>
          <Text selectable style={[styles.label, summaryStyles.entryTitle, { color: colors.foreground }]}>
            {display(title)}
          </Text>
          <SummaryBadge value={badge} tone={tone} context={context} />
        </View>
        {!!display(detail) && (
          <Text selectable style={[summaryStyles.small, { color: colors.foregroundMuted }]}>{display(detail)}</Text>
        )}
        {children}
      </View>
    </View>
  );
}

function TreeNode({ value, context, depth }: { value: GenUiValue; context: RenderContext; depth: number }) {
  const item = record(value);
  const children = list(item.children);
  const label = display(item.label ?? item.title ?? item.name ?? item.path ?? value);
  const note = display(item.note ?? item.detail);
  const [expanded, setExpanded] = useState(item.open !== false);
  const { colors } = context;
  const title = (
    <Text selectable={!children.length} style={[styles.label, summaryStyles.entryTitle, { color: colors.foreground }]}>
      {label}
    </Text>
  );
  return (
    <View style={summaryStyles.treeNode} testID="genui-tree-node">
      <View style={summaryStyles.treeHeader}>
        {children.length ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ expanded }}
            aria-expanded={expanded}
            onPress={() => setExpanded((previous) => !previous)}
            style={({ pressed }) => [
              summaryStyles.treeLabel,
              { backgroundColor: pressed ? colors.surface2 : "transparent" },
            ]}
          >
            <Text style={[summaryStyles.treeChevron, { color: colors.foregroundMuted }]}>{expanded ? "▾" : "▸"}</Text>
            {title}
          </Pressable>
        ) : (
          <View style={summaryStyles.treeLabel}>
            <Text style={[summaryStyles.treeChevron, { color: colors.foregroundMuted }]}>•</Text>
            {title}
          </View>
        )}
        <SummaryBadge value={item.badge ?? item.status} tone={item.tone} context={context} />
      </View>
      {!!note && <Text selectable style={[summaryStyles.treeNote, { color: colors.foregroundMuted }]}>{note}</Text>}
      {expanded && children.length > 0 && (
        <View style={[
          summaryStyles.treeChildren,
          depth < 10 && summaryStyles.treeIndent,
          { borderLeftColor: colors.border },
        ]}>
          {children.map((child, index) => <TreeNode key={index} value={child} context={context} depth={depth + 1} />)}
        </View>
      )}
    </View>
  );
}

function ProgressBar({
  value, max, label, tone, context,
}: { value: number; max?: number; label?: string; tone?: unknown; context: RenderContext }) {
  const limit = max !== undefined && max > 0 ? max : 100;
  const amount = Math.min(limit, Math.max(0, value));
  const percent = (amount / limit) * 100;
  const detail = max !== undefined && max > 0 ? `${amount}/${limit}` : `${Math.round(percent)}%`;
  const { colors } = context;
  return (
    <View
      testID="genui-progress"
      accessibilityRole="progressbar"
      accessibilityLabel={label || "Progress"}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(percent), text: detail }}
      style={summaryStyles.content}
    >
      <View style={summaryStyles.entryHeader}>
        {!!label && <Text style={[styles.label, summaryStyles.entryTitle, { color: colors.foreground }]}>{label}</Text>}
        <Text style={[summaryStyles.small, { color: colors.foregroundMuted }]}>{detail}</Text>
      </View>
      <View style={[styles.track, { backgroundColor: colors.surface2 }]}>
        <View style={[styles.trackFill, { width: `${percent}%`, backgroundColor: toneColor(colors, summaryTone(tone ?? "info")) }]} />
      </View>
    </View>
  );
}

function BoardColumns({ items, columns, context }: { items: GenUiValue[]; columns: GenUiValue[]; context: RenderContext }) {
  const groups = new Map<string, { title: string; cards: GenUiValue[] }>();
  for (const column of columns) {
    const entry = record(column);
    const title = display(entry.title ?? entry.label ?? entry.name ?? column);
    const key = display(entry.id ?? entry.status ?? entry.value) || title;
    if (key) groups.set(key, { title: title || key, cards: [] });
  }
  for (const item of items) {
    const entry = record(item);
    const key = display(entry.status ?? entry.column) || "Unassigned";
    let group = groups.get(key);
    if (!group) {
      group = { title: key, cards: [] };
      groups.set(key, group);
    }
    group.cards.push(item);
  }
  const { colors } = context;
  return (
    <View style={summaryStyles.board} testID="genui-board">
      {[...groups].map(([key, column]) => (
        <View key={key} style={[summaryStyles.boardColumn, { backgroundColor: colors.surface1, borderColor: colors.border }]}>
          <Text style={[styles.heading, { color: colors.foreground }]}>{column.title}</Text>
          {column.cards.map((card, index) => {
            const item = record(card);
            return (
              <View key={index} style={[summaryStyles.boardCard, { backgroundColor: colors.surface0, borderColor: colors.border }]}>
                <SummaryEntry title={item.title ?? item.name ?? card} detail={item.detail ?? item.note} badge={item.badge} context={context} />
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}

function GenUiTable({ node, context }: { node: GenUiNode; context: RenderContext }) {
  const { args, named } = node;
  const columns = list(args[0] ?? named.columns ?? named.headers);
  const rows = list(args[1] ?? named.rows).map(list);
  return <ResponsiveTable columns={columns} rows={rows} colors={context.colors}
    renderCell={(value, index) => renderValue(value, context, index)} />;
}

export function ResponsiveTable({ columns, rows, colors, renderCell }: {
  columns: GenUiValue[];
  rows: GenUiValue[][];
  colors: Colors;
  renderCell: (value: GenUiValue, index: number, row: string | number) => ReactNode;
}) {
  const [viewportWidth, setViewportWidth] = useState(0);
  const measurements = useMemo(() => measureGenUiTable(columns, rows), [columns, rows]);
  const table = sizeGenUiTable(measurements, viewportWidth);
  if (!table.widths.length) return null;

  const renderRow = (cells: GenUiValue[], key: string | number, header = false) => (
    <View
      key={key}
      style={[styles.tableRow, { borderColor: colors.border, backgroundColor: header ? colors.surface2 : colors.surface0 }]}
    >
      {cells.map((value, index) => {
        return (
          <View
            key={index}
            testID="genui-table-cell"
            style={[
              styles.cell,
              { width: table.widths[index], borderColor: colors.border, borderRightWidth: index < table.widths.length - 1 ? StyleSheet.hairlineWidth : 0 },
            ]}
          >
            {header && !isNode(value)
              ? <Text style={[styles.heading, { color: colors.foreground }]}>{display(value)}</Text>
              : renderCell(value, index, key)}
          </View>
        );
      })}
    </View>
  );
  return (
    <View style={[styles.table, { borderColor: colors.border }]}>
      <ScrollView
        horizontal
        testID="genui-table"
        onLayout={(event) => setViewportWidth(event.nativeEvent.layout.width)}
        scrollEnabled={table.overflows}
        showsHorizontalScrollIndicator={table.overflows}
        contentContainerStyle={styles.tableContent}
      >
        <View testID="genui-table-inner" style={{ width: table.width }}>
          {columns.length > 0 && renderRow(columns, "columns", true)}
          {rows.map((row, index) => renderRow(row, index))}
        </View>
      </ScrollView>
    </View>
  );
}

function orderedFields(values: Record<string, GenUiValue>, order: ReadonlyMap<string, number>) {
  const entries = Object.entries(values);
  if (order.size === 0) return entries;
  return entries
    .filter(([name]) => order.has(name))
    .sort(([a], [b]) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
}

function renderNode(node: GenUiNode, context: RenderContext): ReactNode {
  const { name, args, named } = node;
  const { colors } = context;
  const text = (value: unknown, muted = false) => (
    <Text selectable style={{ color: muted ? colors.foregroundMuted : colors.foreground }}>{display(value)}</Text>
  );
  const heading = (value: unknown) => !!display(value) && (
    <Text style={[styles.heading, { color: colors.foreground }]}>{display(value)}</Text>
  );
  const bordered = { borderColor: colors.border, backgroundColor: colors.surface1 };
  if (inputNames.has(name)) return renderInput(node, context);
  switch (name) {
    case "Card":
      return (
        <View style={[styles.card, bordered]}>
          {heading(args[0] ?? named.title)}
          {renderChildren(args[1] ?? named.children, context)}
        </View>
      );
    case "Stack":
    case "Row":
    case "Grid": {
      const children = renderChildren(args[0] ?? named.children, context);
      if (name === "Stack") return <View style={styles.stack}>{children}</View>;
      const count = name === "Grid" ? Math.max(1, Math.min(4, number(named.columns ?? args[1], 2))) : children.length;
      const basis = Math.max(120, Math.floor(480 / Math.max(1, count)) - 12);
      return (
        <View style={styles.wrap}>
          {children.map((child, index) => (
            <View key={index} style={{ flexGrow: 1, flexBasis: basis }}>{child}</View>
          ))}
        </View>
      );
    }
    case "Divider":
      return <View style={[styles.divider, { backgroundColor: colors.border }]} />;
    case "Text": {
      const tone = named.tone ?? options(args[1]).tone ?? args[1];
      return <Text selectable style={{ color: tone == null ? colors.foreground : toneColor(colors, tone) }}>{linkedText(display(args[0] ?? named.text), colors)}</Text>;
    }
    case "Callout":
      return (
        <View style={[styles.callout, { backgroundColor: colors.surface0, borderColor: toneColor(colors, named.tone ?? options(args[1]).tone ?? args[1]) }]}>
          {heading(named.title ?? options(args[1]).title ?? args[2])}
          {text(args[0] ?? named.text)}
        </View>
      );
    case "Badge":
      return (
        <View style={[styles.badge, { backgroundColor: colors.surface2 }]}>
          <Text
            accessibilityLabel={display(args[0] ?? named.label)}
            numberOfLines={1}
            style={[styles.label, { color: toneColor(colors, named.tone ?? options(args[1]).tone ?? args[1]) }]}
          >{display(args[0] ?? named.label)}</Text>
        </View>
      );
    case "Chart":
      return <GenUiChart node={node} colors={colors} />;
    case "Other":
      return <OtherReply colors={colors} enabled={context.canSend && !context.busy} send={context.send}
        placeholder={display(named.placeholder ?? args[1] ?? args[0] ?? named.label) || "其他问题…"} />;
    case "Metric": {
      const tone = named.tone ?? args[3];
      return (
        <View style={styles.stack}>
          {text(args[0] ?? named.label, true)}
          <Text selectable style={[styles.metric, { color: tone && tone !== "neutral" ? toneColor(colors, tone) : colors.foreground }]}>{display(args[1] ?? named.value)}</Text>
          {!!display(named.note ?? args[2]) && text(named.note ?? args[2], true)}
        </View>
      );
    }
    case "Table":
      return <GenUiTable node={node} context={context} />;
    case "List":
    case "Steps": {
      const entries = list(args[0] ?? named.items);
      return (
        <View style={styles.stack} testID={name === "Steps" ? "genui-steps" : undefined}>
          {entries.map((value, index) => {
            const entry = record(value);
            const status = name === "Steps" ? display(entry.status) : "";
            const marker = status === "done" ? "✓" : status === "blocked" ? "!" : name === "Steps" ? `${index + 1}.` : "•";
            const tint = status === "done" ? colors.statusSuccess : status === "blocked" ? colors.statusDanger : colors.foregroundMuted;
            return (
              <View key={index} style={styles.listRow}>
                <Text style={{ color: tint }}>{marker}</Text>
                <View style={styles.listBody}>
                  {heading(entry.title ?? value)}
                  {!!display(entry.detail) && text(entry.detail, true)}
                </View>
                {!!display(entry.value) && text(entry.value, true)}
              </View>
            );
          })}
        </View>
      );
    }
    case "Kv":
    case "KeyValue": {
      const data = args[0] ?? named.pairs;
      const entries = Array.isArray(data) ? data.map(list) : Object.entries(record(data));
      return (
        <View style={styles.stack}>
          {entries.map(([label, value], index) => (
            <View key={index} style={styles.listRow}>
              <View style={styles.listBody}>{text(label, true)}</View>
              {renderValue(value, context)}
            </View>
          ))}
        </View>
      );
    }
    case "Section":
      return (
        <View style={styles.stack} testID="genui-section">
          {heading(args[0] ?? named.title)}
          {renderChildren(args[1] ?? named.children, context)}
        </View>
      );
    case "Tree": {
      const values = list(args[0] ?? named.items);
      return (
        <View style={summaryStyles.tree} testID="genui-tree">
          {values.map((value, index) => <TreeNode key={index} value={value} context={context} depth={0} />)}
        </View>
      );
    }
    case "Alert": {
      const payload = options(args[0]);
      const config = options(args[1]);
      const toneNames = new Set(["neutral", "good", "warn", "bad", "info", "success", "warning", "error", "danger"]);
      const secondIsTone = toneNames.has(display(args[1]));
      const title = named.title ?? payload.title ?? config.title ?? (
        secondIsTone ? args[2] : typeof args[1] === "string" ? args[0] : undefined
      );
      const detail = named.text ?? named.message ?? payload.text ?? payload.message ?? payload.detail ?? (
        !secondIsTone && typeof args[1] === "string" ? args[1] : args[0]
      );
      const tone = named.tone ?? payload.tone ?? config.tone ?? (secondIsTone ? args[1] : args[2]) ?? "info";
      return (
        <View
          accessibilityRole="alert"
          testID="genui-alert"
          style={[styles.callout, { backgroundColor: colors.surface0, borderColor: toneColor(colors, summaryTone(tone)) }]}
        >
          {heading(title)}
          {!!display(detail) && text(detail)}
        </View>
      );
    }
    case "Findings":
    case "Plan":
    case "Status":
    case "Timeline": {
      const rows = list(args[0] ?? named.items ?? named.entries);
      return (
        <View style={styles.stack} testID={`genui-${name.toLowerCase()}`}>
          {heading(named.title ?? (name === "Findings" ? args[1] : undefined))}
          {rows.map((row, index) => {
            const entry = record(row);
            const badge = entry.badge ?? (name === "Findings" ? entry.severity : entry.status);
            const tone = entry.tone ?? entry.severity ?? entry.risk ?? entry.status;
            const location = display(entry.file);
            const line = display(entry.line);
            const details = name === "Findings"
              ? [location && (line ? `${location}:${line}` : location), entry.fix && `Fix: ${display(entry.fix)}`, entry.status]
              : name === "Plan"
                ? [entry.files, entry.risk && `Risk: ${display(entry.risk)}`, entry.estimate && `Estimate: ${display(entry.estimate)}`]
                : name === "Status" ? [entry.owner, entry.due && `Due: ${display(entry.due)}`] : [entry.time];
            const meta = details.map(display).filter(Boolean).join(" · ");
            return (
              <SummaryEntry
                key={index}
                title={entry.title ?? entry.name ?? row}
                detail={entry.detail ?? entry.note ?? entry.description}
                badge={badge}
                marker={name === "Plan" ? `${index + 1}.` : name === "Timeline" ? "●" : undefined}
                tone={tone}
                context={context}
              >
                {!!meta && <Text selectable style={[summaryStyles.small, { color: colors.foregroundMuted }]}>{meta}</Text>}
                {name === "Status" && typeof entry.progress === "number" && (
                  <ProgressBar value={entry.progress} tone={tone} context={context} />
                )}
              </SummaryEntry>
            );
          })}
        </View>
      );
    }
    case "Decision": {
      const choices = list(args[0] ?? named.options);
      const criteria = list(args[1] ?? named.criteria)
        .map((criterion) => display(record(criterion).name ?? record(criterion).label ?? criterion));
      const order = new Map(criteria.map((label, index) => [label, index]));
      return (
        <View style={styles.stack} testID="genui-decision">
          {heading(named.title)}
          {choices.map((choice, index) => {
            const entry = record(choice);
            const scores = Array.isArray(entry.scores)
              ? entry.scores.slice(0, criteria.length).map((score, index) => [criteria[index], score] as const)
              : orderedFields(record(entry.scores), order);
            return (
              <View key={index} style={[summaryStyles.boardCard, { borderColor: colors.border, backgroundColor: colors.surface0 }]}>
                <SummaryEntry title={entry.name ?? entry.title ?? choice} detail={entry.detail} badge={entry.badge} context={context}>
                  {scores.map(([criterionLabel, score], criterionIndex) => {
                    return score == null ? null : <Text key={criterionIndex} selectable style={[summaryStyles.small, { color: colors.foregroundMuted }]}>{criterionLabel}: {display(score)}</Text>;
                  })}
                  {!!display(entry.pros) && text(`Pros: ${display(entry.pros)}`, true)}
                  {!!display(entry.cons) && text(`Cons: ${display(entry.cons)}`, true)}
                </SummaryEntry>
              </View>
            );
          })}
        </View>
      );
    }
    case "Progress": {
      const config = options(args[1]);
      const max = named.max ?? config.max ?? args[1];
      return (
        <ProgressBar
          value={number(args[0] ?? named.value, 0)}
          max={typeof max === "number" ? max : undefined}
          label={display(named.label ?? config.label ?? args[2] ?? (typeof args[1] === "string" ? args[1] : undefined))}
          tone={named.tone ?? config.tone ?? args[3]}
          context={context}
        />
      );
    }
    case "Board":
      return <BoardColumns items={list(args[0] ?? named.items)} columns={list(args[1] ?? named.columns)} context={context} />;
    case "Acceptance": {
      const criteria = list(args[0] ?? named.criteria);
      const columns = list(args[1] ?? named.columns).map(display);
      const order = new Map(columns.map((label, index) => [label, index]));
      return (
        <View style={styles.stack} testID="genui-acceptance">
          {heading(named.title)}
          {criteria.map((criterion, index) => {
            const entry = record(criterion);
            const cells = orderedFields(record(entry.cells), order);
            return (
              <SummaryEntry
                key={index}
                title={entry.name ?? entry.title ?? criterion}
                detail={entry.note}
                badge={entry.status}
                context={context}
              >
                {cells.map(([column, value]) => {
                  const cell = record(value);
                  const status = cell.status ?? value;
                  return (
                    <View key={column} style={summaryStyles.acceptanceCell}>
                      {text(column, true)}
                      <SummaryBadge value={status} context={context} />
                      {!!display(cell.note ?? cell.evidence) && text(cell.note ?? cell.evidence, true)}
                    </View>
                  );
                })}
              </SummaryEntry>
            );
          })}
        </View>
      );
    }
    case "Json": {
      const json = JSON.stringify(args[0] ?? named.value ?? null, null, 2);
      return (
        <View testID="genui-json">
          <DetailsBox title={display(named.label ?? args[1]) || "JSON"} initiallyOpen colors={colors}>
            <Text selectable style={[styles.monospace, { color: colors.foreground }]}>{json}</Text>
          </DetailsBox>
        </View>
      );
    }
    case "Details":
      return (
        <DetailsBox title={display(args[0] ?? named.title)} initiallyOpen={(named.open ?? args[2]) === true} colors={colors}>
          {renderChildren(args[1] ?? named.children, context)}
        </DetailsBox>
      );
    case "Tabs":
      return (
        <TabsBox
          labels={list(args[0] ?? named.labels).map(display)}
          panels={renderChildren(args[1] ?? named.children, context)}
          colors={colors}
        />
      );
    case "Code":
    case "Draft":
      return (
        <View style={[styles.card, bordered]}>
          {heading(named.title ?? (name === "Draft" ? args[1] : named.language ?? args[1]))}
          <Text selectable style={[name === "Code" && styles.monospace, { color: colors.foreground }]}>{display(args[0])}</Text>
        </View>
      );
    case "Snippet": {
      const path = display(args[0] ?? named.path);
      const start = display(args[1] ?? named.from);
      const end = display(args[2] ?? named.to);
      return (
        <Text selectable style={[styles.monospace, { color: colors.foregroundMuted }]}>
          {path}{start && `:${start}`}{end && `–${end}`}
        </Text>
      );
    }
    case "Form": {
      const children = args[0] ?? named.children;
      const fields = formFields(children);
      const title = display(named.submit ?? options(args[1]).submit ?? args[1]) || "Send answers";
      return (
        <View style={styles.stack} testID="genui-form">
          {renderChildren(children, context)}
          <View style={styles.wrap}>
            <ActionButton
              label={title}
              colors={colors}
              primary
              disabled={!context.canSend || context.busy || !fields.length}
              testID="genui-form-submit"
              onPress={() => context.send(fields.map(({ label, value }) => `${label}: ${formAnswer(value)}`).join("\n"))}
            />
          </View>
        </View>
      );
    }
    case "Button": {
      const label = display(args[0] ?? named.label);
      const positionOptions = options(args[1]);
      const isOptions = Object.keys(positionOptions).some((key) => ["action", "variant", "icon"].includes(key));
      const action = named.action ?? (isOptions ? positionOptions.action : args[1]);
      const variant = named.variant ?? options(args[2]).variant ?? positionOptions.variant ?? args[2];
      const reply = buttonReply(label, action);
      return (
        <View style={styles.wrap}>
          <ActionButton
            label={label}
            colors={colors}
            primary={variant === "primary"}
            disabled={!label.trim() || !reply.trim() || !context.canSend || context.busy}
            testID="genui-button"
            onPress={() => context.send(reply)}
          />
        </View>
      );
    }
    case "FollowUps":
      return (
        <View style={styles.wrap}>
          {list(args[0] ?? named.prompts).map(display).filter(Boolean).map((prompt, index) => (
            <ActionButton
              key={index}
              label={prompt}
              colors={colors}
              disabled={!context.canSend || context.busy}
              onPress={() => context.send(prompt)}
            />
          ))}
        </View>
      );
    default: {
      const detail = [...args.map(display), ...Object.entries(named).map(([key, v]) => key + "=" + display(v))]
        .filter(Boolean).join(" · ").slice(0, 96);
      return (
        <View testID="genui-unknown" style={[styles.callout, { borderColor: colors.border, backgroundColor: colors.surface2 }]}>
          <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {name} 暂不支持{detail ? " · " + detail : ""}
          </Text>
        </View>
      );
    }
  }
}

function GenUiContent({ source, theme, fallback, onSend }: InlineGenUiBlockProps) {
  const [overrides, setOverrides] = useState<Record<string, GenUiValue>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  const parsed = useMemo(() => parseGenUi(source), [source]);
  const result = useMemo(
    () => parsed.ok && Object.keys(overrides).length ? evaluateGenUi(parsed.program, overrides) : parsed,
    [overrides, parsed],
  );

  const send = async (message: string) => {
    if (!onSend || inFlight.current || !message.trim()) return false;
    inFlight.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await onSend(message);
      return true;
    } catch {
      setFailed(true);
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const context: RenderContext = {
    colors: theme.colors,
    canSend: Boolean(onSend),
    busy,
    set: (name, value) => setOverrides((current) => ({ ...current, [name]: value })),
    send,
  };

  if (!result.ok) {
    return fallback ?? (
      <Text selectable testID="genui-fallback" style={[styles.monospace, { color: theme.colors.foregroundMuted }]}>
        {source}
      </Text>
    );
  }
  return (
    <View style={styles.stack} testID="genui-block">
      {renderChildren(result.nodes, context)}
      {failed && (
        <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>Could not send the response.</Text>
      )}
    </View>
  );
}

export function InlineGenUiBlock(props: InlineGenUiBlockProps) {
  return <GenUiContent key={props.source} {...props} />;
}

const summaryStyles = StyleSheet.create({
  small: { fontSize: 12, lineHeight: 17 },
  chip: { alignSelf: "flex-start", borderRadius: 12, paddingHorizontal: 8, paddingVertical: 2 },
  entry: { flexDirection: "row", alignItems: "flex-start", minWidth: 0, gap: 8 },
  entryHeader: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 7 },
  entryTitle: { flex: 1, minWidth: 0 },
  marker: { minWidth: 18, fontSize: 12, lineHeight: 19 },
  content: { flex: 1, minWidth: 0, gap: 4 },
  tree: { gap: 3, minWidth: 0 },
  treeNode: { minWidth: 0, gap: 3 },
  treeHeader: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 7 },
  treeLabel: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "flex-start", gap: 5, paddingVertical: 3, borderRadius: 5 },
  treeChevron: { width: 14, textAlign: "center", fontSize: 13 },
  treeNote: { paddingLeft: 19, fontSize: 12, lineHeight: 17 },
  treeChildren: { minWidth: 0, gap: 3 },
  treeIndent: { marginLeft: 6, paddingLeft: 10, borderLeftWidth: StyleSheet.hairlineWidth },
  board: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: 8 },
  boardColumn: { flexGrow: 1, flexBasis: 150, minWidth: 0, gap: 8, padding: 8, borderWidth: 1, borderRadius: 8 },
  boardCard: { minWidth: 0, padding: 8, borderWidth: StyleSheet.hairlineWidth, borderRadius: 6 },
  acceptanceCell: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
});

const styles = StyleSheet.create({
  item: { minWidth: 0 },
  stack: { gap: 8, minWidth: 0 },
  card: { borderWidth: 1, borderRadius: 10, padding: 12, gap: 10, minWidth: 0 },
  wrap: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  heading: { fontSize: 14, fontWeight: "600" },
  label: { fontSize: 13, fontWeight: "500" },
  callout: { borderLeftWidth: 3, paddingHorizontal: 10, paddingVertical: 8, gap: 4 },
  badge: { alignSelf: "flex-start", maxWidth: "100%", borderRadius: 12, paddingHorizontal: 7, paddingVertical: 3 },
  metric: { fontSize: 22, fontWeight: "600" },
  divider: { height: 1, marginVertical: 3 },
  button: { borderWidth: 1, borderRadius: 7, paddingHorizontal: 11, paddingVertical: 6, minHeight: 32, justifyContent: "center" },
  buttonText: { fontSize: 13, fontWeight: "500" },
  input: { borderWidth: 1, borderRadius: 7, paddingHorizontal: 9, paddingVertical: 6, minHeight: 34 },
  multiline: { minHeight: 72, textAlignVertical: "top" },
  option: { gap: 4, alignSelf: "flex-start" },
  toggleRow: { flexDirection: "row", gap: 8, alignItems: "center" },
  numberControls: { flexDirection: "row", alignItems: "center", gap: 8 },
  numberValue: { fontVariant: ["tabular-nums"], minWidth: 18, textAlign: "center" },
  sliderTarget: { minWidth: 60, flex: 1, minHeight: 32, justifyContent: "center" },
  track: { height: 5, borderRadius: 3, overflow: "hidden" },
  trackFill: { height: "100%", borderRadius: 3 },
  disclosure: { paddingVertical: 4 },
  table: { width: "100%", minWidth: 0, borderWidth: 1, borderRadius: 7, overflow: "hidden" },
  tableContent: { flexGrow: 1 },
  tableRow: { flexDirection: "row", borderBottomWidth: StyleSheet.hairlineWidth },
  cell: { flexShrink: 0, minHeight: 34, paddingHorizontal: 10, paddingVertical: 7, justifyContent: "center" },
  listRow: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  listBody: { flex: 1, gap: 3 },
  monospace: { fontFamily: "monospace", fontSize: 12, lineHeight: 18 },
});
