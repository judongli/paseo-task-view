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
    note: "消息已异步发送给 ✦ 秘书，秘书处理后会通过回复回传给你。",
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

test("Secretary can handle inbound requests without prompting Leaders to send them", () => {
  assert.doesNotMatch(buildLeaderSystemPrompt(), /leader_message_secretary/);
  assert.match(SECRETARY_SYSTEM_PROMPT, /来自任务 Leader.*secretary_reply_leader.*leaderAgentId.*workspaceId.*queue: true/);
});

test("Secretary can queue its collaboration reply while ordinary relays keep their existing delivery", async () => {
  const { paseo, sent } = fixture();
  const markers = [];
  const agendaStore = { setReadMarker: async (id) => { markers.push(id); } };
  const tools = createSecretaryAgentTools(agendaStore, {}, {}, {});
  const reply = tools.find(({ name }) => name === "secretary_reply_leader");
  const context = { paseo, agent: { id: "task-secretary" }, signal: new AbortController().signal };
  const route = { agentId: leader.id, workspaceId: workspace.id };
  const result = await reply.execute(reply.input.parse({ ...route, message: "Recorded.", queue: true }), context);
  assert.deepEqual(JSON.parse(result.text), { ...route, ok: true, sent: true });
  await reply.execute(reply.input.parse({ ...route, message: "User relay." }), context);
  assert.deepEqual(sent, [
    { id: leader.id, text: "Recorded.", options: { sourceAgentId: "task-secretary", activeTurnBehavior: "queue" } },
    { id: leader.id, text: "User relay.", options: undefined },
  ]);
  assert.deepEqual(markers, [workspace.id, workspace.id]);
});
