import React, { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import type { officePosition } from "./office-position";
import { panorama, windowLeaves } from "./office-panorama";
import { useOfficeTeams, type OfficeTeam } from "./office-teams";
import { desks, progressLines, roomLayout } from "./office-room-layout";
import { assignCast } from "./office-cast";
import { Workstation, CatCorner } from "./office-workstation";

function useMotion(visible: boolean) {
  const [reduce, setReduce] = useState(true);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (live) setReduce(value); });
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    return () => { live = false; sub?.remove(); };
  }, [visible]);
  return visible && !reduce;
}

function TaskTitle({ team, unit }: { team: OfficeTeam; unit: number }) {
  return <Text style={{ color: "#302316", fontSize: 14*unit, fontWeight: "900", lineHeight: 19*unit, paddingHorizontal: 5*unit }}>
    {team.title.trim() || team.name || "未命名事项"}
  </Text>;
}

function Progress({ team, unit, full = false }: { team: OfficeTeam; unit: number; full?: boolean }) {
  const lines = full ? undefined : 1;
  const lineHeight = 16 * unit;
  return <>
    {full && <TaskTitle team={team} unit={unit} />}
    {progressLines(team).map(([label, value], index) =>
      <View key={label} style={{ flexDirection: "row", paddingHorizontal: 5*unit, borderRadius: 4*unit,
        backgroundColor: index === 1 ? "#b6f577" : undefined }}>
        <Text style={{ width: 46*unit, color: "#644c37", fontSize: 11.5*unit, lineHeight, fontWeight: "600" }}>{label}</Text>
        <Text numberOfLines={lines} style={{ flex: 1, color: index === 1 ? "#20450b" : "#302316",
          fontSize: 12*unit, fontWeight: index === 1 ? "800" : "600", lineHeight }}>{value}</Text>
      </View>)}
  </>;
}

function Desk({ cast, variant, slot, team, scale, width, motion, stale, open, center, visit }: {
  cast: ReadonlyMap<string, number>; variant: number; slot: number; team: OfficeTeam; center: number; scale: number; width: number; motion: boolean; stale: boolean;
  open: (tab: "progress" | "people") => void;
  visit?: () => void;
}) {
  const { bottom, plaque } = desks[slot];
  const long = [team.title, team.name, ...progressLines(team).map(line => line[1])].some(text => text.length > 11);
  const size = Math.min(width - 16, (long ? 268 : 216) * scale);
  const active = team.active || team.workers.some(w => !w.unavailable && w.active);
  // Keep the original desk spacing, letting both labels push subsequent seats down.
  const gap = bottom - 98 - (slot < 2 ? 0 : desks[slot-2].plaque + 20);
  return <View style={{ width: size, left: center-size/2, marginTop: gap*scale }}>
    <View style={[s.paper, { minHeight: 98*scale, paddingVertical: 5*scale,
      paddingHorizontal: 8*scale, borderRadius: 14*scale, borderWidth: 2*scale }]}>
      <Pressable accessibilityRole="button" onPress={visit ?? (() => open("progress"))}>
        <TaskTitle team={team} unit={scale} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={team.name + " · 查看进度"} onPress={() => open("progress")}>
        <Progress team={team} unit={scale} />
      </Pressable>
    </View>
    <View pointerEvents="none" style={{ height: (plaque-bottom)*scale }}>
      <Workstation {...{ team, cast, variant, scale }} x={size/(2*scale)} plaque={plaque-bottom} motion={motion && !stale} />
    </View>
    <View style={[s.plaque, { width: long ? size : Math.min(size, 168*scale), minHeight: 20*scale, borderRadius: 5*scale }]}>
      <View style={[s.light, { backgroundColor: !stale && active ? "#acfa86" : "#d6b994" }]} />
      <Pressable accessibilityRole="button" style={{ flexShrink: 1, minWidth: 0 }} onPress={visit ?? (() => open("people"))}>
        <Text style={{ fontSize: 11*scale, lineHeight: 16*scale, color: "#fff2d7", fontWeight: "700" }}>{team.name || "负责人"}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={team.name + " · 查看分工"}
        style={{ flexShrink: 0, minWidth: 40*scale }} onPress={() => open("people")}>
        <Text numberOfLines={1} allowFontScaling={false} style={{ textAlign: "center", fontSize: 11*scale, lineHeight: 18*scale, color: "#ffda92" }}>分工 ›</Text>
      </Pressable>
    </View>
  </View>;
}

type Detail = { id: string; tab: "progress" | "people" };

export function useRoom(hostId: string, visible: boolean, width: number, navigation?: PluginScreenProps["navigation"]) {
  const { width: windowWidth } = useWindowDimensions();
  const data = useOfficeTeams(hostId, visible);
  const { teams, isStale } = data;
  const previous = useRef<ReadonlyMap<string,number>>(new Map());
  const cast = assignCast(teams, previous.current);
  useEffect(() => { previous.current = cast; }, [cast]);
  const [detail, setDetail] = useState<Detail>();
  const selected = teams.find(t => t.id === detail?.id);
  useEffect(() => {
    if (detail && !selected) setDetail(undefined);
  }, [detail, selected]);
  const content = selected && detail && <View style={[s.paper, s.details]}>
        {detail.tab === "progress" ? <Progress team={selected} unit={1.25} full /> :
          [{ ...selected, task: selected.title, unavailable: undefined }, ...selected.workers].map((person,i) =>
            <View key={(i ? "worker:" : "leader:") + person.id} style={{ gap: 4 }}>
              <Text style={{ fontWeight: "700", color: "#432d1d" }}>{i ? "协作" : "负责人"} · {person.name}
                {person.unavailable === "unassigned" ? "" : person.unavailable === "missing" ? " · 目录中未找到" : isStale(selected.id) ? " · 状态未知" : person.active ? " · 工作中" : " · 空闲"}</Text>
              <Text style={{ color: "#644c37", lineHeight: 21 }}>{person.task.trim() || "暂无分工说明"}</Text>
            </View>)}
      </View>;
  return { ...data, cast, navigation, layout: roomLayout(width, teams.length, windowWidth), content, setDetail };
}

export function OfficeRoom({ room, visible, theme: _theme, onBack, width, shift, section, position, ready }: {
  position: ReturnType<typeof officePosition>; ready: boolean;
  room: ReturnType<typeof useRoom>; visible: boolean; theme: PluginTheme; onBack: () => void;
  width: number; shift: Animated.Value; section: number;
}) {
  const { teams, loading, error, retry, isStale, layout, setDetail } = room;
  const scroll = useRef<ScrollView>(null);
  const size = useRef({ height: 0, content: 0 });
  // Measure a fresh scroll view after asynchronous desks arrive. An empty
  // flex container can report the viewport height as its entire content.
  const [restoring, setRestoring] = useState(!!position?.verticalPending);
  const waiting = (position?.verticalPending || position?.provisional) && !ready;
  const restore = () => {
    if (waiting || !scroll.current) return;
    const y = position.restoreY(size.current.height, size.current.content);
    if (y !== undefined) {
      scroll.current.scrollTo({ y, animated: false });
      setRestoring(false);
    }
  };
  const motion = useMotion(visible && !room.content);
  const narrow = width > 0 && width <= 760;
  return <View testID="office-room" style={s.root}>
    {!layout.zones.length && <Image source={panorama} accessible={false} resizeMode="stretch" fadeDuration={0} style={s.emptyBackdrop} />}
    <ScrollView key={waiting ? "loading" : "scene"} ref={scroll}
      onLayout={e => {
        if (waiting) return;
        size.current.height = e.nativeEvent.layout.height;
        restore();
      }}
      onContentSizeChange={(_, height) => {
        if (waiting) return;
        size.current.content = height;
        restore();
      }}
      scrollEventThrottle={16}
      onScroll={e => { if (width && !waiting) position.scroll(e.nativeEvent.contentOffset.y); }}
      style={restoring && position?.verticalPending ? [s.scroll, { opacity: 0 }] : s.scroll} contentContainerStyle={s.scene} keyboardShouldPersistTaps="handled">
      {layout.zones.map(({ first, second, span, catY, before, after }, zone) => {
        const { left, scale, height } = first;
        const floorCat = !second && (first.seats.length === 1 || layout.frames.length === 1);
        const last = zone === layout.zones.length-1;
        // Join the empty plate between the windows
        // and the hanging plants. Both columns share one continuous image.
        const panel = span + before + after;
        const fullPlate = layout.compact && !zone && last;
        const start = !zone && (layout.compact || width >= 850) ? 0 : 134;
        const end = last && second && (layout.compact || width >= 850) ? 960 : 900;
        const plate = fullPlate ? Math.max(scale, panel / 960) :
          (panel + (second ? 0 : 390*scale))/(end-start);
        const moving = motion && left + span >= (section-1)*width && left < (section+1)*width;
        return <View key={zone} testID="office-room-panel" style={{ width: panel, minHeight: height, overflow: "hidden",
          alignSelf: "stretch", justifyContent: "center" }}>
          <Image source={panorama} accessible={false} resizeMode="stretch" fadeDuration={0}
            style={{ position: "absolute", left: fullPlate ? (panel - 960*plate)/2 : -start*plate,
              width: 960*plate, height: "100%", minHeight: 540*scale }} />
          {/* Continue the next window's trailing leaves over the edge of this panel. */}
          {!last && <Image source={windowLeaves} accessible={false} resizeMode="stretch" fadeDuration={0}
            style={{ position: "absolute", right: -1*scale, top: 101.6*scale, width: 19*plate, height: 32*scale }} />}
          <View style={{ flexDirection: "row", minHeight: height, marginLeft: before, marginRight: after }}>
            {[first, second].map((frame, column) => frame && (
              <View key={column} style={{ width: frame.width, paddingBottom: (floorCat ? 100 : 5)*scale }}>
                {frame.seats.map(({ index, slot }) => {
                  const team = teams[index];
                  const offset = (desks[slot].x-frame.origin)*scale;
                  return <Desk key={team.id} cast={room.cast} variant={index} slot={slot} team={team}
                    center={frame.flip ? frame.width-offset : offset}
                    scale={scale} width={width} motion={moving} stale={isStale(team.id)}
                    visit={room.navigation && (() => room.navigation?.openWorkspace({ workspaceId: team.workspaceId }))}
                    open={tab => setDetail({ id: team.id, tab })} />;
                })}
              </View>
            ))}
            {floorCat && <View pointerEvents="none" style={{ position: "absolute", left: span/2, bottom: 0, height }}>
              <CatCorner x={0} y={catY} scale={scale} index={zone} active={moving} />
            </View>}
          </View>
        </View>;
      })}
      {layout.zones.map(({ first: { scale, height, seats }, second, catX: x, catY: y }, zone) => {
        if (!second && (seats.length === 1 || layout.frames.length === 1)) return null;
        return <View key={zone} pointerEvents="none" style={{ position: "absolute", left: x, height }}>
          <CatCorner x={0} y={y} scale={scale} index={zone}
            active={motion && x >= (section-1)*width && x <= (section+1)*width} />
        </View>;
      })}
    </ScrollView>
    <Animated.View testID="office-room-hud" pointerEvents="box-none"
      style={[s.overlay, width ? { width } : { right: 0 }, { transform: [{ translateX: shift }] }]}>
      <View pointerEvents="box-none" style={[s.nav, narrow && s.navCompact]}>
        <Pressable testID="office-room-back" accessibilityRole="button" accessibilityLabel="返回工作台" hitSlop={6}
          onPress={onBack} style={({ pressed }) => [s.navBtn, narrow && s.navBtnCompact, pressed && { opacity: 0.85 }]}>
          <Text numberOfLines={1} style={[s.navText, narrow && s.navTextCompact]}>
            <Text style={s.navArrow}>←</Text> 工作台
          </Text>
        </Pressable>
        {teams.length > 0 && <View testID="office-room-count" style={[s.countPlaque, narrow && s.navBtnCompact]}>
          <Text numberOfLines={1} style={[s.countText, narrow && s.navTextCompact]}>办公室 · {teams.length} 组</Text>
        </View>}
        {!!error && teams.length > 0 && <View style={[s.statusPlaque, narrow && s.statusPlaqueCompact]}>
          <Text testID="office-room-status" numberOfLines={1} style={[s.statusText, narrow && s.navTextCompact]}>{error}</Text>
          {retry && <Pressable testID="office-room-retry" accessibilityRole="button" accessibilityLabel="重试同步办公室状态"
            hitSlop={4} onPress={retry} style={({ pressed }) => [s.retryBtn, pressed && { opacity: 0.85 }]}>
            <Text numberOfLines={1} style={s.retryText}>重试</Text>
          </Pressable>}
        </View>}
      </View>
      {!teams.length && <View pointerEvents="box-none" style={s.emptyWrap}>
        <View style={s.emptyCard}>
          <Text testID="office-room-status" style={s.emptyText}>{error || (loading ? "正在同步分工…" : "暂无负责人")}</Text>
          {!!error && retry && <Pressable testID="office-room-retry" accessibilityRole="button"
            accessibilityLabel="重试同步办公室状态" onPress={retry}
            style={({ pressed }) => [s.retryBtn, s.emptyRetryBtn, pressed && { opacity: 0.85 }]}>
            <Text style={s.retryText}>重试</Text>
          </Pressable>}
        </View>
      </View>}
    </Animated.View>
  </View>;
}

const s = StyleSheet.create({
  root: { flex: 1, minWidth: 0, backgroundColor: "#dfac72", overflow: "hidden" },
  scroll: { flex: 1 },
  emptyBackdrop: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, width: "100%", height: "100%" },
  overlay: { position: "absolute", top: 0, bottom: 0, left: 0, zIndex: 15 },
  nav: { position: "absolute", top: 16, left: 16, right: 16, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  navCompact: { top: 10, left: 10, right: 10, gap: 6 },
  navBtn: {
    backgroundColor: "#5c3b27", borderWidth: 2, borderColor: "#432819", borderRadius: 8,
    paddingHorizontal: 14, paddingVertical: 7,
    shadowColor: "#402217", shadowOpacity: 0.4, shadowOffset: { width: 0, height: 3 }, shadowRadius: 4, elevation: 4,
  },
  navBtnCompact: { paddingHorizontal: 9, paddingVertical: 5 },
  navText: { color: "#fff3cf", fontSize: 14, fontWeight: "700" },
  navTextCompact: { fontSize: 12 },
  navArrow: { color: "#ffd683", fontWeight: "800" },
  countPlaque: {
    backgroundColor: "#4f3220", borderWidth: 2, borderColor: "#432819", borderRadius: 8,
    paddingHorizontal: 12, paddingVertical: 7, flexShrink: 1,
    shadowColor: "#402217", shadowOpacity: 0.35, shadowOffset: { width: 0, height: 3 }, shadowRadius: 4, elevation: 3,
  },
  countText: { color: "#ffe7b5", fontSize: 13, fontWeight: "700" },
  statusPlaque: {
    flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1, maxWidth: "100%",
    backgroundColor: "#fff8e6", borderWidth: 2, borderColor: "#744023", borderRadius: 8,
    paddingLeft: 10, paddingRight: 6, paddingVertical: 4,
    shadowColor: "#402217", shadowOpacity: 0.35, shadowOffset: { width: 0, height: 3 }, shadowRadius: 4, elevation: 4,
  },
  statusPlaqueCompact: { gap: 6, paddingLeft: 8, paddingRight: 5, paddingVertical: 3 },
  statusText: { color: "#5c341d", fontSize: 12, fontWeight: "700", flexShrink: 1 },
  retryBtn: {
    backgroundColor: "#315744", borderWidth: 1.5, borderColor: "#91a571", borderRadius: 6,
    paddingHorizontal: 10, paddingVertical: 3, flexShrink: 0,
  },
  retryText: { color: "#fff6da", fontSize: 12, fontWeight: "700" },
  emptyWrap: { flex: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: 20 },
  emptyCard: {
    backgroundColor: "#fff8e6", borderWidth: 3, borderColor: "#744023", borderRadius: 14,
    paddingHorizontal: 20, paddingVertical: 14, alignItems: "center", gap: 10, maxWidth: 320,
    shadowColor: "#59351b", shadowOpacity: 0.35, shadowOffset: { width: 0, height: 6 }, shadowRadius: 10, elevation: 6,
  },
  emptyText: { color: "#432d1d", fontSize: 14, fontWeight: "700", textAlign: "center" },
  emptyRetryBtn: { paddingHorizontal: 14, paddingVertical: 6 },
  scene: { flexDirection: "row", flexGrow: 1, justifyContent: "center", alignItems: "center" },
  paper: { backgroundColor: "#fff3d6", borderColor: "#422d26", justifyContent: "center" },
  details: { position: "relative", width: "94%", maxWidth: 620, padding: 18, borderRadius: 16, gap: 12, marginVertical: 18 },
  plaque: { alignSelf: "center", backgroundColor: "#493024", borderColor: "#f3c37d", borderWidth: 1,
    flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 6, paddingHorizontal: 6 },
  light: { width: 7, height: 7, borderRadius: 4 },
});
