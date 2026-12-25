import { useCallback, useEffect, useRef, useState } from "react";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { getLeaderOverviewRpc, type OverviewLeader } from "../shared/overview-contracts";
import { watchSecretaryQuestions } from "../shared/secretary-contracts";

const POLL_MS = 6000;
const noInput = {};

export interface LeaderOverviewState {
  leaders: OverviewLeader[];
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

/** Polls the one-shot overview RPC; keeps the last good snapshot when a refresh fails. */
export function useLeaderOverview(): LeaderOverviewState {
  const fetchOverview = useRpc(getLeaderOverviewRpc);
  const [leaders, setLeaders] = useState<OverviewLeader[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const refreshRef = useRef<() => void>(() => {});

  useEffect(() => {
    let disposed = false;
    let busy = false;
    let queued = false;
    async function refresh() {
      if (busy) { queued = true; return; }
      busy = true;
      try {
        const { leaders: next } = await fetchOverview({});
        if (disposed) return;
        setLeaders(next);
        setError(null);
      } catch (e) {
        if (!disposed) setError(e instanceof Error ? e.message : String(e));
      } finally {
        busy = false;
        if (!disposed) setLoading(false);
        if (queued && !disposed) { queued = false; void refresh(); }
      }
    }
    refreshRef.current = () => { void refresh(); };
    void refresh();
    const timer = setInterval(() => { void refresh(); }, POLL_MS);
    return () => { disposed = true; clearInterval(timer); refreshRef.current = () => {}; };
  }, [fetchOverview]);

  useSubscription(watchSecretaryQuestions, noInput, useCallback(() => refreshRef.current(), []));
  const refresh = useCallback(() => refreshRef.current(), []);
  return { leaders, loading, error, refresh };
}
