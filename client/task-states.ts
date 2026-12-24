import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import {
  getSecretaryTaskStatesRpc, watchSecretaryQuestions,
  type LeaderRosterEntry, type LeaderRosterLiveState,
} from "../shared/secretary-contracts";
import { getSecretaryScreenActive, subscribeSecretaryNav } from "./secretary-nav-bridge";

let snapshot: ReadonlyMap<string, LeaderRosterLiveState> = new Map();
const listeners = new Set<() => void>();
const read = () => snapshot;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function publishTaskStates(entries: readonly Pick<LeaderRosterEntry, "workspaceId" | "liveState">[]) {
  if (entries.length === snapshot.size && entries.every(e => snapshot.get(e.workspaceId) === e.liveState)) return;
  snapshot = new Map(entries.map(e => [e.workspaceId, e.liveState]));
  for (const listener of listeners) listener();
}

const empty = {};
export function useTaskStates() {
  const active = useSyncExternalStore(subscribeSecretaryNav, getSecretaryScreenActive);
  const fetchStates = useRpc(getSecretaryTaskStatesRpc);
  const requestRefresh = useRef(() => {});
  useSubscription(watchSecretaryQuestions, empty, useCallback(() => requestRefresh.current(), []));
  // The open secretary publishes its roster, including optimistic read changes.
  useEffect(() => {
    if (active) return;
    let disposed = false;
    let busy = false;
    let queued = false;
    async function refresh() {
      if (busy) { queued = true; return; }
      busy = true;
      try {
        const { states } = await fetchStates({});
        if (!disposed && !getSecretaryScreenActive()) publishTaskStates(states);
      } catch {
        // Keep the previous snapshot until the next poll.
      } finally {
        busy = false;
        if (queued && !disposed) { queued = false; void refresh(); }
      }
    }
    requestRefresh.current = refresh;
    void refresh();
    const timer = setInterval(() => { if (!busy) void refresh(); }, 5000);
    return () => { clearInterval(timer); disposed = true; requestRefresh.current = () => {}; };
  }, [active, fetchStates]);
  return useSyncExternalStore(subscribe, read);
}
