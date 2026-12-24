import { defineRpc, PluginAttachmentSearchPayloadSchema } from "@getpaseo/plugin";
import { z } from "zod";

export const TASK_MAP_SOURCE_ID = "task-map";
export const TASK_MAP_ITEM_ID = "task-map-todo";

export const taskMapDigestRpc = defineRpc({
  name: "task_map.digest",
  input: z.object({ workspaceId: z.string().min(1) }),
  output: z.object({
    text: z.string(),
    count: z.number(),
    rootId: z.string(),
    /** Content hash of the served digest; the composer embeds it in the attachment item id. */
    hash: z.string().optional(),
    /** True when the todo is unchanged since the last delivered one and text is the one-line notice. */
    compressed: z.boolean().optional(),
  }),
});

/**
 * The composer calls this when its attachment disappears (the host clears attachments on send),
 * recording which digest actually went out with a message. Only true delivery points record a
 * hash — this RPC and the secretary relay — so an unchanged todo collapses to one line on the
 * next message instead of repeating the full list.
 */
export const taskMapDigestSentRpc = defineRpc({
  name: "task_map.digest_sent",
  input: z.object({ workspaceId: z.string().min(1), hash: z.string().min(1) }),
  output: z.object({ ok: z.boolean() }),
});

/** Required by the attachment source contract; the digest is auto-attached, never searched. */
export const taskMapSearchRpc = defineRpc({
  name: "task_map.search",
  input: z.object({ query: z.string().optional() }).passthrough(),
  output: PluginAttachmentSearchPayloadSchema,
});

/** Agent metadata key the server writes on Leaders only; the composer reads it to find its task. */
export const TASK_MAP_META_KEY = "paseo-task-view.taskMap";

/**
 * Leader marker plus the hash of the last digest handed to that Leader. When the next digest has
 * the same hash, the attachment collapses to a one-line "unchanged" notice instead of the full todo.
 */
export type TaskMapMetadata = {
  agentId: string;
  workspaceId: string;
  lastDigestHash?: string;
  lastDigestAt?: string;
};

export function readTaskMapMetadata(metadata: unknown): TaskMapMetadata | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const value = (metadata as Record<string, unknown>)[TASK_MAP_META_KEY];
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { agentId, workspaceId, lastDigestHash, lastDigestAt } = value as Record<string, unknown>;
  if (typeof agentId !== "string" || !agentId || typeof workspaceId !== "string" || !workspaceId) {
    return null;
  }
  return {
    agentId,
    workspaceId,
    ...(typeof lastDigestHash === "string" && lastDigestHash ? { lastDigestHash } : {}),
    ...(typeof lastDigestAt === "string" && lastDigestAt ? { lastDigestAt } : {}),
  };
}
