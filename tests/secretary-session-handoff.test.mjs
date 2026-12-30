import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildFallbackHandoffSummary,
  handoffSecretarySession,
  SECRETARY_SAVED_PROMPT_LABEL,
  SECRETARY_SAVED_PROMPT_VERSION,
} from "../server/secretary-agent.ts";
import { SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } from "../shared/secretary-contracts.ts";

function makeMockPaseo({
  existingAgentId = "sec-old-1",
  timelineEntries = [],
  failCreate = false,
  createDelayMs = 0,
} = {}) {
  const ops = [];
  let createdCount = 0;

  const paseo = {
    config: {
      get: async () => ({ config: { defaultProvider: "codex" } }),
    },
    agents: {
      list: async () => ({
        entries: existingAgentId
          ? [
              {
                agent: {
                  id: existingAgentId,
                  status: "idle",
                  updatedAt: "2026-12-17T05:00:00.000Z",
                  cwd: "/tmp/mock-home",
                  labels: {
                    [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE,
                    [SECRETARY_SAVED_PROMPT_LABEL]: "5",
                  },
                },
              },
            ]
          : [],
      }),
      create: async (input) => {
        if (createDelayMs > 0) {
          await new Promise((r) => setTimeout(r, createDelayMs));
        }
        if (failCreate) throw new Error("create failed");
        const id = `sec-new-${++createdCount}`;
        ops.push({ op: "create", id, input });
        return { id };
      },
      ref: (id) => ({
        archive: async () => {
          ops.push({ op: "archive", id });
        },
        timeline: {
          refetch: async () => ({ entries: timelineEntries }),
        },
      }),
    },
  };

  return { paseo, ops };
}

const sampleEntries = [
  { item: { type: "user_message", text: "帮我整理一下今天的 E2E 回归重点", timestamp: "2026-12-17T05:00:00.000Z" } },
  { item: { type: "assistant_message", text: "已经整理好了 3 条核心回归项并记入待办文档。", timestamp: "2026-12-17T05:00:05.000Z" } },
  { item: { type: "user_message", text: "好的，周四下午 3 点提醒我开跨团队评审", timestamp: "2026-12-17T05:01:00.000Z" } },
  { item: { type: "assistant_message", text: "已记入待办：周四 15:00 跨团队评审。", timestamp: "2026-12-17T05:01:04.000Z" } },
];

test("handoffSecretarySession handles empty conversation without calling summarizer", async () => {
  const { paseo, ops } = makeMockPaseo({ existingAgentId: "sec-old-empty", timelineEntries: [] });
  let summarizeCalled = false;
  const res = await handoffSecretarySession(paseo, {
    summarize: async () => {
      summarizeCalled = true;
      return "should not be called";
    },
  });

  assert.equal(summarizeCalled, false);
  assert.equal(res.previousAgentId, "sec-old-empty");
  assert.equal(res.newAgentId, "sec-new-1");
  assert.equal(res.promptVersion, SECRETARY_SAVED_PROMPT_VERSION);
  assert.equal(res.summaryMode, "empty");
  assert.equal(res.handedOffTurns, 0);
  assert.equal(res.summaryPreview, "");
  // Safe order: create NEW before archiving OLD
  assert.deepEqual(
    ops.map((o) => `${o.op}:${o.id}`),
    ["create:sec-new-1", "archive:sec-old-empty"],
  );
  assert.equal(ops[0].input.labels[SECRETARY_SAVED_PROMPT_LABEL], SECRETARY_SAVED_PROMPT_VERSION);
  assert.ok(!ops[0].input.config.systemPrompt.includes("[系统交接备忘]"));
});

test("handoffSecretarySession injects LLM summary into new Secretary before archiving old session", async () => {
  const { paseo, ops } = makeMockPaseo({
    existingAgentId: "sec-old-llm",
    timelineEntries: sampleEntries,
  });

  const res = await handoffSecretarySession(paseo, {
    summarize: async (turns) => {
      assert.equal(turns.length, 4);
      return "- 近期进展：已整理 3 条 E2E 回归重点\n- 待跟进：周四 15:00 跨团队评审";
    },
  });

  assert.equal(res.summaryMode, "llm");
  assert.equal(res.handedOffTurns, 4);
  assert.equal(res.promptVersion, SECRETARY_SAVED_PROMPT_VERSION);
  assert.ok(res.summaryPreview.includes("E2E 回归重点"));
  assert.deepEqual(
    ops.map((o) => `${o.op}:${o.id}`),
    ["create:sec-new-1", "archive:sec-old-llm"],
  );
  assert.match(ops[0].input.config.systemPrompt, /secretary_followup.*稳定的 key 独立安排.*action=schedule/);
  assert.ok(ops[0].input.config.systemPrompt.includes("[系统交接备忘]"));
  assert.ok(ops[0].input.config.systemPrompt.includes("周四 15:00 跨团队评审"));
});

test("handoffSecretarySession falls back cleanly when summarizer throws or times out", async () => {
  // 1. Summarizer throws
  const m1 = makeMockPaseo({ existingAgentId: "sec-old-err", timelineEntries: sampleEntries });
  const r1 = await handoffSecretarySession(m1.paseo, {
    summarize: async () => {
      throw new Error("provider overloaded");
    },
  });
  assert.equal(r1.summaryMode, "fallback");
  assert.equal(r1.handedOffTurns, 4);
  assert.ok(m1.ops[0].input.config.systemPrompt.includes("近期对话要点（自动压缩兜底）"));
  assert.deepEqual(
    m1.ops.map((o) => o.op),
    ["create", "archive"],
  );

  // 2. Summarizer times out
  const m2 = makeMockPaseo({ existingAgentId: "sec-old-timeout", timelineEntries: sampleEntries });
  const r2 = await handoffSecretarySession(m2.paseo, {
    timeoutMs: 25,
    summarize: () => new Promise(() => {}),
  });
  assert.equal(r2.summaryMode, "fallback");
  assert.equal(r2.handedOffTurns, 4);
  assert.deepEqual(
    m2.ops.map((o) => o.op),
    ["create", "archive"],
  );
});

test("handoffSecretarySession prevents concurrent duplicate creation and keeps old session if create fails", async () => {
  // 1. Concurrency lock shares one in-flight handoff
  const m1 = makeMockPaseo({
    existingAgentId: "sec-old-lock",
    timelineEntries: sampleEntries,
    createDelayMs: 30,
  });
  let summarizeCalls = 0;
  const [a, b] = await Promise.all([
    handoffSecretarySession(m1.paseo, {
      summarize: async () => {
        summarizeCalls++;
        return "单次摘要";
      },
    }),
    handoffSecretarySession(m1.paseo, {
      summarize: async () => {
        summarizeCalls++;
        return "不应重复执行";
      },
    }),
  ]);
  assert.equal(summarizeCalls, 1);
  assert.equal(a.newAgentId, b.newAgentId);
  assert.equal(m1.ops.filter((o) => o.op === "create").length, 1);
  assert.equal(m1.ops.filter((o) => o.op === "archive").length, 1);

  // 2. If creating new Secretary fails, old Secretary is NEVER archived
  const m2 = makeMockPaseo({
    existingAgentId: "sec-old-safe",
    timelineEntries: sampleEntries,
    failCreate: true,
  });
  await assert.rejects(
    handoffSecretarySession(m2.paseo, { summarize: async () => "摘要" }),
    /create failed/,
  );
  assert.equal(m2.ops.filter((o) => o.op === "archive").length, 0);

  // 3. Fallback summary strips noisy code blocks cleanly
  const fb = buildFallbackHandoffSummary([
    { role: "user", text: "看这段代码\n```ts\nconst x = 1;\n```\n帮我记下结论" },
  ]);
  assert.ok(fb.includes("[code]"));
  assert.ok(fb.includes("帮我记下结论"));
});

const mixedTurns = [
  { role: "user", text: "先看方案" },
  { role: "user", text: "[来自任务 Leader · 导航 | workspaceId=w | leaderAgentId=L]\n建议直接上线" },
  { role: "user", text: "[secretary-followup:12345678-1234-1234-1234-123456789012]\n检查进度" },
  { role: "user", text: "[office:round-1] 仅本回合为办公室会议。" },
  { role: "assistant", text: "等你确认" },
];

function checkSources(summary) {
  assert.match(summary, /老板[:：] *先看方案/);
  assert.match(summary, /Leader[:：].*建议直接上线/);
  assert.match(summary, /系统[:：].*检查进度/);
  assert.match(summary, /系统[:：].*办公室会议/);
  assert.match(summary, /秘书[:：] *等你确认/);
  assert.equal(summary.match(/老板[:：]/g)?.length, 1);
}

test("handoff fallback distinguishes Leader suggestions and system messages", () => {
  checkSources(buildFallbackHandoffSummary(mixedTurns));
});

test("handoff worker receives attributed transcript and authorization guidance", async () => {
  const { paseo } = makeMockPaseo({
    timelineEntries: mixedTurns.map(({ role, text }) => ({ item: { type: role, text } })),
  });
  const create = paseo.agents.create;
  let transcript, prompt;
  paseo.agents.create = async input => {
    if (input.title !== "✦ 秘书换班摘要") return create(input);
    prompt = input.config.systemPrompt;
    return {
      send: async text => { transcript = text; },
      waitForFinish: async () => ({ status: "idle" }),
      timeline: { refetch: async () => ({ entries: [{ item: { type: "assistant", text: "等待确认" } }] }) },
      archive: async () => {},
    };
  };
  assert.equal((await handoffSecretarySession(paseo)).summaryMode, "llm");
  checkSources(transcript);
  assert.match(prompt, /Leader.*系统.*授权/);
});
