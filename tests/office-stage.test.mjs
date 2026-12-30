import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  closeBoardPanel,
  completeVisitorWalk,
  guestWalkLeft,
  initialStagePanels,
  initialVisitor,
  leaderCoatPalette,
  leaderSpriteIndex,
  openBoardForMaterial,
  openChatForReference,
  stageGeometry,
  syncStagePanels,
  syncVisitor,
  toggleBoardPanel,
  toggleChatPanel,
  visitorNotice,
  walkFrame,
} from "../client/office-stage-logic.ts";
import {
  bossDesk,
  bossLegs,
  carpet,
  fern,
  folder,
  library,
  lounge,
  personBodies,
  sprout,
} from "../client/office-stage-art.ts";
import { officeCatArt } from "../client/office-cat-art.ts";
import { secretaryAvatarArt, secretaryStageArt } from "../client/office-secretary-art.ts";

test("stage panels start closed on idle load, open both on initial live presentation, and auto-open on new events", () => {
  let panels = initialStagePanels;
  assert.deepEqual(panels, { boardOpen: false, chatOpen: false, lastActionId: undefined, synced: false });

  // Before hydration, nothing changes.
  assert.equal(syncStagePanels(panels, undefined, false), panels);

  // Idle load (no action) keeps both panels closed.
  panels = syncStagePanels(panels, undefined, true);
  assert.equal(panels.boardOpen, false);
  assert.equal(panels.chatOpen, false);
  assert.equal(panels.synced, true);

  // Initial load with an already-active presentation opens both workbench and chat.
  const activeEntry = syncStagePanels(initialStagePanels, "lecture", true);
  assert.equal(activeEntry.boardOpen, true);
  assert.equal(activeEntry.chatOpen, true);
  assert.equal(activeEntry.lastActionId, "lecture");

  // User opens workbench manually (even with no material yet); unchanged polls keep it open.
  panels = toggleBoardPanel(panels);
  assert.equal(panels.boardOpen, true);
  assert.equal(panels.chatOpen, false);
  assert.equal(syncStagePanels(panels, undefined, true), panels);

  // User also opens right chat -> dual open.
  panels = toggleChatPanel(panels);
  assert.equal(panels.boardOpen, true);
  assert.equal(panels.chatOpen, true);

  // User folds workbench -> chat stays open.
  panels = toggleBoardPanel(panels);
  assert.equal(panels.boardOpen, false);
  assert.equal(panels.chatOpen, true);

  // Server emits a new show event -> workbench automatically opens.
  panels = syncStagePanels(panels, "show-1", true);
  assert.equal(panels.boardOpen, true);
  assert.equal(panels.chatOpen, true);
  assert.equal(panels.lastActionId, "show-1");

  // User folds workbench again; same poll does not reopen it.
  panels = toggleBoardPanel(panels);
  assert.equal(panels.boardOpen, false);
  assert.equal(syncStagePanels(panels, "show-1", true), panels);

  // New point event arrives -> workbench opens again.
  panels = syncStagePanels(panels, "point-2", true);
  assert.equal(panels.boardOpen, true);
  assert.equal(panels.lastActionId, "point-2");

  // Hide or leader departure clears active action -> workbench folds cleanly.
  panels = syncStagePanels(panels, undefined, true);
  assert.equal(panels.boardOpen, false);
  assert.equal(panels.chatOpen, true);

  // Reference from board opens right chat without closing board.
  panels = openBoardForMaterial({ boardOpen: false, chatOpen: false, synced: true }, "show-3");
  assert.equal(panels.boardOpen, true);
  assert.equal(panels.chatOpen, false);
  panels = openChatForReference(panels);
  assert.equal(panels.boardOpen, true);
  assert.equal(panels.chatOpen, true);

  // Explicit close clears board while keeping chat open.
  panels = closeBoardPanel(panels);
  assert.equal(panels.boardOpen, false);
  assert.equal(panels.chatOpen, true);
});

test("visitor state snaps on cold load and animates walk-in, switch, and departure on live updates", () => {
  const alice = { id: "leader-a", name: "小林" };
  const bob = { id: "leader-b", name: "阿遥" };

  // Cold load with leader present snaps directly to standing (no blocking walk).
  let v = syncVisitor(initialVisitor, alice, false);
  assert.equal(v.phase, "standing");
  assert.deepEqual(v.person, alice);
  assert.equal(visitorNotice(v), undefined);

  // Live departure transitions to leaving, then idle on walk completion.
  v = syncVisitor(v, null, true);
  assert.equal(v.phase, "leaving");
  assert.deepEqual(v.person, alice);
  assert.equal(visitorNotice(v), "小林 正在返回工位");
  v = completeVisitorWalk(v);
  assert.equal(v.phase, "idle");
  assert.equal(v.person, null);

  // Live invitation transitions to entering, then standing on completion.
  v = syncVisitor(v, bob, true);
  assert.equal(v.phase, "entering");
  assert.deepEqual(v.person, bob);
  assert.equal(visitorNotice(v), "阿遥 正在走来");
  v = completeVisitorWalk(v);
  assert.equal(v.phase, "standing");
  assert.deepEqual(v.person, bob);

  // Switching directly from bob to alice walks bob out, then walks alice in.
  v = syncVisitor(v, alice, true);
  assert.equal(v.phase, "leaving");
  assert.deepEqual(v.person, bob);
  assert.deepEqual(v.queued, alice);
  v = completeVisitorWalk(v);
  assert.equal(v.phase, "entering");
  assert.deepEqual(v.person, alice);
  v = completeVisitorWalk(v);
  assert.equal(v.phase, "standing");
  assert.deepEqual(v.person, alice);

  // Reduce-motion snaps immediately even on live updates.
  v = syncVisitor(v, null, true, true);
  assert.equal(v.phase, "idle");
  v = syncVisitor(v, bob, true, true);
  assert.equal(v.phase, "standing");
  assert.deepEqual(v.person, bob);
});

test("guest walk path moves smoothly between right door and stand spot beside secretary", () => {
  const start = guestWalkLeft("entering", 0, 100, 600, 1440, 128);
  const mid = guestWalkLeft("entering", 0.5, 100, 600, 1440, 128);
  const end = guestWalkLeft("entering", 1, 100, 600, 1440, 128);
  assert.equal(end, 600 * 0.75);
  assert(start > mid && mid > end, "entering must walk left from right door to desk");

  const leaveStart = guestWalkLeft("leaving", 0, 100, 600, 1440, 128);
  const leaveEnd = guestWalkLeft("leaving", 1, 100, 600, 1440, 128);
  assert.equal(leaveStart, 600 * 0.75);
  assert.equal(leaveEnd, start);
  assert.equal(walkFrame(0), 0);
  assert.equal(walkFrame(0.5), 4);
});

test("leader sprite reuses room cast while avoiding boss (0) and secretary (1)", () => {
  const cast = new Map([
    ["a", 8],
    ["b", 0],
    ["c", 1],
  ]);
  assert.equal(leaderSpriteIndex("a", cast), 8);
  assert.equal(leaderSpriteIndex("b", cast), 2);
  assert.equal(leaderSpriteIndex("c", cast), 3);
  assert.equal(leaderCoatPalette(1), 0);
  assert.equal(leaderCoatPalette(8), 3);
  const fallback = leaderSpriteIndex("unassigned-leader");
  assert(fallback >= 2 && fallback < 50);
});

test("stage geometry keeps wide single chat anchored in dual right column, preserves full single board and narrow stacking", () => {
  const wideCollapsed = stageGeometry(1440, 900, false, false);
  assert.equal(wideCollapsed.narrow, false);
  assert.equal(wideCollapsed.sceneCovered, false);
  assert.equal(wideCollapsed.panelCoverStyle, null);

  const wideSingleBoard = stageGeometry(1440, 900, true, false);
  assert.equal(wideSingleBoard.narrow, false);
  assert.equal(wideSingleBoard.toolbarHeight, 0);
  assert.equal(wideSingleBoard.sceneCovered, true);
  assert.deepEqual(wideSingleBoard.panelCoverStyle, { left: 0, top: 0, width: 1440, height: 900 });
  assert.equal(wideSingleBoard.boardStyle.left, 4);
  assert.equal(wideSingleBoard.boardStyle.top, 4);
  assert.equal(wideSingleBoard.boardStyle.width, 1432);
  assert.equal(wideSingleBoard.boardStyle.height, 892);

  const wide = stageGeometry(1440, 900, true, true);
  assert.equal(wide.narrow, false);
  assert.equal(wide.sceneCovered, true);
  assert.deepEqual(wide.panelCoverStyle, { left: 0, top: 0, width: 1440, height: 900 });
  assert(wide.boardStyle.left + wide.boardStyle.width < wide.chatStyle.left, "wide panels must not overlap");
  assert.equal(wide.chatStyle.left - (wide.boardStyle.left + wide.boardStyle.width), 4, "tight wood divider between dual wide panels");
  assert.equal(wide.chatStyle.left + wide.chatStyle.width, 1440 - 4, "dual wide panels reach right edge");
  assert(wide.sceneLeft + wide.sceneWidth < wide.chatStyle.left, "desk stays strictly in left half");

  const wideSingleChat = stageGeometry(1440, 900, false, true);
  assert.deepEqual(wideSingleChat.chatStyle, wide.chatStyle, "wide single chat uses exact dual right-column geometry");
  assert.deepEqual(wideSingleBoard.chatStyle, wide.chatStyle, "chat geometry never shifts when toggling board");
  assert.equal(wideSingleChat.sceneCovered, false, "wide single chat leaves left-half scene uncovered and interactive");
  assert.deepEqual(wideSingleChat.panelCoverStyle, {
    left: wide.chatStyle.left - 4,
    top: 0,
    width: 1440 - (wide.chatStyle.left - 4),
    height: 900,
  });
  assert(
    wideSingleChat.sceneLeft + wideSingleChat.sceneWidth < wideSingleChat.panelCoverStyle.left,
    "right-half cover must never overlap left-half interactive scene",
  );

  const phoneDual = stageGeometry(390, 844, true, true);
  assert.equal(phoneDual.narrow, true);
  assert.equal(phoneDual.portrait, true);
  assert.equal(phoneDual.toolbarHeight, 0);
  assert.equal(phoneDual.sceneCovered, true);
  assert.deepEqual(phoneDual.panelCoverStyle, { left: 0, top: 0, width: 390, height: 844 });
  assert.equal(phoneDual.boardStyle.top, 3);
  assert(phoneDual.boardStyle.top + phoneDual.boardStyle.height < phoneDual.chatStyle.top, "narrow dual panels stack vertically");
  assert.equal(phoneDual.chatStyle.top - (phoneDual.boardStyle.top + phoneDual.boardStyle.height), 4, "tight wood divider between dual narrow panels");
  assert.equal(phoneDual.chatStyle.top + phoneDual.chatStyle.height, 844 - 3, "dual narrow panels reach bottom edge");

  const phoneChat = stageGeometry(390, 844, false, true);
  assert.equal(phoneChat.sceneCovered, true);
  assert.deepEqual(phoneChat.panelCoverStyle, { left: 0, top: 0, width: 390, height: 844 });
  assert.equal(phoneChat.chatStyle.left, 3);
  assert.equal(phoneChat.chatStyle.top, 3);
  assert.equal(phoneChat.chatStyle.width, 384);
  assert.equal(phoneChat.chatStyle.height, 838);
});

test("stage geometry handles critical breakpoint (759/760) and odd wide widths without drift or left-scene overlap", () => {
  // 759px: narrow boundary keeps full-width single chat and vertical dual stacking.
  const narrowEdgeChat = stageGeometry(759, 700, false, true);
  assert.equal(narrowEdgeChat.narrow, true);
  assert.equal(narrowEdgeChat.sceneCovered, true);
  assert.deepEqual(narrowEdgeChat.chatStyle, { left: 3, top: 3, width: 753, height: 694 });
  assert.deepEqual(narrowEdgeChat.panelCoverStyle, { left: 0, top: 0, width: 759, height: 700 });

  const narrowEdgeDual = stageGeometry(759, 700, true, true);
  assert.equal(narrowEdgeDual.narrow, true);
  assert.equal(narrowEdgeDual.boardStyle.width, 753);
  assert.equal(narrowEdgeDual.chatStyle.width, 753);
  assert.equal(narrowEdgeDual.chatStyle.top - (narrowEdgeDual.boardStyle.top + narrowEdgeDual.boardStyle.height), 4);
  assert.equal(narrowEdgeDual.chatStyle.top + narrowEdgeDual.chatStyle.height, 700 - 3);

  // Wide breakpoint (760) and odd wide widths (761, 1001, 1441).
  for (const [w, h] of [
    [760, 700],
    [761, 700],
    [1001, 777],
    [1441, 901],
  ]) {
    const singleChat = stageGeometry(w, h, false, true);
    const dual = stageGeometry(w, h, true, true);
    const singleBoard = stageGeometry(w, h, true, false);

    assert.equal(singleChat.narrow, false, `w=${w} must be wide`);
    assert.deepEqual(singleChat.chatStyle, dual.chatStyle, `w=${w}: single chat matches dual right column`);
    assert.deepEqual(singleBoard.chatStyle, dual.chatStyle, `w=${w}: hidden chat keeps dual right column`);
    assert.equal(dual.chatStyle.left - (dual.boardStyle.left + dual.boardStyle.width), 4, `w=${w}: exact 4px divider`);
    assert.equal(dual.chatStyle.left + dual.chatStyle.width, w - 4, `w=${w}: right edge reaches w - inset`);
    assert.equal(singleBoard.boardStyle.width, w - 8, `w=${w}: single board stays full width`);
    assert.equal(singleChat.sceneCovered, false, `w=${w}: left scene stays interactive`);
    assert(singleChat.panelCoverStyle, `w=${w}: right-half cover present`);
    assert.equal(singleChat.panelCoverStyle.left, dual.chatStyle.left - 4, `w=${w}: cover starts at divider`);
    assert.equal(singleChat.panelCoverStyle.left + singleChat.panelCoverStyle.width, w, `w=${w}: cover reaches right edge`);
    assert(
      singleChat.sceneLeft + singleChat.sceneWidth < singleChat.panelCoverStyle.left,
      `w=${w}: right-half cover must stay clear of left scene`,
    );
  }
});

test("office-stage keeps left scene interactive on wide single-chat, hides wooden door when panels open, and preserves keyboard a11y", () => {
  const src = readFileSync(resolve(process.cwd(), "client/office-stage.tsx"), "utf8");
  assert(src.includes("const panelOpen = boardOpen || chatOpen;"), "tracks whether any panel is open");
  assert(src.includes('testID="office-stage-panel-cover"'), "renders opaque warm wood cover over covered area");
  assert(src.includes("left: panelCoverStyle.left"), "positions panel cover from stageGeometry panelCoverStyle");
  assert(!src.includes("office-stage-toolbar"), "removes top toolbar");
  assert(!src.includes("office-nav-board"), "removes top-right workbench nav button");
  assert(!src.includes("office-nav-chat"), "removes top-right chat nav button");
  assert(src.includes("{!panelOpen && (") && src.includes('testID="office-room-open"'), "right-middle door is clickable only when scene is collapsed");
  assert(
    src.includes("Wooden Door Gate separating Boss's Office from Team Panorama (hidden when any panel covers the right edge)"),
    "hides wooden door gate whenever any panel covers the right edge",
  );
  assert(src.includes("onPress={onOpenWork}"), "folder opens work panel directly");
  assert(src.includes('pointerEvents={sceneCovered ? "none" : "box-none"}'), "keeps left scene interactive when not covered");
  assert(src.includes("accessibilityElementsHidden={sceneCovered}"), "hides covered scene from accessibility tree only when covered");
  assert(src.includes("sceneCovered && s.sceneHidden"), "removes covered scene from web keyboard focus order");
  assert(src.includes("zIndex: 11"), "keeps visitor walking overlay above panels");
});

test("private office stage displays the ragdoll cat (index 3) with animation preserved", () => {
  const stageSrc = readFileSync(resolve(process.cwd(), "client/office-stage.tsx"), "utf8");
  const drawPy = readFileSync(resolve(process.cwd(), "assets/office-cats/draw.py"), "utf8");

  const coatComments = [...drawPy.matchAll(/^\s*'[^']+',\s*#\s*(.+)$/gm)].map((m) => m[1].trim());
  assert.equal(coatComments[3], "ragdoll", "coats[3] in draw.py must be ragdoll");

  assert(
    stageSrc.includes("<OfficeCat index={3} size={catSize} active={visible && !panelOpen && !reduceMotion} />"),
    "OfficeStage must render ragdoll cat (index={3}) with active animation wiring",
  );
  assert(!stageSrc.includes("<OfficeCat index={0}"), "OfficeStage must no longer render ginger cat (index={0})");

  assert(officeCatArt[3]?.startsWith("data:image/png;base64,"), "ragdoll art entry must be a valid inline PNG");
  assert.notEqual(officeCatArt[3], officeCatArt[0], "ragdoll art must differ from ginger cat");
});

test("generated stage pixel art exports valid inline PNG data URIs", () => {
  const assets = [sprout, fern, library, carpet, lounge, folder, bossLegs, bossDesk, ...personBodies];
  assert.equal(personBodies.length, 5);
  for (const asset of assets) {
    assert(asset.uri.startsWith("data:image/png;base64,"));
    const bytes = Buffer.from(asset.uri.slice("data:image/png;base64,".length), "base64");
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  }
});

test("V4 secretary art embeds the approved PNGs at their native dimensions", () => {
  for (const [asset, file, width, height] of [
    [secretaryStageArt, "elaina-staff-hover.png", 256, 262],
    [secretaryAvatarArt, "elaina-avatar.png", 128, 128],
  ]) {
    const prefix = "data:image/png;base64,";
    assert(asset.uri.startsWith(prefix));
    const bytes = Buffer.from(asset.uri.slice(prefix.length), "base64");
    assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [width, height]);
    assert.deepEqual([asset.width, asset.height], [width, height]);
    assert.deepEqual(bytes, readFileSync(resolve("assets/office-sprites/elaina", file)));
    if (asset === secretaryStageArt) assert.equal(bytes[25], 6, "stage art must be RGBA");
  }
});

test("V4 secretary floats only on the visible unobstructed stage and uses a dedicated chat portrait", () => {
  const stage = readFileSync(resolve("client/office-stage.tsx"), "utf8");
  const button = stage.slice(stage.indexOf('testID="office-stage-secretary"')).split("</Pressable>")[0];
  assert(button.includes("onPress={onToggleChat}"));
  assert.match(button, /<FloatingSecretary\s+animated=\{visible && !panelOpen && !reduceMotion\}/);
  const floating = stage.slice(stage.indexOf("function FloatingSecretary("), stage.indexOf("function StagePerson("));
  assert(floating.includes("secretaryStageArt.uri"));
  assert(floating.includes("if (!animated) return;"));
  assert(floating.includes("Animated.loop("));
  assert(floating.includes("useNativeDriver: false"));
  assert(floating.includes("loop.stop()") && floating.includes("lift.setValue(0)"));

  const chat = readFileSync(resolve("client/office-chat-panel.tsx"), "utf8");
  const avatar = chat.slice(chat.indexOf("export const OfficePixelAvatar"), chat.indexOf("export const OfficeTurn"));
  assert(avatar.includes("spriteIndex === 1"));
  assert(avatar.includes("secretaryAvatarArt.uri"));
  assert(avatar.includes('resizeMode="cover"'));
  assert(avatar.includes("officeSpriteArt[spriteIndex % officeSpriteArt.length]"));
});
