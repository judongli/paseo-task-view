import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildQuestionResponse, pendingQuestions, questionsByWorkspace, respondToQuestion,
} from "../server/secretary-questions.ts";
import { questionResponseSchema } from "../shared/secretary-questions.ts";

const choice = {
  header: "位置",
  question: "临时文件放在哪里？",
  options: [{ label: "项目目录", description: "仅本项目使用" }, { label: "系统目录" }],
  multiSelect: false,
  allowOther: true,
};
const request = {
  id: "req-1", kind: "question", provider: "claude", name: "AskUserQuestion",
  input: { questions: [choice], context: "preserve server input" },
};
const agent = { id: "leader-1", provider: "claude", pendingPermissions: [request] };
const asyncItem = {
  type: "agentMessage", delivery: "async", id: "item-7",
  questions: [{ title: "部署目标？", options: ["测试", "预发"] }, { title: "备注？" }],
};
const codex = {
  id: "leader-2", provider: "codex", pendingPermissions: [],
  persistence: { metadata: { asyncQuestions: [{ item: asyncItem }] } },
};
const select = (selected = [], other = "") => ({ selected, other });
const withQuestions = (...questions) => pendingQuestions({
  ...agent, pendingPermissions: [{ ...request, input: { questions } }],
})[0];

test("the RPC accepts only scoped selection data and strips raw permission overrides", () => {
  const response = {
    workspaceId: "task", agentId: agent.id, requestId: request.id, version: "v1", answers: [select([1])],
  };
  const unsafe = { ...response, updatedInput: { command: "forged" }, behavior: "allow" };
  assert.deepEqual(questionResponseSchema.parse(unsafe), response);
  for (const field of Object.keys(response)) {
    assert.equal(questionResponseSchema.safeParse({ ...response, [field]: undefined }).success, false);
  }
  for (const answers of [[], [select([0.5])], [select([-1])], [select(["1"])], { 位置: "forged" }]) {
    assert.equal(questionResponseSchema.safeParse({ ...response, answers }).success, false);
  }
});

test("live question permissions expose only form fields and preserve original input on answer", () => {
  const [entry] = pendingQuestions(agent);
  assert.equal(entry.live, true);
  assert.equal(entry.card.agentId, agent.id);
  assert.equal(entry.card.requestId, request.id);
  assert.equal(entry.card.questions[0].options[0].description, "仅本项目使用");
  assert.equal(entry.card.questions[0].allowOther, true);
  assert.equal(entry.card.questions[0].multiSelect, false);
  assert.ok(!JSON.stringify(entry.card).includes(request.input.context));
  assert.deepEqual(buildQuestionResponse(entry, [select([1])]), {
    behavior: "allow",
    updatedInput: { ...request.input, answers: { 位置: "系统目录" } },
  });
  assert.equal(buildQuestionResponse(entry, [select([], "  独立目录  ")]).updatedInput.answers.位置, "独立目录");
  assert.deepEqual(buildQuestionResponse(entry, null), { behavior: "deny", message: "Dismissed by user" });
  assert.equal(request.input.answers, undefined);
});

test("multi-question answers use headers and combine checkbox labels with trimmed custom text", () => {
  const entry = withQuestions(choice, {
    header: "验证", question: "验证哪些平台？", multiSelect: true, isOther: true,
    options: [{ label: "Web" }, { label: "iOS" }, { label: "Android" }],
  });
  assert.equal(entry.card.questions[1].allowOther, true);
  assert.equal(entry.card.questions[1].multiSelect, true);
  assert.deepEqual(buildQuestionResponse(entry, [select([0]), select([0, 2], "  macOS ")]).updatedInput.answers,
    { 位置: "项目目录", 验证: "Web, Android, macOS" });
  assert.throws(() => buildQuestionResponse(entry, [select([0])]));
  assert.throws(() => buildQuestionResponse(entry, [select([0]), select([], "  ")]));
});

test("invalid selections cannot inject labels, select multiple radio options or bypass disabled Other", () => {
  const entry = withQuestions({ ...choice, allowOther: false });
  for (const selection of [select(), select([-1]), select([2]), select([0, 1]), select([], "自定义")]) {
    assert.throws(() => buildQuestionResponse(entry, [selection]));
  }
  assert.throws(() => buildQuestionResponse(withQuestions(choice), [select([], " \n ")]));
});

test("only optional text-only questions use an empty native answer on dismissal", () => {
  const field = { header: "备注", question: "需要备注吗？", options: [], allowEmpty: true };
  const entry = withQuestions(field);
  assert.deepEqual(buildQuestionResponse(entry, null), {
    behavior: "allow", updatedInput: { questions: [field], answers: { 备注: "" } },
  });
  assert.equal(buildQuestionResponse(withQuestions(field, choice), null).behavior, "deny");
});

test("Codex persistence and direct asyncQuestions produce native request IDs and numbered answer headers", () => {
  const [entry] = pendingQuestions(codex);
  assert.equal(entry.live, false);
  assert.equal(entry.card.requestId, "permission-item-7");
  assert.equal(entry.card.agentId, codex.id);
  assert.deepEqual(entry.card.questions.map((q) => q.header), ["Question 1", "Question 2"]);
  assert.deepEqual(entry.card.questions[0].options.map((o) => o.label), ["测试", "预发"]);
  assert.equal(entry.card.questions[0].allowOther, true);
  assert.equal(entry.card.questions[1].options.length, 0);
  assert.deepEqual(buildQuestionResponse(entry, [select([1]), select([], " 仅手动 ")]).updatedInput.answers,
    { "Question 1": "预发", "Question 2": "仅手动" });
  assert.equal(buildQuestionResponse(entry, null).behavior, "deny");
  const direct = pendingQuestions({ ...codex, persistence: null, asyncQuestions: [{ item: asyncItem }] });
  assert.deepEqual(direct.map((q) => q.card), [entry.card]);
});

test("async records resolved by answer or dismissal and invalid records are ignored", () => {
  const records = [
    { item: asyncItem, resolution: ["测试", "通过"] },
    { item: { ...asyncItem, id: "closed" }, resolution: "dismissed" },
    { item: { ...asyncItem, delivery: "sync", id: "sync" } },
    { item: { ...asyncItem, questions: [], id: "empty" } },
    null,
  ];
  assert.deepEqual(pendingQuestions({ ...codex, persistence: { metadata: { asyncQuestions: records } } }), []);
});

test("a matching live Codex request takes priority without changing the form version", () => {
  const [saved] = pendingQuestions(codex);
  const live = {
    id: "permission-item-7", provider: "codex", kind: "question", name: "request_user_input_async",
    input: { questions: asyncItem.questions.map(({ title, options }, i) => ({
      id: String(i), header: `Question ${i + 1}`, question: title,
      options: (options ?? []).map((label) => ({ label })), isOther: true,
    })) },
  };
  const entries = pendingQuestions({ ...codex, pendingPermissions: [live] });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].live, true);
  assert.ok(saved.card.version);
  assert.equal(entries[0].card.version, saved.card.version);
  const changed = withQuestions({ ...choice, options: [...choice.options].reverse() });
  assert.notEqual(changed.card.version, withQuestions(choice).card.version);
});

test("tool approvals and malformed question permissions never become answerable cards", () => {
  const invalid = [
    { ...request, kind: "tool" },
    { ...request, kind: "plan" },
    { ...request, input: { questions: [] } },
    { ...request, input: { questions: [{ ...choice, options: [{ description: "missing label" }] }] } },
  ];
  for (const permission of invalid) {
    assert.deepEqual(pendingQuestions({ ...agent, pendingPermissions: [permission] }), []);
  }
});

test("all top-level Leaders with questions stay visible, excluding children, background and archived agents", () => {
  const root = { ...agent, workspaceId: "task" };
  const cards = questionsByWorkspace([
    root, { ...codex, workspaceId: "task" },
    { ...root, id: "child", labels: { "paseo.parent-agent-id": root.id } },
    { ...root, id: "archived", archivedAt: "2026-12-01T00:00:00Z" },
    { ...root, id: "background", background: true },
    { ...root, id: "internal", internal: true },
  ]);
  assert.deepEqual(cards.get("task").map((card) => card.agentId), [agent.id, codex.id]);
});

// No daemon is needed. The fake returns a fresh snapshot on each read and captures only test replies.
function harness(snapshot, restored = snapshot) {
  const calls = [];
  const handle = {
    refresh: async () => ({ agent: { workspaceId: "task", ...snapshot } }),
    commands: async () => { calls.push("commands"); snapshot = restored; },
  };
  const connect = async () => ({
    paseo: {
      agents: { ref: () => handle },
      workspaces: { ref: () => ({ refresh: async () => ({ id: "task" }) }) },
    },
    respondToPermissionAndWait: async (...args) => { calls.push(args); },
    close: async () => { calls.push("close"); },
  });
  const { agentId, requestId, version } = pendingQuestions(snapshot)[0].card;
  return { connect, calls, payload: { agentId, requestId, version, workspaceId: "task", answers: [select([0])] } };
}

test("RPC rechecks agent, workspace, request and version before responding, and locks duplicate submissions", async () => {
  for (const field of ["workspaceId", "agentId", "requestId", "version"]) {
    const { connect, calls, payload } = harness(agent);
    await assert.rejects(respondToQuestion({ ...payload, [field]: "stale" }, connect));
    assert.deepEqual(calls, ["close"]);
  }
  const { connect, calls, payload } = harness(agent);
  const pending = respondToQuestion(payload, connect);
  await assert.rejects(respondToQuestion(payload, connect));
  assert.deepEqual(await pending, { ok: true });
  assert.deepEqual(calls, [
    [agent.id, request.id, { behavior: "allow", updatedInput: { ...request.input, answers: { 位置: "项目目录" } } }],
    "close",
  ]);
});

test("cold questions must match a restored live permission before dismissal", async () => {
  const missing = harness(codex);
  await assert.rejects(respondToQuestion({ ...missing.payload, answers: null }, missing.connect));
  assert.deepEqual(missing.calls, ["commands", "close"]);
  const { card, input } = pendingQuestions(codex)[0];
  const restored = {
    ...codex,
    pendingPermissions: [{ id: card.requestId, kind: "question", name: "request_user_input_async", input }],
  };
  const { connect, calls, payload } = harness(codex, restored);
  await respondToQuestion({ ...payload, answers: null }, connect);
  assert.deepEqual(calls, [
    "commands", [codex.id, card.requestId, { behavior: "deny", message: "Dismissed by user" }], "close",
  ]);
});

test("optional choice with free text can omit its answer without inventing a label", () => {
  const entry = withQuestions({ ...choice, allowEmpty: true });
  assert.deepEqual(buildQuestionResponse(entry, [select()]).updatedInput.answers, {});
});

test("registered inbox keeps a read, running question without text until the live form resolves", async (t) => {
  // The plugin entry migrates existing agenda files. Keep all stores in a disposable home.
  const { spawnSync } = await import("node:child_process");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = await mkdtemp(join(tmpdir(), "secretary-questions-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, ["-"], {
    cwd: new URL("../", import.meta.url),
    env: { ...process.env, HOME: home, USERPROFILE: home },
    encoding: "utf8", timeout: 15000,
    input: `
      import assert from "node:assert/strict";
      import contribute from "./index.server.ts";
      import { listSecretaryInboxRpc, markInboxReadRpc } from "./shared/secretary-contracts.ts";
      const handlers = new Map();
      const cleanup = contribute({
        handle: (contract, handler) => handlers.set(contract, handler),
        addHook: () => () => {},
      });
      const leader = { ...${JSON.stringify(agent)}, status: "running", workspaceId: "task" };
      const paseo = {
        workspaces: { list: async () => ({ entries: [{ id: "task", projectDisplayName: "Test", status: "running" }] }) },
        agents: {
          list: async () => ({ entries: [{ agent: leader }] }),
          ref: () => ({ timeline: { refetch: async () => ({ entries: [] }) } }),
        },
      };
      const inbox = async () => listSecretaryInboxRpc.output.parse(await handlers.get(listSecretaryInboxRpc)({}, { paseo }));
      try {
        await handlers.get(markInboxReadRpc)({ workspaceId: "task", read: true }, { paseo });
        const { items } = await inbox();
        assert.equal(items.length, 1);
        assert.equal(items[0].unread, false);
        assert.equal(items[0].lastLeaderMessage, null);
        assert.equal(items[0].kind, "needs_input");
        assert.equal(items[0].questionCards[0].requestId, "req-1");
        leader.pendingPermissions = [];
        assert.equal((await inbox()).items.length, 0);
      } finally {
        await cleanup();
      }
    `,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
