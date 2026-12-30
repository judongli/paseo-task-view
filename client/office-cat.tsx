import React, { memo, useSyncExternalStore } from "react";
import { Image, Platform, View } from "react-native";
import { officeCatArt } from "./office-cat-art";

const strips = officeCatArt.map(uri => ({ uri }));
const pixels = Platform.OS === "web" ? { imageRendering: "pixelated" } : {};
const listeners = new Set<() => void>();
let clock: ReturnType<typeof setInterval> | undefined;
let tick = 0;

function subscribe(update: () => void) {
  listeners.add(update);
  if (clock === undefined) {
    clock = setInterval(() => {
      tick++;
      listeners.forEach(notify => notify());
    }, 120);
  }
  return () => {
    listeners.delete(update);
    if (listeners.size === 0) {
      clearInterval(clock);
      clock = undefined;
    }
  };
}

const idle = () => () => {};
const restingFrame = () => 2;
// The second half of each strip repeats the five tail poses with the chest lifted.
const flick = [3, 4, 4, 3, 2, 1, 0, 0, 1, 1, 2, 3, 3];
function frameAt(cat: number) {
  const tail = (tick + cat * 11) % (42 + cat % 5 * 4);
  const breath = (tick + cat * 7) % (29 + cat % 4 * 2);
  return (flick[tail] ?? restingFrame()) + (breath < 13 ? 5 : 0);
}

type CatProps = { index: number; size: number; active: boolean };

export const OfficeCat = memo(function OfficeCat({ index, size, active }: CatProps) {
  const count = strips.length;
  const cat = Number.isFinite(index) ? ((Math.trunc(index) % count) + count) % count : 0;
  // React only renders when the frame changes. Sleeping cats have no subscription.
  const frame = useSyncExternalStore(
    active ? subscribe : idle,
    active ? () => frameAt(cat) : restingFrame,
    restingFrame,
  );
  return (
    <View pointerEvents="none" style={{ width: size, height: size, overflow: "hidden", direction: "ltr" }}>
      <Image
        accessible={false}
        source={strips[cat]}
        resizeMode="stretch"
        fadeDuration={0}
        style={{
          ...pixels,
          width: size * 10,
          height: size,
          transform: [{ translateX: -size * frame }],
        }}
      />
    </View>
  );
});
