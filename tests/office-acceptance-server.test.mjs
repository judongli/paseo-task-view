import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { OfficeAcceptance } from "../server/office-acceptance.ts";
import { RouteStore } from "../server/route-store.ts";
import { SecretaryFollowups } from "../server/secretary-followup.ts";
import { officeAcceptanceListRpc, officeAcceptanceCommitRpc } from "../shared/office-acceptance.ts";

const png = { mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mNgAAAAAgAB5Sfe/AAAAABJRU5ErkJggg==" };
const proposal = { criteriaResults: [{ id: "c", passed: true, evidence: "checked" }], report: { summary: "report" } };

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "office-acceptance-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new RouteStore(dir);
  const ws = [{ id: "a" }, { id: "b" }];
  const agents = ws.map(w => ({ id: "leader-" + w.id, workspaceId: w.id }));
  const sent = [], after = [];
  let now = Date.now();
  const service = new OfficeAcceptance(store, async (_, a) => { after.push(a); }, () => now);
  const pages = (entries, cursor) => ({ entries: [entries[Number(cursor ?? 0)]],
    pageInfo: { hasMore: !cursor, nextCursor: "1" } });
  const paseo = {
    workspaces: { list: async ({ page }) => pages(ws, page.cursor),
      ref: id => ({ refresh: async () => ws.find(w => w.id === id) }) },
    agents: { list: async ({ page }) => pages(agents.map(agent => ({ agent })), page.cursor),
      ref: id => ({ refresh: async () => ({ agent: agents.find(a => a.id === id) }),
        send: async (text, options) => { sent.push({ id, text, options }); } }) },
  };
  async function create(id, title, kind = "auto", phase = false) {
    const { thing } = await store.createThing(id, { title, goal: "goal",
      acceptanceCriteria: [{ id: "c", kind, text: "criterion" }],
      steps: [{ id: "s", title: "step", handoff: "file",
        acceptanceCriteria: phase ? [{ id: "m", text: "check", kind: "manual" }] : [] }] });
    await store.stepAction(id, { thingId: thing.id, stepId: "s", action: "complete", summary: "ready",
      criteriaResults: phase ? [{ id: "m", passed: true, evidence: "sample" }] : [] });
    if (!phase) await store.submitReview(id, { thingId: thing.id, ...proposal }, "leader-" + id);
    return thing.id;
  }
  const list = async () => officeAcceptanceListRpc.output.parse(await service.list(paseo)).items;
  const preview = (...actions) => service.preview({ actions });
  const commit = async ({ previewId }) => officeAcceptanceCommitRpc.output.parse(
    await service.commit({ previewId, confirmed: true }, paseo)).receipts;
  const one = async a => (await commit(preview(a)))[0];
  return { service, store, dir, create, list, preview, commit, one, paseo, ws, agents, sent, after,
    expire: () => { now += 3600000; } };
}

test("paged mixed batch isolates siblings, reports errors and replays once", async t => {
  const f = await fixture(t);
  for (const name of ["first", "bad", "untouched"]) await f.create("a", name);
  await f.create("b", "reject");
  const [a, bad, keep, b] = await f.list();
  assert.equal(b.leaderId, "leader-b");
  const draft = f.preview({ action: "approve", ref: a.ref },
    { action: "reject", ref: bad.ref, comment: "bad", images: [{ ...png, data: "AA==" }] },
    { action: "reject", ref: b.ref, comment: "change", images: [png] });
  draft.actions[0].ref = keep.ref;
  draft.actions[2].comment = "tampered";
  const [first, replay] = await Promise.all([f.commit(draft), f.commit(draft)]);
  assert.deepEqual(first, replay);
  assert.deepEqual(first.map(r => r.status), ["applied", "error", "applied"], JSON.stringify(first));
  assert.equal(first[0].thing.reviewStatus, "accepted");
  assert.equal(first[2].thing.reviewStatus, "rejected");
  assert.deepEqual(await readFile(first[2].thing.rejectionImagePaths[0]), Buffer.from(png.data, "base64"));
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].id, b.leaderId);
  assert.match(f.sent[0].text, /change/);
  assert.equal(f.after.length, 2);
  assert.deepEqual((await f.list()).map(i => i.ref), [bad.ref, keep.ref]);
});

test("manual phase and goal checks are explicit, reversible and versioned", async t => {
  const f = await fixture(t);
  const id = await f.create("a", "phase", "manual", true);
  const item = async () => (await f.list())[0];
  assert.equal((await item()).thing.steps[0].acceptanceCriteria[0].passed, false);
  const manual = async (passed, nodeId = "s") => f.one({ ref: (await item()).ref,
    action: "manual", nodeId, criterionId: nodeId === "s" ? "m" : "c", passed });
  assert.equal((await manual(true)).thing.steps[0].status, "done");
  assert.equal((await manual(false)).thing.steps[0].status, "doing");
  await manual(true);
  const { thing } = await f.store.submitReview("a", { thingId: id, ...proposal }, "leader-a");
  const before = { ref: (await item()).ref, action: "approve" };
  assert.equal((await f.one(before)).status, "skipped");
  await assert.rejects(f.store.reviewThing("a", { thingId: id, reviewId: thing.reviewId, approved: true }), /人工/);
  assert.equal((await manual(true, "goal")).thing.acceptanceCriteria[0].verifiedBy, "user");
  assert.equal((await f.one(before)).status, "skipped");
  assert.equal((await manual(false, "goal")).thing.acceptanceCriteria[0].passed, false);
  await manual(true, "goal");
  assert.equal((await f.one({ action: "approve", ref: (await item()).ref })).thing.reviewStatus, "accepted");
});

test("fresh submission wins the write queue, stale workspace, review and evidence cannot sign", async t => {
  const f = await fixture(t);
  const id = await f.create("a", "first");
  const draft = async () => f.preview({ action: "approve", ref: (await f.list())[0].ref });
  const old = await draft();
  const update = f.store.submitReview("a", { thingId: id, ...proposal }, "leader-a");
  const result = await f.commit(old);
  await update;
  assert.equal(result[0].status, "skipped");
  const shot = path.join(f.dir, "test.png");
  await writeFile(shot, Buffer.from(png.data, "base64"));
  await f.store.submitReview("a", { thingId: id, ...proposal, report: { summary: "changed", screenshots: [
    { path: shot, criterionIds: ["c"], caption: "test" }] } }, "leader-a");
  const withShot = await draft();
  await writeFile(shot, "changed");
  assert.equal((await f.commit(withShot))[0].status, "skipped");
  const moved = await draft();
  f.ws[0].parentWorkspaceId = "b";
  assert.equal((await f.commit(moved))[0].status, "skipped");
  assert.equal(f.after.length, 0);
});

test("replacement must remain distinct, open and unchanged, closure never signs", async t => {
  const f = await fixture(t);
  await f.create("a", "old");
  const id = await f.create("a", "new");
  const [a, b] = await f.list();
  const action = { action: "supersede", ref: a.ref, replacement: b.ref, reason: "新版已覆盖" };
  assert.throws(() => f.preview({ ...action, replacement: a.ref }));
  assert.throws(() => f.preview({ ...action, reason: " " }));
  assert.throws(() => f.preview(action, { action: "approve", ref: b.ref }));
  const old = f.preview(action);
  await f.store.planThing("a", { thingId: id, summary: "different" });
  assert.equal((await f.commit(old))[0].status, "skipped");
  const [source, replacement] = await f.list();
  const saved = await f.one({ ...action, ref: source.ref, replacement: replacement.ref });
  assert.equal(saved.thing.closeReason, "superseded");
  assert.equal(saved.thing.acceptedAt, null);
  assert.equal(saved.thing.reviewStatus, "none");
  assert.equal(saved.thing.decisions.at(-1).reason, action.reason);
  assert.deepEqual((await f.list())[0].ref, replacement.ref);
});

test("forged confirmation, duplicate targets, changed owner, expired token and replay cannot write", async t => {
  const f = await fixture(t);
  await f.create("a", "one");
  const [a] = await f.list();
  const action = { ref: a.ref, action: "approve" };
  assert.throws(() => f.preview(action, action));
  const draft = f.preview(action);
  for (const extra of [{}, { confirmed: false }, { confirmed: true, actions: [] }, { confirmed: true, role: "boss" }]) {
    await assert.rejects(f.service.commit({ previewId: draft.previewId, ...extra }, f.paseo));
  }
  f.agents[0].background = true;
  assert.equal((await f.commit(draft))[0].status, "skipped");
  f.agents[0].background = false;
  assert.equal((await f.commit(draft))[0].status, "skipped");
  const expiring = f.preview(action);
  f.expire();
  await assert.rejects(f.commit(expiring), /过期/);
  assert.equal(f.after.length, 0);
});

test("secretary retires only exact linked acceptance and finished timers", async t => {
  const { dir } = await fixture(t);
  const plans = new SecretaryFollowups(async () => {}, path.join(dir, "plans.json"));
  try {
    const target = { workspaceId: "a", thingId: "t" };
    for (const [key, kind, linked] of [["a", "acceptance", target], ["b", "decision", target],
      ["c", "acceptance", { ...target, workspaceId: "b" }]]) {
      await plans.execute({ action: "report", kind, key, target: linked, title: key, summary: key });
    }
    await plans.execute({ action: "schedule", key: "alarm", target,
      at: new Date(Date.now() + 3600000).toISOString(), reason: "later" });
    await plans.settleAcceptance("a", "t", false, async () => true);
    assert.deepEqual((await plans.snapshot()).pending.map(p => p.key), ["b", "c"]);
    assert.equal((await plans.snapshot()).plans.length, 1);
    await plans.settleAcceptance("a", "t", true, async () => true);
    assert.equal((await plans.snapshot()).plans.length, 0);
  } finally { await plans.close(); }
});

test("registered RPCs deny old writes and agent contexts in an isolated process", async t => {
  const { dir } = await fixture(t);
  const result = spawnSync(process.execPath, ["-e", `
    import assert from "node:assert/strict";
    import contribute from "./index.server.ts";
    const handlers = new Map();
    const stop = contribute({ handle(r, fn) { handlers.set(r.name, fn); }, addHook() { return () => {}; } });
    try {
      for (const name of ["route.review_thing","route.toggle_criterion"]) {
        assert.throws(() => handlers.get(name)({}, { paseo: {} }), /办公室/);
      }
      for (const name of ["office.acceptance.preview","office.acceptance.commit"]) {
        for (const id of ["secretary", "leader"]) {
          assert.throws(() => handlers.get(name)({}, { paseo: {}, agent: { id } }), /办公室/);
        }
      }
    } finally { await stop(); }
  `], { cwd: process.cwd(), env: { ...process.env, HOME: dir, PASEO_HOME: path.join(dir, ".paseo") }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

test("legacy pending manual steps and goal can be checked and undone without losing the review", async t => {
  const f = await fixture(t);
  await f.create("a", "legacy", "manual");
  const file = path.join(f.dir, "a.json");
  const raw = JSON.parse(await readFile(file, "utf8"));
  const original = raw.things[0];
  original.steps[0].acceptanceCriteria = [
    { id: "legacy", text: "old check", kind: "manual", passed: true, verifiedBy: "agent", evidence: "old evidence" },
    { id: "second", text: "unchecked", kind: "manual", passed: false, evidence: "sample" },
  ];
  await writeFile(file, JSON.stringify(raw));
  const current = async () => (await f.list())[0].ref;
  const toggle = async (nodeId, criterionId, passed) => {
    const result = await f.one({ ref: await current(), action: "manual", nodeId, criterionId, passed });
    assert.equal(result.status, "applied", result.message);
    assert.equal(result.thing.reviewStatus, "pending");
    assert.equal(result.thing.reviewId, original.reviewId);
    assert.equal(result.thing.report.summary, original.report.summary);
    assert.equal(result.thing.steps[0].status, "done");
  };
  const approve = async () => f.one({ ref: await current(), action: "approve" });
  await toggle("goal", "c", true);
  assert.equal((await approve()).status, "skipped");
  await toggle("s", "second", true);
  assert.equal((await approve()).status, "skipped");
  await toggle("s", "legacy", true);
  await toggle("s", "legacy", false);
  assert.equal((await approve()).status, "skipped");
  await toggle("s", "legacy", true);
  await toggle("goal", "c", false);
  assert.equal((await approve()).status, "skipped");
  await toggle("goal", "c", true);
  assert.equal((await approve()).thing.reviewStatus, "accepted");
});

test("mixed closure skips a paused replacement but commits a separate workspace approval", async t => {
  const f = await fixture(t);
  await f.create("a", "source");
  const id = await f.create("a", "replacement");
  await f.create("b", "separate");
  const [old, next, b] = await f.list();
  const batch = f.preview({ ref: old.ref, action: "supersede", replacement: next.ref, reason: "功能合并" },
    { ref: b.ref, action: "approve" });
  await f.store.closeThing("a", { thingId: id, reason: "paused" });
  assert.deepEqual((await f.commit(batch)).map(r => r.status), ["skipped", "applied"]);
  assert.deepEqual((await f.list()).map(i => i.ref), [old.ref]);
});

test("approval survives a failing memory hook, with a visible warning and no re-execution", async t => {
  const f = await fixture(t);
  await f.create("a", "hook");
  let attempts = 0;
  const service = new OfficeAcceptance(f.store, async () => { attempts++; throw new Error("disk"); });
  const [a] = await f.list();
  const { previewId } = service.preview({ actions: [{ action: "approve", ref: a.ref }] });
  const submit = () => service.commit({ previewId, confirmed: true }, f.paseo);
  const receipt = (await submit()).receipts[0];
  assert.equal(receipt.status, "applied");
  assert.equal(receipt.thing.reviewStatus, "accepted");
  assert.match(receipt.warning, /同步失败/);
  assert.deepEqual((await submit()).receipts[0], receipt);
  assert.equal(attempts, 1);
});
