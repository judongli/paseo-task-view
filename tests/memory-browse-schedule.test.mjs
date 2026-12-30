import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// Server stores bind to homedir at import time. Use a fresh process per path so
// an earlier pending mark cannot make the next assertion pass accidentally.
async function exercise(action) {
  const assert = (await import("node:assert/strict")).default;
  const { default: contribute } = await import("./index.server.ts");
  const { MemoryStore } = await import("./server/memory-store.ts");
  const { readFile } = await import("node:fs/promises");
  const dir = process.env.HOME + "/.paseo/plugin-data/paseo-task-view/memory";
  const store = new MemoryStore({ dir });
  await store.updateDreamSchedule({ enabled: false });
  const hooks = new Map();
  const stop = contribute({ handle() {}, addHook(key, f) { hooks.set(key, f); return () => {}; } });
  try {
    const ws = { id: "root", background: false, projectId: "isolated" };
    const paseo = { workspaces: { list: async () => ({ entries: [ws] }) }, agents: { list: async () => ({ entries: [] }) } };
    const agent = { id: "leader", workspaceId: ws.id };
    const request = { agentId: agent.id, workspaceId: ws.id, labels: {}, tools: [],
      purpose: "interactive", reason: "create", background: false };
    const { tools } = await hooks.get("agent.open.before")({ request }, { paseo });
    const invoke = async (name, input) => {
      const tool = tools.find(t => t.name === "task_map_" + name);
      return tool.execute(tool.input.parse(input), { paseo, agent });
    };
    const input = { title: "隔离测试", goal: "验证调度", acceptanceCriteria: [{ text: "收到标记" }], steps: [{ title: "检查" }] };
    // Capture just the tool-triggered debounce, excluding plugin startup timers.
    const schedule = globalThis.setTimeout;
    let flush;
    globalThis.setTimeout = (fn, ms, ...args) => {
      if (ms === 30000) flush = fn;
      return schedule(fn, ms, ...args);
    };
    const first = await invoke("create", input);
    assert.ok(!first.isError, first.text);
    const { thingId } = first.structuredContent;
    if (action === "supersedes") {
      const created = await invoke("create", { ...input, title: "替代方案", supersedes: [thingId] });
      assert.equal(created.structuredContent?.supersededCount, 1, created.text);
    } else if (action === "close") {
      const closed = await invoke("close", { thingId, reason: "dropped" });
      assert.equal(closed.structuredContent?.closed, true, closed.text);
    } else {
      assert.equal((await invoke("close", { thingId: "missing", reason: "dropped" })).isError, true);
    }
    globalThis.setTimeout = schedule;
    if (action === "failed") return;
    assert.ok(flush);
    const marker = () => readFile(dir + "/.knowledge-sync", "utf8").catch(() => "");
    for (let i = 0; i < 100 && !await marker(); i++) await Bun.sleep(10);
    assert.equal(await marker(), "pending");
    flush();
    for (let i = 0; i < 200 && await marker() === "pending"; i++) await Bun.sleep(10);
    assert.ok((await store.previewDocuments()).some(file => file.name.startsWith("project-")));
  } finally { await stop(); }
}

for (const action of ["close", "supersedes", "failed"]) {
  test("Leader tool memory scheduling: " + action, async t => {
    const home = await mkdtemp(path.join(os.tmpdir(), "memory-schedule-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const child = spawnSync(process.execPath, ["-e", `await (${exercise})("${action}")`], {
      env: { ...process.env, HOME: home, USERPROFILE: home, PASEO_HOME: home }, encoding: "utf8", timeout: 10000,
    });
    assert.equal(child.status, 0, child.stderr);
    const mark = readFile(path.join(home, ".paseo/plugin-data/paseo-task-view/memory/.knowledge-sync"), "utf8");
    if (action === "failed") await assert.rejects(mark, { code: "ENOENT" });
    else assert.match(await mark, /^\d{4}-\d{2}-\d{2}$/);
  });
}
