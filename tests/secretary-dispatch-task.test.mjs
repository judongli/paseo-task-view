import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createSecretaryAgentTools } from "../server/secretary-agent.ts";

const dispatchName = "secretary_dispatch_task";
const workspaceId = "workspace-example";
const leaderId = "leader-example";
const projectPath = "/example/project";
const title = "Review project documentation";

function fixture(config) {
  const calls = [];
  const paseo = {
    config: { get: async () => ({ config }) },
    workspaces: {
      async create(input) {
        calls.push(["workspace", input]);
        return {
          id: workspaceId,
          agents: {
            async create(options) {
              calls.push(["leader", options]);
              return { id: leaderId };
            },
          },
        };
      },
    },
  };
  const agenda = { upsertItem: async (item) => { calls.push(["agenda", item]); } };
  const tool = createSecretaryAgentTools(agenda, {}, {}).find(({ name }) => name === dispatchName);
  assert.ok(tool);
  async function dispatch(input) {
    const result = await tool.execute(tool.input.parse(input), {
      paseo,
      signal: new AbortController().signal,
      agent: { id: "secretary-example", background: true },
    });
    assert.notEqual(result.isError, true, result.text);
    return result.structuredContent ?? JSON.parse(result.text);
  }
  return { calls, dispatch };
}

test("secretary dispatch creates the workspace before launching a parentless foreground Leader with the requested task", async () => {
  const { calls, dispatch } = fixture({
    defaultProvider: "codex",
    agentProfiles: [{ provider: "codex", model: "example-default" }],
  });
  const initialPrompt = "Read the project documentation and explain what should be reviewed.";
  const result = await dispatch({
    projectPath,
    title,
    initialPrompt: `  ${initialPrompt}  `,
    provider: "claude",
    model: "example-selected",
    modeId: "example-mode",
    thinkingOptionId: "example-depth",
    addToAgenda: false,
  });
  assert.deepEqual(calls, [
    ["workspace", { source: { kind: "directory", path: projectPath }, title, background: false }],
    ["leader", {
      title,
      background: false,
      config: { provider: "claude/example-selected", modeId: "example-mode", thinkingOptionId: "example-depth" },
      prompt: `【派活方式 · execute】查证后直接答复，明确的小操作办完就回报，都不建图。途中发现需要改东西或有取舍，先和用户聊方案。\n\n${initialPrompt}`,
    }],
  ]);
  assert.deepEqual(result, {
    ok: true, workspaceId, title, leaderAgentId: leaderId, provider: "claude", model: "example-selected", started: true,
  });
});

test("old path/title dispatch creates an idle Leader with the configured defaults without mutating Agenda", async () => {
  const { calls, dispatch } = fixture({
    defaultProvider: "codex",
    agentProfiles: [
      { provider: "claude", model: "unrelated-model" },
      { provider: "codex", model: "example-default", modeId: "example-mode", thinkingOptionId: "example-depth" },
    ],
  });
  const result = await dispatch({ projectPath, title });
  assert.deepEqual(calls.map(([op]) => op), ["workspace", "leader"]);
  const [, leader] = calls[1];
  assert.equal(leader.background, false);
  assert.equal(leader.parent, undefined);
  assert.equal(leader.labels?.["paseo.parent-agent-id"], undefined);
  assert.equal(leader.prompt, undefined);
  assert.deepEqual(leader.config, {
    provider: "codex/example-default", modeId: "example-mode", thinkingOptionId: "example-depth",
  });
  assert.deepEqual(result, {
    ok: true, workspaceId, title, leaderAgentId: leaderId, provider: "codex", model: "example-default", started: false,
  });
});

test("branch and base are forwarded to a top-level worktree and a blank prompt does not start a turn", async () => {
  const { calls, dispatch } = fixture({ agentProfiles: [{ provider: "codex", model: "example-default" }] });
  const result = await dispatch({ projectPath, title, branchName: "feature/docs", baseBranch: "main", initialPrompt: "  " });
  assert.deepEqual(calls[0][1], {
    source: { kind: "worktree", cwd: projectPath, action: "branch-off", branchName: "feature/docs", baseBranch: "main" },
    title,
    background: false,
  });
  assert.equal(calls[1][1].prompt, undefined);
  assert.equal(result.started, false);
});

async function assertRegisteredHooks() {
  const assert = (await import("node:assert/strict")).default;
  const { default: contribute } = await import("./index.server.ts");
  const {
    SECRETARY_SAVED_PROMPT_LABEL, SECRETARY_SAVED_PROMPT_VERSION,
    SECRETARY_DISPATCH_GUIDANCE, SECRETARY_TASK_CONTEXT_GUIDANCE, SECRETARY_LEADER_MESSAGE_GUIDANCE,
    SECRETARY_TODO_DOC_GUIDANCE,
  } = await import("./server/secretary-agent.ts");
  const { selectSecretaryLeaders } = await import("./server/secretary-directory.ts");
  const { SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } = await import("./shared/secretary-contracts.ts");
  const hookHandlers = new Map();
  const cleanup = contribute({
    handle() {},
    addHook(name, handler) {
      hookHandlers.set(name, handler);
      return () => hookHandlers.delete(name);
    },
  });
  try {
    const open = hookHandlers.get("agent.open.before");
    assert.equal(typeof open, "function");
    const agents = [];
    const workspaces = [];
    const dispatchedPrompts = [];
    let leaderLaunch;
    const signal = new AbortController().signal;
    const rootId = "new-task-root";
    const leaderId = "new-task-leader";
    const profiles = [{ provider: "codex", model: "example-default", name: "Example profile" }];
    const paseo = {
      config: { get: async () => ({ config: { defaultProvider: "codex", agentProfiles: profiles } }) },
      agents: {
        list: async () => ({ entries: agents.map((agent) => ({ agent })) }),
        ref: () => ({ timeline: { refetch: async () => ({ entries: [] }) } }),
      },
      workspaces: {
        list: async () => ({ entries: workspaces }),
        ref: (id) => ({ refresh: async () => workspaces.find((workspace) => workspace.id === id) ?? null }),
        async create({ title, background }) {
          workspaces.push({ id: rootId, title, background, metadata: {}, status: "idle", projectDisplayName: "Example project" });
          return {
            id: rootId,
            agents: {
              async create(options) {
                const snapshot = {
                  id: leaderId,
                  workspaceId: rootId,
                  background: options.background,
                  labels: options.labels ?? {},
                };
                leaderLaunch = await open({
                  request: {
                    agentId: snapshot.id, workspaceId: snapshot.workspaceId, background: snapshot.background,
                    labels: snapshot.labels, purpose: "interactive", reason: "create", tools: [],
                  },
                }, { paseo, signal });
                agents.push(snapshot);
                if (options.prompt) dispatchedPrompts.push(options.prompt);
                return { id: leaderId };
              },
            },
          };
        },
      },
    };
    const savedSecretary = {
      agentId: "secretary-example", background: true, workspaceId: null,
      labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE, [SECRETARY_SAVED_PROMPT_LABEL]: "true" },
      purpose: "interactive", tools: [],
    };
    let secretary;
    for (const reason of ["create", "resume"]) {
      secretary = await open({ request: { ...savedSecretary, reason } }, { paseo, signal });
      assert.ok(SECRETARY_DISPATCH_GUIDANCE && secretary.appendSystemPrompt.some((prompt) =>
        prompt.includes(SECRETARY_DISPATCH_GUIDANCE)),
      `an existing saved secretary receives dispatch guidance on ${reason} hook replay`);
      for (const version of ["true", "2", "4", "5", "6", "7", SECRETARY_SAVED_PROMPT_VERSION]) {
        const launch = await open({ request: {
          ...savedSecretary, reason, labels: { ...savedSecretary.labels, [SECRETARY_SAVED_PROMPT_LABEL]: version },
        } }, { paseo, signal });
        assert.ok(launch.tools.some(({ name }) => name === "secretary_read_task_plan"));
        assert.ok(launch.tools.some(({ name }) => name === "secretary_todo_read"));
        assert.ok(launch.tools.some(({ name }) => name === "secretary_todo_write"));
        assert.ok(!launch.tools.some(({ name }) => name === "leader_message_secretary"));
        assert.equal(launch.appendSystemPrompt.includes(SECRETARY_TASK_CONTEXT_GUIDANCE), version === "true" || version === "2");
        assert.equal(launch.appendSystemPrompt.includes(SECRETARY_LEADER_MESSAGE_GUIDANCE), version === "true" || version === "2" || version === "4");
        assert.equal(launch.appendSystemPrompt.includes(SECRETARY_TODO_DOC_GUIDANCE), !["6", "7", SECRETARY_SAVED_PROMPT_VERSION].includes(version));
        assert.equal(launch.appendSystemPrompt.includes(SECRETARY_DISPATCH_GUIDANCE), version !== SECRETARY_SAVED_PROMPT_VERSION);
      }
    }
    const dispatch = secretary.tools.find(({ name }) => name === "secretary_dispatch_task");
    const initialPrompt = "Review the project documentation.";
    const result = await dispatch.execute(dispatch.input.parse({
      projectPath: "/example/project", title: "Documentation review", initialPrompt, addToAgenda: false,
    }), { paseo, signal, agent: { id: "secretary-example", background: true } });
    assert.equal((result.structuredContent ?? JSON.parse(result.text)).leaderAgentId, leaderId);
    assert.equal(leaderLaunch?.background, false);
    assert.equal(leaderLaunch.labels["paseo.parent-agent-id"], undefined);
    assert.match(dispatchedPrompts[0], /^【派活方式 · execute】.*\n\nReview the project documentation\.$/);
    assert.match(leaderLaunch.appendSystemPrompt.join("\n"), /task_map_create/);
    assert.match(leaderLaunch.appendSystemPrompt.join("\n"), /list_profiles/);
    assert.doesNotMatch(leaderLaunch.appendSystemPrompt.join("\n"), /Example profile/);
    for (const name of ["task_map_get", "task_map_create", "task_map_plan", "task_map_step", "task_map_decide", "task_map_submit_review", "task_map_close", "leader_message_secretary"]) {
      assert.ok(leaderLaunch.tools.some((tool) => tool.name === name), name);
    }
    assert.ok(leaderLaunch.tools.every(({ name }) => name.startsWith("task_map_") || name === "leader_message_secretary"));
    const child = { id: "worker", workspaceId: rootId, labels: { "paseo.parent-agent-id": leaderId } };
    agents.push(child);
    const noLeaderLaunch = (result, message) => {
      // The only allowed change is dropping the Leader's task-map metadata key.
      assert.ok(!result || (result.tools.length === 0 && !result.metadata?.["paseo-task-view.taskMap"]), message);
    };
    noLeaderLaunch(await open({
      request: { ...leaderLaunch, agentId: child.id, labels: child.labels, tools: [] },
    }, { paseo, signal }), "Workers must not inherit Leader tools");
    workspaces.push({ id: "child-task", parentWorkspaceId: rootId });
    noLeaderLaunch(await open({
      request: { ...leaderLaunch, workspaceId: "child-task", tools: [] },
    }, { paseo, signal }), "Agents in child workspaces must not inherit Leader tools");
    const unknownWorkspaceLaunch = await open({
      request: { ...leaderLaunch, workspaceId: "missing-task", tools: [] },
    }, { paseo, signal });
    assert.ok(!unknownWorkspaceLaunch?.tools.some(({ name }) => name === "leader_message_secretary"));
    assert.equal(selectSecretaryLeaders(agents).get(rootId)?.id, leaderId);
    const overview = secretary.tools.find(({ name }) => name === "secretary_tasks_overview");
    const response = await overview.execute({}, { paseo, signal });
    assert.equal(JSON.parse(response.text).tasks.find((task) => task.workspaceId === rootId)?.leaderAgentId, leaderId);
  } finally {
    await cleanup();
  }
}

test("registered plugin hooks give only top-level Leaders the plan and Secretary messaging tools", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "secretary-dispatch-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  // The real entry migrates legacy memo files at module load. A separate home
  // protects user state and keeps these checks independent of the running daemon.
  const result = spawnSync(process.execPath, ["-e", `await (${assertRegisteredHooks.toString()})();`], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, HOME: home, USERPROFILE: home },
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("dispatch validates mode before creating a workspace and keeps it separate from modeId", async () => {
  const { calls, dispatch } = fixture({ defaultProvider: "codex" });
  const input = { projectPath, title, initialPrompt: "背景与约定", model: "example-default", modeId: "provider-mode" };
  for (const mode of ["", "plan", null, 1]) await assert.rejects(dispatch({ ...input, mode }));
  assert.equal(calls.length, 0);
  for (const [mode, rule] of Object.entries({
    execute: /查证.*小操作.*不建图.*有取舍.*聊方案/,
    propose: /带预览的方案.*用户点头后再执行/,
    research: /简短调研.*用户讨论.*propose/,
  })) {
    await dispatch({ ...input, mode });
    const { prompt, config } = calls.at(-1)[1];
    assert.ok(prompt.startsWith(`【派活方式 · ${mode}】`));
    assert.match(prompt.split("\n")[0], rule);
    assert.equal(prompt.split("\n\n")[1], input.initialPrompt);
    assert.equal(config.modeId, input.modeId);
  }
});

test("Secretary selects a single Leader and supplies task history, preferences and fixed details", async () => {
  const { SECRETARY_SYSTEM_PROMPT } = await import("../server/secretary-agent.ts");
  assert.match(SECRETARY_SYSTEM_PROMPT, /跨项目.*一位负责人.*默认不互发消息/);
  assert.match(SECRETARY_SYSTEM_PROMPT, /查证答复.*小操作选 execute.*做出东西的选 propose.*排障、定规则、架构设计选 research/);
  assert.match(SECRETARY_SYSTEM_PROMPT, /initialPrompt.*历史任务与决策.*习惯与约定.*机器.*review/);
});
