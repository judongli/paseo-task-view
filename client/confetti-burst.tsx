import { useEffect, useState } from "react";
import { Animated, Easing, StyleSheet } from "react-native";

const COLORS = ["#16a34a", "#2563eb", "#d97706", "#34d399"];
const PARTICLES = [17, 25, 19, 24, 16, 23, 20, 26, 18, 24, 16, 22].map(
  (distance, index, distances) => {
    const angle = (index + (index % 2) * 0.2) * (2 * Math.PI / distances.length);
    return {
      color: COLORS[index % COLORS.length],
      diamond: index % 3 === 1,
      size: 3 + index % 3,
      offsetX: Math.cos(angle) * distance,
      offsetY: Math.sin(angle) * distance,
    };
  },
);

export function ConfettiBurst() {
  const [progress] = useState(() => new Animated.Value(0));

  useEffect(() => {
    progress.setValue(0);
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: 550,
      easing: Easing.out(Easing.quad),
      useNativeDriver: false,
      isInteraction: false,
    });
    animation.start();
    return () => animation.stop();
  }, [progress]);

  const opacity = progress.interpolate({
    inputRange: [0, 0.22, 0.6, 1],
    outputRange: [0, 1, 1, 0],
  });

  return (
    <Animated.View
      testID="secretary-confetti-burst"
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.overlay, { opacity }]}
    >
      {PARTICLES.map(({ color, diamond, size, offsetX, offsetY }, index) => (
        <Animated.View
          key={index}
          style={[
            styles.particle,
            {
              width: size,
              height: size,
              marginLeft: -size / 2,
              marginTop: -size / 2,
              borderRadius: diamond ? 0.5 : size / 2,
              backgroundColor: color,
              transform: [
                { translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [0, offsetX] }) },
                { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [0, offsetY] }) },
                { rotate: diamond ? "45deg" : "0deg" },
              ],
            },
          ]}
        />
      ))}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, overflow: "visible", zIndex: 1 },
  particle: { position: "absolute", left: "50%", top: "50%" },
});
