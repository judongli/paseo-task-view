import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { MemoryStore } from "../server/memory-store.ts";
import { RouteStore } from "../server/route-store.ts";
import { TaskReflow } from "../server/task-reflow.ts";
import { createMemoryBrowser } from "../server/browse-memory.ts";

export async function memoryFixture({ generated = false } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "memory-browse-"));
  const workspaces = [
    { id: "b", projectId: "other", projectDisplayName: "其他项目", title: "其他任务" },
    { id: "a", projectId: "/Users/private/repo", projectDisplayName: "Paseo", title: "阅读体验" },
  ];
  const paseo = {
    workspaces: { list: async () => ({ entries: workspaces }) },
    agents: { list: async () => ({ entries: [{ agent: { id: "leader", workspaceId: "a" } }] }) },
  };
  const logs = Array.from({ length: 336 }, (_, i) => ({
    workspaceId: "a", deliveryId: "plan-" + i, type: "decided", leaderId: "leader",
    at: new Date(Date.UTC(2026, 10, 1, 8, i)).toISOString(),
    content: { text: i === 335 ? "文档读取约定" : "归档事项 " + (i + 1),
      reason: i === 335 ? "零预读，选中后再加载正文。token=doNotExpose" : "人工确认" },
    nearby: [{ seq: i, messageId: "msg-" + i }],
  }));
  const store = new MemoryStore({ dir });
  const routes = new RouteStore(path.join(dir, "routes"));
  const log = new TaskReflow(dir);
  if (generated) {
    logs.splice(0, 335, {
      workspaceId: "a", deliveryId: "plan-335", type: "decision", leaderId: "leader",
      at: "2026-11-01T08:00:00.000Z",
      content: { title: "文档阅读与检索", goal: "按需加载文档，保留搜索定位能力" },
    });
  }
  await writeFile(path.join(dir, "reflow-events.jsonl"), logs.map(e => JSON.stringify(e)).join("\n"));
  let documents, regenerate;
  if (generated) {
    const { syncProjectKnowledge } = await import("../server/memory-knowledge.ts");
    const result = await syncProjectKnowledge({ store, routes, log, workspaces });
    if (result.errors.length || !result.changed || !result.topics) throw Error(JSON.stringify(result));
    documents = await new MemoryStore({ dir }).previewDocuments();
    console.log("syncProjectKnowledge", result);
    regenerate = async () => {
      const prior = logs.at(-1);
      logs.push({ ...prior, at: "2026-11-02T08:00:00.000Z",
        content: { text: "文档默认按需展示", supersedesAt: prior.at, reason: "避免预读" } });
      await writeFile(path.join(dir, "reflow-events.jsonl"), logs.map(e => JSON.stringify(e)).join("\n"));
      const next = await syncProjectKnowledge({ store, routes, log, workspaces });
      if (next.errors.length || !next.changed) throw Error(JSON.stringify(next));
    };
  } else {
    await writeFile(path.join(dir, "topic.md"), "<!-- project:%2FUsers%2Fprivate%2Frepo -->\n# 阅读规范\n" +
      "背景".repeat(1200) + "跨段检索 查看 /Users/private/document 密码：私密凭据");
    await writeFile(path.join(dir, "other.md"), "<!-- project:other -->\n# 零预读\nOTHER_ONLY");
  }
  const handler = createMemoryBrowser(new MemoryStore({ dir }), routes, log);
  return { dir, workspaces, documents, regenerate, browse: input => handler(input, { paseo }), cleanup: () => rm(dir, { recursive: true, force: true }) };
}
