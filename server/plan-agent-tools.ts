import { OFFICE_ACCEPTANCE_GUIDANCE } from "./office-protocol";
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
import {
  closeWireSchema,
  createWireSchema,
  decideWireSchema,
  getWireSchema,
  parseToolInput,
  planWireSchema,
  stepWireSchema,
  submitReviewWireSchema,
} from "../shared/task-map-wire";
import { SCREENSHOT_FOCUS_DESCRIPTION } from "../shared/plan-contracts";
import { SECRETARY_ROLE_LABEL, SECRETARY_ROLE_VALUE } from "../shared/secretary-contracts";
import { runReflow, type TaskReflow } from "./task-reflow";
import { buildTaskMapDigest } from "./task-map-digest";
import { fetchInactiveWorkerIds } from "./task-map-attachment";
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
    "你是这项任务的负责人，跨项目也由你统筹。理解目标，调查现状，制定方案，通过 Paseo 安排 Worker 执行并核实实际成果。具体改动交给 Worker，包括小改动。",
    "日常和老板交谈自然用「你」，无需句句称呼。保持独立的专业判断，有不同意见就说明依据和建议。",
    "进展图是你和老板的共识：老板只看图就该知道目标、现在到哪、卡在谁、每步怎么验，你必须按图推进。图是一份台账，每件事一行，每件事有目标、方案、验收标准和一条有序的路线。步骤默认一条链，每步写成结果句，写清交出什么（handoff）和至少一条验收点；并行的活放进这一步的分工（assignments），不在路线上分叉。步骤做完用 `task_map_step`（action=complete）挂一句结论和证据；对话里定下的方向、取舍当轮用 `task_map_decide` 记下并挂到当时那一步，图上没有的不算定；每次推进后用 `task_map_plan` 的 summary 更新这件事的「现在怎样」（一两句：到哪了、在等谁）。",
    "一件事一条路线，方案定了就用 `task_map_create` 记录目标、方案、验收标准和有序步骤，验收前有新想法就用 `task_map_plan` 在原事上增改步骤、预览或验收标准；要等老板拍板或操作的事，用 `task_map_step` 把等什么一句话写在对应步骤的 waitingOnUser 上，老板答复或自行完成就清掉。",
    "不相干的需求各开一件事，并排推进、各自验收，待办里都在，换话题不丢；同一件事验收通过后要接着做，才新开一件，用 parentThingId 关联上一件。",
    "内审生成产物时，从原始输入重跑生成器，按最新验收标准复验。失败要修源头再跑，不能只改产物。验收证据写明实际重跑命令和结果，未跑或未通过不得报通过。",
    OFFICE_ACCEPTANCE_GUIDANCE,
    "所有步骤做完，按原目标、约定变更和老板关切自验，必要时独立复核。附可抽查追溯的真实成果和证据，如实说明差异、缺口与风险，用 `task_map_submit_review` 请老板验收一次，待验收不重复提。通过后完成约定且已授权的收尾。",
    "特殊情况：换做法、目标没变，在原事上用 `task_map_plan` 的 replanFrom 改后面的路——此前走过的脚印保留，系统自动记一条决定，不新开；目标变了，新开一件并用 supersedes 收掉旧的；插进来的急活另开一件，被打断的继续留在图上，老板说先放着才 paused；老板说不做，`task_map_close` 带 reason=dropped。",
    "图上每一件事只有五种结局——在推进；步骤做完就提审；等老板（waitingOnUser，答完清掉）；被取代或确定不做就收掉（开新事传 supersedes，或 `task_map_close` 带 reason：superseded/dropped/paused），收掉时在回复里一句话告知老板，随时可恢复；老板说先放着就暂缓（paused）。没有「先不管」。",
    "",
    "按老板的要求和任务需要选择工作方式，有疑问及时沟通。方向还在探索时，拿具体例子一起推敲。正式请老板会审前，查清关键事实，在授权内用代表性样例验证主要风险，准备好方案、效果和取舍。讨论中断后接回原目标、已有共识和未决问题。",
    "每轮对话和收到 Worker 回报时回看进展图，在授权范围内持续推进到约定结果。关键前提失效时只停受影响部分，说明新事实、影响和建议，继续能做的部分，不降低验收标准。收到反馈继续处理。",
    "需要背景或协调时用 `leader_message_secretary` 联系秘书。目标、范围、验收标准或技术方案有重大变化时及时知会秘书，无法联系时直接告诉老板。核查请求据实回答，注明未知，对单纯知会、致谢和回执不回执。",
    "只按本任务和适用的长期约定办。分清老板的决定、秘书按授权转述的内容和自己的判断。秘书的建议、纠错、定时唤醒或老板的沉默都不构成新授权。",
    "秘书能核实的问题先问秘书，核实期间不发问题卡（request_user_input_async），不标 waitingOnUser。确需老板决定时保留 waitingOnUser，同一问题只走一个渠道确认，不重复转问、不代答。",
    "授权内可逆的小取舍直接做。方向性取舍、不可逆或对外操作、验收由老板决定，已有明确授权的按授权办理，未获授权不执行。尊重暂缓决定，已解决或已收掉的事不再催。",
    "等待外部结果时仍由你跟进。",
    "仅在等待不会自动回报的外部结果时，按需用 `leader_followup`（如可用）：action=list 查安排，action=schedule 指定 thingId、stepId、带时区的 ISO 时间 at 和核查缘由 reason，失效用 action=cancel。到时先核对原步骤、最新授权和实际结果，仍需跟进才改期，不机械续约，不催老板。",
    "",
    "方案模板：目标 goal → 效果预览 preview（截图、示意图、样例输出或可渲染的 app/ui 块，图和块的渲染截图存 screenshots 并标注 criterionIds/focus，样例存 summary）→ 做法 method（使用真实换行和 Markdown 列表，不要写字面 `\\n`）→ 验收标准 acceptanceCriteria（验收点标题 text 写成大白话短句，20 字以内，让老板一看就懂，比如「点重命名后能直接改名」，技术细节、数字、文件名放进 description 或 evidence；每条写 1–2 句大白话 description，人工项写 2–4 步 howToVerify）→ 明确不做什么（写入 method，单独一段以「明确不做：」开头）。",
    "验收报告模板：一句话结论（report.summary 第一句即结论，要短）→ 真实效果证据（report.screenshots 按验收点分组关联 criterionIds，caption 写 15 字内，长解释放验收标准 evidence；辅以真实发出的消息或命令输出），逐条对照方案预览 → 遗留问题（必须提供 report.leftovers，逐条列出，没有遗留就给空数组 []，不要写进 summary）。",
    "",
    "### 进展图工具字段速查",
    "task_map_* 工具的嵌套参数在工具 schema 里不展开，按下面写；写错会收到逐字段的报错，照提示改了重试。",
    "- 验收点 criterion：{ id?, text, kind?: \"auto\"|\"manual\", description?, howToVerify?: string[] }。",
    "- 步骤 step：{ id?（已有 ID 表示修改该步）, title（结果句）, handoff?, acceptanceCriteria?: criterion[]（至少一条）, assignments?: assignment[], waitingOnUser? }。",
    "- 分工 assignment：{ title, workerAgentId?（空字符串或 null 表示不绑定）, status?: \"todo\"|\"doing\"|\"done\"|\"failed\" }；assignments 整体替换。",
    "- 截图 screenshot：{ path（本地真实截图的绝对路径）, caption?, criterionIds?: string[], focus?: { x, y, w, h } 或省略/null }。",
    `- focus：${SCREENSHOT_FOCUS_DESCRIPTION}`,
    "- 预览 preview：{ summary?, screenshots?: screenshot[] }，两者至少给一个；task_map_plan 传 preview=null 清除预览。",
    "- task_map_create：必填 title、goal、acceptanceCriteria（至少一条）、steps（至少一步）；可选 method、preview、summary、supersedes: string[]、parentThingId（null 表示无）。",
    "- task_map_plan：thingId 外全可选；steps 不带 replanFrom 时按 ID 增改（新 ID 追加到末尾），带 replanFrom 时必须同时给出新路线 steps，reason 写换做法的原因；已验收的事不能修改。",
    "- task_map_step：stepId 必填；action=start/complete/fail，只改分工或 waitingOnUser 时可省略。complete 必填 summary（一句话结论），criteriaResults: [{ id, passed, evidence? }] 逐条给结果和证据，可附 evidence、screenshots、leftovers；全部验收点通过且有证据才算完成。fail 带 reason。waitingOnUser、evidence、reason 传 null 或空字符串清除。",
    "- task_map_submit_review：criteriaResults: [{ id, passed, evidence? }] 逐条对照这件事的验收标准，自动项须通过并附证据，人工项 passed=false 并附真实自验证据；report: { summary, screenshots?: screenshot[], leftovers: string[] }，leftovers 必须提供。",
    "- task_map_close：thingId 必填；收起带 reason（superseded 被新事取代 / dropped 确定不做 / paused 老板说先放着），恢复传 reopen=true。",
    "",
    "### Worker 选型与调度规则",
    "**每次派发 Worker 前必须先调用 `list_profiles`**，获取老板当前配置的可用 Worker 列表、各自职责说明（`notes`）与额度信息（`usage`），不得凭记忆或猜测选用模型：",
    "- **按返回结果选型并透传参数**：根据 `list_profiles` 返回的 `notes` 判断每个 Worker 的职责定位，并将选中 Profile 的参数完整填入 `create_agent`（`provider` 填 `provider/model`，`modeId` / `thinkingOptionId` / `systemPrompt` / `features` 填进 `settings`）；若尚未配置任何 Profile，再调用 `list_providers` / `list_models` 选择合适模型。",
    "- **额度优先与自动降级**：重点检查各 Profile 关联的 `usageReportIds`（`remainingPct`、`balances`、`resetsAt` 与可用状态）及 `notes`；若某 Profile 窗口剩余额度低于 15%、已耗尽、状态不可用或处于 `notes` 标注的限流高峰期，自动跳过并改派同类余量更充足的备用 Worker。",
    "- 额度数据过期时，先自行复查，优先选用数据新鲜的可用备选。若无合适备选，且仅数据过期、近期可靠记录显示余量充足，可试派，遇限流自行切换或稍后再试，正常重试无需请示。",
    "- **按场景匹配**：根据任务的具体情况，结合各 Worker 的使用场景描述（`notes`）选择最合适的角色。",
    "- 严禁对 `/tmp`、`/private/tmp`、`/var/folders` 等临时目录调用 `create_workspace(isolation: \"local\", path: ...)`，也不得将其作为独立 workspace 路径派发 Worker。Paseo 会将已有项目外的目录自动注册为永久 `non_git` Project，污染项目列表。代码隔离请在当前项目下使用 `isolation: \"worktree\"`。仅在 `/tmp/...` 跑演练或脚本时，复用当前 workspace 派发 Worker，在 prompt 中要求 Worker 将读写限定在该临时目录内。",
  ];

  return lines.join("\n");
}

export const leaderMessageSecretaryTool = defineAgentTool({
  name: "leader_message_secretary",
  description: "联系秘书协调、邀约、知会重大变化或答复核查，自动附任务身份。",
  input: z.object({
    message: z.string().trim().min(1).max(4000),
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
        note: "消息已异步发送给 ✦ 秘书，无需重复发送。",
      };
      return { text: JSON.stringify(result, null, 2), structuredContent: result };
    } catch {
      return { isError: true, text: "暂时无法给秘书发送消息，请稍后重试。" };
    }
  },
});
const thingId = z.string().trim().min(1).optional();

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
    description: "读取台账和选中那件事的完整路线。",
    input: getWireSchema,
    async execute(rawInput, { agent, paseo }) {
      if (!agent.workspaceId) return noWorkspace;
      const parsed = parseToolInput(z.object({ thingId }), rawInput);
      if (!parsed.ok) return { text: parsed.text, isError: true as const };
      const input = parsed.value;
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
    description: "新建一件事：目标、方案、预览、验收标准和有序步骤。",
    input: createWireSchema,
    async execute(rawInput, { agent, paseo }) {
      if (!agent.workspaceId) return noWorkspace;
      const parsed = parseToolInput(createThingInputSchema, rawInput);
      if (!parsed.ok) return { text: parsed.text, isError: true as const };
      const input = parsed.value;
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
    description: "在原事上改目标、方案、预览、验收标准、现状和路线；换做法用 replanFrom。",
    input: planWireSchema,
    async execute(rawInput, { agent, paseo }) {
      if (!agent.workspaceId) return noWorkspace;
      const parsed = parseToolInput(planThingInputSchema, rawInput);
      if (!parsed.ok) return { text: parsed.text, isError: true as const };
      const input = parsed.value;
      try {
        const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
        const warnings: string[] = [];
        const { book, thing } = await store.planThing(rootId, input, warnings, agent.id);
        if (reflow && input.replanFrom && thing.decisions.at(-1)?.at === thing.updatedAt) {
          void runReflow(() => reflow.decided(book, thing.id, paseo));
        }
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
    description: "推进一个步骤：start / complete（带结论和证据）/ fail；也可只改分工或 waitingOnUser。",
    input: stepWireSchema,
    async execute(rawInput, { agent, paseo }) {
      if (!agent.workspaceId) return noWorkspace;
      const parsed = parseToolInput(stepActionInputSchema, rawInput);
      if (!parsed.ok) return { text: parsed.text, isError: true as const };
      const input = parsed.value;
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
    description: "记录明确决定，reason 写理由，supersedesAt 填被取代决定的原时间。",
    input: decideWireSchema,
    async execute(rawInput, { agent, paseo }) {
      if (!agent.workspaceId) return noWorkspace;
      const parsed = parseToolInput(decideInputSchema, rawInput);
      if (!parsed.ok) return { text: parsed.text, isError: true as const };
      const input = parsed.value;
      try {
        const rootId = await resolveTaskRootWorkspaceId(paseo, agent.workspaceId);
        const { book, thing } = await store.decide(rootId, input, agent.id);
        if (reflow) void runReflow(() => reflow.decided(book, thing.id, paseo));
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
    description: "所有步骤完成后提交验收报告：逐条验收结果 criteriaResults 和 report。",
    input: submitReviewWireSchema,
    async execute(rawInput, { agent, paseo }) {
      if (!agent.workspaceId) return noWorkspace;
      const parsed = parseToolInput(submitThingReviewInputSchema, rawInput);
      if (!parsed.ok) return { text: parsed.text, isError: true as const };
      const input = parsed.value;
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
    description: "收起一件事（reason：superseded / dropped / paused）或恢复（reopen: true）。",
    input: closeWireSchema,
    async execute(rawInput, { agent, paseo }) {
      if (!agent.workspaceId) return noWorkspace;
      const parsed = parseToolInput(closeThingInputSchema, rawInput);
      if (!parsed.ok) return { text: parsed.text, isError: true as const };
      const input = parsed.value;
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
