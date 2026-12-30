import React, { useEffect, useMemo, useState } from "react";
import { Platform, Text, View } from "react-native";
import { diffRowIndex, type BoardBlock, type Box } from "./office-board-logic";
import type { Colors } from "./office-board";

export const DIFF_ROW = 21;
const mono = Platform.OS === "web" ? "ui-monospace, SFMono-Regular, Menlo, monospace" : "Menlo";
const tint = {
  add: { row: "rgba(46,160,67,.15)", gutter: "rgba(46,160,67,.30)", sign: "#2ea043", mark: "+" },
  del: { row: "rgba(248,81,73,.14)", gutter: "rgba(248,81,73,.28)", sign: "#f85149", mark: "−" },
} as const;

export function diffFile(block: BoardBlock) {
  return block.diff?.find((r) => r.type === "file" && r.text.startsWith("+++ "))?.text.replace(/^\+\+\+ (?:b\/)?/, "");
}

export function DiffBlock({ block, c, line, old, onRect, frameRef, report }: {
  block: BoardBlock; c: Colors; line?: number; old?: boolean;
  onRect: (rect?: Box) => void; frameRef?: React.RefObject<View | null>; report?: (box: Box) => void;
}) {
  const all = block.diff ?? [];
  const rows = useMemo(() => all.filter((r) => r.type !== "file"), [all]);
  const [width, setWidth] = useState(0);
  const focus = useMemo(() => (line === undefined ? -1 : diffRowIndex(rows, line, !!old)), [rows, line, old]);
  const added = all.filter((r) => r.type === "add").length;
  const removed = all.filter((r) => r.type === "del").length;
  const digits = Math.max(2, ...rows.map((r) => String(Math.max(r.oldNo ?? 0, r.newNo ?? 0)).length));
  const gutter = digits * 8 + 14;
  const file = diffFile(block);
  // A line that isn't in the diff scrolls to the block only.
  useEffect(() => {
    onRect(focus >= 0 && width ? { x: 0, y: focus * DIFF_ROW, width, height: DIFF_ROW } : undefined);
  }, [focus, width]);
  return (
    <View testID="office-diff-block" style={{ borderRadius: 12, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface0, overflow: "hidden", boxShadow: "0 10px 28px -14px rgba(8,10,16,.4)" } as object}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: c.surface2 }}>
        <View style={{ paddingHorizontal: 9, paddingVertical: 1, borderRadius: 999, backgroundColor: c.surface0 }}>
          <Text style={{ fontSize: 11, fontWeight: "700", color: c.foregroundMuted }}>{block.text}</Text>
        </View>
        <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, color: c.foreground, fontFamily: mono }}>{file ?? "diff"}</Text>
        <Text style={{ fontSize: 12, fontWeight: "700", color: tint.add.sign, fontFamily: mono }}>+{added}</Text>
        <Text style={{ fontSize: 12, fontWeight: "700", color: tint.del.sign, fontFamily: mono }}>−{removed}</Text>
      </View>
      <View ref={frameRef} onLayout={(e) => { setWidth(e.nativeEvent.layout.width); report?.(e.nativeEvent.layout); }}>
        <View style={{ overflow: "hidden" }}>
          <View>
            {rows.map((r, i) => {
              const t = r.type === "add" || r.type === "del" ? tint[r.type] : undefined;
              const on = i === focus;
              return (
                <View
                  key={i}
                  testID={on ? "office-diff-focus" : undefined}
                  style={{
                    height: DIFF_ROW, flexDirection: "row", alignItems: "center",
                    backgroundColor: on ? "rgba(255,209,102,.30)" : r.type === "hunk" ? c.surface1 : t?.row,
                    borderLeftWidth: 3, borderLeftColor: on ? "#ffd166" : "transparent",
                    opacity: focus >= 0 && !on ? 0.5 : 1,
                  }}
                >
                  {r.type === "hunk" ? (
                    <Text numberOfLines={1} style={{ paddingLeft: 10, fontSize: 12, color: c.accent, fontFamily: mono }}>{r.text}</Text>
                  ) : (
                    <>
                      <View style={{ width: gutter, height: DIFF_ROW, backgroundColor: t?.gutter, justifyContent: "center" }}>
                        <Text style={{ textAlign: "right", paddingRight: 8, fontSize: 11, color: c.foregroundMuted, fontFamily: mono }}>{r.type === "del" ? r.oldNo : r.newNo}</Text>
                      </View>
                      <Text style={{ width: 16, textAlign: "center", fontSize: 12, fontWeight: "800", color: t?.sign ?? "transparent", fontFamily: mono }}>{t?.mark ?? " "}</Text>
                      <Text numberOfLines={1} style={{ flex: 1, fontSize: 12.5, color: c.foreground, fontFamily: mono, whiteSpace: "pre" } as object}>{r.text || " "}</Text>
                    </>
                  )}
                </View>
              );
            })}
          </View>
        </View>
      </View>
    </View>
  );
}
