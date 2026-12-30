import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const SECRETARY_NEXT_WORK_KEY = "__secretary_next_work__";

export const secretaryPlansRpc = defineRpc({
  name: "secretary.plans",
  input: z.object({}).strict(),
  output: z.object({
    plans: z.array(z.object({
      key: z.string(),
      at: z.string(),
      reason: z.string(),
      target: z.object({ workspaceId: z.string(), thingId: z.string() }).optional(),
      targetTitle: z.string().optional(),
    })),
    pending: z.array(z.object({
      key: z.string(),
      kind: z.enum(["decision", "acceptance"]),
      title: z.string(),
      summary: z.string(),
      reportedAt: z.string(),
      target: z.object({ workspaceId: z.string(), thingId: z.string() }).optional(),
    })).optional(),
    now: z.string(),
    // Legacy field: no longer rendered, still accepted so old responses parse.
    handbook: z.string().optional(),
  }),
});
