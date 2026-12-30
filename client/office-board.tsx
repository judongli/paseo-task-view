import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Image,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  useColorScheme,
  type GestureResponderEvent,
} from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { OfficeAction } from "../shared/office";
import { parseInlineMarkdown, type InlineToken } from "./memo-markdown";
import {
  boardBlocks,
  boardCue,
  interruptBoard,
  narrationInset,
  tableTarget,
  phraseBox,
  figureTarget,
  type Box,
  diagram,
  hasNewExplanation,
  inlineText,
  locate,
  reference,
  safeRaster,
  isMediaUri,
  blockRef,
  innerBox,
  spotAt,
  unit,
  type BoardBlock,
  type Point,
} from "./office-board-logic";

import { OfficeCallout, OfficeCursor } from "./office-board-cursor";
import {
  CompareToggle, CompareView, MediaFailed, Shimmer, Spotlight, useRaster, type CompareMode,
} from "./office-media-figure";
import { HtmlBlock } from "./office-html-block";
import { VideoBlock } from "./office-video-block";
import { DiffBlock } from "./office-diff-block";

type Props = {
  narration?: { text: string; content: React.ReactNode };
  leaderName?: string;
  stepId?: string;
  presenting?: boolean;
  playing?: boolean;
  onPause?: () => void;
  action: OfficeAction;
  onReference: (value: string) => void;
  onClose: () => void;
  theme?: PluginTheme;
};
export type Colors = Pick<
  PluginTheme["colors"],
  | "surface0"
  | "surface1"
  | "surface2"
  | "foreground"
  | "foregroundMuted"
  | "border"
  | "accent"
  | "accentForeground"
>;
const light: Colors = {
  surface0: "#fcfcfa",
  surface1: "#f4f5f3",
  surface2: "#e8eeed",
  foreground: "#202929",
  foregroundMuted: "#526466",
  border: "#dce3e1",
  accent: "#006c64",
  accentForeground: "#ffffff",
};
const dark: Colors = {
  surface0: "#171b1e",
  surface1: "#20272a",
  surface2: "#2b3639",
  foreground: "#eff4f3",
  foregroundMuted: "#afbfbd",
  border: "#374346",
  accent: "#79dfce",
  accentForeground: "#102925",
};
// Paseo exposes the board background, but no explicit dark-mode flag.
function cursorIsDark(surface: string | undefined, systemDark: boolean) {
  const hex = surface?.trim().match(/^#([a-f\d]{3}|[a-f\d]{6})$/i)?.[1];
  if (!hex) return systemDark;
  const rgb = parseInt(hex.length === 3 ? hex.replace(/./g, "$&$&") : hex, 16);
  return 0.299 * (rgb >> 16) + 0.587 * ((rgb >> 8) & 255) + 0.114 * (rgb & 255) < 128;
}

const mono = Platform.OS === "ios" ? "Menlo" : "monospace";

function Button({
  c,
  label,
  press,
  active = false,
}: {
  c: Colors;
  label: string;
  press: () => void;
  active?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={press}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 8,
        backgroundColor: active ? c.accent : pressed ? c.surface2 : c.surface1,
        opacity: pressed ? 0.75 : 1,
      })}
    >
      <Text
        style={{
          color: active ? c.accentForeground : c.foreground,
          fontSize: 13,
          fontWeight: "600",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function inline(tokens: InlineToken[], c: Colors): React.ReactNode {
  return tokens.map((t, i) => (
    <Text
      key={i}
      style={
        t.type === "code"
          ? { fontFamily: mono, backgroundColor: c.surface2 }
          : t.type === "bold"
          ? { fontWeight: "700" }
          : t.type === "italic"
          ? { fontStyle: "italic" }
          : t.type === "strike"
          ? { textDecorationLine: "line-through" }
          : undefined
      }
    >
      {"children" in t && t.children ? inline(t.children, c) : t.type === "link" ? t.label : t.text}
    </Text>
  ));
}

function prose(
  text: string,
  anchor: string | undefined,
  c: Colors,
  code = false,
  phrase?: React.RefObject<Text | null>
) {
  const rendered = code ? text : inlineText(parseInlineMarkdown(text));
  const needle = anchor && (code ? anchor : inlineText(parseInlineMarkdown(anchor)));
  const at = needle ? rendered.indexOf(needle) : -1;
  if (!needle || at < 0) return code ? text : inline(parseInlineMarkdown(text), c);
  return (
    <>
      {rendered.slice(0, at)}
      <Text ref={phrase} testID="office-board-phrase" style={{ fontWeight: "700" }}>
        {needle}
      </Text>
      {rendered.slice(at + needle.length)}
    </>
  );
}

function BoardTable({
  rows,
  width,
  c,
  anchor,
  pause,
  held,
  report,
  targetRef,
}: {
  targetRef: React.RefObject<Text | null>;
  rows: string[][];
  width: number;
  c: Colors;
  anchor?: string;
  pause: () => void;
  held: boolean;
  report?: (box: Box) => void;
}) {
  const scroll = useRef<ScrollView>(null);
  const targetCell = useMemo(() => tableTarget(rows, anchor), [rows, anchor]);

  const layouts = useRef(new Map<number, Box>());
  const offset = useRef(0);
  const [visible, setVisible] = useState(0);
  function update() {
    if (!targetCell || !visible) return;
    const row = layouts.current.get(targetCell.row);
    if (!row) return;
    const x = 1 + targetCell.col * width - offset.current;
    const start = Math.max(0, x);
    report?.({
      x: start,
      y: row.y + 1,
      width: Math.max(0, Math.min(x + width, visible) - start),
      height: row.height,
    });
  }
  function reveal() {
    if (!targetCell || !visible || held) return;
    scroll.current?.scrollTo({
      x: Math.max(0, 1 + targetCell.col * width - (visible - width) / 2),
      animated: false,
    });
  }
  useEffect(() => {
    reveal();
    update();
  }, [rows, width, anchor, held, visible]);
  return (
    <ScrollView
      horizontal
      testID="office-board-table"
      onLayout={(e) => setVisible(e.nativeEvent.layout.width)}
      scrollEventThrottle={16}
      onScroll={(e) => {
        offset.current = e.nativeEvent.contentOffset.x;
        update();
      }}
      ref={scroll}
      onContentSizeChange={reveal}
      style={{ flex: 1 }}
      onScrollBeginDrag={pause}
    >
      <View
        style={{
          borderColor: c.border,
          borderWidth: 1,
          borderRadius: 7,
          overflow: "hidden",
        }}
      >
        {rows.map((row, r) => (
          <View
            key={r}
            onLayout={(e) => {
              layouts.current.set(r, e.nativeEvent.layout);
              if (targetCell?.row === r) update();
            }}
            style={{
              // Keep both the arrow and the badge out of the preceding row.
              marginTop: targetCell?.row === r ? 34 : 0,
              flexDirection: "row",
              backgroundColor: r === 0 ? c.surface2 : r % 2 ? c.surface0 : c.surface1,
            }}
          >
            {row.map((cell, j) => (
              <Text
                selectable
                key={j}
                ref={r === targetCell?.row && j === targetCell.col ? targetRef : undefined}
                testID={`office-cell-${r}-${j}`}
                style={{
                  width,
                  padding: 9,
                  color: c.foreground,
                  lineHeight: 21,
                  fontSize: 14,
                  fontWeight: r ? "400" : "700",
                }}
              >
                {prose(cell, anchor, c)}
              </Text>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function Figure({
  block,
  blocks,
  c,
  mark,
  pick,
  report,
  figureRef,
  spot,
}: {
  figureRef?: React.RefObject<View | null>;
  block: BoardBlock;
  blocks: BoardBlock[];
  c: Colors;
  mark?: Point;
  spot?: { at: Point; mark?: OfficeAction["mark"] };
  report?: (box: Box) => void;
  pick: (p: Point, label: string, index: number) => void;
}) {
  const uri = block.uri ?? "";
  const nodes = diagram(uri, blocks);
  const toc = uri === "office:toc";
  const [ratio, setRatio] = useState<number>();
  const [failed, setFailed] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const media = isMediaUri(uri);
  const raster = useRaster(uri);
  const [mode, setMode] = useState<CompareMode>("side");
  const valid = nodes.length > 0 || media || (safeRaster(uri) && !failed);
  useEffect(() => {
    if (!raster.src || block.shots) return;
    let live = true;
    Image.getSize(
      raster.src,
      (width, height) => {
        if (!live) return;
        if (width > 0 && height > 0 && width * height <= 24000000 && height <= 12 * width) {
          setRatio(width / height);
        } else setFailed(true);
      },
      () => {
        if (live) setFailed(true);
      }
    );
    return () => {
      live = false;
    };
  }, [raster.src]);
  function tap(event: GestureResponderEvent) {
    if (!size.width || !size.height) return;
    const e = event.nativeEvent;
    // RN Web's mouse press may only carry offset coordinates.
    const mouse = e as typeof e & { offsetX?: number; offsetY?: number };
    let x = unit((e.locationX ?? mouse.offsetX ?? 0) / size.width);
    const y = unit((e.locationY ?? mouse.offsetY ?? 0) / size.height);
    const shots = block.shots;
    const shot = shots && shots[Math.min(shots.length - 1, Math.floor(x * shots.length))];
    if (shots && shot && (mode === "side" || shots.length > 2)) x = unit(x * shots.length - shots.indexOf(shot));
    const i = Math.min(nodes.length - 1, Math.floor(y * nodes.length));
    const node = nodes[i];
    const label = node
      ? [
          toc ? (x < 0.45 ? "目录栏" : "正文区") : "流程",
          `第 ${i + 1} 项`,
          node.label,
          nodes[i - 1] && `上一步 ${nodes[i - 1].label}`,
          nodes[i + 1] && `下一步 ${nodes[i + 1].label}`,
        ]
          .filter(Boolean)
          .join(" · ")
      : `${shot ? `「${shot.alt}」` : ""}${y < 0.33 ? "上" : y > 0.66 ? "下" : "中"}部偏${x < 0.33 ? "左" : x > 0.66 ? "右" : "中"}`;
    pick({ x, y }, label, node?.index ?? -1);
  }
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ flex: 1, fontSize: 12, color: c.foregroundMuted }}>
          {block.text} {valid ? "  ·  点图引用" : "  ·  图片不可用"}
        </Text>
        {block.shots && <CompareToggle mode={mode} set={setMode} c={c} locked={!!spot} />}
      </View>
      {valid && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={block.text}
          onPress={tap}
          testID="office-board-figure"
          ref={figureRef}
          onLayout={(e) => {
            setSize(e.nativeEvent.layout);
            report?.(e.nativeEvent.layout);
          }}
          style={{
            backgroundColor: c.surface1,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: c.border,
          }}
        >
          <View pointerEvents={block.shots ? "box-none" : "none"}>
            {nodes.length ? (
              nodes.map(({ label, index }, i) => {
                const next = blocks[index + 1];
                const preview =
                  index < 0
                    ? ["显示章节列表", "高亮当前章节", "滚动至目标位置", "保留阅读进度"][i]
                    : next && next.kind !== "image" && next.kind !== "heading"
                    ? next.text
                    : label;
                const current = mark && Math.min(nodes.length - 1, Math.floor(mark.y * nodes.length)) === i;
                return (
                  <View
                    key={i}
                    testID={`office-node-${i}`}
                    style={{
                      height: 56,
                      flexDirection: "row",
                      alignItems: "center",
                      backgroundColor: current ? c.surface2 : undefined,
                      borderRadius: 9,
                    }}
                  >
                    <View
                      style={{
                        width: toc ? "45%" : "100%",
                        paddingHorizontal: 10,
                        gap: 6,
                        flexDirection: "row",
                        alignItems: "center",
                      }}
                    >
                      <Text
                        style={{
                          color: c.foregroundMuted,
                          fontSize: 12,
                          fontFamily: mono,
                        }}
                      >
                        {toc ? String(i + 1).padStart(2, "0") : i ? "↓" : "●"}
                      </Text>
                      <Text
                        numberOfLines={2}
                        style={{
                          flex: 1,
                          fontSize: 13,
                          color: c.foreground,
                          fontWeight: "600",
                        }}
                      >
                        {label}
                      </Text>
                    </View>
                    {toc && (
                      <View
                        style={{
                          flex: 1,
                          borderLeftWidth: 1,
                          borderColor: c.border,
                          paddingHorizontal: 10,
                          gap: 5,
                        }}
                      >
                        <Text numberOfLines={1} style={{ fontSize: 12, color: c.foregroundMuted }}>
                          {preview}
                        </Text>
                        <View
                          style={{
                            height: 3,
                            width: i % 2 ? "64%" : "85%",
                            backgroundColor: c.border,
                            borderRadius: 2,
                          }}
                        />
                      </View>
                    )}
                  </View>
                );
              })
            ) : block.shots ? (
              <CompareView shots={block.shots} mode={spot ? "side" : mode} c={c} />
            ) : media && (raster.state === "failed" || failed) ? (
              <MediaFailed c={c} alt={block.text} />
            ) : !raster.src ? (
              <Shimmer c={c} ratio={ratio} />
            ) : (
              <Image
                source={{ uri: raster.src }}
                resizeMode="contain"
                style={{
                  width: "100%",
                  aspectRatio: ratio ?? 1.8,
                  borderRadius: 9,
                }}
                onError={() => setFailed(true)}
              />
            )}
          </View>
          {spot && <Spotlight at={spot.at} mark={spot.mark} />}
          {mark && (
            <View
              pointerEvents="none"
              style={{
                position: "absolute",
                left: `${mark.x * 100}%`,
                top: `${mark.y * 100}%`,
                marginLeft: -9,
                marginTop: -9,
                width: 18,
                height: 18,
                borderRadius: 9,
                borderWidth: 3,
                borderColor: c.accent,
                backgroundColor: c.surface0,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <View
                style={{
                  backgroundColor: c.accent,
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                }}
              />
              <Text
                style={{
                  position: "absolute",
                  left: mark.x > 0.5 ? -20 : 14,
                  top: mark.y > 0.5 ? -20 : 6,
                  color: c.accent,
                  fontSize: 20,
                  fontWeight: "800",
                }}
              >
                {mark.y > 0.5 ? (mark.x > 0.5 ? "↘" : "↙") : mark.x > 0.5 ? "↗" : "↖"}
              </Text>
            </View>
          )}
        </Pressable>
      )}
    </>
  );
}

type SelectionHost = {
  contains?: (node: unknown) => boolean;
  ownerDocument?: {
    getSelection?: () => {
      anchorNode: unknown;
      focusNode: unknown;
      toString: () => string;
    } | null;
  };
};

type WebHost = {
  getBoundingClientRect?: () => { left: number; top: number };
  getClientRects?: () => ArrayLike<{
    left: number;
    top: number;
    width: number;
    height: number;
  }>;
  addEventListener?: (type: string, listener: (e: { key?: string }) => void, capture: boolean) => void;
  removeEventListener?: (type: string, listener: (e: { key?: string }) => void, capture: boolean) => void;
};

function videoCue(action: OfficeAction, token: string) {
  const ref = blockRef(action.anchor);
  return ref?.from === undefined ? undefined : { from: ref.from, to: ref.to, label: action.label, token };
}

export function OfficeBoard({
  action,
  onReference,
  onClose,
  theme,
  narration,
  leaderName,
  stepId,
  presenting = false,
  playing = false,
  onPause,
}: Props) {
  const scheme = useColorScheme();
  const c = theme?.colors ?? (scheme === "dark" ? dark : light);
  const [held, setHeld] = useState<OfficeAction>();
  const shown = presenting ? action : held ?? action;
  const pending = hasNewExplanation(held, action);
  const [selection, setSelection] = useState<{
    index: number;
    text: string;
    edit?: boolean;
  }>();
  const [pin, setPin] = useState<{ index: number; point: Point }>();
  const markdown = shown.markdown ?? "";
  const blocks = useMemo(() => boardBlocks(markdown), [markdown]);
  const target = useMemo(() => locate(blocks, shown.anchor), [blocks, shown.anchor]);
  const title = shown.title || "讲解板";
  const scroll = useRef<ScrollView>(null);
  const body = useRef<View>(null);
  const phrase = useRef<Text>(null);
  const figureRef = useRef<View>(null);
  const targetRow = useRef<View>(null);
  const positions = useMemo(() => new Map<number, Box>(), [blocks]);
  const figures = useMemo(() => new Map<number, Box>(), [blocks]);
  const demoRects = useMemo(() => new Map<number, Box>(), [blocks]);
  const lines = useMemo(() => new Map<number, (Box & { text: string })[]>(), [blocks]);
  const viewport = useRef({
    height: 0,
    width: 0,
    content: 0,
    offset: 0,
    goal: -1,
  });
  const [size, setSize] = useState({ width: 0, height: 0 });
  const callout = useRef<{ scrollTo: (offset: number) => void }>(null);
  const [compact, setCompact] = useState(true);
  const spacing = compact ? 10 : 18;
  const cue = boardCue(shown, stepId);
  const cellBox = useMemo<{ current?: Box }>(() => ({}), [blocks, shown.anchor]);
  const [destination, setDestination] = useState<{
    box: Box;
    lane: number;
    width: number;
    cue: string;
  }>();
  const [interrupted, setInterrupted] = useState<string>();
  const stopped = useRef(false);
  const following = useRef(false);
  function stopFollowing() {
    if (!following.current) return;
    following.current = false;
    const v = viewport.current;
    // A pause can arrive during a smooth scroll. Stop at the current
    // position, never at the destination of the interrupted animation.
    if (v.goal >= 0 && Math.abs(v.goal - v.offset) > 2) {
      const host = scroll.current?.getScrollableNode?.() as { scrollTop?: number } | undefined;
      scroll.current?.scrollTo({ y: host?.scrollTop ?? v.offset, animated: false });
    }
    v.goal = -1;
  }
  function pause() {
    if (!interruptBoard(stopped, presenting ? onPause : undefined)) return;
    setInterrupted(cue);
    stopFollowing();
    if (!presenting) setHeld((old) => old ?? action);
  }
  function jump(index: number, at?: number) {
    const v = viewport.current;
    const box = positions.get(index);
    if (!v.height || !v.content || (!box && index >= 0)) return;
    const y = Math.min(
      Math.max(0, v.content - v.height),
      Math.max(0, (at ?? box?.y ?? 0) + spacing - v.height * 0.32)
    );
    if (at != null && Math.abs(v.goal - y) < 1) return;
    v.goal = y;
    if (Math.abs(y - v.offset) > 1) scroll.current?.scrollTo({ y, animated: true });
  }
  function follow() {
    const b = blocks[target],
      row = positions.get(target),
      v = viewport.current;
    if (!b || !row || !v.width) {
      if (!presenting && target < 0 && following.current) jump(-1, 0);
      return;
    }
    // RN Web may only report size changes when a sibling moves. Read
    // live rectangles in the same coordinate space as the cursor overlay.
    const parent = (body.current as WebHost | null)?.getBoundingClientRect?.();
    function bounds(node: WebHost | null) {
      const rect = node?.getClientRects?.()[0];
      if (parent && rect && rect.width)
        return {
          x: rect.left - parent.left,
          y: rect.top - parent.top,
          width: rect.width,
          height: rect.height,
        };
    }
    const blockBox = bounds(targetRow.current as WebHost | null) ?? row;
    const inTable = !!b.rows && !!tableTarget(b.rows, shown.anchor?.trim());
    const origin = { x: blockBox.x + 13, y: blockBox.y + (inTable || narration ? 8 : 38) };
    let box: Box = {
      ...origin,
      width: Math.max(1, row.width - 60),
      height: Math.max(1, row.height - (narration ? 16 : 46)),
    };
    if (b.kind === "image" || b.kind === "video" || b.kind === "html" || b.kind === "diff") {
      const fig = figures.get(target);
      const frame =
        bounds(figureRef.current as WebHost | null) ??
        (fig && { ...fig, x: blockBox.x + fig.x, y: blockBox.y + fig.y });
      if (frame) box = b.kind === "html" || b.kind === "diff" ? innerBox(frame, demoRects.get(target)) : figureTarget(b, blocks, shown, frame);
    } else if (b.rows) {
      const cell = cellBox.current;
      if (inTable && !cell) return;
      if (cell) box = { ...cell, x: origin.x + cell.x, y: origin.y + cell.y };
      const measured = bounds(phrase.current as WebHost | null);
      if (measured && (!cell || Math.abs(cell.width - measured.width) < 2)) box = measured;
    } else {
      const measured = bounds(phrase.current as WebHost | null);
      if (measured) box = measured;
      else {
        const plain = (s: string) => (b.kind === "code" ? s : inlineText(parseInlineMarkdown(s)));
        const line = phraseBox(lines.get(target) ?? [], plain(b.text), plain(shown.anchor?.trim() ?? ""));
        const pad = b.kind === "code" ? 12 : 0;
        if (line)
          box = {
            ...line,
            x: origin.x + line.x + pad,
            y: origin.y + line.y + pad,
          };
      }
    }
    const next = { box, lane: inTable ? box.y : origin.y, width: v.width, cue };
    setDestination((old) =>
      old?.cue === cue &&
      old.width === v.width &&
      old.lane === next.lane &&
      old.box.x === box.x &&
      old.box.y === box.y &&
      old.box.width === box.width &&
      old.box.height === box.height
        ? old
        : next
    );
    if (following.current) jump(target, box.y);
  }
  const previous = useRef({ cue, playing });
  useEffect(() => {
    const old = previous.current;
    previous.current = { cue, playing };
    if (presenting && held) setHeld(undefined);
    if (!presenting && held) return;
    if (presenting && old.playing && !playing && old.cue === cue) {
      setInterrupted(cue);
      stopFollowing();
      return;
    }
    stopped.current = false;
    setInterrupted(undefined);
    if (presenting && target < 0) stopFollowing();
    following.current = !presenting || target >= 0;
    viewport.current.goal = -1;
    setPin(undefined);
    setSelection(undefined);
    follow();
  }, [cue, presenting, held, playing]);
  const pauseRef = useRef(pause);
  pauseRef.current = pause;
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const host = (scroll.current?.getScrollableNode?.() ?? scroll.current) as WebHost | null;
    const interrupt = () => pauseRef.current();
    const key = (e: { key?: string }) => {
      if (["ArrowDown", "ArrowUp", "PageUp", "PageDown", "Home", "End", " "].includes(e.key ?? ""))
        interrupt();
    };
    host?.addEventListener?.("pointerdown", interrupt, true);
    host?.addEventListener?.("wheel", interrupt, true);
    host?.addEventListener?.("keydown", key, true);
    return () => {
      host?.removeEventListener?.("pointerdown", interrupt, true);
      host?.removeEventListener?.("wheel", interrupt, true);
      host?.removeEventListener?.("keydown", key, true);
    };
  }, [markdown, action.kind === "hide"]);
  function capture(index: number) {
    const host = body.current as SelectionHost | null;
    const range = host?.ownerDocument?.getSelection?.();
    if (!range || !host?.contains?.(range.anchorNode) || !host.contains(range.focusNode)) return;
    const text = range.toString().trim();
    if (text) {
      pause();
      setSelection({ index, text });
    }
  }
  if (action.kind === "hide") return null;
  const focusBox = target >= 0 && !pin && destination?.cue === cue &&
    (destination.box.width > 0 || destination.box.height === 0) ? destination.box : undefined;
  const inset = narration ? narrationInset(size.height, focusBox) : 0;
  const editing = selection?.edit ? blocks[selection.index] : undefined;
  const original = editing?.text ?? "";
  return (
    <View
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        backgroundColor: c.surface0,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 14,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          padding: spacing,
          gap: 8,
          flexDirection: "row",
          alignItems: "center",
          borderBottomWidth: 1,
          borderColor: c.border,
        }}
      >
        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            color: c.foreground,
            fontWeight: "700",
            fontSize: 16,
          }}
        >
          {title}
        </Text>
        {!presenting && (
          <Button
            c={c}
            label={pending ? "有新讲解 · 点击跟随" : held ? "恢复跟随" : "暂停跟随"}
            active={pending}
            press={() => {
              if (held) {
                setSelection(undefined);
                setPin(undefined);
                setHeld(undefined);
              } else pause();
            }}
          />
        )}
        <Button c={c} label="关闭" press={onClose} />
      </View>
      <View style={{ flex: 1, minHeight: 0, overflow: "hidden" }}
        onLayout={({ nativeEvent: { layout } }) => setSize({ width: layout.width, height: layout.height })}>
      <ScrollView
        ref={scroll}
        testID="office-board-scroll"
        style={{ flex: 1, marginTop: inset }}
        contentContainerStyle={{ paddingVertical: spacing }}
        scrollEventThrottle={16}
        onLayout={(e) => {
          const { width, height } = e.nativeEvent.layout;
          viewport.current.height = height;
          viewport.current.width = width;
          setCompact(width < 440);
          follow();
        }}
        onContentSizeChange={(_, height) => {
          viewport.current.content = height;
          follow();
        }}
        onScrollBeginDrag={pause}
        onScroll={(e) => {
          viewport.current.offset = e.nativeEvent.contentOffset.y;
          callout.current?.scrollTo(viewport.current.offset);
        }}
      >
        <View
          ref={body}
          key={markdown}
          onPointerDown={pause}
          onTouchStart={pause}
          style={{ paddingHorizontal: spacing }}
        >
          {blocks.map((b, i) => {
            const focus = i === target;
            const anchor = focus ? shown.anchor?.trim() : undefined;
            const mark = pin?.index === i ? pin.point : undefined;
            const heading = b.kind === "heading",
              code = b.kind === "code";
            const fontSize = heading ? (b.level === 1 ? 23 : b.level === 2 ? 19 : 16) : code ? 13 : 15;
            return (
              <View
                key={i}
                ref={focus ? targetRow : undefined}
                onLayout={(e) => {
                  positions.set(i, e.nativeEvent.layout);
                  if (i === target) follow();
                }}
                onPointerUp={() => {
                  if (Platform.OS === "web" && b.kind !== "image" && b.kind !== "video" && b.kind !== "html" && b.kind !== "diff") capture(i);
                }}
                style={{
                  paddingTop: focus && !narration && !(b.rows && tableTarget(b.rows, anchor)) ? 38 : 8,
                  paddingBottom: 8,
                  paddingHorizontal: 10,
                  gap: 6,
                  backgroundColor: focus ? c.surface1 : undefined,
                  borderLeftWidth: 3,
                  borderColor: focus ? c.accent : b.kind === "quote" ? c.border : "transparent",
                  borderRadius: 6,
                }}
              >
                {b.kind === "image" ? (
                  <Figure
                    block={b}
                    figureRef={focus ? figureRef : undefined}
                    blocks={blocks}
                    c={c}
                    mark={mark}
                    spot={focus && spotAt(b, shown) ? { at: spotAt(b, shown)!, mark: shown.mark } : undefined}
                    report={(box) => {
                      figures.set(i, box);
                      if (focus) follow();
                    }}
                    pick={(point, label, index) => {
                      pause();
                      setSelection(undefined);
                      setPin({ index: i, point });
                      onReference(reference(blocks, i, title, label, point));
                      if (index >= 0 && point.x < 0.45) jump(index);
                    }}
                  />
                ) : b.kind === "html" ? (
                  <HtmlBlock
                    block={b}
                    c={c}
                    theme={theme}
                    frameRef={focus ? figureRef : undefined}
                    selector={focus ? blockRef(shown.anchor)?.selector : undefined}
                    onRect={(rect) => {
                      if (rect) demoRects.set(i, rect);
                      else demoRects.delete(i);
                      if (focus) follow();
                    }}
                    report={(box) => {
                      figures.set(i, box);
                      if (focus) follow();
                    }}
                  />
                ) : b.kind === "diff" ? (
                  <DiffBlock
                    block={b}
                    c={c}
                    line={focus ? blockRef(shown.anchor)?.line : undefined}
                    old={focus ? blockRef(shown.anchor)?.old : undefined}
                    frameRef={focus ? figureRef : undefined}
                    onRect={(rect) => {
                      if (rect) demoRects.set(i, rect);
                      else demoRects.delete(i);
                      if (focus) follow();
                    }}
                    report={(box) => {
                      figures.set(i, box);
                      if (focus) follow();
                    }}
                  />
                ) : b.kind === "video" ? (
                  <VideoBlock
                    block={b}
                    c={c}
                    frameRef={focus ? figureRef : undefined}
                    cue={focus ? videoCue(shown, cue) : undefined}
                    report={(box) => {
                      figures.set(i, box);
                      if (focus) follow();
                    }}
                  />
                ) : b.kind === "divider" ? (
                  <View style={{ height: 1, backgroundColor: c.border }} />
                ) : (
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "flex-start",
                      gap: 6,
                    }}
                  >
                    {b.rows ? (
                      <BoardTable
                        rows={b.rows}
                        targetRef={phrase}
                        width={compact ? 116 : 154}
                        c={c}
                        anchor={anchor}
                        pause={pause}
                        held={presenting ? interrupted === cue : !!held}
                        report={
                          focus
                            ? (box) => {
                                cellBox.current = box;
                                follow();
                              }
                            : undefined
                        }
                      />
                    ) : (
                      <Text
                        selectable
                        onTextLayout={(e) => {
                          lines.set(i, e.nativeEvent.lines);
                          if (focus) follow();
                        }}
                        style={{
                          flex: 1,
                          fontSize,
                          lineHeight: fontSize + 10,
                          fontWeight: heading ? "700" : "400",
                          color: b.kind === "quote" ? c.foregroundMuted : c.foreground,
                          ...(code
                            ? {
                                fontFamily: mono,
                                backgroundColor: c.surface1,
                                borderRadius: 7,
                                padding: 12,
                              }
                            : {}),
                        }}
                      >
                        {prose(b.text, anchor, c, code, focus ? phrase : undefined)}
                      </Text>
                    )}
                    <Pressable
                      onPress={() => {
                        pause();
                        setSelection({ index: i, text: b.text, edit: true });
                      }}
                      hitSlop={5}
                      accessibilityRole="button"
                      accessibilityLabel="选文引用"
                    >
                      <Text
                        style={{
                          fontSize: 19,
                          color: c.foregroundMuted,
                          padding: 3,
                        }}
                      >
                        ❞
                      </Text>
                    </Pressable>
                  </View>
                )}
              </View>
            );
          })}
          <OfficeCursor
            narration={!!narration}
            destination={focusBox ? destination : undefined}
            name={leaderName?.trim() || "负责人"}
            mark={shown.mark}
            label={shown.label}
            cue={cue}
            dark={cursorIsDark(theme?.colors.surface0, scheme === "dark")}
          />
        </View>
      </ScrollView>
      {narration && (
        <OfficeCallout {...size} text={narration.text} target={focusBox} inset={inset}
          handle={callout} initialOffset={viewport.current.offset} spacing={spacing}>
          {narration.content}
        </OfficeCallout>
      )}
      </View>
      {(!narration || selection) && <View
        style={{
          borderTopWidth: 1,
          borderColor: c.border,
          padding: spacing,
          gap: 8,
        }}
      >
        {editing && (
          <TextInput
            key={selection?.index}
            multiline
            readOnly
            value={original}
            style={{
              height: 68,
              color: c.foreground,
              fontSize: 14,
              lineHeight: 21,
              padding: 8,
              backgroundColor: c.surface1,
              borderRadius: 6,
            }}
            onSelectionChange={(e) => {
              const { start, end } = e.nativeEvent.selection;
              setSelection(
                (prev) =>
                  prev && {
                    ...prev,
                    text: original.slice(start, end).trim() || original,
                  }
              );
            }}
          />
        )}
        {selection ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 12 }}>
              {selection.text}
            </Text>
            <Button c={c} label="取消" press={() => setSelection(undefined)} />
            <Button
              active
              c={c}
              label="引用追问"
              press={() => {
                onReference(reference(blocks, selection.index, title, selection.text));
                setSelection(undefined);
              }}
            />
          </View>
        ) : (
          <Text style={{ fontSize: 12, color: c.foregroundMuted }}>
            {!presenting && held
              ? "已暂停跟随 · 可自由翻阅"
              : shown.anchor && target < 0
              ? "未找到唯一讲解位置"
              : shown.label && !shown.anchor
              ? shown.label
              : "选中文字或点 ❞ 引用追问"}
          </Text>
        )}
      </View>}
    </View>
  );
}
