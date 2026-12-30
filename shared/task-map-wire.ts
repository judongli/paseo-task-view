import { z } from "zod";

/**
 * Wire schemas: what the task_map tools advertise to agent hosts.
 *
 * Hosts such as Antigravity drop MCP tools once the paseo server's total schema size passes a
 * budget (largest first), so the nested shapes are not spelled out here. They are documented once
 * in the Leader system prompt and validated in `execute` with the strict schemas from
 * route-contracts.ts, which stay the single source of truth for field rules.
 */

/** A nested object whose fields are validated later by the strict schema. */
const nested = z.looseObject({});

const thingId = z.string().optional().describe("事 ID，默认当前焦点");

export const getWireSchema = z.object({ thingId });

export const createWireSchema = z.object({
  title: z.string(),
  goal: z.string(),
  method: z.string().optional(),
  preview: nested.optional(),
  acceptanceCriteria: z.array(nested),
  steps: z.array(nested),
  summary: z.string().optional(),
  parentThingId: z.string().nullable().optional(),
  supersedes: z.array(z.string()).optional(),
});

export const planWireSchema = z.object({
  thingId,
  title: z.string().optional(),
  goal: z.string().optional(),
  method: z.string().optional(),
  summary: z.string().optional(),
  preview: nested.nullable().optional(),
  acceptanceCriteria: z.array(nested).optional(),
  steps: z.array(nested).optional(),
  replanFrom: z.string().optional(),
  reason: z.string().optional(),
});

export const stepWireSchema = z.object({
  thingId,
  stepId: z.string(),
  action: z.enum(["start", "complete", "fail"]).optional(),
  summary: z.string().optional(),
  evidence: z.string().nullable().optional(),
  criteriaResults: z.array(nested).optional(),
  screenshots: z.array(nested).optional(),
  leftovers: z.array(z.string()).optional(),
  reason: z.string().nullable().optional(),
  assignments: z.array(nested).optional(),
  waitingOnUser: z.string().nullable().optional(),
});

export const decideWireSchema = z.object({
  reason: z.string().trim().min(1).optional(),
  supersedesAt: z.string().optional(),
  thingId,
  text: z.string(),
  stepId: z.string().optional(),
});

export const submitReviewWireSchema = z.object({
  thingId,
  criteriaResults: z.array(nested).optional(),
  report: nested.optional(),
});

export const closeWireSchema = z.object({
  thingId: z.string(),
  reopen: z.boolean().optional(),
  reason: z.enum(["superseded", "dropped", "paused"]).optional(),
  supersededBy: z.string().optional(),
});

export type ToolInputParse<T> = { ok: true; value: T } | { ok: false; text: string };

/**
 * Validates a tool call against its strict schema. The error text names every bad field so a
 * model can fix the call itself; the shapes are in the system prompt's 字段速查.
 */
export function parseToolInput<S extends z.ZodType>(schema: S, raw: unknown): ToolInputParse<z.output<S>> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { ok: true, value: parsed.data };
  const lines = parsed.error.issues.map((issue) => {
    const path = issue.path.length ? issue.path.join(".") : "(根)";
    return `- ${path}：${issue.message}`;
  });
  return { ok: false, text: `参数不合法，请按「进展图字段速查」改正后重试：\n${lines.join("\n")}` };
}
