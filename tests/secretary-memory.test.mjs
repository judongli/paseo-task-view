import { secretaryContext } from "./secretary-tool-context.mjs";
import assert from "node:assert/strict";
import { mkdtemp, open, readFile, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setImmediate as nextEventLoopTurn } from "node:timers/promises";
import { MEMORY_DREAM_LABEL, MemoryDream } from "../server/memory-dream.ts";
import { MemoryStore } from "../server/memory-store.ts";
import {
  buildSecretarySystemPrompt,
  createSecretaryAgentTools,
  ensureSecretaryAgent,
} from "../server/secretary-agent.ts";
import { secretaryMemorySaveRpc, SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } from "../shared/secretary-contracts.ts";

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "secretary-memory-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "memory");
  return { root, dir, store: new MemoryStore({ dir }) };
}

test("memory initializes the standing index once and reflects later manual Markdown edits", async (t) => {
  const { dir, store } = await fixture(t);
  const [index, summaries] = await Promise.all([store.readFile(), store.listFiles()]);
  assert.equal(index.name, "MEMORY.md");
  assert.equal(index.isIndex, true);
  assert.match(index.content, /^# .*秘书记忆/m);
  for (const heading of ["沟通与汇报风格", "常用项目与别名", "决策与审美偏好", "协作与派单习惯", "绝对红线", "主题记忆索引"]) {
    assert.ok(index.content.includes(`## ${heading}`));
  }
  const { content, ...summary } = index;
  assert.deepEqual(summaries, [summary]);
  assert.equal(summary.byteSize, Buffer.byteLength(content));
  assert.ok(Number.isFinite(Date.parse(summary.updatedAt)));
  assert.equal(await readFile(path.join(dir, "MEMORY.md"), "utf8"), content);

  const manualEdit = "# 秘书记忆\n\n先给结论，再给两个要点。\n";
  await writeFile(path.join(dir, "MEMORY.md"), manualEdit);
  const edited = await store.readFile();
  assert.equal(edited.content, manualEdit);
  assert.notEqual(edited.revision, index.revision);
});

test("memory normalizes topic names, persists summaries, sorts by modification time and protects the index", async (t) => {
  const { dir, store } = await fixture(t);
  const first = await store.saveFile({ name: "Example Topic.md", title: "汇报偏好", content: "分两段汇报。\n" });
  const second = await store.saveFile({ name: "review.md", content: "# 评审偏好\n\n先看结论。\n" });
  assert.equal(first.name, "example-topic.md");
  assert.equal(first.title, "汇报偏好");
  assert.equal(first.description, "分两段汇报。");
  assert.equal(first.isIndex, false);
  assert.deepEqual(await store.readFile(first.name), first);
  assert.equal(await readFile(path.join(dir, first.name), "utf8"), first.content);

  const older = new Date("2026-01-01T00:00:00Z");
  const newer = new Date("2026-02-01T00:00:00Z");
  await utimes(path.join(dir, first.name), older, older);
  await utimes(path.join(dir, second.name), newer, newer);
  const files = await store.listFiles();
  assert.deepEqual(files.map((file) => file.name), ["MEMORY.md", second.name, first.name]);
  assert.ok(files.every((file) => !("content" in file)));
  await assert.rejects(store.deleteFile("MEMORY.md"), /MEMORY_INDEX_PROTECTED/);
  await assert.rejects(store.deleteFile("memory.md"), /MEMORY_INDEX_PROTECTED/);
  assert.deepEqual(await store.deleteFile(first.name), { deleted: true });
  assert.deepEqual(await store.deleteFile(first.name), { deleted: false });
  assert.equal(await store.readFile(first.name), null);
  assert.equal((await store.readFile()).isIndex, true);
});

test("memory atomically replaces Markdown and permits only one writer per base revision", async (t) => {
  const { dir, store } = await fixture(t);
  const name = "review.md";
  const original = await store.saveFile({ name, content: "Initial note" });
  const oldHandle = await open(path.join(dir, name), "r");
  try {
    const writes = await Promise.allSettled([
      store.saveFile({ name, baseRevision: original.revision, content: "First update" }),
      store.saveFile({ name, baseRevision: original.revision, content: "Second update" }),
    ]);
    const winners = writes.filter((write) => write.status === "fulfilled");
    const conflicts = writes.filter((write) => write.status === "rejected");
    assert.equal(winners.length, 1);
    assert.equal(conflicts.length, 1);
    assert.match(conflicts[0].reason.message, /MEMORY_CONFLICT/);
    assert.notEqual(winners[0].value.revision, original.revision);
    assert.deepEqual(await store.readFile(name), winners[0].value);
    assert.equal(await oldHandle.readFile("utf8"), original.content, "an already-open reader still sees the old inode");
    assert.deepEqual((await readdir(dir)).sort(), ["MEMORY.md", name].sort(), "no temporary files remain");

    await writeFile(path.join(dir, name), "Edited by hand");
    await assert.rejects(
      store.saveFile({ name, baseRevision: winners[0].value.revision, content: "Stale draft" }),
      /MEMORY_CONFLICT/,
    );
    assert.equal((await store.readFile(name)).content, "Edited by hand");
  } finally {
    await oldHandle.close();
  }
});

test("the drawer may create an empty topic without overwriting a canonical-name collision", async (t) => {
  const { store } = await fixture(t);
  const create = (name, content) =>
    store.saveFile(secretaryMemorySaveRpc.input.parse({ name, content, createOnly: true }));
  const created = await create("Example Topic.md", "");
  assert.equal(created.name, "example-topic.md");
  assert.equal(created.content, "");
  await assert.rejects(create("example-topic.md", "Unwanted overwrite"), /MEMORY_CONFLICT/);
  await assert.rejects(create("memory.md", "Unwanted overwrite"), /MEMORY_CONFLICT/);
  assert.deepEqual(await store.readFile(created.name), created);
});

test("memory blocks traversal, hidden or non-Markdown names and oversized UTF-8 writes", async (t) => {
  const { root, store } = await fixture(t);
  const outside = path.join(root, "outside.md");
  await writeFile(outside, "Untouched");
  for (const name of ["../outside.md", "..\\outside.md", "sub/inside.md", "sub\\inside.md", "a..b.md", ".hidden.md", "review.txt", outside]) {
    await assert.rejects(store.readFile(name), /MEMORY_INVALID_NAME/);
    await assert.rejects(store.saveFile({ name, content: "Unwanted change" }), /MEMORY_INVALID_NAME/);
    await assert.rejects(store.deleteFile(name), /MEMORY_INVALID_NAME/);
  }
  await assert.rejects(
    store.saveFile({ name: "large.md", content: "记".repeat(22_000) }),
    /MEMORY_FILE_TOO_LARGE/,
  );
  assert.equal(await store.readFile("large.md"), null);
  assert.equal(await readFile(outside, "utf8"), "Untouched");
});

test("memory does not expose files outside the memory folder through a topic symlink", async (t) => {
  const { dir, root, store } = await fixture(t);
  await store.readFile();
  const outside = path.join(root, "outside.md");
  await writeFile(outside, "Untouched");
  await symlink(outside, path.join(dir, "linked.md"));

  assert.deepEqual((await store.listFiles()).map((file) => file.name), ["MEMORY.md"]);
  const [read] = await Promise.allSettled([store.readFile("linked.md")]);
  assert.ok(read.status === "rejected" || read.value === null);
  await assert.rejects(store.saveFile({ name: "linked.md", content: "Unwanted change" }));
  assert.equal(await readFile(outside, "utf8"), "Untouched");
});

test("the Secretary prompt reads the index first, checks precedent and verifies all lasting corrections", () => {
  const prompt = buildSecretarySystemPrompt();
  assert.match(prompt, /新会话首次处理请求前.*secretary_memory_read.*MEMORY\.md/);
  assert.match(prompt, /涉及以往处理.*相关主题文件.*tasks\.md.*任务记录/);
  assert.match(prompt, /已有最新内容不重复查.*同轮查/);
  assert.match(prompt, /一次性授权不延续/);
  assert.match(prompt, /secretary_memory_write.*逐项更新.*长期约定.*适用条件.*核对写入结果/);
});

test("the Secretary prompt stays static and keeps memory content out of the prompt", async (t) => {
  const { store } = await fixture(t);
  const content = "# 记忆测试\n\n这条偏好仅能通过工具读取。";
  const prompt = buildSecretarySystemPrompt();
  await store.saveFile({ content });
  for (const name of ["secretary_tasks_overview", "secretary_read_task_plan", "secretary_read_leader_messages", "secretary_memory_read", "secretary_memory_write", "MEMORY.md", "tasks.md"]) {
    assert.ok(prompt.includes(name), name);
  }
  assert.doesNotMatch(prompt, /当前用户长期记忆|这条偏好仅能通过工具读取/);
  assert.equal(buildSecretarySystemPrompt(content), prompt, "a legacy caller cannot inject memory");

  let created;
  const paseo = {
    config: { get: async () => ({ config: { defaultProvider: "codex" } }) },
    agents: {
      list: async () => ({ entries: [] }),
      create: async (request) => { created = request; return { id: "secretary" }; },
    },
  };
  assert.equal(await ensureSecretaryAgent(paseo), "secretary");
  assert.equal(created.config.systemPrompt, prompt);
  assert.equal((await store.readFile()).content, content);
});

test("task sync snapshots stay hidden and cannot advance past a drawer edit", async (t) => {
  const { dir, store } = await fixture(t);
  const index = await store.readFile();
  const tasks = await store.saveFile({ name: "tasks.md", content: "# Tasks" });
  assert.equal(await store.readTaskSyncSnapshot(), null);
  const expected = { taskRevision: tasks.revision, indexRevision: index.revision };
  await store.saveTaskSyncSnapshot('{"version":1}', expected);
  assert.equal(await readFile(path.join(dir, ".task-sync-snapshot.json"), "utf8"), '{"version":1}');
  assert.deepEqual((await store.listFiles()).map(({ name }) => name), ["MEMORY.md", "tasks.md"]);
  await store.saveFile({ name: "tasks.md", content: "# Manually updated", baseRevision: tasks.revision });
  await assert.rejects(store.saveTaskSyncSnapshot('{"version":2}', expected), /MEMORY_CONFLICT/);
  assert.equal(await store.readTaskSyncSnapshot(), '{"version":1}');
});

test("Secretary tools list, read, replace, append and delete real memory files", async (t) => {
  const { store } = await fixture(t);
  const tools = createSecretaryAgentTools({}, {}, {}, store);
  async function call(action, input = {}) {
    const tool = tools.find(({ name }) => name === `secretary_memory_${action}`);
    assert.ok(tool, `Missing registered memory tool: ${action}`);
    return tool.execute(tool.input.parse(input), secretaryContext());
  }
  async function successful(action, input) {
    const result = await call(action, input);
    assert.ok(!result.isError, result.text);
    return JSON.parse(result.text);
  }

  const { file: index } = await successful("read");
  assert.equal(index.name, "MEMORY.md");
  const { file: replacedIndex } = await successful("write", { content: "# 长期习惯\n\n先给结论。", baseRevision: index.revision });
  const { file: appendedIndex } = await successful("write", { appendText: "汇报保留关键数字。", baseRevision: replacedIndex.revision });
  assert.match(appendedIndex.content, /先给结论。\s+汇报保留关键数字。/);
  const conflict = await call("write", { appendText: "过期草稿", baseRevision: index.revision });
  assert.equal(conflict.isError, true);
  assert.match(conflict.text, /MEMORY_CONFLICT/);
  assert.deepEqual((await successful("read")).file, appendedIndex);

  const name = "review.md";
  const { file: topic } = await successful("write", { name, content: "# 评审偏好\n\n先看证据。" });
  assert.deepEqual((await successful("read", { name })).file, topic);
  await Promise.all([
    successful("write", { name, appendText: "报告列出例外。" }),
    successful("write", { name, appendText: "确认后再交付。" }),
  ]);
  const { file: afterParallelAppends } = await successful("read", { name });
  assert.match(afterParallelAppends.content, /报告列出例外。/);
  assert.match(afterParallelAppends.content, /确认后再交付。/);
  assert.deepEqual((await successful("list")).files.map((file) => file.name), [index.name, name]);
  assert.equal((await call("delete", { name: index.name })).isError, true);
  assert.deepEqual(await successful("delete", { name }), { ok: true, deleted: true });
  assert.equal((await call("read", { name })).isError, true);
  assert.deepEqual((await successful("list")).files.map((file) => file.name), [index.name]);
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function dreamFixture({ entries = [], onSend = () => {} } = {}) {
  const finish = deferred();
  const created = [];
  const sent = [];
  const archived = [];
  const secretary = {
    id: "secretary",
    provider: "codex",
    model: "example-model",
    status: "idle",
    labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE },
  };
  const paseo = {
    agents: {
      list: async () => ({ entries: [{ agent: secretary }] }),
      ref(id) {
        assert.equal(id, secretary.id);
        return { timeline: { refetch: async () => ({ entries }) } };
      },
      async create(request) {
        created.push(request);
        return {
          id: "dream-worker",
          send: async (prompt) => { sent.push(prompt); onSend(); },
          waitForFinish: () => finish.promise,
          archive: async () => { archived.push("dream-worker"); },
        };
      },
    },
  };
  return { paseo, finish, archived, created, sent };
}

async function dreamResult(dream, paseo) {
  for (let attempt = 0; attempt < 100_000; attempt++) {
    const result = await dream.run(paseo, { poll: true });
    if (result.status !== "started") return result;
    await nextEventLoopTurn();
  }
  assert.fail("background memory worker did not settle");
}

test("Dreaming skips an untouched index and starts just one worker for new dialogue", async (t) => {
  const { store } = await fixture(t);
  let dream = new MemoryDream(store);
  const empty = dreamFixture();
  assert.equal((await dream.run(empty.paseo)).status, "skipped");
  assert.deepEqual(empty.created, []);
  await dream.close();

  dream = new MemoryDream(store);
  t.after(() => dream.close());
  const run = dreamFixture({ entries: [
    { item: { type: "user_message", text: "以后汇报先给结论。" }, timestamp: "2026-01-10T12:00:00.000Z" },
  ] });
  const requests = await Promise.all([dream.run(run.paseo), dream.run(run.paseo), dream.run(run.paseo)]);
  assert.deepEqual(requests.map(({ status }) => status), ["started", "started", "started"]);
  assert.equal(run.created.length, 1);
  const [workerConfig] = run.created;
  assert.equal(workerConfig.background, true);
  assert.equal(workerConfig.config.provider, "codex/example-model");
  assert.match(run.sent[0], /今日日期 \d{4}-\d{2}-\d{2}/);
  assert.match(run.sent[0], /以后汇报先给结论。/);

  const token = workerConfig.labels[MEMORY_DREAM_LABEL];
  const tools = dream.toolsFor(token, "dream-worker");
  assert.equal(dream.toolsFor("other-token", "dream-worker").length, 0);
  assert.equal(dream.toolsFor(token, "other-worker").length, 0);
  const write = tools.find(({ name }) => name === "secretary_memory_write");
  assert.ok(write);
  const original = await store.readFile();
  const content = `${original.content}\n- 汇报时先给结论。\n`;
  const applied = await write.execute(write.input.parse({ content, baseRevision: original.revision }), {
    agent: { id: "dream-worker", labels: workerConfig.labels },
    signal: new AbortController().signal,
  });
  assert.ok(!applied.isError, applied.text);
  run.finish.resolve({ status: "idle" });
  const result = await dreamResult(dream, run.paseo);
  assert.equal(result.status, "completed");
  assert.deepEqual(result.updatedFiles, ["MEMORY.md"]);
  assert.deepEqual(run.archived, ["dream-worker"]);
  assert.equal((await store.readFile()).content, content);
  assert.equal((await dream.run(run.paseo)).status, "skipped");
  assert.equal(dream.toolsFor(token, "dream-worker").length, 0);

  const reopened = new MemoryDream(store);
  t.after(() => reopened.close());
  assert.equal((await reopened.run(run.paseo)).status, "skipped", "checkpoint survives the coordinator instance");
  assert.equal(run.created.length, 1);

  await store.saveFile({ content: "# 长期习惯\n\n需要时用简短小标题。" });
  assert.equal((await reopened.run(run.paseo)).status, "started");
  assert.doesNotMatch(run.sent[1], /以后汇报先给结论。/, "processed dialogue does not reintroduce a manually removed memory");
  assert.equal((await dreamResult(reopened, run.paseo)).status, "completed");
});

test("Dreaming archives failed workers and archives the active worker when the plugin closes", async (t) => {
  const { store } = await fixture(t);
  await store.saveFile({ name: "review.md", content: "# 评审偏好\n\n先看依据。" });
  const failed = dreamFixture();
  const dream = new MemoryDream(store);
  t.after(() => dream.close());
  assert.equal((await dream.run(failed.paseo)).status, "started");
  failed.finish.reject(new Error("Provider unavailable"));
  assert.equal((await dreamResult(dream, failed.paseo)).status, "error");
  assert.deepEqual(failed.archived, ["dream-worker"]);

  const active = dreamFixture();
  assert.equal((await dream.run(active.paseo)).status, "started", "a failed run does not block a retry");
  await dream.close();
  assert.deepEqual(active.archived, ["dream-worker"]);
  assert.equal((await dream.run(active.paseo)).status, "error");
});

test("Dreaming does not overwrite a manual edit made after the worker received its snapshot", async (t) => {
  const { dir, store } = await fixture(t);
  const initial = await store.saveFile({ content: "# 长期习惯\n\n先给结论。" });
  const run = dreamFixture();
  const dream = new MemoryDream(store);
  t.after(() => dream.close());
  assert.equal((await dream.run(run.paseo)).status, "started");
  const retained = "# 长期习惯\n\n先列主要风险。";
  await writeFile(path.join(dir, "MEMORY.md"), retained);

  const workerId = "dream-worker";
  const token = run.created[0].labels[MEMORY_DREAM_LABEL];
  const write = dream.toolsFor(token, workerId).find(({ name }) => name === "secretary_memory_write");
  const result = await write.execute(write.input.parse({ content: "未看到编辑的整理稿", baseRevision: initial.revision }), {
    agent: { id: workerId },
    signal: new AbortController().signal,
  });
  assert.equal(result.isError, true);
  run.finish.resolve({ status: "idle" });
  assert.equal((await dreamResult(dream, run.paseo)).status, "error");
  assert.equal((await store.readFile()).content, retained);
  assert.deepEqual(run.archived, [workerId]);
});

const defaultDreamSchedule = {
  enabled: true,
  hour: 3,
  minute: 0,
  lastAutoRunDate: null,
  lastRunAt: null,
  lastStatus: null,
  lastSummary: null,
};

// Use local calendar construction, so the same checks exercise the daemon's
// scheduling behavior regardless of the time zone of the test runner.
function january(day, hour, minute = 0) {
  return new Date(2026, 0, day, hour, minute);
}

test("Dreaming schedule defaults, persists atomically and stays out of the Markdown list", async (t) => {
  const { dir, store } = await fixture(t);
  assert.deepEqual(await store.getDreamSchedule(), defaultDreamSchedule);
  const reopened = new MemoryStore({ dir });
  await Promise.all([
    store.updateDreamSchedule({ enabled: false }),
    reopened.updateDreamSchedule({ hour: 4, minute: 20 }),
  ]);
  const custom = { ...defaultDreamSchedule, enabled: false, hour: 4, minute: 20 };
  assert.deepEqual(await reopened.getDreamSchedule(), custom);
  const scheduleFile = path.join(dir, ".dream-schedule.json");
  assert.deepEqual(JSON.parse(await readFile(scheduleFile, "utf8")), custom);
  assert.deepEqual((await store.listFiles()).map(({ name }) => name), ["MEMORY.md"]);

  await writeFile(scheduleFile, "{invalid JSON");
  assert.deepEqual(await reopened.getDreamSchedule(), defaultDreamSchedule);
  await writeFile(scheduleFile, JSON.stringify({ ...defaultDreamSchedule, minute: 60 }));
  assert.deepEqual(await reopened.getDreamSchedule(), defaultDreamSchedule);
});

test("a daily Dream triggers at 03:00 local, persists its result and runs only once that day", async (t) => {
  const { store } = await fixture(t);
  let now = january(12, 2, 59);
  const dream = new MemoryDream(store, { now: () => now });
  t.after(() => dream.close());
  const run = dreamFixture({
    entries: [{ seqStart: 1, item: { type: "user_message", text: "长期汇报请先给结论。" } }],
  });
  run.finish.resolve({ status: "idle" });
  await dream.tickScheduled(run.paseo);
  assert.equal(run.created.length, 0);
  assert.deepEqual(await store.getDreamSchedule(), defaultDreamSchedule);

  now = january(12, 3);
  const result = await dream.tickScheduled(run.paseo);
  assert.equal(result?.status, "completed");
  assert.equal(run.created.length, 1);
  assert.deepEqual(run.archived, ["dream-worker"]);
  const after = await store.getDreamSchedule();
  assert.equal(after.lastAutoRunDate, "2026-01-12");
  assert.equal(after.lastRunAt, now.toISOString());
  assert.equal(after.lastStatus, "completed");
  assert.equal(after.lastSummary, result.summary);

  now = january(12, 9);
  await dream.tickScheduled(run.paseo);
  assert.equal(run.created.length, 1);
  assert.deepEqual(await store.getDreamSchedule(), after);
});

test("waking after the configured time catches up, claims the day before work, and records failures once", async (t) => {
  const { dir, store } = await fixture(t);
  const yesterday = january(11, 3);
  await store.updateDreamSchedule({
    lastAutoRunDate: "2026-01-11",
    lastRunAt: yesterday.toISOString(),
    lastStatus: "completed",
    lastSummary: "昨日整理完成",
  });
  await store.saveFile({ name: "review.md", content: "# 评审偏好\n\n先看依据。" });
  const now = january(12, 9, 30);
  const dream = new MemoryDream(new MemoryStore({ dir }), { now: () => now });
  t.after(() => dream.close());
  const began = deferred();
  const run = dreamFixture({ onSend: began.resolve });
  const first = dream.tickScheduled(run.paseo);
  await began.promise;
  const queued = [dream.tickScheduled(run.paseo), dream.tickScheduled(run.paseo)];
  let claimed;
  try {
    claimed = await store.getDreamSchedule();
    assert.equal(claimed.lastAutoRunDate, "2026-01-12", "write the local date before the worker can finish");
  } finally {
    run.finish.resolve({ status: "error" });
    await Promise.allSettled([first, ...queued]);
  }

  const result = await first;
  assert.equal(result?.status, "error");
  assert.equal(run.created.length, 1);
  assert.deepEqual(run.archived, ["dream-worker"]);
  const after = await store.getDreamSchedule();
  assert.equal(after.lastAutoRunDate, "2026-01-12");
  assert.equal(after.lastRunAt, now.toISOString());
  assert.equal(after.lastStatus, "error");
  assert.equal(after.lastSummary, result.summary);

  await dream.close();
  const reopened = new MemoryDream(store, { now: () => january(12, 23, 59) });
  t.after(() => reopened.close());
  await reopened.tickScheduled(run.paseo);
  assert.equal(run.created.length, 1, "a failed scheduled attempt is not retried that day after reload");
  assert.deepEqual(await store.getDreamSchedule(), after);
});

test("an enabled schedule honors a custom time and records a skipped run without creating a worker", async (t) => {
  const { store } = await fixture(t);
  await store.updateDreamSchedule({ hour: 11, minute: 45 });
  let now = january(12, 11, 44);
  const dream = new MemoryDream(store, { now: () => now });
  t.after(() => dream.close());
  const run = dreamFixture();
  await dream.tickScheduled(run.paseo);
  assert.equal((await store.getDreamSchedule()).lastAutoRunDate, null);

  now = january(12, 11, 45);
  const result = await dream.tickScheduled(run.paseo);
  assert.equal(result?.status, "skipped");
  assert.equal(run.created.length, 0);
  assert.deepEqual(await store.getDreamSchedule(), {
    ...defaultDreamSchedule,
    hour: 11,
    minute: 45,
    lastAutoRunDate: "2026-01-12",
    lastRunAt: now.toISOString(),
    lastStatus: "skipped",
    lastSummary: result.summary,
  });
});

test("turning off automatic Dreaming disables scheduled work but preserves manual run history", async (t) => {
  const { store } = await fixture(t);
  const now = january(12, 9, 30);
  const before = { ...defaultDreamSchedule, enabled: false, lastAutoRunDate: "2026-01-11" };
  await store.updateDreamSchedule({ enabled: false, lastAutoRunDate: before.lastAutoRunDate });
  const dream = new MemoryDream(store, { now: () => now });
  t.after(() => dream.close());
  const blocked = { agents: { list: async () => assert.fail("disabled scheduling must not load dialogue") } };
  await dream.tickScheduled(blocked);
  assert.deepEqual(await store.getDreamSchedule(), before);

  const result = await dream.run(dreamFixture().paseo);
  assert.equal(result.status, "skipped");
  assert.deepEqual(await store.getDreamSchedule(), {
    ...before,
    lastRunAt: now.toISOString(),
    lastStatus: result.status,
    lastSummary: result.summary,
  });
});

test("the daily check shares an in-flight manual Dream and polling cannot start another worker", async (t) => {
  const { store } = await fixture(t);
  let now = january(12, 2, 59);
  const dream = new MemoryDream(store, { now: () => now });
  t.after(() => dream.close());
  const run = dreamFixture({
    entries: [{ seqStart: 1, item: { type: "user_message", text: "每周汇报列出关键风险。" } }],
  });
  assert.equal((await dream.run(run.paseo, { poll: true })).status, "skipped");
  assert.equal(run.created.length, 0);
  assert.deepEqual(await store.getDreamSchedule(), defaultDreamSchedule);
  assert.equal((await dream.run(run.paseo)).status, "started");
  now = january(12, 3);

  const marked = deferred();
  const claim = store.claimDreamSchedule.bind(store);
  store.claimDreamSchedule = async (date) => {
    const acquired = await claim(date);
    if (acquired) marked.resolve();
    return acquired;
  };
  const scheduled = dream.tickScheduled(run.paseo);
  await marked.promise;
  try {
    assert.equal((await dream.run(run.paseo, { poll: true })).status, "started");
    assert.equal((await store.getDreamSchedule()).lastAutoRunDate, "2026-01-12");
  } finally {
    run.finish.resolve({ status: "idle" });
    await scheduled;
  }

  assert.equal((await scheduled)?.status, "completed");
  assert.equal((await dream.run(run.paseo, { poll: true })).status, "completed");
  assert.equal((await dream.run(run.paseo, { poll: true })).status, "skipped");
  assert.equal(run.created.length, 1);
  assert.deepEqual(run.archived, ["dream-worker"]);
  const after = await store.getDreamSchedule();
  assert.equal(after.lastAutoRunDate, "2026-01-12");
  assert.equal(after.lastRunAt, now.toISOString());
  assert.equal(after.lastStatus, "completed");
});
