import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { reportScreenshotSchema, taskPlanSchema } from "./plan-contracts";

export const agendaItemKindSchema = z.enum(["manual", "agent"]);
export type AgendaItemKind = z.infer<typeof agendaItemKindSchema>;

export const agendaItemStatusSchema = z.enum(["todo", "in_progress", "done"]);
export type AgendaItemStatus = z.infer<typeof agendaItemStatusSchema>;

export const agendaItemSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  kind: agendaItemKindSchema.default("manual"),
  status: agendaItemStatusSchema.default("todo"),
  workspaceId: z.string().nullable().default(null),
  notes: z.string().default(""),
  dueLabel: z.string().default(""),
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

export const secretaryInboxKindSchema = z.enum([
  "pending_review",
  "needs_input",
  "failed",
  "attention",
]);
export type SecretaryInboxKind = z.infer<typeof secretaryInboxKindSchema>;

export const secretaryInboxItemSchema = z.object({
  workspaceId: z.string(),
  hostId: z.string().nullable().default(null),
  workspaceTitle: z.string(),
  projectDisplayName: z.string(),
  branch: z.string().nullable().default(null),
  kind: secretaryInboxKindSchema,
  agentId: z.string().nullable().default(null),
  goalNodeId: z.string().nullable().default(null),
  goalTitle: z.string().nullable().default(null),
  planProgress: z.string().nullable().default(null),
  plan: taskPlanSchema.nullable().default(null),
  lastUserMessage: z.string().nullable().default(null),
  lastLeaderMessage: z.string().nullable().default(null),
  reportSummary: z.string().nullable().default(null),
  reportScreenshots: z.array(reportScreenshotSchema).default([]),
  updatedAt: z.string().nullable().default(null),
  unread: z.boolean().default(true),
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

// ─── RPC & Subscription Contracts ────────────────────────────────────────────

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
    workspaceId: z.string().trim().nullable().optional(),
    notes: z.string().trim().optional(),
    dueLabel: z.string().trim().optional(),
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

export const listSecretaryInboxRpc = defineRpc({
  name: "secretary.inbox.list",
  input: z.object({}),
  output: z.object({
    items: z.array(secretaryInboxItemSchema),
    runningCount: z.number().int().nonnegative(),
  }),
});

export const getSecretaryFeedRpc = defineRpc({
  name: "secretary.feed.get",
  input: z.object({}),
  output: z.object({
    inboxItems: z.array(secretaryInboxItemSchema),
    secretaryMessages: z.array(secretaryChatMessageSchema),
    secretaryAgentId: z.string().nullable(),
    secretaryStatus: z.enum(["not_started", "idle", "running", "error"]),
    receipts: z.array(routingReceiptSchema),
    runningCount: z.number().int().nonnegative(),
    jevStatus: jevStatusSchema,
  }),
});

export const sendSecretaryMessageRpc = defineRpc({
  name: "secretary.message.send",
  input: z.object({
    message: z.string().trim().min(1),
    forceSecretary: z.boolean().optional(),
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
