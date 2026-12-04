import { defineAgentTool } from "@getpaseo/plugin/server";
import type { PaseoApi } from "@getpaseo/client";
import os from "node:os";
import { z } from "zod";
import type { AgendaStore } from "./agenda-store";
import type { TaskPlanStore } from "./plan-store";

export const SECRETARY_ROLE_LABEL = "paseo.role";
export const SECRETARY_ROLE_VALUE = "secretary";

export const SECRETARY_SYSTEM_PROMPT = `## 你的身份：个人研发总控秘书（✦ 秘书）
你是用户的私人研发总控秘书，负责在一个统一视角里帮用户：
1. **管理个人待办（Agenda）**：帮用户记录、整理、勾选或删除纯人工事项与研发任务（使用 \`secretary_agenda_*\` 工具）。
2. **总览全局任务进展**：当用户问「现在都在跑什么」「哪些需要我处理」时，调用 \`secretary_tasks_overview\` 获取所有正在运行的 Leader、进展图进度和待验收目标，给出简短清晰的汇报。
3. **代发指示与新建任务**：当用户让你转告某个 Leader 或新开一个任务时，分别调用 \`secretary_reply_leader\` 或 \`secretary_dispatch_task\`。
4. **保持极简高效**：回复简洁直击重点，绝不啰嗦，不替用户直接写代码（写代码的事情统一通过 \`secretary_dispatch_task\` 派给对应项目的 Leader）。`;

export async function findSecretaryAgent(paseo: PaseoApi) {
  const res = await paseo.agents.list({ includeBackground: true }).catch(() => ({ entries: [] }));
  const matches = res.entries
    .map((e) => e.agent)
    .filter((a) => a.labels?.[SECRETARY_ROLE_LABEL] === SECRETARY_ROLE_VALUE && a.status !== "closed");
  if (matches.length === 0) return null;
  matches.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  return matches[0] ?? null;
}

async function resolveSecretaryProvider(paseo: PaseoApi): Promise<{
  provider: string;
  modeId?: string;
  thinkingOptionId?: string;
}> {
  const cfgRes = await paseo.config.get().catch(() => null);
  const rawCfg = cfgRes?.config as
    | {
        defaultProvider?: string;
        agentProfiles?: Array<{
          name?: string;
          provider?: string;
          model?: string;
          modeId?: string;
          thinkingOptionId?: string;
        }>;
      }
    | undefined;

  const profiles = Array.isArray(rawCfg?.agentProfiles) ? rawCfg.agentProfiles : [];
  // Prefer a fast/capable profile if configured, otherwise fallback to default provider
  const picked = profiles[0];
  if (picked?.provider) {
    const providerStr = picked.model ? `${picked.provider}/${picked.model}` : picked.provider;
    return {
      provider: providerStr,
      ...(picked.modeId ? { modeId: picked.modeId } : {}),
      ...(picked.thinkingOptionId ? { thinkingOptionId: picked.thinkingOptionId } : {}),
    };
  }
  return {
    provider: rawCfg?.defaultProvider || "codex",
  };
}

export async function ensureSecretaryAgent(paseo: PaseoApi): Promise<string> {
  const existing = await findSecretaryAgent(paseo);
  if (existing) return existing.id;

  const providerCfg = await resolveSecretaryProvider(paseo);
  const created = await paseo.agents.create({
    cwd: os.homedir(),
    title: "✦ 秘书",
    background: true,
    labels: {
      [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE,
    },
    config: {
      provider: providerCfg.provider,
      ...(providerCfg.modeId ? { modeId: providerCfg.modeId } : {}),
      ...(providerCfg.thinkingOptionId ? { thinkingOptionId: providerCfg.thinkingOptionId } : {}),
    },
  });
  return created.id;
}

export function createSecretaryAgentTools(agendaStore: AgendaStore, planStore: TaskPlanStore) {
  const agendaListTool = defineAgentTool({
    name: "secretary_agenda_list",
    description: "查看用户的完整个人待办清单（包含纯人工事项和已派发给 Leader 的任务）。",
    input: z.object({}),
    async execute() {
      const agenda = await agendaStore.getAgenda();
      return { text: JSON.stringify(agenda, null, 2) };
    },
  });

  const agendaUpsertTool = defineAgentTool({
    name: "secretary_agenda_upsert",
    description: "新增或更新一条用户的个人待办（可用于记事、修改状态为 done/todo/in_progress）。",
    input: z.object({
      id: z.string().optional().describe("更新已有待办时传入 id，新建时省略"),
      title: z.string().min(1).describe("待办标题"),
      status: z.enum(["todo", "in_progress", "done"]).optional(),
      notes: z.string().optional(),
      dueLabel: z.string().optional(),
    }),
    async execute(input) {
      const res = await agendaStore.upsertItem(input);
      return { text: JSON.stringify({ ok: true, item: res.item }, null, 2) };
    },
  });

  const agendaDeleteTool = defineAgentTool({
    name: "secretary_agenda_delete",
    description: "删除一条用户的个人待办。",
    input: z.object({
      id: z.string().min(1),
    }),
    async execute({ id }) {
      await agendaStore.deleteItem(id);
      return { text: JSON.stringify({ ok: true, deletedId: id }) };
    },
  });

  const tasksOverviewTool = defineAgentTool({
    name: "secretary_tasks_overview",
    description: "获取当前所有活跃任务（Leader 工作区）的实时状态、进展图进度和目标验收状态。",
    input: z.object({}),
    async execute(_input, { paseo }) {
      const [wsRes, agentsRes, summaries] = await Promise.all([
        paseo.workspaces.list().catch(() => ({ entries: [] })),
        paseo.agents.list().catch(() => ({ entries: [] })),
        planStore.listPlanSummaries(),
      ]);
      const summaryByRoot = new Map(summaries.map((s) => [s.taskRootWorkspaceId, s]));
      const leaderByWs = new Map<string, string>();
      for (const e of agentsRes.entries) {
        const a = e.agent;
        if (!a.background && a.workspaceId && !a.labels?.["paseo.parent-agent-id"]) {
          leaderByWs.set(a.workspaceId, a.id);
        }
      }
      const tasks = wsRes.entries
        .filter((ws) => !ws.background && !ws.parentWorkspaceId)
        .map((ws) => {
          const sum = summaryByRoot.get(ws.id);
          return {
            workspaceId: ws.id,
            title: ws.title?.trim() || ws.name || ws.projectDisplayName,
            project: ws.projectDisplayName,
            status: ws.status,
            leaderAgentId: leaderByWs.get(ws.id) ?? null,
            planProgress: sum ? `${sum.done}/${sum.total}` : null,
            goalStatus: sum?.goalStatus ?? null,
            goalTitle: sum?.goalTitle ?? null,
          };
        });
      return { text: JSON.stringify({ count: tasks.length, tasks }, null, 2) };
    },
  });

  const replyLeaderTool = defineAgentTool({
    name: "secretary_reply_leader",
    description: "向指定任务的 Leader 发送一条消息/指示，并将该任务标为已读。",
    input: z.object({
      agentId: z.string().min(1).describe("目标 Leader 的 agentId（可从 secretary_tasks_overview 获取）"),
      workspaceId: z.string().optional(),
      message: z.string().min(1).describe("要转发给 Leader 的消息内容"),
    }),
    async execute({ agentId, workspaceId, message }, { paseo }) {
      await paseo.agents.ref(agentId).send(message);
      let resolvedWsId = workspaceId?.trim() || null;
      if (!resolvedWsId) {
        const agentsRes = await paseo.agents.list().catch(() => ({ entries: [] }));
        const matched = agentsRes.entries.find((e) => e.agent.id === agentId);
        resolvedWsId = matched?.agent.workspaceId ?? null;
      }
      if (resolvedWsId) {
        await agendaStore.setReadMarker(resolvedWsId, new Date().toISOString()).catch(() => {});
      }
      return { text: JSON.stringify({ ok: true, agentId, workspaceId: resolvedWsId, sent: true }) };
    },
  });

  const dispatchTaskTool = defineAgentTool({
    name: "secretary_dispatch_task",
    description: "在指定项目下创建一个新任务工作区（可选同时加入待办），供新的 Leader 推进。",
    input: z.object({
      projectPath: z.string().min(1).describe("项目本地目录绝对路径"),
      title: z.string().min(1).describe("任务标题"),
      addToAgenda: z.boolean().optional().default(true),
    }),
    async execute({ projectPath, title, addToAgenda }, { paseo }) {
      const wsHandle = await paseo.workspaces.create({
        source: { kind: "directory", path: projectPath },
        title,
      });
      if (addToAgenda) {
        await agendaStore.upsertItem({
          title,
          kind: "agent",
          status: "in_progress",
          workspaceId: wsHandle.id,
        });
      }
      return {
        text: JSON.stringify({ ok: true, workspaceId: wsHandle.id, title }, null, 2),
      };
    },
  });

  return [
    agendaListTool,
    agendaUpsertTool,
    agendaDeleteTool,
    tasksOverviewTool,
    replyLeaderTool,
    dispatchTaskTool,
  ];
}
