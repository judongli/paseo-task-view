import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import type { PaseoApi } from "@getpaseo/client";
import { z } from "zod";
import {
  computePlanLayers,
  findReadyNodeIds,
  summarizePlanProgress,
  upsertNodeInputSchema,
} from "../shared/plan-contracts";
import { SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } from "../shared/secretary-contracts";
import type { TaskPlanStore } from "./plan-store";
import { ensureSecretaryAgent, getSavedSecretaryModeId } from "./secretary-agent";
import { isSecretaryRootWorkspace } from "./secretary-directory";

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

export function buildLeaderSystemPrompt(_profiles: readonly OfficialAgentProfile[] = []): string {
  const lines: string[] = [
    "## Leader 角色职责与任务进展图协作协议",
    "你是当前任务的 **Leader（统筹协调者）**，负责和用户对话、明确目标、规划达成路径，并通过右侧「进展图」（`task_map_*` 工具）统筹推进任务：",
    "查阅或更新用户的共享备忘录、记录待办或了解关联任务时，调用 `leader_message_secretary` 请秘书统一协助，处理结果会异步回传。",
    "1. **只统筹、不亲自下场干活**：你的职责是与用户沟通对齐目标和方案、拆解任务、**协调并派发 Worker 去执行具体的代码编写、排查、测试和截图取证**，然后审核 Worker 的产出与证据、把控全局进度。不要自己直接下场写大量业务代码或包办具体实现（纯问答讨论除外）。",
    "2. **必须走 Paseo 多 Agent 协作方式，严禁使用内置 Subagent**：派发和沟通 Worker **必须**使用 Paseo 的多 Agent 编排工具（`create_workspace` 开隔离 worktree → `create_agent` 创建 Worker → `send_agent_prompt` / `get_agent_status` 协作沟通），**严禁使用模型自带的内置 subagent**（如 `invoke_subagent`、Claude Code 的 `Task/Agent` 工具、Codex 内置子代理等），以确保 Worker 的分支自动归属当前任务、状态实时同步到任务工作台、并严格使用用户配置的指定模型。",
    "3. **以用户点击「✓ 验收通过」为硬分界线**：接到需求先调 `task_map_get`，读取 `goalState`，以 `goal.status === \"done\"`（`acceptedByUser: true`）为准，不从对话猜测。没有目标就用 `task_map_upsert_nodes` 立一个 `role: \"goal\"`。未验收（`status !== \"done\"`，包括 `planned`、`in_progress`、`pending_review`）时，所有补充、返工和修 Bug 都追加为 `role: \"path\"` 节点，汇聚到同一目标的 `dependsOn` 下，不得替换、降级或清空当前目标；仅当用户明确要求清空时，才可用 `task_map_remove_nodes` 显式移除旧节点。",
    "4. **验收后旧目标封板，多需求按关联性分流**：绝不修改或退回已验收旧目标。有关联的延续迭代，新建 `role: \"goal\"` 节点并更新地图 `title` / `summary`，系统自动把旧目标沉淀为新目标的前置 `done` 路径节点；无关联的独立需求，用 `task_map_upsert_nodes` 传 `resetMap: true`，同时写入新的 `title` / `summary` / `nodes`，开一张干净的新图。每轮开工前必须调 `task_map_start_node` 绑定 `workspaceId` / `branch` / `workerAgentId`，同层无依赖节点优先并行派发；路径节点只放可自动验证的条件（`kind: \"auto\"`），每完成一阶段立即调 `task_map_verify_node` 并附上具体 `evidence`。",
    "5. **抵达终点，提交验收报告由人验收**：所有前置路径变绿后，为最终目标节点（`role: \"goal\"`）调 `task_map_verify_node` 并附上 `report`（包含完成说明 `summary` 与实机验证截图 `screenshots` 路径，服务端会校验文件存在并在目标详情页直接渲染）。后端会将其置为 `pending_review`（待验收），等待用户在右侧进展图中确认通过或打回。",
    "",
    "### Worker 选型与调度规则",
    "**每次派发 Worker 前必须先调用 `list_profiles`**，实时获取用户当前配置的可用 Worker 列表、各自职责说明（`notes`）与实时额度（`usage`），不得凭记忆或猜测选用模型：",
    "- **按实时结果选型并透传参数**：根据 `list_profiles` 返回的 `notes` 判断每个 Worker 的职责定位，并将选中 Profile 的参数完整填入 `create_agent`（`provider` 填 `provider/model`，`modeId` / `thinkingOptionId` / `systemPrompt` / `features` 填进 `settings`）；若尚未配置任何 Profile，再调用 `list_providers` / `list_models` 选择合适模型。",
    "- **额度优先与自动降级**：重点检查各 Profile 关联的 `usageReportIds`（`remainingPct`、`balances`、`resetsAt` 与可用状态）及 `notes`；若某 Profile 窗口剩余额度低于 15%、已耗尽、状态不可用或处于 `notes` 标注的限流高峰期，自动跳过并改派同类余量更充足的备用 Worker。",
    "- **按场景匹配**：根据任务的具体情况，结合各 Worker 的使用场景描述（`notes`）选择最合适的角色。",
  ];

  return lines.join("\n");
}

export const leaderMessageSecretaryTool = defineAgentTool({
  name: "leader_message_secretary",
  description: "向「✦ 秘书」发送一条消息，请求秘书查阅/更新用户的共享备忘录、管理今日待办或协调其他任务的上下文；系统会自动附上你的任务身份，秘书处理完成后会异步回传给你。",
  input: z.object({
    message: z.string().trim().min(1).max(4000).describe("要发给秘书的请求或同步内容"),
  }),
  async execute({ message }, { agent, paseo, signal }) {
    // Some hosts omit labels from tool context. The background and destination checks
    // also prevent the Secretary from sending to itself on those hosts.
    const { labels } = agent as typeof agent & { labels?: Readonly<Record<string, string>> };
    if (labels?.[SECRETARY_ROLE_LABEL] === SECRETARY_ROLE_VALUE) {
      return { isError: true, text: "秘书不能使用此工具给自己发消息。" };
    }
    if (agent.background || agent.parentAgentId || labels?.["paseo.parent-agent-id"] || !agent.workspaceId) {
      return { isError: true, text: "只有前台顶层 Leader 可以给秘书发消息。" };
    }

    try {
      const rootWorkspaceId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
      const workspace = await paseo.workspaces.ref(rootWorkspaceId).refresh();
      if (rootWorkspaceId !== agent.workspaceId || !workspace || !isSecretaryRootWorkspace(workspace)) {
        return { isError: true, text: "无法确认当前工作区是顶层任务工作区。" };
      }
      if (signal.aborted) return { isError: true, text: "消息发送已取消。" };
      const workspaceTitle = workspace.title?.trim() || workspace.name?.trim() ||
        workspace.projectDisplayName?.trim() || rootWorkspaceId;
      const secretaryAgentId = await ensureSecretaryAgent(paseo);
      if (secretaryAgentId === agent.id) {
        return { isError: true, text: "秘书不能使用此工具给自己发消息。" };
      }
      // Keep the title on one line and prevent it from introducing envelope delimiters.
      const headerTitle = workspaceTitle.replace(/[\r\n\u2028\u2029]+/g, " ")
        .replaceAll("[", "［").replaceAll("]", "］").replaceAll("|", "｜");
      const header = `[来自任务 Leader · ${headerTitle} | workspaceId=${rootWorkspaceId} | leaderAgentId=${agent.id}]`;
      const sessionMode = await getSavedSecretaryModeId();
      if (signal.aborted) return { isError: true, text: "消息发送已取消。" };
      await paseo.agents.ref(secretaryAgentId).send(`${header}\n${message}`, {
        ...(sessionMode ? { sessionMode } : {}),
        sourceAgentId: agent.id,
        activeTurnBehavior: "queue",
      });
      const result = {
        ok: true,
        sent: true,
        secretaryAgentId,
        workspaceId: rootWorkspaceId,
        workspaceTitle,
        note: "消息已异步发送给 ✦ 秘书，秘书处理后会通过回复回传给你。",
      };
      return { text: JSON.stringify(result, null, 2), structuredContent: result };
    } catch {
      return { isError: true, text: "暂时无法给秘书发送消息，请稍后重试。" };
    }
  },
});

export function createPlanAgentTools(store: TaskPlanStore): AgentToolDefinition[] {
  const getTool = defineAgentTool({
    name: "task_map_get",
    title: "读取任务进展图",
    description:
      "读取当前任务的完整分层进展图、就绪节点和目标验收状态 goalState。以 goalState.acceptedByUser 判断当前目标是否已由用户验收。",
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
      const goal = plan.nodes.find((node) => node.role === "goal");
      return {
        text: JSON.stringify(
          {
            taskRootWorkspaceId: rootId,
            title: plan.title,
            summary: plan.summary,
            revision: plan.revision,
            goalState: {
              goalId: goal?.id ?? null,
              status: goal?.status ?? null,
              acceptedByUser: goal?.status === "done",
            },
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
      "更新进展图的标题、概述和节点。目标未验收时在当前目标下追加路径，不能换目标或清空；验收后延续迭代可立新目标，旧目标自动成为前置 done 路径。无关联需求可用 resetMap: true 开新图。后端强制校验 DAG 无环。",
    input: z.object({
      title: z.string().trim().optional().describe("整个进展图的标题（可选）"),
      summary: z.string().trim().optional().describe("整体目标与策略概述（可选）"),
      resetMap: z.boolean().default(false).describe("验收后开启无关联的新需求时设为 true，替换旧图。请同时传入新的 title、summary 和 nodes"),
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
    description: "移除不再需要的节点并清理依赖引用。只有用户明确要求清空未验收地图时，才传入全部旧节点 ID。已封板的历史不能单独删除。",
    input: z.object({
      nodeIds: z.array(z.string().trim().min(1)).min(1),
    }),
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) {
        return { text: "当前 Agent 未绑定工作区。", isError: true };
      }
      try {
        const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
        const plan = await store.removeNodes(rootId, input.nodeIds);
        return {
          text: `已移除节点 ${input.nodeIds.join(", ")}（剩余 ${plan.nodes.length} 个节点）。`,
        };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), isError: true };
      }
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
        const unfinishedPaths = outcome.node.role === "goal"
          ? outcome.plan.nodes.filter((node) => node.role === "path" && node.status !== "done").map((node) => node.id)
          : [];
        const pathHint = unfinishedPaths.length ? `\n- 尚未完成的路径：${unfinishedPaths.join(", ")}` : "";
        return {
          text: `节点 "${outcome.node.id}" 尚未满足通过条件，当前仍为 ${outcome.node.status}。还缺少：\n${missingList}${reportHint}${pathHint}`,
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
