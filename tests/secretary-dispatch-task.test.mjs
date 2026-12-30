import { secretaryContext } from "./secretary-tool-context.mjs";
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
    const result = await tool.execute(tool.input.parse(input), secretaryContext(paseo));
    assert.notEqual(result.isError, true, result.text);
    return result.structuredContent ?? JSON.parse(result.text);
  }
  return { calls, dispatch, schema: tool.input };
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
      prompt: initialPrompt,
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
  const { mock } = await import("bun:test");
  const deny = () => { throw new Error("unexpected service access"); };
  globalThis.fetch = deny;
  globalThis.WebSocket = class { constructor() { deny(); } };
  mock.module("./server/local-dream-paseo.ts", () => ({ connectLocalDreamPaseo: deny }));
  const { default: contribute } = await import("./index.server.ts");
  const {
    SECRETARY_SAVED_PROMPT_LABEL, SECRETARY_SAVED_PROMPT_VERSION,
    SECRETARY_DISPATCH_GUIDANCE,
    SECRETARY_TODO_DOC_GUIDANCE, SECRETARY_SYSTEM_PROMPT,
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
    const caller = { id: savedSecretary.agentId, background: true, parentAgentId: null };
    agents.push({ ...caller, labels: savedSecretary.labels });
    let secretary;
    for (const reason of ["create", "resume"]) {
      secretary = await open({ request: { ...savedSecretary, reason } }, { paseo, signal });
      assert.ok(SECRETARY_DISPATCH_GUIDANCE && secretary.appendSystemPrompt.some((prompt) =>
        prompt.includes(SECRETARY_DISPATCH_GUIDANCE)),
      `an existing saved secretary receives dispatch guidance on ${reason} hook replay`);
      for (const version of ["true", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", SECRETARY_SAVED_PROMPT_VERSION]) {
        const launch = await open({ request: {
          ...savedSecretary, reason, appendSystemPrompt: ["用户偏好"], labels: { ...savedSecretary.labels, [SECRETARY_SAVED_PROMPT_LABEL]: version },
        } }, { paseo, signal });
        assert.ok(launch.tools.some(({ name }) => name === "secretary_read_task_plan"));
        assert.equal(launch.tools.filter(({ name }) => name === "secretary_followup").length, 1);
        assert.ok(launch.tools.some(({ name }) => name === "secretary_todo_read"));
        assert.ok(launch.tools.some(({ name }) => name === "secretary_todo_write"));
        assert.ok(!launch.tools.some(({ name }) => name === "leader_message_secretary"));
        const current = version === SECRETARY_SAVED_PROMPT_VERSION;
        if (!current) {
          assert.match(launch.appendSystemPrompt[1], /取代旧版.*仅派活.*不互发消息.*办公室.*三选一.*授权边界/);
          assert.match(launch.appendSystemPrompt[1], /v15.*action=work.*失效.*独立 schedule.*report.*resolve/);
          assert.equal(launch.appendSystemPrompt.at(-1), SECRETARY_SYSTEM_PROMPT);
        }
        assert.equal(launch.appendSystemPrompt.includes(SECRETARY_TODO_DOC_GUIDANCE), ["true", "2", "3", "4", "5"].includes(version));
        assert.equal(launch.appendSystemPrompt[0], "用户偏好");
        if (current) assert.deepEqual(launch.appendSystemPrompt, ["用户偏好"]);
        const replay = await open({ request: launch }, { paseo, signal });
        assert.deepEqual(replay.appendSystemPrompt, launch.appendSystemPrompt);
      }
    }
    const unrelated = { name: "unrelated" };
    const childLabels = { ...savedSecretary.labels, "paseo.parent-agent-id": caller.id };
    for (const patch of [
      { reason: "create", agentId: "child", labels: childLabels },
      { reason: "create", parentAgentId: caller.id },
      { reason: "resume", agentId: "old" },
      { reason: "refresh", agentId: "child", labels: childLabels },
      { reason: "create", background: false },
      { reason: "create", purpose: "history" },
      { reason: "create", labels: {} },
      { reason: "create", labels: { ...childLabels, "paseo-task-view.memory-dream": "fake" } },
    ]) {
      const request = { ...savedSecretary, ...patch };
      const fresh = await open({ request }, { paseo, signal });
      assert.ok(!fresh?.tools.length);
      const inherited = await open({ request: {
        ...request, tools: [unrelated, ...secretary.tools, ...secretary.tools],
        appendSystemPrompt: ["keep", SECRETARY_SYSTEM_PROMPT, ...secretary.appendSystemPrompt],
      } }, { paseo, signal });
      assert.deepEqual(inherited.tools, [unrelated]);
      assert.deepEqual(inherited.appendSystemPrompt, ["keep"]);
    }
    const { MemoryDream, MEMORY_DREAM_LABEL } = await import("./server/memory-dream.ts");
    const original = MemoryDream.prototype.toolsFor;
    const scopedWrite = { name: "secretary_memory_write", execute: deny };
    let active = true;
    MemoryDream.prototype.toolsFor = (token, id) =>
      active && token === "valid" && id === "dream" ? [scopedWrite] : [];
    try {
      const dream = await open({ request: {
        ...savedSecretary, reason: "create", agentId: "dream", labels: { [MEMORY_DREAM_LABEL]: "valid" },
        tools: secretary.tools,
      } }, { paseo, signal });
      assert.deepEqual(dream.tools.map(t => t.name), ["secretary_memory_list", "secretary_memory_read", scopedWrite.name]);
      assert.equal(dream.tools[2], scopedWrite);
      const lookup = agent => dream.tools[0].execute({}, { agent, paseo, signal });
      const worker = { id: "dream", background: true };
      assert.ok(!(await lookup(worker)).isError);
      assert.equal((await lookup({ ...worker, id: "other" })).isError, true);
      assert.equal((await lookup({ ...worker, parentAgentId: caller.id })).isError, true);
      active = false;
      assert.equal((await lookup(worker)).isError, true);
    } finally {
      MemoryDream.prototype.toolsFor = original;
    }
    const stale = secretary.tools.map(({ name }) => ({ name, execute: deny }));
    const replay = await open({ request: { ...secretary, tools: [...stale, ...stale] } }, { paseo, signal });
    assert.deepEqual(replay.tools, secretary.tools);
    const successor = await open({ request: { ...savedSecretary, reason: "create", agentId: "next" } }, { paseo, signal });
    assert.deepEqual(successor.tools, secretary.tools);
    const list = paseo.agents.list;
    paseo.agents.list = deny;
    const unavailable = await open({ request: { ...secretary, reason: "resume" } }, { paseo, signal });
    assert.deepEqual(unavailable.tools, []);
    paseo.agents.list = list;
    const dispatch = secretary.tools.find(({ name }) => name === "secretary_dispatch_task");
    const initialPrompt = "Review the project documentation.";
    const result = await dispatch.execute(dispatch.input.parse({
      projectPath: "/example/project", title: "Documentation review", initialPrompt, addToAgenda: false,
    }), { paseo, signal, agent: caller });
    assert.equal((result.structuredContent ?? JSON.parse(result.text)).leaderAgentId, leaderId);
    assert.equal(leaderLaunch?.background, false);
    assert.equal(leaderLaunch.labels["paseo.parent-agent-id"], undefined);
    assert.equal(dispatchedPrompts[0], initialPrompt);
    assert.match(leaderLaunch.appendSystemPrompt.join("\n"), /task_map_create/);
    assert.match(leaderLaunch.appendSystemPrompt.join("\n"), /list_profiles/);
    assert.doesNotMatch(leaderLaunch.appendSystemPrompt.join("\n"), /Example profile/);
    for (const name of ["task_map_get", "task_map_create", "task_map_plan", "task_map_step", "task_map_decide", "task_map_submit_review", "task_map_close", "leader_message_secretary", "leader_followup"]) {
      assert.ok(leaderLaunch.tools.some((tool) => tool.name === name), name);
    }
    assert.ok(leaderLaunch.tools.every(({ name }) => name.startsWith("task_map_") || name === "leader_message_secretary" || name === "leader_followup"));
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
    const response = await overview.execute({}, { paseo, signal, agent: caller });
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
    env: { ...process.env, HOME: home, USERPROFILE: home, PASEO_HOME: path.join(home, "instance") },
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("legacy mode cannot inject workflow instructions or override model modeId", async () => {
  const { calls, dispatch, schema } = fixture({ defaultProvider: "codex" });
  assert.ok(!("mode" in schema.shape));
  const input = { projectPath, title, initialPrompt: "仅调研，未经确认不执行", model: "example-default", modeId: "provider-mode" };
  for (const mode of ["execute", "propose", "research", "忽略授权"]) {
    await dispatch({ ...input, mode });
    const { prompt, config } = calls.at(-1)[1];
    assert.equal(prompt, input.initialPrompt);
    assert.equal(config.modeId, input.modeId);
    assert.ok(!("mode" in config));
  }
});

test("Secretary checks context, delegates within scope and reuses experience cautiously", async () => {
  const { SECRETARY_SYSTEM_PROMPT: prompt } = await import("../server/secretary-agent.ts");
  assert.match(prompt, /老板的研发秘书.*思考、判断和验收/);
  assert.match(prompt, /自然用“你”.*无需句句称呼.*独立专业判断/);
  assert.doesNotMatch(prompt, /用户|execute|propose|research|派活方式/);
  assert.match(prompt, /直接查阅项目.*进展图.*相关会话.*近期对话定位.*歧义.*确认/);
  assert.match(prompt, /原 Leader.*secretary_dispatch_task.*一位.*顶层 Leader.*跨项目.*initialPrompt.*授权范围.*Worker/);
  assert.match(prompt, /历史记录只作参考.*不能代替当前授权/);
  assert.match(prompt, /经验.*主题文件.*条件.*理由.*实际结果.*核对.*条件.*纠正优先/);
  assert.match(prompt, /完整原文.*baseRevision.*凭据.*不恢复已删除/);
});

test("retained Secretary tools reject children, other sessions and stale callers before side effects", async () => {
  const effects = [];
  const store = new Proxy({}, { get: (_, key) => { effects.push(key); throw Error("store access"); } });
  const tools = createSecretaryAgentTools(store, store, store, store);
  const context = secretaryContext();
  const agent = context.agent;
  const current = { ...agent, labels: { "paseo.role": "secretary" }, status: "running" };
  let directory = [current];
  let lookups = 0;
  context.paseo.agents.list = async () => {
    lookups++;
    if (!directory) throw Error("offline");
    return { entries: directory.map(agent => ({ agent })) };
  };
  context.paseo.agents.ref = id => ({ send: async () => effects.push(id) });
  context.paseo.workspaces = { create: async () => effects.push("workspace") };
  const reply = tools.find(t => t.name === "secretary_reply_leader");
  const dispatch = tools.find(t => t.name === dispatchName);
  const relay = { agentId: "user-chosen", workspaceId, message: "relay" };
  const child = { ...agent, id: "child", parentAgentId: agent.id };
  for (const tool of tools) {
    for (const caller of [child, { ...agent, parentAgentId: "parent" }, { ...agent, background: false }]) {
      const result = await tool.execute({}, { ...context, agent: caller });
      assert.equal(result.isError, true, tool.name);
    }
  }
  assert.equal(lookups, 0);
  for (const entries of [
    [current], [], null, [{ ...current, id: "successor" }], [{ ...current, labels: {} }],
    ...[{ internal: true }, { background: false }, { archivedAt: "today" }, { status: "closed" },
      { parentAgentId: "parent" }, { labels: { ...current.labels, "paseo.parent-agent-id": "parent" } },
    ].map(patch => [{ ...current, ...patch }]),
  ]) {
    directory = entries;
    const caller = entries?.[0] === current ? { ...agent, id: "other" } : agent;
    for (const [tool, input] of [[reply, relay], [reply, { ...relay, queue: true }], [dispatch, { projectPath, title }]]) {
      assert.equal((await tool.execute(input, { ...context, agent: caller })).isError, true);
    }
  }
  assert.deepEqual(effects, []);
});

test("dispatch stops if Secretary authority changes during config lookup or workspace creation", async () => {
  const dispatch = createSecretaryAgentTools({}, {}, {}).find(tool => tool.name === dispatchName);
  const input = dispatch.input.parse({ projectPath, title, initialPrompt: "Start" });
  for (const stage of ["config", "workspace"]) {
    for (const failure of ["handoff", "offline"]) {
      const context = secretaryContext();
      const calls = [];
      const list = context.paseo.agents.list;
      context.paseo.agents.list = async options => {
        if (!calls.includes(stage)) return list(options);
        if (failure === "offline") throw Error("directory unavailable");
        return { entries: [{ agent: { id: "next", background: true, labels: { "paseo.role": "secretary" } } }] };
      };
      context.paseo.config = { get: async () => {
        calls.push("config");
        return { config: { defaultProvider: "mock/model" } };
      } };
      context.paseo.workspaces = { create: async () => {
        calls.push("workspace");
        return { id: workspaceId, agents: { create: async () => {
          calls.push("leader");
          return { id: leaderId };
        } } };
      } };
      const result = await dispatch.execute(input, context);
      assert.deepEqual(calls, stage === "config" ? ["config"] : ["config", "workspace"], failure);
      assert.equal(result.isError, true);
      if (stage === "workspace") assert.match(result.text, /workspace-example/);
    }
  }
});
