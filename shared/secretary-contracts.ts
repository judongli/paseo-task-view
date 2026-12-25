import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { questionResponseSchema, secretaryQuestionCardSchema } from "./secretary-questions";
import { reportScreenshotSchema, taskPlanSchema } from "./plan-contracts";

export const SECRETARY_ROLE_LABEL = "paseo.role";
export const SECRETARY_ROLE_VALUE = "secretary";

export const agendaItemKindSchema = z.enum(["manual", "agent"]);
export type AgendaItemKind = z.infer<typeof agendaItemKindSchema>;

export const agendaItemStatusSchema = z.enum(["todo", "in_progress", "done"]);
export type AgendaItemStatus = z.infer<typeof agendaItemStatusSchema>;

export const agendaBucketSchema = z.enum(["today", "memo"]);
export type AgendaBucket = z.infer<typeof agendaBucketSchema>;

export const memoDocIdSchema = z.string().min(1).max(200).regex(/^[a-zA-Z0-9_-]+$/);
export const TODO_DOC_ID = "todo";
export const DEFAULT_TODO_CONTENT = "# 待办\n\n";
export const memoRefSchema = z.object({
  docId: z.string().min(1),
  docTitle: z.string().default(""),
  taskText: z.string().min(1),
});

export const agendaItemSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  kind: agendaItemKindSchema.default("manual"),
  status: agendaItemStatusSchema.default("todo"),
  bucket: agendaBucketSchema.default("today"),
  completedAt: z.string().nullable().default(null),
  workspaceId: z.string().nullable().default(null),
  notes: z.string().default(""),
  dueLabel: z.string().default(""),
  memoRef: memoRefSchema.nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AgendaItem = z.infer<typeof agendaItemSchema>;

export const agendaDocumentSchema = z.object({
  revision: z.number().int().nonnegative().default(0),
  updatedAt: z.string(),
  items: z.array(agendaItemSchema).default([]),
});
export type AgendaDocument = z.infer<typeof agendaDocumentSchema>;

export const memoDocSummarySchema = z.object({
  id: memoDocIdSchema,
  title: z.string(),
  preview: z.string(),
  checklistDone: z.number().int().nonnegative(),
  checklistTotal: z.number().int().nonnegative(),
  updatedAt: z.string(),
});
export type MemoDocSummary = z.infer<typeof memoDocSummarySchema>;

export const memoRevisionSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const memoDocSchema = memoDocSummarySchema.extend({ content: z.string(), revision: memoRevisionSchema });
export type MemoDoc = z.infer<typeof memoDocSchema>;
const saveMemoDocResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("saved"), doc: memoDocSchema }),
  z.object({ status: z.literal("conflict"), doc: memoDocSchema.nullable() }),
]);
export type SaveMemoDocResult = z.infer<typeof saveMemoDocResultSchema>;

export const MAX_TASK_MEMORY_BYTES = 40 * 1024;
export const MAX_MEMORY_FILE_BYTES = 64 * 1024;

export const secretaryMemoryFileSummarySchema = z.object({
  name: z.string(),
  title: z.string(),
  description: z.string(),
  isIndex: z.boolean(),
  byteSize: z.number().int().nonnegative(),
  updatedAt: z.string(),
  revision: z.string(),
});
export type SecretaryMemoryFileSummary = z.infer<typeof secretaryMemoryFileSummarySchema>;

export const secretaryMemoryFileSchema = secretaryMemoryFileSummarySchema.extend({ content: z.string() });
export type SecretaryMemoryFile = z.infer<typeof secretaryMemoryFileSchema>;

export const secretaryMemoryDreamResultSchema = z.object({
  ok: z.boolean(),
  status: z.enum(["completed", "started", "skipped", "error"]),
  summary: z.string(),
  updatedFiles: z.array(z.string()).optional(),
});
export type SecretaryMemoryDreamResult = z.infer<typeof secretaryMemoryDreamResultSchema>;

export interface SecretaryMemoryDreamSchedule {
  enabled: boolean;
  hour: number;
  minute: number;
  lastAutoRunDate: string | null;
  lastRunAt: string | null;
  lastStatus: "completed" | "skipped" | "error" | null;
  lastSummary: string | null;
}

const dreamSchedulePreferencesSchema = z.object({
  enabled: z.boolean(),
  hour: z.number().int().min(0).max(23),
  minute: z.number().int().min(0).max(59),
});

export const secretaryMemoryDreamScheduleSchema = dreamSchedulePreferencesSchema.extend({
  lastAutoRunDate: z.iso.date().nullable(),
  lastRunAt: z.iso.datetime({ offset: true }).nullable(),
  lastStatus: z.enum(["completed", "skipped", "error"]).nullable(),
  lastSummary: z.string().nullable(),
});

export const secretaryInboxKindSchema = z.enum([
  "pending_review",
  "needs_input",
  "failed",
  "attention",
]);
export type SecretaryInboxKind = z.infer<typeof secretaryInboxKindSchema>;

export const respondSecretaryQuestionRpc = defineRpc({
  name: "secretary.inbox.respond_question",
  input: questionResponseSchema,
  output: z.object({ ok: z.literal(true) }),
});

export const watchSecretaryQuestions = defineSubscription({
  name: "secretary.inbox.questions_changed",
  input: z.object({}),
  event: z.object({}),
});

export const secretaryInboxItemSchema = z.object({
  questionCards: z.array(secretaryQuestionCardSchema).optional(),
  workspaceId: z.string(),
  hostId: z.string().nullable().default(null),
  workspaceTitle: z.string(),
  projectDisplayName: z.string(),
  branch: z.string().nullable().default(null),
  /** Leader workspace root; lets the client resolve file links in messages. */
  workspaceDirectory: z.string().nullable().default(null),
  kind: secretaryInboxKindSchema,
  agentId: z.string().nullable().default(null),
  goalNodeId: z.string().nullable().default(null),
  goalTitle: z.string().nullable().default(null),
  planProgress: z.string().nullable().default(null),
  plan: taskPlanSchema.nullable().default(null),
  lastUserMessage: z.string().nullable().default(null),
  lastLeaderMessage: z.string().nullable().default(null),
  /** Newest Leader turn in order: prose plus one-line tool-call rows. Empty when unknown. */
  leaderTurn: z.array(z.discriminatedUnion("type", [
    z.object({ type: z.literal("text"), text: z.string() }),
    z.object({
      type: z.literal("tool"), name: z.string(), summary: z.string(),
      status: z.enum(["running", "completed", "failed", "canceled"]),
    }),
  ])).default([]),
  reportSummary: z.string().nullable().default(null),
  reportScreenshots: z.array(reportScreenshotSchema).default([]),
  updatedAt: z.string().nullable().default(null),
  unread: z.boolean().default(true),
  unreadReply: z.boolean().optional(),
});
export type SecretaryInboxItem = z.infer<typeof secretaryInboxItemSchema>;

export const secretaryChatMessageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant"]),
  text: z.string(),
  timestamp: z.string().nullable().default(null),
});
export type SecretaryChatMessage = z.infer<typeof secretaryChatMessageSchema>;

export const routingReceiptSchema = z.object({
  id: z.string(),
  text: z.string(),
  targetWorkspaceId: z.string(),
  targetTitle: z.string(),
  via: z.enum(["quote", "jev"]),
  confidence: z.number().nullable().default(null),
  latencyMs: z.number().nullable().default(null),
  createdAt: z.string(),
});
export type RoutingReceipt = z.infer<typeof routingReceiptSchema>;

export const jevStatusSchema = z.object({
  configured: z.boolean(),
  endpoint: z.string(),
  model: z.string(),
  lastStatus: z.enum(["ok", "error", "untested"]),
  lastLatencyMs: z.number().nullable().default(null),
  lastError: z.string().nullable().default(null),
});
export type JevStatus = z.infer<typeof jevStatusSchema>;

export const runningLeaderSchema = z.object({
  workspaceId: z.string(),
  workspaceTitle: z.string(),
  agentId: z.string(),
  activityLabel: z.string(),
  startedAt: z.string().nullable().default(null),
});
export type RunningLeader = z.infer<typeof runningLeaderSchema>;

export const leaderRosterLiveStateSchema = z.enum([
  "needs_input",
  "running",
  "pending_review",
  "failed",
  "attention",
  "idle",
]);
export type LeaderRosterLiveState = z.infer<typeof leaderRosterLiveStateSchema>;

export const taskStatePriority: Record<LeaderRosterLiveState, number> = {
  needs_input: 0, pending_review: 1, failed: 2, attention: 3, running: 4, idle: 5,
};

export const TASK_BUCKET_META_KEY = "paseo.taskBucket";
export const taskBucketSchema = z.enum(["autonomous", "active", "paused", "completed"]);
export type TaskBucket = z.infer<typeof taskBucketSchema>;

/** Missing or unknown values are "active": historical data stores it as null. */
export function readTaskBucketFromMetadata(metadata: Record<string, unknown> | null | undefined): TaskBucket {
  // The legacy stored value "priority" is no longer a bucket, so it falls back to "active".
  const parsed = taskBucketSchema.safeParse(metadata?.[TASK_BUCKET_META_KEY]);
  return parsed.success ? parsed.data : "active";
}

export function isActiveTaskBucket(bucket: TaskBucket): boolean {
  return bucket === "autonomous" || bucket === "active";
}

/** Shared by the server and every client list, so all views agree on order. */
export function compareLeaderRosterEntries(
  a: Pick<LeaderRosterEntry, "autonomous" | "liveState" | "updatedAt">,
  b: Pick<LeaderRosterEntry, "autonomous" | "liveState" | "updatedAt">,
): number {
  return Number(a.autonomous) - Number(b.autonomous) ||
    taskStatePriority[a.liveState] - taskStatePriority[b.liveState] ||
    (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
}

export function isPendingTaskState(state: LeaderRosterLiveState) {
  return taskStatePriority[state] < taskStatePriority.running;
}

// The chat feed's "pending" set tracks message read state and live question
// cards only. Actionable task states (needs_input / pending_review / failed)
// stay visible on the sidebar and progress map but never pin a read card in
// the middle-column chat flow.
export function pendingWorkspaceIds(
  items: readonly Pick<SecretaryInboxItem, "workspaceId" | "unread" | "questionCards">[],
): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.unread || item.questionCards?.length) ids.add(item.workspaceId);
  }
  return ids;
}

// Reading a message clears only its attention signal. Actionable states
// belong to the live question or plan, never to an archived message kind.
export function reconcileTaskState(
  state: LeaderRosterLiveState, running: boolean, unread: boolean,
): LeaderRosterLiveState {
  if (state === "needs_input" || state === "pending_review" || state === "failed") return state;
  return unread ? "attention" : running ? "running" : "idle";
}

export function isTaskAgentRunning(status: string | null | undefined): boolean {
  return status === "running" || status === "initializing";
}

export function resolveTaskRunningState({
  rawStatus,
  childWsRunning,
  hasFamilyAgents,
  runningAgentCount,
}: {
  rawStatus: string;
  childWsRunning: boolean;
  hasFamilyAgents: boolean;
  runningAgentCount: number;
}): boolean {
  // Workspace status can lag after the last Agent stops. Consult it only
  // when there are no Agent states to use, such as during worktree setup.
  return hasFamilyAgents ? runningAgentCount > 0 : rawStatus === "running" || childWsRunning;
}

export function resolveTaskLiveState({ rawStatus, leader, isRunning, summary }: {
  rawStatus: string;
  leader?: {
    status?: string | null;
    attentionReason?: string | null;
    requiresAttention?: boolean | null;
  } | null;
  isRunning: boolean;
  summary?: { goalStatus?: string | null; pendingReview?: number; failed?: number };
}): LeaderRosterLiveState {
  if (rawStatus === "needs_input" || leader?.attentionReason === "permission") return "needs_input";
  if (summary?.goalStatus === "pending_review" || (summary?.pendingReview ?? 0) > 0) return "pending_review";
  if (rawStatus === "failed" || leader?.status === "error" || (summary?.failed ?? 0) > 0) return "failed";
  if (isTaskAgentRunning(leader?.status)) return "running";
  if (rawStatus === "attention" || leader?.requiresAttention) return "attention";
  // Background work is independent of a stopped Leader's notifications.
  return isRunning ? "running" : "idle";
}

export function leaderMessageUnread(
  leaderRunning: boolean,
  messageAt: string | null,
  effectiveReadAt: string | null,
): boolean {
  return !leaderRunning && (!effectiveReadAt || (messageAt !== null && Date.parse(messageAt) > Date.parse(effectiveReadAt)));
}

export const leaderRosterEntrySchema = z.object({
  workspaceId: z.string(),
  workspaceTitle: z.string(),
  liveState: leaderRosterLiveStateSchema,
  runningAgentCount: z.number().int().nonnegative().default(0),
  runningWorkerCount: z.number().int().nonnegative().default(0),
  activityLabel: z.string().nullable().default(null),
  startedAt: z.string().nullable().default(null),
  plan: taskPlanSchema.nullable().default(null),
  done: z.number().int().nonnegative().default(0),
  total: z.number().int().nonnegative().default(0),
  updatedAt: z.string().nullable().default(null),
  autonomous: z.boolean().default(false),
});
export type LeaderRosterEntry = z.infer<typeof leaderRosterEntrySchema>;

// ─── RPC & Subscription Contracts ────────────────────────────────────────────

const memoryNameInput = z.string().min(1).max(255);

export const secretaryMemoryListRpc = defineRpc({
  name: "secretary.memory.list",
  input: z.object({}),
  output: z.object({ files: z.array(secretaryMemoryFileSummarySchema) }),
});

export const secretaryMemoryReadRpc = defineRpc({
  name: "secretary.memory.read",
  input: z.object({ name: memoryNameInput.optional() }),
  output: z.object({ file: secretaryMemoryFileSchema }),
});

export const secretaryMemorySaveRpc = defineRpc({
  name: "secretary.memory.save",
  input: z.object({
    name: memoryNameInput.optional(),
    title: z.string().optional(),
    content: z.string().max(MAX_MEMORY_FILE_BYTES),
    baseRevision: z.string().optional(),
    createOnly: z.literal(true).optional(),
  }),
  output: z.object({ file: secretaryMemoryFileSchema }),
});

export const secretaryMemoryDeleteRpc = defineRpc({
  name: "secretary.memory.delete",
  input: z.object({ name: memoryNameInput }),
  output: z.object({ ok: z.literal(true) }),
});

export const secretaryMemoryDreamRpc = defineRpc({
  name: "secretary.memory.dream",
  input: z.object({ poll: z.literal(true).optional(), taskSync: z.literal(true).optional() }).refine(v => !(v.poll && v.taskSync)),
  output: secretaryMemoryDreamResultSchema,
});

export const secretaryMemoryDreamConfigGetRpc = defineRpc({
  name: "secretary.memory.dream-config.get",
  input: z.object({}),
  output: z.object({ schedule: secretaryMemoryDreamScheduleSchema }),
});

export const secretaryMemoryDreamConfigSetRpc = defineRpc({
  name: "secretary.memory.dream-config.set",
  input: dreamSchedulePreferencesSchema.partial(),
  output: z.object({ schedule: secretaryMemoryDreamScheduleSchema }),
});

export const listAgendaRpc = defineRpc({
  name: "secretary.agenda.list",
  input: z.object({}),
  output: z.object({
    agenda: agendaDocumentSchema,
  }),
});

export const watchAgendaSubscription = defineSubscription({
  name: "secretary.agenda.watch",
  input: z.object({}),
  event: z.object({
    agenda: agendaDocumentSchema,
  }),
});

export const upsertAgendaItemRpc = defineRpc({
  name: "secretary.agenda.upsert",
  input: z.object({
    id: z.string().trim().min(1).optional(),
    title: z.string().trim().min(1),
    kind: agendaItemKindSchema.optional(),
    status: agendaItemStatusSchema.optional(),
    bucket: agendaBucketSchema.optional(),
    workspaceId: z.string().trim().nullable().optional(),
    notes: z.string().trim().optional(),
    dueLabel: z.string().trim().optional(),
    memoRef: memoRefSchema.extend({ docId: memoDocIdSchema }).nullable().optional(),
  }),
  output: z.object({
    agenda: agendaDocumentSchema,
    item: agendaItemSchema,
  }),
});

export const deleteAgendaItemRpc = defineRpc({
  name: "secretary.agenda.delete",
  input: z.object({
    id: z.string().min(1),
  }),
  output: z.object({
    agenda: agendaDocumentSchema,
  }),
});

export const listMemoDocsRpc = defineRpc({
  name: "secretary.memo.list",
  input: z.object({}),
  output: z.object({ docs: z.array(memoDocSummarySchema) }),
});

export const getMemoDocRpc = defineRpc({
  name: "secretary.memo.get",
  input: z.object({ id: memoDocIdSchema }),
  output: z.object({ doc: memoDocSchema.nullable() }),
});

export const saveMemoDocRpc = defineRpc({
  name: "secretary.memo.save",
  input: z.object({
    id: memoDocIdSchema.optional(),
    baseRevision: memoRevisionSchema.optional(),
    title: z.string().trim().min(1).optional(),
    content: z.string(),
  }).refine(({ id, baseRevision }) => Boolean(id) === Boolean(baseRevision)),
  output: saveMemoDocResultSchema,
});

export const memoImageMimeTypeSchema = z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]);
export const memoImageRelativePathSchema = z.string().regex(/^assets\/[A-Za-z0-9_-]{1,250}\.(?:png|jpe?g|webp|gif)$/);
export const MAX_MEMO_IMAGE_BYTES = 10 * 1024 * 1024;
export const memoImageBase64Schema = z.string().min(1).max(4 * Math.ceil(MAX_MEMO_IMAGE_BYTES / 3));

export const saveMemoImageRpc = defineRpc({
  name: "secretary.memo.image.save",
  input: z.object({
    docId: memoDocIdSchema,
    data: memoImageBase64Schema,
    mimeType: memoImageMimeTypeSchema,
    alt: z.string().optional(),
  }),
  output: z.object({ relativePath: memoImageRelativePathSchema, markdown: z.string() }),
});

export const readMemoImageRpc = defineRpc({
  name: "secretary.memo.image.read",
  input: z.object({ relativePath: memoImageRelativePathSchema }),
  output: z.object({ dataUrl: z.string(), mimeType: memoImageMimeTypeSchema }).nullable(),
});

export const deleteMemoDocRpc = defineRpc({
  name: "secretary.memo.delete",
  input: z.object({ id: memoDocIdSchema }),
  output: z.object({ ok: z.boolean() }),
});

export const promoteMemoTaskRpc = defineRpc({
  name: "secretary.memo.promote_to_today",
  input: z.object({
    docId: memoDocIdSchema,
    taskText: z.string().trim().min(1),
    dueLabel: z.string().trim().optional(),
  }),
  output: z.object({ agenda: agendaDocumentSchema, item: agendaItemSchema }),
});

export const watchMemoDocsSubscription = defineSubscription({
  name: "secretary.memo.watch",
  input: z.object({}),
  event: z.object({ docs: z.array(memoDocSummarySchema) }),
});

export const getTodoDocRpc = defineRpc({
  name: "secretary.todo.get",
  input: z.object({}),
  output: z.object({ doc: memoDocSchema }),
});

export const saveTodoDocRpc = defineRpc({
  name: "secretary.todo.save",
  input: z.object({
    content: z.string(),
    baseRevision: memoRevisionSchema,
  }),
  output: saveMemoDocResultSchema,
});

export const watchTodoDocSubscription = defineSubscription({
  name: "secretary.todo.watch",
  input: z.object({}),
  event: z.object({ doc: memoDocSchema }),
});

export const getSecretaryTaskStatesRpc = defineRpc({
  name: "secretary.task_states.get",
  input: z.object({}),
  output: z.object({
    states: z.array(leaderRosterEntrySchema.pick({
      workspaceId: true, liveState: true, runningAgentCount: true, runningWorkerCount: true,
    })),
  }),
});

export const listSecretaryInboxRpc = defineRpc({
  name: "secretary.inbox.list",
  input: z.object({ preview: z.boolean().optional(), watching: z.array(z.string()).optional() }),
  output: z.object({
    items: z.array(secretaryInboxItemSchema),
    runningCount: z.number().int().nonnegative(),
  }),
});

export const mentionableLeaderSchema = z.object({
  workspaceId: z.string(),
  workspaceTitle: z.string(),
  agentId: z.string(),
  running: z.boolean().default(false),
});
export type MentionableLeader = z.infer<typeof mentionableLeaderSchema>;

export const secretaryImageAttachmentSchema = z.object({
  data: z.string().min(1),
  mimeType: z.string().min(1),
});
export type SecretaryImageAttachment = z.infer<typeof secretaryImageAttachmentSchema>;

export const getSecretaryFeedRpc = defineRpc({
  name: "secretary.feed.get",
  input: z.object({}),
  output: z.object({
    inboxItems: z.array(secretaryInboxItemSchema),
    secretaryMessages: z.array(secretaryChatMessageSchema),
    secretaryAgentId: z.string().nullable(),
    secretaryStatus: z.enum(["not_started", "idle", "running", "error"]),
    secretaryActivityLabel: z.string().nullable().default(null),
    receipts: z.array(routingReceiptSchema),
    runningLeaders: z.array(runningLeaderSchema).default([]),
    leaderRoster: z.array(leaderRosterEntrySchema).default([]),
    mentionableLeaders: z.array(mentionableLeaderSchema).default([]),
    runningCount: z.number().int().nonnegative(),
    jevStatus: jevStatusSchema,
  }),
});

export const sendSecretaryMessageRpc = defineRpc({
  name: "secretary.message.send",
  input: z.object({
    message: z.string().trim().default(""),
    images: z.array(secretaryImageAttachmentSchema).max(6).optional(),
    forceSecretary: z.boolean().optional(),
    isRedirect: z.boolean().optional(),
    explicitTarget: z
      .object({
        workspaceId: z.string().min(1),
        agentId: z.string().min(1),
        workspaceTitle: z.string().min(1),
      })
      .nullable()
      .optional(),
  }),
  output: z.object({
    routedTo: z.enum(["leader", "secretary"]),
    via: z.enum(["quote", "jev", "fallback"]),
    targetWorkspaceId: z.string().nullable().default(null),
    targetTitle: z.string().nullable().default(null),
    secretaryAgentId: z.string().nullable().default(null),
    confidence: z.number().nullable().default(null),
    latencyMs: z.number().nullable().default(null),
    jevError: z.string().nullable().default(null),
  }),
});

export const updateJevConfigRpc = defineRpc({
  name: "secretary.jev.update",
  input: z.object({
    apiKey: z.string().trim().min(1),
    endpoint: z.string().trim().optional(),
    model: z.string().trim().optional(),
  }),
  output: z.object({
    jevStatus: jevStatusSchema,
  }),
});

export const replyToLeaderRpc = defineRpc({
  name: "secretary.inbox.reply",
  input: z.object({
    agentId: z.string().min(1),
    workspaceId: z.string().min(1).optional(),
    message: z.string().trim().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
  }),
});

export const markInboxReadRpc = defineRpc({
  name: "secretary.inbox.mark_read",
  input: z.object({
    workspaceId: z.string().min(1),
    read: z.boolean().default(true),
    markerAt: z.string().nullable().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
  }),
});

export const clearReadInboxRpc = defineRpc({
  name: "secretary.inbox.clear_read",
  input: z.object({
    workspaceIds: z.array(z.string().min(1)).optional(),
  }),
  output: z.object({
    clearedCount: z.number().int().nonnegative(),
  }),
});

export const secretaryThinkingOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
});

export const secretaryModelOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  thinkingOptions: z.array(secretaryThinkingOptionSchema).default([]),
});

export const secretaryModeOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
});

export const secretaryProviderOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  available: z.boolean(),
  models: z.array(secretaryModelOptionSchema).default([]),
  modes: z.array(secretaryModeOptionSchema).default([]),
});

export const secretaryProfileOptionSchema = z.object({
  name: z.string(),
  provider: z.string(),
  model: z.string().nullable().default(null),
  modeId: z.string().nullable().default(null),
  thinkingOptionId: z.string().nullable().default(null),
});

export const secretaryCurrentModelSchema = z.object({
  provider: z.string(),
  model: z.string().nullable().default(null),
  modeId: z.string().nullable().default(null),
  thinkingOptionId: z.string().nullable().default(null),
  profileName: z.string().nullable().default(null),
});

export type SecretaryModelOption = z.infer<typeof secretaryModelOptionSchema>;
export type SecretaryProviderOption = z.infer<typeof secretaryProviderOptionSchema>;
export type SecretaryProfileOption = z.infer<typeof secretaryProfileOptionSchema>;
export type SecretaryCurrentModel = z.infer<typeof secretaryCurrentModelSchema>;

export const getSecretaryModelCatalogRpc = defineRpc({
  name: "secretary.model.catalog",
  input: z.object({}),
  output: z.object({
    current: secretaryCurrentModelSchema,
    profiles: z.array(secretaryProfileOptionSchema),
    providers: z.array(secretaryProviderOptionSchema),
  }),
});

export const updateSecretaryModelRpc = defineRpc({
  name: "secretary.model.update",
  input: z.object({
    provider: z.string().trim().min(1),
    model: z.string().trim().nullable().optional(),
    modeId: z.string().trim().nullable().optional(),
    thinkingOptionId: z.string().trim().nullable().optional(),
    profileName: z.string().trim().nullable().optional(),
  }),
  output: z.object({
    current: secretaryCurrentModelSchema,
    recreated: z.boolean(),
  }),
});

export const handoffSecretarySessionResultSchema = z.object({
  previousAgentId: z.string().nullable(),
  newAgentId: z.string(),
  promptVersion: z.string(),
  summaryMode: z.enum(["llm", "fallback", "empty"]),
  summaryPreview: z.string(),
  handedOffTurns: z.number().int().nonnegative(),
});
export type HandoffSecretarySessionResult = z.infer<typeof handoffSecretarySessionResultSchema>;

export const handoffSecretarySessionRpc = defineRpc({
  name: "secretary.session.handoff",
  input: z.object({}),
  output: handoffSecretarySessionResultSchema,
});
