import type { OptimisticExplicitTarget, OptimisticImageAttachment } from "./secretary-optimistic-send";

export type ScreenDraft = {
  workspaceId: string | null;
  text: string;
  images: readonly OptimisticImageAttachment[];
};

export function hasDraft(draft: ScreenDraft) {
  return !!draft.text || draft.images.length > 0;
}

// Scoped to a host session. Neither attachments nor navigation requests go to disk.
export class ScreenDrafts {
  current: ScreenDraft = { workspaceId: null, text: "", images: [] };
  private parked: ScreenDraft[] = [];

  save(draft: ScreenDraft) {
    this.current = hasDraft(draft) ? draft : { workspaceId: null, text: "", images: [] };
  }

  switchTo(workspaceId: string | null) {
    if (this.current.workspaceId === workspaceId) return this.current;
    if (hasDraft(this.current)) this.parked.push(this.current);
    const index = this.parked.findIndex(draft => draft.workspaceId === workspaceId);
    this.current = index < 0 ? { workspaceId, text: "", images: [] } : this.parked.splice(index, 1)[0];
    return this.current;
  }

  get previous() {
    return this.parked.at(-1);
  }

  restore() {
    if (!hasDraft(this.current) && this.previous) this.current = this.parked.pop()!;
    return this.current;
  }
}

const sessions = new WeakMap<object, ScreenDrafts>();

export function screenDrafts(session: object) {
  let drafts = sessions.get(session);
  if (!drafts) {
    drafts = new ScreenDrafts();
    sessions.set(session, drafts);
  }
  return drafts;
}

// A missing Leader must never turn into an implicit send to the Secretary.
type Candidate = { workspaceId: string; workspaceTitle: string; agentId?: string | null };
export function screenRecipient(
  workspaceId: string | null,
  mentions: readonly Candidate[],
  inbox: readonly Candidate[],
): OptimisticExplicitTarget | null {
  if (!workspaceId) return null;
  const matches = (entry: Candidate) => entry.workspaceId === workspaceId && !!entry.agentId;
  const target = mentions.find(matches) ?? inbox.find(matches);
  return target?.agentId ? { workspaceId, agentId: target.agentId, workspaceTitle: target.workspaceTitle } : null;
}
