import React, { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { arrivals, resumeArrival } from "./office-position";
import { panorama } from "./office-panorama";
import { chair, sideMonitor } from "./office-furniture";
import { officeSpriteArt } from "./office-sprite-art";
import { secretaryStageArt } from "./office-secretary-art";
import { OfficeCat } from "./office-cat";
import { OfficePlanBubble } from "./office-plan-bubble";
import { clampDualPanels, planBubbleLayout } from "./office-plan-bubble-logic";
import { bossDesk, bossLegs, carpet, fern, folder, library, lounge, personBodies } from "./office-stage-art";
import {
  completeVisitorWalk,
  guestWalkLeft,
  initialVisitor,
  leaderCoatPalette,
  leaderSpriteIndex,
  stageGeometry,
  syncVisitor,
  visitorNotice,
  walkFrame,
  type StageLeader,
  type VisitorState,
} from "./office-stage-logic";

const pixels = Platform.OS === "web" ? ({ imageRendering: "pixelated" } as const) : {};
const WALK_DURATION_MS = 2000;
const WALK_STEPS = [0, 3, 6, 3, 0, -3, -6, -3];

function useReduceMotion(active: boolean) {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    if (!active) return;
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((v) => {
      if (live) setReduce(v);
    });
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    return () => {
      live = false;
      sub?.remove();
    };
  }, [active]);
  return reduce;
}

function FloatingSecretary({
  width,
  height,
  animated,
  hasGuest,
}: {
  width: number;
  height: number;
  animated: boolean;
  hasGuest: boolean;
}) {
  const lift = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!animated) return;
    const step = (toValue: number) =>
      Animated.timing(lift, {
        toValue,
        duration: 1400,
        easing: Easing.inOut(Easing.sin),
        useNativeDriver: false,
      });
    const loop = Animated.loop(Animated.sequence([step(1), step(0)]));
    loop.start();
    return () => {
      loop.stop();
      lift.setValue(0);
    };
  }, [animated, lift]);

  // Scale the approved 1440px pose within the existing secretary hit target.
  const unit = height / 185.472;
  // Leave room for the staff tip beside a visitor without moving either hit target.
  const artHeight = (hasGuest ? 166 : 180) * unit;
  const top = (hasGuest ? 10 : 3) * unit;
  const artWidth = artHeight * secretaryStageArt.width / secretaryStageArt.height;
  const center = width / 2 + (hasGuest ? 18 : 29) * unit;
  const translateY = lift.interpolate({ inputRange: [0, 1], outputRange: [0, -4.5 * unit] });
  const opacity = lift.interpolate({ inputRange: [0, 1], outputRange: [0.35, 0.29] });
  const scale = lift.interpolate({ inputRange: [0, 1], outputRange: [1, 0.94] });

  return (
    <View pointerEvents="none" style={{ width, height }}>
      <Animated.View
        style={{
          position: "absolute",
          top: top + artHeight + 16 * unit,
          left: center - 53 * unit,
          width: 106 * unit,
          height: 13 * unit,
          borderRadius: 53 * unit,
          backgroundColor: "#0a101b",
          ...(Platform.OS === "web" ? { filter: `blur(${3 * unit}px)` } : {}),
          opacity,
          transform: [{ scale }],
        }}
      />
      <Animated.View
        style={{
          position: "absolute",
          top,
          left: center - artWidth / 2,
          transform: [{ translateY }],
        }}
      >
        <Image
          accessible={false}
          source={{ uri: secretaryStageArt.uri }}
          resizeMode="contain"
          fadeDuration={0}
          style={{ width: artWidth, height: artHeight }}
        />
      </Animated.View>
    </View>
  );
}

function StagePerson({
  spriteIndex,
  coatPalette,
  frame,
  facingRight,
  width,
  height,
}: {
  spriteIndex: number;
  coatPalette: number;
  frame: number;
  facingRight: boolean;
  width: number;
  height: number;
}) {
  const step = WALK_STEPS[frame] ?? 0;
  const liftPx = (Math.abs(step) === 6 ? 2 : 0) * (height / 84);
  const headHeight = (43 / 84) * height;
  const fullSpriteHeight = (64 / 84) * height;
  const spriteUri = officeSpriteArt[spriteIndex % officeSpriteArt.length];
  const bodySource = personBodies[coatPalette % personBodies.length];

  return (
    <View pointerEvents="none" style={{ width, height }}>
      <View
        style={{
          position: "absolute",
          bottom: -height * 0.03,
          left: width * 0.19,
          width: width * 0.62,
          height: height * 0.09,
          borderRadius: width * 0.31,
          backgroundColor: "#251c1b66",
        }}
      />
      <View
        style={{
          width,
          height,
          transform: [{ scaleX: facingRight ? 1 : -1 }],
        }}
      >
        <View style={{ position: "absolute", inset: 0, overflow: "hidden" }}>
          <Image
            accessible={false}
            source={bodySource}
            resizeMode="stretch"
            fadeDuration={0}
            style={{
              ...pixels,
              width: width * 8,
              height,
              transform: [{ translateX: -frame * width }],
            }}
          />
        </View>
        <View
          style={{
            position: "absolute",
            left: 0,
            top: -liftPx,
            width,
            height: headHeight,
            overflow: "hidden",
          }}
        >
          <Image
            accessible={false}
            source={{ uri: spriteUri }}
            resizeMode="stretch"
            fadeDuration={0}
            style={{
              ...pixels,
              width: width * 5,
              height: fullSpriteHeight,
            }}
          />
        </View>
      </View>
    </View>
  );
}

function NameBadge({
  label,
  interactive = false,
  hovered = false,
  below = false,
  fontSize,
}: {
  label: string;
  interactive?: boolean;
  hovered?: boolean;
  below?: boolean;
  fontSize: number;
}) {
  const bg = interactive ? (hovered ? "#ffe493" : "#fff3cb") : "#5a3724";
  const fg = interactive ? "#58351f" : "#fff6da";
  const border = interactive ? "#553221" : "#392317";
  return (
    <View
      pointerEvents="none"
      style={[
        s.badgeWrap,
        below ? { top: "112%" } : { bottom: "104%" },
      ]}
    >
      <View
        style={[
          s.badge,
          {
            backgroundColor: bg,
            borderColor: border,
            paddingHorizontal: Math.max(6, Math.round(fontSize * 0.72)),
            paddingVertical: Math.max(2, Math.round(fontSize * 0.24)),
            transform: [{ translateY: hovered ? -2 : 0 }],
          },
        ]}
      >
        <Text numberOfLines={1} style={{ color: fg, fontSize, fontWeight: "700" }}>
          {label}
        </Text>
      </View>
    </View>
  );
}

export function OfficeStage({
  hostId,
  confirmed,
  width,
  height,
  leader,
  hydrated,
  cast,
  visible,
  boardOpen,
  chatOpen,
  onOpenWork,
  onToggleChat,
  onOpenRoom,
  onOpenPlans,
  leftPanel,
  rightPanel,
}: {
  width: number;
  height: number;
  hostId: string;
  confirmed: boolean;
  leader: StageLeader | null;
  hydrated: boolean;
  cast?: ReadonlyMap<string, number>;
  visible: boolean;
  boardOpen: boolean;
  chatOpen: boolean;
  onOpenWork: () => void;
  onToggleChat: () => void;
  onOpenRoom: () => void;
  onOpenPlans?: () => void;
  leftPanel?: React.ReactNode;
  rightPanel?: React.ReactNode;
}) {
  const reduceMotion = useReduceMotion(visible);
  const pending = useRef(arrivals.get(hostId));
  const [visitor, setVisitor] = useState<VisitorState>(() =>
    pending.current ? initialVisitor : syncVisitor(initialVisitor, leader, false, reduceMotion)
  );
  const [walkProgress, setWalkProgress] = useState(0);
  const [folderHover, setFolderHover] = useState(false);
  const [secretaryHover, setSecretaryHover] = useState(false);
  const [doorHover, setDoorHover] = useState(false);
  const hydratedOnce = useRef(false);
  const startProgress = useRef(0);

  React.useLayoutEffect(() => {
    if (pending.current) return;
    if (visitor.phase === "entering" && visitor.person) {
      arrivals.set(hostId, { id: visitor.person.id, progress: walkProgress });
    } else {
      arrivals.delete(hostId);
    }
  }, [hostId, visitor, walkProgress]);

  useEffect(() => {
    if (pending.current) {
      if (!confirmed) return;
      const progress = resumeArrival(pending.current, leader?.id);
      pending.current = undefined;
      arrivals.delete(hostId);
      hydratedOnce.current = true;
      if (progress !== undefined && visible && !reduceMotion && leader) {
        startProgress.current = progress;
        setWalkProgress(progress);
        setVisitor({ phase: "entering", person: leader, queued: null });
      } else {
        setVisitor(syncVisitor(initialVisitor, leader, false, reduceMotion));
      }
      return;
    }
    const live = hydratedOnce.current;
    if (hydrated) hydratedOnce.current = true;
    setVisitor((prev) => syncVisitor(prev, leader, live, reduceMotion));
  }, [leader?.id, leader?.name, hydrated, reduceMotion, confirmed, hostId]);

  const walking = visitor.phase === "entering" || visitor.phase === "leaving";
  useEffect(() => {
    if (!walking) {
      setWalkProgress(0);
      return;
    }
    if (reduceMotion || !visible) {
      setVisitor((prev) => completeVisitorWalk(prev));
      return;
    }
    let cancelled = false;
    const start = Date.now() - startProgress.current * WALK_DURATION_MS;
    startProgress.current = 0;
    const timer = setInterval(() => {
      if (cancelled) return;
      const p = Math.min(1, (Date.now() - start) / WALK_DURATION_MS);
      setWalkProgress(p);
      if (p >= 1) {
        clearInterval(timer);
        setWalkProgress(0);
        setVisitor((prev) => completeVisitorWalk(prev));
      }
    }, 33);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [walking, visitor.phase, visitor.person?.id, reduceMotion, visible]);

  const panelOpen = boardOpen || chatOpen;
  const layout = stageGeometry(width, height, boardOpen, chatOpen);
  const { narrow, portrait, sceneWidth, sceneHeight, sceneLeft, sceneTop, sceneCovered, panelCoverStyle } = layout;
  const { boardStyle, chatStyle } = clampDualPanels(
    layout.boardStyle,
    layout.chatStyle,
    height,
    narrow,
    boardOpen,
    chatOpen,
  );
  const badgeFont = Math.max(11, Math.min(15, Math.round(sceneWidth * 0.027)));
  const bubbleLayout = planBubbleLayout({ sceneWidth, sceneHeight, badgeFont, narrow });
  const unit = sceneWidth / 300;
  const personW = sceneWidth * 0.21333;
  const personH = sceneHeight * 0.48;

  const guestSprite = visitor.person ? leaderSpriteIndex(visitor.person.id, cast) : 3;
  const guestCoat = leaderCoatPalette(guestSprite);
  const guestLeft = guestWalkLeft(visitor.phase, walkProgress, sceneLeft, sceneWidth, width, personW);
  const guestFrame = walking ? walkFrame(walkProgress) : 0;
  const notice = visitorNotice(visitor);

  const libW = narrow ? width * 0.19 : Math.min(width * 0.14, height * 0.21);
  const libH = (libW * 121) / 92;
  const fernW = Math.min(width * 0.08, height * 0.13);
  const fernH = (fernW * 90) / 61;
  const loungeW = Math.min(width * 0.24, height * 0.39);
  const loungeH = (loungeW * 100) / 160;
  const catSize = Math.min(width * 0.095, height * 0.14);
  const hideLounge = portrait && (chatOpen || walking);
  const gateW = Math.max(16, Math.min(34, width * 0.023));

  return (
    <View testID="office-stage" style={s.root}>
      {/* Background: horizontally mirrored panorama connecting seamlessly into OfficeRoom */}
      <View pointerEvents="none" style={s.backdrop}>
        <Image
          accessible={false}
          source={panorama}
          resizeMode="stretch"
          fadeDuration={0}
          style={{
            width: "100%",
            height: "100%",
            transform: [{ scaleX: -1 }],
          }}
        />
      </View>

      {/* Office Decor */}
      <View pointerEvents="none" style={s.backdrop}>
        <Image
          accessible={false}
          source={library}
          resizeMode="stretch"
          fadeDuration={0}
          style={{
            ...pixels,
            position: "absolute",
            left: "3%",
            bottom: "61%",
            width: libW,
            height: libH,
          }}
        />
        {!hideLounge && (
          <Image
            accessible={false}
            source={lounge}
            resizeMode="stretch"
            fadeDuration={0}
            style={{
              ...pixels,
              position: "absolute",
              left: narrow ? "48%" : "55%",
              bottom: narrow ? "60%" : "51%",
              width: loungeW,
              height: loungeH,
            }}
          />
        )}
        <Image
          accessible={false}
          source={fern}
          resizeMode="stretch"
          fadeDuration={0}
          style={{
            ...pixels,
            position: "absolute",
            right: "3%",
            bottom: "59%",
            width: fernW,
            height: fernH,
          }}
        />
        <View
          style={{
            position: "absolute",
            left: "64%",
            top: narrow ? "77%" : "70%",
          }}
        >
          <OfficeCat index={3} size={catSize} active={visible && !panelOpen && !reduceMotion} />
        </View>
      </View>

      {/* Main Left-Half Scene: Carpet, Boss Desk, Interactive Folder, Secretary, Invited Leader */}
      <View
        pointerEvents={sceneCovered ? "none" : "box-none"}
        accessibilityElementsHidden={sceneCovered}
        importantForAccessibility={sceneCovered ? "no-hide-descendants" : "auto"}
        style={[
          {
            position: "absolute",
            left: sceneLeft,
            top: sceneTop,
            width: sceneWidth,
            height: sceneHeight,
          },
          sceneCovered && s.sceneHidden,
        ]}
      >
        <Image
          accessible={false}
          source={carpet}
          resizeMode="stretch"
          fadeDuration={0}
          style={{
            ...pixels,
            position: "absolute",
            left: -sceneWidth * 0.01,
            top: sceneHeight * 0.21,
            width: sceneWidth * 1.02,
            height: sceneHeight * 0.83,
          }}
        />

        {/* Boss desk composite: legs shadow -> chair -> boss sprite -> desk -> side monitor */}
        <View pointerEvents="none" style={s.fillAbs}>
          <Image
            accessible={false}
            source={bossLegs}
            resizeMode="stretch"
            fadeDuration={0}
            style={{ ...pixels, ...s.fillAbs }}
          />
          <Image
            accessible={false}
            source={chair}
            resizeMode="stretch"
            fadeDuration={0}
            style={{
              ...pixels,
              position: "absolute",
              left: 22 * unit,
              top: 54 * unit,
              width: 49 * unit,
              height: 62 * unit,
            }}
          />
          <View
            style={{
              position: "absolute",
              left: 25 * unit,
              top: 34 * unit,
              width: 64 * unit,
              height: 64 * unit,
              overflow: "hidden",
            }}
          >
            <Image
              accessible={false}
              source={{ uri: officeSpriteArt[0] }}
              resizeMode="stretch"
              fadeDuration={0}
              style={{
                ...pixels,
                width: 64 * 5 * unit,
                height: 64 * unit,
              }}
            />
          </View>
          <Image
            accessible={false}
            source={bossDesk}
            resizeMode="stretch"
            fadeDuration={0}
            style={{ ...pixels, ...s.fillAbs }}
          />
          <Image
            accessible={false}
            source={sideMonitor}
            resizeMode="stretch"
            fadeDuration={0}
            style={{
              ...pixels,
              position: "absolute",
              left: 89 * unit,
              top: 34 * unit,
              width: 32 * unit,
              height: 35 * unit,
              transform: [{ scaleX: -1 }],
            }}
          />
        </View>

        {/* Boss nameplate */}
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: sceneWidth * 0.19,
            bottom: sceneHeight * 0.8,
            alignItems: "center",
          }}
        >
          <View
            style={[
              s.badge,
              {
                backgroundColor: "#5a3724",
                borderColor: "#392317",
                paddingHorizontal: Math.max(7, Math.round(badgeFont * 0.7)),
                paddingVertical: Math.max(2, Math.round(badgeFont * 0.22)),
                transform: [{ translateX: -14 }],
              },
            ]}
          >
            <Text style={{ color: "#fff6da", fontSize: badgeFont, fontWeight: "700" }}>我</Text>
          </View>
        </View>

        {/* Interactive Folder -> Left Work Panel */}
        <Pressable
          testID="office-stage-folder"
          accessibilityRole="button"
          accessibilityLabel="文件夹 · 打开工作面板"
          onPress={onOpenWork}
          onHoverIn={() => setFolderHover(true)}
          onHoverOut={() => setFolderHover(false)}
          hitSlop={10}
          style={{
            position: "absolute",
            left: sceneWidth * 0.33,
            top: sceneHeight * 0.35,
            width: sceneWidth * 0.14,
            height: sceneHeight * 0.1771,
          }}
        >
          <Image
            accessible={false}
            source={folder}
            resizeMode="stretch"
            fadeDuration={0}
            style={{ ...pixels, width: "100%", height: "100%" }}
          />
          <NameBadge
            label="工作面板"
            interactive
            hovered={folderHover}
            below
            fontSize={badgeFont}
          />
        </Pressable>

        {/* Interactive Secretary -> Right Chat */}
        <Pressable
          testID="office-stage-secretary"
          accessibilityRole="button"
          accessibilityLabel="秘书 · 聊天"
          onPress={onToggleChat}
          onHoverIn={() => setSecretaryHover(true)}
          onHoverOut={() => setSecretaryHover(false)}
          hitSlop={8}
          style={{
            position: "absolute",
            left: sceneWidth * 0.54,
            top: sceneHeight * 0.2,
            width: personW,
            height: personH,
          }}
        >
          <FloatingSecretary
            animated={visible && !panelOpen && !reduceMotion}
            hasGuest={visitor.phase !== "idle"}
            width={personW}
            height={personH}
          />
          <NameBadge label="秘书 · 聊天" interactive hovered={secretaryHover} fontSize={badgeFont} />
        </Pressable>

        {/* Interactive Pixel Thought Bubble above Secretary -> Plans / Schedule */}
        <OfficePlanBubble
          layout={bubbleLayout}
          animated={visible && !reduceMotion}
          onPress={onOpenPlans}
        />

        {/* Standing Invited Leader (inside scene when arrived) */}
        {visitor.phase === "standing" && visitor.person && (
          <View
            testID="office-stage-guest"
            pointerEvents="box-none"
            style={{
              position: "absolute",
              left: guestLeft,
              top: sceneHeight * 0.24,
              width: personW,
              height: personH,
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${visitor.person.name} · 打开聊天`}
              onPress={() => {
                if (!chatOpen) onToggleChat();
              }}
              style={{ width: personW, height: personH }}
            >
              <StagePerson
                spriteIndex={guestSprite}
                coatPalette={guestCoat}
                frame={0}
                facingRight={false}
                width={personW}
                height={personH}
              />
              <NameBadge label={visitor.person.name} fontSize={badgeFont} />
            </Pressable>
          </View>
        )}
      </View>

      {/* Wooden Door Gate separating Boss's Office from Team Panorama (hidden when any panel covers the right edge) */}
      {!panelOpen && (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            right: -gateW / 2,
            top: 0,
            bottom: 0,
            width: gateW,
            backgroundColor: "#fff2b544",
            borderLeftWidth: 1,
            borderRightWidth: 1,
            borderColor: "#80412244",
            zIndex: 3,
          }}
        >
          <View style={[s.pillar, { top: 0, height: "35%" }]} />
          <View style={[s.pillar, { bottom: 0, height: "16%" }]} />
        </View>
      )}

      {/* Clickable Right-Middle Door -> Team Panorama (only when scene is visible / panels collapsed) */}
      {!panelOpen && (
        <Pressable
          testID="office-room-open"
          accessibilityRole="button"
          accessibilityLabel="推门查看团队全景"
          onPress={onOpenRoom}
          onHoverIn={() => setDoorHover(true)}
          onHoverOut={() => setDoorHover(false)}
          hitSlop={{ top: 8, bottom: 8, left: 10, right: 4 }}
          style={({ pressed }) => [
            s.doorHitArea,
            {
              width: Math.max(46, Math.round(gateW * 1.9)),
              backgroundColor: doorHover || pressed ? "#ffe49338" : "transparent",
            },
            pressed && { opacity: 0.9 },
          ]}
        >
          <View
            style={[
              s.doorPlaque,
              {
                backgroundColor: doorHover ? "#ffe493" : "#fff3cb",
                transform: [{ translateX: doorHover ? -2 : 0 }],
              },
            ]}
          >
            <Text numberOfLines={1} style={[s.doorPlaqueText, narrow && s.doorPlaqueTextCompact]}>
              团队 →
            </Text>
          </View>
        </Pressable>
      )}

      {/* Warm wood cover: full stage when scene is covered, right half only on wide single-chat */}
      {panelCoverStyle && (
        <View
          testID="office-stage-panel-cover"
          style={[
            s.panelCover,
            {
              left: panelCoverStyle.left,
              top: panelCoverStyle.top,
              right: 0,
              bottom: 0,
            },
          ]}
        />
      )}

      {/* Left Workbench Panel Overlay (kept mounted to preserve scroll & player state) */}
      {leftPanel && (
        <View
          testID="office-stage-board"
          pointerEvents={boardOpen ? "auto" : "none"}
          accessibilityElementsHidden={!boardOpen}
          importantForAccessibility={boardOpen ? "auto" : "no-hide-descendants"}
          style={[s.panelFrame, boardStyle, !boardOpen && s.panelHidden]}
        >
          {leftPanel}
        </View>
      )}

      {/* Right Chat Panel Overlay (kept mounted to preserve scroll & composer state) */}
      {rightPanel && (
        <View
          testID="office-stage-chat"
          pointerEvents={chatOpen ? "auto" : "none"}
          accessibilityElementsHidden={!chatOpen}
          importantForAccessibility={chatOpen ? "auto" : "no-hide-descendants"}
          style={[s.panelFrame, chatStyle, !chatOpen && s.panelHidden]}
        >
          {rightPanel}
        </View>
      )}

      {/* Unobstructed non-blocking walking leader overlay (never steals focus or blocks panels) */}
      {walking && visitor.person && (
        <View
          testID="office-stage-guest"
          pointerEvents="none"
          style={{
            position: "absolute",
            left: sceneLeft + guestLeft,
            top: sceneTop + sceneHeight * 0.24,
            width: personW,
            height: personH,
            zIndex: 11,
          }}
        >
          <StagePerson
            spriteIndex={guestSprite}
            coatPalette={guestCoat}
            frame={guestFrame}
            facingRight={visitor.phase === "leaving"}
            width={personW}
            height={personH}
          />
          <NameBadge label={visitor.person.name} fontSize={badgeFont} />
        </View>
      )}

      {/* Non-blocking walk status pill */}
      {!!notice && (
        <View
          pointerEvents="none"
          style={[
            s.noticeWrap,
            panelOpen && { top: 12 },
          ]}
        >
          <View testID="office-stage-notice" style={s.notice}>
            <Text style={s.noticeText}>{notice}</Text>
          </View>
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    backgroundColor: "#dfac72",
    overflow: "hidden",
  },
  backdrop: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  fillAbs: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "100%",
  },
  badgeWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
  },
  badge: {
    borderWidth: 2,
    borderRadius: 7,
    shadowColor: "#43281f",
    shadowOpacity: 0.35,
    shadowOffset: { width: 0, height: 3 },
    shadowRadius: 2,
    elevation: 3,
  },
  pillar: {
    position: "absolute",
    left: 0,
    right: 0,
    backgroundColor: "#b67037",
    borderWidth: 2,
    borderColor: "#693a20",
  },
  noticeWrap: {
    position: "absolute",
    top: 16,
    left: 0,
    right: 0,
    alignItems: "center",
    zIndex: 12,
  },
  notice: {
    backgroundColor: "#315744",
    borderWidth: 2,
    borderColor: "#91a571",
    borderRadius: 8,
    paddingHorizontal: 18,
    paddingVertical: 7,
    shadowColor: "#352818",
    shadowOpacity: 0.4,
    shadowOffset: { width: 0, height: 3 },
    shadowRadius: 4,
    elevation: 5,
  },
  noticeText: {
    color: "#fff6da",
    fontSize: 13,
    fontWeight: "700",
  },
  panelCover: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 7,
    backgroundColor: "#744023",
  },
  panelFrame: {
    position: "absolute",
    zIndex: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#caa66e",
    backgroundColor: "#fff8e6",
    overflow: "hidden",
  },
  panelHidden: {
    opacity: 0,
    zIndex: -1,
    ...Platform.select({ web: { visibility: "hidden" } as object }),
  },
  sceneHidden: {
    ...Platform.select({ web: { visibility: "hidden" } as object }),
  },
  doorHitArea: {
    position: "absolute",
    right: 0,
    top: "35%",
    bottom: "16%",
    zIndex: 5,
    alignItems: "flex-end",
    justifyContent: "center",
    paddingRight: 6,
    borderTopLeftRadius: 10,
    borderBottomLeftRadius: 10,
  },
  doorPlaque: {
    borderWidth: 2,
    borderColor: "#553221",
    borderRadius: 7,
    paddingHorizontal: 8,
    paddingVertical: 4,
    shadowColor: "#43281f",
    shadowOpacity: 0.35,
    shadowOffset: { width: 0, height: 3 },
    shadowRadius: 2,
    elevation: 3,
  },
  doorPlaqueText: {
    color: "#58351f",
    fontSize: 12,
    fontWeight: "700",
  },
  doorPlaqueTextCompact: {
    fontSize: 11,
  },
});
