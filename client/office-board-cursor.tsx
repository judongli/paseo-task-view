import React, { useEffect, useState } from "react";
import { Animated, Easing, Text, View } from "react-native";
import type { OfficeAction } from "../shared/office";
import { cursorPlacement, narrationPlacement, type Point, type Box } from "./office-board-logic";

type Destination = { box: Box; lane: number; width: number };
export function OfficeCursor({
  narration,
  destination,
  name,
  label,
  mark = "point",
  dark,
  cue,
}: {
  narration?: boolean;
  destination?: Destination;
  name: string;
  label?: string;
  mark?: OfficeAction["mark"];
  dark: boolean;
  cue: string;
}) {
  const [motion] = useState(() => new Animated.ValueXY({ x: 12, y: 0 }));
  const [badge] = useState(() => new Animated.ValueXY({ x: 36, y: 0 }));
  const [active, setActive] = useState("");
  const placement = destination && cursorPlacement(destination.box, destination.width, destination.lane);
  const { tip, arrowY, nameX, nameY } = placement ?? {};
  useEffect(() => {
    if (narration || tip == null || arrowY == null || nameX == null || nameY == null) return;
    const config = {
      duration: 390,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
      isInteraction: false,
    };
    const animation = Animated.parallel([
      Animated.timing(motion, { ...config, toValue: { x: tip, y: arrowY } }),
      Animated.timing(badge, { ...config, toValue: { x: nameX, y: nameY } }),
    ]);
    animation.start();
    return () => animation.stop();
  }, [narration, motion, badge, tip, arrowY, nameX, nameY]);
  useEffect(() => {
    if (narration || !label || !destination) return;
    setActive(cue);
    const timer = setTimeout(() => setActive(""), 3200);
    return () => clearTimeout(timer);
  }, [narration, cue, label, !!destination]);
  if (!destination || !placement) return null;
  const { box, width } = destination;
  const ink = narration ? "#00bfe8" : dark ? "#ffac79" : "#c13a0b";
  const paper = dark ? "#33160b" : "#ffffff";
  const point = !box.width;
  const w = point ? 26 : box.width + 6;
  const h = point ? 26 : box.height + 4;
  const line = mark === "underline";
  const direction = placement.left ? -1 : 1;
  return (
    <View
      pointerEvents="none"
      testID="office-cursor"
      style={{ position: "absolute", left: 0, top: 0, width, height: "100%" }}
    >
      <View
        testID={`office-mark-${mark}`}
        style={{
          position: "absolute",
          left: Math.max(0, Math.min(width - w, box.x - (point ? 13 : 3))),
          top: line ? box.y + box.height + 1 : point ? box.y - 13 : box.y - 2,
          width: Math.min(width, w),
          height: line ? 3 : h,
          borderRadius: line ? 2 : point ? 13 : 12,
          borderColor: ink,
          borderWidth: line ? 0 : mark === "point" && !point ? 0 : 2,
          backgroundColor: line
            ? ink
            : mark === "point" && !point
            ? dark
              ? "#ffac7926"
              : "#f771201c"
            : "transparent",
        }}
      />
      {!narration && <>
      <Animated.View
        testID="office-cursor-arrow"
        style={{
          position: "absolute",
          ...motion.getLayout(),
          width: 0,
          height: 0,
        }}
      >
        <View
          style={{
            position: "absolute",
            left: placement.side ? -22 : direction * 6 - 10,
            top: 0,
            width: 20,
            height: 27,
            transform: [{ rotate: placement.side ? "-90deg" : direction === 1 ? "30deg" : "-30deg" }],
          }}
        >
          <View
            style={{
              position: "absolute",
              left: 5,
              top: 0,
              width: 10,
              height: 16,
              borderWidth: 2,
              borderRadius: 3,
              borderColor: paper,
              backgroundColor: ink,
            }}
          />
          {[10, 7].map((r) => (
            <View
              key={r}
              style={{
                position: "absolute",
                left: 10 - r,
                top: r === 10 ? 8 : 10,
                width: 0,
                height: 0,
                borderLeftWidth: r,
                borderRightWidth: r,
                borderTopWidth: r === 10 ? 20 : 14,
                borderLeftColor: "transparent",
                borderRightColor: "transparent",
                borderTopColor: r === 10 ? paper : ink,
              }}
            />
          ))}
        </View>
      </Animated.View>
      <Animated.View
        testID="office-cursor-badge"
        style={{
          position: "absolute",
          ...badge.getLayout(),
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          maxWidth: placement.nameWidth,
          paddingHorizontal: 8,
          height: 23,
          borderRadius: 9,
          backgroundColor: ink,
        }}
      >
        <Text
          testID="office-cursor-name"
          numberOfLines={1}
          style={{
            color: paper,
            fontWeight: "700",
            fontSize: 12,
            maxWidth: "100%",
            flexShrink: 0,
          }}
        >
          {name}
        </Text>
        {active === cue && !!label && (
          <Text
            testID="office-cursor-label"
            numberOfLines={1}
            style={{ color: paper, fontSize: 11, flexShrink: 1 }}
          >
            {label}
          </Text>
        )}
      </Animated.View>
      </>}
    </View>
  );
}

// Short overlapping strokes approximate a quadratic curve on both RN and Web.
function Curve({ start, tip }: { start: Point; tip: Point }) {
  const dx = tip.x - start.x, dy = tip.y - start.y;
  const bend = Math.min(32, Math.hypot(dx, dy) / 4);
  const control = Math.abs(dx) > Math.abs(dy)
    ? { x: dx / 2, y: dy / 2 + (dy > 0 ? -bend : bend) }
    : { x: dx / 2 + (dx > 0 ? bend : -bend), y: dy / 2 };
  function stroke(a: Point, b: Point, key: number) {
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    return <View key={key} style={{ position: "absolute", height: 2, width: length + 1,
      backgroundColor: "#00bfe8", borderRadius: 1, top: (a.y + b.y) / 2 - 1,
      left: (a.x + b.x - length - 1) / 2,
      transform: [{ rotate: Math.atan2(b.y - a.y, b.x - a.x) + "rad" }] }} />;
  }
  let last = start;
  const path = Array.from({ length: 18 }, (_, i) => {
    const t = (i + 1) / 18, k = 2 * t * (1 - t);
    const next = { x: start.x + k * control.x + t*t*dx, y: start.y + k * control.y + t*t*dy };
    const segment = stroke(last, next, i);
    last = next;
    return segment;
  });
  const angle = Math.atan2(control.y - dy, control.x - dx);
  return <View pointerEvents="none" testID="office-cursor-arrow" style={{ position: "absolute", left: 0, top: 0 }}>
    {path}
    {[-0.48, 0.48].map(a => stroke(tip,
      { x: tip.x + 13 * Math.cos(angle + a), y: tip.y + 13 * Math.sin(angle + a) }, a))}
  </View>;
}

export function OfficeCallout({ width, height, target, text, children, handle, initialOffset, spacing, inset }: {
  handle: React.Ref<{ scrollTo: (offset: number) => void }>; initialOffset: number; spacing: number; inset: number;
  width: number; height: number; target?: Box; text: string; children: React.ReactNode;
}) {
  // Keep scroll updates local so tracking the pointer never rebuilds the document.
  const [offset, scrollTo] = useState(initialOffset);
  React.useImperativeHandle(handle, () => ({ scrollTo }), []);
  const [measured, setMeasured] = useState(0);
  if (!width || !height) return null;
  const y = (target?.y ?? 0) + spacing - offset + inset;
  const visible = target && y + target.height >= inset && y <= height
    ? { ...target, y: Math.max(inset, y), height: Math.min(height, y + target.height) - Math.max(inset, y) }
    : undefined;
  const { tip, ...frame } = narrationPlacement(width, height, text, visible);
  const h = Math.min(measured, frame.maxHeight);
  const top = frame.top ?? height - (frame.bottom ?? 0) - h;
  const start = tip && {
    x: Math.max(frame.left + 14, Math.min(frame.left + frame.width - 14, tip.x)),
    y: top + h / 2,
  };
  return <View pointerEvents="box-none" style={{ position: "absolute", top: 0, left: 0, width, height }}>
    {!!h && start && tip && <Curve start={start} tip={tip} />}
    <View testID="office-cursor-bubble" onLayout={e => setMeasured(e.nativeEvent.layout.height)}
      style={{ position: "absolute", ...frame, paddingVertical: 8, paddingHorizontal: 14,
        backgroundColor: "#000", borderRadius: 19, shadowColor: "#000", shadowOpacity: 0.16,
        shadowRadius: 10, shadowOffset: { width: 0, height: 3 } }}>
      {children}
    </View>
  </View>;
}
