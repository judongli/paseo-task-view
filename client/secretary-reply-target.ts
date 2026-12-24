// Pure state machine deciding who the composer sends to.
//   auto             follow the Leader card currently in view (same as typing "@Leader")
//   secretary_pinned user dismissed the target; stay on the Secretary until a *different* card is focused
//   leader_pinned    user @-picked / quote-replied a Leader; scrolling does not change it

export type ReplyTargetMode = "auto" | "secretary_pinned" | "leader_pinned";

export interface ReplyTargetState {
  readonly mode: ReplyTargetMode;
  /** Card focused when the user dismissed to the Secretary. */
  readonly dismissedCardId: string | null;
  /** Leader chosen explicitly (leader_pinned only). */
  readonly pinnedWorkspaceId: string | null;
}

export type ResolvedReplyTarget =
  | { readonly kind: "leader"; readonly workspaceId: string }
  | { readonly kind: "secretary" };

export const INITIAL_REPLY_TARGET_STATE: ReplyTargetState = {
  mode: "auto",
  dismissedCardId: null,
  pinnedWorkspaceId: null,
};

export interface ReplyTargetContext {
  /** Card currently focused by scroll-spy / ⌥↑↓. */
  readonly focusedCardId: string | null;
  /** Workspaces that can actually be replied to (have an agent). */
  readonly replyableIds: ReadonlySet<string>;
}

/** Release locks that no longer apply (focus moved away / pinned Leader gone). */
export function reconcileReplyTarget(
  state: ReplyTargetState,
  ctx: ReplyTargetContext,
): ReplyTargetState {
  if (state.mode === "secretary_pinned" && ctx.focusedCardId !== state.dismissedCardId) {
    return INITIAL_REPLY_TARGET_STATE;
  }
  if (
    state.mode === "leader_pinned" &&
    (!state.pinnedWorkspaceId || !ctx.replyableIds.has(state.pinnedWorkspaceId))
  ) {
    return INITIAL_REPLY_TARGET_STATE;
  }
  return state;
}

export function resolveReplyTarget(
  state: ReplyTargetState,
  ctx: ReplyTargetContext,
): ResolvedReplyTarget {
  const s = reconcileReplyTarget(state, ctx);
  if (s.mode === "secretary_pinned") return { kind: "secretary" };
  if (s.mode === "leader_pinned" && s.pinnedWorkspaceId) {
    return { kind: "leader", workspaceId: s.pinnedWorkspaceId };
  }
  if (ctx.focusedCardId && ctx.replyableIds.has(ctx.focusedCardId)) {
    return { kind: "leader", workspaceId: ctx.focusedCardId };
  }
  return { kind: "secretary" };
}

/** `×` or Esc on an empty composer: lock to the Secretary at the current position. */
export function dismissToSecretary(
  state: ReplyTargetState,
  ctx: ReplyTargetContext,
): ReplyTargetState {
  if (resolveReplyTarget(state, ctx).kind === "secretary") return state;
  return { mode: "secretary_pinned", dismissedCardId: ctx.focusedCardId, pinnedWorkspaceId: null };
}

/** `@` pick or quote-reply: lock to that Leader. */
export function pinLeader(workspaceId: string): ReplyTargetState {
  return { mode: "leader_pinned", dismissedCardId: null, pinnedWorkspaceId: workspaceId };
}

/** After a send: a one-shot Leader pin falls back to auto; a Secretary lock stays. */
export function afterSend(state: ReplyTargetState): ReplyTargetState {
  return state.mode === "leader_pinned" ? INITIAL_REPLY_TARGET_STATE : state;
}
