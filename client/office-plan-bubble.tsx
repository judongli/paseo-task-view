import React, { memo, useEffect, useRef, useState } from "react";
import { Animated, Easing, Image, Platform, Pressable, StyleSheet, View } from "react-native";
import { planBubbleArt, type PlanBubbleLayout } from "./office-plan-bubble-logic";

const pixels = Platform.OS === "web" ? ({ imageRendering: "pixelated" } as const) : {};

export type OfficePlanBubbleProps = {
  layout: PlanBubbleLayout;
  animated: boolean;
  onPress?: () => void;
};

export const OfficePlanBubble = memo(function OfficePlanBubble({
  layout,
  animated,
  onPress,
}: OfficePlanBubbleProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const floatY = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!animated) {
      floatY.stopAnimation();
      floatY.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(floatY, {
          toValue: -layout.floatAmplitude,
          duration: 1400,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: false,
        }),
        Animated.timing(floatY, {
          toValue: 0,
          duration: 1400,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: false,
        }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
      floatY.setValue(0);
    };
  }, [animated, layout.floatAmplitude, floatY]);

  const highlighted = hovered || focused;
  const liftY = highlighted && animated ? -2 : 0;

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[
        s.wrap,
        {
          left: layout.left,
          top: layout.top,
          width: layout.width,
          height: layout.height,
          transform: [{ translateY: floatY }],
        },
      ]}
    >
      <Pressable
        testID="office-plan-bubble"
        accessible
        accessibilityRole="button"
        accessibilityLabel="秘书日程与计划"
        accessibilityHint="打开秘书日程与计划"
        onPress={() => onPress?.()}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        hitSlop={layout.hitSlop}
        style={({ pressed }) => [
          s.button,
          {
            width: layout.width,
            height: layout.height,
            transform: [{ translateY: liftY }, { scale: pressed ? 0.95 : 1 }],
          },
          pressed && s.pressed,
        ]}
      >
        <Image
          accessible={false}
          source={highlighted ? planBubbleArt.hover : planBubbleArt.normal}
          resizeMode="stretch"
          fadeDuration={0}
          style={{
            ...pixels,
            width: layout.width,
            height: layout.height,
          }}
        />
        {focused && <View pointerEvents="none" style={s.focusRing} />}
      </Pressable>
    </Animated.View>
  );
});

const s = StyleSheet.create({
  wrap: {
    position: "absolute",
    zIndex: 4,
  },
  button: {
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 6,
    ...Platform.select({ web: { cursor: "pointer", outlineStyle: "none" } as object }),
  },
  focusRing: {
    position: "absolute",
    top: -3,
    right: -3,
    bottom: -3,
    left: -3,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: "#23533d",
  },
  pressed: {
    opacity: 0.88,
  },
});
