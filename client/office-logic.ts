import type { OfficeAction, OfficeEntry, OfficeState, OfficeStep } from "../shared/office";

export type OfficeImage = { data: string; mimeType: string };
export type OfficeDraft = {
  text: string;
  reference?: string;
  recipient?: string;
  // A recovered wire request already includes the lecture reference and may
  // only confirm the proposal visible at its original submission.
  recovered?: { proposalId?: string; reference?: string };
  images?: OfficeImage[];
};
export const emptyDraft: OfficeDraft = { text: "" };

export function hasDraftContent(draft: OfficeDraft): boolean {
  return !!(draft.text || draft.reference || draft.images?.length);
}

export function withDraftImages(
  current: OfficeDraft,
  images: OfficeImage[],
  recipient: string,
): OfficeDraft {
  const nextImages = images.length ? images : undefined;
  const next: OfficeDraft = {
    ...current,
    images: nextImages,
    recipient: current.recipient ?? (nextImages ? recipient : undefined),
  };
  return hasDraftContent(next) ? next : emptyDraft;
}

export function removeDraftImage(current: OfficeDraft, index: number): OfficeDraft {
  if (!current.images?.length || index < 0 || index >= current.images.length) return current;
  const nextImages = current.images.filter((_, i) => i !== index);
  const next: OfficeDraft = {
    ...current,
    images: nextImages.length ? nextImages : undefined,
  };
  return hasDraftContent(next) ? next : emptyDraft;
}

export function canSendOfficeMessage(params: {
  hasState: boolean;
  busy: boolean;
  imageBusy?: boolean;
  changed: boolean;
  invalid: boolean;
  text: string;
  images?: OfficeImage[];
}): boolean {
  if (!params.hasState || params.imageBusy || params.changed || params.invalid) {
    return false;
  }
  return params.text.length > 0 || (params.images?.length ?? 0) > 0;
}

export function shouldClearDraftAfterSend(
  current: OfficeDraft | undefined,
  submitted: OfficeDraft,
): boolean {
  return current === submitted;
}

export function officeMessage(draft: OfficeDraft, leader: OfficeState["leader"], context?: string,
  progress?: { source: string; index: number }) {
  const text = draft.text.trimStart();
  const secretary = text.startsWith("@秘书");
  const target = secretary ? "secretary" : leader?.id ?? "secretary";
  // Board references end with optional nearby excerpts. Keep the selection and
  // interruption in the same RPC, trimming the trailing excerpt first.
  const reference = draft.recovered && draft.reference === draft.recovered.reference
    ? draft.reference : context
    ? [context, draft.reference].filter(Boolean).join("\n").slice(0, 4000)
    : draft.reference;
  const changed = !!draft.recipient && draft.recipient !== target && !secretary;
  const images = draft.images?.length ? draft.images : undefined;
  return {
    changed,
    input: {
      text: (secretary ? text.slice(3) : text).trim(),
      target,
      ...(progress ? { progress } : {}),
      ...(reference ? { reference } : {}),
      ...(images ? { images } : {}),
    },
  };
}

// A later poll can report a failed turn after the server acknowledged delivery.
// Never restore another client's message or replace a newer draft.
export function recoverableDraft(state: OfficeState | undefined, draft: OfficeDraft,
  sent?: { id: string; draft: OfficeDraft }) {
  if (!state?.error || state.busy || hasDraftContent(draft) || !sent) return;
  if (state.entries.findLast(e => e.role === "user")?.id === sent.id && !answerAfter(state.entries, sent.id)) return sent.draft;
}

export function officeMaterials(entries: OfficeEntry[]) {
  const history = new Map<string, OfficeAction>();
  const sources = new Map<string, string>();
  let source = "";
  let document: OfficeAction | undefined;
  let latest: string | undefined;
  for (const { id, action } of entries) {
    if (!action) continue;
    latest = id;
    if (action.kind === "hide") {
      document = undefined;
      continue;
    }
    if (action.kind === "show" || action.markdown) {
      document = action;
      source = id;
    }
    if (!document?.markdown) continue;
    sources.set(id, source);
    history.set(id, action === document ? action : {
      ...action,
      markdown: document.markdown,
      title: action.title ?? document.title,
    });
  }
  return { history, latest, sources };
}

export type BoardSelection = {
  leader?: string;
  latest?: string;
  open?: string;
};

// Only a new presentation event may override a manual close or a history selection.
export function followBoard(previous: BoardSelection | undefined, leader: string | undefined,
  materials: ReturnType<typeof officeMaterials>): BoardSelection {
  const { latest, history } = materials;
  if (previous && previous.latest === latest && previous.leader === leader) return previous;
  const departed = previous?.leader && !leader && (!latest || history.get(latest)?.kind !== "show");
  const open = !departed && latest && previous?.latest !== latest && history.has(latest) ? latest : undefined;
  return { leader, latest, open };
}

export type Player = BoardSelection & {
  index: number;
  mode: "auto" | "manual" | "held" | "ended";
  speed: number;
  question?: string;
  livePoint?: boolean;
  fresh?: boolean;
};
type Materials = ReturnType<typeof officeMaterials>;

export function selectMaterial(board: BoardSelection, speed = 1, autoplay = false): Player {
  return { ...board, fresh: autoplay, livePoint: false, index: 0, speed, mode: autoplay ? "auto" : "manual", question: undefined };
}

// Re-opening the same material (e.g. returning from the work panel) keeps the current
// paragraph and playback speed; opening a different material or closing resets via selectMaterial.
export function openMaterialPlayer(prev: Player | undefined, id?: string): Player | undefined {
  if (!prev) return prev;
  if (id && prev.open === id) return prev;
  return selectMaterial({ ...prev, open: id }, prev.speed);
}

// A point is a temporary detour. Keep the original show and its cursor independent
// of the action currently visible on the board.
export function syncPlayer(previous: Player | undefined, leader: string | undefined, materials: Materials, live = true): Player {
  const board = followBoard(previous, leader, materials);
  if (previous && board === previous) return previous;
  const source = board.open && materials.sources.get(board.open);
  if (previous?.open && source && source !== board.open && previous.leader === leader &&
      materials.sources.get(previous.open) === source && materials.history.get(source)?.steps) {
    return { ...previous, ...board, livePoint: true, mode: previous.question ? previous.mode :
      previous.mode === "auto" ? "held" : previous.mode };
  }
  // Cold snapshots are history. Only a newly observed show starts automatically.
  return selectMaterial(board, previous?.speed, live && !!previous && source === board.open && !!source);
}

export function lectureProgress(player: Player | undefined, materials: Materials) {
  if (!player?.open || !player.latest) return;
  const source = materials.sources.get(player.open);
  if (!source || isHistoryPoint(player, source) || materials.sources.get(player.latest) !== source ||
      !materials.history.get(source)?.steps?.[player.index]) return;
  return { source, index: player.index };
}

export function preparation(state: OfficeState, player: Player, attempted?: string) {
  const last = state.entries.at(-1);
  if (!player.fresh || player.mode !== "auto" || player.question || !state.leader ||
      player.leader !== state.leader.id || state.busy || state.preparing || last?.role !== "leader" ||
      last.id !== player.open || last.id !== player.latest || last.id === attempted ||
      last.action?.kind !== "show" || !last.action.more || !last.action.steps?.length) return;
  return { text: "继续备讲", target: state.leader.id, prepare: last.id };
}

export function stepAction(action: OfficeAction, step: OfficeStep): OfficeAction {
  const { anchor, label, x, y, mark } = step;
  if (!anchor?.trim()) {
    return { ...action, anchor: undefined, label, x: undefined, y: undefined, mark: undefined };
  }
  return { ...action, anchor, label, x, y, mark };
}

export function lectureReference(action: OfficeAction | undefined, index: number) {
  const steps = action?.steps;
  const step = steps?.[index];
  if (!step || !steps) return;
  const anchor = step.anchor?.trim();
  const location = anchor ? `（${anchor}）` : "";
  return `讲解《${action?.title?.slice(0, 80) || "材料"}》第 ${index + 1}/${steps.length} 段${location}：${step.text}`.slice(0, 800);
}

export function readingTime(text: string, speed = 1) {
  // Allow a glance at the bubble, then count characters, words and pauses.
  let ms = 650;
  for (const [token] of text.matchAll(/[a-zA-Z0-9]+(?:['’-][a-zA-Z0-9]+)*|[^\s]/gu)) {
    if (/^[a-zA-Z0-9]/.test(token)) ms += Math.max(330, token.length * 55);
    else if (/[。！？.!?…]/.test(token)) ms += 300;
    else if (/\p{P}/u.test(token)) ms += 140;
    else ms += 210;
  }
  return Math.round(Math.max(1400, ms) / speed);
}

// Reserve time to read the first and last lines even when the script overflows.
export function scriptOffset(progress: number, content: number, viewport: number) {
  if (!viewport || content <= viewport) return 0;
  const margin = Math.min(0.18, viewport / content / 2);
  const fraction = Math.max(0, Math.min(1, (progress - margin) / (1 - 2 * margin)));
  return (content - viewport) * fraction;
}

export function answerAfter(entries: OfficeEntry[], question?: string) {
  if (!question) return;
  const i = entries.findIndex(e => e.id === question && e.role === "user");
  if (i < 0) return;
  const answer = entries[i + 1];
  if (answer?.role === "leader" || answer?.role === "secretary") return answer;
}

export function movePlayer(player: Player, source: string, index: number, play = false): Player {
  return { ...player, fresh: false, livePoint: false, open: source, index, question: undefined,
    mode: play || player.mode === "auto" ? "auto" : "manual" };
}

export function advancePlayer(player: Player, source: string, count: number, preparing = false): Player {
  if (player.mode !== "auto") return player;
  if (player.question) return movePlayer(player, source, player.index);
  if (player.index + 1 >= count) return preparing ? player : { ...player, mode: "ended" };
  return movePlayer(player, source, player.index + 1);
}

// Content reflow can move the scroll offset without any gesture.
export function followChat(following: boolean, gap: number, offset: number, gestureStart?: number) {
  if (gap <= 4) return true;
  return following && (gestureStart === undefined || offset >= gestureStart - 2);
}

export function isHistoryPoint(player: Player, source: string) {
  return player.open !== source && !player.livePoint;
}

export function composerShortcut(key: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean }) {
  return !!(key.metaKey || key.ctrlKey || key.altKey);
}

// Store remaining reading work in milliseconds at 1× across speed changes.
export function remainingReading(work: number, elapsed: number, speed: number) {
  return Math.max(0, work - Math.max(0, elapsed) * speed);
}

// Preserve the speaker's introduction and closing remarks around a repeated script.
export function lectureSummary(text: string, steps?: OfficeStep[]) {
  if (!steps?.length) return text;
  const compact = (s: string) => s.replace(/\s/g, "");
  const script = steps.map(step => compact(step.text)).join("");
  if (!script) return text;
  const start = compact(text).indexOf(script);
  if (start < 0) return text;
  let count = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    if (count === start) from = i;
    if (++count === start + script.length) {
      const before = text.slice(0, from);
      const after = text.slice(i + 1);
      // A short step can also occur inside a different word or sentence.
      if (before && !/[\s。！？：:!?]$/.test(before)) return text;
      if (after && !/^\s/.test(after) && !/[。！？.!?]$/.test(script)) return text;
      return [before.trim(), after.trim()].filter(Boolean).join("\n\n");
    }
  }
  return text;
}
