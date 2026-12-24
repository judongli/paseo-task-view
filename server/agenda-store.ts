import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  agendaDocumentSchema,
  routingReceiptSchema,
  secretaryInboxItemSchema,
  type AgendaBucket,
  type AgendaDocument,
  type AgendaItem,
  type AgendaItemKind,
  type AgendaItemStatus,
  type RoutingReceipt,
} from "../shared/secretary-contracts";

function createEmptyAgenda(): AgendaDocument {
  return {
    revision: 0,
    updatedAt: new Date().toISOString(),
    items: [],
  };
}

type SyncChecklist = (memoRef: NonNullable<AgendaItem["memoRef"]>, checked: boolean) => Promise<unknown>;
const savedFeedItemSchema = secretaryInboxItemSchema.extend({
  summary: z.string().nullish().catch(undefined),
  lastLeaderMessageAt: z.string().nullish().catch(undefined),
});
// Existing read markers stay ISO strings. An explicit "mark unread" must
// survive earlier user replies, but not the next reply or a new read action.
type ReadState = Record<string, string | { unreadAt: string }>;
type SavedFeedItem = z.infer<typeof savedFeedItemSchema>;

export class AgendaStore {
  private readonly filePath: string;
  private readonly readStatePath: string;
  private readonly receiptsPath: string;
  private readonly feedArchivePath: string;
  private cache: AgendaDocument | null = null;
  private readMarkersCache: ReadState | null = null;
  private receiptsCache: RoutingReceipt[] | null = null;
  private feedArchiveCache: Record<string, SavedFeedItem> | null = null;
  private readonly listeners = new Set<(doc: AgendaDocument) => void>();
  private writeLock: Promise<unknown> = Promise.resolve();

  constructor(filePath?: string) {
    this.filePath =
      filePath ?? path.join(os.homedir(), ".paseo", "plugin-data", "paseo-task-view", "agenda.json");
    this.readStatePath = path.join(path.dirname(this.filePath), "secretary-read.json");
    this.receiptsPath = path.join(path.dirname(this.filePath), "secretary-receipts.json");
    this.feedArchivePath = path.join(path.dirname(this.filePath), "secretary-feed.json");
  }

  async getSavedFeedItems(): Promise<Record<string, SavedFeedItem>> {
    if (this.feedArchiveCache) return this.feedArchiveCache;
    try {
      const raw = await readFile(this.feedArchivePath, "utf-8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const valid: Record<string, SavedFeedItem> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          const res = savedFeedItemSchema.safeParse(v);
          if (res.success && res.data.workspaceId === k) valid[k] = res.data;
        }
        this.feedArchiveCache = valid;
        return valid;
      }
    } catch {
      // No saved feed archive yet
    }
    this.feedArchiveCache = {};
    return this.feedArchiveCache;
  }

  async saveFeedItems(items: readonly SavedFeedItem[]): Promise<void> {
    if (items.length === 0) return;
    return this.enqueue(async () => {
      const current = { ...(await this.getSavedFeedItems()) };
      let changed = false;
      for (const item of items) {
        const prev = current[item.workspaceId];
        const messageSource = item.lastLeaderMessage || item.summary ? item : prev;
        const next: SavedFeedItem = {
          ...item,
          // A partial or failed timeline fetch must not erase our fallback.
          lastLeaderMessage: item.lastLeaderMessage ?? prev?.lastLeaderMessage ?? null,
          lastUserMessage: item.lastUserMessage ?? prev?.lastUserMessage ?? null,
          summary: item.summary ?? prev?.summary,
          lastLeaderMessageAt: messageSource?.lastLeaderMessageAt === undefined
            ? messageSource?.updatedAt
            : messageSource.lastLeaderMessageAt,
        };
        if (
          !prev ||
          prev.updatedAt !== next.updatedAt ||
          prev.kind !== next.kind ||
          prev.lastLeaderMessage !== next.lastLeaderMessage ||
          prev.lastUserMessage !== next.lastUserMessage ||
          prev.lastLeaderMessageAt !== next.lastLeaderMessageAt ||
          prev.summary !== next.summary ||
          prev.reportSummary !== next.reportSummary ||
          prev.planProgress !== next.planProgress
        ) {
          current[item.workspaceId] = next;
          changed = true;
        }
      }
      if (!changed) return;
      // Cap archive to latest 30 workspaces by updatedAt
      const entries = Object.entries(current)
        .sort((a, b) => (b[1].updatedAt ?? "").localeCompare(a[1].updatedAt ?? ""))
        .slice(0, 30);
      const trimmed = Object.fromEntries(entries);
      await mkdir(path.dirname(this.feedArchivePath), { recursive: true });
      await writeFile(this.feedArchivePath, `${JSON.stringify(trimmed, null, 2)}\n`, "utf-8");
      this.feedArchiveCache = trimmed;
    });
  }

  async clearReadFeedAndReceipts(workspaceIds: readonly string[]): Promise<number> {
    const idSet = new Set(workspaceIds);
    if (idSet.size === 0) return 0;
    return this.enqueue(async () => {
      const currentFeed = { ...(await this.getSavedFeedItems()) };
      let cleared = 0;
      for (const wsId of idSet) {
        if (wsId in currentFeed) {
          delete currentFeed[wsId];
          cleared++;
        }
      }
      await mkdir(path.dirname(this.feedArchivePath), { recursive: true });
      await writeFile(this.feedArchivePath, `${JSON.stringify(currentFeed, null, 2)}\n`, "utf-8");
      this.feedArchiveCache = currentFeed;

      const currentReceipts = await this.getReceipts();
      const keptReceipts = currentReceipts.filter((r) => !idSet.has(r.targetWorkspaceId));
      if (keptReceipts.length !== currentReceipts.length) {
        await writeFile(this.receiptsPath, `${JSON.stringify(keptReceipts, null, 2)}\n`, "utf-8");
        this.receiptsCache = keptReceipts;
      }
      return cleared;
    });
  }

  async getReceipts(): Promise<RoutingReceipt[]> {
    if (this.receiptsCache) return this.receiptsCache;
    try {
      const raw = await readFile(this.receiptsPath, "utf-8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const valid: RoutingReceipt[] = [];
        for (const entry of parsed) {
          const res = routingReceiptSchema.safeParse(entry);
          if (res.success) valid.push(res.data);
        }
        this.receiptsCache = valid.slice(-40);
        return this.receiptsCache;
      }
    } catch {
      // No receipts yet
    }
    this.receiptsCache = [];
    return this.receiptsCache;
  }

  async appendReceipt(input: Omit<RoutingReceipt, "id" | "createdAt">): Promise<RoutingReceipt> {
    return this.enqueue(async () => {
      const current = await this.getReceipts();
      const receipt: RoutingReceipt = {
        ...input,
        id: `rcpt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        createdAt: new Date().toISOString(),
      };
      const next = [...current, receipt].slice(-40);
      await mkdir(path.dirname(this.receiptsPath), { recursive: true });
      await writeFile(this.receiptsPath, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
      this.receiptsCache = next;
      return receipt;
    });
  }

  async getReadMarkers(): Promise<Record<string, string>> {
    return Object.fromEntries(Object.entries(await this.getReadState())
      .filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  }

  async getReadState(): Promise<ReadState> {
    if (this.readMarkersCache) return this.readMarkersCache;
    try {
      const raw = await readFile(this.readStatePath, "utf-8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        this.readMarkersCache ??= parsed as ReadState;
        return this.readMarkersCache;
      }
    } catch {
      // No read markers yet
    }
    this.readMarkersCache ??= {};
    return this.readMarkersCache;
  }

  private readonly readListeners = new Set<() => void>();

  subscribeReadChanges(listener: () => void) {
    this.readListeners.add(listener);
    return () => this.readListeners.delete(listener);
  }

  async setReadMarker(workspaceId: string, markerAt: string | null, fromTimeline = false): Promise<void> {
    return this.enqueue(async () => {
      const markers = { ...(await this.getReadState()) };
      const previous = markers[workspaceId];
      if (markerAt) {
        if (typeof previous === "string" && Date.parse(previous) >= Date.parse(markerAt)) return;
        if (fromTimeline && typeof previous === "object" && Date.parse(previous.unreadAt) > Date.parse(markerAt)) return;
        markers[workspaceId] = markerAt;
      } else {
        markers[workspaceId] = { unreadAt: new Date().toISOString() };
      }
      await mkdir(path.dirname(this.readStatePath), { recursive: true });
      await writeFile(this.readStatePath, `${JSON.stringify(markers, null, 2)}\n`, "utf-8");
      this.readMarkersCache = markers;
      for (const listener of this.readListeners) listener();
    });
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeLock.then(fn, fn);
    this.writeLock = next.catch(() => undefined);
    return next;
  }

  subscribe(listener: (doc: AgendaDocument) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(doc: AgendaDocument): void {
    for (const listener of this.listeners) {
      try {
        listener(doc);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  async getAgenda(): Promise<AgendaDocument> {
    if (this.cache) return this.cache;
    try {
      const raw = await readFile(this.filePath, "utf-8");
      const parsed = agendaDocumentSchema.parse(JSON.parse(raw));
      return (this.cache ??= parsed);
    } catch {
      return (this.cache ??= createEmptyAgenda());
    }
  }

  private async persist(doc: AgendaDocument): Promise<AgendaDocument> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, `${JSON.stringify(doc, null, 2)}\n`, "utf-8");
    this.cache = doc;
    this.emit(doc);
    return doc;
  }

  async upsertItem(input: {
    id?: string;
    title: string;
    kind?: AgendaItemKind;
    status?: AgendaItemStatus;
    bucket?: AgendaBucket;
    workspaceId?: string | null;
    notes?: string;
    dueLabel?: string;
    memoRef?: AgendaItem["memoRef"];
  }, options?: {
    reuseOpenMemoTask?: boolean;
    syncChecklist?: SyncChecklist;
  }): Promise<{ agenda: AgendaDocument; item: AgendaItem }> {
    return this.enqueue(async () => {
      const current = await this.getAgenda();
      const memoRef = input.memoRef;
      if (options?.reuseOpenMemoTask && memoRef) {
        const item = current.items.find((item) =>
          item.bucket === "today" && item.status !== "done" &&
          item.memoRef?.docId === memoRef.docId && item.memoRef.taskText === memoRef.taskText,
        );
        if (item) return { agenda: current, item };
      }
      const now = new Date().toISOString();
      const targetId = input.id?.trim() || `ag_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const existingIdx = current.items.findIndex((i) => i.id === targetId);
      const existing = existingIdx >= 0 ? current.items[existingIdx] : undefined;

      const resolvedWorkspaceId =
        input.workspaceId !== undefined ? input.workspaceId : (existing?.workspaceId ?? null);
      const resolvedKind: AgendaItemKind =
        input.kind ?? (resolvedWorkspaceId ? "agent" : (existing?.kind ?? "manual"));
      const resolvedStatus: AgendaItemStatus =
        input.status ?? (resolvedWorkspaceId && !existing ? "in_progress" : (existing?.status ?? "todo"));
      let completedAt: AgendaItem["completedAt"] = null;
      if (resolvedStatus === "done") {
        completedAt = existing?.status === "done" ? existing.completedAt : now;
      }

      const item: AgendaItem = {
        id: targetId,
        title: input.title.trim(),
        kind: resolvedKind,
        status: resolvedStatus,
        bucket: input.bucket ?? existing?.bucket ?? "today",
        completedAt,
        workspaceId: resolvedWorkspaceId,
        notes: input.notes !== undefined ? input.notes : (existing?.notes ?? ""),
        dueLabel: input.dueLabel !== undefined ? input.dueLabel : (existing?.dueLabel ?? ""),
        memoRef: input.memoRef !== undefined ? input.memoRef : (existing?.memoRef ?? null),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };

      const nextItems =
        existingIdx >= 0
          ? current.items.map((it, idx) => (idx === existingIdx ? item : it))
          : [item, ...current.items];

      if (item.memoRef && resolvedStatus !== existing?.status &&
          (resolvedStatus === "done" || (existing?.status === "done" && resolvedStatus === "todo"))) {
        await options?.syncChecklist?.(item.memoRef, resolvedStatus === "done");
      }
      const agenda = await this.persist({
        revision: current.revision + 1,
        updatedAt: now,
        items: nextItems,
      });
      return { agenda, item };
    });
  }

  async deleteItem(id: string): Promise<AgendaDocument> {
    return this.enqueue(async () => {
      const current = await this.getAgenda();
      const now = new Date().toISOString();
      const nextItems = current.items.filter((i) => i.id !== id);
      if (nextItems.length === current.items.length) return current;
      return this.persist({
        revision: current.revision + 1,
        updatedAt: now,
        items: nextItems,
      });
    });
  }

  async completeByWorkspaceId(workspaceId: string, syncChecklist?: SyncChecklist): Promise<AgendaItem[]> {
    return this.enqueue(async () => {
      const current = await this.getAgenda();
      const completed: AgendaItem[] = [];
      const now = new Date().toISOString();
      const nextItems = current.items.map((item) => {
        if (item.workspaceId === workspaceId && item.status !== "done") {
          const next = { ...item, status: "done" as const, completedAt: now, updatedAt: now };
          completed.push(next);
          return next;
        }
        return item;
      });
      if (completed.length === 0) return completed;
      if (syncChecklist) {
        await Promise.all(completed.flatMap(({ memoRef }) => memoRef ? [syncChecklist(memoRef, true)] : []));
      }
      await this.persist({
        revision: current.revision + 1,
        updatedAt: now,
        items: nextItems,
      });
      return completed;
    });
  }
}
