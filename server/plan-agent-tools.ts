import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import type { PaseoApi } from "@getpaseo/client";
import { z } from "zod";
import {
  computePlanLayers,
  findReadyNodeIds,
  summarizePlanProgress,
  upsertNodeInputSchema,
} from "../shared/plan-contracts";
import type { TaskPlanStore } from "./plan-store";

const TASK_PARENT_META_KEY = "paseo.taskParentWorkspaceId";

function readTaskParentWorkspaceId(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const value = (metadata as Record<string, unknown>)[TASK_PARENT_META_KEY];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Resolves any workspace within a task tree up to its task root workspaceId,
 * so Leader and all Workers in the same task share one unified Progress Map.
 */
export async function resolveTaskRootWorkspaceId(
  paseo: PaseoApi,
  workspaceId: string,
): Promise<string> {
  const res = await paseo.workspaces.list().catch(() => ({ entries: [] }));
  const byId = new Map(res.entries.map((ws) => [ws.id, ws]));
  let rootId = workspaceId;
  const guard = new Set<string>([workspaceId]);
  while (true) {
    const cur = byId.get(rootId);
    const parentId = readTaskParentWorkspaceId(cur?.metadata) ?? cur?.parentWorkspaceId ?? null;
    if (!parentId || guard.has(parentId) || !byId.has(parentId)) break;
    guard.add(parentId);
    rootId = parentId;
  }
  return rootId;
}

export interface OfficialAgentProfile {
  readonly id?: string;
  readonly name?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly modeId?: string;
  readonly thinkingOptionId?: string;
  readonly systemPrompt?: string;
  readonly notes?: string;
  readonly options?: Readonly<Record<string, unknown>>;
  readonly featureValues?: Readonly<Record<string, unknown>>;
}

export function buildLeaderSystemPrompt(profiles: readonly OfficialAgentProfile[] = []): string {
  const lines: string[] = [
    "## Leader 角色职责与任务进展图协作协议",
    "你是当前任务的 **Leader（统筹协调者）**，负责和用户对话、明确目标、规划达成路径，并通过右侧「进展图」（`task_map_*` 工具）统筹推进任务：",
    "1. **只统筹、不亲自下场干活**：你的职责是与用户沟通对齐目标和方案、拆解任务、**协调并派发 Worker 去执行具体的代码编写、排查、测试和截图取证**，然后审核 Worker 的产出与证据、把控全局进度。不要自己直接下场写大量业务代码或包办具体实现（纯问答讨论除外）。",
    "2. **必须走 Paseo 多 Agent 协作方式，严禁使用内置 Subagent**：派发和沟通 Worker **必须**使用 Paseo 的多 Agent 编排工具（`create_workspace` 开隔离 worktree → `create_agent` 创建 Worker → `send_agent_prompt` / `get_agent_status` 协作沟通），**严禁使用模型自带的内置 subagent**（如 `invoke_subagent`、Claude Code 的 `Task/Agent` 工具、Codex 内置子代理等），以确保 Worker 的分支自动归属当前任务、状态实时同步到任务工作台、并严格使用用户配置的指定模型。",
    "3. **先立目标，随对话长出路径**：只要用户提出明确目标或改造需求，必须及时用 `task_map_upsert_nodes` 维护右侧进展图。整张图最多一个 `role: \"goal\"`（最终目标节点），其余实现步骤为 `role: \"path\"`（路径节点）并汇聚到目标的 `dependsOn`；设立新目标时旧目标会自动变为普通路径节点。",
    "4. **每轮持续维护进展图（严禁疏忽）**：路径节点只放可自动验证的条件（`kind: \"auto\"`）。每轮开工前**必须**先调 `task_map_start_node`（绑定 `workspaceId` / `branch` / `workerAgentId`），同层无依赖节点优先并行派发；每完成一个阶段立刻调 `task_map_verify_node` 附带具体 `evidence` 自动变绿；**若用户中途追加新需求或修改方向，务必先调 `task_map_upsert_nodes` 把新路径节点挂到目标前置依赖下**（系统会自动把目标退回规划态，等全部新路径变绿后再提交终审）。",
    "5. **抵达终点，提交验收报告由人验收**：所有前置路径变绿后，为最终目标节点（`role: \"goal\"`）调 `task_map_verify_node` 并附上 `report`（包含完成说明 `summary` 与实机验证截图 `screenshots` 路径，服务端会校验文件存在并在目标详情页直接渲染）。后端会将其置为 `pending_review`（待验收），等待用户在右侧进展图中确认通过或打回。",
    "",
    "### Worker 模型与角色配置（来自 Paseo 官方「智能体配置文件」）",
  ];

  const validProfiles = profiles.filter((p) => p.provider && p.provider.trim().length > 0);
  if (validProfiles.length > 0) {
    lines.push(
      "用户在 Paseo 官方「智能体配置文件」中已配置以下 Worker 角色，派发 Worker 时请根据适用场景优先选用，并将其参数完整填入 `create_agent`（`provider` 填 `provider/model`，`modeId` / `thinkingOptionId` / `systemPrompt` / `features` 填进 `settings`）；会话中途若用户新增了配置，也可随时调用 `list_profiles` 获取最新列表：",
    );
    for (const p of validProfiles) {
      const label = p.name?.trim() || p.id?.trim() || p.provider!;
      const providerModel = p.model?.trim() ? `${p.provider!.trim()}/${p.model.trim()}` : p.provider!.trim();
      const specs: string[] = [`provider=\`${providerModel}\``];
      if (p.modeId?.trim()) specs.push(`modeId=\`${p.modeId.trim()}\``);
      if (p.thinkingOptionId?.trim()) specs.push(`thinkingOptionId=\`${p.thinkingOptionId.trim()}\``);
      const features = p.options ?? p.featureValues;
      if (features && Object.keys(features).length > 0) {
        specs.push(`features=\`${JSON.stringify(features)}\``);
      }
      const notes = p.notes?.trim() ? ` — 适用场景：${p.notes.trim()}` : "";
      const sysPrompt = p.systemPrompt?.trim()
        ? `；创建时传入 \`settings.systemPrompt\`：「${p.systemPrompt.trim()}」`
        : "";
      lines.push(`- **${label}**（${specs.join(" · ")}）${notes}${sysPrompt}`);
    }
  } else {
    lines.push(
      "派发 Worker 前，请先调用 `list_profiles` 查看用户在 Paseo「智能体配置文件」中预设的角色配置并按适用场景选用；若尚未配置，再调用 `list_providers` / `list_models` 选择合适模型启动 Worker。",
    );
  }

  return lines.join("\n");
}

export function createPlanAgentTools(store: TaskPlanStore): AgentToolDefinition[] {
  const getTool = defineAgentTool({
    name: "task_map_get",
    title: "读取任务进展图",
    description:
      "读取当前任务的完整分层进展图（所有节点、分层结构、当前就绪可执行的节点 ID、总进度与未验证的验收条件）。",
    input: z.object({}),
    async execute(_input, { agent, paseo }) {
      if (!agent.workspaceId) {
        return { text: "当前 Agent 未绑定工作区，无法定位任务进展图。", isError: true };
      }
      const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
      const plan = await store.getPlan(rootId);
      const layers = computePlanLayers(plan.nodes);
      const readyNodeIds = findReadyNodeIds(plan.nodes);
      const progress = summarizePlanProgress(plan.nodes);
      return {
        text: JSON.stringify(
          {
            taskRootWorkspaceId: rootId,
            title: plan.title,
            summary: plan.summary,
            revision: plan.revision,
            progress,
            readyNodeIds,
            layers: layers.map((l) => ({
              layer: l.layerIndex,
              parallelizable: l.nodes.length > 1,
              nodes: l.nodes.map((n) => ({
                id: n.id,
                title: n.title,
                role: n.role,
                status: n.status,
                dependsOn: n.dependsOn,
                branch: n.branch,
                workspaceId: n.workspaceId,
                criteriaPassed: n.acceptanceCriteria.filter((c) => c.passed).length,
                criteriaTotal: n.acceptanceCriteria.length,
              })),
            })),
            nodes: plan.nodes,
          },
          null,
          2,
        ),
      };
    },
  });

  const upsertTool = defineAgentTool({
    name: "task_map_upsert_nodes",
    title: "规划或更新进展图节点",
    description:
      "新增或更新当前任务进展图的标题、概述和节点。节点默认 role='path' 且处于规划态（planned）；整张图最多只有一个 role='goal'（最终目标节点），新建新目标时旧目标会自动沉淀为路径节点。后端强制校验 DAG 无环。",
    input: z.object({
      title: z.string().trim().optional().describe("整个进展图的标题（可选）"),
      summary: z.string().trim().optional().describe("整体目标与策略概述（可选）"),
      nodes: z.array(upsertNodeInputSchema).min(1).describe("要新增或更新的节点列表"),
    }),
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) {
        return { text: "当前 Agent 未绑定工作区，无法更新进展图。", isError: true };
      }
      try {
        const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
        const plan = await store.upsertNodes(rootId, input);
        const progress = summarizePlanProgress(plan.nodes);
        const readyNodeIds = findReadyNodeIds(plan.nodes);
        return {
          text: `已更新任务进展图（revision=${plan.revision}，共 ${progress.total} 个节点，已完成 ${progress.done}，当前就绪可执行节点：${readyNodeIds.join(", ") || "无"}）。`,
          structuredContent: { revision: plan.revision, progress, readyNodeIds },
        };
      } catch (err) {
        return {
          text: err instanceof Error ? err.message : String(err),
          isError: true,
        };
      }
    },
  });

  const removeTool = defineAgentTool({
    name: "task_map_remove_nodes",
    title: "移除进展图节点",
    description: "从当前任务进展图中移除不再需要的节点，并自动清理其它节点对它们的依赖引用。",
    input: z.object({
      nodeIds: z.array(z.string().trim().min(1)).min(1),
    }),
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) {
        return { text: "当前 Agent 未绑定工作区。", isError: true };
      }
      const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
      const plan = await store.removeNodes(rootId, input.nodeIds);
      return {
        text: `已移除节点 ${input.nodeIds.join(", ")}（剩余 ${plan.nodes.length} 个节点）。`,
      };
    },
  });

  const startTool = defineAgentTool({
    name: "task_map_start_node",
    title: "开始执行节点",
    description:
      "将进展图中的指定节点标记为执行中（in_progress），可同时绑定负责该节点的 workspaceId、branch 或 workerAgentId。若前置依赖尚未验收通过会被拦截。",
    input: z.object({
      nodeId: z.string().trim().min(1),
      workspaceId: z.string().trim().nullable().optional(),
      branch: z.string().trim().nullable().optional(),
      workerAgentId: z.string().trim().nullable().optional(),
      force: z.boolean().optional().describe("仅在确实需要提前并行探索时传 true"),
    }),
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) {
        return { text: "当前 Agent 未绑定工作区。", isError: true };
      }
      try {
        const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
        const res = await store.startNode(rootId, {
          ...input,
          workspaceId: input.workspaceId ?? agent.workspaceId,
          workerAgentId: input.workerAgentId ?? agent.id,
        });
        return {
          text: `节点 "${res.node.id}"（${res.node.title}）已标记为执行中（in_progress）。`,
        };
      } catch (err) {
        return {
          text: err instanceof Error ? err.message : String(err),
          isError: true,
        };
      }
    },
  });

  const verifyTool = defineAgentTool({
    name: "task_map_verify_node",
    title: "提交节点验收结果与证据",
    description:
      "提交节点验收结果与证据。路径节点（path）所有自动条件通过且附带非空 evidence 即自动变绿（done）；最终目标节点（goal）在自动校验通过后会进入待验收（pending_review），由用户人工确认通过后才变绿。",
    input: z.object({
      nodeId: z.string().trim().min(1),
      criteriaResults: z
        .array(
          z.object({
            id: z.string().trim().min(1),
            passed: z.boolean(),
            evidence: z.string().trim().nullable().optional().describe("验证证据：测试输出、命令结果或成果预览说明"),
          }),
        )
        .optional(),
      verificationSummary: z.string().trim().nullable().optional(),
      report: z
        .object({
          summary: z
            .string()
            .trim()
            .describe("给用户的验收说明：清晰概括完成了什么、验证了什么，证明已达标"),
          screenshots: z
            .array(
              z.object({
                path: z.string().trim().min(1).describe("本地真实截图文件的绝对路径（png/jpg/webp/gif）"),
                caption: z.string().trim().optional().describe("该截图的简短说明"),
              }),
            )
            .optional()
            .describe("实机截图列表（服务端会校验文件存在，并在目标节点内直接展示）"),
        })
        .nullable()
        .optional()
        .describe("最终目标节点的验收报告（说明 + 截图），供用户直观验收"),
      failureReason: z.string().trim().nullable().optional(),
    }),
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) {
        return { text: "当前 Agent 未绑定工作区。", isError: true };
      }
      try {
        const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
        const outcome = await store.verifyNode(rootId, {
          ...input,
          verifiedBy: "agent",
        });
        if (outcome.transitionedToDone) {
          const nextReady = findReadyNodeIds(outcome.plan.nodes);
          return {
            text: `路径节点 "${outcome.node.id}" 已通过全部自动验收并变绿（done）！下一批就绪可执行节点：${nextReady.join(", ") || "已抵达目标或全部完成"}。`,
          };
        }
        if (outcome.awaitingUserReview) {
          const shotCount = outcome.node.report?.screenshots.length ?? 0;
          const shotHint =
            shotCount > 0
              ? `已附带 ${shotCount} 张验收截图`
              : "未附带截图（若有可视化成果，建议补传 report.screenshots 以便用户直观确认）";
          return {
            text: `已抵达最终目标「${outcome.node.title}」（${outcome.node.id}），自动检查已通过（${shotHint}）！节点现已进入【待验收 (pending_review)】，请提醒用户在右侧「进展图」的目标节点中查看验收报告并确认通过。`,
          };
        }
        if (outcome.node.status === "failed") {
          return {
            text: `节点 "${outcome.node.id}" 验收未通过（failed）：${outcome.node.failureReason ?? "存在未通过的验收项"}。`,
          };
        }
        const missingList = outcome.missingCriteria
          .map((c) => `- [${c.id}] ${c.text}${c.passed ? "（缺少 evidence 证据）" : "（尚未通过）"}`)
          .join("\n");
        const reportHint =
          outcome.node.role === "goal" && !outcome.node.report?.summary
            ? "\n- 请提交非空的验收报告说明（report.summary 或 verificationSummary）"
            : "";
        return {
          text: `节点 "${outcome.node.id}" 尚未满足通过条件，当前仍为 ${outcome.node.status}。还缺少：\n${missingList || ""}${reportHint}`,
        };
      } catch (err) {
        return {
          text: err instanceof Error ? err.message : String(err),
          isError: true,
        };
      }
    },
  });

  return [getTool, upsertTool, removeTool, startTool, verifyTool];
}
