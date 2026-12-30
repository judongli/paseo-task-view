import assert from "node:assert/strict";
import { test } from "node:test";
import { officeTeam, officeTeams } from "../server/office-teams.ts";
import { officeTeamRpc, officeTeamsRpc } from "../shared/office-teams.ts";
import { routeBookSchema } from "../shared/route-contracts.ts";

import { createCollectionQuery } from "../node_modules/@getpaseo/plugin/dist/client/query.js";
import { officeAgentIndex, officeAgentQuery } from "../client/office-agent-index.ts";

const thing = (id, steps = []) => ({ id, title: id, steps, createdAt: "", updatedAt: "" });
const book = (things, focusThingId) => routeBookSchema.parse({
  taskRootWorkspaceId: "root", things, focusThingId, updatedAt: "",
});
function fixture() {
  const workspaces = [
    { id: "root", title: "导航" },
    { id: "sub", metadata: { "paseo.taskParentWorkspaceId": "root" } },
    { id: "deep", parentWorkspaceId: "sub" },
    { id: "other", title: "打包", metadata: { "paseo.taskBucket": "autonomous" } },
    { id: "paused", status: "paused" },
    { id: "done", metadata: { "paseo.taskBucket": "completed" } },
    { id: "waiting", metadata: { "paseo.taskBucket": "paused" } },
  ];
  const agents = [
    { id: "leader", workspaceId: "root", status: "idle" },
    { id: "otherLeader", workspaceId: "other", status: "running" },
    { id: "pausedLeader", workspaceId: "paused", status: "running" },
    { id: "w", workspaceId: "sub", status: "initializing", title: "实现" },
    { id: "nested", workspaceId: "deep", status: "running", title: "验收" },
    { id: "idle", workspaceId: "root", labels: { "paseo.parent-agent-id": "leader" }, status: "idle" },
    { id: "s", workspaceId: "root", labels: { "paseo.role": "secretary" }, status: "running" },
  ];
  const calls = [];
  return {
    calls, snapshots: agents,
    workspaces: { list: async () => ({ entries: workspaces }) },
    agents: { ref: id => ({ refresh: async () => {
      calls.push(id);
      const agent = agents.find(a => a.id === id);
      return agent ? { agent } : null;
    } }) },
  };
}

const input = { workspaceId: "root", leaderId: "leader", workerIds: ["w", "nested"] };
const otherInput = { workspaceId: "other", leaderId: "otherLeader", workerIds: [] };
async function load(paseo, readBook) {
  const results = await Promise.all([input, otherInput].map(async request =>
    officeTeamRpc.output.parse(await officeTeam(paseo, officeTeamRpc.input.parse(request), readBook))));
  return { teams: results.map(r => r.team), incomplete: results.some(r => r.incomplete) };
}

test("office.team projects only the focused open route, independently tracking agents and assigned work", async () => {
  const route = book([thing("旧事"), thing("当前事项", [
    { id: "1", title: "准备", status: "done" },
    { id: "2", title: "修改", status: "doing", assignments: [
      { title: "切图", workerAgentId: "idle", status: "doing" },
      { title: "开发", workerAgentId: "w" }, { title: "修复", workerAgentId: "w" },
      { title: "翻译" },
    ], acceptanceCriteria: [{ id: "a", text: "可读" }, { id: "b", text: "可点击" }] },
    { id: "3", title: "测试" },
  ])], "当前事项");
  const result = await load(fixture(), async id => id === "root" ? route : book([]));
  const { teams: [leader, other, ...rest] } = result;
  assert.deepEqual(leader, {
    id: "leader", name: "导航", active: false, title: "当前事项", previous: "准备",
    current: "修改", acceptance: "可读 · 可点击", next: "测试", workers: [
      { id: "w", name: "实现", active: true, task: "开发 · 修复" },
      { id: "nested", name: "验收", active: true, task: "" },
      { id: "idle", name: "Worker", active: false, task: "切图" },
      { id: "unassigned:3", name: "待分配", unavailable: "unassigned", active: false, task: "翻译" },
    ],
  });
  assert.deepEqual(other, { id: "otherLeader", name: "打包", active: true,
    title: "", previous: "", current: "", acceptance: "", next: "", workers: [] });
  assert.equal(rest.length, 0);
});

test("completed route never loops to step one, stale focus and unreadable books are isolated", async () => {
  const route = book([
    { ...thing("验收完"), reviewStatus: "accepted" },
    { ...thing("关闭"), closedAt: "yesterday" },
    thing("待验收", [{ id: "1", title: "提交", status: "done" }]),
  ], "关闭");
  const { teams, incomplete } = await load(fixture(), async id => {
    if (id === "other") throw new Error("unreadable");
    return route;
  });
  assert.equal(incomplete, true);
  assert.equal(teams[0].title, "待验收");
  assert.equal(teams[0].previous, "提交");
  assert.equal(teams[0].current, "");
  assert.equal(teams[0].next, "");
  assert.equal(teams[1].title, "");
});

test("explicit bindings can include another leader, the same leader and a missing worker", async () => {
  const route = book([thing("联调", [{ id: "a", title: "开发", assignments: [
    { title: "协作", workerAgentId: "otherLeader" },
    { title: "确认", workerAgentId: "leader" },
    { title: "记录", workerAgentId: "gone" },
  ] }])]);
  const { teams } = await load(fixture(), async id => id === "root" ? route : book([]));
  const workers = teams[0].workers;
  assert.equal(workers.find(w => w.id === teams[1].id).active, true);
  assert.equal(workers.find(w => w.id === teams[0].id).active, false);
  assert.equal(workers.find(w => w.id === "gone").unavailable, "missing");
  assert.equal(teams[1].workers.length, 0);
});

test("directory filters before any agent reads, host index selects latest leader and active descendants", async () => {
  const p = fixture();
  const { roots } = officeTeamsRpc.output.parse(await officeTeams(p));
  assert.deepEqual(roots, [
    { workspaceId: "root", name: "导航", familyIds: ["root", "sub", "deep"] },
    { workspaceId: "other", name: "打包", familyIds: ["other"] },
  ]);
  const query = officeAgentQuery("local", roots);
  assert.deepEqual(query.hosts, ["local"]);
  const snapshots = [
    { id: "old", workspaceId: "root", status: "idle", updatedAt: "2026-01-01" },
    ...p.snapshots,
    { id: "closed", workspaceId: "root", status: "closed" },
    ...Array.from({ length: 1591 }, (_, i) => ({ id: String(i), workspaceId: "done", status: "running" })),
  ].map(a => ({ labels: {}, hostId: "local", ref: { id: a.id }, updatedAt: "2026-12-01", ...a }));
  const index = officeAgentIndex(createCollectionQuery()(snapshots, query));
  assert.deepEqual([...index.keys()], ["root", "other"]);
  assert.deepEqual(index.get("root"), { leaderId: "leader", workerIds: ["nested", "w"] });
  assert.deepEqual(index.get("other"), { leaderId: "otherLeader", workerIds: [] });
  for (const workspaceId of ["waiting", "done", "paused", "sub"]) {
    assert.equal((await officeTeam(p, { ...input, workspaceId }, assert.fail)).team, null);
  }
  assert.deepEqual(p.calls, []);
  const { team } = await officeTeam(p, { ...input, workerIds: ["otherLeader", "w", "w"] }, async () => book([]));
  assert.deepEqual(team.workers.map(a => a.id), ["w"]);
  assert.deepEqual(p.calls, ["leader", "otherLeader", "w"]);
  assert.equal((await officeTeam(p, { ...input, leaderId: "otherLeader" }, assert.fail)).team, null);
});

test("independent requests share directory pages and immediately reflect workspace subscription changes", async () => {
  const p = fixture();
  const calls = [];
  let observer;
  p.workspaces.list = async ({ page, subscribe }) => {
    calls.push(page.cursor);
    if (!subscribe) {
      observer.update({ type: "workspace_update", payload: { kind: "remove", id: "removed" } });
      return { entries: [{ id: "other" }, { id: "removed" }] };
    }
    return { entries: [{ id: "root" }], pageInfo: { hasMore: true, nextCursor: "after" },
      subscription: { subscribe(o) { observer = o; o.snapshot({}); }, release: async () => {} } };
  };
  let finish;
  const blocked = new Promise(resolve => { finish = resolve; });
  const slow = officeTeam(p, input, () => blocked);
  const fast = await officeTeam(p, otherInput, async () => book([]));
  assert.equal(fast.team.id, "otherLeader");
  finish(book([]));
  await slow;
  assert.deepEqual((await officeTeams(p)).roots.map(r => r.workspaceId), ["root", "other"]);
  observer.update({ type: "workspace_update", payload: { kind: "upsert",
    workspace: { id: "root", metadata: { "paseo.taskBucket": "paused" } } } });
  assert.equal((await officeTeam(p, input, assert.fail)).team, null);
  assert.deepEqual(calls, [undefined, "after"]);
});

test("a repeated directory cursor releases the subscription and the next request retries", async () => {
  const p = fixture();
  let released = 0;
  const list = p.workspaces.list;
  p.workspaces.list = async ({ subscribe }) => ({
    entries: [], pageInfo: { hasMore: true, nextCursor: "loop" },
    subscription: subscribe && { subscribe() {}, release: async () => { released++; } },
  });
  await assert.rejects(officeTeams(p), /Incomplete office directory/);
  assert.equal(released, 1);
  p.workspaces.list = list;
  assert.equal((await officeTeams(p)).roots.length, 2);
});
