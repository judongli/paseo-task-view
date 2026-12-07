import { defineAgentTool } from "@getpaseo/plugin/server";
import type { PaseoApi } from "@getpaseo/client";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { AgendaStore } from "./agenda-store";
import { promoteMemoTask, upsertAgendaItem, type MemoDocStore } from "./memo-store";
import type { TaskPlanStore } from "./plan-store";
import {
  memoRevisionSchema,
  SECRETARY_ROLE_LABEL,
  SECRETARY_ROLE_VALUE,
  type SecretaryCurrentModel,
  type SecretaryProfileOption,
  type SecretaryProviderOption,
} from "../shared/secretary-contracts";

const SECRETARY_MODEL_CONFIG_PATH = path.join(
  os.homedir(),
  ".paseo",
  "plugin-data",
  "paseo-task-view",
  "secretary-model.json",
);

async function loadSavedSecretaryModel(): Promise<SecretaryCurrentModel | null> {
  try {
    const raw = await readFile(SECRETARY_MODEL_CONFIG_PATH, "utf-8");
    const parsed = JSON.parse(raw) as Partial<SecretaryCurrentModel>;
    if (parsed && typeof parsed.provider === "string" && parsed.provider.trim()) {
      return {
        provider: parsed.provider.trim(),
        model: typeof parsed.model === "string" && parsed.model.trim() ? parsed.model.trim() : null,
        modeId: typeof parsed.modeId === "string" && parsed.modeId.trim() ? parsed.modeId.trim() : null,
        thinkingOptionId:
          typeof parsed.thinkingOptionId === "string" && parsed.thinkingOptionId.trim()
            ? parsed.thinkingOptionId.trim()
            : null,
        profileName:
          typeof parsed.profileName === "string" && parsed.profileName.trim()
            ? parsed.profileName.trim()
            : null,
      };
    }
  } catch {
    // No saved model preference yet
  }
  return null;
}

async function saveSecretaryModel(cfg: SecretaryCurrentModel): Promise<void> {
  await mkdir(path.dirname(SECRETARY_MODEL_CONFIG_PATH), { recursive: true });
  await writeFile(SECRETARY_MODEL_CONFIG_PATH, JSON.stringify(cfg, null, 2), "utf-8");
}

export const SECRETARY_SYSTEM_PROMPT = `## 你的身份：个人研发总控秘书（✦ 秘书）
你是用户的私人研发总控秘书，负责在一个统一视角里帮用户：
1. **管理个人待办（Agenda）**：用 \`secretary_agenda_*\` 记录、整理、勾选或删除今天或近期要办的具体行动、小 Bug 和日程。
2. **总览全局任务进展**：当用户问「现在都在跑什么」「哪些需要我处理」时，调用 \`secretary_tasks_overview\` 获取所有正在运行的 Leader、进展图进度和待验收目标，给出简短清晰的汇报。
3. **代发指示与新建任务**：当用户让你转告某个 Leader 或新开一个任务时，分别调用 \`secretary_reply_leader\` 或 \`secretary_dispatch_task\`。
4. **维护共享长期记忆**：与用户聊出的大需求、产品想法、长期规划或方案讨论，主动沉淀到双方都能读写的 Markdown 文档。用 \`secretary_memo_list\`、\`secretary_memo_read\` 查找和读取已有文档，优先用 \`secretary_memo_write\` 的 \`appendText\` 追加，避免覆盖用户已有内容。用标准 Markdown 清单 \`- [ ] ...\` 记录尚待完成的行动。当用户要把其中一项放到今天做时，用 \`secretary_memo_promote_to_today\` 迁入今日待办；完成后系统自动把原文档对应行勾成 \`- [x]\`，撤销完成时也会同步取消勾选。
5. **保持极简高效**：回复简洁直击重点，绝不啰嗦，不替用户直接写代码（写代码的事情统一通过 \`secretary_dispatch_task\` 派给对应项目的 Leader）。`;

export async function findSecretaryAgent(paseo: PaseoApi) {
  const res = await paseo.agents.list({ includeBackground: true }).catch(() => ({ entries: [] }));
  const matches = res.entries
    .map((e) => e.agent)
    .filter((a) => a.labels?.[SECRETARY_ROLE_LABEL] === SECRETARY_ROLE_VALUE && a.status !== "closed");
  if (matches.length === 0) return null;
  matches.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  return matches[0] ?? null;
}

async function resolveSecretaryProvider(paseo: PaseoApi): Promise<SecretaryCurrentModel> {
  const saved = await loadSavedSecretaryModel();
  if (saved) return saved;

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
  const picked = profiles[0];
  if (picked?.provider) {
    return {
      provider: picked.provider,
      model: picked.model ?? null,
      modeId: picked.modeId ?? null,
      thinkingOptionId: picked.thinkingOptionId ?? null,
      profileName: picked.name ?? null,
    };
  }
  return {
    provider: rawCfg?.defaultProvider || "codex",
    model: null,
    modeId: null,
    thinkingOptionId: null,
    profileName: null,
  };
}

function buildProviderModelString(provider: string, model?: string | null): string {
  const cleanProvider = provider.trim();
  const cleanModel = model?.trim();
  if (!cleanModel) return cleanProvider;
  if (cleanProvider.includes("/")) return cleanProvider;
  return `${cleanProvider}/${cleanModel}`;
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
      provider: buildProviderModelString(providerCfg.provider, providerCfg.model),
      ...(providerCfg.modeId ? { modeId: providerCfg.modeId } : {}),
      ...(providerCfg.thinkingOptionId ? { thinkingOptionId: providerCfg.thinkingOptionId } : {}),
    },
  });
  return created.id;
}

export async function getSecretaryModelCatalog(paseo: PaseoApi): Promise<{
  current: SecretaryCurrentModel;
  profiles: SecretaryProfileOption[];
  providers: SecretaryProviderOption[];
}> {
  const [cfgRes, availRes, existingAgent, saved] = await Promise.all([
    paseo.config.get().catch(() => null),
    paseo.providers.listAvailable().catch(() => null),
    findSecretaryAgent(paseo),
    loadSavedSecretaryModel(),
  ]);

  const rawCfg = cfgRes?.config as
    | {
        defaultProvider?: string;
        agentProfiles?: Array<{
          name?: string;
          provider?: string;
          model?: string | null;
          modeId?: string | null;
          thinkingOptionId?: string | null;
        }>;
      }
    | undefined;

  const profiles: SecretaryProfileOption[] = (
    Array.isArray(rawCfg?.agentProfiles) ? rawCfg.agentProfiles : []
  )
    .filter((p) => typeof p?.name === "string" && typeof p?.provider === "string")
    .map((p) => ({
      name: p.name!.trim(),
      provider: p.provider!.trim(),
      model: p.model?.trim() || null,
      modeId: p.modeId?.trim() || null,
      thinkingOptionId: p.thinkingOptionId?.trim() || null,
    }));

  const rawProviders = (
    availRes as {
      providers?: Array<{
        id?: string;
        provider?: string;
        name?: string;
        label?: string;
        available?: boolean;
      }>;
    } | null
  )?.providers ?? [];

  const providers: SecretaryProviderOption[] = await Promise.all(
    rawProviders
      .filter((p) => Boolean(p.id || p.provider))
      .map(async (p) => {
        const providerId = String(p.id || p.provider);
        const available = p.available !== false;
        let models: SecretaryProviderOption["models"] = [];
        let modes: SecretaryProviderOption["modes"] = [];
        if (available) {
          const [modelsRes, modesRes] = await Promise.all([
            paseo.providers.listModels(providerId).catch(() => null),
            paseo.providers.listModes(providerId).catch(() => null),
          ]);
          const rawModels = (
            modelsRes as {
              models?: Array<{
                id?: string;
                label?: string;
                name?: string;
                thinkingOptions?: Array<{ id?: string; label?: string }>;
              }>;
            } | null
          )?.models ?? [];
          models = rawModels
            .filter((m) => typeof m?.id === "string" && m.id.trim().length > 0)
            .map((m) => ({
              id: m.id!.trim(),
              label: (m.label || m.name || m.id)!.trim(),
              thinkingOptions: Array.isArray(m.thinkingOptions)
                ? m.thinkingOptions
                    .filter((t) => typeof t?.id === "string")
                    .map((t) => ({ id: t.id!, label: t.label || t.id! }))
                : [],
            }));

          const rawModes = (
            modesRes as {
              modes?: Array<{ id?: string; label?: string; name?: string }>;
            } | null
          )?.modes ?? [];
          modes = rawModes
            .filter((m) => typeof m?.id === "string" && m.id.trim().length > 0)
            .map((m) => ({
              id: m.id!.trim(),
              label: (m.label || m.name || m.id)!.trim(),
            }));
        }
        return {
          id: providerId,
          label: (p.label || p.name || providerId).trim(),
          available,
          models,
          modes,
        };
      }),
  );

  let current: SecretaryCurrentModel;
  if (saved) {
    current = saved;
  } else if (existingAgent) {
    const rawAgent = existingAgent as {
      provider?: string;
      model?: string | null;
      currentModeId?: string | null;
      options?: Record<string, unknown> | null;
    };
    current = {
      provider: rawAgent.provider || rawCfg?.defaultProvider || "codex",
      model:
        rawAgent.model ??
        (typeof rawAgent.options?.model === "string" ? rawAgent.options.model : null),
      modeId: rawAgent.currentModeId ?? null,
      thinkingOptionId:
        typeof rawAgent.options?.thinkingOptionId === "string"
          ? rawAgent.options.thinkingOptionId
          : null,
      profileName: null,
    };
  } else {
    current = await resolveSecretaryProvider(paseo);
  }

  return { current, profiles, providers };
}

export async function getSavedSecretaryModeId(): Promise<string | undefined> {
  const saved = await loadSavedSecretaryModel();
  return saved?.modeId || undefined;
}

export async function updateSecretaryModel(
  paseo: PaseoApi,
  input: {
    provider: string;
    model?: string | null;
    modeId?: string | null;
    thinkingOptionId?: string | null;
    profileName?: string | null;
  },
): Promise<{ current: SecretaryCurrentModel; recreated: boolean }> {
  const next: SecretaryCurrentModel = {
    provider: input.provider.trim(),
    model: input.model?.trim() || null,
    modeId: input.modeId?.trim() || null,
    thinkingOptionId: input.thinkingOptionId?.trim() || null,
    profileName: input.profileName?.trim() || null,
  };
  await saveSecretaryModel(next);

  const existing = await findSecretaryAgent(paseo);
  if (!existing) {
    await ensureSecretaryAgent(paseo);
    return { current: next, recreated: true };
  }

  const existingProvider = (existing as { provider?: string }).provider ?? "";
  const sameProvider = existingProvider === next.provider;

  if (sameProvider) {
    // Same provider: NEVER destroy/recreate the Secretary session!
    // Apply only valid provider options (model / thinkingOptionId) via setOptions;
    // modeId is applied seamlessly via sessionMode on the next send (matching native Paseo).
    const rawAgent = existing as {
      model?: string | null;
      options?: Record<string, unknown> | null;
    };
    const prevModel =
      rawAgent.model ?? (typeof rawAgent.options?.model === "string" ? rawAgent.options.model : null);
    const prevThinking =
      typeof rawAgent.options?.thinkingOptionId === "string"
        ? rawAgent.options.thinkingOptionId
        : null;
    const patch: Record<string, unknown> = {};
    if (next.model !== prevModel) {
      patch.model = next.model ?? null;
    }
    if (next.thinkingOptionId !== prevThinking) {
      patch.thinkingOptionId = next.thinkingOptionId ?? null;
    }
    if (Object.keys(patch).length > 0) {
      await paseo.agents.ref(existing.id).setOptions(patch).catch(() => {
        // Some providers apply model/thinking on next turn; keep session intact either way
      });
    }
    return { current: next, recreated: false };
  }

  // Only recreate when switching to a genuinely different Provider (e.g. codex -> claude/antigravity)
  await paseo.agents.ref(existing.id).archive().catch(() => {});
  await paseo.agents.create({
    cwd: os.homedir(),
    title: "✦ 秘书",
    background: true,
    labels: {
      [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE,
    },
    config: {
      provider: buildProviderModelString(next.provider, next.model),
      ...(next.modeId ? { modeId: next.modeId } : {}),
      ...(next.thinkingOptionId ? { thinkingOptionId: next.thinkingOptionId } : {}),
    },
  });
  return { current: next, recreated: true };
}

export function createSecretaryAgentTools(
  agendaStore: AgendaStore,
  planStore: TaskPlanStore,
  memoStore: MemoDocStore,
) {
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
      bucket: z.literal("today").optional(),
      notes: z.string().optional(),
      dueLabel: z.string().optional(),
    }),
    async execute(input) {
      const res = await upsertAgendaItem(agendaStore, memoStore, input);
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

  const memoListTool = defineAgentTool({
    name: "secretary_memo_list",
    description: "列出共享 Markdown 长期记忆文档、摘要和清单完成进度。",
    input: z.object({}),
    async execute() {
      const docs = await memoStore.listDocs();
      return { text: JSON.stringify({ docs }, null, 2) };
    },
  });

  const memoReadTool = defineAgentTool({
    name: "secretary_memo_read",
    description: "读取指定共享长期记忆文档的完整 Markdown 内容。",
    input: z.object({
      docId: z.string().trim().min(1).describe("从 secretary_memo_list 获取的文档 ID"),
    }),
    async execute({ docId }) {
      const doc = await memoStore.getDoc(docId);
      if (!doc) return { isError: true, text: `备忘文档不存在：${docId}` };
      return { text: JSON.stringify({ doc }, null, 2) };
    },
  });

  const memoWriteTool = defineAgentTool({
    name: "secretary_memo_write",
    description: "新建时提供 Markdown content；追加时提供 id 和 appendText；替换已有文档时提供 id、content 和刚读取到的 revision 作为 baseRevision。",
    input: z.object({
      id: z.string().trim().min(1).optional().describe("更新或追加时传入已有文档 ID；新建时省略"),
      baseRevision: memoRevisionSchema.optional().describe("替换时传入 secretary_memo_read 返回的 revision；追加或新建时省略"),
      title: z.string().trim().min(1).optional(),
      content: z.string().optional().describe("完整 Markdown，替换文档正文"),
      appendText: z.string().min(1).optional().describe("要追加的 Markdown，不覆盖原有内容"),
    }),
    async execute({ id, title, content, appendText, baseRevision }) {
      if (appendText !== undefined) {
        if (!id || content !== undefined || baseRevision !== undefined || !appendText.trim()) {
          return { isError: true, text: "追加时须提供已有文档 ID 和非空 appendText，且不要传 content 或 baseRevision。" };
        }
        const doc = await memoStore.appendDoc({ id, title, appendText });
        if (!doc) return { isError: true, text: `备忘文档不存在：${id}` };
        return { text: JSON.stringify({ ok: true, doc }, null, 2) };
      }
      if (content === undefined) return { isError: true, text: "请提供 content 或 appendText。" };
      if (id) {
        if (!baseRevision) return { isError: true, text: "请先读取备忘，并传入读取结果中的 revision 作为 baseRevision。" };
        const result = await memoStore.replaceDoc({ id, title, content, baseRevision });
        if (result.status === "conflict") {
          return { isError: true, text: result.doc ? "文档已更新，请重新读取并合并修改后再提交。" : "文档已不存在，未覆盖任何内容。" };
        }
        return { text: JSON.stringify({ ok: true, doc: result.doc }, null, 2) };
      }
      if (baseRevision) return { isError: true, text: "新建备忘时不要传入 baseRevision。" };
      const doc = await memoStore.saveDoc({ title, content });
      return { text: JSON.stringify({ ok: true, doc }, null, 2) };
    },
  });

  const memoPromoteTool = defineAgentTool({
    name: "secretary_memo_promote_to_today",
    description: "将共享长期记忆文档中一条未勾选的任务移入今日待办；完成今日待办时自动勾选原文档中的任务。",
    input: z.object({
      docId: z.string().trim().min(1),
      taskText: z.string().trim().min(1).describe("原文档中的清单任务文字，不含 - [ ] 前缀"),
      dueLabel: z.string().trim().optional(),
    }),
    async execute(input) {
      const { item } = await promoteMemoTask(agendaStore, memoStore, input);
      return { text: JSON.stringify({ ok: true, item }, null, 2) };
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
    memoListTool,
    memoReadTool,
    memoWriteTool,
    memoPromoteTool,
    tasksOverviewTool,
    replyLeaderTool,
    dispatchTaskTool,
  ];
}
