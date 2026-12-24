import { useCallback, useEffect, useMemo, useState } from "react";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { getRouteRpc, watchRouteSubscription, type RouteBook } from "../shared/route-contracts";

/** Loads the route book of a task workspace and keeps it live; older revisions never replace newer ones. */
export function useRouteBook(workspaceId: string) {
  const getRoute = useRpc(getRouteRpc);
  const [book, setBook] = useState<RouteBook | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const accept = useCallback((next: RouteBook) => {
    setBook((previous) => (previous && previous.revision > next.revision ? previous : next));
    setLoading(false);
    setError(null);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      accept((await getRoute({ workspaceId })).book);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setLoading(false);
    }
  }, [accept, getRoute, workspaceId]);

  useEffect(() => { void refresh(); }, [refresh]);

  const watchInput = useMemo(() => ({ workspaceId }), [workspaceId]);
  useSubscription(watchRouteSubscription, watchInput, useCallback((event: { book: RouteBook }) => accept(event.book), [accept]));

  return { book, loading, error, refresh, accept };
}
