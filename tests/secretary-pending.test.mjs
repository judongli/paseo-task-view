import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { z } from "zod";
import { secretaryPlansRpc } from "../shared/secretary-plans.ts";
import { leaderFollowupService } from "../server/leader-followup-paseo.ts";
import { SecretaryFollowups } from "../server/secretary-followup.ts";
import { secretaryFollowupService } from "../server/secretary-followup-paseo.ts";

const start = Date.parse("2027-01-01T00:00:00Z");
const time = minutes => start + minutes * 60_000;
const schedule = (key, minutes = 10) => ({
  action: "schedule", key, at: new Date(time(minutes)).toISOString(), reason: "复核",
});
const report = (key, changes) => ({
  action: "report", key, kind: "decision", title: "上线时间", summary: "请确认是否周五上线。", ...changes,
});
const target = { workspaceId: "w", thingId: "t" };

function isolated(name, run) {
  test(name, async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "secretary-pending-"));
    const file = path.join(dir, "plans.json");
    const services = [];
    let now = start;
    function open(prepare = async () => {}, location = file) {
      const service = new SecretaryFollowups(prepare, location, () => now);
      services.push(service);
      return service;
    }
    try {
      await run({ open, dir, advance: m => { now = time(m); }, raw: () => readFile(file, "utf8") });
    } finally {
      await Promise.all(services.map(service => service.close()));
      await rm(dir, { recursive: true, force: true });
    }
  });
}

isolated("report keeps full text, deduplicates across writers and restart, versions each content change", async ({
  open, dir, advance, raw,
}) => {
  const a = open(), b = open();
  const summary = "    逐项验收\n" + "正文\n".repeat(3000);
  const input = report(" A ", { target, summary });
  await a.execute(schedule("A"));
  const [first, duplicate] = await Promise.all([a.execute(input), b.execute(input)]);
  assert.equal(first.reportedAt, new Date(start).toISOString());
  assert.equal(duplicate.reportedAt, first.reportedAt);
  await a.close();
  await b.close();
  const s = open();
  const snapshot = await s.snapshot();
  assert.deepEqual(snapshot.plans, []);
  assert.deepEqual(snapshot.pending, [{
    key: "A", kind: "decision", title: input.title, summary, target, reportedAt: first.reportedAt,
  }]);
  const before = await raw();
  advance(1);
  assert.equal((await s.execute(input)).reportedAt, first.reportedAt);
  assert.equal(await raw(), before);
  assert.deepEqual((await open(undefined, path.join(dir, "other.json")).snapshot()).pending ?? [], []);
  let previous = first.reportedAt;
  for (const change of [{ summary: "新正文" }, { title: "更新" }, { kind: "acceptance" },
    { target: { ...target, thingId: "other" } }, { target: undefined }]) {
    Object.assign(input, change);
    const { reportedAt } = await s.execute(input);
    assert.ok(Date.parse(reportedAt) > Date.parse(previous));
    const { pending } = await s.execute({ action: "list" });
    assert.equal(pending.length, 1);
    assert.equal(pending[0].reportedAt, reportedAt);
    assert.deepEqual(pending[0].target, input.target);
    previous = reportedAt;
  }
});

isolated("cancel only touches alarms, resolve only touches pending, schedule moves one key back", async ({ open }) => {
  const s = open();
  await Promise.all([s.execute(report("A")), s.execute(report("B")), s.execute(schedule("C"))]);
  assert.equal((await s.execute({ action: "cancel", key: "A" })).cancelled, false);
  assert.equal((await s.execute({ action: "resolve", key: "C" })).resolved, false);
  assert.deepEqual((await s.snapshot()).pending.map(p => p.key), ["A", "B"]);
  await s.execute(schedule("B", 15));
  const after = await s.snapshot();
  assert.deepEqual(after.pending.map(p => p.key), ["A"]);
  assert.deepEqual(after.plans.map(p => p.key), ["C", "B"]);
  assert.equal((await s.execute({ action: "resolve", key: " A " })).resolved, true);
  assert.equal((await s.execute({ action: "resolve", key: "A" })).resolved, false);
  await s.close();
  const restored = await open().snapshot();
  assert.deepEqual(restored.pending ?? [], []);
  assert.deepEqual(restored.plans, after.plans);
});

isolated("validation, authorization and capacity failures leave both collections byte-identical", async ({ open, raw }) => {
  const s = open();
  await s.execute(schedule("A"));
  await s.execute(report("B"));
  const before = await raw();
  for (const field of ["key", "kind", "title", "summary"]) {
    for (const invalid of [undefined, "  ", 1]) await assert.rejects(s.execute(report("A", { [field]: invalid })));
  }
  for (const invalid of [report("A", { kind: "other" }), report("A", { target: { workspaceId: "w" } }),
    { action: "resolve" }, schedule("B", 4), { ...schedule("B"), reason: "" }, { ...schedule("B"), target: {} }]) {
    await assert.rejects(s.execute(invalid));
  }
  for (const input of [report("A"), schedule("B"), { action: "resolve", key: "B" }, { action: "list" }]) {
    await assert.rejects(s.execute(input, async () => { throw new Error("denied"); }), /denied/);
  }
  assert.equal(await raw(), before);
  for (let n = 1; n < 32; n++) await s.execute(schedule("fixed-" + n));
  const full = await raw();
  await assert.rejects(s.execute(schedule("B")), /32/);
  assert.equal(await raw(), full);
  await s.execute(report("A"));
  await s.execute(schedule("B"));
  assert.deepEqual((await s.snapshot()).pending.map(p => p.key), ["A"]);
});

isolated("report during ambiguous batch preserves sibling receipt, future alarms and pending context", async ({
  open, advance,
}) => {
  const calls = [];
  const prepare = deliver => deliver({
    recipient: "secretary", received: async () => false,
    async send(batch, id, context) {
      calls.push({ batch, id, context });
      if (calls.length === 1) throw new Error("ack lost");
    },
  });
  const first = open(prepare);
  await first.execute(schedule("A"));
  await first.execute(schedule("B"));
  await first.execute(schedule("C", 30));
  advance(10);
  await first.tick();
  await first.execute(report("A", { target }));
  await first.close();
  const s = open(prepare);
  await s.tick();
  assert.equal(calls.length, 1);
  advance(11);
  await s.tick();
  assert.equal(calls[1].id, calls[0].id);
  assert.deepEqual(calls[1].batch.map(p => p.key), ["B"]);
  assert.deepEqual(calls[1].context.pending, (await s.snapshot()).pending);
  assert.deepEqual(calls[1].context.upcoming.map(p => p.key), ["C"]);
  advance(30);
  await s.tick();
  assert.deepEqual(calls[2].batch.map(p => p.key), ["C"]);
  assert.deepEqual((await s.snapshot()).pending.map(p => p.key), ["A"]);
});

isolated("wire round trip and incumbent secretary authorization cover report, resolve and list", async ({ dir }) => {
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = dir;
  const agent = { id: "current", background: true, labels: { "paseo.role": "secretary" }, status: "idle" };
  const paseo = { agents: { list: async () => ({ entries: [{ agent }] }) } };
  const service = secretaryFollowupService(() => paseo, undefined, () => start);
  try {
    const { tool } = service;
    const host = z.fromJSONSchema(JSON.parse(JSON.stringify(z.toJSONSchema(tool.input, { target: "draft-7", io: "input" }))));
    const call = async (input, caller = agent) =>
      JSON.parse((await tool.execute(tool.input.parse(host.parse(input)), { agent: caller, paseo })).text);
    const input = report("A", { target });
    const resolve = { action: "resolve", key: "A" };
    const list = { action: "list" };
    for (const change of [{ background: false }, { parentAgentId: "other" }, { id: "old" }]) {
      for (const command of [input, resolve, list]) {
        await assert.rejects(call(command, { ...agent, ...change }), /仅现任秘书/);
      }
    }
    const result = await call(input);
    const { pending } = await call(list);
    assert.equal(pending[0].reportedAt, result.reportedAt);
    assert.deepEqual(secretaryPlansRpc.output.parse(await service.listPlans()).pending, pending);
    assert.equal((await call(resolve)).resolved, true);
    assert.deepEqual((await call(list)).pending ?? [], []);
    assert.deepEqual(secretaryPlansRpc.output.parse(await service.listPlans()).pending ?? [], []);
    assert.notEqual((await call(input)).reportedAt, result.reportedAt);
    await checkLeaderIsolation();
    assert.deepEqual((await call(list)).pending.map(p => p.key), ["A"]);
  } finally {
    await service.close();
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
  }
});

// Exercise the actual adapter with a populated secretary queue under the same home.
async function checkLeaderIsolation() {
  const agent = { id: "leader", workspaceId: "root", background: false, status: "idle", labels: {} };
  const paseo = {
    workspaces: { ref: () => ({ refresh: async () => ({ id: "root", background: false }) }) },
    agents: { ref: () => ({ refresh: async () => ({ agent }) }) },
  };
  const store = {
    getBook: async () => ({
      taskRootWorkspaceId: "root",
      things: [{ id: "T", decisions: [], steps: [{ id: "S", title: "检查", status: "doing", acceptanceCriteria: [] }] }],
    }),
    subscribe: () => () => {},
  };
  const service = leaderFollowupService(() => paseo, store, () => start);
  const call = async input => {
    const { text, structuredContent } = await service.tool.execute(input, { agent, paseo });
    assert.deepEqual(JSON.parse(text), structuredContent);
    return structuredContent;
  };
  try {
    await assert.rejects(call(report("A")));
    await assert.rejects(call({ action: "resolve", key: "A" }));
    const ids = { thingId: "T", stepId: "S" };
    const alarm = { ...ids, at: schedule("A").at, reason: "复核" };
    assert.deepEqual(await call({ action: "schedule", ...alarm }), { updated: false, plan: alarm });
    const list = await call({ action: "list" });
    assert.deepEqual(Object.keys(list).sort(), ["earliestAt", "now", "plans", "suggestedAt"]);
    assert.deepEqual(list.plans, [alarm]);
    assert.deepEqual(await call({ action: "cancel", ...ids }), { cancelled: true });
  } finally {
    await service.close();
  }
}
