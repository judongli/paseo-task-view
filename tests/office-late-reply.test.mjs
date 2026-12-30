import { test } from "node:test";
import { tmpdir } from "node:os";
import { Office } from "../server/office.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";

const minute = 60000;
const direct = "请模拟任务负责人来讲解";
const invite = { id: "L", consent: direct, invitation: "模拟邀请", background: "模拟背景" };

async function fixture(t, role = "secretary", text = "模拟追问") {
  const dir = await mkdtemp(join(tmpdir(), "office-late-"));
  const realNow = Date.now;
  t.after(() => {
    Date.now = realNow;
    return rm(dir, { recursive: true, force: true });
  });
  const start = Date.parse("2026-01-01T00:00:00Z");
  let elapsed = 0;
  Date.now = () => start + elapsed;
  const leader = { id: "L", workspace: "w", name: "模拟任务" };
  const seed = join(dir, "seed.json");
  await writeFile(seed, JSON.stringify({
    leader: role === "leader" ? leader : null, entries: [], heard: { leader: 0, secretary: 0 },
  }));
  let sends = 0, reads = 0;
  const page = { agentId: role === "leader" ? "L" : "S", agent: { status: "idle" }, entries: [] };
  const sdk = {
    workspaces: { list: async () => ({ entries: [{ id: "w", title: leader.name }] }) },
    agents: {
      list: async () => ({ entries: [
        { agent: { id: "S", labels: { "paseo.role": "secretary" } } },
        { agent: { id: "L", workspaceId: "w" } },
      ] }),
      ref: id => ({
        async send(text, { messageId }) {
          sends++;
          assert.equal(id, page.agentId);
          page.entries.push({
            timestamp: new Date(Date.now()).toISOString(), turnId: messageId + "-turn",
            item: { type: "user_message", text, clientMessageId: messageId },
          });
        },
        timeline: { async refetch() {
          reads++;
          if (page.fail) throw new Error("private");
          return structuredClone(page);
        } },
      }),
    },
  };
  const target = role === "leader" ? "L" : "secretary";
  assert.equal((await new Office(seed).send(sdk, { text, target })).busy, true);
  const disk = async () => JSON.parse(await readFile(seed, "utf8"));
  const { round } = (await disk()).pending;
  const answer = (payload = {}, ms = 2 * minute) => {
    const row = { timestamp: new Date(start + ms).toISOString(), turnId: page.entries[0].turnId,
      item: { type: "assistant_message", text: JSON.stringify({ round, text: "模拟回答", ...payload }) } };
    page.entries.push(row);
    return row;
  };
  elapsed = 12 * minute;
  const get = (office = new Office(seed)) => office.get(sdk);
  return { answer, get, disk, page, calls: () => [sends, reads], office: new Office(seed) };
}

for (const role of ["secretary", "leader"]) {
  test(role + " answered at minute 2, first read at minute 12 survives concurrent polls and restart", async t => {
    const f = await fixture(t, role);
    f.answer();
    f.answer({}, 11 * minute).turnId = "other";
    const [first, second] = await Promise.all([f.get(f.office), f.get(f.office)]);
    assert.equal(first.busy, false);
    assert.equal(first.error, undefined);
    assert.deepEqual(first.entries.map(e => [e.role, e.text]), [["user", "模拟追问"], [role, "模拟回答"]]);
    const disk = await f.disk();
    assert.equal(disk.pending, undefined);
    assert.equal(disk.heard[role], 2);
    assert.deepEqual(second.entries, disk.entries);
    assert.deepEqual((await f.get()).entries, disk.entries);
    assert.deepEqual(f.calls(), [1, 1]);
  });
}

for (const [name, setup] of Object.entries({
  absent: () => {},
  running: f => { f.answer(); f.page.agent.status = "running"; },
  round: f => f.answer({ round: "wrong" }),
  turn: f => { f.answer().turnId = "wrong"; },
  identity: f => { f.answer(); f.page.agentId = "other"; },
  prompt: f => { f.answer(); f.page.entries[0].item.text += "tampered"; },
  ambiguous: f => {
    delete f.page.entries[0].turnId;
    f.answer();
    f.answer({}, 11 * minute);
  },
  before: f => f.answer({}, -1),
  missing: f => { delete f.answer().timestamp; },
  invalid: f => { f.answer().timestamp = "invalid"; },
  late: f => { f.answer(); f.answer({}, 10 * minute + 1); },
  unauthorized: f => f.answer({ invite }),
})) {
  test("expired round releases without accepting " + name, async t => {
    const f = await fixture(t);
    setup(f);
    const state = await f.get();
    assert.equal(state.busy, false);
    assert.match(state.error, /超时/);
    assert.equal((await f.disk()).pending, undefined);
    assert.equal((await f.get()).entries.length, 1);
    assert.deepEqual(f.calls(), [1, 1]);
  });
}

test("read failures preserve original deadline and untagged reply through restarts", async t => {
  const f = await fixture(t, "leader");
  delete f.page.entries[0].turnId;
  delete f.answer({}, 10 * minute).turnId;
  const pending = (await f.disk()).pending;
  for (const key of ["fail", "error", "gap", "staleCursor"]) {
    f.page[key] = "private";
    const state = await f.get();
    assert.equal(state.busy, true);
    assert.doesNotMatch(state.error, /private/);
    assert.deepEqual((await f.disk()).pending, pending);
    delete f.page[key];
  }
  assert.equal((await f.get()).entries.at(-1).text, "模拟回答");
  assert.deepEqual(f.calls(), [1, 5]);
});

for (const payload of [{ invite }, { propose: "L" }, { leave: true }]) {
  test("recovered speech cannot replay " + Object.keys(payload)[0], async t => {
    const f = await fixture(t, payload.leave ? "leader" : "secretary", direct);
    f.answer(payload);
    const state = await f.get();
    assert.equal(state.entries.at(-1).text, "模拟回答");
    assert.equal(state.leader?.id, payload.leave ? "L" : undefined);
    assert.equal((await f.disk()).proposal, undefined);
    assert.equal((await f.get()).busy, false);
    assert.deepEqual(f.calls(), [1, 1]);
  });
}

test("recovered materials do not trigger another preparation", async t => {
  const f = await fixture(t, "leader");
  const action = { kind: "show", markdown: "# 模拟材料", steps: [{ text: "模拟讲稿" }] };
  f.answer({ action: { ...action, more: true } });
  assert.deepEqual((await f.get()).entries.at(-1).action, action);
  assert.deepEqual((await f.get()).entries.at(-1).action, action);
  assert.deepEqual(f.calls(), [1, 1]);
});

test("empty timeline after a failed read releases the round without resending", async t => {
  const f = await fixture(t);
  f.page.fail = true;
  assert.equal((await f.get()).busy, true);
  delete f.page.fail;
  f.page.entries = [];
  const state = await f.get();
  assert.equal(state.busy, false);
  assert.match(state.error, /超时/);
  assert.equal((await f.disk()).pending, undefined);
  assert.deepEqual(f.calls(), [1, 2]);
});
