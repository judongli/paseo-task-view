import React, { useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { officeMediaChunkRpc } from "../shared/office-media";
import { clockText, type Box, type BoardBlock } from "./office-board-logic";
import type { Colors } from "./office-board";

// Whole-file blob: playback starts once every 3 MiB slice has arrived (4 in flight).
const SLICE = 3 * 1024 * 1024;
const PARALLEL = 4;
type VideoEl = { currentTime: number; duration: number; play(): Promise<void>; pause(): void };
const blobs = new Map<string, Promise<string>>();

function useVideo(ref: string) {
  const read = useRpc(officeMediaChunkRpc);
  const [state, setState] = useState<{ url?: string; progress: number; failed?: boolean }>({ progress: 0 });
  useEffect(() => {
    let live = true;
    setState({ progress: 0 });
    let pending = blobs.get(ref);
    if (!pending) {
      pending = (async () => {
        const first = await read({ id: ref, offset: 0, length: SLICE });
        const parts: Uint8Array[] = [];
        const bytes = (b64: string) => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
        parts[0] = bytes(first.data);
        const count = Math.ceil(first.size / SLICE);
        let next = 1, done = 1;
        await Promise.all(Array.from({ length: Math.min(PARALLEL, count - 1) }, async () => {
          while (next < count) {
            const at = next++;
            parts[at] = bytes((await read({ id: ref, offset: at * SLICE, length: SLICE })).data);
            done++;
            if (live) setState((s) => ({ ...s, progress: done / count }));
          }
        }));
        return URL.createObjectURL(new Blob(parts as unknown as (string | Blob)[], { type: first.mime, lastModified: 0 }));
      })();
      blobs.set(ref, pending);
    }
    pending.then(
      (url) => live && setState({ url, progress: 1 }),
      () => { blobs.delete(ref); live && setState({ progress: 0, failed: true }); }
    );
    return () => { live = false; };
  }, [ref]);
  return state;
}

export type VideoCue = { from: number; to?: number; label?: string; token: string };

export function VideoBlock({ block, c, cue, frameRef, report }: {
  block: BoardBlock; c: Colors; cue?: VideoCue; frameRef?: React.RefObject<View | null>; report?: (box: Box) => void;
}) {
  const { url, progress, failed } = useVideo(block.uri!.slice(6));
  const video = useRef<VideoEl>(null);
  const [duration, setDuration] = useState(0);
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [track, setTrack] = useState(0);
  const [pulse] = useState(() => new Animated.Value(0));
  const stop = useRef<number | undefined>(undefined);
  useEffect(() => {
    const run = Animated.loop(Animated.timing(pulse, { toValue: 1, duration: 1400, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== "web", isInteraction: false }));
    run.start();
    return () => run.stop();
  }, [pulse]);

  // Each new cue: jump there and hold, or play the span and hold at its end.
  useEffect(() => {
    const el = video.current;
    stop.current = cue?.to;
    if (!el || !cue || !duration) return;
    el.currentTime = Math.min(cue.from, duration);
    if (cue.to === undefined) el.pause();
    else void el.play().catch(() => undefined);
  }, [cue?.token, cue?.from, cue?.to, duration, url]);

  if (Platform.OS !== "web") return <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>视频仅在网页端播放</Text>;
  const pct = (s: number) => `${Math.min(100, Math.max(0, duration ? (s / duration) * 100 : 0))}%` as `${number}%`;
  function seek(event: { nativeEvent: { locationX?: number; offsetX?: number } }) {
    const el = video.current;
    const x = event.nativeEvent.locationX ?? event.nativeEvent.offsetX ?? 0;
    if (el && track && duration) el.currentTime = Math.min(1, Math.max(0, x / track)) * duration;
  }
  const label = cue?.label;
  return (
    <View testID="office-video-block" style={{ borderRadius: 12, overflow: "hidden", backgroundColor: "#0c0f12", borderWidth: 1, borderColor: c.border, boxShadow: "0 10px 28px -14px rgba(8,10,16,.55)" } as object}>
      <View ref={frameRef} onLayout={(e) => report?.(e.nativeEvent.layout)}>
        {failed ? (
          <View testID="office-media-failed" style={{ aspectRatio: 4, alignItems: "center", justifyContent: "center" }}>
            <Text style={{ color: "#9aa7a5", fontSize: 12 }}>「{block.text}」这段视频没能取到</Text>
          </View>
        ) : !url ? (
          <View testID="office-media-loading" style={{ aspectRatio: 16 / 9, alignItems: "center", justifyContent: "center", gap: 10 }}>
            <Text style={{ color: "#9aa7a5", fontSize: 12 }}>载入录屏 {Math.round(progress * 100)}%</Text>
            <View style={{ width: 160, height: 3, borderRadius: 2, backgroundColor: "#ffffff22" }}>
              <View style={{ width: `${progress * 100}%`, height: 3, borderRadius: 2, backgroundColor: c.accent }} />
            </View>
          </View>
        ) : (
          <video
            ref={video}
            data-testid="office-video"
            src={url}
            muted={muted}
            playsInline
            preload="metadata"
            style={{ display: "block", width: "100%", maxHeight: 340, objectFit: "contain", background: "#000" }}
            onLoadedMetadata={(e) => setDuration((e.target as unknown as VideoEl).duration || 0)}
            onTimeUpdate={(e) => {
              const el = e.target as unknown as VideoEl;
              setNow(el.currentTime);
              if (stop.current !== undefined && el.currentTime >= stop.current) {
                el.pause();
                el.currentTime = stop.current;
                stop.current = undefined;
              }
            }}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onClick={() => (playing ? video.current?.pause() : void video.current?.play())}
          />
        )}
      </View>
      {url && (
        <View style={{ paddingHorizontal: 12, paddingTop: label && cue ? 26 : 10, paddingBottom: 10, gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Pressable accessibilityRole="button" accessibilityLabel={playing ? "暂停" : "播放"} testID="office-video-toggle"
              onPress={() => (playing ? video.current?.pause() : void video.current?.play())}
              style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: c.accent, alignItems: "center", justifyContent: "center" }}>
              <Text style={{ color: c.accentForeground, fontSize: 11, fontWeight: "800" }}>{playing ? "❚❚" : "▶"}</Text>
            </Pressable>
            <Text style={{ color: "#c7d2d0", fontSize: 11, fontVariant: ["tabular-nums"] }}>{clockText(now)} / {clockText(duration)}</Text>
            <Pressable onPress={() => setMuted(!muted)} accessibilityRole="button" style={{ marginLeft: "auto" }}>
              <Text style={{ color: "#9aa7a5", fontSize: 11 }}>{muted ? "静音" : "有声"}</Text>
            </Pressable>
          </View>
          <Pressable testID="office-video-track" onPress={seek} onLayout={(e) => setTrack(e.nativeEvent.layout.width)} style={{ height: 18, justifyContent: "center" }}>
            <View pointerEvents="none" style={{ height: 4, borderRadius: 2, backgroundColor: "#ffffff22" }}>
              <View style={{ width: pct(now), height: 4, borderRadius: 2, backgroundColor: c.accent }} />
              {cue && duration > 0 && cue.to !== undefined && (
                <View testID="office-video-range" style={{ position: "absolute", left: pct(cue.from), width: `${Math.max(0.5, ((Math.min(cue.to, duration) - cue.from) / duration) * 100)}%`, top: -2, height: 8, borderRadius: 3, backgroundColor: "#ffd16666", borderWidth: 1, borderColor: "#ffd166" }} />
              )}
            </View>
            {cue && duration > 0 && (
              <View testID="office-video-mark" pointerEvents="none" style={{ position: "absolute", left: pct(cue.from), top: 0, bottom: 0, width: 0, alignItems: "center", justifyContent: "center" }}>
                <Animated.View style={{ position: "absolute", width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: "#ffd166",
                  opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.9, 0] }),
                  transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1.4] }) }] }} />
                <View style={{ width: 4, height: 18, borderRadius: 2, backgroundColor: "#ffd166" }} />
                {label ? (
                  <View style={{ position: "absolute", bottom: 22, left: -120, width: 240, alignItems: "center",
                    transform: [{ translateX: cue.from / duration > 0.9 ? -90 : cue.from / duration < 0.1 ? 90 : 0 }] }}>
                    <View style={{ paddingHorizontal: 9, paddingVertical: 3, borderRadius: 8, backgroundColor: "#ffd166" }}>
                      <Text numberOfLines={2} style={{ color: "#2a2100", fontSize: 12, fontWeight: "700", textAlign: "center" }}>{clockText(cue.from)}{cue.to !== undefined ? `–${clockText(cue.to)}` : ""} · {label}</Text>
                    </View>
                  </View>
                ) : null}
              </View>
            )}
          </Pressable>
        </View>
      )}
    </View>
  );
}
