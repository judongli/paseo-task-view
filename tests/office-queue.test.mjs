import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Office } from "../server/office.ts";
import { officeSendNowRpc, officeSendRpc, officeStateSchema, officeStopRpc, officeRecoverRpc } from "../shared/office.ts";

const leader = { id: "L", workspace: "w", name: "资料" };
const image = { mimeType: "image/png", data: "iVBORw0KGgo=" };

async function fixture(t, seated = false, ensureSecretaryAgent = async () => "S") {
  const dir = await mkdtemp(join(tmpdir(), "office-queue-"));
  t.after(async () => {
    await office.close();
    await rm(dir, { recursive: true, force: true });
  });
  const file = join(dir, "room.json");
  if (seated) await writeFile(file, JSON.stringify({
    leader, entries: [], heard: { leader: 0, secretary: 0 },
  }));
  const deps = { ensureSecretaryAgent, getSavedSecretaryModeId: async () => undefined };
  let office = new Office(file, deps);
  const agents = [{ id: "S", labels: { "paseo.role": "secretary" } }, { id: "L", workspaceId: "w" }];
  const sent = [], interrupted = [];
  const interrupt = async id => { interrupted.push(id); };
  const host = {
    workspaces: { list: async () => ({ entries: [{ id: "w", title: leader.name }] }) },
    agents: {
      list: async () => ({ entries: agents.map(agent => ({ agent })) }),
      ref: id => ({
        reload: () => interrupt(id),
        archive: () => interrupt(id),
        detach: () => interrupt(id),
        cancel: () => interrupt(id),
        interrupt: () => interrupt(id),
        send: async (prompt, options) => {
          const data = JSON.parse(prompt.split("\n").at(-1));
          sent.push({ id, prompt, data, options });
          await host.deliver?.(data);
        },
        timeline: { refetch: async () => ({
          agentId: id, agent: { status: "idle" },
          entries: sent.filter(s => s.id === id).flatMap(s => {
            const turnId = host.untagged ? undefined : s.options.messageId;
            const rows = [{ turnId, item: { type: "user_message", text: s.prompt, clientMessageId: turnId } }];
            if (s.answer) rows.push({ turnId, item: {
              type: "assistant_message", text: JSON.stringify({ round: s.options.messageId, text: s.answer, ...s.extra }),
            } });
            return rows;
          }),
        }) },
      }),
    },
  };
  const send = (clientId, fields) => office.send(host, {
    clientId, text: clientId, target: seated ? "L" : "secretary", ...fields,
  });
  const stop = round => office.stop(host, { round });
  const get = () => office.get(host);
  const until = async check => {
    for (let i = 0; i < 200; i++) {
      const state = officeStateSchema.parse(await get());
      if (check(state)) return state;
      await delay(5);
    }
    assert.fail("Office queue did not advance");
  };
  return { host, file, agents, sent, interrupted, send, stop, get, until,
    now: clientId => office.sendNow(host, { clientId }),
    dismiss: id => office.dismissFailed(id),
    recover: id => office.recover(id),
    restore: () => office.restore(async () => ({ paseo: host, close: async () => {} })),
    restart: async () => { await office.close(); office = new Office(file, deps); } };
}

test("office queue persists FIFO and deduplicates concurrent, pending and completed retries", async t => {
  const f = await fixture(t);
  const [first] = await Promise.all([f.send("one"), f.send("one")]);
  assert.ok(Number.isSafeInteger(first.revision));
  await f.until(s => s.pendingRound && f.sent.length === 1);
  const fields = { images: [image], reference: "引用原文" };
  await f.send("two", fields);
  const queued = officeStateSchema.parse(await f.send("three"));
  assert.ok(queued.revision > first.revision);
  assert.deepEqual(queued.queue, [
    { clientId: "two", target: "secretary", text: "two", imageCount: 1 },
    { clientId: "three", target: "secretary", text: "three", imageCount: 0 },
  ]);
  assert.doesNotMatch(JSON.stringify(queued), /iVBORw0KGgo|引用原文/);
  await f.restart();
  await f.send("one");
  await f.send("two", fields);
  assert.equal(f.sent.length, 1);
  f.sent[0].answer = "一";
  await Promise.all([f.get(), f.get()]);
  await f.until(s => s.pendingRound && f.sent.length === 2);
  assert.deepEqual(f.sent[1].options.images, [image]);
  assert.equal(f.sent[1].data.reference, fields.reference);
  f.sent[1].answer = "二";
  await f.until(s => s.pendingRound && f.sent.length === 3);
  f.sent[2].answer = "三";
  const done = await f.until(s => !s.busy && !s.queue.length);
  assert.ok(done.revision > queued.revision);
  const users = done.entries.filter(e => e.role === "user");
  assert.deepEqual(users.map(e => e.clientId), ["one", "two", "three"]);
  assert.ok(users.every(e => e.id && e.id !== e.clientId));
  assert.ok(done.entries.every(e => e.role === "user" || !e.clientId));
  await assert.rejects(f.send("one", { text: "different" }), /clientId/);
  assert.deepEqual(done.entries.map(e => e.text), ["one", "一", "two\n引用：引用原文", "二", "three", "三"]);
  await f.restart();
  const retry = await f.send("two", fields);
  assert.deepEqual(retry.queue, []);
  assert.equal(retry.busy, false);
  assert.deepEqual(f.sent.map(s => s.data.text), ["one", "two", "three"]);
  assert.doesNotMatch(await readFile(f.file, "utf8"), /iVBORw0KGgo/);
});

test("a hung send cannot block acceptance or stop, and a stale stop or late failure cannot touch the next round", async t => {
  const f = await fixture(t);
  const blocked = Promise.withResolvers();
  f.host.deliver = data => data.text === "one" ? blocked.promise : undefined;
  await f.send("one");
  const first = await f.until(s => s.pendingRound && f.sent.length === 1);
  await f.send("two");
  assert.equal((await f.stop("stale")).pendingRound, first.pendingRound);
  const stopped = await f.stop(first.pendingRound);
  assert.match(stopped.entries.at(-1).text, /已停止等待.*仍在运行/);
  const next = await f.until(s => s.pendingRound && f.sent.length === 2);
  assert.notEqual(next.pendingRound, first.pendingRound);
  blocked.reject(new Error("private"));
  f.sent[0].answer = "过期答复";
  await delay(5);
  assert.equal((await f.stop(first.pendingRound)).pendingRound, next.pendingRound);
  f.sent[1].answer = "有效答复";
  const done = await f.until(s => !s.busy);
  assert.deepEqual(done.entries.filter(e => e.role === "secretary").map(e => e.text), ["有效答复"]);
  assert.deepEqual(f.interrupted, []);
  assert.ok(f.sent.every(s => s.options.activeTurnBehavior === "queue"));
});

test("explicit refusal rejects, delivery failure stays visible after the queue advances", async t => {
  const f = await fixture(t);
  assert.throws(() => officeSendRpc.input.parse({ clientId: "", target: "secretary", text: "a" }));
  assert.throws(() => officeStopRpc.input.parse({ round: "" }));
  await assert.rejects(f.send("bad", { target: "absent" }));
  f.host.deliver = data => { if (data.text === "one") throw new Error("private"); };
  await f.send("one", { images: [image] });
  await f.send("two");
  const next = await f.until(s => s.pendingRound && f.sent.length === 2);
  assert.ok(next.entries.some(e => e.role === "system" && e.text));
  assert.match(next.failed[0].error, /可能已送达/);
  assert.deepEqual((await f.recover("one")).images, [image]);
  assert.doesNotMatch(JSON.stringify(next), /private/);
  await f.stop(next.pendingRound);
});

test("a replaced leader cannot receive an accepted message for the previous seat", async t => {
  const f = await fixture(t, true);
  await f.send("one");
  await f.until(s => s.pendingRound && f.sent.length === 1);
  await f.send("two");
  f.agents[1].id = "replacement";
  f.sent[0].answer = "前一轮答复";
  const done = await f.until(s => !s.busy && !s.queue.length);
  assert.ok(done.error || done.entries.some(e => e.role === "system"));
  assert.deepEqual(f.sent.map(s => [s.id, s.data.text]), [["L", "one"]]);
});

test("restart releases an expired round even when its timeline is unavailable and advances without replay", async t => {
  const f = await fixture(t);
  await f.send("one");
  await f.until(s => s.pendingRound && f.sent.length === 1);
  await f.send("two");
  const disk = JSON.parse(await readFile(f.file, "utf8"));
  disk.pending.since = 0;
  await writeFile(f.file, JSON.stringify(disk));
  const ref = f.host.agents.ref;
  f.host.agents.ref = id => ({ ...ref(id), timeline: { refetch: async () => { throw new Error("private"); } } });
  await f.restart();
  const next = await f.until(s => s.pendingRound && f.sent.length === 2);
  assert.deepEqual(f.sent.map(s => s.data.text), ["one", "two"]);
  assert.ok(next.entries.some(e => e.role === "system"));
  assert.doesNotMatch(JSON.stringify(next), /private/);
  await f.stop(next.pendingRound);
});

test("queued agreement cannot authorize a proposal that was not visible at acceptance", async t => {
  const f = await fixture(t);
  await f.send("one", { text: "谁来讲？" });
  await f.until(s => s.pendingRound && f.sent.length === 1);
  await f.send("two", { text: "好" });
  f.sent[0].answer = "请资料负责人吗？";
  f.sent[0].extra = { propose: "L" };
  await f.until(s => s.pendingRound && f.sent.length === 2);
  assert.equal(f.sent[1].data.proposed, undefined);
  f.sent[1].answer = "已邀请";
  f.sent[1].extra = { invite: { id: "L", consent: "好", invitation: "请讲", background: "资料汇报" } };
  const done = await f.until(s => !s.busy && !s.queue.length);
  assert.equal(done.leader, null);
  assert.deepEqual(f.sent.map(s => s.id), ["S", "S"]);
  assert.ok(done.error || done.entries.some(e => e.role === "system"));
});

test("acceptance of following messages does not wait for secretary provisioning", async t => {
  const started = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const f = await fixture(t, false, async () => {
    started.resolve();
    return ready.promise;
  });
  try {
    await f.send("one");
    await started.promise;
    const accepted = await f.send("two");
    assert.equal(accepted.queue.at(-1).clientId, "two");
    assert.equal(f.sent.length, 0);
  } finally {
    ready.resolve("S");
  }
  await f.until(s => s.pendingRound && f.sent.length === 1);
  f.sent[0].answer = "一";
  const next = await f.until(s => s.pendingRound && f.sent.length === 2);
  await f.stop(next.pendingRound);
});

test("secretary aside after departure remains recoverable with full text, reference and image", async t => {
  const f = await fixture(t, true);
  await f.send("leader");
  await f.until(s => s.pendingRound && f.sent.length === 1);
  const fields = { text: "会议详情".repeat(100), target: "secretary", reference: "私下核对", images: [image] };
  await f.send("aside", fields);
  f.sent[0].answer = "再见";
  f.sent[0].extra = { leave: true };
  await f.until(s => s.pendingRound && f.sent.length === 2);
  assert.ok(f.sent[1].data.departed);
  f.sent[1].answer = "已接续";
  const done = await f.until(s => !s.busy && !s.queue.length);
  assert.equal(done.failed[0].clientId, "aside");
  assert.equal(done.failed[0].imageCount, 1);
  assert.doesNotMatch(JSON.stringify(done), /iVBORw0KGgo|私下核对/);
  assert.equal(f.sent.length, 2);
  await f.restart();
  const recovered = officeRecoverRpc.output.parse(await f.recover("aside"));
  assert.deepEqual(recovered, { clientId: "aside", ...fields });
  const cleared = await f.dismiss("aside");
  assert.deepEqual(cleared.failed, []);
  assert.equal((await f.dismiss("aside")).revision, cleared.revision);
  await f.restart();
  await assert.rejects(f.recover("aside"));
  assert.doesNotMatch(await readFile(f.file, "utf8"), /iVBORw0KGgo|私下核对/);
  assert.equal((await f.send("aside", fields)).queue.length, 0);
  assert.equal(f.sent.length, 2);
});

test("restored FIFO advances without client polling or resending the pending prompt", async t => {
  const f = await fixture(t);
  await f.send("one");
  await f.until(s => s.pendingRound && f.sent.length === 1);
  await f.send("two");
  await f.restart();
  f.sent[0].answer = "收到";
  await f.restore();
  for (let i = 0; i < 100 && f.sent.length < 2; i++) await delay(10);
  assert.deepEqual(f.sent.map(s => s.data.text), ["one", "two"]);
});

test("secretary switch during provisioning does not redirect the queued follow-up", async t => {
  const started = Promise.withResolvers();
  const ready = Promise.withResolvers();
  let count = 0;
  const f = await fixture(t, false, async () => {
    if (++count > 1) return "replacement";
    started.resolve();
    return ready.promise;
  });
  await f.send("one");
  await started.promise;
  await f.send("two");
  ready.resolve("S");
  await f.until(s => s.pendingRound && f.sent.length === 1);
  f.sent[0].answer = "收到";
  const done = await f.until(s => !s.busy && !s.queue.length);
  assert.equal(done.failed[0].clientId, "two");
  assert.deepEqual(f.sent.map(s => s.id), ["S"]);
});

for (const mode of ["missing", "stale", "matching"]) {
  test("proposal confirmation requires the displayed proposal id: " + mode, async t => {
    const f = await fixture(t);
    await f.send("question");
    const pending = await f.until(s => s.pendingRound && f.sent.length === 1);
    f.sent[0].answer = "请资料负责人吗？";
    f.sent[0].extra = { propose: "L" };
    const state = await f.until(s => s.proposalId);
    assert.notEqual(state.proposalId, pending.pendingRound);
    const proposalId = mode === "matching" ? state.proposalId : mode === "stale" ? "old" : undefined;
    await f.send("confirmation", { text: "好", proposalId });
    const sent = await f.until(s => s.pendingRound && f.sent.length === 2);
    assert.equal(sent.proposalId, undefined);
    assert.equal(f.sent[1].data.proposed?.id, mode === "matching" ? "L" : undefined);
    await f.stop(sent.pendingRound);
  });
}

test("idle untagged receipt can become a valid answer during the delivery grace period", async t => {
  const f = await fixture(t);
  f.host.untagged = true;
  await f.send("one");
  const first = await f.until(s => s.pendingRound && f.sent.length === 1);
  assert.equal((await f.get()).pendingRound, first.pendingRound);
  f.sent[0].answer = "迟一拍";
  const done = await f.until(s => !s.busy);
  assert.equal(done.entries.at(-1).text, "迟一拍");
  assert.equal(done.error, undefined);
});

test("sendNow interrupts only the selected recipient, preserving the queue, images and reply protocol", async t => {
  const f = await fixture(t, true);
  assert.equal(officeSendNowRpc.name, "office.send-now");
  for (const input of [{ clientId: " " }, { clientId: "x", target: "secretary" }]) {
    assert.throws(() => officeSendNowRpc.input.parse(input));
  }
  await f.send("old", { target: "secretary" });
  const old = await f.until(s => s.busy);
  await f.send("first");
  await f.send("middle", { images: [image], reference: "引文" });
  await f.send("last");
  const attempts = await Promise.allSettled([f.now("middle"), f.now("middle")]);
  const wins = attempts.filter(r => r.status === "fulfilled");
  assert.equal(wins.length, 1);
  const state = officeSendNowRpc.output.parse(wins[0].value);
  assert.deepEqual(state.queue.map(q => q.clientId), ["first", "last"]);
  assert.notEqual(state.pendingRound, old.pendingRound);
  assert.equal(state.entries.at(-1).text, "middle\n引用：引文");
  assert.equal(state.entries.at(-1).imageCount, 1);
  assert.equal(state.entries.at(-1).clientId, "middle");
  assert.deepEqual(f.sent.map(s => [s.id, s.options.activeTurnBehavior]), [["S", "queue"], ["L", "interrupt"]]);
  assert.deepEqual(f.sent[1].options.images, [image]);
  assert.equal(f.sent[1].data.reference, "引文");
  assert.deepEqual(f.sent[1].data.missed, []);
  await assert.rejects(f.now("middle"));
  f.sent[1].answer = "资料如下";
  f.sent[1].extra = { action: { kind: "show", markdown: "正文" } };
  const next = await f.until(s => f.sent.length === 3);
  assert.equal(next.entries.find(e => e.role === "leader").action.markdown, "正文");
  assert.equal(f.sent[2].data.text, "first");
  assert.equal(f.sent[2].options.activeTurnBehavior, "queue");
  assert.deepEqual(f.interrupted, []);
});

test("sendNow bypasses a blocked poll and discards the previous leader's late leave", async t => {
  const f = await fixture(t, true);
  await f.send("old");
  await f.until(s => s.busy);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const ref = f.host.agents.ref;
  f.host.agents.ref = id => {
    const agent = ref(id);
    return id !== "L" ? agent : { ...agent, timeline: { refetch: async () => {
      started.resolve();
      await release.promise;
      return agent.timeline.refetch();
    } } };
  };
  const poll = f.get();
  await started.promise;
  try {
    await f.send("aside", { target: "secretary" });
    const state = await f.now("aside");
    assert.equal(state.leader.id, "L");
    assert.equal(f.sent[1].id, "S");
    assert.equal(f.sent[1].options.activeTurnBehavior, "interrupt");
    assert.equal(f.sent[1].data.session.agentId, "L");
    f.sent[1].answer = "新答复";
    assert.equal((await f.get()).entries.at(-1).text, "新答复");
    f.sent[0].answer = "过期离场";
    f.sent[0].extra = { leave: true };
  } finally { release.resolve(); }
  await poll;
  const done = await f.get();
  assert.equal(done.leader.id, "L");
  assert.equal(done.entries.at(-1).text, "新答复");
  assert.equal(f.sent.length, 2);
  assert.deepEqual(f.interrupted, []);
});

test("sendNow wins against an in-flight automatic dequeue without sending twice", async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const f = await fixture(t, false, async () => { started.resolve(); return release.promise; });
  await f.send("race");
  const automatic = f.get();
  await started.promise;
  try {
    await f.now("race");
    assert.equal(f.sent[0].options.activeTurnBehavior, "interrupt");
  } finally { release.resolve("S"); }
  await automatic;
  await assert.rejects(f.now("race"));
  assert.equal(f.sent.length, 1);
});

test("sendNow preflight leaves the previous round and queue intact on recipient change", async t => {
  for (const seated of [true, false]) {
    const f = await fixture(t, seated);
    await f.send("old");
    await f.until(s => s.busy);
    await f.send("next");
    const before = await readFile(f.file, "utf8");
    f.agents[Number(seated)].id = "replacement";
    await assert.rejects(f.now("next"));
    assert.equal(await readFile(f.file, "utf8"), before);
    assert.equal(f.sent.length, 1);
  }
});

test("unknown interrupt delivery is recoverable and followers advance without replay", async t => {
  const f = await fixture(t);
  await f.send("old");
  await f.until(s => s.busy);
  await f.send("bad", { images: [image], reference: "保留" });
  await f.send("next");
  f.host.deliver = data => { if (data.text === "bad") throw new Error("private"); };
  await f.now("bad");
  for (let i = 0; i < 100 && f.sent.length < 3; i++) await delay(10);
  assert.deepEqual(f.sent.map(s => s.data.text), ["old", "bad", "next"]);
  const state = await f.get();
  assert.match(state.failed[0].error, /可能已送达/);
  assert.deepEqual((await f.recover("bad")).images, [image]);
  assert.equal((await f.recover("bad")).reference, "保留");
  await assert.rejects(f.now("bad"));
  assert.doesNotMatch(JSON.stringify(state), /private/);
});

for (const seated of [false, true]) {
  test("sendNow cannot inherit authority for " + (seated ? "leave" : "invite"), async t => {
    const f = await fixture(t, seated);
    await f.send("old", { text: seated ? "请离场" : "请资料负责人来" });
    await f.until(s => s.busy);
    await f.send("new", { text: "再说说" });
    await f.now("new");
    f.sent[1].answer = "未授权";
    f.sent[1].extra = seated ? { leave: true } :
      { invite: { id: "L", consent: "再说说", invitation: "来", background: "资料" } };
    const done = await f.until(s => !s.busy);
    assert.ok(done.error);
    assert.equal(done.leader?.id, seated ? "L" : undefined);
    assert.equal(f.sent.length, 2);
  });
}

test("superseding an opening preserves the seat and ignores a late opening reply", async t => {
  const f = await fixture(t);
  await f.send("invite", { text: "请资料负责人来" });
  await f.until(s => s.busy);
  f.sent[0].answer = "请进";
  f.sent[0].extra = { invite: { id: "L", consent: "请资料负责人来", invitation: "来", background: "资料" } };
  await f.until(s => s.leader?.id === "L" && s.busy);
  await f.send("question", { target: "L" });
  const state = await f.now("question");
  assert.equal(state.leader.id, "L");
  assert.equal(f.sent[2].id, "L");
  assert.equal(f.sent[2].options.activeTurnBehavior, "interrupt");
  f.sent[1].answer = "告辞";
  f.sent[1].extra = { leave: true };
  f.sent[2].answer = "在场";
  const done = await f.until(s => !s.busy);
  assert.equal(done.leader.id, "L");
  assert.equal(done.entries.at(-1).text, "在场");
  assert.equal(f.sent.length, 3);
});

test("an admission during sendNow preflight survives, but a changed round invalidates the claim", async t => {
  for (const changeRound of [false, true]) {
    const f = await fixture(t, true);
    await f.send("old");
    const old = await f.until(s => s.busy);
    await f.send("first");
    await f.send("selected");
    const started = Promise.withResolvers(), release = Promise.withResolvers();
    const list = f.host.workspaces.list;
    f.host.workspaces.list = async () => {
      started.resolve();
      await release.promise;
      return list();
    };
    const sending = f.now("selected");
    await started.promise;
    await f.send("tail");
    if (changeRound) await f.stop(old.pendingRound);
    release.resolve();
    if (changeRound) {
      await assert.rejects(sending, /状态已变更/);
      const state = await f.until(s => s.busy);
      assert.equal(f.sent[1].data.text, "first");
      assert.deepEqual(state.queue.map(q => q.clientId), ["selected", "tail"]);
      assert.ok(f.sent.every(s => s.options.activeTurnBehavior === "queue"));
    } else {
      assert.deepEqual((await sending).queue.map(q => q.clientId), ["first", "tail"]);
    }
  }
});

test("a secretary aside binds at admission while the leader speaks, even across restart", async t => {
  const f = await fixture(t, true);
  await f.send("leader");
  const old = await f.until(s => s.busy);
  await f.send("aside", { target: "secretary" });
  await f.restart();
  f.agents[0].id = "S2";
  await assert.rejects(f.now("aside"), /秘书会话已变更/);
  const state = await f.get();
  assert.equal(state.pendingRound, old.pendingRound);
  assert.deepEqual(state.queue.map(q => q.clientId), ["aside"]);
  assert.deepEqual(f.sent.map(s => s.id), ["L"]);
  f.agents[0].id = "S";
  await f.now("aside");
  assert.equal(f.sent[1].id, "S");
});

test("late failure of immediate A preserves its draft independently of immediate B", async t => {
  const f = await fixture(t, true);
  const blocked = Promise.withResolvers();
  f.host.deliver = data => data.text === "A" ? blocked.promise : undefined;
  await f.send("old");
  await f.until(s => s.busy);
  const fields = { images: [image], reference: "原文" };
  await f.send("A", fields);
  await f.send("B");
  await f.send("tail");
  await f.now("A");
  const b = await f.now("B");
  blocked.reject(new Error("private"));
  const state = await f.until(s => s.failed.length);
  assert.deepEqual(state.failed.map(j => j.clientId), ["A"]);
  assert.match(state.failed[0].error, /可能已送达/);
  assert.equal(state.pendingRound, b.pendingRound);
  assert.equal(state.error, undefined);
  assert.deepEqual(state.entries, JSON.parse(JSON.stringify(b.entries)));
  assert.deepEqual(state.queue, b.queue);
  await f.restart();
  assert.deepEqual(await f.recover("A"), { clientId: "A", target: "L", text: "A", ...fields });
  await assert.rejects(f.now("A"));
  f.sent[2].answer = "B 的回复";
  const next = await f.until(s => f.sent.length === 4);
  assert.ok(next.entries.some(e => e.text === "B 的回复"));
  assert.deepEqual(f.sent.map(s => s.data.text), ["old", "A", "B", "tail"]);
});

test("an admission lookup holds no writer lock and lookup errors do not create unbound jobs", async t => {
  const f = await fixture(t, true);
  await f.send("leader");
  const pending = await f.until(s => s.busy);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const list = f.host.agents.list;
  f.host.agents.list = async options => {
    if (!options?.includeBackground) return list(options);
    started.resolve();
    await release.promise;
    throw new Error("private");
  };
  const aside = f.send("aside", { target: "secretary" });
  await started.promise;
  try {
    const state = await f.send("next");
    assert.equal(state.pendingRound, pending.pendingRound);
    assert.deepEqual(state.queue.map(q => q.clientId), ["next"]);
  } finally { release.resolve(); }
  await assert.rejects(aside, /未入队/);
  f.host.agents.list = list;
  const retry = await f.send("aside", { target: "secretary" });
  assert.deepEqual(retry.queue.map(q => q.clientId), ["next", "aside"]);
});

for (const legacy of [false, true]) {
  test("unbound secretary job supports " + (legacy ? "older rooms" : "first provisioning"), async t => {
    let provisions = 0;
    const f = await fixture(t, true, async () => { provisions++; return "new"; });
    await f.send("leader");
    await f.until(s => s.busy);
    if (!legacy) f.agents.shift();
    await f.send("aside", { target: "secretary" });
    assert.equal(provisions, 0);
    await f.restart();
    if (legacy) {
      const disk = JSON.parse(await readFile(f.file, "utf8"));
      delete disk.queue[0].secretary;
      await writeFile(f.file, JSON.stringify(disk));
    }
    await f.now("aside");
    assert.equal(f.sent[1].id, legacy ? "S" : "new");
    assert.equal(provisions, legacy ? 0 : 1);
    assert.equal(f.sent[1].options.activeTurnBehavior, "interrupt");
  });
}

for (const mode of ["matching", "missing", "stale", "unseen"]) {
  test("contextual command needs the proposal seen at admission: " + mode, async t => {
    const f = await fixture(t);
    const text = "方案都不合适。让 leader 过来聊聊";
    await f.send("question");
    await f.until(s => s.busy && f.sent.length === 1);
    if (mode === "unseen") await f.send("command", { text });
    f.sent[0].answer = "请资料负责人吗？";
    f.sent[0].extra = { propose: "L" };
    if (mode !== "unseen") {
      const state = await f.until(s => s.proposalId);
      await f.send("command", { text, proposalId: mode === "matching" ? state.proposalId : mode === "stale" ? "old" : undefined });
    }
    const state = await f.until(s => s.busy && f.sent.length === 2);
    assert.equal(f.sent[1].data.direct?.id, mode === "matching" ? "L" : undefined);
    assert.equal(f.sent[1].data.proposed, undefined);
    await f.stop(state.pendingRound);
  });
}

for (const visible of [false, true]) {
  test("only a previously completed task discussion can focus a queued pronoun: " + visible, async t => {
    const f = await fixture(t);
    await f.send("question", { text: "资料进展如何？" });
    await f.until(s => s.busy && f.sent.length === 1);
    if (!visible) await f.send("command", { text: "让他来汇报" });
    f.sent[0].answer = "在评审中。";
    if (visible) {
      await f.until(s => !s.busy);
      await f.send("command", { text: "让他来汇报" });
    }
    const state = await f.until(s => s.busy && f.sent.length === 2);
    assert.equal(f.sent[1].data.direct?.id, visible ? "L" : undefined);
    await f.stop(state.pendingRound);
  });
}
