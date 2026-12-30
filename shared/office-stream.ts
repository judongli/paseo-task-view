import { defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const officeStreamRoleSchema = z.enum(["secretary", "leader"]);
export type OfficeStreamRole = z.infer<typeof officeStreamRoleSchema>;

export const officeStreamKindSchema = z.enum([
  "idle",
  "delta",
  "snapshot",
  "done",
  "error",
  "clear",
]);
export type OfficeStreamKind = z.infer<typeof officeStreamKindSchema>;

export const officeToolStatusSchema = z.enum(["running", "completed", "failed", "canceled"]);
export type OfficeToolStatus = z.infer<typeof officeToolStatusSchema>;

export const officeStreamEventSchema = z.object({
  kind: officeStreamKindSchema,
  round: z.string().min(1).optional(),
  role: officeStreamRoleSchema.optional(),
  name: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  text: z.string().optional(),
  delta: z.string().optional(),
  toolStatus: officeToolStatusSchema.optional(),
  reason: z.string().optional(),
  seq: z.number().int().nonnegative().optional(),
});
export type OfficeStreamEvent = z.infer<typeof officeStreamEventSchema>;

export const officeStreamSubscription = defineSubscription({
  name: "office.stream",
  input: z.object({
    reconnect: z.number().int().nonnegative().optional(),
  }),
  event: officeStreamEventSchema,
});

export interface OfficeStreamPreview {
  round: string;
  role: OfficeStreamRole;
  name: string;
  agentId: string;
  text: string;
  toolStatus?: OfficeToolStatus;
}

export function applyOfficeStreamEvent(
  prev: OfficeStreamPreview | null,
  event: OfficeStreamEvent,
): OfficeStreamPreview | null {
  switch (event.kind) {
    case "idle":
      return null;
    case "clear":
    case "error":
      if (!prev) return null;
      if (!event.round || prev.round === event.round) return null;
      return prev;
    case "done":
      // Keep the current preview until office.get commits the persisted entry
      // (or clears busy) so the bubble transitions cleanly without flicker.
      if (prev?.toolStatus && (!event.round || prev.round === event.round)) {
        const { toolStatus, ...reply } = prev;
        return reply.text ? reply : null;
      }
      return prev;
    case "snapshot": {
      if (!event.round || !event.role || !event.name || !event.agentId) return prev;
      const text = event.text ?? (event.toolStatus && prev?.round === event.round ? prev.text : "");
      if (!text && !event.toolStatus) return prev && prev.round === event.round ? null : prev;
      return {
        round: event.round,
        role: event.role,
        name: event.name,
        agentId: event.agentId,
        text,
        ...(event.toolStatus && { toolStatus: event.toolStatus }),
      };
    }
    case "delta": {
      if (!event.round || !event.role || !event.name || !event.agentId) return prev;
      const base = prev && prev.round === event.round ? prev.text : "";
      const nextText = event.text ?? (base + (event.delta ?? ""));
      if (!nextText) return prev && prev.round === event.round ? null : prev;
      return {
        round: event.round,
        role: event.role,
        name: event.name,
        agentId: event.agentId,
        text: nextText,
      };
    }
  }
}

export function resolveVisibleOfficeStreamPreview(
  preview: OfficeStreamPreview | null,
  state: { busy?: boolean; pendingRound?: string } | undefined,
): OfficeStreamPreview | null {
  if (!preview || (!preview.text && !preview.toolStatus) || !state?.busy) return null;
  if (state.pendingRound && preview.round !== state.pendingRound) return null;
  return preview;
}
