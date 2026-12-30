import type { FetchQueryOptions, QueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import type { officeTeamRpc, officeTeamsRpc } from "../shared/office-teams";

type Directory = z.output<typeof officeTeamsRpc.output>;
type Detail = z.output<typeof officeTeamRpc.output>;
type Request = z.input<typeof officeTeamRpc.input>;

async function timed<T>(hostId: string, workspaceId: string | undefined, load: () => Promise<T>) {
  const start = Date.now();
  try {
    return await load();
  } finally {
    console.debug("[office] RPC", {
      method: workspaceId ? "office.team" : "office.teams", hostId, workspaceId, ms: Date.now() - start,
    });
  }
}

export function officeTeamQueries(
  hostId: string, visible: boolean, list: () => Promise<Directory>, get: (input: Request) => Promise<Detail>,
) {
  const detail = (input: Request) => ({
    queryKey: ["paseo-task-view", "office.team", hostId, input],
    queryFn: () => timed(hostId, input.workspaceId, () => get(input)),
    staleTime: 0,
    retry: false,
    // Subscribe to this entry but let only a fresh directory trigger requests.
    enabled: false,
  });
  const directory = {
    queryKey: ["paseo-task-view", "office.teams", hostId, "roots"],
    queryFn: () => timed(hostId, undefined, list),
    staleTime: 0,
    retry: false,
    refetchOnMount: true,
    refetchOnWindowFocus: visible,
    refetchOnReconnect: visible,
    refetchInterval: visible ? 5000 : (false as const),
  };
  return { directory, detail };
}

export function officeTeamRequests(
  roots: Directory["roots"] | undefined, index: ReadonlyMap<string, Omit<Request, "workspaceId">>,
): Request[] {
  return (roots ?? []).flatMap(({ workspaceId }) => {
    const family = index.get(workspaceId);
    return family ? [{ workspaceId, ...family }] : [];
  });
}

export function prefetchOfficeTeams(
  cache: QueryClient, queries: FetchQueryOptions<Detail>[],
  dataUpdatedAt: number, fetched: ReadonlyMap<string, number>,
) {
  const next = new Map<string, number>();
  for (const query of queries) {
    const key = JSON.stringify(query.queryKey);
    next.set(key, dataUpdatedAt);
    if (fetched.get(key) !== dataUpdatedAt) void cache.prefetchQuery(query);
  }
  return next;
}
