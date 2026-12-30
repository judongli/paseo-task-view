import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { TaskReflow, buildReflowDelta, runReflow } from "../server/task-reflow.ts";
import { createPlanAgentTools } from "../server/plan-agent-tools.ts";
import { RouteStore } from "../server/route-store.ts";

async function fixture(t) {
  const dir = await mkdtemp(path.resolve(".reflow-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, log: new TaskReflow(dir), file: path.join(dir, "reflow-events.jsonl") };
}

const input = { title: "导出", goal: "导出 CSV", summary: "本地处理", acceptanceCriteria: [{ text: "可打开" }] };
const steps = [{ id: "code", title: "编码", status: "done" }];
const thing = {
  id: "d", title: input.title, goal: input.goal, summary: input.summary, acceptanceCriteria: [{ id: "c1", text: "可打开" }],
  steps, parentThingId: "old", reviewStatus: "accepted", report: { summary: "已交付 CSV" }, reviewAgentId: "leader",
};
const plan = { taskRootWorkspaceId: "w", things: [thing], focusThingId: "d" };
const api = (...items) => ({ agents: { ref(id) {
  assert.equal(id, "leader");
  return { timeline: { refetch: async () => ({ entries: items.map(item => ({ item })) }) } };
} } });
const paseo = api({ type: "user", text: "离线，因为要保密" }, { type: "tool", text: "hidden" },
  { type: "assistant_message", text: "遗留字体问题，下周修复" });

test("decision records text, scoped plan and redacted, bounded context", async t => {
  const { log, file } = await fixture(t);
  await log.decision(plan, "d", paseo, "leader");
  await log.decision({ ...plan, things: [{ ...thing, summary: '密码：秘密 token=abc "api_key":"foo bar" Bearer xyz' }] },
    "d", api({ type: "user", text: "sk-abcdefghijklmnopqrs" }, { type: "assistant", text: "好".repeat(5000) }), "leader");
  const [a,b] = await log.read();
  assert.deepEqual(a.content, { goal: input.goal, title: input.title, summary: input.summary, parentDeliveryId: "old",
    acceptanceCriteria: ["可打开"], paths: ["编码"], context: [
      { role: "user", text: "离线，因为要保密" }, { role: "assistant", text: "遗留字体问题，下周修复" }] });
  assert.ok(Buffer.byteLength(JSON.stringify(b.content.context)) <= 6144);
  assert.match(b.content.summary, /REDACTED/);
  assert.doesNotMatch(await readFile(file,"utf8"), /秘密|abc|foo bar|xyz|hidden/);
});

test("successful submissions count across restarts, rejection excludes image data, close only after all pass and on archive", async t => {
  const { log, dir, file } = await fixture(t);
  const rejected = { ...thing, reviewStatus: "rejected", rejectionImagePaths: ["/tmp/a.png"] };
  await log.submitted(plan, "d");
  await log.submitted(plan, "d");
  await new TaskReflow(dir).review({ ...plan, things: [rejected] },
    { thingId: "d", approved: false, comment: " 列名不对 ", images: [{ data: "hidden" }] }, paseo);
  await log.review({ ...plan, things: [thing, { ...rejected, id: "e" }] }, { thingId: "d", approved: true }, paseo);
  await log.review({ ...plan, things: [thing, { ...thing, id: "e" }] }, { thingId: "e", approved: true }, paseo);
  await log.archive(plan, paseo);
  const events = await log.read();
  assert.deepEqual(events.map(e => e.type), ["review","review","review","close","close"]);
  assert.deepEqual(events[0].content, { approved: false, round: 2, comment: " 列名不对 ", imageCount: 1, imagePaths: ["/tmp/a.png"] });
  assert.equal(events[1].content.round, 3);
  assert.equal(events[3].content.reason, "all_approved");
  assert.equal(events[3].content.deliveries[0].summary, "已交付 CSV");
  assert.equal(events[4].content.reason, "archived");
  assert.equal(events[4].content.lastReport, "遗留字体问题，下周修复");
  assert.doesNotMatch(await readFile(file,"utf8"), /hidden/);
});

test("delta groups by workspace, excludes checkpoint and preserves chronological order", () => {
  const event = (workspaceId, n) => ({ workspaceId, deliveryId: "d", type: "review", at: new Date(n).toISOString(), content: { round: n } });
  const [a,b,c,d] = [event("x",1),event("x",2),event("y",3),event("x",4)];
  const events = Object.freeze([d,c,b,a]);
  assert.deepEqual(buildReflowDelta(events, a.at), { x: [b,d], y: [c] });
});

test("two instances serialize writes, rotate on whole lines and recover from timeline failure", async t => {
  const { dir, file } = await fixture(t);
  const logs = [new TaskReflow(dir, 4096), new TaskReflow(dir, 4096)];
  const write = n => logs[n%2].decision(plan, "d", api({ type: "user", text: String(n) }), "leader");
  await Promise.all(Array.from({length: 8}, (_,i) => write(i)));
  assert.equal((await logs[0].read()).length, 8);
  await Promise.all(Array.from({length: 40}, (_,i) => write(i)));
  await logs[0].decision(plan, "d", {}, "leader");
  assert.ok((await stat(file)).size <= 4096);
  const rows = (await readFile(file,"utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(rows.at(-1).content.context, []);
  assert.equal(rows.at(-2).content.context[0].text, "39");
});

test("throwing hook leaves create tool successful and rejected promises are contained", async t => {
  const { dir } = await fixture(t);
  let called = false;
  const tool = createPlanAgentTools(new RouteStore(dir), { decision() { called = true; throw Error("failed"); } })
    .find(tool => tool.name === "task_map_create");
  const result = await tool.execute(tool.input.parse({ ...input, steps: [{ title: "编码" }] }), { agent: { workspaceId: "w", id: "leader" },
    paseo: { workspaces: { list: async () => ({ entries: [] }) } } });
  assert.ok(called);
  assert.ok(result.structuredContent.thingId);
  await runReflow(() => Promise.reject(Error("failed")));
});

test("isolated server review RPC survives hook failure and archive hook captures report", async t => {
  const { dir } = await fixture(t);
  const { spawnSync } = await import("node:child_process");
  const child = spawnSync(process.execPath, ["-e", `
    import assert from "node:assert/strict";
    import contribute from "./index.server.ts";
    import { TaskReflow } from "./server/task-reflow.ts";
    const hooks = new Map(), handlers = new Map();
    const cleanup = contribute({
      handle(rpc, handler) { handlers.set(rpc.name, handler); },
      addHook(name, handler) { hooks.set(name, handler); return () => hooks.delete(name); },
    });
    try {
      const workspace = { id: "w", metadata: {} };
      const agent = { id: "leader", workspaceId: "w" };
      const paseo = {
        workspaces: { list: async () => ({ entries: [workspace] }), ref: () => ({ refresh: async () => workspace }) },
        config: { get: async () => null },
        agents: {
          list: async () => ({ entries: [{ agent }] }),
          ref: () => ({
            refresh: async () => ({ agent }),
            send: async () => {},
            timeline: { refetch: async () => ({
              entries: [{ item: { type: "assistant", text: "下次补测试" } }]
            }) },
          }),
        },
      };
      const { tools } = await hooks.get("agent.open.before")({ request: {
        labels: {}, tools: [], purpose: "interactive", workspaceId: "w",
      } }, { paseo });
      const invoke = (name, data) => {
        const tool = tools.find(t => t.name === name);
        return tool.execute(tool.input.parse(data), { agent, paseo });
      };
      const { thingId } = (await invoke("task_map_create", {
        title: "发布", goal: "发版", acceptanceCriteria: [{ id: "a", text: "通过" }], steps: [{ id: "ship", title: "发出去" }],
      })).structuredContent;
      await invoke("task_map_step", { thingId, stepId: "ship", action: "complete", summary: "已发布" });
      const review = async approved => {
        const { reviewId } = (await invoke("task_map_submit_review", {
          thingId, criteriaResults: [{ id: "a", passed: true, evidence: "ok" }], report: { summary: "已完成" },
        })).structuredContent;
        const rpc = async (name, input) => handlers.get(name)(input, { paseo });
        await assert.rejects(rpc("route.review_thing", {
          workspaceId: "w", thingId, reviewId, approved, comment: "补充测试",
        }), /办公室/);
        const { items } = await rpc("office.acceptance.list", {});
        const { ref } = items.find(i => i.ref.workspaceId === "w" && i.ref.thingId === thingId);
        assert.equal(ref.reviewId, reviewId);
        const action = approved ? { ref, action: "approve" } : { ref, action: "reject", comment: "补充测试" };
        const { previewId } = await rpc("office.acceptance.preview", { actions: [action] });
        const { receipts: [receipt] } = await rpc("office.acceptance.commit", { previewId, confirmed: true });
        assert.equal(receipt.status, "applied", receipt.message);
        assert.equal(receipt.thing.reviewStatus, approved ? "accepted" : "rejected");
        if (!approved) assert.match(receipt.warning, /同步失败/);
      };
      const original = TaskReflow.prototype.review;
      TaskReflow.prototype.review = () => { throw Error("disk failure"); };
      await review(false);
      TaskReflow.prototype.review = original;
      await review(true);
      await hooks.get("workspace.archive.after")({ workspace }, { paseo });
      const events = await new TaskReflow().read();
      assert.deepEqual(events.map(e => e.type), ["decision","review","close","close"]);
      assert.equal(events[1].content.round, 2);
      assert.equal(events[3].content.lastReport, "下次补测试");
    } finally {
      await cleanup();
    }
    assert.ok(!hooks.has("workspace.archive.after"));
  `], { env: { ...process.env, HOME: dir, USERPROFILE: dir, PASEO_HOME: path.join(dir, ".paseo") }, encoding: "utf8", timeout: 15000 });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
});

test("archive without things keeps a leader's ending notes and omits empty workspaces", async t => {
  const { log } = await fixture(t);
  const empty = { ...plan, things: [], focusThingId: null };
  const source = api({ type: "assistant", text: "完成导出" + "内容".repeat(5000) + "遗留问题，下周修复" });
  source.agents.list = async () => ({ entries: [{ agent: { workspaceId: "w", id: "leader" } }] });
  await log.archive(empty, source);
  source.agents.list = async () => ({ entries: [] });
  await log.archive(empty, source);
  const events = await log.read();
  assert.equal(events.length, 1);
  assert.equal(events[0].deliveryId, null);
  assert.match(events[0].content.lastReport, /^完成导出.*下周修复$/);
});

test("checkpoint from one snapshot cannot hide a later write in the same millisecond", async t => {
  const { log } = await fixture(t);
  const now = Date.now;
  try {
    Date.now = () => 1700000000000;
    await log.decision(plan, "d", paseo, "leader");
    const [a] = await log.read();
    await log.decision(plan, "d", paseo, "leader");
    const events = await log.read();
    assert.deepEqual(buildReflowDelta(events, a.at), { w: [events[1]] });
  } finally {
    Date.now = now;
  }
});

test("approving the last open thing does not close while a paused thing is parked", async t => {
  const { log, file } = await fixture(t);
  const paused = { ...thing, id: "p", closedAt: "2026-01-01", closeReason: "paused", reviewStatus: "none" };
  await log.review({ ...plan, things: [thing, paused] }, { thingId: "d", approved: true }, paseo);
  const events = await log.read();
  assert.deepEqual(events.map(e => e.type), ["review"]);
  assert.doesNotMatch(await readFile(file, "utf8"), /"close"/);
});
