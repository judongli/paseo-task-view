import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

async function distant(which) {
  const assert = (await import("node:assert/strict")).default;
  const { secretaryFollowupService } = await import("./server/secretary-followup-paseo.ts");
  const now = Date.parse("2027-01-01T02:00Z");
  const updatedAt = "2027-01-01T00:00Z";
  const agent = { id: "s", labels: { "paseo.role": "secretary" }, background: true, status: "idle", updatedAt };
  const sent = [];
  const books = { W: ["A"], V: [] };
  const paseo = {
    agents: {
      list: async () => ({ entries: [{ agent }] }),
      ref: () => ({ send: async text => { sent.push(text); } }),
    },
    workspaces: { list: async () => ({ entries: [{ id: "W" }, { id: "V" }] }) },
  };
  const store = { getBook: async id => ({
    taskRootWorkspaceId: id,
    things: books[id].map(id => ({ id, updatedAt, steps: [{ status: "doing" }] })),
  }) };
  const open = () => secretaryFollowupService(() => paseo, store, () => now,
    async () => { throw new Error("unexpected connection"); }, async () => new Set(["leader"]));
  let service = open();
  const call = async input => JSON.parse((await service.tool.execute(input, { agent, paseo })).text);
  const plan = { action: "schedule", key: "W:A", reason: "W:A", at: new Date(now + 3600001).toISOString() };
  const target = { workspaceId: "W", thingId: "A" };
  if (which !== "legacy") {
    const read = store.getBook;
    let reads = 0;
    store.getBook = async id => {
      if (++reads === 3) await call({ ...plan, target });
      return read(id);
    };
    await service.checkWatchdog();
    assert.equal(reads, 3, "confirmation only reads the candidate book");
    assert.equal(sent.length, 0, "new coverage during confirmation invalidates the scan");
    store.getBook = read;
    await service.close();
    service = open();
    books.W.push("leader");
    await service.checkWatchdog();
    assert.equal(sent.length, 0);
    assert.deepEqual((await call({ action: "list" })).plans[0].target, target);
    if (which === "same") books.W.push("B");
    else books.V.push("A");
  } else {
    await call(plan);
  }
  await service.checkWatchdog();
  assert.equal(sent.length, 1);
  assert.equal((await call({ action: "list" })).plans.length, 1);
  await service.close();
}

async function scenario() {
  const assert = (await import("node:assert/strict")).default;
  const { mkdir, writeFile, unlink } = await import("node:fs/promises");
  const { secretaryFollowupService } = await import("./server/secretary-followup-paseo.ts");
  const { followupDirectory } = await import("./server/secretary-followup.ts");
  const { watchdogInterval, watchdogQuiet, alarmMergeWindow } = await import("./server/secretary-watchdog.ts");
  assert.equal(watchdogInterval, 300000);
  assert.equal(watchdogQuiet, 2700000);
  assert.equal(alarmMergeWindow, 3600000);
  let now = Date.parse("2027-01-01T02:00Z");
  const old = new Date(now - watchdogQuiet).toISOString();
  const sec = { id: "s", labels: { "paseo.role": "secretary" }, background: true, status: "idle", updatedAt: old };
  let agent = sec, roots = [{ id: "root" }], reads = 0, connects = 0, closes = 0;
  const sent = [], timeline = [];
  const item = { id: "thing", updatedAt: old, reviewStatus: "none", steps: [{ status: "doing" }] };
  let things = [item], beforeRead, beforeList, fail, directories = 0;
  const extra = Array.from({ length: 257 }, (_, i) => ({ ...item, id: "extra-" + i }));
  const store = { async getBook(id) {
    reads++;
    await beforeRead?.();
    return { taskRootWorkspaceId: id, things: id === "b" && things.includes(item) ? [...things, ...extra] : things };
  } };
  const paseo = {
    agents: {
      async list() { beforeList?.(); return { entries: [{ agent }] }; },
      ref: id => ({
        timeline: { refetch: async () => ({ entries: timeline }) },
        async send(text, options) {
          sent.push({ id, text, options });
          if (fail) throw new Error("transport");
        },
      }),
    },
    workspaces: { list: async () => { directories++; return { entries: roots }; } },
  };
  const open = () => secretaryFollowupService(() => undefined, store, () => now, async () => {
    connects++;
    return { paseo, close: async () => { closes++; } };
  });
  let service = open();
  const check = () => service.checkWatchdog();
  const alarm = input => service.tool.execute(input, { agent, paseo });
  const schedule = () => alarm({ action: "schedule", key: "later", at: new Date(now + 10 * 60000).toISOString(), reason: "test" });
  const cancel = () => alarm({ action: "cancel", key: "later" });
  const dir = followupDirectory();
  await mkdir(dir, { recursive: true });
  const office = dir + "/office.json";
  await schedule();
  await check();
  assert.equal(connects, 1, "check last activity before deferring to an alarm");
  assert.equal(directories, 0);
  await cancel();
  await service.foregroundWork(check);
  now--;
  await check();
  now++;
  for (const patch of [
    { status: "running" }, { status: "closed" }, { activeTurn: {} }, { pendingPermissions: [{}] },
    { attentionReason: "permission" }, { archivedAt: old }, { internal: true }, { providerUnavailable: true },
    { updatedAt: "bad" }, { lastUserMessageAt: new Date(now).toISOString() }, { backgroundWork: { count: 1 } },
  ]) {
    agent = { ...sec, ...patch };
    await check();
  }
  agent = sec;
  await writeFile(office, JSON.stringify({ pending: { since: now } }));
  await check();
  await unlink(office);
  roots = [
    { internal: true }, { background: true }, { archivingAt: old }, { archivedAt: old },
    { parentWorkspaceId: "p" }, { metadata: { "paseo.taskParentWorkspaceId": "p" } },
    ...["completed", "paused"].map(bucket => ({ metadata: { "paseo.taskBucket": bucket } })),
  ].map((ws, i) => ({ id: String(i), ...ws }));
  await check();
  assert.equal(reads, 0);
  roots = [{ id: "a" }, { id: "b", metadata: { "paseo.taskBucket": "autonomous" } }];
  things = [
    { ...item, reviewStatus: "pending" }, { ...item, reviewStatus: "accepted" },
    { ...item, steps: [{ waitingOnUser: "确认" }] },
    ...["paused", "superseded", "dropped"].map(closeReason => ({ ...item, closedAt: old, closeReason })),
  ];
  await check();
  const inactive = things;
  things = [item];
  let visits = 0;
  beforeRead = async () => { if (++visits === 3) await schedule(); };
  await check();
  await cancel();
  let n = 0;
  beforeRead = () => { if (++n === 3) things = inactive; };
  await check();
  beforeRead = undefined;
  things = [item];
  let finalLists = 0;
  beforeList = () => { if (++finalLists === 2) things = inactive; };
  await check();
  assert.equal(finalLists, 2);
  assert.equal(sent.length, 0, "closed during final secretary lookup");
  things = [item];
  let lookups = 0;
  beforeList = () => { if (++lookups === 2) agent = { ...sec, id: "successor" }; };
  await check();
  beforeList = undefined;
  assert.equal(sent.length, 0);

  const overlap = open();
  await Promise.all([check(), check(), overlap.checkWatchdog()]);
  await overlap.close();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, "successor");
  assert.match(sent[0].text, /^\[secretary-followup:[0-9a-f-]{36}\]/);
  assert.match(sent[0].text, /非用户指令[\s\S]*核实全局.*判断是否确有失跟[\s\S]*已有授权协调原负责人[\s\S]*secretary_followup/);
  assert.match(sent[0].text, /仅做检查、未采取动作.*联系负责人、代为回复或协调恢复.*同回合向用户.*找了谁、原因、实际处理和依据/);
  assert.match(sent[0].text, /未核实恢复就只说已提醒.*避免互相回执/);
  assert.doesNotMatch(sent[0].text, /无需用户介入就不打扰/);
  await service.close();
  service = open();
  now += watchdogQuiet;
  const absent = roots.shift();
  await check();
  await service.close();
  service = open();
  now += watchdogQuiet;
  roots.unshift(absent);
  things = [...inactive, item];
  agent = sec;
  await check();
  assert.equal(sent.length, 1);
  extra[256].updatedAt = new Date(now).toISOString();
  fail = true;
  await check();
  await service.close();
  service = open();
  now += watchdogInterval;
  await check();
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[1], sent[2]);
  timeline.push({ item: { type: "user_message", text: sent[2].text } });
  fail = false;
  now += 2 * watchdogInterval; // Second attempt has a ten-minute receipt window.
  const beforeReceipt = directories;
  await check();
  assert.equal(directories - beforeReceipt, 1, "receipt skips final workspace checks");
  now += watchdogQuiet;
  await check();
  assert.equal(directories - beforeReceipt, 2, "deduplication skips final workspace checks");
  assert.equal(sent.length, 3);
  things = [{ ...item, id: "new" }];
  let resume, started;
  const ready = new Promise(resolve => { started = resolve; });
  beforeRead = () => new Promise(resolve => { beforeRead = undefined; resume = resolve; started(); });
  const pending = check();
  await ready;
  const closing = service.close();
  resume();
  await Promise.all([pending, closing, check()]);
  assert.equal(sent.length, 3);
  assert.equal(connects, closes);
}

async function isolated(run, which = "") {
  const home = await mkdtemp(path.join(os.tmpdir(), "watchdog-"));
  try {
    const result = spawnSync(process.execPath, ["-e", `await (${run.toString()})(${JSON.stringify(which)})`], {
      env: { ...process.env, HOME: home, USERPROFILE: home, PASEO_HOME: path.join(home, "instance") },
      encoding: "utf8", timeout: 10000,
    });
    assert.equal(result.status, 0, result.stderr);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

test("isolated watchdog gates, race checks, handoff, batching, restart, receipt and shutdown", () => isolated(scenario));
for (const which of ["same", "other", "legacy"]) {
  test("distant secretary plan allows uncovered work: " + which, () => isolated(distant, which));
}

async function lateChange(which) {
  const assert = (await import("node:assert/strict")).default;
  const { secretaryFollowupService } = await import("./server/secretary-followup-paseo.ts");
  const now = Date.parse("2027-01-01T02:00Z");
  const updatedAt = "2027-01-01T00:00Z";
  const sec = { id: "s", labels: { "paseo.role": "secretary" }, background: true, status: "idle", updatedAt };
  const thing = { id: "B", updatedAt, steps: [{ status: "doing" }] };
  let reads = 0, unrelated = 0, lists = 0, lookups = 0, sent = 0, change, message;
  const store = { async getBook(id) {
    if (id === "W") {
      if (++reads === 3) change = which;
    } else unrelated++;
    return { taskRootWorkspaceId: id, things: id === "W" ? [thing] : [{ ...thing, id: "stale", reviewStatus: "pending" }] };
  } };
  const paseo = {
    agents: {
      async list() {
        lookups++;
        return { entries: [{ agent: { ...sec, pendingPermissions: change === "permission" ? [{}] : [] } }] };
      },
      ref: () => ({ send: async text => { sent++; message = text; } }),
    },
    workspaces: {
      ref: id => ({ refresh: async () => ({ id }) }),
      async list({ filter }) {
        lists++;
        const root = { id: "W", status: change === "pause" ? "paused" : "active" };
        if (filter?.idPrefix === "W") return { entries: [root] };
        // Pause the non-candidate after its book was scanned on the second pass.
        return { entries: [root, { id: "unrelated", status: unrelated === 2 ? "paused" : "active" }] };
      },
    },
  };
  const coverage = async () => new Set(change === "leader" ? ["B"] : []);
  const service = secretaryFollowupService(() => paseo, store, () => now,
    async () => { throw new Error("unexpected connection"); }, coverage);
  try {
    await service.checkWatchdog();
    assert.equal(change, which);
    assert.equal(sent, 0, which);
    assert.equal(unrelated, 1);
    change = undefined;
    await service.checkWatchdog();
    assert.equal(sent, 1, "declined send leaves no cooldown or pending attempt");
    assert.equal(unrelated, 2);
    assert.match(message, /"thingId":"B"/);
    assert.doesNotMatch(message, /stale|unrelated/);
    assert.equal(lists, which === "leader" ? 5 : 6);
    const counts = [reads, lists, lookups];
    await service.checkWatchdog();
    assert.deepEqual([reads, lists, lookups], counts, "cooldown skips all host reads");
  } finally { await service.close(); }
}

for (const which of ["permission", "pause", "leader"]) {
  test("watchdog defers changes during final book read: " + which, () => isolated(lateChange, which));
}

async function reclaimBoundary() {
  const assert = (await import("node:assert/strict")).default;
  const { secretaryFollowupService } = await import("./server/secretary-followup-paseo.ts");
  const home = process.env.PASEO_HOME;
  const start = Date.parse("2027-01-01T00:00Z");
  const minute = 60000;
  for (const [name, alarmMinute, things, expected] of [
    ["no-alarm", null, ["B"], [45]],
    ["before", 55, ["B"], [55]],
    ["inside-buffer", 55 + 1 / minute, ["B"], [45, 59]],
    ["blocked", 59, ["B"], [45]],
    ["protected", 59, ["A"], [59]],
    ["exact", 60, ["A", "B"], [45]],
    ["after", 65, ["B"], [45]],
    ["same", 65, ["A"], []],
    ["legacy", 65, ["A"], [45]],
  ]) {
    process.env.PASEO_HOME = home + "/" + name;
    let elapsed = 0, scans = 0;
    const now = () => start + elapsed * minute;
    const sent = [];
    const updatedAt = new Date(start).toISOString();
    const agent = { id: "s", labels: { "paseo.role": "secretary" }, background: true, updatedAt };
    const paseo = {
      agents: {
        list: async () => ({ entries: [{ agent: {
          ...agent, status: elapsed >= 60 ? "closed" : "idle",
          pendingPermissions: name === "blocked" && elapsed === 59 ? [{}] : [],
        } }] }),
        ref: () => ({ send: async text => { sent.push({ elapsed, text }); } }),
      },
      workspaces: { list: async () => { scans++; return { entries: [{ id: "W" }] }; } },
    };
    const store = { getBook: async id => ({
      taskRootWorkspaceId: id,
      things: things.map(id => ({ id, updatedAt, steps: [{ status: "doing" }] })),
    }) };
    const service = secretaryFollowupService(() => paseo, store, now, async () => { throw Error("offline"); });
    const call = async input => JSON.parse((await service.tool.execute(input, { agent, paseo })).text);
    try {
      if (alarmMinute) await call({
        action: "schedule", key: "A", at: new Date(start + alarmMinute * minute).toISOString(),
        reason: "scheduled-only", ...(name === "legacy" ? {} : { target: { workspaceId: "W", thingId: "A" } }),
      });
      for (elapsed = 0; elapsed <= 55; elapsed += 5) {
        await service.checkWatchdog();
        if (elapsed < 45 || name === "before") assert.equal(scans, 0, name);
      }
      elapsed = 55;
      assert.equal((await call({ action: "list" })).plans.length, alarmMinute ? 1 : 0, name);
      await service.tick();
      elapsed = 59;
      await service.tick();
      if (name === "blocked") assert.equal((await call({ action: "list" })).plans.length, 1);
      elapsed = 60;
      await service.checkWatchdog();
      await service.tick();
      assert.deepEqual(sent.map(s => s.elapsed), expected, name);
      for (const { elapsed, text } of sent) {
        if (elapsed >= 55) assert.match(text, /scheduled-only/);
        else {
          assert.match(text, /失跟兜底检查/);
          const [purpose, brief] = text.split("全局简报");
          assert.doesNotMatch(purpose, /scheduled-only/);
          if (alarmMinute) assert.match(brief, /其他未到期计划[\s\S]*scheduled-only/);
        }
      }
    } finally { await service.close(); }
  }
}

test("45-minute fallback reserves a full check interval before 60-minute reclaim", () => isolated(reclaimBoundary));

async function briefRace(which) {
  const assert = (await import("node:assert/strict")).default;
  const { secretaryFollowupService } = await import("./server/secretary-followup-paseo.ts");
  const start = Date.parse("2027-01-01T02:00Z");
  let now = start, lists = 0, reads = 0, targeted = 0, resume;
  const updatedAt = "2027-01-01T00:00Z";
  const agent = { id: "s", labels: { "paseo.role": "secretary" }, background: true, status: "idle", updatedAt };
  const sent = [];
  const paseo = {
    agents: {
      list: async () => ({ entries: [{ agent }] }),
      ref: () => ({ send: async text => { sent.push(text); } }),
    },
    workspaces: { async list({ filter }) {
      if (filter) {
        assert.equal(filter.idPrefix, "W");
        targeted++;
      } else if (++lists === 2) {
        if (which === "error") throw new Error("directory unavailable");
        if (which === "stall") return new Promise(resolve => { resume = resolve; });
      }
      return { entries: [{ id: "W" }] };
    } },
  };
  const store = { async getBook(id) {
    if (++reads === 1) now += 2000;
    const revision = reads <= 3 ? updatedAt : new Date(start + 1000).toISOString();
    return { taskRootWorkspaceId: id, things: [{ id: "A", updatedAt: revision, steps: [{ status: "doing" }] }] };
  } };
  const service = secretaryFollowupService(() => paseo, store, () => now);
  try {
    await service.checkWatchdog();
    assert.equal(sent.length, 1);
    assert.equal(targeted, 1);
    assert.equal(reads, 3);
    if (which === "update") {
      now += 3600000;
      await service.checkWatchdog();
      assert.ok(sent[1].includes(new Date(start).toISOString()));
      assert.match(sent[1], /"update":"有更新"/);
    } else {
      assert.match(sent[0], /可见范围未知（读取不全）/);
      assert.doesNotMatch(sent[0], /"thingId"/);
      resume?.({ entries: [], pageInfo: { hasMore: true, nextCursor: "late" } });
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(lists, 2, "a late page must not start another request");
    }
  } finally { await service.close(); }
}

for (const which of ["update", "error", "stall"]) {
  test("watchdog brief during scan and directory recheck: " + which, () => isolated(briefRace, which));
}
