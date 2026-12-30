import { useEffect, useMemo, useRef, useState } from "react";
import { useSubscription } from "@getpaseo/plugin/client";
import {
  applyOfficeStreamEvent,
  officeStreamSubscription,
  resolveVisibleOfficeStreamPreview,
  type OfficeStreamEvent,
  type OfficeStreamPreview,
} from "../shared/office-stream";

const EMPTY_STREAM_INPUT: { reconnect?: number } = {};
const RECONNECT_DELAY_MS = 1500;

export interface UseOfficeStreamOptions {
  busy: boolean;
  pendingRound?: string;
  onReconcile: () => void;
}

// Sequence numbers belong to one subscription, including all of its rounds.
// The server sends cumulative text even on deltas, so a late frame can be skipped.
export function createOfficeStreamReceiver(
  update: (fn: (preview: OfficeStreamPreview | null) => OfficeStreamPreview | null) => void,
  options: () => UseOfficeStreamOptions,
) {
  let seq = -1;
  let seenRound: string | undefined;
  return (event: OfficeStreamEvent) => {
    if (event.seq !== undefined) {
      if (event.seq <= seq) return;
      seq = event.seq;
    }
    update(prev => applyOfficeStreamEvent(prev, event));
    const { onReconcile, pendingRound, busy } = options();
    const newRound = !!event.round && event.round !== seenRound && event.round !== pendingRound;
    if (event.round) seenRound = event.round;
    // A queued round can start before the send acknowledgement or previous GET.
    if (event.kind === "done" || event.kind === "error" || event.kind === "clear"
      || (event.kind === "idle" && busy) || newRound) {
      onReconcile();
    }
  };
}

export function useOfficeStream(options: UseOfficeStreamOptions): OfficeStreamPreview | null {
  const { busy, pendingRound } = options;
  const [preview, setPreview] = useState<OfficeStreamPreview | null>(null);
  const [reconnect, setReconnect] = useState(0);
  const latest = useRef(options);
  latest.current = options;
  const wasDisconnectedRef = useRef(false);

  const handleEvent = useMemo(
    () => createOfficeStreamReceiver(setPreview, () => latest.current),
    [reconnect],
  );
  const streamInput = useMemo(
    () => (reconnect > 0 ? { reconnect } : EMPTY_STREAM_INPUT),
    [reconnect],
  );
  const subState = useSubscription(officeStreamSubscription, streamInput, handleEvent);

  // Drop the retired round only. A newer preview can already be waiting for its
  // state snapshot, even across a brief idle interval between queued turns.
  useEffect(() => {
    if (!pendingRound) return;
    return () => setPreview(prev => prev?.round === pendingRound ? null : prev);
  }, [pendingRound]);

  useEffect(() => {
    if (subState.status === "error" || subState.status === "closed") {
      wasDisconnectedRef.current = true;
      const timer = setTimeout(() => {
        setReconnect((n) => n + 1);
      }, RECONNECT_DELAY_MS);
      return () => clearTimeout(timer);
    }
    if (subState.status === "live" && wasDisconnectedRef.current) {
      wasDisconnectedRef.current = false;
      latest.current.onReconcile();
    }
  }, [subState.status]);

  return resolveVisibleOfficeStreamPreview(preview, { busy, pendingRound });
}
