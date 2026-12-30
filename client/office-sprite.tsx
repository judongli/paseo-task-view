import React, { useEffect, useState } from "react";
import { Image, Platform, View } from "react-native";
import { officeSpriteArt } from "./office-sprite-art";

const strips = officeSpriteArt.map(uri => ({ uri }));
// Each strip contains rest, two alternating keystrokes, then both strokes with a nod.
const cycle = [1, 2, 1, 2, 3, 4, 1, 2, 0, 0, 1, 2, 1, 2, 1, 2, 0, 0, 0];
const pixels = Platform.OS === "web" ? { imageRendering: "pixelated" } : {};

// Share a single clock across visible workers, with staggered typing rhythms.
const listeners = new Set<(tick: number) => void>();
let clock: ReturnType<typeof setInterval> | undefined;
let tick = 0;

export function OfficeSprite({ index, size, active }: { index: number; size: number; active: boolean }) {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!active) return;
    const advance = (time: number) => setFrame(cycle[(time + index * 7) % cycle.length]);
    advance(tick);
    listeners.add(advance);
    if (clock === undefined) {
      clock = setInterval(() => {
        tick = (tick + 1) % cycle.length;
        listeners.forEach(update => update(tick));
      }, 135);
    }
    return () => {
      listeners.delete(advance);
      if (listeners.size === 0) {
        clearInterval(clock);
        clock = undefined;
      }
    };
  }, [index, active]);

  return (
    <View pointerEvents="none" style={{ width: size, height: size, overflow: "hidden" }}>
      <Image
        accessible={false}
        source={strips[index]}
        resizeMode="stretch"
        fadeDuration={0}
        style={{
          ...pixels,
          width: size * 5,
          height: size,
          transform: [{ translateX: active ? -frame * size : 0 }],
        }}
      />
    </View>
  );
}
