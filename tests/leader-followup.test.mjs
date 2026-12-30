import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

async function fixture(run) {
  const assert = (await import("node:assert/strict")).default;
  const { writeFile, unlink } = await import("node:fs/promises");
  const { leaderFollowupService } = await import("./server/leader-followup-paseo.ts");
  const { followupDirectory } = await import("./server/secretary-followup.ts");
  const { watchdogBatch } = await import("./server/secretary-watchdog.ts");
  const { readTimelineMessage } = await import("./server/timeline-utils.ts");
  const start = Date.parse("2027-01-01T00:00Z");
  let time = start;
  const ws = { id: "root", background: false };
  const agent = { id: "leader", workspaceId: ws.id, background: false, status: "idle", labels: {} };
  const thing = { id: "T", decisions: [], steps: ["a", "b"].map(id => ({
    id, title: id, status: "doing", acceptanceCriteria: [],
  })) };
  const book = { taskRootWorkspaceId: ws.id, things: [thing] };
  const listeners = new Set();
  const store = {
    getBook: async () => book,
    subscribe(id, fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  const sent = [], receipts = [];
  const stats = { connects: 0, closes: 0, fail: false };
  const paseo = {
    config: { get: async () => ({ config: {} }) },
    workspaces: { ref: () => ({ refresh: async () => ws }), list: async () => ({ entries: [ws] }) },
    agents: { ref: id => ({
      refresh: async () => ({ agent: { ...agent, id } }),
      timeline: { refetch: async () => ({ entries: receipts }) },
      async send(text, options) {
        sent.push({ id, text, ...options });
        if (stats.fail) throw new Error("ack lost");
      },
    }) },
  };
  const open = () => leaderFollowupService(() => undefined, store, () => time, async () => {
    stats.connects++;
    return { paseo, close: async () => { stats.closes++; } };
  });
  let service = open();
  const call = async (input, who = agent) => JSON.parse((await service.tool.execute(input, { agent: who, paseo })).text);
  const schedule = (stepId = "a", n = 6) => ({
    action: "schedule", thingId: "T", stepId, at: new Date(start + n * 60000).toISOString(), reason: "复核",
  });
  const office = followupDirectory() + "/office.json";
  try {
    await run({
      assert, call, schedule, agent, ws, book, thing, sent, receipts, stats, paseo, store, readTimelineMessage,
      tick: n => { time = start + n * 60000; return service.tick(); },
      invalidate: id => service.invalidate(ws.id, id),
      sessionClosed: () => service.sessionClosed(ws.id, agent.id),
      restart: async () => { await service.close(); service = open(); },
      watchdog: () => watchdogBatch(paseo, store, service.coverage),
      notify: () => listeners.forEach(fn => fn(book)),
      meeting: on => on ? writeFile(office, JSON.stringify({ pending: { id: agent.id, since: time } })) : unlink(office),
    });
  } finally { await service.close(); }
}

function isolated(name, run) {
  test(name, async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "leader-followup-"));
    try {
      const child = spawnSync(process.execPath, ["-e", `await (${fixture})(${run})`], {
        env: { ...process.env, HOME: home, USERPROFILE: home, PASEO_HOME: home },
        encoding: "utf8", timeout: 10000,
      });
      assert.equal(child.status, 0, child.stderr);
    } finally { await rm(home, { recursive: true, force: true }); }
  });
}

isolated("Leader map tools and guidance stay scoped on open and replay", async ({ assert, paseo, ws }) => {
  const { default: contribute } = await import("./index.server.ts");
  const { buildLeaderSystemPrompt } = await import("./server/plan-agent-tools.ts");
  const hooks = new Map();
  const close = contribute({ handle() {}, addHook(k, f) { hooks.set(k, f); return () => {}; } });
  try {
    const other = { name: "task_map_external" };
    const keep = "Documentation mentions task_map_step and leader_followup";
    const base = {
      agentId: "leader", workspaceId: ws.id, labels: {}, tools: [other],
      purpose: "interactive", reason: "create", background: false, appendSystemPrompt: [keep],
    };
    const open = async patch => {
      const request = { ...base, ...patch };
      return await hooks.get("agent.open.before")({ request }, { paseo }) ?? request;
    };
    const prompt = buildLeaderSystemPrompt();
    const leader = await open({ parentAgentId: null });
    const names = request => request.tools.map(t => t.name);
    const maps = ["get", "create", "plan", "step", "decide", "submit_review", "close"].map(s => "task_map_" + s);
    assert.deepEqual(names(leader).sort(), [other.name, ...maps, "leader_message_secretary", "leader_followup"].sort());
    assert.deepEqual(leader.appendSystemPrompt, [keep, prompt]);
    const child = await open({ ...leader, labels: { "paseo.parent-agent-id": "leader" } });
    const fieldOnly = await open({ parentAgentId: "leader" });
    assert.deepEqual([names(child), names(fieldOnly)], [[other.name], [other.name]]);
    assert.deepEqual(child.appendSystemPrompt, [keep]);

    const stale = leader.tools.slice(1).map(({ name }) => ({ name }));
    const inherited = {
      tools: [other, ...stale, ...stale],
      appendSystemPrompt: [keep, prompt, "left" + prompt + "right", prompt],
    };
    const replay = await open({ ...inherited, reason: "resume" });
    assert.deepEqual(replay.tools, leader.tools);
    assert.deepEqual(replay.appendSystemPrompt, [keep, "leftright", prompt]);
    assert.deepEqual(await open(replay), replay);
    for (const patch of [{ parentAgentId: "leader" }, { background: true }, { purpose: "history" },
      { workspaceId: null }, { labels: { "paseo-task-view.memory-dream": "fake" } }]) {
      const result = await open({ ...inherited, ...patch });
      assert.deepEqual(result.tools, [other]);
      assert.deepEqual(result.appendSystemPrompt, [keep, "leftright"]);
    }
    const secretary = await open({ ...inherited, background: true, labels: { "paseo.role": "secretary" } });
    assert.ok(names(secretary).includes("secretary_followup"));
    assert.ok(stale.every(t => !names(secretary).includes(t.name)));
    assert.ok(!secretary.appendSystemPrompt.join("").includes(prompt));
    assert.deepEqual(await open(secretary), secretary);
    ws.parentWorkspaceId = "parent";
    assert.deepEqual((await open(inherited)).tools, [other]);
    assert.deepEqual((await open({ appendSystemPrompt: [keep, prompt] })).appendSystemPrompt, [keep]);
  } finally { await close(); }
});

isolated("leader tool is stripped on replay for workers and secretary and protects each session", async ({
  assert, paseo, agent, ws, call, schedule, book,
}) => {
  const { default: contribute } = await import("./index.server.ts");
  const hooks = new Map();
  const close = contribute({ handle() {}, addHook(k, f) { hooks.set(k, f); return () => {}; } });
  try {
    const open = patch => hooks.get("agent.open.before")({ request: {
      agentId: agent.id, workspaceId: ws.id, labels: {}, tools: [{ name: "leader_followup" }],
      purpose: "interactive", reason: "create", background: false, ...patch,
    } }, { paseo });
    const has = async patch => (await open(patch)).tools.filter(t => t.name === "leader_followup").length;
    assert.equal(await has({}), 1);
    for (const patch of [{ background: true }, { labels: { "paseo.parent-agent-id": "p" } },
      { labels: { "paseo.role": "secretary" }, background: true }, { purpose: "history" }]) {
      assert.equal(await has(patch), 0);
    }
    for (const patch of [{ background: true }, { parentAgentId: "p" }, { workspaceId: "other" },
      { labels: { "paseo.role": "secretary" } }]) await assert.rejects(call(schedule(), { ...agent, ...patch }));
    ws.parentWorkspaceId = "other";
    assert.equal(await has({}), 0);
    await assert.rejects(call(schedule()));
    delete ws.parentWorkspaceId;
    book.taskRootWorkspaceId = "other";
    await assert.rejects(call(schedule()));
    book.taskRootWorkspaceId = ws.id;
    for (const patch of [{ agentId: "other" }, { stepId: "missing" }, { thingId: "missing" },
      { at: "2027-01-01T00:06" }, { reason: "" }]) await assert.rejects(call({ ...schedule(), ...patch }));
    await assert.rejects(call(schedule("a", 4)));
    const clock = await call({ action: "list" });
    assert.equal(clock.now, "2027-01-01T00:00:00.000Z");
    assert.equal(clock.earliestAt, schedule("a", 5).at);
    assert.equal(clock.suggestedAt, schedule().at);
    await call(schedule());
    assert.equal((await call(schedule("a", 7))).updated, true);
    assert.deepEqual((await call({ action: "list" }, { ...agent, id: "other" })).plans, []);
    assert.equal((await call({ action: "cancel", thingId: "T", stepId: "a" })).cancelled, true);
  } finally { await close(); }
});

isolated("cold batch, meeting and permission deferral, receipt recovery, cooldown and human text", async ({
  assert, call, schedule, agent, restart, tick, sent, stats, meeting, receipts, readTimelineMessage,
}) => {
  await call(schedule());
  await call(schedule("b"));
  await restart();
  await tick(4);
  assert.equal(stats.connects, 0);
  agent.status = "running";
  await tick(6);
  agent.status = "idle";
  agent.pendingPermissions = [{}];
  await tick(7);
  agent.pendingPermissions = [];
  await meeting(true);
  await tick(8);
  await meeting(false);
  assert.equal(sent.length, 0);
  stats.fail = true;
  await Promise.all([tick(9), tick(9)]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].sourceAgentId, agent.id);
  assert.equal(sent[0].id, agent.id);
  assert.equal(sent[0].activeTurnBehavior, "queue");
  assert.deepEqual(JSON.parse(sent[0].text.split("\n").at(-1)).map(p => p.stepId), ["a", "b"]);
  assert.equal(readTimelineMessage({ item: { type: "user_message", text: sent[0].text } }), null);
  await restart();
  await tick(9.5);
  assert.equal(sent.length, 1);
  await tick(10);
  assert.equal(sent[1].messageId, sent[0].messageId);
  receipts.push({ item: { type: "tool_call", callId: "paseo-agent-message:" + sent[0].messageId } });
  stats.fail = false;
  await call(schedule("a", 15));
  await tick(12);
  await tick(15);
  assert.equal(sent.length, 2);
  await tick(17);
  assert.equal(sent.length, 3);
  assert.equal(stats.connects, stats.closes);
});

isolated("route replacement, transient waits, closure and archived leaders invalidate alarms; coverage is per thing", async ({
  assert, call, schedule, thing, agent, book, ws, watchdog, tick, sent, notify,
}) => {
  await call(schedule());
  assert.equal(await watchdog(), null);
  book.things.push({ ...thing, id: "other" });
  assert.ok(await watchdog());
  book.things.pop();
  thing.steps[0].title = "replacement";
  assert.ok(await watchdog());
  assert.deepEqual((await call({ action: "list" })).plans, []);
  await call(schedule());
  thing.decisions.push({ text: "换做法：replacement → b" });
  assert.deepEqual((await call({ action: "list" })).plans, []);
  for (const [obj, field, value] of [[thing, "reviewStatus", "accepted"], [thing, "reviewStatus", "pending"],
    [thing, "closedAt", "today"], [thing.steps[0], "status", "done"], [thing.steps[1], "waitingOnUser", "确认"]]) {
    await call(schedule());
    const old = obj[field];
    obj[field] = value;
    notify();
    obj[field] = old;
    notify();
    assert.deepEqual((await call({ action: "list" })).plans, []);
  }
  let minute = 6;
  for (const [obj, field, value] of [[agent, "archivedAt", "today"],
    [agent, "workspaceId", "elsewhere"], [ws, "archivingAt", "today"], [ws, "status", "paused"]]) {
    await call(schedule("a", minute));
    const old = obj[field];
    obj[field] = value;
    await tick(minute);
    obj[field] = old;
    assert.deepEqual((await call({ action: "list" })).plans, []);
    minute += 6;
  }
  assert.equal(sent.length, 0);
});

isolated("archive persists before startup, never redirects, and final busy guard preserves a pending alarm", async ({
  assert, agent, call, schedule, restart, tick, invalidate, sent, paseo,
}) => {
  await call(schedule());
  await call(schedule(), { ...agent, id: "second" });
  await restart();
  await invalidate(agent.id);
  await restart();
  const ref = paseo.agents.ref;
  let checks = 0;
  paseo.agents.ref = id => ({
    ...ref(id),
    async refresh() {
      const result = await ref(id).refresh();
      if (++checks === 2) result.agent.activeTurn = { id: "busy" };
      return result;
    },
  });
  await tick(6);
  assert.equal(sent.length, 0);
  await tick(7);
  assert.deepEqual(sent.map(s => s.id), ["second"]);
});

isolated("editing b or appending c preserves a through notification, restart, watchdog and delivery", async ({
  assert, call, schedule, thing, notify, restart, watchdog, tick, sent,
}) => {
  await call(schedule("a"));
  await call(schedule("b"));
  thing.steps[1].title = "new b";
  notify();
  const pending = async () => (await call({ action: "list" })).plans.map(p => p.stepId);
  assert.deepEqual(await pending(), ["a"]);
  thing.steps.push({ ...thing.steps[1], id: "c", title: "c" });
  thing.summary = "progress";
  notify();
  await restart();
  assert.deepEqual(await pending(), ["a"]);
  assert.equal(await watchdog(), null);
  await tick(6);
  assert.equal(sent.length, 1);
  assert.deepEqual(JSON.parse(sent[0].text.split("\n").at(-1)).map(p => p.stepId), ["a"]);
});

isolated("partial replan keeps the prefix and invalidates the entire reused suffix", async ({
  assert, call, schedule, thing, notify, restart,
}) => {
  thing.steps.push({ ...thing.steps[1], id: "c", title: "c" });
  for (const id of ["a", "b", "c"]) await call(schedule(id));
  thing.decisions.push({ at: "now", stepId: "a", text: "换做法：b → c" });
  notify();
  await restart();
  const pending = async () => (await call({ action: "list" })).plans.map(p => p.stepId);
  assert.deepEqual(await pending(), ["a"]);
  await call(schedule("b"));
  await call(schedule("c"));
  thing.decisions.push({ at: "later", stepId: "b", text: "换做法：c" });
  notify();
  assert.deepEqual(await pending(), ["a", "b"]);
  thing.steps[1].handoff = "different deliverable";
  notify();
  assert.deepEqual(await pending(), ["a"]);
});

isolated("permission arriving during the last book read defers delivery without consuming the alarm", async ({
  assert, call, schedule, agent, store, book, tick, sent,
}) => {
  await call(schedule());
  let reads = 0;
  store.getBook = async () => {
    if (++reads === 2) agent.pendingPermissions = [{ id: "late" }];
    return book;
  };
  await tick(6);
  assert.equal(agent.pendingPermissions.length, 1);
  assert.equal(sent.length, 0);
  agent.pendingPermissions = [];
  await tick(7);
  assert.equal(sent.length, 1);
  assert.deepEqual((await call({ action: "list" })).plans, []);
});

isolated("a schedule suspended across archive cannot revive an alarm even after the same Leader reopens", async ({
  assert, call, schedule, agent, store, book, invalidate, restart,
}) => {
  for (const owner of [agent.id, undefined]) {
    await call(schedule("b"));
    const arrived = Promise.withResolvers();
    const resume = Promise.withResolvers();
    let reads = 0;
    store.getBook = async () => {
      if (++reads === 2) {
        arrived.resolve();
        await resume.promise;
      }
      return book;
    };
    const pending = call(schedule("a"));
    await arrived.promise;
    agent.status = "closed";
    await invalidate(owner);
    agent.status = "idle";
    resume.resolve();
    await assert.rejects(pending, /会话/);
    await restart();
    assert.deepEqual((await call({ action: "list" })).plans, []);
  }
  await call(schedule());
  assert.equal((await call({ action: "list" })).plans.length, 1);
});

isolated("a step completed during the final permission refresh cannot receive a stale alarm", async ({
  assert, call, schedule, paseo, thing, notify, tick, sent,
}) => {
  await call(schedule());
  const ref = paseo.agents.ref;
  let checks = 0;
  paseo.agents.ref = id => ({
    ...ref(id),
    async refresh() {
      if (++checks === 2) {
        thing.steps[0].status = "done";
        notify();
      }
      return ref(id).refresh();
    },
  });
  await tick(6);
  assert.equal(checks, 2);
  assert.deepEqual(sent, []);
  assert.deepEqual((await call({ action: "list" })).plans, []);
});

isolated("idle reclaim parks a long alarm across restart and retries only the original Leader every 15 minutes", async ({
  assert, agent, call, schedule, restart, tick, sent, stats, sessionClosed, paseo, thing,
}) => {
  const receipt = await call(schedule("a", 60));
  await call(schedule("b", 60));
  const ref = paseo.agents.ref;
  paseo.agents.ref = id => id === "replacement" ? {
    refresh: async () => ({ agent: { ...agent, id, status: "idle" } }),
  } : ref(id);
  agent.status = "closed";
  await sessionClosed();
  await restart();
  await tick(60);
  assert.equal(stats.connects, 1);
  await assert.rejects(call(schedule("a", 80)));
  assert.deepEqual((await call({ action: "list" }, { ...agent, id: "replacement" })).plans, []);
  await restart();
  await tick(74);
  assert.equal(stats.connects, 1);
  await tick(75);
  assert.equal(stats.connects, 2);
  assert.deepEqual(sent, []);
  agent.status = "idle";
  assert.deepEqual((await call({ action: "list" })).plans.map(p => p.stepId), ["a", "b"]);
  thing.steps[1].title = "replaced while closed";
  await tick(90);
  await tick(105);
  assert.deepEqual(sent.map(s => s.id), [agent.id]);
  assert.deepEqual(JSON.parse(sent[0].text.split("\n").at(-1)).map(p => p.stepId), ["a"]);
  assert.match(receipt.note, /60 分钟.*可能延期.*原会话/);
});

isolated("close rejects an in-flight reschedule but keeps the previous confirmed time until cancelled", async ({
  assert, agent, call, schedule, store, book, sessionClosed, restart, tick, sent,
}) => {
  await call(schedule("a", 10));
  const arrived = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let reads = 0;
  store.getBook = async () => {
    if (++reads === 2) {
      arrived.resolve();
      await resume.promise;
    }
    return book;
  };
  const pending = call(schedule("a", 20));
  await arrived.promise;
  agent.status = "closed";
  await sessionClosed();
  agent.status = "idle";
  resume.resolve();
  await assert.rejects(pending, /会话/);
  await restart();
  assert.deepEqual((await call({ action: "list" })).plans.map(p => p.at), [schedule("a", 10).at]);
  assert.equal((await call({ action: "cancel", thingId: "T", stepId: "a" })).cancelled, true);
  await tick(21);
  assert.deepEqual(sent, []);
});

isolated("closed without a hook still parks; archive or completion clears parked alarms", async ({
  assert, agent, call, schedule, tick, sent, invalidate, restart, thing,
}) => {
  for (const [index, reason] of ["resume", "archive", "complete"].entries()) {
    const due = index * 30 + 6;
    await call(schedule("a", due));
    agent.status = "closed";
    await tick(due);
    if (reason === "archive") await invalidate(agent.id);
    if (reason === "complete") thing.steps[0].status = "done";
    await restart();
    agent.status = "idle";
    await tick(due + 15);
    assert.equal(sent.length, 1);
    assert.deepEqual((await call({ action: "list" })).plans, []);
  }
});

isolated("registered close hook preserves the original alarm while agent archive removes it", async ({
  assert, agent, ws, paseo, sent,
}) => {
  const { RouteStore } = await import("./server/route-store.ts");
  const { default: contribute } = await import("./index.server.ts");
  const { thing } = await new RouteStore().createThing(ws.id, {
    title: "local fixture", goal: "check hooks", acceptanceCriteria: [{ text: "verified" }],
    steps: [{ id: "a", title: "check" }],
  });
  const hooks = new Map();
  const cleanup = contribute({ handle() {}, addHook(k, f) { hooks.set(k, f); return () => {}; } });
  try {
    const launch = await hooks.get("agent.open.before")({ request: {
      agentId: agent.id, workspaceId: ws.id, labels: {}, tools: [],
      purpose: "interactive", reason: "create", background: false,
    } }, { paseo });
    const tool = launch.tools.find(t => t.name === "leader_followup");
    const invoke = async input => (await tool.execute(input, { agent, paseo })).structuredContent;
    const result = await invoke({ action: "schedule", thingId: thing.id, stepId: "a",
      at: new Date(Date.now() + 7200000).toISOString(), reason: "check" });
    assert.match(result.note, /可能延期/);
    agent.status = "closed";
    await hooks.get("agent.close.after")({ agent }, { paseo });
    agent.status = "idle";
    assert.deepEqual((await invoke({ action: "list" })).plans, [result.plan]);
    await hooks.get("agent.archive.after")({ agent }, { paseo });
    assert.deepEqual((await invoke({ action: "list" })).plans, []);
    assert.deepEqual(sent, []);
  } finally { await cleanup(); }
});
