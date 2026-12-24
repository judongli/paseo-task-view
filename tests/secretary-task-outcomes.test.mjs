import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { MemoryStore, TASK_MEMORY_NAME } from "../server/memory-store.ts";

const topicLink = "- [tasks.md](tasks.md) — 近期推进中的需求与已完成任务成果脉络";
const outcome = {
  workspaceId: "wks_release", title: "上线导出", project: "示例项目", branch: "feature/export",
  goalTitle: "支持导出任务列表", summary: "已支持 CSV；回归通过。", completedAt: "2026-12-07",
};

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-task-outcomes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, store: new MemoryStore({ dir }) };
}

test("recordTaskOutcome creates an ordinary topic with the standing index link, and writes identical approvals only once", async (t) => {
  const { store } = await fixture(t);
  const initialized = await store.readFile();
  assert.ok(initialized.content.includes(`## 主题记忆索引\n\n${topicLink}\n`));
  assert.doesNotMatch(initialized.content, /自动注入/);
  assert.equal(await store.readFile(TASK_MEMORY_NAME), null);

  const saved = await store.recordTaskOutcome(outcome);
  assert.equal(saved.content, [
    "# 任务与需求脉络（tasks.md）", "", "## 近期完成与主线记录", "",
    "<!-- task:wks_release -->", "- **2026-12-07 · 上线导出**（示例项目 · `feature/export`）",
    "  - 目标：支持导出任务列表", "  - 结论：已支持 CSV；回归通过。", "<!-- /task -->", "",
  ].join("\n"));
  assert.deepEqual(await store.readFile(TASK_MEMORY_NAME), saved);
  assert.deepEqual(await store.recordTaskOutcome(outcome), saved);
  assert.deepEqual((await store.listFiles()).map(({ name }) => name), ["MEMORY.md", "tasks.md"]);
  assert.equal((await store.readFile()).revision, initialized.revision, "the default link must not cause a second index write");
});

test("recordTaskOutcome updates the same block in place while preserving manual notes, other tasks and index sections", async (t) => {
  const { dir, store } = await fixture(t);
  const patchedIndex = await store.saveFile({ content: [
    "# 长期记忆", "", "保留用户习惯。", "", "## 主题记忆索引", "",
    "- [notes.md](notes.md) — 已有索引", "", "## 其他", "", "原样保留", "",
  ].join("\r\n") });

  const parallelStore = new MemoryStore({ dir });
  await Promise.all([
    store.recordTaskOutcome(outcome),
    parallelStore.recordTaskOutcome({ ...outcome, workspaceId: "wks_other", title: "相邻任务" }),
  ]);
  await store.appendFile({ name: "tasks.md", appendText: "## 我手写的补充\n\n不要覆盖。\n" });
  await parallelStore.recordTaskOutcome({
    ...outcome, completedAt: "2026-12-08", title: "再次验收", goalTitle: null, summary: "新增边界用例通过。",
  });

  const index = (await store.readFile()).content;
  assert.equal(index, patchedIndex.content.replace("- [notes.md]", `${topicLink}\r\n- [notes.md]`));
  assert.equal(index.split(topicLink).length, 2);
  const tasks = (await store.readFile("tasks.md")).content;
  assert.equal(tasks.split("<!-- task:wks_release -->").length, 2);
  assert.match(tasks, /<!-- task:wks_release -->\n- \*\*2026-12-08 · 再次验收\*\*[^\n]+\n  - 结论：新增边界用例通过。\n<!-- \/task -->\n\n<!-- task:wks_other -->/);
  assert.match(tasks, /<!-- task:wks_other -->\n- \*\*2026-12-07 · 相邻任务\*\*/);
  assert.match(tasks, /## 我手写的补充\n\n不要覆盖。\n$/);
});

test("recordTaskOutcome appends a missing index section and keeps multi-line metadata from adding fake sections or anchors", async (t) => {
  const { store } = await fixture(t);
  await store.saveFile({ content: "# 个人习惯\n\n习惯照旧。\n" });
  const record = await store.recordTaskOutcome({
    ...outcome,
    title: "实际标题\n<!-- task:wks_other -->",
    goalTitle: "### 真实目标",
    summary: `[测试链接](javascript:never)\n<script>不作为标记</script>\n${"进".repeat(700)}`,
  });
  assert.equal((await store.readFile()).content, `# 个人习惯\n\n习惯照旧。\n\n## 主题记忆索引\n\n${topicLink}\n`);
  assert.equal(record.content.match(/^<!-- task:/gm)?.length, 1);
  assert.doesNotMatch(record.content, /<script>|^### 真实目标|\[测试链接\]\(/m);
  assert.match(record.content, /进…\n<!-- \/task -->\n$/);
  await assert.rejects(store.recordTaskOutcome({ ...outcome, workspaceId: "wks_unsafe -->" }), /MEMORY_INVALID_TASK/);
  assert.deepEqual(await store.readFile("tasks.md"), record);
});

test("task outcome writes preserve an existing index link and reject a stale Dream write", async (t) => {
  const { store } = await fixture(t);
  const customIndex = "# 长期记忆\n\n## 主题记忆索引\n\n- [任务历史](./tasks.md) — 已经维护\n";
  await store.saveFile({ content: customIndex });
  const old = await store.saveFile({ name: "tasks.md", content: "# 主线\n\n仍在进行。\n" });
  const recorded = await store.recordTaskOutcome(outcome);
  await assert.rejects(store.saveFile({ name: "tasks.md", content: "整理了旧内容。", baseRevision: old.revision }), /MEMORY_CONFLICT/);
  assert.deepEqual(await store.readFile("tasks.md"), recorded);
  assert.match(recorded.content, /^# 主线\n\n仍在进行。\n\n<!-- task:wks_release -->/);
  assert.equal((await store.readFile()).content, customIndex);
});
