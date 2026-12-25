import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { z } from "zod";
import { createPlanAgentTools, leaderMessageSecretaryTool } from "../server/plan-agent-tools.ts";
import { RouteStore } from "../server/route-store.ts";

/**
 * Antigravity drops MCP tools (largest first) once the paseo server's tool schemas pass a total
 * size budget measured at roughly 34–38 KB, and the daemon's own ~44 tools already use ~26.6 KB.
 * Keep the seven task_map tools well under their share.
 *
 * Size = UTF-8 bytes of compact JSON `{ name, description, parameters }`, where `parameters` is
 * the schema after the daemon's round trip (z.toJSONSchema -> z.fromJSONSchema -> z.toJSONSchema).
 * This matches Antigravity's cached ~/.gemini/antigravity-cli/mcp/paseo/<tool>.json within ~0.3%.
 */
const TASK_MAP_BUDGET_BYTES = 5500;

const fake = new Proxy({}, { get: () => () => fake });

function wireBytes(tool) {
  const sent = z.toJSONSchema(tool.input, { io: "input" });
  const parameters = z.toJSONSchema(z.fromJSONSchema(sent), { io: "input" });
  return Buffer.byteLength(JSON.stringify({ name: tool.name, description: tool.description, parameters }));
}

test("the seven task_map tools fit the host schema budget", () => {
  const tools = createPlanAgentTools(fake, fake);
  assert.deepEqual(tools.map((tool) => tool.name), [
    "task_map_get", "task_map_create", "task_map_plan", "task_map_step",
    "task_map_decide", "task_map_submit_review", "task_map_close",
  ]);
  const sizes = tools.map((tool) => ({ name: tool.name, bytes: wireBytes(tool) }));
  const total = sizes.reduce((sum, { bytes }) => sum + bytes, 0);
  const table = [...sizes, { name: "leader_message_secretary (extra)", bytes: wireBytes(leaderMessageSecretaryTool) }]
    .map(({ name, bytes }) => `${name.padEnd(34)}${bytes}`).join("\n");
  assert.ok(
    total <= TASK_MAP_BUDGET_BYTES,
    `task_map schemas are ${total} B, over the ${TASK_MAP_BUDGET_BYTES} B budget:\n${table}\n` +
      "Move field docs into buildLeaderSystemPrompt and keep nested shapes loose (shared/task-map-wire.ts).",
  );
});

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "tool-budget-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new RouteStore(directory);
  const tools = new Map(createPlanAgentTools(store).map((tool) => [tool.name, tool]));
  const context = {
    agent: { id: "leader", workspaceId: "root" },
    paseo: { workspaces: { list: async () => ({ entries: [{ id: "root" }] }) } },
    signal: new AbortController().signal,
  };
  const invoke = (name, input) => tools.get(name).execute(tools.get(name).input.parse(input), context);
  return { store, invoke };
}

const created = {
  title: "事", goal: "目标", acceptanceCriteria: [{ text: "能用" }],
  steps: [{ title: "做完", handoff: "成果", acceptanceCriteria: [{ text: "跑通" }], waitingOnUser: "等你拍板" }],
};

test("waitingOnUser clears with an empty string or null, and null still clears preview", async (t) => {
  const { store, invoke } = await fixture(t);
  const result = await invoke("task_map_create", { ...created, preview: { summary: "预览" }, parentThingId: null });
  assert.notEqual(result.isError, true, result.text);
  const { thingId, stepIds: [stepId] } = result.structuredContent;
  const waiting = async () => (await store.getBook("root")).things[0].steps[0].waitingOnUser;
  assert.equal(await waiting(), "等你拍板");
  for (const clear of ["", null]) {
    await invoke("task_map_step", { thingId, stepId, waitingOnUser: "再等一下" });
    assert.equal(await waiting(), "再等一下");
    const cleared = await invoke("task_map_step", { thingId, stepId, waitingOnUser: clear });
    assert.notEqual(cleared.isError, true, cleared.text);
    assert.equal(await waiting(), null);
  }
  assert.equal((await store.getBook("root")).things[0].preview?.summary, "预览");
  const plan = await invoke("task_map_plan", { thingId, preview: null });
  assert.notEqual(plan.isError, true, plan.text);
  assert.equal((await store.getBook("root")).things[0].preview, undefined);
});

test("invalid nested input returns a readable error naming the bad field", async (t) => {
  const { invoke } = await fixture(t);
  const bad = await invoke("task_map_step", { stepId: "s1", criteriaResults: [{ passed: true }] });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /criteriaResults\.0\.id/);
});

test("the full route still closes with reason=dropped", async (t) => {
  const { invoke } = await fixture(t);
  const { structuredContent: { thingId } } = await invoke("task_map_create", created);
  const closed = await invoke("task_map_close", { thingId, reason: "dropped" });
  assert.notEqual(closed.isError, true, closed.text);
  assert.equal(closed.structuredContent.closeReason, "dropped");
});
