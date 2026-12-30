import type { PaseoApi, PaseoAgentTimelineEvent } from "@getpaseo/client";
import type { PluginSubscriptionContext } from "@getpaseo/plugin/server";
import { officeToolStatusSchema, type OfficeStreamEvent, type OfficeStreamRole, type OfficeToolStatus } from "../shared/office-stream";
import { promptDigest } from "./office-protocol";

export interface OfficePendingStreamTarget {
  round: string;
  digest: string;
  agentId: string;
  role: OfficeStreamRole;
  name: string;
  since: number;
}

export interface OfficeStreamSource {
  getPendingTarget(): Promise<OfficePendingStreamTarget | null>;
  subscribePending(listener: (target: OfficePendingStreamTarget | null) => void): () => void;
}

export interface ExtractedReplyText {
  status: "pending" | "matched" | "streaming" | "complete" | "mismatch" | "invalid";
  text: string;
  complete: boolean;
}

type TimelinePage = Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["timeline"]["refetch"]>>;

function isWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

function skipWhitespace(src: string, pos: number): number {
  while (pos < src.length && isWhitespace(src.charCodeAt(pos))) pos++;
  return pos;
}

function isHexDigit(code: number): boolean {
  return (code >= 0x30 && code <= 0x39)
    || (code >= 0x41 && code <= 0x46)
    || (code >= 0x61 && code <= 0x66);
}

function readJsonString(src: string, startQuotePos: number): {
  value: string;
  closed: boolean;
  endPos: number;
  invalid?: boolean;
} {
  if (src.charCodeAt(startQuotePos) !== 0x22) {
    return { value: "", closed: false, endPos: startQuotePos, invalid: true };
  }
  let pos = startQuotePos + 1;
  let out = "";
  while (pos < src.length) {
    const ch = src.charCodeAt(pos);
    if (ch === 0x22) {
      return { value: out, closed: true, endPos: pos + 1 };
    }
    if (ch < 0x20) {
      return { value: out, closed: false, endPos: pos, invalid: true };
    }
    if (ch !== 0x5c) {
      out += src[pos];
      pos++;
      continue;
    }
    // Backslash escape
    if (pos + 1 >= src.length) {
      // Incomplete escape at end of stream; hold back until next chunk.
      return { value: out, closed: false, endPos: pos };
    }
    const esc = src.charCodeAt(pos + 1);
    switch (esc) {
      case 0x22: out += '"'; pos += 2; break;
      case 0x5c: out += "\\"; pos += 2; break;
      case 0x2f: out += "/"; pos += 2; break;
      case 0x62: out += "\b"; pos += 2; break;
      case 0x66: out += "\f"; pos += 2; break;
      case 0x6e: out += "\n"; pos += 2; break;
      case 0x72: out += "\r"; pos += 2; break;
      case 0x74: out += "\t"; pos += 2; break;
      case 0x75: {
        // \uXXXX
        if (pos + 6 > src.length) {
          return { value: out, closed: false, endPos: pos };
        }
        for (let i = 2; i < 6; i++) {
          if (!isHexDigit(src.charCodeAt(pos + i))) {
            return { value: out, closed: false, endPos: pos, invalid: true };
          }
        }
        const unit = parseInt(src.slice(pos + 2, pos + 6), 16);
        if (unit >= 0xd800 && unit <= 0xdbff) {
          // High surrogate: wait for a following \uXXXX low surrogate if at stream boundary.
          if (pos + 12 > src.length) {
            const tail = src.slice(pos + 6);
            if (tail === "" || "\\u".startsWith(tail) || (tail.startsWith("\\u") && tail.length < 6)) {
              return { value: out, closed: false, endPos: pos };
            }
          }
          if (pos + 12 <= src.length && src[pos + 6] === "\\" && src[pos + 7] === "u") {
            let validLow = true;
            for (let i = 8; i < 12; i++) {
              if (!isHexDigit(src.charCodeAt(pos + i))) {
                validLow = false;
                break;
              }
            }
            if (validLow) {
              const low = parseInt(src.slice(pos + 8, pos + 12), 16);
              if (low >= 0xdc00 && low <= 0xdfff) {
                out += String.fromCharCode(unit, low);
                pos += 12;
                break;
              }
            }
          }
        }
        out += String.fromCharCode(unit);
        pos += 6;
        break;
      }
      default:
        return { value: out, closed: false, endPos: pos, invalid: true };
    }
  }
  return { value: out, closed: false, endPos: pos };
}

function skipJsonValue(src: string, startPos: number): {
  status: "done" | "incomplete" | "invalid";
  endPos: number;
} {
  const pos = skipWhitespace(src, startPos);
  if (pos >= src.length) return { status: "incomplete", endPos: pos };
  const ch = src.charCodeAt(pos);
  if (ch === 0x22) {
    const str = readJsonString(src, pos);
    if (str.invalid) return { status: "invalid", endPos: str.endPos };
    return str.closed
      ? { status: "done", endPos: str.endPos }
      : { status: "incomplete", endPos: str.endPos };
  }
  if (ch === 0x7b || ch === 0x5b) {
    let depth = 0;
    let i = pos;
    while (i < src.length) {
      const c = src.charCodeAt(i);
      if (c === 0x22) {
        const str = readJsonString(src, i);
        if (str.invalid) return { status: "invalid", endPos: str.endPos };
        if (!str.closed) return { status: "incomplete", endPos: str.endPos };
        i = str.endPos;
        continue;
      }
      if (c === 0x7b || c === 0x5b) depth++;
      else if (c === 0x7d || c === 0x5d) {
        depth--;
        if (depth === 0) return { status: "done", endPos: i + 1 };
        if (depth < 0) return { status: "invalid", endPos: i };
      }
      i++;
    }
    return { status: "incomplete", endPos: i };
  }
  // Primitive: true, false, null, or number
  let i = pos;
  while (i < src.length) {
    const c = src.charCodeAt(i);
    if (isWhitespace(c) || c === 0x2c || c === 0x7d || c === 0x5d) break;
    i++;
  }
  const token = src.slice(pos, i);
  if (i >= src.length) {
    if ("true".startsWith(token) || "false".startsWith(token) || "null".startsWith(token)) {
      return { status: "incomplete", endPos: i };
    }
    if (/^-?(?:0|[1-9]\d*)(?:\.\d*)?(?:[eE][+-]?\d*)?$/.test(token)) {
      return { status: "incomplete", endPos: i };
    }
    return { status: "invalid", endPos: pos };
  }
  if (token === "true" || token === "false" || token === "null"
    || /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(token)) {
    return { status: "done", endPos: i };
  }
  return { status: "invalid", endPos: pos };
}

function stripLeadingWrapper(raw: string): { status: "ready"; pos: number } | { status: "pending" } | { status: "invalid" } {
  let pos = skipWhitespace(raw, 0);
  if (pos >= raw.length) return { status: "pending" };

  // Optional leading horizontal rule "---\n" (matches office-protocol.ts decode())
  if (raw.startsWith("---", pos)) {
    let i = pos + 3;
    while (i < raw.length && (raw[i] === " " || raw[i] === "\t")) i++;
    if (i >= raw.length) return { status: "pending" };
    if (raw[i] === "\r" && raw[i + 1] === "\n") pos = skipWhitespace(raw, i + 2);
    else if (raw[i] === "\n") pos = skipWhitespace(raw, i + 1);
    else return { status: "invalid" };
  } else if ("---".startsWith(raw.slice(pos))) {
    return { status: "pending" };
  }

  if (pos >= raw.length) return { status: "pending" };

  // Optional leading markdown code fence ```json\n or ```\n
  if (raw.startsWith("```", pos)) {
    const rest = raw.slice(pos + 3);
    const nl = rest.indexOf("\n");
    if (nl < 0) {
      if (/^(?:json)?[ \t\r]*$/i.test(rest)) return { status: "pending" };
      if (/^(?:json)?[ \t]*\{/i.test(rest)) {
        const brace = rest.indexOf("{");
        return { status: "ready", pos: pos + 3 + brace };
      }
      return { status: "invalid" };
    }
    const header = rest.slice(0, nl).trim();
    if (header !== "" && header.toLowerCase() !== "json") return { status: "invalid" };
    pos = skipWhitespace(raw, pos + 3 + nl + 1);
  } else if ("```".startsWith(raw.slice(pos))) {
    return { status: "pending" };
  }

  if (pos >= raw.length) return { status: "pending" };
  if (raw[pos] !== "{") return { status: "invalid" };
  return { status: "ready", pos };
}

/**
 * Incrementally extracts ONLY the top-level JSON `text` string once top-level
 * `round` is verified to equal `expectedRound`. Never exposes nested `text`
 * fields (e.g. inside `action.steps`), raw JSON syntax, or mismatched rounds.
 */
export function extractStreamingReplyText(raw: string, expectedRound: string): ExtractedReplyText {
  const start = stripLeadingWrapper(raw);
  if (start.status === "pending") return { status: "pending", text: "", complete: false };
  if (start.status === "invalid") return { status: "invalid", text: "", complete: false };

  let pos = start.pos + 1; // after '{'
  let roundState: "unknown" | "matched" = "unknown";
  let textValue: string | undefined;
  let textClosed = false;

  while (pos < raw.length) {
    pos = skipWhitespace(raw, pos);
    if (pos >= raw.length) break;
    if (raw.charCodeAt(pos) === 0x7d) break; // '}'

    if (raw.charCodeAt(pos) !== 0x22) {
      return { status: "invalid", text: "", complete: false };
    }
    const key = readJsonString(raw, pos);
    if (key.invalid) return { status: "invalid", text: "", complete: false };
    if (!key.closed) break;
    pos = skipWhitespace(raw, key.endPos);
    if (pos >= raw.length) break;
    if (raw.charCodeAt(pos) !== 0x3a) {
      return { status: "invalid", text: "", complete: false };
    }
    pos = skipWhitespace(raw, pos + 1);
    if (pos >= raw.length) break;

    if (key.value === "round" && roundState === "unknown") {
      if (raw.charCodeAt(pos) !== 0x22) {
        return { status: "invalid", text: "", complete: false };
      }
      const val = readJsonString(raw, pos);
      if (val.invalid) return { status: "invalid", text: "", complete: false };
      if (!val.closed) {
        if (!expectedRound.startsWith(val.value)) {
          return { status: "mismatch", text: "", complete: false };
        }
        break;
      }
      if (val.value !== expectedRound) {
        return { status: "mismatch", text: "", complete: false };
      }
      roundState = "matched";
      pos = val.endPos;
    } else if (key.value === "text" && textValue === undefined) {
      if (raw.charCodeAt(pos) !== 0x22) {
        return { status: "invalid", text: "", complete: false };
      }
      const val = readJsonString(raw, pos);
      if (val.invalid) return { status: "invalid", text: "", complete: false };
      textValue = val.value;
      textClosed = val.closed;
      pos = val.endPos;
      if (!val.closed) break;
    } else {
      const skipped = skipJsonValue(raw, pos);
      if (skipped.status === "invalid") return { status: "invalid", text: "", complete: false };
      if (skipped.status === "incomplete") break;
      pos = skipped.endPos;
    }

    pos = skipWhitespace(raw, pos);
    if (pos >= raw.length) break;
    const sep = raw.charCodeAt(pos);
    if (sep === 0x2c) {
      pos++;
      continue;
    }
    if (sep === 0x7d) break;
    return { status: "invalid", text: "", complete: false };
  }

  if (roundState === "matched") {
    if (textValue !== undefined) {
      return {
        status: textClosed ? "complete" : "streaming",
        text: textValue,
        complete: textClosed,
      };
    }
    return { status: "matched", text: "", complete: false };
  }
  return { status: "pending", text: "", complete: false };
}

function looksLikeReplyStart(value: string): boolean {
  const trimmed = value.trimStart();
  return trimmed.startsWith("{") || trimmed.startsWith("---") || trimmed.startsWith("```");
}

/**
 * Merges a live assistant_message chunk into the current raw buffer.
 * Supports both incremental deltas (Paseo 0.20.2 default) and cumulative snapshots.
 */
export function mergeAssistantStreamRaw(prev: string, incoming: string): string {
  if (!incoming) return prev;
  if (!prev) return incoming;
  if (incoming.length >= prev.length && incoming.startsWith(prev) && looksLikeReplyStart(prev)) {
    return incoming;
  }
  return prev + incoming;
}

export interface InflightSnapshotResult {
  boundRequest: boolean;
  turnId?: string;
  tainted: boolean;
  failed: boolean;
  completed: boolean;
  lastSeq?: number;
  messageId?: string;
  rawAssistant?: string;
  toolStatus?: OfficeToolStatus;
  toolSeq?: number;
}

/**
 * Inspects a timeline.refetch() page for the exact pending request and any
 * in-flight assistant_message belonging strictly to that request's turn.
 */
function readRowSeq(row: { seqEnd?: number; seq?: number }): number | undefined {
  if (typeof row.seqEnd === "number") return row.seqEnd;
  if (typeof row.seq === "number") return row.seq;
  return undefined;
}

export function inspectInflightTimelinePage(
  page: TimelinePage,
  target: OfficePendingStreamTarget,
): InflightSnapshotResult {
  if (page.agentId !== target.agentId || page.staleCursor || page.gap || page.error || !page.agent) {
    return { boundRequest: false, tainted: false, failed: false, completed: false };
  }
  const rows = page.entries;
  const start = rows.findIndex(({ item }) =>
    item.type === "user_message"
    && item.text.startsWith(`[office:${target.round}]`)
    && promptDigest(item.text) === target.digest);
  if (start < 0) {
    return { boundRequest: false, tainted: false, failed: false, completed: false };
  }
  const requestRow = rows[start];
  const turnId = requestRow.turnId;
  const status = page.agent.status;
  if (status === "error" || status === "closed") {
    return { boundRequest: true, turnId, tainted: false, failed: true, completed: false };
  }

  let tainted = false;
  let failed = false;
  let rawAssistant: string | undefined;
  let messageId: string | undefined;
  let lastSeq: number | undefined;
  let afterBoundary = false;
  let toolStatus: OfficeToolStatus | undefined;
  let toolSeq: number | undefined;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rowSeq = readRowSeq(row as { seqEnd?: number; seq?: number });
    if (i === start) {
      if (rowSeq !== undefined) lastSeq = rowSeq;
      continue;
    }
    if (turnId) {
      if (row.turnId !== turnId) continue;
      if (row.item.type === "user_message") {
        tainted = true;
        break;
      }
      if (row.item.type === "error") {
        failed = true;
        break;
      }
      if (i > start && row.item.type === "tool_call") {
        toolStatus = officeToolStatusSchema.safeParse(row.item.status).data;
        toolSeq = rowSeq;
      }
      if (i > start && row.item.type === "assistant_message") {
        toolStatus = undefined;
        rawAssistant = row.item.text;
        messageId = row.item.messageId;
        if (rowSeq !== undefined) lastSeq = rowSeq;
      }
    } else if (i > start) {
      if (row.item.type === "user_message") {
        afterBoundary = true;
        break;
      }
      if (!afterBoundary && row.item.type === "error") {
        failed = true;
        break;
      }
      if (!afterBoundary && row.item.type === "assistant_message") {
        rawAssistant = row.item.text;
        messageId = row.item.messageId;
        if (rowSeq !== undefined) lastSeq = rowSeq;
      }
    }
  }

  const activeTurn = page.agent.activeTurn;
  const running = status === "initializing"
    || (activeTurn && (!turnId || activeTurn.turnId === turnId))
    || (status === "running" && !activeTurn);
  const completed = !running && !tainted && !failed && rawAssistant !== undefined;

  return {
    boundRequest: true,
    turnId,
    tainted,
    failed,
    completed,
    lastSeq,
    messageId,
    rawAssistant,
    ...(running && toolStatus && !tainted && !failed && { toolStatus, toolSeq }),
  };
}

export interface OfficeStreamOptions {
  fallbackPollMs?: number;
}

interface ActiveWatch {
  target: OfficePendingStreamTarget;
  stop: () => void;
}

export function createOfficeStreamHandler(
  office: OfficeStreamSource,
  options?: OfficeStreamOptions,
) {
  const fallbackPollMs = options?.fallbackPollMs ?? 1200;

  return async (_input: { reconnect?: number }, context: PluginSubscriptionContext<OfficeStreamEvent>) => {
    const { paseo, push, signal } = context;
    let seqCounter = 0;
    let active: ActiveWatch | null = null;

    const emit = (event: Omit<OfficeStreamEvent, "seq">) => {
      if (signal.aborted) return;
      seqCounter++;
      void push({ ...event, seq: seqCounter }).catch(() => {});
    };

    const detachActive = (reason?: string) => {
      if (!active) return;
      const prev = active;
      active = null;
      prev.stop();
      if (reason) {
        emit({
          kind: "clear",
          round: prev.target.round,
          role: prev.target.role,
          name: prev.target.name,
          agentId: prev.target.agentId,
          reason,
        });
      }
    };

    const attachTarget = (target: OfficePendingStreamTarget | null) => {
      if (signal.aborted) return;
      if (!target) {
        if (active) {
          detachActive("cleared");
          emit({ kind: "idle" });
        }
        return;
      }
      if (active && active.target.round === target.round && active.target.agentId === target.agentId) {
        return;
      }
      if (active) {
        detachActive("replaced");
      }

      let disposed = false;
      let boundRequest = false;
      let boundTurnId: string | undefined;
      let tainted = false;
      let afterBoundary = false;
      let terminalEmitted = false;
      let rawBuffer = "";
      let activeMessageId: string | undefined;
      let segmentBroken = false;
      let lastAppliedSeq: number | undefined;
      let liveChunkGen = 0;
      let emittedText = "";
      let emittedTool: OfficeToolStatus | undefined;
      let lastToolSeq: number | undefined;

      // Never forward call IDs, names, arguments, errors or output. Old clients
      // understand this as an ordinary snapshot of the already verified reply.
      const emitTool = (status: OfficeToolStatus, seq?: number) => {
        if (tainted || afterBoundary || !boundRequest || !boundTurnId) return;
        if (seq !== undefined) {
          if (seq <= Math.max(lastAppliedSeq ?? -1, lastToolSeq ?? -1)) return;
          lastToolSeq = seq;
        }
        segmentBroken = true;
        if (emittedTool === status) return;
        emittedTool = status;
        emit({
          kind: "snapshot",
          round: target.round,
          role: target.role,
          name: target.name,
          agentId: target.agentId,
          text: emittedText,
          toolStatus: status,
        });
      };
      let needsSnapshotRecovery = false;
      let pendingRecoveryChunks: Array<{
        seq?: number;
        msgId?: string;
        chunk: string;
        segmentBrokenBefore: boolean;
      }> = [];
      let syncing = false;
      let syncQueued = false;
      let timelineSub: { (): void; ready?: Promise<void>; release?: () => Promise<void> } | null = null;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;

      const scheduleRecoveryRetry = () => {
        if (disposed || signal.aborted || terminalEmitted || retryTimer) return;
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (!disposed && !signal.aborted && !terminalEmitted && needsSnapshotRecovery) {
            void syncSnapshot();
          }
        }, 400);
        retryTimer.unref?.();
      };

      const ensureFallbackPoll = () => {
        if (disposed || signal.aborted || terminalEmitted || fallbackPollMs <= 0 || pollTimer) return;
        pollTimer = setInterval(() => {
          if (disposed || signal.aborted || terminalEmitted || timelineSub) return;
          void syncSnapshot();
        }, fallbackPollMs);
        pollTimer.unref?.();
      };

      const stopFallbackPoll = () => {
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      };

      const emitExtracted = (mode: "delta" | "snapshot", allowShrink = false) => {
        if (disposed || signal.aborted || tainted || !boundRequest) return;
        const extracted = extractStreamingReplyText(rawBuffer, target.round);
        if (extracted.status === "mismatch" || extracted.status === "invalid") {
          return;
        }
        if (extracted.status !== "streaming" && extracted.status !== "complete") {
          return;
        }
        const nextText = extracted.text;
        if (!nextText || (nextText === emittedText && !emittedTool)) return;

        // Prevent in-flight history regression when a snapshot has a shorter prefix
        // of already-emitted text (unless explicitly reset by replacement/rewind).
        if (!allowShrink && emittedText.length > 0 && emittedText.startsWith(nextText) && nextText.length < emittedText.length) {
          return;
        }

        emittedTool = undefined;
        if (mode === "delta" && emittedText.length > 0 && nextText.startsWith(emittedText)) {
          const delta = nextText.slice(emittedText.length);
          emittedText = nextText;
          emit({
            kind: "delta",
            round: target.round,
            role: target.role,
            name: target.name,
            agentId: target.agentId,
            delta,
            text: nextText,
          });
        } else {
          emittedText = nextText;
          emit({
            kind: "snapshot",
            round: target.round,
            role: target.role,
            name: target.name,
            agentId: target.agentId,
            text: nextText,
          });
        }
      };

      const applyLiveAssistantChunk = (
        chunk: string,
        msgId: string | undefined,
        seq: number | undefined,
        brokenBefore: boolean,
        mode: "delta" | "snapshot",
      ) => {
        if (!chunk) return;
        if (seq !== undefined && seq <= Math.max(lastAppliedSeq ?? -1, lastToolSeq ?? -1)) {
          return;
        }
        if (seq !== undefined) lastAppliedSeq = seq;
        liveChunkGen++;

        const isNewSegment =
          (msgId !== undefined && activeMessageId !== undefined && msgId !== activeMessageId)
          || (brokenBefore && (msgId === undefined || msgId !== activeMessageId));

        if (isNewSegment) {
          rawBuffer = chunk;
          activeMessageId = msgId;
        } else {
          if (msgId !== undefined) activeMessageId = msgId;
          rawBuffer = mergeAssistantStreamRaw(rawBuffer, chunk);
        }
        segmentBroken = false;
        emitExtracted(mode, isNewSegment);
      };

      const emitTerminal = (kind: "done" | "error", reason: string) => {
        if (disposed || signal.aborted || terminalEmitted) return;
        terminalEmitted = true;
        stopFallbackPoll();
        if (kind === "error") {
          emittedText = "";
          rawBuffer = "";
        }
        emit({
          kind,
          round: target.round,
          role: target.role,
          name: target.name,
          agentId: target.agentId,
          reason,
        });
      };

      const syncSnapshot = async () => {
        if (disposed || signal.aborted || terminalEmitted) return;
        if (syncing) {
          syncQueued = true;
          return;
        }
        syncing = true;
        const startGen = liveChunkGen;
        const startRecovering = needsSnapshotRecovery;
        try {
          const page = await paseo.agents.ref(target.agentId).timeline.refetch({
            direction: "tail",
            limit: 120,
            wholeTurns: true,
          }).catch(() => null);
          if (disposed || signal.aborted) return;
          if (!page) {
            if (startRecovering) scheduleRecoveryRetry();
            return;
          }
          const snap = inspectInflightTimelinePage(page, target);
          if (!snap.boundRequest) {
            if (startRecovering) {
              needsSnapshotRecovery = false;
              pendingRecoveryChunks = [];
            }
            return;
          }
          boundRequest = true;
          if (snap.turnId) boundTurnId = snap.turnId;
          if (snap.tainted) {
            tainted = true;
            if (emittedText || emittedTool) {
              emittedTool = undefined;
              emittedText = "";
              rawBuffer = "";
              emit({
                kind: "clear",
                round: target.round,
                role: target.role,
                name: target.name,
                agentId: target.agentId,
                reason: "mixed_turn",
              });
            }
            return;
          }
          if (snap.failed) {
            emitTerminal("error", "failed_turn");
            return;
          }
          if (snap.rawAssistant !== undefined) {
            const hasSeqOrder = snap.lastSeq !== undefined && lastAppliedSeq !== undefined;
            const isStaleBySeq = hasSeqOrder && snap.lastSeq! < lastAppliedSeq!;
            const isSameSeqNotLonger = hasSeqOrder
              && snap.lastSeq === lastAppliedSeq
              && !startRecovering
              && rawBuffer.length >= snap.rawAssistant.length;
            const isStaleWithoutSeq = !hasSeqOrder && !startRecovering && (
              (liveChunkGen !== startGen && !(snap.rawAssistant.startsWith(rawBuffer) && snap.rawAssistant.length > rawBuffer.length))
              || (rawBuffer.length > 0 && rawBuffer.startsWith(snap.rawAssistant) && snap.rawAssistant.length < rawBuffer.length)
            );

            // A late assistant snapshot preceding a tool must not clear a newer
            // progress indication or join the next untagged assistant segment.
            const beforeTool = emittedTool && (snap.lastSeq !== undefined && lastToolSeq !== undefined
              ? snap.lastSeq <= lastToolSeq
              : liveChunkGen !== startGen || snap.toolStatus !== undefined);
            if (!beforeTool && !isStaleBySeq && !isSameSeqNotLonger && !isStaleWithoutSeq) {
              if (snap.lastSeq !== undefined && (lastAppliedSeq === undefined || snap.lastSeq > lastAppliedSeq)) {
                lastAppliedSeq = snap.lastSeq;
              }
              activeMessageId = snap.messageId;
              rawBuffer = snap.rawAssistant;
              segmentBroken = false;
              emitExtracted("snapshot");
            }
          }

          if (snap.toolStatus && snap.turnId && startGen === liveChunkGen) {
            emitTool(snap.toolStatus, snap.toolSeq);
          }

          if (startRecovering) {
            needsSnapshotRecovery = false;
            const buffered = pendingRecoveryChunks;
            pendingRecoveryChunks = [];
            for (const item of buffered) {
              if (item.seq !== undefined && lastAppliedSeq !== undefined && item.seq <= lastAppliedSeq) {
                continue;
              }
              if (item.seq === undefined && rawBuffer.endsWith(item.chunk)) {
                continue;
              }
              applyLiveAssistantChunk(item.chunk, item.msgId, item.seq, item.segmentBrokenBefore, "snapshot");
            }
          }

          if (snap.completed) {
            emitTerminal("done", "turn_completed");
          }
        } finally {
          syncing = false;
          if (syncQueued && !disposed && !signal.aborted && !terminalEmitted) {
            syncQueued = false;
            void syncSnapshot();
          }
        }
      };

      const handleTimelineEvent = (payload: PaseoAgentTimelineEvent) => {
        if (disposed || signal.aborted || terminalEmitted) return;
        if (payload.agentId !== target.agentId) return;

        const ev = payload.event as { type: string; [key: string]: unknown };
        const eventType = ev?.type;
        if (!eventType) return;

        if (eventType === "subscription_restored") {
          needsSnapshotRecovery = true;
          void syncSnapshot();
          return;
        }
        if (eventType === "replacement" || eventType === "rewind") {
          rawBuffer = "";
          activeMessageId = undefined;
          segmentBroken = false;
          lastAppliedSeq = undefined;
          lastToolSeq = undefined;
          needsSnapshotRecovery = true;
          pendingRecoveryChunks = [];
          if (emittedText || emittedTool) {
            emittedTool = undefined;
            emittedText = "";
            emit({
              kind: "clear",
              round: target.round,
              role: target.role,
              name: target.name,
              agentId: target.agentId,
              reason: eventType,
            });
          }
          void syncSnapshot();
          return;
        }
        if (eventType === "error") {
          // Paseo releases the timeline observation on error; switch to snapshot fallback.
          timelineSub = null;
          needsSnapshotRecovery = true;
          void syncSnapshot();
          ensureFallbackPoll();
          return;
        }

        const seq = "seq" in payload && typeof payload.seq === "number" ? payload.seq : undefined;
        const eventTurnId = typeof ev.turnId === "string" ? ev.turnId : undefined;

        if (eventType === "turn_completed") {
          if (boundRequest && (!boundTurnId || !eventTurnId || eventTurnId === boundTurnId)) {
            emitTerminal("done", "turn_completed");
          }
          return;
        }
        if (eventType === "turn_failed" || eventType === "turn_canceled") {
          if (boundRequest && (!boundTurnId || !eventTurnId || eventTurnId === boundTurnId)) {
            emitTerminal("error", eventType);
          }
          return;
        }
        if (eventType !== "timeline") return;

        const item = ev.item as { status?: unknown; type?: string; text?: string; messageId?: string } | undefined;
        if (!item || typeof item.type !== "string") return;

        if (item.type === "user_message") {
          const text = typeof item.text === "string" ? item.text : "";
          const matchesOurRequest = text.startsWith(`[office:${target.round}]`)
            && promptDigest(text) === target.digest;
          if (matchesOurRequest) {
            boundRequest = true;
            if (eventTurnId) boundTurnId = eventTurnId;
            if (seq !== undefined && (lastAppliedSeq === undefined || seq > lastAppliedSeq)) {
              lastAppliedSeq = seq;
            }
            afterBoundary = false;
            segmentBroken = false;
            return;
          }
          // Foreign user message
          if (boundRequest) {
            if (boundTurnId && eventTurnId && eventTurnId === boundTurnId) {
              tainted = true;
              rawBuffer = "";
              if (emittedText || emittedTool) {
                emittedTool = undefined;
                emittedText = "";
                emit({
                  kind: "clear",
                  round: target.round,
                  role: target.role,
                  name: target.name,
                  agentId: target.agentId,
                  reason: "mixed_turn",
                });
              }
            } else if (!boundTurnId) {
              afterBoundary = true;
            }
          }
          return;
        }

        if (item.type === "error") {
          if (boundRequest && !afterBoundary && (!boundTurnId || !eventTurnId || eventTurnId === boundTurnId)) {
            emitTerminal("error", "timeline_error");
          }
          return;
        }

        // Any non-assistant timeline item (tool_call, reasoning, todo, notification, etc.)
        // in the same turn breaks an untagged assistant message segment (matching Paseo 0.20.2
        // timeline-projection.js), so subsequent assistant_message without messageId never
        // concatenates onto pre-tool text.
        if (item.type !== "assistant_message") {
          if (item.type === "tool_call" && boundTurnId && eventTurnId === boundTurnId
            && boundRequest && !tainted && !afterBoundary) {
            const status = officeToolStatusSchema.safeParse(item.status);
            if (status.success) {
              liveChunkGen++;
              emitTool(status.data, seq);
              return;
            }
          }
          if (!boundTurnId || !eventTurnId || eventTurnId === boundTurnId) {
            segmentBroken = true;
          }
          return;
        }

        // assistant_message handling
        if (tainted || afterBoundary) return;
        if (!boundRequest) {
          // Do not leak any assistant chunk before exact request source is verified.
          void syncSnapshot();
          return;
        }
        if (boundTurnId && eventTurnId && eventTurnId !== boundTurnId) {
          // Different turn -> isolate completely.
          return;
        }
        if (boundTurnId && !eventTurnId) {
          // Untagged chunk while we have a bound turn -> verify via snapshot rather than guessing.
          void syncSnapshot();
          return;
        }
        if (seq !== undefined && lastAppliedSeq !== undefined && seq <= lastAppliedSeq) {
          return;
        }

        const chunk = typeof item.text === "string" ? item.text : "";
        if (!chunk) return;
        const msgId = typeof item.messageId === "string" ? item.messageId : undefined;

        if (needsSnapshotRecovery) {
          pendingRecoveryChunks.push({ seq, msgId, chunk, segmentBrokenBefore: segmentBroken });
          segmentBroken = false;
          return;
        }

        applyLiveAssistantChunk(chunk, msgId, seq, segmentBroken, "delta");
      };

      const agentRef = paseo.agents.ref(target.agentId);
      if (typeof agentRef?.timeline?.subscribe === "function") {
        try {
          timelineSub = agentRef.timeline.subscribe(handleTimelineEvent);
          if (timelineSub?.ready) {
            void timelineSub.ready.catch(() => {
              timelineSub = null;
              needsSnapshotRecovery = true;
              void syncSnapshot();
              ensureFallbackPoll();
            });
          }
        } catch {
          timelineSub = null;
        }
      }

      // One-shot in-flight snapshot read on attach (covers late join & non-streaming hosts).
      void syncSnapshot();

      // Only run fallback snapshot polling when timeline.subscribe is unavailable or errored.
      if (!timelineSub) {
        ensureFallbackPoll();
      }

      const stop = () => {
        if (disposed) return;
        disposed = true;
        stopFallbackPoll();
        if (retryTimer) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        if (timelineSub) {
          const sub = timelineSub;
          timelineSub = null;
          try {
            sub();
          } catch {
            // ignore cleanup errors
          }
        }
      };

      active = { target, stop };
    };

    const unsubPending = office.subscribePending((target) => {
      attachTarget(target);
    });

    try {
      const initial = await office.getPendingTarget();
      if (signal.aborted) return;
      if (initial) {
        attachTarget(initial);
      } else {
        emit({ kind: "idle" });
      }
      await new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
    } finally {
      unsubPending();
      detachActive();
    }
  };
}
