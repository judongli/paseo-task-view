import { z } from "zod";

export const questionSchema = z.object({
  header: z.string(),
  question: z.string().min(1),
  options: z.array(z.object({
    label: z.string().min(1),
    description: z.string().optional(),
    preview: z.string().optional(),
  })),
  multiSelect: z.boolean(),
  allowOther: z.boolean(),
  allowEmpty: z.boolean(),
  placeholder: z.string().optional(),
  dismissLabel: z.string().optional(),
});

const identity = z.object({
  agentId: z.string().min(1),
  requestId: z.string().min(1),
  version: z.string().min(1),
});
export const secretaryQuestionCardSchema = identity.extend({ questions: z.array(questionSchema).min(1) });
export type SecretaryQuestionCardData = z.infer<typeof secretaryQuestionCardSchema>;

const selection = z.object({
  selected: z.array(z.number().int().nonnegative()),
  other: z.string().max(32000),
});
export type QuestionSelection = z.infer<typeof selection>;

// The client can only select options. Never accept a raw permission response or updatedInput.
export const questionResponseSchema = identity.extend({
  workspaceId: z.string().min(1),
  answers: z.array(selection).min(1).nullable(),
});
export type QuestionResponse = z.infer<typeof questionResponseSchema>;
