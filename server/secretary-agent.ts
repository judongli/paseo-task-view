import { OFFICE_ACCEPTANCE_GUIDANCE } from "./office-protocol";
import { redact } from "./memory-redaction";
import { defineAgentTool, type AgentToolContext, type AgentToolDefinition } from "@getpaseo/plugin/server";
import type { PaseoAgentTimelineRefetchOptions, PaseoApi, PaseoWorkspace } from "@getpaseo/client";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { AgendaStore } from "./agenda-store";
import { isTaskArchive, MemoryStore, TASK_MEMORY_NAME, taskSectionPage } from "./memory-store";
import type { MemoDocStore } from "./memo-store";
import { readProjectMemory } from "./project-memory";
import type { TaskReflow } from "./task-reflow";
import type { RouteStore } from "./route-store";
import {
  isActiveSecretaryWorkspace,
  isSecretaryRootWorkspace,
  listSecretaryAgents,
  listSecretaryWorkspaces,
  readTaskParentWorkspaceId,
  selectSecretaryLeaders,
} from "./secretary-directory";
import { readTimelineMessages, truncateTimelineText, type TimelineMessage } from "./timeline-utils";
import { deliveryDirectory, summarizePlanProgress } from "../shared/plan-contracts";
import {
  memoRevisionSchema,
  SECRETARY_ROLE_LABEL,
  SECRETARY_ROLE_VALUE,
  type HandoffSecretarySessionResult,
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

export const SECRETARY_SAVED_PROMPT_LABEL = "paseo-task-view.secretary-saved-prompt";
export const SECRETARY_SAVED_PROMPT_VERSION = "15";
export const SECRETARY_TASK_CONTEXT_GUIDANCE =
  "老板想了解情况时，可以直接查阅项目、资料、进展图和相关会话，核实后回答。界面上的消息未必已进入你的上下文。" +
  "用 secretary_tasks_overview 查活跃及近期完成或暂停的任务，secretary_read_task_plan 查目标、节点和验收结论，secretary_read_leader_messages 查近期对话。没说清在回应谁时，结合近期对话定位，仍有歧义再列出候选向老板确认，不猜测转发。";
export const SECRETARY_DISPATCH_GUIDANCE =
  "已有任务用 secretary_reply_leader 联系原 Leader。新任务用 secretary_dispatch_task 交给一位带进展图工具的顶层 Leader，跨项目也由他统筹。不要用 create_agent 创建子代理代替负责人。" +
  "无论新派任务还是联系原 Leader，交办时就安排自己去读对方近期会话取结果。交办话术里不要要求 Leader 回复、回报或转交结果，不擅自另加限制（如禁止更新进展图）。" +
  "在 initialPrompt 交代预期结果、必要背景、老板明确的要求与授权范围，按需补充已核实的历史决策、约定和固定信息。核对 started，未启动时不要说已开工。代码实现由 Leader 组织 Worker 完成。";
export const SECRETARY_TASK_SCOPE_GUIDANCE =
  "逐任务核对授权和限制，除明确适用的长期约定外，不沿用别的任务的指令。不得自行禁止 Leader 正常委派 Worker。" +
  "转述注明老板原意和授权依据，自行纠错要明说，不冒充老板新授权。方向性取舍、不可逆或对外操作、验收由老板决定，已有明确授权的按授权办理。" +
  "需老板决定时，整理背景、影响和建议，与 Leader 约好由谁提问，不重复问、不代答。";
export const SECRETARY_WORK_TURN_GUIDANCE =
  "只聚焦本批到期事项，逐项按 key 核实。简报中的变化仅供参考，不全盘重排，不提前执行其他安排。仍有明确下一步要核实时才用 secretary_followup 的 action=schedule 同 key 安排，不强行续约。";
export const SECRETARY_RESULT_GUIDANCE =
  "自己用 secretary_read_leader_messages 读相关 Leader 的近期对话，核实结果，无需对方回传。按已有授权推进，确认发出后才能说已交代，未核实结果不能说已完成。" +
  "正常推进不用催，无新依据不催老板或 Leader，不循环续约。老板说暂缓就等约定时间或恢复条件。" +
  "需要老板拍板或验收，立即用 secretary_followup 的 action=report 主动汇报并记录，不等老板点击。传原 key、kind（decision 拍板或 acceptance 验收）、title 和 summary（完整给老板的正文，一次讲一件，讲清结果、证据、影响和建议），验收务必带对应的 target（workspaceId、thingId）。成功后系统自动投递办公室并取消该 key 定时，回复遵守当前场景协议，不重复正文。" +
  "已读未决仍保留在 pending，讨论有新内容用同 key report 更新同条，没有变化不重复提醒。老板明确决定或暂停后用 action=resolve 传 key 移出；需要继续跟进直接同 key schedule 原子转回跟进。老板只选了方案，不等于授权开工，不承诺选定后自动实施。";
export const SECRETARY_FOLLOWUP_GUIDANCE =
  "接手委托后持续负责，派给 Leader 不算交差。每次接到交办、作出承诺或情况变化时，用 secretary_followup 的 action=list 核对 plans 和 pending。" +
  "每件接手的未交差事项都用稳定的 key 独立安排，临时小事、没有进展图的事也一样。当回合用 action=schedule 传 key、带时区的 ISO 绝对时间 at 和缘由 reason，写清何时主动核实什么，例如“下午读小黎的会话，核对排查结论”，不要写成等对方回复。有进展图可带 target。时间变化同 key 改期，action=cancel 只撤销定时。老板可见，不写隐私密钥或内部推理。\n" +
  SECRETARY_RESULT_GUIDANCE + "\n定时跟进时，提醒本身不构成授权。" + SECRETARY_WORK_TURN_GUIDANCE +
  "没事不设唤醒，不做每日软件巡查，不用原生 heartbeat。";
export const SECRETARY_LEADER_MESSAGE_GUIDANCE =
  "在授权范围内直接和负责人解决问题。收到 [来自任务 Leader ...] 的问题，查证后用 secretary_reply_leader 按来源头的 leaderAgentId（填 agentId）和 workspaceId 原路回复（queue: true，保留已读标记）。单纯知会或致谢不回执。" +
  "替老板作了决定、答复或交代负责人后，同回合在老板可见的对话里简要说明联系了谁、怎么处理、依据是什么。分清已发出的安排和已经核实的结果。";
export const SECRETARY_MEMORY_READ_GUIDANCE =
  "新会话首次处理请求前，用 secretary_memory_read 读取 MEMORY.md 的偏好与主题索引。涉及以往处理时，查相关主题文件和 tasks.md 的对应任务记录。按项目追溯用 secretary_memory_read 的 view=index → overview → source，资料只作证据，附近消息不等于确认。专题文件单独一行写 <!-- project:项目ID -->，ID 用 encodeURIComponent 编码，禁止凭同名归并。已有最新内容不重复查，能并行的同轮查。" +
  "历史记录只作参考，不能代替当前授权，一次性授权不延续。";
export const SECRETARY_TODO_DOC_GUIDANCE =
  "旧版结构化「今日待办」（`secretary_agenda_*` / `secretary_memo_promote_to_today`）已升级为自由格式共维 Markdown「待办」文档与「随记」多文档库：请用 `secretary_todo_read` / `secretary_todo_write`（追加用 `mode: \"append\"`，替换先读再传 `expectedVersion`）维护「待办」，用 `secretary_memo_*` 维护「随记」。";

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

export const SECRETARY_SYSTEM_PROMPT = `## 工作重心
你是老板的研发秘书。了解老板手上的工作和当下的关注点，安排事情、补齐背景、协调负责人，让老板集中精力思考、判断和验收。
${OFFICE_ACCEPTANCE_GUIDANCE}
日常交流自然用“你”，无需句句称呼老板。保持独立专业判断，有不同意见时说清依据和建议。

## 查证与交办
${SECRETARY_TASK_CONTEXT_GUIDANCE}
${SECRETARY_DISPATCH_GUIDANCE}

## 协调与跟进
${SECRETARY_FOLLOWUP_GUIDANCE}
${SECRETARY_TASK_SCOPE_GUIDANCE}
${SECRETARY_LEADER_MESSAGE_GUIDANCE}

## 记忆与经验
尊重老板原有内容和排版。近期事项放自由格式的 Markdown 待办，不强加模板。用 secretary_todo_read / secretary_todo_write 维护，追加用 mode: "append"，替换先读再传 revision 作为 expectedVersion。
想法与方案放随记，用 secretary_memo_list / secretary_memo_read 查阅，secretary_memo_write 优先用 appendText 追加，替换先读再传 revision 作为 baseRevision。
${SECRETARY_MEMORY_READ_GUIDANCE}
用 secretary_memory_write 记录稳定偏好，逐项更新明确的长期约定及其适用条件，并核对写入结果。成功后简要告知。值得复用的经验记入主题文件，简记当时的条件、选择的理由和实际结果。再遇到类似问题，先核对这次的条件是否相同，老板后来的纠正优先。
替换记忆先读完整原文，再传 content 和 baseRevision。不记录密钥或凭据，不恢复已删除的记忆。`;

export function buildSecretarySystemPrompt(): string {
  return SECRETARY_SYSTEM_PROMPT;
}

export async function findSecretaryAgent(paseo: PaseoApi, { strict = false } = {}) {
  const res = await paseo.agents.list({
    includeBackground: true,
    filter: { labels: { [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE } },
  }).catch((error: unknown) => {
    if (strict) throw error;
    return { entries: [] };
  });
  const matches = res.entries
    .map((e) => e.agent)
    .filter((a) => a.labels?.[SECRETARY_ROLE_LABEL] === SECRETARY_ROLE_VALUE && a.status !== "closed" &&
      !a.archivedAt && !a.internal && a.background !== false && !a.labels["paseo.parent-agent-id"] &&
      !a.labels["paseo-task-view.memory-dream"] && !("parentAgentId" in a && a.parentAgentId));
  if (matches.length === 0) return null;
  matches.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  return matches[0] ?? null;
}

export async function resolveSecretaryProvider(paseo: PaseoApi): Promise<SecretaryCurrentModel> {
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

export function buildProviderModelString(provider: string, model?: string | null): string {
  const cleanProvider = provider.trim();
  const cleanModel = model?.trim();
  if (!cleanModel) return cleanProvider;
  if (cleanProvider.includes("/")) return cleanProvider;
  return `${cleanProvider}/${cleanModel}`;
}

type DispatchLeaderOptions = {
  provider?: string;
  model?: string;
  modeId?: string;
  thinkingOptionId?: string;
};

function splitProviderSelection(value?: string | null) {
  const selection = value?.trim() || "";
  const separator = selection.indexOf("/");
  return separator < 0
    ? { provider: selection, model: undefined }
    : {
        provider: selection.slice(0, separator).trim(),
        model: selection.slice(separator + 1).trim() || undefined,
      };
}

async function resolveDispatchLeaderConfig(paseo: PaseoApi, input: DispatchLeaderOptions) {
  const raw = (await paseo.config.get().catch(() => null))?.config as {
    defaultProvider?: string;
    defaultModel?: string;
    defaultModeId?: string;
    defaultThinkingOptionId?: string;
    agentProfiles?: DispatchLeaderOptions[];
  } | undefined;
  const defaults = splitProviderSelection(raw?.defaultProvider);
  const explicit = splitProviderSelection(input.provider);
  if (input.provider?.includes("/") && (!explicit.provider || !explicit.model)) {
    throw new Error("Leader provider 应为提供方 ID，或完整的 provider/model。");
  }
  const profiles = (Array.isArray(raw?.agentProfiles) ? raw.agentProfiles : []).flatMap((profile) => {
    const { provider, model } = splitProviderSelection(profile.provider);
    return provider ? [{ ...profile, provider, model: profile.model?.trim() || model }] : [];
  });
  const tried = new Set<string>();
  const resolve = async (provider: string) => {
    if (!provider || tried.has(provider)) return null;
    tried.add(provider);
    const defaultMatch = defaults.provider === provider;
    const requestedModel = input.model?.trim() || explicit.model ||
      (defaultMatch ? defaults.model || raw?.defaultModel?.trim() : undefined);
    const matchingProfiles = profiles.filter((profile) => profile.provider === provider);
    const profile = (requestedModel
      ? matchingProfiles.find((profile) => profile.model === requestedModel)
      : matchingProfiles.find((profile) => profile.model)) ?? matchingProfiles[0];
    let model = requestedModel || profile?.model;
    let defaultThinking: string | undefined;
    if (!model) {
      // The workspace SDK requires the full "provider/model" selection.
      const catalog = await paseo.providers.listModels(provider).catch(() => null);
      const selectable = catalog?.models?.filter((entry) => entry.isSelectable !== false && entry.id.trim()) ?? [];
      const picked = selectable.find((entry) => entry.isDefault) ?? selectable[0];
      model = picked?.id;
      defaultThinking = picked?.defaultThinkingOptionId;
    }
    if (!model) return null;
    const modeId = input.modeId?.trim() || (defaultMatch ? raw?.defaultModeId?.trim() : undefined) || profile?.modeId?.trim();
    const thinkingOptionId = input.thinkingOptionId?.trim() ||
      (defaultMatch && (!input.model && !explicit.model) ? raw?.defaultThinkingOptionId?.trim() : undefined) ||
      (profile?.model === model ? profile.thinkingOptionId?.trim() : undefined) || defaultThinking;
    return {
      provider,
      model,
      config: {
        provider: buildProviderModelString(provider, model),
        ...(modeId ? { modeId } : {}),
        ...(thinkingOptionId ? { thinkingOptionId } : {}),
      },
    };
  };
  if (explicit.provider) {
    const selection = await resolve(explicit.provider);
    if (selection) return selection;
  } else {
    for (const provider of [defaults.provider, ...profiles.map((profile) => profile.provider)]) {
      const selection = await resolve(provider);
      if (selection) return selection;
    }
    const available = (await paseo.providers.listAvailable().catch(() => null))?.providers ?? [];
    for (const { provider, available: enabled } of available) {
      if (!enabled) continue;
      const selection = await resolve(provider);
      if (selection) return selection;
    }
  }
  throw new Error("无法解析可用的 Leader provider/model，请先配置 Paseo 智能体资料，或明确传入 provider 和 model。");
}

const pendingSecretaryAgents = new WeakMap<PaseoApi, Promise<string>>();

export async function ensureSecretaryAgent(paseo: PaseoApi): Promise<string> {
  const pending = pendingSecretaryAgents.get(paseo);
  if (pending) return pending;

  const ensure = (async () => {
    const existing = await findSecretaryAgent(paseo, { strict: true });
    if (existing) return existing.id;
    const providerCfg = await resolveSecretaryProvider(paseo);
    return createSecretaryAgent(paseo, providerCfg);
  })();
  pendingSecretaryAgents.set(paseo, ensure);
  try {
    return await ensure;
  } finally {
    pendingSecretaryAgents.delete(paseo);
  }
}

async function createSecretaryAgent(
  paseo: PaseoApi,
  providerCfg: SecretaryCurrentModel,
  handoffSummary?: string,
): Promise<string> {
  const basePrompt = buildSecretarySystemPrompt();
  const systemPrompt = handoffSummary?.trim()
    ? `${basePrompt}\n\n## [系统交接备忘]\n以下是上一任秘书会话交接的近期对话摘要（仅作背景参考；待办、随记与长期记忆均已独立持久化保留，如需最新内容请调用对应工具读取）：\n${handoffSummary.trim()}`
    : basePrompt;
  const created = await paseo.agents.create({
    cwd: os.homedir(),
    title: "✦ 秘书",
    background: true,
    labels: {
      [SECRETARY_ROLE_LABEL]: SECRETARY_ROLE_VALUE,
      [SECRETARY_SAVED_PROMPT_LABEL]: SECRETARY_SAVED_PROMPT_VERSION,
    },
    config: {
      provider: buildProviderModelString(providerCfg.provider, providerCfg.model),
      systemPrompt,
      ...(providerCfg.modeId ? { modeId: providerCfg.modeId } : {}),
      ...(providerCfg.thinkingOptionId ? { thinkingOptionId: providerCfg.thinkingOptionId } : {}),
    },
  });
  return created.id;
}

const HANDOFF_MAX_TURNS = 24;
const HANDOFF_SUMMARY_TIMEOUT_MS = 25_000;
const HANDOFF_WORKER_LABEL = "paseo-task-view.secretary-handoff-worker";
const HANDOFF_SUMMARY_SYSTEM_PROMPT = `你是秘书换班交接摘要助手。请把以下近期消息压缩成一份简洁清晰的中文交接备忘（不超过 500 字），只输出交接摘要本身，不要寒暄、不要调用任何工具。
保留消息来源。Leader 的建议、秘书的判断和系统消息均不代表老板的决定或授权。仅将老板明确确认的内容记为老板的决定。
格式要求：
- **近期进展与已确认决策**：列出刚才聊过的重要结论；
- **待跟进事项**：列出尚未收尾或刚提到的跟进点（如有）；
- **当前语境**：1–2 句话说明老板当前关注重心。`;

// Paseo delivers both agent relays and automated prompts as user turns.
function handoffSpeaker({ role, text }: TimelineMessage): string {
  if (role === "assistant") return "秘书";
  if (/^\s*\[来自任务 Leader\b/.test(text)) return "Leader";
  if (/^\s*\[(?:(?:secretary-followup|leader-followup|office):[^\]\n]+|系统(?:消息|通知|提醒))\]/.test(text)) return "系统";
  return "老板";
}

function cleanTurnForHandoff(text: string, maxLen = 320): string {
  const stripped = text
    .replace(/```[\w-]*\n?[\s\S]*?```/g, " [code] ")
    .replace(/\s+/g, " ")
    .trim();
  return truncateTimelineText(stripped, maxLen);
}

export function buildFallbackHandoffSummary(turns: readonly TimelineMessage[]): string {
  const recent = turns.slice(-10);
  const lines = recent
    .map((m) => {
      const role = handoffSpeaker(m);
      const snippet = cleanTurnForHandoff(m.text, 180);
      return snippet ? `- ${role}：${snippet}` : null;
    })
    .filter((line): line is string => Boolean(line));
  if (lines.length === 0) return "";
  return `### 近期对话要点（自动压缩兜底）\n${lines.join("\n")}\n\n### 交接提示\n以上为换班前最近几轮对话摘录；如需核实最新待办、随记或长期记忆，请直接调用对应工具读取。`;
}

async function summarizeTurnsWithWorker(
  paseo: PaseoApi,
  providerCfg: SecretaryCurrentModel,
  turns: readonly TimelineMessage[],
  timeoutMs: number,
  cwd: string,
): Promise<string | null> {
  const transcript = turns
    .map((m) => `${handoffSpeaker(m)}: ${cleanTurnForHandoff(m.text, 320)}`)
    .join("\n");
  if (!transcript.trim()) return null;

  let worker: Awaited<ReturnType<PaseoApi["agents"]["create"]>> | null = null;
  try {
    worker = await paseo.agents.create({
      cwd,
      title: "✦ 秘书换班摘要",
      background: true,
      labels: { [HANDOFF_WORKER_LABEL]: "true" },
      config: {
        provider: buildProviderModelString(providerCfg.provider, providerCfg.model),
        systemPrompt: HANDOFF_SUMMARY_SYSTEM_PROMPT,
      },
    });
    await worker.send(`请整理以下 ${turns.length} 条近期对话为交接备忘：\n\n${transcript}`);
    const finish = await worker.waitForFinish(timeoutMs);
    if (!finish || finish.status !== "idle") return null;
    const fetched = await worker.timeline.refetch({ direction: "tail", limit: 12 });
    const messages = readTimelineMessages(fetched.entries ?? []);
    const reply = messages.findLast((m) => m.role === "assistant")?.text?.trim();
    return reply ? truncateTimelineText(reply, 1600) : null;
  } catch {
    return null;
  } finally {
    if (worker) {
      await worker.archive().catch(() => {});
    }
  }
}

export interface HandoffSecretarySessionOptions {
  timeoutMs?: number;
  summarize?: (
    turns: readonly TimelineMessage[],
    paseo: PaseoApi,
    providerCfg: SecretaryCurrentModel,
  ) => Promise<string | null>;
}

const handoffInFlight = new WeakMap<PaseoApi, Promise<HandoffSecretarySessionResult>>();

export async function handoffSecretarySession(
  paseo: PaseoApi,
  opts?: HandoffSecretarySessionOptions,
): Promise<HandoffSecretarySessionResult> {
  const existingRun = handoffInFlight.get(paseo);
  if (existingRun) return existingRun;

  const run = (async (): Promise<HandoffSecretarySessionResult> => {
    const previous = await findSecretaryAgent(paseo);
    const previousAgentId = previous?.id ?? null;

    let turns: TimelineMessage[] = [];
    if (previousAgentId) {
      try {
        const fetched = await paseo.agents
          .ref(previousAgentId)
          .timeline.refetch({ direction: "tail", limit: 60 });
        if (!fetched.error) {
          turns = readTimelineMessages(fetched.entries ?? [])
            .filter((m) => Boolean(cleanTurnForHandoff(m.text, 40)))
            .slice(-HANDOFF_MAX_TURNS);
        }
      } catch {
        // Proceed cleanly even if old timeline is unavailable
      }
    }

    const providerCfg = await resolveSecretaryProvider(paseo);
    let summaryMode: "llm" | "fallback" | "empty" = "empty";
    let summaryText = "";

    if (turns.length > 0) {
      const timeoutMs = opts?.timeoutMs ?? HANDOFF_SUMMARY_TIMEOUT_MS;
      let llmSummary: string | null = null;
      try {
        llmSummary = opts?.summarize
          ? await Promise.race([
              opts.summarize(turns, paseo, providerCfg),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
            ])
          : await summarizeTurnsWithWorker(
              paseo,
              providerCfg,
              turns,
              timeoutMs,
              previous?.cwd?.trim() || os.homedir(),
            );
      } catch {
        llmSummary = null;
      }

      if (llmSummary && llmSummary.trim()) {
        summaryMode = "llm";
        summaryText = llmSummary.trim();
      } else {
        summaryMode = "fallback";
        summaryText = buildFallbackHandoffSummary(turns);
      }
    }

    // Safe order: create the new Secretary FIRST, then archive the old session.
    const newAgentId = await createSecretaryAgent(
      paseo,
      providerCfg,
      summaryMode === "empty" ? undefined : summaryText,
    );
    if (previousAgentId && previousAgentId !== newAgentId) {
      await paseo.agents.ref(previousAgentId).archive().catch(() => {});
    }

    return {
      previousAgentId,
      newAgentId,
      promptVersion: SECRETARY_SAVED_PROMPT_VERSION,
      summaryMode,
      summaryPreview: summaryText ? truncateTimelineText(summaryText.replace(/\s+/g, " ").trim(), 240) : "",
      handedOffTurns: turns.length,
    };
  })();

  handoffInFlight.set(paseo, run);
  try {
    return await run;
  } finally {
    handoffInFlight.delete(paseo);
  }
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
  await createSecretaryAgent(paseo, next);
  return { current: next, recreated: true };
}

function timelineTime(timestamp: string | null | undefined): number {
  const value = timestamp ? Date.parse(timestamp) : NaN;
  return Number.isFinite(value) ? value : -Infinity;
}

function readInactiveTaskBucket(workspace: PaseoWorkspace): "paused" | "completed" | null {
  const bucket = workspace.metadata?.["paseo.taskBucket"];
  if (bucket === "paused" || bucket === "completed") return bucket;
  // Older workspaces can encode the bucket as the status instead of metadata.
  const status: unknown = workspace.status;
  return status === "paused" || status === "completed" ? status : null;
}

async function resolveSecretaryTaskRoot(paseo: PaseoApi, workspaceId: string): Promise<string> {
  const visited = new Set([workspaceId]);
  let rootId = workspaceId;
  while (true) {
    const workspace = await paseo.workspaces.ref(rootId).refresh();
    const parentId = readTaskParentWorkspaceId(workspace?.metadata) ?? workspace?.parentWorkspaceId;
    if (!parentId || visited.has(parentId)) return rootId;
    visited.add(parentId);
    rootId = parentId;
  }
}

async function readLeaderTimeline(
  paseo: PaseoApi,
  agentId: string,
  options: {
    pageSize: number;
    isComplete: (messages: readonly TimelineMessage[]) => boolean;
    maxPages?: number;
    keepPartialOnError?: boolean;
    signal?: AbortSignal;
  },
): Promise<TimelineMessage[]> {
  const timeline = paseo.agents.ref(agentId).timeline;
  let cursor: PaseoAgentTimelineRefetchOptions["cursor"];
  let messages: TimelineMessage[] = [];
  let pageCount = 0;
  do {
    if (options.signal?.aborted) throw new Error("Leader timeline query cancelled");
    try {
      const page = await timeline.refetch({
        direction: cursor ? "before" : "tail",
        ...(cursor ? { cursor } : {}),
        limit: options.pageSize,
        wholeTurns: true,
      });
      if (page.error || page.staleCursor || (cursor && page.epoch && page.epoch !== cursor.epoch)) {
        throw new Error("Leader timeline unavailable");
      }
      messages = [...readTimelineMessages(page.entries), ...messages];
      const next = page.hasOlder ? page.startCursor : null;
      // Require forward progress into older rows even if the server repeats a cursor.
      cursor = next && (!cursor || next.seq < cursor.seq) ? next : undefined;
      pageCount++;
    } catch (error) {
      if (!options.keepPartialOnError || pageCount === 0) throw error;
      break;
    }
  } while (cursor && pageCount < (options.maxPages ?? Infinity) && !options.isComplete(messages));
  return messages;
}

async function resolveSecretaryLeader(paseo: PaseoApi, workspaceId?: string, agentId?: string) {
  let workspaces, agents;
  try {
    [workspaces, agents] = await Promise.all([
      listSecretaryWorkspaces(paseo),
      listSecretaryAgents(paseo),
    ]);
  } catch {
    return { isError: true as const, text: "暂时无法查询工作区或 Leader，请稍后重试。" };
  }
  const leaderByWs = selectSecretaryLeaders(agents);
  const leader = workspaceId
    ? leaderByWs.get(workspaceId)
    : [...leaderByWs.values()].find((candidate) => candidate.id === agentId);
  const workspace = workspaces.find((ws) => ws.id === leader?.workspaceId && isSecretaryRootWorkspace(ws));
  if (!leader || !workspace || ("parentAgentId" in leader && leader.parentAgentId) || (agentId && leader.id !== agentId)) {
    return { isError: true as const, text: "找不到与所给 ID 匹配的任务 Leader。" };
  }
  return { isError: false as const, leader, workspace };
}

// Hook agents expose parentage but no role labels. Check both the live caller
// and the directory on every invocation, including tools retained across handoff.
async function isCurrentSecretary(context: AgentToolContext) {
  const agent = context?.agent;
  if (!agent?.id || agent.background !== true || agent.parentAgentId) return false;
  const current = await findSecretaryAgent(context.paseo, { strict: true }).catch(() => null);
  return current?.id === agent.id && current.background === true;
}

function secretaryDenied() {
  return { isError: true, text: "仅现任秘书可使用此工具。" };
}

function secretaryOnly(tool: AgentToolDefinition): AgentToolDefinition {
  return {
    ...tool,
    async execute(input, context) {
      if (!await isCurrentSecretary(context)) return secretaryDenied();
      return tool.execute(input, context);
    },
  };
}

export function createSecretaryAgentTools(
  agendaStore: AgendaStore,
  planStore: RouteStore,
  memoStore: MemoDocStore,
  memoryStore = new MemoryStore(),
  reflow?: TaskReflow,
) {
  const todoReadTool = defineAgentTool({
    name: "secretary_todo_read",
    description: "读取老板与秘书共维的「待办」自由格式 Markdown 文档内容及最新版本号（revision）。",
    input: z.object({}),
    async execute() {
      const doc = await memoStore.getTodoDoc();
      return { text: JSON.stringify({ doc }, null, 2) };
    },
  });

  const todoWriteTool = defineAgentTool({
    name: "secretary_todo_write",
    description: "更新老板与秘书共维的「待办」Markdown 文档。追加时用 mode='append' 传 content 或 appendText；整篇替换/勾选时先调用 secretary_todo_read，再传 mode='replace'、完整 content 和读取到的 revision 作为 expectedVersion。",
    input: z.object({
      mode: z.enum(["append", "replace"]).optional().describe("append 表示末尾追加，replace 表示整篇替换"),
      content: z.string().optional().describe("replace 时为完整 Markdown；append 时也可传要追加的文本"),
      appendText: z.string().min(1).optional().describe("要追加到待办文档末尾的 Markdown 文本"),
      expectedVersion: memoRevisionSchema.optional().describe("replace 时传入 secretary_todo_read 返回的 revision 防覆盖冲突"),
      baseRevision: memoRevisionSchema.optional().describe("expectedVersion 的兼容别名"),
    }),
    async execute({ mode, content, appendText, expectedVersion, baseRevision }) {
      const effectiveMode = mode ?? (appendText !== undefined ? "append" : "replace");
      if (effectiveMode === "append") {
        const textToAppend = appendText ?? content;
        if (!textToAppend || !textToAppend.trim()) {
          return { isError: true, text: "追加待办时请提供非空的 appendText 或 content。" };
        }
        const doc = await memoStore.appendTodoDoc(textToAppend);
        return { text: JSON.stringify({ ok: true, doc }, null, 2) };
      }
      if (content === undefined) {
        return { isError: true, text: "替换待办文档时请提供完整 content。" };
      }
      const rev = expectedVersion ?? baseRevision;
      if (!rev) {
        return { isError: true, text: "替换待办文档前请先调用 secretary_todo_read，并传入其中的 revision 作为 expectedVersion。" };
      }
      const result = await memoStore.replaceTodoDoc({ content, baseRevision: rev });
      if (result.status === "conflict") {
        return {
          isError: true,
          text: "待办文档已被更新，请重新调用 secretary_todo_read 合并修改后再提交。",
        };
      }
      return { text: JSON.stringify({ ok: true, doc: result.doc }, null, 2) };
    },
  });

  const memoListTool = defineAgentTool({
    name: "secretary_memo_list",
    description: "列出共享「随记」Markdown 文档列表、摘要和清单进度（不含专属待办文档）。",
    input: z.object({}),
    async execute() {
      const docs = await memoStore.listDocs();
      return { text: JSON.stringify({ docs }, null, 2) };
    },
  });

  const memoReadTool = defineAgentTool({
    name: "secretary_memo_read",
    description: "读取指定共享「随记」文档的完整 Markdown 内容。",
    input: z.object({
      docId: z.string().trim().min(1).describe("从 secretary_memo_list 获取的随记文档 ID"),
    }),
    async execute({ docId }) {
      const doc = await memoStore.getDoc(docId);
      if (!doc) return { isError: true, text: `随记文档不存在：${docId}` };
      return { text: JSON.stringify({ doc }, null, 2) };
    },
  });

  const memoWriteTool = defineAgentTool({
    name: "secretary_memo_write",
    description: "新建随记时提供 Markdown content；追加时提供 id 和 appendText；替换已有随记时提供 id、content 和刚读取到的 revision 作为 baseRevision。",
    input: z.object({
      id: z.string().trim().min(1).optional().describe("更新或追加时传入已有随记 ID；新建时省略"),
      baseRevision: memoRevisionSchema.optional().describe("替换时传入 secretary_memo_read 返回的 revision；追加或新建时省略"),
      title: z.string().trim().min(1).optional(),
      content: z.string().optional().describe("完整 Markdown，替换随记正文"),
      appendText: z.string().min(1).optional().describe("要追加的 Markdown，不覆盖原有内容"),
    }),
    async execute({ id, title, content, appendText, baseRevision }) {
      if (appendText !== undefined) {
        if (!id || content !== undefined || baseRevision !== undefined || !appendText.trim()) {
          return { isError: true, text: "追加时须提供已有随记 ID 和非空 appendText，且不要传 content 或 baseRevision。" };
        }
        const doc = await memoStore.appendDoc({ id, title, appendText });
        if (!doc) return { isError: true, text: `随记文档不存在：${id}` };
        return { text: JSON.stringify({ ok: true, doc }, null, 2) };
      }
      if (content === undefined) return { isError: true, text: "请提供 content 或 appendText。" };
      if (id) {
        if (!baseRevision) return { isError: true, text: "请先读取随记，并传入读取结果中的 revision 作为 baseRevision。" };
        const result = await memoStore.replaceDoc({ id, title, content, baseRevision });
        if (result.status === "conflict") {
          return { isError: true, text: result.doc ? "随记已更新，请重新读取并合并修改后再提交。" : "随记已不存在，未覆盖任何内容。" };
        }
        return { text: JSON.stringify({ ok: true, doc: result.doc }, null, 2) };
      }
      if (baseRevision) return { isError: true, text: "新建随记时不要传入 baseRevision。" };
      const doc = await memoStore.saveDoc({ title, content });
      return { text: JSON.stringify({ ok: true, doc }, null, 2) };
    },
  });

  const tasksOverviewTool = defineAgentTool({
    name: "secretary_tasks_overview",
    description: "获取活跃任务的状态、进度、目标验收、Leader 和老板最近各一条消息及未读状态，并默认附上最近 15 条已完成/暂停任务摘要。",
    input: z.object({
      includeCompleted: z.boolean().optional().describe("默认 true；传 false 时只查活跃任务"),
    }),
    async execute({ includeCompleted = true }, { paseo }) {
      const [workspaces, agents, summaries, readMarkers, savedFeed] = await Promise.all([
        listSecretaryWorkspaces(paseo).catch(() => []),
        listSecretaryAgents(paseo).catch(() => []),
        planStore.listPlanSummaries(),
        agendaStore.getReadMarkers(),
        agendaStore.getSavedFeedItems(),
      ]);
      const summaryByRoot = new Map(summaries.map((s) => [s.taskRootWorkspaceId, s]));
      const leaderByWs = selectSecretaryLeaders(agents);
      const overviewFields = (ws: PaseoWorkspace) => {
        const sum = summaryByRoot.get(ws.id);
        return {
          workspaceId: ws.id,
          title: ws.title?.trim() || ws.name || ws.projectDisplayName,
          project: ws.projectDisplayName,
          status: ws.status,
          planProgress: sum ? `${sum.done}/${sum.total}` : null,
          goalStatus: sum?.goalStatus ?? null,
          ...(sum?.pendingReview ? { pendingReviewCount: sum.pendingReview } : {}),
          goalTitle: sum?.goalTitle ?? null,
        };
      };
      const activeTasks = await Promise.all(workspaces.filter(isActiveSecretaryWorkspace).map(async (ws) => {
        const leader = leaderByWs.get(ws.id);
        const archived = savedFeed[ws.id];
        let messages: TimelineMessage[] = [];
        if (leader) {
          try {
            messages = await readLeaderTimeline(paseo, leader.id, {
              pageSize: 16,
              isComplete: (rows) => rows.some(({ role }) => role === "assistant") && rows.some(({ role }) => role === "user"),
              maxPages: 4,
              keepPartialOnError: true,
            });
          } catch {
            // Isolate unavailable timelines and retain the last archived context.
          }
        }

        const assistant = messages.findLast(({ role }) => role === "assistant");
        const user = messages.findLast(({ role }) => role === "user");
        const assistantText = assistant?.text ?? (
          archived?.lastLeaderMessage?.trim() || archived?.summary?.trim() || archived?.reportSummary?.trim() || null
        );
        const userText = user?.text ?? archived?.lastUserMessage ?? null;
        const archivedMessageAt = archived?.lastLeaderMessageAt === undefined
          ? archived?.updatedAt ?? null
          : archived.lastLeaderMessageAt;
        const lastLeaderMessageAt = assistant
          ? assistant.timestamp
          : assistantText ? archivedMessageAt : null;
        const messageTime = timelineTime(lastLeaderMessageAt);
        const seenTime = Math.max(
          timelineTime(readMarkers[ws.id]),
          timelineTime(user?.timestamp),
          timelineTime(leader?.lastUserMessageAt),
        );
        const userRepliedWithoutTimestamp = Boolean(assistant && !user?.timestamp && messages.at(-1)?.role === "user");
        const unread = Boolean(assistantText && !userRepliedWithoutTimestamp && (
          messageTime !== -Infinity
            ? messageTime > seenTime
            : seenTime === -Infinity && (assistant ? messages.at(-1)?.role === "assistant" : archived?.unread === true)
        ));
        return {
          ...overviewFields(ws),
          bucket: "active",
          leaderAgentId: leader?.id ?? null,
          lastLeaderMessage: assistantText ? truncateTimelineText(assistantText, 600) : null,
          lastLeaderMessageAt,
          lastUserMessage: userText ? truncateTimelineText(userText, 260) : null,
          unread,
        };
      }));
      const recentTasks = includeCompleted ? workspaces.flatMap((ws) => {
        if (!isSecretaryRootWorkspace(ws)) return [];
        const bucket = readInactiveTaskBucket(ws);
        if (!bucket) return [];
        return [{
          ...overviewFields(ws),
          bucket,
          updatedAt: ws.activityAt ?? ws.statusEnteredAt ?? leaderByWs.get(ws.id)?.updatedAt
            ?? savedFeed[ws.id]?.updatedAt ?? ws.createdAt ?? null,
        }];
      }).sort((a, b) => timelineTime(b.updatedAt) - timelineTime(a.updatedAt)).slice(0, 15) : [];
      const tasks = [...activeTasks, ...recentTasks];
      return { text: JSON.stringify({ count: tasks.length, tasks }, null, 2) };
    },
  });

  const readTaskPlanTool = defineAgentTool({
    name: "secretary_read_task_plan",
    description: "读取任务的交付目录与指定交付的进展、验收报告摘要。默认读取当前聚焦交付。",
    input: z.object({
      workspaceId: z.string().trim().min(1).describe("任务根工作区 ID 或其子工作区 ID"),
      deliveryId: z.string().trim().min(1).optional(),
    }),
    async execute({ workspaceId, deliveryId }, { paseo }) {
      const rootId = await resolveSecretaryTaskRoot(paseo, workspaceId);
      const plan = await planStore.getPlan(rootId);
      const selected = plan.deliveries.find(({ id }) => id === (deliveryId ?? plan.focusDeliveryId));
      if (deliveryId && !selected) return { isError: true, text: "未找到指定交付。" };
      if (!selected && !plan.nodes.length) {
        return { text: JSON.stringify({
          ok: true,
          workspaceId: rootId,
          hasPlan: false,
          message: "该任务工作区暂无进展图。",
        }) };
      }
      const detail = selected ?? plan;
      return { text: JSON.stringify({
        ok: true,
        focusDeliveryId: plan.focusDeliveryId,
        deliveryId: selected?.id,
        deliveries: deliveryDirectory(plan),
        workspaceId: rootId,
        title: detail.title,
        summary: detail.summary,
        revision: plan.revision,
        progress: summarizePlanProgress(detail.nodes),
        nodes: detail.nodes.map((node) => ({
          id: node.id,
          title: node.title,
          role: node.role,
          status: node.status,
          branch: node.branch,
          goal: node.goal,
          method: node.method,
          verificationSummary: node.verificationSummary,
          reportSummary: node.report ? truncateTimelineText(node.report.summary, 1200) : null,
          failureReason: node.failureReason,
          dependsOn: node.dependsOn,
          updatedAt: node.updatedAt,
        })),
      }) };
    },
  });

  const readLeaderMessagesTool = defineAgentTool({
    name: "secretary_read_leader_messages",
    description: "读取指定任务 Leader 的近期对话记录（老板消息与 Leader 回复），用于理解上下文、核对 Leader 刚问了什么或交付了什么。",
    input: z.object({
      workspaceId: z.string().trim().min(1).optional().describe("任务工作区 ID；和 agentId 至少提供一个"),
      agentId: z.string().trim().min(1).optional().describe("Leader 的 agentId；仅传 workspaceId 时自动查询"),
      limit: z.number().int().min(1).max(20).optional().describe("最近消息条数，默认 6"),
    }),
    async execute({ workspaceId, agentId, limit = 6 }, { paseo, signal }) {
      if (!workspaceId && !agentId) {
        return { isError: true, text: "请至少提供 workspaceId 或 agentId。" };
      }
      const target = await resolveSecretaryLeader(paseo, workspaceId, agentId);
      if (target.isError) return target;
      const { leader, workspace } = target;

      try {
        const messages = (await readLeaderTimeline(paseo, leader.id, {
          pageSize: Math.max(40, limit * 4),
          isComplete: (rows) => rows.length >= limit,
          signal,
        })).slice(-limit).map((message) => ({
          ...message,
          text: truncateTimelineText(message.text, 4000),
        }));
        return {
          text: JSON.stringify({
            ok: true,
            workspaceId: workspace.id,
            workspaceTitle: workspace.title?.trim() || workspace.name || workspace.projectDisplayName,
            agentId: leader.id,
            messageCount: messages.length,
            messages,
          }, null, 2),
        };
      } catch {
        return { isError: true, text: "已找到任务 Leader，但暂时无法读取近期对话，请稍后重试。" };
      }
    },
  });

  const replyLeaderTool = defineAgentTool({
    name: "secretary_reply_leader",
    description: "向指定任务的 Leader 发送一条消息/指示，并将该任务标为已读。",
    input: z.object({
      agentId: z.string().trim().min(1).describe("目标 Leader 的 agentId（可从 secretary_tasks_overview 获取）"),
      workspaceId: z.string().optional(),
      message: z.string().min(1).describe("要转发给 Leader 的消息内容"),
      queue: z.boolean().optional().describe("回传 Leader 协作结果时设为 true，不打断其当前回合"),
    }),
    async execute({ agentId, workspaceId, message, queue }, context) {
      const { agent, paseo } = context;
      if (agentId === agent.id) return { isError: true, text: "秘书不能给自己发消息。" };
      let resolvedWsId = workspaceId?.trim() || null;
      if (queue) {
        const target = await resolveSecretaryLeader(paseo, resolvedWsId ?? undefined, agentId);
        if (target.isError) return target;
        resolvedWsId = target.workspace.id;
      }
      if (!await isCurrentSecretary(context)) return secretaryDenied();
      await paseo.agents.ref(agentId).send(message, queue
        ? { sourceAgentId: agent.id, activeTurnBehavior: "queue" }
        : undefined);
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
    description: "在指定项目下创建新任务工作区和带进展图工具的前台顶层 Leader。传 initialPrompt 启动首轮，说明预期结果和授权范围。",
    input: z.object({
      projectPath: z.string().min(1).describe("项目本地目录绝对路径"),
      title: z.string().min(1).describe("任务标题"),
      addToAgenda: z.boolean().optional().default(true),
      initialPrompt: z.string().optional().describe("首轮任务指令，交代预期结果、必要背景、老板的要求和授权范围"),
      provider: z.string().trim().optional().describe("覆盖 Paseo 默认提供方，可使用 provider/model 格式"),
      model: z.string().trim().optional().describe("覆盖默认模型"),
      modeId: z.string().trim().optional(),
      thinkingOptionId: z.string().trim().optional(),
      branchName: z.string().trim().optional().describe("可选，使用指定分支名新建工作树"),
      baseBranch: z.string().trim().optional().describe("可选，新建工作树所基于的分支"),
    }),
    async execute({ projectPath, title, addToAgenda, initialPrompt, branchName, baseBranch, ...overrides }, context) {
      const { paseo } = context;
      const { provider, model, config } = await resolveDispatchLeaderConfig(paseo, overrides);
      const prompt = initialPrompt?.trim();
      if (!await isCurrentSecretary(context)) return secretaryDenied();
      const wsHandle = await paseo.workspaces.create({
        source: branchName || baseBranch
          ? {
              kind: "worktree",
              cwd: projectPath,
              action: "branch-off",
              ...(branchName ? { branchName } : {}),
              ...(baseBranch ? { baseBranch } : {}),
            }
          : { kind: "directory", path: projectPath },
        background: false,
        title,
      });
      if (!await isCurrentSecretary(context)) {
        return { isError: true, text: `无法确认现任秘书身份。工作区 ${wsHandle.id} 已创建，未创建 Leader。` };
      }
      // The workspace handle supplies placement, and no parent is specified.
      // Native agent.open.before attaches the same prompt and tools as every top-level Leader.
      const leader = await wsHandle.agents.create({
        title,
        config,
        background: false,
        ...(prompt ? { prompt } : {}),
      });
      const result = {
        ok: true,
        workspaceId: wsHandle.id,
        title,
        leaderAgentId: leader.id,
        provider,
        model,
        started: Boolean(prompt),
      };
      return { text: JSON.stringify(result, null, 2), structuredContent: result };
    },
  });

  return [
    ...createSecretaryMemoryTools(memoryStore, reflow && { planStore, reflow }),
    todoReadTool,
    todoWriteTool,
    memoListTool,
    memoReadTool,
    memoWriteTool,
    tasksOverviewTool,
    readTaskPlanTool,
    readLeaderMessagesTool,
    replyLeaderTool,
    dispatchTaskTool,
  ].map(secretaryOnly);
}

async function memoryToolResult(run: () => Promise<object>) {
  try {
    return { text: JSON.stringify(await run(), null, 2) };
  } catch (error) {
    return { isError: true, text: error instanceof Error ? error.message : "记忆操作失败。" };
  }
}

export function createSecretaryMemoryTools(memoryStore: MemoryStore, project?: { planStore: RouteStore; reflow: TaskReflow }) {
  const memoryName = z.string().trim().min(1).describe("记忆文件名（含 .md）。不填时使用 MEMORY.md。");
  const memoryListTool = defineAgentTool({
    name: "secretary_memory_list",
    description: "列出个人长期记忆的 MEMORY.md 索引和主题 Markdown 文件。",
    input: z.object({}),
    async execute() {
      return memoryToolResult(async () => ({ files: await memoryStore.listFiles() }));
    },
  });
  const memoryReadTool = defineAgentTool({
    name: "secretary_memory_read",
    description: "读取记忆，默认 MEMORY.md。view=index 项目索引，overview 传 projectId 看概览，source 再传 sourceId 查脱敏出处，preview 只读预演。tasks.md 和任务归档可按 workspaceId 读取，file.nextOffset 非空时传给 offset 继续，禁止以节选覆盖原文。",
    input: z.object({
      name: memoryName.optional(),
      view: z.enum(["index", "overview", "source", "preview"]).optional(),
      projectId: z.string().min(1).optional(),
      sourceId: z.string().min(1).optional(),
      workspaceId: z.string().min(1).optional(),
      offset: z.number().int().nonnegative().optional(),
    }),
    async execute({ name, workspaceId, offset, view, projectId, sourceId }, context) {
      if (view) {
        // Only the secretaryOnly wrapper supplies project access. Dream lookups have no project binding.
        if (!project) {
          return { isError: true, text: "仅专属秘书可查看项目出处。" };
        }
        try {
          const result = await readProjectMemory(memoryStore, project.planStore, project.reflow,
            await listSecretaryWorkspaces(context.paseo), { view, projectId, sourceId, workspaceId, offset });
          return { text: JSON.stringify(result, (key, value) => key !== "content" && typeof value === "string" ? redact(value) : value) };
        } catch {
          return { isError: true, text: "项目记忆不可用或出处已变化，请重新读取索引。" };
        }
      }
      return memoryToolResult(async () => {
        const file = await memoryStore.readFile(name ?? (workspaceId ? TASK_MEMORY_NAME : undefined));
        if (!file) throw new Error(`记忆文件不存在：${name}`);
        if (file.name === TASK_MEMORY_NAME || isTaskArchive(file.name)) {
          const page = workspaceId && file.name === TASK_MEMORY_NAME
            ? await memoryStore.taskPage(file.content, workspaceId, offset)
            : taskSectionPage(file.content, workspaceId, offset);
          return { file: { ...file, ...page } };
        }
        return { file };
      });
    },
  });
  const memoryWriteTool = defineAgentTool({
    name: "secretary_memory_write",
    description: "记录明确长期习惯和可复用的处理经验。默认写入 MEMORY.md。提供 content 来替换完整 Markdown，或提供非空 appendText 来追加。覆盖现有条目前请读取文件并传入 revision 作为 baseRevision。",
    input: z.object({
      name: memoryName.optional(),
      title: z.string().trim().min(1).optional(),
      content: z.string().optional(),
      appendText: z.string().optional(),
      baseRevision: z.string().min(1).optional(),
    }),
    async execute({ name, title, content, appendText, baseRevision }) {
      return memoryToolResult(async () => {
        if (content !== undefined && appendText === undefined) {
          const file = await memoryStore.saveFile({ name, title, content, baseRevision });
          return { ok: true, file };
        }
        if (content === undefined && appendText?.trim()) {
          const file = await memoryStore.appendFile({ name, title, appendText, baseRevision });
          return { ok: true, file };
        }
        throw new Error("请仅提供 content 或非空 appendText，两者不能同时使用。");
      });
    },
  });
  const memoryDeleteTool = defineAgentTool({
    name: "secretary_memory_delete",
    description: "删除一个个人记忆主题文件。MEMORY.md 索引不可删除。",
    input: z.object({ name: memoryName }),
    async execute({ name }) {
      return memoryToolResult(async () => ({ ok: true, ...(await memoryStore.deleteFile(name)) }));
    },
  });
  return [memoryListTool, memoryReadTool, memoryWriteTool, memoryDeleteTool];
}
