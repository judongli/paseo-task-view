import type { OfficeState } from "../shared/office";
import { spriteCount } from "./office-cast";

export type StageLeader = NonNullable<OfficeState["leader"]>;

export type StagePanels = {
  boardOpen: boolean;
  chatOpen: boolean;
  lastActionId?: string;
  synced?: boolean;
};

export const initialStagePanels: StagePanels = {
  boardOpen: false,
  chatOpen: false,
  lastActionId: undefined,
  synced: false,
};

// Keep user panel choices intact across polls, while ensuring any newly triggered
// board event (show/point) automatically opens the left workbench.
// If an active presentation is already present on initial load, open both workbench
// and chat so the user can immediately follow and interact with it.
export function syncStagePanels(
  prev: StagePanels,
  actionId: string | undefined,
  hydrated = true,
): StagePanels {
  if (!hydrated) return prev;
  if (!prev.synced) {
    if (actionId) {
      return { boardOpen: true, chatOpen: true, lastActionId: actionId, synced: true };
    }
    return { ...prev, synced: true };
  }
  if (actionId === prev.lastActionId) return prev;
  if (actionId) {
    return { ...prev, boardOpen: true, lastActionId: actionId };
  }
  return { ...prev, boardOpen: false, lastActionId: undefined };
}

export function toggleBoardPanel(prev: StagePanels): StagePanels {
  return { ...prev, boardOpen: !prev.boardOpen };
}

export function toggleChatPanel(prev: StagePanels): StagePanels {
  return { ...prev, chatOpen: !prev.chatOpen };
}

export function openBoardForMaterial(prev: StagePanels, actionId: string): StagePanels {
  return { ...prev, boardOpen: true, lastActionId: actionId };
}

export function openChatForReference(prev: StagePanels): StagePanels {
  return { ...prev, chatOpen: true };
}

export function closeBoardPanel(prev: StagePanels): StagePanels {
  return { ...prev, boardOpen: false, lastActionId: undefined };
}

export type LeftPanelTab = "work" | "material";
export type WorkPanelSection = "pending" | "todo" | "plans";

export type OfficeLeftState = {
  panels: StagePanels;
  tab: LeftPanelTab;
  section: WorkPanelSection;
  restoreWorkOnEnd: boolean;
};

export const initialOfficeLeftState: OfficeLeftState = {
  panels: initialStagePanels,
  tab: "work",
  section: "plans",
  restoreWorkOnEnd: false,
};

// Synchronize the left drawer across polls:
// - A newly started presentation auto-switches to the material workbench and remembers
//   if the user was previously looking at the work panel so it can be restored on end.
// - When a presentation ends, restore the work panel if the user came from it or is
//   currently viewing it; otherwise fold the drawer cleanly.
export function syncOfficeLeftState(
  prev: OfficeLeftState,
  actionId: string | undefined,
  hydrated = true,
): OfficeLeftState {
  if (!hydrated) return prev;
  if (!prev.panels.synced) {
    const panels = syncStagePanels(prev.panels, actionId, hydrated);
    if (actionId) {
      return { panels, tab: "material", section: prev.section, restoreWorkOnEnd: false };
    }
    return { ...prev, panels };
  }
  if (actionId === prev.panels.lastActionId) return prev;
  if (actionId) {
    const restoreWorkOnEnd = prev.restoreWorkOnEnd || (prev.panels.boardOpen && prev.tab === "work");
    return {
      panels: { ...prev.panels, boardOpen: true, lastActionId: actionId },
      tab: "material",
      section: prev.section,
      restoreWorkOnEnd,
    };
  }
  if (prev.restoreWorkOnEnd || (prev.panels.boardOpen && prev.tab === "work")) {
    return {
      panels: { ...prev.panels, boardOpen: true, lastActionId: undefined },
      tab: "work",
      section: prev.section,
      restoreWorkOnEnd: false,
    };
  }
  return {
    panels: { ...prev.panels, boardOpen: false, lastActionId: undefined },
    tab: prev.tab,
    section: prev.section,
    restoreWorkOnEnd: false,
  };
}

export function openOfficeWork(prev: OfficeLeftState): OfficeLeftState {
  if (prev.panels.boardOpen && prev.tab === "work") return prev;
  return openOfficePlans(prev);
}

export function toggleOfficeChat(prev: OfficeLeftState): OfficeLeftState {
  return { ...prev, panels: toggleChatPanel(prev.panels) };
}

export function openOfficeMaterial(prev: OfficeLeftState, actionId: string): OfficeLeftState {
  const restoreWorkOnEnd = prev.restoreWorkOnEnd || (prev.panels.boardOpen && prev.tab === "work");
  return {
    ...prev,
    panels: openBoardForMaterial(prev.panels, actionId),
    tab: "material",
    restoreWorkOnEnd,
  };
}

export function openOfficePlans(prev: OfficeLeftState): OfficeLeftState {
  return {
    ...prev,
    panels: { ...prev.panels, boardOpen: true },
    tab: "work",
    section: "plans",
    restoreWorkOnEnd: false,
  };
}

export function openOfficeChatForReference(prev: OfficeLeftState): OfficeLeftState {
  return { ...prev, panels: openChatForReference(prev.panels) };
}

export function closeOfficeBoard(prev: OfficeLeftState): OfficeLeftState {
  if (prev.tab === "material") {
    if (prev.restoreWorkOnEnd) {
      return {
        ...prev,
        panels: { ...prev.panels, boardOpen: true, lastActionId: undefined },
        tab: "work",
        restoreWorkOnEnd: false,
      };
    }
    return { ...prev, panels: closeBoardPanel(prev.panels), restoreWorkOnEnd: false };
  }
  // Closing the work panel independently keeps lastActionId intact so unchanged polls never reopen it.
  return {
    ...prev,
    panels: { ...prev.panels, boardOpen: false },
    restoreWorkOnEnd: false,
  };
}

export function selectOfficeWorkSection(prev: OfficeLeftState, section: WorkPanelSection): OfficeLeftState {
  if (prev.section === section && prev.tab === "work" && prev.panels.boardOpen) return prev;
  return { ...prev, panels: { ...prev.panels, boardOpen: true }, tab: "work", section };
}

export type VisitorPhase = "idle" | "entering" | "standing" | "leaving";

export type VisitorState = {
  phase: VisitorPhase;
  person: StageLeader | null;
  queued: StageLeader | null;
};

export const initialVisitor: VisitorState = {
  phase: "idle",
  person: null,
  queued: null,
};

// Drive the guest sprite purely from real `state.leader` transitions.
// Initial cold snapshots snap into place without blocking or animating;
// live invitations walk in from the right door and departures walk back out.
export function syncVisitor(
  current: VisitorState,
  nextLeader: StageLeader | null,
  hydrated: boolean,
  reduceMotion = false,
): VisitorState {
  if (!hydrated || reduceMotion) {
    if (!nextLeader) {
      return current.phase === "idle" && !current.person ? current : initialVisitor;
    }
    if (current.phase === "standing" && current.person?.id === nextLeader.id && current.person.name === nextLeader.name) {
      return current;
    }
    return { phase: "standing", person: nextLeader, queued: null };
  }

  if (current.phase === "idle") {
    if (!nextLeader) return current;
    return { phase: "entering", person: nextLeader, queued: null };
  }

  if (current.phase === "standing") {
    if (!nextLeader) {
      return { phase: "leaving", person: current.person, queued: null };
    }
    if (current.person?.id === nextLeader.id) {
      if (current.person.name === nextLeader.name) return current;
      return { ...current, person: nextLeader };
    }
    return { phase: "leaving", person: current.person, queued: nextLeader };
  }

  if (current.phase === "entering") {
    if (nextLeader && current.person?.id === nextLeader.id) {
      if (current.person.name === nextLeader.name && !current.queued) return current;
      return { ...current, person: nextLeader, queued: null };
    }
    return { phase: "leaving", person: current.person, queued: nextLeader };
  }

  // current.phase === "leaving"
  if (current.queued?.id === nextLeader?.id && current.queued?.name === nextLeader?.name) {
    return current;
  }
  return { ...current, queued: nextLeader };
}

export function completeVisitorWalk(current: VisitorState): VisitorState {
  if (current.phase === "entering") {
    if (current.queued && current.queued.id !== current.person?.id) {
      return { phase: "leaving", person: current.person, queued: current.queued };
    }
    return current.person ? { phase: "standing", person: current.person, queued: null } : initialVisitor;
  }
  if (current.phase === "leaving") {
    if (current.queued) {
      return { phase: "entering", person: current.queued, queued: null };
    }
    return initialVisitor;
  }
  return current;
}

export function visitorNotice(state: VisitorState): string | undefined {
  if (!state.person) return undefined;
  if (state.phase === "entering") return `${state.person.name} 正在走来`;
  if (state.phase === "leaving") return `${state.person.name} 正在返回工位`;
  return undefined;
}

export function walkFrame(progress: number): number {
  const clamped = Math.max(0, Math.min(1, progress));
  return Math.floor(clamped * 24) % 8;
}

// Compute the guest's x-offset (in scene-local px) during walk-in / walk-out.
// Stand spot is at 75% of scene width; right door is at the right edge of the office.
export function guestWalkLeft(
  phase: VisitorPhase,
  progress: number,
  sceneLeft: number,
  sceneWidth: number,
  officeWidth: number,
  guestWidth: number,
): number {
  const stand = sceneWidth * 0.75;
  if (phase === "standing" || phase === "idle") return stand;
  const door = Math.max(stand + guestWidth, officeWidth - sceneLeft - guestWidth * 0.5);
  const clamped = Math.max(0, Math.min(1, progress));
  const distance = phase === "leaving" ? clamped : 1 - clamped;
  return stand * (1 - distance) + door * distance;
}

// Reuse the room's cast assignment when available so the walking leader
// matches their desk sprite; fall back to a deterministic non-boss/secretary slot.
export function leaderSpriteIndex(leaderId: string, cast?: ReadonlyMap<string, number>): number {
  const assigned = cast?.get(leaderId);
  if (assigned !== undefined) {
    const slot = ((assigned % spriteCount) + spriteCount) % spriteCount;
    return slot < 2 ? slot + 2 : slot;
  }
  let hash = 2166136261;
  for (let i = 0; i < leaderId.length; i++) {
    hash = Math.imul(hash ^ leaderId.charCodeAt(i), 16777619) >>> 0;
  }
  return 2 + (hash % (spriteCount - 2));
}

// Coat palette indices into `personBodies` (0 is reserved for secretary emerald).
const prototypeCoats: Record<number, number> = { 3: 1, 5: 2, 8: 3, 12: 4 };
export function leaderCoatPalette(spriteIndex: number): number {
  if (spriteIndex === 1) return 0;
  return prototypeCoats[spriteIndex] ?? 1 + (Math.abs(spriteIndex) % 4);
}

export type StageLayout = {
  narrow: boolean;
  portrait: boolean;
  toolbarHeight: number;
  sceneWidth: number;
  sceneHeight: number;
  sceneLeft: number;
  sceneTop: number;
  sceneCovered: boolean;
  panelCoverStyle: { left: number; top: number; width: number; height: number } | null;
  boardStyle: { left: number; top: number; width: number; height: number };
  chatStyle: { left: number; top: number; width: number; height: number };
};

export function stageGeometry(width: number, height: number, boardOpen: boolean, chatOpen: boolean): StageLayout {
  const w = Math.max(320, width);
  const sceneH = Math.max(400, height);
  const panelH = Math.max(200, height);
  const narrow = w < 760;
  const portrait = narrow && panelH > w;
  const toolbarHeight = 0;

  // Scene aspect ratio is 300/175 (matches prototype/office-stage/stage.css).
  let sceneWidth: number;
  let sceneCenterX: number;
  let sceneCenterY: number;
  if (narrow) {
    sceneWidth = Math.min(w * 0.82, sceneH * 0.82);
    sceneCenterX = w * 0.43;
    sceneCenterY = sceneH * 0.59;
  } else {
    sceneWidth = Math.min(w * 0.46, sceneH * 0.83);
    sceneCenterX = w * 0.25;
    sceneCenterY = sceneH * 0.59;
  }
  const sceneHeight = (sceneWidth * 175) / 300;
  const sceneLeft = sceneCenterX - sceneWidth / 2;
  const sceneTop = sceneCenterY - sceneHeight / 2;

  // Full-coverage panel layout reaching the top with only the warm wood frame (#744023) inset.
  const inset = narrow ? 3 : 4;
  const gap = 4;
  const panelTop = inset;
  const fullPanelW = Math.max(200, w - inset * 2);
  const fullPanelH = Math.max(120, panelH - panelTop - inset);
  const panelOpen = boardOpen || chatOpen;
  const dualOpen = boardOpen && chatOpen;
  const sceneCovered = boardOpen || (narrow && chatOpen);

  let boardStyle: StageLayout["boardStyle"];
  let chatStyle: StageLayout["chatStyle"];
  let panelCoverStyle: StageLayout["panelCoverStyle"] = null;

  if (!narrow) {
    const innerW = Math.max(200, fullPanelW - gap);
    const leftW = Math.floor(innerW / 2);
    const rightW = innerW - leftW;
    // On wide viewports (>= 760), chat always keeps the dual-column right geometry
    // so opening/closing the left work/material panel never shifts or resizes chat.
    chatStyle = { left: inset + leftW + gap, top: panelTop, width: rightW, height: fullPanelH };
    boardStyle = dualOpen
      ? { left: inset, top: panelTop, width: leftW, height: fullPanelH }
      : { left: inset, top: panelTop, width: fullPanelW, height: fullPanelH };

    if (sceneCovered) {
      panelCoverStyle = { left: 0, top: 0, width: w, height: panelH };
    } else if (chatOpen) {
      const coverLeft = chatStyle.left - gap;
      panelCoverStyle = { left: coverLeft, top: 0, width: w - coverLeft, height: panelH };
    }
  } else if (dualOpen) {
    const innerH = Math.max(120, fullPanelH - gap);
    const topH = Math.floor(innerH / 2);
    const bottomH = innerH - topH;
    boardStyle = { left: inset, top: panelTop, width: fullPanelW, height: topH };
    chatStyle = { left: inset, top: panelTop + topH + gap, width: fullPanelW, height: bottomH };
    panelCoverStyle = { left: 0, top: 0, width: w, height: panelH };
  } else {
    boardStyle = { left: inset, top: panelTop, width: fullPanelW, height: fullPanelH };
    chatStyle = { left: inset, top: panelTop, width: fullPanelW, height: fullPanelH };
    if (panelOpen) {
      panelCoverStyle = { left: 0, top: 0, width: w, height: panelH };
    }
  }

  return {
    narrow,
    portrait,
    toolbarHeight,
    sceneWidth,
    sceneHeight,
    sceneLeft,
    sceneTop,
    sceneCovered,
    panelCoverStyle,
    boardStyle,
    chatStyle,
  };
}
