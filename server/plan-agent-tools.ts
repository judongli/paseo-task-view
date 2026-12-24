import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import type { PaseoApi } from "@getpaseo/client";
import { z } from "zod";
import {
  closeThingInputSchema,
  createThingInputSchema,
  decideInputSchema,
  ledgerEntries,
  planThingInputSchema,
  requireThing,
  currentStepIndex,
  stepActionInputSchema,
  submitThingReviewInputSchema,
  thingLedgerStatus,
  LEDGER_LABEL,
  type RouteBook,
  type Thing,
} from "../shared/route-contracts";
import { SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } from "../shared/secretary-contracts";
import { runReflow, type TaskReflow } from "./task-reflow";
import { buildTaskMapDigest } from "./task-map-digest";
import { fetchInactiveWorkerIds } from "./task-map-attachment";
import { dispatchRules } from "./dispatch-modes";
import type { RouteStore } from "./route-store";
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
    "你是本任务唯一的 Leader，跨项目也由你统筹，通过 Paseo 多 Agent 协作派 Worker 执行，不亲自编写业务代码。",
    "进展图是你和用户的共识：用户只看图就该知道目标、现在到哪、卡在谁、每步怎么验，你必须按图推进。图是一份台账，每件事一行，每件事有目标、方案、验收标准和一条有序的路线。步骤默认一条链，每步写成结果句，写清交出什么（handoff）和至少一条验收点；并行的活放进这一步的分工（assignments），不在路线上分叉。步骤做完用 `task_map_step`（action=complete）挂一句结论和证据；对话里定下的方向、取舍当轮用 `task_map_decide` 记下并挂到当时那一步，图上没有的不算定；每次推进后用 `task_map_plan` 的 summary 更新这件事的「现在怎样」（一两句：到哪了、在等谁）。",
    "一件事一条路线，方案定了就用 `task_map_create` 记录目标、方案、验收标准和有序步骤，验收前有新想法就用 `task_map_plan` 在原事上增改步骤、预览或验收标准；要等用户拍板或操作的事，用 `task_map_step` 把等什么一句话写在对应步骤的 waitingOnUser 上，用户答复或自行完成就清掉。",
    "不相干的需求各开一件事，并排推进、各自验收，待办里都在，换话题不丢；同一件事验收通过后要接着做，才新开一件，用 parentThingId 关联上一件。",
    "所有步骤做完并自验后，备齐证据用 `task_map_submit_review` 请用户验收一次，待验收时别为同一件事再提一份。",
    "特殊情况：换做法、目标没变，在原事上用 `task_map_plan` 的 replanFrom 改后面的路——此前走过的脚印保留，系统自动记一条决定，不新开；目标变了，新开一件并用 supersedes 收掉旧的；插进来的急活另开一件，被打断的继续留在图上，用户说先放着才 paused；用户说不做，`task_map_close` 带 reason=dropped。",
    "图上每一件事只有五种结局——在推进；步骤做完就提审；等用户（waitingOnUser，答完清掉）；被取代或确定不做就收掉（开新事传 supersedes，或 `task_map_close` 带 reason：superseded/dropped/paused），收掉时在回复里一句话告知用户，随时可恢复；用户说先放着就暂缓（paused）。没有「先不管」。",
    "",
    ...Object.entries(dispatchRules).map(([mode, rule]) => `- ${mode}：${rule}`),
    "execute 按上面的说明直接办。需要定方案时，在对话里给用户看预览，一起讨论，定了再动手，别用提审代替方案确认。需要用户回答的问题一次问完，附选项和建议。",
    "",
    "手里的事就是进展图上的事，盯到五种结局之一：每轮对话和收到 Worker 回报时回看图上未闭环的事，已获授权且不受阻的先推进，别让一件事卡住其他事。",
    "可逆的小取舍按你的推荐直接做，回复里一句话告知「按 X 做了，不对就说」；只有方向性取舍、不可逆或对外的操作、验收才问用户，问的时候一次问完、附选项和推荐，别把推测当事实、别添新门槛，并把要等的事写在对应步骤的 waitingOnUser 上，用户答复后清掉。",
    "用户漏答或只答了一部分，只追问剩下的未决项，别把建议或沉默当成同意；已解决、已收掉或用户明确暂缓的事别再催；不在进展图上的小事不追不催，用户想知道卡在哪会直接问或看进展图。",
    "",
    "方案模板：目标 goal → 效果预览 preview（截图、示意图、样例输出或可渲染的 app/ui 块，图和块的渲染截图存 screenshots 并标注 criterionIds/focus；Playwright 量取 focus 时须与截图同一时刻、截图前不再滚动或改布局，整窗用 box/viewport，fullPage 须加滚动偏移 (box.x+window.scrollX)/scrollWidth、(box.y+window.scrollY)/scrollHeight；focus 要框证明点本身，比如那段文字、按钮或卡片，不要框整行的布局容器，宽度尽量不超过约 600 CSS px 或截图宽度的 45%，证据本身就很宽时改用 element 截图或拆成多张，样例存 summary）→ 做法 method（使用真实换行和 Markdown 列表，不要写字面 `\\n`）→ 验收标准 acceptanceCriteria（验收点标题 text 写成大白话短句，20 字以内，让用户一看就懂，比如「点重命名后能直接改名」，技术细节、数字、文件名放进 description 或 evidence；每条写 1–2 句大白话 description，人工项写 2–4 步 howToVerify）→ 明确不做什么（写入 method，单独一段以「明确不做：」开头）。",
    "验收报告模板：一句话结论（report.summary 第一句即结论，要短）→ 真实效果证据（report.screenshots 按验收点分组关联 criterionIds，caption 写 15 字内，长解释放验收标准 evidence；focus 须与截图同一时刻量取，fullPage 须加 window.scrollX/window.scrollY 偏移，只框证明点本身且宽度尽量不超过约 600 CSS px 或截图宽度的 45%，过宽时改用 element 截图或拆分多张；辅以真实发出的消息或命令输出），逐条对照方案预览 → 遗留问题（必须提供 report.leftovers，逐条列出，没有遗留就给空数组 []，不要写进 summary）。",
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
const thingId = z.string().trim().min(1).optional().describe("目标事的 ID，默认当前焦点。同时推进多件事时请始终指定。");

function formatWarningsSuffix(warnings: readonly string[]): string {
  return warnings.length ? `\n警告：\n${warnings.map((w) => `- ${w}`).join("\n")}` : "";
}

/** Soft, non-blocking reminder for steps missing a handoff or acceptance criteria. */
function stepSpecReminder(thing: Thing): string {
  const incomplete = thing.steps.filter(
    (step) => step.status !== "done" && (!step.handoff.trim() || step.acceptanceCriteria.length === 0),
  );
  if (!incomplete.length) return "";
  const list = incomplete.map((step) => `${step.title}（${step.id}）`).join("、");
  return `\n提醒：这些步骤还缺「交出什么」（handoff）或验收点，补齐后再推进：${list}。`;
}

/**
 * Every task_map tool receipt ends with the current todo, built by the same function as the
 * message attachment so the Leader always sees one consistent list after acting on the map.
 * One batched directory read flags in-progress steps whose Worker already ended.
 */
async function todoFooter(paseo: PaseoApi, book: Pick<RouteBook, "things">): Promise<string> {
  const inactive = await fetchInactiveWorkerIds(paseo, book);
  return `\n\n${buildTaskMapDigest(book, new Date(), inactive).body}`;
}

function describeRoute(thing: Thing) {
  const current = currentStepIndex(thing);
  return thing.steps.map((step, index) => ({
    index: index + 1,
    current: index === current,
    ...step,
  }));
}

export function createPlanAgentTools(store: RouteStore, reflow?: TaskReflow): AgentToolDefinition[] {
  const fail = (err: unknown) => ({ text: err instanceof Error ? err.message : String(err), isError: true as const });
  const noWorkspace = { text: "当前 Agent 未绑定工作区，无法定位任务进展图。", isError: true as const };

  const getTool = defineAgentTool({
    name: "task_map_get",
    title: "读取任务进展图",
    description: "读取台账（每件事一行：状态、第几步、等你）和选中那件事的完整路线。指定 thingId 可查看其他事，不改变焦点。",
    input: z.object({ thingId }),
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) return noWorkspace;
      try {
        const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
        const book = await store.getBook(rootId);
        const selected = input.thingId ? requireThing(book, input.thingId) : book.things.find(
          (thing) => thing.id === book.focusThingId,
        ) ?? requireThingOrNull(book);
        return {
          text: JSON.stringify({
            taskRootWorkspaceId: rootId,
            revision: book.revision,
            focusThingId: book.focusThingId ?? null,
            ledger: ledgerEntries(book),
            thingId: selected?.id ?? null,
            thing: selected
              ? { ...selected, steps: undefined, route: describeRoute(selected), ledgerStatus: LEDGER_LABEL[thingLedgerStatus(selected)] }
              : null,
            todo: (await todoFooter(paseo, book)).trimStart(),
          }, null, 2),
        };
      } catch (err) {
        return fail(err);
      }
    },
  });

  const createTool = defineAgentTool({
    name: "task_map_create",
    title: "创建一件事",
    description:
      "方案定了，每个独立需求新建一件事：目标 goal、方案 method（真实换行和 Markdown 列表，不要写字面 \\n；「明确不做」单独一段以「明确不做：」开头）、预览 preview（screenshots 标注 criterionIds 及可选 0–1 归一化 focus）、验收标准 acceptanceCriteria（每条写 1–2 句大白话 description，人工项写 2–4 步 howToVerify），以及有序步骤 steps（默认一条链，每步写成结果句、写清 handoff 交出什么、至少一条验收点；并行的活放进该步 assignments）。同一件事验收前用 task_map_plan 在原事上改；验收通过后接着做才新开并传 parentThingId（仅关联历史）。新方案取代旧方案时传 supersedes，旧的会立即收起。",
    input: createThingInputSchema,
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) return noWorkspace;
      try {
        const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
        const warnings: string[] = [];
        const { book, thing } = await store.createThing(rootId, input, warnings);
        if (reflow) void runReflow(() => reflow.decision(book, thing.id, paseo, agent.id));
        const supersededCount = book.things.filter((entry) => entry.supersededBy === thing.id).length;
        return {
          text: `已创建「${thing.title}」（thingId=${thing.id}），路线共 ${thing.steps.length} 步：${thing.steps.map((step) => `${step.id}「${step.title}」`).join(" → ")}。${
            supersededCount ? `已同步收起 ${supersededCount} 件被取代的旧事（superseded）。` : ""
          }${stepSpecReminder(thing)}${formatWarningsSuffix(warnings)}${await todoFooter(paseo, book)}`,
          structuredContent: {
            thingId: thing.id,
            stepIds: thing.steps.map((step) => step.id),
            supersededCount,
            revision: book.revision,
            ...(warnings.length ? { warnings } : {}),
          },
        };
      } catch (err) {
        return fail(err);
      }
    },
  });

  const planTool = defineAgentTool({
    name: "task_map_plan",
    title: "规划或调整路线",
    description:
      "同一件事验收前都在原事上改：目标、方案、验收标准、summary（现在怎样）、预览，以及步骤。steps 按 ID 增改（新 ID 追加到路线末尾）；换做法用 `replanFrom: stepId`——保留此前的脚印，从该步起整段换成 steps 里的新路线，系统自动记一条决定（可用 reason 写原因）。method 使用真实换行和 Markdown 列表，「明确不做」单独一段以「明确不做：」开头。已验收的事不能修改。",
    input: planThingInputSchema,
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) return noWorkspace;
      try {
        const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
        const warnings: string[] = [];
        const { book, thing } = await store.planThing(rootId, input, warnings);
        if (reflow && (input.goal !== undefined || input.acceptanceCriteria !== undefined)) {
          void runReflow(() => reflow.decision(book, thing.id, paseo, agent.id));
        }
        const done = thing.steps.filter((step) => step.status === "done").length;
        return {
          text: `已更新「${thing.title}」（revision=${book.revision}，路线 ${thing.steps.length} 步，已完成 ${done}）。${
            input.replanFrom ? "已保留此前脚印并记下换路线的决定。" : ""
          }${stepSpecReminder(thing)}${formatWarningsSuffix(warnings)}${await todoFooter(paseo, book)}`,
          structuredContent: {
            thingId: thing.id,
            revision: book.revision,
            stepIds: thing.steps.map((step) => step.id),
            ...(warnings.length ? { warnings } : {}),
          },
        };
      } catch (err) {
        return fail(err);
      }
    },
  });

  const stepTool = defineAgentTool({
    name: "task_map_step",
    title: "推进一个步骤",
    description:
      "action=start 开始这一步；action=complete 完成：summary 必填（一句话结论，要短），criteriaResults 逐条给结果和 evidence，可附 evidence、screenshots、leftovers；全部验收点通过且有证据才算完成，否则保持进行中并列出缺项；action=fail 标记失败（reason）。也可只改分工 assignments（整体替换，同一步里并行的几份活，每份可绑定 workerAgentId）或 waitingOnUser（一句话写在等用户什么，传 null 清除）。",
    input: stepActionInputSchema,
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) return noWorkspace;
      try {
        const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
        const outcome = await store.stepAction(rootId, input);
        const { step, thing } = outcome;
        const suffix = `${formatWarningsSuffix(outcome.warnings)}${await todoFooter(paseo, outcome.book)}`;
        const position = `第 ${thing.steps.findIndex((entry) => entry.id === step.id) + 1}/${thing.steps.length} 步`;
        if (step.status === "done") {
          const next = thing.steps.find((entry) => entry.status !== "done");
          return {
            text: `${position}「${step.title}」已完成。${next ? `下一步：${next.title}（${next.id}）。` : "路线已走完，备好证据后可用 task_map_submit_review 提审。"}${suffix}`,
            structuredContent: { thingId: thing.id, stepId: step.id, status: step.status, nextStepId: next?.id ?? null },
          };
        }
        if (step.status === "failed") {
          return { text: `${position}「${step.title}」未通过（failed）：${step.failureReason ?? "存在未通过的验收项"}。${suffix}` };
        }
        const missing = outcome.missingCriteria
          .map((c) => `- [${c.id}] ${c.text}${c.passed ? "（缺少 evidence 证据）" : "（尚未通过）"}`)
          .join("\n");
        return {
          text: `${position}「${step.title}」当前为 ${step.status}。${missing && input.action === "complete" ? `\n${missing}` : ""}${suffix}`,
          structuredContent: { thingId: thing.id, stepId: step.id, status: step.status },
        };
      } catch (err) {
        return fail(err);
      }
    },
  });

  const decideTool = defineAgentTool({
    name: "task_map_decide",
    title: "记一条决定",
    description: "把聊天里定下的方向或取舍按时间记在这件事上，可挂到当时所处的步骤。图上没有的不算定。",
    input: decideInputSchema,
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) return noWorkspace;
      try {
        const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
        const { book, thing } = await store.decide(rootId, input);
        return {
          text: `已记下决定（「${thing.title}」共 ${thing.decisions.length} 条）。${await todoFooter(paseo, book)}`,
          structuredContent: { thingId: thing.id, decisions: thing.decisions.length },
        };
      } catch (err) {
        return fail(err);
      }
    },
  });

  const submitReviewTool = defineAgentTool({
    name: "task_map_submit_review",
    title: "提交验收报告",
    description:
      "所有步骤完成后，按这件事的每条验收标准提交 criteriaResults。自动项须通过并附 evidence，人工项填 passed: false 并附真实自验 evidence 供用户把关。report.summary 第一句就是一句话结论（要短），必须提供 report.leftovers（遗留问题逐条列出，没有遗留就给 []，不要再写进 summary）。report.screenshots 按验收点分组关联（criterionIds，使用不同文件路径），caption 写 15 字内（不要写成长解释，解释放在验收标准的 evidence 里）；每张可附可选 focus（0–1 归一化关键区域；Playwright 的 locator.boundingBox() 返回相对当前视口坐标，整窗截图用 box 除 viewport 宽高，fullPage 截图必须先加滚动偏移 x = (box.x + window.scrollX) / scrollWidth、y = (box.y + window.scrollY) / scrollHeight，element 截图不需要 focus，不要用图片像素除；截图前不要再滚动或改变布局，focus 要和截图同一时刻量取；focus 要框证明点本身，比如那段文字、按钮或卡片，不要框整行的布局容器，宽度尽量不超过约 600 CSS px，或截图宽度的 45%，证据本身就很宽时，改用 element 截图，或者拆成几张截图分别标注）。",
    input: submitThingReviewInputSchema,
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) return noWorkspace;
      try {
        const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
        const { book, thing, gaps, warnings } = await store.submitReview(rootId, input, agent.id);
        const warningSuffix = formatWarningsSuffix(warnings);
        if (gaps.length) {
          return {
            isError: true,
            text: `未提交，尚需处理：\n${gaps.map((gap) => `- ${gap.message}`).join("\n")}${warningSuffix}`,
            structuredContent: { gaps, ...(warnings.length ? { warnings } : {}) },
          };
        }
        if (reflow) void runReflow(() => reflow.submitted(book, thing.id));
        const evidenceCount = thing.acceptanceCriteria.filter((criterion) => criterion.evidence?.trim()).length;
        const screenshotCount = thing.report?.screenshots.length ?? 0;
        return {
          text: `「${thing.title}」已提交验收，附 ${evidenceCount} 条证据、${screenshotCount} 张截图，等待用户评审。${warningSuffix}${await todoFooter(paseo, book)}`,
          structuredContent: {
            thingId: thing.id,
            reviewId: thing.reviewId,
            evidenceCount,
            screenshotCount,
            ...(warnings.length ? { warnings } : {}),
          },
        };
      } catch (err) {
        return fail(err);
      }
    },
  });

  const closeTool = defineAgentTool({
    name: "task_map_close",
    title: "收起或恢复一件事",
    description:
      "把一件事收起（带 reason）或恢复（reopen: true）。收起保留全部步骤、决定与报告、不再计入待办，但事情要有明确的结局：superseded＝旧方案被新事取代（开新事时直接用 task_map_create 的 supersedes 一步到位）；dropped＝确认不做了；paused＝用户明确说先放着（待办里以「暂缓」显示）。收起后在回复里一句话告知用户，可随时恢复；恢复会自动清除 reason 和取代关系。",
    input: closeThingInputSchema,
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) return noWorkspace;
      try {
        const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
        const { book, thing } = await store.closeThing(rootId, input);
        const label = thing.title.trim() || thing.id;
        return {
          text: input.reopen
            ? `已恢复「${label}」（thingId=${thing.id}），原因标记已清除。${await todoFooter(paseo, book)}`
            : `已收起「${label}」（thingId=${thing.id}，原因：${thing.closeReason}），步骤与报告已保留，随时可恢复。${await todoFooter(paseo, book)}`,
          structuredContent: {
            thingId: thing.id,
            closed: Boolean(thing.closedAt),
            closeReason: thing.closeReason ?? null,
            supersededBy: thing.supersededBy ?? null,
            revision: book.revision,
          },
        };
      } catch (err) {
        return fail(err);
      }
    },
  });

  return [getTool, createTool, planTool, stepTool, decideTool, submitReviewTool, closeTool];
}

function requireThingOrNull(book: RouteBook): Thing | undefined {
  return book.things.length ? requireThing(book) : undefined;
}
