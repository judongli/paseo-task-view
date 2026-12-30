import type { PaseoApi } from "@getpaseo/client";
import type { RpcInput } from "@getpaseo/plugin";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { officeEntrySchema, officeSendNowRpc, officeSendRpc, officeStopRpc, type OfficeEntry, type OfficeImageAttachment, type OfficeState } from "../shared/office";
import { ensureSecretaryAgent, findSecretaryAgent, getSavedSecretaryModeId } from "./secretary-agent";
import { sharedOfficeMedia } from "./office-media";
import { readTimelineTimestamp } from "./timeline-utils";
import {
  isActiveSecretaryWorkspace, listSecretaryAgents, listSecretaryWorkspaces, selectSecretaryLeaders,
} from "./secretary-directory";
import {
  asideInstructions, checkAction, leaderInstructions, OfficeProtocolError, prepareInstructions, prompt, promptDigest, readReply, resumeInstructions, secretaryInstructions, type Reply,
} from "./office-protocol";
import type { OfficePendingStreamTarget } from "./office-stream";

const candidate = z.object({ id: z.string(), name: z.string(), workspace: z.string() });
type Candidate = z.infer<typeof candidate>;
const focus = candidate.extend({ secretary: z.string(), source: z.string(), at: z.number() });
const queued = z.object({
  input: officeSendRpc.input,
  clientId: z.string(),
  seat: z.string().optional(),
  proposalId: z.string().optional(),
  focusId: z.string().optional(),
  secretary: z.string().optional(),
});
type Queued = z.infer<typeof queued>;
const pending = z.object({
  clientId: z.string().optional(),
  immediate: z.boolean().optional(),
  reportStart: z.number().int().nonnegative().optional(),
  round: z.string(), digest: z.string(), opening: z.boolean().optional(), id: z.string(), since: z.number(),
  kind: z.enum(["secretary", "leader", "resume"]),
  prepare: z.string().optional(),
  authorized: candidate.optional(),
  candidates: z.array(candidate).optional(),
  text: z.string().optional(),
});
const record = z.object({
  revision: z.number().default(0),
  queue: z.array(queued).default([]),
  failed: z.array(queued.extend({ error: z.string() })).default([]),
  receipts: z.array(z.object({ clientId: z.string(), digest: z.string() })).default([]),
  excluded: z.array(z.string()).default([]),
  seat: z.string().optional(),
  leader: candidate.nullable(),
  entries: z.array(officeEntrySchema),
  // Legacy proposals lack a trustworthy timestamp and cannot grant consent.
  proposal: focus.partial({ source: true, at: true }).extend({ requiresCommand: z.boolean().optional() }).optional(),
  focus: focus.optional(),
  pending: pending.optional(),
  preparation: pending.optional(),
  heard: z.object({ secretary: z.number(), leader: z.number() }),
  error: z.string().optional(),
});
type Room = z.infer<typeof record>;
type Pending = z.infer<typeof pending>;
type Input = RpcInput<typeof officeSendRpc>;

async function directory(paseo: PaseoApi, interruptTarget?: string) {
  const [agents, workspaces] = await Promise.all([listSecretaryAgents(paseo), listSecretaryWorkspaces(paseo)]);
  const leaders = selectSecretaryLeaders(agents);
  return workspaces.filter(isActiveSecretaryWorkspace).flatMap(ws => {
    const agent = leaders.get(ws.id);
    if (!agent || agent.status === "closed" || agent.archivedAt || agent.id === "secretary") return [];
    if (agent.id === interruptTarget && (agent.status === "error" || agent.providerUnavailable)) return [];
    return [{ id: agent.id, workspace: ws.id, name: ws.title?.trim() || ws.name || ws.projectDisplayName || agent.id }];
  });
}

function current(list: Candidate[], who: Candidate) {
  return list.find(c => c.id === who.id && c.workspace === who.workspace && c.name === who.name);
}

function session(leader: Candidate) {
  return { workspaceId: leader.workspace, agentId: leader.id };
}

function excludesImmediateInvite(text: string) {
  // An imperative or an affirmative opening can still be quoted or deferred.
  return /[?？]|这(?:句|段)话|(?:怎么|如何)翻译|什么意思|怎么说[。！!\s]*$/.test(text)
    || /晚[点些]|稍[后晚]|待会|等会|回头|改天|再说|暂缓|取消|改请/.test(text);
}

function mentions(text: string, c: Candidate) {
  return text.toLowerCase().includes(c.name.toLowerCase());
}

function uniqueCurrent(list: Candidate[], who: Candidate) {
  const match = current(list, who);
  if (match && !list.some(c => c !== match && (c.id === match.id ||
      c.name.toLowerCase() === match.name.toLowerCase()))) return match;
}

const topicChange = /换(?:个|一|到|人|话题|成|为|作|了)|改聊|改谈|聊点别的|别的事|另(?:一|外)|其他任务|说回|转到|切到|切换|先聊|先谈|接下来聊|现在聊/u;

function unsafeContext(text: string) {
  return /[“”‘’「」『』"'\x60]|如果|假如|要是|除非|只要|否则|等到|等他|之后|以后|再让|再叫|先别|暂时|暂不|不要|不用|不必|算了|等一下|等等|明天|下次|前提|待定|的话|说的是|举例|比如|引用|原文|原话|如下|作废|别执行|别动|别来|别做|别邀|别安排|换成|改为|改成|这句话|反馈|确认|并非|是否|还是|或者|[?？]/u.test(text)
    || topicChange.test(text) || excludesImmediateInvite(text);
}

// Require a work topic immediately before the command. Every preceding
// clause must itself describe work or a constraint, not just share a keyword.
function workDiscussion(parts: string[]) {
  if (!parts.length) return true;
  const clauses = parts.flatMap(s => s.split(/[，,；;]/u)).map(s => s.trim()).filter(Boolean);
  const topic = /方案|需求|进展|进度|计划|设计|用例|实现|任务|项目|交付|测试|评审|风险|排期/u;
  const assessment = /(?:合适|合理|可行|满意|清楚|明确|理想|完善|成熟|达标|顺利|落地|通过|完成|延期|延误|滞后|太慢|偏慢|卡住|有问题|有风险|有分歧|有疑问|有变化|有进展|没进展|这样的|调整|优化|改进|讨论|细化|推进)(?:了|的|一下)?$/u;
  const work = /(?:需要|想了解|想听听|想看看|想讨论|看看|讨论|调整|改进|优化|评估|跟进|了解|推进).*(?:方案|需求|进展|进度|计划|设计|用例|实现|任务|项目|交付|测试|评审|风险|排期)(?:的情况|的细节)?$/u;
  const constraint = /^(?:但是|但|目前|现在|所以|我们|开发|团队|测试|ai).*(?:不能|无法|需要|必须|难以|管不住|控制不住|做不到|有困难|有限制)/iu;
  return topic.test(clauses.at(-1) ?? "") && clauses.every((clause, index) =>
    (topic.test(clause) && (assessment.test(clause) || work.test(clause))) ||
    (index > 0 && index < clauses.length - 1 && constraint.test(clause)));
}

// Only a complete final command can use context. Negation about the merits
// of an earlier solution is independent of the command.
function command(text: string) {
  if (unsafeContext(text)) return;
  const parts = text.split(/[。！!\n]+/).map(s => s.trim()).filter(Boolean);
  const last = parts.pop();
  if (!last || /不|别|拒绝|等|再说|可能|考虑|建议|的话|吗|么|更好|合适|怎么|如何|改成|意思|说过|[，,；;：:]/.test(last)) return;
  if (parts.some(s => /别|[：:]$|leader|负责人|邀请|请他|让他|叫他|先不|不能请|别叫|别让|说过|翻译|示例|例如|假设|^等|^待|不想|不同意|拒绝|不许|撤回|别请|不要来|改口|^不$/iu.test(s))) return;
  if (workDiscussion(parts)) return last;
}

function directInvite(text: string, list: Candidate[]) {
  const last = text.replace(/[。！!\s]+$/u, "").split(/[。！!\n]/).at(-1)?.trim();
  if (!last) return;
  // Match the entire request. Anything after the attendance/presentation
  // phrase must also be understood, never silently ignored.
  const match = /^(?:请|邀请|叫|让|麻烦请|帮我请)\s*(.+?)\s*(?:的)?(?:负责人|leader)\s*((?:过来|进来|来)?(?:办公室|会议室)?\s*(?:参加(?:会议|讨论)|开会|聊聊|聊一下|谈谈|(?:讲解|讲讲|讲|介绍|汇报|说明)(?:一下)?(?:翻译方案|方案|计划|工作|进度|情况|进展|详情|细节)?)?(?:吧)?)$/iu.exec(last);
  if (!match) return;
  const who = list.find(c => c.name === match[1].trim());
  // Check the instruction around the exact name, never its vocabulary.
  if (!who || !command(text.slice(0, text.lastIndexOf(last)) + last.replace(match[1], "任务"))) return;
  if (!otherCandidate(text, who, list)) return uniqueCurrent(list, who);
}

function contextualInvite(text: string) {
  const last = command(text);
  return !!last && /^(?:请|邀请|叫|让|麻烦请|帮我请|帮我叫|请让)\s*(?:这位|该|这个)?(?:负责人|leader|他|她)\s*(?:现在|直接)?(?:过来|进来|来|到办公室来)?\s*(?:聊聊|聊一下|谈谈|讲讲|汇报|汇报一下|介绍一下|讲解一下|说明一下|开会)?(?:吧|一下)?$/iu.test(last)
    && /来|聊|谈|讲|汇报|介绍|说明|开会/.test(last);
}

const affirmative = /^(?:好[的啊呀哇嘞]?|嗯+|是的|对|行|可以|同意|没问题|当然|就他|就她|请进|请吧|ok|yes)$/iu;
const skipConfirmation = /^(?:以后|下次|今后|往后)?(?:你|邀请时)?(?:不用|不要|不必|无需|别|不需要)(?:再|专门|特意|重复|二次|反复|每次|跟我|向我|和我)*(?:确认|问我)(?:了|一下|一次|一遍|两遍)?$/u;

function agrees(text: string) {
  const compact = text.replace(/\s+/g, "");
  if (affirmative.test(compact.replace(/[。！!]+$/u, ""))) return true;
  if (excludesImmediateInvite(text) || topicChange.test(text)) return false;
  const [yes, ...rest] = compact.split(/[。！!]+/u).filter(Boolean);
  if (!yes || !affirmative.test(yes)) {
    return /^(?:好[的啊呀]?|可以|行|同意|没问题)[，,]?(?:就|那就)?(?:请|叫|让)(?:他|她)(?:进来|过来|来)(?:吧)?[。！!]*$/u.test(compact);
  }
  // Only a standalone yes followed by feedback about repeated confirmation.
  // Parse each clause, so a later veto cannot disappear with the feedback.
  const clauses = rest.flatMap(s => s.split(/[，,；;]+/u)).filter(Boolean);
  if (!clauses.some(s => skipConfirmation.test(s))) return false;
  return clauses.every(s => {
    if (skipConfirmation.test(s)) return true;
    if (/不|别|没|拒|撤|等|换|改请|先|再|暂|算了|取消|如果|要是|或|但|[?？“”「」"'\x60]/u.test(s)) return false;
    if (/^(?:我觉得|我认为)?(?:我说|我说的|我的)?(?:让(?:leader|他|她|负责人)(?:过)?来|指令|要求|意思)(?:已经)?(?:很|够|非常)?(?:明确|清楚)(?:的|了)?$/iu.test(s)) return true;
    // A request to fix the confirmation workflow is independent of attendance.
    return /^(?:麻烦|请)?(?:你|帮我)?(?:找人|安排人|看看|看下|把)?(?:这个问题|这件事|这个流程|重复确认|这事)?(?:怎么|如何)?(?:解决|处理|修复|优化|改进|改掉|修一下|改一下)(?:一下|这个问题|这件事|吧)?$/u.test(s);
  });
}

// Choosing an action (decide now vs invite) does not introduce a second
// person. It does make a bare yes insufficient to select the invitation.
function requiresCommand(wording: string) {
  // Technical alternatives in the preceding explanation are not choices
  // offered to the user. Keep both arms of the final question together.
  const question = wording.split(/[。！？!?\n]+/u).map(s => s.trim()).filter(Boolean).at(-1);
  if (!question || !/请|叫|让|来|进场|参加|汇报|讲解/u.test(question)) return true;
  return /还是|或|二选一|要不要.{0,12}(?:动手|执行|实现|开工|拍板)|授权.{0,8}(?:动手|执行|实现|开工)/u.test(question);
}

const ambiguousPeople = /两位|多位|两人|哪位|他们|她们|分别负责|另一位|多名|两名|另一个负责人|他还是她|她还是他|(?:负责人|leader|他|她)\s*(?:或|还是|和|、|以及)\s*[^，。？！]{1,16}(?:来|进场|汇报|参加)/iu;

function otherCandidate(text: string, who: Candidate, list: Candidate[]) {
  // A shorter task name inside the full title is not a second mention.
  const outside = text.replaceAll(who.name, " ");
  return list.some(c => c !== who && mentions(outside, c));
}

function turnFocus(p: Pending, answer: OfficeEntry) {
  const text = p.text;
  if (!text || !p.candidates || topicChange.test(answer.text) || ambiguousPeople.test(answer.text)) return;
  const hits = p.candidates.filter(c => mentions(text, c) || mentions(answer.text, c));
  if (hits.length !== 1) return;
  const who = hits[0];
  if (unsafeContext(text.replaceAll(who.name, "任务").replace(/[?？]+$/u, ""))) return;
  // A bare roster singleton does not establish a focus. An answer alone
  // must explicitly associate the task with its leader.
  if (mentions(text, who)) return who;
  const association = answer.text.replaceAll("「" + who.name + "」", who.name).replaceAll("**", "");
  const start = association.indexOf(who.name);
  if (start >= 0 && /^\s*的?\s*(?:负责人|leader)/iu.test(association.slice(start + who.name.length))
      && !/不是|并非|不确定|可能|如果|比如|引用|[“”「」]/u.test(association)) return who;
}

function mayLeave(p: Pending) {
  // Interrupting a turn is not itself consent to leave. Only this message's
  // own instruction counts, never its reference or the superseded prompt.
  return p.kind === "leader" && (!p.immediate ||
    /^(?:请)?(?:你)?(?:现在)?(?:离场|离开|退场|转入执行|开始执行)[。！!]*$/u.test(p.text ?? ""));
}

function add(room: Room, role: OfficeEntry["role"], name: string, text: string, action?: OfficeEntry["action"], imageCount?: number) {
  const entry: OfficeEntry = { id: randomUUID(), role, name, text, ...(imageCount ? { imageCount } : {}), action };
  room.entries.push(entry);
  return entry;
}

function currentDocument(room: Room) {
  return room.entries.findLast(e => e.action?.markdown || e.action?.kind === "hide");
}

// Every entrance and departure inserts a hide boundary. A point or a
// secretary aside can preserve reading progress, but cannot start a prefetch.
function talk(room: Room, source: string) {
  const entry = currentDocument(room);
  if (!room.leader || entry?.id !== source || entry.role !== "leader" || entry.name !== room.leader.name ||
      entry.action?.kind !== "show" || !entry.action.steps?.length) return;
  return { action: entry.action, steps: entry.action.steps };
}

function preparation(room: Room, source: string, target: string) {
  if (room.leader?.id !== target) return;
  const script = talk(room, source);
  return script?.action.more === true ? script : undefined;
}

function progressData(room: Room, progress: Input["progress"]) {
  if (!progress) return;
  const { source, index } = progress;
  const steps = talk(room, source)?.steps;
  if (!steps?.[index]) return;
  return { source, index, shown: steps.slice(0, index), current: steps[index], planned: steps.slice(index + 1) };
}

const prepareFailure = "备讲未完成，可手动请负责人继续讲解。";

function endPreparation(room: Room, failed = false) {
  const p = room.preparation;
  room.preparation = undefined;
  if (!p?.prepare) return;
  const script = preparation(room, p.prepare, p.id);
  if (script) script.action.more = false;
  if (failed) room.error ??= prepareFailure;
}

async function readPage(paseo: PaseoApi, id: string) {
  return paseo.agents.ref(id).timeline.refetch({ direction: "tail", limit: 120, wholeTurns: true });
}

const roundTimeout = 10 * 60_000;

function recoverReply(page: Awaited<ReturnType<typeof readPage>>, p: Pending) {
  // Validate the full exchange first: a late duplicate must still count as
  // ambiguous. Then mask (never remove) undated/out-of-window answers so
  // the protocol cannot fall back to an earlier draft in the same turn.
  if (!readReply(page, p.id, p.round, p.digest, true)) return;
  const entries = page.entries.map(row => {
    if (row.item.type !== "assistant_message") return row;
    const time = Date.parse(readTimelineTimestamp(row) ?? "");
    if (time >= p.since && time <= p.since + roundTimeout) return row;
    return { ...row, item: { ...row.item, text: "" } };
  });
  return readReply({ ...page, entries }, p.id, p.round, p.digest, true);
}

// Keep the result private until the foreground answer decides whether the
// original document survives. A secretary answer has a separate timeline.
async function pollPreparation(paseo: PaseoApi, room: Room, page?: Awaited<ReturnType<typeof readPage>>) {
  const p = room.preparation;
  if (!p) return false;
  try {
    const script = p.prepare && preparation(room, p.prepare, p.id);
    if (!script || !room.leader || p.kind !== "leader" || Date.now() - p.since > roundTimeout) {
      throw new Error("stale preparation");
    }
    const history = page ?? await bounded(readPage(paseo, p.id)).catch(() => null);
    if (!history || history.error) return false;
    const reply = readReply(history, p.id, p.round, p.digest, true);
    if (!reply) return false;
    const action = reply.action;
    if (reply.leave || reply.propose || reply.invite || action?.kind !== "show" || !action.steps ||
        (action.markdown ?? script.action.markdown) !== script.action.markdown ||
        !current(await bounded(directory(paseo)), room.leader)) throw new Error("invalid preparation");
    checkAction({ ...action, markdown: script.action.markdown });
    const seen = new Set(script.steps.map(step => step.text));
    const extra = action.steps.filter(step => {
      if (seen.has(step.text)) return false;
      seen.add(step.text);
      return true;
    });
    if (!extra.length) throw new Error("empty preparation");
    script.action.steps = script.steps.concat(extra);
    endPreparation(room);
  } catch {
    endPreparation(room, true);
  }
  return true;
}

function finish(room: Room, text: string) {
  endPreparation(room);
  room.seat = randomUUID();
  room.leader = null;
  room.proposal = undefined;
  add(room, "system", "办公室", text, { kind: "hide" });
}

function pendingTarget(room: Room): OfficePendingStreamTarget | null {
  const p = room.pending;
  if (!p || p.prepare) return null;
  if (p.kind === "leader") {
    if (!room.leader || room.leader.id !== p.id) return null;
    return { round: p.round, digest: p.digest, agentId: p.id, role: "leader", name: room.leader.name, since: p.since };
  }
  return { round: p.round, digest: p.digest, agentId: p.id, role: "secretary", name: "秘书", since: p.since };
}

function summary({ clientId, input }: Queued) {
  return { clientId, target: input.target, text: input.text, imageCount: input.images?.length ?? 0 };
}

function secretaryBinding(room: Room) {
  return room.pending && room.pending.kind !== "leader" ? room.pending.id : recent(room, room.proposal)?.secretary;
}

function recent(room: Room, item: Room["proposal"]) {
  const last = room.entries.at(-1);
  if (!item?.source || !item.at || last?.role !== "secretary" || last.id !== item.source ||
      last.id.startsWith("report-")) return;
  const age = Date.now() - item.at;
  if (age >= 0 && age <= roundTimeout) return item;
}

function proposalId(room: Room) {
  return recent(room, room.proposal)?.source;
}

function view(room: Room): OfficeState {
  const { leader, entries, error } = room;
  return {
    leader: leader && { id: leader.id, name: leader.name },
    entries,
    proposalId: proposalId(room),
    revision: room.revision,
    queue: room.queue.map(summary),
    failed: room.failed.map(job => ({ ...summary(job), error: job.error })),
    busy: !!room.pending,
    ...(room.pending ? { pendingRound: room.pending.round } : {}),
    preparing: room.preparation?.prepare,
    error,
  };
}

export function describePollFailure(error: unknown, expired: boolean): string {
  const kind = error instanceof OfficeProtocolError ? error.kind : undefined;
  if (expired) {
    if (kind === "format") {
      return "本轮等待超时，且未找到符合格式的回复；任务可能仍在运行，请先检查对应会话状态。";
    }
    if (kind === "validation" || kind === "turn_failed") {
      return "本轮等待超时，且未通过回复校验；任务可能仍在运行，请先检查对应会话状态。";
    }
    return "本轮等待超时，未收到完整回复；任务可能仍在运行，请先检查对应会话状态。";
  }
  switch (kind) {
    case "timeout":
      return "本轮等待超时，未收到完整回复；任务可能仍在运行，请先检查对应会话状态。";
    case "format":
      return "本轮回复格式不符合会议协议，未采用本次回复；请先检查对应会话内容，避免重复发送。";
    case "turn_failed":
      return "本轮对话执行异常或会话已关闭，未收到有效回复；请先检查对应会话状态。";
    case "validation":
      return "本轮回复未通过身份、回合或权限校验，未采用本次回复；请先检查对应会话状态，避免重复发送。";
    default:
      return "本轮处理回复时出现内部异常，未采用本次回复；请先检查对应会话状态，避免重复发送。";
  }
}

function failRound(room: Room, message: string, reason: "failure" | "stop" | "superseded" = "failure") {
  const p = room.pending;
  room.pending = undefined;
  room.error = message;
  const last = room.entries[(p?.reportStart ?? room.entries.length) - 1];
  if (p?.text !== undefined && last?.role === "user") room.excluded.push(last.id);
  if (p?.opening && reason !== "superseded") finish(room, "邀请未完成，已结束本次交接。");
  if (p?.clientId || reason !== "failure" || room.queue.length) add(room, "system", "办公室", message);
}

// Bound host calls independently of the ten-minute answer window.
async function bounded<T>(work: Promise<T>, ms = 15000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Paseo timeout")), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

type OfficeReport = { key: string; reportedAt: string; summary: string };

export interface OfficeSecretaryDeps {
  pendingReports?: () => Promise<OfficeReport[]>;
  foregroundWork?: <T>(work: () => Promise<T>) => Promise<T>;
  ensureSecretaryAgent?: typeof ensureSecretaryAgent;
  getSavedSecretaryModeId?: typeof getSavedSecretaryModeId;
}

// Serialize file transactions across overlapping plugin instances during reload.
const writers = new Map<string, Promise<void>>();
class StaleSnapshot extends Error {}

export class Office {
  private recovery?: { close(): Promise<void> };
  private worker = Promise.resolve();
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private readonly unsavedReports = new Map<string, OfficeReport>();
  private reportsRestored = false;
  private reportRetry?: ReturnType<typeof setTimeout>;
  private readonly pendingReports?: OfficeSecretaryDeps["pendingReports"];
  private readonly foreground: NonNullable<OfficeSecretaryDeps["foregroundWork"]>;
  private pendingListeners = new Set<(target: OfficePendingStreamTarget | null) => void>();
  private lastPendingKey = "";
  private readonly ensureSecretary: typeof ensureSecretaryAgent;
  private readonly savedSecretaryModeId: typeof getSavedSecretaryModeId;
  constructor(
    private readonly file = path.join(process.env.PASEO_HOME || path.join(os.homedir(), ".paseo"),
      "plugin-data", "paseo-task-view", "office.json"),
    deps: OfficeSecretaryDeps = {},
  ) {
    this.pendingReports = deps.pendingReports;
    this.foreground = deps.foregroundWork ?? (work => work());
    this.ensureSecretary = deps.ensureSecretaryAgent ?? ensureSecretaryAgent;
    this.savedSecretaryModeId = deps.getSavedSecretaryModeId ?? getSavedSecretaryModeId;
  }

  private emitPending(room: Room) {
    const target = pendingTarget(room);
    const key = target ? `${target.round}:${target.agentId}:${target.role}:${target.name}` : "";
    if (key === this.lastPendingKey) return;
    this.lastPendingKey = key;
    for (const listener of this.pendingListeners) {
      try {
        listener(target);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  subscribePending(listener: (target: OfficePendingStreamTarget | null) => void): () => void {
    this.pendingListeners.add(listener);
    return () => {
      this.pendingListeners.delete(listener);
    };
  }

  getPendingTarget(): Promise<OfficePendingStreamTarget | null> {
    return this.lockedValue(async room => {
      const target = pendingTarget(room);
      const key = target ? `${target.round}:${target.agentId}:${target.role}:${target.name}` : "";
      this.lastPendingKey = key;
      return target;
    });
  }

  private async write(room: Room) {
    if (this.closed) throw new Error("办公室已关闭");
    room.revision++;
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = this.file + "." + randomUUID();
    try {
      await writeFile(tmp, JSON.stringify(room), { flag: "wx", mode: 0o600 });
      await rename(tmp, this.file);
      this.emitPending(room);
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }

  // Only file transactions hold this lock. Host calls run on worker snapshots.
  private save(room: Room) {
    return this.lockedValue(async latest => {
      // Each concurrent admission appends exactly one receipt and one queue item.
      // Any other write (especially stop) invalidates this worker snapshot.
      const appended = latest.receipts.length - room.receipts.length;
      if (appended < 0 || latest.revision !== room.revision + appended) throw new StaleSnapshot();
      if (appended) {
        room.queue.push(...latest.queue.slice(-appended));
        room.receipts = latest.receipts;
        room.revision = latest.revision;
      }
      // Bind followers admitted during provisioning, including the merged tail.
      const speaker = room.pending;
      if (speaker && speaker.kind !== "leader") {
        for (const job of room.queue) {
          if (job.input.target === "secretary" && job.seat === (room.seat ?? room.leader?.id)) {
            job.secretary ??= speaker.id;
          }
        }
      }
      await this.write(room);
    });
  }

  private lockedValue<T>(fn: (room: Room) => Promise<T>): Promise<T> {
    const work = (writers.get(this.file) ?? Promise.resolve()).then(async () => {
      const raw = await readFile(this.file, "utf8").catch(error => {
        if (error.code !== "ENOENT") throw error;
        return null;
      });
      if (raw === null) return fn(record.parse({ entries: [], leader: null, heard: { secretary: 0, leader: 0 } }));
      const room = record.parse(JSON.parse(raw));
      // Older rooms used the foreground slot for both kinds of request.
      if (room.pending?.prepare) {
        room.preparation ??= room.pending;
        room.pending = undefined;
      }
      return fn(room);
    });
    const tail = work.then(() => {}, () => {});
    writers.set(this.file, tail);
    void tail.then(() => {
      if (writers.get(this.file) === tail) writers.delete(this.file);
    });
    return work;
  }

  private locked(fn: (room: Room) => Promise<OfficeState>) {
    const result = this.worker.then(async () => {
      if (this.closed) throw new Error("办公室已关闭");
      try {
        return await fn(await this.snapshot());
      } catch (error) {
        if (error instanceof StaleSnapshot) return view(await this.snapshot());
        throw error;
      }
    });
    this.worker = result.then(() => {}, () => {});
    return result;
  }

  private snapshot() {
    return this.lockedValue(async room => room);
  }

  // Register before queueing a worker. A poll already waiting on the host
  // can then match the reply without waiting on this worker or the tool.
  private queueReport(report: OfficeReport) {
    const id = "report-" + promptDigest(JSON.stringify([report.key, report.reportedAt]));
    this.unsavedReports.set(id, report);
  }

  private async restoreReports() {
    for (const report of await this.pendingReports?.() ?? []) this.queueReport(report);
    this.reportsRestored = true;
  }

  private appendReports(room: Room) {
    if (!this.unsavedReports.size) return false;
    const ids = new Set(room.entries.map(entry => entry.id));
    let changed = false;
    for (const [id, report] of this.unsavedReports) {
      if (ids.has(id)) continue;
      if (room.pending) room.pending.reportStart ??= room.entries.length;
      room.proposal = room.focus = undefined;
      room.entries.push({ id, role: "secretary", name: "秘书", text: report.summary });
      changed = true;
    }
    return changed;
  }

  private retryReports() {
    if (this.closed || this.reportRetry) return;
    this.reportRetry = setTimeout(() => {
      this.reportRetry = undefined;
      void this.syncReports();
    }, 3000);
    this.reportRetry.unref();
  }

  async syncReports(report?: OfficeReport) {
    if (this.closed) return;
    if (report) this.queueReport(report);
    if (!this.pendingReports && !this.unsavedReports.size) return;
    await this.locked(async room => {
      if (!report && this.pendingReports) await this.restoreReports().catch(() => this.retryReports());
      const batch = [...this.unsavedReports.keys()];
      if (this.appendReports(room)) {
        try { await this.save(room); }
        catch (error) {
          // locked() normally absorbs a stop racing the worker snapshot.
          if (error instanceof StaleSnapshot) this.retryReports();
          throw error;
        }
      }
      // Clear only the batch confirmed on disk, never arrivals during save.
      for (const id of batch) this.unsavedReports.delete(id);
      return view(room);
    }).catch(() => this.retryReports());
  }

  async restore(connect: () => Promise<{ paseo: PaseoApi, close(): Promise<void> }>) {
    await this.syncReports();
    const room = await this.snapshot();
    if (this.closed || (!room.queue.length && !room.pending?.clientId && !room.preparation?.clientId)) return;
    const connection = await connect();
    if (this.closed) return connection.close();
    this.recovery = connection;
    this.wake(connection.paseo);
  }

  async close() {
    this.closed = true;
    clearTimeout(this.reportRetry);
    clearTimeout(this.timer);
    await writers.get(this.file);
    await this.recovery?.close();
  }

  private wake(paseo: PaseoApi, delay = 0) {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.foreground(() => this.get(paseo)).catch(() => {
        if (!this.closed) {
          console.warn("办公室队列推进失败，将自动重试。");
          this.wake(paseo, 3000);
        }
      });
    }, delay);
    this.timer.unref();
  }

  dismissFailed(clientId: string) {
    return this.lockedValue(async room => {
      const index = room.failed.findIndex(item => item.clientId === clientId);
      if (index >= 0) {
        room.failed.splice(index, 1);
        await this.write(room);
      }
      return view(room);
    });
  }

  async recover(clientId: string) {
    const job = (await this.snapshot()).failed.find(item => item.clientId === clientId);
    if (!job) throw new Error("未找到待恢复的消息。");
    return job.input;
  }

  async stop(paseo: PaseoApi, input: RpcInput<typeof officeStopRpc>) {
    const { round } = officeStopRpc.input.parse(input);
    return this.lockedValue(async room => {
      if (room.pending?.round === round) {
        // Paseo cancellation is agent-wide. Never interrupt a shared session.
        failRound(room, "办公室已停止等待本轮回复。已投递的任务可能仍在运行。", "stop");
        await this.write(room);
        if (room.queue.length) this.wake(paseo);
      }
      return view(room);
    });
  }

  private async enqueue(paseo: PaseoApi, input: Input, clientId: string) {
    const digest = promptDigest(JSON.stringify(input));
    // Resolve asides outside the file lock. A successful empty lookup allows
    // first-time provisioning, but a failed lookup must never erase identity.
    const before = input.target === "secretary" ? await this.snapshot() : undefined;
    let secretary: string | undefined;
    if (before && !before.receipts.some(r => r.clientId === clientId)) {
      secretary = secretaryBinding(before);
      if (!secretary) {
        try {
          secretary = (await bounded(findSecretaryAgent(paseo, { strict: true })))?.id;
        } catch {
          throw new Error("暂时无法核验秘书会话，消息未入队，请稍后重试。");
        }
      }
    }
    return this.lockedValue(async room => {
      const receipt = room.receipts.find(r => r.clientId === clientId);
      if (receipt) {
        if (receipt.digest !== digest) throw new Error("该 clientId 已用于另一条消息。");
      } else {
        if (before ? (before.seat ?? before.leader?.id) !== (room.seat ?? room.leader?.id)
                   : room.leader?.id !== input.target) {
          throw new Error("在场人选已变更，消息未发送。");
        }
        if (room.queue.length >= 32) throw new Error("办公室待发队列已满，请稍后重试。");
        room.receipts.push({ clientId, digest });
        room.queue.push({
          input, clientId, seat: room.seat ?? room.leader?.id,
          proposalId: input.proposalId === proposalId(before ?? room) && input.proposalId === proposalId(room)
            ? input.proposalId : undefined,
          focusId: before && recent(before, before.focus)?.source,
          secretary: before ? secretary ?? secretaryBinding(room) : undefined,
        });
        await this.write(room);
      }
      if (room.queue.length || room.pending) this.wake(paseo);
      return view(room);
    });
  }

  private async dispatch(
    paseo: PaseoApi,
    room: Room,
    request: Omit<Pending, "round" | "since" | "digest">,
    data: object,
    images?: OfficeImageAttachment[],
    sessionMode?: string,
    job?: Queued,
  ) {
    const round = randomUUID();
    const instructions = request.prepare ? prepareInstructions : request.kind === "leader" ? leaderInstructions :
      request.kind === "resume" ? resumeInstructions : room.leader ? asideInstructions : secretaryInstructions;
    // The current question is in data already. Advance only the speaker's
    // cursor after a validated response, so failures cannot consume context.
    const role = request.kind === "leader" ? "leader" : "secretary";
    const end = room.entries.length - (request.text !== undefined ? 1 : 0);
    const missed = room.entries.slice(room.heard[role], end)
      .filter(e => e.role !== "system" && !room.excluded.includes(e.id))
      .map(({ role, text, imageCount, action }) => ({ role, text, ...(imageCount ? { imageCount } : {}), action }));
    const context = request.kind === "leader"
      ? { opening: !!request.opening, currentMarkdown: currentDocument(room)?.action?.markdown }
      : {};
    const message = prompt(round, instructions, { ...data, ...context, missed });
    room[request.prepare ? "preparation" : "pending"] = { ...request, round, digest: promptDigest(message), since: Date.now() };
    room.error = undefined;
    // Persist before delivery. A restart may poll this round but must never resend it.
    await this.save(room);
    if (this.closed) return view(room);
    if (request.immediate) {
      // The committed revision fences off snapshots still awaiting host I/O.
      // Let the new round poll independently of that obsolete worker.
      this.worker = Promise.resolve();
      this.wake(paseo, 1500);
    }
    const deliver = async () => bounded(paseo.agents.ref(request.id).send(message, {
      messageId: round,
      activeTurnBehavior: request.immediate ? "interrupt" : "queue",
      ...(sessionMode ? { sessionMode } : {}),
      ...(images?.length ? { images } : {}),
    }));
    const failure = "未能确认送达，消息可能已送达。请先检查会话，避免重复发送。";
    if (request.clientId) {
      // A late rejection belongs only to its own persisted round.
      void deliver().catch(() => this.lockedValue(async latest => {
        if (this.closed) return;
        if (request.prepare) {
          if (latest.preparation?.round !== round) return;
          endPreparation(latest, true);
        } else {
          if (latest.pending?.round !== round) {
            // A later interrupt may already own the foreground. Recover only
            // an excluded request, never one with a validated reply.
            if (!request.immediate || !job || !latest.entries.some(entry =>
              entry.clientId === job.clientId && latest.excluded.includes(entry.id))) return;
            latest.failed.push({ ...job, error: failure });
            await this.write(latest);
            return;
          }
          failRound(latest, failure);
          if (job) latest.failed.push({ ...job, error: failure });
        }
        await this.write(latest);
        if (latest.queue.length) this.wake(paseo);
      })).catch(() => console.warn("办公室投递失败，未能记录状态。"));
      return view(room);
    }
    try {
      await deliver();
    } catch {
      if (request.prepare) endPreparation(room, true);
      else failRound(room, failure);
      await this.save(room);
    }
    return view(room);
  }

  async send(paseo: PaseoApi, input: Input) {
    const parsed = officeSendRpc.input.parse(input);
    if (parsed.clientId) return this.enqueue(paseo, parsed, parsed.clientId);
    return this.locked(room => this.submit(paseo, room, parsed));
  }

  async sendNow(paseo: PaseoApi, input: RpcInput<typeof officeSendNowRpc>) {
    const { clientId } = officeSendNowRpc.input.parse(input);
    // Work on a private snapshot outside the worker. dispatch/save commits
    // the claim and replacement round together, merging only new admissions.
    const room = await this.snapshot();
    const index = room.queue.findIndex(item => item.clientId === clientId);
    if (index < 0) throw new Error("消息已不在待发队列中。");
    const [job] = room.queue.splice(index, 1);
    if (job.input.clientId !== clientId || job.input.prepare) throw new Error("该消息无法立即发送。");
    try {
      return await this.submit(paseo, room, job.input, job, true);
    } catch (error) {
      if (error instanceof StaleSnapshot) throw new Error("办公室状态已变更，请刷新后核对待发消息。");
      throw error;
    }
  }

  private async submit(paseo: PaseoApi, room: Room, input: Input, job?: Queued, immediate = false) {
    const { text, target, reference, prepare, progress, images, clientId } = input;
    const reject = async (error: string) => {
      if (immediate) throw new Error(error);
      if (!job) return prepare ? view(room) : { ...view(room), error };
      room.error = error;
      room.failed.push({ ...job, error });
      add(room, "system", "办公室", `「${text.slice(0, 80) || "图片"}」未投递。\n${error}`);
      await this.save(room);
      return view(room);
    };
    if (job && job.seat !== (room.seat ?? room.leader?.id)) return reject("在场人选已变更，消息未发送。");
    if (prepare) {
      const script = preparation(room, prepare, target);
      if (!script || room.entries.at(-1)?.id !== prepare || room.pending || room.preparation || (!job && room.queue.length) ||
          target === "secretary" || text !== "继续备讲" || reference !== undefined || progress || images?.length) {
        return reject(prepareFailure);
      }
      const list = await bounded(directory(paseo)).catch(() => []);
      if (!room.leader || !current(list, room.leader)) {
        script.action.more = false;
        room.error = prepareFailure;
        if (job) return reject(prepareFailure);
        await this.save(room);
        return view(room);
      }
      return this.dispatch(paseo, room, { id: target, kind: "leader", prepare, clientId }, { prepare, steps: script.steps });
    }
    if ((!immediate && room.pending) || (!job && room.queue.length)) return reject("上一轮尚未结束，请稍后再发。");
    if (target !== "secretary" && room.leader?.id !== target) {
      return reject("在场人选已变更，消息未发送。");
    }
    let list: Candidate[];
    try {
      list = await bounded(directory(paseo, immediate ? target : undefined));
    } catch {
      return reject("暂时无法查询在场名单，请稍后重试。");
    }
    if (room.leader && !current(list, room.leader)) {
      if (immediate) return reject("在场人选已变更，消息未发送。");
      room.pending = undefined;
      finish(room, "原负责人已不在任务名单中。");
      room.error = "在场人选已变更，消息未发送。";
      if (job) return reject(room.error);
      await this.save(room);
      return view(room);
    }
    const secretary = target === "secretary";
    let id: string;
    let sessionMode: string | undefined;
    if (secretary) {
      try {
        if (immediate) {
          const active = await bounded(findSecretaryAgent(paseo, { strict: true }));
          if (active?.status === "error" || active?.providerUnavailable || (!active && job?.secretary)) {
            return reject("原秘书会话不可用，消息未发送。");
          }
          id = active?.id ?? await bounded(this.ensureSecretary(paseo));
        } else {
          id = await bounded(this.ensureSecretary(paseo));
        }
      } catch {
        return reject("暂时无法获取或启动秘书会话，请稍后重试。");
      }
      if (!id) return reject("暂时无法获取或启动秘书会话，请稍后重试。");
      if (job?.secretary && job.secretary !== id) return reject("秘书会话已变更，消息未发送。");
      sessionMode = await bounded(this.savedSecretaryModeId()).catch(() => undefined);
    } else {
      id = target;
    }
    if (immediate) {
      // Superseding an opening ends the wait, not the leader's attendance.
      if (room.pending) failRound(room, "办公室已结束上一轮等待，原任务可能仍在运行。", "superseded");
      endPreparation(room);
    }
    const position = secretary ? undefined : progressData(room, progress);
    const action = currentDocument(room)?.action;
    if (!room.preparation && action?.more) action.more = false;
    const candidates = secretary && !room.leader ? list : [];
    const proposal = recent(room, room.proposal);
    const prior = recent(room, room.focus);
    const bound = proposal && (job ? job.proposalId === proposal.source && input.proposalId === proposal.source
      : !input.proposalId || input.proposalId === proposal.source);
    // Do not fall back to a task mention when a proposal binding failed.
    const canUsePrior = !input.proposalId && !room.proposal && (!job || job.focusId === prior?.source);
    const source = bound ? proposal : canUsePrior ? prior : undefined;
    const who = !reference && source?.secretary === id && uniqueCurrent(candidates, source);
    const context = who && !otherCandidate(text, who, candidates) ? who : undefined;
    const direct = directInvite(text, candidates) ??
      (context && contextualInvite(text.replaceAll(context.name, "任务")) ? context : undefined);
    const confirm = !direct && bound && !proposal.requiresCommand && context && agrees(text) ? context : undefined;
    room.proposal = room.focus = undefined;
    const imageCount = images?.length;
    const entryText = reference ? (text ? `${text}\n引用：${reference}` : `引用：${reference}`) : text;
    const entry = add(room, "user", "我", entryText, undefined, imageCount);
    if (clientId) entry.clientId = clientId;
    return this.dispatch(paseo, room, {
      immediate: immediate || undefined, clientId, id, kind: secretary ? "secretary" : "leader", candidates, authorized: direct ?? confirm, text,
    }, { text, reference, ...(imageCount ? { imageCount } : {}), progress: position, leader: room.leader,
      session: secretary && room.leader ? session(room.leader) : undefined, candidates, direct, proposed: confirm }, images, sessionMode, job);
  }

  async get(paseo: PaseoApi) {
    let auto = false;
    const state = await this.locked(async room => {
      auto = !!(room.pending?.clientId || room.preparation?.clientId || room.queue.length);
      if (!room.pending && room.queue.length) {
        const job = room.queue.shift()!;
        return this.submit(paseo, room, job.input, job);
      }
      return this.poll(paseo, room);
    });
    if (state.queue?.length || (auto && (state.busy || state.preparing))) {
      this.wake(paseo, state.busy || !state.queue?.length ? 1500 : 0);
    } else if (this.recovery && !state.busy && !state.preparing) {
      const connection = this.recovery;
      this.recovery = undefined;
      await connection.close();
    }
    return state;
  }

  private async poll(paseo: PaseoApi, room: Room) {
    const p = room.pending;
    if (!p) {
      if (await pollPreparation(paseo, room)) await this.save(room);
      return view(room);
    }
    const page = await bounded(readPage(paseo, p.id)).catch(() => null);
    const expired = Date.now() - p.since > roundTimeout;
    if (!page || page.error || page.staleCursor || page.gap) {
      if (expired && (p.clientId || room.queue.length || Date.now() - p.since > roundTimeout * 2)) {
        failRound(room, "本轮等待超时，暂时无法读取会议回复；任务可能仍在运行，请先检查对应会话状态。");
        await this.save(room);
        return view(room);
      }
      return { ...view(room), error: "暂时无法读取会议回复，将自动重试。" };
    }
    // Some hosts publish an untagged receipt before switching from idle to running.
    // Only defer a pristine receipt, never malformed answers or crossed prompts.
    if (p.clientId && Date.now() - p.since < 5000 && page.agentId === p.id &&
        page.agent?.status === "idle" && !page.agent.activeTurn) {
      const row = page.entries.at(-1);
      if (row && !row.turnId && row.item.type === "user_message" &&
          promptDigest(row.item.text) === p.digest) return view(room);
    }
    let reply: Reply | undefined;
    let denied = false;
    try {
      reply = expired ? recoverReply(page, p) : readReply(page, p.id, p.round, p.digest);
      if (!reply) {
        if (expired) throw new OfficeProtocolError("timeout", "timeout");
        return view(room);
      }
      if (p.kind === "leader" && room.leader?.id !== p.id) {
        throw new OfficeProtocolError("validation", "wrong leader");
      }
      const doc = currentDocument(room)?.action;
      const action = reply.action;
      if (action?.kind === "show" && action.steps && action.markdown === undefined && p.kind === "leader" && !p.opening) {
        action.markdown = doc?.markdown;
        action.title ??= doc?.title;
      }
      if (action?.markdown) action.markdown = await sharedOfficeMedia.rewrite(action.markdown);
      if (action) checkAction(action, doc?.markdown);
      if (action && p.kind !== "leader") delete action.more;
      if (reply.leave && !mayLeave(p)) {
        throw new OfficeProtocolError("validation", "invalid leave");
      }
      if (reply.propose || reply.invite) {
        if (p.kind !== "secretary" || room.leader || (reply.propose && reply.invite)) {
          throw new OfficeProtocolError("validation", "invalid role");
        }
        if (reply.invite && (reply.invite.id !== p.authorized?.id || reply.invite.consent !== p.text)) {
          if (expired) throw new OfficeProtocolError("validation", "unauthorized");
          // The turn and speaker were verified. Preserve the account of other
          // work, but discard every action and explicitly correct any claim.
          denied = true;
          delete reply.invite;
          delete reply.action;
        }
        if (reply.propose && !p.candidates?.some(c => c.id === reply?.propose)) {
          throw new OfficeProtocolError("validation", "unknown leader");
        }
      }
    } catch (error) {
      failRound(room, describePollFailure(error, expired));
      await this.save(room);
      return view(room);
    }
    if (expired) {
      // Recover speech and materials, never renew consent or start another turn.
      if (reply.invite || reply.leave) room.error = "已找回答复，邀请或离场操作已过期，请重新确认。";
      delete reply.invite;
      delete reply.propose;
      delete reply.leave;
      if (reply.action) delete reply.action.more;
    }
    // Poll may have started before the tool committed its report. Include
    // those receipts before matching the validated reply in this same save.
    if (p.kind !== "leader") {
      if (this.pendingReports && !this.reportsRestored) {
        await this.restoreReports().catch(() => this.retryReports());
      }
      this.appendReports(room);
    }
    room.pending = undefined;
    if (reply.action?.kind === "show" || reply.action?.kind === "hide" || reply.leave) {
      endPreparation(room);
    } else if (room.preparation?.id === p.id) {
      await pollPreparation(paseo, room, page);
    }
    const leader = room.leader;
    if (p.kind === "leader" && leader) {
      add(room, "leader", leader.name, reply.text, reply.action);
      room.heard.leader = p.reportStart ?? room.entries.length;
      if (reply.leave) {
        finish(room, leader.name + " 已离场。");
        const sec = await bounded(findSecretaryAgent(paseo, { strict: true })).catch(() => null);
        if (sec) return this.dispatch(paseo, room, { id: sec.id, kind: "resume", clientId: p.clientId }, { departed: leader, session: session(leader) });
        room.error = "秘书暂不可用，请恢复后继续。";
      }
    } else {
      // Only match reports inserted during this round. An ordinary later
      // answer with the same text must still be delivered.
      const reports = p.reportStart === undefined ? [] : room.entries.slice(p.reportStart);
      let text = reply.text;
      let matched: OfficeEntry | undefined;
      for (const entry of reports) {
        // Match a complete block only. A substring can change the meaning
        // of an ordinary answer (for example, a negated decision).
        const body = "\n" + entry.text.trim() + "\n";
        const padded = "\n" + text + "\n";
        if (!padded.includes(body)) continue;
        text = padded.replace(body, "\n").trim();
        matched = entry;
      }
      const answer = !text && matched ? matched : add(room, "secretary", "秘书", text);
      if (reply.action) answer.action = reply.action;
      // Neither speaker saw reports appended after their request was sent.
      room.heard.secretary = p.reportStart ?? room.entries.length;
      const proposal = p.candidates?.find(c => c.id === reply.propose);
      if (denied) {
        room.error = "邀请未通过授权校验，未邀请负责人，也未执行本轮办公室操作。秘书可能已执行其他工作，请先核对秘书会话，避免重复发送。";
        add(room, "system", "办公室", room.error);
      } else if (!expired && p.kind === "secretary" && !leader && !matched && p.reportStart === undefined) {
        const binding = { secretary: p.id, source: answer.id, at: Date.now() };
        if (proposal) {
          const wording = answer.text.replaceAll(proposal.name, "任务");
          if (p.candidates && !otherCandidate(answer.text, proposal, p.candidates) && !ambiguousPeople.test(wording)) {
            room.proposal = { ...proposal, ...binding, requiresCommand: requiresCommand(wording) || undefined };
          }
        } else if (!reply.invite) {
          const who = turnFocus(p, answer);
          if (who) room.focus = { ...who, ...binding };
        }
      }
      if (reply.invite && p.authorized) {
        const candidate = uniqueCurrent(await bounded(directory(paseo)).catch(() => []), p.authorized);
        if (candidate && (await bounded(findSecretaryAgent(paseo, { strict: true })).catch(() => null))?.id === p.id) {
          room.leader = candidate;
          room.seat = p.round;
          room.heard.leader = room.entries.length;
          add(room, "system", "办公室", candidate.name + " 已入场。", { kind: "hide" });
          const { invitation, background } = reply.invite;
          return this.dispatch(paseo, room, { id: candidate.id, kind: "leader", opening: true, clientId: p.clientId }, { invitation, background });
        }
        room.error = "任务负责人或秘书已变更，请重新邀请。";
      }
    }
    await this.save(room);
    return view(room);
  }
}
