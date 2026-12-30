import { useEffect, useRef } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { officeTeamRpc, officeTeamsRpc, type OfficeTeam } from "../shared/office-teams";
import { useOfficeAgentIndex } from "./office-agent-index";
import { officeTeamQueries, officeTeamRequests, prefetchOfficeTeams } from "./office-team-queries";

export type { OfficeTeam } from "../shared/office-teams";

export function teamsWithWorkspaces(
  requests: ReturnType<typeof officeTeamRequests>,
  results: readonly { data?: { team: OfficeTeam | null } }[],
  previous: ReadonlyMap<string, OfficeTeam>,
) {
  return results.flatMap(({ data }, i) => {
    const { leaderId, workspaceId } = requests[i];
    const team = data === undefined ? previous.get(leaderId) : data.team;
    return team ? [{ ...team, workspaceId }] : [];
  });
}

export function useOfficeTeams(hostId: string, visible: boolean) {
  const list = useRpc(officeTeamsRpc);
  const get = useRpc(officeTeamRpc);
  const cache = useQueryClient();
  const { directory, detail } = officeTeamQueries(hostId, visible, () => list({}), get);
  // Both panes mount together. The first fetch warms the room while the chat is open.
  const { data, dataUpdatedAt, isFetchedAfterMount, isError, isPending, refetch } = useQuery(directory);
  const index = useOfficeAgentIndex(hostId, data?.roots);
  // Keep the warmed membership while offscreen. Host activity may change every
  // token, but the hidden pane only needs one snapshot per directory fetch.
  const snapshot = useRef<typeof index | undefined>(undefined);
  const membership = visible ? index : snapshot.current ?? index;
  const requests = officeTeamRequests(data?.roots, membership);
  const queries = requests.map(detail);
  const results = useQueries({ queries });
  const fetched = useRef(new Map<string, number>());
  useEffect(() => {
    if (!isFetchedAfterMount || isError) return;
    if (visible || (!snapshot.current && index.size)) snapshot.current = index;
    fetched.current = prefetchOfficeTeams(cache, queries, dataUpdatedAt, fetched.current);
  }, [cache, queries, isFetchedAfterMount, dataUpdatedAt, isError, visible, snapshot, index]);

  // Keep a desk and its open roster mounted if only the worker IDs changed.
  const previous = useRef(new Map<string, OfficeTeam>());
  const teams = teamsWithWorkspaces(requests, results, previous.current);
  useEffect(() => { previous.current = new Map(teams.map(team => [team.id, team])); }, [teams]);
  const stale = new Set(results.flatMap((result, i) => result.isError ? [requests[i].leaderId] : []));
  const loading = isPending || results.some(result => result.isPending);

  const reveal = useRef<number | null>(null);
  useEffect(() => {
    if (!visible) return;
    reveal.current = Date.now();
    void refetch({ cancelRefetch: false });
  }, [visible, hostId, refetch]);
  useEffect(() => {
    if (!visible || reveal.current === null || (!teams.length && loading)) return;
    console.debug("[office] room ready", { hostId, ms: Date.now() - reveal.current, teams: teams.length });
    reveal.current = null;
  }, [visible, hostId, teams.length, loading]);

  const retry = () => {
    void refetch({ cancelRefetch: false });
    for (const result of results) {
      if (result.isError || result.data?.incomplete) void result.refetch({ cancelRefetch: false });
    }
  };

  return {
    // Cached details can still disappear when the fresh directory triggers
    // its detail requests. Confirm only after this generation has settled.
    layoutConfirmed: isFetchedAfterMount && !loading && !isError && !stale.size &&
      (!!requests.length || !data?.roots.length) &&
      results.every(result => !result.isFetching && result.dataUpdatedAt >= dataUpdatedAt),
    teams, loading, retry, isStale: (id: string) => isError || stale.has(id),
    error: isError ? "办公室状态刷新失败" :
      results.some(result => result.isError) ? "部分团队刷新失败" :
      results.some(result => result.data?.incomplete) ? "部分分工信息不完整" : undefined,
  };
}
