import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { z } from "zod";
import { secretaryFollowupService } from "../server/secretary-followup-paseo.ts";
import { SecretaryFollowups } from "../server/secretary-followup.ts";

const start = Date.parse("2027-01-01T00:00:00Z");
const minutes = n => n * 60_000;
const schedule = (key, n = 6) => ({
  action: "schedule", key, reason: "核实 " + key, at: new Date(start + minutes(n)).toISOString(),
});
async function isolated(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "followup-"));
  const file = path.join(dir, "plans.json");
  const calls = [];
  const target = {
    recipient: "secretary",
    received: async () => false,
    async send(batch, id) { calls.push({ batch, id }); },
  };
  let now = start;
  const instances = [];
  function open(prepare = deliver => deliver(target)) {
    const service = new SecretaryFollowups(prepare, file, () => now);
    instances.push(service);
    return service;
  }
  try {
    await run({ open, target, calls, file, advance: n => { now = start + minutes(n); } });
  } finally {
    await Promise.all(instances.map(s => s.close()));
    await rm(dir, { recursive: true, force: true });
  }
}

test("secretary wire preserves offsets and UTC while the scheduler validates dates and lead time", () =>
  isolated(async ({ open, advance, calls }) => {
    const { tool } = secretaryFollowupService(() => undefined, undefined, () => start,
      async () => { throw new Error("unexpected connection"); });
    const schema = z.toJSONSchema(tool.input, { target: "draft-7", io: "input" });
    assert.deepEqual(schema.properties.at, { type: "string" });
    const host = z.fromJSONSchema(JSON.parse(JSON.stringify(schema)));
    const scheduler = open();
    const scheduleAt = (key, at) => scheduler.execute(tool.input.parse(host.parse({ ...schedule(key), at })));
    const offset = "2027-01-01T08:05:30.495+08:00";
    const utc = "2027-01-01T00:05:30.495Z";
    assert.equal((await scheduleAt("offset", offset)).plan.at, offset);
    assert.equal((await scheduleAt("utc", utc)).plan.at, utc);
    for (const invalid of ["2027-01-01T08:05:30.495", "2027-02-30T08:05:30.495+08:00",
      "2027-01-01T08:05:30.495+25:00", "2027-01-01T08:04:59.999+08:00", "2027-01-01T00:04:59.999Z"]) {
      await assert.rejects(scheduleAt("invalid", invalid));
    }
    advance(5);
    await scheduler.tick();
    assert.equal(calls.length, 0);
    advance(6);
    await scheduler.tick();
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].batch.map(plan => plan.at), [offset, utc]);
  }));

test("explicit timezone, stable keys, cancellation, empty and future plans never connect", () =>
  isolated(async ({ open, advance }) => {
    let attempts = 0;
    const s = open(async () => { attempts++; });
    await s.tick();
    const clock = await s.execute({ action: "list" });
    assert.equal(clock.now, "2027-01-01T00:00:00.000Z");
    assert.equal(clock.earliestAt, "2027-01-01T00:05:00.000Z");
    assert.equal(clock.suggestedAt, "2027-01-01T00:06:00.000Z");
    await assert.rejects(s.execute(schedule("a", 4)), error =>
      error.message.includes(clock.earliestAt) && error.message.includes(clock.suggestedAt));
    for (const at of ["2027-01-01T00:06", "2027-02-30T00:06Z", "2027-01-01T00:04Z", "2026-01-01T00:06Z"]) {
      await assert.rejects(s.execute({ ...schedule("a"), at }));
    }
    await assert.rejects(s.execute({ ...schedule("a"), reason: " " }));
    await s.execute(schedule("a"));
    assert.equal((await s.execute({ ...schedule("a"), at: "2027-01-01T08:10+08:00" })).updated, true);
    advance(9);
    await s.tick();
    assert.equal((await s.execute({ action: "list" })).plans.length, 1);
    assert.equal((await s.execute({ action: "cancel", key: "a" })).cancelled, true);
    advance(12);
    await s.tick();
    assert.equal(attempts, 0);
  }));

test("overdue restart batches once under concurrent ticks and persists cooldown", () =>
  isolated(async ({ open, advance, calls }) => {
    const first = open();
    for (const [key, n] of [["a", 5], ["b", 6], ["c", 9]]) await first.execute(schedule(key, n));
    await first.close();
    advance(8);
    const one = open(), two = open();
    await Promise.all([one.tick(), one.tick(), two.tick(), first.tick()]);
    assert.deepEqual(calls.map(c => c.batch.map(p => p.key)), [["a", "b"]]);
    advance(10);
    await two.tick();
    assert.equal(calls.length, 1);
    advance(13);
    await two.tick();
    assert.equal(calls[1].batch[0].key, "c");
    assert.deepEqual((await one.execute({ action: "list" })).plans, []);
  }));

test("edits during connection are honored, close prevents pending send", () =>
  isolated(async ({ open, advance, calls, target }) => {
    const s = open(async deliver => {
      await s.execute({ action: "cancel", key: "a" });
      await s.execute(schedule("b", 15));
      await deliver(target);
    });
    await s.execute(schedule("a"));
    await s.execute(schedule("b"));
    advance(7);
    await s.tick();
    assert.equal(calls.length, 0);
    await s.close();
    let release, started;
    const ready = new Promise(resolve => { started = resolve; });
    const waiting = open(async deliver => {
      await new Promise(resolve => { release = resolve; started(); });
      await deliver(target);
    });
    advance(16);
    const pending = waiting.tick();
    await ready;
    const closing = waiting.close();
    release();
    await Promise.all([pending, closing]);
    assert.equal(calls.length, 0);
  }));

test("failed send backs off across restarts, reuses message ID, recovers lost ack", () =>
  isolated(async ({ open, advance, calls, target }) => {
    const send = target.send;
    target.send = async (...args) => { await send(...args); throw new Error("timeout"); };
    const s = open();
    await s.execute(schedule("a"));
    advance(6);
    await s.tick();
    await s.close();
    const next = open();
    for (const n of [6.5, 7, 8]) { advance(n); await next.tick(); }
    assert.equal(calls.length, 2);
    assert.equal(calls[0].id, calls[1].id);
    target.received = async (_, id) => id === calls[0].id;
    advance(9);
    await next.tick();
    assert.equal(calls.length, 2);
    assert.deepEqual((await next.execute({ action: "list" })).plans, []);
    target.send = async (batch, id, context) => {
      assert.equal(context.lastSent, start + minutes(7), "receipt uses the retried snapshot, not recovery time");
      await send(batch, id);
    };
    await next.execute(schedule("b", 16));
    advance(16);
    await next.tick();
    assert.equal(calls.length, 3);
  }));

test("legacy cooldown yields to the delivered snapshot while cooldown still starts at completion", () =>
  isolated(async ({ open, file, advance, target }) => {
    await writeFile(file, JSON.stringify({ plans: [], cooldown: start + minutes(5), retry: 0, failures: 0 }));
    const contexts = [];
    target.send = async (_batch, _id, context) => {
      contexts.push(context);
      if (contexts.length === 1) advance(8);
    };
    const service = open();
    await service.execute(schedule("first"));
    await service.execute(schedule("second", 11));
    advance(6);
    await service.tick();
    await service.close();
    const restarted = open();
    advance(11);
    await restarted.tick();
    assert.equal(contexts.length, 1);
    advance(13);
    await restarted.tick();
    assert.deepEqual(contexts.map(c => c.lastSent), [start, start + minutes(6)]);
  }));

test("restored timer runs without a page, a failed send is retried successfully", () =>
  isolated(async ({ open, advance, calls, target }) => {
    const first = open();
    await first.execute(schedule("timer"));
    await first.close();
    let notify;
    const attempted = new Promise(resolve => { notify = resolve; });
    const restored = open(deliver => deliver({
      ...target,
      async send() { notify(); throw new Error("offline"); },
    }));
    advance(5.999);
    await restored.tick();
    advance(6);
    let timeout;
    try {
      await Promise.race([attempted, new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("timer did not run")), 1500);
      })]);
      await restored.tick();
    } finally {
      clearTimeout(timeout);
    }
    await restored.close();
    advance(7);
    const retry = open();
    await retry.tick();
    assert.equal(calls[0].batch[0].key, "timer");
    assert.deepEqual((await retry.execute({ action: "list" })).plans, []);
  }));

test("lost ack and empty timeline retry A verbatim after restart, B waits", () =>
  isolated(async ({ open, advance, target, calls }) => {
    const first = open(deliver => deliver({
      ...target,
      async send(...args) { await target.send(...args); throw new Error("ack lost"); },
    }));
    await first.execute(schedule("A", 5));
    advance(5);
    await first.tick();
    await first.close();
    const restored = open();
    await restored.execute(schedule("B", 11));
    advance(12);
    await restored.tick();
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], calls[0]);
    assert.deepEqual(calls[1].batch.map(p => p.key), ["A"]);
    advance(17);
    await restored.tick();
    assert.deepEqual(calls[2].batch.map(p => p.key), ["B"]);
    assert.notEqual(calls[2].id, calls[0].id);
  }));

test("partial retry keeps the original UUID through fingerprint conflicts until a receipt arrives", () =>
  isolated(async ({ open, advance, target, calls }) => {
    const first = open(deliver => deliver({
      ...target,
      async send(...args) { await target.send(...args); throw new Error("ack lost"); },
    }));
    for (const name of ["A", "B", "C"]) await first.execute(schedule(name));
    advance(6);
    await first.tick();
    await first.close();
    const restored = open(deliver => deliver({
      ...target,
      async send(batch, id) {
        await target.send(batch, id);
        if (id === calls[0].id && JSON.stringify(batch) !== JSON.stringify(calls[0].batch)) {
          throw new Error("agent_request_key_conflict");
        }
      },
    }));
    await restored.execute({ action: "cancel", key: "A" });
    await restored.execute(schedule("B", 13));
    advance(14);
    await restored.tick();
    assert.equal(calls[1].id, calls[0].id);
    assert.deepEqual(calls[1].batch.map(p => p.key), ["C"]);
    assert.deepEqual((await restored.execute({ action: "list" })).plans.map(p => p.key), ["C", "B"]);
    advance(15);
    await restored.tick();
    assert.equal(calls.length, 2);
    await restored.close();
    target.received = async (recipient, id) => recipient === target.recipient && id === calls[0].id;
    const next = open();
    advance(16);
    await next.tick();
    assert.equal(calls.length, 2);
    assert.deepEqual((await next.execute({ action: "list" })).plans.map(p => p.key), ["B"]);
    advance(21);
    await next.tick();
    assert.deepEqual(calls[2].batch.map(p => p.key), ["B"]);
    assert.notEqual(calls[2].id, calls[0].id);
  }));

test("watchdog remembers versions across ABA, restart and bounded history without hiding new work", () =>
  isolated(async ({ open, target, calls, advance, file }) => {
    let service = open();
    async function poll(minute, versions) {
      advance(minute);
      target.watchdog = { batch: createHash("sha256").update(JSON.stringify(versions)).digest("hex"), versions, confirm: async () => true };
      await service.checkWatchdog();
    }
    await poll(0, ["a1", "b1"]);
    await poll(60, ["a1"]);
    await service.close();
    service = open();
    await poll(120, ["a1", "b1"]);
    await poll(180, ["b1"]);
    assert.equal(calls.length, 1);
    await poll(185, ["a2", "b1"]);
    await poll(245, ["a1", "b1"]);
    assert.equal(calls.length, 2);
    const large = Array.from({ length: 500 }, (_, i) => String(i).padStart(32, "0"));
    await poll(250, large);
    await poll(310, large);
    assert.equal(calls.length, 3);
    const saved = JSON.parse(await readFile(file, "utf8"));
    assert.equal(saved.watchdog.versions.length, 256);
    await poll(315, [...large, "new"]);
    assert.equal(calls.length, 4);
  }));

test("unknown watchdog receipt backs off persistently with one ID, leaving alarms and new work independent", () =>
  isolated(async ({ open, target, calls, advance }) => {
    const attempts = [];
    let minute = 0, probes = 0;
    target.watchdog = { batch: "ab", versions: ["a", "b"], confirm: async () => true };
    target.received = async () => { probes++; return false; };
    const startService = () => open(deliver => deliver({
      ...target,
      async send(batch, id) {
        await target.send(batch, id);
        if (batch === null && target.watchdog.batch !== "new") {
          attempts.push(minute);
          throw new Error("agent_request_outcome_unknown");
        }
      },
    }));
    let service = startService();
    for (; minute <= 995; minute += 5) {
      advance(minute);
      if (minute === 10 || minute === 640) {
        await service.close();
        service = startService();
      }
      if (minute === 20) target.watchdog = { ...target.watchdog, batch: "a", versions: ["a"] };
      if (minute === 40) target.watchdog = { ...target.watchdog, batch: "ab", versions: ["a", "b"] };
      await service.checkWatchdog();
    }
    assert.deepEqual(attempts, [0, 5, 15, 35, 75, 155, 315, 635, 995]);
    assert.equal(probes, attempts.length - 1);
    assert.equal(new Set(calls.map(c => c.id)).size, 1);
    await service.execute(schedule("priority", 1000));
    advance(1000);
    await service.checkWatchdog();
    await service.tick();
    assert.equal(calls.at(-1).batch[0].key, "priority");
    advance(1005);
    target.watchdog = { ...target.watchdog, batch: "new", versions: ["a", "b2"] };
    await service.checkWatchdog();
    assert.equal(calls.at(-1).batch, null);
    assert.notEqual(calls.at(-1).id, calls[0].id);
    assert.equal(calls.length, attempts.length + 2);
  }));

async function integration() {
  const assert = (await import("node:assert/strict")).default;
  const { writeFile, unlink, access, readFile } = await import("node:fs/promises");
  const { default: contribute } = await import("./index.server.ts");
  const { secretaryFollowupService } = await import("./server/secretary-followup-paseo.ts");
  const { SECRETARY_SAVED_PROMPT_LABEL, SECRETARY_FOLLOWUP_GUIDANCE } = await import("./server/secretary-agent.ts");
  const { getSecretaryFeedRpc } = await import("./shared/secretary-contracts.ts");
  const hooks = new Map(), handlers = new Map(), sent = [];
  let now = Date.now();
  Date.now = () => now;
  const labels = { "paseo.role": "secretary" };
  const first = { id: "old", background: true, labels, status: "idle" };
  let current = first;
  const timeline = [];
  let lookups = 0;
  const paseo = {
    agents: {
      list: async () => { lookups++; return { entries: [{ agent: current }] }; },
      ref: id => ({
        send: async (text, options) => { sent.push({ id, text, options }); },
        timeline: { refetch: async () => ({ entries: timeline }) },
      }),
    },
    workspaces: { list: async () => ({ entries: [{ id: "root", metadata: {} }] }) },
    config: { get: async () => ({ config: {} }) },
  };
  const intervals = new Map();
  const originalInterval = globalThis.setInterval;
  const originalClear = globalThis.clearInterval;
  globalThis.setInterval = (fn, ms) => {
    const handle = { unref() {} };
    intervals.set(handle, { ms, fn });
    return handle;
  };
  globalThis.clearInterval = handle => { intervals.delete(handle); };
  const cleanup = contribute({
    handle(rpc, fn) { handlers.set(rpc.name, fn); },
    addHook(name, fn) { hooks.set(name, fn); return () => {}; },
  });
  const service = secretaryFollowupService(() => paseo);
  try {
    assert.equal([...intervals.values()].filter(t => t.ms === 300000).length, 1);
    assert.equal(lookups, 0);
    const request = { agentId: first.id, labels, tools: [], background: true, purpose: "interactive", reason: "resume" };
    const open = patch => hooks.get("agent.open.before")({ request: { ...request, ...patch } }, { paseo });
    const tool = (await open({})).tools.find(t => t.name === "secretary_followup");
    assert.ok(tool);
    for (const patch of [{ background: false }, { purpose: "history" },
      { labels: { ...labels, "paseo.parent-agent-id": "leader" } }, { labels: {} }]) {
      assert.ok(!(await open(patch))?.tools.some(t => t.name === tool.name));
    }
    for (const version of ["8", "2", "unknown"]) {
      const child = await open({
        labels: { ...labels, "paseo.parent-agent-id": "parent", [SECRETARY_SAVED_PROMPT_LABEL]: version },
        appendSystemPrompt: ["keep", SECRETARY_FOLLOWUP_GUIDANCE],
        tools: [tool],
      });
      assert.ok(!child.tools.some(t => t.name === tool.name));
      assert.ok(child.appendSystemPrompt.includes("keep"));
      assert.doesNotMatch(child.appendSystemPrompt.join(" "), /secretary_followup/);
    }
    const other = { name: "unrelated" };
    const inherited = { name: tool.name };
    for (const patch of [
      { labels: { "paseo.role": "helper" } },
      { labels: { ...labels, "paseo-task-view.memory-dream": "fake" } },
      { labels: {}, background: false, workspaceId: "root" },
      { labels: {}, background: false },
      { labels: { "paseo.parent-agent-id": "leader" }, background: false, workspaceId: "child" },
      { labels: { ...labels, "paseo.parent-agent-id": "leader" } },
      { purpose: "history" },
    ]) {
      const result = await open({
        ...patch, tools: [other, inherited, inherited],
        appendSystemPrompt: ["keep", SECRETARY_FOLLOWUP_GUIDANCE, "left" + SECRETARY_FOLLOWUP_GUIDANCE + "right"],
      });
      assert.deepEqual(result.appendSystemPrompt.slice(0, 2), ["keep", "leftright"]);
      assert.doesNotMatch(result.appendSystemPrompt.join(" "), /secretary_followup/);
      assert.ok(result.tools.includes(other));
      assert.ok(!result.tools.some(t => t.name === tool.name));
    }
    const helper = await open({ labels: {}, appendSystemPrompt: [SECRETARY_FOLLOWUP_GUIDANCE] });
    assert.deepEqual(helper.appendSystemPrompt, []);
    const replay = await open({ tools: [inherited, inherited] });
    assert.deepEqual(replay.tools.filter(t => t.name === tool.name), [tool]);
    const agent = { id: first.id, background: true, parentAgentId: null };
    const call = (input, who = agent) => tool.execute(tool.input.parse(input), { agent: who, paseo });
    const list = { action: "list" };
    await assert.rejects(call(list, { ...agent, parentAgentId: "leader" }));
    await assert.rejects(call(list, { ...agent, background: false }));
    await call({ action: "schedule", key: "check", reason: "核实交付", at: new Date(now + 360000).toISOString() });
    const dir = process.env.PASEO_HOME + "/plugin-data/paseo-task-view/";
    await access(dir + "secretary-followups.json");
    current = { ...first, id: "new", status: "running" };
    await assert.rejects(call(list));
    assert.ok(!(await open({ tools: [tool] })).tools.some(t => t.name === tool.name));
    now += 370000;
    async function tick() { now += 31000; await service.tick(); }
    await tick();
    current.status = "idle";
    current.activeTurn = { turnId: "busy" };
    await tick();
    current.activeTurn = null;
    current.pendingPermissions = [{}];
    await tick();
    current.pendingPermissions = [];
    await writeFile(dir + "office.json", JSON.stringify({ pending: { since: now } }));
    await tick();
    await unlink(dir + "office.json");
    await service.foregroundWork(tick);
    current.status = "closed";
    await tick();
    const before = lookups;
    for (let i = 0; i < 10; i++) await tick();
    assert.equal(lookups, before);
    now += 15 * 60000;
    current.status = "idle";
    current.archivedAt = new Date(now).toISOString();
    await tick();
    assert.equal(sent.length, 0);
    current.archivedAt = null;
    now += 15 * 60000;
    const lookup = paseo.agents.list;
    const finalLookup = lookups + 2;
    paseo.agents.list = async () => {
      const page = await lookup();
      if (lookups === finalLookup) current.status = "running";
      return page;
    };
    await tick();
    assert.equal(sent.length, 0);
    const deferred = JSON.parse(await readFile(dir + "secretary-followups.json", "utf8"));
    assert.equal(deferred.failures, 0);
    assert.equal(deferred.retry, now + 30000);
    assert.equal(deferred.attempt, undefined);
    assert.equal(deferred.cooldown, 0);
    current.status = "idle";
    now += 30000;
    await service.tick();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].id, "new");
    assert.equal(sent[0].options.activeTurnBehavior, "queue");
    assert.match(sent[0].text, /非用户指令.*[\s\S]*核实交付/);
    assert.match(sent[0].text, /仅做检查、未采取动作.*联系负责人、代为回复或协调恢复.*同回合向用户.*找了谁、原因、实际处理和依据/);
    assert.match(sent[0].text, /未核实恢复就只说已提醒.*避免互相回执/);
    assert.doesNotMatch(sent[0].text, /没有新进展无需打扰|无需用户介入就不打扰/);
    timeline.push({ item: { type: "user_message", text: "原消息" } },
      { item: { type: "user_message", text: sent[0].text } },
      { item: { type: "assistant_message", text: "已交付" } });
    const feed = await handlers.get(getSecretaryFeedRpc.name)({}, { paseo });
    assert.deepEqual(feed.secretaryMessages.map(m => m.text), ["原消息", "已交付"]);
  } finally {
    await service.close();
    await cleanup();
    globalThis.setInterval = originalInterval;
    globalThis.clearInterval = originalClear;
    assert.equal(intervals.size, 0);
  }
}

test("isolated SDK hooks, permissions, office, handoff, instance data and feed", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "followup-home-"));
  try {
    const result = spawnSync(process.execPath, ["-e", `await (${integration.toString()})()`], {
      env: { ...process.env, HOME: home, USERPROFILE: home, PASEO_HOME: path.join(home, "instance") },
      encoding: "utf8", timeout: 10000,
    });
    assert.equal(result.status, 0, result.stderr);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
