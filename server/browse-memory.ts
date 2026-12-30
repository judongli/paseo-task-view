import type { PaseoApi } from "@getpaseo/client";
import { z } from "zod";
import { browseMemoryRpc, type MemoryBrowseInput } from "../shared/project-memory";
import type { MemoryStore } from "./memory-store";
import type { RouteStore } from "./route-store";
import type { TaskReflow } from "./task-reflow";
import { isSecretaryRootWorkspace, listSecretaryAgents, listSecretaryWorkspaces, selectSecretaryLeaders } from "./secretary-directory";
import { browseText, memoryProjectKey, readProjectMemory } from "./project-memory";

const listing = z.object({ projectCount: z.number(), items: z.array(z.object({
  projectId: z.string(), name: z.string(), tasks: z.number(), topics: z.array(z.string()),
})), nextOffset: z.number().nullable() });
const nearby = z.array(z.object({
  messageId: z.string().optional(), turnId: z.string().optional(), seq: z.number().optional(), timestamp: z.string().optional(),
}));

// A browse response is an allowlist. The existing file editor has separate, explicit RPCs.
export function createMemoryBrowser(store: MemoryStore, routes: RouteStore, log: TaskReflow) {
  return async (raw: MemoryBrowseInput, { paseo }: { paseo: PaseoApi }) => {
    try {
      const input = browseMemoryRpc.input.parse(raw);
      const workspaces = await listSecretaryWorkspaces(paseo);
      let preferredProjectId: string | undefined;
      if (input.view === "index" && input.context) {
        const context = input.context;
        const leaders = "leaderId" in context
          ? selectSecretaryLeaders(await listSecretaryAgents(paseo).catch(() => [])) : null;
        const matches = workspaces.filter(isSecretaryRootWorkspace).filter(w =>
          "workspaceId" in context ? w.id === context.workspaceId : leaders?.get(w.id)?.id === context.leaderId);
        if (matches.length === 1) preferredProjectId = matches[0].projectId;
      }
      const result = await readProjectMemory(store, routes, log, workspaces, { ...input, preferredProjectId });
      if (input.view === "index") {
        const { items, nextOffset, projectCount } = listing.parse(result);
        return browseMemoryRpc.output.parse({ view: "index", projectCount, nextOffset, items: items.map(item => ({
          projectKey: memoryProjectKey(item.projectId),
          name: item.projectId === "待核" ? "全局与待核" : item.name === "待核" ? "未命名项目" : browseText(item.name),
          global: item.projectId === "待核", tasks: item.tasks, topics: item.topics.length, current: item.projectId === preferredProjectId,
        })) });
      }
      // Strip all non-contract fields on the daemon, before sending anything to the app.
      const safe = JSON.parse(JSON.stringify(result, (key, value) =>
        key !== "content" && typeof value === "string" ? browseText(value) : value));
      if (input.view === "overview") return browseMemoryRpc.output.parse({ ...safe, view: "overview" });
      const positions = nearby.safeParse(safe.nearby);
      const location = positions.success ? positions.data.slice(-6).map(m =>
        [m.messageId, m.turnId, m.seq == null ? null : "#" + m.seq, m.timestamp].filter(Boolean).join(" · ")
      ).filter(Boolean).join("\n") : "";
      return browseMemoryRpc.output.parse({ view: "source", item: safe, content: safe.content,
        nextOffset: safe.nextOffset, location: location || "待核" });
    } catch {
      throw new Error("记忆暂不可用或出处已变化，请返回索引重试。");
    }
  };
}
