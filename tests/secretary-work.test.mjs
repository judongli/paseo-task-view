import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { leaderFollowupInput } from "../server/leader-followup.ts";
import {
  followupInput,
  SECRETARY_NEXT_WORK_KEY,
  SecretaryFollowups,
} from "../server/secretary-followup.ts";

const start = Date.parse("2027-01-01T00:00:00Z");
const minutes = n => n * 60_000;
const atMinutes = n => new Date(start + minutes(n)).toISOString();

async function isolated(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "secretary-work-"));
  const file = path.join(dir, "secretary-followups.json");
  const calls = [];
  const target = {
    recipient: "secretary",
    received: async () => false,
    async send(batch, id, context) {
      calls.push({ batch, id, context });
    },
  };
  let now = start;
  const instances = [];
  function open(prepare = deliver => deliver(target)) {
    const service = new SecretaryFollowups(prepare, file, () => now);
    instances.push(service);
    return service;
  }
  try {
    await run({
      open,
      target,
      calls,
      file,
      advance: n => { now = start + minutes(n); },
    });
  } finally {
    await Promise.all(instances.map(s => s.close()));
    await rm(dir, { recursive: true, force: true });
  }
}

const legacy = {
  key: SECRETARY_NEXT_WORK_KEY, at: atMinutes(10), reason: "检查发布窗口", id: "legacy",
};
const handbook = "  # 工作手册\n- 核对发布窗口\n";
const seed = (file, plans) => writeFile(file, JSON.stringify({
  plans, handbook, revision: 7, cooldown: 0, retry: 0, failures: 0,
}));

test("pre-handbook state loads without migration and keeps existing alarms", () =>
  isolated(async ({ open, file }) => {
    const alarm = { key: "fixed", at: atMinutes(20), reason: "复核", target: { workspaceId: "w", thingId: "t" } };
    const raw = JSON.stringify({ plans: [{ ...alarm, id: "1" }], cooldown: 0, retry: 0, failures: 0 });
    await writeFile(file, raw);
    const s = open();
    for (const snapshot of [await s.snapshot(), await s.execute({ action: "list" })]) {

      assert.deepEqual(snapshot.plans, [alarm]);
      assert.deepEqual(snapshot.pending ?? [], []);
      assert.equal("handbook" in snapshot, false);
    }
    assert.equal(await readFile(file, "utf8"), raw);
  }));

test("work and reserved key mutations are retired, Leader input stays isolated", () =>
  isolated(async ({ open, file }) => {
    await seed(file, [legacy]);
    const before = await readFile(file, "utf8");
    const s = open();
    for (const next of ["set", "keep", "clear"]) {
      await assert.rejects(s.execute({
        action: "work", expectedRevision: 7, handbook: "覆盖", next, at: atMinutes(20), reason: "改期",
      }));
    }
    for (const action of ["schedule", "cancel", "report", "resolve"]) {
      await assert.rejects(s.execute({
        action, key: " " + SECRETARY_NEXT_WORK_KEY + " ", at: atMinutes(15), reason: "改期",
        kind: "decision", title: "发布", summary: "请确认",
      }), /保留键/);
    }
    assert.equal(await readFile(file, "utf8"), before);
    for (const action of ["work", "report", "resolve"]) {
      assert.equal(followupInput.safeParse({ action }).success, false);
      assert.equal(leaderFollowupInput.safeParse({ action }).success, false);
    }
    for (const field of ["handbook", "expectedRevision", "next", "kind", "title", "summary", "target"]) {
      assert.equal(leaderFollowupInput.safeParse({ action: "list", [field]: "x" }).success, false);
    }
  }));

test("legacy alarm fires once without collision delay, normal cooldown still applies", () =>
  isolated(async ({ open, file, calls, advance }) => {
    await seed(file, [legacy]);
    const first = open();
    await first.execute({ action: "schedule", key: "fixed", at: atMinutes(13), reason: "复核" });
    await first.execute({ action: "report", key: "other", kind: "decision", title: "决定", summary: "是否继续？" });
    await first.close();
    const s = open();
    const snapshot = await s.snapshot();
    assert.equal("handbook" in snapshot, false);
    assert.equal("handbook" in await s.execute({ action: "list" }), false);
    advance(10);
    await s.tick();
    assert.deepEqual(calls[0].batch.map(p => p.key), [SECRETARY_NEXT_WORK_KEY]);
    assert.deepEqual(calls[0].context.upcoming.map(p => p.key), ["fixed"]);
    assert.deepEqual(calls[0].context.pending, snapshot.pending);
    advance(13);
    await s.tick();
    assert.equal(calls.length, 1);
    advance(15);
    await s.tick();
    assert.deepEqual(calls[1].batch.map(p => p.key), ["fixed"]);
    await s.close();
    const restored = open();
    advance(40);
    await restored.tick();
    assert.equal(calls.length, 2);
    for (const call of calls) assert.equal("handbook" in call.context, false);
    assert.deepEqual((await restored.snapshot()).plans, []);
    assert.equal(JSON.parse(await readFile(file, "utf8")).handbook, handbook);
  }));

test("watchdog and lost receipt recovery keep legacy text private and consume only the original batch", () =>
  isolated(async ({ open, file, calls, advance, target }) => {
    await seed(file, [legacy]);
    const s = open();
    await s.execute({ action: "schedule", key: "same", at: atMinutes(10), reason: "一起检查" });
    await s.execute({ action: "schedule", key: "later", at: atMinutes(30), reason: "稍后检查" });
    target.watchdog = { batch: "wd", versions: ["v1"], confirm: async () => true };
    await s.checkWatchdog();
    assert.equal(calls[0].batch, null);
    delete target.watchdog;
    const send = target.send;
    target.send = async (...args) => { await send(...args); throw new Error("ack lost"); };
    advance(10);
    await s.tick();
    assert.deepEqual(calls[1].batch.map(p => p.key), [SECRETARY_NEXT_WORK_KEY, "same"]);
    for (const call of calls) assert.equal("handbook" in call.context, false);
    await s.close();
    target.received = async (_, id) => id === calls[1].id;
    const restored = open();
    advance(11);
    await restored.tick();
    assert.equal(calls.length, 2);
    assert.deepEqual((await restored.snapshot()).plans.map(p => p.key), ["later"]);
    assert.equal(JSON.parse(await readFile(file, "utf8")).handbook, handbook);
  }));
