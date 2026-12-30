import { secretaryContext } from "./secretary-tool-context.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildLeaderSystemPrompt, leaderMessageSecretaryTool } from "../server/plan-agent-tools.ts";
import { createSecretaryAgentTools, SECRETARY_SYSTEM_PROMPT } from "../server/secretary-agent.ts";
import { SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } from "../shared/secretary-contracts.ts";

const workspace = { id: "root-task", title: "  Documentation review  ", background: false };
const secretaryLabels = { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE };
const leader = { id: "task-leader", workspaceId: workspace.id, parentAgentId: null, background: false };

function fixture() {
  const sent = [];
  const created = [];
  let secretary;
  const paseo = {
    config: { get: async () => ({ config: { defaultProvider: "codex" } }) },
    workspaces: {
      list: async () => ({ entries: [workspace] }),
      ref(id) {
        assert.equal(id, workspace.id);
        return { refresh: async () => workspace };
      },
    },
    agents: {
      async list({ includeBackground, filter }) {
        assert.equal(includeBackground, true);
        assert.deepEqual(filter.labels, secretaryLabels);
        return { entries: secretary ? [{ agent: secretary }] : [] };
      },
      async create(request) {
        assert.equal(request.background, true);
        assert.equal(request.labels[SECRETARY_ROLE_LABEL], SECRETARY_ROLE_VALUE);
        created.push(request);
        secretary = { id: "task-secretary", labels: request.labels, status: "idle" };
        return secretary;
      },
      ref(id) {
        return { send: async (text, options) => { sent.push({ id, text, options }); } };
      },
    },
  };
  const call = (message, agent = leader) => leaderMessageSecretaryTool.execute(
    leaderMessageSecretaryTool.input.parse({ message }),
    { paseo, agent, signal: new AbortController().signal },
  );
  return { paseo, sent, created, call };
}

test("a Leader sends a queued, attributed collaboration request to the Secretary", async () => {
  const { call, sent, created } = fixture();
  const result = await call("  Please record a follow-up.\nCheck the outline.  ");
  assert.equal(created.length, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, "task-secretary");
  assert.equal(sent[0].options.sourceAgentId, leader.id);
  assert.equal(sent[0].options.activeTurnBehavior, "queue");
  assert.equal(sent[0].text,
    "[来自任务 Leader · Documentation review | workspaceId=root-task | leaderAgentId=task-leader]\nPlease record a follow-up.\nCheck the outline.");
  assert.deepEqual(result.structuredContent, {
    ok: true,
    sent: true,
    secretaryAgentId: "task-secretary",
    workspaceId: "root-task",
    workspaceTitle: "Documentation review",
    note: "消息已异步发送给 ✦ 秘书，无需重复发送。",
  });
  assert.deepEqual(JSON.parse(result.text), result.structuredContent);

  await call("Also check the examples.");
  assert.equal(created.length, 1, "later requests reuse the same Secretary");
  assert.equal(sent.length, 2);
});

test("concurrent Leaders share one Secretary creation and both requests are sent", async () => {
  const { call, sent, created } = fixture();
  const results = await Promise.all([
    call("First request"),
    call("Second request", { ...leader, id: "second-leader" }),
  ]);
  assert.ok(results.every((result) => result.structuredContent?.ok));
  assert.equal(created.length, 1);
  assert.deepEqual(sent.map((message) => message.options.sourceAgentId).sort(), ["second-leader", "task-leader"]);
});

test("Secretary self-calls and child agents are blocked before discovery or delivery", async () => {
  const { paseo, call, sent, created } = fixture();
  let discoveryCalls = 0;
  const list = paseo.agents.list;
  paseo.agents.list = (...args) => {
    discoveryCalls++;
    return list(...args);
  };
  for (const agent of [
    { ...leader, id: "task-secretary", labels: secretaryLabels },
    { ...leader, id: "task-secretary", background: true, workspaceId: null },
    { ...leader, id: "child-worker", parentAgentId: leader.id },
  ]) {
    assert.equal((await call("Please record a follow-up.", agent)).isError, true);
  }
  assert.equal(discoveryCalls, 0);
  assert.equal(created.length, 0);
  assert.equal(sent.length, 0);
});

test("a failed Secretary lookup does not create a duplicate and can be retried", async () => {
  const { paseo, call, sent, created } = fixture();
  const list = paseo.agents.list;
  paseo.agents.list = async () => { throw new Error("Directory unavailable"); };
  assert.equal((await call("Please review the draft.")).isError, true);
  assert.equal(created.length, 0);
  assert.equal(sent.length, 0);

  paseo.agents.list = list;
  assert.equal((await call("Please review the draft.")).structuredContent?.ok, true);
  assert.equal(created.length, 1);
});

test("the message schema rejects blank and oversized requests", () => {
  const { input } = leaderMessageSecretaryTool;
  assert.equal(input.safeParse({ message: "  \n\t  " }).success, false);
  assert.equal(input.safeParse({ message: "a".repeat(4001) }).success, false);
  assert.equal(input.parse({ message: ` ${"a".repeat(4000)} ` }).message.length, 4000);
});

test("Leaders escalate selectively and Secretary replies in scope without a message loop", () => {
  const leaderPrompt = buildLeaderSystemPrompt();
  assert.match(leaderPrompt, /需要背景或协调.*leader_message_secretary.*联系秘书/);
  assert.match(leaderPrompt, /核查请求据实回答.*不回执/);
  assert.doesNotMatch(SECRETARY_SYSTEM_PROMPT, /office:.*不调用工具/);
  assert.match(SECRETARY_SYSTEM_PROMPT, /授权范围内.*不回执.*决定、答复或交代负责人.*同回合.*老板可见.*联系了谁.*依据.*已发出.*核实/);
  assert.match(SECRETARY_SYSTEM_PROMPT, /来自任务 Leader.*secretary_reply_leader.*leaderAgentId.*workspaceId.*queue: true/);
});

test("Secretary schedules concrete follow-ups and avoids idle wakeups", () => {
  assert.match(SECRETARY_SYSTEM_PROMPT, /接手委托后持续负责.*派给 Leader 不算交差.*每件接手的未交差事项.*稳定的 key 独立安排/);
  assert.match(SECRETARY_SYSTEM_PROMPT, /secretary_followup.*action=schedule.*带时区.*ISO.*at.*reason.*同 key 改期.*action=cancel.*撤销/);
  assert.match(SECRETARY_SYSTEM_PROMPT, /每次接到交办.*作出承诺.*action=list.*plans 和 pending/);
  assert.match(SECRETARY_SYSTEM_PROMPT, /老板可见.*不写隐私密钥或内部推理/);
  assert.match(SECRETARY_SYSTEM_PROMPT, /正常推进不用催.*无新依据不催.*暂缓/);
  assert.match(SECRETARY_SYSTEM_PROMPT, /提醒本身不构成授权.*没事不设唤醒.*不做每日软件巡查.*不用原生 heartbeat/);
  assert.doesNotMatch(SECRETARY_SYSTEM_PROMPT, /秘书只管派活|默认不互发消息/);
});

function replyFixture(agents = [leader], workspaces = [workspace]) {
  const { paseo, sent } = fixture();
  const markers = [];
  const agendaStore = { setReadMarker: async (id) => { markers.push(id); } };
  const tools = createSecretaryAgentTools(agendaStore, {}, {}, {});
  const reply = tools.find(({ name }) => name === "secretary_reply_leader");

  paseo.agents.list = async () => ({ entries: agents.map(agent => ({ agent })) });
  paseo.workspaces.list = async () => ({ entries: workspaces });
  const context = secretaryContext(paseo);
  const call = (input) => reply.execute(reply.input.parse({ agentId: leader.id, message: "Reply", ...input }), context);
  return { paseo, sent, markers, call };
}

test("Secretary can queue its collaboration reply while ordinary relays keep their existing delivery", async () => {
  const { paseo, sent, markers, call } = replyFixture();
  const route = { agentId: leader.id, workspaceId: workspace.id };
  const result = await call({ ...route, message: "Recorded.", queue: true });
  assert.deepEqual(JSON.parse(result.text), { ...route, ok: true, sent: true });
  paseo.agents.list = paseo.workspaces.list = async () => assert.fail("ordinary relay needs no lookup");
  await call({ ...route, message: "User relay." });
  assert.deepEqual(sent, [
    { id: leader.id, text: "Recorded.", options: { sourceAgentId: "task-secretary", activeTurnBehavior: "queue" } },
    { id: leader.id, text: "User relay.", options: undefined },
  ]);
  assert.deepEqual(markers, [workspace.id, workspace.id]);
});

test("Secretary rejects self delivery before lookup in either mode", async () => {
  const { paseo, sent, markers, call } = replyFixture();
  let lookups = 0;
  paseo.agents.list = paseo.workspaces.list = async () => { lookups++; return { entries: [] }; };
  for (const queue of [true, false]) {
    const result = await call({ agentId: " task-secretary ", workspaceId: workspace.id, queue });
    assert.equal(result.isError, true);
  }
  assert.equal(lookups, 0);
  assert.deepEqual(sent, []);
  assert.deepEqual(markers, []);
});

test("legacy replies without workspaceId resolve the actual workspace", async () => {
  for (const queue of [true, undefined]) {
    const { sent, markers, call } = replyFixture();
    const result = await call({ queue });
    assert.equal(JSON.parse(result.text).workspaceId, workspace.id);
    assert.equal(sent.length, 1);
    assert.deepEqual(markers, [workspace.id]);
  }
});

test("queued replies never send or mark read on an unverified route", async () => {
  for (const [agents, workspaces, workspaceId] of [
    [[], [workspace]],
    [[leader], []],
    [[leader], [workspace, { id: "other" }], "other"],
    [[leader, { ...leader, id: "replacement", updatedAt: "2026-12-01" }], [workspace]],
    ...[{ background: true }, { internal: true }, { labels: secretaryLabels },
      { parentAgentId: "parent" }, { labels: { "paseo.parent-agent-id": "parent" } }]
      .map(fields => [[{ ...leader, ...fields }], [workspace]]),
    ...[{ background: true }, { parentWorkspaceId: "parent" }, { metadata: { "paseo.taskParentWorkspaceId": "parent" } }]
      .map(fields => [[leader], [{ ...workspace, ...fields }]]),
  ]) {
    const { sent, markers, call } = replyFixture(agents, workspaces);
    assert.equal((await call({ queue: true, workspaceId })).isError, true);
    assert.deepEqual(sent, []);
    assert.deepEqual(markers, []);
  }
  const { paseo, sent, markers, call } = replyFixture();
  paseo.agents.list = async () => { throw new Error("directory unavailable"); };
  assert.equal((await call({ queue: true, workspaceId: workspace.id })).isError, true);
  assert.deepEqual(sent, []);
  assert.deepEqual(markers, []);
});

test("a newer child cannot displace the Secretary forwarding to a user-selected agent", async () => {
  const sent = [];
  const current = { id: "sec", background: true, labels: secretaryLabels, updatedAt: "2026-01-01" };
  const child = { ...current, id: "child", parentAgentId: current.id, updatedAt: "2026-12-01" };
  const paseo = { agents: {
    list: async () => ({ entries: [{ agent: child }, { agent: current }] }),
    ref: id => ({ send: async (text, options) => sent.push({ id, text, options }) }),
  } };
  const markers = [];
  const tools = createSecretaryAgentTools({ setReadMarker: async id => markers.push(id) }, {}, {}, {});
  const reply = tools.find(t => t.name === "secretary_reply_leader");
  const input = { agentId: "explicit-worker", workspaceId: "chosen", message: "Forward this" };
  const result = await reply.execute(input, { paseo, agent: current });
  assert.ok(!result.isError);
  assert.deepEqual(sent, [{ id: input.agentId, text: input.message, options: undefined }]);
  assert.deepEqual(markers, ["chosen"]);
});

test("Secretary rechecks authority before queued replies and user-directed relays", async () => {
  for (const queue of [true, false]) {
    for (const failure of ["handoff", "offline"]) {
      const effects = [];
      const context = secretaryContext();
      const list = context.paseo.agents.list;
      let resolved = false;
      let checks = 0;
      context.paseo.agents.list = async options => {
        if (!options?.filter) {
          resolved = true;
          return { entries: [{ agent: leader }] };
        }
        if (++checks === 1) return list(options);
        assert.equal(resolved, queue);
        if (failure === "offline") throw Error("directory unavailable");
        return { entries: [{ agent: { id: "next", background: true, labels: secretaryLabels } }] };
      };
      context.paseo.workspaces = { list: async () => ({ entries: [workspace] }) };
      context.paseo.agents.ref = () => ({ send: async () => effects.push("send") });
      const agenda = { setReadMarker: async () => effects.push("read") };
      const reply = createSecretaryAgentTools(agenda, {}, {}).find(t => t.name === "secretary_reply_leader");
      const result = await reply.execute({ agentId: leader.id, workspaceId: workspace.id, message: "Test", queue }, context);
      assert.deepEqual(effects, [], failure);
      assert.equal(result.isError, true);
      assert.equal(resolved, queue);
      assert.equal(checks, 2);
    }
  }
});
