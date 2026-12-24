import { createHash } from "node:crypto";
import type { PaseoAgent, PaseoAgentPermissionResponse } from "@getpaseo/client";
import { z } from "zod";
import {
  questionSchema, type QuestionResponse, type QuestionSelection, type SecretaryQuestionCardData,
} from "../shared/secretary-questions";
import { isActiveSecretaryWorkspace, isSecretaryLeader } from "./secretary-directory";
import { connectLocalDreamPaseo } from "./local-dream-paseo";

type PendingQuestion = {
  card: SecretaryQuestionCardData;
  input: Record<string, unknown>;
  live: boolean;
};

const form = z.array(questionSchema.extend({
  multiSelect: z.boolean().default(false),
  allowOther: z.boolean().default(false),
  isOther: z.boolean().optional(),
  allowEmpty: z.boolean().default(false),
})).min(1);
const asyncRecord = z.object({
  item: z.object({
    type: z.literal("agentMessage"), delivery: z.literal("async"), id: z.string().min(1),
    questions: z.array(z.object({
      title: z.string().trim().min(1), options: z.array(z.string().min(1)).nullish(),
    })).min(1),
  }),
  resolution: z.undefined().optional(),
});

export function pendingQuestions(agent: PaseoAgent): PendingQuestion[] {
  const entries: PendingQuestion[] = [];
  const seen = new Set<string>();
  function add(requestId: string, input: Record<string, unknown>, live: boolean) {
    const parsed = form.safeParse(input.questions);
    if (!parsed.success) return;
    const questions = parsed.data.map(({ isOther, ...q }) => ({
      ...q, allowOther: q.allowOther || isOther === true || !q.options.length,
    }));
    // Paseo keys answers by header. Never silently overwrite a second answer.
    if (new Set(questions.map(q => q.header)).size !== questions.length) return;
    const version = createHash("sha256").update(JSON.stringify(questions)).digest("hex");
    entries.push({ card: { agentId: agent.id, requestId, version, questions }, input, live });
  }
  for (const request of agent.pendingPermissions ?? []) {
    if (!request?.id || seen.has(request.id)) continue;
    seen.add(request.id);
    // A tool approval containing a questions field must never become an allow action.
    if (request.kind === "question" && request.input) add(request.id, request.input, true);
  }

  // Codex projects the same persisted agentMessage as a permission when the session is live.
  if (agent.provider !== "codex") return entries;
  const saved = agent.persistence?.metadata?.asyncQuestions ?? (agent as { asyncQuestions?: unknown }).asyncQuestions;
  if (!Array.isArray(saved)) return entries;
  for (const record of saved) {
    const parsed = asyncRecord.safeParse(record);
    if (!parsed.success) continue;
    const { item } = parsed.data;
    const id = `permission-${item.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    add(id, {
      questions: item.questions.map((q, index) => ({
        id: String(index), header: `Question ${index + 1}`, question: q.title,
        options: (q.options ?? []).map(label => ({ label })), isOther: true,
      })),
    }, false);
  }
  return entries;
}

export function questionsByWorkspace(agents: readonly PaseoAgent[]) {
  const cards = new Map<string, SecretaryQuestionCardData[]>();
  for (const agent of agents) {
    if (!agent.workspaceId || !isSecretaryLeader(agent) || agent.archivedAt) continue;
    for (const { card } of pendingQuestions(agent)) {
      const group = cards.get(agent.workspaceId) ?? [];
      group.push(card);
      cards.set(agent.workspaceId, group);
    }
  }
  return cards;
}

export function buildQuestionResponse(
  { card, input }: PendingQuestion, selections: QuestionSelection[] | null,
): PaseoAgentPermissionResponse {
  const questions = card.questions;
  if (selections === null) {
    if (!questions.every(q => q.allowEmpty && !q.options.length)) {
      return { behavior: "deny", message: "Dismissed by user" };
    }
    selections = questions.map(() => ({ selected: [], other: "" }));
  }
  if (selections.length !== questions.length) throw new Error("请回答全部问题。");
  const answers: Record<string, string> = Object.create(null);
  questions.forEach((q, i) => {
    const { selected, other } = selections[i];
    const text = other.trim();
    if ((!q.multiSelect && selected.length > 1) || new Set(selected).size !== selected.length ||
        selected.some(n => !Number.isInteger(n) || !q.options[n]) || (text && !q.allowOther)) {
      throw new Error("选项无效，请重新选择。");
    }
    const labels = selected.map(n => q.options[n].label);
    if (text) {
      if (!q.multiSelect) labels.length = 0;
      labels.push(text);
    }
    if (!labels.length) {
      if (!q.allowEmpty || !q.allowOther) throw new Error("请回答全部问题。");
      if (q.options.length) return;
    }
    answers[q.header] = labels.join(", ");
  });
  return { behavior: "allow", updatedInput: { ...input, answers: { ...answers } } };
}

const inFlight = new Set<string>();

export async function respondToQuestion(input: QuestionResponse, connect = connectLocalDreamPaseo) {
  const { agentId, workspaceId, requestId, version, answers } = input;
  const key = JSON.stringify([agentId, requestId]);
  if (inFlight.has(key)) throw new Error("正在处理该问题，请勿重复提交。");
  inFlight.add(key);
  try {
    // The high-level handle only queues the message. Use the verified local daemon for an ACK.
    const connection = await connect();
    try {
      const handle = connection.paseo.agents.ref(agentId);
      const read = async () => {
        const [workspace, result] = await Promise.all([
          connection.paseo.workspaces.ref(workspaceId).refresh(), handle.refresh(),
        ]);
        const agent = result?.agent;
        if (!workspace || workspace.id !== workspaceId || !isActiveSecretaryWorkspace(workspace) ||
            !agent || agent.id !== agentId || agent.workspaceId !== workspaceId || agent.archivedAt ||
            !isSecretaryLeader(agent)) throw new Error("任务或负责人已变更，请刷新后重试。");
        const pending = pendingQuestions(agent).find(q => q.card.requestId === requestId);
        if (!pending || pending.card.version !== version) throw new Error("问题已处理或内容已变更，请查看最新消息。");
        return pending;
      };
      let pending = await read();
      if (!pending.live) {
        // Listing commands loads a cold, non-archived session without starting a turn or reloading it.
        await handle.commands().catch(() => undefined);
        pending = await read();
        if (!pending.live) throw new Error("问题尚未恢复，请进入原现场确认。");
      }
      const response = buildQuestionResponse(pending, answers);
      await connection.respondToPermissionAndWait(agentId, requestId, response);
      return { ok: true as const };
    } finally {
      await connection.close().catch(() => {});
    }
  } finally {
    inFlight.delete(key);
  }
}
