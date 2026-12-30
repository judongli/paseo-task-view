import React, { useEffect, useRef } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings } from "@getpaseo/plugin/client";
import { officeVoiceSettings } from "../shared/office-voice-settings";
import type { OfficeStep } from "../shared/office";
import { advancePlayer, isHistoryPoint, movePlayer, readingTime, scriptOffset, type Player } from "./office-logic";
import { onlineStep, type Synthesize } from "./office-online-speech";
import { speakStep } from "./office-speech";

const speeds = [0.75, 1, 1.25, 1.5, 2];

export function useScript() {
  const scroll = useRef<ScrollView>(null);
  const content = useRef(0);
  const height = useRef(0);
  return React.useMemo(() => ({ scroll, content, height }), []);
}
type Script = ReturnType<typeof useScript>;

export function Narration({ text, script, onPause }: {
  text: string; script: Script; onPause: () => void;
}) {
  const { scroll, content, height } = script;
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const node = scroll.current?.getScrollableNode?.() as {
      addEventListener(type: string, handler: () => void, capture: boolean): void;
      removeEventListener(type: string, handler: () => void, capture: boolean): void;
    } | undefined;
    if (!node?.addEventListener) return;
    node.addEventListener("keydown", onPause, true);
    node.addEventListener("wheel", onPause, true);
    node.addEventListener("pointerdown", onPause, true);
    return () => {
      node.removeEventListener("keydown", onPause, true);
      node.removeEventListener("wheel", onPause, true);
      node.removeEventListener("pointerdown", onPause, true);
    };
  }, [scroll, onPause]);
  return <ScrollView ref={scroll} testID="office-player-script"
    onLayout={e => { height.current = e.nativeEvent.layout.height; }}
    onContentSizeChange={(_, h) => { content.current = h; }}
    onScrollBeginDrag={onPause} onTouchStart={onPause}
    style={{ flexShrink: 1, flexGrow: 0, minHeight: 0 }}>
    <Text testID="office-player-text" selectable accessibilityLiveRegion="polite"
      style={{ color: "#fff", fontSize: 15, lineHeight: 22, fontWeight: "600",
        ...Platform.select({ web: { overflowWrap: "anywhere" } as object }) }}>{text}</Text>
  </ScrollView>;
}

export function OfficePlayer({ synthesize, theme, steps, source, player, status, playing, preparing, change, script }: {
  synthesize: Synthesize; theme: PluginTheme; steps: OfficeStep[]; source: string; player: Player;
  status: string; playing: boolean; preparing: boolean; change: React.Dispatch<React.SetStateAction<Player | undefined>>; script: Script;
}) {
  const c = theme.colors;
  const { index, mode, speed } = player;
  const ended = mode === "ended";
  const reading = !!player.question && mode === "auto";
  const { scroll, content, height } = script;
  const historyPoint = isHistoryPoint(player, source);
  const [compact, setCompact] = React.useState(true);
  const settings = useSettings(officeVoiceSettings);
  const provider = settings.status === "ready" ? settings.values.provider : undefined;
  const loading = settings.status === "loading";
  const [muted, setMuted] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  useEffect(() => setFailed(false), [provider]);
  const voice = muted || failed ? undefined : provider;
  const online = useRef<ReturnType<typeof onlineStep> | null>(null);
  const [replayId, restart] = React.useReducer(n => n + 1, 0);
  const progress = useRef(0);
  const offset = useRef(0);
  const text = steps[index].text;
  function resetPosition() {
    progress.current = offset.current = 0;
    scroll.current?.scrollTo({ y: 0, animated: false });
  }
  useEffect(resetPosition, [index, source, text, replayId]);
  // A new service or an unmute starts at the beginning of the current step.
  // Muting and synthesis failures keep the existing silent reading position.
  useEffect(() => {
    if (voice) resetPosition();
  }, [voice]);
  useEffect(() => {
    if (voice !== "online" || progress.current >= 1) return;
    const session = onlineStep(text, synthesize, value => { progress.current = value; }, finish);
    online.current = session;
    return () => {
      online.current = null;
      session.dispose();
    };
  }, [voice, index, source, text, replayId, synthesize]);
  useEffect(() => {
    online.current?.update(playing, speed);
  }, [playing, speed, voice, index, source, text, replayId, synthesize]);
  function finish(ok: boolean) {
    if (ok) progress.current = 1;
    else setFailed(true);
  }
  useEffect(() => {
    if (!playing || voice !== "local" || progress.current >= 1) return;
    return speakStep(text, offset.current, speed, (value, display) => {
      offset.current = value;
      progress.current = Math.max(progress.current, display / text.length);
    }, finish, undefined, true);
  }, [playing, voice, index, source, text, speed, replayId]);
  useEffect(() => {
    if (!playing || loading) return;
    const duration = readingTime(text, speed);
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      // Speech advances only on completion. Polls and appended steps may
      // refresh the timer without restarting the utterance.
      if (!voice) progress.current += Math.min(250, Math.max(0, now - last)) / duration;
      last = now;
      if (content.current > height.current) {
        const y = scriptOffset(progress.current, content.current, height.current);
        scroll.current?.scrollTo({ y, animated: false });
      }
      if (progress.current >= 1) {
        clearInterval(timer);
        change(prev => prev === player ? advancePlayer(player, source, steps.length, preparing) : prev);
      }
    }, 80);
    return () => clearInterval(timer);
  }, [playing, loading, voice, text, speed, player, change, source, steps.length, preparing]);
  const replay = () => {
    restart();
    go(0, true);
  };
  const go = (i: number, play = false) => change(movePlayer(player, source, i, play));
  const icons: Record<string, string> = { prev: "‹", next: "›", replay: "↺" };
  function button(id: string, label: string, press: () => void, disabled = false, main = false) {
    return <Pressable testID={"office-player-" + id} accessibilityRole="button"
      accessibilityLabel={id === "speed" ? "播放速度 " + label : label}
      disabled={disabled} onPress={press}
      style={({ pressed }) => [s.button, { backgroundColor: main ? c.accent : c.surface2,
        opacity: disabled ? 0.45 : pressed ? 0.7 : 1 }]}>
      <Text style={[s.label, { color: main ? c.accentForeground : c.foreground },
        compact && icons[id] && !historyPoint ? { fontSize: 18 } : null]} numberOfLines={1}>
        {compact && !historyPoint ? icons[id] ?? label : label}
      </Text>
    </Pressable>;
  }
  if (historyPoint) return (
    <View testID="office-player" style={[s.panel, s.row, { backgroundColor: c.surface1, borderColor: c.border }]}>
      <Text testID="office-player-status" style={[s.label, { flex: 2, color: c.foreground }]}>答疑定位 · 可重播</Text>
      {button("replay", "重播", replay, false, true)}
    </View>
  );
  return <View testID="office-player" onLayout={e => setCompact(e.nativeEvent.layout.width < 480)}
    style={[s.panel, s.row, { backgroundColor: c.surface1, borderColor: c.border }]}>
    <Text numberOfLines={1} testID="office-player-index" style={[s.label, { color: c.foreground, flexShrink: 1 }]}>
      {index + 1}/{steps.length}{preparing ? "+" : ""}
    </Text>
    {(!compact || reading) && <Text numberOfLines={1} testID="office-player-status"
      style={{ fontSize: 12, flexShrink: 1, color: c.foregroundMuted }}>{status}</Text>}
      {button("prev", "上一段", () => go(index - 1), index === 0)}
      {button("toggle", playing || reading ? "暂停" : ended ? "重播" : "继续",
        () => playing || reading ? change({ ...player, mode: "manual", question: undefined }) :
          ended ? replay() : go(index, true), false, true)}
      {button("next", "下一段", () => go(index + 1), index === steps.length - 1)}
      {!ended && button("replay", "回看", replay)}
      {button("voice", loading ? "读取中" : !provider ? "无语音" : failed ? "重试朗读" : muted ? "取消静音" : "静音",
        () => failed ? setFailed(false) : setMuted(!muted), !provider, !!voice)}
      {button("speed", speed + "×", () => change({ ...player, speed: speeds[(speeds.indexOf(speed) + 1) % speeds.length] }))}
  </View>;
}

const s = StyleSheet.create({
  panel: { paddingVertical: 5, paddingHorizontal: 8, borderTopWidth: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 4 },
  label: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  button: { flexGrow: 1, flexShrink: 1, borderRadius: 7, alignItems: "center", paddingVertical: 5, paddingHorizontal: 5 },
});
