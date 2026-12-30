import type { OfficeState } from "../shared/office";
import type { OfficeDraft, officeMessage } from "./office-logic";

export type Submission = {
  clientId: string;
  draft: OfficeDraft;
  input: ReturnType<typeof officeMessage>["input"] & { proposalId?: string };
  error?: string;
};

export function createSubmission(draft: OfficeDraft, input: Submission["input"], visibleProposal?: string): Submission {
  const clientId = globalThis.crypto?.randomUUID?.() ??
    `office-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${++sequence}`;
  const proposalId = draft.recovered ? draft.recovered.proposalId : visibleProposal;
  return { clientId, draft, input: { ...input, ...(proposalId ? { proposalId } : {}) } };
}

let sequence = 0;

// Compare at cache write time, including GETs already in flight when a mutation returns.
export class OfficeSnapshots {
  private applied = 0;
  private orders = new WeakMap<OfficeState, number>();

  async request(call: () => Promise<OfficeState>) {
    const order = ++sequence;
    const result = await call();
    this.orders.set(result, order);
    return result;
  }

  choose(current: OfficeState | undefined, next: OfficeState) {
    const order = this.orders.get(next) ?? 0;
    if (current && (current.revision !== undefined
      ? next.revision === undefined || next.revision < current.revision
      : next.revision === undefined && order < this.applied)) return current;
    this.applied = Math.max(order, this.applied);
    return next;
  }
}

// Keep unacknowledged payloads across panel and screen remounts, scoped to one host.
export class OfficeOutbox {
  readonly snapshots = new OfficeSnapshots();
  readonly restored = new Set<string>();
  private rows: Submission[] = [];
  private listeners = new Set<() => void>();
  get = () => this.rows;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(rows: Submission[]) {
    this.rows = rows;
    for (const notify of this.listeners) notify();
  }

  remove(id: string) {
    this.update(this.rows.filter(row => row.clientId !== id));
  }

  // Recovery is non-destructive. Only acknowledge the record once the editor
  // has actually accepted it. Retrying cleanup must never replace newer work.
  async restore(clientId: string, read: () => Promise<Submission["input"] & { clientId?: string }>,
    install: (input: Submission["input"]) => boolean, dismiss: () => Promise<OfficeState>) {
    if (!this.restored.has(clientId)) {
      const original = await officeRequest(read());
      if (original.clientId !== clientId) throw new Error("返回的消息与所选记录不符");
      if (!install(original)) throw new Error("草稿已变更，未覆盖。可稍后再次取回。");
      this.restored.add(clientId);
    }
    return this.snapshots.request(() => officeRequest(dismiss()));
  }

  private tail = Promise.resolve();
  private confirm?: { id: string; finish: () => void };

  reconcile(state: OfficeState) {
    const ids = acknowledged(state);
    for (const id of this.restored) {
      if (!state.failed?.some(row => row.clientId === id)) this.restored.delete(id);
    }
    if (this.confirm && ids.has(this.confirm.id)) this.confirm.finish();
    if (this.rows.some(row => ids.has(row.clientId))) {
      this.update(this.rows.filter(row => !ids.has(row.clientId)));
    }
  }

  deliver(item: Submission, send: (input: Submission["input"] & { clientId: string }) => Promise<OfficeState>,
    accept: (state: OfficeState) => void, refresh: () => void, timeoutMs = 20000) {
    const { clientId, input } = item;
    const existing = this.rows.find(row => row.clientId === clientId);
    if (existing && !existing.error) return this.tail;
    const active = { ...item, error: undefined };
    this.update([...this.rows.filter(row => row !== existing), active]);

    const run = async () => {
      if (!this.rows.includes(active)) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const confirmation = new Promise<undefined>((resolve, reject) => {
        this.confirm = { id: clientId, finish: () => resolve(undefined) };
        timer = setTimeout(() => reject(new Error("确认超时，可按原消息重试")), timeoutMs);
      });
      try {
        const request = this.snapshots.request(() => send({ ...input, clientId }));
        const result = await Promise.race([request, confirmation]);
        if (result) {
          accept(result);
          this.remove(clientId);
        }
      } catch (cause) {
        const error = (cause instanceof Error ? cause.message : String(cause)) || "未收到确认";
        this.update(this.rows.map(row => row === active ? { ...item, error } : row));
        refresh();
      } finally {
        clearTimeout(timer);
        this.confirm = undefined;
      }
    };
    this.tail = this.tail.then(run, run);
    return this.tail;
  }
}

const hosts = new Map<string, OfficeOutbox>();
export function officeOutbox(hostId: string) {
  let box = hosts.get(hostId);
  if (!box) hosts.set(hostId, box = new OfficeOutbox());
  return box;
}

function acknowledged(state?: OfficeState) {
  const ids = new Set(state?.queue?.map(row => row.clientId));
  for (const item of state?.failed ?? []) ids.add(item.clientId);
  for (const entry of state?.entries ?? []) {
    if (entry.role === "user" && entry.clientId) ids.add(entry.clientId);
  }
  return ids;
}

export function officeQueue(state: OfficeState | undefined, local: Submission[]) {
  const ids = acknowledged(state);
  return [
    ...(state?.queue ?? []).map(row => ({ ...row, local: undefined })),
    ...local.filter(row => !ids.has(row.clientId)).map(item => ({
      clientId: item.clientId, target: item.input.target, text: item.input.text,
      imageCount: item.input.images?.length ?? 0, local: item,
    })),
  ];
}

export async function officeRequest<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("请求超时")), 20000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

export function recoveredOfficeDraft(input: Submission["input"], leader: OfficeState["leader"]): OfficeDraft {
  return {
    recipient: input.target,
    recovered: { proposalId: input.proposalId, reference: input.reference },
    text: input.target === "secretary" && leader ? "@秘书 " + input.text : input.text,
    images: input.images,
    reference: input.reference,
  };
}
