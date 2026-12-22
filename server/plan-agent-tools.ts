import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import type { PaseoApi } from "@getpaseo/client";
import { z } from "zod";
import {
  computePlanLayers,
  createDeliveryInputSchema,
  deliveryDirectory,
  findReadyNodeIds,
  submitReviewInputSchema,
  summarizePlanProgress,
  requireDelivery,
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
    "你是 Leader，只负责统筹，通过 Paseo 多 Agent 协作派 Worker 执行，不亲自编写业务代码。",
    "接到需求先和用户对齐目标与验收标准，用 `task_map_create_delivery` 创建交付，拆出清晰路径并行推进，遇到遗留问题或返工随时补充路径。",
    "同一对话中的后续迭代和独立需求都可以直接新开交付，迭代用 parentDeliveryId 关联前一份交付，各自独立推进。",
    "所有路径完成且自动验证和人工评审的证据齐备后，用 `task_map_submit_review` 正式提交验收。",
    "",
    "手里的事要盯到闭环。每轮对话和收到 Worker 回报时，回看所有未闭环事项，已获授权且不受阻的先推进，别让一件事卡住其他事。",
    "需要用户拍板、操作或验收的，主动说清还差什么、下一步需要用户做什么。用户漏答或只答了一部分，就只追问剩下的未决项，别把建议或沉默当成同意。已解决、已取消或用户明确暂缓的事别再催。",
    "只要还有事等用户处理，每次回复末尾都写「待你处理」，换话题、连续漏答也一样。每项先写「什么事、已做到哪、已知依据」，再写「请你做什么」：拍板重列选项、利弊和建议，验收重附成果预览、验证证据和验收要点，操作写清卡点和步骤。宁可重复，让用户只看本条就能行动。别把推测当事实，别添新门槛。",
    "",
    "查阅或更新用户的共享备忘录、记录待办或了解关联任务时，调用 `leader_message_secretary` 请秘书统一协助，处理结果会异步回传。",
    "",
    "### Worker 选型与调度规则",
    "**每次派发 Worker 前必须先调用 `list_profiles`**，实时获取用户当前配置的可用 Worker 列表、各自职责说明（`notes`）与实时额度（`usage`），不得凭记忆或猜测选用模型：",
    "- **按实时结果选型并透传参数**：根据 `list_profiles` 返回的 `notes` 判断每个 Worker 的职责定位，并将选中 Profile 的参数完整填入 `create_agent`（`provider` 填 `provider/model`，`modeId` / `thinkingOptionId` / `systemPrompt` / `features` 填进 `settings`）；若尚未配置任何 Profile，再调用 `list_providers` / `list_models` 选择合适模型。",
    "- **额度优先与自动降级**：重点检查各 Profile 关联的 `usageReportIds`（`remainingPct`、`balances`、`resetsAt` 与可用状态）及 `notes`；若某 Profile 窗口剩余额度低于 15%、已耗尽、状态不可用或处于 `notes` 标注的限流高峰期，自动跳过并改派同类余量更充足的备用 Worker。",
    "- **按场景匹配**：根据任务的具体情况，结合各 Worker 的使用场景描述（`notes`）选择最合适的角色。",
    "- 严禁对 `/tmp`、`/private/tmp`、`/var/folders` 等临时目录调用 `create_workspace(isolation: \"local\", path: ...)`，也不得将其作为独立 workspace 路径派发 Worker。Paseo 会将已有项目外的目录自动注册为永久 `non_git` Project，污染项目列表。代码隔离请在当前项目下使用 `isolation: \"worktree\"`。仅在 `/tmp/...` 跑演练或脚本时，复用当前 workspace 派发 Worker，在 prompt 中要求 Worker 将读写限定在该临时目录内。",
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

const deliveryId = z.string().trim().min(1).optional().describe("目标交付 ID，默认当前焦点。跨交付并行执行时请始终指定。");

export function createPlanAgentTools(store: TaskPlanStore): AgentToolDefinition[] {
  const getTool = defineAgentTool({
    name: "task_map_get",
    title: "读取任务进展图",
    description:
      "读取全部交付目录及当前焦点交付的完整进展图。指定 deliveryId 可查看其他交付，不改变焦点。",
    input: z.object({ deliveryId }),
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) {
        return { text: "当前 Agent 未绑定工作区，无法定位任务进展图。", isError: true };
      }
      const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
      const plan = await store.getPlan(rootId);
      const selected = plan.deliveries.find((item) => item.id === (input.deliveryId ?? plan.focusDeliveryId));
      if (input.deliveryId && !selected) {
        return { isError: true, text: `未找到交付「${input.deliveryId}」。` };
      }
      const { title, summary, nodes } = selected ?? plan;
      const layers = computePlanLayers(nodes);
      const readyNodeIds = findReadyNodeIds(nodes);
      const progress = summarizePlanProgress(nodes);
      const goal = nodes.find((node) => node.role === "goal");
      return {
        text: JSON.stringify(
          {
            taskRootWorkspaceId: rootId,
            focusDeliveryId: plan.focusDeliveryId,
            deliveryId: selected?.id ?? null,
            deliveries: deliveryDirectory(plan),
            title,
            summary,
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
            nodes,
          },
          null,
          2,
        ),
      };
    },
  });

  const createDeliveryTool = defineAgentTool({
    name: "task_map_create_delivery",
    title: "创建交付",
    description:
      "按约定目标 goal 和验收标准 acceptanceCriteria 新建并聚焦独立交付。可附初始路径 paths；延续已有成果时传 parentDeliveryId，仅关联历史，不引入前置依赖。",
    input: createDeliveryInputSchema,
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) return { text: "当前 Agent 未绑定工作区。", isError: true };
      try {
        const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
        const plan = await store.createDelivery(rootId, input);
        const goalId = plan.nodes.find((node) => node.role === "goal")!.id;
        const readyNodeIds = findReadyNodeIds(plan.nodes);
        return {
          text: `已创建交付「${plan.title}」（deliveryId=${plan.focusDeliveryId}，goalId=${goalId}）。当前就绪路径：${readyNodeIds.join(", ") || "无"}。`,
          structuredContent: { deliveryId: plan.focusDeliveryId, goalId, readyNodeIds, revision: plan.revision },
        };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), isError: true };
      }
    },
  });

  const upsertTool = defineAgentTool({
    name: "task_map_upsert_nodes",
    title: "规划或更新进展图节点",
    description:
      "在指定交付内更新目标、补充路径或调整依赖。独立需求或后续迭代用 task_map_create_delivery 新开交付。",
    input: z.object({
      deliveryId,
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
        const nodes = requireDelivery(plan, input.deliveryId).nodes;
        const progress = summarizePlanProgress(nodes);
        const readyNodeIds = findReadyNodeIds(nodes);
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
    description: "移除指定交付中不再需要的路径并清理依赖引用，已验收交付不可修改。",
    input: z.object({
      deliveryId,
      nodeIds: z.array(z.string().trim().min(1)).min(1),
    }),
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) {
        return { text: "当前 Agent 未绑定工作区。", isError: true };
      }
      try {
        const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
        const plan = await store.removeNodes(rootId, input.nodeIds, input.deliveryId);
        return {
          text: `已移除节点 ${input.nodeIds.join(", ")}（剩余 ${requireDelivery(plan, input.deliveryId).nodes.length} 个节点）。`,
        };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), isError: true };
      }
    },
  });

  const startTool = defineAgentTool({
    name: "task_map_start_node",
    title: "开始执行路径节点",
    description:
      "将指定路径节点标记为执行中（in_progress），可同时绑定负责该节点的 workspaceId、branch 或 workerAgentId。若前置依赖尚未验收通过会被拦截。",
    input: z.object({
      deliveryId,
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
    title: "验证路径节点",
    description:
      "仅验证路径节点（path），为各项自动检查提供结果和 evidence。目标（goal）由 task_map_submit_review 单独提审。",
    input: z.object({
      deliveryId,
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
            .describe("路径节点的验证说明"),
          screenshots: z
            .array(
              z.object({
                path: z.string().trim().min(1).describe("本地真实截图文件的绝对路径（png/jpg/webp/gif）"),
                caption: z.string().trim().optional().describe("该截图的简短说明"),
              }),
            )
            .optional()
            .describe("实机截图列表（服务端会校验文件存在）"),
        })
        .nullable()
        .optional()
        .describe("路径节点的验证报告"),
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
        if (outcome.node.status === "done") {
          const nextReady = findReadyNodeIds(requireDelivery(outcome.plan, input.deliveryId).nodes);
          return {
            text: `路径节点 "${outcome.node.id}" 已通过验证。当前就绪路径：${nextReady.join(", ") || "无"}。`,
            structuredContent: { readyNodeIds: nextReady },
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
        return {
          text: `路径节点 "${outcome.node.id}" 当前为 ${outcome.node.status}。${missingList ? "\n" + missingList : ""}`,
        };
      } catch (err) {
        return {
          text: err instanceof Error ? err.message : String(err),
          isError: true,
        };
      }
    },
  });

  const submitReviewTool = defineAgentTool({
    name: "task_map_submit_review",
    title: "提交目标验收报告",
    description:
      "所有路径完成后，按目标的每条验收标准提交 criteriaResults。自动项须通过并附 evidence，人工项填 passed: false 并附可供评审的预览或对比说明。report.summary 概述成果，report.screenshots 可附真实截图文件路径。",
    input: submitReviewInputSchema,
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) {
        return { text: "当前 Agent 未绑定工作区。", isError: true };
      }
      try {
        const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
        const { plan, gaps } = await store.submitReview(rootId, input, agent.id);
        if (gaps.length) {
          return {
            isError: true,
            text: `目标未提交，尚需处理：\n${gaps.map((gap) => `- ${gap.message}`).join("\n")}`,
            structuredContent: { gaps },
          };
        }
        const goal = requireDelivery(plan, input.deliveryId).nodes.find((node) => node.id === input.nodeId)!;
        const evidenceCount = goal.acceptanceCriteria.filter((criterion) => criterion.evidence?.trim()).length;
        const screenshotCount = goal.report?.screenshots.length ?? 0;
        return {
          text: `目标「${goal.title}」已提交验收，附 ${evidenceCount} 条证据、${screenshotCount} 张截图，等待用户评审。`,
          structuredContent: { nodeId: goal.id, reviewId: goal.reviewId, evidenceCount, screenshotCount },
        };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), isError: true };
      }
    },
  });

  return [getTool, createDeliveryTool, upsertTool, removeTool, startTool, verifyTool, submitReviewTool];
}
