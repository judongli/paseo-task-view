export interface OptimisticImageAttachment {
  id: string;
  dataUrl: string;
  data: string;
  mimeType: string;
}

export interface OptimisticExplicitTarget {
  workspaceId: string;
  agentId: string;
  workspaceTitle: string;
}

export type OptimisticPendingMode = "explicit" | "secretary";

export type OptimisticSendPhase =
  | {
      kind: "pending";
      mode: OptimisticPendingMode;
      targetTitle: string | null;
    }
  | {
      kind: "delivered";
      routedTo: "leader" | "secretary";
      via: "jev" | "quote" | "fallback";
      targetWorkspaceId: string | null;
      targetTitle: string | null;
      confidence: number | null;
      latencyMs: number | null;
      jevError: string | null;
    }
  | {
      kind: "failed";
      error: string;
    };

export interface OptimisticSendEntry {
  id: string;
  createdAt: string;
  rawText: string;
  displayText: string;
  images: readonly OptimisticImageAttachment[];
  explicitTarget: OptimisticExplicitTarget | null;
  phase: OptimisticSendPhase;
}

export interface SendMessageRpcResultLike {
  routedTo: "leader" | "secretary";
  via: "jev" | "quote" | "fallback";
  targetWorkspaceId: string | null;
  targetTitle: string | null;
  confidence: number | null;
  latencyMs: number | null;
  jevError: string | null;
}

export interface ReceiptLike {
  text: string;
  targetWorkspaceId: string;
  createdAt: string;
}

export interface SecretaryMessageLike {
  role: string;
  text: string;
  timestamp?: string | null;
}

const DEDUP_CLOCK_SKEW_MS = 10_000;

export function determinePendingMode(params: {
  explicitTarget: OptimisticExplicitTarget | null;
}): OptimisticPendingMode {
  return params.explicitTarget ? "explicit" : "secretary";
}

export function formatOptimisticDisplayText(rawText: string, imageCount: number): string {
  const clean = rawText.trim();
  if (imageCount <= 0) return clean;
  if (!clean) return imageCount === 1 ? "[图片]" : `[${imageCount} 张图片]`;
  return `${clean} [${imageCount} 张图片]`;
}

export function getPendingStatusLabel(
  phase: Extract<OptimisticSendPhase, { kind: "pending" }>,
): string {
  if (phase.mode === "explicit") {
    return `正在发给「${phase.targetTitle ?? "Leader"}」…`;
  }
  return "正在发给 ✦ 秘书…";
}

export function createOptimisticSendEntry(params: {
  id: string;
  createdAt: string;
  rawText: string;
  images: readonly OptimisticImageAttachment[];
  explicitTarget: OptimisticExplicitTarget | null;
}): OptimisticSendEntry {
  const mode = determinePendingMode({ explicitTarget: params.explicitTarget });
  return {
    id: params.id,
    createdAt: params.createdAt,
    rawText: params.rawText.trim(),
    displayText: formatOptimisticDisplayText(params.rawText, params.images.length),
    images: params.images,
    explicitTarget: params.explicitTarget,
    phase: {
      kind: "pending",
      mode,
      targetTitle: params.explicitTarget?.workspaceTitle ?? null,
    },
  };
}

export function settleOptimisticSendEntry(
  entry: OptimisticSendEntry,
  res: SendMessageRpcResultLike,
): OptimisticSendEntry {
  return {
    ...entry,
    phase: {
      kind: "delivered",
      routedTo: res.routedTo,
      via: res.via,
      targetWorkspaceId: res.targetWorkspaceId,
      targetTitle: res.targetTitle,
      confidence: res.confidence,
      latencyMs: res.latencyMs,
      jevError: res.jevError,
    },
  };
}

export function failOptimisticSendEntry(
  entry: OptimisticSendEntry,
  error: string,
): OptimisticSendEntry {
  return {
    ...entry,
    phase: {
      kind: "failed",
      error: error.trim() || "发送失败，请重试",
    },
  };
}

function normalizeText(value: string): string {
  return value.trim();
}

function matchesEntryText(candidateText: string, entry: OptimisticSendEntry): boolean {
  const norm = normalizeText(candidateText);
  if (!norm) return false;
  if (norm === normalizeText(entry.displayText)) return true;
  if (entry.rawText && norm === normalizeText(entry.rawText)) return true;
  if (!entry.rawText && entry.images.length > 0 && norm === "[图片]") return true;
  return false;
}

/**
 * Reconcile optimistic send items against the actually rendered receipts and
 * secretaryMessages so delivered items disappear smoothly without flickering
 * or duplicating once the real server record arrives.
 */
export function reconcileOptimisticSends(
  entries: readonly OptimisticSendEntry[],
  visibleReceipts: readonly ReceiptLike[],
  secretaryMessages: readonly SecretaryMessageLike[],
): OptimisticSendEntry[] {
  if (entries.length === 0) return [];

  const usedReceiptIdx = new Set<number>();
  const usedSecIdx = new Set<number>();
  const kept: OptimisticSendEntry[] = [];

  for (const entry of entries) {
    if (entry.phase.kind !== "delivered") {
      kept.push(entry);
      continue;
    }

    const entryMs = Date.parse(entry.createdAt);
    const minMs = Number.isFinite(entryMs) ? entryMs - DEDUP_CLOCK_SKEW_MS : 0;

    if (entry.phase.routedTo === "leader") {
      const targetWs = entry.phase.targetWorkspaceId;
      let matched = false;
      for (let i = visibleReceipts.length - 1; i >= 0; i--) {
        if (usedReceiptIdx.has(i)) continue;
        const r = visibleReceipts[i];
        if (targetWs && r.targetWorkspaceId !== targetWs) continue;
        const rMs = Date.parse(r.createdAt);
        if (Number.isFinite(rMs) && rMs < minMs) continue;
        if (matchesEntryText(r.text, entry)) {
          usedReceiptIdx.add(i);
          matched = true;
          break;
        }
      }
      if (!matched) kept.push(entry);
      continue;
    }

    // Delivered to secretary
    let matched = false;
    for (let i = secretaryMessages.length - 1; i >= 0; i--) {
      if (usedSecIdx.has(i)) continue;
      const m = secretaryMessages[i];
      if (m.role !== "user") continue;
      const mMs = m.timestamp ? Date.parse(m.timestamp) : Number.NaN;
      if (Number.isFinite(mMs) && mMs < minMs) continue;
      if (matchesEntryText(m.text, entry)) {
        usedSecIdx.add(i);
        matched = true;
        break;
      }
    }
    if (!matched) kept.push(entry);
  }

  return kept;
}
