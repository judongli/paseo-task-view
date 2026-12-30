import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueriesObserver } from "@tanstack/react-query";
import { officeTeamQueries, officeTeamRequests, prefetchOfficeTeams } from "../client/office-team-queries.ts";

const root = workspaceId => ({ workspaceId, name: workspaceId, familyIds: [workspaceId] });
const index = new Map(["slow", "fast", "a", "b"].map(key => [key, { leaderId: key, workerIds: [] }]));
const detail = id => ({ team: { id }, incomplete: false });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test("offscreen mount warms teams once, polling only follows the room and keeps in-flight work", async () => {
  const cache = new QueryClient();
  const roots = [root("slow"), root("fast"), root("no-leader")];
  const calls = [];
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  const get = async ({ workspaceId }) => {
    calls.push(workspaceId);
    return workspaceId === "slow" ? slow : detail("quick");
  };
  const build = visible => officeTeamQueries("host", visible, async () => ({ roots }), get);
  const hidden = build(false);
  assert.equal(hidden.directory.refetchInterval, false);
  assert.equal(hidden.directory.refetchOnWindowFocus, false);
  assert.equal(hidden.directory.refetchOnReconnect, false);
  const { roots: listed } = await cache.fetchQuery(hidden.directory);
  const queries = officeTeamRequests(listed, index).map(hidden.detail);
  const observer = new QueriesObserver(cache, queries);
  const fetched = prefetchOfficeTeams(cache, queries, 1, new Map());
  prefetchOfficeTeams(cache, queries, 1, fetched);
  const unsubscribe = observer.subscribe(() => {});
  await tick();
  const [pending, ready] = observer.getCurrentResult();
  assert.equal(pending.isPending, true);
  assert.equal(ready.data.team.id, "quick");
  assert.deepEqual(calls, ["slow", "fast"]);
  const visible = build(true);
  assert.equal(visible.directory.refetchInterval, 5000);
  await cache.fetchQuery(visible.directory);
  prefetchOfficeTeams(cache, queries, 2, fetched);
  assert.deepEqual(calls, ["slow", "fast", "fast"]);
  release(detail("late"));
  await tick();
  assert.equal(observer.getCurrentResult()[0].data.team.id, "late");
  unsubscribe();
  cache.clear();
});

test("refresh retains the previous team on error, isolates hosts and skips removed roots", async () => {
  const cache = new QueryClient();
  let roots = [root("a"), root("b")];
  let fail = false;
  const calls = [];
  const queries = host => officeTeamQueries(host, true, async () => ({ roots }), async ({ workspaceId }) => {
    calls.push(workspaceId);
    if (fail) throw new Error("unavailable");
    return detail(workspaceId);
  });
  const host = queries("one");
  const [first] = officeTeamRequests(roots, index);
  const key = host.detail(first).queryKey;
  assert.notDeepEqual(key, host.detail({ ...first, workerIds: ["worker"] }).queryKey);
  assert.notDeepEqual(key, host.detail({ ...first, leaderId: "new-leader" }).queryKey);
  await cache.fetchQuery(host.directory);
  prefetchOfficeTeams(cache, officeTeamRequests(roots, index).map(host.detail), 1, new Map());
  await tick();
  assert.equal(cache.getQueryData(key).team.id, "a");
  assert.equal(cache.getQueryData(queries("two").detail(first).queryKey), undefined);
  fail = true;
  roots = [root("a")];
  await cache.fetchQuery(host.directory);
  prefetchOfficeTeams(cache, officeTeamRequests(roots, index).map(host.detail), 1, new Map());
  await tick();
  assert.deepEqual(calls, ["a", "b", "a"]);
  assert.equal(cache.getQueryState(key).status, "error");
  assert.equal(cache.getQueryData(key).team.id, "a");
  assert.deepEqual(cache.getQueryData(host.directory.queryKey).roots, roots);
  cache.clear();
});

test("desk navigation retains the request workspace across missing, delayed and cached teams", async () => {
  const { teamsWithWorkspaces } = await import("../client/office-teams.ts");
  const requests = ["absent", "pending", "live", "cached"].map(leaderId => ({
    workspaceId: "root-" + leaderId, leaderId, workerIds: [],
  }));
  const previous = new Map([
    ["absent", { id: "absent" }],
    ["cached", { id: "cached", workspaceId: "old" }],
  ]);
  const results = [{ data: { team: null } }, {}, { data: detail("live") }, {}];
  assert.deepEqual(teamsWithWorkspaces(requests, results, previous), [
    { id: "live", workspaceId: "root-live" },
    { id: "cached", workspaceId: "root-cached" },
  ]);
});
