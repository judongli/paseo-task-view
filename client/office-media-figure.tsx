import React, { useEffect, useRef, useState } from "react";
import { Animated, Easing, PanResponder, Platform, Pressable, Text, View, Image } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { officeMediaRpc } from "../shared/office-media";
import { isMediaUri, safeRaster, spotlight, type Point } from "./office-board-logic";
import type { Colors } from "./office-board";

export type RasterState = { src?: string; state: "loading" | "ready" | "failed" };
const cache = new Map<string, Promise<string>>();

// Inline data URIs render as-is; media:<id> is fetched once from the plugin server.
export function useRaster(uri: string): RasterState {
  const read = useRpc(officeMediaRpc);
  const [fetched, setFetched] = useState<RasterState>({ state: "loading" });
  const media = isMediaUri(uri);
  useEffect(() => {
    if (!media) return;
    const id = uri.slice(6);
    if (id === "missing") return setFetched({ state: "failed" });
    let live = true;
    setFetched({ state: "loading" });
    let pending = cache.get(id);
    if (!pending) {
      pending = read({ id }).then((r) => r.dataUrl);
      cache.set(id, pending);
    }
    pending.then(
      (src) => live && setFetched({ src, state: "ready" }),
      () => {
        cache.delete(id);
        if (live) setFetched({ state: "failed" });
      }
    );
    return () => {
      live = false;
    };
  }, [uri]);
  if (media) return fetched;
  return safeRaster(uri) ? { src: uri, state: "ready" } : { state: "failed" };
}

const native = Platform.OS !== "web";

function loop(value: Animated.Value, ms: number) {
  const run = Animated.loop(
    Animated.timing(value, { toValue: 1, duration: ms, easing: Easing.out(Easing.cubic), useNativeDriver: native, isInteraction: false })
  );
  run.start();
  return () => run.stop();
}

export function Shimmer({ c, ratio = 1.8 }: { c: Colors; ratio?: number }) {
  const [t] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const run = Animated.loop(
      Animated.sequence([
        Animated.timing(t, { toValue: 1, duration: 900, useNativeDriver: native, isInteraction: false }),
        Animated.timing(t, { toValue: 0, duration: 900, useNativeDriver: native, isInteraction: false }),
      ])
    );
    run.start();
    return () => run.stop();
  }, [t]);
  return (
    <Animated.View
      testID="office-media-loading"
      style={{
        width: "100%",
        aspectRatio: ratio,
        borderRadius: 9,
        backgroundColor: c.surface2,
        opacity: t.interpolate({ inputRange: [0, 1], outputRange: [0.35, 0.8] }),
      }}
    />
  );
}

export function MediaFailed({ c, alt }: { c: Colors; alt: string }) {
  return (
    <View
      testID="office-media-failed"
      style={{
        width: "100%",
        aspectRatio: 2.4,
        borderRadius: 9,
        borderWidth: 1,
        borderStyle: "dashed",
        borderColor: c.border,
        backgroundColor: c.surface1,
        alignItems: "center",
        justifyContent: "center",
        gap: 4,
      }}
    >
      <Text style={{ fontSize: 22, color: c.foregroundMuted }}>▨</Text>
      <Text style={{ fontSize: 12, color: c.foregroundMuted }}>「{alt}」这张图没能取到</Text>
    </View>
  );
}

// Dim everything but the point the Leader is explaining, then pulse around it.
export function Spotlight({ at, mark }: { at: Point; mark?: "point" | "circle" | "underline" }) {
  const [fade] = useState(() => new Animated.Value(0));
  const [pulse] = useState(() => new Animated.Value(0));
  useEffect(() => {
    Animated.timing(fade, { toValue: 1, duration: 320, easing: Easing.out(Easing.cubic), useNativeDriver: native }).start();
    return loop(pulse, 1500);
  }, [fade, pulse, at.x, at.y]);
  const hole = mark === "circle" ? 16 : 9;
  const size = mark === "circle" ? 84 : 44;
  const { x, y } = spotlight(at);
  const dim =
    Platform.OS === "web"
      ? ({
          backgroundImage: `radial-gradient(circle at ${x * 100}% ${y * 100}%, transparent 0, transparent ${hole}%, rgba(8,10,16,.58) ${hole + 11}%)`,
        } as object)
      : { backgroundColor: "rgba(8,10,16,.22)" };
  return (
    <View testID="office-spotlight" pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, borderRadius: 9, overflow: "hidden" }}>
      <Animated.View style={[{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, opacity: fade }, dim]} />
      {[0, 0.5].map((phase) => (
        <Animated.View
          key={phase}
          style={{
            position: "absolute",
            left: `${x * 100}%`,
            top: `${y * 100}%`,
            width: size,
            height: size,
            marginLeft: -size / 2,
            marginTop: -size / 2,
            borderRadius: size / 2,
            borderWidth: 2,
            borderColor: "#ffd166",
            opacity: pulse.interpolate({ inputRange: [0, phase || 0.001, 1], outputRange: phase ? [0, 0.9, 0] : [0.9, 0, 0] }),
            transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [phase ? 0.6 : 0.9, phase ? 1.5 : 1.7] }) }],
          }}
        />
      ))}
    </View>
  );
}

export type CompareMode = "side" | "slide";

export function CompareToggle({ mode, set, c, locked }: { mode: CompareMode; set: (m: CompareMode) => void; c: Colors; locked: boolean }) {
  return (
    <View style={{ flexDirection: "row", borderRadius: 999, borderWidth: 1, borderColor: c.border, overflow: "hidden" }}>
      {([["side", "并排"], ["slide", "滑块"]] as const).map(([m, label]) => {
        const on = (locked ? "side" : mode) === m;
        return (
          <Pressable
            key={m}
            accessibilityRole="button"
            accessibilityState={{ selected: on, disabled: locked }}
            testID={`office-compare-${m}`}
            onPress={() => !locked && set(m)}
            style={{ paddingHorizontal: 10, paddingVertical: 2, backgroundColor: on ? c.accent : "transparent" }}
          >
            <Text style={{ fontSize: 11, fontWeight: "700", color: on ? c.accentForeground : c.foregroundMuted }}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Tag({ text, c }: { text: string; c: Colors }) {
  return (
    <View style={{ position: "absolute", left: 8, top: 8, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: c.surface0, borderWidth: 1, borderColor: c.border }}>
      <Text style={{ fontSize: 11, fontWeight: "700", color: c.foreground }}>{text}</Text>
    </View>
  );
}

function Shot({ shot, ratio, c, onRatio }: { shot: { alt: string; uri: string }; ratio: number; c: Colors; onRatio?: (r: number) => void }) {
  const raster = useRaster(shot.uri);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    if (!raster.src || !onRatio) return;
    Image.getSize(raster.src, (w, h) => w > 0 && h > 0 && onRatio(w / h), () => setBroken(true));
  }, [raster.src]);
  if (raster.state === "failed" || broken) return <MediaFailed c={c} alt={shot.alt} />;
  if (!raster.src) return <Shimmer c={c} ratio={ratio} />;
  return <Image source={{ uri: raster.src }} resizeMode="contain" style={{ width: "100%", aspectRatio: ratio }} onError={() => setBroken(true)} />;
}

// Two or more shots from one Markdown line. Side by side, or (for two) a draggable wipe.
export function CompareView({ shots, mode, c }: { shots: { alt: string; uri: string }[]; mode: CompareMode; c: Colors }) {
  const [ratio, setRatio] = useState(1.6);
  const [cut, setCut] = useState(0.5);
  const frame = useRef<View>(null);
  const drag = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (e) => {
        const rect = (frame.current as unknown as { getBoundingClientRect?: () => { left: number; width: number } } | null)?.getBoundingClientRect?.();
        if (rect?.width) setCut(Math.min(0.98, Math.max(0.02, (e.nativeEvent.pageX - rect.left) / rect.width)));
      },
    })
  ).current;
  const [width, setWidth] = useState(0);
  const slide = mode === "slide" && shots.length === 2;
  if (!slide) {
    return (
      <View testID="office-compare-side" style={{ flexDirection: "row", gap: 6 }}>
        {shots.map((s, i) => (
          <View key={i} style={{ flex: 1, borderRadius: 8, overflow: "hidden", backgroundColor: c.surface2 }}>
            <Shot shot={s} ratio={ratio} c={c} onRatio={i === 0 ? setRatio : undefined} />
            <Tag text={s.alt} c={c} />
          </View>
        ))}
      </View>
    );
  }
  return (
    <View ref={frame} testID="office-compare-slide" onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={{ borderRadius: 8, overflow: "hidden", backgroundColor: c.surface2 }}>
      <Shot shot={shots[1]} ratio={ratio} c={c} onRatio={setRatio} />
      <View style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${cut * 100}%`, overflow: "hidden" }}>
        <View style={{ width: width || "100%", position: "absolute", left: 0, top: 0, bottom: 0 }}>
          <Shot shot={shots[0]} ratio={ratio} c={c} />
        </View>
      </View>
      <Tag text={shots[0].alt} c={c} />
      <View style={{ position: "absolute", right: 8, top: 8, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: c.surface0, borderWidth: 1, borderColor: c.border }}>
        <Text style={{ fontSize: 11, fontWeight: "700", color: c.foreground }}>{shots[1].alt}</Text>
      </View>
      <View
        {...drag.panHandlers}
        testID="office-compare-handle"
        accessibilityRole="adjustable"
        style={{ position: "absolute", top: 0, bottom: 0, left: `${cut * 100}%`, width: 36, marginLeft: -18, alignItems: "center", justifyContent: "center", cursor: "ew-resize" } as object}
      >
        <View style={{ position: "absolute", top: 0, bottom: 0, width: 2, backgroundColor: c.accent }} />
        <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: c.accent, borderWidth: 2, borderColor: c.surface0, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ color: c.accentForeground, fontSize: 12, fontWeight: "800" }}>⇄</Text>
        </View>
      </View>
    </View>
  );
}
