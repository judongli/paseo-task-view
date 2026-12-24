import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  buildJevRoutePayload,
  buildOpenAIChatRoutePayload,
  computeMessageSimilarity,
  DEFAULT_FEEDBACK_WINDOW_MS,
  DEFAULT_MARGIN_THRESHOLD,
  DEFAULT_THRESHOLD,
  extractReadableGenUiText,
  formatLeaderSnippet,
  isOpenAIChatCompletionsEndpoint,
  JevPolicyRouter,
  parseOpenAIRouteResponse,
  pickCandidateSnippet,
  SNIPPET_HEAD_LIMIT,
  SNIPPET_TAIL_LIMIT,
} from "../server/jev-router.ts";

const makeCandidate = (overrides = {}) => ({
  workspaceId: "ws-1",
  agentId: "ag-1",
  workspaceTitle: "Webhook 重试机制优化",
  goalTitle: "修复回调丢单",
  branch: "fix/webhook-retry",
  kind: "reply",
  unread: true,
  lastUserMessage: "昨晚回调失败率怎么突然飙升了",
  snippet: "已排查完日志，请问选方案 A 还是方案 B？",
  ...overrides,
});

test("pickCandidateSnippet prioritizes lastLeaderMessage over stale reportSummary", () => {
  assert.equal(
    pickCandidateSnippet({
      lastLeaderMessage: "新对话：staging 回调 403，是否加白名单？",
      reportSummary: "旧报告：已完成登录页视觉重构",
      goalTitle: "账号中心改版",
      workspaceTitle: "账号中心",
    }),
    "新对话：staging 回调 403，是否加白名单？",
  );

  // Whitespace-only lastLeaderMessage falls back to reportSummary -> goalTitle -> workspaceTitle
  assert.equal(
    pickCandidateSnippet({
      lastLeaderMessage: "   \n  ",
      reportSummary: "已完成登录页视觉重构",
      goalTitle: "账号中心改版",
      workspaceTitle: "账号中心",
    }),
    "已完成登录页视觉重构",
  );

  assert.equal(
    pickCandidateSnippet({
      lastLeaderMessage: null,
      reportSummary: null,
      goalTitle: "账号中心改版",
      workspaceTitle: "账号中心",
    }),
    "账号中心改版",
  );

  assert.equal(
    pickCandidateSnippet({
      lastLeaderMessage: null,
      reportSummary: "",
      goalTitle: null,
      workspaceTitle: "账号中心",
    }),
    "账号中心",
  );
});

test("formatLeaderSnippet preserves head + tail and strips fenced code blocks", () => {
  const headText = "【开头结论】已完成网关超时分析，以下是主要排查细节。";
  const middleFiller = "中间排查日志详情与堆栈说明。".repeat(60);
  const codeBlock = "\n```ts\nexport async function retry() { return true; }\n```\n";
  const tailQuestion = "最后确认一下：你是选方案 A（扩连接池）还是方案 B（异步延时队列+30秒超时）？";
  const raw = `${headText}\n${middleFiller}${codeBlock}\n${tailQuestion}`;

  const formatted = formatLeaderSnippet(raw);
  assert.ok(formatted.includes("\n...\n"), "long snippet should join head and tail with ellipsis");
  assert.ok(formatted.startsWith("【开头结论】"), "head context should be preserved");
  assert.ok(formatted.endsWith(tailQuestion), "trailing question must not be truncated");
  assert.ok(!formatted.includes("export async function retry"), "fenced code block should be stripped");

  const [headPart, tailPart] = formatted.split("\n...\n");
  assert.ok(headPart.length <= SNIPPET_HEAD_LIMIT);
  assert.ok(tailPart.length <= SNIPPET_TAIL_LIMIT);
});

test("formatLeaderSnippet keeps short replies intact without ellipsis", () => {
  const short = "已修复完成，单测全绿。\n\n请问现在直接提 PR 吗？";
  const formatted = formatLeaderSnippet(short);
  assert.equal(formatted, "已修复完成，单测全绿。\n请问现在直接提 PR 吗？");
  assert.ok(!formatted.includes("\n...\n"));
});

test("buildJevRoutePayload includes two-sided context and removes intimidating wording", () => {
  const payload = buildJevRoutePayload(
    "那就改成每分钟 120 次吧",
    [
      makeCandidate({
        workspaceTitle: "API 网关配置调整",
        lastUserMessage: "查一下现在单 IP 限流阈值默认是多少",
        snippet: "目前默认是每分钟 600 次，改 YAML 即可生效。",
      }),
      makeCandidate({
        workspaceId: "ws-2",
        agentId: "ag-2",
        workspaceTitle: "定时任务调度器",
        lastUserMessage: null,
        snippet: "旧的 5 位 cron 完全兼容。",
      }),
    ],
    "jev-latest",
  );

  assert.equal(payload.model, "jev-latest");
  assert.ok(payload.state.includes("User's previous message: 查一下现在单 IP 限流阈值默认是多少"));
  assert.ok(payload.state.includes("Leader's latest reply: 目前默认是每分钟 600 次，改 YAML 即可生效。"));
  assert.ok(!payload.state.includes("User's previous message: null"));

  const instructions = payload.questions.route.instructions;
  const secretaryCriteria = payload.questions.route.criteria.secretary;
  for (const forbidden of ["100% obvious", "unmistakably", "ANY ambiguity"]) {
    assert.ok(!instructions.includes(forbidden), `instructions should not include "${forbidden}"`);
    assert.ok(!secretaryCriteria.includes(forbidden), `secretary criteria should not include "${forbidden}"`);
  }
});

test("JevPolicyRouter enforces dual-gate thresholds and handles errors with mocked fetch", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "jev-router-test-"));
  const cfgPath = path.join(tmpDir, "jev-config.json");
  await writeFile(
    cfgPath,
    JSON.stringify({
      apiKey: "test-mock-key",
      endpoint: "https://mock.typesafe.local/v1/systemone",
      model: "jev-latest",
      confidenceThreshold: DEFAULT_THRESHOLD,
    }),
    "utf8",
  );

  const originalFetch = globalThis.fetch;
  let capturedBody = null;
  let nextResponse = null;

  globalThis.fetch = async (_url, init) => {
    capturedBody = JSON.parse(String(init?.body ?? "{}"));
    return nextResponse;
  };

  try {
    const router = new JevPolicyRouter(cfgPath);
    const cands = [makeCandidate()];

    // 1. Both prob and margin pass dual-gate -> route to leader
    nextResponse = new Response(
      JSON.stringify({
        answers: {
          route: {
            choice: "leader_0",
            confidence: DEFAULT_MARGIN_THRESHOLD,
            probabilities: { leader_0: DEFAULT_THRESHOLD, secretary: 1 - DEFAULT_THRESHOLD },
          },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
    const okDecision = await router.routeMessage("选方案 B", cands);
    assert.equal(okDecision.target, "leader");
    assert.equal(okDecision.workspaceId, "ws-1");
    assert.equal(okDecision.via, "jev");
    assert.ok(capturedBody.state.includes("User's previous message:"));

    // 2. High prob but margin below DEFAULT_MARGIN_THRESHOLD -> dual-gate falls back to secretary
    nextResponse = new Response(
      JSON.stringify({
        answers: {
          route: {
            choice: "leader_0",
            confidence: DEFAULT_MARGIN_THRESHOLD - 0.05,
            probabilities: { leader_0: 0.92, secretary: 0.08 },
          },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
    const lowMarginDecision = await router.routeMessage("好的", cands);
    assert.equal(lowMarginDecision.target, "secretary");
    assert.equal(lowMarginDecision.via, "jev");

    // 3. High margin but prob below threshold -> falls back to secretary
    nextResponse = new Response(
      JSON.stringify({
        answers: {
          route: {
            choice: "leader_0",
            confidence: 0.95,
            probabilities: { leader_0: DEFAULT_THRESHOLD - 0.05, secretary: 0.17 },
          },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
    const lowProbDecision = await router.routeMessage("好的", cands);
    assert.equal(lowProbDecision.target, "secretary");
    assert.equal(lowProbDecision.via, "jev");

    // 4. HTTP error -> safe fallback to secretary with parsed error
    nextResponse = new Response(
      JSON.stringify({ detail: { message: "Cannot authenticate with the server." } }),
      { status: 401, headers: { "Content-Type": "application/json" } },
    );
    const errDecision = await router.routeMessage("选方案 B", cands);
    assert.equal(errDecision.target, "secretary");
    assert.equal(errDecision.via, "fallback");
    assert.ok(errDecision.error?.includes("HTTP 401"));

    // 5. Empty candidates -> immediate fallback without calling fetch
    capturedBody = null;
    const emptyDecision = await router.routeMessage("记个待办", []);
    assert.equal(emptyDecision.target, "secretary");
    assert.equal(emptyDecision.via, "fallback");
    assert.equal(capturedBody, null);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("isOpenAIChatCompletionsEndpoint detects OpenAI chat completions URLs accurately", () => {
  assert.equal(isOpenAIChatCompletionsEndpoint("https://api.example.com/v1/chat/completions"), true);
  assert.equal(isOpenAIChatCompletionsEndpoint("https://api.example.com/v1/chat/completions/"), true);
  assert.equal(isOpenAIChatCompletionsEndpoint("https://api.example.com/V1/CHAT/COMPLETIONS?foo=bar"), true);
  assert.equal(isOpenAIChatCompletionsEndpoint("https://api.typesafe.ai/v1/systemone"), false);
  assert.equal(isOpenAIChatCompletionsEndpoint("https://api.example.com/v1/completions"), false);
  assert.equal(isOpenAIChatCompletionsEndpoint(""), false);
});

test("parseOpenAIRouteResponse handles raw JSON, fenced JSON, and invalid outputs safely", () => {
  const valid = ["leader_0", "leader_1", "secretary"];
  assert.deepEqual(
    parseOpenAIRouteResponse('{"choice":"leader_0","confidence":0.93}', valid),
    { choice: "leader_0", confidence: 0.93 },
  );
  assert.deepEqual(
    parseOpenAIRouteResponse('```json\n{"choice": "secretary", "confidence": 0.99}\n```', valid),
    { choice: "secretary", confidence: 0.99 },
  );
  assert.deepEqual(
    parseOpenAIRouteResponse('Result: {"choice":"leader_1","confidence":1.4}', valid),
    { choice: "leader_1", confidence: 1 },
  );
  // Unknown choice -> null
  assert.equal(parseOpenAIRouteResponse('{"choice":"leader_9","confidence":0.95}', valid), null);
  // Malformed -> null
  assert.equal(parseOpenAIRouteResponse("not json at all", valid), null);
});

test("JevPolicyRouter supports OpenAI-compatible /v1/chat/completions protocol with mocked fetch", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "jev-router-openai-test-"));
  const cfgPath = path.join(tmpDir, "jev-config.json");
  await writeFile(
    cfgPath,
    JSON.stringify({
      apiKey: "test-mock-key",
      endpoint: "https://mock.openai-compat.local/v1/chat/completions",
      model: "jev",
      confidenceThreshold: DEFAULT_THRESHOLD,
    }),
    "utf8",
  );

  const originalFetch = globalThis.fetch;
  let capturedBody = null;
  let nextResponse = null;

  globalThis.fetch = async (_url, init) => {
    capturedBody = JSON.parse(String(init?.body ?? "{}"));
    return nextResponse;
  };

  try {
    const router = new JevPolicyRouter(cfgPath);
    const cands = [makeCandidate()];

    // Verify payload builder reuses two-sided context
    const built = buildOpenAIChatRoutePayload("选方案 B", cands, "jev");
    assert.equal(built.model, "jev");
    assert.equal(built.temperature, 0);
    assert.ok(built.messages[1].content.includes("User's previous message:"));

    // 1. Fenced JSON response above threshold -> route to leader
    nextResponse = new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: '```json\n{"choice":"leader_0","confidence":0.95}\n```',
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
    const okDecision = await router.routeMessage("选方案 B", cands);
    assert.equal(okDecision.target, "leader");
    assert.equal(okDecision.workspaceId, "ws-1");
    assert.equal(okDecision.confidence, 0.95);
    assert.equal(okDecision.via, "jev");
    assert.equal(capturedBody.model, "jev");
    assert.equal(capturedBody.temperature, 0);
    assert.ok(Array.isArray(capturedBody.messages));

    // 2. Confidence below threshold -> safe fallback to secretary (via: "jev")
    nextResponse = new Response(
      JSON.stringify({
        choices: [{ message: { content: '{"choice":"leader_0","confidence":0.72}' } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
    const lowConfDecision = await router.routeMessage("好的", cands);
    assert.equal(lowConfDecision.target, "secretary");
    assert.equal(lowConfDecision.via, "jev");

    // 3. Invalid JSON response -> safe fallback to secretary (via: "fallback")
    nextResponse = new Response(
      JSON.stringify({
        choices: [{ message: { content: "sorry I cannot decide" } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
    const badJsonDecision = await router.routeMessage("选方案 B", cands);
    assert.equal(badJsonDecision.target, "secretary");
    assert.equal(badJsonDecision.via, "fallback");
    assert.ok(badJsonDecision.error?.includes("Invalid JSON"));

    // 4. HTTP 404 error -> safe fallback to secretary
    nextResponse = new Response(
      JSON.stringify({ error: { code: 4040001, message: "找不到资源" } }),
      { status: 404, headers: { "Content-Type": "application/json" } },
    );
    const errDecision = await router.routeMessage("选方案 B", cands);
    assert.equal(errDecision.target, "secretary");
    assert.equal(errDecision.via, "fallback");
    assert.ok(errDecision.error?.includes("HTTP 404"));
  } finally {
    globalThis.fetch = originalFetch;
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("routeMessage writes JSONL decision logs for all SystemOne, OpenAI, and fallback outcomes without leaking secrets", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "jev-router-log-test-"));
  const sysCfgPath = path.join(tmpDir, "sys-config.json");
  const openaiCfgPath = path.join(tmpDir, "openai-config.json");
  const uncfgPath = path.join(tmpDir, "missing-config.json");
  const logPath = path.join(tmpDir, "jev-route-logs.jsonl");
  const secretKey = "sk-test-secret-never-log-1234567890";
  const secretDomain = "mock.secret-gateway.invalid";

  await writeFile(
    sysCfgPath,
    JSON.stringify({
      apiKey: secretKey,
      endpoint: `https://${secretDomain}/v1/systemone`,
      model: "jev-latest",
      confidenceThreshold: DEFAULT_THRESHOLD,
    }),
    "utf8",
  );
  await writeFile(
    openaiCfgPath,
    JSON.stringify({
      apiKey: secretKey,
      endpoint: `https://${secretDomain}/v1/chat/completions`,
      model: "jev",
      confidenceThreshold: DEFAULT_THRESHOLD,
    }),
    "utf8",
  );

  const originalFetch = globalThis.fetch;
  let nextAction = null;
  globalThis.fetch = async () => nextAction();

  try {
    const sysRouter = new JevPolicyRouter(sysCfgPath, logPath);
    const openaiRouter = new JevPolicyRouter(openaiCfgPath, { logPath });
    const uncfgRouter = new JevPolicyRouter(uncfgPath, { logPath });
    const cands = [makeCandidate()];

    // 0. Empty candidates must NOT write any log file
    await sysRouter.routeMessage("空候选消息", []);
    await assert.rejects(stat(logPath));
    assert.deepEqual(await sysRouter.readRecentRouteLogs(), []);

    // 1. SystemOne matched
    nextAction = () =>
      new Response(
        JSON.stringify({
          answers: {
            route: {
              choice: "leader_0",
              confidence: 0.99,
              probabilities: { leader_0: 0.995, secretary: 0.005 },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    await sysRouter.routeMessage("选方案 B", cands);

    // 2. SystemOne model_chose_secretary
    nextAction = () =>
      new Response(
        JSON.stringify({
          answers: {
            route: {
              choice: "secretary",
              confidence: 0.98,
              probabilities: { leader_0: 0.01, secretary: 0.99 },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    await sysRouter.routeMessage("记个待办", cands);

    // 3. SystemOne below_threshold
    nextAction = () =>
      new Response(
        JSON.stringify({
          answers: {
            route: {
              choice: "leader_0",
              confidence: 0.9,
              probabilities: { leader_0: 0.75, secretary: 0.25 },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    await sysRouter.routeMessage("低概率测试", cands);

    // 4. SystemOne below_margin
    nextAction = () =>
      new Response(
        JSON.stringify({
          answers: {
            route: {
              choice: "leader_0",
              confidence: 0.55,
              probabilities: { leader_0: 0.91, secretary: 0.09 },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    await sysRouter.routeMessage("低margin测试", cands);

    // 5. SystemOne http_error
    nextAction = () =>
      new Response(JSON.stringify({ error: { message: "gateway error" } }), { status: 502 });
    await sysRouter.routeMessage("HTTP错误测试", cands);

    // 6. SystemOne timeout_or_network (throws error containing secret URL + key -> must be redacted)
    nextAction = () => {
      throw new Error(`fetch failed for https://${secretDomain}/v1/systemone with Bearer ${secretKey}`);
    };
    await sysRouter.routeMessage("网络异常测试", cands);

    // 7. OpenAI matched
    nextAction = () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"choice":"leader_0","confidence":0.94}' } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    await openaiRouter.routeMessage("OpenAI命中测试", cands);

    // 8. OpenAI parse_error
    nextAction = () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: "not-json" } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    await openaiRouter.routeMessage("OpenAI解析失败测试", cands);

    // 9. Unconfigured fallback
    await uncfgRouter.routeMessage("未配置测试", cands);

    // Verify raw log file has zero leaked key or endpoint domain
    const rawLog = await readFile(logPath, "utf8");
    assert.ok(!rawLog.includes(secretKey), "log file must never contain API key");
    assert.ok(!rawLog.includes(secretDomain), "log file must never contain endpoint domain");

    // Verify readRecentRouteLogs returns newest-first and skips corrupted lines
    await appendFile(logPath, "{corrupted-json-line\n", "utf8");
    const recent = await sysRouter.readRecentRouteLogs(20);
    assert.equal(recent.length, 9);
    const reasonsNewestFirst = recent.map((e) => e.decision.reason);
    assert.deepEqual(reasonsNewestFirst, [
      "unconfigured",
      "parse_error",
      "matched",
      "timeout_or_network",
      "http_error",
      "below_margin",
      "below_threshold",
      "model_chose_secretary",
      "matched",
    ]);

    // Check SystemOne matched entry structure in detail
    const sysMatched = recent[8];
    assert.equal(sysMatched.protocol, "systemone");
    assert.equal(sysMatched.model, "jev-latest");
    assert.equal(sysMatched.rawChoice, "leader_0");
    assert.equal(sysMatched.prob, 0.995);
    assert.equal(sysMatched.margin, 0.99);
    assert.deepEqual(sysMatched.probabilities, { leader_0: 0.995, secretary: 0.005 });
    assert.equal(sysMatched.decision.target, "leader");
    assert.equal(sysMatched.decision.workspaceId, "ws-1");
    assert.equal(sysMatched.candidates[0].key, "leader_0");

    // Check limit slicing on readRecentRouteLogs
    const top2 = await sysRouter.readRecentRouteLogs(2);
    assert.equal(top2.length, 2);
    assert.equal(top2[0].decision.reason, "unconfigured");
    assert.equal(top2[1].decision.reason, "parse_error");
  } finally {
    globalThis.fetch = originalFetch;
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("routeMessage rotates log file at maxLogBytes and never throws when logPath is unwritable", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "jev-router-rotate-test-"));
  const cfgPath = path.join(tmpDir, "jev-config.json");
  const logPath = path.join(tmpDir, "jev-route-logs.jsonl");
  const unwritableLogPath = path.join(tmpDir, "dir-as-file");
  await mkdir(unwritableLogPath, { recursive: true });
  await writeFile(
    cfgPath,
    JSON.stringify({
      apiKey: "test-mock-key",
      endpoint: "https://mock.typesafe.local/v1/systemone",
      model: "jev-latest",
      confidenceThreshold: DEFAULT_THRESHOLD,
    }),
    "utf8",
  );

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        answers: {
          route: {
            choice: "leader_0",
            confidence: 0.99,
            probabilities: { leader_0: 0.995, secretary: 0.005 },
          },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );

  try {
    // Tiny maxLogBytes triggers rotation on second write
    const router = new JevPolicyRouter(cfgPath, { logPath, maxLogBytes: 120 });
    const cands = [makeCandidate()];
    await router.routeMessage("第一条消息", cands);
    await router.routeMessage("第二条消息", cands);

    const backupStat = await stat(`${logPath}.1`);
    assert.ok(backupStat.size > 0, "rotated .1 backup should exist and be non-empty");
    const activeEntries = await router.readRecentRouteLogs(10);
    assert.equal(activeEntries.length, 1);
    assert.equal(activeEntries[0].message, "第二条消息");

    // Unwritable logPath (a directory) must not throw or break routing
    const badLogRouter = new JevPolicyRouter(cfgPath, { logPath: unwritableLogPath });
    const res = await badLogRouter.routeMessage("日志路径不可写测试", cands);
    assert.equal(res.target, "leader");
    assert.equal(res.workspaceId, "ws-1");
  } finally {
    globalThis.fetch = originalFetch;
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("index.server.ts no longer routes through Jev at runtime", async () => {
  const src = await readFile(path.resolve("index.server.ts"), "utf8");
  assert.ok(!src.includes("JevPolicyRouter") && !src.includes("jevRouter"));
  const rpcIdx = src.indexOf("server.handle(sendSecretaryMessageRpc");
  assert.ok(rpcIdx > 0);
  const block = src.slice(rpcIdx, src.indexOf("server.handle(getSecretaryModelCatalogRpc"));
  assert.ok(block.includes("explicitTarget && !forceSecretary"));
  assert.ok(!block.includes("routeMessage"));
});

test("extractReadableGenUiText preserves human-readable Gen-UI card content and strips syntax/style noise", () => {
  const genUiBlock = `
Card("Win7 根治方案与风险对比", [
  Callout("核心根治方案：移除 VxKex 依赖，改为静态编译 Node 18 兼容层并内置 polyfill。", tone: "info"),
  Row([
    Metric("改动文件", "3", unit: "个", tone: "good"),
    Metric("回归风险", "低", tone: "good")
  ]),
  Table(["方案", "说明", "链接"], [
    ["方案 A：根治方案（静态 polyfill）", "彻底解决 Win7 启动崩溃", "https://example.com/rfc"],
    ["方案 B：继续依赖 VxKex", "需用户手工安装驱动", "git-branch"]
  ]),
  Row([
    Button("采用根治方案", Send("采用方案 A，直接开始实现根治方案"), tone: "good", icon: "check"),
    Button("再聊聊细节", Send("再详细说说 polyfill 的边界"), tone: "neutral")
  ]),
  Logs(Load("$BB_THREAD_STORAGE/build.log"), "npm run build", 2)
])`;

  const extracted = extractReadableGenUiText(genUiBlock);
  assert.ok(extracted.includes("Win7 根治方案与风险对比"));
  assert.ok(extracted.includes("核心根治方案：移除 VxKex 依赖"));
  assert.ok(extracted.includes("方案 A：根治方案（静态 polyfill）"));
  assert.ok(extracted.includes("采用根治方案"));
  assert.ok(extracted.includes("再聊聊细节"));

  // Syntax shells, style props, URLs, icon slugs, Send/Load args must be excluded
  for (const noise of [
    "Card(",
    "Callout(",
    "tone:",
    "unit:",
    "https://example.com/rfc",
    "git-branch",
    "$BB_THREAD_STORAGE/build.log",
    "采用方案 A，直接开始实现根治方案",
  ]) {
    assert.ok(!extracted.includes(noise), `extracted Gen-UI text should strip "${noise}"`);
  }

  // Empty/noise-only Gen-UI block returns empty string so formatLeaderSnippet falls back to [ui]
  assert.equal(extractReadableGenUiText('Row([Badge("good", tone: "info")])'), "");
  assert.equal(formatLeaderSnippet('```ui\nRow([Badge("good", tone: "info")])\n```'), "[ui]");
  assert.equal(formatLeaderSnippet('```app\n<div>demo</div>\n```'), "[app]");
});

test("formatLeaderSnippet & buildJevRoutePayload preserve Win7 根治方案 written inside ```ui card (regression)", () => {
  const win7Reply = [
    "已梳理完毕，以下是详细对比：",
    "```ui",
    'Card("Win7 兼容根治方案", [',
    '  Callout("根治方案：去除 VxKex 壳依赖，改用静态 polyfill 补齐 Win7 缺失的系统调用，从源头避免崩溃。", tone: "info"),',
    '  Button("确认采用根治方案", Send("好的，按根治方案执行"), tone: "good")',
    "])",
    "```",
  ].join("\n");

  const jevCapsuleReply = "已完成 Jev 路由胶囊交互优化，点击「改发给秘书」即可一键纠偏。";

  const formattedWin7 = formatLeaderSnippet(win7Reply);
  assert.ok(formattedWin7.includes("根治方案"), "must keep 根治方案 from ```ui card");
  assert.ok(!formattedWin7.includes("[ui]"), "should not collapse readable ```ui card into [ui]");

  const payload = buildJevRoutePayload(
    "没听懂。重新讲一下你的根治方案",
    [
      makeCandidate({
        workspaceId: "ws-win7",
        agentId: "ag-win7",
        workspaceTitle: "Win7 插件兼容改造",
        goalTitle: "解决 Win7 启动崩溃",
        snippet: win7Reply,
      }),
      makeCandidate({
        workspaceId: "ws-jev",
        agentId: "ag-jev",
        workspaceTitle: "秘书体验优化",
        goalTitle: "Jev 路由胶囊优化",
        snippet: jevCapsuleReply,
      }),
    ],
    "jev-latest",
  );

  assert.ok(payload.state.includes("Win7 兼容根治方案"));
  assert.ok(payload.state.includes("根治方案：去除 VxKex 壳依赖"));
});

test("JevPolicyRouter records misrouted_to_leader, missed_to_secretary, and wrong_leader feedback accurately", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "jev-router-feedback-test-"));
  const cfgPath = path.join(tmpDir, "jev-config.json");
  const logPath = path.join(tmpDir, "jev-route-logs.jsonl");
  const secretKey = "sk-feedback-secret-9988776655";
  const secretDomain = "secret-feedback.invalid";

  await writeFile(
    cfgPath,
    JSON.stringify({
      apiKey: secretKey,
      endpoint: `https://${secretDomain}/v1/systemone`,
      model: "jev-latest",
      confidenceThreshold: DEFAULT_THRESHOLD,
    }),
    "utf8",
  );

  const originalFetch = globalThis.fetch;
  let nextResponse = null;
  globalThis.fetch = async () => nextResponse;

  try {
    const router = new JevPolicyRouter(cfgPath, { logPath, feedbackWindowMs: DEFAULT_FEEDBACK_WINDOW_MS });
    const candA = makeCandidate({
      workspaceId: "ws-a",
      agentId: "ag-a",
      workspaceTitle: "Win7 兼容改造",
    });
    const candB = makeCandidate({
      workspaceId: "ws-b",
      agentId: "ag-b",
      workspaceTitle: "秘书体验优化",
    });
    const cands = [candA, candB];

    // 1) misrouted_to_leader: Jev routes to Leader A, user clicks "改发给秘书"
    nextResponse = new Response(
      JSON.stringify({
        answers: {
          route: {
            choice: "leader_0",
            confidence: 0.96,
            probabilities: { leader_0: 0.97, leader_1: 0.01, secretary: 0.02 },
          },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
    await router.routeMessage("帮我记个待办：明天下午三点开评审会", cands);
    const fb1 = await router.recordFeedback({
      message: "帮我记个待办：明天下午三点开评审会",
      correctedTarget: { target: "secretary", workspaceId: null, workspaceTitle: null },
    });
    assert.ok(fb1);
    assert.equal(fb1.recordType, "feedback");
    assert.equal(fb1.feedbackKind, "misrouted_to_leader");
    assert.ok(fb1.routeLogId);
    assert.equal(fb1.originalTarget.target, "leader");
    assert.equal(fb1.originalTarget.workspaceId, "ws-a");
    assert.equal(fb1.correctedTarget.target, "secretary");
    assert.ok(typeof fb1.delayMs === "number" && fb1.delayMs >= 0);

    // 2) missed_to_secretary: Jev routes to Secretary, user resends with slightly edited high-similarity text to Leader B
    nextResponse = new Response(
      JSON.stringify({
        answers: {
          route: {
            choice: "secretary",
            confidence: 0.92,
            probabilities: { leader_0: 0.03, leader_1: 0.04, secretary: 0.93 },
          },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
    await router.routeMessage("把右上角历史胶囊的删除线样式再调浅一点", cands);
    const sim = computeMessageSimilarity(
      "把右上角历史胶囊的删除线样式再调浅一点",
      "把右上角历史胶囊删除线样式调浅一点吧！",
    );
    assert.ok(sim >= 0.65, `expected similarity >= 0.65, got ${sim}`);
    const fb2 = await router.recordFeedback({
      message: "把右上角历史胶囊删除线样式调浅一点吧！",
      correctedTarget: { target: "leader", workspaceId: "ws-b", workspaceTitle: "秘书体验优化" },
    });
    assert.ok(fb2);
    assert.equal(fb2.feedbackKind, "missed_to_secretary");
    assert.equal(fb2.originalTarget.target, "secretary");
    assert.equal(fb2.correctedTarget.workspaceId, "ws-b");

    // 3) wrong_leader: Jev routes to Leader B, user manually @mentions Leader A with same/similar message
    nextResponse = new Response(
      JSON.stringify({
        answers: {
          route: {
            choice: "leader_1",
            confidence: 0.95,
            probabilities: { leader_0: 0.02, leader_1: 0.96, secretary: 0.02 },
          },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
    await router.routeMessage("没听懂。重新讲一下你的根治方案", cands);

    // 3a) Resending to the SAME Leader (ws-b) must NOT be tagged as wrong_leader
    const sameLeaderFb = await router.recordFeedback({
      message: "没听懂。重新讲一下你的根治方案",
      correctedTarget: { target: "leader", workspaceId: "ws-b", workspaceTitle: "秘书体验优化" },
    });
    assert.equal(sameLeaderFb, null, "resending to the same leader must not create wrong_leader feedback");

    // 3b) Resending to a DIFFERENT Leader (ws-a) -> wrong_leader
    const fb3 = await router.recordFeedback({
      message: "没听懂，重新讲一下你的根治方案",
      correctedTarget: { target: "leader", workspaceId: "ws-a", workspaceTitle: "Win7 兼容改造" },
    });
    assert.ok(fb3);
    assert.equal(fb3.feedbackKind, "wrong_leader");
    assert.equal(fb3.originalTarget.workspaceId, "ws-b");
    assert.equal(fb3.correctedTarget.workspaceId, "ws-a");

    // 4) Beyond 2-minute window must NOT match
    const expiredFb = await router.recordFeedback({
      message: "没听懂。重新讲一下你的根治方案",
      correctedTarget: { target: "leader", workspaceId: "ws-a", workspaceTitle: "Win7 兼容改造" },
      nowMs: Date.now() + DEFAULT_FEEDBACK_WINDOW_MS + 5000,
    });
    assert.equal(expiredFb, null, "feedback after 2-minute window must not associate stale decision");

    // 5) Backward compatibility: readRecentRouteLogs returns ONLY decisions (including legacy rows without recordType),
    //    readRecentRouteFeedback returns ONLY feedback rows, and zero secrets are leaked
    const legacyRow = JSON.stringify({
      ts: "2026-12-01T00:00:00.000Z",
      protocol: "systemone",
      model: "jev-latest",
      message: "老格式日志行",
      candidates: [],
      rawChoice: "secretary",
      prob: 0.99,
      margin: 0.98,
      probabilities: null,
      thresholds: { confidence: 0.88, margin: 0.8 },
      decision: { target: "secretary", via: "jev", reason: "model_chose_secretary", workspaceId: null, workspaceTitle: null },
      latencyMs: 50,
      error: null,
    });
    await appendFile(logPath, `${legacyRow}\n`, "utf8");

    const decisions = await router.readRecentRouteLogs(20);
    assert.equal(decisions.length, 4); // 3 new decisions + 1 legacy decision
    assert.ok(decisions.every((d) => d.recordType !== "feedback"));
    assert.ok(decisions.slice(1).every((d) => typeof d.id === "string" && d.id.length > 0));

    const feedbacks = await router.readRecentRouteFeedback(20);
    assert.equal(feedbacks.length, 3);
    assert.deepEqual(
      feedbacks.map((f) => f.feedbackKind),
      ["wrong_leader", "missed_to_secretary", "misrouted_to_leader"],
    );
    // Verify routeLogId actually points to the corresponding decision id
    const decisionIds = new Set(decisions.map((d) => d.id).filter(Boolean));
    for (const fb of feedbacks) {
      assert.ok(fb.routeLogId && decisionIds.has(fb.routeLogId));
    }

    const rawLog = await readFile(logPath, "utf8");
    assert.ok(!rawLog.includes(secretKey), "log file must never leak API key");
    assert.ok(!rawLog.includes(secretDomain), "log file must never leak endpoint domain");
  } finally {
    globalThis.fetch = originalFetch;
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("Jev defaults are calibrated to 0.78 / 0.65", () => {
  assert.equal(DEFAULT_THRESHOLD, 0.78);
  assert.equal(DEFAULT_MARGIN_THRESHOLD, 0.65);
  assert.equal(DEFAULT_FEEDBACK_WINDOW_MS, 15 * 60 * 1000);
});

test("secretary criteria and instructions cover forward/proxy-ask meta-instructions", () => {
  const cands = [makeCandidate()];
  const payload = buildJevRoutePayload("不用你回答，发给 Win7 leader", cands, "jev-latest");
  const chat = buildOpenAIChatRoutePayload("不用你回答，发给 Win7 leader", cands, "jev-latest");
  for (const text of [
    payload.questions.route.instructions,
    payload.questions.route.criteria.secretary,
    chat.messages[0].content,
  ]) {
    assert.ok(text.includes("不用你回答，发给 XX leader"));
    assert.ok(text.includes("转给 XX"));
    assert.ok(text.includes("你去问问 XX"));
  }
  assert.ok(payload.questions.route.instructions.includes("always choose secretary"));
});

async function withFeedbackRouter(fn) {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "jev-router-disk-test-"));
  const cfgPath = path.join(tmpDir, "jev-config.json");
  const logPath = path.join(tmpDir, "jev-route-logs.jsonl");
  await writeFile(cfgPath, JSON.stringify({ apiKey: "sk-x", endpoint: "https://x.invalid/v1/systemone", model: "jev-latest" }), "utf8");
  const originalFetch = globalThis.fetch;
  try {
    await fn({ cfgPath, logPath, setFetch: (f) => (globalThis.fetch = f) });
  } finally {
    globalThis.fetch = originalFetch;
    await rm(tmpDir, { recursive: true, force: true });
  }
}

test("recordFeedback falls back to disk decisions when in-memory window is empty (fresh router)", async () => {
  await withFeedbackRouter(async ({ cfgPath, logPath, setFetch }) => {
    setFetch(async () =>
      new Response(
        JSON.stringify({ answers: { route: { choice: "leader_0", confidence: 0.96, probabilities: { leader_0: 0.97, secretary: 0.03 } } } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const first = new JevPolicyRouter(cfgPath, { logPath });
    await first.routeMessage("帮我记个待办：明天开评审会", [makeCandidate()]);

    const reloaded = new JevPolicyRouter(cfgPath, { logPath });
    const fb = await reloaded.recordFeedback({
      message: "帮我记个待办：明天开评审会",
      correctedTarget: { target: "secretary", workspaceId: null, workspaceTitle: null },
      nowMs: Date.now() + 10 * 60 * 1000,
    });
    assert.ok(fb);
    assert.ok(fb.routeLogId, "must link to on-disk decision");
    assert.equal(fb.feedbackKind, "misrouted_to_leader");
    assert.ok(fb.delayMs >= 10 * 60 * 1000 - 5000);
  });
});

test("isRedirect=true with no matching decision still persists feedback with null routeLogId/delayMs", async () => {
  await withFeedbackRouter(async ({ cfgPath, logPath }) => {
    const router = new JevPolicyRouter(cfgPath, { logPath });
    const fb = await router.recordFeedback({
      message: "一条完全没有历史决策的消息",
      correctedTarget: { target: "secretary", workspaceId: null, workspaceTitle: null },
      isRedirect: true,
    });
    assert.ok(fb);
    assert.equal(fb.routeLogId, null);
    assert.equal(fb.delayMs, null);
    assert.equal(fb.originalTarget, null);
    const stored = await router.readRecentRouteFeedback(5);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].routeLogId, null);

    const toLeader = await router.recordFeedback({
      message: "另一条无历史消息",
      correctedTarget: { target: "leader", workspaceId: "ws-1", workspaceTitle: "T" },
      isRedirect: true,
    });
    assert.ok(toLeader);
    assert.equal(toLeader.routeLogId, null);
    assert.equal(toLeader.feedbackKind, "missed_to_secretary");
  });
});

test("plain explicit direct-send with no matching decision writes no noise feedback", async () => {
  await withFeedbackRouter(async ({ cfgPath, logPath }) => {
    const router = new JevPolicyRouter(cfgPath, { logPath });
    const fb = await router.recordFeedback({
      message: "@Leader 直接发一条消息",
      correctedTarget: { target: "leader", workspaceId: "ws-1", workspaceTitle: "T" },
    });
    assert.equal(fb, null);
    assert.deepEqual(await router.readRecentRouteFeedback(5), []);
  });
});
