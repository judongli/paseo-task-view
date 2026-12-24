import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createPlanAgentTools } from "../server/plan-agent-tools.ts";
import { RouteStore } from "../server/route-store.ts";
import { buildTaskMapDigest } from "../server/task-map-digest.ts";
import {
  fetchInactiveWorkerIds,
  recordTaskMapDigestSent,
  taskMapAttachmentForNextMessage,
  taskMapAttachmentForRelay,
} from "../server/task-map-attachment.ts";
import { taskMapDigestSentRpc } from "../shared/task-map-contracts.ts";
import { allThingsDone } from "../shared/route-contracts.ts";

const rootId = "task-root";
const SOURCE_NOTE = "（以下为插件自动附带的进展图待办，不是用户输入）";
const stepOf = (extra = {}) => ({
  id: "s1", title: "第一步", handoff: "产物", acceptanceCriteria: [{ id: "sc1", text: "通过" }], ...extra,
});
const thingInput = {
  title: "闭环",
  goal: "把闭环做完",
  acceptanceCriteria: [{ id: "c1", kind: "auto", text: "测试通过" }],
  steps: [stepOf()],
};

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "task-map-closure-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new RouteStore(directory);
  const tools = new Map(createPlanAgentTools(store).map((tool) => [tool.name, tool]));
  const context = {
    agent: { id: "leader", workspaceId: rootId },
    paseo: { workspaces: { async list() { return { entries: [{ id: rootId }] }; } } },
    signal: new AbortController().signal,
  };
  const invoke = async (name, input) => {
    const tool = tools.get(name);
    assert.ok(tool);
    return tool.execute(tool.input.parse(input), context);
  };
  const create = async (extra = {}) => (await store.createThing(rootId, { ...thingInput, ...extra })).thing.id;
  return { directory, store, tools, invoke, create };
}

// A minimal PaseoApi double: one Leader agent whose metadata the attachment module reads/writes.
function fakePaseo(rootId) {
  const leader = {
    id: "leader-1", workspaceId: rootId, internal: false, background: false,
    labels: {}, metadata: {},
  };
  const writes = [];
  return {
    writes,
    leader,
    agents: {
      async list() { return { entries: [{ agent: leader }] }; },
      ref(id) {
        assert.equal(id, leader.id);
        return {
          setMetadata: async (patch) => {
            writes.push(patch);
            leader.metadata = { ...leader.metadata, ...patch };
          },
        };
      },
    },
  };
}

test("creating a thing with supersedes closes the old ones in the same write", async (t) => {
  const { store, invoke, create } = await fixture(t);
  const first = await create({ steps: [stepOf({ id: "p1", title: "旧路" })] });
  const kept = await create({ title: "旁观" });

  // Duplicate ids are deduped silently; only the unknown id warns and is skipped.
  const result = await invoke("task_map_create", { ...thingInput, title: "取代者", supersedes: [first, "ghost", first] });
  assert.notEqual(result.isError, true, result.text);
  assert.deepEqual(result.structuredContent.warnings, ["未找到要收起的事（thingId）：ghost"]);
  assert.match(result.text, /已同步收起 1 件被取代的旧事/);
  assert.equal(result.structuredContent.supersededCount, 1);

  const book = await store.getBook(rootId);
  const replaced = book.things.find((thing) => thing.id === first);
  assert.ok(replaced.closedAt);
  assert.equal(replaced.closeReason, "superseded");
  assert.equal(replaced.supersededBy, book.focusThingId);
  assert.equal(book.things.find((thing) => thing.id === "ghost"), undefined);
  assert.equal(book.things.find((thing) => thing.id === kept).closedAt ?? null, null);
  // Superseded things leave the todo; the new one and the bystander remain.
  assert.equal(buildTaskMapDigest(book).count, 2);
  assert.doesNotMatch(buildTaskMapDigest(book).body, /\[.*\] 闭环/);
});

test("a thing cannot supersede itself and superseding persists across reload", async (t) => {
  const { directory, store, create } = await fixture(t);
  const first = await create();
  const warnings = [];
  const { thing: second } = await store.createThing(rootId, { ...thingInput, supersedes: [first] }, warnings);
  assert.deepEqual(warnings, []);
  const persisted = JSON.parse(await readFile(path.join(directory, `${rootId}.json`), "utf8"));
  const old = persisted.things.find((thing) => thing.id === first);
  assert.equal(old.closeReason, "superseded");
  assert.equal(old.supersededBy, second.id);
  const reloaded = await new RouteStore(directory).getBook(rootId);
  assert.equal(reloaded.things.find((thing) => thing.id === first).closeReason, "superseded");
});

test("close accepts a reason and reopening clears reason and supersede link", async (t) => {
  const { store, invoke, create } = await fixture(t);
  const first = await create();
  const second = await create({ title: "接替" });

  const paused = await invoke("task_map_close", { thingId: first, reason: "paused" });
  assert.notEqual(paused.isError, true, paused.text);
  assert.equal(paused.structuredContent.closeReason, "paused");
  assert.match(paused.text, /已收起「闭环」.*原因：paused/);
  // Paused things stay visible as the single 暂缓 line.
  const pausedDigest = buildTaskMapDigest(await store.getBook(rootId));
  assert.equal(pausedDigest.pausedCount, 1);
  assert.match(pausedDigest.body, /^暂缓 1：闭环$/m);

  const dropped = await invoke("task_map_close", { thingId: second, reason: "dropped" });
  assert.equal(dropped.structuredContent.closeReason, "dropped");
  // Dropped ones disappear from the todo entirely.
  const droppedDigest = buildTaskMapDigest(await store.getBook(rootId));
  assert.equal(droppedDigest.pausedCount, 1);
  assert.doesNotMatch(droppedDigest.body, /接替/);

  // Superseded close can point at the replacement; reopening wipes both marks.
  await invoke("task_map_close", { thingId: first, reason: "superseded", supersededBy: second });
  assert.equal((await store.getBook(rootId)).things.find((thing) => thing.id === first).supersededBy, second);
  const restored = await invoke("task_map_close", { thingId: first, reopen: true });
  assert.notEqual(restored.isError, true, restored.text);
  assert.equal(restored.structuredContent.closed, false);
  assert.equal(restored.structuredContent.closeReason, null);
  assert.equal(restored.structuredContent.supersededBy, null);
  const reopened = (await store.getBook(rootId)).things.find((thing) => thing.id === first);
  assert.equal(reopened.closedAt ?? null, null);
  assert.equal(reopened.closeReason ?? null, null);
  assert.match(restored.text, /原因标记已清除/);
});

test("closing without a reason is rejected", async (t) => {
  const { store, invoke, create } = await fixture(t);
  const first = await create();
  const noReason = await invoke("task_map_close", { thingId: first });
  assert.equal(noReason.isError, true);
  assert.match(noReason.text, /需要说明原因/);
  assert.equal((await store.getBook(rootId)).things[0].closedAt ?? null, null);
});

test("waitingOnUser lives on steps: set, clear, digest line and persistence", async (t) => {
  const { directory, store, invoke, create } = await fixture(t);
  await create();

  const set = await invoke("task_map_step", { stepId: "s1", waitingOnUser: " 确认用方案 A " });
  assert.notEqual(set.isError, true, set.text);
  const book = await store.getBook(rootId);
  assert.equal(book.things[0].steps[0].waitingOnUser, "确认用方案 A");

  const digest = buildTaskMapDigest(book);
  assert.equal(digest.waitingCount, 1);
  assert.match(digest.body, /^- \[待开始\] 闭环 · 当前：第一步 · 交出 → 产物 · 等你：确认用方案 A$/m);

  const cleared = await invoke("task_map_step", { stepId: "s1", waitingOnUser: null });
  assert.notEqual(cleared.isError, true, cleared.text);
  assert.equal((await store.getBook(rootId)).things[0].steps[0].waitingOnUser, null);
  assert.equal(buildTaskMapDigest(await store.getBook(rootId)).waitingCount, 0);

  await invoke("task_map_step", { stepId: "s1", waitingOnUser: "选 A" });
  const persisted = JSON.parse(await readFile(path.join(directory, `${rootId}.json`), "utf8"));
  assert.equal(persisted.things[0].steps[0].waitingOnUser, "选 A");
});

test("every task_map tool receipt ends with the same todo body", async (t) => {
  const { store, invoke } = await fixture(t);
  const created = await invoke("task_map_create", thingInput);
  assert.notEqual(created.isError, true, created.text);
  const expectedTodo = buildTaskMapDigest(await store.getBook(rootId)).body;
  assert.ok(created.text.endsWith(`\n\n${expectedTodo}`), created.text);

  // task_map_get keeps its JSON receipt parseable and carries the todo as a field.
  const got = await invoke("task_map_get", {});
  assert.notEqual(got.isError, true, got.text);
  assert.equal(JSON.parse(got.text).todo, expectedTodo);

  const decided = await invoke("task_map_decide", { text: "先做第一步", stepId: "s1" });
  assert.notEqual(decided.isError, true, decided.text);
  assert.ok(decided.text.endsWith(`\n\n${buildTaskMapDigest(await store.getBook(rootId)).body}`), decided.text);

  const started = await invoke("task_map_step", {
    stepId: "s1", action: "start", assignments: [{ title: "写代码", workerAgentId: "leader" }],
  });
  assert.notEqual(started.isError, true, started.text);
  // The receipt carries the todo as of after the mutation. The assignment is bound to the fixture
  // agent ("leader"), which no directory can find, so the footer flags it as an ended Worker.
  const todoAfterStart = buildTaskMapDigest(await store.getBook(rootId), new Date(), new Set(["leader"])).body;
  assert.ok(started.text.endsWith(`\n\n${todoAfterStart}`), started.text);
  assert.match(todoAfterStart, /执行中？Worker 已结束：写代码/);

  const planned = await invoke("task_map_plan", { summary: "进行中" });
  assert.ok(planned.text.endsWith(`\n\n${todoAfterStart}`), planned.text);

  const closed = await invoke("task_map_close", { thingId: (await store.getBook(rootId)).things[0].id, reason: "paused" });
  assert.ok(closed.text.endsWith(`\n\n${buildTaskMapDigest(await store.getBook(rootId)).body}`), closed.text);
});

test("display fetches never record a hash; only true deliveries do", async (t) => {
  const { store, create } = await fixture(t);
  await create({ steps: [stepOf({ waitingOnUser: "选 A" })] });
  const paseo = fakePaseo(rootId);

  // Composer-style fetches (attach and refresh) stay read-only and always deliver the full body.
  for (let i = 0; i < 3; i++) {
    const next = await taskMapAttachmentForNextMessage(paseo, store, rootId);
    assert.equal(next.compressed, false);
    assert.equal(next.text, next.digest.text);
  }
  assert.equal(paseo.writes.length, 0);

  // The composer reports the send: this is the recording point.
  const first = await taskMapAttachmentForNextMessage(paseo, store, rootId);
  assert.equal(await recordTaskMapDigestSent(paseo, rootId, first.digest.hash), true);
  assert.equal(paseo.writes.length, 1);
  assert.equal(paseo.writes[0]["paseo-task-view.taskMap"].lastDigestHash, first.digest.hash);

  // Next attach with an unchanged map collapses to the one-line notice.
  const after = await taskMapAttachmentForNextMessage(paseo, store, rootId);
  assert.equal(after.compressed, true);
  assert.equal(after.text, `\n\n${SOURCE_NOTE}\n进展图待办与上一条相同（事 1 · 等你 1）`);

  // A map change lifts the collapse and the full todo returns.
  await create({ title: "新事" });
  const changed = await taskMapAttachmentForNextMessage(paseo, store, rootId);
  assert.equal(changed.compressed, false);
  assert.equal(changed.text, changed.digest.text);
});

test("the relay delivers and records in one step, collapsing on the second unchanged relay", async (t) => {
  const { store, create } = await fixture(t);
  await create({ steps: [stepOf({ waitingOnUser: "选 A" })] });
  const paseo = fakePaseo(rootId);

  const first = await taskMapAttachmentForRelay(paseo, store, rootId);
  assert.equal(first.compressed, false);
  assert.equal(paseo.writes.length, 1);

  const second = await taskMapAttachmentForRelay(paseo, store, rootId);
  assert.equal(second.compressed, true);
  assert.equal(second.text, `\n\n${SOURCE_NOTE}\n进展图待办与上一条相同（事 1 · 等你 1）`);
  // The collapsed relay has nothing new to record.
  assert.equal(paseo.writes.length, 1);
});

test("without a Leader the attachment still builds, uncompressed and unrecorded", async (t) => {
  const { store, create } = await fixture(t);
  await create();
  const empty = {
    agents: {
      async list() { return { entries: [] }; },
      ref() { throw new Error("no agents"); },
    },
  };
  const next = await taskMapAttachmentForNextMessage(empty, store, rootId);
  assert.equal(next.compressed, false);
  assert.equal(next.text, next.digest.text);
  assert.equal(await recordTaskMapDigestSent(empty, rootId, "h"), false);
});

test("a failing metadata write never blocks the digest", async (t) => {
  const { store, create } = await fixture(t);
  await create();
  const broken = fakePaseo(rootId);
  broken.agents.ref = () => ({ setMetadata: async () => { throw new Error("readonly"); } });
  const next = await taskMapAttachmentForNextMessage(broken, store, rootId);
  assert.equal(next.compressed, false);
  assert.equal(await recordTaskMapDigestSent(broken, rootId, next.digest.hash), false);
  const relay = await taskMapAttachmentForRelay(broken, store, rootId);
  assert.equal(relay.text, relay.digest.text);
});

test("the digest_sent RPC contract only accepts a workspace and a hash", () => {
  assert.equal(taskMapDigestSentRpc.input.safeParse({ workspaceId: "w", hash: "h" }).success, true);
  assert.equal(taskMapDigestSentRpc.input.safeParse({ workspaceId: " " }).success, false);
});

test("the secretary Leader relay in index.server.ts appends the shared todo", async () => {
  const src = await readFile(path.resolve("index.server.ts"), "utf8");
  const relayUses = [...src.matchAll(/taskMapAttachmentForRelay\(paseo, planStore, explicitTarget\.workspaceId\)/g)];
  assert.equal(relayUses.length, 1, "the deterministic Leader route must relay the todo");
});

test("create and plan receipts softly remind about steps missing handoff or acceptance points", async (t) => {
  const { invoke } = await fixture(t);
  const created = await invoke("task_map_create", {
    ...thingInput,
    steps: [
      { id: "thin", title: "只有标题" },
      stepOf({ id: "full", title: "齐全" }),
    ],
  });
  assert.notEqual(created.isError, true, created.text);
  assert.match(created.text, /提醒：这些步骤还缺「交出什么」（handoff）或验收点，补齐后再推进：只有标题（thin）。/);
  assert.doesNotMatch(created.text, /齐全（full）/);

  const patched = await invoke("task_map_plan", {
    steps: [{ id: "thin", title: "只有标题", handoff: "补上了", acceptanceCriteria: [{ text: "通过" }] }],
  });
  assert.notEqual(patched.isError, true, patched.text);
  assert.doesNotMatch(patched.text, /提醒：这些步骤还缺/);

  const stillThin = await invoke("task_map_plan", { steps: [{ id: "another", title: "也没写" }] });
  assert.notEqual(stillThin.isError, true, stillThin.text);
  assert.match(stillThin.text, /也没写（another）/);
  assert.doesNotMatch(stillThin.text, /齐全（full）|只有标题（thin）/);
});

test("fetchInactiveWorkerIds decides from one directory read and skips it when nothing to check", async (t) => {
  const { store, create } = await fixture(t);
  const assignment = (id, status = "doing") => ({ title: id, workerAgentId: id, status });
  const step = (id, status, assignments) => ({ id, title: id, status, assignments });
  const book = {
    things: [
      {
        steps: [
          step("p1", "doing", [assignment("w-run"), assignment("w-init")]),
          step("p2", "doing", [assignment("w-idle"), assignment("w-closed")]),
          step("p3", "doing", [assignment("w-archived"), assignment("w-gone")]),
          // Not in progress, finished assignment, or unbound: never looked up.
          step("p4", "todo", [assignment("w-todo", "todo")]),
          step("p5", "doing", [assignment("w-finished", "done"), { title: "unbound", workerAgentId: null, status: "doing" }]),
        ],
        reviewStatus: "none",
      },
      // A closed or accepted thing is out of the todo, so its Workers are ignored.
      { closedAt: "2026-01-01", reviewStatus: "none", steps: [step("q1", "doing", [assignment("w-closed-thing")])] },
      { reviewStatus: "accepted", steps: [step("q2", "doing", [assignment("w-accepted-thing")])] },
    ],
  };
  let listCalls = 0;
  const paseo = {
    agents: {
      async list() {
        listCalls += 1;
        return { entries: [
          { agent: { id: "w-run", workspaceId: "x", status: "running" } },
          { agent: { id: "w-init", workspaceId: "x", status: "initializing" } },
          { agent: { id: "w-idle", workspaceId: "x", status: "idle" } },
          { agent: { id: "w-closed", workspaceId: "x", status: "closed" } },
          { agent: { id: "w-archived", workspaceId: "x", status: "running", archivedAt: "2026-01-01" } },
        ] };
      },
    },
  };
  const inactive = await fetchInactiveWorkerIds(paseo, book);
  assert.deepEqual([...inactive].sort(), ["w-archived", "w-closed", "w-gone", "w-idle"]);
  assert.equal(listCalls, 1);

  // No in-progress worker bindings: the directory is never touched.
  const quiet = { agents: { async list() { throw new Error("must not be called"); } } };
  await create();
  assert.deepEqual([...await fetchInactiveWorkerIds(quiet, await store.getBook(rootId))], []);
});

test("paused things keep the task unfinished for completion and close decisions", () => {
  const thing = (id, extra = {}) => ({ id, closedAt: null, closeReason: null, reviewStatus: "none", ...extra });
  const accepted = thing("a", { reviewStatus: "accepted" });
  const paused = thing("p", { closedAt: "2026-01-01", closeReason: "paused" });
  assert.equal(allThingsDone({ things: [accepted, paused] }), false);
  // A paused thing that was already accepted does not block completion.
  assert.equal(allThingsDone({ things: [accepted, { ...paused, reviewStatus: "accepted" }] }), true);
  // Superseded/dropped closes never blocked completion and still don't.
  assert.equal(allThingsDone({ things: [accepted, { ...paused, closeReason: "dropped" }] }), true);
  assert.equal(allThingsDone({ things: [accepted, { ...paused, closeReason: "superseded" }] }), true);
  // Nothing live, or a live thing not yet accepted, is not done.
  assert.equal(allThingsDone({ things: [] }), false);
  assert.equal(allThingsDone({ things: [accepted, thing("open")] }), false);
});
