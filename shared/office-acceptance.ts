import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { thingSchema } from "./route-contracts";
import { reviewImagesSchema } from "./plan-contracts";

const id = z.string().trim().min(1);
export const officeAcceptanceRefSchema = z.object({
  workspaceId: id, thingId: id, reviewId: id.nullable(), version: id,
}).strict();
export type OfficeAcceptanceRef = z.infer<typeof officeAcceptanceRefSchema>;

// Pending reviews plus open work with manual step checks. Use item.ref verbatim.
// thing.report and thing.steps[].verification contain this version's evidence.
export const officeAcceptanceItemSchema = z.object({
  ref: officeAcceptanceRefSchema, workspaceName: z.string(), thing: thingSchema,
  leaderId: id.nullable(), leaderName: z.string().nullable(),
  blockers: z.array(z.string()), // approval only
  replacements: z.array(z.object({ ref: officeAcceptanceRefSchema, title: z.string() })),
});
export type OfficeAcceptanceItem = z.infer<typeof officeAcceptanceItemSchema>;
export const officeAcceptanceListRpc = defineRpc({
  name: "office.acceptance.list", input: z.object({}).strict(),
  output: z.object({ items: z.array(officeAcceptanceItemSchema), warnings: z.array(z.string()) }),
});

const ref = officeAcceptanceRefSchema;
export const officeAcceptanceActionSchema = z.discriminatedUnion("action", [
  z.object({ ref, action: z.literal("approve") }).strict(),
  z.object({ ref, action: z.literal("reject"), comment: id, images: reviewImagesSchema.optional() }).strict(),
  z.object({ ref, action: z.literal("supersede"), replacement: ref, reason: id }).strict(),
  z.object({ ref, action: z.literal("manual"), nodeId: id, criterionId: id, passed: z.boolean() }).strict(),
]);
export type OfficeAcceptanceAction = z.infer<typeof officeAcceptanceActionSchema>;
export const officeAcceptanceReceiptSchema = z.object({
  ref, status: z.enum(["applied", "skipped", "error"]), message: z.string(),
  thing: thingSchema.nullable(), warning: z.string().optional(),
});
export type OfficeAcceptanceReceipt = z.infer<typeof officeAcceptanceReceiptSchema>;
// One action per thing per preview. Refresh after manual changes before approval.
// Show the returned actions to the boss, then submit ONLY the previewId on explicit confirmation.
export const officeAcceptancePreviewInputSchema = z.object({
  actions: z.array(officeAcceptanceActionSchema).min(1),
}).strict();
export const officeAcceptancePreviewSchema = z.object({
  previewId: id, expiresAt: z.string(), actions: z.array(officeAcceptanceActionSchema),
});
export type OfficeAcceptancePreview = z.infer<typeof officeAcceptancePreviewSchema>;
export const officeAcceptancePreviewRpc = defineRpc({
  name: "office.acceptance.preview", input: officeAcceptancePreviewInputSchema,
  output: officeAcceptancePreviewSchema,
});
export const officeAcceptanceCommitInputSchema = z.object({ previewId: id, confirmed: z.literal(true) }).strict();
export const officeAcceptanceCommitRpc = defineRpc({
  name: "office.acceptance.commit", input: officeAcceptanceCommitInputSchema,
  output: z.object({ receipts: z.array(officeAcceptanceReceiptSchema) }),
});
