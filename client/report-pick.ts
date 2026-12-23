// Pure logic for the fixed screenshot place: which figure does the selected criterion show?

interface ShotLike { criterionIds?: readonly string[] }
interface CriterionLike { id: string }

export interface PickState {
  /** selected criterion row (also the expanded one) */
  selected: number | null;
  /** which of the selected criterion's figures is shown (0-based) */
  pick: number;
  /** report screenshot index currently on the stage; kept when a criterion has no figure */
  shown: number | null;
}

/** Indexes (into report.screenshots) of the figures tied to a criterion, in report order. */
export const shotIndexesFor = (shots: readonly ShotLike[], criterionId: string): number[] =>
  shots.flatMap((s, i) => (s.criterionIds?.includes(criterionId) ? [i] : []));

/** Default row: first one waiting on the user, else the first with a figure, else none. */
export function defaultSelection(
  criteria: readonly CriterionLike[], waiting: readonly boolean[], shots: readonly ShotLike[],
): number | null {
  const wait = waiting.findIndex(Boolean);
  if (wait >= 0) return wait;
  const withShot = criteria.findIndex((c) => shotIndexesFor(shots, c.id).length > 0);
  return withShot >= 0 ? withShot : null;
}

/** Stage content for a selection: its first figure, or keep what was there (never blank the stage). */
function stageFor(
  selected: number | null, pick: number, criteria: readonly CriterionLike[], shots: readonly ShotLike[], previous: number | null,
): number | null {
  if (shots.length === 0) return null;
  const own = selected === null ? [] : shotIndexesFor(shots, criteria[selected]?.id ?? "");
  if (own.length > 0) return own[Math.min(Math.max(pick, 0), own.length - 1)];
  return previous !== null && previous < shots.length ? previous : 0;
}

export function initPick(
  criteria: readonly CriterionLike[], waiting: readonly boolean[], shots: readonly ShotLike[],
): PickState {
  const selected = defaultSelection(criteria, waiting, shots);
  return { selected, pick: 0, shown: stageFor(selected, 0, criteria, shots, null) };
}

export function selectRow(
  state: PickState, index: number, criteria: readonly CriterionLike[], shots: readonly ShotLike[],
): PickState {
  if (index < 0 || index >= criteria.length) return state;
  if (index === state.selected) return state;
  return { selected: index, pick: 0, shown: stageFor(index, 0, criteria, shots, state.shown) };
}

export function pickFigure(
  state: PickState, pick: number, criteria: readonly CriterionLike[], shots: readonly ShotLike[],
): PickState {
  return { ...state, pick, shown: stageFor(state.selected, pick, criteria, shots, state.shown) };
}

export interface StageView {
  /** figures of the selected criterion (for the 图1 / 图2 switch) */
  indexes: number[];
  /** the selected criterion has no figure; the stage keeps the previous one */
  noShot: boolean;
}

export function stageView(
  state: PickState, criteria: readonly CriterionLike[], shots: readonly ShotLike[],
): StageView {
  const indexes = state.selected === null ? [] : shotIndexesFor(shots, criteria[state.selected]?.id ?? "");
  return { indexes, noShot: shots.length > 0 && state.selected !== null && indexes.length === 0 };
}
